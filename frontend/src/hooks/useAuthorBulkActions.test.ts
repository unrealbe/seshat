import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAuthorBulkActions } from "./useAuthorBulkActions";
import type { AuthorDetail } from "../lib/authorDetail";
import type { Book } from "../types";
import { api } from "../api";

vi.mock("../api", () => ({
  api: { post: vi.fn() },
  slugQuery: (slug?: string | null) => slug ? `?slug=${encodeURIComponent(slug)}` : "",
}));
vi.mock("../lib/toast", () => ({ toast: { success: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
const mockPost = vi.mocked(api.post);

const author = (id: number, slug: string) => ({
  id,
  active_library_slug: slug,
  standalone_books: [],
  cross_library: {},
}) as unknown as AuthorDetail;

describe("useAuthorBulkActions series cache", () => {
  it("clears lazy-loaded series books when the author changes", async () => {
    const { result, rerender } = renderHook(
      ({ a }) => useAuthorBulkActions({
        a, sel: new Set<string>(), clearSel: vi.fn(),
        setSelMode: vi.fn(), loadA: vi.fn(),
      }),
      { initialProps: { a: author(11, "calibre-library") } },
    );

    act(() => {
      result.current.onBooksLoaded("calibre-library:42", [{ id: 7001 } as Book]);
    });
    expect(result.current.allVisibleIds()).toEqual(["calibre-library:7001"]);

    rerender({ a: author(12, "calibre-library") });
    await waitFor(() => expect(result.current.allVisibleIds()).toEqual([]));
  });

  it("clears the selection when the author changes", async () => {
    const clearSel = vi.fn();
    const setSelMode = vi.fn();
    const { rerender } = renderHook(
      ({ a }) => useAuthorBulkActions({
        a, sel: new Set<string>(), clearSel, setSelMode, loadA: vi.fn(),
      }),
      { initialProps: { a: author(11, "calibre-library") } },
    );

    rerender({ a: author(12, "calibre-library") });
    await waitFor(() => {
      expect(clearSel).toHaveBeenCalled();
      expect(setSelMode).toHaveBeenCalledWith(false);
    });
  });

  it("keeps the cache when the same author's detail is refreshed", async () => {
    const { result, rerender } = renderHook(
      ({ a }) => useAuthorBulkActions({
        a, sel: new Set<string>(), clearSel: vi.fn(),
        setSelMode: vi.fn(), loadA: vi.fn(),
      }),
      { initialProps: { a: author(11, "calibre-library") } },
    );

    act(() => {
      result.current.onBooksLoaded("calibre-library:42", [{ id: 7001 } as Book]);
    });
    rerender({ a: { ...author(11, "calibre-library") } });
    await waitFor(() => expect(result.current.allVisibleIds()).toEqual(["calibre-library:7001"]));
  });
});

describe("useAuthorBulkActions bulk requests", () => {
  it("sends identical book IDs to separate library-scoped requests", async () => {
    mockPost.mockReset();
    mockPost.mockResolvedValue({ count: 1 });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const clearSel = vi.fn();
    const setSelMode = vi.fn();
    const loadA = vi.fn();
    const selection = new Set(["calibre-main:42", "audiobooks:42"]);

    const { result } = renderHook(() => useAuthorBulkActions({
      a: author(11, "calibre-main"), sel: selection,
      clearSel, setSelMode, loadA,
    }));

    try {
      await act(async () => { await result.current.act("hide"); });
  
      expect(mockPost).toHaveBeenCalledTimes(2);
      expect(mockPost).toHaveBeenCalledWith(
        "/discovery/books/bulk-hide?slug=calibre-main",
        { book_ids: [42] },
      );
      expect(mockPost).toHaveBeenCalledWith(
        "/discovery/books/bulk-hide?slug=audiobooks",
        { book_ids: [42] },
      );
      expect(clearSel).toHaveBeenCalled();
      expect(setSelMode).toHaveBeenCalledWith(false);
      expect(loadA).toHaveBeenCalled();
  
    } finally {
      confirm.mockRestore();
    }

  });
});
