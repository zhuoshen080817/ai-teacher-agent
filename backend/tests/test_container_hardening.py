"""512 MB 云容器稳定性、多段录音上传合龙与音视频异常加固离线单测。

全程使用 tempfile.TemporaryDirectory() 与独立临时 SQLite，0 次外部付费 API 调用，
不触碰生产 backend/app.db 与 backend/.env。
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import config, database  # noqa: E402
from app.api.routes import health as health_route  # noqa: E402
from app.api.routes import upload as upload_route  # noqa: E402
from app.models.task import Task  # noqa: E402
from app.services import audio_processing  # noqa: E402


class FfmpegHardeningTestCase(unittest.TestCase):
    """覆盖 _run_ffmpeg 超时强杀防僵尸、有界 stderr 内存缓冲与真实 ffmpeg 容错零残留。"""

    def test_01_run_ffmpeg_timeout_kills_process_and_prevents_zombies(self) -> None:
        """超时必须终止并回收子进程、关闭 stderr 管道并抛出清晰中文 RuntimeError。"""
        real_popen = subprocess.Popen
        spawned: list[subprocess.Popen[bytes]] = []
        recorded_cmds: list[list[str]] = []

        def _spawn_sleeper(cmd: list[str], **kwargs):
            recorded_cmds.append(list(cmd))
            self.assertEqual(kwargs.get("stdin"), subprocess.DEVNULL)
            self.assertEqual(kwargs.get("stdout"), subprocess.DEVNULL)
            self.assertEqual(kwargs.get("stderr"), subprocess.PIPE)
            proc = real_popen(
                [sys.executable, "-c", "import time; time.sleep(30)"],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
            )
            spawned.append(proc)
            return proc

        start = time.monotonic()
        with patch.object(audio_processing.subprocess, "Popen", side_effect=_spawn_sleeper):
            with self.assertRaises(RuntimeError) as ctx:
                audio_processing._run_ffmpeg(
                    ["ffmpeg", "-i", "hang.webm", "out.mp3"],
                    timeout=0.3,
                )
        elapsed = time.monotonic() - start

        self.assertIn("ffmpeg 处理超时", str(ctx.exception))
        self.assertLess(elapsed, 2.5)
        self.assertEqual(len(spawned), 1)
        self.assertIsNotNone(
            spawned[0].poll(),
            "超时子进程必须已退出并被 wait() 回收，禁止残留僵尸进程",
        )
        self.assertIsNotNone(spawned[0].stderr)
        self.assertTrue(spawned[0].stderr.closed)
        self.assertIn("-nostdin", recorded_cmds[0])
        self.assertIn("-y", recorded_cmds[0])
        self.assertIn("-hide_banner", recorded_cmds[0])

    def test_02_run_ffmpeg_bounds_stderr_memory_for_noisy_and_cr_spam_output(self) -> None:
        """子进程狂刷 > 200 KB stderr（多行或单行 \\r 进度条）时，内存缓冲必须严格有界。"""
        real_popen = subprocess.Popen

        # 场景 A：> 250 KB 多行警告日志
        multiline_script = (
            "import sys; "
            "line = ('W' * 1020) + '\\n'; "
            "[sys.stderr.write(line) for _ in range(260)]; "
            "sys.stderr.write('TAIL_MULTILINE_OK\\n'); "
            "sys.stderr.flush()"
        )

        def _spawn_multiline(_cmd: list[str], **kwargs):
            return real_popen(
                [sys.executable, "-c", multiline_script],
                stdin=kwargs.get("stdin"),
                stdout=kwargs.get("stdout"),
                stderr=kwargs.get("stderr"),
            )

        with patch.object(audio_processing.subprocess, "Popen", side_effect=_spawn_multiline):
            res_multi = audio_processing._run_ffmpeg(["ffmpeg", "-version"], timeout=10.0)

        self.assertEqual(res_multi.returncode, 0)
        self.assertEqual(res_multi.stdout, "")
        self.assertLessEqual(len(res_multi.stderr), 70_000)
        self.assertLessEqual(
            len(res_multi.stderr.splitlines()),
            audio_processing.FFMPEG_STDERR_MAX_LINES,
        )
        self.assertIn("TAIL_MULTILINE_OK", res_multi.stderr)

        # 场景 B：> 250 KB 无换行 \\r 进度刷新洪流
        cr_script = (
            "import sys; "
            "chunk = 'frame=100 size=10kB time=00:01:00.00 bitrate=64.0kbits/s\\r' * 40; "
            "[sys.stderr.write(chunk) for _ in range(130)]; "
            "sys.stderr.write('TAIL_CR_OK'); "
            "sys.stderr.flush()"
        )

        def _spawn_cr(_cmd: list[str], **kwargs):
            return real_popen(
                [sys.executable, "-c", cr_script],
                stdin=kwargs.get("stdin"),
                stdout=kwargs.get("stdout"),
                stderr=kwargs.get("stderr"),
            )

        with patch.object(audio_processing.subprocess, "Popen", side_effect=_spawn_cr):
            res_cr = audio_processing._run_ffmpeg(["ffmpeg", "-version"], timeout=10.0)

        self.assertEqual(res_cr.returncode, 0)
        self.assertLessEqual(len(res_cr.stderr), 70_000)
        self.assertIn("TAIL_CR_OK", res_cr.stderr)

    def test_03_real_ffmpeg_transcode_silence_truncated_and_corrupted_webm(self) -> None:
        """使用本机真实 ffmpeg 在临时目录生成静音/截断/损坏 .webm 样本并验证转码与零残留。"""
        ffmpeg_bin = config.resolve_ffmpeg_path()
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)

            # 1) 纯静音 .webm -> light 增强成功输出非空标准 MP3
            silent_webm = root / "silent.webm"
            subprocess.run(
                [
                    ffmpeg_bin,
                    "-nostdin",
                    "-y",
                    "-hide_banner",
                    "-f",
                    "lavfi",
                    "-i",
                    "anullsrc=r=16000:cl=mono",
                    "-t",
                    "1.5",
                    "-c:a",
                    "libopus",
                    "-b:a",
                    "24k",
                    "-f",
                    "webm",
                    str(silent_webm),
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                check=True,
                timeout=30,
            )
            silent_mp3 = root / "silent_std16k.mp3"
            with patch.object(audio_processing.settings, "AUDIO_ENHANCE_MODE", "light"):
                out_silent = audio_processing._transcode_to_standard_mp3(
                    silent_webm, silent_mp3
                )
            self.assertEqual(out_silent, silent_mp3)
            self.assertTrue(silent_mp3.is_file())
            self.assertGreater(silent_mp3.stat().st_size, 0)

            # 2) 截断 .webm（取合法 2 秒音频前 65% 字节模拟异常断流）-> 成功输出非空标准 MP3
            full_webm = root / "full_tone.webm"
            subprocess.run(
                [
                    ffmpeg_bin,
                    "-nostdin",
                    "-y",
                    "-hide_banner",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=440:sample_rate=16000:duration=2.0",
                    "-c:a",
                    "libopus",
                    "-b:a",
                    "32k",
                    "-f",
                    "webm",
                    str(full_webm),
                ],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                check=True,
                timeout=30,
            )
            full_bytes = full_webm.read_bytes()
            truncated_webm = root / "truncated.webm"
            truncated_webm.write_bytes(full_bytes[: int(len(full_bytes) * 0.65)])
            truncated_mp3 = root / "truncated_std16k.mp3"
            with patch.object(audio_processing.settings, "AUDIO_ENHANCE_MODE", "light"):
                out_trunc = audio_processing._transcode_to_standard_mp3(
                    truncated_webm, truncated_mp3
                )
            self.assertEqual(out_trunc, truncated_mp3)
            self.assertTrue(truncated_mp3.is_file())
            self.assertGreater(truncated_mp3.stat().st_size, 0)

            # 3) 彻底损坏垃圾字节 .webm -> 自动回退并最终抛出清晰 RuntimeError，且目标文件 0 残留
            garbage_webm = root / "corrupted_garbage.webm"
            garbage_webm.write_bytes(b"\x00\xffNOT-A-VALID-WEBM-STREAM-GARBAGE!" * 128)
            garbage_mp3 = root / "corrupted_std16k.mp3"
            with patch.object(audio_processing.settings, "AUDIO_ENHANCE_MODE", "light"):
                with self.assertLogs(audio_processing.logger, level="WARNING") as logs:
                    with self.assertRaises(RuntimeError) as ctx:
                        audio_processing._transcode_to_standard_mp3(
                            garbage_webm, garbage_mp3
                        )
            self.assertIn("ffmpeg", str(ctx.exception).lower())
            self.assertTrue(
                any("人声增强失败，回退原始转码" in msg for msg in logs.output)
            )
            self.assertFalse(
                garbage_mp3.exists(),
                "损坏音频转码彻底失败后不能残留任何半成品或 0 字节文件",
            )

    def test_04_transcode_fallback_zero_byte_or_partial_error_leaves_zero_residue(self) -> None:
        """回退路径产出 0 字节或半成品后抛错时，目标 output_path 必须彻底 unlink。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            src = root / "raw.webm"
            src.write_bytes(b"mock-webm")

            # 情形 A：增强失败写半成品 -> 回退写 0 字节文件
            out_zero = root / "zero_fallback.mp3"

            def _runner_writes_zero(args: list[str]) -> subprocess.CompletedProcess[str]:
                target = Path(args[-1])
                if "-af" in args:
                    target.write_bytes(b"half-enhanced")
                    raise RuntimeError("filter crash")
                target.write_bytes(b"")
                return subprocess.CompletedProcess(args=args, returncode=0, stdout="", stderr="")

            with patch.object(audio_processing, "_resolve_ffmpeg", return_value="ffmpeg"), patch.object(
                audio_processing, "_run_ffmpeg", side_effect=_runner_writes_zero
            ), patch.object(audio_processing.settings, "AUDIO_ENHANCE_MODE", "light"):
                with self.assertRaises(RuntimeError):
                    audio_processing._transcode_to_standard_mp3(src, out_zero)
            self.assertFalse(out_zero.exists())

            # 情形 B：enhance=False 写半成品后抛错
            out_partial = root / "partial_no_enhance.mp3"

            def _runner_writes_partial_then_fails(args: list[str]) -> subprocess.CompletedProcess[str]:
                Path(args[-1]).write_bytes(b"corrupt-half-mp3")
                raise RuntimeError("ffmpeg 处理超时（超过 10 秒）")

            with patch.object(audio_processing, "_resolve_ffmpeg", return_value="ffmpeg"), patch.object(
                audio_processing, "_run_ffmpeg", side_effect=_runner_writes_partial_then_fails
            ):
                with self.assertRaises(RuntimeError):
                    audio_processing._transcode_to_standard_mp3(src, out_partial, enhance=False)
            self.assertFalse(out_partial.exists())

    def test_05_ffmpeg_threads_env_and_timeout_config_floor(self) -> None:
        """验证 FFMPEG_THREADS 注入不破坏 -vn 紧跟 -af，且 FFMPEG_TIMEOUT_SECONDS 最小 10 秒。"""
        with patch.dict(os.environ, {"FFMPEG_TIMEOUT_SECONDS": "3"}, clear=False):
            self.assertEqual(config._parse_int_env("FFMPEG_TIMEOUT_SECONDS", 600, minimum=10), 10)
        self.assertGreaterEqual(config.settings.FFMPEG_TIMEOUT_SECONDS, 10)

        with tempfile.TemporaryDirectory() as tmp_dir:
            root = Path(tmp_dir)
            src = root / "in.webm"
            src.write_bytes(b"fake")
            dst = root / "out.mp3"
            recorded: list[list[str]] = []

            def _fake(args: list[str]) -> subprocess.CompletedProcess[str]:
                recorded.append(list(args))
                Path(args[-1]).write_bytes(b"ID3-ok")
                return subprocess.CompletedProcess(args=args, returncode=0, stdout="", stderr="")

            with patch.dict(os.environ, {"FFMPEG_THREADS": "1"}, clear=False), patch.object(
                audio_processing, "_resolve_ffmpeg", return_value="ffmpeg"
            ), patch.object(
                audio_processing, "_run_ffmpeg", side_effect=_fake
            ), patch.object(
                audio_processing.settings, "AUDIO_ENHANCE_MODE", "light"
            ):
                audio_processing._transcode_to_standard_mp3(src, dst)

            cmd = recorded[0]
            self.assertEqual(cmd.index("-af"), cmd.index("-vn") + 1)
            self.assertIn("-threads", cmd)
            self.assertEqual(cmd[cmd.index("-threads") + 1], "1")
            self.assertEqual(cmd[-1], str(dst))


