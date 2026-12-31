"""T05-B：存量 JSON 幂等迁移 + 002 单分类→多对多关联迁移 + 重启一致性。

在临时 note_results 目录构造旧字符串 markdown 与 Markdown[] 两种存量文件，
重复执行迁移两次验证计数不变；状态取自 .status.json；transcript 已回灌；
非终态重启后标 FAILED；迁移函数抛异常时 init_db 不阻塞。
第二轮新增：002 幂等（重复执行零重复行 + 唯一约束）、28 条基线、
重启后数据完整、失败不写 marker。
"""
import json
import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.db.category_dao import CategoryDAO
from app.db.engine import SessionLocal
from app.db.migration_dao import MigrationDAO
from app.db.models.note_category_links import NoteCategoryLink
from app.db.models.notes import Note
from app.db.models.transcription_records import TranscriptionRecord
from app.db.note_dao import NoteDAO
from app.db.transcription_dao import TranscriptionDAO
from app.enmus.task_status_enums import TaskStatus
from app.schemas.common import utcnow_naive

from app.services import data_migration as dm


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


def _duplicate_link_rows():
    """幂等校验 SQL：重复 (task_id, category_id) 必须返回 0 行。"""
    with SessionLocal() as db:
        return db.execute(text(
            "SELECT task_id, category_id, COUNT(*) FROM note_category_links "
            "GROUP BY 1,2 HAVING COUNT(*)>1"
        )).fetchall()


def _new_category_id() -> str:
    """新建一个分类并在 Session 内取出 id（避免访问已脱管实例）。"""
    with SessionLocal() as db:
        category = CategoryDAO.create(db, {"name": f"qa_002_cat_{uuid.uuid4().hex[:8]}"})
        return category.id


def _seed_legacy_notes(task_id, category_per_version):
    """直接构造存量数据（绕过 upsert_version 的 legacy link 双写），
    模拟 002 迁移上线前数据库中已有的 notes.category_id 镜像。"""
    with SessionLocal() as db:
        TranscriptionDAO.upsert(db, {"task_id": task_id, "status": "SUCCESS"})
        total = len(category_per_version)
        for index, category_id in enumerate(category_per_version, start=1):
            now = utcnow_naive()
            db.add(Note(
                id=str(uuid.uuid4()),
                task_id=task_id,
                category_id=category_id,
                content=f"{task_id}-v{index}",
                title=task_id,
                version=index,
                is_current=(index == total),
                created_at=now,
                updated_at=now,
            ))
        db.commit()


def _write_legacy(note_dir, task_id, *, markdown, status, message=""):
    (note_dir / f"{task_id}.json").write_text(
        json.dumps({
            "title": f"存量标题-{task_id}",
            "markdown": markdown,
            "audio_meta": {
                "platform": "bilibili",
                "title": f"存量标题-{task_id}",
                "duration": 12.5,
                "video_id": "BV1QA",
                "raw_info": {"webpage_url": "https://www.bilibili.com/video/BV1QA"},
            },
        }, ensure_ascii=False),
        encoding="utf-8",
    )
    status_file = note_dir / f"{task_id}.status.json"
    status_file.write_text(
        json.dumps({"status": status, "message": message}, ensure_ascii=False),
        encoding="utf-8",
    )
    # 写 transcript 缓存，验证迁移回灌 transcript_path 指向存在的文件
    (note_dir / f"{task_id}_transcript.json").write_text(
        json.dumps({"full_text": "转写原文"}), encoding="utf-8"
    )


def _counts():
    with SessionLocal() as db:
        records = db.query(TranscriptionRecord).count()
        notes = db.query(Note).count()
        return records, notes


