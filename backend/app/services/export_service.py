"""异步批量导出服务：按选中的笔记生成 ZIP（Markdown + 本地截图）。

设计要点：
* 独立线程池（与 task_serial_executor 隔离），提交即返回，不设超时；
* 状态落 ``exports/{export_id}.status.json``，服务重启后仍可查询；
* 中文标题安全化保留 Unicode（不复用 local.py 的 ASCII-only 清洗）；
* 截图按 Markdown 中的 ``/static/screenshots/...`` 反查，缺失不中断整批。
"""

import json
import os
import re
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from app.db.engine import SessionLocal
from app.db.models.notes import Note
from app.utils.logger import get_logger

logger = get_logger(__name__)

BACKEND_ROOT = Path(__file__).resolve().parents[2]
EXPORT_ROOT = Path(os.getenv("EXPORT_DIR", "exports"))
if not EXPORT_ROOT.is_absolute():
    EXPORT_ROOT = (BACKEND_ROOT / EXPORT_ROOT).resolve()
else:
    EXPORT_ROOT = EXPORT_ROOT.resolve()
EXPORT_ROOT.mkdir(parents=True, exist_ok=True)

_EXECUTOR = ThreadPoolExecutor(max_workers=2, thread_name_prefix="bilinote-export")
_JOBS: Dict[str, Dict[str, Any]] = {}

IMAGE_PATTERN = re.compile(r"!\[([^\]]*)\]\(([^)]+)\)")
INVALID_FILENAME_CHARS = re.compile(r'[\\/:*?"<>|\x00-\x1f]')


def _utcnow_iso() -> str:
    """与既有 API 时间口径一致：UTC ISO 8601 带 Z 后缀。"""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def safe_export_name(title: str, max_length: int = 80) -> str:
    """保留中文的安全文件名：仅替换路径分隔符与系统非法字符。"""
    cleaned = INVALID_FILENAME_CHARS.sub("_", str(title or ""))
    cleaned = re.sub(r"\s+", "_", cleaned).strip("._ ")
    if not cleaned:
        return "未命名笔记"
    return cleaned[:max_length].rstrip("._ ") or "未命名笔记"


def _screenshot_roots() -> List[Path]:
    """寻找生成截图时使用的 OUT_DIR（兼容不同启动 cwd）。"""
    raw = os.getenv("OUT_DIR", "./static/screenshots")
    raw_path = Path(raw)
    candidates: List[Path] = []
    bases = [BACKEND_ROOT, BACKEND_ROOT.parent, Path.cwd()]
    for base in bases:
        candidate = (base / raw_path).resolve() if not raw_path.is_absolute() else raw_path.resolve()
        if candidate not in candidates:
            candidates.append(candidate)
    return [root for root in candidates if root.is_dir()]


def _resolve_screenshot(src: str) -> Optional[tuple]:
    """把 /static/screenshots/xxx 映射为真实图片路径，越界或缺失返回 None。"""
    if not src.startswith("/static/screenshots/"):
        return None
    name = Path(src).name
    if not name or name in {".", ".."}:
        return None
    for root in _screenshot_roots():
        candidate = (root / name).resolve()
        if root in candidate.parents and candidate.is_file():
            return candidate, name
    return None


def _atomic_write_json(path: Path, payload: Dict[str, Any]) -> None:
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _status_path(export_id: str) -> Path:
    return EXPORT_ROOT / f"{export_id}.status.json"


def _zip_path(export_id: str) -> Path:
    return EXPORT_ROOT / f"{export_id}.zip"


def _save_status(job: Dict[str, Any]) -> None:
    _JOBS[job["export_id"]] = job
    try:
        _atomic_write_json(_status_path(job["export_id"]), job)
    except OSError as exc:
        logger.warning(f"写入导出状态文件失败 ({job['export_id']}): {exc}")


def _public_status(job: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "export_id": job["export_id"],
        "status": job["status"],
        "total": job["total"],
        "done": job["done"],
        "missing_images": job["missing_images"],
        "screenshots": job.get("screenshots", 0),
        "file_url": job.get("file_url"),
        "error_message": job.get("error_message"),
        "created_at": job.get("created_at"),
        "finished_at": job.get("finished_at"),
    }


def create_export_task(task_ids: List[str], include_screenshots: bool = True) -> Dict[str, Any]:
    """创建异步导出任务，立即返回初始状态。"""
    unique: List[str] = []
    for raw in task_ids or []:
        value = str(raw or "").strip()
        if value and value not in unique:
            unique.append(value)
    if not unique:
        raise ValueError("请至少选择一篇笔记")

    export_id = uuid.uuid4().hex
    job: Dict[str, Any] = {
        "export_id": export_id,
        "status": "PENDING",
        "total": len(unique),
        "done": 0,
        "missing_images": 0,
        "screenshots": 0,
        "file_url": None,
        "error_message": None,
        "include_screenshots": bool(include_screenshots),
        "task_ids": unique,
        "created_at": _utcnow_iso(),
        "finished_at": None,
    }
    _save_status(job)
    _EXECUTOR.submit(_run_export, export_id)
    return _public_status(job)


def get_export_status(export_id: str) -> Optional[Dict[str, Any]]:
    """查询任务状态；内存优先，文件回退（支持重启后查询）。"""
    if not export_id or not re.fullmatch(r"[a-f0-9]{32}", export_id):
        return None
    job = _JOBS.get(export_id)
    if job is None:
        path = _status_path(export_id)
        if not path.is_file():
            return None
        try:
            job = json.loads(path.read_text(encoding="utf-8"))
            _JOBS[export_id] = job
        except (OSError, ValueError):
            return None
    return _public_status(job)


