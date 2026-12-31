"""T05-A：19 个新增 API 的端到端测试（TestClient + 隔离临时 DB）。

覆盖：响应包装 code=0、分页/sort 白名单边界、详情带笔记全版本、删除幂等、
分类删除语义、本地上传/批量提交/批次聚合，以及第二轮新增的多对多分类
CRUD / OR 筛选 / 未分类哨兵 / 三态语义 / 旧 category_id 兼容。
测试数据自建自清理，通过 conftest.py 的临时 DB 隔离，绝不触碰真实数据。
"""
import uuid

import pytest

from app.db.engine import SessionLocal
from app.db.note_dao import NoteDAO
from app.db.category_dao import CategoryDAO
from app.db.transcription_dao import TranscriptionDAO
from app.db.models.note_category_links import NoteCategoryLink


QA = "qa_api"


@pytest.fixture(autouse=True)
def _clean_category_links():
    """关联表不在 conftest._clean_tables 清理范围内（SQLite FK 未开启），
    每个用例前后显式清空，保证用例隔离、可重复。"""
    with SessionLocal() as db:
        db.query(NoteCategoryLink).delete(synchronize_session=False)
        db.commit()
    yield
    with SessionLocal() as db:
        db.query(NoteCategoryLink).delete(synchronize_session=False)
        db.commit()


def _tid(tag="t"):
    return f"{QA}_{tag}_{uuid.uuid4().hex[:8]}"


def _create_category(client, name=None):
    """经 API 新建分类，返回分类 id。"""
    name = name or f"qa_cat_{uuid.uuid4().hex[:6]}"
    body = _code(client.post("/api/note-categories", json={"name": name}))
    assert body["code"] == 0, body
    return body["data"]["id"]


def _create_record(task_id, **overrides):
    payload = {
        "task_id": task_id,
        "source_type": "online",
        "platform": "bilibili",
        "title": "QA 测试记录",
        "status": "SUCCESS",
    }
    payload.update(overrides)
    with SessionLocal() as db:
        TranscriptionDAO.upsert(db, payload)


def _code(resp):
    body = resp.json()
    assert "code" in body and "msg" in body and "data" in body, f"响应包装缺失: {body}"
    return body


