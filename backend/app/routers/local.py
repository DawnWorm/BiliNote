"""离线转写 API：上传、批量提交、批次进度。"""

import json
import os
import re
import uuid
from pathlib import Path
from typing import Any, Dict

from fastapi import APIRouter, BackgroundTasks, File, UploadFile

from app.db.engine import SessionLocal
from app.db.transcription_dao import TranscriptionDAO
from app.enmus.note_enums import DownloadQuality
from app.enmus.task_status_enums import TaskStatus
from app.routers.note import run_note_task
from app.schemas.local import BatchProgressOut, LocalGenerateRequest, LocalUploadOut
from app.services.library_service import LibraryService
from app.services.note import logger
from app.utils.response import ResponseWrapper as R

router = APIRouter()

UPLOAD_DIR = Path(os.getenv("UPLOAD_DIR", "uploads"))
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)


def _safe_filename(filename: str) -> str:
    """只保留安全字符，避免路径穿越与静态目录逃逸。"""
    base = Path(filename or "file").name
    sanitized = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._")
    return sanitized or "file"


@router.post("/local/upload")
async def local_upload(file: UploadFile = File(...)):
    """把本地视频以 multipart 上传到 uploads/，返回 /uploads/ 引用。"""
    try:
        safe_name = _safe_filename(file.filename or "")
        stored_name = f"{uuid.uuid4()}_{safe_name}"
        target = UPLOAD_DIR / stored_name
        size = 0
        with target.open("wb") as handle:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                handle.write(chunk)
                size += len(chunk)
        out = LocalUploadOut(
            url=f"/uploads/{stored_name}",
            path=stored_name,
            name=safe_name,
            size=size,
        )
        return R.success(out.model_dump())
    except Exception as exc:
        logger.error(f"本地文件上传失败: {exc}", exc_info=True)
        return R.error(msg=f"上传失败: {exc}", code=500)


def _write_pending_status(task_id: str) -> None:
    """写初始状态文件；DB 状态已由 upsert 落库，这里只兼容旧文件读取方。"""
    results_dir = Path(os.getenv("NOTE_OUTPUT_DIR", "note_results"))
    results_dir.mkdir(parents=True, exist_ok=True)
    target = results_dir / f"{task_id}.status.json"
    try:
        temp = target.with_suffix(".tmp")
        temp.write_text(
            json.dumps({"status": TaskStatus.PENDING.value}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        temp.replace(target)
    except OSError as exc:
        logger.warning(f"写入本地任务状态文件失败 (task_id={task_id}): {exc}")


def _quality_from_config(config: Dict[str, Any]) -> DownloadQuality:
    """从提交配置中解析画质，非法值回退 medium。"""
    raw = str(config.get("quality") or DownloadQuality.medium.value).lower()
    try:
        return DownloadQuality(raw)
    except ValueError:
        return DownloadQuality.medium


@router.post("/local/generate")
def local_generate(data: LocalGenerateRequest, background_tasks: BackgroundTasks):
    """批量登记离线任务并复用 run_note_task(platform='local')。"""
    try:
        if not data.files:
            return R.error(msg="未选择任何文件", code=400)
        model_name = data.config.get("model_name")
        provider_id = data.config.get("provider_id")
        if not model_name or not provider_id:
            return R.error(msg="请选择模型与提供者", code=400)

        batch_id = data.batch_id or str(uuid.uuid4())
        quality = _quality_from_config(data.config)
        style = data.config.get("style")
        extras = data.config.get("extras")
        video_understanding = bool(data.config.get("video_understanding", False))
        video_interval = int(data.config.get("video_interval") or 0)
        grid_size = data.config.get("grid_size") or []
        formats = data.config.get("format") or []
        # 截图依赖本地视频文件本身（已上传到 uploads/），开启视频理解后与在线端语义一致。
        screenshot = bool(data.config.get("screenshot", False))
        task_ids = []

        for item in data.files:
            # 统一按 upload 后落盘的文件名推导 URL 与绝对路径，避免相对/绝对混存
            stored_name = Path(item.path).name
            video_url = f"/uploads/{stored_name}"
            absolute_path = str((UPLOAD_DIR / stored_name).resolve())
            task_id = str(uuid.uuid4())
            title = item.name or stored_name
            with SessionLocal() as db:
                TranscriptionDAO.upsert(
                    db,
                    {
                        "task_id": task_id,
                        "source_type": "offline",
                        "platform": "local",
                        "video_url": video_url,
                        "local_file_path": absolute_path,
                        "title": title,
                        "duration": 0,
                        "status": TaskStatus.PENDING.value,
                        "batch_id": batch_id,
                        "config_snapshot": data.config,
                    },
                )
            # 状态文件与 DB 双写；文件写失败不影响 DB
            _write_pending_status(task_id)
            background_tasks.add_task(
                run_note_task,
                task_id,
                video_url,
                "local",
                quality,
                # 本地文件没有在线原片链接，link 恒为 False。
                False,
                screenshot,
                str(model_name),
                str(provider_id),
                formats,
                style,
                extras,
                video_understanding,
                video_interval,
                grid_size,
                "offline",
                batch_id,
            )
            task_ids.append(task_id)

        return R.success({"batch_id": batch_id, "task_ids": task_ids})
    except Exception as exc:
        logger.error(f"本地批量提交失败: {exc}", exc_info=True)
        return R.error(msg=f"提交失败: {exc}", code=500)


@router.get("/local/batches/{batch_id}")
def get_batch_progress(batch_id: str):
    """聚合批次中每个任务的状态。"""
    try:
        progress: Dict[str, Any] = LibraryService.aggregate_batch(batch_id)
        return R.success(BatchProgressOut(**progress).model_dump())
    except Exception as exc:
        logger.error(f"查询批次进度失败: {exc}", exc_info=True)
        return R.error(msg=f"查询批次进度失败: {exc}", code=500)
