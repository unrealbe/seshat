import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authorDetailKey, parseAuthorId, useAuthorDetail } from "./useAuthorDetail";
import { loadAuthorDetailViaPerson, type AuthorDetail } from "../lib/authorDetail";

vi.mock("../lib/authorDetail", () => ({ loadAuthorDetailViaPerson: vi.fn() }));
const mockLoad = vi.mocked(loadAuthorDetailViaPerson);

const author = (name: string) => ({ id: 11, name }) as AuthorDetail;

describe("authorDetailKey", () => {
  it("distinguishes authors across IDs and library slugs", () => {
    expect(authorDetailKey(11, "calibre-library")).toBe("11:calibre-library");
    expect(authorDetailKey(11, "audiobookshelf")).not.toBe(authorDetailKey(11, "calibre-library"));
    expect(authorDetailKey(12, "calibre-library")).not.toBe(authorDetailKey(11, "calibre-library"));
  });
});

describe("parseAuthorId", () => {
  it("splits a cross-library slug:id arg", () => {
    expect(parseAuthorId("calibre-library:619")).toEqual({ authorSlug: "calibre-library", authorIdNum: 619 });
  });
  it("takes a bare numeric string", () => {
    expect(parseAuthorId("42")).toEqual({ authorSlug: null, authorIdNum: 42 });
  });
  it("takes a number", () => {
    expect(parseAuthorId(7)).toEqual({ authorSlug: null, authorIdNum: 7 });
  });
  it("gives 0 for an id that doesn't parse", () => {
    expect(parseAuthorId("calibre-library:abc")).toEqual({ authorSlug: "calibre-library", authorIdNum: 0 });
    expect(parseAuthorId("abc")).toEqual({ authorSlug: null, authorIdNum: 0 });
  });
});

