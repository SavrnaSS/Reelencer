"use client";

import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { accountPlatformFor, handleBlocked, type RemovedAccountRecord } from "@/lib/accountSetup";
import { REMOVAL_REASON_OPTIONS, removalHeadline } from "@/lib/linkedAccountRemovalCopy";
import { Button, Icon as UiIcon, cx } from "./dashboardUi";
import PlatformGlyph from "./PlatformGlyph";

// Linked: what the creator sees after the team permanently removed one of their accounts. A banner explains it the
// first time (dismissed per removal, remembered on this device), and while the gig still has no account a card offers
// to link a fresh one from the gig page, the same way the first account was linked.

export type RemovedAccountItem = RemovedAccountRecord & {
  gigId: string;
  gigTitle: string;
  gigPlatform: string;
  /** The gig's setup is open for a fresh account (the removed one was the gig's own account). */
  relinkable: boolean;
  /** A fresh account already sent for this gig, waiting on the team. */
  pending?: { handle: string; changesRequested: boolean } | null;
};

const SEEN_PREFIX = "reelencer:removed-accounts-seen:v1:";
const SEEN_EVENT = "reelencer:removed-accounts-seen";
const memoryFallback = new Map<string, string>();

function readSeen(key: string) {
  try {
    return window.localStorage.getItem(key) ?? memoryFallback.get(key) ?? "[]";
  } catch {
    return memoryFallback.get(key) ?? "[]";
  }
}

/**
 * Dismissed removals, read synchronously from this device so a dismissed banner never flashes in and an undismissed
 * one is there on the first paint. Other tabs follow through the storage event.
 */
function useSeenRemovals(userId: string | null) {
  const key = userId ? `${SEEN_PREFIX}${userId.toLowerCase()}` : null;
  const subscribe = useCallback((notify: () => void) => {
    const onStorage = (event: StorageEvent) => { if (!event.key || event.key === key) notify(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener(SEEN_EVENT, notify);
    return () => { window.removeEventListener("storage", onStorage); window.removeEventListener(SEEN_EVENT, notify); };
  }, [key]);
  // The raw string is a stable snapshot; the server render has nothing stored (banners render on the client only).
  const raw = useSyncExternalStore(subscribe, () => (key ? readSeen(key) : "[]"), () => null);
  const seen = useMemo(() => {
    if (raw === null) return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      return new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : []);
    } catch {
      return new Set<string>();
    }
  }, [raw]);
  const markSeen = useCallback((ids: string[]) => {
    if (!key) return;
    let current: unknown = [];
    try { current = JSON.parse(readSeen(key)); } catch { /* replaced below */ }
    const next = JSON.stringify([...new Set([...(Array.isArray(current) ? current : []), ...ids])].slice(-50));
    memoryFallback.set(key, next);
    try { window.localStorage.setItem(key, next); } catch { /* private mode: remembered for this visit */ }
    window.dispatchEvent(new Event(SEEN_EVENT));
  }, [key]);
  return { seen, markSeen };
}

const shortDate = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) || date.getTime() === 0 ? "" : date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
};

