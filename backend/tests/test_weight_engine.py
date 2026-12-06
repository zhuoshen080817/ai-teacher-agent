"""多维权重自适应出题与推荐引擎离线单元测试（全本地 Mock，零真实 API 调用）。"""

from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from sqlalchemy import create_engine, inspect
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app import database  # noqa: E402
from app.database import Base  # noqa: E402
from app.models.exam import Exam, MistakeRecord  # noqa: E402
from app.models.task import Task  # noqa: E402
from app.services.exam_service import (  # noqa: E402
    generate_exam_for_course,
    generate_mistake_practice_exam,
    grade_and_submit_exam,
    serialize_mistake,
)
from app.services.weak_point_service import analyze_weak_points  # noqa: E402
from app.services.weight_engine import (  # noqa: E402
    WEIGHT_ERROR_PRONE,
    WEIGHT_HARD_CORRECT,
    WEIGHT_MULTI_KP,
    WEIGHT_NORMAL,
    WEIGHT_NORMAL_WRONG,
    calculate_question_weight,
    fetch_top_weighted_records,
    record_question_attempt,
)


def _mock_llm_questions(count: int = 5) -> str:
    items = []
    for idx in range(1, count + 1):
        items.append(
            {
                "question": f"变式测试题 {idx}：考察 `*p++` 与指针偏移边界？",
                "options": [
                    "A. 先取 `*p` 再将 `p` 自增",
                    "B. 先将 `p` 自增再取值",
                    "C. 编译错误",
                    "D. 仅修改指向值",
                ],
                "correct_answer": "A",
                "explanation": "后缀 `++` 优先级高于解引用但返回原指针值，属于高频易错点。",
                "knowledge_point": "指针运算、运算符优先级",
                "knowledge_points": ["指针运算", "运算符优先级"],
                "difficulty": "难题",
                "is_hard": True,
                "is_error_prone": False,
                "source_record_id": idx if idx <= 2 else None,
            }
        )
    return json.dumps(items, ensure_ascii=False)


