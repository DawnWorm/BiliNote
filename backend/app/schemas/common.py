"""前后端共享的schema基础设施：分页包装、时间序列化与状态归一化。"""

import json
from datetime import datetime, timezone
from typing import Any, Generic, List, Optional, TypeVar

from pydantic import BaseModel

from app.enmus.task_status_enums import TaskStatus

T = TypeVar("T")

# 旧前端/旧 JSON 中出现过的非标准状态值，读入时统一归一化。
_STATUS_ALIASES = {
    "FAILD": TaskStatus.FAILED.value,
    "FAIL": TaskStatus.FAILED.value,
    "ERROR": TaskStatus.FAILED.value,
    "RUNNING": TaskStatus.PARSING.value,
    "COMPLETED": TaskStatus.SUCCESS.value,
    "DONE": TaskStatus.SUCCESS.value,
}
_VALID_STATUSES = {status.value for status in TaskStatus}


class PageResult(BaseModel, Generic[T]):
    """分页响应：{items, total, page, page_size}。"""

    items: List[T]
    total: int = 0
    page: int = 1
    page_size: int = 20


def utcnow_naive() -> datetime:
    """返回 UTC naive datetime（DB 存储格式）。"""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def format_datetime(value: Optional[datetime]) -> Optional[str]:
    """把 DB 中的 UTC naive datetime 序列化为 ISO 8601（带 Z）。"""
    if value is None:
        return None
    if isinstance(value, str):
        return value
    if value.tzinfo is not None:
        value = value.astimezone(timezone.utc).replace(tzinfo=None)
    return value.isoformat() + "Z"


def normalize_status(value: Any) -> str:
    """把任意历史状态值归一化为 TaskStatus 的大写取值。"""
    if isinstance(value, TaskStatus):
        return value.value
    if value is None:
        return TaskStatus.PENDING.value
    text = str(value).strip().upper()
    text = _STATUS_ALIASES.get(text, text)
    return text if text in _VALID_STATUSES else TaskStatus.PENDING.value


def normalize_source_type(value: Optional[str]) -> str:
    """读侧兼容历史的 'local'，新写入统一使用 'offline'（D5）。"""
    if value is None:
        return "online"
    text = str(value).strip().lower()
    if text == "local":
        return "offline"
    return text if text in {"online", "offline"} else "online"


def dump_json(value: Optional[Any]) -> Optional[str]:
    """把 dict/list 快照序列化为 JSON 文本；None 保持 None。"""
    if value is None:
        return None
    if isinstance(value, str):
        return value
    return json.dumps(value, ensure_ascii=False, default=str)


def load_json(value: Optional[str]) -> Optional[Any]:
    """安全地反序列化 JSON 文本，失败返回 None。"""
    if not value:
        return None
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return None


def is_terminal_status(value: Optional[str]) -> bool:
    """判断状态是否属于终态。"""
    return normalize_status(value) in {TaskStatus.SUCCESS.value, TaskStatus.FAILED.value}
