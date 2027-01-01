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
    # Desktop author navigation needs the exact source library even when
    # Missing Books is showing only the active library (not cross-library).
    assert {book["library_slug"] for book in first["books"]} == {"test"}
    assert {book["library_slug"] for book in second["books"]} == {"test"}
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
    shown = await _book("Explicitly shown", author, series_id=sid)
    await _q("UPDATE books SET hidden_reason='shown' WHERE id=?", (shown,))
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
        "SELECT hidden, hidden_reason FROM books WHERE id=?", (shown,),
    ))[0] == (0, "shown")
    # Explicitly shown books remain eligible even while the series switch is off.
    assert (await _missing(series_id=sid))["total"] == 1
    assert (await _q(
        "SELECT hidden, hidden_reason FROM books WHERE id=?", (owned,),
    ))[0] == (0, None)
    assert (await _q(
        "SELECT hidden, hidden_reason FROM books WHERE id=?", (future,),
    ))[0] == (0, None)

    # New rows assigned to an ignored series stay out of Missing Books
    # even if they arrive after the initial hide operation.
    added_later = await _book("Discovered later", author, series_id=sid)
    # The explicit "shown" override remains visible; the newly discovered
    # row is excluded by the disabled series switch.
    still_shown = await _missing(series_id=sid)
    assert still_shown["total"] == 1
    assert [book["id"] for book in still_shown["books"]] == [shown]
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
    after_restore = await _missing(series_id=sid)
    assert after_restore["total"] == 3
    assert {book["id"] for book in after_restore["books"]} == {
        visible, shown, added_later,
    }


@pytest.mark.asyncio
async def test_cross_library_missing_filters_in_sql_and_fetches_only_top_k(
    monkeypatch,
):
    from app.discovery.routers import books as books_router
    from app.works import preferences as work_preferences

    rows = [
        {
            "id": n, "title": f"Book {n:05d}", "author_name": "Author",
            "author_sort_name": "Author", "is_unreleased": 0,
            "series_list_missing": 1, "content_type": "ebook",
        }
        for n in range(5005)
    ]
    captured = {"sql": [], "limits": [], "functions": []}
    enriched = []

    class Cursor:
        def __init__(self, *, count=None, page_rows=None):
            self.count = count
            self.page_rows = page_rows

        async def fetchone(self):
            return {"c": self.count}

        async def fetchall(self):
            return self.page_rows

    class QueryDB:
        async def create_function(self, name, num_params, function):
            captured["functions"].append(name)

        async def execute(self, sql, params=()):
            captured["sql"].append(sql)
            limit = params[-1]
            captured["limits"].append(limit)
            page_rows = [dict(row, _missing_total=len(rows)) for row in rows[:limit]]
            return Cursor(page_rows=page_rows)

    query_db = QueryDB()

    async def fake_run(content_type, query):
        assert content_type == "ebook"
        page_rows, count = await query(
            query_db, {"slug": "test-library", "content_type": "ebook"},
        )
        for row in page_rows:
            row["library_slug"] = "test-library"
            row["library_name"] = "Test Library"
            row["content_type"] = "ebook"
        return page_rows, count

    monkeypatch.setattr(
        books_router, "run_across_libraries_with_counts", fake_run,
    )
    monkeypatch.setattr(
        books_router, "load_settings",
        lambda: {"missing_books_default_languages": []},
    )
    async def empty_preferences():
        return []

    monkeypatch.setattr(work_preferences, "list_preferences", empty_preferences)
    monkeypatch.setattr(work_preferences, "_global_default", lambda: "both")

    class DummyDB:
        async def close(self):
            pass

    async def fake_get_db(slug=None):
        assert slug == "test-library"
        return DummyDB()

    async def fake_attach(db, books):
        enriched.extend(book["id"] for book in books)

    monkeypatch.setattr(books_router, "get_db", fake_get_db)
    monkeypatch.setattr(books_router, "attach_contributors", fake_attach)

    result = await _missing(content_type="ebook", page=2, per_page=2)

    # All eligibility filters, book-language preferences, and tracking-mode
    # preferences are pushed into the per-library SQL query.
    select_sql = captured["sql"][0]
    assert "b.owned=0" in select_sql
    assert "COALESCE(b.is_unreleased, 0)=0" in select_sql
    assert "COALESCE(s.list_missing, 1)=1" in select_sql
    assert "missing_book_tracking_mode(a.name)" in select_sql
    assert "json_each" not in select_sql
    assert captured["functions"] == [
        "normalize_author", "missing_book_tracking_mode",
        "missing_book_language_allowed", "py_lower",
    ]

    # Page 2 requires the first four candidates from each library, not a
    # 5,000-row cap and not an offset applied independently per library.
    assert captured["limits"] == [4]
    assert result["total"] == 5005
    assert [book["id"] for book in result["books"]] == [2, 3]

    # Contributor details are only loaded for the two returned rows.
    assert enriched == [2, 3]


