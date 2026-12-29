// The Settings draft, for SettingsPage and MobileSettingsPage (wave 5b
// S16, issue 23 / G140), which carried it line for line: the settings
// blob loaded once and edited in place (`upd`), saved whole (PATCH, then
// re-read so the page shows what the server kept), and the credential
// list the credential fields re-read after a change.
//
// `msg` is the page's status line: "Saved!" (cleared after 3s), "Error
// saving", or the load failure.
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";

export type SettingsDraft = Record<string, unknown>;
export type SettingsUpd = (k: string, v: unknown) => void;

export interface CredItem {
  key: string;
  label: string;
  configured: boolean;
}

export function useSettingsDraft() {
  const [s, setS] = useState<SettingsDraft | null>(null);
  const [creds, setCreds] = useState<CredItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [missingLanguagesText, setMissingLanguagesText] = useState("");
  const missingLanguagesInitialized = useRef(false);
  const savedMessageHandled = useRef(false);
  const settingsRequestRef = useRef(0);

  useEffect(() => {
    const requestId = ++settingsRequestRef.current;
    api.get<SettingsDraft>("/v1/settings")
      .then((settings) => {
        if (settingsRequestRef.current === requestId) setS(settings);
      })
      .catch((e) => {
        if (settingsRequestRef.current === requestId) setMsg(`Error: ${e}`);
      });
    return () => { settingsRequestRef.current += 1; };
  }, []);

  useEffect(() => {
    if (!s) return;
    const canonicalText = Array.isArray(s.missing_books_default_languages)
      ? (s.missing_books_default_languages as string[]).join(", ")
      : "";
    if (!missingLanguagesInitialized.current) {
      setMissingLanguagesText(canonicalText);
      missingLanguagesInitialized.current = true;
      return;
    }
    // Sync once after the canonical post-save reload. Subsequent edits while
    // the Saved! status is visible must remain visible as an incomplete draft.
    if (msg === "Saved!" && !savedMessageHandled.current) {
      setMissingLanguagesText(canonicalText);
      savedMessageHandled.current = true;
    } else if (msg !== "Saved!") {
      savedMessageHandled.current = false;
    }
  }, [s, msg]);

  const loadCreds = useCallback(() => {
    api.get<{ items: CredItem[] }>("/v1/credentials").then((r) => setCreds(r.items)).catch(() => {});
  }, []);
  useEffect(() => { loadCreds(); }, [loadCreds]);

  const upd: SettingsUpd = useCallback((k, v) => setS((o) => (o ? { ...o, [k]: v } : o)), []);

  const save = async () => {
    const requestId = ++settingsRequestRef.current;
    setSaving(true);
    setMsg("");
    try {
      await api.patch("/v1/settings", s);
      const fresh = await api.get<SettingsDraft>("/v1/settings");
      if (settingsRequestRef.current !== requestId) return;
      setS(fresh);
      // Announce completion only after the canonical reload has landed.
      // Settings pages use this transition to synchronize their text draft.
      setMsg("Saved!");
      setTimeout(() => setMsg(""), 3000);
    } catch {
      if (settingsRequestRef.current === requestId) setMsg("Error saving");
    } finally {
      if (settingsRequestRef.current === requestId) setSaving(false);
    }
  };

  return { s, creds, loadCreds, upd, save, saving, msg, missingLanguagesText, setMissingLanguagesText };
}
