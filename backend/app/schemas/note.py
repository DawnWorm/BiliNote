"""笔记的 Pydantic schema。

分类契约（架构 §3.4）：``category_ids`` 为权威数组字段；``category_id``
为 legacy 兼容字段保留不删。写入侧的「未传 / 传空 / 传值」三态由
``model_fields_set`` 判定，切勿用 ``model_dump()`` 里的 ``None`` 直接推断。
"""

from typing import AbstractSet, Any, Dict, List, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

SORT_FIELDS = {"created_at", "updated_at", "title", "version"}

# 「未分类」权威哨兵 + 兼容旧哨兵（列表筛选时用）。
UNCATEGORIZED_TOKENS = frozenset(
    {"__uncategorized__", "none", "null", "uncategorized", "未分类"}
)


def resolve_category_ids(
    payload: Dict[str, Any],
    fields_set: Optional[AbstractSet[str]] = None,
) -> Optional[List[str]]:
    """解析分类三态，返回应写入关联表的 ``category_ids``。

    返回 ``None`` 表示「客户端未传任何分类字段 → 不改关联」；返回列表
    （含空列表）表示「显式指定 → 全量替换」，其中 ``[]`` 为清空转未分类。

    优先级（架构 §3.4 / §8）：

    * ``category_ids`` 在 ``fields_set`` 中 → 直接使用（``None`` 视为 ``[]``）；
    * 仅 ``category_id`` 在 ``fields_set`` 中 → 非 None 映射为单元素数组，
      None 映射为 ``[]``；
    * 两者都在 → ``category_ids`` 优先，``category_id`` 忽略；
    * 都不在 → 返回 ``None``。

    ``fields_set`` 为 None 时（直接以 dict 调用 DAO）退化为「payload 中出现
    的分类键即为显式传入」，保证 DAO 层单独调用时语义一致。
    """
    effective: AbstractSet[str] = fields_set if fields_set is not None else set(payload.keys())
    if "category_ids" in effective:
        raw = payload.get("category_ids")
        if raw is None:
            return []
        return [str(item) for item in raw]
    if "category_id" in effective:
        raw = payload.get("category_id")
        return [str(raw)] if raw is not None and str(raw) != "" else []
    return None


class NoteCreate(BaseModel):
    """新建笔记。"""

    task_id: str
    title: Optional[str] = None
    content: str = ""
    category_ids: Optional[List[str]] = None  # 权威：多分类
    category_id: Optional[str] = None  # legacy 兼容（未传/单值/null）
    style: Optional[str] = None
    model_name: Optional[str] = None


class NoteUpdate(BaseModel):
    """编辑笔记；分类三态由 model_fields_set 判定。"""

    title: Optional[str] = None
    content: Optional[str] = None
    category_ids: Optional[List[str]] = None  # 权威：多分类
    category_id: Optional[str] = None  # legacy 兼容
    style: Optional[str] = None
    model_name: Optional[str] = None


class NoteOut(BaseModel):
    """API 输出的笔记版本。"""

    model_config = ConfigDict(from_attributes=True)

    id: str
    task_id: str
    category_ids: List[str] = Field(default_factory=list)  # 权威：来自关联表
    category_id: Optional[str] = None  # legacy 镜像：category_ids[0] or None
    user_id: str = "default"
    title: Optional[str] = None
    content: Optional[str] = None
    version: int = 1
    is_current: bool = False
    style: Optional[str] = None
    model_name: Optional[str] = None
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
    # 与原视频的关联信息（来自 transcription_records，只读）
    source_type: str = "online"
    platform: str = "bilibili"
    video_url: Optional[str] = None
    local_file_path: Optional[str] = None


class NoteVersionOut(NoteOut):
    """版本列表项（当前与 NoteOut 字段一致，便于前端复用类型）。"""


class NoteListQuery(BaseModel):
    """笔记列表查询参数。

    ``category_ids`` 通过重复 query 参数 ``?category_ids=a&category_ids=b``
    传入（OR 命中）；由路由以 ``Annotated[NoteListQuery, Query()]`` 绑定，
    以便 FastAPI 正确解析重复参数（``Depends()`` 会静默丢弃 List 字段）。
    """

    category_ids: List[str] = Field(default_factory=list)
    category_id: Optional[str] = None  # legacy 单值
    keyword: Optional[str] = None
    task_id: Optional[str] = None
    page: int = Field(1, ge=1)
    page_size: int = Field(20, ge=1, le=200)
    sort: str = "-updated_at"
    include_all_versions: bool = False

    @field_validator("sort")
    @classmethod
    def validate_sort(cls, value: str) -> str:
        field_name = value[1:] if value.startswith("-") else value
        if field_name not in SORT_FIELDS:
            raise ValueError(f"sort 仅支持 {sorted(SORT_FIELDS)}")
        return value


# 向后兼容架构文档中出现的别名
VersionOut = NoteVersionOut

__all__ = [
    "SORT_FIELDS",
    "UNCATEGORIZED_TOKENS",
    "resolve_category_ids",
    "NoteCreate",
    "NoteUpdate",
    "NoteOut",
    "NoteVersionOut",
    "VersionOut",
    "NoteListQuery",
]
