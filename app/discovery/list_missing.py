"""The per-author "list missing books" switch (D6 / F8 / F18, ADR-0029).

Off: scans skip the author (`roster.scan_skip_reason`), and the author's
missing books already listed are hidden with reason `author_off` — a book
another of its contributors still lists stays (C6: "still lists" = that
contributor is scan-eligible with the switch on). On again: those books
show at once, and the Goodreads candidates set aside for the author go
back to the queue. MAM announces for the author still pass the filter: the
switch is about the missing-books list, not grabbing. First use: Tom
Clancy (434 missing, owns none).
"""
from __future__ import annotations

import logging
from typing import Optional

from app.discovery import filters
from app.discovery.database import get_db, recompute_all_series_author_mode

logger = logging.getLogger("seshat.discovery.list_missing")


async def _listed_by_others(db, roster, book_id: int, author_id: int) -> bool:
    rows = await (await db.execute(
        "SELECT a.id, a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id "
        "WHERE ba.book_id = ? AND ba.author_id != ?",
        (book_id, author_id),
    )).fetchall()
    return any(roster.is_scan_eligible(r[1] or "", r[0]) for r in rows)


async def _books_hidden_if_off(db, roster, author_id: int) -> list[int]:
    # A book Mark showed (`shown`) stays shown: "Show" is for good (F19).
    rows = await (await db.execute(
        "SELECT b.id FROM books b JOIN book_authors ba ON ba.book_id = b.id "
        "WHERE ba.author_id = ? AND b.owned = 0 AND b.hidden = 0 "
        "AND COALESCE(b.hidden_reason, '') != ?",
        (author_id, filters.SHOWN),
    )).fetchall()
    return [r[0] for r in rows if not await _listed_by_others(db, roster, r[0], author_id)]


async def status(author_id: int, slug: Optional[str] = None) -> dict:
    """The switch, and how many missing books turning it off would hide
    (F18's "hides the {n} already listed")."""
    from app.discovery.roster import load_roster
    db = await get_db(slug)
    try:
        row = await (await db.execute(
            "SELECT list_missing FROM authors WHERE id = ?", (author_id,),
        )).fetchone()
        if row is None:
            return {"found": False}
        on = bool(row[0])
        if on:
            roster = await load_roster(db, slug)
            n = len(await _books_hidden_if_off(db, roster, author_id))
        else:
            n = (await (await db.execute(
                "SELECT COUNT(*) FROM books b JOIN book_authors ba ON ba.book_id = b.id "
                "WHERE ba.author_id = ? AND b.hidden_reason = ?",
                (author_id, filters.AUTHOR_OFF),
            )).fetchone())[0]
        return {"found": True, "on": on, "missing": n}
    finally:
        await db.close()


async def reconcile_hidden_books(db, roster, book_ids: list[int]) -> dict[str, int]:
    """Reconcile books hidden by author/series list switches.

    A disabled series always keeps a missing book hidden. With the series
    enabled, an author exclusion applies only when at least one linked
    contributor has explicitly switched listing off AND no other linked
    contributor is independently eligible for scans. Roster ineligibility
    alone (for example an unowned, non-allow-listed author or "Various")
    must never make restoring a switch impossible.

    Owned books are never hidden by these switches. If a Calibre sync left
    a stale switch reason on an owned book, clear that reason and unhide it.
    Other/manual hide reasons are left untouched.
    """
    if not book_ids:
        return {"shown": 0, "kept_hidden": 0}

    placeholders = ",".join("?" * len(book_ids))
    rows = await (await db.execute(
        f"SELECT b.id, b.owned, COALESCE(s.list_missing, 1) AS series_list_missing, "
        "a.id AS author_id, a.name AS author_name "
        "FROM books b LEFT JOIN series s ON s.id = b.series_id "
        "LEFT JOIN book_authors ba ON ba.book_id = b.id "
        "LEFT JOIN authors a ON a.id = ba.author_id "
        f"WHERE b.id IN ({placeholders})",
        book_ids,
    )).fetchall()

    states: dict[int, dict] = {}
    for row in rows:
        book_id = int(row["id"])
        state = states.setdefault(book_id, {
            "owned": bool(row["owned"]),
            "series_on": bool(row["series_list_missing"]),
            "author_off": False,
            "eligible_author": False,
        })
        author_id = row["author_id"]
        if author_id is None:
            continue
        author_id = int(author_id)
        if author_id in roster.listing_off_ids:
            state["author_off"] = True
        elif roster.counts_for_scans(row["author_name"] or "", author_id):
            # counts_for_scans deliberately excludes the listing switch;
            # it also excludes placeholder credits and non-roster authors.
            state["eligible_author"] = True

    shown = 0
    kept_hidden = 0
    for book_id, state in states.items():
        # A book acquired in Calibre must not remain hidden because of a
        # stale author_off/series_off marker. Preserve manual/other hides.
        if state["owned"]:
            cur = await db.execute(
                "UPDATE books SET hidden = 0, hidden_reason = NULL "
                "WHERE id = ? AND hidden_reason IN (?, ?)",
                (book_id, "series_off", filters.AUTHOR_OFF),
            )
            shown += max(cur.rowcount or 0, 0)
            continue

        if not state["series_on"]:
            reason = "series_off"
        elif state["author_off"] and not state["eligible_author"]:
            reason = filters.AUTHOR_OFF
        else:
            reason = None

        if reason is None:
            cur = await db.execute(
                "UPDATE books SET hidden = 0, hidden_reason = NULL "
                "WHERE id = ? AND hidden_reason IN (?, ?)",
                (book_id, "series_off", filters.AUTHOR_OFF),
            )
            shown += max(cur.rowcount or 0, 0)
        else:
            cur = await db.execute(
                "UPDATE books SET hidden = 1, hidden_reason = ? "
                "WHERE id = ? AND owned = 0 AND hidden_reason IN (?, ?)",
                (reason, book_id, "series_off", filters.AUTHOR_OFF),
            )
            if cur.rowcount:
                kept_hidden += 1

    return {"shown": shown, "kept_hidden": kept_hidden}

