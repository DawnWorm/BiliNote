"""跨 DAO 编排：级联删除、批次聚合与重试一致性。"""

import os
from pathlib import Path
from typing import Any, Dict, Optional

from app.db.engine import SessionLocal
from app.db.note_dao import NoteDAO
from app.db.transcription_dao import TranscriptionDAO
from app.enmus.task_status_enums import TaskStatus
from app.utils.logger import get_logger

logger = get_logger(__name__)

RESULT_FILE_SUFFIXES = (
    ".json",
    ".status.json",
    "_audio.json",
    "_transcript.json",
    "_markdown.md",
    "_markdown.status.json",
)


def _results_dir() -> Path:
    return Path(os.getenv("NOTE_OUTPUT_DIR", "note_results"))


class LibraryService:
    """资料库领域服务（所有写库均自管 Session，可跨线程调用）。"""

    @staticmethod
    def delete_task_cascade(task_id: str) -> bool:
        """删除记录、全部笔记版本、旧 video_tasks 映射与该任务结果文件。

        删除幂等：记录不存在时返回 False，结果文件删除失败只记日志。
        """
        if not task_id:
            return False
        local_file_path: Optional[str] = None
        deleted = 0
        with SessionLocal() as db:
            record = TranscriptionDAO.get_by_task_id(db, task_id)
            if record is not None:
                local_file_path = record.local_file_path
            deleted += NoteDAO.delete_by_task(db, task_id)
            deleted += TranscriptionDAO.delete(db, task_id)
        if deleted == 0:
            return False

        results_dir = _results_dir()
        for suffix in RESULT_FILE_SUFFIXES:
            path = results_dir / f"{task_id}{suffix}"
            try:
                path.unlink(missing_ok=True)
            except OSError as exc:
                logger.warning(f"删除结果文件失败 {path}: {exc}")

        # 仅删除 uploads/ 目录内由 /local/upload 写入的文件
        if local_file_path:
            try:
                uploads_root = Path("uploads").resolve()
                candidate = Path(local_file_path)
                if not candidate.is_absolute():
                    candidate = uploads_root / candidate
                candidate = candidate.resolve()
                if candidate.parent == uploads_root and candidate.is_file():
                    candidate.unlink()
            except OSError as exc:
                logger.warning(f"删除本地上传文件失败 {local_file_path}: {exc}")
        return True

    @staticmethod
    def retry(task_id: str) -> str:
        """把失败/中断任务重置为 PENDING；记录不存在时抛出 ValueError。"""
        with SessionLocal() as db:
            record = TranscriptionDAO.get_by_task_id(db, task_id)
            if record is None:
                raise ValueError(f"转写记录不存在: {task_id}")
            TranscriptionDAO.upsert(
                db,
                {
                    "task_id": task_id,
                    "status": TaskStatus.PENDING.value,
                    "error_message": "",
                },
            )
        return task_id

    @staticmethod
    def aggregate_batch(batch_id: str) -> Dict[str, Any]:
        """聚合批次进度。"""
        with SessionLocal() as db:
            return TranscriptionDAO.aggregate_batch(db, batch_id)

    @staticmethod
    def migrate_legacy_json() -> Dict[str, int]:
        """兼容类图接口的迁移入口。"""
        from app.services.data_migration import migrate_legacy_json

        return migrate_legacy_json()
