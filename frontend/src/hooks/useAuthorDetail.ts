// Load an author's cross-library detail and expose a reload handle.
//
// DiscAuthorDetailPage + MobileAuthorDetailPage each carried a copy of:
// parse the "slug:id" nav arg, fetch the unified person-scoped detail,
// hold {author, loading, error}, and load on mount / when the author
// changes. This hook is that single copy; both shells keep their own
// JSX (wave 5b, issue 22; redone from archive `6ed6de6` after S2a made
// the two copies agree on failures).
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { loadAuthorDetailViaPerson, type AuthorDetail } from "../lib/authorDetail";

// The nav arg may arrive as "slug:id" when the click came from a cross-
// library merged row — the id alone is ambiguous because ABS's author 5
// and Calibre's author 5 are different people. Split it so the detail
// fetch, the pen-name links and the scan triggers all use the right
// per-library ids.
export function parseAuthorId(
  authorId: string | number,
): { authorIdNum: number; authorSlug: string | null } {
  const s = String(authorId);
  if (s.includes(":")) {
    const [slug, id] = s.split(":");
    return { authorSlug: slug, authorIdNum: parseInt(id) || 0 };
  }
  return {
    authorSlug: null,
    authorIdNum: parseInt(s) || (typeof authorId === "number" ? authorId : 0),
  };
}

/** Stable identity for guarding asynchronous work across author navigation. */
export function authorDetailKey(authorIdNum: number, authorSlug: string | null): string {
  return `${authorIdNum}:${authorSlug ?? ""}`;
}

export interface UseAuthorDetail {
  /** The loaded cross-library author detail, or null until the first load. */
  a: AuthorDetail | null;
  /** True while a load is in flight (and before the first one). */
  ld: boolean;
  /** Why the author couldn't be loaded; null while loading or loaded. */
  loadErr: string | null;
  authorIdNum: number;
  authorSlug: string | null;
  /** Reload the detail; pass an AbortSignal to cancel an in-flight load. */
  loadA: (signal?: AbortSignal, background?: boolean) => Promise<boolean>;
  /** Distinguishes a real failure from a newer request superseding this refresh. */
  loadAStatus: (signal?: AbortSignal, background?: boolean) => Promise<"loaded" | "failed" | "superseded" | "aborted">;
}

export function useAuthorDetail(authorId: string | number): UseAuthorDetail {
  const { authorIdNum, authorSlug } = parseAuthorId(authorId);
  const [a, setA] = useState<AuthorDetail | null>(null);
  const [snapshotKey, setSnapshotKey] = useState<string | null>(null);
  const [ld, setLd] = useState(true);
  const [loadErrState, setLoadErrState] = useState<{ key: string; error: string } | null>(null);
  const activeKeyRef = useRef(authorDetailKey(authorIdNum, authorSlug));
  const requestIdRef = useRef(0);
  // Update during render so a response from the previous route cannot
  // win in the interval before the next effect starts.
  activeKeyRef.current = authorDetailKey(authorIdNum, authorSlug);

  const loadAStatus = useCallback(
    (signal?: AbortSignal, background = false): Promise<"loaded" | "failed" | "superseded" | "aborted"> => {
      const requestKey = authorDetailKey(authorIdNum, authorSlug);
      if (activeKeyRef.current !== requestKey) return Promise.resolve("superseded");
      const requestId = ++requestIdRef.current;
      if (!background) setLd(true);
      return loadAuthorDetailViaPerson(authorIdNum, authorSlug, signal)
        .then((d) => {
          if (activeKeyRef.current !== requestKey || requestIdRef.current !== requestId) return "superseded";
          setA(d);
          setSnapshotKey(requestKey);
          setLoadErrState(null);
          setLd(false);
          return "loaded";
        })
        .catch((e) => {
          if (api.isAbort(e)) return "aborted";
          if (activeKeyRef.current !== requestKey || requestIdRef.current !== requestId) return "superseded";
          console.error(e);
          setLoadErrState({ key: requestKey, error: (e as Error).message || String(e) });
          setLd(false);
          return "failed";
        });
    },
    [authorIdNum, authorSlug],
  );

  const loadA = useCallback(
    (signal?: AbortSignal, background = false) =>
      loadAStatus(signal, background).then((result) => result === "loaded"),
    [loadAStatus],
  );

  useEffect(() => {
    // An id that doesn't parse (0) has nothing to load.
    if (!authorIdNum) {
      setLoadErrState({ key: `${authorIdNum}:${authorSlug ?? ""}`, error: "no author id" });
      setLd(false);
      return;
    }
    const c = new AbortController();
    loadA(c.signal);
    return () => c.abort();
  }, [loadA, authorIdNum]);

  const currentKey = `${authorIdNum}:${authorSlug ?? ""}`;
  const currentLoadErr = loadErrState?.key === currentKey ? loadErrState.error : null;
  // Never expose a previous author's snapshot under the new route. This
  // also prevents its series controls and header actions targeting old IDs.
  return {
    a: snapshotKey === currentKey ? a : null,
    ld: ld || (snapshotKey !== currentKey && !currentLoadErr),
    loadErr: currentLoadErr, authorIdNum, authorSlug, loadA, loadAStatus,
  };
}
