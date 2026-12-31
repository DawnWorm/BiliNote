# app/routers/note.py
import json
import os
import uuid
from pathlib import Path
from typing import Optional
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException, BackgroundTasks, UploadFile, File
from pydantic import BaseModel, validator, field_validator, model_validator
from dataclasses import asdict

from app.db.engine import SessionLocal
from app.db.note_dao import NoteDAO
from app.db.transcription_dao import TranscriptionDAO
from app.db.video_task_dao import get_task_by_video
from app.enmus.exception import NoteErrorEnum
from app.enmus.note_enums import DownloadQuality
from app.exceptions.note import NoteError
from app.schemas.common import normalize_status, utcnow_naive
from app.services.library_service import LibraryService
from app.services.note import NoteGenerator, logger
from app.services.bilibili_collection import BilibiliCollectionFetcher, CollectionError
from app.services.task_serial_executor import task_serial_executor
from app.utils.response import ResponseWrapper as R
from app.utils.url_parser import extract_video_id, normalize_video_url
from app.validators.video_url_validator import is_supported_video_url
from fastapi import APIRouter, Request, HTTPException
from fastapi.responses import StreamingResponse
import httpx
from app.enmus.task_status_enums import TaskStatus

# from app.services.downloader import download_raw_audio
# from app.services.whisperer import transcribe_audio

router = APIRouter()


class RecordRequest(BaseModel):
    # 新前端按 task_id 删除；旧前端仍可传 video_id + platform
    video_id: Optional[str] = None
    platform: Optional[str] = None
    task_id: Optional[str] = None


class CollectionRequest(BaseModel):
    video_url: str


class VideoRequest(BaseModel):
    video_url: str
    platform: str
    quality: DownloadQuality
    screenshot: Optional[bool] = False
    link: Optional[bool] = False
    model_name: str
    provider_id: str
    task_id: Optional[str] = None
    format: Optional[list] = []
    style: str = None
    extras: Optional[str]=None
    video_understanding: Optional[bool] = False
    video_interval: Optional[int] = 0
    grid_size: Optional[list] = []
    # 客户端（如浏览器插件）已经在用户浏览器里抓到字幕，直接传给后端复用，
    # 跳过 download_subtitles 和音频转写。形如：
    #   {"language": "zh", "full_text": "...", "segments": [{"start","end","text"}, ...]}
    prefetched_transcript: Optional[dict] = None

    @model_validator(mode="before")
    @classmethod
    def normalize_url(cls, data):
        # 稍后再看/收藏夹/带追踪参数的 B 站链接先规范化成标准 /video/BVxxx 形式，
        # 后续校验和 yt-dlp 下载拿到的都是干净链接
        if isinstance(data, dict) and data.get("platform") == "bilibili" and data.get("video_url"):
            data["video_url"] = normalize_video_url(str(data["video_url"]))
        return data

    @field_validator("video_url")
    def validate_supported_url(cls, v):
        url = str(v)
        parsed = urlparse(url)
        if parsed.scheme in ("http", "https"):
            # 是网络链接，继续用原有平台校验
            if not is_supported_video_url(url):
                raise NoteError(code=NoteErrorEnum.PLATFORM_NOT_SUPPORTED.code,
                                message=NoteErrorEnum.PLATFORM_NOT_SUPPORTED.message)

        return v


NOTE_OUTPUT_DIR = os.getenv("NOTE_OUTPUT_DIR", "note_results")
UPLOAD_DIR = "uploads"


def save_note_to_file(task_id: str, note):
    os.makedirs(NOTE_OUTPUT_DIR, exist_ok=True)
    with open(os.path.join(NOTE_OUTPUT_DIR, f"{task_id}.json"), "w", encoding="utf-8") as f:
        json.dump(asdict(note), f, ensure_ascii=False, indent=2)


