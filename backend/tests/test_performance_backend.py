"""后端性能优化回归单测：冷启动懒加载守门、安全幂等 SQL 索引与列投影契约核验。

全程使用 tempfile.TemporaryDirectory() 独立临时 SQLite，0 真实外部 API 调用，不触碰生产 backend/app.db。
"""

from __future__ import annotations

import json
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import event, inspect
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import config, database, main  # noqa: E402
from app.api.routes import task as task_route  # noqa: E402
from app.models.exam import Exam, MistakeRecord  # noqa: E402
from app.models.folder import Folder  # noqa: E402
from app.models.task import Task  # noqa: E402

FORBIDDEN_COLD_START_MODULES = (
    "dashscope",
    "google.genai",
    "openai",
    "pptx",
    "pdfplumber",
    "PyPDF2",
    "lxml",
    "PIL",
    "aiohttp",
    "requests",
    "httpx",
)

HEAVY_TASK_TEXT_COLUMNS = (
    "transcribed_text",
    "asr_chunks",
    "storyboard",
    "ppt_context",
    "image_context",
)


class ColdStartLazyImportTestCase(unittest.TestCase):
    """子进程冷启动懒加载守门：确保 import app.main 零拉入重型 SDK 与文档解析库。"""

    def test_import_app_main_loads_zero_heavy_modules(self) -> None:
        probe_code = (
            "import json, sys; "
            "import app.main; "
            "from app.services import llm_service, tts_service; "
            "assert llm_service.get_active_provider_name() in {'gemini', 'deepseek'}; "
            "assert llm_service.get_active_vision_provider_name() in {'gemini', 'dashscope'}; "
            "assert bool(llm_service.get_active_gemini_model()); "
            "assert llm_service._is_retryable_error(TimeoutError('t')) is True; "
            "assert llm_service._is_retryable_error(llm_service.LLMConfigError('c')) is False; "
            "assert tts_service.get_tts_info()['voice'] == tts_service.DEFAULT_VOICE; "
            "assert tts_service.is_tts_text_usable('指针与数组讲解') is True; "
            f"forbidden = {list(FORBIDDEN_COLD_START_MODULES)!r}; "
            "loaded = [m for m in forbidden if m in sys.modules]; "
            "print(json.dumps({'loaded': loaded, 'module_count': len(sys.modules)}))"
        )
        completed = subprocess.run(
            [sys.executable, "-c", probe_code],
            cwd=str(BACKEND_DIR),
            capture_output=True,
            text=True,
            check=False,
            timeout=30,
        )
        self.assertEqual(
            completed.returncode,
            0,
            f"子进程 import app.main 失败:\nSTDOUT:\n{completed.stdout}\nSTDERR:\n{completed.stderr}",
        )
        last_line = completed.stdout.strip().splitlines()[-1]
        payload = json.loads(last_line)
        self.assertEqual(
            payload["loaded"],
            [],
            f"冷启动检测到未延迟加载的重型模块：{payload['loaded']}",
        )
        self.assertLess(
            payload["module_count"],
            1200,
            f"冷启动加载模块数过高：{payload['module_count']}",
        )