def list_exports(limit: int = 50) -> List[Dict[str, Any]]:
    """按创建时间倒序列出导出历史（最多 limit 条），来自状态文件。"""
    items: List[Dict[str, Any]] = []
    for path in EXPORT_ROOT.glob("*.status.json"):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            if not payload.get("export_id"):
                continue
            items.append(_public_status(payload))
        except (OSError, ValueError, KeyError):
            continue
    items.sort(key=lambda item: str(item.get("created_at") or ""), reverse=True)
    return items[:limit]


def get_export_zip_path(export_id: str) -> Optional[Path]:
    """仅 SUCCESS 状态返回合法的 ZIP 路径。"""
    status = get_export_status(export_id)
    if not status or status["status"] != "SUCCESS":
        return None
    path = _zip_path(export_id)
    try:
        resolved = path.resolve()
    except OSError:
        return None
    if EXPORT_ROOT not in resolved.parents or not resolved.is_file():
        return None
    return resolved


def cleanup_expired(ttl_hours: int = 24) -> int:
    """清理超过 TTL 的导出 ZIP 与状态文件，返回清理的任务数。"""
    cutoff = datetime.now(timezone.utc) - timedelta(hours=ttl_hours)
    cleaned = 0
    for path in EXPORT_ROOT.glob("*.status.json"):
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            created = datetime.fromisoformat(str(payload.get("created_at") or ""))
            if created.tzinfo is None:
                created = created.replace(tzinfo=timezone.utc)
            if created > cutoff:
                continue
            export_id = path.name[: -len(".status.json")]
            _JOBS.pop(export_id, None)
            _zip_path(export_id).unlink(missing_ok=True)
            path.unlink(missing_ok=True)
            cleaned += 1
        except (OSError, ValueError, KeyError) as exc:
            logger.warning(f"清理导出产物失败 {path}: {exc}")
    return cleaned


def _process_content(
    content: str,
    task_id: str,
    include_screenshots: bool,
    images_to_write: Dict[str, Path],
    warnings: List[Dict[str, Any]],
) -> tuple:
    """重写本地截图为相对路径 images/xxx；其余图片链接原样保留。"""
    if not include_screenshots or not content:
        return content or ""

    def repl(match: re.Match) -> str:
        alt, src = match.group(1) or "", (match.group(2) or "").strip()
        if not src.startswith("/static/screenshots/"):
            return match.group(0)  # 外链 / data URI 原样保留
        resolved = _resolve_screenshot(src)
        if resolved is None:
            warnings.append({
                "task_id": task_id,
                "type": "missing_screenshot",
                "src": src,
                "message": "本地截图文件不存在",
            })
            return match.group(0)
        path, original_name = resolved
        key = f"{task_id}_{original_name}"
        images_to_write[key] = path
        return f"![{alt}](images/{key})"

    return IMAGE_PATTERN.sub(repl, content)


def _run_export(export_id: str) -> None:
    job = _JOBS.get(export_id)
    if job is None:
        return
    job["status"] = "RUNNING"
    _save_status(job)

    zip_path = _zip_path(export_id)
    warnings: List[Dict[str, Any]] = []
    images_to_write: Dict[str, Path] = {}
    lines: List[str] = ["# 导出目录", "", f"- 导出时间：{_utcnow_iso()}", f"- 笔记数：{job['total']}", ""]
    used_names: Set[str] = set()

    try:
        with SessionLocal() as db:
            notes = db.query(Note).filter(
                Note.task_id.in_(job["task_ids"]),
                Note.is_current.is_(True),
            ).all()
        note_map = {note.task_id: note for note in notes}

        with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for index, task_id in enumerate(job["task_ids"], start=1):
                note = note_map.get(task_id)
                if note is None:
                    warnings.append({
                        "task_id": task_id,
                        "type": "missing_note",
                        "message": "当前版本笔记不存在或已删除",
                    })
                    job["done"] += 1
                    _save_status(job)
                    continue

                base_name = safe_export_name(note.title or task_id)
                unique_name = base_name
                suffix = 2
                while unique_name in used_names:
                    unique_name = f"{base_name}_{suffix}"
                    suffix += 1
                used_names.add(unique_name)
                filename = f"{index:02d}_{unique_name}.md"

                content = _process_content(
                    note.content or "",
                    task_id,
                    job["include_screenshots"],
                    images_to_write,
                    warnings,
                )
                archive.writestr(filename, content.rstrip() + "\n")
                lines.append(f"{index}. [{note.title or unique_name}]({filename})")

                job["done"] += 1
                job["missing_images"] = sum(1 for w in warnings if w["type"] == "missing_screenshot")
                _save_status(job)

            for key, image_path in images_to_write.items():
                archive.write(image_path, arcname=f"images/{key}")

            job["screenshots"] = len(images_to_write)
            archive.writestr("index.md", "\n".join(lines).rstrip() + "\n")
            archive.writestr(
                "export_report.json",
                json.dumps(
                    {
                        "export_id": export_id,
                        "exported_at": _utcnow_iso(),
                        "total": job["total"],
                        "exported_notes": len(used_names),
                        "screenshots": len(images_to_write),
                        "missing_images": job["missing_images"],
                        "warnings": warnings,
                    },
                    ensure_ascii=False,
                    indent=2,
                ),
            )

        job["status"] = "SUCCESS"
        job["file_url"] = f"/api/exports/{export_id}/download"
        job["finished_at"] = _utcnow_iso()
        _save_status(job)
    except Exception as exc:
        logger.error(f"批量导出失败 ({export_id}): {exc}", exc_info=True)
        zip_path.unlink(missing_ok=True)
        job["status"] = "FAILED"
        job["error_message"] = f"导出失败：{exc}"
        job["finished_at"] = _utcnow_iso()
        _save_status(job)