class TestTranscriptionsAPI:
    """记录 6 个 API。"""

    def test_list_and_pagination(self, client):
        for i in range(3):
            _create_record(_tid(f"list{i}"))
        body = _code(client.get("/api/transcriptions?page=1&page_size=2&sort=-created_at"))
        assert body["code"] == 0
        data = body["data"]
        assert set(["items", "total", "page", "page_size"]).issubset(data)
        assert data["total"] >= 3 and data["page"] == 1 and data["page_size"] == 2
        assert len(data["items"]) == 2

    @pytest.mark.parametrize(
        "query",
        ["page=0", "page=-1", "page_size=999", "page_size=0", "sort=bogus", "sort=title;drop"],
    )
    def test_list_invalid_params_return_422(self, client, query):
        body = _code(client.get(f"/api/transcriptions?{query}"))
        assert body["code"] == 422, f"{query} 应返回 422，实际 {body}"
        assert body["data"] and "errors" in body["data"]

    def test_sort_whitelist_accepted(self, client):
        for field in ["created_at", "-created_at", "title", "status", "updated_at"]:
            body = _code(client.get(f"/api/transcriptions?sort={field}"))
            assert body["code"] == 0, f"合法 sort={field} 被拒绝: {body}"

    def test_get_detail_with_all_note_versions(self, client):
        task_id = _tid("detail")
        _create_record(task_id)
        with SessionLocal() as db:
            NoteDAO.upsert_version(db, task_id, content="第一版", title="版本一")
            NoteDAO.upsert_version(db, task_id, content="第二版", title="版本二")
        body = _code(client.get(f"/api/transcriptions/{task_id}"))
        assert body["code"] == 0
        data = body["data"]
        assert data["task_id"] == task_id
        assert isinstance(data["notes"], list) and len(data["notes"]) == 2
        versions = [n["version"] for n in data["notes"]]
        assert versions == [1, 2]
        assert sum(1 for n in data["notes"] if n["is_current"]) == 1

    def test_get_missing_returns_404(self, client):
        body = _code(client.get(f"/api/transcriptions/{_tid('missing')}"))
        assert body["code"] == 404

    def test_create_and_patch(self, client):
        task_id = _tid("create")
        body = _code(client.post("/api/transcriptions", json={"task_id": task_id, "title": "新建"}))
        assert body["code"] == 0 and body["data"]["task_id"] == task_id
        body = _code(client.patch(
            f"/api/transcriptions/{task_id}",
            json={"status": "FAILED", "error_message": "QA 失败"},
        ))
        assert body["code"] == 0
        assert body["data"]["status"] == "FAILED"
        assert body["data"]["error_message"] == "QA 失败"

    def test_retry_resets_to_pending(self, client):
        task_id = _tid("retry")
        _create_record(task_id, status="FAILED")
        body = _code(client.post(f"/api/transcriptions/{task_id}/retry"))
        assert body["code"] == 0 and body["data"]["task_id"] == task_id
        with SessionLocal() as db:
            assert TranscriptionDAO.get_by_task_id(db, task_id).status == "PENDING"

    def test_delete_is_idempotent_and_cascades_notes(self, client):
        task_id = _tid("del")
        _create_record(task_id)
        with SessionLocal() as db:
            NoteDAO.upsert_version(db, task_id, content="待级联删除")
        first = _code(client.delete(f"/api/transcriptions/{task_id}"))
        second = _code(client.delete(f"/api/transcriptions/{task_id}"))
        assert first["code"] == 0 and first["data"]["deleted"] == 1
        assert second["code"] == 0 and second["data"]["deleted"] == 0
        with SessionLocal() as db:
            assert TranscriptionDAO.get_by_task_id(db, task_id) is None
            assert NoteDAO.versions(db, task_id) == []


class TestNotesAPI:
    """笔记 6 个 API。"""

    def _seed_note(self):
        task_id = _tid("note")
        _create_record(task_id)
        with SessionLocal() as db:
            note = NoteDAO.upsert_version(db, task_id, content="正文 v1", title="标题 v1")
            return task_id, note.id

    def test_create_list_get_update_versions_delete(self, client):
        # POST 新建：用独立 task_id，避免污染后续针对 note_id 的版本链断言
        new_tid = _tid("manualnote")
        body = _code(client.post("/api/notes", json={
            "task_id": new_tid, "title": "手工笔记", "content": "手工正文",
        }))
        assert body["code"] == 0 and body["data"]["task_id"] == new_tid

        task_id, note_id = self._seed_note()
        # GET 列表 / 详情
        body = _code(client.get("/api/notes?page=1&page_size=2"))
        assert body["code"] == 0 and "items" in body["data"]
        body = _code(client.get(f"/api/notes/{note_id}"))
        assert body["code"] == 0 and body["data"]["id"] == note_id

        # PUT 生成新版本
        body = _code(client.put(f"/api/notes/{note_id}", json={"content": "正文 v2"}))
        assert body["code"] == 0 and body["data"]["version"] == 2
        assert body["data"]["content"] == "正文 v2"

        # 版本列表
        body = _code(client.get(f"/api/notes/{note_id}/versions"))
        assert body["code"] == 0 and len(body["data"]) == 2

        # DELETE 删除该 task 全部版本（幂等）
        body = _code(client.delete(f"/api/notes/{note_id}"))
        assert body["code"] == 0 and body["data"]["deleted"] >= 2
        body2 = _code(client.delete(f"/api/notes/{note_id}"))
        assert body2["code"] == 0 and body2["data"]["deleted"] == 0

    def test_list_notes_bad_params(self, client):
        assert _code(client.get("/api/notes?page=0"))["code"] == 422
        assert _code(client.get("/api/notes?page_size=999"))["code"] == 422
        assert _code(client.get("/api/notes?sort=nope"))["code"] == 422

    def test_update_to_uncategorized(self, client):
        task_id, note_id = self._seed_note()
        with SessionLocal() as db:
            cat = CategoryDAO.create(db, {"name": f"qa_cat_{uuid.uuid4().hex[:6]}"})
        _code(client.put(f"/api/notes/{note_id}", json={"category_id": cat.id}))
        body = _code(client.put(f"/api/notes/{note_id}", json={"category_id": None}))
        assert body["code"] == 0 and body["data"]["category_id"] is None


