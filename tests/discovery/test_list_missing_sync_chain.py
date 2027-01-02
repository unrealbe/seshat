import httpx, pytest
from fastapi import FastAPI
from tests.discovery.test_calibre_sync_absorb import env, _author, _missing, _book, _sync, _q  # noqa: F401

@pytest.fixture
async def api(env):
    from app.discovery.routers import authors, series
    app = FastAPI(); app.include_router(authors.router); app.include_router(series.router)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        yield c

async def _put(api, path, on):
    r = await api.put(f"/api/discovery/{path}/list-missing?slug=test", json={"on": on})
    assert r.status_code == 200, r.text

@pytest.mark.parametrize("kind", ["authors", "series"])
async def test_unowned_author_detail_after_off_on(api, kind):
    a = await _author("Tom Nothing")
    await _missing("One", [a], series="S", index=1.0)
    sid = (await _q("SELECT id FROM series"))[0][0]
    path = f"authors/{a}" if kind == "authors" else f"series/{sid}"
    await _put(api, path, False); await _put(api, path, True)
    j = (await api.get(f"/api/discovery/authors/{a}?slug=test")).json()
    assert [(s["name"], s["missing_count"]) for s in j["series"]] == [("S", 1)]

@pytest.mark.parametrize("order", [("series", "authors"), ("authors", "series")])
async def test_real_sync_while_hidden_then_toggles(api, monkeypatch, order):
    a = await _author("Jim Butcher", calibre_id=1)
    b = await _missing("Storm Front", [a], series="The Dresden Files", index=1.0)
    sid = (await _q("SELECT series_id FROM books WHERE id=?", (b,)))[0][0]
    path = {"series": f"series/{sid}", "authors": f"authors/{a}"}
    for k in order: await _put(api, path[k], False)
    await _sync(monkeypatch, [_book(10, "Storm Front", [(1, "Jim Butcher")], series="The Dresden Files", index=1.0)])
    row = "SELECT owned, hidden, hidden_reason FROM books WHERE id=?"
    assert await _q(row, (b,)) == [(1, 0, None)]
    for k in order: await _put(api, path[k], True); assert await _q(row, (b,)) == [(1, 0, None)]
    for k in order: await _put(api, path[k], False); assert await _q(row, (b,)) == [(1, 0, None)]
