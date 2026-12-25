"""已整理课程随时补充 PPT/PDF 与板书图片（append_only / reorganize）离线单测。

全程 Mock PPT 解析 / Vision / LLM，使用独立临时 SQLite 与临时上传目录：
- 绝对 0 次真实付费 API 调用；
- 严禁触碰生产 backend/app.db 与 backend/.env；
- 校验 0 次 ASR 重复转写、异常原子保留原课、零临时文件残留与多轮有序累加。
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import config, database  # noqa: E402
from app.api.routes import chat as chat_route  # noqa: E402
from app.api.routes import task as task_route  # noqa: E402
from app.models.folder import Folder  # noqa: E402, F401
from app.models.task import Task  # noqa: E402
from app.services import audio_processing, exam_service  # noqa: E402


def _make_mock_segment(idx: int, title: str, formula: str) -> dict[str, object]:
    return {
        "segment_id": idx,
        "speech_intro": (
            f"这一页我们结合刚补充的课件与课堂原话来看{title}，核心表达式是{formula}，"
            f"请把推导前提与边界条件一起记牢，避免考试丢分。"
        ),
        "beats": [
            {
                "speech_text": f"先明确{title}的关键定义与补充课件要点。",
                "board_html": (
                    f"<div class='board-item' data-fx='focus'>"
                    f"<strong>{title}</strong>：<mark>{formula}</mark></div>"
                ),
                "trigger_keywords": [title[:6], "定义", "补充"],
                "kind": "concept",
            }
        ],
        "ppt_page": idx,
        "quiz": None,
    }


class CourseMaterialsTestCase(unittest.TestCase):
    """覆盖补充资料持久化、伴读/出题上下文可见、动态分页融合、异常回滚与安全校验。"""

    def _build_env(self, tmp_dir: str):
        tmp_path = Path(tmp_dir)
        upload_dir = tmp_path / "uploads"
        upload_dir.mkdir(parents=True, exist_ok=True)

        db_path = tmp_path / "test_materials.db"
        engine = database.create_db_engine(f"sqlite:///{db_path}")
        database.Base.metadata.create_all(bind=engine)
        database.ensure_task_columns(engine)
        testing_session = sessionmaker(bind=engine, autocommit=False, autoflush=False)

        app = FastAPI()
        app.include_router(task_route.router, prefix="/api")
        app.include_router(chat_route.router, prefix="/api")

        def override_get_db():
            db = testing_session()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[database.get_db] = override_get_db
        client = TestClient(app)
        return client, testing_session, engine, upload_dir

    def _seed_completed_task(
        self,
        session_factory,
        *,
        status: str = "completed",
        ppt_context: str | None = None,
        image_context: str | None = None,
        transcribed_text: str | None = None,
    ) -> tuple[int, str, str]:
        orig_result = "# 原课程笔记\n- 指针变量保存内存地址\n- 取地址符 & 与解引用 *"
        orig_storyboard = json.dumps(
            [_make_mock_segment(1, "原始指针板书", "int *p = &a;")],
            ensure_ascii=False,
        )
        default_transcript = (
            "同学们今天我们讲 C 语言指针和数组的关系。"
            "第一部分先讲指针变量里存的是内存地址，int a = 10; int *p = &a; "
            "通过 *p 可以读写变量 a 的值。"
            "第二部分我们对比数组名退化为首元素指针的规则，注意 sizeof(arr) 和 sizeof(p) 的区别。"
        )
        with session_factory() as db:
            row = Task(
                filename="lecture_c_ptr.m4a",
                filepath="uploads/lecture_c_ptr.m4a",
                filepaths=json.dumps(["uploads/lecture_c_ptr.m4a"]),
                subject="C语言",
                course_name="指针与内存基础",
                ppt_context=ppt_context,
                image_context=image_context,
                transcribed_text=default_transcript if transcribed_text is None else transcribed_text,
                result=orig_result,
                storyboard=orig_storyboard,
                mindmap_data="mindmap\n  root((指针))",
                status=status,
                progress=100 if status == "completed" else 40,
                status_message="处理完成" if status == "completed" else "处理中",
            )
            db.add(row)
            db.commit()
            db.refresh(row)
            return row.id, orig_result, orig_storyboard

    def test_01_append_only_persists_ppt_and_images_for_chat_and_exam_zero_asr(self) -> None:
        """① append_only 追加 PPT 与板书图片：持久化叠加、伴读问答与组卷立即可读、ASR 调用 0 次。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            client, session_factory, engine, upload_dir = self._build_env(tmp_dir)
            try:
                task_id, orig_result, orig_storyboard = self._seed_completed_task(session_factory)
                captured_chat_kwargs: dict[str, object] = {}

                def fake_extract_ppt(path: Path, filename: str | None = None) -> str:
                    self.assertTrue(path.is_file())
                    return f"## 第 1 页\n课件补充：二级指针 int **pp = &p（来自 {filename}）"

                def fake_parse_images(images: list[tuple[Path, str]]) -> str:
                    parts = []
                    for idx, (img_path, fname) in enumerate(images, start=1):
                        self.assertTrue(img_path.is_file())
                        parts.append(f"【图片 {idx}｜{fname}】\n黑板手写例题：野指针避免置 NULL")
                    return "\n\n".join(parts)

                def fake_companion_chat(**kwargs):
                    captured_chat_kwargs.update(kwargs)
                    return {
                        "action": "answer",
                        "reply": "结合补充课件和板书，二级指针指向指针的地址，野指针应初始化为 NULL。",
                        "focus": "",
                        "reason": "mock",
                    }

                with (
                    patch.object(config.settings, "UPLOAD_DIR", upload_dir),
                    patch.object(task_route, "extract_courseware_text_from_path", side_effect=fake_extract_ppt),
                    patch.object(task_route, "parse_images", side_effect=fake_parse_images),
                    patch.object(audio_processing, "_transcribe_files") as asr_spy,
                    patch.object(audio_processing, "_call_llm") as llm_note_spy,
                    patch.object(audio_processing, "_generate_storyboard") as sb_spy,
                    patch.object(chat_route, "companion_chat", side_effect=fake_companion_chat),
                ):
                    res = client.post(
                        f"/api/tasks/{task_id}/materials",
                        data={"mode": "append_only"},
                        files=[
                            ("ppt_file", ("ch03_pointer.pptx", b"PK\x03\x04fake-pptx-bytes", "application/vnd.openxmlformats-officedocument.presentationml.presentation")),
                            ("images", ("board_01.png", b"\x89PNG\r\n\x1a\nfakeimg1", "image/png")),
                            ("images", ("board_02.jpg", b"\xff\xd8\xff\xe0fakeimg2", "image/jpeg")),
                        ],
                    )
                    self.assertEqual(res.status_code, 200, res.text)
                    payload = res.json()
                    self.assertEqual(payload["task_id"], task_id)
                    self.assertEqual(payload["mode"], "append_only")
                    self.assertFalse(payload["asr_called"])
                    self.assertFalse(payload["reorganized"])
                    self.assertEqual(payload["materials_summary"]["ppt_count"], 1)
                    self.assertEqual(payload["materials_summary"]["image_count"], 2)
                    self.assertEqual(payload["materials_summary"]["total_count"], 3)
                    self.assertEqual(len(payload["materials"]), 3)

                    self.assertEqual(asr_spy.call_count, 0)
                    self.assertEqual(llm_note_spy.call_count, 0)
                    self.assertEqual(sb_spy.call_count, 0)

                    # 确认原讲义与板书分镜未被改动，资料已持久落库
                    with session_factory() as db:
                        row = db.get(Task, task_id)
                        assert row is not None
                        self.assertEqual(row.result, orig_result)
                        self.assertEqual(row.storyboard, orig_storyboard)
                        self.assertIn("二级指针 int **pp = &p", row.ppt_context or "")
                        self.assertIn("野指针避免置 NULL", row.image_context or "")

                        # 出题/组卷上下文立即可读取追加的课件与板书图片
                        combined_notes, _, valid_ids = exam_service.collect_course_notes(db, [task_id])
                        self.assertEqual(valid_ids, [task_id])
                        self.assertIn("二级指针 int **pp = &p", combined_notes)
                        self.assertIn("野指针避免置 NULL", combined_notes)

                    # 伴读问答传入 task_id 后立即可读取追加的课件与板书上下文
                    chat_res = client.post(
                        "/api/companion_chat",
                        json={
                            "message": "刚才老师黑板上写的野指针怎么避免？",
                            "subject": "C语言",
                            "note_context": orig_result,
                            "task_id": task_id,
                        },
                    )
                    self.assertEqual(chat_res.status_code, 200, chat_res.text)
                    merged_note_ctx = str(captured_chat_kwargs.get("note_context") or "")
                    self.assertIn("二级指针 int **pp = &p", merged_note_ctx)
                    self.assertIn("野指针避免置 NULL", merged_note_ctx)

                    # 任务详情接口可查已附材料清单与摘要
                    detail_res = client.get(f"/api/task/{task_id}")
                    self.assertEqual(detail_res.status_code, 200)
                    detail = detail_res.json()
                    self.assertEqual(detail["materials_summary"]["total_count"], 3)
                    self.assertEqual(len(detail["materials"]), 3)

                # 零临时文件残留
                self.assertEqual(list(upload_dir.iterdir()), [])
            finally:
                engine.dispose()

    def test_02_reorganize_updates_notes_and_storyboard_with_dynamic_engine_zero_asr(self) -> None:
        """② reorganize 基于已有逐字稿 + 新资料调用动态分页引擎更新讲义与板书，ASR 调用为 0。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            client, session_factory, engine, upload_dir = self._build_env(tmp_dir)
            try:
                task_id, _, _ = self._seed_completed_task(session_factory)
                real_planner = audio_processing.plan_transcript_chunks
                planner_calls: list[dict[str, str]] = []

                def spy_planner(transcript: str, *, ppt_text: str = "", image_notes: str = ""):
                    planner_calls.append(
                        {
                            "transcript": transcript,
                            "ppt_text": ppt_text,
                            "image_notes": image_notes,
                        }
                    )
                    return real_planner(transcript, ppt_text=ppt_text, image_notes=image_notes)

                def fake_llm_complete(*, scene: str = "", **_kwargs) -> str:
                    if scene.startswith("generate_note"):
                        return (
                            "# 融合后完整笔记\n"
                            "- 指针与数组退化规则\n"
                            "- 补充课件：函数指针 int (*fp)(int)\n"
                            "- 补充板书：动态内存 malloc/free 配对"
                        )
                    return json.dumps(
                        [
                            _make_mock_segment(1, "指针与数组关系", "int *p = arr;"),
                            _make_mock_segment(2, "补充课件：函数指针", "int (*fp)(int)"),
                            _make_mock_segment(3, "补充板书：动态内存", "free(p); p = NULL;"),
                        ],
                        ensure_ascii=False,
                    )

                with (
                    patch.object(config.settings, "UPLOAD_DIR", upload_dir),
                    patch.object(
                        task_route,
                        "extract_courseware_text_from_path",
                        return_value="## 第 1 页\n函数指针 int (*fp)(int)",
                    ),
                    patch.object(
                        task_route,
                        "parse_images",
                        return_value="【图片 1｜board_heap.jpg】\n动态内存 malloc 与 free 配对",
                    ),
                    patch.object(audio_processing, "_transcribe_files") as asr_spy,
                    patch.object(audio_processing, "plan_transcript_chunks", side_effect=spy_planner),
                    patch.object(audio_processing, "llm_complete", side_effect=fake_llm_complete),
                ):
                    res = client.post(
                        f"/api/tasks/{task_id}/materials",
                        data={"mode": "reorganize"},
                        files=[
                            ("ppt_file", ("extra.pdf", b"%PDF-1.4 fake pdf", "application/pdf")),
                            ("images", ("board_heap.jpg", b"\xff\xd8\xff\xe0heap", "image/jpeg")),
                        ],
                    )
                    self.assertEqual(res.status_code, 200, res.text)
                    payload = res.json()
                    self.assertTrue(payload["reorganized"])
                    self.assertFalse(payload["asr_called"])
                    self.assertEqual(asr_spy.call_count, 0)
                    self.assertGreaterEqual(len(planner_calls), 2)
                    self.assertIn("函数指针", planner_calls[0]["ppt_text"])
                    self.assertIn("malloc", planner_calls[0]["image_notes"])
                    self.assertIn("指针和数组的关系", planner_calls[0]["transcript"])
                    self.assertEqual(len(payload["storyboard"]), 3)
                    self.assertIn("融合后完整笔记", payload["result"])

                    with session_factory() as db:
                        row = db.get(Task, task_id)
                        assert row is not None
                        self.assertIn("融合后完整笔记", row.result or "")
                        sb = json.loads(row.storyboard or "[]")
                        self.assertEqual(len(sb), 3)
                        self.assertIsNone(row.mindmap_data)

                self.assertEqual(list(upload_dir.iterdir()), [])
            finally:
                engine.dispose()

    def test_03_reorganize_llm_failure_keeps_original_result_and_storyboard_intact(self) -> None:
        """③ reorganize 过程中 LLM 抛异常（无论笔记阶段还是分镜阶段），原课程数据 100% 保留不丢失。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            client, session_factory, engine, upload_dir = self._build_env(tmp_dir)
            try:
                task_id, orig_result, orig_storyboard = self._seed_completed_task(session_factory)

                # 场景 A：笔记生成阶段直接抛异常
                with (
                    patch.object(config.settings, "UPLOAD_DIR", upload_dir),
                    patch.object(
                        task_route,
                        "extract_courseware_text_from_path",
                        return_value="## 第 1 页\n新课件内容",
                    ),
                    patch.object(
                        audio_processing,
                        "llm_complete",
                        side_effect=RuntimeError("模拟 LLM 超时故障"),
                    ),
                ):
                    res_a = client.post(
                        f"/api/tasks/{task_id}/materials",
                        data={"mode": "reorganize"},
                        files=[("ppt_file", ("late.pptx", b"PK\x03\x04pptx", "application/octet-stream"))],
                    )
                    self.assertEqual(res_a.status_code, 502)
                    self.assertIn("保留原课程", res_a.json().get("detail", ""))

                with session_factory() as db:
                    row = db.get(Task, task_id)
                    assert row is not None
                    self.assertEqual(row.status, "completed")
                    self.assertEqual(row.result, orig_result)
                    self.assertEqual(row.storyboard, orig_storyboard)

                # 场景 B：笔记阶段成功但分镜阶段抛异常，同样必须原子保留原讲义与原板书
                def fail_on_storyboard(*, scene: str = "", **_kwargs) -> str:
                    if scene.startswith("generate_note"):
                        return "# 新笔记但分镜将失败"
                    raise RuntimeError("模拟分镜 JSON 崩溃")

                with (
                    patch.object(config.settings, "UPLOAD_DIR", upload_dir),
                    patch.object(
                        task_route,
                        "extract_courseware_text_from_path",
                        return_value="## 第 1 页\n新课件内容",
                    ),
                    patch.object(audio_processing, "llm_complete", side_effect=fail_on_storyboard),
                ):
                    res_b = client.post(
                        f"/api/tasks/{task_id}/materials",
                        data={"mode": "reorganize"},
                        files=[("ppt_file", ("late2.pptx", b"PK\x03\x04pptx2", "application/octet-stream"))],
                    )
                    self.assertEqual(res_b.status_code, 502)

                with session_factory() as db:
                    row = db.get(Task, task_id)
                    assert row is not None
                    self.assertEqual(row.status, "completed")
                    self.assertEqual(row.result, orig_result)
                    self.assertEqual(row.storyboard, orig_storyboard)

                self.assertEqual(list(upload_dir.iterdir()), [])
            finally:
                engine.dispose()

    def test_04_invalid_inputs_return_4xx_with_zero_temp_file_residue(self) -> None:
        """④ 非法扩展名 / 空文件 / 不存在 task_id / 非 completed 态 / 非法 mode 均返回清晰 4xx 且零临时文件残留。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            client, session_factory, engine, upload_dir = self._build_env(tmp_dir)
            try:
                completed_id, _, _ = self._seed_completed_task(session_factory, status="completed")
                processing_id, _, _ = self._seed_completed_task(session_factory, status="processing")

                with patch.object(config.settings, "UPLOAD_DIR", upload_dir):
                    # 1. 不存在的 task_id
                    r_missing = client.post(
                        "/api/tasks/99999/materials",
                        data={"mode": "append_only"},
                        files=[("images", ("a.png", b"\x89PNGdata", "image/png"))],
                    )
                    self.assertEqual(r_missing.status_code, 404)

                    # 2. 非法课件扩展名
                    r_bad_ppt = client.post(
                        f"/api/tasks/{completed_id}/materials",
                        data={"mode": "append_only"},
                        files=[("ppt_file", ("malware.exe", b"MZ...", "application/octet-stream"))],
                    )
                    self.assertEqual(r_bad_ppt.status_code, 400)

                    # 3. 非法图片扩展名
                    r_bad_img = client.post(
                        f"/api/tasks/{completed_id}/materials",
                        data={"mode": "append_only"},
                        files=[("images", ("vector.svg", b"<svg/>", "image/svg+xml"))],
                    )
                    self.assertEqual(r_bad_img.status_code, 400)

                    # 4. 空文件（0 字节）
                    r_empty_ppt = client.post(
                        f"/api/tasks/{completed_id}/materials",
                        data={"mode": "append_only"},
                        files=[("ppt_file", ("empty.pdf", b"", "application/pdf"))],
                    )
                    self.assertEqual(r_empty_ppt.status_code, 400)

                    r_empty_img = client.post(
                        f"/api/tasks/{completed_id}/materials",
                        data={"mode": "append_only"},
                        files=[("images", ("empty.jpg", b"", "image/jpeg"))],
                    )
                    self.assertEqual(r_empty_img.status_code, 400)

                    # 5. 未提供任何文件
                    r_none = client.post(
                        f"/api/tasks/{completed_id}/materials",
                        data={"mode": "append_only"},
                    )
                    self.assertEqual(r_none.status_code, 400)

                    # 6. 非法 mode
                    r_mode = client.post(
                        f"/api/tasks/{completed_id}/materials",
                        data={"mode": "overwrite_all"},
                        files=[("images", ("ok.png", b"\x89PNGok", "image/png"))],
                    )
                    self.assertEqual(r_mode.status_code, 400)

                    # 7. 未完成任务
                    r_not_done = client.post(
                        f"/api/tasks/{processing_id}/materials",
                        data={"mode": "append_only"},
                        files=[("images", ("ok.png", b"\x89PNGok", "image/png"))],
                    )
                    self.assertEqual(r_not_done.status_code, 400)

                self.assertEqual(list(upload_dir.iterdir()), [])
            finally:
                engine.dispose()

    def test_05_consecutive_appends_accumulate_in_order_without_overwriting(self) -> None:
        """⑤ 同一课程连续两次追加 PPT 与图片，内容按序累加且绝不互相覆盖。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            client, session_factory, engine, upload_dir = self._build_env(tmp_dir)
            try:
                task_id, _, _ = self._seed_completed_task(session_factory)

                def fake_extract(path: Path, filename: str | None = None) -> str:
                    return f"## 课件正文 {filename}"

                def fake_vision(images: list[tuple[Path, str]]) -> str:
                    return "\n\n".join(
                        f"【图片 {i}｜{fname}】\n板书内容-{fname}"
                        for i, (_, fname) in enumerate(images, start=1)
                    )

                with (
                    patch.object(config.settings, "UPLOAD_DIR", upload_dir),
                    patch.object(task_route, "extract_courseware_text_from_path", side_effect=fake_extract),
                    patch.object(task_route, "parse_images", side_effect=fake_vision),
                ):
                    r1 = client.post(
                        f"/api/tasks/{task_id}/materials",
                        data={"mode": "append_only"},
                        files=[
                            ("ppt_file", ("week1.pptx", b"PK1", "application/octet-stream")),
                            ("images", ("board_first.jpg", b"\xff\xd8first", "image/jpeg")),
                        ],
                    )
                    self.assertEqual(r1.status_code, 200, r1.text)

                    r2 = client.post(
                        f"/api/tasks/{task_id}/materials",
                        data={"mode": "append_only"},
                        files=[
                            ("ppt_file", ("week2.pdf", b"%PDF2", "application/pdf")),
                            ("images", ("board_second.png", b"\x89PNGsecond", "image/png")),
                        ],
                    )
                    self.assertEqual(r2.status_code, 200, r2.text)

                    with session_factory() as db:
                        row = db.get(Task, task_id)
                        assert row is not None
                        ppt_ctx = row.ppt_context or ""
                        img_ctx = row.image_context or ""
                        self.assertIn("week1.pptx", ppt_ctx)
                        self.assertIn("week2.pdf", ppt_ctx)
                        self.assertLess(ppt_ctx.index("week1.pptx"), ppt_ctx.index("week2.pdf"))
                        self.assertIn("board_first.jpg", img_ctx)
                        self.assertIn("board_second.png", img_ctx)
                        self.assertLess(
                            img_ctx.index("board_first.jpg"),
                            img_ctx.index("board_second.png"),
                        )

                    list_res = client.get(f"/api/tasks/{task_id}/materials")
                    self.assertEqual(list_res.status_code, 200, list_res.text)
                    listing = list_res.json()
                    self.assertEqual(listing["materials_summary"]["ppt_count"], 2)
                    self.assertEqual(listing["materials_summary"]["image_count"], 2)
                    self.assertEqual(listing["materials_summary"]["total_count"], 4)
                    filenames = [item["filename"] for item in listing["materials"]]
                    self.assertEqual(
                        filenames,
                        ["week1.pptx", "board_first.jpg", "week2.pdf", "board_second.png"],
                    )
            finally:
                engine.dispose()

    def test_06_legacy_db_idempotent_column_migration_and_legacy_summary(self) -> None:
        """⑥ 旧库无 materials_meta 列时，ensure_task_columns 幂等补齐且兼容旧任务已附资料展示。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            db_path = Path(tmp_dir) / "legacy.db"
            engine = create_engine(f"sqlite:///{db_path}", connect_args={"check_same_thread": False})
            try:
                with engine.begin() as conn:
                    conn.execute(
                        text(
                            """
                            CREATE TABLE tasks (
                                id INTEGER PRIMARY KEY,
                                filename VARCHAR(255) NOT NULL,
                                filepath VARCHAR(512) NOT NULL,
                                filepaths TEXT,
                                subject VARCHAR(128) NOT NULL DEFAULT '通用课程',
                                ppt_context TEXT,
                                storyboard TEXT,
                                status VARCHAR(32) NOT NULL DEFAULT 'completed',
                                progress INTEGER NOT NULL DEFAULT 100,
                                status_message VARCHAR(255),
                                result TEXT,
                                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
                            )
                            """
                        )
                    )
                    conn.execute(
                        text(
                            """
                            INSERT INTO tasks (id, filename, filepath, subject, ppt_context, status, progress, result)
                            VALUES (1, 'old.mp3', 'uploads/old.mp3', '高数', '旧课件极限定义', 'completed', 100, '# 旧笔记')
                            """
                        )
                    )

                database.ensure_task_columns(engine)
                database.ensure_task_columns(engine)  # 二次执行幂等校验
                cols = {col["name"] for col in inspect(engine).get_columns("tasks")}
                self.assertIn("materials_meta", cols)
                self.assertIn("image_context", cols)

                testing_session = sessionmaker(bind=engine, autocommit=False, autoflush=False)
                app = FastAPI()
                app.include_router(task_route.router, prefix="/api")

                def override_get_db():
                    db = testing_session()
                    try:
                        yield db
                    finally:
                        db.close()

                app.dependency_overrides[database.get_db] = override_get_db
                client = TestClient(app)

                detail_res = client.get("/api/task/1")
                self.assertEqual(detail_res.status_code, 200, detail_res.text)
                detail = detail_res.json()
                self.assertEqual(detail["materials_summary"]["ppt_count"], 1)
                self.assertGreater(detail["materials_summary"]["ppt_chars"], 0)
                self.assertEqual(len(detail["materials"]), 1)
                self.assertEqual(detail["materials"][0]["kind"], "ppt")
            finally:
                engine.dispose()


if __name__ == "__main__":
    unittest.main()
