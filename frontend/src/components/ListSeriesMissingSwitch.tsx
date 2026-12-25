// Per-series Missing Books visibility control. This uses the existing
// list-missing API: disabling a series hides only its unowned, released
// books from Missing Books; it does not delete catalog rows or owned books.
import { useCallback, useEffect, useState } from "react";
import { useTheme } from "../theme";
import { api } from "../api";
import { toast } from "../lib/toast";

interface Status {
  on: boolean;
  missing: number;
}

export function ListSeriesMissingSwitch({
  seriesId,
  slug,
  seriesName,
  initialOn,
  onChanged,
}: {
  seriesId: number;
  slug?: string | null;
  seriesName: string;
  initialOn?: number | boolean;
  onChanged?: () => void;
}) {
  const t = useTheme();
  const [status, setStatus] = useState<Status | null>(
    initialOn === undefined ? null : { on: Boolean(initialOn), missing: 0 },
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const path = `/discovery/series/${seriesId}/list-missing${slug ? `?slug=${encodeURIComponent(slug)}` : ""}`;

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await api.get<Status>(path, signal);
      setStatus(result);
      setError(null);
    } catch (e) {
      if (!api.isAbort(e)) setError((e as Error).message || String(e));
    }
  }, [path]);

  useEffect(() => {
    if (initialOn !== undefined) {
      setStatus((current) => current ?? { on: Boolean(initialOn), missing: 0 });
      return;
    }
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [initialOn, load]);

  const toggle = async () => {
    if (!status || busy) return;
    const nextOn = !status.on;
    setBusy(true);
    try {
      const result = await api.put<{ on: boolean; hidden?: number; shown?: number }>(
        path,
        { on: nextOn },
      );
      toast.success(
        result.on
          ? `${seriesName}: ${result.shown ?? 0} missing book(s) restored to the list`
          : `${seriesName}: ${result.hidden ?? 0} missing book(s) hidden from the list`,
      );
      setStatus({ on: result.on, missing: result.on ? (result.shown ?? 0) : 0 });
      onChanged?.();
    } catch (e) {
      toast.error((e as Error).message || "Couldn't change the series setting");
    } finally {
      setBusy(false);
    }
  };

  if (error) {
    return <span title={error} style={{ fontSize: 11, color: t.redt }}>Missing Books setting unavailable</span>;
  }
  if (!status) {
    return <span style={{ fontSize: 11, color: t.tg }}>Loading Missing Books setting…</span>;
  }

  return (
    <label
      title="This affects only the Missing Books list. Owned books remain in your library and nothing is deleted."
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        fontSize: 11,
        color: status.on ? t.text2 : t.tg,
        cursor: busy ? "wait" : "pointer",
        whiteSpace: "nowrap",
      }}
    >
      <input type="checkbox" checked={status.on} disabled={busy} onChange={toggle} />
      List missing
    </label>
  );
}
