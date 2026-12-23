// Mobile-native books page. Replaces DiscBooksPage rendering for
// Library, Missing, and Upcoming on phones / iPads.
//
// Strips the desktop view toggle, grouping mode, and bulk-select
// bar. Mobile shows a single-column card list, search row, format
// chips (Ebook/Audiobook/All), sort + MAM filter chips, and bottom-
// only pagination. Tapping a card opens BookSidebar (already
// mobile-aware — renders full-screen on phones).
//
// Data-fetching is duplicated from the desktop page rather than
// shared via a hook. Kept additive while we iterate; eligible for
// a useBooksPageData() extraction in a follow-up.
import { useState } from "react";
import { useTheme } from "../theme";
import { useBookSidebar } from "../hooks/useBookSidebar";
import { useMamEnabled } from "../hooks/useMamEnabled";
import { useBooksList } from "../hooks/useBooksList";
import { REASON_GROUPS } from "../lib/bookFilters";
import { toast } from "../lib/toast";
import { BookSidebar } from "../components/BookSidebar";
import { Ic } from "../icons";
import {
  MobileInput,
  MobileChip,
  MobilePagination,
  MobileBookCard,
  MobileSheet,
  MobileRow,
  MobileBackButton,
} from "../components/mobile";

export interface MobileBooksPageProps {
  title: string;
  subtitle?: string;
  apiPath?: string;
  extraParams?: Record<string, string | number | boolean>;
  showAuthor?: boolean;
  showFormatTabs?: boolean;
  showOwnedFilter?: boolean;
  showMissingFilters?: boolean;
}

const SORT_OPTIONS: { value: string; label: string }[] = [
  { value: "title", label: "Title" },
  { value: "author", label: "Author" },
  { value: "series", label: "Series" },
  { value: "pub_date", label: "Pub Date" },
  { value: "added_at", label: "Added" },
];

const MAM_FILTER_OPTIONS: { value: string; label: string }[] = [
  { value: "", label: "All MAM" },
  { value: "found", label: "✓ Found" },
  { value: "possible", label: "? Possible" },
  { value: "not_found", label: "✗ Not on MAM" },
  { value: "not_applicable", label: "⊘ N/A" },
];

