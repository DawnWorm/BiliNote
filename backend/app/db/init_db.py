"""数据库初始化入口：建表 + 存量数据迁移（迁移由本函数末尾统一触发）。"""

from app.db.engine import Base, get_engine
# 导入全部 ORM 模型，确保 Base.metadata.create_all 能建出所有表
from app.db.models import (  # noqa: F401
    MigrationRecord,
    Note,
    NoteCategory,
    NoteCategoryLink,
    TranscriptionRecord,
)
from app.db.models.models import Model  # noqa: F401
from app.db.models.providers import Provider  # noqa: F401
from app.db.models.video_tasks import VideoTask  # noqa: F401
from app.utils.logger import get_logger

logger = get_logger(__name__)


def init_db():
    """建表并执行轻量迁移；迁移失败只记日志，不阻塞后端启动。"""
    engine = get_engine()
    Base.metadata.create_all(bind=engine)

    # 延迟导入避免 services -> db -> init_db 的循环依赖
    from app.services.data_migration import run_migrations

    try:
        run_migrations()
    except Exception as exc:
        logger.error(f"存量数据迁移失败（不影响后端启动）: {exc}", exc_info=True)
