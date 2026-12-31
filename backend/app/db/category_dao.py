"""笔记分类数据访问层。"""

import uuid
from typing import Any, Dict, List, Optional, Union

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models.note_categories import NoteCategory
from app.db.note_dao import NoteDAO
from app.schemas.category import CategoryOut
from app.schemas.common import format_datetime, utcnow_naive


class CategoryDAO:
    """分类 CRUD 与笔记计数。"""

    @staticmethod
    def to_out(category: NoteCategory, note_count: int = 0) -> CategoryOut:
        """ORM → API 输出模型。"""
        return CategoryOut(
            id=category.id,
            name=category.name,
            parent_id=category.parent_id,
            sort_order=int(category.sort_order or 0),
            user_id=category.user_id or "default",
            note_count=note_count,
            created_at=format_datetime(category.created_at),
            updated_at=format_datetime(category.updated_at),
        )

    @staticmethod
    def get_by_id(db: Session, category_id: str) -> Optional[NoteCategory]:
        """按 id 查询分类。"""
        if not category_id:
            return None
        return db.query(NoteCategory).filter(NoteCategory.id == category_id).first()

    @staticmethod
    def get_by_name(db: Session, name: str) -> Optional[NoteCategory]:
        """按名称查询分类（唯一约束）。"""
        return db.query(NoteCategory).filter(NoteCategory.name == name).first()

    @staticmethod
    def list_with_count(db: Session) -> List[CategoryOut]:
        """列出全部分类并附带当前版本笔记数（按关联表统计）。"""
        counts = NoteDAO.count_by_category(db)
        categories = db.scalars(
            select(NoteCategory).order_by(NoteCategory.sort_order.asc(), NoteCategory.created_at.asc())
        ).all()
        return [CategoryDAO.to_out(category, counts.get(category.id, 0)) for category in categories]

    @staticmethod
    def create(db: Session, data: Union[BaseModel, Dict[str, Any]]) -> NoteCategory:
        """新建分类；名称重复时抛出 ValueError。"""
        payload = data.model_dump() if isinstance(data, BaseModel) else dict(data or {})
        name = str(payload.get("name") or "").strip()
        if not name:
            raise ValueError("分类名称不能为空")
        if CategoryDAO.get_by_name(db, name) is not None:
            raise ValueError(f"分类名称已存在: {name}")
        category = NoteCategory(
            id=str(uuid.uuid4()),
            name=name,
            parent_id=payload.get("parent_id"),
            sort_order=int(payload.get("sort_order") or 0),
            user_id="default",
            created_at=utcnow_naive(),
            updated_at=utcnow_naive(),
        )
        try:
            db.add(category)
            db.commit()
            db.refresh(category)
            return category
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def update(
        db: Session,
        category_id: str,
        patch: Union[BaseModel, Dict[str, Any]],
    ) -> Optional[NoteCategory]:
        """更新分类名/排序；返回 None 表示分类不存在。"""
        category = CategoryDAO.get_by_id(db, category_id)
        if category is None:
            return None
        changes = patch.model_dump() if isinstance(patch, BaseModel) else dict(patch or {})
        name = changes.get("name")
        if name is not None:
            name = str(name).strip()
            if not name:
                raise ValueError("分类名称不能为空")
            duplicate = CategoryDAO.get_by_name(db, name)
            if duplicate is not None and duplicate.id != category_id:
                raise ValueError(f"分类名称已存在: {name}")
            category.name = name
        if changes.get("sort_order") is not None:
            category.sort_order = int(changes["sort_order"])
        if "parent_id" in changes:
            category.parent_id = changes.get("parent_id")
        category.updated_at = utcnow_naive()
        try:
            db.commit()
            db.refresh(category)
            return category
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def delete_and_detach(db: Session, category_id: str) -> int:
        """删除分类：删关联表行 + 清 legacy 镜像列；**不删笔记、不改写为其他分类**。

        返回被移除的关联行数。分类不存在时返回 0（幂等）。若某笔记因此不再
        有任何关联，则自然落入「未分类」——这是关联清除的结果，而非主动赋值。
        """
        if CategoryDAO.get_by_id(db, category_id) is None:
            return 0
        detached = NoteDAO.delete_links_by_category(db, category_id)
        # legacy 兜底：清理仍指向已删分类的镜像列（含无 link 的历史数据）
        NoteDAO.detach_category(db, category_id)
        try:
            db.query(NoteCategory).filter(NoteCategory.id == category_id).delete(
                synchronize_session=False
            )
            db.commit()
            return detached
        except Exception:
            db.rollback()
            raise
