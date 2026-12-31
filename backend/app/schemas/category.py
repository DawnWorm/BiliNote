"""笔记分类的 Pydantic schema。"""

from typing import Optional

from pydantic import BaseModel, ConfigDict, Field


class CategoryCreate(BaseModel):
    """新建分类。"""

    name: str = Field(min_length=1, max_length=64)
    sort_order: int = 0
    parent_id: Optional[str] = None


class CategoryUpdate(BaseModel):
    """更新分类名或排序。"""

    name: Optional[str] = Field(default=None, min_length=1, max_length=64)
    sort_order: Optional[int] = None
    parent_id: Optional[str] = None


class CategoryOut(BaseModel):
    """分类输出，包含当前版本笔记数量。"""

    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    parent_id: Optional[str] = None
    sort_order: int = 0
    user_id: str = "default"
    note_count: int = 0
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
