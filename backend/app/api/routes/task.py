"""任务查询与课程资料补充接口。"""

import json
import logging
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    UploadFile,
)
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.api.routes.upload import (
    CHUNK_SIZE,
    IMAGE_EXTENSIONS,
    IMAGE_MAX_COUNT,
    IMAGE_MAX_SIZE,
    PPT_EXTENSIONS,
    _check_direct_content_length,
    _direct_upload_limit_bytes,
    _direct_upload_limit_detail,
)
from app.config import settings
from app.database import get_db
from app.models.folder import Folder
from app.models.task import Task
from app.services.audio_processing import (
    clear_task_cancelled,
    mark_task_cancelled,
    process_audio_task,
    reorganize_course_with_materials,
)
from app.services.mindmap_service import (
    acquire_mindmap_slot,
    build_static_mindmap_from_notes,
    clear_mindmap_state,
    generate_mindmap_task,
    get_mindmap_error,
    is_mindmap_generating,
)
from app.services.ppt_parser import extract_courseware_text_from_path
from app.services.vision_service import parse_images

PPT_CONTEXT_LIMIT = 120_000
IMAGE_CONTEXT_LIMIT = 60_000
MATERIALS_CONTEXT_PREVIEW_LIMIT = 12_000
VALID_MATERIAL_MODES = {"append_only", "reorganize"}

logger = logging.getLogger(__name__)

router = APIRouter(tags=["task"])

MOCK_DATA_PATH = settings.BASE_DIR.parent / "mock_data.json"

_MOCK_TASK_CACHE_LOCK = threading.Lock()
_MOCK_TASK_CACHE_KEY: tuple[str, int, int] | None = None
_MOCK_TASK_CACHE_BASE: dict[str, object] | None = None


def _format_utc_iso(dt: datetime | None) -> str:
    """将数据库时间标准化为带时区的 UTC ISO 字符串，兼容旧版无时区行。"""
    if dt is None:
        return datetime.now(timezone.utc).isoformat(timespec="seconds")
    normalized = (
        dt.replace(tzinfo=timezone.utc)
        if dt.tzinfo is None
        else dt.astimezone(timezone.utc)
    )
    return normalized.isoformat(timespec="seconds")


def _parse_storyboard(raw: str | None) -> list[dict[str, object]]:
    """把数据库里的分镜 JSON 解析为数组；旧任务返回空数组。"""
    if not raw:
        return []

    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []

    return data if isinstance(data, list) else []


def _parse_raw_materials_meta(raw: str | None) -> list[dict[str, object]]:
    """解析 tasks.materials_meta 中的 JSON 材料清单。"""
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []
    if not isinstance(parsed, list):
        return []
    return [item for item in parsed if isinstance(item, dict)]


def build_materials_list(task: Task) -> list[dict[str, object]]:
    """返回任务已附资料清单；兼容无 materials_meta 的历史旧任务。"""
    items = _parse_raw_materials_meta(getattr(task, "materials_meta", None))
    created_iso = _format_utc_iso(task.created_at)

    has_ppt_meta = any(item.get("kind") == "ppt" for item in items)
    has_img_meta = any(item.get("kind") == "image" for item in items)

    synthesized: list[dict[str, object]] = []
    ppt_text = (task.ppt_context or "").strip()
    if ppt_text and not has_ppt_meta:
        synthesized.append(
            {
                "id": f"legacy-ppt-{task.id}",
                "kind": "ppt",
                "filename": "课前已附课件",
                "chars": len(ppt_text),
                "added_at": created_iso,
                "mode": "initial",
                "excerpt": ppt_text[:120],
            }
        )

    img_text = (task.image_context or "").strip()
    if img_text and not has_img_meta:
        synthesized.append(
            {
                "id": f"legacy-img-{task.id}",
                "kind": "image",
                "filename": "课前已附板书图片",
                "chars": len(img_text),
                "added_at": created_iso,
                "mode": "initial",
                "excerpt": img_text[:120],
            }
        )

    return [*synthesized, *items]


def build_materials_summary(
    task: Task,
    items: list[dict[str, object]] | None = None,
) -> dict[str, int]:
    """汇总课程已附 PPT 与板书图片的数量与文本字数。"""
    resolved = items if items is not None else build_materials_list(task)
    ppt_count = sum(1 for item in resolved if item.get("kind") == "ppt")
    image_count = sum(1 for item in resolved if item.get("kind") == "image")
    return {
        "ppt_count": ppt_count,
        "image_count": image_count,
        "total_count": ppt_count + image_count,
        "ppt_chars": len((task.ppt_context or "").strip()),
        "image_chars": len((task.image_context or "").strip()),
    }


