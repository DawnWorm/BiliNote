"""T05-C：本地上传 → platform='local' 复用转写引擎 → 批次进度聚合。

用 FakeGenerator 替换真实 NoteGenerator / run_note_task，绝不跑真模型或产生网络下载。
验证 multipart 上传落盘、generate 走 platform='local' 分支并登记 PENDING/offline 记录、
批次聚合按状态统计 success/failed/running。
"""
import uuid

import pytest

from app.db.engine import SessionLocal
from app.db.note_dao import NoteDAO
from app.db.transcription_dao import TranscriptionDAO
from app.enmus.task_status_enums import TaskStatus


QA = "qa_local"


def _code(resp):
    body = resp.json()
    assert "code" in body and "data" in body, f"响应包装缺失: {body}"
    return body


class TestLocalUpload:
    def test_upload_multipart_writes_file(self, client, tmp_root):
        resp = client.post(
            "/api/local/upload",
            files={"file": ("我的讲座.mp4", b"video-content-xyz", "video/mp4")},
        )
        body = _code(resp)
        assert body["code"] == 0
        data = body["data"]
        assert data["url"].startswith("/uploads/")
        assert data["name"] and data["size"] == len(b"video-content-xyz")
        stored = tmp_root / "uploads" / data["path"]
        assert stored.exists() and stored.read_bytes() == b"video-content-xyz"

    def test_upload_safe_filename(self, client):
        resp = client.post(
            "/api/local/upload",
            files={"file": ("../../evil.mp4", b"x", "video/mp4")},
        )
        body = _code(resp)
        assert body["code"] == 0
        assert "/" not in body["data"]["path"] and ".." not in body["data"]["path"]


class TestLocalGenerateBranch:
    def test_generate_uses_local_platform_branch(self, client, monkeypatch):
        import app.routers.local as local_router

        captured = {}

        def fake_run(*args, **kwargs):
            captured["args"] = args

        monkeypatch.setattr(local_router, "run_note_task", fake_run)
        batch_id = f"{QA}_batch_{uuid.uuid4().hex[:6]}"
        body = _code(client.post("/api/local/generate", json={
            "files": [
                {"url": "/uploads/a.mp4", "path": "a.mp4", "name": "A.mp4"},
                {"url": "b.mp4", "path": "b.mp4", "name": "B.mp4"},  # 相对 url 会被补 /uploads/
            ],
            "config": {"model_name": "fake-model", "provider_id": "fake-provider", "quality": "medium"},
            "batch_id": batch_id,
        }))
        assert body["code"] == 0
        data = body["data"]
        assert data["batch_id"] == batch_id and len(data["task_ids"]) == 2
        # run_note_task 位置参数：task_id, video_url, platform(索引2), ...
        assert captured["args"][2] == "local"
        with SessionLocal() as db:
            for task_id in data["task_ids"]:
                rec = TranscriptionDAO.get_by_task_id(db, task_id)
                assert rec.source_type == "offline"
                assert rec.platform == "local"
                assert rec.status == TaskStatus.PENDING.value
                assert rec.batch_id == batch_id
            # 第二个文件 url 被规范化为 /uploads/b.mp4
            rec_b = TranscriptionDAO.get_by_task_id(db, data["task_ids"][1])
            assert rec_b.video_url == "/uploads/b.mp4"

    def test_generate_rejects_missing_config(self, client, monkeypatch):
        import app.routers.local as local_router

        monkeypatch.setattr(local_router, "run_note_task", lambda *a, **k: None)
        body = _code(client.post("/api/local/generate", json={
            "files": [{"url": "/uploads/a.mp4", "path": "a.mp4"}],
            "config": {},
        }))
        assert body["code"] == 400
        body = _code(client.post("/api/local/generate", json={
            "files": [], "config": {"model_name": "m", "provider_id": "p"},
        }))
        assert body["code"] == 400


class TestBatchProgress:
    def test_aggregate_batch_progress(self, client):
        batch_id = f"{QA}_agg_{uuid.uuid4().hex[:6]}"
        statuses = [
            (TaskStatus.SUCCESS.value, None),
            (TaskStatus.FAILED.value, "转写失败"),
            (TaskStatus.TRANSCRIBING.value, None),
            (TaskStatus.PENDING.value, None),
        ]
        task_ids = []
        for idx, (status, msg) in enumerate(statuses):
            tid = f"{QA}_agg_{uuid.uuid4().hex[:6]}_{idx}"
            task_ids.append(tid)
            with SessionLocal() as db:
                TranscriptionDAO.upsert(db, {
                    "task_id": tid,
                    "source_type": "offline",
                    "platform": "local",
                    "status": status,
                    "error_message": msg,
                    "title": f"文件{idx}",
                    "batch_id": batch_id,
                })

        body = _code(client.get(f"/api/local/batches/{batch_id}"))
        assert body["code"] == 0
        data = body["data"]
        assert data["batch_id"] == batch_id
        assert data["total"] == 4
        assert data["success"] == 1 and data["failed"] == 1 and data["running"] == 2
        assert len(data["items"]) == 4
        failed_items = [i for i in data["items"] if i["status"] == TaskStatus.FAILED.value]
        assert failed_items[0]["error_message"] == "转写失败"

    def test_empty_batch(self, client):
        body = _code(client.get(f"/api/local/batches/{QA}_none_{uuid.uuid4().hex[:6]}"))
        assert body["code"] == 0 and body["data"]["total"] == 0


