"""迁移版本标记 DAO。"""

from datetime import datetime
from typing import Optional

from sqlalchemy.orm import Session

from app.db.models.migrations import MigrationRecord
from app.schemas.common import utcnow_naive


class MigrationDAO:
    """迁移版本幂等闸门。"""

    @staticmethod
    def get(db: Session, version: str) -> Optional[MigrationRecord]:
        """查询某个迁移版本是否已应用。"""
        return db.query(MigrationRecord).filter(MigrationRecord.version == version).first()

    @staticmethod
    def has_version(db: Session, version: str) -> bool:
        """幂等判断。"""
        return MigrationDAO.get(db, version) is not None

    @staticmethod
    def mark_applied(db: Session, version: str, applied_at: Optional[datetime] = None) -> MigrationRecord:
        """记录迁移版本（重复调用不报错）。"""
        record = MigrationDAO.get(db, version)
        try:
            if record is None:
                record = MigrationRecord(
                    version=version,
                    applied_at=applied_at or utcnow_naive(),
                )
                db.add(record)
            else:
                record.applied_at = applied_at or utcnow_naive()
            db.commit()
            db.refresh(record)
            return record
        except Exception:
            db.rollback()
            raise