export default function MobileBooksPage({
  title,
  apiPath = "/books",
  extraParams = {},
  showAuthor = true,
  showFormatTabs = true,
  showOwnedFilter = false,
  showMissingFilters = false,
}: MobileBooksPageProps) {
  const t = useTheme();
  const {
    bks, total, totalPages, pg, ld, load, onAction,
    q, setQ, sort, setSort, fmt, setFmt, mamFilter, setMamFilter, ownedFilter, setOwnedFilter,
    hiddenTabs, hiddenTab, setHiddenTab, reasonGroup, setReasonGroup, hiddenCounts,
    showShortFilter, hideShort, setHideShort,
    authorFilter, setAuthorFilter, seriesFilter, setSeriesFilter,
    authorOptions, seriesOptions, toggleSeriesListMissing,
  } = useBooksList({ title, apiPath, extraParams, showFormatTabs, showOwnedFilter, showMissingFilters });
  const mamOn = useMamEnabled();
  const { sb, setSb, sbClosing, closeSb } = useBookSidebar();
  const [sortSheet, setSortSheet] = useState(false);
  const selectedMissingSeries = seriesOptions.find((s) => String(s.id) === seriesFilter);



  const sortLabel =
    SORT_OPTIONS.find((o) => o.value === sort)?.label || "Title";

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <MobileBackButton to="dashboard" label="Dashboard" />
      {/* Page title + count */}
      <div
        style={{
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <h1 style={{ margin: 0, fontSize: 22, fontWeight: 700, color: t.text }}>
          {title}
        </h1>
        <span style={{ fontSize: 13, color: t.td }}>
          {ld ? "…" : `${total.toLocaleString()} total`}
        </span>
      </div>

      {/* Search */}
      <MobileInput
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search title or author"
        leadingIcon={Ic.search}
        trailing={
          q ? (
            <button
              onClick={() => setQ("")}
              style={{
                background: "none",
                border: "none",
                cursor: "pointer",
                color: t.tg,
                padding: 4,
                display: "flex",
                width: 32,
                height: 32,
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              {Ic.x}
            </button>
          ) : undefined
        }
      />

      {showMissingFilters ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <select
            aria-label="Filter missing books by author"
            value={authorFilter}
            onChange={(e) => setAuthorFilter(e.target.value)}
            style={{
              width: "100%", padding: "10px 12px", borderRadius: 8,
              border: `1px solid ${t.border}`, background: t.bg2,
              color: t.text, fontSize: 14,
            }}
          >
            <option value="">All authors</option>
            {authorOptions.map((a) => (
              <option key={a.id} value={String(a.id)}>
                {a.name} ({a.missing_count})
              </option>
            ))}
          </select>
          <select
            aria-label="Filter missing books by series"
            value={seriesFilter}
            onChange={(e) => setSeriesFilter(e.target.value)}
            style={{
              width: "100%", padding: "10px 12px", borderRadius: 8,
              border: `1px solid ${t.border}`, background: t.bg2,
              color: t.text, fontSize: 14,
            }}
          >
            <option value="">All series</option>
            {seriesOptions.map((s) => (
              <option key={s.id} value={String(s.id)}>
                {s.name} {s.list_missing ? `(${s.missing_count})` : "(ignored)"}
              </option>
            ))}
          </select>
          {selectedMissingSeries ? (
            <button
              onClick={async () => {
                const nextOn = !selectedMissingSeries.list_missing;
                if (!nextOn && !window.confirm(
                  `Stop listing missing books in "${selectedMissingSeries.name}"? Existing missing books will move to Hidden and can be restored here.`,
                )) return;
                try {
                  await toggleSeriesListMissing(selectedMissingSeries.id, nextOn);
                  toast.success(nextOn ? "Series restored to Missing Books" : "Series hidden from Missing Books");
                } catch (e) {
                  toast.error((e as Error).message || "Could not update series");
                }
              }}
              style={{
                width: "100%", padding: "10px 12px", borderRadius: 8,
                border: `1px solid ${t.border}`, background: t.bg2,
                color: selectedMissingSeries.list_missing ? t.text : t.accent,
                fontSize: 14, fontWeight: 600, cursor: "pointer",
              }}
            >
              {selectedMissingSeries.list_missing ? "Ignore entire series" : "Restore series"}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* Format tabs (Ebook/Audiobook/All) */}
      {showFormatTabs && (
        <div
          style={{
            display: "flex",
            gap: 6,
            overflowX: "auto",
            scrollbarWidth: "none",
          }}
        >
          {[
            { v: "all", label: "All" },
            { v: "ebook", label: "📖 Ebooks" },
            { v: "audiobook", label: "🎧 Audiobooks" },
          ].map((opt) => (
            <MobileChip
              key={opt.v}
              active={fmt === opt.v}
              onClick={() => setFmt(opt.v)}
            >
              {opt.label}
            </MobileChip>
          ))}
        </div>
      )}

      {/* F19: Hidden by you / Filtered, with the reasons Seshat hid books for. */}
      {hiddenTabs && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ display: "flex", gap: 6 }}>
            <MobileChip active={hiddenTab === "mine"} onClick={() => setHiddenTab("mine")}>
              Hidden by you · {hiddenCounts.mine.toLocaleString()}
            </MobileChip>
            <MobileChip active={hiddenTab === "filtered"} onClick={() => setHiddenTab("filtered")}>
              Filtered · {hiddenCounts.filtered.toLocaleString()}
            </MobileChip>
          </div>
          {hiddenTab === "filtered" && (
            <>
              <div style={{ display: "flex", gap: 6, overflowX: "auto", scrollbarWidth: "none" }}>
                <MobileChip active={reasonGroup === ""} onClick={() => setReasonGroup("")}>
                  All
                </MobileChip>
                {REASON_GROUPS.filter((g) => hiddenCounts.byGroup[g.id] > 0 || g.id === reasonGroup).map((g) => (
                  <MobileChip key={g.id} active={reasonGroup === g.id} onClick={() => setReasonGroup(g.id)}>
                    {g.label} · {(hiddenCounts.byGroup[g.id] ?? 0).toLocaleString()}
                  </MobileChip>
                ))}
              </div>
              <div style={{ fontSize: 12, color: t.tg }}>
                Books Seshat keeps hidden, with the reason. Unhide one and it stays listed.
              </div>
            </>
          )}
        </div>
      )}

      {/* v2.3.4.3 owned filter — Hidden page only. */}
      {showOwnedFilter && (
        <div
          style={{
            display: "flex",
            gap: 6,
            overflowX: "auto",
            scrollbarWidth: "none",
          }}
        >
          {[
            { v: "all", label: "All" },
            { v: "owned", label: "✓ Owned only" },
            { v: "discovered", label: "○ Discovered only" },
          ].map((opt) => (
            <MobileChip
              key={opt.v}
              active={ownedFilter === opt.v}
              onClick={() => setOwnedFilter(opt.v)}
            >
              {opt.label}
            </MobileChip>
          ))}
        </div>
      )}

      {/* Sort + MAM filter chips */}
      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: 6,
        }}
      >
        <MobileChip
          onClick={() => setSortSheet(true)}
          leadingIcon="↕"
        >
          Sort: {sortLabel}
        </MobileChip>
        {showShortFilter && (
          <MobileChip active={hideShort} onClick={() => setHideShort(!hideShort)}>
            Hide short
          </MobileChip>
        )}
        {mamOn &&
          MAM_FILTER_OPTIONS.map((opt) => (
            <MobileChip
              key={opt.value}
              active={mamFilter === opt.value}
              onClick={() => setMamFilter(opt.value)}
            >
              {opt.label}
            </MobileChip>
          ))}
      </div>

      {/* Book card grid — single column on phones, 2 columns on tablets */}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 360px), 1fr))",
          gap: 8,
        }}
      >
        {bks.map((b) => (
          <MobileBookCard
            key={b.id}
            book={b}
            onClick={() => setSb(b)}
            showAuthor={showAuthor}
            showMamLink={mamOn}
          />
        ))}
      </div>

      {/* Empty state */}
      {!ld && bks.length === 0 && (
        <div
          style={{
            padding: 24,
            textAlign: "center",
            color: t.tg,
            fontSize: 14,
            background: t.bg2,
            border: `1px solid ${t.borderL}`,
            borderRadius: 12,
          }}
        >
          {q ? "No books match your search." : "No books here yet."}
        </div>
      )}

      {/* Pagination */}
      <MobilePagination
        page={pg}
        totalPages={totalPages}
        onPrev={() => load(pg - 1)}
        onNext={() => load(pg + 1)}
      />

      {/* Sort selection sheet */}
      <MobileSheet
        open={sortSheet}
        onClose={() => setSortSheet(false)}
        title="Sort by"
        height="auto"
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          {SORT_OPTIONS.map((opt) => (
            <MobileRow
              key={opt.value}
              title={opt.label}
              active={sort === opt.value}
              hideChevron
              onClick={() => {
                setSort(opt.value);
                setSortSheet(false);
              }}
            />
          ))}
        </div>
      </MobileSheet>

      {/* Book detail sidebar — already mobile-aware (renders full-screen
          on phones, side panel on desktop). */}
      {sb && (
        <BookSidebar
          book={sb}
          closing={sbClosing}
          onClose={closeSb}
          onAction={onAction}
          onEdit={() => load(pg)}
        />
      )}
    </div>
  );
}
