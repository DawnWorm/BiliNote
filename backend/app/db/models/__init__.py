"""所有 ORM 模型的统一导出，供 init_db() 一次 import 后建表。"""

from app.db.models.migrations import MigrationRecord
from app.db.models.note_categories import NoteCategory
from app.db.models.note_category_links import NoteCategoryLink
from app.db.models.notes import Note
from app.db.models.transcription_records import TranscriptionRecord

__all__ = [
    "TranscriptionRecord",
    "Note",
    "NoteCategory",
    "NoteCategoryLink",
    "MigrationRecord",
]
