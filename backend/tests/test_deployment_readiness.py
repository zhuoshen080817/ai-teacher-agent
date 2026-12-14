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
from sqlalchemy.engine.url import make_url
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import config, database  # noqa: E402
from app.api.routes import upload as upload_route  # noqa: E402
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

    def test_postgres_url_preserves_sslmode_and_all_query_params(self) -> None:
        """云端 PostgreSQL 连接串规范化时必须 100% 完整保留 sslmode=require 及其他 query 参数。"""
        cases = [
            (
                "postgres://user:SecRet!@aws-0-ap.pooler.supabase.com:5432/postgres?sslmode=require",
                "postgresql+psycopg2://user:SecRet!@aws-0-ap.pooler.supabase.com:5432/postgres?sslmode=require",
                {"sslmode": "require"},
            ),
            (
                "postgresql://user:Pass123@ep-demo.neon.tech:5432/neondb?sslmode=require&connect_timeout=10&application_name=ai-teacher",
                "postgresql+psycopg2://user:Pass123@ep-demo.neon.tech:5432/neondb?sslmode=require&connect_timeout=10&application_name=ai-teacher",
                {
                    "sslmode": "require",
                    "connect_timeout": "10",
                    "application_name": "ai-teacher",
                },
            ),
            (
                "POSTGRES://user:Pass123@host:5432/db?sslmode=require&channel_binding=require",
                "postgresql+psycopg2://user:Pass123@host:5432/db?sslmode=require&channel_binding=require",
                {"sslmode": "require", "channel_binding": "require"},
            ),
            (
                "postgresql+psycopg2://user:Pass123@host:5432/db?sslmode=require&options=-csearch_path%3Dpublic",
                "postgresql+psycopg2://user:Pass123@host:5432/db?sslmode=require&options=-csearch_path%3Dpublic",
                {"sslmode": "require", "options": "-csearch_path=public"},
            ),
        ]

        for raw, expected, expected_query in cases:
            normalized, kwargs = database.build_engine_kwargs(raw)
            self.assertEqual(normalized, expected)
            self.assertNotIn("connect_args", kwargs)
            self.assertTrue(kwargs.get("pool_pre_ping"))

            parsed = make_url(normalized)
            self.assertEqual(parsed.drivername, "postgresql+psycopg2")
            for key, value in expected_query.items():
                self.assertEqual(parsed.query.get(key), value)

        # 验证经 create_db_engine 透传给 SQLAlchemy create_engine 时 query 参数无丢失
        sample_url = (
            "postgres://user:pass@aws-0-ap.pooler.supabase.com:5432/postgres"
            "?sslmode=require&connect_timeout=10"
        )
        fake_engine = MagicMock()
        with patch(
            "app.database.create_engine", return_value=fake_engine
        ) as mock_create:
            database.create_db_engine(sample_url)
            called_url = mock_create.call_args.args[0]
            self.assertIn("sslmode=require", called_url)
            self.assertIn("connect_timeout=10", called_url)
            parsed_called = make_url(called_url)
            self.assertEqual(parsed_called.query.get("sslmode"), "require")
            self.assertEqual(parsed_called.query.get("connect_timeout"), "10")

        if importlib.util.find_spec("psycopg2") is not None:
            pg_engine = database.create_db_engine(sample_url)
            try:
                self.assertEqual(pg_engine.url.query.get("sslmode"), "require")
                self.assertEqual(pg_engine.url.query.get("connect_timeout"), "10")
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


