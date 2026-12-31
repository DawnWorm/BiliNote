from fastapi import FastAPI

from .routers import (
    chat,
    config,
    exports,
    local,
    media,
    model,
    note,
    note_categories,
    notes,
    provider,
    transcriptions,
)


def create_app(lifespan) -> FastAPI:
    app = FastAPI(title="BiliNote", lifespan=lifespan)
    app.include_router(note.router, prefix="/api")
    app.include_router(provider.router, prefix="/api")
    app.include_router(model.router, prefix="/api")
    app.include_router(config.router, prefix="/api")
    app.include_router(chat.router, prefix="/api")
    # 新增的资料库 / 离线转写 API
    app.include_router(transcriptions.router, prefix="/api")
    app.include_router(notes.router, prefix="/api")
    app.include_router(note_categories.router, prefix="/api")
    app.include_router(local.router, prefix="/api")
    app.include_router(media.router, prefix="/api")
    app.include_router(exports.router, prefix="/api")

    return app
