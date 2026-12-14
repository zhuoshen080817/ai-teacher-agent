"""单端口 SPA 托管、跨平台 ffmpeg 探测、临时文件清理与双数据库方言离线测试。

全程不连接外部真实数据库，不触发任何付费 API。
"""

from __future__ import annotations

import importlib.util
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event, inspect, text

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import config, database  # noqa: E402
from app.main import mount_frontend_spa, reject_path_traversal_middleware  # noqa: E402
from app.services import audio_processing  # noqa: E402


class DatabaseDialectCompatibilityTestCase(unittest.TestCase):
    def test_empty_database_url_falls_back_to_local_sqlite_with_pragmas(self) -> None:
        """未设置 DATABASE_URL 时加载 SQLite、保留 WAL/busy_timeout 且只读查询正常。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            base_dir = Path(tmp_dir)
            normalized = config.normalize_database_url("", base_dir=base_dir)
            self.assertTrue(normalized.startswith("sqlite:///"))
            self.assertTrue(config.is_sqlite_url(normalized))

            url, kwargs = database.build_engine_kwargs(normalized)
            self.assertEqual(url, normalized)
            self.assertEqual(
                kwargs.get("connect_args"),
                {"check_same_thread": False, "timeout": 15},
            )
            self.assertNotIn("pool_pre_ping", kwargs)

            db_engine = database.create_db_engine(normalized)
            try:
                self.assertEqual(db_engine.dialect.name, "sqlite")
                self.assertTrue(
                    event.contains(
                        db_engine, "connect", database._configure_sqlite_pragma
                    )
                )
                with db_engine.connect() as conn:
                    self.assertEqual(conn.execute(text("SELECT 1")).scalar(), 1)
                    journal_mode = str(
                        conn.execute(text("PRAGMA journal_mode")).scalar()
                    ).lower()
                    busy_timeout = int(
                        conn.execute(text("PRAGMA busy_timeout")).scalar()
                    )
                    self.assertEqual(journal_mode, "wal")
                    self.assertEqual(busy_timeout, 5000)
            finally:
                db_engine.dispose()

    def test_local_default_sqlite_db_readonly_query(self) -> None:
        """若本地默认 SQLite 库存在，确认只读查询零回归。"""
        default_url = config.default_sqlite_url()
        db_engine = database.create_db_engine(default_url)
        try:
            with db_engine.connect() as conn:
                self.assertEqual(conn.execute(text("SELECT 1")).scalar(), 1)
            table_names = inspect(db_engine).get_table_names()
            self.assertIsInstance(table_names, list)
        finally:
            db_engine.dispose()

    def test_postgres_database_url_normalization_and_engine_options(self) -> None:
        """postgres:// 与 postgresql:// 均归一化为 postgresql+psycopg2://，且无 SQLite 参数或 PRAGMA。"""
        cases = [
            (
                "postgres://user:pass@host:5432/db",
                "postgresql+psycopg2://user:pass@host:5432/db",
            ),
            (
                "postgresql://user:pass@host:5432/db?sslmode=require",
                "postgresql+psycopg2://user:pass@host:5432/db?sslmode=require",
            ),
            (
                "postgresql+psycopg2://user:pass@host:5432/db",
                "postgresql+psycopg2://user:pass@host:5432/db",
            ),
        ]
        for raw, expected in cases:
            normalized, kwargs = database.build_engine_kwargs(raw)
            self.assertEqual(normalized, expected)
            self.assertNotIn("connect_args", kwargs)
            self.assertTrue(kwargs.get("pool_pre_ping"))
            self.assertGreaterEqual(int(kwargs.get("pool_recycle", 0)), 60)

        # 1) 无论当前 venv 是否已安装 psycopg2，都先验证 create_db_engine 传参路径与零 PRAGMA 监听
        fake_engine = MagicMock()
        with patch(
            "app.database.create_engine", return_value=fake_engine
        ) as mock_create, patch("app.database.event.listen") as mock_listen:
            returned = database.create_db_engine("postgres://user:pass@host:5432/db")
            self.assertIs(returned, fake_engine)
            mock_create.assert_called_once()
            called_url = mock_create.call_args.args[0]
            called_kwargs = mock_create.call_args.kwargs
            self.assertEqual(
                called_url, "postgresql+psycopg2://user:pass@host:5432/db"
            )
            self.assertTrue(called_kwargs.get("pool_pre_ping"))
            self.assertEqual(called_kwargs.get("pool_recycle"), 300)
            self.assertNotIn("connect_args", called_kwargs)
            self.assertNotIn("check_same_thread", str(called_kwargs))
            mock_listen.assert_not_called()

        # 2) 若当前 Python 环境已安装 psycopg2，再进一步验证真实 SQLAlchemy Engine 实例（惰性不连网）
        if importlib.util.find_spec("psycopg2") is not None:
            pg_engine = database.create_db_engine(
                "postgres://user:pass@host:5432/db"
            )
            try:
                self.assertEqual(pg_engine.dialect.name, "postgresql")
                self.assertEqual(pg_engine.driver, "psycopg2")
                self.assertEqual(pg_engine.url.drivername, "postgresql+psycopg2")
                self.assertTrue(pg_engine.pool._pre_ping)
                self.assertEqual(pg_engine.pool._recycle, 300)
                self.assertFalse(
                    event.contains(
                        pg_engine, "connect", database._configure_sqlite_pragma
                    )
                )
            finally:
                pg_engine.dispose()

    def test_mistake_record_column_additions_are_dialect_safe(self) -> None:
        """PostgreSQL 补列 DDL 不得含 SQLite 专属 DATETIME 或 INTEGER 布尔定义。"""
        pg_cols = database._mistake_record_column_additions("postgresql")
        self.assertNotIn("DATETIME", pg_cols["updated_at"].upper())
        self.assertIn("TIMESTAMP", pg_cols["updated_at"].upper())
        self.assertIn("BOOLEAN", pg_cols["is_hard"].upper())
        self.assertIn("BOOLEAN", pg_cols["is_error_prone"].upper())
        self.assertIn("BOOLEAN", pg_cols["last_is_correct"].upper())

        sqlite_cols = database._mistake_record_column_additions("sqlite")
        self.assertEqual(sqlite_cols["updated_at"], "DATETIME")
        self.assertEqual(sqlite_cols["is_hard"], "INTEGER NOT NULL DEFAULT 0")


