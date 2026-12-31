"""笔记数据访问层：版本 upsert、多对多分类关联、分页查询与清理。

分类关联的**权威源**为 ``note_category_links``（以 ``task_id`` 为逻辑笔记键）。
``notes.category_id`` 降级为非权威单值镜像：写入时 best-effort 双写
``category_ids[0] or None``，删除分类时同步清理，但本轮不删除该列。
"""

import uuid
from datetime import timedelta
from typing import AbstractSet, Any, Dict, List, Optional, Union

from pydantic import BaseModel
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, object_session

from app.db.models.note_category_links import NoteCategoryLink
from app.db.models.notes import Note
from app.db.models.transcription_records import TranscriptionRecord
from app.schemas.common import PageResult, format_datetime, utcnow_naive
from app.schemas.note import (
    UNCATEGORIZED_TOKENS,
    NoteListQuery,
    NoteOut,
    resolve_category_ids,
)
from app.schemas.transcription import TranscriptionCreate


class NoteDAO:
    """笔记 CRUD 与版本管理。"""

    # ------------------------------------------------------------------
    # 分类关联（权威源：note_category_links，键为 task_id）
    # ------------------------------------------------------------------

    @staticmethod
    def category_ids_for_task(db: Session, task_id: str) -> List[str]:
        """返回某逻辑笔记的全部分类 id（按关联创建顺序稳定排序）。"""
        if not task_id:
            return []
        rows = (
            db.query(NoteCategoryLink.category_id)
            .filter(NoteCategoryLink.task_id == task_id)
            .order_by(
                NoteCategoryLink.created_at.asc(),
                NoteCategoryLink.category_id.asc(),
            )
            .all()
        )
        return [str(row[0]) for row in rows]

    @staticmethod
    def category_ids_for_tasks(db: Session, task_ids: List[str]) -> Dict[str, List[str]]:
        """批量解析多个 task 的分类 id，避免列表页 N+1 查询。"""
        unique_ids = list({str(item) for item in task_ids if item})
        result: Dict[str, List[str]] = {task_id: [] for task_id in unique_ids}
        if not unique_ids:
            return result
        rows = (
            db.query(NoteCategoryLink.task_id, NoteCategoryLink.category_id)
            .filter(NoteCategoryLink.task_id.in_(unique_ids))
            .order_by(
                NoteCategoryLink.created_at.asc(),
                NoteCategoryLink.category_id.asc(),
            )
            .all()
        )
        for task_id, category_id in rows:
            result.setdefault(str(task_id), []).append(str(category_id))
        return result

    @staticmethod
    def _normalize_category_ids(category_ids: List[str]) -> List[str]:
        """去空、trim、按首次出现顺序去重。"""
        normalized: List[str] = []
        seen = set()
        for raw in category_ids or []:
            if raw is None:
                continue
            value = str(raw).strip()
            if value and value not in seen:
                seen.add(value)
                normalized.append(value)
        return normalized

    @staticmethod
    def sync_categories(db: Session, task_id: str, category_ids: List[str]) -> int:
        """全量替换某逻辑笔记的分类关联（先删后插），返回最终关联数。

        唯一约束 ``uq_note_cat_task_cat`` 作为并发兜底；同时 best-effort
        双写 ``notes.category_id`` 镜像列（作用于该 task 的全部版本行）。
        """
        normalized = NoteDAO._normalize_category_ids(category_ids)
        try:
            db.query(NoteCategoryLink).filter(
                NoteCategoryLink.task_id == task_id
            ).delete(synchronize_session=False)

            base_time = utcnow_naive()
            for index, category_id in enumerate(normalized):
                exists = (
                    db.query(NoteCategoryLink.id)
                    .filter(
                        NoteCategoryLink.task_id == task_id,
                        NoteCategoryLink.category_id == category_id,
                    )
                    .first()
                )
                if exists is None:
                    db.add(
                        NoteCategoryLink(
                            id=str(uuid.uuid4()),
                            task_id=task_id,
                            category_id=category_id,
                            created_at=base_time + timedelta(microseconds=index),
                        )
                    )

            mirror = normalized[0] if normalized else None
            db.query(Note).filter(Note.task_id == task_id).update(
                {Note.category_id: mirror}, synchronize_session=False
            )
            db.commit()
            return len(normalized)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def _ensure_legacy_link(db: Session, task_id: str, category_id: Optional[str]) -> None:
        """legacy 单值 ``category_id`` 双写：非 None 时确保一条关联存在。

        版本 upsert 传入 ``category_id`` 是旧写入路径；在关联表为权威的新模型下，
        除了写镜像列外还需补一条 link，保证旧调用方（含测试/脚本）语义不丢。
        ``category_id is None`` 时不做任何关联变更，天然继承既有 links（D1）。
        """
        if not category_id:
            return
        value = str(category_id)
        exists = (
            db.query(NoteCategoryLink.id)
            .filter(
                NoteCategoryLink.task_id == task_id,
                NoteCategoryLink.category_id == value,
            )
            .first()
        )
        if exists is None:
            db.add(
                NoteCategoryLink(
                    id=str(uuid.uuid4()),
                    task_id=task_id,
                    category_id=value,
                    created_at=utcnow_naive(),
                )
            )

    @staticmethod
    def count_uncategorized(db: Session) -> int:
        """统计当前版本中「无任何分类关联」的逻辑笔记数。"""
        linked_task_ids = select(NoteCategoryLink.task_id)
        value = db.scalar(
            select(func.count(func.distinct(Note.task_id))).where(
                Note.is_current.is_(True),
                Note.task_id.not_in(linked_task_ids),
            )
        )
        return int(value or 0)

    @staticmethod
    def delete_links_by_category(db: Session, category_id: str) -> int:
        """删除某分类的全部关联行，并重算受影响 task 的镜像列；返回删除行数。"""
        try:
            affected = [
                str(row[0])
                for row in db.query(NoteCategoryLink.task_id)
                .filter(NoteCategoryLink.category_id == category_id)
                .distinct()
                .all()
            ]
            count = (
                db.query(NoteCategoryLink)
                .filter(NoteCategoryLink.category_id == category_id)
                .delete(synchronize_session=False)
            )
            for task_id in affected:
                remaining = NoteDAO.category_ids_for_task(db, task_id)
                mirror = remaining[0] if remaining else None
                db.query(Note).filter(Note.task_id == task_id).update(
                    {Note.category_id: mirror}, synchronize_session=False
                )
            db.commit()
            return int(count or 0)
        except Exception:
            db.rollback()
            raise

    # ------------------------------------------------------------------
    # 输出转换
    # ------------------------------------------------------------------

    @staticmethod
    def media_refs_for_tasks(db: Session, task_ids: List[str]) -> Dict[str, Dict[str, Any]]:
        """批量解析逻辑笔记的原视频关联字段（避免列表页 N+1 查询）。"""
        from app.services.media_service import build_media_ref

        unique = list({str(item) for item in task_ids if item})
        if not unique:
            return {}
        rows = db.query(TranscriptionRecord).filter(
            TranscriptionRecord.task_id.in_(unique)
        ).all()
        return {str(row.task_id): build_media_ref(row) for row in rows}

    @staticmethod
    def to_out(
        note: Note,
        db: Optional[Session] = None,
        category_ids: Optional[List[str]] = None,
        media_ref: Optional[Dict[str, Any]] = None,
    ) -> NoteOut:
        """ORM → API 输出模型。

        ``category_ids`` 权威来自关联表：可由调用方显式传入（批量场景），
        否则从 ``db`` 或 note 所绑定的 Session（``object_session``）解析；
        对象已脱离 Session 时退化为 legacy 镜像列（best-effort）。
        ``category_id`` 输出镜像 ``category_ids[0] or None``。
        ``media_ref`` 可由调用方批量传入；未传时按 task_id 查询原视频关联。
        """
        if category_ids is None:
            session = db if db is not None else object_session(note)
            if session is not None:
                category_ids = NoteDAO.category_ids_for_task(session, note.task_id)
            else:
                category_ids = [note.category_id] if note.category_id else []
        ids = list(category_ids or [])
        if media_ref is None:
            session = db if db is not None else object_session(note)
            if session is not None:
                media_ref = NoteDAO.media_refs_for_tasks(session, [note.task_id]).get(note.task_id)
        ref = media_ref or {}
        return NoteOut(
            id=note.id,
            task_id=note.task_id,
            category_ids=ids,
            category_id=ids[0] if ids else None,
            user_id=note.user_id or "default",
            title=note.title,
            content=note.content or "",
            version=int(note.version or 1),
            is_current=bool(note.is_current),
            style=note.style,
            model_name=note.model_name,
            created_at=format_datetime(note.created_at),
            updated_at=format_datetime(note.updated_at),
            source_type=ref.get("source_type", "online"),
            platform=ref.get("platform", "bilibili"),
            video_url=ref.get("video_url"),
            local_file_path=ref.get("local_file_path"),
        )

    # ------------------------------------------------------------------
    # 版本写入
    # ------------------------------------------------------------------

    @staticmethod
    def get_by_id(db: Session, note_id: str) -> Optional[Note]:
        """按笔记自有 id（版本行 id）查询。"""
        if not note_id:
            return None
        return db.query(Note).filter(Note.id == note_id).first()

    @staticmethod
    def get_current_by_task(db: Session, task_id: str) -> Optional[Note]:
        """查询某任务的当前版本。"""
        return (
            db.query(Note)
            .filter(Note.task_id == task_id, Note.is_current.is_(True))
            .order_by(Note.version.desc())
            .first()
        )

    @staticmethod
    def _next_version(db: Session, task_id: str) -> int:
        value = db.scalar(select(func.max(Note.version)).where(Note.task_id == task_id))
        return int(value or 0) + 1

    @staticmethod
    def _ensure_record(db: Session, task_id: str, title: Optional[str] = None) -> None:
        """笔记可能手工创建，补建最小转写记录以满足外键约束。"""
        if db.query(TranscriptionRecord.task_id).filter(TranscriptionRecord.task_id == task_id).first() is None:
            from app.db.transcription_dao import TranscriptionDAO

            TranscriptionDAO.upsert(
                db, TranscriptionCreate(task_id=task_id, title=title, source_type="online")
            )

    @staticmethod
    def _insert_version(
        db: Session,
        task_id: str,
        content: Optional[str],
        title: Optional[str],
        category_id: Optional[str],
        style: Optional[str],
        model_name: Optional[str],
        note_id: Optional[str] = None,
    ) -> Note:
        db.query(Note).filter(Note.task_id == task_id, Note.is_current.is_(True)).update(
            {Note.is_current: False, Note.updated_at: utcnow_naive()},
            synchronize_session=False,
        )
        note = Note(
            id=note_id or str(uuid.uuid4()),
            task_id=task_id,
            category_id=category_id,
            title=title,
            content=content or "",
            version=NoteDAO._next_version(db, task_id),
            is_current=True,
            style=style,
            model_name=model_name,
            created_at=utcnow_naive(),
            updated_at=utcnow_naive(),
        )
        db.add(note)
        db.commit()
        db.refresh(note)
        return note

    @staticmethod
    def upsert_version(
        db: Session,
        task_id: str,
        content: Optional[str],
        style: Optional[str] = None,
        model_name: Optional[str] = None,
        title: Optional[str] = None,
        category_id: Optional[str] = None,
    ) -> Note:
        """为任务写入一个新版本并切换 is_current。

        分类关联按 ``task_id`` 天然继承（D1），无需从旧版本复制；仅当旧写入
        路径显式传入 ``category_id`` 时补一条 legacy link（见 _ensure_legacy_link）。
        """
        try:
            NoteDAO._ensure_record(db, task_id, title)
            NoteDAO._ensure_legacy_link(db, task_id, category_id)
            return NoteDAO._insert_version(
                db, task_id, content, title, category_id, style, model_name
            )
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def create(
        db: Session,
        data: Union[BaseModel, Dict[str, Any]],
        fields_set: Optional[AbstractSet[str]] = None,
    ) -> Note:
        """手工新建笔记（同 task 已有笔记时追加新版本），支持分类三态。"""
        payload = data.model_dump() if isinstance(data, BaseModel) else dict(data or {})
        if fields_set is None and isinstance(data, BaseModel):
            fields_set = data.model_fields_set
        task_id = str(payload.get("task_id") or "").strip()
        if not task_id:
            raise ValueError("task_id 不能为空")

        category_ids = resolve_category_ids(payload, fields_set)
        mirror = category_ids[0] if category_ids else None
        note = NoteDAO.upsert_version(
            db,
            task_id=task_id,
            content=payload.get("content", ""),
            title=payload.get("title"),
            category_id=mirror,
            style=payload.get("style"),
            model_name=payload.get("model_name"),
        )
        if category_ids is not None:
            NoteDAO.sync_categories(db, task_id, category_ids)
        return note

    @staticmethod
    def update(
        db: Session,
        note_id: str,
        patch: Union[BaseModel, Dict[str, Any]],
        fields_set: Optional[AbstractSet[str]] = None,
    ) -> Optional[Note]:
        """编辑当前笔记，生成新版本；分类按 task_id 继承并按需替换。"""
        old = NoteDAO.get_by_id(db, note_id)
        if old is None:
            return None
        changes = patch.model_dump() if isinstance(patch, BaseModel) else dict(patch or {})
        if fields_set is None and isinstance(patch, BaseModel):
            fields_set = patch.model_fields_set
        elif fields_set is None:
            fields_set = set(changes.keys())

        category_ids = resolve_category_ids(changes, fields_set)
        merged = {
            "title": old.title,
            "content": old.content,
            "style": old.style,
            "model_name": old.model_name,
        }
        for key in merged:
            if key in changes and changes[key] is not None:
                merged[key] = changes[key]

        if category_ids is not None:
            mirror = category_ids[0] if category_ids else None
        else:
            existing = NoteDAO.category_ids_for_task(db, old.task_id)
            mirror = existing[0] if existing else old.category_id

        note = NoteDAO.upsert_version(db, task_id=old.task_id, category_id=mirror, **merged)
        if category_ids is not None:
            NoteDAO.sync_categories(db, old.task_id, category_ids)
        return note

    # ------------------------------------------------------------------
    # 删除
    # ------------------------------------------------------------------

    @staticmethod
    def delete_by_task(db: Session, task_id: str) -> int:
        """按 task_id 删除全部版本 + 该 task 的全部关联，返回删除版本行数。"""
        try:
            db.query(NoteCategoryLink).filter(
                NoteCategoryLink.task_id == task_id
            ).delete(synchronize_session=False)
            count = db.query(Note).filter(Note.task_id == task_id).delete(
                synchronize_session=False
            )
            db.commit()
            return int(count or 0)
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def delete_by_id(db: Session, note_id: str) -> int:
        """按 note id 删除该笔记所属任务的全部版本（D8）。"""
        note = NoteDAO.get_by_id(db, note_id)
        if note is None:
            return 0
        return NoteDAO.delete_by_task(db, note.task_id)

    # ------------------------------------------------------------------
    # 查询
    # ------------------------------------------------------------------

    @staticmethod
    def list(db: Session, query: NoteListQuery) -> PageResult[NoteOut]:
        """分页查询笔记；默认仅当前版本；分类多选 OR 命中 + 未分类哨兵。"""
        stmt = select(Note)
        if not query.include_all_versions:
            stmt = stmt.where(Note.is_current.is_(True))

        tokens: List[str] = []
        for raw in query.category_ids or []:
            token = str(raw).strip() if raw is not None else ""
            if token:
                tokens.append(token)
        if query.category_id:
            legacy = str(query.category_id).strip()
            if legacy:
                tokens.append(legacy)

        if tokens:
            real_ids: List[str] = []
            seen = set()
            want_uncategorized = False
            for token in tokens:
                # 旧哨兵兼容沿用原有 .lower() 语义；真实分类 id 不做大小写改写
                if token.lower() in UNCATEGORIZED_TOKENS:
                    want_uncategorized = True
                elif token not in seen:
                    seen.add(token)
                    real_ids.append(token)

            conditions = []
            if real_ids:
                linked = select(NoteCategoryLink.task_id).where(
                    NoteCategoryLink.category_id.in_(real_ids)
                )
                conditions.append(Note.task_id.in_(linked))
            if want_uncategorized:
                any_linked = select(NoteCategoryLink.task_id)
                conditions.append(Note.task_id.not_in(any_linked))
            if conditions:
                stmt = stmt.where(or_(*conditions)).distinct()

        if query.keyword:
            pattern = f"%{query.keyword.strip()}%"
            stmt = stmt.where(or_(Note.title.like(pattern), Note.content.like(pattern)))
        if query.task_id:
            stmt = stmt.where(Note.task_id == query.task_id)

        total = int(db.scalar(select(func.count()).select_from(stmt.subquery())) or 0)
        sort_field = query.sort[1:] if query.sort.startswith("-") else query.sort
        column = getattr(Note, sort_field)
        column = column.desc() if query.sort.startswith("-") else column.asc()
        stmt = stmt.order_by(column).offset((query.page - 1) * query.page_size).limit(query.page_size)
        notes = db.scalars(stmt).all()
        task_ids = [note.task_id for note in notes]
        category_map = NoteDAO.category_ids_for_tasks(db, task_ids)
        media_map = NoteDAO.media_refs_for_tasks(db, task_ids)
        return PageResult[NoteOut](
            items=[
                NoteDAO.to_out(
                    note,
                    category_ids=category_map.get(note.task_id, []),
                    media_ref=media_map.get(note.task_id),
                )
                for note in notes
            ],
            total=total,
            page=query.page,
            page_size=query.page_size,
        )

    @staticmethod
    def versions(db: Session, task_id: str) -> List[Note]:
        """按版本号升序列出某任务的全部版本。"""
        return (
            db.query(Note)
            .filter(Note.task_id == task_id)
            .order_by(Note.version.asc())
            .all()
        )

    @staticmethod
    def prune_versions(db: Session, keep: int = 20, days: int = 90) -> int:
        """每任务保留最近 keep 版且 days 天内的版本，当前版本永不清理。"""
        cutoff = utcnow_naive() - timedelta(days=days)
        task_ids = [row[0] for row in db.query(Note.task_id).distinct().all()]
        deleted = 0
        try:
            for task_id in task_ids:
                versions = (
                    db.query(Note)
                    .filter(Note.task_id == task_id)
                    .order_by(Note.version.desc())
                    .all()
                )
                recent_ids = {note.id for note in versions[:keep]}
                for note in versions:
                    if note.is_current or note.id in recent_ids:
                        continue
                    if note.created_at is not None and note.created_at < cutoff:
                        db.delete(note)
                        deleted += 1
            db.commit()
            return deleted
        except Exception:
            db.rollback()
            raise

    @staticmethod
    def count_by_category(db: Session) -> Dict[str, int]:
        """按关联表统计各分类的当前版本笔记数（数值语义不变）。"""
        current_tasks = select(Note.task_id).where(Note.is_current.is_(True))
        rows = (
            db.query(
                NoteCategoryLink.category_id,
                func.count(func.distinct(NoteCategoryLink.task_id)),
            )
            .filter(NoteCategoryLink.task_id.in_(current_tasks))
            .group_by(NoteCategoryLink.category_id)
            .all()
        )
        return {str(category_id): int(count) for category_id, count in rows}

    @staticmethod
    def detach_category(db: Session, category_id: str) -> int:
        """legacy 兜底：清理仍指向该分类的 ``notes.category_id`` 镜像列。

        权威关联由 :meth:`delete_links_by_category` 负责；本方法仅保证不残留
        「指向已删分类」的脏镜像，返回受影响行数。
        """
        try:
            count = (
                db.query(Note)
                .filter(Note.category_id == category_id)
                .update({Note.category_id: None}, synchronize_session=False)
            )
            db.commit()
            return int(count or 0)
        except Exception:
            db.rollback()
            raise
