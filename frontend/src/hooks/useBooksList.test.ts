import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBooksList, type UseBooksListOptions } from "./useBooksList";
import { api } from "../api";

vi.mock("../api", () => ({
  api: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    del: vi.fn(),
    isAbort: (e: unknown) => e instanceof DOMException && e.name === "AbortError",
  },
  slugQuery: (slug?: string | null) => (slug ? `?slug=${encodeURIComponent(slug)}` : ""),
}));
const mockGet = vi.mocked(api.get);
const mockPost = vi.mocked(api.post);
const mockPut = vi.mocked(api.put);
const mockDel = vi.mocked(api.del);

const base: UseBooksListOptions = {
  title: "Missing", apiPath: "/discovery/missing", extraParams: {}, showFormatTabs: true, showOwnedFilter: false,
};
const gets = () => mockGet.mock.calls.map(([u]) => String(u));
const lastGet = () => gets()[gets().length - 1];

describe("useBooksList", () => {
  beforeEach(() => {
    sessionStorage.clear();
    mockGet.mockReset(); mockPost.mockReset(); mockPut.mockReset(); mockDel.mockReset();
    mockGet.mockResolvedValue({ books: [{ id: 1, title: "A" }], total: 130 });
  });

  it("loads series filter options beyond the first 10,000 rows", async () => {
    const firstPage = Array.from({ length: 10000 }, (_, i) => ({
      id: i + 1, name: `Series ${i + 1}`, missing_count: 1, list_missing: 1, library_slug: "ebooks",
    }));
    mockGet.mockImplementation(async (url: string) => {
      if (url.startsWith("/discovery/authors?")) return { authors: [] };
      if (url.startsWith("/discovery/series?")) {
        if (url.includes("offset=10000")) {
          return {
            series: [{ id: 10001, name: "Series 10001", missing_count: 1, list_missing: 1, library_slug: "ebooks" }],
            total: 10001,
          };
        }
        return { series: firstPage, total: 10001 };
      }
      return { books: [], total: 0 };
    });
    const { result } = renderHook(() => useBooksList({ ...base, showMissingFilters: true }));
    await waitFor(() => expect(result.current.seriesOptions).toHaveLength(10001));
    expect(gets()).toContain("/discovery/series?include_empty=true&sort=name&sort_dir=asc&limit=10000&offset=10000&slug=ebooks");
    expect(result.current.seriesOptions[10000].id).toBe(10001);
  });

  it("the phone's request: no sort_dir, 60 per page", async () => {
    const { result } = renderHook(() => useBooksList(base));
    await waitFor(() => expect(result.current.ld).toBe(false));
    expect(gets()).toEqual(["/discovery/missing?search=&sort=title&per_page=60&page=1&content_type=all"]);
    expect(result.current.totalPages).toBe(3);
  });

  it("desktop's request: sort_dir, and grouping overrides the sort and fetches everything", async () => {
    const { result, rerender } = renderHook((o: UseBooksListOptions) => useBooksList(o), {
      initialProps: { ...base, sortDir: "asc", perPage: 60 },
    });
    await waitFor(() => expect(result.current.ld).toBe(false));
    expect(lastGet()).toBe("/discovery/missing?search=&sort=title&sort_dir=asc&per_page=60&page=1&content_type=all");
    rerender({ ...base, sortDir: "asc", perPage: 5000, sortOverride: "series" });
    await waitFor(() => expect(lastGet()).toBe(
      "/discovery/missing?search=&sort=series&sort_dir=asc&per_page=5000&page=1&content_type=all"));
  });

  it("sends extra params, the MAM filter and the owned filter where the page has one", async () => {
    const { result } = renderHook(() => useBooksList({
      ...base, apiPath: "/discovery/books/hidden", title: "Hidden Books", showOwnedFilter: true, showFormatTabs: false,
      extraParams: { owned: "1" },
    }));
    await waitFor(() => expect(result.current.ld).toBe(false));
    expect(lastGet()).toBe("/discovery/books/hidden?search=&sort=title&per_page=60&page=1&owned=1&filtered=false");
    act(() => { result.current.setMamFilter("found"); result.current.setOwnedFilter("discovered"); });
    await waitFor(() => expect(lastGet()).toBe(
      "/discovery/books/hidden?search=&sort=title&per_page=60&page=1&owned=false&mam_status=found&filtered=false"));
  });

  it("Hidden: the two tabs, a chip's reasons, and the counts per tab and chip (F19)", async () => {
    mockGet.mockImplementation(async (u: string) =>
      String(u).startsWith("/discovery/books/hidden/reasons")
        ? { counts: { mine: 4, comic: 10, split: 2, sampler: 1, junk: 3, author_off: 7, series_off: 0 } }
        : { books: [], total: 0 });
    const { result } = renderHook(() => useBooksList({
      ...base, apiPath: "/discovery/books/hidden", title: "Hidden Books", showOwnedFilter: true,
    }));
    await waitFor(() => expect(result.current.ld).toBe(false));
    expect(gets()).toEqual([
      "/discovery/books/hidden/reasons?content_type=all",
      "/discovery/books/hidden?search=&sort=title&per_page=60&page=1&content_type=all&filtered=false",
    ]);
    expect(result.current.hiddenCounts).toEqual({
      mine: 4, filtered: 23,
      byGroup: { comic: 10, box_set: 0, anthology: 0, not_english: 0, split: 3, not_a_book: 3, author_off: 7, series_off: 0 },
    });
    act(() => { result.current.setHiddenTab("filtered"); result.current.setReasonGroup("split"); });
    await waitFor(() => expect(lastGet()).toBe(
      "/discovery/books/hidden?search=&sort=title&per_page=60&page=1&content_type=all&filtered=true&reason=split%2Csampler%2Clisting"));
    act(() => { result.current.setReasonGroup(""); });
    await waitFor(() => expect(lastGet()).toBe(
      "/discovery/books/hidden?search=&sort=title&per_page=60&page=1&content_type=all&filtered=true"));
  });

  it("Missing and Library hide short books when asked; other lists have no such filter (F11)", async () => {
    const { result } = renderHook(() => useBooksList(base));
    await waitFor(() => expect(result.current.ld).toBe(false));
    expect(result.current.showShortFilter).toBe(true);
    act(() => { result.current.setHideShort(true); });
    await waitFor(() => expect(lastGet()).toBe(
      "/discovery/missing?search=&sort=title&per_page=60&page=1&content_type=all&hide_short=true"));
    const up = renderHook(() => useBooksList({ ...base, title: "Upcoming", apiPath: "/discovery/upcoming" }));
    await waitFor(() => expect(up.result.current.ld).toBe(false));
    expect(up.result.current.showShortFilter).toBe(false);
    expect(lastGet()).toBe("/discovery/upcoming?search=&sort=title&per_page=60&page=1&content_type=all");
  });

  it("loads missing-book author/series choices and applies both filters in the active library", async () => {
    mockGet.mockImplementation(async (u: string) => {
      if (u.includes("list_missing=false")) {
        return { authors: [{ id: 13, name: "Ignored Author", missing_count: 0, list_missing: 0 }] };
      }
      if (u.startsWith("/discovery/authors?")) {
        return { authors: [{ id: 12, name: "Author One", missing_count: 7, list_missing: 1 }] };
      }
      if (u.startsWith("/discovery/series?")) {
        return { series: [{ id: 34, name: "Series One", missing_count: 3, list_missing: 1 }] };
      }
      return { books: [{ id: 1, title: "A" }], total: 1 };
    });

    const { result } = renderHook(() => useBooksList({
      ...base, showFormatTabs: false, showMissingFilters: true,
    }));
    await waitFor(() => expect(result.current.authorOptions).toHaveLength(2));
    expect(result.current.seriesOptions).toHaveLength(1);
    expect(gets()).toContain("/discovery/authors?has_missing=true&sort=missing&sort_dir=desc");
    expect(gets()).toContain("/discovery/authors?list_missing=false&include_orphans=true&sort=name&sort_dir=asc");
    expect(gets()).toContain("/discovery/series?include_empty=true&sort=name&sort_dir=asc&limit=10000&offset=0");
    expect(lastGet()).toBe("/discovery/missing?search=&sort=title&per_page=60&page=1");

    act(() => {
      result.current.setAuthorFilter("12");
      result.current.setSeriesFilter("34");
    });
    await waitFor(() => expect(lastGet()).toBe(
      "/discovery/missing?search=&sort=title&author_id=12&series_id=34&per_page=60&page=1",
    ));

    mockPut.mockResolvedValue({ on: false, hidden: 3 });
    await act(async () => {
      await result.current.toggleAuthorListMissing(13, true);
    });
    expect(mockPut).toHaveBeenCalledWith("/discovery/authors/13/list-missing", { on: true });
    await act(async () => {
      await result.current.toggleSeriesListMissing(34, false);
    });
    expect(mockPut).toHaveBeenCalledWith("/discovery/series/34/list-missing", { on: false });
    expect(gets()).toContain("/discovery/series?include_empty=true&sort=name&sort_dir=asc&limit=10000&offset=0");
    await waitFor(() => expect(lastGet()).toBe(
      "/discovery/missing?search=&sort=title&author_id=12&series_id=34&per_page=60&page=1",
    ));
  });


  it("ignores an older filter-options response after a newer response and selection", async () => {
    type Reply = { authors?: { id: number; name: string; missing_count: number; list_missing: number; library_slug: string }[]; series?: { id: number; name: string; missing_count: number; list_missing: number; library_slug: string }[] };
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((done) => { resolve = done; });
      return { promise, resolve };
    };
    const groups = Array.from({ length: 2 }, () => [
      deferred<Reply>(), deferred<Reply>(), deferred<Reply>(),
    ]);
    let optionCalls = 0;
    mockGet.mockImplementation((url: string) => {
      if (url.startsWith("/discovery/authors?has_missing=true")) {
        const group = Math.floor(optionCalls / 3);
        return groups[group][0].promise;
      }
      if (url.startsWith("/discovery/authors?list_missing=false")) {
        const group = Math.floor(optionCalls / 3);
        return groups[group][1].promise;
      }
      if (url.startsWith("/discovery/series?")) {
        const group = Math.floor(optionCalls / 3);
        optionCalls += 3;
        return groups[group][2].promise;
      }
      return Promise.resolve({ books: [], total: 0 });
    });
    mockPut.mockResolvedValue({ on: false, hidden: 0 });

    const { result } = renderHook(() => useBooksList({
      ...base, showFormatTabs: false, showMissingFilters: true,
    }));
    await waitFor(() => expect(optionCalls).toBe(3));

    await act(async () => {
      void result.current.toggleAuthorListMissing(12, false);
    });
    await waitFor(() => expect(optionCalls).toBe(6));

    const libraryOptions = {
      authors: [{ id: 12, name: "Author One", missing_count: 2, list_missing: 1, library_slug: "ebooks" }],
      ignored: { authors: [] },
      series: { series: [{ id: 34, name: "Series One", missing_count: 1, list_missing: 1, library_slug: "ebooks" }] },
    };
    await act(async () => {
      groups[1][0].resolve({ authors: libraryOptions.authors });
      groups[1][1].resolve(libraryOptions.ignored);
      groups[1][2].resolve(libraryOptions.series);
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.authorOptions).toHaveLength(1));
    act(() => result.current.setAuthorFilter("12"));

    await act(async () => {
      groups[0][0].resolve({ authors: libraryOptions.authors });
      groups[0][1].resolve(libraryOptions.ignored);
      groups[0][2].resolve(libraryOptions.series);
      await Promise.resolve();
    });
    expect(result.current.authorFilter).toBe("12");
  });

  it("keeps search / sort / filters per page title", async () => {
    const a = renderHook(() => useBooksList(base));
    await waitFor(() => expect(a.result.current.ld).toBe(false));
    act(() => { a.result.current.setQ("orchard"); a.result.current.setSort("author"); });
    a.unmount();
    const b = renderHook(() => useBooksList(base));
    expect(b.result.current.q).toBe("orchard");
    expect(b.result.current.sort).toBe("author");
    const other = renderHook(() => useBooksList({ ...base, title: "Upcoming" }));
    expect(other.result.current.q).toBe("");
  });

  it("acts on a book and reloads the current page", async () => {
    const { result } = renderHook(() => useBooksList(base));
    await waitFor(() => expect(result.current.ld).toBe(false));
    await act(async () => { await result.current.load(2); });
    mockPost.mockResolvedValue({}); mockDel.mockResolvedValue({});
    await act(async () => { await result.current.onAction("unhide", 4, "audiobookshelf"); });
    expect(mockPost).toHaveBeenCalledWith("/discovery/books/4/unhide?slug=audiobookshelf");
    expect(lastGet()).toContain("&page=2");
    await act(async () => { await result.current.onAction("delete", 5); });
    expect(mockDel).toHaveBeenCalledWith("/discovery/books/5");
  });
});