/** Small padlock for a blocked handle. */
function LockGlyph({ className = "h-3 w-3" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

type StepState = "done" | "current" | "attention" | "upcoming";

/**
 * What to do while the gig has no account, sized by the card's own width (container queries), so it reads well in
 * a narrow column, beside the sidebar or full width. A blocked or repeatedly removed handle is named plainly and the
 * creator is walked to a fresh account; once they've sent one, the same stepper shows where it stands.
 */
function RelinkCard({ item, blocked, removals, onRelink }: { item: RemovedAccountItem; blocked: boolean; removals: number; onRelink: () => void }) {
  const platform = accountPlatformFor(item.gigPlatform || item.platform);
  const pending = item.pending;
  const fresh = blocked || removals > 1;
  const changes = !!pending?.changesRequested;
  const title = pending
    ? changes ? `Update @${pending.handle}` : `@${pending.handle} is with the team`
    : `Link a ${fresh ? "fresh" : "new"} ${platform.label} account`;
  const summary = pending
    ? changes ? "The team asked for a change before approving it. Fix it from the gig page and it goes straight back for review." : "It's verified and waiting for approval. Once approved, it appears here with its reels and earnings."
    : blocked ? `The Reelencer team blocked @${item.handle}, so it can't come back. Set up a fresh account used only for this gig's content.`
      : fresh ? `@${item.handle} was removed ${removals} times. Set up a fresh account used only for this gig's content.`
        : `Link an account dedicated to gig content. @${item.handle} can come back only once it meets the gig norms.`;
  const steps: Array<{ title: string; body: string; state: StepState }> = [
    { title: `Create a ${fresh ? "fresh" : "new"} account`, body: "Only gig content: no personal posts or reposts.", state: pending ? "done" : "current" },
    { title: "Add your code to its bio", body: "You'll find it on the gig page.", state: pending ? "done" : "upcoming" },
    { title: "Enter its username", body: "We check the bio automatically.", state: pending ? (changes ? "attention" : "done") : "upcoming" },
    { title: "Team approves it", body: "Then reels are tracked and paid again.", state: pending && !changes ? "current" : "upcoming" },
  ];
  const tone = blocked && !pending ? "border-[#f0d3cf]" : changes ? "border-[#ecdcb4]" : "border-[#e3e5e1]";
  const action = !pending ? (fresh ? "Link a fresh account" : "Link account") : changes ? "Update account" : "View status";

  return (
    <section aria-label={title} className={cx("@container overflow-hidden rounded-2xl border bg-white shadow-[0_1px_2px_rgba(26,32,28,0.04)]", tone)}>
      <div className="grid gap-4 p-4 @lg:p-5 @3xl:grid-cols-[minmax(0,1fr)_auto] @3xl:items-center @3xl:gap-6">
        <div className="flex min-w-0 gap-3.5">
          <span className={cx("relative flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ring-1 @lg:h-12 @lg:w-12", pending ? changes ? "bg-[#fdf9ef] text-[#9a5b00] ring-[#ecdcb4]" : "bg-[#f5f9fd] text-[#1f4a73] ring-[#d7e4f3]" : "bg-[#f1f3f0] text-[#1a201c] ring-[#e3e5e1]")}>
            <PlatformGlyph platform={platform} />
            {blocked && !pending ? (
              <span className="absolute -bottom-1 -right-1 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-[#b42318] text-white ring-2 ring-white" title={`@${item.handle} is blocked`}>
                <LockGlyph className="h-2.5 w-2.5" />
              </span>
            ) : null}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#2e7d4f]">{pending ? "Replacement account" : "Keep earning on this gig"}</p>
            <h3 className="mt-0.5 text-[15px] font-semibold leading-5 text-[#1a201c] [overflow-wrap:anywhere] @lg:text-[15.5px]">{title}</h3>
            <p className="mt-0.5 truncate text-[12.5px] font-medium text-[#3b443e]" title={item.gigTitle}>{item.gigTitle}</p>
            <p className="mt-1.5 max-w-[68ch] text-[12.5px] leading-5 text-[#616a64] [overflow-wrap:anywhere]">{summary}</p>
            <ul className="mt-2.5 flex flex-wrap gap-1.5" aria-label="Status">
              <li className="inline-flex items-center gap-1 rounded-full bg-[#eef6ec] px-2 py-0.5 text-[11px] font-semibold text-[#226b40]">
                <UiIcon.Check className="h-3 w-3" />Approval kept
              </li>
              <li className="inline-flex max-w-full items-center gap-1 rounded-full bg-[#f1f3f0] px-2 py-0.5 text-[11px] font-semibold text-[#4b544e]">
                <span className="truncate">@{item.handle} removed{removals > 1 ? ` ${removals}×` : ""}</span>
              </li>
              {blocked ? (
                <li className="inline-flex items-center gap-1 rounded-full bg-[#fdf0ef] px-2 py-0.5 text-[11px] font-semibold text-[#b42318]">
                  <LockGlyph />Can&apos;t be relinked
                </li>
              ) : null}
              {pending ? (
                <li className={cx("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold", changes ? "bg-[#fdf0d2] text-[#6b4a05]" : "bg-[#e0ecf8] text-[#1f4a73]")}>
                  {changes ? "Changes requested" : "In review"}
                </li>
              ) : null}
            </ul>
          </div>
        </div>
        <div className="flex flex-col gap-1.5 @3xl:items-end">
          <Button variant={!pending || changes ? "primary" : "secondary"} className="w-full @3xl:w-auto" onClick={onRelink}>
            {action}
            <UiIcon.ChevronRight className="h-4 w-4" />
          </Button>
          <p className="text-center text-[11.5px] text-[#8a928c] @3xl:text-right">
            {pending ? "Opens the gig page" : "About 5 minutes · no password needed"}
          </p>
        </div>
      </div>

      <ol aria-label="Steps" className="grid gap-0 border-t border-[#eef0ec] bg-[#fafbf9] px-4 py-3.5 @lg:px-5 @2xl:grid-cols-4 @2xl:gap-3">
        {steps.map((step, index) => (
          <li key={step.title} aria-current={step.state === "current" ? "step" : undefined} className="relative flex gap-3 pb-3.5 last:pb-0 @2xl:flex-col @2xl:gap-2 @2xl:pb-0">
            {/* Connector: down the side on narrow cards, across the top on wide ones. */}
            {index < steps.length - 1 ? (
              <span aria-hidden="true" className={cx("absolute left-[11px] top-7 bottom-0 w-px @2xl:left-8 @2xl:right-0 @2xl:top-3 @2xl:bottom-auto @2xl:h-px @2xl:w-auto", step.state === "done" ? "bg-[#9cc9a8]" : "bg-[#e3e5e1]")} />
            ) : null}
            <span className={cx(
              "relative z-[1] flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11px] font-bold",
              step.state === "done" ? "bg-[#2e7d4f] text-white"
                : step.state === "current" ? "bg-[#1f2b24] text-white ring-4 ring-[#1f2b24]/10"
                  : step.state === "attention" ? "bg-[#c58316] text-white ring-4 ring-[#c58316]/15"
                    : "bg-white text-[#8a928c] ring-1 ring-[#d9ddd8]",
            )}>
              {step.state === "done" ? <UiIcon.Check className="h-3 w-3" /> : step.state === "attention" ? "!" : index + 1}
            </span>
            <span className="min-w-0 @2xl:pr-2">
              <span className={cx("block text-[12.5px] font-semibold leading-5", step.state === "upcoming" ? "text-[#4b544e]" : "text-[#1a201c]")}>{step.title}</span>
              <span className="block text-[11.5px] leading-4 text-[#7a827c]">{step.state === "attention" ? "The team asked for a change." : step.body}</span>
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

const REASON_LABEL = Object.fromEntries(REMOVAL_REASON_OPTIONS.map((r) => [r.id, r.label])) as Record<string, string>;
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

type BannerGroup = { gigId: string; records: RemovedAccountItem[]; latest: RemovedAccountItem; relinkable: boolean; pending: RemovedAccountItem["pending"] };

/** A gig's removals in one place: the latest reason up front, earlier ones in a history the creator can open. */
function RemovalBanner({ group, onDismiss, onRelink }: { group: BannerGroup; onDismiss: () => void; onRelink: () => void }) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const { latest, records } = group;
  const handles = [...new Set(records.map((r) => r.handle.toLowerCase()))];
  const repeated = records.length > 1;
  const blocked = handleBlocked(records, latest.handle);
  const title = handles.length > 1
    ? `${handles.length} accounts were permanently removed${latest.gigTitle ? ` from ${latest.gigTitle}` : ""}`
    : `@${latest.handle} was permanently removed${latest.gigTitle ? ` from ${latest.gigTitle}` : ""}`;
  return (
    <section aria-label={title} className="overflow-hidden rounded-2xl border border-[#ecdcb4] bg-[#fdf9ef]">
      <div className="flex items-start gap-3 px-3.5 py-3.5 sm:px-5">
        <span className="mt-0.5 hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-[#9a5b00] ring-1 ring-[#ecdcb4] min-[420px]:flex">
          <UiIcon.Shield className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="min-w-0 text-[14px] font-semibold leading-5 text-[#1a201c] [overflow-wrap:anywhere]">{title}</p>
            {repeated ? <span className="shrink-0 rounded-full bg-[#fbe7c2] px-2 py-0.5 text-[11px] font-semibold text-[#7a4a0c]">Removed {records.length}×</span> : null}
            {blocked ? <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#fdf0ef] px-2 py-0.5 text-[11px] font-semibold text-[#b42318]"><LockGlyph />Blocked</span> : null}
          </div>
          <p className="mt-0.5 max-w-[78ch] text-[12.5px] leading-5 text-[#5f4407] [overflow-wrap:anywhere]">
            {removalHeadline(latest.reason, latest.handle, latest.gigTitle)}{" "}
            Its reels are no longer tracked. Your wallet, past payouts and earnings claims aren&apos;t affected.
          </p>
          <p className="mt-1.5 max-w-[78ch] text-[12px] leading-5 text-[#7a6a43] [overflow-wrap:anywhere]">
            {shortDate(latest.removedAt) ? `${repeated ? `Latest removal ${shortDate(latest.removedAt)}, the ${ordinal(records.length)} on this gig` : `Removed ${shortDate(latest.removedAt)}`}. ` : ""}
            {blocked ? `@${latest.handle} has been blocked by the Reelencer team and can't be linked again: link a fresh account, dedicated to this gig, to keep earning.` : repeated ? `Linking @${latest.handle} again isn't recommended: use a fresh account dedicated to this gig.` : `@${latest.handle} can be linked again once it meets the gig norms.`}
            {" "}Think it&apos;s a mistake? Contact Reelencer support within 7 days.
          </p>

          {repeated ? (
            <div className="mt-2">
              <button type="button" onClick={() => setHistoryOpen((open) => !open)} aria-expanded={historyOpen} className="inline-flex items-center gap-1 text-[12px] font-semibold text-[#6b4a05] underline-offset-2 hover:underline">
                Removal history ({records.length})
                <UiIcon.ChevronDown className={cx("h-3.5 w-3.5 transition", historyOpen && "rotate-180")} />
              </button>
              {historyOpen ? (
                <ol className="mt-2 space-y-1.5 border-l-2 border-[#ecdcb4] pl-3">
                  {records.map((record, index) => (
                    <li key={record.removalId} className="text-[12px] leading-5 text-[#5f4407] [overflow-wrap:anywhere]">
                      <span className="font-semibold text-[#1a201c]">{shortDate(record.removedAt) || "Earlier"}</span>
                      {" · "}@{record.handle} · {REASON_LABEL[record.reason] ?? "Policy issue"}
                      {index === 0 ? <span className="ml-1.5 rounded-full bg-white px-1.5 py-px text-[10.5px] font-semibold text-[#9a5b00] ring-1 ring-[#ecdcb4]">Latest</span> : null}
                    </li>
                  ))}
                </ol>
              ) : null}
            </div>
          ) : null}

          {group.relinkable && !group.pending ? (
            <div className="mt-3 grid grid-cols-[1fr_auto] gap-2 min-[420px]:flex min-[420px]:flex-wrap">
              <Button size="sm" variant="primary" onClick={onRelink}>{blocked || repeated ? "Link a fresh account" : "Link a new account"}</Button>
              <Button size="sm" onClick={onDismiss}>Got it</Button>
            </div>
          ) : null}
        </div>
        <button type="button" onClick={onDismiss} aria-label="Dismiss" className="-mr-1 -mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[#7a6a43] transition hover:bg-[#f6ecd2] hover:text-[#1a201c]">
          <UiIcon.Close className="h-4 w-4" />
        </button>
      </div>
    </section>
  );
}

export default function RemovedAccountNotices({ items, userId, onRelink }: { items: RemovedAccountItem[]; userId: string | null; onRelink: (gigId: string) => void }) {
  const { seen, markSeen } = useSeenRemovals(userId);
  if (!items.length) return null;
  // Newest first; the banner only for removals not dismissed yet (and never before storage was read).
  const sorted = [...items].sort((a, b) => Date.parse(b.removedAt) - Date.parse(a.removedAt));
  // One banner per gig: its removals, newest first. Hidden once every removal in it was dismissed.
  const groups = [...new Set(sorted.map((item) => item.gigId))].map((gigId) => {
    const records = sorted.filter((item) => item.gigId === gigId);
    return { gigId, records, latest: records[0], relinkable: records.some((r) => r.relinkable), pending: records.find((r) => r.pending)?.pending ?? null };
  });
  const banners = seen ? groups.filter((group) => group.records.some((r) => !seen.has(r.removalId))) : [];
  // One relink card per gig that still needs an account.
  const relinkCards = sorted.filter((item, index) => item.relinkable && sorted.findIndex((other) => other.relinkable && other.gigId === item.gigId) === index);
  const dismiss = (group: (typeof groups)[number]) => markSeen(group.records.map((r) => r.removalId));

  return (
    <div className="space-y-3">
      {banners.map((group) => <RemovalBanner key={group.gigId} group={group} onDismiss={() => dismiss(group)} onRelink={() => { dismiss(group); onRelink(group.gigId); }} />)}

      {relinkCards.map((item) => {
        const history = items.filter((other) => other.gigId === item.gigId);
        return (
          <RelinkCard key={`relink-${item.gigId}`} item={item} blocked={handleBlocked(history, item.handle)}
            removals={history.filter((other) => other.handle.toLowerCase() === item.handle.toLowerCase()).length} onRelink={() => onRelink(item.gigId)} />
        );
      })}
    </div>
  );
}
