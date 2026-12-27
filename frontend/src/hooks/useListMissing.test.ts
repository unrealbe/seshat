import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useListMissing } from "./useListMissing";
import { api } from "../api";
import { toast } from "../lib/toast";

vi.mock("../api", () => ({
  api: {
    get: vi.fn(),
    put: vi.fn(),
    isAbort: (e: unknown) => e instanceof DOMException && e.name === "AbortError",
  },
}));
const mockGet = vi.mocked(api.get);
const mockPut = vi.mocked(api.put);

const opts = { authorId: 7482, slug: "calibre-library", authorName: "Tom Clancy" };

describe("useListMissing (D6 / F18, G200)", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPut.mockReset();
  });

  it("reads this library row's switch", async () => {
    mockGet.mockResolvedValue({ on: true, missing: 434 });
    const { result } = renderHook(() => useListMissing(opts));
    await waitFor(() => expect(result.current.st).toEqual({ on: true, missing: 434 }));
    expect(mockGet.mock.calls[0][0]).toBe("/discovery/authors/7482/list-missing?slug=calibre-library");
  });

  it("turning it off sends on: false, says how many were hidden, reloads", async () => {
    const success = vi.spyOn(toast, "success");
    mockGet.mockResolvedValueOnce({ on: true, missing: 434 }).mockResolvedValueOnce({ on: false, missing: 434 });
    mockPut.mockResolvedValue({ on: false, hidden: 434 });
    const onChanged = vi.fn();
    const { result } = renderHook(() => useListMissing({ ...opts, onChanged }));
    await waitFor(() => expect(result.current.st?.on).toBe(true));
    await act(async () => { await result.current.toggle(); });
    expect(mockPut).toHaveBeenCalledWith("/discovery/authors/7482/list-missing?slug=calibre-library", { on: false });
    expect(success).toHaveBeenCalledWith("Tom Clancy: missing books no longer listed, 434 hidden");
    expect(result.current.st).toEqual({ on: false, missing: 434 });
    expect(onChanged).toHaveBeenCalled();
    success.mockRestore();
  });

  it("a load that fails says so instead of hiding the switch", async () => {
    mockGet.mockRejectedValue(new Error("database is locked"));
    const { result } = renderHook(() => useListMissing(opts));
    await waitFor(() => expect(result.current.err).toBe("database is locked"));
    expect(result.current.st).toBeNull();
  });

  it("no author id, no request", async () => {
    renderHook(() => useListMissing({ ...opts, authorId: undefined }));
    expect(mockGet).not.toHaveBeenCalled();
  });

  it("warns when the switch saves but the status refresh fails", async () => {
    const warning = vi.spyOn(toast, "warn");
    mockGet.mockResolvedValueOnce({ on: true, missing: 4 }).mockRejectedValueOnce(new Error("refresh failed"));
    mockPut.mockResolvedValue({ on: false, hidden: 4 });
    const onChanged = vi.fn().mockResolvedValue(true);
    const { result } = renderHook(() => useListMissing({ ...opts, onChanged }));
    await waitFor(() => expect(result.current.st?.on).toBe(true));
    await act(async () => { await result.current.toggle(); });
    expect(warning).toHaveBeenCalledWith(
      "Tom Clancy: setting saved, but the author details or switch count could not be refreshed. Reload the page to verify the latest state.",
    );
    warning.mockRestore();
  });

  it("warns when the author detail refresh fails after the switch saves", async () => {
    const warning = vi.spyOn(toast, "warn");
    mockGet.mockResolvedValueOnce({ on: true, missing: 4 }).mockResolvedValueOnce({ on: false, missing: 4 });
    mockPut.mockResolvedValue({ on: false, hidden: 4 });
    const onChanged = vi.fn().mockResolvedValue(false);
    const { result } = renderHook(() => useListMissing({ ...opts, onChanged }));
    await waitFor(() => expect(result.current.st?.on).toBe(true));
    await act(async () => { await result.current.toggle(); });
    expect(onChanged).toHaveBeenCalledOnce();
    expect(warning).toHaveBeenCalledWith(
      "Tom Clancy: setting saved, but the author details or switch count could not be refreshed. Reload the page to verify the latest state.",
    );
    warning.mockRestore();
  });

  it("reloads the switch count when an external series change increments refreshRevision", async () => {
    mockGet.mockResolvedValueOnce({ on: true, missing: 4 }).mockResolvedValueOnce({ on: true, missing: 2 });
    const { result, rerender } = renderHook(
      ({ revision }) => useListMissing({ ...opts, refreshRevision: revision }),
      { initialProps: { revision: 0 } },
    );
    await waitFor(() => expect(result.current.st?.missing).toBe(4));
    rerender({ revision: 1 });
    await waitFor(() => expect(result.current.st?.missing).toBe(2));
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});
