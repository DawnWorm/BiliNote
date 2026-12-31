"""离线转写（上传 / 批量提交 / 批次进度）的 Pydantic schema。"""

from typing import Any, Dict, List, Optional

from pydantic import BaseModel, ConfigDict, Field


class LocalFileItem(BaseModel):
    """前端上传成功后回传的单个文件引用。"""

    url: str
    path: str
    name: Optional[str] = None
    size: int = 0


class LocalUploadOut(BaseModel):
    """上传结果。"""

    url: str
    path: str
    name: Optional[str] = None
    size: int = 0


class LocalGenerateRequest(BaseModel):
    """批量提交本地文件。"""

    files: List[LocalFileItem] = Field(default_factory=list)
    config: Dict[str, Any] = Field(default_factory=dict)
    batch_id: Optional[str] = None


class BatchProgressOut(BaseModel):
    """批次聚合进度。"""

    model_config = ConfigDict(from_attributes=True)

    batch_id: str
    total: int = 0
    success: int = 0
    failed: int = 0
    running: int = 0
    items: List[Dict[str, Any]] = Field(default_factory=list)
