"use client";

import Link from "next/link";
import { useCallback, useState } from "react";
import { adminSessionCache } from "@/lib/adminSessionCache";
import { adminSectionHref } from "@/lib/adminNavigation";
import { LINKED_ACCOUNTS_CACHE_KEY, LINKED_SYNC_CACHE_KEY } from "@/lib/linkedAccountCache";
import { REVIEW_TARGET_HOURS } from "@/lib/accountRequests";
import AccountRequestsQueue, { type QueueCounts } from "./AccountRequestsQueue";
import RelinkQueue from "./RelinkQueue";
import { ICONS, Icon, btnGhost, cardClass } from "./adminUi";

// Admin → Operations → Account requests: every new account a creator wants linked, in one place. Additional accounts
// (a second account for a gig) and replacement accounts (a fresh one after the team removed the previous account)
// each keep their own queue, checks and actions; this page adds the totals, a switcher and room to work.

type View = "all" | "additional" | "replacements";
const EMPTY: QueueCounts = { review: 0, creator: 0, done: 0, overdue: 0, loaded: false };

export default function AccountRequestsPanel({ adminId }: { adminId: string }) {
  const [view, setView] = useState<View>("all");
  const [additional, setAdditional] = useState<QueueCounts>(EMPTY);
  const [replacements, setReplacements] = useState<QueueCounts>(EMPTY);
  const [refreshing, setRefreshing] = useState(false);

  // Stable callbacks: the queues report their counts from an effect.
  const onAdditional = useCallback((counts: QueueCounts) => setAdditional((prev) => (same(prev, counts) ? prev : counts)), []);
  const onReplacements = useCallback((counts: QueueCounts) => setReplacements((prev) => (same(prev, counts) ? prev : counts)), []);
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

  const loaded = additional.loaded && replacements.loaded;
  const toReview = additional.review + replacements.review;
  const waiting = additional.creator + replacements.creator;
  const overdue = additional.overdue + replacements.overdue;
  const tiles = [
    { label: "To review", value: toReview, hint: toReview ? `${additional.review} additional · ${replacements.review} replacement` : "Queue clear", icon: ICONS.eye, tone: toReview ? "text-[#9a5b00] bg-[#fdf1dc]" : "text-[#226b40] bg-[#eef6ec]" },
    { label: `Over ${REVIEW_TARGET_HOURS}h`, value: overdue, hint: overdue ? "Past the review target" : "Within target", icon: ICONS.clock, tone: overdue ? "text-[#b42318] bg-[#fdf0ef]" : "text-[#226b40] bg-[#eef6ec]" },
    { label: "Waiting on creators", value: waiting, hint: waiting ? "Changes asked or not linked yet" : "No one to chase", icon: ICONS.user, tone: "text-[#2b5d4a] bg-[#eef1ed]" },
    { label: "Decided", value: additional.done + replacements.done, hint: "Recent decisions and approvals", icon: ICONS.check, tone: "text-[#2b5d4a] bg-[#eef1ed]" },
  ];
  const tabs: { id: View; label: string; short: string; count: number }[] = [
    { id: "all", label: "All requests", short: "All", count: toReview },
    { id: "additional", label: "Additional accounts", short: "Additional", count: additional.review },
    { id: "replacements", label: "Replacement accounts", short: "Replacements", count: replacements.review },
  ];
  // With everything shown, the queue with work in it comes first.
  const attention = (c: QueueCounts) => c.review * 1000 + c.overdue * 100 + c.creator;
  const replacementsFirst = view === "all" && attention(replacements) > attention(additional);

  return (
    <section className="@container space-y-4" aria-labelledby="account-requests-page-title">
      <div className="flex flex-col gap-3 @2xl:flex-row @2xl:items-end @2xl:justify-between">
        <div className="min-w-0">
          <h1 id="account-requests-page-title" className="text-[22px] font-semibold tracking-tight text-[#1a201c] sm:text-[24px]">Account requests</h1>
          <p className="mt-1 max-w-[72ch] text-[13px] leading-5 text-[#616a64]">
            New accounts creators want linked: extra accounts for a gig, and fresh accounts after one was removed. Automated checks run first; approve to start tracking reels.
          </p>
        </div>
        <div className="flex shrink-0 gap-2">
          <Link href={adminSectionHref("linked-accounts")} className={btnGhost}>
            <Icon d={ICONS.list} />Linked accounts
          </Link>
          <button type="button" className={btnGhost} onClick={refresh} disabled={refreshing} aria-label="Refresh account requests">
            <Icon d={ICONS.refresh} className={`h-4 w-4 ${refreshing ? "animate-spin motion-reduce:animate-none" : ""}`} />
            <span className="hidden @md:inline">Refresh</span>
          </button>
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-2.5 @3xl:grid-cols-4">
        {tiles.map((tile) => (
          <div key={tile.label} className={`${cardClass} flex min-w-0 items-start gap-3 p-3 sm:p-3.5`}>
            <span className={`hidden h-8 w-8 shrink-0 items-center justify-center rounded-[9px] @sm:flex ${tile.tone}`}>
              <Icon d={tile.icon} className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <dt className="truncate text-[11.5px] font-medium text-[#7a827c]">{tile.label}</dt>
              <dd>
                <span className="block text-[22px] font-semibold leading-7 tabular-nums text-[#1a201c]">{loaded ? tile.value : <span className="inline-block h-5 w-8 animate-pulse rounded bg-[#eef0ed] align-middle" />}</span>
                <span className="block truncate text-[11px] text-[#8a928c]">{loaded ? tile.hint : "Loading…"}</span>
              </dd>
            </div>
          </div>
        ))}
      </dl>

      <div className={`${cardClass} sticky top-2 z-10 flex items-center gap-1 overflow-x-auto p-1.5 dashboard-chip-scroller`} role="tablist" aria-label="Request type">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={view === tab.id}
            aria-label={`${tab.label}, ${tab.count} to review`}
            onClick={() => setView(tab.id)}
            className={`inline-flex h-9 shrink-0 flex-1 items-center justify-center gap-1.5 rounded-[10px] px-3 text-[12.5px] font-semibold transition @lg:flex-none ${view === tab.id ? "bg-[#1f2b24] text-white" : "text-[#4b544e] hover:bg-[#f1f3f0]"}`}
          >
            <span className="@lg:hidden">{tab.short}</span>
            <span className="hidden @lg:inline">{tab.label}</span>
            <span className={`rounded-full px-1.5 text-[10.5px] tabular-nums ${view === tab.id ? "bg-white/20" : tab.count ? "bg-[#fdf1dc] text-[#9a5b00]" : "bg-[#eef0ed]"}`}>{tab.count}</span>
          </button>
        ))}
      </div>

      {/* Both queues stay mounted, so their counts, polling and open rows survive switching. */}
      <div className="flex flex-col gap-4">
        <div className={view === "replacements" ? "hidden" : replacementsFirst ? "order-2" : "order-1"}>
          <AccountRequestsQueue adminId={adminId} alwaysShow onLinked={onLinked} onCounts={onAdditional} />
        </div>
        <div className={view === "additional" ? "hidden" : replacementsFirst ? "order-1" : "order-2"}>
          <RelinkQueue adminId={adminId} alwaysShow onLinked={onLinked} onCounts={onReplacements} />
        </div>
      </div>
    </section>
  );
}

function same(a: QueueCounts, b: QueueCounts) {
  return a.review === b.review && a.creator === b.creator && a.done === b.done && a.overdue === b.overdue && a.loaded === b.loaded;
}