@pytest.mark.asyncio
async def test_cross_library_page_two_merges_each_library_top_k(monkeypatch):
    from app.discovery.routers import books as books_router
    from app.works import preferences as work_preferences

    captured_limits = []
    enriched = []

    class Cursor:
        def __init__(self, count=None, rows=None):
            self.count = count
            self.rows = rows or []

        async def fetchone(self):
            return {"c": self.count}

        async def fetchall(self):
            return self.rows

    class QueryDB:
        def __init__(self, rows):
            self.rows = rows

        async def create_function(self, *args):
            pass

        async def execute(self, sql, params=()):
            limit = params[-1]
            captured_limits.append(limit)
            page_rows = [
                dict(row, _missing_total=len(self.rows))
                for row in self.rows[:limit]
            ]
            return Cursor(rows=page_rows)

    library_rows = {
        "ebook-a": [
            {"id": 1, "title": "A1", "author_name": "Author", "author_sort_name": "Author"},
            {"id": 2, "title": "A3", "author_name": "Author", "author_sort_name": "Author"},
            {"id": 3, "title": "A5", "author_name": "Author", "author_sort_name": "Author"},
        ],
        "ebook-b": [
            {"id": 4, "title": "A2", "author_name": "Author", "author_sort_name": "Author"},
            {"id": 5, "title": "A4", "author_name": "Author", "author_sort_name": "Author"},
            {"id": 6, "title": "A6", "author_name": "Author", "author_sort_name": "Author"},
        ],
    }

    async def fake_run(content_type, query):
        merged = []
        total = 0
        for slug, rows in library_rows.items():
            page_rows, count = await query(
                QueryDB(rows), {"slug": slug, "content_type": "ebook"},
            )
            for row in page_rows:
                row["library_slug"] = slug
                row["library_name"] = slug
                row["content_type"] = "ebook"
            merged.extend(page_rows)
            total += count
        return merged, total

    async def empty_preferences():
        return []

    monkeypatch.setattr(books_router, "run_across_libraries_with_counts", fake_run)
    monkeypatch.setattr(books_router, "load_settings", lambda: {"missing_books_default_languages": []})
    monkeypatch.setattr(work_preferences, "list_preferences", empty_preferences)
    monkeypatch.setattr(work_preferences, "_global_default", lambda: "both")

    class DummyDB:
        async def close(self):
            pass

    async def fake_get_db(slug=None):
        return DummyDB()

    async def fake_attach(db, books):
        enriched.extend(book["id"] for book in books)

    monkeypatch.setattr(books_router, "get_db", fake_get_db)
    monkeypatch.setattr(books_router, "attach_contributors", fake_attach)

    result = await _missing(content_type="ebook", page=2, per_page=2)

    # Each library contributes its first offset + page-size rows. The
    # global merge therefore has enough candidates for the exact page.
    assert captured_limits == [4, 4]
    assert result["total"] == 6
    assert [book["title"] for book in result["books"]] == ["A3", "A4"]
    assert enriched == [2, 5]


@pytest.mark.asyncio
async def test_cross_library_sql_preserves_language_and_tracking_precedence(
    env, monkeypatch,
):
    import json
    from app.discovery.database import get_db
    from app.discovery.routers import books as books_router
    from app.works import preferences as work_preferences
    from app.works.normalize import normalize_author

    monkeypatch.setattr(
        books_router, "load_settings",
        lambda: {"missing_books_default_languages": ["German"]},
    )

    author = await _author("Language Tracking Author")
    other_author = await _author("Global Language Author")
    series = await _series("Language Override Series")
    await _q(
        "UPDATE authors SET language_preferences=? WHERE id=?",
        (json.dumps(["English"]), author),
    )
    await _q(
        "UPDATE series SET language_preferences=? WHERE id=?",
        (json.dumps(["Dutch"]), series),
    )

    allowed_author = await _book("Author English", author)
    blocked_author = await _book("Author Dutch", author)
    allowed_series = await _book("Series Dutch", author, series_id=series)
    blocked_series = await _book("Series English", author, series_id=series)
    unknown_series = await _book("Series Unknown", author, series_id=series)
    allowed_global = await _book("Global German", other_author)
    blocked_global = await _book("Global English", other_author)

    for book_id, language in (
        (allowed_author, "English"),
        (blocked_author, "Dutch"),
        (allowed_series, "Dutch"),
        (blocked_series, "English"),
        (allowed_global, "German"),
        (blocked_global, "English"),
    ):
        await _q("UPDATE books SET language=? WHERE id=?", (language, book_id))

    preference = work_preferences.FormatPreference(
        normalized_name=normalize_author("Language Tracking Author"),
        display_name="Language Tracking Author",
        tracking_mode="ebook",
        updated_at=0.0,
    )

    async def fake_preferences():
        return [preference]

    monkeypatch.setattr(work_preferences, "list_preferences", fake_preferences)
    monkeypatch.setattr(work_preferences, "_global_default", lambda: "audiobook")

    async def fake_run(content_type, query):
        assert content_type == "all"
        db = await get_db()
        try:
            merged = []
            total = 0
            for slug, library_type in (
                ("test", "ebook"),
                ("test", "audiobook"),
            ):
                rows, count = await query(
                    db, {"slug": slug, "content_type": library_type},
                )
                for row in rows:
                    row["library_slug"] = slug
                    row["library_name"] = slug
                    row["content_type"] = library_type
                merged.extend(rows)
                total += count
            return merged, total
        finally:
            await db.close()

    monkeypatch.setattr(
        books_router, "run_across_libraries_with_counts", fake_run,
    )

    result = await _missing(content_type="all", per_page=60)

    # Series overrides author; author overrides global; unknown language
    # remains visible. The per-author ebook-only preference excludes the
    # audiobook library for this author while the global audiobook default
    # remains in force for the other author.
    assert {(book["title"], book["content_type"]) for book in result["books"]} == {
        ("Author English", "ebook"),
        ("Series Dutch", "ebook"),
        ("Series Unknown", "ebook"),
        ("Global German", "audiobook"),
    }
    assert result["total"] == 4
    assert {book["content_type"] for book in result["books"]} == {"ebook", "audiobook"}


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