def _persist_prefetched_transcript(task_id: str, transcript: dict) -> None:
    """把客户端预取的字幕写到 NoteGenerator 期望的转写缓存文件里。

    NoteGenerator.generate 会优先读 <task_id>_transcript.json，命中即跳过 download_subtitles
    与音频转写流程。要求字段：language(可空)/full_text/segments[{start,end,text}]
    """
    segments = transcript.get("segments") or []
    cleaned_segments = []
    for s in segments:
        text = (s.get("text") or "").strip()
        if not text:
            continue
        cleaned_segments.append({
            "start": float(s.get("start", 0)),
            "end": float(s.get("end", 0)),
            "text": text,
        })
    if not cleaned_segments:
        raise ValueError("prefetched_transcript 没有可用的 segments")

    full_text = transcript.get("full_text") or " ".join(s["text"] for s in cleaned_segments)
    payload = {
        "language": transcript.get("language") or "zh",
        "full_text": full_text,
        "segments": cleaned_segments,
    }

    os.makedirs(NOTE_OUTPUT_DIR, exist_ok=True)
    target = os.path.join(NOTE_OUTPUT_DIR, f"{task_id}_transcript.json")
    with open(target, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    logger.info(f"已写入客户端预取字幕缓存: {target} ({len(cleaned_segments)} 段)")


def _log_task_exception(future):
    """执行完成后记录任务异常；必须在回调里吞掉，避免污染 worker 线程。"""
    try:
        exc = future.exception()
    except Exception:  # 任务被取消时 future.exception() 会抛 CancelledError
        return
    if exc:
        logger.error(f"笔记任务执行异常: {exc}", exc_info=exc)


def run_note_task(task_id: str, video_url: str, platform: str, quality: DownloadQuality,
                  link: bool = False, screenshot: bool = False, model_name: str = None, provider_id: str = None,
                  _format: list = None, style: str = None, extras: str = None, video_understanding: bool = False,
                  video_interval: int = 0, grid_size: Optional[list] = None,
                  source_type: str = "online", batch_id: Optional[str] = None
                  ):
    """提交任务到串行执行器；source_type/batch_id 用于离线批次元数据落库。"""
    if not model_name or not provider_id:
        raise HTTPException(status_code=400, detail="请选择模型和提供者")
    if grid_size is None:
        grid_size = []

    def _mark_failed(message: str) -> None:
        try:
            with SessionLocal() as db:
                TranscriptionDAO.patch_status(db, task_id, TaskStatus.FAILED, message=message)
        except Exception as exc:
            logger.error(f"写入任务失败状态出错 (task_id={task_id}): {exc}", exc_info=True)

    def _execute_and_finalize():
        # 完整流水线 + 收尾都在 worker 内部完成，后台任务线程只负责提交后立即返回
        try:
            with SessionLocal() as db:
                TranscriptionDAO.upsert(
                    db,
                    {"task_id": task_id, "source_type": source_type, "batch_id": batch_id},
                )
        except Exception as exc:
            logger.warning(f"补充任务来源信息失败 (task_id={task_id}): {exc}")

        try:
            generator = NoteGenerator()
        except Exception as exc:
            logger.error(f"转写引擎初始化失败 (task_id={task_id}): {exc}", exc_info=True)
            _mark_failed(str(exc))
            return

        note = generator.generate(
            video_url=video_url,
            platform=platform,
            quality=quality,
            task_id=task_id,
            model_name=model_name,
            provider_id=provider_id,
            link=link,
            _format=_format,
            style=style,
            extras=extras,
            screenshot=screenshot,
            video_understanding=video_understanding,
            video_interval=video_interval,
            grid_size=grid_size,
        )
        logger.info(f"Note generated: {task_id}")
        if not note or not note.markdown:
            logger.warning(f"任务 {task_id} 执行失败，跳过保存")
            return
        save_note_to_file(task_id, note)

        # D2：save_note_to_file 写 JSON 的同批次落库新版本并切换 is_current
        try:
            audio_meta = getattr(note, "audio_meta", None)
            with SessionLocal() as db:
                NoteDAO.upsert_version(
                    db,
                    task_id=task_id,
                    content=note.markdown,
                    style=style,
                    model_name=model_name,
                    title=getattr(audio_meta, "title", None),
                )
                TranscriptionDAO.patch_status(
                    db,
                    task_id,
                    TaskStatus.SUCCESS,
                    finished_at=utcnow_naive(),
                    transcript_path=os.path.join(NOTE_OUTPUT_DIR, f"{task_id}_transcript.json"),
                )
            logger.info(f"笔记已落库 (task_id={task_id})")
        except Exception as exc:
            logger.error(f"笔记落库失败 (task_id={task_id}): {exc}", exc_info=True)

        # 自动建立向量索引（用于 AI 问答），失败不影响笔记生成
        try:
            from app.services.vector_store import VectorStoreManager
            VectorStoreManager().index_task(task_id)
        except Exception as e:
            logger.warning(f"向量索引失败（不影响笔记）: {e}")

    logger.info(f"任务提交执行队列 (task_id={task_id})")
    future = task_serial_executor.submit(_execute_and_finalize)
    future.add_done_callback(_log_task_exception)


@router.post('/delete_task')
def delete_task(data: RecordRequest):
    """按 task_id 级联删除；兼容旧 video_id+platform 入参。删除幂等。"""
    try:
        task_id = data.task_id
        if not task_id and data.video_id and data.platform:
            task_id = get_task_by_video(data.video_id, data.platform)
        if not task_id:
            return R.success({"deleted": 0, "msg": "删除成功"})
        deleted = 1 if LibraryService.delete_task_cascade(task_id) else 0
        return R.success({"deleted": deleted, "msg": "删除成功"})
    except Exception as e:
        logger.error(f"删除任务失败: {e}", exc_info=True)
        return R.error(msg=f"删除失败: {e}")


@router.post("/upload")
async def upload(file: UploadFile = File(...)):
    os.makedirs(UPLOAD_DIR, exist_ok=True)
    file_location = os.path.join(UPLOAD_DIR, file.filename)

    with open(file_location, "wb+") as f:
        f.write(await file.read())

    # 假设你静态目录挂载了 /uploads
    return R.success({"url": f"/uploads/{file.filename}"})


@router.post("/generate_note")
def generate_note(data: VideoRequest, background_tasks: BackgroundTasks):
    try:
        # 就绪门禁：本地转写引擎（fast-whisper / mlx-whisper）必须等模型下载完才能跑视频，
        # 否则任务会卡在首次下载（慢 / OOM / 截断），用户只看到一个静默失败的任务。
        # 客户端已抓好字幕（prefetched_transcript）则不需要转写，跳过检查。
        if not data.prefetched_transcript:
            from app.services.transcriber_config_manager import TranscriberConfigManager
            readiness = TranscriberConfigManager().is_model_ready()
            if not readiness["ready"]:
                logger.warning(f"拒绝 generate_note：{readiness['reason']}")
                return R.error(
                    msg=readiness["reason"],
                    code=300102,
                    data={
                        "reason": "transcriber_model_not_ready",
                        "transcriber_type": readiness["transcriber_type"],
                        "model_size": readiness["model_size"],
                        "downloading": readiness["downloading"],
                    },
                )

        video_id = extract_video_id(data.video_url, data.platform)
        # if not video_id:
        #     raise HTTPException(status_code=400, detail="无法提取视频 ID")
        # existing = get_task_by_video(video_id, data.platform)
        # if existing:
        #     return R.error(
        #         msg='笔记已生成，请勿重复发起',
        #
        #     )
        if data.task_id:
            # 如果传了task_id，说明是重试！
            task_id = data.task_id
            logger.info(f"重试模式，复用已有 task_id={task_id}")
        else:
            # 正常新建任务
            task_id = str(uuid.uuid4())

        # 提交即登记 PENDING 记录（DB 为权威源）；重试沿用同一 task_id 并清空旧错误
        config_snapshot = data.model_dump(mode="json")
        config_snapshot.pop("prefetched_transcript", None)
        try:
            with SessionLocal() as db:
                TranscriptionDAO.upsert(
                    db,
                    {
                        "task_id": task_id,
                        "source_type": "online",
                        "platform": data.platform,
                        "video_id": video_id,
                        "video_url": str(data.video_url),
                        "status": TaskStatus.PENDING.value,
                        "error_message": "",
                        "config_snapshot": config_snapshot,
                    },
                )
        except Exception as exc:
            logger.error(f"登记转写记录失败 (task_id={task_id}): {exc}", exc_info=True)
            return R.error(msg=f"登记转写记录失败: {exc}", code=500)

        # 同时写状态文件，兼容仍读 .status.json 的旧前端
        NoteGenerator()._update_status(task_id, TaskStatus.PENDING)

        # 客户端已经抓好字幕的话，写到转写缓存文件，NoteGenerator 的 cache-hit 逻辑会直接用上
        if data.prefetched_transcript:
            try:
                _persist_prefetched_transcript(task_id, data.prefetched_transcript)
            except Exception as e:
                logger.warning(f"写入预取字幕失败 (task_id={task_id}): {e}")

        background_tasks.add_task(run_note_task, task_id, data.video_url, data.platform, data.quality, data.link,
                                  data.screenshot, data.model_name, data.provider_id, data.format, data.style,
                                  data.extras, data.video_understanding, data.video_interval, data.grid_size)
        return R.success({"task_id": task_id})
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/collection_videos")
def collection_videos(data: CollectionRequest):
    """拉取一个视频所属 UGC 合集（无则回退分 P 列表），供批量转写勾选。"""
    try:
        result = BilibiliCollectionFetcher().fetch(data.video_url)
        return R.success(asdict(result))
    except CollectionError as e:
        return R.error(msg=e.msg, code=e.code)
    except Exception as e:
        logger.exception("拉取合集失败")
        return R.error(msg="拉取合集失败，请稍后重试", code=300109)


def _read_status_file(task_id: str):
    """读取 .status.json，返回 (归一化状态, message)；文件不存在或损坏返回 None。"""
    path = os.path.join(NOTE_OUTPUT_DIR, f"{task_id}.status.json")
    if not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            content = json.load(f)
        if not isinstance(content, dict) or not content.get("status"):
            return None
        return normalize_status(content.get("status")), str(content.get("message") or "")
    except (OSError, ValueError) as exc:
        logger.warning(f"读取状态文件失败 {path}: {exc}")
        return None


def _read_result_file(task_id: str):
    """读取最终笔记结果文件；不存在或损坏返回 None。"""
    path = os.path.join(NOTE_OUTPUT_DIR, f"{task_id}.json")
    if not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError) as exc:
        logger.warning(f"读取结果文件失败 {path}: {exc}")
        return None


