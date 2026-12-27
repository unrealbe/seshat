import { describe, expect, it } from "vitest";
import {
  bookSelectionKey,
  parseBookSelectionKey,
  partitionBookSelectionKeys,
} from "./bookSelection";

describe("library-qualified book selection keys", () => {
  it("keeps identical local book IDs independent across libraries", () => {
    const active = bookSelectionKey("calibre-main", 42);
    const other = bookSelectionKey("audiobooks", 42);

    expect(active).not.toBe(other);
    expect(new Set([active, other]).size).toBe(2);
    expect(parseBookSelectionKey(active)).toEqual({
      librarySlug: "calibre-main",
      bookId: 42,
    });
    expect(parseBookSelectionKey(other)).toEqual({
      librarySlug: "audiobooks",
      bookId: 42,
    });
  });

  it("partitions bulk actions by the exact library and local ID", () => {
    const partition = partitionBookSelectionKeys([
      bookSelectionKey("calibre-main", 42),
      bookSelectionKey("audiobooks", 42),
      bookSelectionKey("calibre-main", 77),
      bookSelectionKey("calibre-main", 42),
    ]);

    expect([...partition.entries()]).toEqual([
      ["calibre-main", [42, 77]],
      ["audiobooks", [42]],
    ]);
  });

  it("round-trips library slugs containing reserved characters", () => {
    const key = bookSelectionKey("library:with/slash", 9);
    expect(parseBookSelectionKey(key)).toEqual({
      librarySlug: "library:with/slash",
      bookId: 9,
    });
  });

  it("rejects malformed keys", () => {
    expect(parseBookSelectionKey("not-a-qualified-id")).toBeNull();
    expect(parseBookSelectionKey("library:not-a-number")).toBeNull();
    expect(parseBookSelectionKey("library:")).toBeNull();
  });
});