class TestCategoriesAPI:
    """分类 4 个 API。"""

    def test_categories_crud_and_detach(self, client):
        name = f"qa_cat_{uuid.uuid4().hex[:6]}"
        body = _code(client.post("/api/note-categories", json={"name": name, "sort_order": 3}))
        assert body["code"] == 0 and body["data"]["name"] == name
        cat_id = body["data"]["id"]

        # 挂一条笔记到该分类
        task_id = _tid("catnote")
        _create_record(task_id)
        with SessionLocal() as db:
            NoteDAO.upsert_version(db, task_id, content="分类内笔记", category_id=cat_id)

        body = _code(client.get("/api/note-categories"))
        assert body["code"] == 0
        target = [c for c in body["data"] if c["id"] == cat_id][0]
        assert target["note_count"] == 1

        body = _code(client.put(f"/api/note-categories/{cat_id}", json={"name": name + "_new"}))
        assert body["code"] == 0 and body["data"]["name"] == name + "_new"

        # 删除分类 -> 笔记转未分类且保留
        body = _code(client.delete(f"/api/note-categories/{cat_id}"))
        assert body["code"] == 0 and body["data"]["detached"] == 1
        with SessionLocal() as db:
            versions = NoteDAO.versions(db, task_id)
            assert len(versions) == 1 and versions[0].category_id is None

    def test_duplicate_category_name_returns_400(self, client):
        name = f"qa_dup_{uuid.uuid4().hex[:6]}"
        assert _code(client.post("/api/note-categories", json={"name": name}))["code"] == 0
        assert _code(client.post("/api/note-categories", json={"name": name}))["code"] == 400


class TestLocalAPI:
    """本地 3 个 API（深入场景见 test_local_pipeline.py）。"""

    def test_upload_and_generate_and_batch(self, client, tmp_root):
        # multipart 上传
        resp = client.post(
            "/api/local/upload",
            files={"file": ("qa_sample.mp4", b"fake-video-bytes", "video/mp4")},
        )
        body = _code(resp)
        assert body["code"] == 0
        assert body["data"]["url"].startswith("/uploads/")
        stored = tmp_root / "uploads" / body["data"]["path"]
        assert stored.exists() and stored.read_bytes() == b"fake-video-bytes"

        # 批量提交（monkeypatch 掉真实流水线）
        import app.routers.local as local_router

        captured = {}

        def fake_run(*args, **kwargs):
            captured["args"] = args

        original = local_router.run_note_task
        local_router.run_note_task = fake_run
        try:
            batch_id = "qa_batch_" + uuid.uuid4().hex[:8]
            body = _code(client.post("/api/local/generate", json={
                "files": [{"url": body["data"]["url"], "path": body["data"]["path"], "name": "qa_sample.mp4"}],
                "config": {"model_name": "fake", "provider_id": "fake"},
                "batch_id": batch_id,
            }))
            assert body["code"] == 0 and body["data"]["batch_id"] == batch_id
            assert len(body["data"]["task_ids"]) == 1
            task_id = body["data"]["task_ids"][0]
            # 校验 platform='local' 分支（run_note_task 第 3 个位置参数为 platform）
            assert captured["args"][2] == "local"
            with SessionLocal() as db:
                rec = TranscriptionDAO.get_by_task_id(db, task_id)
                assert rec.source_type == "offline" and rec.platform == "local"
                assert rec.status == "PENDING" and rec.batch_id == batch_id

            # 批次进度聚合（默认全 running）
            body = _code(client.get(f"/api/local/batches/{batch_id}"))
            assert body["code"] == 0 and body["data"]["total"] == 1
            assert body["data"]["running"] == 1 and len(body["data"]["items"]) == 1
        finally:
            local_router.run_note_task = original


