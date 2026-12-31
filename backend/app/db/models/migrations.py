"""轻量迁移版本标记表（不引入 Alembic）。"""

from sqlalchemy import Column, DateTime, String, func

from app.db.engine import Base
from app.db.models.transcription_records import utcnow_naive


class MigrationRecord(Base):
    """已成功执行的迁移版本。"""

    __tablename__ = "migrations"

    version = Column(String, primary_key=True)
    applied_at = Column(DateTime, nullable=False, default=utcnow_naive, server_default=func.now())

    def __repr__(self) -> str:
        return f"<MigrationRecord version={self.version}>"