@pytest.mark.asyncio
async def test_upstream_schema_v94_upgrades_additively_to_fork_v97(env):
    """An upstream v94 library DB receives only the three fork migrations."""
    from app.discovery.database import MIGRATIONS, init_db

    # Upstream has 94 migrations. The fork appends three:
    # series.list_missing and author/series language preferences.
    assert len(MIGRATIONS) == 97
    author = await _author("Upgrade Compatibility Author")
    series = await _series("Upgrade Compatibility Series")
    book = await _book("Existing book survives upgrade", author, series_id=series)

    await _q("UPDATE authors SET list_missing=0 WHERE id=?", (author,))
    await _q("UPDATE series SET author_mode='per' WHERE id=?", (series,))

    # Recreate the schema boundary of an upstream v94 database: these
    # three columns do not exist yet, while pre-existing user data does.
    await _q("ALTER TABLE series DROP COLUMN language_preferences")
    await _q("ALTER TABLE series DROP COLUMN list_missing")
    await _q("ALTER TABLE authors DROP COLUMN language_preferences")
    await _q("PRAGMA user_version = 94")

    await init_db("test")

    version = await _q("SELECT user_version FROM pragma_user_version")
    assert version[0][0] == 97
    author_row = await _q(
        "SELECT list_missing, language_preferences FROM authors WHERE id=?",
        (author,),
    )
    assert tuple(author_row[0]) == (0, None)
    series_row = await _q(
        "SELECT author_mode, list_missing, language_preferences "
        "FROM series WHERE id=?",
        (series,),
    )
    assert tuple(series_row[0]) == ("per_author", 1, None)
    assert (await _q("SELECT title FROM books WHERE id=?", (book,)))[0][0] == (
        "Existing book survives upgrade"
    )

@pytest.mark.asyncio
async def test_author_language_preference_api_round_trip_and_inheritance(env):
    from app.discovery.routers.authors import (
        get_author_language_preferences, put_author_language_preferences,
    )

    author = await _author("Language API Author")

    saved = await put_author_language_preferences(
        author, {"languages": ["Dutch", "eng"]},
    )
    assert saved == {"ok": True, "languages": ["nl", "en"]}
    assert await get_author_language_preferences(author) == {
        "languages": ["nl", "en"],
    }

    inherited = await put_author_language_preferences(
        author, {"languages": None},
    )
    assert inherited == {"ok": True, "languages": None}
    assert await get_author_language_preferences(author) == {"languages": None}

    allow_all = await put_author_language_preferences(
        author, {"languages": []},
    )
    assert allow_all == {"ok": True, "languages": []}
    assert await get_author_language_preferences(author) == {"languages": []}


@pytest.mark.asyncio
async def test_series_language_preference_api_round_trip_and_inheritance(env):
    from app.discovery.routers.series import (
        get_series_language_preferences, put_series_language_preferences,
    )

    series = await _series("Language API Series")

    saved = await put_series_language_preferences(
        series, {"languages": ["Nederlands", "English"]},
    )
    assert saved == {"ok": True, "languages": ["nl", "en"]}
    assert await get_series_language_preferences(series) == {
        "languages": ["nl", "en"],
    }

    inherited = await put_series_language_preferences(
        series, {"languages": None},
    )
    assert inherited == {"ok": True, "languages": None}
    assert await get_series_language_preferences(series) == {"languages": None}

    allow_all = await put_series_language_preferences(
        series, {"languages": []},
    )
    assert allow_all == {"ok": True, "languages": []}
    assert await get_series_language_preferences(series) == {"languages": []}