describe("useAuthorDetail", () => {
  beforeEach(() => {
    mockLoad.mockReset();
  });

  it("loads the author with the parsed id and slug on mount", async () => {
    mockLoad.mockResolvedValue(author("Ada Quill"));
    const { result } = renderHook(() => useAuthorDetail("calibre-library:11"));
    expect(result.current.ld).toBe(true);
    await waitFor(() => expect(result.current.ld).toBe(false));
    expect(mockLoad).toHaveBeenCalledTimes(1);
    expect(mockLoad.mock.calls[0].slice(0, 2)).toEqual([11, "calibre-library"]);
    expect(result.current.a?.name).toBe("Ada Quill");
    expect(result.current.loadErr).toBeNull();
    expect(result.current).toMatchObject({ authorIdNum: 11, authorSlug: "calibre-library" });
  });

  it("records the reason and stops loading when the load fails", async () => {
    mockLoad.mockRejectedValue(new Error("database is locked"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() => useAuthorDetail(11));
    await waitFor(() => expect(result.current.ld).toBe(false));
    expect(result.current.a).toBeNull();
    expect(result.current.loadErr).toBe("database is locked");
  });

  it("stays silent on an aborted load", async () => {
    mockLoad.mockRejectedValue(new DOMException("Aborted", "AbortError"));
    const { result } = renderHook(() => useAuthorDetail(11));
    await act(async () => { await Promise.resolve(); });
    expect(result.current.loadErr).toBeNull();
    expect(result.current.ld).toBe(true);
  });

  it("requests nothing for an id that doesn't parse", async () => {
    const { result } = renderHook(() => useAuthorDetail("abc"));
    await waitFor(() => expect(result.current.ld).toBe(false));
    expect(mockLoad).not.toHaveBeenCalled();
    expect(result.current.loadErr).toBe("no author id");
  });

  it("reloads on loadA() and when the author changes", async () => {
    mockLoad.mockResolvedValue(author("Ada Quill"));
    const { result, rerender } = renderHook(({ id }) => useAuthorDetail(id), { initialProps: { id: "11" } });
    await waitFor(() => expect(result.current.ld).toBe(false));

    await act(async () => { await result.current.loadA(); });
    expect(mockLoad).toHaveBeenCalledTimes(2);

    mockLoad.mockResolvedValue(author("Bram Okafor"));
    rerender({ id: "12" });
    await waitFor(() => expect(result.current.a?.name).toBe("Bram Okafor"));
    expect(mockLoad).toHaveBeenCalledTimes(3);
    expect(mockLoad.mock.calls[2][0]).toBe(12);
  });

  it("reports whether a background refresh actually succeeded", async () => {
    mockLoad.mockResolvedValueOnce(author("Ada Quill"));
    const { result } = renderHook(() => useAuthorDetail(11));
    await waitFor(() => expect(result.current.ld).toBe(false));

    mockLoad.mockResolvedValueOnce(author("Ada Quill updated"));
    let succeeded = false;
    await act(async () => {
      succeeded = await result.current.loadA(undefined, true);
    });
    expect(succeeded).toBe(true);

    mockLoad.mockRejectedValueOnce(new Error("refresh unavailable"));
    let failed = true;
    await act(async () => {
      failed = await result.current.loadA(undefined, true);
    });
    expect(failed).toBe(false);
  });

  it("reports a superseded refresh separately from a failed refresh", async () => {
    mockLoad.mockResolvedValueOnce(author("Ada Quill"));
    const { result } = renderHook(() => useAuthorDetail(11));
    await waitFor(() => expect(result.current.ld).toBe(false));

    let resolveFirst!: (value: AuthorDetail) => void;
    mockLoad
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValueOnce(author("Ada Quill latest"));

    let first: Promise<string> = Promise.resolve("");
    let second: Promise<string> = Promise.resolve("");
    act(() => {
      first = result.current.loadAStatus(undefined, true);
      second = result.current.loadAStatus(undefined, true);
    });
    await act(async () => {
      expect(await second).toBe("loaded");
      resolveFirst(author("Ada Quill stale"));
      expect(await first).toBe("superseded");
    });
    expect(result.current.a?.name).toBe("Ada Quill latest");
  });

  it("does not let a previous author's late response overwrite the current author", async () => {
    let resolvePrevious!: (value: AuthorDetail) => void;
    mockLoad
      .mockImplementationOnce(() => new Promise((resolve) => { resolvePrevious = resolve; }))
      .mockResolvedValueOnce(author("Bram Okafor"));

    const { result, rerender } = renderHook(
      ({ id }) => useAuthorDetail(id),
      { initialProps: { id: "11" } },
    );
    const staleReload = result.current.loadA;
    rerender({ id: "12" });

    await waitFor(() => expect(result.current.a?.name).toBe("Bram Okafor"));
    await act(async () => { await staleReload(); });
    expect(mockLoad).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolvePrevious(author("Ada Quill"));
    });

    expect(result.current.a?.name).toBe("Bram Okafor");
  });

  it("does not expose the previous author's snapshot when the next author load fails", async () => {
    mockLoad
      .mockResolvedValueOnce(author("Ada Quill"))
      .mockRejectedValueOnce(new Error("author B unavailable"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result, rerender } = renderHook(
      ({ id }) => useAuthorDetail(id),
      { initialProps: { id: "11" } },
    );
    await waitFor(() => expect(result.current.a?.name).toBe("Ada Quill"));

    rerender({ id: "12" });
    await waitFor(() => expect(result.current.ld).toBe(false));
    expect(result.current.a).toBeNull();
    expect(result.current.loadErr).toBe("author B unavailable");
  });

  it("keeps the acknowledged snapshot mounted during a background refresh", async () => {
    mockLoad.mockResolvedValueOnce(author("Ada Quill"));
    const { result } = renderHook(() => useAuthorDetail(11));
    await waitFor(() => expect(result.current.ld).toBe(false));

    let rejectRefresh!: (error: Error) => void;
    mockLoad.mockReturnValueOnce(
      new Promise<AuthorDetail>((_resolve, reject) => {
        rejectRefresh = reject;
      }),
    );
    let pending: Promise<boolean> = Promise.resolve(false);
    act(() => {
      pending = result.current.loadA(undefined, true);
    });
    expect(result.current.ld).toBe(false);
    expect(result.current.a?.name).toBe("Ada Quill");
    await act(async () => {
      rejectRefresh(new Error("refresh unavailable"));
      await pending;
    });
    expect(result.current.ld).toBe(false);
    expect(result.current.a?.name).toBe("Ada Quill");
    expect(result.current.loadErr).toBe("refresh unavailable");
  });

  it("does not expose a previous author's load error on the next route", async () => {
    mockLoad
      .mockRejectedValueOnce(new Error("author A unavailable"))
      .mockResolvedValueOnce(author("Bram Okafor"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result, rerender } = renderHook(
      ({ id }) => useAuthorDetail(id),
      { initialProps: { id: "11" } },
    );
    await waitFor(() => expect(result.current.loadErr).toBe("author A unavailable"));
    rerender({ id: "12" });
    expect(result.current.loadErr).toBeNull();
    await waitFor(() => expect(result.current.a?.name).toBe("Bram Okafor"));
    expect(result.current.loadErr).toBeNull();
  });

  it("aborts the in-flight load on unmount", async () => {
    let signal: AbortSignal | undefined;
    mockLoad.mockImplementation((_id, _slug, s) => {
      signal = s;
      return new Promise(() => {});
    });
    const { unmount } = renderHook(() => useAuthorDetail(11));
    expect(signal?.aborted).toBe(false);
    unmount();
    expect(signal?.aborted).toBe(true);
  });
});