class WeightEngineTestCase(unittest.TestCase):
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

    def test_five_core_weight_rules(self) -> None:
        """验证 5 条多维权重排序与累加铁律。"""
        w_normal = calculate_question_weight()
        w_multi_kp = calculate_question_weight(knowledge_points_count=2)
        w_normal_wrong_once = calculate_question_weight(wrong_count=1)
        w_error_prone = calculate_question_weight(is_error_prone=True)
        w_hard_correct = calculate_question_weight(is_hard=True, correct_count=1)
        w_normal_wrong_twice = calculate_question_weight(wrong_count=2)
        w_normal_wrong_thrice = calculate_question_weight(wrong_count=3)
        w_hard_wrong = calculate_question_weight(is_hard=True, wrong_count=1)
        w_prone_wrong = calculate_question_weight(is_error_prone=True, wrong_count=1)
        w_both_wrong = calculate_question_weight(
            is_hard=True, is_error_prone=True, wrong_count=1
        )

        self.assertEqual(w_normal, WEIGHT_NORMAL)
        self.assertEqual(w_multi_kp, WEIGHT_MULTI_KP)
        self.assertEqual(w_normal_wrong_once, WEIGHT_NORMAL_WRONG)
        self.assertEqual(w_error_prone, WEIGHT_ERROR_PRONE)
        self.assertEqual(w_hard_correct, WEIGHT_HARD_CORRECT)

        # 规则 1：【难题做对】 > 【易错题】 > 【普通错题】
        self.assertGreater(w_hard_correct, w_error_prone)
        self.assertGreater(w_error_prone, w_normal_wrong_once)

        # 规则 2：【易错题】 > 【普通错题】
        self.assertGreater(w_error_prone, w_normal_wrong_once)

        # 规则 3：普通题累计做错 2 次，权重精确提升至与【难题做对】相等
        self.assertEqual(w_normal_wrong_twice, w_hard_correct)
        self.assertGreater(w_normal_wrong_thrice, w_normal_wrong_twice)
        self.assertLess(w_normal_wrong_thrice, w_hard_wrong)

        # 规则 4：【极端高危题】（难题或易错题做错）权重最高，处于第一优先级
        self.assertGreater(w_hard_wrong, w_normal_wrong_thrice)
        self.assertGreater(w_prone_wrong, w_normal_wrong_thrice)
        self.assertGreater(w_both_wrong, w_hard_wrong)
        self.assertGreaterEqual(w_hard_wrong, 10.0)
        self.assertGreaterEqual(w_prone_wrong, 10.0)

        # 规则 5：【多知识点题】排在特定类型之后，严格高于普通题
        self.assertGreater(w_multi_kp, w_normal)
        self.assertLess(w_multi_kp, w_normal_wrong_once)
        self.assertLess(w_multi_kp, w_error_prone)
        self.assertLess(w_multi_kp, w_hard_correct)

    def test_grade_submit_updates_all_weights_and_accumulates_mistakes(self) -> None:
        """验证交卷时无论对错均更新数据库权重与错/对次数，且错2次追平难题做对。"""
        questions = [
            {
                "id": 1,
                "question": "难题Q1：复杂指针链式推导",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "A",
                "explanation": "高阶指针推导",
                "knowledge_point": "指针",
                "knowledge_points": ["指针"],
                "difficulty": "难题",
                "is_hard": True,
                "is_error_prone": False,
            },
            {
                "id": 2,
                "question": "易错题Q2：宏定义副作用陷阱",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "B",
                "explanation": "宏替换不做优先级保护",
                "knowledge_point": "宏定义",
                "knowledge_points": ["宏定义"],
                "difficulty": "易错",
                "is_hard": False,
                "is_error_prone": True,
            },
            {
                "id": 3,
                "question": "普通题Q3：基础循环次数",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "C",
                "explanation": "循环条件",
                "knowledge_point": "循环",
                "knowledge_points": ["循环"],
                "difficulty": "普通",
                "is_hard": False,
                "is_error_prone": False,
            },
            {
                "id": 4,
                "question": "多知识点题Q4：结构体与动态内存结合",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "D",
                "explanation": "综合运用",
                "knowledge_point": "结构体、动态内存",
                "knowledge_points": ["结构体", "动态内存"],
                "difficulty": "中等",
                "is_hard": False,
                "is_error_prone": False,
            },
            {
                "id": 5,
                "question": "普通题Q5：整数除法",
                "options": ["A. 1", "B. 2", "C. 3", "D. 4"],
                "correct_answer": "A",
                "explanation": "整除截断",
                "knowledge_point": "运算符",
                "knowledge_points": ["运算符"],
                "difficulty": "普通",
                "is_hard": False,
                "is_error_prone": False,
            },
        ]

        with self.Session() as db:
            exam1 = Exam(
                title="C语言 · 单元测试（5 题）",
                exam_type="单元测试",
                subject="C语言",
                task_ids="[]",
                questions_json=json.dumps(questions, ensure_ascii=False),
                status="ready",
                total_count=5,
            )
            db.add(exam1)
            db.commit()
            db.refresh(exam1)

            # 1: 难题做对; 2: 易错题做错; 3: 普通题做错(第1次); 4: 多知识点做对; 5: 普通题做对
            result1 = grade_and_submit_exam(
                db,
                exam1,
                {"1": "A", "2": "A", "3": "A", "4": "D", "5": "A"},
            )
            self.assertEqual(result1["new_mistakes_count"], 2)
            self.assertEqual(len(result1["weight_updates"]), 5)

            top = fetch_top_weighted_records(db, subject="C语言", limit=10)
            by_q = {r.question: r for r in top}

            self.assertEqual(by_q["易错题Q2：宏定义副作用陷阱"].weight, 10.0)
            self.assertEqual(by_q["难题Q1：复杂指针链式推导"].weight, 6.0)
            self.assertEqual(by_q["难题Q1：复杂指针链式推导"].wrong_count, 0)
            self.assertEqual(by_q["难题Q1：复杂指针链式推导"].correct_count, 1)
            self.assertEqual(by_q["普通题Q3：基础循环次数"].weight, 3.0)
            self.assertEqual(by_q["普通题Q3：基础循环次数"].wrong_count, 1)
            self.assertEqual(by_q["多知识点题Q4：结构体与动态内存结合"].weight, 2.0)
            self.assertEqual(by_q["普通题Q5：整数除法"].weight, 1.0)

            # 第 2 次再做错 普通题Q3，权重应精确追平 难题做对 (6.0)
            exam2 = Exam(
                title="C语言 · 再测",
                exam_type="单元测试",
                subject="C语言",
                task_ids="[]",
                questions_json=json.dumps([questions[2]], ensure_ascii=False),
                status="ready",
                total_count=1,
            )
            db.add(exam2)
            db.commit()
            db.refresh(exam2)
            grade_and_submit_exam(db, exam2, {"3": "D"})

            q3_after = fetch_top_weighted_records(db, subject="C语言", limit=10)
            q3_rec = next(r for r in q3_after if r.question == "普通题Q3：基础循环次数")
            self.assertEqual(q3_rec.wrong_count, 2)
            self.assertEqual(q3_rec.weight, by_q["难题Q1：复杂指针链式推导"].weight)
            self.assertEqual(q3_rec.weight, 6.0)

    def test_practice_mistakes_pulls_top_weighted_including_hard_correct_and_prompts_llm(
        self,
    ) -> None:
        """验证变式推荐接口按 weight 降序拉取包含【难题做对】在内的全题池，并注入严厉 Prompt。"""
        with self.Session() as db:
            r_normal_wrong = record_question_attempt(
                db,
                question="普通错题 A",
                subject="数据结构",
                is_correct=False,
                user_answer="B",
                correct_answer="A",
            )
            r_hard_correct = record_question_attempt(
                db,
                question="压轴难题 B（已做对）",
                subject="数据结构",
                is_correct=True,
                user_answer="C",
                correct_answer="C",
                difficulty="难题",
                is_hard=True,
            )
            r_high_risk = record_question_attempt(
                db,
                question="极易错难题 C（做错）",
                subject="数据结构",
                is_correct=False,
                user_answer="D",
                correct_answer="A",
                is_hard=True,
                is_error_prone=True,
            )
            r_multi_kp = record_question_attempt(
                db,
                question="综合题 D（红黑树与B树对比）",
                subject="数据结构",
                is_correct=True,
                user_answer="A",
                correct_answer="A",
                knowledge_points=["红黑树", "B树"],
            )
            db.commit()

            # 确认排序：极端高危(11.0) > 难题做对(6.0) > 普通错题(3.0) > 多知识点(2.0)
            self.assertEqual(r_high_risk.weight, 11.0)
            self.assertEqual(r_hard_correct.weight, 6.0)
            self.assertEqual(r_normal_wrong.weight, 3.0)
            self.assertEqual(r_multi_kp.weight, 2.0)

            # 验证只拉 Top 2 时，会优先拉出 极易错难题C 和 压轴难题B（已做对），跳过普通错题A
            top2 = fetch_top_weighted_records(db, subject="数据结构", limit=2)
            self.assertEqual(
                [r.question for r in top2],
                ["极易错难题 C（做错）", "压轴难题 B（已做对）"],
            )

            captured_prompts: list[str] = []

            def fake_llm(**kwargs: object) -> str:
                captured_prompts.append(str(kwargs.get("prompt") or ""))
                return _mock_llm_questions(5)

            with patch("app.services.exam_service.llm_complete", side_effect=fake_llm):
                exam = generate_mistake_practice_exam(
                    db, subject="数据结构", limit=10
                )

            self.assertEqual(exam.total_count, 5)
            self.assertEqual(len(captured_prompts), 1)
            prompt_text = captured_prompts[0]
            self.assertIn("多维权重自适应", prompt_text)
            self.assertIn("难题做对", prompt_text)
            self.assertIn("极端高危题", prompt_text)
            self.assertIn("压轴难题 B（已做对）", prompt_text)
            self.assertLess(
                prompt_text.index("极易错难题 C（做错）"),
                prompt_text.index("压轴难题 B（已做对）"),
            )
            self.assertLess(
                prompt_text.index("压轴难题 B（已做对）"),
                prompt_text.index("普通错题 A"),
            )

            # 验证薄弱点聚类不会把纯做对的难题误算为错因
            weak = analyze_weak_points(db, subject="数据结构")
            self.assertEqual(weak["total_mistakes"], 2)

    def test_course_exam_prompt_injects_weight_rules_and_pool(self) -> None:
        """验证常规组卷同样注入严厉的多维权重指令与历史高权重参考题池。"""
        with self.Session() as db:
            task = Task(
                filename="pointer_lecture.wav",
                filepath="",
                subject="C语言",
                status="completed",
                progress=100,
                result="## 指针与内存\n详细讲解 `*p`、`&a`、野指针与数组退化。",
            )
            db.add(task)
            db.commit()
            db.refresh(task)

            record_question_attempt(
                db,
                question="指针高难压轴题",
                subject="C语言",
                is_correct=True,
                correct_answer="B",
                is_hard=True,
                task_id=task.id,
            )
            db.commit()

            captured: list[str] = []

            def fake_llm(**kwargs: object) -> str:
                captured.append(str(kwargs.get("prompt") or ""))
                return _mock_llm_questions(5)

            with patch("app.services.exam_service.llm_complete", side_effect=fake_llm):
                exam = generate_exam_for_course(
                    db, exam_type="单元测试", task_ids=[task.id]
                )

            self.assertEqual(exam.total_count, 5)
            self.assertEqual(len(captured), 1)
            self.assertIn("严厉指令：多维权重自适应组卷引擎", captured[0])
            self.assertIn("指针高难压轴题", captured[0])
            self.assertIn("权重=6.00", captured[0])

    def test_serialize_mistake_includes_weight_metadata(self) -> None:
        """验证错题/题库序列化包含前端所需权重与优先级字段。"""
        with self.Session() as db:
            rec = record_question_attempt(
                db,
                question="边界陷阱题",
                subject="算法",
                is_correct=False,
                is_error_prone=True,
                knowledge_points=["二分查找", "边界条件"],
            )
            db.commit()
            data = serialize_mistake(rec)
            self.assertEqual(data["weight"], 10.0)
            self.assertEqual(data["wrong_count"], 1)
            self.assertEqual(data["priority_tier"], "极端高危题")
            self.assertEqual(data["knowledge_points"], ["二分查找", "边界条件"])

    def test_legacy_sqlite_table_migration_backfills_columns_and_weights(self) -> None:
        """验证旧版 mistake_records 表自动补列并安全初始化存量错题权重。"""
        with tempfile.TemporaryDirectory() as tmp_dir:
            db_path = Path(tmp_dir) / "legacy.db"
            raw_conn = sqlite3.connect(db_path)
            try:
                raw_conn.executescript(
                    """
                    CREATE TABLE mistake_records (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        task_id INTEGER,
                        subject VARCHAR(128) NOT NULL DEFAULT '通用课程',
                        question TEXT NOT NULL,
                        options_json TEXT,
                        user_answer TEXT NOT NULL DEFAULT '',
                        correct_answer TEXT NOT NULL DEFAULT '',
                        error_analysis TEXT NOT NULL DEFAULT '',
                        source VARCHAR(32) NOT NULL DEFAULT 'exam',
                        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                    INSERT INTO mistake_records (subject, question, user_answer, correct_answer, error_analysis, source)
                    VALUES ('C语言', '旧错题：易混淆指针声明', 'A', 'B', '【标签：概念混淆】易错点辨析', 'quiz');
                    """
                )
                raw_conn.commit()
            finally:
                raw_conn.close()

            tmp_engine = create_engine(
                f"sqlite:///{db_path}", connect_args={"check_same_thread": False}
            )
            tmp_session_local = sessionmaker(
                bind=tmp_engine, autocommit=False, autoflush=False
            )
            try:
                with (
                    patch.object(database, "engine", tmp_engine),
                    patch.object(database, "SessionLocal", tmp_session_local),
                ):
                    database.ensure_mistake_record_columns()

                cols = {
                    col["name"]
                    for col in inspect(tmp_engine).get_columns("mistake_records")
                }
                for expected_col in (
                    "weight",
                    "wrong_count",
                    "correct_count",
                    "difficulty",
                    "is_hard",
                    "is_error_prone",
                    "knowledge_points_json",
                    "last_is_correct",
                    "updated_at",
                ):
                    self.assertIn(expected_col, cols)

                with tmp_session_local() as db:
                    rec = db.get(MistakeRecord, 1)
                    self.assertIsNotNone(rec)
                    assert rec is not None
                    self.assertEqual(rec.wrong_count, 1)
                    self.assertTrue(rec.is_error_prone)
                    self.assertEqual(rec.weight, 10.0)
                    self.assertIsNotNone(rec.updated_at)
            finally:
                tmp_engine.dispose()


if __name__ == "__main__":
    unittest.main()
