"""转写记录的 Pydantic schema。"""

from datetime import datetime
from typing import List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.enmus.task_status_enums import TaskStatus
from app.schemas.note import NoteOut

SORT_FIELDS = {"created_at", "updated_at", "title", "status"}


class TranscriptionCreate(BaseModel):
    """登记一条转写记录。"""

    task_id: str
    source_type: Literal["online", "offline", "local"] = "online"
    platform: str = "bilibili"
    video_id: Optional[str] = None
    video_url: Optional[str] = None
    title: Optional[str] = None
    cover_url: Optional[str] = None
    local_file_path: Optional[str] = None
    duration: float = 0
    status: Optional[TaskStatus] = None
    error_message: Optional[str] = None
    config_snapshot: Optional[dict] = None
    transcript_path: Optional[str] = None
    batch_id: Optional[str] = None


class TranscriptionPatch(BaseModel):
    """局部更新转写记录；未提供的字段保持不变。"""

    status: Optional[TaskStatus] = None
    error_message: Optional[str] = None
    title: Optional[str] = None
    transcript_path: Optional[str] = None
    finished_at: Optional[datetime] = None
    cover_url: Optional[str] = None
    video_id: Optional[str] = None
    video_url: Optional[str] = None
    duration: Optional[float] = None
    batch_id: Optional[str] = None


class TranscriptionOut(BaseModel):
    """API 输出的转写记录（时间统一为 ISO 8601 UTC）。"""

    model_config = ConfigDict(from_attributes=True)

    id: Optional[str] = None
    task_id: str
    user_id: str = "default"
    source_type: str = "online"
    platform: str = "bilibili"
    video_id: Optional[str] = None
    video_url: Optional[str] = None
    title: Optional[str] = None
    cover_url: Optional[str] = None
    local_file_path: Optional[str] = None
    duration: float = 0
    status: str = TaskStatus.PENDING.value
    error_message: Optional[str] = None
    config_snapshot: Optional[dict] = None
    transcript_path: Optional[str] = None
    batch_id: Optional[str] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    finished_at: Optional[str] = None


class TranscriptionDetail(TranscriptionOut):
    """记录详情：附带关联笔记的全部版本。"""

    notes: List[NoteOut] = Field(default_factory=list)


class TranscriptionListQuery(BaseModel):
    """列表查询参数；sort 前缀 '-' 表示倒序。"""

    keyword: Optional[str] = None
    status: Optional[str] = None
    source_type: Optional[str] = None
    category_id: Optional[str] = None
    start_at: Optional[datetime] = None
    end_at: Optional[datetime] = None
    page: int = Field(1, ge=1)
    page_size: int = Field(20, ge=1, le=200)
    sort: str = "-created_at"

    @field_validator("sort")
    @classmethod
    def validate_sort(cls, value: str) -> str:
        field_name = value[1:] if value.startswith("-") else value
        if field_name not in SORT_FIELDS:
            raise ValueError(f"sort 仅支持 {sorted(SORT_FIELDS)}")
        return value
