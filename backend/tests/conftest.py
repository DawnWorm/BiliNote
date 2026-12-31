"""T05 QA 测试全局基建。

关键约束：必须在 import 任何 ``app.*`` / ``main`` 之前，把数据库与结果目录
隔离到临时路径。engine.py、data_migration.py、local.py 均在 import 时读取
环境变量并固化到模块级全局对象，因此本文件顶部先设置环境变量，再提供给
测试模块 import。这样保证测试可重复执行且不污染真实的 bili_note.db / note_results/。
"""
import os
import sys
import tempfile
from pathlib import Path

import pytest

_TMP_ROOT = Path(tempfile.mkdtemp(prefix="bilinote_qa_"))
_NOTE_DIR = _TMP_ROOT / "note_results"
_UPLOAD_DIR = _TMP_ROOT / "uploads"
_NOTE_DIR.mkdir(parents=True, exist_ok=True)
_UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

# 绝对路径 SQLite URL（4 个斜杠）；各 DAO/router 引用的 SessionLocal 都会绑定它
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP_ROOT / 'qa_test.db'}"
os.environ["NOTE_OUTPUT_DIR"] = str(_NOTE_DIR)
os.environ["UPLOAD_DIR"] = str(_UPLOAD_DIR)

_BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(_BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(_BACKEND_ROOT))


@pytest.fixture(scope="session")
def tmp_root():
    """临时根目录（上传文件落点）。"""
    return _TMP_ROOT


@pytest.fixture(scope="session")
def note_dir():
    """临时 note_results 目录。"""
    return _NOTE_DIR


@pytest.fixture(scope="session")
def client():
    """进程内 TestClient；手动建表，不触发完整 lifespan 的外部副作用。"""
    from fastapi.testclient import TestClient
    from main import app

    return TestClient(app)


@pytest.fixture(scope="session", autouse=True)
def _init_schema():
    """整个测试会话开始时建表（含一次空目录迁移）。"""
    from app.db.init_db import init_db

    init_db()


@pytest.fixture(autouse=True)
def _clean_tables():
    """每个用例前后清空业务表，保证用例独立、可重复。"""
    from app.db.engine import SessionLocal
    from app.db.models.migrations import MigrationRecord
    from app.db.models.note_categories import NoteCategory
    from app.db.models.notes import Note
    from app.db.models.transcription_records import TranscriptionRecord

    with SessionLocal() as db:
        db.query(Note).delete(synchronize_session=False)
        db.query(TranscriptionRecord).delete(synchronize_session=False)
        db.query(NoteCategory).delete(synchronize_session=False)
        db.query(MigrationRecord).delete(synchronize_session=False)
        db.commit()
    yield
