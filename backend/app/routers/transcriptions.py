"""转写记录 API（6 个）。"""

from fastapi import APIRouter, Depends
from pydantic import ValidationError

from app.db.engine import SessionLocal
from app.db.note_dao import NoteDAO
from app.db.transcription_dao import TranscriptionDAO
from app.schemas.common import PageResult
from app.schemas.transcription import (
    TranscriptionCreate,
    TranscriptionDetail,
    TranscriptionListQuery,
    TranscriptionOut,
    TranscriptionPatch,
)
from app.services.library_service import LibraryService
from app.utils.response import ResponseWrapper as R

router = APIRouter()


@router.get("/transcriptions")
def list_transcriptions(query: TranscriptionListQuery = Depends()):
    """分页列出转写记录，支持关键词/状态/来源/分类/时间筛选与白名单排序。"""
    try:
        with SessionLocal() as db:
            result: PageResult[TranscriptionOut] = TranscriptionDAO.list(db, query)
        return R.success(result.model_dump())
    except ValidationError as exc:
        return R.error(msg=str(exc), code=400)
    except Exception as exc:
        return R.error(msg=f"查询转写记录失败: {exc}", code=500)


@router.get("/transcriptions/{task_id}")
def get_transcription(task_id: str):
    """记录详情，附带该任务的全部笔记版本。"""
    try:
        with SessionLocal() as db:
            record = TranscriptionDAO.get_by_task_id(db, task_id)
            if record is None:
                return R.error(msg="转写记录不存在", code=404)
            out = TranscriptionDAO.to_out(record)
            notes = [NoteDAO.to_out(note) for note in NoteDAO.versions(db, task_id)]
        detail = TranscriptionDetail(**out.model_dump(), notes=notes)
        return R.success(detail.model_dump())
    except Exception as exc:
        return R.error(msg=f"查询转写记录失败: {exc}", code=500)


@router.post("/transcriptions")
def create_transcription(data: TranscriptionCreate):
    """登记一条转写记录（upsert 语义）。"""
    try:
        with SessionLocal() as db:
            record = TranscriptionDAO.upsert(db, data)
            out = TranscriptionDAO.to_out(record)
        return R.success(out.model_dump())
    except Exception as exc:
        return R.error(msg=f"登记转写记录失败: {exc}", code=400)


@router.patch("/transcriptions/{task_id}")
def patch_transcription(task_id: str, data: TranscriptionPatch):
    """局部更新状态或元信息。"""
    try:
        with SessionLocal() as db:
            record = TranscriptionDAO.patch(db, task_id, data)
            if record is None:
                return R.error(msg="转写记录不存在", code=404)
            out = TranscriptionDAO.to_out(record)
        return R.success(out.model_dump())
    except Exception as exc:
        return R.error(msg=f"更新转写记录失败: {exc}", code=400)


@router.delete("/transcriptions/{task_id}")
def delete_transcription(task_id: str):
    """级联删除记录、笔记与结果文件（幂等）。"""
    try:
        deleted = 1 if LibraryService.delete_task_cascade(task_id) else 0
        return R.success({"deleted": deleted})
    except Exception as exc:
        return R.error(msg=f"删除转写记录失败: {exc}", code=500)


@router.post("/transcriptions/{task_id}/retry")
def retry_transcription(task_id: str):
    """把任务重置为 PENDING，供前端带着 task_id 重新提交。"""
    try:
        retried = LibraryService.retry(task_id)
        return R.success({"task_id": retried})
    except ValueError as exc:
        return R.error(msg=str(exc), code=404)
    except Exception as exc:
        return R.error(msg=f"重试任务失败: {exc}", code=500)
