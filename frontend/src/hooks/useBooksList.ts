// A Books page's list (Library, Missing, Upcoming, Hidden, …): search,
// sort, format / MAM / owned filters (persisted per page title), the
// paged load, and hide / unhide / dismiss / delete. The Hidden page adds
// its two tabs, "Hidden by you" and "Filtered" with reason chips (F19);
// Missing and Library add "Hide short books" (F11 / C8).
//
// DiscBooksPage + MobileBooksPage each carried this (wave 5b S12). The
// desktop page adds grouping (it passes `sortOverride`, `perPage`) and a
// sort direction (`sortDir`); the phone sends neither, and a value left
// out isn't sent. The shells keep the rest: view mode, grouping UI,
// desktop's multi-select tools and its scroll position kept across an
// action.
import { useCallback, useEffect, useRef, useState } from "react";
import { api, slugQuery } from "../api";
import { usePersist } from "./usePersist";
import { HIDDEN_PATH, REASON_GROUPS, SHORT_FILTER_PATHS, hiddenCounts } from "../lib/bookFilters";
import type { Book, BookAction, BooksResponse } from "../types";

export type HiddenTab = "mine" | "filtered";

export interface UseBooksListOptions {
  /** Page title: keys the persisted search / sort / filters. */
  title: string;
  apiPath: string;
  extraParams: Record<string, string | number | boolean>;
  showFormatTabs: boolean;
  showOwnedFilter: boolean;
  /** Sent as `sort` instead of the chosen sort (desktop's grouping). */
  sortOverride?: string;
  /** Sent as `sort_dir` when given (desktop). */
  sortDir?: string;
  perPage?: number;
  /** Show author and series filters on the Missing Books page. */
  showMissingFilters?: boolean;
}

