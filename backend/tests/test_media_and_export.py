"""视频关联打开与异步批量导出 API 测试。"""

import io
import json
import time
import zipfile
from pathlib import Path

import pytest

from app.db.engine import SessionLocal
from app.db.note_dao import NoteDAO
from app.db.transcription_dao import TranscriptionDAO
from app.services import export_service as export_module
from app.services import media_service


def _create_note(task_id, title, content, **record_fields):
    with SessionLocal() as db:
        payload = {"task_id": task_id, "title": title, "status": "SUCCESS"}
        payload.update(record_fields)
        TranscriptionDAO.upsert(db, payload)
        note = NoteDAO.upsert_version(db, task_id=task_id, title=title, content=content)
        return note.id


def _wait_export(client, export_id, timeout=5.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        body = client.get(f"/api/exports/{export_id}").json()
        if body["data"]["status"] in {"SUCCESS", "FAILED"}:
            return body["data"]
        time.sleep(0.02)
    raise AssertionError("导出任务未在时限内结束")


def test_note_out_exposes_media_refs(client, tmp_root):
    online_id = "t-online-001"
    offline_id = "t-offline-001"
    upload_dir = tmp_root / "uploads"
    media_file = upload_dir / "abc_demo.mp4"
    media_file.write_bytes(b"fake-video")

    _create_note(
        online_id, "在线标题", "正文",
        source_type="online", platform="bilibili",
        video_url="https://www.bilibili.com/video/BV1xx411c7mD",
    )
    _create_note(
        offline_id, "离线标题", "正文",
        source_type="offline", platform="local",
        video_url="/uploads/abc_demo.mp4",
        local_file_path=str(media_file),
    )

    listed = client.get("/api/notes").json()["data"]["items"]
    items = {item["task_id"]: item for item in listed}
    assert items[online_id]["video_url"] == "https://www.bilibili.com/video/BV1xx411c7mD"
    assert items[online_id]["local_file_path"] is None
    assert items[offline_id]["source_type"] == "offline"
    assert items[offline_id]["local_file_path"] == str(media_file.resolve())

    note_id = items[offline_id]["id"]
    detail = client.get(f"/api/notes/{note_id}").json()["data"]
    assert detail["local_file_path"] == str(media_file.resolve())


def test_open_media_only_for_offline_existing_files(client, tmp_root, monkeypatch):
    upload_dir = tmp_root / "uploads"
    media_file = upload_dir / "open_demo.mp4"
    media_file.write_bytes(b"fake-video")
    offline_id = "t-open-offline"
    online_id = "t-open-online"
    missing_id = "t-open-missing"

    _create_note(
        offline_id, "离线", "正文",
        source_type="offline", platform="local",
        video_url="/uploads/open_demo.mp4",
        local_file_path=str(media_file),
    )
    _create_note(
        online_id, "在线", "正文",
        source_type="online", platform="bilibili",
        video_url="https://www.bilibili.com/video/BV1xx411c7mD",
    )
    _create_note(
        missing_id, "丢失", "正文",
        source_type="offline", platform="local",
        video_url="/uploads/gone.mp4",
        local_file_path=str(upload_dir / "gone.mp4"),
    )

    calls = []
    monkeypatch.setattr(
        media_service.subprocess,
        "Popen",
        lambda args, **kwargs: calls.append(args),
    )

    assert client.post("/api/media/open", json={"task_id": online_id}).json()["code"] == 400
    assert client.post("/api/media/open", json={"task_id": "not-exist"}).json()["code"] == 404
    assert client.post("/api/media/open", json={"task_id": missing_id}).json()["code"] == 404

    ok = client.post("/api/media/open", json={"task_id": offline_id}).json()
    assert ok["code"] == 0 and ok["data"]["opened"] is True
    assert len(calls) == 1 and str(media_file.resolve()) in calls[0]


def test_resolve_legacy_relative_and_prefer_video_over_mp3(tmp_root, monkeypatch):
    upload_dir = tmp_root / "uploads"
    video = upload_dir / "legacy_demo.mp4"
    audio = upload_dir / "legacy_demo.mp3"
    video.write_bytes(b"video")
    audio.write_bytes(b"audio")

    with SessionLocal() as db:
        record = TranscriptionDAO.upsert(
            db,
            {
                "task_id": "t-legacy",
                "source_type": "offline",
                "platform": "local",
                "video_url": "",
                "local_file_path": "legacy_demo.mp3",
            },
        )
    assert media_service.resolve_local_media_path(record) == video.resolve()

    # 越界路径必须拒绝
    outside = tmp_root.parent / "outside.mp4"
    outside.write_bytes(b"x")
    with SessionLocal() as db:
        bad = TranscriptionDAO.upsert(
            db,
            {
                "task_id": "t-escape",
                "source_type": "offline",
                "platform": "local",
                "local_file_path": str(outside),
            },
        )
    assert media_service.resolve_local_media_path(bad) is None
    outside.unlink(missing_ok=True)


def test_async_batch_export_zip_with_screenshots(client, tmp_path, monkeypatch):
    export_root = tmp_path / "exports"
    export_root.mkdir()
    shot_dir = tmp_path / "screenshots"
    shot_dir.mkdir()
    shot = shot_dir / "screenshot_000_abc.jpg"
    shot.write_bytes(b"jpeg-bytes")
    monkeypatch.setattr(export_module, "EXPORT_ROOT", export_root)
    monkeypatch.setattr(export_module, "_screenshot_roots", lambda: [shot_dir])
    export_module._JOBS.clear()

    tid1, tid2 = "t-export-1", "t-export-2"
    _create_note(
        tid1, "中文标题：测试一",
        "正文 ![](/static/screenshots/screenshot_000_abc.jpg)\n"
        "缺图 ![](/static/screenshots/not_found.jpg)\n"
        "外链 ![](https://example.com/a.png)",
        source_type="online", platform="bilibili",
        video_url="https://www.bilibili.com/video/BV1xx411c7mD",
    )
    _create_note(
        tid2, "中文标题：测试二",
        "纯文本正文",
        source_type="online", platform="bilibili",
        video_url="https://www.bilibili.com/video/BV1yy411c7mE",
    )

    created = client.post(
        "/api/exports/batch",
        json={"task_ids": [tid1, tid2, tid2], "include_screenshots": True},
    ).json()
    assert created["code"] == 0
    export_id = created["data"]["export_id"]
    assert created["data"]["total"] == 2

    status = _wait_export(client, export_id)
    assert status["status"] == "SUCCESS"
    assert status["done"] == 2
    assert status["screenshots"] == 1
    assert status["missing_images"] == 1

    download = client.get(f"/api/exports/{export_id}/download")
    assert download.status_code == 200
    with zipfile.ZipFile(io.BytesIO(download.content)) as archive:
        names = set(archive.namelist())
        assert "index.md" in names and "export_report.json" in names
        assert "01_中文标题：测试一.md" in names
        assert "02_中文标题：测试二.md" in names
        key = f"images/{tid1}_screenshot_000_abc.jpg"
        assert key in names and archive.read(key) == b"jpeg-bytes"
        first_md = archive.read("01_中文标题：测试一.md").decode("utf-8")
        assert f"![]({key})" in first_md
        assert "![](https://example.com/a.png)" in first_md
        report = json.loads(archive.read("export_report.json").decode("utf-8"))
        assert report["missing_images"] == 1
        assert report["warnings"][0]["type"] == "missing_screenshot"


def test_export_history_keeps_multiple_exports(client, tmp_path, monkeypatch):
    export_root = tmp_path / "exports"
    export_root.mkdir()
    monkeypatch.setattr(export_module, "EXPORT_ROOT", export_root)
    monkeypatch.setattr(export_module, "_screenshot_roots", lambda: [])
    export_module._JOBS.clear()

    tid = "t-history-1"
    _create_note(tid, "历史导出测试", "正文", source_type="online", platform="bilibili",
                 video_url="https://www.bilibili.com/video/BV1xx411c7mD")

    ids = []
    for _ in range(2):
        res = client.post("/api/exports/batch", json={"task_ids": [tid]}).json()
        assert res["code"] == 0
        ids.append(res["data"]["export_id"])
        status = _wait_export(client, ids[-1])
        assert status["status"] == "SUCCESS"

    history = client.get("/api/exports").json()
    assert history["code"] == 0
    items = history["data"]
    assert len(items) == 2
    assert {item["export_id"] for item in items} == set(ids)
    assert all(item["status"] == "SUCCESS" and item["total"] == 1 for item in items)
    assert all(item["created_at"].endswith("Z") for item in items)
    # 两次导出的 ZIP 均独立可下载
    for export_id in ids:
        assert client.get(f"/api/exports/{export_id}/download").status_code == 200
