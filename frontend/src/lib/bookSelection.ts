/**
 * A book ID is only unique inside its source library. Selection state on
 * cross-library author pages must therefore use a library-qualified key.
 */
export function bookSelectionKey(librarySlug: string | null | undefined, bookId: number): string {
  return `${encodeURIComponent(librarySlug || "active")}:${bookId}`;
}

export function parseBookSelectionKey(key: string): { librarySlug: string; bookId: number } | null {
  const separator = key.lastIndexOf(":");
  if (separator <= 0) return null;
  const rawBookId = key.slice(separator + 1);
  if (!/^\\d+$/.test(rawBookId)) return null;
  const bookId = Number(rawBookId);
  if (!Number.isSafeInteger(bookId)) return null;
  try {
    return { librarySlug: decodeURIComponent(key.slice(0, separator)), bookId };
  } catch {
    return null;
  }
}

/** Preserve same-numbered books from different libraries as separate selections. */
export function partitionBookSelectionKeys(keys: Iterable<string>): Map<string, number[]> {
  const partition = new Map<string, number[]>();
  for (const key of new Set(keys)) {
    const parsed = parseBookSelectionKey(key);
    if (!parsed) continue;
    const ids = partition.get(parsed.librarySlug) || [];
    ids.push(parsed.bookId);
    partition.set(parsed.librarySlug, ids);
  }
  return partition;
}