class TestMultiCategoryAPI:
    """R-02：多对多分类 CRUD / 三态语义 / OR 筛选 / 未分类 / 删除语义 / 旧字段兼容。"""

    @staticmethod
    def _seed_note(client, category_ids=None):
        """经 POST 新建笔记，返回 (task_id, note_id)。"""
        task_id = _tid("mc")
        payload = {"task_id": task_id, "title": "多分类笔记", "content": "正文"}
        if category_ids is not None:
            payload["category_ids"] = category_ids
        body = _code(client.post("/api/notes", json=payload))
        assert body["code"] == 0, body
        return task_id, body["data"]["id"]

    def test_create_three_categories_then_detail_and_versions(self, client):
        """勾选 3 分类保存后详情/版本列表均返回 3 个 category_ids。"""
        cats = [_create_category(client) for _ in range(3)]
        task_id, note_id = self._seed_note(client, cats)

        detail = _code(client.get(f"/api/notes/{note_id}"))
        assert detail["code"] == 0
        data = detail["data"]
        assert set(data["category_ids"]) == set(cats) and len(data["category_ids"]) == 3
        assert data["category_id"] == data["category_ids"][0]  # legacy 镜像

        # 列表也返回权威 category_ids
        listed = _code(client.get("/api/notes", params={"task_id": task_id}))
        assert listed["code"] == 0 and len(listed["data"]["items"]) == 1
        assert set(listed["data"]["items"][0]["category_ids"]) == set(cats)

        # 保存新版本后 category_ids 仍按 task 解析保持一致
        put = _code(client.put(f"/api/notes/{note_id}", json={"content": "正文 v2"}))
        assert put["code"] == 0 and put["data"]["version"] == 2
        assert set(put["data"]["category_ids"]) == set(cats)
        versions = _code(client.get(f"/api/notes/{note_id}/versions"))
        assert versions["code"] == 0 and len(versions["data"]) == 2
        assert all(set(v["category_ids"]) == set(cats) for v in versions["data"])

    def test_three_state_category_semantics(self, client):
        """未传=不改；[]=清空；[..]=替换；旧 category_id 单值/null 映射；双传优先。"""
        cat_a, cat_b = _create_category(client), _create_category(client)
        task_id, note_id = self._seed_note(client, [cat_a])

        # ① 未传任何分类字段 → 不改分类（版本切换天然继承）
        body = _code(client.put(f"/api/notes/{note_id}", json={"content": "改正文"}))
        assert body["code"] == 0 and body["data"]["category_ids"] == [cat_a]
        note_id = body["data"]["id"]

        # ② category_ids: [] → 清空，转未分类
        body = _code(client.put(f"/api/notes/{note_id}", json={"category_ids": []}))
        assert body["code"] == 0 and body["data"]["category_ids"] == []
        assert body["data"]["category_id"] is None
        note_id = body["data"]["id"]

        # ③ category_ids: [a,b] → 全量替换
        body = _code(client.put(f"/api/notes/{note_id}", json={"category_ids": [cat_a, cat_b]}))
        assert body["code"] == 0 and set(body["data"]["category_ids"]) == {cat_a, cat_b}
        note_id = body["data"]["id"]

        # ④ 仅旧 category_id: "a" → 映射为单元素数组
        body = _code(client.put(f"/api/notes/{note_id}", json={"category_id": cat_a}))
        assert body["code"] == 0 and body["data"]["category_ids"] == [cat_a]
        assert body["data"]["category_id"] == cat_a
        note_id = body["data"]["id"]

        # ⑤ 仅旧 category_id: null → 映射为 []（转未分类）
        body = _code(client.put(f"/api/notes/{note_id}", json={"category_id": None}))
        assert body["code"] == 0 and body["data"]["category_ids"] == []
        note_id = body["data"]["id"]

        # ⑥ 两者都传 → category_ids 优先
        body = _code(client.put(
            f"/api/notes/{note_id}",
            json={"category_ids": [cat_b], "category_id": cat_a},
        ))
        assert body["code"] == 0 and body["data"]["category_ids"] == [cat_b]

    def test_or_filter_hits_any_category(self, client):
        """多选分类 OR：命中任一即显示；不相关笔记不出现。"""
        cat_a, cat_b, cat_c = [_create_category(client) for _ in range(3)]
        tid_ab, _ = self._seed_note(client, [cat_a, cat_b])
        tid_c, _ = self._seed_note(client, [cat_c])
        tid_none, _ = self._seed_note(client)  # 未分类

        # 重复 query 参数 category_ids=a&category_ids=c
        body = _code(client.get("/api/notes", params=[
            ("category_ids", cat_a), ("category_ids", cat_c), ("page_size", 200),
        ]))
        assert body["code"] == 0, body
        hits = {item["task_id"] for item in body["data"]["items"]}
        assert hits == {tid_ab, tid_c}, (hits, body["data"])
        assert body["data"]["total"] == 2

        # 单选 a 也应命中 ab（OR 语义）
        body = _code(client.get("/api/notes", params=[
            ("category_ids", cat_b), ("page_size", 200),
        ]))
        assert {i["task_id"] for i in body["data"]["items"]} == {tid_ab}

        # legacy 单值 category_id 仍可筛选
        body = _code(client.get("/api/notes", params={"category_id": cat_c, "page_size": 200}))
        assert {i["task_id"] for i in body["data"]["items"]} == {tid_c}

    @pytest.mark.parametrize(
        "sentinel",
        ["__uncategorized__", "none", "null", "uncategorized", "未分类", "NONE"],
    )
    def test_uncategorized_sentinels(self, client, sentinel):
        """未分类权威哨兵 + 旧哨兵：命中条件为 task 无任何 link。"""
        cat_a = _create_category(client)
        tid_tagged, _ = self._seed_note(client, [cat_a])
        tid_none, _ = self._seed_note(client)

        body = _code(client.get("/api/notes", params={
            "category_ids": sentinel, "page_size": 200,
        }))
        assert body["code"] == 0, body
        hits = {i["task_id"] for i in body["data"]["items"]}
        assert tid_none in hits and tid_tagged not in hits, (sentinel, hits)

        # legacy 单值哨兵同样兼容
        legacy = _code(client.get("/api/notes", params={
            "category_id": sentinel, "page_size": 200,
        }))
        assert tid_none in {i["task_id"] for i in legacy["data"]["items"]}

    def test_mixed_filter_category_or_uncategorized(self, client):
        """混合筛选：命中 a 或 无分类，SELECT DISTINCT 去重。"""
        cat_a = _create_category(client)
        tid_ab, _ = self._seed_note(client, [cat_a, _create_category(client)])
        tid_none, _ = self._seed_note(client)
        tid_other, _ = self._seed_note(client, [_create_category(client)])

        body = _code(client.get("/api/notes", params=[
            ("category_ids", cat_a),
            ("category_ids", "__uncategorized__"),
            ("page_size", 200),
        ]))
        assert body["code"] == 0
        hits = [i["task_id"] for i in body["data"]["items"]]
        assert set(hits) == {tid_ab, tid_none}, hits
        assert len(hits) == len(set(hits)), "OR 筛选结果必须去重"
        assert tid_other not in hits

    def test_delete_category_removes_only_links(self, client):
        """删除分类 = 仅移除关联行；笔记数量/内容不变，不改写为其他分类。"""
        cats = [_create_category(client) for _ in range(3)]
        task_id, note_id = self._seed_note(client, cats)
        before = _code(client.get(f"/api/notes/{note_id}"))["data"]

        deleted = _code(client.delete(f"/api/note-categories/{cats[0]}"))
        assert deleted["code"] == 0 and deleted["data"]["detached"] == 1, deleted

        after = _code(client.get(f"/api/notes/{note_id}"))["data"]
        assert after["id"] == before["id"]
        assert after["content"] == before["content"]
        assert after["title"] == before["title"]
        assert after["version"] == before["version"]
        assert set(after["category_ids"]) == set(cats[1:]), after
        assert after["category_id"] in cats[1:]

        # 笔记仍在列表中，且其余两个分类的 note_count 保持 1
        listed = _code(client.get("/api/notes", params={"task_id": task_id}))
        assert listed["data"]["total"] == 1
        counts = {c["id"]: c["note_count"] for c in _code(client.get("/api/note-categories"))["data"]}
        assert cats[0] not in counts
        assert all(counts[cid] == 1 for cid in cats[1:])

        # legacy 镜像列不残留「指向已删分类」的脏值
        with SessionLocal() as db:
            versions = NoteDAO.versions(db, task_id)
            assert len(versions) == 1 and versions[0].category_id != cats[0]

    def test_delete_category_idempotent(self, client):
        """重复删除同一分类幂等：第二次 detached=0，笔记不受影响。"""
        cat = _create_category(client)
        task_id, note_id = self._seed_note(client, [cat])
        first = _code(client.delete(f"/api/note-categories/{cat}"))
        second = _code(client.delete(f"/api/note-categories/{cat}"))
        assert first["code"] == 0 and first["data"]["detached"] == 1
        assert second["code"] == 0 and second["data"]["detached"] == 0
        assert _code(client.get(f"/api/notes/{note_id}"))["data"]["category_ids"] == []

    def test_legacy_category_id_input_output_compat(self, client):
        """旧客户端仅用 category_id 入参/出参：不报错且正确映射。"""
        cat = _create_category(client)
        task_id = _tid("legacy")
        body = _code(client.post("/api/notes", json={
            "task_id": task_id, "content": "旧客户端新建", "category_id": cat,
        }))
        assert body["code"] == 0, body
        assert body["data"]["category_ids"] == [cat]
        assert body["data"]["category_id"] == cat

        # 旧字段读侧：GET 输出仍带 category_id 镜像
        note_id = body["data"]["id"]
        detail = _code(client.get(f"/api/notes/{note_id}"))["data"]
        assert detail["category_id"] == cat and detail["category_ids"] == [cat]

        # 旧客户端置 null → 转未分类
        cleared = _code(client.put(f"/api/notes/{note_id}", json={"category_id": None}))
        assert cleared["code"] == 0
        assert cleared["data"]["category_id"] is None
        assert cleared["data"]["category_ids"] == []

    def test_delete_note_cascades_links(self, client):
        """删除笔记按 task 删全部版本 + 删该 task 全部关联。"""
        cat = _create_category(client)
        task_id, note_id = self._seed_note(client, [cat])
        with SessionLocal() as db:
            assert db.query(NoteCategoryLink).filter(
                NoteCategoryLink.task_id == task_id
            ).count() == 1

        body = _code(client.delete(f"/api/notes/{note_id}"))
        assert body["code"] == 0 and body["data"]["deleted"] >= 1
        with SessionLocal() as db:
            assert db.query(NoteCategoryLink).filter(
                NoteCategoryLink.task_id == task_id
            ).count() == 0
        counts = {c["id"]: c["note_count"] for c in _code(client.get("/api/note-categories"))["data"]}
        assert counts.get(cat) == 0
