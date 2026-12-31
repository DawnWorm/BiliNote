"""原视频关联路径解析与系统默认播放器拉起。

统一收口 ``transcription_records`` 中存量的三类路径形态：
* 在线任务：``video_url`` 为外部 http(s) 链接，``local_file_path`` 为空；
* 新离线任务：``local_file_path`` 为绝对路径，``video_url`` 为 ``/uploads/xxx``；
* 历史离线任务：``local_file_path`` 可能为相对文件名或迁移时写入的 mp3 路径。

所有路径必须先 ``resolve()`` 并落在允许的根目录内，禁止符号链接逃逸；
``open_local_media`` 仅接受 ``task_id``，不接受客户端直接传路径。
"""

import os
import platform
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from app.db.engine import SessionLocal
from app.db.models.transcription_records import TranscriptionRecord

BACKEND_ROOT = Path(__file__).resolve().parents[2]

VIDEO_EXTS = frozenset({
    ".mp4", ".mkv", ".mov", ".avi", ".webm", ".m4v", ".flv", ".ts", ".wmv", ".mpeg", ".mpg",
})
AUDIO_EXTS = frozenset({
    ".mp3", ".m4a", ".wav", ".flac", ".aac", ".ogg", ".opus", ".wma",
})


def get_upload_dir() -> Path:
    """读取 UPLOAD_DIR，兼容相对路径（相对后端根目录）。"""
    raw = os.getenv("UPLOAD_DIR", "uploads")
    path = Path(raw)
    if not path.is_absolute():
        path = BACKEND_ROOT / path
    return path.resolve()


def get_allowed_roots() -> Tuple[Path, ...]:
    """允许作为本地媒体来源的根目录。"""
    from app.utils.path_helper import get_data_dir

    roots = [get_upload_dir(), Path(get_data_dir()).resolve()]
    seen: List[Path] = []
    for root in roots:
        if root not in seen:
            seen.append(root)
    return tuple(seen)


def is_offline(record: TranscriptionRecord) -> bool:
    """是否为离线本地文件记录。"""
    return (record.source_type or "").lower() in {"offline", "local"} or (record.platform or "").lower() == "local"


def _is_safe_under(path: Path) -> bool:
    try:
        resolved = path.resolve()
    except OSError:
        return False
    return any(resolved == root or root in resolved.parents for root in get_allowed_roots())


def _candidate_paths(record: TranscriptionRecord) -> List[Path]:
    """按优先级给出该离线记录可能的绝对路径候选（不要求存在）。"""
    upload_dir = get_upload_dir()
    candidates: List[Path] = []

    def add(path: Path) -> None:
        if path not in candidates:
            candidates.append(path)

    # 1) /uploads/xxx 始终指向用户上传的原始文件（优先级最高）
    video_url = (record.video_url or "").strip()
    if video_url.startswith("/uploads/"):
        name = Path(video_url).name
        if name:
            add((upload_dir / name).resolve())

    # 2) local_file_path（相对文件名 / uploads/xxx / data/xxx / 绝对路径）
    local_path = (record.local_file_path or "").strip()
    if local_path:
        p = Path(local_path)
        if p.is_absolute():
            add(p.resolve())
        else:
            add((upload_dir / p.name).resolve())
            add((BACKEND_ROOT / p).resolve())

    # 3) 迁移时可能落的是同目录 mp3，优先回退到同名原视频
    expanded: List[Path] = []
    for candidate in candidates:
        expanded.append(candidate)
        if candidate.suffix.lower() in AUDIO_EXTS:
            for ext in VIDEO_EXTS:
                sibling = candidate.with_suffix(ext)
                if sibling.exists() and sibling not in expanded:
                    expanded.insert(0, sibling)
                    break
    return expanded


def resolve_local_media_path(record: TranscriptionRecord) -> Optional[Path]:
    """返回实际存在且安全的本地媒体文件绝对路径；不存在则返回 None。"""
    if not is_offline(record):
        return None
    for candidate in _candidate_paths(record):
        if _is_safe_under(candidate) and candidate.is_file():
            return candidate.resolve()
    return None


def get_recorded_local_path(record: TranscriptionRecord) -> Optional[str]:
    """返回用于展示/复制的路径：优先真实存在的文件，其次记录中的绝对路径。

    文件已被移动或删除时仍返回记录路径，供用户复制后自行查找（RV-08）。
    """
    if not is_offline(record):
        return None
    existing = resolve_local_media_path(record)
    if existing is not None:
        return str(existing)
    for candidate in _candidate_paths(record):
        if _is_safe_under(candidate):
            return str(candidate)
    raw = (record.local_file_path or "").strip()
    return raw or None


def build_media_ref(record: TranscriptionRecord) -> Dict[str, Any]:
    """构建附着在 NoteOut 上的原视频关联字段。"""
    return {
        "source_type": record.source_type or "online",
        "platform": record.platform or "bilibili",
        "video_url": record.video_url,
        "local_file_path": get_recorded_local_path(record),
    }


def open_local_media(task_id: str) -> str:
    """用系统默认程序打开 task_id 对应的离线原视频，返回打开的绝对路径。"""
    if not task_id:
        raise ValueError("缺少任务 ID")
    with SessionLocal() as db:
        record = db.query(TranscriptionRecord).filter(
            TranscriptionRecord.task_id == task_id
        ).first()
        if record is None:
            raise FileNotFoundError("转写记录不存在")
        if not is_offline(record):
            raise ValueError("在线记录请使用「打开原视频」跳转浏览器")
        path = resolve_local_media_path(record)
        if path is None:
            raise FileNotFoundError("本地文件不存在或已被移动，可复制路径后手动查找")

    system = platform.system()
    try:
        if system == "Darwin":
            subprocess.Popen(["open", str(path)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        elif system == "Windows":
            os.startfile(str(path))  # type: ignore[attr-defined]
        elif system == "Linux":
            subprocess.Popen(["xdg-open", str(path)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            raise ValueError(f"当前系统 ({system}) 不支持自动打开，请复制路径手动打开")
    except OSError as exc:
        raise ValueError(f"无法调用系统默认播放器：{exc}；请复制路径手动打开") from exc
    return str(path)