class MultiSegmentUploadHardeningTestCase(unittest.TestCase):
    """覆盖多段录音合龙、complete 即时删分片、幂等性、全异常路径零残留与 0 字节拦截。"""

    def _build_isolated_upload_env(self, tmp_dir: str):
        base_dir = Path(tmp_dir)
        upload_dir = base_dir / "app" / "uploads"
        chunk_root = upload_dir / ".chunks"
        db_path = base_dir / "test_hardening_upload.db"
        test_engine = database.create_db_engine(f"sqlite:///{db_path.as_posix()}")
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
        return test_app, base_dir, upload_dir, chunk_root, test_engine, session_factory

    def _upload_one_segment(
        self,
        client: TestClient,
        chunk_root: Path,
        filename: str,
        payload: bytes,
    ) -> tuple[str, str]:
        """完成单段音频 init -> 多片 part -> complete，并断言即时清理 *.part/*.tmp 与幂等 complete。"""
        init_res = client.post(
            "/api/upload/chunk/init",
            json={"filename": filename, "size": len(payload)},
        )
        self.assertEqual(init_res.status_code, 200)
        init_data = init_res.json()
        upload_id = init_data["upload_id"]
        chunk_size = int(init_data["chunk_size"])
        total_chunks = int(init_data["total_chunks"])

        for idx in range(total_chunks):
            piece = payload[idx * chunk_size : (idx + 1) * chunk_size]
            part_res = client.post(
                f"/api/upload/chunk/{upload_id}/part/{idx}",
                content=piece,
            )
            self.assertEqual(part_res.status_code, 200)

        # 刻意放一个孤立 .tmp 确认 complete 也会一起清理
        session_dir = chunk_root / upload_id
        (session_dir / "00000.part.stray.tmp").write_bytes(b"stray")

        comp_res = client.post(f"/api/upload/chunk/{upload_id}/complete")
        self.assertEqual(comp_res.status_code, 200)
        comp_data = comp_res.json()
        self.assertTrue(comp_data["completed"])
        stored_path = comp_data["stored_path"]

        # 关键断言：complete 成功后立即删光 *.part 和 *.tmp（磁盘峰值减半），仅保留 meta.json
        self.assertEqual(list(session_dir.glob("*.part")), [])
        self.assertEqual(list(session_dir.glob("*.tmp")), [])
        self.assertTrue((session_dir / "meta.json").is_file())

        # 幂等断言：再次调用 complete 仍返回 200 且 stored_path 一致
        comp_again = client.post(f"/api/upload/chunk/{upload_id}/complete")
        self.assertEqual(comp_again.status_code, 200)
        self.assertEqual(comp_again.json()["stored_path"], stored_path)

        return upload_id, stored_path

    def test_01_three_segment_finalize_preserves_order_and_cleans_chunks(self) -> None:
        """3 段录音合龙：complete 零分片残留 + 幂等 + finalize 保序写入 Task.filepaths + 清理全部会话目录。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            (
                test_app,
                base_dir,
                upload_dir,
                chunk_root,
                test_engine,
                session_factory,
            ) = self._build_isolated_upload_env(tmp_dir)
            try:
                with patch.object(config.settings, "BASE_DIR", base_dir), patch.object(
                    config.settings, "UPLOAD_DIR", upload_dir
                ), patch.object(
                    upload_route, "CHUNK_ROOT", chunk_root
                ), patch.object(
                    upload_route, "UPLOAD_CHUNK_SIZE", 256
                ), patch.object(
                    upload_route, "process_audio_task"
                ) as mock_process, patch.object(
                    upload_route, "generate_mindmap_task"
                ) as mock_mindmap:
                    with TestClient(test_app) as client:
                        segments = [
                            ("seg1.webm", b"SEG1" * 100),
                            ("seg2.webm", b"SEG2" * 120),
                            ("seg3.webm", b"SEG3" * 90),
                        ]
                        upload_ids: list[str] = []
                        stored_paths: list[str] = []
                        for fname, data in segments:
                            uid, spath = self._upload_one_segment(
                                client, chunk_root, fname, data
                            )
                            upload_ids.append(uid)
                            stored_paths.append(spath)

                        fin_res = client.post(
                            "/api/upload/finalize",
                            json={"upload_ids": upload_ids, "subject": "高等数学"},
                        )
                        self.assertEqual(fin_res.status_code, 200)
                        fin_data = fin_res.json()
                        self.assertEqual(fin_data["file_count"], 3)
                        task_id = fin_data["task_id"]

                        # 验证 Task.filepaths 严格按客户端传入顺序 [seg1, seg2, seg3] 保存
                        with session_factory() as db:
                            task = db.get(Task, task_id)
                            self.assertIsNotNone(task)
                            assert task is not None
                            self.assertEqual(task.filepath, stored_paths[0])
                            self.assertEqual(json.loads(task.filepaths), stored_paths)

                        # 3 个 .chunks/<upload_id> 目录全部回收
                        for uid in upload_ids:
                            self.assertFalse((chunk_root / uid).exists())

                        # 后台处理任务被正确入队（mock 拦截，0 真实 API 调用）
                        mock_process.assert_called_once_with(task_id)
                        mock_mindmap.assert_called_once_with(task_id)
            finally:
                test_engine.dispose()

    def test_02_finalize_failure_paths_clean_all_merged_files_and_chunk_dirs(self) -> None:
        """finalize 异常路径（无效 task_id 404 / DB SQLAlchemyError 500 / 未知异常 500）均零残留。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            (
                test_app,
                base_dir,
                upload_dir,
                chunk_root,
                test_engine,
                _session_factory,
            ) = self._build_isolated_upload_env(tmp_dir)
            try:
                with patch.object(config.settings, "BASE_DIR", base_dir), patch.object(
                    config.settings, "UPLOAD_DIR", upload_dir
                ), patch.object(
                    upload_route, "CHUNK_ROOT", chunk_root
                ), patch.object(
                    upload_route, "UPLOAD_CHUNK_SIZE", 256
                ), patch.object(
                    upload_route, "process_audio_task"
                ), patch.object(
                    upload_route, "generate_mindmap_task"
                ):
                    with TestClient(test_app) as client:
                        # 异常路径 1：无效 task_id -> 404，清理 3 个已合并音频 + 3 个会话目录
                        uids_404: list[str] = []
                        paths_404: list[str] = []
                        for idx in range(1, 4):
                            uid, spath = self._upload_one_segment(
                                client, chunk_root, f"seg{idx}.webm", f"S{idx}".encode() * 150
                            )
                            uids_404.append(uid)
                            paths_404.append(spath)

                        res_404 = client.post(
                            "/api/upload/finalize",
                            json={"upload_ids": uids_404, "task_id": 999999},
                        )
                        self.assertEqual(res_404.status_code, 404)
                        for spath in paths_404:
                            self.assertFalse((base_dir / spath).exists())
                        for uid in uids_404:
                            self.assertFalse((chunk_root / uid).exists())

                        # 异常路径 2：DB 抛出 SQLAlchemyError -> 500，清理 3 个已合并音频 + 3 个会话目录
                        uids_db: list[str] = []
                        paths_db: list[str] = []
                        for idx in range(1, 4):
                            uid, spath = self._upload_one_segment(
                                client, chunk_root, f"db_seg{idx}.webm", f"D{idx}".encode() * 150
                            )
                            uids_db.append(uid)
                            paths_db.append(spath)

                        with patch.object(
                            upload_route,
                            "_create_audio_task",
                            side_effect=OperationalError("INSERT", {}, Exception("disk full")),
                        ):
                            res_500 = client.post(
                                "/api/upload/finalize",
                                json={"upload_ids": uids_db, "subject": "数据结构"},
                            )
                        self.assertEqual(res_500.status_code, 500)
                        for spath in paths_db:
                            self.assertFalse((base_dir / spath).exists())
                        for uid in uids_db:
                            self.assertFalse((chunk_root / uid).exists())

                        # 异常路径 3：未预期普通 Exception -> 500，同样清理全部合并文件与会话目录
                        uids_err: list[str] = []
                        paths_err: list[str] = []
                        for idx in range(1, 4):
                            uid, spath = self._upload_one_segment(
                                client, chunk_root, f"err_seg{idx}.webm", f"E{idx}".encode() * 150
                            )
                            uids_err.append(uid)
                            paths_err.append(spath)

                        with patch.object(
                            upload_route,
                            "_create_audio_task",
                            side_effect=RuntimeError("unexpected boom"),
                        ):
                            res_err = client.post(
                                "/api/upload/finalize",
                                json={"upload_ids": uids_err, "subject": "操作系统"},
                            )
                        self.assertEqual(res_err.status_code, 500)
                        for spath in paths_err:
                            self.assertFalse((base_dir / spath).exists())
                        for uid in uids_err:
                            self.assertFalse((chunk_root / uid).exists())
            finally:
                test_engine.dispose()

    def test_03_finalize_rejects_deleted_or_empty_merged_file_without_dirty_task(self) -> None:
        """已合并音频在磁盘丢失或为 0 字节时，finalize 必须返回 400 且不创建任何脏任务。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            (
                test_app,
                base_dir,
                upload_dir,
                chunk_root,
                test_engine,
                session_factory,
            ) = self._build_isolated_upload_env(tmp_dir)
            try:
                with patch.object(config.settings, "BASE_DIR", base_dir), patch.object(
                    config.settings, "UPLOAD_DIR", upload_dir
                ), patch.object(
                    upload_route, "CHUNK_ROOT", chunk_root
                ), patch.object(
                    upload_route, "UPLOAD_CHUNK_SIZE", 256
                ), patch.object(
                    upload_route, "process_audio_task"
                ) as mock_process:
                    with TestClient(test_app) as client:
                        uid1, spath1 = self._upload_one_segment(
                            client, chunk_root, "missing.webm", b"M" * 300
                        )
                        (base_dir / spath1).unlink()

                        res_missing = client.post(
                            "/api/upload/finalize",
                            json={"upload_ids": [uid1]},
                        )
                        self.assertEqual(res_missing.status_code, 400)
                        self.assertIn("失效或为空", res_missing.json()["detail"])

                        uid2, spath2 = self._upload_one_segment(
                            client, chunk_root, "zeroed.webm", b"Z" * 300
                        )
                        (base_dir / spath2).write_bytes(b"")

                        res_zero = client.post(
                            "/api/upload/finalize",
                            json={"upload_ids": [uid2]},
                        )
                        self.assertEqual(res_zero.status_code, 400)
                        self.assertIn("失效或为空", res_zero.json()["detail"])

                        with session_factory() as db:
                            self.assertEqual(db.query(Task).count(), 0)
                        mock_process.assert_not_called()
            finally:
                test_engine.dispose()

    def test_04_direct_upload_rejects_zero_byte_audio_and_cleans_file(self) -> None:
        """直传 /api/upload 收到 0 字节音频时返回 400 '音频文件不能为空' 且清理磁盘空文件。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            (
                test_app,
                base_dir,
                upload_dir,
                _chunk_root,
                test_engine,
                session_factory,
            ) = self._build_isolated_upload_env(tmp_dir)
            try:
                with patch.object(config.settings, "BASE_DIR", base_dir), patch.object(
                    config.settings, "UPLOAD_DIR", upload_dir
                ), patch.object(
                    upload_route, "process_audio_task"
                ) as mock_process:
                    with TestClient(test_app) as client:
                        res = client.post(
                            "/api/upload",
                            files=[("files", ("empty.webm", b"", "audio/webm"))],
                        )
                        self.assertEqual(res.status_code, 400)
                        self.assertEqual(res.json()["detail"], "音频文件不能为空")
                        self.assertEqual(list(upload_dir.glob("*.webm")), [])
                        with session_factory() as db:
                            self.assertEqual(db.query(Task).count(), 0)
                        mock_process.assert_not_called()
            finally:
                test_engine.dispose()