def build_materials_context_text(
    ppt_context: str | None,
    image_context: str | None,
    *,
    max_chars: int = MATERIALS_CONTEXT_PREVIEW_LIMIT,
) -> str:
    """将课程累计 PPT 与板书图片解析文本拼装为伴读/答疑/出题可读上下文。"""
    sections: list[str] = []
    ppt_clean = (ppt_context or "").strip()
    img_clean = (image_context or "").strip()
    if ppt_clean:
        sections.append(f"### 补充/配套课件资料\n{ppt_clean}")
    if img_clean:
        sections.append(f"### 补充/配套板书图片\n{img_clean}")
    if not sections:
        return ""
    merged = "\n\n".join(sections)
    if len(merged) > max_chars:
        return merged[:max_chars] + "\n…（更多补充资料已省略）"
    return merged


def _has_course_favorite(raw_favorites: str | None) -> bool:
    """判断任务是否已整门课收藏。"""
    if not raw_favorites:
        return False
    try:
        items = json.loads(raw_favorites)
    except (json.JSONDecodeError, TypeError):
        return False
    if not isinstance(items, list):
        return False
    return any(
        isinstance(item, dict) and item.get("favorite_type") == "course"
        for item in items
    )


def _resolve_mindmap_status_from_flags(
    task_id: int,
    status: str,
    has_result: bool,
    has_mindmap: bool,
) -> str:
    """基于轻量标记推断任务当前的思维导图生成状态。"""
    if has_mindmap:
        return "ready"
    if status in ("pending", "processing"):
        return "pending"
    if status != "completed" or not has_result:
        return "unavailable"
    if is_mindmap_generating(task_id):
        return "generating"
    if get_mindmap_error(task_id):
        return "failed"
    return "idle"


def _resolve_mindmap_status(task: Task) -> str:
    """推断任务当前的思维导图生成状态。"""
    return _resolve_mindmap_status_from_flags(
        task.id,
        task.status,
        bool((task.result or "").strip()),
        bool((task.mindmap_data or "").strip()),
    )