def _status_response(task_id: str, status: str, message: str):
    """按原有 {status,result,message,task_id} 结构构造轮询响应。"""
    if status == TaskStatus.SUCCESS.value:
        result = _read_result_file(task_id)
        if result is None:
            return R.success({
                "status": TaskStatus.PENDING.value,
                "message": "任务完成，但结果文件未找到",
                "task_id": task_id,
            })
        return R.success({
            "status": status,
            "result": result,
            "message": message,
            "task_id": task_id,
        })
    if status == TaskStatus.FAILED.value:
        return R.error(
            message or "任务失败",
            code=500,
            data={"status": status, "result": None, "message": message, "task_id": task_id},
        )
    return R.success({"status": status, "message": message, "task_id": task_id})


@router.get("/task_status/{task_id}")
def get_task_status(task_id: str):
    """DB 状态优先，文件回退；返回结构保持 {status,result,message,task_id}。"""
    file_status = _read_status_file(task_id)
    try:
        with SessionLocal() as db:
            record = TranscriptionDAO.get_by_task_id(db, task_id)
            db_status = normalize_status(record.status) if record else None
            db_message = str(record.error_message or "") if record else ""
    except Exception as exc:
        logger.warning(f"查询 DB 任务状态失败 (task_id={task_id}): {exc}")
        db_status, db_message = None, ""

    if db_status:
        message = db_message or (file_status[1] if file_status else "")
        return _status_response(task_id, db_status, message)

    # 文件回退：兼容迁移空窗与旧任务
    if file_status:
        return _status_response(task_id, file_status[0], file_status[1])
    if _read_result_file(task_id) is not None:
        return _status_response(task_id, TaskStatus.SUCCESS.value, "")
    return R.success({
        "status": TaskStatus.PENDING.value,
        "message": "任务排队中",
        "task_id": task_id,
    })


@router.get("/image_proxy")
async def image_proxy(request: Request, url: str):
    headers = {
        "Referer": "https://www.bilibili.com/",
        "User-Agent": request.headers.get("User-Agent", ""),
    }

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(url, headers=headers)

            if resp.status_code != 200:
                raise HTTPException(status_code=resp.status_code, detail="图片获取失败")

            content_type = resp.headers.get("Content-Type", "image/jpeg")
            return StreamingResponse(
                resp.aiter_bytes(),
                media_type=content_type,
                headers={
                    "Cache-Control": "public, max-age=86400",  #  缓存一天
                    "Content-Type": content_type,
                }
            )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
