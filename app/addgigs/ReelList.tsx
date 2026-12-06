"use client";

import { useMemo, useState } from "react";
import { reelTracking, trackingStartLabel, type ReelTracking } from "@/lib/reelTracking";
import { formatCompact, isValidViewPayoutRate, parsePayoutAmount, type LinkedSocialAccount, type SocialPost } from "@/lib/socialAnalytics";
import { payoutBasisPreview, postPayoutTerms } from "@/lib/payoutPlans";
import ReelCpmEditor, { CpmChip, type CpmInput, type CpmWalletResult } from "./ReelCpmEditor";
import type { PayoutBasisWalletResult } from "./ReelPayBasis";
import { CPM_REASONS, type CpmReason } from "@/lib/cpmAdjustments";
import { BulkBar, ConfirmDialog, ICONS, Icon, SelectAllCheckbox, Spinner, StatusChip, btnBase, btnGhost, btnIcon, btnPrimary, bulkBtn, fieldClass, formatDate, formatRelative, runPool, usePersistedState, type BulkProgress } from "./adminUi";

// Admin: an account's reels with the tracking window made visible. Reels count from the day the account was linked
// (lib/reelTracking.ts); earlier ones sit in their own "Before linking" view and can't be approved. Removed reels
// are hidden from creators and every count; they wait in the "Removed" view, where they can be restored.

type StatusView = "tracked" | "submitted" | "approved" | "rejected" | "undated" | "before_link" | "twice" | "removed";

/** Another gig the same profile is linked to: where a reel can be counted instead. */
export type ReelMoveTarget = { id: string; label: string; status: string };
/** Where a reel's counted record lives, for copies that aren't counted. */
export type CountedReelHome = { accountId: string; label: string };

/** Counted twice: a copy saved before one-count-per-reel that already earned, while the reel counts on another gig too. */
const countedTwice = (post: SocialPost) => !!post.duplicateOf && post.status === "approved" && !post.removedAt;
/** A reel can move to another gig until it earns: waiting for review, or rejected (often "not for this gig"). */
const movable = (post: SocialPost) => !post.removedAt && !post.duplicateOf && post.status !== "approved"
  && !post.walletCredit?.creditedINR && !post.walletCredit?.pendingClaimINR && !post.walletCredit?.consumedViews;
type SourceView = "all" | "sync" | "creator" | "team";
type PeriodView = "all" | "7" | "30";
type SortKey = "review" | "newest" | "oldest" | "views" | "likes" | "updated";

const PAGE = 15;
const DAY = 86_400_000;

const sourceOf = (post: SocialPost): Exclude<SourceView, "all"> => (post.submittedByWorker ? "creator" : post.source === "api" || post.source === "profile" ? "sync" : "team");
const time = (value?: string) => Date.parse(value ?? "") || 0;

type Row = { post: SocialPost; tracking: ReelTracking; removed: boolean };
type Failure = { error: string };
type Notice = { text: string; tone: "ok" | "warn"; undo?: SocialPost[] };
type RemovalMode = "notify" | "silent";

const MODES: Array<{ id: RemovalMode; label: string; icon: string; body: string }> = [
  { id: "notify", label: "Tell the creator", icon: ICONS.mail, body: "They get an email with your reason. Resubmitting the link says it was removed." },
  { id: "silent", label: "Silent", icon: ICONS.eyeOff, body: "No email or live update. Resubmitting the link looks like an ordinary duplicate." },
];

const REASONS = ["Duplicate", "Not for this gig", "Wrong account", "Reposted content", "Breaks the brief"];
const btnRemove = `${btnBase} h-8 border border-[#f0c6c1] bg-[#fff] px-2.5 text-[12px] text-[#b42318] hover:bg-[#fdf0ef]`;
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

