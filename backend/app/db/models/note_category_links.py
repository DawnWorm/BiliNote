"""笔记—分类多对多关联表 ORM。

关联以 ``task_id``（逻辑笔记）为键，而非 ``notes.id``（版本行）：分类是
逻辑笔记的属性，版本切换天然继承全部关联，从根本上消除「upsert 新版本时
漏复制分类」这一类缺陷（架构决策 D1）。

权威来源：本表。``notes.category_id`` 降级为**非权威单值镜像**，仅用于
旧客户端兼容与 best-effort 双写，本轮不删除该列。
"""

from sqlalchemy import (
    Column,
    DateTime,
    ForeignKey,
    Index,
    String,
    UniqueConstraint,
    func,
)

from app.db.engine import Base
from app.schemas.common import utcnow_naive


class NoteCategoryLink(Base):
    """一条逻辑笔记（task）与一个分类之间的关联。

    以 ``task_id`` 为逻辑外键：一个 task 的全部版本共享同一组分类。
    ``UNIQUE(task_id, category_id)`` 是迁移 002 幂等的根本保证。
    """

    __tablename__ = "note_category_links"
    __table_args__ = (
        UniqueConstraint("task_id", "category_id", name="uq_note_cat_task_cat"),
        Index("ix_note_cat_task", "task_id"),
        Index("ix_note_cat_category", "category_id"),
    )

    id = Column(String, primary_key=True)
    task_id = Column(
        String,
        ForeignKey("transcription_records.task_id", ondelete="CASCADE"),
        nullable=False,
    )
    category_id = Column(
        String,
        ForeignKey("note_categories.id", ondelete="CASCADE"),
        nullable=False,
    )
    created_at = Column(
        DateTime,
        nullable=False,
        default=utcnow_naive,
        server_default=func.now(),
    )

    def __repr__(self) -> str:
        return (
            f"<NoteCategoryLink task_id={self.task_id} "
            f"category_id={self.category_id}>"
        )