class UploadMemoryAndSizeGuardrailsTestCase(unittest.TestCase):
    """512 MB 容器上传流式写盘与体积上限护栏离线测试。"""

    def _build_upload_client(
        self,
        tmp_dir: str,
    ) -> tuple[FastAPI, Path, object]:
        base_dir = Path(tmp_dir)
        upload_dir = base_dir / "app" / "uploads"
        upload_dir.mkdir(parents=True, exist_ok=True)
        db_url = f"sqlite:///{(base_dir / 'test_upload.db').as_posix()}"
        test_engine = database.create_db_engine(db_url)
        database.Base.metadata.create_all(bind=test_engine)
        session_factory = sessionmaker(
            bind=test_engine, autocommit=False, autoflush=False
        )

        def override_get_db():
            db = session_factory()
            try:
                yield db
            finally:
                db.close()

        test_app = FastAPI()
        test_app.include_router(upload_route.router, prefix="/api")
        test_app.dependency_overrides[upload_route.get_db] = override_get_db
        return test_app, base_dir, test_engine

    def test_chunk_size_stays_safely_below_cloud_proxy_limit(self) -> None:
        """单分片大小必须处于低内存安全区间（<= 8MB），远低于 100MB 云代理红线。"""
        self.assertLessEqual(upload_route.UPLOAD_CHUNK_SIZE, 8 * 1024 * 1024)
        self.assertGreaterEqual(upload_route.UPLOAD_CHUNK_SIZE, 1024 * 1024)
        self.assertLessEqual(config.settings.MAX_UPLOAD_MB, 95)

    def test_chunk_streaming_upload_merge_and_oversized_stream_abort(self) -> None:
        """分片上传全程流式写盘：正常分片合并字节一致，超长分片熔断 413 且无临时残留。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            test_app, base_dir, test_engine = self._build_upload_client(tmp_dir)
            upload_dir = base_dir / "app" / "uploads"
            chunk_root = upload_dir / ".chunks"
            try:
                with patch.object(config.settings, "BASE_DIR", base_dir), patch.object(
                    config.settings, "UPLOAD_DIR", upload_dir
                ), patch.object(
                    upload_route, "CHUNK_ROOT", chunk_root
                ), patch.object(
                    upload_route, "UPLOAD_CHUNK_SIZE", 512
                ):
                    payload = b"A" * 512 + b"B" * 300
                    with TestClient(test_app) as client:
                        init_res = client.post(
                            "/api/upload/chunk/init",
                            json={"filename": "lecture.mp3", "size": len(payload)},
                        )
                        self.assertEqual(init_res.status_code, 200)
                        init_data = init_res.json()
                        upload_id = init_data["upload_id"]
                        self.assertEqual(init_data["total_chunks"], 2)

                        # 异常态：发送大于预期长度的分片体（不带 Content-Length 模拟 chunked 灌流）
                        def oversized_stream():
                            yield b"X" * 400
                            yield b"Y" * 300

                        bad_res = client.post(
                            f"/api/upload/chunk/{upload_id}/part/0",
                            content=oversized_stream(),
                        )
                        self.assertEqual(bad_res.status_code, 413)
                        self.assertIn("分片大小", bad_res.json()["detail"])
                        session_dir = chunk_root / upload_id
                        self.assertEqual(list(session_dir.glob("*.tmp")), [])

                        # 正常态：两个分片流式写盘并合并
                        res0 = client.post(
                            f"/api/upload/chunk/{upload_id}/part/0",
                            content=payload[:512],
                        )
                        self.assertEqual(res0.status_code, 200)
                        res1 = client.post(
                            f"/api/upload/chunk/{upload_id}/part/1",
                            content=payload[512:],
                        )
                        self.assertEqual(res1.status_code, 200)

                        comp_res = client.post(
                            f"/api/upload/chunk/{upload_id}/complete"
                        )
                        self.assertEqual(comp_res.status_code, 200)
                        stored_path = base_dir / comp_res.json()["stored_path"]
                        self.assertEqual(stored_path.read_bytes(), payload)
            finally:
                test_engine.dispose()

    def test_direct_audio_upload_enforces_max_upload_mb_and_cleans_files(self) -> None:
        """非分片直传 /api/upload 单文件或累计体积超过 MAX_DIRECT_UPLOAD_SIZE 返回 413 中文提示并清理落盘文件。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            test_app, base_dir, test_engine = self._build_upload_client(tmp_dir)
            upload_dir = base_dir / "app" / "uploads"
            try:
                with patch.object(config.settings, "BASE_DIR", base_dir), patch.object(
                    config.settings, "UPLOAD_DIR", upload_dir
                ), patch.object(
                    config.settings, "MAX_DIRECT_UPLOAD_SIZE", 1024
                ), patch.object(
                    upload_route, "process_audio_task"
                ), patch.object(
                    upload_route, "generate_mindmap_task"
                ):
                    with TestClient(test_app) as client:
                        # 1) 单文件超过直传上限 -> 413 中文提示，且无残留音频文件
                        over_res = client.post(
                            "/api/upload",
                            files=[("files", ("big.mp3", b"1" * 1500, "audio/mpeg"))],
                        )
                        self.assertEqual(over_res.status_code, 413)
                        detail = over_res.json()["detail"]
                        self.assertIn("分片上传", detail)
                        self.assertEqual(list(upload_dir.glob("*.mp3")), [])

                        # 2) 多文件单文件未超，但合计超过直传上限 -> 413 且第一个已保存文件被清理
                        combo_res = client.post(
                            "/api/upload",
                            files=[
                                ("files", ("part1.mp3", b"1" * 700, "audio/mpeg")),
                                ("files", ("part2.mp3", b"2" * 700, "audio/mpeg")),
                            ],
                        )
                        self.assertEqual(combo_res.status_code, 413)
                        self.assertIn("分片上传", combo_res.json()["detail"])
                        self.assertEqual(list(upload_dir.glob("*.mp3")), [])

                        # 3) 正常小文件直传成功
                        ok_res = client.post(
                            "/api/upload",
                            files=[("files", ("ok.mp3", b"1" * 500, "audio/mpeg"))],
                        )
                        self.assertEqual(ok_res.status_code, 200)
                        self.assertEqual(ok_res.json()["file_count"], 1)
            finally:
                test_engine.dispose()

    def test_direct_and_chunked_ppt_use_path_parser_without_loading_whole_bytes(self) -> None:
        """课件直传与分片 finalize 均按磁盘路径解析，零整文件 read_bytes，且直传遵守体积上限。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            test_app, base_dir, test_engine = self._build_upload_client(tmp_dir)
            upload_dir = base_dir / "app" / "uploads"
            chunk_root = upload_dir / ".chunks"
            try:
                with patch.object(config.settings, "BASE_DIR", base_dir), patch.object(
                    config.settings, "UPLOAD_DIR", upload_dir
                ), patch.object(
                    upload_route, "CHUNK_ROOT", chunk_root
                ), patch.object(
                    config.settings, "MAX_DIRECT_UPLOAD_SIZE", 1024
                ), patch.object(
                    upload_route,
                    "extract_courseware_text_from_path",
                    return_value="## 第 1 页\n指针与内存",
                ) as mock_parse_path:
                    with TestClient(test_app) as client:
                        # 1) 直传课件超过上限 -> 413 且无残留临时文件
                        over_ppt = client.post(
                            "/api/upload_ppt",
                            files={"file": ("huge.pptx", b"P" * 1500, "application/octet-stream")},
                        )
                        self.assertEqual(over_ppt.status_code, 413)
                        self.assertIn("分片上传", over_ppt.json()["detail"])
                        self.assertEqual(list(upload_dir.glob("ppt_direct_*")), [])

                        # 2) 直传正常课件 -> 流式落盘 + 路径解析 + 清理临时文件
                        ok_ppt = client.post(
                            "/api/upload_ppt",
                            files={"file": ("lesson.pptx", b"P" * 512, "application/octet-stream")},
                        )
                        self.assertEqual(ok_ppt.status_code, 200)
                        self.assertGreater(ok_ppt.json()["ppt_chars"], 0)
                        self.assertEqual(list(upload_dir.glob("ppt_direct_*")), [])
                        self.assertEqual(mock_parse_path.call_count, 1)

                        # 3) 分片课件 finalize -> 走路径解析，不调用 Path.read_bytes
                        init_res = client.post(
                            "/api/upload/chunk/init",
                            json={"filename": "slides.pdf", "size": 400},
                        )
                        upload_id = init_res.json()["upload_id"]
                        client.post(
                            f"/api/upload/chunk/{upload_id}/part/0",
                            content=b"%PDF-1.4" + b"0" * 392,
                        )
                        client.post(f"/api/upload/chunk/{upload_id}/complete")

                        with patch.object(
                            Path,
                            "read_bytes",
                            side_effect=AssertionError("不得整文件 read_bytes 载入内存"),
                        ):
                            fin_res = client.post(
                                "/api/upload_ppt/finalize",
                                json={"upload_id": upload_id, "subject": "高数"},
                            )
                        self.assertEqual(fin_res.status_code, 200)
                        self.assertEqual(mock_parse_path.call_count, 2)
            finally:
                test_engine.dispose()


if __name__ == "__main__":
    unittest.main()
