"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { adminSessionCache } from "@/lib/adminSessionCache";
import { adminSectionHref } from "@/lib/adminNavigation";
import { LINKED_ACCOUNTS_CACHE_KEY, LINKED_SYNC_CACHE_KEY } from "@/lib/linkedAccountCache";
import { REVIEW_TARGET_HOURS } from "@/lib/accountRequests";
import AccountRequestsQueue from "./AccountRequestsQueue";
import RelinkQueue from "./RelinkQueue";
import { EMPTY_COUNTS, sameCounts, type QueueCounts, type QueueStage } from "./accountQueueTypes";
import { ICONS, Icon, btnGhost, cardClass } from "./adminUi";

// Admin → Operations → Account requests: every new account a creator wants linked, in one place.
// One set of stage cards (to review, waiting on creators, decided) and one toolbar (type, search) drive both queues:
// additional accounts (a second account for a gig) and replacement accounts (a fresh one after a removal).
// Each queue keeps its own rows, checks and actions; a stage with nothing in it folds into one empty state.

type Kind = "all" | "additional" | "replacements";

function waitLabel(hours: number) {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`;
  if (hours < 48) return `${Math.round(hours)}h`;
  return `${Math.round(hours / 24)}d`;
}

export default function AccountRequestsPanel({ adminId }: { adminId: string }) {
  const [stageChoice, setStageChoice] = useState<QueueStage | null>(null);
  const [kind, setKind] = useState<Kind>("all");
  const [query, setQuery] = useState("");
  const [additional, setAdditional] = useState<QueueCounts>(EMPTY_COUNTS);
  const [replacements, setReplacements] = useState<QueueCounts>(EMPTY_COUNTS);
  const [refreshing, setRefreshing] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const onAdditional = useCallback((counts: QueueCounts) => setAdditional((prev) => (sameCounts(prev, counts) ? prev : counts)), []);
  const onReplacements = useCallback((counts: QueueCounts) => setReplacements((prev) => (sameCounts(prev, counts) ? prev : counts)), []);
  // An approval links an account: the Linked accounts page and the overview read fresh data next time.
  const onLinked = useCallback(() => {
    adminSessionCache.invalidate(adminId, LINKED_ACCOUNTS_CACHE_KEY);
    adminSessionCache.invalidate(adminId, LINKED_SYNC_CACHE_KEY);
    window.dispatchEvent(new Event("admin-overview-refresh"));
  }, [adminId]);
  const refresh = () => {
    setRefreshing(true);
    window.dispatchEvent(new Event("admin-linked-accounts-refresh"));
    window.setTimeout(() => setRefreshing(false), 900);
  };
  // "/" jumps to search, Escape (in the field) clears it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);
      if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const loaded = additional.loaded && replacements.loaded;
  const total = {
    review: additional.review + replacements.review,
    creator: additional.creator + replacements.creator,
    done: additional.doneWeek + replacements.doneWeek,
    overdue: additional.overdue + replacements.overdue,
    oldest: Math.max(additional.oldestHours, replacements.oldestHours),
  };
  // Follow the work until a card is clicked: review first, then creators to chase.
  const stage: QueueStage = stageChoice ?? (total.review || !total.creator ? "review" : "creator");
  const byStage = (c: QueueCounts) => (stage === "review" ? c.review : stage === "creator" ? c.creator : c.doneWeek);
  const showAdditional = kind !== "replacements";
  const showReplacements = kind !== "additional";
  const matches = (showAdditional ? additional.matches : 0) + (showReplacements ? replacements.matches : 0);
  const searching = query.trim().length > 0;
  // With both types shown, the one that needs attention first comes first.
  const weight = (c: QueueCounts) => c.overdue * 1000 + byStage(c) * 10 + c.oldestHours / 1000;
  const replacementsFirst = weight(replacements) > weight(additional);

  const status = !loaded
    ? "Loading requests…"
    : total.review
      ? `${total.review} to review${total.overdue ? `, ${total.overdue} past the ${REVIEW_TARGET_HOURS}h target` : ""} · oldest waiting ${waitLabel(total.oldest)}`
      : total.creator
        ? `All caught up. ${total.creator} creator${total.creator === 1 ? " is" : "s are"} still to link or fix an account.`
        : "All caught up. New requests appear here within seconds.";

  const stages: Array<{ id: QueueStage; label: string; value: number; hint: string; icon: string; alert: boolean }> = [
    {
      id: "review", label: "To review", value: total.review, icon: ICONS.eye, alert: total.overdue > 0,
      hint: total.overdue ? `${total.overdue} over ${REVIEW_TARGET_HOURS}h` : total.review ? `Oldest ${waitLabel(total.oldest)}` : "Queue clear",
    },
    {
      id: "creator", label: "Waiting on creators", value: total.creator, icon: ICONS.user, alert: false,
      hint: replacements.remindable ? `${replacements.remindable} can be reminded` : total.creator ? "Changes asked or not linked" : "No one to chase",
    },
    { id: "done", label: "Decided", value: total.done, icon: ICONS.check, alert: false, hint: "Last 7 days" },
  ];
  const kinds: Array<{ id: Kind; label: string; short: string; count: number | null }> = [
    { id: "all", label: "All types", short: "All", count: loaded ? byStage(additional) + byStage(replacements) : null },
    { id: "additional", label: "Additional accounts", short: "Additional", count: loaded ? byStage(additional) : null },
    { id: "replacements", label: "Replacement accounts", short: "Replacements", count: loaded ? byStage(replacements) : null },
  ];
  const stageWord = stage === "review" ? "to review" : stage === "creator" ? "waiting on creators" : "decided this week";

  return (
    <section className="@container space-y-4" aria-labelledby="account-requests-page-title">
      {/* Header: what the page is and, in one line, where the queue stands. */}
      <div className="flex flex-col gap-3 @2xl:flex-row @2xl:items-end @2xl:justify-between">
        <div className="min-w-0">
          <h1 id="account-requests-page-title" className="text-[22px] font-semibold tracking-tight text-[#1a201c] sm:text-[24px]">Account requests</h1>
          <p className="mt-1 flex items-start gap-2 text-[13px] leading-5 text-[#616a64]" aria-live="polite">
            <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${!loaded ? "bg-[#c9cec7]" : total.overdue ? "bg-[#d04437]" : total.review ? "bg-[#d39b2a]" : "bg-[#2e7d4f]"}`} aria-hidden="true" />
            <span>{status}</span>
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Link href={adminSectionHref("linked-accounts")} className={btnGhost}>
            <Icon d={ICONS.list} />
            Linked accounts
          </Link>
          <button type="button" className={btnGhost} onClick={refresh} disabled={refreshing} aria-label="Refresh account requests">
            <Icon d={ICONS.refresh} className={`h-4 w-4 ${refreshing ? "animate-spin motion-reduce:animate-none" : ""}`} />
            <span className="hidden @md:inline">Refresh</span>
          </button>
        </div>
      </div>

      {/* Stage cards double as the page's tabs. */}
      <div role="tablist" aria-label="Request stage" className="grid grid-cols-3 gap-2 @2xl:gap-3">
        {stages.map((item) => {
          const active = stage === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setStageChoice(item.id)}
              className={`group relative flex min-w-0 flex-col items-start gap-2 rounded-[16px] border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/40 @2xl:flex-row @2xl:items-center @2xl:gap-3 @2xl:p-4 ${active ? "border-[#1f2b24] bg-[#1f2b24] text-white shadow-[0_6px_18px_-8px_rgba(31,43,36,0.6)]" : "border-[#e3e5e1] bg-white text-[#1a201c] shadow-[0_1px_2px_rgba(26,32,28,0.05)] hover:border-[#cfd5ce]"}`}
            >
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] @2xl:h-10 @2xl:w-10 ${active ? "bg-white/15 text-white" : item.alert ? "bg-[#fdf0ef] text-[#b42318]" : item.value && item.id !== "done" ? "bg-[#fdf1dc] text-[#9a5b00]" : "bg-[#eef1ed] text-[#2b5d4a]"}`}>
                <Icon d={item.icon} className="h-4 w-4" />
              </span>
              <span className="min-w-0 max-w-full">
                <span className={`block truncate text-[11.5px] font-medium @2xl:text-[12px] ${active ? "text-white/75" : "text-[#7a827c]"}`}>{item.label}</span>
                <span className="block text-[22px] font-semibold leading-7 tabular-nums @2xl:text-[24px]">
                  {loaded ? item.value : <span className={`inline-block h-5 w-7 animate-pulse rounded align-middle ${active ? "bg-white/20" : "bg-[#eef0ed]"}`} />}
                </span>
                <span className={`hidden truncate text-[11.5px] @xl:block ${active ? "text-white/70" : item.alert ? "font-medium text-[#b42318]" : "text-[#8a928c]"}`}>{loaded ? item.hint : "Loading…"}</span>
              </span>
              {item.alert && !active ? <span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-full bg-[#d04437] ring-2 ring-white" aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>

      {/* Toolbar: type and search, sticky so it stays at hand in a long queue. */}
      <div className={`${cardClass} sticky top-[68px] z-30 flex flex-col gap-2 p-2 lg:top-[72px] @3xl:flex-row @3xl:items-center @3xl:justify-between`}>
        <div role="tablist" aria-label="Request type" className="dashboard-chip-scroller flex gap-1 overflow-x-auto">
          {kinds.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={kind === item.id}
              aria-label={`${item.label}${item.count === null ? "" : `, ${item.count} ${stageWord}`}`}
              onClick={() => setKind(item.id)}
              className={`inline-flex h-9 flex-1 shrink-0 items-center justify-center gap-1.5 rounded-[10px] px-3 text-[12.5px] font-semibold transition @3xl:flex-none ${kind === item.id ? "bg-[#1f2b24] text-white" : "text-[#4b544e] hover:bg-[#f1f3f0]"}`}
            >
              <span className="@xl:hidden">{item.short}</span>
              <span className="hidden @xl:inline">{item.label}</span>
              {item.count !== null ? (
                <span className={`rounded-full px-1.5 text-[10.5px] tabular-nums ${kind === item.id ? "bg-white/20" : item.count && stage !== "done" ? "bg-[#fdf1dc] text-[#9a5b00]" : "bg-[#eef0ed]"}`}>{item.count}</span>
              ) : null}
            </button>
          ))}
        </div>
        <label className="relative block @3xl:w-[320px]">
          <span className="sr-only">Search requests</span>
          <Icon d={ICONS.search} className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8a928c]" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Escape") { setQuery(""); event.currentTarget.blur(); } }}
            placeholder="Search creator, handle or gig"
            className="h-9 w-full rounded-[10px] border border-[#e3e5e1] bg-[#fafbf9] pl-9 pr-9 text-[13px] text-[#1a201c] outline-none transition placeholder:text-[#9aa29c] focus:border-[#2e7d4f] focus:bg-white focus:ring-2 focus:ring-[#2e7d4f]/15 [&::-webkit-search-cancel-button]:hidden"
          />
          {searching ? (
            <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className="absolute right-1.5 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-md text-[#7a827c] hover:bg-[#eef0ed]">
              <Icon d={ICONS.x} className="h-3.5 w-3.5" />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-[#e3e5e1] bg-white px-1.5 text-[10.5px] font-medium text-[#8a928c] @3xl:block">/</kbd>
          )}
        </label>
      </div>

      {/* Queues stay mounted (counts, polling and open rows survive switching); an empty one renders nothing. */}
      <div className="flex flex-col gap-4">
        <div className={!showAdditional ? "hidden" : replacementsFirst ? "order-2" : "order-1"}>
          <AccountRequestsQueue adminId={adminId} alwaysShow embedded stage={stage} query={query} onLinked={onLinked} onCounts={onAdditional} />
        </div>
        <div className={!showReplacements ? "hidden" : replacementsFirst ? "order-1" : "order-2"}>
          <RelinkQueue adminId={adminId} alwaysShow embedded stage={stage} query={query} onLinked={onLinked} onCounts={onReplacements} />
        </div>

        {!loaded ? (
          <div className={`${cardClass} order-3 space-y-3 p-4`} aria-hidden="true">
            {[0, 1, 2].map((row) => (
              <div key={row} className="flex items-center gap-3">
                <span className="h-9 w-9 animate-pulse rounded-[10px] bg-[#eef0ed]" />
                <span className="flex-1 space-y-1.5">
                  <span className="block h-3 w-2/5 animate-pulse rounded bg-[#eef0ed]" />
                  <span className="block h-2.5 w-3/5 animate-pulse rounded bg-[#f3f4f2]" />
                </span>
              </div>
            ))}
          </div>
        ) : !matches ? (
          <EmptyStage
            stage={stage}
            kind={kind}
            query={query}
            waiting={total.creator}
            onClear={() => setQuery("")}
            onShowAll={() => setKind("all")}
            onWaiting={() => setStageChoice("creator")}
          />
        ) : null}
      </div>
    </section>
  );
}

function EmptyStage({ stage, kind, query, waiting, onClear, onShowAll, onWaiting }: {
  stage: QueueStage; kind: Kind; query: string; waiting: number;
  onClear: () => void; onShowAll: () => void; onWaiting: () => void;
}) {
  const searching = query.trim().length > 0;
  const scope = kind === "additional" ? "additional accounts" : kind === "replacements" ? "replacement accounts" : "requests";
  const title = searching
    ? `No ${scope} match “${query.trim()}”`
    : stage === "review" ? "All caught up" : stage === "creator" ? "No one to chase" : "No decisions this week";
  const body = searching
    ? "Search looks at creator names and codes, handles (new and removed) and gig titles in this stage."
    : stage === "review"
      ? "New accounts land here as soon as a creator links one, with automated checks already run."
      : stage === "creator"
        ? "Every creator has linked their account or made the change you asked for."
        : "Approvals and rejections from the last 7 days show here.";
  return (
    <div className={`${cardClass} order-3 flex flex-col items-center gap-2 px-5 py-10 text-center`}>
      <span className={`flex h-11 w-11 items-center justify-center rounded-full ${searching ? "bg-[#f1f3f0] text-[#4b544e]" : "bg-[#eef6ec] text-[#226b40]"}`}>
        <Icon d={searching ? ICONS.search : ICONS.check} className="h-5 w-5" />
      </span>
      <p className="mt-1 text-[14.5px] font-semibold text-[#1a201c] [overflow-wrap:anywhere]">{title}</p>
      <p className="max-w-md text-[12.5px] leading-5 text-[#7a827c]">{body}</p>
      <div className="mt-2 flex flex-wrap justify-center gap-2">
        {searching ? <button type="button" className={btnGhost} onClick={onClear}><Icon d={ICONS.x} />Clear search</button> : null}
        {kind !== "all" ? <button type="button" className={btnGhost} onClick={onShowAll}>Show all types</button> : null}
        {!searching && stage === "review" && waiting ? (
          <button type="button" className={btnGhost} onClick={onWaiting}>
            {waiting} waiting on creator{waiting === 1 ? "" : "s"}<Icon d={ICONS.chevronRight} className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>
    </div>
  );
}
