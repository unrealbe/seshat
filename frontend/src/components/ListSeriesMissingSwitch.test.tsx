import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ListSeriesMissingSwitch } from "./ListSeriesMissingSwitch";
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

describe("ListSeriesMissingSwitch", () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPut.mockReset();
  });

  it("uses the author-detail payload instead of issuing one status request per series", () => {
    render(
      <ListSeriesMissingSwitch
        seriesId={42}
        slug="calibre-library"
        seriesName="Discworld"
        initialOn={1}
      />,
    );

    expect((screen.getByRole("checkbox", { name: /List missing/i }) as HTMLInputElement).checked).toBe(true);
    expect(mockGet).not.toHaveBeenCalled();
  });

  it("turns off one series and refreshes the author detail", async () => {
    const success = vi.spyOn(toast, "success");
    const onChanged = vi.fn();
    mockPut.mockResolvedValue({ on: false, hidden: 12 });

    render(
      <ListSeriesMissingSwitch
        seriesId={42}
        slug="calibre-library"
        seriesName="Discworld"
        initialOn={1}
        onChanged={onChanged}
      />,
    );

    fireEvent.click(screen.getByRole("checkbox", { name: /List missing/i }));

    await waitFor(() => {
      expect(mockPut).toHaveBeenCalledWith(
        "/discovery/series/42/list-missing?slug=calibre-library",
        { on: false },
      );
      expect(onChanged).toHaveBeenCalledOnce();
      expect((screen.getByRole("checkbox", { name: /List missing/i }) as HTMLInputElement).checked).toBe(false);
    });
    expect(success).toHaveBeenCalledWith(
      "Discworld: 12 missing book(s) hidden from the list",
    );
    success.mockRestore();
  });

  it("loads the current state when no initial value is available", async () => {
    mockGet.mockResolvedValue({ on: false, missing: 7 });

    render(
      <ListSeriesMissingSwitch
        seriesId={9}
        seriesName="The Expanse"
      />,
    );

    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith(
        "/discovery/series/9/list-missing",
        expect.any(AbortSignal),
      );
      expect((screen.getByRole("checkbox", { name: /List missing/i }) as HTMLInputElement).checked).toBe(false);
    });
  });
});
