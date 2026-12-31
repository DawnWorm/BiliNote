"""笔记分类 API（4 个）。"""

from fastapi import APIRouter

from app.db.category_dao import CategoryDAO
from app.db.engine import SessionLocal
from app.schemas.category import CategoryCreate, CategoryOut, CategoryUpdate
from app.utils.response import ResponseWrapper as R

router = APIRouter()


@router.get("/note-categories")
def list_categories():
    """列出全部分类及当前版本笔记数。"""
    try:
        with SessionLocal() as db:
            items = CategoryDAO.list_with_count(db)
        return R.success([CategoryOut(**item.model_dump()).model_dump() for item in items])
    except Exception as exc:
        return R.error(msg=f"查询分类失败: {exc}", code=500)


@router.post("/note-categories")
def create_category(data: CategoryCreate):
    """新建分类。"""
    try:
        with SessionLocal() as db:
            category = CategoryDAO.create(db, data)
            counts = CategoryDAO.list_with_count(db)
            out = next((item for item in counts if item.id == category.id), CategoryDAO.to_out(category))
        return R.success(out.model_dump())
    except ValueError as exc:
        return R.error(msg=str(exc), code=400)
    except Exception as exc:
        return R.error(msg=f"新建分类失败: {exc}", code=500)


@router.put("/note-categories/{category_id}")
def update_category(category_id: str, data: CategoryUpdate):
    """更新分类名或排序。"""
    try:
        with SessionLocal() as db:
            category = CategoryDAO.update(db, category_id, data)
            if category is None:
                return R.error(msg="分类不存在", code=404)
            counts = CategoryDAO.list_with_count(db)
            out = next((item for item in counts if item.id == category_id), CategoryDAO.to_out(category))
        return R.success(out.model_dump())
    except ValueError as exc:
        return R.error(msg=str(exc), code=400)
    except Exception as exc:
        return R.error(msg=f"更新分类失败: {exc}", code=500)


@router.delete("/note-categories/{category_id}")
def delete_category(category_id: str):
    """删除分类并把其下笔记转为未分类（幂等）。"""
    try:
        with SessionLocal() as db:
            detached = CategoryDAO.delete_and_detach(db, category_id)
        return R.success({"detached": detached})
    except Exception as exc:
        return R.error(msg=f"删除分类失败: {exc}", code=500)
