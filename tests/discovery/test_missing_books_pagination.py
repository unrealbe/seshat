"""Regression tests for database-backed pagination of Missing Books."""
from __future__ import annotations

import pytest


@pytest.fixture
async def env(tmp_path, monkeypatch):
    from app import config as app_config
    from app.discovery import database as disco_db

    monkeypatch.setattr(app_config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(disco_db, "DATA_DIR", tmp_path)
    disco_db.set_active_library("test")
    await disco_db.init_db("test")
    yield
    disco_db.set_active_library(None)


async def _q(sql, args=()):
    from app.discovery.database import get_db
    db = await get_db()
    try:
        cur = await db.execute(sql, args)
        if sql.lstrip().upper().startswith("SELECT"):
            return [tuple(r) for r in await cur.fetchall()]
        await db.commit()
        return cur.lastrowid
    finally:
        await db.close()


async def _author(name):
    from app.metadata.author_names import normalize_author_name
    return await _q(
        "INSERT INTO authors (name, sort_name, normalized_name) VALUES (?,?,?)",
        (name, name, normalize_author_name(name)),
    )


async def _series(name):
    return await _q("INSERT INTO series (name) VALUES (?)", (name,))


async def _book(title, author_id, *, series_id=None, owned=0, index=None):
    bid = await _q(
        "INSERT INTO books (title, owned, series_id, series_index) VALUES (?,?,?,?)",
        (title, owned, series_id, index),
    )
    await _q(
        "INSERT INTO book_authors (book_id, author_id, position) VALUES (?,?,0)",
        (bid, author_id),
    )
    return bid


async def _missing(**kwargs):
    from app.discovery.routers.books import get_missing
    defaults = dict(
        search=None, author_id=None, series_id=None, book_type=None,
        mam_status=None, sort="title", sort_dir="asc", page=1,
        per_page=60, include_hidden=False, content_type=None, hide_short=False,
    )
    defaults.update(kwargs)
    return await get_missing(**defaults)


@pytest.mark.asyncio
async def test_missing_books_paginates_in_database_without_truncating(env):
    author = await _author("Pagination Author")
    for n in range(65):
        await _book(f"Missing {n:02d}", author)

    first = await _missing(page=1, per_page=60)
    second = await _missing(page=2, per_page=60)

    assert first["total"] == 65
    assert len(first["books"]) == 60
    assert len(second["books"]) == 5
    assert {b["id"] for b in first["books"]}.isdisjoint(
        {b["id"] for b in second["books"]}
    )


@pytest.mark.asyncio
async def test_missing_books_author_and_series_filters_apply_before_pagination(env):
    author_a = await _author("Author A")
    author_b = await _author("Author B")
    series_a = await _series("Series A")
    series_b = await _series("Series B")

    # These matching rows sort after the distractors. Requesting page 2
    # with a one-row page must still return a match, proving the SQL
    # filters are applied before LIMIT/OFFSET.
    await _book("Z author A series A", author_a, series_id=series_a)
    await _book("ZZ author A series B", author_a, series_id=series_b)
    await _book("Y author B series A", author_b, series_id=series_a)
    for n in range(20):
        await _book(f"A distractor {n:02d}", author_b, series_id=series_b)

    by_author = await _missing(author_id=author_a, page=2, per_page=1)
    by_series = await _missing(series_id=series_a, page=2, per_page=1)

    assert by_author["total"] == 2
    assert [b["title"] for b in by_author["books"]] == [
        "ZZ author A series B"
    ]
    assert by_series["total"] == 2
    assert [b["title"] for b in by_series["books"]] == [
        "Z author A series A"
    ]


@pytest.mark.asyncio
async def test_cross_library_missing_excludes_unreleased_before_tracking_filter(
    monkeypatch,
):
    from app.discovery.routers import books as books_router

    async def fake_get_books(**kwargs):
        assert kwargs["content_type"] == "ebook"
        return {
            "books": [
                {"id": 1, "title": "Released", "is_unreleased": 0},
                {"id": 2, "title": "Future", "is_unreleased": 1},
                {"id": 3, "title": "Legacy null", "is_unreleased": None},
            ],
            "total": 3,
        }

    seen_by_tracking_filter = []

    async def fake_tracking_filter(rows, content_type):
        seen_by_tracking_filter.extend(rows)
        return rows

    monkeypatch.setattr(books_router, "get_books", fake_get_books)
    monkeypatch.setattr(
        books_router, "_apply_tracking_mode_filter", fake_tracking_filter,
    )

    result = await _missing(content_type="ebook", per_page=10)

    assert [book["id"] for book in seen_by_tracking_filter] == [1, 3]
    assert [book["id"] for book in result["books"]] == [1, 3]
    assert result["total"] == 2
