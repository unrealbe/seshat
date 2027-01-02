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
      "Discworld: Missing Books inclusion disabled; 12 record(s) updated",
    );
    success.mockRestore();
  });

  it("syncs a refreshed server setting into an already mounted switch", () => {
    const { rerender } = render(
      <ListSeriesMissingSwitch
        seriesId={42}
        slug="calibre-library"
        seriesName="Discworld"
        initialOn={1}
      />,
    );
    expect((screen.getByRole("checkbox", { name: /List missing/i }) as HTMLInputElement).checked).toBe(true);
    rerender(
      <ListSeriesMissingSwitch
        seriesId={42}
        slug="calibre-library"
        seriesName="Discworld"
        initialOn={0}
      />,
    );
    expect((screen.getByRole("checkbox", { name: /List missing/i }) as HTMLInputElement).checked).toBe(false);
  });

  it("reconciles an acknowledged value after a later successful detail refresh", async () => {
    mockPut.mockResolvedValue({ on: false, hidden: 2 });
    const { rerender } = render(
      <ListSeriesMissingSwitch
        seriesId={42}
        slug="calibre-library"
        seriesName="Discworld"
        initialOn={1}
        refreshRevision={0}
      />,
    );

    fireEvent.click(screen.getByRole("checkbox", { name: /List missing/i }));
    await waitFor(() => {
      expect((screen.getByRole("checkbox", { name: /List missing/i }) as HTMLInputElement).checked).toBe(false);
    });

    // A successful detail refresh can reveal a newer value written elsewhere,
    // even when the numeric initialOn prop itself has not changed.
    rerender(
      <ListSeriesMissingSwitch
        seriesId={42}
        slug="calibre-library"
        seriesName="Discworld"
        initialOn={1}
        refreshRevision={1}
      />,
    );
    expect((screen.getByRole("checkbox", { name: /List missing/i }) as HTMLInputElement).checked).toBe(true);
  });

  it("keeps the saved switch value when a failed detail refresh does not advance its revision", async () => {
    mockPut.mockResolvedValue({ on: false, hidden: 2 });
    const onChanged = vi.fn().mockResolvedValue(false);
    const props = {
      seriesId: 42,
      seriesName: "Discworld",
      initialOn: 1,
      refreshRevision: 0,
      onChanged,
    };
    const { rerender } = render(<ListSeriesMissingSwitch {...props} />);

    fireEvent.click(screen.getByRole("checkbox", { name: /List missing/i }));
    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledOnce();
      expect((screen.getByRole("checkbox", { name: /List missing/i }) as HTMLInputElement).checked).toBe(false);
    });

    // The parent still refreshes book snapshots, but leaves this revision
    // unchanged when the author-detail refresh failed or was superseded.
    rerender(<ListSeriesMissingSwitch {...props} />);
    expect((screen.getByRole("checkbox", { name: /List missing/i }) as HTMLInputElement).checked).toBe(false);
  });

  it("warns when the setting saves but the detail refresh fails", async () => {
    const warning = vi.spyOn(toast, "warn");
    mockPut.mockResolvedValue({ on: false, hidden: 2 });
    const onChanged = vi.fn().mockResolvedValue(false);
    render(
      <ListSeriesMissingSwitch
        seriesId={42}
        seriesName="Discworld"
        initialOn={1}
        onChanged={onChanged}
      />,
    );

    fireEvent.click(screen.getByRole("checkbox", { name: /List missing/i }));
    await waitFor(() => {
      expect(onChanged).toHaveBeenCalledOnce();
      expect(warning).toHaveBeenCalledWith(
        "Discworld: setting saved, but the author details could not be refreshed. Reload the page to verify the latest counts.",
      );
      expect((screen.getByRole("checkbox", { name: /List missing/i }) as HTMLInputElement).checked).toBe(false);
    });
    warning.mockRestore();
  });

  it("does not issue a fallback request when the series state is absent", () => {
    render(
      <ListSeriesMissingSwitch
        seriesId={9}
        seriesName="The Expanse"
      />,
    );

    expect(screen.queryByRole("checkbox", { name: /List missing/i })).toBeNull();
    expect(mockGet).not.toHaveBeenCalled();
  });
});