class TestLocalConfigPassthrough:
    """QA 独立复核：本地配置（视频理解/截图/备注/采样/拼图）确实透传到 run_note_task 与 DB。"""

    CONFIG = {
        "model_name": "fake-model",
        "provider_id": "fake-provider",
        "quality": "medium",
        "style": "minimal",
        "format": ["markdown", "screenshot"],
        "extras": "测试备注",
        "video_understanding": True,
        "video_interval": 5,
        "grid_size": [3, 3],
        "screenshot": True,
    }

    @staticmethod
    def _submit(client, monkeypatch, config):
        import app.routers.local as local_router

        captured = {"args": None, "kwargs": None}

        def fake_run(*args, **kwargs):
            captured["args"] = args
            captured["kwargs"] = kwargs

        monkeypatch.setattr(local_router, "run_note_task", fake_run)
        body = _code(client.post("/api/local/generate", json={
            "files": [{"url": "/uploads/qa.mp4", "path": "qa.mp4", "name": "QA.mp4"}],
            "config": config,
            "batch_id": f"{QA}_pass_{uuid.uuid4().hex[:6]}",
        }))
        assert body["code"] == 0, body
        task_id = body["data"]["task_ids"][0]
        assert captured["args"] is not None, "run_note_task 未被调用"
        # 前端读的是详情 API 返回的 config_snapshot（Pydantic 已把 DB 的 JSON 文本解析为 dict）
        detail = _code(client.get(f"/api/transcriptions/{task_id}"))
        assert detail["code"] == 0, detail
        snapshot = detail["data"]["config_snapshot"]
        return captured["args"], task_id, snapshot

    def test_all_custom_fields_forwarded(self, client, monkeypatch):
        # run_note_task 位置参数: 0 task_id, 1 url, 2 platform, 3 quality, 4 link,
        # 5 screenshot, 6 model, 7 provider, 8 format, 9 style, 10 extras,
        # 11 video_understanding, 12 video_interval, 13 grid_size, 14 source, 15 batch
        args, task_id, snapshot = self._submit(client, monkeypatch, dict(self.CONFIG))
        assert args[2] == "local"
        assert args[4] is False, "link 必须为 False（本地文件无在线原片）"
        assert args[5] is True, "screenshot 必须透传 True"
        assert args[8] == ["markdown", "screenshot"]
        assert args[9] == "minimal"
        assert args[10] == "测试备注", "extras 备注未透传"
        assert args[11] is True, "video_understanding 未透传"
        assert args[12] == 5, "video_interval 未透传"
        assert args[13] == [3, 3], "grid_size 未透传"
        assert args[14] == "offline"
        # config_snapshot 完整保存前端提交的字段
        assert snapshot is not None
        for key in ("video_understanding", "video_interval", "grid_size", "extras", "screenshot"):
            assert key in snapshot, f"config_snapshot 缺字段 {key}: {snapshot}"
        assert snapshot["video_understanding"] is True
        assert snapshot["video_interval"] == 5
        assert snapshot["grid_size"] == [3, 3]
        assert snapshot["extras"] == "测试备注"
        assert snapshot["screenshot"] is True

    def test_defaults_when_video_understanding_off(self, client, monkeypatch):
        cfg = {
            "model_name": "fake-model",
            "provider_id": "fake-provider",
            "quality": "fast",
            "style": "minimal",
            "format": ["markdown"],
            "video_understanding": False,
            "video_interval": 0,
            "grid_size": [],
            "screenshot": False,
        }
        args, task_id, snapshot = self._submit(client, monkeypatch, cfg)
        assert args[4] is False
        assert args[5] is False, "关闭视频理解时 screenshot 应为 False"
        assert args[10] is None, "未填备注时 extras 应为 None"
        assert args[11] is False
        assert args[12] == 0
        assert args[13] == []
        assert snapshot["video_understanding"] is False
        assert snapshot["screenshot"] is False