export function useBooksList({
  title, apiPath, extraParams, showFormatTabs, showOwnedFilter, sortOverride, sortDir, perPage = 60,
  showMissingFilters = false,
}: UseBooksListOptions) {
  const loadRequestRef = useRef(0);
  const [bks, setBks] = useState<Book[]>([]);
  const [total, setTotal] = useState(0);
  const [pg, setPg] = useState(1);
  const [ld, setLd] = useState(true);
  const [q, setQ] = usePersist<string>(`bp_${title}_q`, "");
  const [sort, setSort] = usePersist<string>(`bp_${title}_sort`, "title");
  const [fmt, setFmt] = usePersist<string>(`bp_${title}_fmt`, "all");
  const [mamFilter, setMamFilter] = usePersist<string>(`bp_${title}_mam`, "");
  // v2.3.4.3: owned filter for the Hidden page. "all" → no owned param;
  // "owned" / "discovered" → owned=true / false.
  const [ownedFilter, setOwnedFilter] = usePersist<string>(`bp_${title}_owned`, "all");
  const hiddenTabs = apiPath === HIDDEN_PATH;
  const [hiddenTab, setHiddenTab] = usePersist<HiddenTab>(`bp_${title}_htab`, "mine");
  // A REASON_GROUPS id, or "" for every reason.
  const [reasonGroup, setReasonGroup] = usePersist<string>(`bp_${title}_reason`, "");
  const showShortFilter = SHORT_FILTER_PATHS.includes(apiPath);
  const [hideShort, setHideShort] = usePersist<boolean>(`bp_${title}_hide_short`, false);
  const [reasonCounts, setReasonCounts] = useState<Record<string, number>>({});
  const [authorFilter, setAuthorFilterState] = usePersist<string>(`bp_${title}_author`, "");
  const [seriesFilter, setSeriesFilterState] = usePersist<string>(`bp_${title}_series`, "");
  const [authorFilterLibrary, setAuthorFilterLibrary] = usePersist<string>(`bp_${title}_author_library`, "");
  const [seriesFilterLibrary, setSeriesFilterLibrary] = usePersist<string>(`bp_${title}_series_library`, "");
  const [authorOptions, setAuthorOptions] = useState<{ id: number; name: string; missing_count: number; list_missing: number; library_slug?: string | null; language_preferences?: string | null }[]>([]);
  const [seriesOptions, setSeriesOptions] = useState<{ id: number; name: string; missing_count: number; list_missing: number; language_preferences?: string | null; library_slug?: string | null }[]>([]);

  // Load filter choices independently of the paginated book list.
  // Include ignored series so the user can restore them from this page.
  const optionsRequestRef = useRef(0);
  const refreshMissingOptions = useCallback(async () => {
    const requestId = ++optionsRequestRef.current;
    const [authors, ignoredAuthors, firstSeriesPage] = await Promise.all([
      api.get<{ authors: { id: number; name: string; missing_count: number; list_missing: number; library_slug?: string | null }[] }>(
        "/discovery/authors?has_missing=true&sort=missing&sort_dir=desc",
      ),
      api.get<{ authors: { id: number; name: string; missing_count: number; list_missing: number; library_slug?: string | null }[] }>(
        "/discovery/authors?list_missing=false&include_orphans=true&sort=name&sort_dir=asc",
      ),
      api.get<{ series: { id: number; name: string; missing_count: number; list_missing: number; library_slug?: string | null }[]; total?: number }>(
        "/discovery/series?include_empty=true&sort=name&sort_dir=asc&limit=10000&offset=0",
      ),
    ]);
    const allSeries = [...(firstSeriesPage.series ?? [])];
    const seriesTotal = firstSeriesPage.total ?? allSeries.length;
    // Pin every page to the library selected by the first response. The
    // active library can change in another tab while this pagination runs.
    const seriesLibrarySlug = firstSeriesPage.series?.[0]?.library_slug
      ?? authors.authors?.[0]?.library_slug
      ?? ignoredAuthors.authors?.[0]?.library_slug
      ?? "";
    // The endpoint caps one response at 10,000 rows. Fetch further pages
    // so the Missing Books filter can select every series in large libraries.
    for (let offset = allSeries.length; offset < seriesTotal; offset += 10000) {
      const slugParam = seriesLibrarySlug ? `&slug=${encodeURIComponent(seriesLibrarySlug)}` : "";
      const page = await api.get<{ series: typeof allSeries; total?: number }>(
        `/discovery/series?include_empty=true&sort=name&sort_dir=asc&limit=10000&offset=${offset}${slugParam}`,
      );
      allSeries.push(...(page.series ?? []));
      if (!page.series?.length) break;
    }
    if (requestId !== optionsRequestRef.current) return;
    const mergedAuthors = new Map<number, { id: number; name: string; missing_count: number; list_missing: number; library_slug?: string | null; language_preferences?: string | null }>();
    for (const author of [...(authors.authors ?? []), ...(ignoredAuthors.authors ?? [])]) {
      mergedAuthors.set(author.id, author);
    }
    const nextAuthors = [...mergedAuthors.values()].sort((a, b) => a.name.localeCompare(b.name));
    const nextSeries = allSeries;
    const nextLibrarySlug = nextAuthors[0]?.library_slug ?? nextSeries[0]?.library_slug ?? "";
    // Persisted numeric IDs are library-local. Never carry a selection
    // into a different active library where the same ID may mean another row.
    if (authorFilterLibrary !== nextLibrarySlug) {
      setAuthorFilterState("");
      setAuthorFilterLibrary(nextLibrarySlug);
    }
    if (seriesFilterLibrary !== nextLibrarySlug) {
      setSeriesFilterState("");
      setSeriesFilterLibrary(nextLibrarySlug);
    }
    setAuthorOptions(nextAuthors);
    setSeriesOptions(nextSeries);
  }, [authorFilterLibrary, seriesFilterLibrary, setAuthorFilterLibrary, setSeriesFilterLibrary, setAuthorFilterState, setSeriesFilterState]);

  const setAuthorFilter = (value: string) => {
    setAuthorFilterState(value);
    if (value) setAuthorFilterLibrary(authorOptions.find((item) => String(item.id) === value)?.library_slug ?? "");
  };
  const setSeriesFilter = (value: string) => {
    setSeriesFilterState(value);
    if (value) setSeriesFilterLibrary(seriesOptions.find((item) => String(item.id) === value)?.library_slug ?? "");
  };

  useEffect(() => {
    if (!showMissingFilters) return;
    refreshMissingOptions().catch(() => {
      // Filters are an enhancement; keep the book list usable if an
      // options request fails. The user can still search by text.
    });
  }, [showMissingFilters, refreshMissingOptions]);

  const sortParam = sortOverride ?? sort;

  const load = useCallback(
    (page: number = 1, signal?: AbortSignal) => {
      const requestId = ++loadRequestRef.current;
      setLd(true);
      const init: Record<string, string> = { search: q, sort: sortParam };
      if (sortDir !== undefined) init.sort_dir = sortDir;
      if (showMissingFilters && authorFilter) init.author_id = authorFilter;
      if (showMissingFilters && seriesFilter) init.series_id = seriesFilter;
      init.per_page = String(perPage);
      init.page = String(page);
      for (const [k, v] of Object.entries(extraParams)) init[k] = String(v);
      const p = new URLSearchParams(init);
      if (mamFilter) p.set("mam_status", mamFilter);
      if (showFormatTabs) p.set("content_type", fmt);
      if (showOwnedFilter && ownedFilter === "owned") p.set("owned", "true");
      else if (showOwnedFilter && ownedFilter === "discovered") p.set("owned", "false");
      if (hiddenTabs) {
        p.set("filtered", hiddenTab === "filtered" ? "true" : "false");
        const group = REASON_GROUPS.find((g) => g.id === reasonGroup);
        if (hiddenTab === "filtered" && group) p.set("reason", group.reasons.join(","));
        const cq = showFormatTabs ? `?content_type=${encodeURIComponent(fmt)}` : "";
        api
          .get<{ counts: Record<string, number> }>(`${HIDDEN_PATH}/reasons${cq}`, signal)
          .then((d) => setReasonCounts(d.counts ?? {}))
          .catch(() => {});
      }
      if (showShortFilter && hideShort) p.set("hide_short", "true");
      return api
        .get<BooksResponse>(`${apiPath}?${p}`, signal)
        .then((d) => {
          if (requestId !== loadRequestRef.current) return;
          setBks(d.books);
          setTotal(d.total ?? d.books.length);
          setPg(page);
          setLd(false);
        })
        .catch((e) => {
          if (requestId === loadRequestRef.current && !api.isAbort(e)) setLd(false);
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [q, sortParam, sortDir, apiPath, mamFilter, fmt, showFormatTabs, showOwnedFilter, ownedFilter, perPage,
     hiddenTabs, hiddenTab, reasonGroup, showShortFilter, hideShort,
     showMissingFilters, authorFilter, seriesFilter],
  );

  useEffect(() => {
    const c = new AbortController();
    load(1, c.signal);
    return () => c.abort();
  }, [load]);

  const loadRef = useRef(load);
  useEffect(() => { loadRef.current = load; }, [load]);

  const totalPages = Math.max(1, Math.ceil(total / perPage));

  const refreshAfterMutation = async () => {
    // The preference/visibility write is already committed. An options
    // refresh failure must not prevent the book list from reflecting it.
    try { await refreshMissingOptions(); } catch { /* list refresh still runs */ }
    await loadRef.current(1);
  };

  /** Turn the existing per-author Missing Books switch on or off. */
  const toggleAuthorListMissing = async (authorId: number, on: boolean, slug?: string | null) => {
    await api.put(`/discovery/authors/${authorId}/list-missing${slugQuery(slug)}`, { on });
    await refreshAfterMutation();
  };

  /** Ignore or restore a whole series; only series_off rows are restored. */
  const toggleSeriesListMissing = async (seriesId: number, on: boolean, slug?: string | null) => {
    await api.put(`/discovery/series/${seriesId}/list-missing${slugQuery(slug)}`, { on });
    await refreshAfterMutation();
  };

  /** Set an author override; null inherits global defaults and [] allows all. */
  const setAuthorLanguagePreferences = async (authorId: number, languages: string[] | null, slug?: string | null) => {
    await api.put(`/discovery/authors/${authorId}/language-preferences${slugQuery(slug)}`, { languages });
    await refreshAfterMutation();
  };

  /** Set a series override; null inherits its author's preference and [] allows all. */
  const setSeriesLanguagePreferences = async (seriesId: number, languages: string[] | null, slug?: string | null) => {
    await api.put(`/discovery/series/${seriesId}/language-preferences${slugQuery(slug)}`, { languages });
    await refreshAfterMutation();
  };

  /** Hide / unhide / dismiss / delete a book, then reload the current page. */
  const onAction = async (act: BookAction, id: number, slug?: string) => {
    if (act === "hide") await api.post(`/discovery/books/${id}/hide${slugQuery(slug)}`);
    if (act === "unhide") await api.post(`/discovery/books/${id}/unhide${slugQuery(slug)}`);
    if (act === "dismiss") await api.post(`/discovery/books/${id}/dismiss${slugQuery(slug)}`);
    if (act === "delete") await api.del(`/discovery/books/${id}${slugQuery(slug)}`);
    await load(pg);
  };

  return {
    bks, total, totalPages, pg, setPg, ld, load, onAction,
    q, setQ, sort, setSort, fmt, setFmt, mamFilter, setMamFilter, ownedFilter, setOwnedFilter,
    hiddenTabs, hiddenTab, setHiddenTab, reasonGroup, setReasonGroup,
    hiddenCounts: hiddenCounts(reasonCounts),
    showShortFilter, hideShort, setHideShort,
    authorFilter, setAuthorFilter, seriesFilter, setSeriesFilter,
    authorOptions, seriesOptions, toggleAuthorListMissing, toggleSeriesListMissing,
    setAuthorLanguagePreferences, setSeriesLanguagePreferences,
  };
}