export default function ReelList({
  account,
  now,
  busyId,
  onReview,
  onEdit,
  onRemove,
  onRestore,
  onResumeViews,
  onSetCpm,
  onSetPayoutBasis,
  moveTargets = [],
  onMove,
  locateCounted,
  onOpenAccount,
}: {
  account: LinkedSocialAccount;
  now: number;
  busyId: string | null;
  onReview: (post: SocialPost, status: "approved" | "rejected", note?: string) => Promise<{ ok: true } | Failure>;
  onEdit: (post: SocialPost) => void;
  /** Resolves with how many pending view claims cite the reel, or why removing failed. */
  onRemove: (post: SocialPost, reason: string, silent: boolean) => Promise<{ pendingClaims: number; emailed: boolean } | Failure>;
  onRestore: (post: SocialPost) => Promise<{ ok: true } | Failure>;
  /** Unpins a team-entered view count and switches back to Instagram's public count. */
  onResumeViews: (post: SocialPost) => Promise<{ ok: true } | Failure>;
  /** Lowers a reel's CPM (rate per 1K views), or restores the standard rate with `rateINR: null`. */
  onSetCpm?: (post: SocialPost, input: CpmInput) => Promise<{ ok: true; wallet?: CpmWalletResult } | Failure>;
  /** Moves a reel off the creator's base-pay plan onto plain CPM from its first view (`cpm`), or back (`plan`). */
  onSetPayoutBasis?: (post: SocialPost, basis: "cpm" | "plan", reason?: string) => Promise<{ ok: true; wallet?: PayoutBasisWalletResult } | Failure>;
  /** The other gigs this profile is linked to. */
  moveTargets?: ReelMoveTarget[];
  /** Counts the reel for another of those gigs instead; it returns to review there. */
  onMove?: (post: SocialPost, accountId: string) => Promise<{ ok: true } | Failure>;
  /** Finds the account where a copy's counted record lives. */
  locateCounted?: (postId: string) => CountedReelHome | undefined;
  onOpenAccount?: (accountId: string) => void;
}) {
  const [status, setStatus] = useState<StatusView>("tracked");
  const [source, setSource] = useState<SourceView>("all");
  const [period, setPeriod] = useState<PeriodView>("all");
  const [sort, setSort] = useState<SortKey>("review");
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [rejecting, setRejecting] = useState<{ id: string; note: string } | null>(null);
  const [bulk, setBulk] = useState<{ confirm: boolean; done: number; total: number; running: boolean } | null>(null);
  const [removing, setRemoving] = useState<{ posts: SocialPost[]; reason: string; busy: boolean; done: number; error: string | null } | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [progress, setProgress] = useState<BulkProgress>(null);
  // Reviews show at once and roll back if saving fails; the failure is shown on the reel with a retry.
  const [optimistic, setOptimistic] = useState<Record<string, "approved" | "rejected">>({});
  const [working, setWorking] = useState<Set<string>>(() => new Set());
  const [rowErrors, setRowErrors] = useState<Record<string, { message: string; retry: () => void }>>({});
  // Remembered per admin, so a team that always removes quietly isn't asked to switch every time.
  const [mode, setMode] = usePersistedState<RemovalMode>("reelencer.reelRemovalMode", "notify", ["notify", "silent"]);

  const [cpmOpen, setCpmOpen] = useState<string | null>(null);
  const [basisBulk, setBasisBulk] = useState<{ basis: "cpm" | "plan"; posts: SocialPost[]; reason: string; busy: boolean; error: string | null } | null>(null);
  // Per-1K-views gigs only: each reel's CPM, after any adjustment the team made.
  const gigRate = String(account.payoutType ?? "").trim().toLowerCase() === "per 1k views" && isValidViewPayoutRate(account.payout) ? parsePayoutAmount(account.payout)?.amount : undefined;
  const termsOf = (post: SocialPost) => (gigRate ? postPayoutTerms(post, account.payoutPlan, gigRate) : undefined);

  const since = trackingStartLabel(account.linkedAt);
  const rows: Row[] = useMemo(() => account.posts.map((post) => ({ post, tracking: reelTracking(post.postedAt, account.linkedAt), removed: !!post.removedAt })), [account.posts, account.linkedAt]);

  const adjustedCount = gigRate ? rows.filter((row) => !row.removed && row.post.status !== "rejected" && row.post.cpmAdjustment).length : 0;

  const counts = useMemo(() => {
    const kept = rows.filter((row) => !row.removed);
    const inWindow = kept.filter((row) => row.tracking !== "before_link");
    return {
      tracked: inWindow.length,
      submitted: inWindow.filter((row) => row.post.status === "submitted").length,
      approved: inWindow.filter((row) => row.post.status === "approved").length,
      rejected: inWindow.filter((row) => row.post.status === "rejected").length,
      undated: inWindow.filter((row) => row.tracking === "undated").length,
      before_link: kept.length - inWindow.length,
      twice: kept.filter((row) => countedTwice(row.post)).length,
      removed: rows.length - kept.length,
    } satisfies Record<StatusView, number>;
  }, [rows]);

  const visible = useMemo(() => {
    const text = query.trim().toLowerCase();
    const cutoff = period === "all" ? 0 : now - Number(period) * DAY;
    const filtered = rows.filter(({ post, tracking, removed }) => {
      if (status === "removed" ? !removed : removed) return false;
      if (status !== "removed" && (status === "before_link" ? tracking !== "before_link" : tracking === "before_link")) return false;
      if (status === "undated" && tracking !== "undated") return false;
      if (status === "twice" && !countedTwice(post)) return false;
      if ((status === "submitted" || status === "approved" || status === "rejected") && post.status !== status) return false;
      if (source !== "all" && sourceOf(post) !== source) return false;
      if (cutoff && time(post.postedAt ?? post.createdAt) < cutoff) return false;
      return !text || `${post.caption ?? ""} ${post.url}`.toLowerCase().includes(text);
    });
    const by: Record<SortKey, (a: Row, b: Row) => number> = {
      review: (a, b) => Number(b.post.status === "submitted") - Number(a.post.status === "submitted") || time(b.post.postedAt) - time(a.post.postedAt),
      newest: (a, b) => time(b.post.postedAt) - time(a.post.postedAt),
      oldest: (a, b) => time(a.post.postedAt) - time(b.post.postedAt),
      views: (a, b) => (b.post.views ?? -1) - (a.post.views ?? -1),
      likes: (a, b) => (b.post.likes ?? -1) - (a.post.likes ?? -1),
      updated: (a, b) => time(b.post.updatedAt) - time(a.post.updatedAt),
    };
    return filtered.sort(by[sort]);
  }, [rows, status, source, period, sort, query, now]);

  const totals = useMemo(() => {
    const sum = (key: "views" | "likes") => visible.reduce((total, row) => total + (row.post[key] ?? 0), 0);
    const approvedViews = visible.filter((row) => row.post.status === "approved" && row.tracking !== "before_link" && !row.removed).reduce((total, row) => total + (row.post.views ?? 0), 0);
    return { views: sum("views"), likes: sum("likes"), approvedViews };
  }, [visible]);

  const reviewable = visible.filter((row) => row.post.status === "submitted" && row.tracking !== "before_link" && !row.removed).map((row) => row.post);
  const filtersOn = source !== "all" || period !== "all" || !!query.trim();

  const exportCsv = () => {
    const escape = (value: unknown) => {
      const text = value === undefined || value === null ? "" : String(value);
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    };
    const header = ["posted_at", "status", "tracking", "source", "views", "likes", "comments", "cpm_inr", "standard_cpm_inr", "caption", "url", "updated_at"];
    const lines = visible.map(({ post, tracking, removed }) => {
      const terms = termsOf(post);
      return [post.postedAt ?? "", removed ? "removed" : post.status, tracking, sourceOf(post), post.views ?? "", post.likes ?? "", post.comments ?? "", terms?.rateINR ?? "", terms ? terms.standardRateINR ?? terms.rateINR : "", post.caption ?? "", post.url, post.updatedAt].map(escape).join(",");
    });
    const href = URL.createObjectURL(new Blob([[header.join(","), ...lines].join("\n")], { type: "text/csv" }));
    Object.assign(document.createElement("a"), { href, download: `${account.handle}-reels.csv` }).click();
    URL.revokeObjectURL(href);
  };

  const review = async (post: SocialPost, status: "approved" | "rejected", note?: string) => {
    const without = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => id !== post.id)) as Record<string, T>;
    setOptimistic((current) => ({ ...current, [post.id]: status }));
    setWorking((current) => new Set(current).add(post.id));
    setRowErrors(without);
    const result = await onReview(post, status, note);
    setOptimistic(without);
    setWorking((current) => {
      const next = new Set(current);
      next.delete(post.id);
      return next;
    });
    if ("error" in result) {
      setRowErrors((current) => ({ ...current, [post.id]: { message: `Couldn't ${status === "approved" ? "approve" : "reject"}: ${result.error}`, retry: () => void review(post, status, note) } }));
      return false;
    }
    return true;
  };

  const resumeViews = async (post: SocialPost) => {
    const without = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => id !== post.id)) as Record<string, T>;
    setWorking((current) => new Set(current).add(post.id));
    setRowErrors(without);
    const result = await onResumeViews(post);
    setWorking((current) => {
      const next = new Set(current);
      next.delete(post.id);
      return next;
    });
    if ("error" in result) setRowErrors((current) => ({ ...current, [post.id]: { message: `Couldn't resume live views: ${result.error}`, retry: () => void resumeViews(post) } }));
  };

  const liveTargets = moveTargets.filter((target) => target.status !== "unlinked");
  const move = async (post: SocialPost, target: ReelMoveTarget) => {
    const without = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => id !== post.id)) as Record<string, T>;
    if (!onMove) return;
    setWorking((current) => new Set(current).add(post.id));
    setRowErrors(without);
    const result = await onMove(post, target.id);
    setWorking((current) => {
      const next = new Set(current);
      next.delete(post.id);
      return next;
    });
    if ("error" in result) {
      setRowErrors((current) => ({ ...current, [post.id]: { message: `Couldn't move: ${result.error}`, retry: () => void move(post, target) } }));
      return;
    }
    setNotice({ text: `Reel now counts for ${target.label} and waits for review there. It no longer counts here.`, tone: "ok" });
  };

  const approveMany = async (targets: SocialPost[], report: (done: number) => void) => {
    const results = await runPool(targets, 3, (post) => review(post, "approved"), report);
    const failed = results.filter((ok) => !ok).length;
    setNotice(
      failed
        ? { text: `${plural(targets.length - failed, "reel")} approved. ${plural(failed, "reel")} couldn't be approved; ${failed === 1 ? "its" : "each"} reason is shown on the reel, with Retry.`, tone: "warn" }
        : { text: `${plural(targets.length, "reel")} approved. ${targets.length === 1 ? "Its" : "Their"} views now count towards the creator's pay.`, tone: "ok" },
    );
    return results;
  };

  const approveAll = async () => {
    const targets = reviewable;
    setBulk({ confirm: false, done: 0, total: targets.length, running: true });
    await approveMany(targets, (done) => setBulk((current) => (current ? { ...current, done } : current)));
    setBulk(null);
  };

  const tabs: Array<{ id: StatusView; label: string; hideEmpty?: boolean }> = [
    { id: "tracked", label: "All tracked" },
    { id: "submitted", label: "To review" },
    { id: "approved", label: "Approved" },
    { id: "rejected", label: "Rejected" },
    { id: "undated", label: "No date", hideEmpty: true },
    { id: "before_link", label: "Before linking", hideEmpty: true },
    { id: "twice", label: "Counted twice", hideEmpty: true },
    { id: "removed", label: "Removed" },
  ];

  const pageRows = visible.slice(0, shown);
  const selectedPosts = visible.filter((row) => selected.has(row.post.id)).map((row) => row.post);
  const selectedApprovable = visible.filter((row) => selected.has(row.post.id) && row.post.status === "submitted" && row.tracking !== "before_link" && !row.removed).map((row) => row.post);
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const allOnPage = pageRows.length > 0 && pageRows.every((row) => selected.has(row.post.id));
  const changeView = (apply: () => void) => {
    apply();
    setShown(PAGE);
    setSelected(new Set());
  };

  const startRemove = (posts: SocialPost[]) => setRemoving({ posts, reason: "", busy: false, done: 0, error: null });

  const confirmRemove = async () => {
    if (!removing) return;
    const { posts, reason } = removing;
    setRemoving({ ...removing, busy: true, done: 0, error: null });
    const silent = mode === "silent";
    const results = await runPool(posts, 3, (post) => onRemove(post, reason, silent), (done) => setRemoving((current) => (current ? { ...current, done } : current)));
    const failed = results.filter((result): result is Failure => "error" in result);
    const removed = posts.filter((_, index) => !("error" in results[index]));
    const pending = results.reduce((total, result) => total + ("pendingClaims" in result ? result.pendingClaims : 0), 0);
    const emailed = results.filter((result) => "emailed" in result && result.emailed).length;
    if (!removed.length) return setRemoving((current) => (current ? { ...current, busy: false, error: failed[0]?.error ?? "The reel couldn't be removed." } : current));
    setRemoving(null);
    setSelected(new Set());
    const what = removed.length === 1 ? "Reel removed" : `${removed.length} reels removed`;
    const parts = silent
      ? [`${what} silently. @${account.handle} gets no email or live update, and resubmitting the link looks like an ordinary duplicate.`]
      : [`${what}. Hidden from @${account.handle}'s Linked page and no longer counted anywhere.`, emailed === removed.length ? "The creator was emailed." : emailed ? `${emailed} of ${removed.length} emails to the creator were sent.` : "The email to the creator couldn't be sent."];
    if (pending) parts.push(`${plural(pending, "pending view claim")} cited ${removed.length === 1 ? "it" : "them"} and can no longer be approved as is: reject or review ${pending === 1 ? "that claim" : "those claims"}${silent ? ", keeping the note general so the reel isn't mentioned" : ""}.`);
    if (failed.length) parts.push(`${plural(failed.length, "reel")} couldn't be removed: ${failed[0].error}`);
    setNotice({ text: parts.join(" "), tone: pending || failed.length || (!silent && emailed < removed.length) ? "warn" : "ok", undo: removed });
  };

  const restore = async (posts: SocialPost[]) => {
    setNotice(null);
    setProgress({ label: posts.length === 1 ? "Restoring reel" : "Restoring reels", done: 0, total: posts.length });
    const results = await runPool(posts, 3, (post) => onRestore(post), (done) => setProgress((current) => (current ? { ...current, done } : current)));
    setProgress(null);
    setSelected(new Set());
    const failed = results.filter((result): result is Failure => "error" in result);
    const restored = posts.length - failed.length;
    setNotice({
      text: [restored ? `${restored === 1 ? "Reel" : `${restored} reels`} restored to To review, so ${restored === 1 ? "it's" : "they're"} checked again before counting.` : "", failed.length ? `${plural(failed.length, "reel")} couldn't be restored: ${failed[0].error}` : ""].filter(Boolean).join(" "),
      tone: failed.length ? "warn" : "ok",
    });
  };

  const rupee = (amount: number) => `₹${Math.abs(amount).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const basisWalletText = (change: number, lost: number, cleared: number) =>
    (change ? ` Wallet ${change > 0 ? "credited" : "reduced by"} ${rupee(change)}.` : " The wallet didn't change.")
    + (lost > 0 ? ` ${rupee(lost)} was already withdrawn and couldn't be taken back.` : "")
    + (cleared ? ` ${plural(cleared, "lowered CPM")} no longer below the new rate ${cleared === 1 ? "was" : "were"} cleared.` : "");

  /** Moves one reel between the creator's base-pay plan and plain CPM, reporting what it did to the wallet. */
  const switchBasis = async (post: SocialPost, basis: "cpm" | "plan", reason?: string, quiet = false): Promise<{ ok: true; wallet?: PayoutBasisWalletResult } | Failure> => {
    if (!onSetPayoutBasis) return { error: "Switching pay basis isn't available here." };
    setWorking((current) => new Set(current).add(post.id));
    const result = await onSetPayoutBasis(post, basis, reason);
    setWorking((current) => { const next = new Set(current); next.delete(post.id); return next; });
    if (!quiet && !("error" in result)) {
      const wallet = result.wallet;
      setNotice({
        text: (basis === "cpm" ? "Reel switched to plain CPM from its first view; the plan's base no longer applies." : "Reel back on the creator's base-pay plan, base included.")
          + basisWalletText(wallet?.walletChangeINR ?? 0, wallet?.unrecoveredINR ?? 0, wallet?.clearedCpmINR ? 1 : 0),
        tone: wallet && wallet.unrecoveredINR > 0 ? "warn" : "ok",
      });
    }
    return result;
  };

  // Selected reels the bulk bar can switch: plan reels to CPM, switched reels back to their plan.
  const basisEligible = (post: SocialPost, removedRow: boolean, tracking: ReelTracking) => !!onSetPayoutBasis && !!gigRate && !removedRow && tracking !== "before_link" && post.status !== "rejected";
  const selectedToCpm = visible.filter((row) => selected.has(row.post.id) && basisEligible(row.post, row.removed, row.tracking) && !row.post.payoutBasis && termsOf(row.post)?.mode !== "cpm").map((row) => row.post);
  const selectedToPlan = visible.filter((row) => selected.has(row.post.id) && basisEligible(row.post, row.removed, row.tracking) && row.post.payoutBasis).map((row) => row.post);
  const basisEstimate = (posts: SocialPost[]) => posts.reduce((total, post) => {
    const terms = termsOf(post);
    const preview = terms && gigRate ? payoutBasisPreview(post, terms, gigRate) : undefined;
    return { change: total.change + (preview?.walletChangeINR ?? 0), now: total.now + (preview?.nowINR ?? 0), after: total.after + (preview?.afterINR ?? 0) };
  }, { change: 0, now: 0, after: 0 });

  const confirmBasisBulk = async () => {
    if (!basisBulk) return;
    const { basis, posts, reason } = basisBulk;
    setBasisBulk({ ...basisBulk, busy: true, error: null });
    setProgress({ label: basis === "cpm" ? "Switching reels to CPM" : "Restoring base-pay plan", done: 0, total: posts.length });
    const results = await runPool(posts, 2, (post) => switchBasis(post, basis, reason.trim() || undefined, true), (done) => setProgress((current) => (current ? { ...current, done } : current)));
    setProgress(null);
    const failed = results.filter((result): result is Failure => "error" in result);
    const ok = results.filter((result): result is { ok: true; wallet?: PayoutBasisWalletResult } => !("error" in result));
    if (!ok.length) return setBasisBulk((current) => (current ? { ...current, busy: false, error: failed[0]?.error ?? "The reels couldn't be switched." } : current));
    setBasisBulk(null);
    setSelected(new Set(posts.filter((_, index) => "error" in results[index]).map((post) => post.id)));
    const change = Math.round(ok.reduce((total, result) => total + (result.wallet?.walletChangeINR ?? 0), 0) * 100) / 100;
    const lost = Math.round(ok.reduce((total, result) => total + (result.wallet?.unrecoveredINR ?? 0), 0) * 100) / 100;
    const cleared = ok.filter((result) => result.wallet?.clearedCpmINR).length;
    setNotice({
      text: (basis === "cpm" ? `${plural(ok.length, "reel")} switched to plain CPM from the first view.` : `${plural(ok.length, "reel")} back on the base-pay plan.`)
        + basisWalletText(change, lost, cleared)
        + (failed.length ? ` ${plural(failed.length, "reel")} couldn't be switched (still selected): ${failed[0].error}` : ""),
      tone: failed.length || lost > 0 ? "warn" : "ok",
    });
  };

  const approveSelected = async () => {
    const targets = selectedApprovable;
    setProgress({ label: "Approving reels", done: 0, total: targets.length });
    const results = await approveMany(targets, (done) => setProgress((current) => (current ? { ...current, done } : current)));
    setProgress(null);
    // Reels that failed stay selected, ready to retry.
    setSelected(new Set(targets.filter((_, index) => !results[index]).map((post) => post.id)));
  };

  // What removing takes away, so the dialog can say it before it happens.
  const impact = useMemo(() => {
    if (!removing) return null;
    const counted = removing.posts.filter((post) => reelTracking(post.postedAt, account.linkedAt) !== "before_link");
    return {
      approved: counted.filter((post) => post.status === "approved").length,
      approvedViews: counted.filter((post) => post.status === "approved").reduce((total, post) => total + (post.views ?? 0), 0),
      waiting: counted.filter((post) => post.status === "submitted").length,
      views: removing.posts.reduce((total, post) => total + (post.views ?? 0), 0),
    };
  }, [removing, account.linkedAt]);

  if (!account.posts.length) return null;

  return (
    <div className="mt-2 space-y-2.5">
      {since ? (
        <div className="flex items-start gap-2.5 rounded-[12px] border border-[#d8e8dc] bg-[#f3f9f4] px-3 py-2.5 text-[12.5px] leading-5 text-[#2c4a37]">
          <Icon d={ICONS.clock} className="mt-0.5 h-4 w-4 shrink-0 text-[#2e7d4f]" />
          <span className="min-w-0">
            Tracking reels posted from <strong className="font-semibold">{since}</strong>, the day @{account.handle} was linked.
            {counts.before_link ? ` ${counts.before_link} earlier ${counts.before_link === 1 ? "reel isn't" : "reels aren't"} tracked or paid.` : " Earlier reels aren't tracked or paid."}
          </span>
        </div>
      ) : null}

      {notice ? (
        <div
          role="status"
          className={`flex flex-wrap items-start gap-x-3 gap-y-1.5 rounded-[12px] border px-3 py-2.5 text-[12.5px] leading-5 ${notice.tone === "warn" ? "border-[#f3dcae] bg-[#fffaf0] text-[#6b4a00]" : "border-[#d8e8dc] bg-[#f3f9f4] text-[#2c4a37]"}`}
        >
          <Icon d={notice.tone === "warn" ? ICONS.alert : ICONS.check} className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1 basis-52">{notice.text}</span>
          <span className="ml-auto flex shrink-0 gap-3">
            {notice.undo?.length ? (
              <button type="button" className="inline-flex items-center gap-1 font-semibold text-[#2b5d4a] hover:underline" disabled={!!progress} onClick={() => void restore(notice.undo ?? [])}>
                <Icon d={ICONS.undo} className="h-3.5 w-3.5" />
                Undo
              </button>
            ) : null}
            <button type="button" className="font-semibold text-[#6b746e] hover:text-[#1a201c]" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </span>
        </div>
      ) : null}

      {/* Status tabs */}
      <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5 [scrollbar-width:none]" role="tablist" aria-label="Filter reels by status">
        {tabs
          .filter((tab) => !tab.hideEmpty || counts[tab.id] > 0 || status === tab.id)
          .map((tab) => {
            const active = status === tab.id;
            const warn = (tab.id === "submitted" && counts.submitted > 0) || (tab.id === "twice" && counts.twice > 0);
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={(event) => {
                  changeView(() => setStatus(tab.id));
                  event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
                }}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[999px] px-3 text-[12px] font-semibold transition ${
                  active ? "bg-[#1f2b24] text-[#fff]" : "bg-[#f3f4f2] text-[#4b544e] hover:bg-[#e9ebe8]"
                }`}
              >
                {tab.label}
                {tab.id === "removed" ? <Icon d={ICONS.trash} className="h-3.5 w-3.5" /> : null}
                <span className={`rounded-[999px] px-1.5 text-[10.5px] tabular-nums ${active ? "bg-[#fff]/20" : warn ? "bg-[#fdecc8] text-[#9a5b00]" : tab.id === "removed" && counts.removed ? "bg-[#fdf0ef] text-[#b42318]" : "bg-[#fff] text-[#6b746e]"}`}>{counts[tab.id]}</span>
              </button>
            );
          })}
      </div>

      {/* Search, filters and sort */}
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto_auto_auto]">
        <label className="relative block min-w-0">
          <span className="sr-only">Search reels</span>
          <Icon d={ICONS.search} className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8a928c]" />
          <input value={query} onChange={(e) => changeView(() => setQuery(e.target.value))} placeholder="Search caption or link" className={`${fieldClass} h-9 w-full pl-8`} />
        </label>
        <div className="grid grid-cols-2 gap-2 sm:contents">
          <select aria-label="Source" value={source} onChange={(e) => changeView(() => setSource(e.target.value as SourceView))} className={`${fieldClass} h-9 min-w-0 text-[12.5px]`}>
            <option value="all">Any source</option>
            <option value="sync">Found by sync</option>
            <option value="creator">Sent by creator</option>
            <option value="team">Added by team</option>
          </select>
          <select aria-label="Posted" value={period} onChange={(e) => changeView(() => setPeriod(e.target.value as PeriodView))} className={`${fieldClass} h-9 min-w-0 text-[12.5px]`}>
            <option value="all">Any date</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
          </select>
          <select aria-label="Sort reels" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} className={`${fieldClass} col-span-2 h-9 min-w-0 text-[12.5px] sm:col-span-1`}>
            <option value="review">To review first</option>
            <option value="newest">Newest posted</option>
            <option value="oldest">Oldest posted</option>
            <option value="views">Most views</option>
            <option value="likes">Most likes</option>
            <option value="updated">Recently updated</option>
          </select>
        </div>
      </div>

      {/* Totals for what's shown, and bulk actions */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-[12px] text-[#6b746e]">
        <span className="flex flex-wrap items-center gap-x-1 tabular-nums">
          {pageRows.length ? (
            <SelectAllCheckbox
              checked={allOnPage}
              indeterminate={pageRows.some((row) => selected.has(row.post.id))}
              label="Select all reels shown"
              onChange={() => setSelected(allOnPage ? new Set() : new Set(pageRows.map((row) => row.post.id)))}
            />
          ) : null}
          <span className="ml-1">{visible.length} {visible.length === 1 ? "reel" : "reels"}</span> · ▶ {formatCompact(totals.views)} · ♥ {formatCompact(totals.likes)}
          {status !== "before_link" && totals.approvedViews ? <span className="text-[#1f5131]"> · {formatCompact(totals.approvedViews)} approved views</span> : null}
          {adjustedCount ? <span className="text-[#9a3f0b]"> · {adjustedCount} at a lowered CPM</span> : null}
          {filtersOn ? (
            <button type="button" className="ml-2 font-semibold text-[#2b5d4a] hover:underline" onClick={() => changeView(() => { setSource("all"); setPeriod("all"); setQuery(""); })}>
              Clear filters
            </button>
          ) : null}
        </span>
        <span className="flex gap-1.5">
          {reviewable.length > 1 ? (
            <button type="button" className={`${btnGhost} h-8 px-2.5 text-[12px]`} disabled={!!bulk} onClick={() => setBulk({ confirm: true, done: 0, total: reviewable.length, running: false })}>
              {bulk?.running ? <Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /> : <Icon d={ICONS.check} className="h-3.5 w-3.5" />}
              {bulk?.running ? `Approving ${bulk.done}/${bulk.total}` : `Approve ${reviewable.length} shown`}
            </button>
          ) : null}
          {visible.length ? (
            <button type="button" className={`${btnGhost} h-8 px-2.5 text-[12px]`} onClick={exportCsv}>
              <Icon d={ICONS.download} className="h-3.5 w-3.5" />
              CSV
            </button>
          ) : null}
        </span>
      </div>

      {visible.length ? (
        <ul className="divide-y divide-[#eef0ec] overflow-hidden rounded-[12px] border border-[#e3e5e1]">
          {pageRows.map(({ post, tracking, removed }) => {
            const before = tracking === "before_link" || removed;
            const busy = busyId === post.id || working.has(post.id);
            const shownStatus = (optimistic[post.id] as SocialPost["status"] | undefined) ?? post.status;
            const rowError = rowErrors[post.id];
            const picked = selected.has(post.id);
            return (
              <li key={post.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5 pl-3 pr-3.5 ${picked ? "bg-[#eef6f0]" : before ? "bg-[#f7f8f6]" : shownStatus === "submitted" ? "bg-[#fffaf0]" : ""}`}>
                <input type="checkbox" checked={picked} onChange={() => toggle(post.id)} aria-label={`Select ${post.caption || post.url}`} className="h-4 w-4 shrink-0 cursor-pointer self-start rounded sm:mt-0.5 sm:self-center" />
                <div className={`min-w-0 flex-1 basis-56 ${before ? "opacity-70" : ""}`}>
                  <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                    <a href={post.url} target="_blank" rel="noreferrer" className="min-w-0 max-w-full truncate text-[13px] font-semibold text-[#1a201c] underline-offset-2 hover:underline">
                      {post.caption || post.url}
                    </a>
                    {sourceOf(post) === "sync" ? <StatusChip label="Auto" tone="info" /> : sourceOf(post) === "creator" ? <StatusChip label="Creator" tone="neutral" /> : null}
                    {removed ? <StatusChip label="Removed" tone="danger" /> : before ? <StatusChip label="Before linking" tone="neutral" /> : shownStatus !== "approved" ? <StatusChip label={shownStatus === "submitted" ? "To review" : "Rejected"} tone={shownStatus === "submitted" ? "warning" : "danger"} /> : <StatusChip label="Approved" tone="success" />}
                    {working.has(post.id) ? (
                      <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[#6b746e]" role="status">
                        <Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" />
                        Saving
                      </span>
                    ) : null}
                    {tracking === "undated" ? <StatusChip label="No date" tone="warning" /> : null}
                    {post.duplicateOf && !removed ? <StatusChip label={countedTwice(post) ? "Counted twice" : "Not counted"} tone={countedTwice(post) ? "danger" : "neutral"} /> : null}
                  </div>
                  <div className="text-[11.5px] text-[#8a928c]">
                    {post.postedAt ? `Posted ${formatDate(post.postedAt)}` : "Posting date unknown"}
                    {post.submittedByWorker ? ` · sent by creator ${formatRelative(post.createdAt)}` : sourceOf(post) === "sync" ? " · found by sync" : " · added by team"}
                    {post.views !== undefined && post.viewsCapturedAt ? (
                      <span title={new Date(post.viewsCapturedAt).toLocaleString("en-IN")}>
                        {" · "}
                        <span className={post.viewsSource === "manual" ? "font-semibold text-[#6b746e]" : undefined}>
                          views {post.viewsSource === "manual" ? "set by team" : post.viewsSource === "screenshot" ? "read from screenshot" : "checked"} {formatRelative(post.viewsCapturedAt).toLowerCase()}
                        </span>
                      </span>
                    ) : (
                      ` · updated ${formatRelative(post.updatedAt)}`
                    )}
                  </div>
                  {removed ? (
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[#6b746e]">
                      <span className="inline-flex items-center gap-1 font-semibold text-[#b42318]">
                        <Icon d={ICONS.trash} className="h-3.5 w-3.5" />
                        Removed {formatRelative(post.removedAt)}
                      </span>
                      {post.removalReason ? <span className="rounded-[6px] bg-[#fdf0ef] px-1.5 py-px text-[#8a2a20]">{post.removalReason}</span> : null}
                      <span className="inline-flex items-center gap-1 rounded-[6px] bg-[#f1f3f0] px-1.5 py-px font-semibold text-[#4b544e]" title={post.removedSilently ? "The creator was never told" : "The creator was emailed"}>
                        <Icon d={post.removedSilently ? ICONS.eyeOff : ICONS.mail} className="h-3 w-3" />
                        {post.removedSilently ? "Silent" : "Creator told"}
                      </span>
                      <span>Hidden from the creator and not counted.</span>
                    </div>
                  ) : before ? (
                    <div className="mt-0.5 text-[11.5px] text-[#6b746e]">Not tracked: posted before {since}. Its views don&apos;t count towards pay.</div>
                  ) : null}
                  {post.duplicateOf && !removed ? (() => {
                    const home = locateCounted?.(post.duplicateOf);
                    const where = home ? (
                      onOpenAccount ? (
                        <button type="button" className="font-semibold text-[#2b5d4a] underline-offset-2 hover:underline" onClick={() => onOpenAccount(home.accountId)}>{home.label}</button>
                      ) : <span className="font-semibold">{home.label}</span>
                    ) : "another gig";
                    return countedTwice(post) ? (
                      <div className="mt-1 rounded-[8px] bg-[#fdf0ef] px-2 py-1 text-[11.5px] leading-5 text-[#8a2a20]">
                        The same reel also counts on {where}, and both copies were approved before duplicates were merged. Remove this copy to stop it counting twice; money already credited stays as it is.
                      </div>
                    ) : (
                      <div className="mt-0.5 text-[11.5px] text-[#6b746e]">Same reel as one on {where}: it counts there, once.</div>
                    );
                  })() : null}
                  {post.viewsPinned && !removed ? (
                    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11.5px] text-[#6b746e]">
                      <span className="inline-flex items-center gap-1 rounded-[6px] bg-[#eef4fc] px-1.5 py-px font-semibold text-[#1f5fa8]" title="The team's number. Automatic sync won't change it until live tracking is resumed.">
                        <Icon d={ICONS.lock} className="h-3 w-3" />
                        Views pinned
                      </span>
                      <span>
                        {post.syncedViews !== undefined ? (
                          <>
                            Instagram shows <span className="font-semibold tabular-nums text-[#3b443e]">{formatCompact(post.syncedViews)}</span> publicly
                            {post.syncedViewsAt ? <span title={new Date(post.syncedViewsAt).toLocaleString("en-IN")}> · {formatRelative(post.syncedViewsAt).toLowerCase()}</span> : null}
                          </>
                        ) : (
                          "No public count read yet"
                        )}
                      </span>
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 rounded-[6px] px-1.5 py-0.5 font-semibold text-[#2b5d4a] transition hover:bg-[#eef3ea] disabled:opacity-50"
                        disabled={busy || !!progress}
                        onClick={() => void resumeViews(post)}
                        title={post.syncedViews !== undefined ? `Use Instagram's public count (${post.syncedViews.toLocaleString("en-IN")}) and keep it updating automatically` : "Let automatic sync update this count again"}
                      >
                        <Icon d={ICONS.refresh} className="h-3 w-3" />
                        Resume live
                      </button>
                    </div>
                  ) : null}
                  {!before && shownStatus === "rejected" && post.reviewNote ? <div className="mt-0.5 truncate text-[11.5px] text-[#b42318]">Note: {post.reviewNote}</div> : null}
                </div>
                <div className={`gap-3 text-[12px] tabular-nums text-[#3b443e] ${post.views === undefined && post.likes === undefined && post.comments === undefined ? "hidden" : "flex"} ${before ? "opacity-60" : ""}`}>
                  <span title={post.viewsPinned ? "Views (pinned by the team)" : "Views"} className={post.viewsPinned ? "font-semibold text-[#1f5fa8]" : undefined}>▶ {formatCompact(post.views)}</span>
                  <span title="Likes">♥ {formatCompact(post.likes)}</span>
                  <span title="Comments">💬 {formatCompact(post.comments)}</span>
                </div>
                {(() => {
                  const terms = termsOf(post);
                  return terms && onSetCpm && !before && shownStatus !== "rejected" ? <CpmChip terms={terms} switched={!!post.payoutBasis} open={cpmOpen === post.id} disabled={busy || !!progress} onClick={() => setCpmOpen((open) => (open === post.id ? null : post.id))} /> : null;
                })()}
                {shownStatus === "submitted" && !before ? (
                  <div className="flex w-full gap-1.5 sm:w-auto">
                    <button type="button" className={`${btnPrimary} h-8 flex-1 px-2.5 text-[12px] sm:flex-none`} disabled={busy || !!bulk?.running || !!progress} onClick={() => void review(post, "approved")}>
                      {busy ? <Spinner /> : <Icon d={ICONS.check} className="h-3.5 w-3.5" />}
                      Approve
                    </button>
                    <button type="button" className={`${btnGhost} h-8 flex-1 px-2.5 text-[12px] sm:flex-none`} disabled={busy} onClick={() => setRejecting({ id: post.id, note: "" })}>
                      Reject
                    </button>
                  </div>
                ) : null}
                {rowError ? (
                  <div role="alert" className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-[10px] bg-[#fdf0ef] px-3 py-2 text-[12px] leading-5 text-[#b42318]">
                    <Icon d={ICONS.alert} className="h-4 w-4 shrink-0" />
                    <span className="min-w-0 flex-1 basis-48">{rowError.message}</span>
                    <span className="flex gap-3 font-semibold">
                      <button type="button" className="hover:underline" disabled={busy} onClick={rowError.retry}>
                        Retry
                      </button>
                      <button type="button" className="text-[#8a2a20]/70 hover:text-[#8a2a20]" onClick={() => setRowErrors((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== post.id)))}>
                        Dismiss
                      </button>
                    </span>
                  </div>
                ) : null}
                {cpmOpen === post.id && onSetCpm && termsOf(post) ? (
                  <ReelCpmEditor
                    post={post}
                    terms={termsOf(post)!}
                    gigRate={gigRate}
                    onSwitchBasis={onSetPayoutBasis ? (basis, reason) => switchBasis(post, basis, reason) : undefined}
                    onClose={() => setCpmOpen(null)}
                    onSave={async (input) => {
                      setWorking((current) => new Set(current).add(post.id));
                      const result = await onSetCpm(post, input);
                      setWorking((current) => { const next = new Set(current); next.delete(post.id); return next; });
                      if (!("error" in result)) {
                        const wallet = result.wallet;
                        const rupee = (amount: number) => `₹${Math.abs(amount).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
                        const walletText = wallet && wallet.walletChangeINR !== 0 ? ` Wallet ${wallet.walletChangeINR > 0 ? "credited" : "reduced by"} ${rupee(wallet.walletChangeINR)}.` : "";
                        const lostText = wallet && wallet.unrecoveredINR > 0 ? ` ${rupee(wallet.unrecoveredINR)} was already withdrawn and couldn't be taken back.` : "";
                        setNotice({
                          text: (input.rateINR === null ? "Standard CPM restored." : `CPM set to ₹${input.rateINR.toLocaleString("en-IN")} / 1K${input.fromNow ? " from now: only new views earn the lower rate" : input.afterViews ? ` after ${input.afterViews.toLocaleString("en-IN")} views` : ""}.`) + walletText + lostText,
                          tone: lostText ? "warn" : "ok",
                        });
                        return { ok: true as const };
                      }
                      return result;
                    }}
                  />
                ) : post.cpmAdjustment && !before && shownStatus !== "rejected" && gigRate ? (
                  <div className="flex w-full flex-wrap items-center gap-1 text-[11px] text-[#9a3f0b]">
                    {post.cpmAdjustment.reasons.map((reason) => <span key={reason} className="rounded-[6px] bg-[#fff4ea] px-1.5 py-px">{CPM_REASONS[reason as CpmReason]?.admin ?? reason}</span>)}
                    {post.cpmAdjustment.note ? <span className="truncate text-[#7a5a44]" title={post.cpmAdjustment.note}>“{post.cpmAdjustment.note}”</span> : null}
                  </div>
                ) : null}
                {rejecting?.id === post.id ? (
                  <div className="flex w-full flex-col gap-2 sm:flex-row">
                    <input
                      autoFocus
                      value={rejecting.note}
                      maxLength={500}
                      onChange={(e) => setRejecting({ id: post.id, note: e.target.value })}
                      placeholder="Why? The creator sees this (e.g. posted on a different account)"
                      className={`${fieldClass} h-9 flex-1`}
                    />
                    <div className="flex gap-1.5">
                      <button type="button" className={`${btnGhost} h-9 flex-1`} onClick={() => setRejecting(null)}>
                        Cancel
                      </button>
                      <button
                        type="button"
                        className={`${btnPrimary} h-9 flex-1 bg-[#b42318] hover:bg-[#9a1e14]`}
                        disabled={!rejecting.note.trim() || busy}
                        onClick={() => {
                          const note = rejecting.note;
                          setRejecting(null);
                          void review(post, "rejected", note);
                        }}
                      >
                        Reject reel
                      </button>
                    </div>
                  </div>
                ) : null}
                <div className="flex flex-wrap gap-1">
                  {removed ? (
                    <button type="button" className={`${btnGhost} h-8 px-2.5 text-[12px]`} disabled={busy || !!progress} onClick={() => void restore([post])}>
                      {busy ? <Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /> : <Icon d={ICONS.undo} className="h-3.5 w-3.5" />}
                      Restore
                    </button>
                  ) : (
                    <>
                      {onMove && liveTargets.length && movable(post) && tracking !== "before_link" ? (
                        <label className="relative inline-flex" title="Count this reel for another gig this profile is linked to">
                          <span className="sr-only">Count this reel for another gig</span>
                          <select
                            value=""
                            disabled={busy || !!progress}
                            onChange={(e) => {
                              const target = liveTargets.find((t) => t.id === e.target.value);
                              if (target) void move(post, target);
                            }}
                            className={`${fieldClass} h-8 max-w-[11rem] py-0 pr-7 text-[12px] font-semibold`}
                          >
                            <option value="">Count for…</option>
                            {liveTargets.map((target) => <option key={target.id} value={target.id}>{target.label}</option>)}
                          </select>
                        </label>
                      ) : null}
                      {!before ? (
                        <button type="button" className={btnIcon} onClick={() => onEdit(post)} aria-label="Update numbers" title="Update numbers">
                          <Icon d={ICONS.refresh} />
                        </button>
                      ) : null}
                      <button type="button" className={btnRemove} disabled={busy || !!progress} onClick={() => startRemove([post])} title="Remove from Reelencer: hidden from the creator and not counted anywhere">
                        <Icon d={ICONS.trash} className="h-3.5 w-3.5" />
                        Remove
                      </button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="rounded-[12px] border border-dashed border-[#e3e5e1] px-3.5 py-3 text-[12.5px] text-[#7a827c]">
          {filtersOn ? "No reels match these filters." : status === "submitted" ? "Nothing waiting for review." : status === "removed" ? "No removed reels. Reels you remove wait here, hidden from the creator and not counted, until you restore them." : "No reels here yet."}
        </p>
      )}

      {visible.length > shown ? (
        <button type="button" className={`${btnGhost} h-9 w-full text-[12.5px]`} onClick={() => setShown((count) => count + PAGE)}>
          Show {Math.min(PAGE, visible.length - shown)} more of {visible.length - shown}
        </button>
      ) : null}

      {removing && impact ? (
        <ConfirmDialog
          title={removing.posts.length === 1 ? "Remove this reel?" : `Remove ${removing.posts.length} reels?`}
          body={
            removing.posts.length === 1 ? (
              <span className="line-clamp-2 break-all font-medium text-[#3b443e]">{removing.posts[0].caption || removing.posts[0].url}</span>
            ) : (
              <>From @{account.handle}, totalling ▶ {formatCompact(impact.views)} views.</>
            )
          }
          confirmLabel={removing.busy ? (removing.posts.length > 1 ? `Removing ${removing.done}/${removing.posts.length}` : "Removing") : mode === "silent" ? "Remove silently" : "Remove and notify"}
          tone="danger"
          icon={mode === "silent" ? ICONS.eyeOff : ICONS.trash}
          busy={removing.busy}
          onCancel={() => setRemoving(null)}
          onConfirm={() => void confirmRemove()}
        >
          <div role="radiogroup" aria-label="How to remove" className="mt-3 grid grid-cols-2 gap-2">
            {MODES.map((option) => {
              const on = mode === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={removing.busy}
                  onClick={() => setMode(option.id)}
                  className={`flex min-w-0 flex-col items-start gap-1 rounded-[12px] border px-3 py-2.5 text-left transition ${on ? "border-[#b42318] bg-[#fdf0ef] ring-1 ring-[#b42318]" : "border-[#e3e5e1] bg-[#fff] hover:bg-[#f7f8f6]"}`}
                >
                  <span className={`inline-flex items-center gap-1.5 text-[13px] font-semibold ${on ? "text-[#b42318]" : "text-[#1a201c]"}`}>
                    <Icon d={option.icon} className="h-4 w-4" />
                    {option.label}
                  </span>
                  <span className="text-[11.5px] leading-4 text-[#616a64]">{option.body}</span>
                </button>
              );
            })}
          </div>
          <ul className="mt-3 space-y-1.5 rounded-[12px] bg-[#f7f8f6] px-3 py-2.5 text-[12.5px] leading-5 text-[#3b443e]">
            {[
              `Disappears from @${account.handle}'s Linked page: reel list, charts, totals and earnings.`,
              impact.approvedViews
                ? `${formatCompact(impact.approvedViews)} approved views stop counting towards pay, quotes and claims.`
                : impact.waiting
                  ? `Leaves the review queue${impact.waiting > 1 ? ` (${impact.waiting} waiting)` : ""} and never counts towards pay or claims.`
                  : "Never counts towards pay, quotes or claims.",
              mode === "silent"
                ? "The creator isn't told: no email, no live update, and nothing on their page says it was removed."
                : `@${account.handle} is emailed that it was removed${removing.reason.trim() ? ", with your reason" : ""}.`,
              "Sync won't add it back and the creator can't resubmit the link.",
              "Kept in the Removed tab with your reason. Restore sends it back to review.",
            ].map((line) => (
              <li key={line} className="flex gap-2">
                <Icon d={ICONS.check} className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#b42318]" />
                <span>{line}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3">
            <div className="text-[12px] font-semibold text-[#3b443e]">
              Reason <span className="font-normal text-[#8a928c]">{mode === "silent" ? "(optional, team only)" : "(optional, shared with the creator)"}</span>
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {REASONS.map((reason) => {
                const on = removing.reason === reason;
                return (
                  <button
                    key={reason}
                    type="button"
                    aria-pressed={on}
                    disabled={removing.busy}
                    onClick={() => setRemoving({ ...removing, reason: on ? "" : reason })}
                    className={`h-7 rounded-[999px] px-2.5 text-[12px] font-semibold transition ${on ? "bg-[#b42318] text-[#fff]" : "bg-[#f3f4f2] text-[#4b544e] hover:bg-[#e9ebe8]"}`}
                  >
                    {reason}
                  </button>
                );
              })}
            </div>
            <input
              value={removing.reason}
              maxLength={300}
              disabled={removing.busy}
              aria-label="Removal reason"
              onChange={(e) => setRemoving({ ...removing, reason: e.target.value })}
              placeholder="Or write your own reason"
              className={`${fieldClass} mt-2 h-9 w-full`}
            />
          </div>
          {removing.error ? (
            <p role="alert" className="mt-3 flex gap-2 rounded-[10px] bg-[#fdf0ef] px-3 py-2 text-[12.5px] leading-5 text-[#b42318]">
              <Icon d={ICONS.alert} className="mt-0.5 h-4 w-4 shrink-0" />
              {removing.error}
            </p>
          ) : null}
        </ConfirmDialog>
      ) : null}

      <BulkBar count={removing ? 0 : selectedPosts.length} total={visible.length} onSelectAll={() => setSelected(new Set(visible.map((row) => row.post.id)))} onClear={() => setSelected(new Set())} progress={progress}>
        {status === "removed" ? (
          <button type="button" className={bulkBtn.primary} onClick={() => void restore(selectedPosts)}>
            <Icon d={ICONS.undo} className="h-4 w-4" />
            Restore {selectedPosts.length}
          </button>
        ) : (
          <>
            {selectedApprovable.length ? (
              <button type="button" className={bulkBtn.primary} onClick={() => void approveSelected()}>
                <Icon d={ICONS.check} className="h-4 w-4" />
                Approve {selectedApprovable.length}
              </button>
            ) : null}
            {selectedToCpm.length ? (
              <button type="button" className={bulkBtn.ghost} onClick={() => setBasisBulk({ basis: "cpm", posts: selectedToCpm, reason: "", busy: false, error: null })} title="Pay these reels at the gig's plain CPM from their first view, without the plan's base">
                <Icon d={ICONS.refresh} className="h-4 w-4" />
                <span className="sm:hidden">CPM {selectedToCpm.length}</span>
                <span className="hidden sm:inline">Switch {selectedToCpm.length} to CPM</span>
              </button>
            ) : null}
            {selectedToPlan.length ? (
              <button type="button" className={bulkBtn.ghost} onClick={() => setBasisBulk({ basis: "plan", posts: selectedToPlan, reason: "", busy: false, error: null })} title="Put these reels back on the creator's base-pay plan">
                <Icon d={ICONS.undo} className="h-4 w-4" />
                <span className="sm:hidden">Plan {selectedToPlan.length}</span>
                <span className="hidden sm:inline">Back to plan {selectedToPlan.length}</span>
              </button>
            ) : null}
            <button type="button" className={bulkBtn.danger} onClick={() => startRemove(selectedPosts)}>
              <Icon d={ICONS.trash} className="h-4 w-4" />
              Remove {selectedPosts.length}
            </button>
          </>
        )}
      </BulkBar>

      {bulk?.confirm ? (
        <ConfirmDialog
          title={`Approve ${bulk.total} reels?`}
          body={`Approves every reel waiting for review in the current view of @${account.handle}. Their views will count towards the creator's pay.`}
          confirmLabel={`Approve ${bulk.total}`}
          icon={ICONS.check}
          busy={false}
          onCancel={() => setBulk(null)}
          onConfirm={() => void approveAll()}
        />
      ) : null}

      {basisBulk ? (() => {
        const estimate = basisEstimate(basisBulk.posts);
        const toCpm = basisBulk.basis === "cpm";
        return (
          <ConfirmDialog
            title={toCpm ? `Pay ${plural(basisBulk.posts.length, "reel")} at plain CPM?` : `Put ${plural(basisBulk.posts.length, "reel")} back on the plan?`}
            body={
              <>
                {toCpm
                  ? `Each reel earns ${gigRate ? `₹${gigRate.toLocaleString("en-IN")}` : "the gig's rate"} per 1K views from its first view, with no base. Money already credited is repriced.`
                  : "Each reel goes back to the base-pay plan it had, base included. Money already credited is repriced."}
                <span className="mt-2 block tabular-nums">
                  At today&apos;s views: {rupee(estimate.now)} → <strong>{rupee(estimate.after)}</strong>.
                  {estimate.change ? ` Wallet ${estimate.change > 0 ? "gains" : "loses"} about ${rupee(estimate.change)}.` : " The wallet doesn't change."}
                  {estimate.change < 0 ? " Money already withdrawn can't be taken back." : ""}
                </span>
              </>
            }
            confirmLabel={toCpm ? `Switch ${basisBulk.posts.length} to CPM` : `Restore ${basisBulk.posts.length}`}
            tone={toCpm && estimate.change < 0 ? "danger" : "primary"}
            icon={toCpm ? ICONS.refresh : ICONS.undo}
            busy={basisBulk.busy}
            onCancel={() => setBasisBulk(null)}
            onConfirm={() => void confirmBasisBulk()}
          >
            <input value={basisBulk.reason} maxLength={300} disabled={basisBulk.busy} onChange={(e) => setBasisBulk((current) => (current ? { ...current, reason: e.target.value } : current))}
              placeholder="Reason for the record (optional, not shown to the creator)" aria-label="Reason for switching pay basis" className={`${fieldClass} mt-3 h-9 w-full`} />
            {basisBulk.error ? <p role="alert" className="mt-2 text-[12px] text-[#b42318]">{basisBulk.error}</p> : null}
          </ConfirmDialog>
        );
      })() : null}
    </div>
  );
}