class SafeIdempotentIndexesTestCase(unittest.TestCase):
    """验证旧库安全幂等补齐全部高频索引，兼容 SQLite/PostgreSQL 且异常不崩服。"""

    def test_ensure_performance_indexes_idempotent_on_legacy_sqlite(self) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            db_path = Path(tmp_dir) / "legacy_no_indexes.db"
            raw_conn = sqlite3.connect(db_path)
            try:
                raw_conn.executescript(
                    """
                    CREATE TABLE tasks (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        filename VARCHAR(255) NOT NULL,
                        filepath VARCHAR(512) NOT NULL,
                        subject VARCHAR(128) NOT NULL DEFAULT '通用课程',
                        folder_id INTEGER,
                        status VARCHAR(32) NOT NULL DEFAULT 'pending',
                        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                    CREATE TABLE folders (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name VARCHAR(64) NOT NULL,
                        sort_order INTEGER NOT NULL DEFAULT 0
                    );
                    CREATE TABLE mistake_records (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        task_id INTEGER,
                        subject VARCHAR(128) NOT NULL DEFAULT '通用课程',
                        question TEXT NOT NULL,
                        weight REAL NOT NULL DEFAULT 1.0,
                        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                    CREATE TABLE exams (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        title VARCHAR(255) NOT NULL,
                        exam_type VARCHAR(64) NOT NULL,
                        subject VARCHAR(128) NOT NULL DEFAULT '通用课程',
                        status VARCHAR(32) NOT NULL DEFAULT 'ready',
                        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                    CREATE TABLE rescue_packs (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        subject VARCHAR(128) NOT NULL DEFAULT '综合复习',
                        markdown_content TEXT NOT NULL,
                        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                    """
                )
                raw_conn.commit()
            finally:
                raw_conn.close()

            tmp_engine = database.create_db_engine(f"sqlite:///{db_path.as_posix()}")
            try:
                # 连续执行两次必须 100% 幂等且零异常
                database.ensure_performance_indexes(tmp_engine)
                database.ensure_performance_indexes(tmp_engine)

                insp = inspect(tmp_engine)
                indexes_by_table: dict[str, set[str]] = {}
                for idx_name, table_name, _columns in database.PERFORMANCE_INDEX_DEFINITIONS:
                    if table_name not in indexes_by_table:
                        indexes_by_table[table_name] = {
                            idx["name"] for idx in insp.get_indexes(table_name)
                        }
                    self.assertIn(
                        idx_name,
                        indexes_by_table[table_name],
                        f"表 {table_name} 缺少索引 {idx_name}",
                    )
            finally:
                tmp_engine.dispose()

    def test_ensure_performance_indexes_skips_missing_tables_or_ddl_errors_safely(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as tmp_dir:
            db_path = Path(tmp_dir) / "empty_and_partial.db"
            tmp_engine = database.create_db_engine(f"sqlite:///{db_path.as_posix()}")
            try:
                # 空库零表时不抛异常
                database.ensure_performance_indexes(tmp_engine)

                # 缺列旧表时不抛异常；含目标列的表即使遇到底层 SQLAlchemyError 也只打 warning，绝不阻断启动
                with tmp_engine.begin() as conn:
                    conn.exec_driver_sql(
                        "CREATE TABLE tasks (id INTEGER PRIMARY KEY, filename VARCHAR(255))"
                    )
                    conn.exec_driver_sql(
                        "CREATE TABLE folders (id INTEGER PRIMARY KEY, name VARCHAR(64), sort_order INTEGER)"
                    )
                database.ensure_performance_indexes(tmp_engine)

                with patch.object(
                    tmp_engine,
                    "begin",
                    side_effect=OperationalError("CREATE INDEX", {}, Exception("locked")),
                ) as mock_begin:
                    database.ensure_performance_indexes(tmp_engine)
                    self.assertGreaterEqual(mock_begin.call_count, 1)
            finally:
                tmp_engine.dispose()


class ProjectionContractRegressionTestCase(unittest.TestCase):
    """列投影接口契约回归测试：验证 JSON 字段 100% 兼容且 SQL 绝不读取超大文本列。"""

    def setUp(self) -> None:
        self._tmp_dir = tempfile.TemporaryDirectory()
        db_path = Path(self._tmp_dir.name) / "test_projection.db"
        self._engine = database.create_db_engine(f"sqlite:///{db_path.as_posix()}")
        database.Base.metadata.create_all(bind=self._engine)
        database.ensure_performance_indexes(self._engine)
        self._session_factory = sessionmaker(
            bind=self._engine, autocommit=False, autoflush=False
        )
        self._executed_sqls: list[str] = []

        def _capture_sql(_conn, _cursor, statement, _params, _context, _executemany):
            self._executed_sqls.append(str(statement))

        self._sql_listener = _capture_sql
        event.listen(self._engine, "before_cursor_execute", self._sql_listener)

        def override_get_db():
            db = self._session_factory()
            try:
                yield db
            finally:
                db.close()

        main.app.dependency_overrides[database.get_db] = override_get_db
        self._seed_fixture_data()

    def tearDown(self) -> None:
        main.app.dependency_overrides.pop(database.get_db, None)
        event.remove(self._engine, "before_cursor_execute", self._sql_listener)
        self._engine.dispose()
        self._tmp_dir.cleanup()

    def _reset_sql_log(self) -> None:
        self._executed_sqls.clear()

    def _seed_fixture_data(self) -> None:
        big_text = "超长逐字稿内容" * 5000
        big_storyboard = json.dumps(
            [{"segment_id": 1, "speech_intro": "导语" * 500}],
            ensure_ascii=False,
        )
        with self._session_factory() as db:
            folder_c = Folder(name="C语言", icon="code", description="核心课程", sort_order=0)
            folder_math = Folder(name="高数", icon="book", description="数学", sort_order=1)
            db.add_all([folder_c, folder_math])
            db.flush()
            self.folder_c_id = folder_c.id
            self.folder_math_id = folder_math.id

            favs_t1 = [
                {
                    "favorite_id": "fav-course-1",
                    "task_id": 1,
                    "segment_id": 0,
                    "title": "C语言指针精讲",
                    "custom_name": "C语言指针精讲",
                    "subject": "C语言",
                    "course_name": "C语言-指针与内存",
                    "favorite_type": "course",
                    "folder_id": folder_c.id,
                    "folder_name": "C语言",
                    "board_content": "指针笔记摘要",
                    "saved_at": "2026-12-10T10:00:00+00:00",
                },
                {
                    "favorite_id": "fav-board-1",
                    "task_id": 1,
                    "segment_id": 2,
                    "title": "野指针陷阱板书",
                    "custom_name": "野指针陷阱板书",
                    "subject": "C语言",
                    "course_name": "C语言-指针与内存",
                    "favorite_type": "board",
                    "folder_id": None,
                    "folder_name": "未分类",
                    "html_code": "<div>*p</div>",
                    "saved_at": "2026-12-10T11:00:00+00:00",
                },
            ]
            wrongs_t1 = [
                {
                    "question": "关于野指针释放后置 NULL 的作用？",
                    "options": ["A. 避免悬空引用", "B. 释放更多内存", "C. 加速编译", "D. 无作用"],
                    "correct_answer": "A",
                    "chosen_answer": "B",
                    "topic": "指针安全",
                    "segment_id": 2,
                    "subject": "C语言",
                    "created_at": "2026-12-10T12:00:00+00:00",
                }
            ]

            task_ready = Task(
                filename="c_pointer.mp3",
                filepath="uploads/c_pointer.mp3",
                subject="C语言",
                course_name="C语言-指针与内存",
                folder_id=folder_c.id,
                ppt_context="PPT-" + big_text,
                image_context="IMG-" + big_text,
                transcribed_text=big_text,
                asr_chunks=json.dumps({"completed": True, "total_chunks": 2}),
                storyboard=big_storyboard,
                status="completed",
                progress=100,
                result="## 指针与内存\n详细推导",
                favorites=json.dumps(favs_t1, ensure_ascii=False),
                wrong_questions=json.dumps(wrongs_t1, ensure_ascii=False),
                mindmap_data="# C语言\n  - 指针",
            )
            # 悬空 folder_id（目标文件夹不存在）且已完成无导图 -> folder_id 应返 None，mindmap_status 应为 idle
            task_orphan_folder = Task(
                filename="math_limit.mp3",
                filepath="uploads/math_limit.mp3",
                subject="高数",
                course_name="高数-极限",
                folder_id=99999,
                transcribed_text=big_text,
                storyboard=big_storyboard,
                status="completed",
                progress=100,
                result="## 极限定义\n详细笔记",
                mindmap_data=None,
            )
            task_pending = Task(
                filename="draft.mp3",
                filepath="uploads/draft.mp3",
                subject="通用课程",
                status="processing",
                progress=40,
                result="",
                mindmap_data="",
            )
            db.add_all([task_ready, task_orphan_folder, task_pending])
            db.flush()
            self.task_ready_id = task_ready.id
            self.task_orphan_id = task_orphan_folder.id
            self.task_pending_id = task_pending.id

            big_questions = json.dumps(
                [
                    {
                        "id": idx,
                        "question": f"大题干 {idx} " + ("内容" * 400),
                        "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                        "correct_answer": "A",
                    }
                    for idx in range(1, 11)
                ],
                ensure_ascii=False,
            )
            exam = Exam(
                title="C语言 · 期末考试（10 题）",
                exam_type="期末考试",
                subject="C语言",
                task_ids=json.dumps([task_ready.id]),
                questions_json=big_questions,
                status="ready",
                total_count=10,
            )
            db.add(exam)
            db.commit()

    def _assert_no_heavy_task_columns_in_sql(self, endpoint_name: str) -> None:
        task_selects = [
            sql.lower()
            for sql in self._executed_sqls
            if "from tasks" in sql.lower()
        ]
        self.assertTrue(task_selects, f"{endpoint_name} 未观测到 tasks 查询")
        for sql in task_selects:
            for col in HEAVY_TASK_TEXT_COLUMNS:
                self.assertNotIn(
                    col,
                    sql,
                    f"{endpoint_name} SQL 不应读取大文本列 {col}：{sql}",
                )

    def test_all_list_endpoints_preserve_contract_and_avoid_heavy_columns(self) -> None:
        with patch.object(config.settings, "ACCESS_TOKEN", ""), patch.object(
            main, "warmup_tts_connection_async"
        ):
            with TestClient(main.app) as client:
                # 1) GET /api/health：O(1) 零 DB 查询
                self._reset_sql_log()
                health_res = client.get("/api/health")
                self.assertEqual(health_res.status_code, 200)
                health_json = health_res.json()
                self.assertEqual(health_json["status"], "ok")
                self.assertIn("llm_provider", health_json)
                self.assertIn("vision_provider", health_json)
                self.assertIn("gemini_model", health_json)
                self.assertEqual(self._executed_sqls, [])

                # 2) GET /api/tasks：单次外连接列投影，零大文本列读取，字段契约 100% 一致
                self._reset_sql_log()
                tasks_res = client.get("/api/tasks?limit=20")
                self.assertEqual(tasks_res.status_code, 200)
                tasks_data = tasks_res.json()
                self.assertEqual(len(tasks_data), 3)
                expected_task_keys = {
                    "task_id",
                    "filename",
                    "subject",
                    "course_name",
                    "folder_id",
                    "folder_name",
                    "is_course_favorited",
                    "status",
                    "has_result",
                    "has_mindmap",
                    "mindmap_status",
                    "created_at",
                }
                for item in tasks_data:
                    self.assertEqual(set(item.keys()), expected_task_keys)

                by_id = {item["task_id"]: item for item in tasks_data}
                self.assertEqual(by_id[self.task_ready_id]["folder_id"], self.folder_c_id)
                self.assertEqual(by_id[self.task_ready_id]["folder_name"], "C语言")
                self.assertTrue(by_id[self.task_ready_id]["is_course_favorited"])
                self.assertTrue(by_id[self.task_ready_id]["has_result"])
                self.assertTrue(by_id[self.task_ready_id]["has_mindmap"])
                self.assertEqual(by_id[self.task_ready_id]["mindmap_status"], "ready")

                # 悬空 folder_id 仍必须返回 None，无导图的已完成任务返回 idle
                self.assertIsNone(by_id[self.task_orphan_id]["folder_id"])
                self.assertIsNone(by_id[self.task_orphan_id]["folder_name"])
                self.assertFalse(by_id[self.task_orphan_id]["is_course_favorited"])
                self.assertTrue(by_id[self.task_orphan_id]["has_result"])
                self.assertFalse(by_id[self.task_orphan_id]["has_mindmap"])
                self.assertEqual(by_id[self.task_orphan_id]["mindmap_status"], "idle")

                # 处理中任务返回 pending
                self.assertFalse(by_id[self.task_pending_id]["has_result"])
                self.assertFalse(by_id[self.task_pending_id]["has_mindmap"])
                self.assertEqual(by_id[self.task_pending_id]["mindmap_status"], "pending")

                self._assert_no_heavy_task_columns_in_sql("GET /api/tasks")
                self.assertEqual(
                    len(self._executed_sqls),
                    1,
                    f"GET /api/tasks 应合并为单次 SQL 查询，实际执行 {len(self._executed_sqls)} 条",
                )

                # 3) GET /api/folders：仅查 Task.favorites 单列
                self._reset_sql_log()
                folders_res = client.get("/api/folders")
                self.assertEqual(folders_res.status_code, 200)
                folders_json = folders_res.json()
                self.assertEqual(folders_json["total_favorites"], 2)
                self.assertEqual(folders_json["uncategorized_count"], 1)
                c_folder = next(
                    f for f in folders_json["folders"] if f["id"] == self.folder_c_id
                )
                self.assertEqual(c_folder["item_count"], 1)
                self.assertEqual(c_folder["course_count"], 1)
                self.assertEqual(c_folder["board_count"], 0)
                self._assert_no_heavy_task_columns_in_sql("GET /api/folders")

                # 4) GET /api/favorites：列投影 + 筛选 + 字段完整
                self._reset_sql_log()
                favs_res = client.get("/api/favorites")
                self.assertEqual(favs_res.status_code, 200)
                favs_data = favs_res.json()
                self.assertEqual(len(favs_data), 2)
                self.assertEqual(favs_data[0]["favorite_id"], "fav-board-1")
                self.assertEqual(favs_data[0]["folder_name"], "未分类")
                self.assertEqual(favs_data[0]["filename"], "c_pointer.mp3")
                self.assertEqual(favs_data[0]["task_subject"], "C语言")
                self.assertEqual(favs_data[1]["favorite_id"], "fav-course-1")
                self.assertEqual(favs_data[1]["folder_id"], self.folder_c_id)
                self._assert_no_heavy_task_columns_in_sql("GET /api/favorites")

                # 5) GET /api/wrong_questions：列投影 + 字段完整
                self._reset_sql_log()
                wrongs_res = client.get("/api/wrong_questions")
                self.assertEqual(wrongs_res.status_code, 200)
                wrongs_data = wrongs_res.json()
                self.assertEqual(len(wrongs_data), 1)
                self.assertEqual(wrongs_data[0]["task_id"], self.task_ready_id)
                self.assertEqual(wrongs_data[0]["filename"], "c_pointer.mp3")
                self.assertEqual(wrongs_data[0]["subject"], "C语言")
                self.assertIn("wrong_id", wrongs_data[0])
                self._assert_no_heavy_task_columns_in_sql("GET /api/wrong_questions")

                # 6) GET /api/exams：defer(Exam.questions_json) 跳过巨型题干 JSON
                self._reset_sql_log()
                exams_res = client.get("/api/exams")
                self.assertEqual(exams_res.status_code, 200)
                exams_data = exams_res.json()
                self.assertEqual(len(exams_data), 1)
                self.assertEqual(exams_data[0]["total_count"], 10)
                self.assertNotIn("questions", exams_data[0])
                exam_sqls = [
                    sql.lower() for sql in self._executed_sqls if "from exams" in sql.lower()
                ]
                self.assertTrue(exam_sqls)
                for sql in exam_sqls:
                    self.assertNotIn("questions_json", sql)

                # 7) GET /api/mistakes：回填旧错题时仅查 Task(id, subject, wrong_questions)
                self._reset_sql_log()
                mistakes_res = client.get("/api/mistakes")
                self.assertEqual(mistakes_res.status_code, 200)
                mistakes_data = mistakes_res.json()
                self.assertEqual(len(mistakes_data), 1)
                self.assertEqual(mistakes_data[0]["subject"], "C语言")
                self.assertEqual(mistakes_data[0]["wrong_count"], 1)
                self._assert_no_heavy_task_columns_in_sql("GET /api/mistakes")

                # 8) PATCH/DELETE /api/favorites 与 DELETE /api/folders 均不加载大文本列
                self._reset_sql_log()
                upd_res = client.patch(
                    "/api/favorites/fav-board-1",
                    json={"custom_name": "野指针板书V2", "folder_id": self.folder_math_id},
                )
                self.assertEqual(upd_res.status_code, 200)
                self.assertEqual(upd_res.json()["favorite"]["custom_name"], "野指针板书V2")
                self._assert_no_heavy_task_columns_in_sql("PATCH /api/favorites")

                self._reset_sql_log()
                del_folder_res = client.delete(f"/api/folders/{self.folder_math_id}")
                self.assertEqual(del_folder_res.status_code, 200)
                self.assertEqual(del_folder_res.json()["released_items"], 1)
                self._assert_no_heavy_task_columns_in_sql("DELETE /api/folders")

                self._reset_sql_log()
                del_fav_res = client.delete("/api/favorites/fav-board-1")
                self.assertEqual(del_fav_res.status_code, 200)
                self.assertTrue(del_fav_res.json()["deleted"])
                self._assert_no_heavy_task_columns_in_sql("DELETE /api/favorites")

    def test_mock_task_cache_hits_and_invalidates_on_file_change(self) -> None:
        """验证 /api/mock_task 基于 (mtime_ns, size) 命中缓存、防污染且文件变更自动失效。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            mock_file = Path(tmp_dir) / "mock_data.json"
            mock_v1 = {
                "task_id": 0,
                "filename": "demo_v1.mp3",
                "subject": "C语言",
                "course_name": "C语言-指针入门",
                "result": "## 第一节\n指针定义",
                "storyboard": [{"segment_id": 1, "speech_intro": "欢迎"}],
            }
            mock_file.write_text(json.dumps(mock_v1, ensure_ascii=False), encoding="utf-8")

            with patch.object(task_route, "MOCK_DATA_PATH", mock_file), patch.object(
                task_route, "_MOCK_TASK_CACHE_KEY", None
            ), patch.object(
                task_route, "_MOCK_TASK_CACHE_BASE", None
            ), patch.object(
                task_route,
                "build_static_mindmap_from_notes",
                wraps=task_route.build_static_mindmap_from_notes,
            ) as mock_build_mindmap:
                res1 = task_route.get_mock_task()
                res2 = task_route.get_mock_task()
                self.assertEqual(mock_build_mindmap.call_count, 1)
                self.assertEqual(res1["filename"], "demo_v1.mp3")
                self.assertEqual(res2["filename"], "demo_v1.mp3")
                self.assertIn("created_at", res1)
                self.assertIsNot(res1, res2)

                # 调用方篡改返回字典顶层键不会污染缓存
                res1["filename"] = "mutated_by_caller"
                res3 = task_route.get_mock_task()
                self.assertEqual(res3["filename"], "demo_v1.mp3")
                self.assertEqual(mock_build_mindmap.call_count, 1)

                # 文件内容变化导致 size/mtime_ns 改变，自动重新解析并刷新缓存
                mock_v2 = {
                    **mock_v1,
                    "filename": "demo_v2_updated.mp3",
                    "result": "## 第二节\n动态内存管理与指针运算详解",
                }
                mock_file.write_text(json.dumps(mock_v2, ensure_ascii=False), encoding="utf-8")
                res4 = task_route.get_mock_task()
                self.assertEqual(res4["filename"], "demo_v2_updated.mp3")
                self.assertEqual(mock_build_mindmap.call_count, 2)


if __name__ == "__main__":
    unittest.main()