class TestLegacyMigration:
    def test_migration_is_idempotent(self, note_dir, monkeypatch):
        monkeypatch.setattr(dm, "NOTE_OUTPUT_DIR", note_dir)
        tid_str = "qa_mig_str_" + uuid.uuid4().hex[:6]
        tid_arr = "qa_mig_arr_" + uuid.uuid4().hex[:6]
        # 旧字符串 markdown（状态 SUCCESS）与 Markdown[] 多版本（状态来自 .status.json=FAILED）
        _write_legacy(note_dir, tid_str, markdown="# 旧版正文", status="SUCCESS")
        _write_legacy(
            note_dir, tid_arr,
            markdown=[
                {"content": "第一版", "title": "V1", "style": "总结", "model_name": "m1"},
                {"markdown": "兼容 markdown 字段", "title": "V2"},
            ],
            status="FAILED",
            message="历史失败原因",
        )

        stats1 = dm.migrate_legacy_json()
        counts1 = _counts()
        stats2 = dm.migrate_legacy_json()
        counts2 = _counts()

        # 两次执行结果一致：不产生重复记录或版本
        assert counts1 == counts2, f"计数在第二次迁移后变化: {counts1} -> {counts2}"
        assert stats2["records_created"] == 0 and stats2["notes_created"] == 0
        assert stats1["scanned"] >= 2

        with SessionLocal() as db:
            # 状态取自 .status.json，并经 normalize_status 归一化
            rec_str = db.query(TranscriptionRecord).filter(TranscriptionRecord.task_id == tid_str).first()
            rec_arr = db.query(TranscriptionRecord).filter(TranscriptionRecord.task_id == tid_arr).first()
            assert rec_str is not None and rec_arr is not None
            assert rec_str.status == TaskStatus.SUCCESS.value
            assert rec_arr.status == TaskStatus.FAILED.value
            assert rec_arr.error_message == "历史失败原因"
            # transcript 路径已回灌且指向存在的文件
            assert rec_str.transcript_path and "transcript.json" in rec_str.transcript_path
            assert (note_dir / f"{tid_str}_transcript.json").exists()
            # Markdown[] 展开为多版本，仅一个 is_current
            versions = NoteDAO.versions(db, tid_arr)
            assert len(versions) == 2
            assert [v.version for v in versions] == [1, 2]
            assert sum(1 for v in versions if v.is_current) == 1
            assert versions[0].title == "V1"
            assert versions[1].content == "兼容 markdown 字段"

    def test_init_db_twice_keeps_counts(self, note_dir, monkeypatch):
        monkeypatch.setattr(dm, "NOTE_OUTPUT_DIR", note_dir)
        tid = "qa_reinit_" + uuid.uuid4().hex[:6]
        _write_legacy(note_dir, tid, markdown="# 重启保留", status="SUCCESS")

        from app.db.init_db import init_db

        init_db()
        c1 = _counts()
        init_db()
        c2 = _counts()
        assert c1 == c2 and c1[0] >= 1, f"重复 init_db 后计数变化: {c1} -> {c2}"
        with SessionLocal() as db:
            assert MigrationDAO.has_version(db, dm.MIGRATION_VERSION) is True


class TestRestartRecovery:
    def test_non_terminal_marked_failed(self):
        tid = "qa_stale_" + uuid.uuid4().hex[:6]
        running = "qa_running_" + uuid.uuid4().hex[:6]
        with SessionLocal() as db:
            from app.db.transcription_dao import TranscriptionDAO

            TranscriptionDAO.upsert(db, {"task_id": tid, "status": TaskStatus.TRANSCRIBING.value})
            TranscriptionDAO.upsert(db, {"task_id": running, "status": TaskStatus.SUCCESS.value})

        marked = dm.mark_stale_tasks_failed()
        assert marked >= 1
        with SessionLocal() as db:
            from app.db.transcription_dao import TranscriptionDAO

            rec = TranscriptionDAO.get_by_task_id(db, tid)
            ok = TranscriptionDAO.get_by_task_id(db, running)
            assert rec.status == TaskStatus.FAILED.value
            assert "重试" in (rec.error_message or "")
            assert ok.status == TaskStatus.SUCCESS.value  # 终态不受影响
        # 再次执行幂等
        assert dm.mark_stale_tasks_failed() == 0

    def test_migration_failure_does_not_block_startup(self, note_dir, monkeypatch):
        def boom():
            raise RuntimeError("模拟迁移失败")

        monkeypatch.setattr(dm, "migrate_legacy_json", boom)
        result = dm.run_migrations()
        # 失败被吞掉，返回带 version 的结果结构，不抛异常
        assert result["version"] == dm.MIGRATION_VERSION
        assert result["migrated"] is False


