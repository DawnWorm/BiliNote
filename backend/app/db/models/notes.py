"""笔记 ORM 模型。

同一 ``task_id`` 可以拥有多个版本，但仅一行的 ``is_current`` 为真。
分类关联的**权威源**为 ``note_category_links``（以 task_id 为键，多对多）；
本表的 ``category_id`` 仅为 legacy 兼容的**非权威单值镜像**，写入时
best-effort 双写 ``category_ids[0] or None``，本轮保留列不删除。
"""

from sqlalchemy import (
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)

from app.db.engine import Base
from app.db.models.transcription_records import utcnow_naive


class Note(Base):
    """笔记正文的一个版本。"""

    __tablename__ = "notes"
    __table_args__ = (
        UniqueConstraint("task_id", "version", name="uq_notes_task_version"),
        Index("ix_notes_category_id", "category_id"),
        Index("ix_notes_task_current", "task_id", "is_current"),
    )

    id = Column(String, primary_key=True)
    task_id = Column(
        String,
        ForeignKey("transcription_records.task_id", ondelete="CASCADE"),
        nullable=False,
    )
    # legacy 兼容镜像（非权威）：权威分类见 note_category_links 关联表。
    # 本轮保留列，读写以关联表为准；此处仅供旧客户端与 DB 级联兜底。
    category_id = Column(
        String,
        ForeignKey("note_categories.id", ondelete="SET NULL"),
        nullable=True,
    )
    user_id = Column(String, nullable=False, default="default", server_default="default")
    title = Column(String, nullable=True)
    content = Column(Text, nullable=True)
    version = Column(Integer, nullable=False, default=1, server_default="1")
    is_current = Column(Boolean, nullable=False, default=False, server_default="0")
    style = Column(String, nullable=True)
    model_name = Column(String, nullable=True)
    created_at = Column(DateTime, nullable=False, default=utcnow_naive, server_default=func.now())
    updated_at = Column(
        DateTime, nullable=False, default=utcnow_naive,
        onupdate=utcnow_naive, server_default=func.now(),
    )

    def __repr__(self) -> str:
        return f"<Note id={self.id} task_id={self.task_id} version={self.version}>"
