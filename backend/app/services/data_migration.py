"""存量 note_results/*.json 的幂等迁移、单分类→多对多关联迁移与重启状态清理。

由 ``app.db.init_db.init_db()`` 在 create_all 之后调用；任何异常只记日志，
不阻塞后端启动。原始 JSON 文件一律保留，DB 只保存路径引用。

迁移版本串行执行、各自独立幂等闸门：
* ``001``：存量 JSON 回灌（transcription_records / notes）。
* ``002``：把 ``notes.category_id`` 单值镜像搬到 ``note_category_links``。
"""

import json
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from sqlalchemy import select

from app.db.engine import SessionLocal
from app.db.migration_dao import MigrationDAO
from app.db.models.note_categories import NoteCategory
from app.db.models.note_category_links import NoteCategoryLink
from app.db.models.notes import Note
from app.db.note_dao import NoteDAO
from app.db.transcription_dao import TranscriptionDAO
from app.enmus.task_status_enums import TaskStatus
from app.schemas.common import normalize_status, utcnow_naive
from app.utils.logger import get_logger

logger = get_logger(__name__)

MIGRATION_VERSION = "2026.11.29_001"
# 002：单 category_id 镜像 → note_category_links 多对多关联表
MIGRATION_VERSION_LINKS = "2026.11.29_002"
NOTE_OUTPUT_DIR = Path(os.getenv("NOTE_OUTPUT_DIR", "note_results"))
STALE_MESSAGE = "服务重启中断，请在历史区重试"
KEEP_VERSIONS = 20
MAX_VERSION_AGE_DAYS = 90


def _read_json(path: Path) -> Optional[Dict[str, Any]]:
    """安全读取 JSON 文件，失败返回 None。"""
    try:
        with path.open("r", encoding="utf-8") as handle:
            data = json.load(handle)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError) as exc:
        logger.warning(f"读取迁移源文件失败 {path}: {exc}")
        return None


def _read_status(task_id: str) -> tuple[str, str]:
    """读取 {task_id}.status.json，返回 (归一化状态, message)。"""
    path = NOTE_OUTPUT_DIR / f"{task_id}.status.json"
    data = _read_json(path)
    if not data:
        return TaskStatus.SUCCESS.value, ""
    return normalize_status(data.get("status")), str(data.get("message") or "")


def _extract_markdown_versions(markdown: Any, task_id: str) -> List[Dict[str, Optional[str]]]:
    """把字符串或 Markdown[] 统一展开为按序排列的版本字典列表。"""
    versions: List[Dict[str, Optional[str]]] = []
    if isinstance(markdown, str):
        if markdown.strip():
            versions.append({"content": markdown, "title": None, "style": None, "model_name": None})
    elif isinstance(markdown, list):
        for item in markdown:
            if isinstance(item, str):
                if item.strip():
                    versions.append({"content": item, "title": None, "style": None, "model_name": None})
                continue
            if not isinstance(item, dict):
                continue
            content = item.get("content") or item.get("markdown") or item.get("text") or ""
            if isinstance(content, str) and content.strip():
                versions.append(
                    {
                        "content": content,
                        "title": item.get("title"),
                        "style": item.get("style"),
                        "model_name": item.get("model_name"),
                    }
                )
    if not versions:
        markdown_file = NOTE_OUTPUT_DIR / f"{task_id}_markdown.md"
        if markdown_file.exists():
            try:
                content = markdown_file.read_text(encoding="utf-8")
                if content.strip():
                    versions.append(
                        {"content": content, "title": None, "style": None, "model_name": None}
                    )
            except OSError as exc:
                logger.warning(f"读取 markdown 缓存失败 {markdown_file}: {exc}")
    return versions