class HealthEndpointLightweightTestCase(unittest.TestCase):
    """核验 /api/health 零 DB 依赖与低延迟 (< 20ms)。"""

    def test_health_zero_db_dependency_and_sub_20ms_latency(self) -> None:
        health_app = FastAPI()
        health_app.include_router(health_route.router, prefix="/api")

        with patch.object(
            database,
            "SessionLocal",
            side_effect=RuntimeError("database intentionally disabled"),
        ):
            with TestClient(health_app) as client:
                # 预热一次路由
                warm = client.get("/api/health")
                self.assertEqual(warm.status_code, 200)
                self.assertEqual(warm.json()["status"], "ok")

                durations_ms: list[float] = []
                for _ in range(10):
                    t0 = time.perf_counter()
                    res = client.get("/api/health")
                    durations_ms.append((time.perf_counter() - t0) * 1000.0)
                    self.assertEqual(res.status_code, 200)
                    payload = res.json()
                    self.assertEqual(payload["status"], "ok")
                    self.assertIn("llm_provider", payload)
                    self.assertIn("vision_provider", payload)
                    self.assertIn("gemini_model", payload)

                avg_ms = sum(durations_ms) / len(durations_ms)
                self.assertLess(
                    avg_ms,
                    20.0,
                    f"/api/health 连续 10 次平均延迟 {avg_ms:.2f}ms 超过 20ms 阈值",
                )


if __name__ == "__main__":
    unittest.main()
