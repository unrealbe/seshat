import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAuthorBulkActions } from "./useAuthorBulkActions";
import type { AuthorDetail } from "../lib/authorDetail";
import type { Book } from "../types";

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