def migrate_legacy_json() -> Dict[str, int]:
    """扫描并回灌存量结果文件；重复执行不会产生重复记录或版本。"""
    stats = {"scanned": 0, "records_created": 0, "notes_created": 0, "failed": 0}
    if not NOTE_OUTPUT_DIR.exists():
        return stats

    for path in sorted(NOTE_OUTPUT_DIR.glob("*.json")):
        name = path.name
        if name.endswith(".status.json") or name.endswith("_audio.json") or name.endswith("_transcript.json"):
            continue
        task_id = path.stem
        result = _read_json(path)
        if result is None:
            stats["failed"] += 1
            continue
        stats["scanned"] += 1

        try:
            with SessionLocal() as db:
                record_exists = TranscriptionDAO.get_by_task_id(db, task_id) is not None
                audio_meta = result.get("audio_meta") or {}
                if not isinstance(audio_meta, dict):
                    audio_meta = {}
                raw_info = audio_meta.get("raw_info") or {}
                if not isinstance(raw_info, dict):
                    raw_info = {}
                platform = str(audio_meta.get("platform") or "bilibili")
                status, message = _read_status(task_id)
                video_url = raw_info.get("webpage_url") or raw_info.get("url")
                finished_at = None
                status_path = NOTE_OUTPUT_DIR / f"{task_id}.status.json"
                if status_path.exists():
                    finished_at = datetime.fromtimestamp(status_path.stat().st_mtime, timezone.utc).replace(tzinfo=None)

                if not record_exists:
                    payload = {
                        "task_id": task_id,
                        "source_type": "offline" if platform == "local" else "online",
                        "platform": platform,
                        "video_id": audio_meta.get("video_id"),
                        "video_url": video_url,
                        "title": audio_meta.get("title") or result.get("title"),
                        "cover_url": audio_meta.get("cover_url"),
                        "duration": float(audio_meta.get("duration") or 0),
                        "status": status,
                        "error_message": message or None,
                        "transcript_path": str(NOTE_OUTPUT_DIR / f"{task_id}_transcript.json"),
                        "finished_at": finished_at,
                        "config_snapshot": {"migrated_from": name},
                    }
                    if platform == "local":
                        payload["local_file_path"] = audio_meta.get("file_path")
                    TranscriptionDAO.upsert(db, payload)
                    stats["records_created"] += 1

                existing_versions = NoteDAO.versions(db, task_id)
                if not existing_versions:
                    versions = _extract_markdown_versions(result.get("markdown"), task_id)
                    for version in versions:
                        NoteDAO.upsert_version(
                            db,
                            task_id=task_id,
                            content=version["content"],
                            title=version["title"] or audio_meta.get("title"),
                            style=version["style"],
                            model_name=version["model_name"],
                        )
                        stats["notes_created"] += 1
        except Exception as exc:
            stats["failed"] += 1
            logger.warning(f"迁移结果文件失败 {name}: {exc}", exc_info=True)
    return stats


def mark_stale_tasks_failed() -> int:
    """把非终态记录统一标记为 FAILED（重复执行幂等）。"""
    try:
        with SessionLocal() as db:
            return TranscriptionDAO.mark_interrupted_failed(db, STALE_MESSAGE)
    except Exception as exc:
        logger.error(f"标记中断任务失败时出错: {exc}", exc_info=True)
        return 0


def prune_versions() -> int:
    """版本清理：每任务保留最近 20 版且 90 天内，当前版本永不清理。"""
    try:
        with SessionLocal() as db:
            return NoteDAO.prune_versions(db, keep=KEEP_VERSIONS, days=MAX_VERSION_AGE_DAYS)
    except Exception as exc:
        logger.error(f"清理历史版本时出错: {exc}", exc_info=True)
        return 0


