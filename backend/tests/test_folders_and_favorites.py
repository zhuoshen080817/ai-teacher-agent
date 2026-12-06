"""收藏夹商业化重构单元测试：AI 课程命名、智能分类文件夹与全链路接口（全本地 Mock，零真实 API 调用）。"""

from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from sqlalchemy import create_engine, inspect
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import database  # noqa: E402
from app.api.routes.favorites import (  # noqa: E402
    FavoriteCreateRequest,
    FavoriteUpdateRequest,
    create_favorite,
    list_favorites,
    update_favorite,
)
from app.api.routes.folders import (  # noqa: E402
    FolderCreateRequest,
    FolderRecommendRequest,
    FolderUpdateRequest,
    create_folder,
    delete_folder,
    list_folders,
    recommend_favorite_folder,
    update_folder,
)
from app.api.routes.task import get_task, list_tasks  # noqa: E402
from app.database import Base  # noqa: E402
from app.models.folder import Folder  # noqa: E402
from app.models.task import Task  # noqa: E402
from app.services.folder_service import (  # noqa: E402
    extract_course_name_from_notes,
    recommend_folder_for_content,
    sanitize_course_name,
)


class FoldersAndFavoritesTestCase(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine(
            "sqlite:///:memory:", connect_args={"check_same_thread": False}
        )
        Base.metadata.create_all(bind=self.engine)
        self.Session = sessionmaker(
            bind=self.engine, autocommit=False, autoflush=False
        )

    def tearDown(self) -> None:
        self.engine.dispose()

    def test_ai_course_naming_and_anti_task_number_guard(self) -> None:
        """验证 AI 课程命名格式及严厉拦截“任务26”等编号兜底。"""
        self.assertEqual(sanitize_course_name("任务26"), "")
        self.assertEqual(sanitize_course_name("task_12"), "")
        self.assertEqual(sanitize_course_name("录音-20261205.wav"), "")
        self.assertEqual(
            sanitize_course_name("课程名称：《C语言-指针与数组》"),
            "C语言-指针与数组",
        )

        notes = "## 动态内存与二级指针\n讲解 malloc/free 与指针数组常见陷阱。"
        with patch(
            "app.services.folder_service.llm_complete",
            return_value="C语言-指针与数组",
        ):
            name = extract_course_name_from_notes(
                notes=notes, subject="C语言", filename="record_01.wav"
            )
            self.assertEqual(name, "C语言-指针与数组")

        # 若 LLM 返回禁用的“任务26”，自动触发 Markdown 标题启发式兜底
        with patch(
            "app.services.folder_service.llm_complete",
            return_value="任务26",
        ):
            fallback_name = extract_course_name_from_notes(
                notes=notes, subject="C语言", filename="20261205_rec.wav"
            )
            self.assertNotIn("任务26", fallback_name)
            self.assertIn("动态内存与二级指针", fallback_name)

    def test_ai_folder_recommendation_matches_aliases_and_suggests_new(self) -> None:
        """验证 AI 分类 Prompt、现有文件夹匹配、简称归一化与新建文件夹建议。"""
        with self.Session() as db:
            f_math = create_folder(FolderCreateRequest(name="高数"), db=db)
            f_c = create_folder(FolderCreateRequest(name="C语言"), db=db)
            create_folder(FolderCreateRequest(name="英语"), db=db)

            captured_prompts: list[str] = []

            def fake_llm_c(**kwargs: object) -> str:
                captured_prompts.append(str(kwargs.get("prompt") or ""))
                return json.dumps(
                    {
                        "matched_existing": True,
                        "folder_name": "C语言",
                        "reason": "指针与内存属于 C语言核心专题",
                        "suggested_title": "C语言-指针与内存",
                    },
                    ensure_ascii=False,
                )

            with patch(
                "app.services.folder_service.llm_complete",
                side_effect=fake_llm_c,
            ):
                rec = recommend_folder_for_content(
                    db,
                    content_title="指针与内存",
                    content_summary="指针解引用与内存地址",
                    subject="C语言",
                    favorite_type="board",
                )

            self.assertEqual(len(captured_prompts), 1)
            self.assertIn("用户现有文件夹：[高数, C语言, 英语]", captured_prompts[0])
            self.assertIn("指针与内存", captured_prompts[0])
            self.assertIn(
                "请判断它应该放入哪个文件夹。如果不匹配任何一个，请建议创建一个新文件夹名。",
                captured_prompts[0],
            )
            self.assertTrue(rec["matched_existing"])
            self.assertFalse(rec["is_new_folder"])
            self.assertEqual(rec["folder_id"], f_c["id"])
            self.assertEqual(rec["folder_name"], "C语言")
            self.assertEqual(rec["suggested_title"], "C语言-指针与内存")

            # 同义简称归一化：已有“高数”，LLM 输出“高等数学”应命中“高数”
            with patch(
                "app.services.folder_service.llm_complete",
                return_value=json.dumps(
                    {
                        "matched_existing": True,
                        "folder_name": "高等数学",
                        "reason": "微积分属于高数课程",
                        "suggested_title": "高数-中值定理",
                    },
                    ensure_ascii=False,
                ),
            ):
                rec_math = recommend_folder_for_content(
                    db,
                    content_title="拉格朗日中值定理",
                    subject="高等数学",
                    favorite_type="course",
                )
                self.assertTrue(rec_math["matched_existing"])
                self.assertEqual(rec_math["folder_id"], f_math["id"])
                self.assertEqual(rec_math["folder_name"], "高数")

            # 不匹配任何现有文件夹时建议新建
            with patch(
                "app.services.folder_service.llm_complete",
                return_value=json.dumps(
                    {
                        "matched_existing": False,
                        "folder_name": "数据结构",
                        "reason": "红黑树属于数据结构与算法",
                        "suggested_title": "数据结构-红黑树旋转",
                    },
                    ensure_ascii=False,
                ),
            ):
                rec_new = recommend_folder_for_content(
                    db,
                    content_title="红黑树左旋与右旋",
                    subject="数据结构",
                    favorite_type="board",
                )
                self.assertFalse(rec_new["matched_existing"])
                self.assertTrue(rec_new["is_new_folder"])
                self.assertIsNone(rec_new["folder_id"])
                self.assertEqual(rec_new["folder_name"], "数据结构")

            # LLM 故障兜底仍能正常工作
            with patch(
                "app.services.folder_service.llm_complete",
                side_effect=RuntimeError("network timeout"),
            ):
                rec_fallback = recommend_folder_for_content(
                    db,
                    content_title="数组指针辨析",
                    subject="C语言",
                    favorite_type="board",
                )
                self.assertTrue(rec_fallback["matched_existing"])
                self.assertEqual(rec_fallback["folder_id"], f_c["id"])

    def test_course_and_board_favorites_folder_crud_and_rename_move(self) -> None:
        """验证整门课收藏、单页板书收藏、原子新建文件夹、重命名移动及删除安全释放。"""
        with self.Session() as db:
            task = Task(
                filename="rec_01.wav",
                filepath="uploads/rec_01.wav",
                subject="C语言",
                course_name="C语言-指针与数组",
                status="completed",
                progress=100,
                result="## 指针与数组\n详细推导 `*p` 与 `a[i]`。",
                storyboard=json.dumps(
                    [{"segment_id": 1, "speech_intro": "导语"}],
                    ensure_ascii=False,
                ),
            )
            db.add(task)
            db.commit()
            db.refresh(task)

            # 1. 新建文件夹 + 同名冲突检测
            sprint = create_folder(FolderCreateRequest(name="期末突击"), db=db)
            with self.assertRaises(HTTPException) as ctx:
                create_folder(FolderCreateRequest(name="期末突击"), db=db)
            self.assertEqual(ctx.exception.status_code, 409)

            # 2. 整门课收藏并原子新建文件夹“C语言”
            course_res = create_favorite(
                task.id,
                FavoriteCreateRequest(
                    favorite_type="course",
                    custom_name="C语言核心精讲（自命名）",
                    subject="C语言",
                    new_folder_name="C语言",
                ),
                db=db,
            )
            course_fav = course_res["favorite"]
            self.assertEqual(course_fav["favorite_type"], "course")
            self.assertEqual(course_fav["custom_name"], "C语言核心精讲（自命名）")
            self.assertEqual(course_fav["folder_name"], "C语言")
            self.assertEqual(course_fav["segment_count"], 1)

            # 校验 Task 列表与详情已同步 course_name、folder_name、is_course_favorited
            tasks_list = list_tasks(limit=10, db=db)
            self.assertEqual(len(tasks_list), 1)
            self.assertEqual(tasks_list[0]["course_name"], "C语言-指针与数组")
            self.assertEqual(tasks_list[0]["folder_name"], "C语言")
            self.assertTrue(tasks_list[0]["is_course_favorited"])

            detail = get_task(task.id, db=db)
            self.assertEqual(detail["course_name"], "C语言-指针与数组")
            self.assertTrue(detail["is_course_favorited"])

            # 3. 单页板书收藏放入“期末突击”
            board_res = create_favorite(
                task.id,
                FavoriteCreateRequest(
                    favorite_type="board",
                    segment_id=1,
                    custom_name="野指针避坑板书",
                    subject="C语言",
                    html_code="<div class='reveal-1'>*p</div>",
                    animation_trigger="reveal-1",
                    folder_id=int(sprint["id"]),
                ),
                db=db,
            )
            board_fav = board_res["favorite"]
            self.assertEqual(board_fav["favorite_type"], "board")
            self.assertEqual(board_fav["folder_id"], sprint["id"])

            # 4. 收藏项重命名并移动到另一个文件夹
            update_favorite(
                str(board_fav["favorite_id"]),
                FavoriteUpdateRequest(
                    custom_name="必考指针板书V2",
                    folder_id=int(course_fav["folder_id"]),
                ),
                db=db,
            )
            all_favs = list_favorites(
                folder_id=int(course_fav["folder_id"]),
                favorite_type=None,
                db=db,
            )
            self.assertEqual(len(all_favs), 2)
            self.assertIn(
                "必考指针板书V2",
                {str(item["custom_name"]) for item in all_favs},
            )

            # 5. 文件夹重命名与计数验证
            update_folder(
                int(sprint["id"]),
                FolderUpdateRequest(name="考前冲刺"),
                db=db,
            )
            folders_summary = list_folders(db=db)
            self.assertEqual(folders_summary["total_favorites"], 2)
            self.assertEqual(folders_summary["uncategorized_count"], 0)

            # 6. 推荐接口按 task_id 自动补全上下文
            with patch(
                "app.services.folder_service.llm_complete",
                return_value=json.dumps(
                    {
                        "matched_existing": True,
                        "folder_name": "C语言",
                        "reason": "匹配 C语言",
                        "suggested_title": "C语言-指针与数组",
                    },
                    ensure_ascii=False,
                ),
            ):
                rec_api = recommend_favorite_folder(
                    FolderRecommendRequest(
                        task_id=task.id, favorite_type="course"
                    ),
                    db=db,
                )
                self.assertEqual(rec_api["folder_name"], "C语言")

            # 7. 删除文件夹后，原有收藏项安全降级为“未分类”，不丢失数据
            del_res = delete_folder(int(course_fav["folder_id"]), db=db)
            self.assertTrue(del_res["deleted"])
            self.assertEqual(del_res["released_items"], 2)

            uncategorized_favs = list_favorites(
                folder_id=-1, favorite_type=None, db=db
            )
            self.assertEqual(len(uncategorized_favs), 2)
            for fav in uncategorized_favs:
                self.assertIsNone(fav["folder_id"])
                self.assertEqual(fav["folder_name"], "未分类")

            db.refresh(task)
            self.assertIsNone(task.folder_id)

    def test_legacy_tasks_table_migration_adds_course_name_and_folder_id(
        self,
    ) -> None:
        """验证旧版 tasks 表执行 ensure_task_columns 后安全补齐 course_name 与 folder_id。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            db_path = Path(tmp_dir) / "legacy_tasks.db"
            raw_conn = sqlite3.connect(db_path)
            try:
                raw_conn.executescript(
                    """
                    CREATE TABLE tasks (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        filename VARCHAR(255) NOT NULL,
                        filepath VARCHAR(512) NOT NULL,
                        subject VARCHAR(128) NOT NULL DEFAULT '通用课程',
                        status VARCHAR(32) NOT NULL DEFAULT 'completed',
                        progress INTEGER NOT NULL DEFAULT 100
                    );
                    INSERT INTO tasks (filename, filepath, subject)
                    VALUES ('old.wav', 'uploads/old.wav', '高数');
                    """
                )
                raw_conn.commit()
            finally:
                raw_conn.close()

            tmp_engine = create_engine(
                f"sqlite:///{db_path}", connect_args={"check_same_thread": False}
            )
            try:
                with patch.object(database, "engine", tmp_engine):
                    database.ensure_task_columns()
                cols = {
                    col["name"]
                    for col in inspect(tmp_engine).get_columns("tasks")
                }
                self.assertIn("course_name", cols)
                self.assertIn("folder_id", cols)
            finally:
                tmp_engine.dispose()


if __name__ == "__main__":
    unittest.main()