async def set_list_missing(author_id: int, on: bool, slug: Optional[str] = None) -> dict:
    """Turn the switch on or off; returns {on, hidden | shown}."""
    from app.discovery import roster as roster_mod
    db = await get_db(slug)
    try:
        row = await (await db.execute(
            "SELECT name, list_missing FROM authors WHERE id = ?", (author_id,),
        )).fetchone()
        if row is None:
            return {"found": False}
        await db.execute(
            "UPDATE authors SET list_missing = ? WHERE id = ?", (1 if on else 0, author_id),
        )
        # Keep the switch mutation and visibility reconciliation in one
        # SQLite write transaction. Concurrent author/series toggles then
        # serialize instead of reconciling against a stale intermediate state.
        roster_mod.invalidate(slug)
        roster = await roster_mod.load_roster(db, slug, force=True)
        if on:
            ids = [r[0] for r in await (await db.execute(
                "SELECT b.id FROM books b JOIN book_authors ba ON ba.book_id = b.id "
                "WHERE ba.author_id = ? AND b.hidden_reason = ?",
                (author_id, filters.AUTHOR_OFF),
            )).fetchall()]
            visibility = await reconcile_hidden_books(db, roster, ids)
            result = {
                "found": True,
                "on": True,
                "shown": visibility["shown"],
                "kept_hidden": visibility["kept_hidden"],
            }
        else:
            ids = await _books_hidden_if_off(db, roster, author_id)
            if ids:
                ph = ",".join("?" * len(ids))
                await db.execute(
                    f"UPDATE books SET hidden = 1, hidden_reason = ? WHERE id IN ({ph})",
                    [filters.AUTHOR_OFF, *ids],
                )
            result = {"found": True, "on": False, "hidden": len(ids)}
        if ids:
            await recompute_all_series_author_mode(db, context="list missing books")
        await db.commit()
    finally:
        await db.close()
        # The roster was loaded inside the write transaction. Invalidate
        # again after commit/rollback so concurrent refreshes cannot leave
        # an uncommitted switch value cached.
        roster_mod.invalidate(slug)
    if on:
        await _requeue_goodreads_candidates(author_id, slug)
    logger.info(
        "list missing books %s for %r: %s", "on" if on else "off", row[0],
        {k: v for k, v in result.items() if k in ("hidden", "shown")},
    )
    return result


async def _requeue_goodreads_candidates(author_id: int, slug: Optional[str]) -> None:
    """Candidates the worker set aside while the switch was off go back."""
    try:
        from app.discovery import metadata_cache
        from app.discovery.database import get_active_library
        from app.discovery.roster import SKIP_LIST_MISSING_OFF
        lib = slug or get_active_library()
        db = await metadata_cache.get_db(metadata_cache.SOURCE_GOODREADS)
        try:
            ct = metadata_cache.candidates_table(metadata_cache.SOURCE_GOODREADS)
            at = metadata_cache.candidate_authors_table(metadata_cache.SOURCE_GOODREADS)
            await db.execute(
                f"UPDATE {ct} SET state = 'pending', reason = NULL "
                f"WHERE state = 'skipped' AND reason = ? AND library_slug = ? AND author_id IN "
                f"(SELECT author_id FROM {at} WHERE seshat_author_id = ? AND library_slug = ?)",
                (SKIP_LIST_MISSING_OFF, lib, author_id, lib),
            )
            await db.commit()
        finally:
            await db.close()
    except Exception:
        logger.debug("list missing books: Goodreads candidates not requeued", exc_info=True)
