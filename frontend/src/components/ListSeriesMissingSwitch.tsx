// Per-series Missing Books visibility control. The author-detail API
// returns series.list_missing as part of s.*; no per-series status request
// is needed. Disabling hides only unowned, released books from Missing Books.
import { useEffect, useState } from "react";
import { useTheme } from "../theme";
import { api } from "../api";
import { toast } from "../lib/toast";

export function ListSeriesMissingSwitch({
  seriesId,
  slug,
  seriesName,
  initialOn,
  onChanged,
  refreshRevision = 0,
}: {
  seriesId: number;
  slug?: string | null;
  seriesName: string;
  initialOn?: number | boolean;
  onChanged?: () => void | boolean | Promise<void | boolean>;
  /** Increment only after a successful detail refresh; preserves PUT state on failed reads. */
  refreshRevision?: number;
}) {
  const t = useTheme();
  const [on, setOn] = useState<boolean | null>(
    initialOn === undefined ? null : Boolean(initialOn),
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (initialOn !== undefined) setOn(Boolean(initialOn));
  }, [initialOn, seriesId, slug, refreshRevision]);

  const path = `/discovery/series/${seriesId}/list-missing${slug ? `?slug=${encodeURIComponent(slug)}` : ""}`;

  const toggle = async () => {
    if (on === null || busy) return;
    const nextOn = !on;
    setBusy(true);
    try {
      const result = await api.put<{ on: boolean; hidden?: number; shown?: number }>(
        path,
        { on: nextOn },
      );
      toast.success(
        result.on
          ? `${seriesName}: Missing Books inclusion enabled; ${result.shown ?? 0} record(s) updated`
          : `${seriesName}: Missing Books inclusion disabled; ${result.hidden ?? 0} record(s) updated`,
      );
      setOn(result.on);
      const refreshed = await onChanged?.();
      if (refreshed === false) {
        toast.warn(
          `${seriesName}: setting saved, but the author details could not be refreshed. Reload the page to verify the latest counts.`,
        );
      }
    } catch (e) {
      toast.error((e as Error).message || "Couldn't change the series setting");
    } finally {
      setBusy(false);
    }
  };

  // Older/mocked detail payloads may not include list_missing. The
  // production endpoint returns it through SELECT s.*; fail closed rather
  // than firing one fallback GET per series on a large author page.
  if (on === null) return null;

  return (
    <label
      title="This affects only the Missing Books list. Owned books remain in your library and nothing is deleted."
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        fontSize: 11,
        color: on ? t.text2 : t.tg,
        cursor: busy ? "wait" : "pointer",
        whiteSpace: "nowrap",
      }}
    >
      <input type="checkbox" checked={on} disabled={busy} onChange={toggle} />
      List missing
    </label>
  );
}
