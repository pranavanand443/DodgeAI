from __future__ import annotations

import os

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from .routes import router

try:
    from dotenv import load_dotenv

    load_dotenv()
except Exception:
    # Optional: server can still run if env vars are already exported.
    pass


def create_app() -> FastAPI:
    app = FastAPI(title="DodgeAI Graph Query", version="0.1.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.include_router(router)

    static_dir = os.path.join(os.path.dirname(__file__), "..", "static")
    app.mount("/", StaticFiles(directory=static_dir, html=True), name="static")
    return app


app = create_app()