def _load_cached_mock_task_base() -> dict[str, object]:
    """基于 (path, mtime_ns, size) 缓存 mock_data.json 解析与静态思维导图结果。"""
    global _MOCK_TASK_CACHE_KEY, _MOCK_TASK_CACHE_BASE

    try:
        stat = MOCK_DATA_PATH.stat()
    except OSError as exc:
        raise HTTPException(
            status_code=404,
            detail=f"未找到测试数据文件：{MOCK_DATA_PATH}",
        ) from exc

    if not MOCK_DATA_PATH.is_file():
        raise HTTPException(
            status_code=404,
            detail=f"未找到测试数据文件：{MOCK_DATA_PATH}",
        )

    cache_key = (str(MOCK_DATA_PATH), stat.st_mtime_ns, stat.st_size)
    with _MOCK_TASK_CACHE_LOCK:
        if _MOCK_TASK_CACHE_KEY == cache_key and _MOCK_TASK_CACHE_BASE is not None:
            return _MOCK_TASK_CACHE_BASE

    try:
        data = json.loads(MOCK_DATA_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        logger.exception("读取 mock_data.json 失败")
        raise HTTPException(
            status_code=500,
            detail="mock_data.json 读取失败，请检查 JSON 格式",
        ) from exc

    if not isinstance(data, dict):
        raise HTTPException(
            status_code=500,
            detail="mock_data.json 顶层必须是对象",
        )

    storyboard = data.get("storyboard")
    if not isinstance(storyboard, list):
        raise HTTPException(
            status_code=500,
            detail="mock_data.json 缺少 storyboard 数组",
        )

    notes_text = str(data.get("result", "") or "")
    subject_text = str(data.get("subject", "通用课程") or "通用课程")
    base_payload: dict[str, object] = {
        "task_id": data.get("task_id", 0),
        "filename": data.get("filename", "测试数据"),
        "subject": subject_text,
        "course_name": str(
            data.get("course_name") or f"{subject_text}-指针与内存管理"
        ),
        "folder_id": None,
        "folder_name": None,
        "is_course_favorited": False,
        "status": "completed",
        "result": notes_text,
        "storyboard": storyboard,
        "mindmap_data": build_static_mindmap_from_notes(
            notes_text,
            fallback_title=f"{subject_text} 知识导图",
        ),
        "mindmap_status": "ready",
        "materials": [],
        "materials_summary": {
            "ppt_count": 0,
            "image_count": 0,
            "total_count": 0,
            "ppt_chars": 0,
            "image_chars": 0,
        },
        "materials_context": "",
    }

    with _MOCK_TASK_CACHE_LOCK:
        _MOCK_TASK_CACHE_KEY = cache_key
        _MOCK_TASK_CACHE_BASE = base_payload
    return base_payload


@router.get("/mock_task")
def get_mock_task() -> dict[str, object]:
    """免上传测试数据：直接返回项目根目录的 mock_data.json。"""
    base_payload = _load_cached_mock_task_base()
    return {
        **base_payload,
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


@router.get("/tasks")
def list_tasks(
    limit: int = Query(default=20, ge=1, le=100),
    db: Session = Depends(get_db),
) -> list[dict[str, object]]:
    """按创建时间倒序返回最近的任务，用于前端历史记录（列投影避免读取大文本列）。"""
    has_result_expr = (
        func.length(func.trim(func.coalesce(Task.result, ""))) > 0
    ).label("has_result")
    has_mindmap_expr = (
        func.length(func.trim(func.coalesce(Task.mindmap_data, ""))) > 0
    ).label("has_mindmap")

    rows = db.execute(
        select(
            Task.id,
            Task.filename,
            Task.subject,
            Task.course_name,
            Task.folder_id,
            Task.status,
            Task.favorites,
            Task.created_at,
            Folder.id.label("valid_folder_id"),
            Folder.name.label("folder_name"),
            has_result_expr,
            has_mindmap_expr,
        )
        .outerjoin(Folder, Task.folder_id == Folder.id)
        .where(Task.id > 0)
        .order_by(Task.id.desc())
        .limit(limit)
    ).all()

    items: list[dict[str, object]] = []
    for row in rows:
        has_result = bool(row.has_result)
        has_mindmap = bool(row.has_mindmap)
        valid_folder_id = row.valid_folder_id
        items.append(
            {
                "task_id": row.id,
                "filename": row.filename,
                "subject": row.subject,
                "course_name": (row.course_name or "").strip() or None,
                "folder_id": valid_folder_id,
                "folder_name": (
                    row.folder_name if valid_folder_id is not None else None
                ),
                "is_course_favorited": _has_course_favorite(row.favorites),
                "status": row.status,
                "has_result": has_result,
                "has_mindmap": has_mindmap,
                "mindmap_status": _resolve_mindmap_status_from_flags(
                    row.id,
                    row.status,
                    has_result,
                    has_mindmap,
                ),
                "created_at": _format_utc_iso(row.created_at),
            }
        )
    return items


def _parse_asr_summary(raw: str | None) -> dict[str, object] | None:
    if not raw:
        return None
    try:
        data = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return None
    if not isinstance(data, dict):
        return None
    return {
        "completed": bool(data.get("completed")),
        "total_chunks": int(data.get("total_chunks") or 0),
        "done_chunks": int(data.get("done_chunks") or 0),
        "failed_chunks": int(data.get("failed_chunks") or 0),
    }


@router.get("/task/{task_id}")
def get_task(task_id: int, db: Session = Depends(get_db)) -> dict[str, object]:
    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")

    folder_obj = (
        db.get(Folder, task.folder_id) if task.folder_id is not None else None
    )

    materials = build_materials_list(task)
    materials_summary = build_materials_summary(task, materials)
    materials_context = build_materials_context_text(
        task.ppt_context,
        task.image_context,
    )

    return {
        "task_id": task.id,
        "filename": task.filename,
        "filepath": task.filepath,
        "status": task.status,
        "subject": task.subject,
        "course_name": (task.course_name or "").strip() or None,
        "folder_id": folder_obj.id if folder_obj is not None else None,
        "folder_name": folder_obj.name if folder_obj is not None else None,
        "is_course_favorited": _has_course_favorite(task.favorites),
        "progress": task.progress,
        "status_message": task.status_message,
        "has_transcript": bool((task.transcribed_text or "").strip()),
        "asr_summary": _parse_asr_summary(task.asr_chunks),
        "result": task.result,
        "storyboard": _parse_storyboard(task.storyboard),
        "mindmap_data": task.mindmap_data,
        "mindmap_status": _resolve_mindmap_status(task),
        "materials": materials,
        "materials_summary": materials_summary,
        "materials_context": materials_context,
        "created_at": _format_utc_iso(task.created_at),
    }


@router.get("/tasks/{task_id}/materials")
def get_task_materials(
    task_id: int,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """获取指定课程的已附课件与板书图片清单及统计摘要。"""
    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="课程任务不存在")
    materials = build_materials_list(task)
    return {
        "task_id": task.id,
        "materials": materials,
        "materials_summary": build_materials_summary(task, materials),
        "materials_context": build_materials_context_text(
            task.ppt_context,
            task.image_context,
        ),
    }


async def _stream_upload_to_temp(
    upload: UploadFile,
    *,
    suffix: str,
    max_bytes: int,
    resource_label: str,
    size_error_detail: str,
    temp_paths: list[Path],
) -> tuple[Path, int]:
    """流式落盘单个上传文件并校验非空与大小上限（512 MB 容器友好）。"""
    settings.UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    total_size = 0
    with tempfile.NamedTemporaryFile(
        dir=settings.UPLOAD_DIR,
        prefix="mat_",
        suffix=suffix,
        delete=False,
    ) as tmp_file:
        temp_path = Path(tmp_file.name)
        temp_paths.append(temp_path)
        while chunk := await upload.read(CHUNK_SIZE):
            total_size += len(chunk)
            if total_size > max_bytes:
                raise HTTPException(
                    status_code=413,
                    detail=size_error_detail,
                )
            await run_in_threadpool(tmp_file.write, chunk)

    if total_size == 0:
        raise HTTPException(
            status_code=400,
            detail=f"{resource_label}不能为空文件（0 字节）",
        )
    return temp_path, total_size


@router.post("/tasks/{task_id}/materials")
async def add_course_materials(
    task_id: int,
    request: Request,
    mode: str = Form(default="append_only"),
    ppt_file: UploadFile | None = File(default=None),
    images: list[UploadFile] = File(default=[]),
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """为已完成课程随时补充 PPT/PDF 与多张板书图片（0 次 ASR 重转）。

    - mode="append_only"（默认）：解析并持久累加到课程资料上下文，立即可用于伴读问答与出题；
    - mode="reorganize"：追加新资料后，结合已有逐字稿与全部累计资料复用动态分页引擎重排讲义与板书，
      任何异常均原子回滚保留原课程数据不丢失。
    """
    normalized_mode = (mode or "append_only").strip().lower()
    active_images = [img for img in (images or []) if img is not None and (img.filename or "").strip()]
    active_ppt = ppt_file if (ppt_file is not None and (ppt_file.filename or "").strip()) else None

    async def _close_all_uploads() -> None:
        if ppt_file is not None:
            await ppt_file.close()
        for img in images or []:
            if img is not None:
                await img.close()

    temp_paths: list[Path] = []
    try:
        if normalized_mode not in VALID_MATERIAL_MODES:
            raise HTTPException(
                status_code=400,
                detail="不支持的补充模式，仅支持 append_only 或 reorganize",
            )

        if active_ppt is None and not active_images:
            raise HTTPException(
                status_code=400,
                detail="请至少上传 1 份课件（PPT/PDF）或 1 张板书图片",
            )

        if len(active_images) > IMAGE_MAX_COUNT:
            raise HTTPException(
                status_code=400,
                detail=f"单次最多补充 {IMAGE_MAX_COUNT} 张板书图片，请分批上传",
            )

        task = db.get(Task, task_id)
        if task is None:
            raise HTTPException(status_code=404, detail="课程任务不存在")

        if task.status != "completed":
            raise HTTPException(
                status_code=400,
                detail="仅支持为已整理完成的课程补充课件或板书图片",
            )

        ppt_name = ""
        ppt_suffix = ""
        if active_ppt is not None:
            ppt_name = Path(active_ppt.filename or "").name
            ppt_suffix = Path(ppt_name).suffix.lower()
            if ppt_suffix not in PPT_EXTENSIONS:
                raise HTTPException(
                    status_code=400,
                    detail="补充课件仅支持 .pptx 或 .pdf 格式",
                )

        image_specs: list[tuple[UploadFile, str, str]] = []
        for img in active_images:
            img_name = Path(img.filename or "").name
            img_suffix = Path(img_name).suffix.lower()
            if img_suffix not in IMAGE_EXTENSIONS:
                raise HTTPException(
                    status_code=400,
                    detail=f"图片「{img_name}」格式不支持，仅支持 JPG、PNG、WEBP、BMP、GIF",
                )
            image_specs.append((img, img_name, img_suffix))

        direct_limit = _direct_upload_limit_bytes()
        _check_direct_content_length(request, direct_limit, "课程资料")

        saved_ppt_path: Path | None = None
        if active_ppt is not None:
            saved_ppt_path, _ = await _stream_upload_to_temp(
                active_ppt,
                suffix=ppt_suffix,
                max_bytes=direct_limit,
                resource_label=f"课件「{ppt_name}」",
                size_error_detail=_direct_upload_limit_detail("课件"),
                temp_paths=temp_paths,
            )

        saved_images: list[tuple[Path, str]] = []
        for img_upload, img_name, img_suffix in image_specs:
            saved_img_path, _ = await _stream_upload_to_temp(
                img_upload,
                suffix=img_suffix,
                max_bytes=IMAGE_MAX_SIZE,
                resource_label=f"图片「{img_name}」",
                size_error_detail=f"图片「{img_name}」大小不能超过 20MB",
                temp_paths=temp_paths,
            )
            saved_images.append((saved_img_path, img_name))

        added_ppt_text = ""
        if saved_ppt_path is not None:
            try:
                added_ppt_text = await run_in_threadpool(
                    extract_courseware_text_from_path,
                    saved_ppt_path,
                    ppt_name,
                )
            except Exception as exc:  # noqa: BLE001
                logger.exception("补充课件解析失败：%s", ppt_name)
                raise HTTPException(
                    status_code=400,
                    detail=f"课件解析失败：{exc}",
                ) from exc
            if not (added_ppt_text or "").strip():
                raise HTTPException(
                    status_code=400,
                    detail="课件中没有提取到文字内容，请检查文件（扫描版 PDF 请改用板书图片上传）",
                )

        added_image_text = ""
        if saved_images:
            try:
                added_image_text = await run_in_threadpool(parse_images, saved_images)
            except RuntimeError as exc:
                raise HTTPException(status_code=502, detail=str(exc)) from exc
            except Exception as exc:  # noqa: BLE001
                logger.exception("补充板书图片解析失败：task_id=%s", task_id)
                raise HTTPException(
                    status_code=502,
                    detail="板书图片解析服务暂时不可用，请稍后重试",
                ) from exc
            if not (added_image_text or "").strip():
                raise HTTPException(
                    status_code=400,
                    detail="板书图片中没有提取到有效内容",
                )

        now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")
        merged_meta = build_materials_list(task)

        existing_ppt = (task.ppt_context or "").strip()
        if added_ppt_text:
            ppt_section = f"【补充课件｜{ppt_name}】\n{added_ppt_text.strip()}"
            merged_ppt = (
                f"{existing_ppt}\n\n{ppt_section}"[:PPT_CONTEXT_LIMIT]
                if existing_ppt
                else ppt_section[:PPT_CONTEXT_LIMIT]
            )
            merged_meta.append(
                {
                    "id": f"mat-{uuid4().hex[:10]}",
                    "kind": "ppt",
                    "filename": ppt_name[:200],
                    "chars": len(added_ppt_text.strip()),
                    "added_at": now_iso,
                    "mode": normalized_mode,
                    "excerpt": added_ppt_text.strip()[:120],
                }
            )
        else:
            merged_ppt = existing_ppt or None

        existing_img = (task.image_context or "").strip()
        if added_image_text:
            img_clean = added_image_text.strip()
            merged_img = (
                f"{existing_img}\n\n{img_clean}"[:IMAGE_CONTEXT_LIMIT]
                if existing_img
                else img_clean[:IMAGE_CONTEXT_LIMIT]
            )
            per_img_chars = max(1, len(img_clean) // max(1, len(saved_images)))
            for _, img_name in saved_images:
                merged_meta.append(
                    {
                        "id": f"mat-{uuid4().hex[:10]}",
                        "kind": "image",
                        "filename": img_name[:200],
                        "chars": per_img_chars,
                        "added_at": now_iso,
                        "mode": normalized_mode,
                        "excerpt": img_clean[:120],
                    }
                )
        else:
            merged_img = existing_img or None

        new_result: str | None = None
        new_storyboard: list[dict[str, object]] | None = None
        if normalized_mode == "reorganize":
            try:
                new_result, new_storyboard = await run_in_threadpool(
                    reorganize_course_with_materials,
                    task_id=task.id,
                    subject=task.subject or "通用课程",
                    transcribed_text=task.transcribed_text or "",
                    existing_result=task.result or "",
                    ppt_context=merged_ppt or "",
                    image_context=merged_img or "",
                )
            except Exception as exc:  # noqa: BLE001 融合失败原子回滚，绝不破坏原讲义与板书
                db.rollback()
                logger.exception("课程 %s 补充资料融合更新失败，已保留原课程", task.id)
                raise HTTPException(
                    status_code=502,
                    detail=f"融合更新讲义与板书失败，已保留原课程数据不丢失：{exc}",
                ) from exc

        task.ppt_context = merged_ppt
        task.image_context = merged_img
        task.materials_meta = json.dumps(merged_meta, ensure_ascii=False)
        if normalized_mode == "reorganize" and new_result is not None and new_storyboard is not None:
            task.result = new_result
            task.storyboard = json.dumps(new_storyboard, ensure_ascii=False)
            task.mindmap_data = None
            task.status_message = "已融合补充资料更新讲义与板书"
            clear_mindmap_state(task.id)

        try:
            db.commit()
            db.refresh(task)
        except SQLAlchemyError as exc:
            db.rollback()
            logger.exception("保存课程 %s 补充资料失败", task.id)
            raise HTTPException(
                status_code=500,
                detail="补充资料保存失败，已保留原课程数据，请稍后重试",
            ) from exc

        final_materials = build_materials_list(task)
        final_summary = build_materials_summary(task, final_materials)
        final_context = build_materials_context_text(
            task.ppt_context,
            task.image_context,
        )

        logger.info(
            "[MATERIALS] 课程 %s 补充资料完成：mode=%s, ppt=%d字, img=%d张/%d字, reorganized=%s",
            task.id,
            normalized_mode,
            len(added_ppt_text.strip()),
            len(saved_images),
            len(added_image_text.strip()),
            normalized_mode == "reorganize",
        )

        return {
            "task_id": task.id,
            "mode": normalized_mode,
            "asr_called": False,
            "reorganized": normalized_mode == "reorganize",
            "added_ppt_chars": len(added_ppt_text.strip()),
            "added_image_chars": len(added_image_text.strip()),
            "added_image_count": len(saved_images),
            "materials": final_materials,
            "materials_summary": final_summary,
            "materials_context": final_context,
            "result": task.result,
            "storyboard": _parse_storyboard(task.storyboard),
            "mindmap_status": _resolve_mindmap_status(task),
            "message": (
                "已结合补充课件/板书重新编排课程讲义与板书"
                if normalized_mode == "reorganize"
                else "已补充进本课资料，现在可直接用于伴读提问、答疑与出题"
            ),
        }
    finally:
        await _close_all_uploads()
        for temp_path in temp_paths:
            temp_path.unlink(missing_ok=True)


@router.post("/task/{task_id}/retry")
def retry_task(
    task_id: int,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """基于已落库的 ASR 分片断点重试失败或中断的任务，避免重复转写。"""
    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    if task.status == "completed":
        return {
            "task_id": task.id,
            "status": task.status,
            "restarted": False,
            "message": "任务已完成，无需重试",
        }

    clear_task_cancelled(task.id)
    clear_mindmap_state(task.id)
    task.status = "pending"
    task.mindmap_data = None
    task.status_message = "正在从已存档断点继续处理…"
    db.commit()

    background_tasks.add_task(process_audio_task, task.id)
    background_tasks.add_task(generate_mindmap_task, task.id)
    return {
        "task_id": task.id,
        "status": task.status,
        "restarted": True,
        "asr_summary": _parse_asr_summary(task.asr_chunks),
    }


@router.post("/task/{task_id}/cancel")
def cancel_task(
    task_id: int,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """取消正在等待或处理中的任务，立即停止后续 ASR/LLM 调用以节省 Token。"""
    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")

    if task.status == "completed":
        return {
            "task_id": task.id,
            "status": task.status,
            "cancelled": False,
            "message": "任务已完成，无需取消",
        }

    if task.status == "cancelled":
        mark_task_cancelled(task.id)
        clear_mindmap_state(task.id)
        return {
            "task_id": task.id,
            "status": "cancelled",
            "cancelled": True,
            "message": "任务已取消",
        }

    task.status = "cancelled"
    task.status_message = "任务已由用户取消"
    db.commit()
    mark_task_cancelled(task.id)
    clear_mindmap_state(task.id)
    logger.info("任务 %s 已被用户取消", task.id)
    return {
        "task_id": task.id,
        "status": "cancelled",
        "cancelled": True,
        "message": "已取消当前整理任务",
    }


@router.get("/task/{task_id}/mindmap")
def get_task_mindmap(
    task_id: int,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """查询任务全局思维导图；若历史任务尚未生成则在后台异步补生成。"""
    if task_id == 0:
        mock_payload = get_mock_task()
        return {
            "task_id": 0,
            "status": "ready",
            "mindmap_data": mock_payload["mindmap_data"],
            "subject": mock_payload["subject"],
            "filename": mock_payload["filename"],
            "message": "思维导图已就绪",
        }

    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")

    mindmap_data = (task.mindmap_data or "").strip()
    if mindmap_data:
        return {
            "task_id": task.id,
            "status": "ready",
            "mindmap_data": mindmap_data,
            "subject": task.subject,
            "filename": task.filename,
            "message": "思维导图已就绪",
        }

    if task.status in ("pending", "processing"):
        return {
            "task_id": task.id,
            "status": "pending",
            "mindmap_data": None,
            "subject": task.subject,
            "filename": task.filename,
            "message": "课堂笔记仍在整理中，完成后将自动在后台生成思维导图",
        }

    if task.status != "completed" or not (task.result or "").strip():
        return {
            "task_id": task.id,
            "status": "unavailable",
            "mindmap_data": None,
            "subject": task.subject,
            "filename": task.filename,
            "message": "该任务暂无可用笔记，无法生成思维导图",
        }

    if is_mindmap_generating(task.id):
        return {
            "task_id": task.id,
            "status": "generating",
            "mindmap_data": None,
            "subject": task.subject,
            "filename": task.filename,
            "message": "导图正在后台生成中，请稍后刷新",
        }

    last_error = get_mindmap_error(task.id)
    if last_error:
        return {
            "task_id": task.id,
            "status": "failed",
            "mindmap_data": None,
            "subject": task.subject,
            "filename": task.filename,
            "message": f"导图生成失败：{last_error}",
        }

    # 历史已完成任务尚未生成过导图：不阻塞当前响应，触发一次后台补生成
    if acquire_mindmap_slot(task.id):
        background_tasks.add_task(
            generate_mindmap_task,
            task.id,
            _already_acquired=True,
        )

    return {
        "task_id": task.id,
        "status": "generating",
        "mindmap_data": None,
        "subject": task.subject,
        "filename": task.filename,
        "message": "导图正在后台生成中，请稍后刷新",
    }


@router.post("/task/{task_id}/mindmap/regenerate")
def regenerate_task_mindmap(
    task_id: int,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
) -> dict[str, object]:
    """手动触发在后台重新生成全局思维导图。"""
    if task_id == 0:
        mock_payload = get_mock_task()
        return {
            "task_id": 0,
            "status": "ready",
            "mindmap_data": mock_payload["mindmap_data"],
            "subject": mock_payload["subject"],
            "filename": mock_payload["filename"],
            "message": "思维导图已就绪",
        }

    task = db.get(Task, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="任务不存在")
    if task.status != "completed" or not (task.result or "").strip():
        raise HTTPException(
            status_code=400,
            detail="该任务尚未生成完整笔记，暂不支持重新生成思维导图",
        )

    if acquire_mindmap_slot(task.id):
        background_tasks.add_task(
            generate_mindmap_task,
            task.id,
            force=True,
            _already_acquired=True,
        )

    return {
        "task_id": task.id,
        "status": "generating",
        "mindmap_data": None,
        "subject": task.subject,
        "filename": task.filename,
        "message": "导图正在后台生成中，请稍后刷新",
    }