class CrossPlatformMediaAndCleanupTestCase(unittest.TestCase):
    def test_ffmpeg_and_ffprobe_cross_platform_resolution(self) -> None:
        """验证 FFMPEG_PATH 优先、Windows 命中 bin/*.exe、Linux 跳过 .exe 回退 PATH。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            bin_dir = root / "bin"
            bin_dir.mkdir(parents=True)
            win_ffmpeg = bin_dir / "ffmpeg.exe"
            win_ffmpeg.write_bytes(b"fake-win-ffmpeg")
            custom_ffmpeg = root / "custom_ffmpeg"
            custom_ffmpeg.write_bytes(b"fake-custom-ffmpeg")
            posix_ffmpeg = root / "usr_bin_ffmpeg"
            posix_ffmpeg.write_bytes(b"fake-posix-ffmpeg")
            posix_ffprobe = root / "usr_bin_ffprobe"
            posix_ffprobe.write_bytes(b"fake-posix-ffprobe")

            # 1. Windows：未设 FFMPEG_PATH 时优先命中 backend/bin/ffmpeg.exe
            with patch.dict(os.environ, {"FFMPEG_PATH": ""}, clear=False):
                with patch.object(config.settings, "FFMPEG_PATH", ""):
                    found = config.resolve_ffmpeg_path(
                        base_dir=root, is_windows=True
                    )
                    self.assertEqual(Path(found).resolve(), win_ffmpeg.resolve())

            # 2. 环境变量 FFMPEG_PATH 优先级最高
            with patch.dict(
                os.environ, {"FFMPEG_PATH": str(custom_ffmpeg)}, clear=False
            ):
                found = config.resolve_ffmpeg_path(base_dir=root, is_windows=True)
                self.assertEqual(Path(found).resolve(), custom_ffmpeg.resolve())

            # 3. Linux 容器（is_windows=False）：忽略 backend/bin/ffmpeg.exe，回退 shutil.which
            with patch.dict(
                os.environ,
                {"FFMPEG_PATH": "", "FFPROBE_PATH": ""},
                clear=False,
            ):
                with patch.object(config.settings, "FFMPEG_PATH", ""), patch.object(
                    config.settings, "FFPROBE_PATH", ""
                ):
                    with patch(
                        "app.config.shutil.which",
                        side_effect=lambda name: {
                            "ffmpeg": str(posix_ffmpeg),
                            "ffprobe": str(posix_ffprobe),
                        }.get(name),
                    ):
                        found_ffmpeg = config.resolve_ffmpeg_path(
                            base_dir=root, is_windows=False
                        )
                        found_ffprobe = config.resolve_ffprobe_path(
                            base_dir=root, is_windows=False
                        )
                        self.assertEqual(found_ffmpeg, str(posix_ffmpeg))
                        self.assertEqual(found_ffprobe, str(posix_ffprobe))

    def test_transcribe_cleans_temp_dir_in_finally_on_error(self) -> None:
        """切片或转写抛异常时，临时切片目录必须在 finally 中物理清理。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            audio_file = Path(tmp_dir) / "sample.mp3"
            audio_file.write_bytes(b"fake-audio")
            created_dirs: list[Path] = []

            def fake_split(_path: Path, work_dir: Path) -> list[Path]:
                created_dirs.append(work_dir)
                (work_dir / "chunk_000.mp3").write_bytes(b"chunk-data")
                raise RuntimeError("simulated ffmpeg failure")

            with patch.object(
                audio_processing, "_split_with_ffmpeg", side_effect=fake_split
            ), patch.object(audio_processing, "_update_task_progress"):
                with self.assertRaises(RuntimeError):
                    audio_processing._transcribe(
                        audio_file, api_key="dummy", task_id=99999
                    )

            self.assertEqual(len(created_dirs), 1)
            self.assertFalse(created_dirs[0].exists())

    def test_transcribe_files_cleans_all_temp_dirs_on_cancel_or_error(self) -> None:
        """多文件批处理在单文件失败或后续取消时，所有临时目录都在 finally 中物理清理。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            audio_a = Path(tmp_dir) / "a.mp3"
            audio_b = Path(tmp_dir) / "b.mp3"
            audio_a.write_bytes(b"a")
            audio_b.write_bytes(b"b")
            created_dirs: list[Path] = []

            def fake_split(path: Path, work_dir: Path) -> list[Path]:
                created_dirs.append(work_dir)
                if path.name == "a.mp3":
                    (work_dir / "partial.mp3").write_bytes(b"partial")
                    raise RuntimeError("split a failed")
                chunk = work_dir / "chunk_000.mp3"
                chunk.write_bytes(b"chunk-b")
                return [chunk]

            with patch.object(
                audio_processing,
                "_load_asr_checkpoint",
                return_value=("", {}, False),
            ), patch.object(
                audio_processing,
                "_ensure_standard_mp3_in_uploads",
                side_effect=lambda _tid, paths: paths,
            ), patch.object(
                audio_processing, "_split_with_ffmpeg", side_effect=fake_split
            ), patch.object(audio_processing, "_update_task_progress"), patch.object(
                audio_processing, "_persist_asr_checkpoint"
            ), patch.object(
                audio_processing,
                "_transcribe_chunk",
                side_effect=audio_processing.TaskCancelledError("cancelled"),
            ):
                with self.assertRaises(audio_processing.TaskCancelledError):
                    audio_processing._transcribe_files(
                        [audio_a, audio_b], api_key="dummy", task_id=99998
                    )

            self.assertEqual(len(created_dirs), 2)
            for work_dir in created_dirs:
                self.assertFalse(work_dir.exists())


class SpaHostingAndSecurityTestCase(unittest.TestCase):
    def test_spa_mount_handles_html_subroutes_api_404_and_path_traversal(self) -> None:
        """验证单端口挂载下首页、子路由刷新、/api/* JSON 404 与路径穿越拦截。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            dist_dir = Path(tmp_dir) / "dist"
            assets_dir = dist_dir / "assets"
            assets_dir.mkdir(parents=True)
            (dist_dir / "index.html").write_text(
                "<!doctype html><html><body>SPA-OK</body></html>",
                encoding="utf-8",
            )
            (assets_dir / "app.js").write_text("console.log('ok')", encoding="utf-8")

            test_app = FastAPI()
            test_app.middleware("http")(reject_path_traversal_middleware)

            @test_app.get("/api/ping")
            def ping() -> dict[str, str]:
                return {"status": "ok"}

            mount_frontend_spa(test_app, dist_dir)

            with TestClient(test_app) as client:
                # 正常态：首页 HTML & 已注册 API JSON & 静态资源
                res_root = client.get("/")
                self.assertEqual(res_root.status_code, 200)
                self.assertIn("SPA-OK", res_root.text)

                res_api = client.get("/api/ping")
                self.assertEqual(res_api.status_code, 200)
                self.assertEqual(res_api.json(), {"status": "ok"})

                res_asset = client.get("/assets/app.js")
                self.assertEqual(res_asset.status_code, 200)
                self.assertIn("console.log", res_asset.text)

                # 边界态：前端子路由刷新返回 index.html
                res_subroute = client.get("/course/test-999")
                self.assertEqual(res_subroute.status_code, 200)
                self.assertIn("SPA-OK", res_subroute.text)

                # 异常态：不存在的 /api/*（无论 GET/POST）均必须返回 JSON 404
                res_api_404 = client.get("/api/not-exist-check")
                self.assertEqual(res_api_404.status_code, 404)
                self.assertEqual(
                    res_api_404.headers["content-type"].split(";")[0],
                    "application/json",
                )
                res_api_post_404 = client.post("/api/not-exist-check")
                self.assertEqual(res_api_post_404.status_code, 404)
                self.assertEqual(
                    res_api_post_404.headers["content-type"].split(";")[0],
                    "application/json",
                )
                # 已存在的 GET API 用 POST 调用仍保留 405 语义
                res_api_405 = client.post("/api/ping")
                self.assertEqual(res_api_405.status_code, 405)

                # 异常态：编码路径穿越被拦截
                res_trav = client.get("/%2e%2e/backend/.env")
                self.assertEqual(res_trav.status_code, 403)
                self.assertEqual(
                    res_trav.headers["content-type"].split(";")[0],
                    "application/json",
                )

    def test_missing_dist_dir_does_not_crash_app(self) -> None:
        """frontend/dist 不存在时后端正常启动且返回明确 JSON 404。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            missing_dist = Path(tmp_dir) / "not-built-yet"
            test_app = FastAPI()
            mount_frontend_spa(test_app, missing_dist)
            with TestClient(test_app) as client:
                res = client.get("/")
                self.assertEqual(res.status_code, 404)
                self.assertEqual(
                    res.headers["content-type"].split(";")[0],
                    "application/json",
                )


if __name__ == "__main__":
    unittest.main()
