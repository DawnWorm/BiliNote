"""笔记分类 ORM 模型（单层分类，parent_id 预留列）。"""

from sqlalchemy import Column, DateTime, Index, Integer, String, func

from app.db.engine import Base
from app.db.models.transcription_records import utcnow_naive


class NoteCategory(Base):
    """笔记分类。parent_id 为后续层级扩展预留，本轮不加外键与索引。"""

    __tablename__ = "note_categories"
    __table_args__ = (Index("ix_note_categories_sort_order", "sort_order"),)

    id = Column(String, primary_key=True)
    name = Column(String, nullable=False, unique=True)
    parent_id = Column(String, nullable=True)
    sort_order = Column(Integer, nullable=False, default=0, server_default="0")
    user_id = Column(String, nullable=False, default="default", server_default="default")
    created_at = Column(DateTime, nullable=False, default=utcnow_naive, server_default=func.now())
    updated_at = Column(
        DateTime, nullable=False, default=utcnow_naive,
        onupdate=utcnow_naive, server_default=func.now(),
    )

    def __repr__(self) -> str:
        return f"<NoteCategory id={self.id} name={self.name}>"
