// The author page's "List missing books" switch (D6 / F18, G200): one per
// library block, for that library's author row. Off, Seshat stops scanning
// the author and hides the missing books already listed (Hidden →
// Filtered, "Author off"); on again shows them at once.
import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { toast } from "../lib/toast";

interface ListMissingStatus {
  on: boolean;
  /** On: how many missing books turning it off would hide. Off: how many it hid. */
  missing: number;
}

export function useListMissing({
  authorId, slug, authorName, onChanged, refreshRevision = 0,
}: {
  authorId: number | null | undefined;
  slug: string | null | undefined;
  authorName: string;
  /** After a switch (the page reloads the author: the missing books moved). */
  onChanged?: () => void | boolean | Promise<void | boolean>;
  refreshRevision?: number;
}) {
  const [st, setSt] = useState<ListMissingStatus | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const path = authorId
    ? `/discovery/authors/${authorId}/list-missing${slug ? `?slug=${encodeURIComponent(slug)}` : ""}`
    : null;

  const load = useCallback(
    (signal?: AbortSignal) => {
      if (!path) return Promise.resolve(false);
      return api
        .get<ListMissingStatus>(path, signal)
        .then((d) => {
          setSt(d);
          setErr(null);
          return true;
        })
        .catch((e) => {
          if (api.isAbort(e)) return true;
          setErr((e as Error).message || String(e));
          return false;
        });
    },
    [path],
  );

  useEffect(() => {
    const c = new AbortController();
    load(c.signal);
    return () => c.abort();
  }, [load, refreshRevision]);

  const toggle = async () => {
    if (!path || !st || busy) return;
    setBusy(true);
    try {
      const r = await api.put<{ on: boolean; hidden?: number; shown?: number }>(path, { on: !st.on });
      toast.success(
        r.on
          ? "Listing missing books for " + authorName + " again: " + (r.shown ?? 0) + " shown"
          : authorName + ": missing books no longer listed, " + (r.hidden ?? 0) + " hidden",
      );
      const statusRefreshed = await load();
      const detailRefresh = await onChanged?.();
      if (!statusRefreshed || detailRefresh === false) {
        toast.warn(
          authorName + ": setting saved, but the author details or switch count could not be refreshed. Reload the page to verify the latest state.",
        );
      }
    } catch (e) {
      toast.error((e as Error).message || "Couldn't change the switch");
    } finally {
      setBusy(false);
    }
  };

  return { st, err, busy, toggle };
}
