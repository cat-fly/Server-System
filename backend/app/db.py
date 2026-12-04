"""Database engine, session dependency and bootstrap."""

from __future__ import annotations

import logging
from collections.abc import Iterator

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from .config import get_settings

log = logging.getLogger("server-system.db")

settings = get_settings()
settings.data_dir.mkdir(parents=True, exist_ok=True)

_is_sqlite = settings.database_url.startswith("sqlite")
engine = create_engine(
    settings.database_url,
    connect_args={"check_same_thread": False, "timeout": 20} if _is_sqlite else {},
    pool_pre_ping=True,
)

if _is_sqlite:
    @event.listens_for(engine, "connect")
    def _sqlite_pragmas(dbapi_connection, _record) -> None:  # pragma: no cover - driver hook
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA journal_mode=WAL")
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.execute("PRAGMA busy_timeout=20000")
        cursor.close()


class Base(DeclarativeBase):
    pass


SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def _migrate() -> None:
    """Add columns introduced after the first release (SQLite has no Alembic here)."""
    from sqlalchemy import inspect, text

    inspector = inspect(engine)
    tables = set(inspector.get_table_names())
    additions: dict[str, dict[str, str]] = {
        "gpu_applications": {
            "withdrawn_at": "TIMESTAMP",
            "released_at": "TIMESTAMP",
            "server_id": "INTEGER",
        },
        # 本机接入：local 表示直接采集运行本服务的机器，不走 SSH。
        "servers": {"transport": "VARCHAR(16) NOT NULL DEFAULT 'ssh'"},
        # 按用户隔离的界面偏好（JSON 字符串）。
        "users": {"prefs": "TEXT NOT NULL DEFAULT ''"},
    }
    with engine.begin() as connection:
        for table, columns in additions.items():
            if table not in tables:
                continue
            existing = {column["name"] for column in inspector.get_columns(table)}
            for name, ddl in columns.items():
                if name not in existing:
                    connection.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))
                    log.info("migrated %s: added %s", table, name)


def init_db() -> None:
    """Create tables and seed permissions, roles, settings and the first admin."""
    from . import models  # noqa: F401 - registers mappers
    from .seed import seed_all

    Base.metadata.create_all(engine)
    _migrate()
    with SessionLocal() as db:
        seed_all(db)
    log.info("database ready at %s", settings.database_url)