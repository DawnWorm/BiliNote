"""笔记 API（6 个）。

分类契约（架构 §3.7）：
* GET 列表/详情/版本 返回权威 ``category_ids``；
* POST/PUT 透传 ``model_fields_set`` 给 DAO 实现分类三态；
* 列表用 ``Annotated[NoteListQuery, Query()]`` 绑定，FastAPI 才能正确解析
  重复的 ``?category_ids=a&category_ids=b``（``Depends()`` 会静默丢弃 List 字段）。
"""

from typing import Annotated

from fastapi import APIRouter, Query

from app.db.engine import SessionLocal
from app.db.note_dao import NoteDAO
from app.schemas.common import PageResult
from app.schemas.note import NoteCreate, NoteListQuery, NoteOut, NoteUpdate
from app.utils.response import ResponseWrapper as R

router = APIRouter()


@router.get("/notes")
def list_notes(query: Annotated[NoteListQuery, Query()]):
    """分页列出笔记，默认仅当前版本；支持多分类 OR 筛选与未分类哨兵。"""
    try:
        with SessionLocal() as db:
            result: PageResult[NoteOut] = NoteDAO.list(db, query)
        return R.success(result.model_dump())
    except Exception as exc:
        return R.error(msg=f"查询笔记失败: {exc}", code=500)


@router.get("/notes/{note_id}/versions")
def list_note_versions(note_id: str):
    """列出某笔记所属任务的全部版本；各版本 category_ids 按 task 解析保持一致。"""
    try:
        with SessionLocal() as db:
            note = NoteDAO.get_by_id(db, note_id)
            if note is None:
                return R.error(msg="笔记不存在", code=404)
            category_ids = NoteDAO.category_ids_for_task(db, note.task_id)
            versions = [
                NoteDAO.to_out(item, category_ids=category_ids).model_dump()
                for item in NoteDAO.versions(db, note.task_id)
            ]
        return R.success(versions)
    except Exception as exc:
        return R.error(msg=f"查询笔记版本失败: {exc}", code=500)


@router.get("/notes/{note_id}")
def get_note(note_id: str):
    """笔记详情（含权威 category_ids）。"""
    try:
        with SessionLocal() as db:
            note = NoteDAO.get_by_id(db, note_id)
            if note is None:
                return R.error(msg="笔记不存在", code=404)
            out = NoteDAO.to_out(note, db=db)
        return R.success(out.model_dump())
    except Exception as exc:
        return R.error(msg=f"查询笔记失败: {exc}", code=500)


@router.post("/notes")
def create_note(data: NoteCreate):
    """手工新建笔记；透传 model_fields_set 实现分类三态。"""
    try:
        with SessionLocal() as db:
            note = NoteDAO.create(db, data, fields_set=data.model_fields_set)
            out = NoteDAO.to_out(note, db=db)
        return R.success(out.model_dump())
    except ValueError as exc:
        return R.error(msg=str(exc), code=400)
    except Exception as exc:
        return R.error(msg=f"新建笔记失败: {exc}", code=500)


@router.put("/notes/{note_id}")
def update_note(note_id: str, data: NoteUpdate):
    """编辑笔记并保存为新版本；分类按 task_id 继承，仅显式传字段时才替换。"""
    try:
        with SessionLocal() as db:
            note = NoteDAO.update(db, note_id, data, fields_set=data.model_fields_set)
            if note is None:
                return R.error(msg="笔记不存在", code=404)
            out = NoteDAO.to_out(note, db=db)
        return R.success(out.model_dump())
    except Exception as exc:
        return R.error(msg=f"更新笔记失败: {exc}", code=500)


@router.delete("/notes/{note_id}")
def delete_note(note_id: str):
    """删除该笔记所属任务的全部版本与全部分类关联（幂等）。"""
    try:
        with SessionLocal() as db:
            deleted = NoteDAO.delete_by_id(db, note_id)
        return R.success({"deleted": deleted})
    except Exception as exc:
        return R.error(msg=f"删除笔记失败: {exc}", code=500)
