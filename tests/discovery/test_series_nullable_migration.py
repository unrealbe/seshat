"""Regression tests for the schema-preserving nullable series.author_id migration."""
from __future__ import annotations

import aiosqlite
import pytest


@pytest.mark.asyncio
async def test_nullable_series_migration_preserves_new_columns_indexes_and_foreign_keys(tmp_path):
    from app.discovery.database import _migrate_series_author_nullable

    db = await aiosqlite.connect(tmp_path / "legacy-series.db")
    db.row_factory = aiosqlite.Row
    try:
        await db.execute("PRAGMA foreign_keys = ON")
        await db.executescript("""
            CREATE TABLE authors (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL
            );
            CREATE TABLE series (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                author_id INTEGER NOT NULL,
                author_mode TEXT,
                list_missing INTEGER NOT NULL DEFAULT 1,
                language_preferences TEXT,
                FOREIGN KEY (author_id) REFERENCES authors(id),
                UNIQUE(name, author_id)
            );
            CREATE TABLE books (
                id INTEGER PRIMARY KEY,
                title TEXT NOT NULL,
                series_id INTEGER REFERENCES series(id)
            );
            CREATE INDEX idx_series_language_preferences
                ON series(language_preferences);
            CREATE TABLE series_audit (series_id INTEGER, new_name TEXT);
            CREATE TRIGGER trg_series_name_audit
                AFTER UPDATE OF name ON series
                BEGIN
                    INSERT INTO series_audit(series_id, new_name)
                    VALUES (NEW.id, NEW.name);
                END;
            INSERT INTO authors(id, name) VALUES (1, 'Author');
            INSERT INTO series(
                id, name, author_id, author_mode, list_missing, language_preferences
            ) VALUES (10, 'Existing Series', 1, 'per', 0, '["nl"]');
            INSERT INTO books(id, title, series_id)
                VALUES (20, 'Existing Book', 10);
        """)
        await db.commit()

        assert await _migrate_series_author_nullable(db) is True

        columns = {
            row["name"]: row for row in
            await (await db.execute("PRAGMA table_info(series)")).fetchall()
        }
        assert columns["author_id"]["notnull"] == 0
        assert {"author_mode", "list_missing", "language_preferences"} <= set(columns)

        row = await (await db.execute(
            "SELECT id, author_id, author_mode, list_missing, language_preferences "
            "FROM series WHERE id = 10"
        )).fetchone()
        assert tuple(row) == (10, 1, "per", 0, '["nl"]')

        # The rebuilt table accepts shared series and retains dependent objects.
        await db.execute(
            "INSERT INTO series(id, name, author_id, language_preferences) "
            "VALUES (11, 'Shared Series', NULL, '[\"en\"]')"
        )
        await db.execute("UPDATE series SET name = 'Renamed Series' WHERE id = 10")
        await db.commit()

        book_row = await (await db.execute(
            "SELECT series_id FROM books WHERE id = 20"
        )).fetchone()
        assert tuple(book_row) == (10,)
        audit_row = await (await db.execute(
            "SELECT new_name FROM series_audit WHERE series_id = 10"
        )).fetchone()
        assert tuple(audit_row) == ("Renamed Series",)
        assert await (await db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='index' "
            "AND name='idx_series_language_preferences'"
        )).fetchone() is not None
        fk_errors = await (await db.execute("PRAGMA foreign_key_check")).fetchall()
        assert fk_errors == []

        # A second startup must be a no-op.
        assert await _migrate_series_author_nullable(db) is False
    finally:
        await db.close()
