"""转写记录数据访问层。

所有写方法自行 commit，供请求线程与后台线程共用；调用方负责创建/关闭 Session。
"""

from datetime import datetime
from typing import Any, Dict, List, Optional, Union

from pydantic import BaseModel
from sqlalchemy import func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.models.notes import Note
from app.db.models.transcription_records import TranscriptionRecord
from app.db.models.video_tasks import VideoTask
from app.enmus.task_status_enums import TaskStatus
from app.schemas.common import (
    PageResult,
    dump_json,
    format_datetime,
    load_json,
    normalize_source_type,
    normalize_status,
    utcnow_naive,
)
from app.schemas.transcription import TranscriptionListQuery, TranscriptionOut

_WRITABLE_FIELDS = {
    "user_id", "source_type", "platform", "video_id", "video_url", "title",
    "cover_url", "local_file_path", "duration", "status", "error_message",
    "config_snapshot", "transcript_path", "batch_id", "finished_at",
}


class TranscriptionDAO:
    """转写记录的 upsert / 查询 / 状态更新 / 级联删除 / 批次聚合。"""

    @staticmethod
    def _as_dict(data: Union[BaseModel, Dict[str, Any]]) -> Dict[str, Any]:
        if isinstance(data, BaseModel):
            return data.model_dump()
        return dict(data or {})

    @staticmethod
    def to_out(record: TranscriptionRecord) -> TranscriptionOut:
        """把 ORM 对象转换为 API 输出模型。"""
        return TranscriptionOut(
            id=record.id,
            task_id=record.task_id,
            user_id=record.user_id or "default",
            source_type=normalize_source_type(record.source_type),
            platform=record.platform or "bilibili",
            video_id=record.video_id,
            video_url=record.video_url,
            title=record.title,
            cover_url=record.cover_url,
            local_file_path=record.local_file_path,
            duration=float(record.duration or 0),
            status=normalize_status(record.status),
            error_message=record.error_message,
            config_snapshot=load_json(record.config_snapshot),
            transcript_path=record.transcript_path,
            batch_id=record.batch_id,
            created_at=format_datetime(record.created_at),
            updated_at=format_datetime(record.updated_at),
            finished_at=format_datetime(record.finished_at),
        )

    @staticmethod
    def get_by_task_id(db: Session, task_id: str) -> Optional[TranscriptionRecord]:
        """按 task_id 查询记录。"""
        if not task_id:
            return None
        return db.query(TranscriptionRecord).filter(TranscriptionRecord.task_id == task_id).first()

    @staticmethod
    def upsert(
        db: Session,
        data: Union[BaseModel, Dict[str, Any]],
        skip_none: bool = True,
    ) -> TranscriptionRecord:
        """按 task_id 幂等 upsert；创建时强制 ``id == task_id``。"""
        payload = TranscriptionDAO._as_dict(data)
        task_id = str(payload.get("task_id") or payload.get("id") or "").strip()
        if not task_id:
            raise ValueError("task_id 不能为空")
        payload["task_id"] = task_id

        normalized: Dict[str, Any] = {}
        for key, value in payload.items():
            if key not in _WRITABLE_FIELDS and key not in {"task_id", "id"}:
                continue
            if skip_none and value is None:
                continue
            if key == "status":
                value = normalize_status(value)
            elif key == "source_type":
                value = normalize_source_type(value)
            elif key == "config_snapshot":
                value = dump_json(value)
            elif isinstance(value, BaseModel):
                value = value.model_dump(mode="json")
            elif hasattr(value, "value") and isinstance(value, TaskStatus):
                value = value.value
            normalized[key] = value

        # 后台线程与请求线程可能同时 upsert 同一 task_id；唯一约束冲突时回滚后重试为 update
        for attempt in (1, 2):
            try:
                record = TranscriptionDAO.get_by_task_id(db, task_id)
                if record is None:
                    record = TranscriptionRecord(id=task_id, task_id=task_id)
                    db.add(record)
                for key, value in normalized.items():
                    if key in {"task_id", "id"}:
                        continue
                    setattr(record, key, value)
                if "status" in normalized and "finished_at" not in normalized:
                    if normalized["status"] in {TaskStatus.SUCCESS.value, TaskStatus.FAILED.value}:
                        record.finished_at = utcnow_naive()
                record.updated_at = utcnow_naive()
                db.commit()
                db.refresh(record)
                return record
            except IntegrityError:
                db.rollback()
                if attempt == 1:
                    continue
                raise
            except Exception:
                db.rollback()
                raise
        raise RuntimeError("upsert 未能写入转写记录")

    @staticmethod
    def patch_status(
        db: Session,
        task_id: str,
        status: Union[str, TaskStatus],
        message: Optional[str] = None,
        finished_at: Optional[datetime] = None,
        transcript_path: Optional[str] = None,
    ) -> bool:
        """更新状态；记录不存在时创建最小记录，保证后台状态不丢失。"""
        status_value = normalize_status(status)
        payload: Dict[str, Any] = {"task_id": task_id, "status": status_value}
        if message is not None:
            payload["error_message"] = message
        if finished_at is not None:
            payload["finished_at"] = finished_at
        if transcript_path is not None:
            payload["transcript_path"] = transcript_path
        TranscriptionDAO.upsert(db, payload)
        return True

    @staticmethod
    def list(db: Session, query: TranscriptionListQuery) -> PageResult[TranscriptionOut]:
        """分页筛选转写记录；排序字段走白名单（由 schema 校验）。"""
        stmt = select(TranscriptionRecord)
        if query.keyword:
            pattern = f"%{query.keyword.strip()}%"
            stmt = stmt.where(
                or_(
                    TranscriptionRecord.title.like(pattern),
                    TranscriptionRecord.video_id.like(pattern),
                    TranscriptionRecord.video_url.like(pattern),
                    TranscriptionRecord.task_id.like(pattern),
                )
            )
        if query.status:
            stmt = stmt.where(TranscriptionRecord.status == normalize_status(query.status))
        if query.source_type:
            source = normalize_source_type(query.source_type)
            if source == "offline":
                # 读侧兼容历史写入的 'local'
                stmt = stmt.where(TranscriptionRecord.source_type.in_(["offline", "local"]))
            else:
                stmt = stmt.where(TranscriptionRecord.source_type == source)
        if query.category_id:
            category_id = query.category_id.strip()
            if category_id.lower() in {"none", "null", "uncategorized", "未分类"}:
                task_ids = select(Note.task_id).where(Note.category_id.is_(None))
            else:
                task_ids = select(Note.task_id).where(Note.category_id == category_id)
            stmt = stmt.where(TranscriptionRecord.task_id.in_(task_ids))
        if query.start_at is not None:
            stmt = stmt.where(TranscriptionRecord.created_at >= query.start_at)
        if query.end_at is not None:
            stmt = stmt.where(TranscriptionRecord.created_at <= query.end_at)

        total = int(db.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
        sort_field = query.sort[1:] if query.sort.startswith("-") else query.sort
        column = getattr(TranscriptionRecord, sort_field)
        if query.sort.startswith("-"):
            column = column.desc()
        else:
            column = column.asc()
        stmt = stmt.order_by(column).offset((query.page - 1) * query.page_size).limit(query.page_size)
        records = db.scalars(stmt).all()
        return PageResult[TranscriptionOut](
            items=[TranscriptionDAO.to_out(record) for record in records],
            total=total,
            page=query.page,
            page_size=query.page_size,
        )

    @staticmethod
    def patch(
        db: Session,
        task_id: str,
        patch: Union[BaseModel, Dict[str, Any]],
    ) -> Optional[TranscriptionRecord]:
        """局部更新，记录不存在返回 None。"""
        if TranscriptionDAO.get_by_task_id(db, task_id) is None:
            return None
        payload = TranscriptionDAO._as_dict(patch)
        payload.pop("task_id", None)
        payload.pop("id", None)
        payload = {key: value for key, value in payload.items() if value is not None}
        if payload:
            TranscriptionDAO.upsert(db, {"task_id": task_id, **payload})
        return TranscriptionDAO.get_by_task_id(db, task_id)

    @staticmethod
    def delete(db: Session, task_id: str) -> int:
        """物理删除记录及其全部笔记版本；返回删除的记录数。"""
        from app.db.note_dao import NoteDAO

        record = TranscriptionDAO.get_by_task_id(db, task_id)
        if record is None:
            return 0
        try:
            NoteDAO.delete_by_task(db, task_id)
            db.query(VideoTask).filter(VideoTask.task_id == task_id).delete(synchronize_session=False)
            db.delete(record)
            db.commit()
            return 1
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def mark_interrupted_failed(
        db: Session,
        message: str = "服务重启中断，请在历史区重试",
    ) -> int:
        """把所有非终态记录标记为 FAILED，返回受影响行数。"""
        terminal = {TaskStatus.SUCCESS.value, TaskStatus.FAILED.value}
        try:
            count = (
                db.query(TranscriptionRecord)
                .filter(TranscriptionRecord.status.notin_(list(terminal)))
                .update(
                    {
                        TranscriptionRecord.status: TaskStatus.FAILED.value,
                        TranscriptionRecord.error_message: message,
                        TranscriptionRecord.updated_at: utcnow_naive(),
                        TranscriptionRecord.finished_at: utcnow_naive(),
                    },
                    synchronize_session=False,
                )
            )
            db.commit()
            return int(count or 0)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def aggregate_batch(db: Session, batch_id: str) -> Dict[str, Any]:
        """按 batch_id 聚合进度：total / success / failed / running / items。"""
        records = (
            db.query(TranscriptionRecord)
            .filter(TranscriptionRecord.batch_id == batch_id)
            .order_by(TranscriptionRecord.created_at.asc())
            .all()
        )
        success = failed = 0
        items: List[Dict[str, Any]] = []
        for record in records:
            status = normalize_status(record.status)
            if status == TaskStatus.SUCCESS.value:
                success += 1
            elif status == TaskStatus.FAILED.value:
                failed += 1
            items.append(
                {
                    "task_id": record.task_id,
                    "status": status,
                    "title": record.title,
                    "error_message": record.error_message,
                    "source_type": normalize_source_type(record.source_type),
                    "created_at": format_datetime(record.created_at),
                }
            )
        return {
            "batch_id": batch_id,
            "total": len(records),
            "success": success,
            "failed": failed,
            "running": len(records) - success - failed,
            "items": items,
        }