def migrate_single_category_to_links() -> Dict[str, int]:
    """迁移 002：把 ``notes.category_id`` 单值镜像搬到多对多关联表（幂等）。

    规则（架构 §5.3）：
    * 版本闸门：``has_version(002)`` 为 True 直接跳过；
    * 遍历 ``notes`` 中 ``category_id IS NOT NULL`` 的行，按 ``(task_id,
      category_id)`` 去重；同一 task 的多版本不同分类取**并集**；
    * 只写入仍存在的分类，避免 SQLite（FK 未开启）产生悬空关联；
    * ``notes.category_id`` **保留原值不改写**（保留为 legacy 镜像）；
    * 双保险：版本闸门 + 唯一约束 ``uq_note_cat_task_cat``（get_or_create）；
    * 异常向上抛出，由 ``run_migrations`` 吞掉并记日志，**绝不写 marker**，
      下次重启重试。

    28 条基线 / 0 分类 / 0 非空 category_id 时写入 0 条关联，但仍打标记。
    """
    stats: Dict[str, int] = {
        "scanned": 0,
        "pairs": 0,
        "links_created": 0,
        "already_applied": 0,
    }
    with SessionLocal() as db:
        if MigrationDAO.has_version(db, MIGRATION_VERSION_LINKS):
            stats["already_applied"] = 1
            return stats

        # 只统计仍存在的分类，防止已删分类的残留镜像造成悬空关联
        valid_category_ids = {
            str(row[0]) for row in db.execute(select(NoteCategory.id)).all()
        }
        rows = (
            db.execute(
                select(Note.task_id, Note.category_id).where(
                    Note.category_id.is_not(None)
                )
            )
            .all()
        )
        stats["scanned"] = len(rows)

        pairs = set()
        for task_id, category_id in rows:
            tid = str(task_id) if task_id is not None else ""
            cid = str(category_id) if category_id is not None else ""
            if not tid or not cid or cid not in valid_category_ids:
                continue
            pairs.add((tid, cid))
        stats["pairs"] = len(pairs)

        for task_id, category_id in sorted(pairs):
            exists = db.execute(
                select(NoteCategoryLink.id).where(
                    NoteCategoryLink.task_id == task_id,
                    NoteCategoryLink.category_id == category_id,
                )
            ).first()
            if exists is not None:
                continue  # 唯一约束兜底：marker 丢失重跑也不重复
            db.add(
                NoteCategoryLink(
                    id=str(uuid.uuid4()),
                    task_id=task_id,
                    category_id=category_id,
                    created_at=utcnow_naive(),
                )
            )
            stats["links_created"] += 1

        # 关联与 marker 同一事务提交；失败时整体回滚，marker 不写入
        MigrationDAO.mark_applied(db, MIGRATION_VERSION_LINKS)
        logger.info(
            f"迁移 002 完成: version={MIGRATION_VERSION_LINKS}, "
            f"scanned={stats['scanned']}, pairs={stats['pairs']}, "
            f"links_created={stats['links_created']}"
        )
        return stats


def run_migrations() -> Dict[str, Any]:
    """启动期迁移主入口：001 → 002 串行，各自独立闸门；失败只记日志不阻塞启动。"""
    result: Dict[str, Any] = {
        "version": MIGRATION_VERSION,
        "migrated": False,
        "stats": {},
        "stale_marked": 0,
        "versions_pruned": 0,
        "links_stats": {},
    }
    # ---- 001：存量 JSON 回灌（保持原有语义与幂等闸门）----
    try:
        with SessionLocal() as db:
            already_applied = MigrationDAO.has_version(db, MIGRATION_VERSION)
        if not already_applied:
            result["stats"] = migrate_legacy_json()
            result["migrated"] = True

        # 无论是否首次迁移，重启清理与版本裁剪都保持幂等执行
        result["stale_marked"] = mark_stale_tasks_failed()
        result["versions_pruned"] = prune_versions()

        with SessionLocal() as db:
            if not MigrationDAO.has_version(db, MIGRATION_VERSION):
                MigrationDAO.mark_applied(db, MIGRATION_VERSION)
        logger.info(
            f"存量数据迁移完成: version={MIGRATION_VERSION}, stats={result['stats']}, "
            f"stale={result['stale_marked']}, pruned={result['versions_pruned']}"
        )
    except Exception as exc:
        logger.error(f"存量数据迁移 001 失败（不阻塞启动）: {exc}", exc_info=True)

    # ---- 002：单分类 → 多对多关联表（独立闸门，失败不写 marker、不阻塞启动）----
    try:
        result["links_stats"] = migrate_single_category_to_links()
    except Exception as exc:
        logger.error(f"多对多分类迁移 002 失败（不阻塞启动）: {exc}", exc_info=True)

    return result