class TestLinksMigration002:
    """迁移 2026.11.29_002：单 category_id → 多对多关联表。"""

    def test_002_idempotent_union_and_version_marker(self):
        """重复执行零重复行；同 task 多版本不同分类取并集；镜像列不改写。"""
        cat_a, cat_b = _new_category_id(), _new_category_id()
        task_multi = "qa_002_multi_" + uuid.uuid4().hex[:6]
        task_single = "qa_002_single_" + uuid.uuid4().hex[:6]
        task_none = "qa_002_none_" + uuid.uuid4().hex[:6]
        # 同一 task 两个版本分别指向不同分类 → 迁移后取并集 2 条
        _seed_legacy_notes(task_multi, [cat_a, cat_b])
        _seed_legacy_notes(task_single, [cat_a])
        _seed_legacy_notes(task_none, [None])

        stats1 = dm.migrate_single_category_to_links()
        assert stats1["already_applied"] == 0, stats1
        assert stats1["pairs"] == 3 and stats1["links_created"] == 3, stats1
        assert stats1["scanned"] == 3, stats1  # 4 行里 1 行 category_id 为 NULL

        stats2 = dm.migrate_single_category_to_links()
        assert stats2["already_applied"] == 1 and stats2["links_created"] == 0, stats2

        # 幂等校验 SQL 必须返回 0 行
        assert _duplicate_link_rows() == []
        with SessionLocal() as db:
            assert MigrationDAO.has_version(db, dm.MIGRATION_VERSION_LINKS) is True
            pairs = {
                (row[0], row[1])
                for row in db.execute(
                    text("SELECT task_id, category_id FROM note_category_links")
                ).fetchall()
            }
            assert pairs == {
                (task_multi, cat_a),
                (task_multi, cat_b),
                (task_single, cat_a),
            }, pairs
            # notes.category_id 保留原值不改写
            mirrors = {
                row[0]
                for row in db.query(Note.category_id)
                .filter(Note.task_id == task_multi)
                .all()
            }
            assert mirrors == {cat_a, cat_b}
            # 28 条业务基线数据未被破坏（此处 4 行 notes / 3 条 records）
            assert db.query(Note).count() == 4
            assert db.query(TranscriptionRecord).count() == 3

    def test_002_unique_constraint_enforced(self):
        """唯一约束 uq_note_cat_task_cat 拒绝重复 (task_id, category_id)。"""
        cat = _new_category_id()
        task_id = "qa_002_uqtask_" + uuid.uuid4().hex[:6]
        _seed_legacy_notes(task_id, [cat])
        dm.migrate_single_category_to_links()

        with pytest.raises(IntegrityError):
            with SessionLocal() as db:
                db.add(NoteCategoryLink(
                    id=str(uuid.uuid4()), task_id=task_id,
                    category_id=cat, created_at=utcnow_naive(),
                ))
                db.commit()
        assert _duplicate_link_rows() == []

    def test_002_marker_lost_rerun_stays_deduped(self):
        """marker 丢失重跑也不产生重复行（版本闸门 + 唯一约束双保险）。"""
        cat = _new_category_id()
        task_id = "qa_002_reruntask_" + uuid.uuid4().hex[:6]
        _seed_legacy_notes(task_id, [cat])
        dm.migrate_single_category_to_links()

        # 模拟 marker 丢失：删除 002 版本记录后重跑
        from app.db.models.migrations import MigrationRecord

        with SessionLocal() as db:
            db.query(MigrationRecord).filter(
                MigrationRecord.version == dm.MIGRATION_VERSION_LINKS
            ).delete(synchronize_session=False)
            db.commit()
            assert MigrationDAO.has_version(db, dm.MIGRATION_VERSION_LINKS) is False

        stats = dm.migrate_single_category_to_links()
        assert stats["already_applied"] == 0
        assert stats["links_created"] == 0, stats  # get_or_create 跳过已存在关联
        assert _duplicate_link_rows() == []
        with SessionLocal() as db:
            assert MigrationDAO.has_version(db, dm.MIGRATION_VERSION_LINKS) is True
            assert db.query(NoteCategoryLink).filter(
                NoteCategoryLink.task_id == task_id
            ).count() == 1

    def test_002_baseline_28_records_notes_and_restart(self, tmp_path, monkeypatch):
        """28 条基线：0 分类 / 28 records / 28 notes → 写入 0 关联仍打标记；
        重复 init_db（模拟重启）后计数不变、数据完整、无重复关联。"""
        # 用空的独立结果目录，避免其它用例遗留的 legacy JSON 干扰精确计数
        empty_dir = tmp_path / "empty_results"
        empty_dir.mkdir()
        monkeypatch.setattr(dm, "NOTE_OUTPUT_DIR", empty_dir)
        for index in range(28):
            _seed_legacy_notes(f"qa_002_base_{index}_{uuid.uuid4().hex[:6]}", [None])

        from app.db.init_db import init_db

        init_db()
        first = _counts()
        init_db()
        second = _counts()
        assert first == second == (28, 28), (first, second)
        with SessionLocal() as db:
            assert MigrationDAO.has_version(db, dm.MIGRATION_VERSION) is True
            assert MigrationDAO.has_version(db, dm.MIGRATION_VERSION_LINKS) is True
            assert db.query(NoteCategoryLink).count() == 0
            assert db.query(Note).filter(Note.is_current.is_(True)).count() == 28
            assert db.query(Note).filter(Note.category_id.is_not(None)).count() == 0
        assert _duplicate_link_rows() == []

    def test_002_failure_does_not_write_marker_or_block_startup(self, tmp_path, monkeypatch):
        """002 失败只记日志、不写 marker、不阻塞启动；下次重启重试成功。"""
        # 空结果目录，避免其它用例遗留的 legacy JSON 干扰 001 的精确行为
        empty_dir = tmp_path / "empty_results"
        empty_dir.mkdir()
        monkeypatch.setattr(dm, "NOTE_OUTPUT_DIR", empty_dir)

        cat = _new_category_id()
        task_id = "qa_002_failtask_" + uuid.uuid4().hex[:6]
        _seed_legacy_notes(task_id, [cat])

        def boom():
            raise RuntimeError("模拟 002 迁移失败")

        monkeypatch.setattr(dm, "migrate_single_category_to_links", boom)
        result = dm.run_migrations()
        assert result["version"] == dm.MIGRATION_VERSION
        assert result["links_stats"] == {}, result
        with SessionLocal() as db:
            assert MigrationDAO.has_version(db, dm.MIGRATION_VERSION_LINKS) is False
            assert db.query(NoteCategoryLink).count() == 0

        # 移除故障注入后重试成功
        monkeypatch.undo()
        stats = dm.migrate_single_category_to_links()
        assert stats["already_applied"] == 0 and stats["links_created"] == 1, stats
        with SessionLocal() as db:
            assert MigrationDAO.has_version(db, dm.MIGRATION_VERSION_LINKS) is True
            assert NoteDAO.category_ids_for_task(db, task_id) == [cat]
        assert _duplicate_link_rows() == []
