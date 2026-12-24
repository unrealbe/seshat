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
async def test_authors_can_be_queried_by_missing_list_preference(env):
    from app.discovery.routers.authors import get_authors

    active = await _author("Active Author")
    ignored = await _author("Ignored Author")
    await _q("UPDATE authors SET list_missing=0 WHERE id=?", (ignored,))

    result = await get_authors(
        search=None, sort="name", sort_dir="asc", has_missing=None,
        book_type=None, include_orphans=True, content_type=None,
        list_missing=False,
    )
    ids = {author["id"] for author in result["authors"]}
    assert ignored in ids
    assert active not in ids


@pytest.mark.asyncio
async def test_series_missing_switch_hides_and_restores_only_its_own_rows(env):
    from app.discovery.routers.series import (
        get_series_list_missing, put_series_list_missing,
    )

    author = await _author("Series Switch Author")
    sid = await _series("Series Switch")
    visible = await _book("Visible missing", author, series_id=sid)
    owned = await _book("Owned copy", author, series_id=sid, owned=1)
    manual = await _book("Manually hidden", author, series_id=sid)
    await _q("UPDATE books SET hidden=1 WHERE id=?", (manual,))
    future = await _book("Future release", author, series_id=sid)
    await _q("UPDATE books SET is_unreleased=1 WHERE id=?", (future,))

    before = await get_series_list_missing(sid)
    assert before["on"] is True
    assert before["missing"] == 1

    hidden = await put_series_list_missing(sid, {"on": False})
    assert hidden["hidden"] == 1
    assert (await _q(
        "SELECT hidden, hidden_reason FROM books WHERE id=?", (visible,),
    ))[0] == (1, "series_off")
    assert (await _q(
        "SELECT hidden, hidden_reason FROM books WHERE id=?", (manual,),
    ))[0] == (1, None)
    assert (await _q(
        "SELECT hidden, hidden_reason FROM books WHERE id=?", (owned,),
    ))[0] == (0, None)
    assert (await _q(
        "SELECT hidden, hidden_reason FROM books WHERE id=?", (future,),
    ))[0] == (0, None)

    # New rows assigned to an ignored series stay out of Missing Books
    # even if they arrive after the initial hide operation.
    added_later = await _book("Discovered later", author, series_id=sid)
    assert (await _missing(series_id=sid))["total"] == 0
    assert (await get_series_list_missing(sid))["on"] is False

    restored = await put_series_list_missing(sid, {"on": True})
    assert restored["shown"] == 1
    assert (await _q(
        "SELECT hidden, hidden_reason FROM books WHERE id=?", (visible,),
    ))[0] == (0, None)
    assert (await _q(
        "SELECT hidden, hidden_reason FROM books WHERE id=?", (manual,),
    ))[0] == (1, None)
    assert (await _q(
        "SELECT hidden, hidden_reason FROM books WHERE id=?", (added_later,),
    ))[0] == (0, None)
    assert (await _missing(series_id=sid))["total"] == 2


@pytest.mark.asyncio
async def test_cross_library_missing_filters_before_tracking_and_enriches_only_page(
    monkeypatch,
):
    from app.discovery import language_preferences
    from app.discovery.routers import books as books_router

    rows = [
        {
            "id": n, "title": f"Book {n:05d}", "author_name": "Author",
            "author_sort_name": "Author", "is_unreleased": 0,
            "series_list_missing": 1, "content_type": "ebook",
        }
        for n in range(5005)
    ]
    captured = {}
    enriched = []

    async def fake_query(db, where_sql, where_params, sort, sort_dir, *, attach=True):
        captured.update(where_sql=where_sql, attach=attach)
        return [dict(row) for row in rows]

    async def fake_run(content_type, query):
        assert content_type == "ebook"
        result = await query(object())
        for row in result:
            row["library_slug"] = "test-library"
            row["library_name"] = "Test Library"
            row["content_type"] = "ebook"
        return result

    async def fake_tracking_filter(candidates, content_type):
        captured["tracking_count"] = len(candidates)
        captured["tracking_content_type"] = content_type
        return candidates

    class DummyDB:
        async def close(self):
            pass

    async def fake_get_db(slug=None):
        assert slug == "test-library"
        return DummyDB()

    async def fake_attach(db, books):
        enriched.extend(book["id"] for book in books)

    monkeypatch.setattr(books_router, "_query_books_for_lib", fake_query)
    monkeypatch.setattr(books_router, "run_across_libraries", fake_run)
    monkeypatch.setattr(
        books_router, "_apply_tracking_mode_filter", fake_tracking_filter,
    )
    monkeypatch.setattr(books_router, "get_db", fake_get_db)
    monkeypatch.setattr(books_router, "attach_contributors", fake_attach)
    monkeypatch.setattr(language_preferences, "language_is_allowed", lambda *a: True)

    result = await _missing(
        content_type="ebook", page=2, per_page=2,
    )

    # Missing/future/series-opt-out constraints are applied in each
    # library's SQL before rows reach the tracking-mode filter.
    assert "b.owned=0" in captured["where_sql"]
    assert "COALESCE(b.is_unreleased, 0)=0" in captured["where_sql"]
    assert "COALESCE(s.list_missing, 1)=1" in captured["where_sql"]
    assert captured["attach"] is False
    assert captured["tracking_count"] == 5005
    assert captured["tracking_content_type"] == "ebook"

    # No arbitrary 5,000-row cap: totals and later pages remain complete.
    assert result["total"] == 5005
    assert [book["id"] for book in result["books"]] == [2, 3]

    # Contributor details are only loaded for the two returned rows.
    assert enriched == [2, 3]

@pytest.mark.asyncio
async def test_active_missing_applies_series_author_and_global_language_precedence(
    env, monkeypatch,
):
    import json
    from app.discovery.routers import books as books_router

    monkeypatch.setattr(
        books_router, "load_settings",
        lambda: {"missing_books_default_languages": ["German"]},
    )
    author = await _author("Language Author")
    series = await _series("Language Series")
    await _q(
        "UPDATE authors SET language_preferences=? WHERE id=?",
        (json.dumps(["English"]), author),
    )
    await _q(
        "UPDATE series SET language_preferences=? WHERE id=?",
        (json.dumps(["Dutch"]), series),
    )

    english_author = await _book("Author English", author)
    dutch_author = await _book("Author Dutch", author)
    dutch_series = await _book("Series Dutch", author, series_id=series)
    english_series = await _book("Series English", author, series_id=series)
    unknown_series = await _book("Series unknown", author, series_id=series)
    for book_id, language in (
        (english_author, "English"),
        (dutch_author, "Dutch"),
        (dutch_series, "Dutch"),
        (english_series, "English"),
    ):
        await _q("UPDATE books SET language=? WHERE id=?", (language, book_id))

    result = await _missing()
    assert {book["title"] for book in result["books"]} == {
        "Author English", "Series Dutch", "Series unknown",
    }


@pytest.mark.asyncio
async def test_invalid_global_language_default_fails_open(env, monkeypatch):
    from app.discovery.routers import books as books_router

    monkeypatch.setattr(
        books_router, "load_settings",
        lambda: {"missing_books_default_languages": ["Klingon"]},
    )
    author = await _author("Invalid Default Author")
    english = await _book("English remains visible", author)
    dutch = await _book("Dutch remains visible", author)
    await _q("UPDATE books SET language='English' WHERE id=?", (english,))
    await _q("UPDATE books SET language='Dutch' WHERE id=?", (dutch,))

    result = await _missing()
    assert {book["title"] for book in result["books"]} == {
        "English remains visible", "Dutch remains visible",
    }
