"""转写记录 ORM 模型。

表 ``transcription_records`` 以 ``task_id`` 为业务主键（``id == task_id``），
是历史区与批次进度的数据权威源。状态列存储 ``TaskStatus`` 的大写字符串值。
"""

from datetime import datetime, timezone

from sqlalchemy import Column, DateTime, Float, Index, String, Text, func

from app.db.engine import Base
from app.enmus.task_status_enums import TaskStatus


def utcnow_naive() -> datetime:
    """返回 UTC 的 naive datetime，与既有表的时间存储约定保持一致。"""
    return datetime.now(timezone.utc).replace(tzinfo=None)


class TranscriptionRecord(Base):
    """一次转写任务的持久化记录。"""

    __tablename__ = "transcription_records"
    __table_args__ = (
        Index("ix_transcription_records_status", "status"),
        Index("ix_transcription_records_created_at", "created_at"),
        Index("ix_transcription_records_source_type", "source_type"),
        Index("ix_transcription_records_batch_id", "batch_id"),
    )

    id = Column(String, primary_key=True)
    task_id = Column(String, unique=True, nullable=False)
    user_id = Column(String, nullable=False, default="default", server_default="default")
    source_type = Column(String, nullable=False, default="online", server_default="online")
    platform = Column(String, nullable=False, default="bilibili", server_default="bilibili")
    video_id = Column(String, nullable=True)
    video_url = Column(String, nullable=True)
    title = Column(String, nullable=True)
    cover_url = Column(String, nullable=True)
    local_file_path = Column(String, nullable=True)
    duration = Column(Float, nullable=False, default=0.0, server_default="0")
    status = Column(
        String, nullable=False, default=TaskStatus.PENDING.value,
        server_default=TaskStatus.PENDING.value,
    )
    error_message = Column(Text, nullable=True)
    config_snapshot = Column(Text, nullable=True)
    transcript_path = Column(String, nullable=True)
    batch_id = Column(String, nullable=True)
    created_at = Column(DateTime, nullable=False, default=utcnow_naive, server_default=func.now())
    updated_at = Column(
        DateTime, nullable=False, default=utcnow_naive,
        onupdate=utcnow_naive, server_default=func.now(),
    )
    finished_at = Column(DateTime, nullable=True)

    def __repr__(self) -> str:
        return f"<TranscriptionRecord task_id={self.task_id} status={self.status}>"
