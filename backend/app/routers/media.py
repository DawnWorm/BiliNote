"""原视频打开 API：按 task_id 调用系统默认播放器打开离线源文件。"""

from fastapi import APIRouter
from pydantic import BaseModel

from app.services.media_service import open_local_media
from app.utils.response import ResponseWrapper as R

router = APIRouter()


class OpenMediaRequest(BaseModel):
    task_id: str


@router.post("/media/open")
def open_media(data: OpenMediaRequest):
    """仅离线记录有效；不接受客户端直接传路径。"""
    try:
        path = open_local_media(data.task_id)
        return R.success({"opened": True, "path": path})
    except FileNotFoundError as exc:
        return R.error(msg=str(exc), code=404)
    except ValueError as exc:
        return R.error(msg=str(exc), code=400)
    except Exception as exc:
        return R.error(msg=f"打开失败: {exc}", code=500)