@pytest.mark.asyncio
@pytest.mark.parametrize("entity", ["author", "series"])
async def test_language_preference_api_rejects_invalid_language_without_overwriting(
    env, entity,
):
    from fastapi import HTTPException

    if entity == "author":
        from app.discovery.routers.authors import (
            get_author_language_preferences, put_author_language_preferences,
        )
        entity_id = await _author("Invalid Language API Author")
        put = put_author_language_preferences
        get = get_author_language_preferences
    else:
        from app.discovery.routers.series import (
            get_series_language_preferences, put_series_language_preferences,
        )
        entity_id = await _series("Invalid Language API Series")
        put = put_series_language_preferences
        get = get_series_language_preferences

    await put(entity_id, {"languages": ["nl"]})
    with pytest.raises(HTTPException) as exc:
        await put(entity_id, {"languages": ["Klingon"]})

    assert exc.value.status_code == 400
    assert await get(entity_id) == {"languages": ["nl"]}


@pytest.mark.asyncio
@pytest.mark.parametrize("entity", ["author", "series"])
async def test_language_preference_api_returns_404_for_missing_entity(env, entity):
    from fastapi import HTTPException

    if entity == "author":
        from app.discovery.routers.authors import (
            get_author_language_preferences, put_author_language_preferences,
        )
        get = get_author_language_preferences
        put = put_author_language_preferences
    else:
        from app.discovery.routers.series import (
            get_series_language_preferences, put_series_language_preferences,
        )
        get = get_series_language_preferences
        put = put_series_language_preferences

    with pytest.raises(HTTPException) as get_exc:
        await get(999999)
    assert get_exc.value.status_code == 404

    with pytest.raises(HTTPException) as put_exc:
        await put(999999, {"languages": ["nl"]})
    assert put_exc.value.status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("entity", ["author", "series"])
async def test_language_preference_routes_over_http(env, entity):
    """Exercise route registration, HTTP methods, body parsing and responses."""
    import httpx
    from fastapi import FastAPI
    from app.discovery.routers import authors as authors_router
    from app.discovery.routers import series as series_router

    if entity == "author":
        entity_id = await _author("HTTP Language Author")
        router = authors_router.router
        path = f"/api/discovery/authors/{entity_id}/language-preferences"
    else:
        entity_id = await _series("HTTP Language Series")
        router = series_router.router
        path = f"/api/discovery/series/{entity_id}/language-preferences"

    app = FastAPI()
    app.include_router(router)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        initial = await client.get(path)
        assert initial.status_code == 200
        assert initial.json() == {"languages": None}

        # Seed an actual override first; the omitted key must clear it
        # and restore inheritance, not merely leave an already-empty value.
        seeded = await client.put(path, json={"languages": ["nl"]})
        assert seeded.status_code == 200
        assert seeded.json() == {"ok": True, "languages": ["nl"]}
        assert (await client.get(path)).json() == {"languages": ["nl"]}

        omitted = await client.put(path, json={})
        assert omitted.status_code == 200
        assert omitted.json() == {"ok": True, "languages": None}
        assert (await client.get(path)).json() == {"languages": None}

        saved = await client.put(path, json={"languages": ["Dutch", "eng"]})
        assert saved.status_code == 200
        assert saved.json() == {"ok": True, "languages": ["nl", "en"]}

        fetched = await client.get(path)
        assert fetched.status_code == 200
        assert fetched.json() == {"languages": ["nl", "en"]}

        invalid = await client.put(path, json={"languages": ["Klingon"]})
        assert invalid.status_code == 400
        assert (await client.get(path)).json() == {"languages": ["nl", "en"]}

        allow_all = await client.put(path, json={"languages": []})
        assert allow_all.status_code == 200
        assert allow_all.json() == {"ok": True, "languages": []}


@pytest.mark.asyncio
@pytest.mark.parametrize("entity", ["author", "series"])
async def test_language_preference_routes_return_http_404(env, entity):
    import httpx
    from fastapi import FastAPI
    from app.discovery.routers import authors as authors_router
    from app.discovery.routers import series as series_router

    app = FastAPI()
    if entity == "author":
        app.include_router(authors_router.router)
        path = "/api/discovery/authors/999999/language-preferences"
    else:
        app.include_router(series_router.router)
        path = "/api/discovery/series/999999/language-preferences"

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        assert (await client.get(path)).status_code == 404
        assert (
            await client.put(path, json={"languages": ["nl"]})
        ).status_code == 404

