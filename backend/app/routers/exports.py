"""异步批量导出 API：创建任务 → 轮询进度 → 下载 ZIP。"""

from typing import List

from fastapi import APIRouter
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.services.export_service import (
    create_export_task,
    get_export_status,
    get_export_zip_path,
    list_exports,
)
from app.utils.response import ResponseWrapper as R

router = APIRouter()


class ExportBatchRequest(BaseModel):
    task_ids: List[str] = Field(default_factory=list)
    include_screenshots: bool = True


@router.post("/exports/batch")
def create_export(data: ExportBatchRequest):
    """提交异步导出任务，立即返回 export_id。"""
    try:
        status = create_export_task(data.task_ids, data.include_screenshots)
        return R.success(status)
    except ValueError as exc:
        return R.error(msg=str(exc), code=400)
    except Exception as exc:
        return R.error(msg=f"提交导出失败: {exc}", code=500)


@router.get("/exports")
def list_export_history():
    """列出导出历史（最近 50 条，含进行中/失败任务）。"""
    return R.success(list_exports())


@router.get("/exports/{export_id}")
def query_export(export_id: str):
    """查询导出进度与缺失截图数。"""
    status = get_export_status(export_id)
    if status is None:
        return R.error(msg="导出任务不存在", code=404)
    return R.success(status)


@router.get("/exports/{export_id}/download")
def download_export(export_id: str):
    """下载已完成的 ZIP 包。"""
    path = get_export_zip_path(export_id)
    if path is None:
        return R.error(msg="导出文件不存在或任务未完成", code=404)
    return FileResponse(
        path,
        media_type="application/zip",
        filename=f"bilinote_export_{export_id[:8]}.zip",
    )
