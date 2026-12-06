"use client";

import { shortPlan } from "@/lib/payoutPlans";
import { apiFetch as fetch } from "@/lib/api/client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { adminSectionHref } from "@/lib/adminNavigation";
import { useVisibleRefresh } from "@/lib/useVisibleRefresh";
import { useAdminCachedResource } from "@/lib/useAdminCachedResource";
import { adminSessionCache } from "@/lib/adminSessionCache";
import { isCurrentAdminCacheIdentity } from "@/lib/adminCacheIdentity";
import { readAdminFilter, saveAdminFilter } from "@/lib/adminPreferences";
import { readAdminLinkedAccounts } from "@/lib/adminLinkedAccounts";
import { LINKED_ACCOUNTS_CACHE_KEY, LINKED_ACCOUNTS_FRESH_MS, LINKED_SYNC_CACHE_KEY, LINKED_SYNC_ATTEMPT_KEY, isLinkedAccountsData, isLinkedSyncAttempt, linkedAccountsData, linkedSyncDue, type LinkedAccountsData } from "@/lib/linkedAccountCache";
import AdminSectionLoading from "@/app/_components/AdminSectionLoading";
import SocialSyncStatus from "@/app/_components/SocialSyncStatus";
import LinkedAccountRecovery from "@/app/dashboard/LinkedAccountRecovery";
import { needsProfileRecovery } from "@/lib/accountProfileHealth";
import { syncPresentation } from "@/lib/socialSyncSchedule";
import type { AdminLiveKind } from "@/lib/useAdminLive";
import { accountPlatformFor } from "@/lib/accountSetup";
import {
  SNAPSHOT_FIELDS,
  STALE_AFTER_DAYS,
  daysSinceSnapshot,
  engagementRate,
  formatCompact,
  formatPct,
  metricChange,
  metricSeries,
  parseMetricInput,
  reelEarnings,
  reelMeasurementSummary,
  type LinkedSocialAccount,
  type SnapshotMetric,
  type SocialAccountStatus,
  type SocialPost,
  type SocialSnapshot,
} from "@/lib/socialAnalytics";
import MetricChart from "../dashboard/MetricChart";
import AutoSyncCard from "./AutoSyncCard";
import ReelList, { type CountedReelHome } from "./ReelList";
import { profileSiblings } from "@/lib/reelIdentity";
import { countedReels, trackingStartInput } from "@/lib/reelTracking";
import { summarizeAccountEarnings } from "@/lib/creatorEarnings";

const rupees = (amount: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(amount);
import { RemoveAccountDialog, RemovedAccountsDialog, type RemovalResult } from "./LinkedAccountRemoval";
import PlatformGlyph from "../dashboard/PlatformGlyph";
import RenameAccountDialog from "./RenameAccountDialog";
import { Banner, ConfirmDialog, EmptyState, ICONS, Icon, SectionLabel, Spinner, StatusChip, btnGhost, btnIcon, btnPrimary, cardClass, fieldClass, formatDate, formatDateTime } from "./adminUi";

// Admin: every account linked after Content Posting screening. The team logs in, reads the platform's insights and
// records them here as check-ins; creators see the result in Dashboard → Accounts.

type Filter = "all" | "attention" | "due" | "reels" | "twice" | "active" | "paused" | "unlinked";
const FILTERS: { id: Filter; label: string; hideEmpty?: boolean }[] = [
  { id: "all", label: "All" },
  { id: "attention", label: "Profile verification" },
  { id: "due", label: "Check-in due" },
  { id: "reels", label: "Reels to review" },
  { id: "twice", label: "Counted twice", hideEmpty: true },
  { id: "active", label: "Active" },
  { id: "paused", label: "Paused" },
  { id: "unlinked", label: "Unlinked" },
];
const STATUS_TONE: Record<SocialAccountStatus, "success" | "warning" | "neutral"> = { active: "success", paused: "warning", unlinked: "neutral" };
const POST_FIELDS = ["views", "reach", "likes", "comments", "shares", "saves"] as const;

const isDue = (account: LinkedSocialAccount, now: number) => {
  if (account.status !== "active") return false;
  // Healthy auto-sync keeps the numbers fresh by itself.
  if (syncPresentation(account, now).tone === "success") return false;
  const days = daysSinceSnapshot(account.snapshots, now);
  return days === undefined || days >= STALE_AFTER_DAYS;
};
/** Reels waiting for review inside the account's tracking window. */
const toReview = (account: LinkedSocialAccount) => countedReels(account.posts, account.linkedAt).filter((p) => p.status === "submitted").length;
/** Approved copies of a reel that also counts on another gig (saved twice before one-count-per-reel). */
const countedTwice = (account: LinkedSocialAccount) => account.posts.filter((p) => p.duplicateOf && p.status === "approved" && !p.removedAt).length;
const gigLabel = (account: LinkedSocialAccount) => account.gigTitle ?? account.gigId;
const localInput = (date: Date) => new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

async function adminPost<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/admin/social-accounts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const payload = await res.json().catch(() => null);
  if (!res.ok) throw new Error(payload?.error || "The change couldn't be saved.");
  return payload as T;
}

type ScreenshotReading = {
  handle?: string;
  account: Partial<Record<"followers" | "following" | "posts" | "periodDays" | "reach" | "impressions" | "profileViews" | "engagements" | "linkClicks", number>>;
  reels: Partial<Record<"views" | "reach" | "likes" | "comments" | "shares" | "saves", number>>[];
  confidence: number;
  warnings: string[];
};

/** Reads screenshots without saving (admin preview), so the numbers land in a form for review first. */
async function previewScreenshots(accountId: string, files: FileList): Promise<ScreenshotReading> {
  const form = new FormData();
  form.set("accountId", accountId);
  form.set("mode", "preview");
  Array.from(files)
    .slice(0, 6)
    .forEach((file) => form.append("screenshots", file));
  const res = await fetch("/api/social-accounts/screenshots", { method: "POST", body: form });
  const payload = await res.json().catch(() => null);
  if (!res.ok) throw new Error(payload?.error || "The screenshots couldn't be read.");
  return payload.reading as ScreenshotReading;
}

/** "Fill from screenshot" button: hidden file input + reading state. */
function ScreenshotFillButton({ accountId, onReading, label = "Fill from screenshots" }: { accountId: string; onReading: (reading: ScreenshotReading) => void; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <label className={`${btnGhost} h-8 cursor-pointer px-2.5 text-[12px] ${busy ? "pointer-events-none opacity-60" : ""}`}>
        {busy ? <Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /> : <Icon d={ICONS.image} className="h-3.5 w-3.5" />}
        {busy ? "Reading…" : label}
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          multiple
          className="sr-only"
          onChange={async (e) => {
            const files = e.target.files;
            e.target.value = "";
            if (!files?.length) return;
            setBusy(true);
            setNote(null);
            try {
              const reading = await previewScreenshots(accountId, files);
              onReading(reading);
              setNote({ ok: true, text: `Filled from ${files.length} screenshot${files.length === 1 ? "" : "s"} · ${Math.round(reading.confidence * 100)}% sure${reading.handle ? ` · @${reading.handle}` : ""}. Check, then save.${reading.warnings.length ? ` ${reading.warnings.join(" ")}` : ""}` });
            } catch (err) {
              setNote({ ok: false, text: err instanceof Error ? err.message : "Couldn't read the screenshots." });
            } finally {
              setBusy(false);
            }
          }}
        />
      </label>
      {note ? <span className={`max-w-[46ch] text-[11.5px] sm:text-right ${note.ok ? "text-[#1d5c37]" : "text-[#b42318]"}`}>{note.text}</span> : null}
    </div>
  );
}

function NumberField({ label, value, onChange, placeholder, hint }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; hint?: string }) {
  const invalid = value.trim() !== "" && parseMetricInput(value) === undefined;
  return (
    <label className="block min-w-0 text-[12px] font-medium text-[#1a201c]">
      <span className="flex items-baseline justify-between gap-1">
        <span className="truncate">{label}</span>
        {hint ? <span className="shrink-0 text-[10.5px] font-normal text-[#8a928c]">{hint}</span> : null}
      </span>
      <input
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-invalid={invalid}
        className={`${fieldClass} mt-1 h-10 tabular-nums ${invalid ? "border-[#e7a19a] focus:border-[#d03b3b]" : ""}`}
      />
    </label>
  );
}

function CheckInForm({ account, screenshotReader, onSaved }: { account: LinkedSocialAccount; screenshotReader: boolean; onSaved: (snapshot: SocialSnapshot) => void }) {
  const last = account.snapshots.at(-1);
  const [values, setValues] = useState<Record<string, string>>({});
  const [periodDays, setPeriodDays] = useState(last?.periodDays ?? 7);
  const [capturedAt, setCapturedAt] = useState(() => localInput(new Date()));
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const parsed = Object.fromEntries(SNAPSHOT_FIELDS.map((f) => [f.key, parseMetricInput(values[f.key] ?? "")]));
  const invalid = SNAPSHOT_FIELDS.some((f) => (values[f.key] ?? "").trim() && parsed[f.key] === undefined);
  const filled = SNAPSHOT_FIELDS.filter((f) => parsed[f.key] !== undefined).length;

  const save = async () => {
    if (!filled || invalid || saving) return;
    setSaving(true);
    setError(null);
    try {
      const { snapshot } = await adminPost<{ snapshot: SocialSnapshot }>({
        action: "snapshot",
        accountId: account.id,
        capturedAt: new Date(capturedAt).toISOString(),
        periodDays,
        note: note.trim() || undefined,
        ...Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== undefined)),
      });
      onSaved(snapshot);
      setValues({});
      setNote("");
      setCapturedAt(localInput(new Date()));
    } catch (e) {
      setError(e instanceof Error ? e.message : "The check-in couldn't be saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="rounded-[14px] border border-[#e3e5e1] bg-[#fafbf9] p-3.5 sm:p-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-[13.5px] font-semibold text-[#1a201c]">Record a check-in</h4>
          <span className="text-[11.5px] text-[#7a827c]">Type numbers as shown in insights. 12,400, 12.4k and 1.2m all work.</span>
        </div>
        {screenshotReader ? (
          <ScreenshotFillButton
            accountId={account.id}
            onReading={(reading) => {
              const a = reading.account;
              setValues((prev) => ({
                ...prev,
                ...Object.fromEntries(
                  SNAPSHOT_FIELDS.filter((f) => a[f.key as keyof typeof a] !== undefined).map((f) => [f.key, String(a[f.key as keyof typeof a])]),
                ),
              }));
              if (a.periodDays) setPeriodDays([7, 14, 28, 30, 90].includes(a.periodDays) ? a.periodDays : 7);
              setNote((prev) => prev || "From insight screenshots");
            }}
          />
        ) : null}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <label className="col-span-2 block text-[12px] font-medium text-[#1a201c] sm:col-span-1">
          Captured
          <input type="datetime-local" value={capturedAt} max={localInput(new Date())} onChange={(e) => setCapturedAt(e.target.value)} className={`${fieldClass} mt-1 h-10`} />
        </label>
        <label className="col-span-2 block text-[12px] font-medium text-[#1a201c] sm:col-span-1">
          Insights period
          <select value={periodDays} onChange={(e) => setPeriodDays(Number(e.target.value))} className={`${fieldClass} mt-1 h-10`}>
            {[7, 14, 28, 30, 90].map((d) => (
              <option key={d} value={d}>
                Last {d} days
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="mt-2.5 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        {SNAPSHOT_FIELDS.map((f) => (
          <NumberField
            key={f.key}
            label={f.label}
            hint={f.period ? `${periodDays}d` : "total"}
            value={values[f.key] ?? ""}
            onChange={(v) => setValues((prev) => ({ ...prev, [f.key]: v }))}
            placeholder={last?.[f.key] !== undefined ? `was ${formatCompact(last[f.key] as number)}` : "–"}
          />
        ))}
      </div>
      <label className="mt-2.5 block text-[12px] font-medium text-[#1a201c]">
        Note <span className="font-normal text-[#8a928c]">(optional, team only)</span>
        <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Reel from 3 Oct boosted reach" className={`${fieldClass} mt-1 h-10`} />
      </label>
      {error ? <p className="mt-2 text-[12px] text-[#b42318]">{error}</p> : null}
      <div className="mt-3 flex flex-col-reverse items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between">
        <span className="text-[11.5px] text-[#7a827c]">{filled ? `${filled} of ${SNAPSHOT_FIELDS.length} numbers filled` : "Fill at least one number."}</span>
        <button type="submit" className={`${btnPrimary} h-10`} disabled={!filled || invalid || saving}>
          {saving ? <Spinner /> : <Icon d={ICONS.save} />}
          Save check-in
        </button>
      </div>
    </form>
  );
}

function PostEditor({
  account,
  editing,
  screenshotReader,
  onSaved,
  onCancel,
}: {
  account: LinkedSocialAccount;
  editing: SocialPost | null;
  screenshotReader: boolean;
  onSaved: (post: SocialPost) => void;
  onCancel: () => void;
}) {
  const [url, setUrl] = useState(editing?.url ?? "");
  const [caption, setCaption] = useState(editing?.caption ?? "");
  const [postedAt, setPostedAt] = useState(editing?.postedAt ? editing.postedAt.slice(0, 10) : "");
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(POST_FIELDS.map((k) => [k, editing?.[k] !== undefined ? String(editing[k]) : ""])),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const parsed = Object.fromEntries(POST_FIELDS.map((k) => [k, parseMetricInput(values[k] ?? "")]));
  // A view count the team types is pinned by default; untouched views keep the reel's current setting.
  const [pinChoice, setPinChoice] = useState<boolean | null>(null);
  const viewsChanged = parsed.views !== editing?.views;
  const pinViews = pinChoice ?? (editing && !viewsChanged ? !!editing.viewsPinned : true);
  const invalid = POST_FIELDS.some((k) => (values[k] ?? "").trim() && parsed[k] === undefined) || !/^https:\/\/\S+$/i.test(url.trim());

  const save = async () => {
    if (invalid || saving) return;
    setSaving(true);
    setError(null);
    try {
      const { post } = await adminPost<{ post: SocialPost }>({
        action: "post",
        accountId: account.id,
        url: url.trim(),
        caption: caption.trim() || undefined,
        postedAt: postedAt ? new Date(`${postedAt}T12:00:00`).toISOString() : undefined,
        ...Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== undefined)),
        ...(parsed.views !== undefined ? { pinViews } : {}),
      });
      onSaved(post);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The reel couldn't be saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="rounded-[14px] border border-[#cfe3d4] bg-[#f6faf5] p-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="grid gap-2.5 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <label className="block text-[12px] font-medium text-[#1a201c]">
          Reel link
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.instagram.com/reel/…" inputMode="url" disabled={!!editing} className={`${fieldClass} mt-1 h-10`} />
        </label>
        <label className="block text-[12px] font-medium text-[#1a201c]">
          Posted on
          <input type="date" value={postedAt} min={trackingStartInput(account.linkedAt)} onChange={(e) => setPostedAt(e.target.value)} className={`${fieldClass} mt-1 h-10`} />
        </label>
      </div>
      <label className="mt-2.5 block text-[12px] font-medium text-[#1a201c]">
        Caption or title
        <input value={caption} maxLength={300} onChange={(e) => setCaption(e.target.value)} placeholder="3 budget hacks in Pune" className={`${fieldClass} mt-1 h-10`} />
      </label>
      {screenshotReader ? (
        <div className="mt-2.5">
          <ScreenshotFillButton
            accountId={account.id}
            label="Fill from reel insights screenshot"
            onReading={(reading) => {
              const reel = reading.reels[0];
              if (!reel) return;
              setValues((prev) => ({ ...prev, ...Object.fromEntries(POST_FIELDS.filter((k) => reel[k] !== undefined).map((k) => [k, String(reel[k])])) }));
            }}
          />
        </div>
      ) : null}
      <div className="mt-2.5 grid grid-cols-3 gap-2.5 sm:grid-cols-6">
        {POST_FIELDS.map((k) => (
          <NumberField key={k} label={k[0].toUpperCase() + k.slice(1)} value={values[k] ?? ""} onChange={(v) => setValues((prev) => ({ ...prev, [k]: v }))} />
        ))}
      </div>
      {parsed.views !== undefined ? (
        <label className={`mt-2.5 flex cursor-pointer items-start gap-2.5 rounded-[10px] px-3 py-2.5 ring-1 ring-inset transition ${pinViews ? "bg-[#eef4fc] ring-[#cfe0f5]" : "bg-white ring-[#e3e5e1]"}`}>
          <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0 accent-[#1f5fa8]" checked={pinViews} onChange={(e) => setPinChoice(e.target.checked)} />
          <span className="min-w-0 text-[12px] leading-5 text-[#3b443e]">
            <span className="flex items-center gap-1 font-semibold text-[#1a201c]">
              <Icon d={ICONS.lock} className="h-3.5 w-3.5" />
              Pin this view count
            </span>
            {pinViews
              ? "Automatic sync won't change it, up or down, until you resume live tracking."
              : "Automatic sync takes over as soon as Instagram's public count is higher."}
            {editing?.syncedViews !== undefined ? (
              <span className="mt-0.5 block text-[11.5px] text-[#6b746e]">
                Instagram shows <span className="font-semibold tabular-nums text-[#3b443e]">{editing.syncedViews.toLocaleString("en-IN")}</span> publicly
                {parsed.views !== editing.syncedViews ? ` (${parsed.views! > editing.syncedViews ? "+" : "−"}${Math.abs(parsed.views! - editing.syncedViews).toLocaleString("en-IN")} vs yours)` : " (same as yours)"}
              </span>
            ) : null}
          </span>
        </label>
      ) : null}
      {error ? <p className="mt-2 text-[12px] text-[#b42318]">{error}</p> : null}
      <div className="mt-3 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className={btnGhost} onClick={onCancel} disabled={saving}>
          Cancel
        </button>
        <button type="submit" className={btnPrimary} disabled={invalid || saving}>
          {saving ? <Spinner /> : <Icon d={ICONS.save} />}
          {editing ? "Update reel" : "Add reel"}
        </button>
      </div>
    </form>
  );
}

function AccountDetail({
  account,
  now,
  screenshotReader,
  onChange,
  onBack,
  onRemoved,
  siblings = [],
  onOpenAccount,
  onMoved,
  locateCounted,
}: {
  account: LinkedSocialAccount;
  now: number;
  screenshotReader: boolean;
  onChange: (next: LinkedSocialAccount) => void;
  onBack?: () => void;
  onRemoved: (result: RemovalResult) => void;
  /** The same profile linked to other gigs. */
  siblings?: LinkedSocialAccount[];
  onOpenAccount?: (accountId: string) => void;
  /** A reel now counts for another gig: both accounts change. */
  onMoved?: (post: SocialPost, fromAccountId: string, toAccountId: string) => void;
  locateCounted?: (postId: string) => CountedReelHome | undefined;
}) {
  const platform = accountPlatformFor(account.platform);
  const [chartMetric, setChartMetric] = useState<SnapshotMetric>("followers");
  const [postEditor, setPostEditor] = useState<{ post: SocialPost | null } | null>(null);
  const [reportMissing, setReportMissing] = useState(false);
  const [rename, setRename] = useState(false);
  const [removing, setRemoving] = useState(false);
  // Bulk approvals finish out of order: each one builds on the latest account, not the one it started from.
  const latestAccount = useRef(account);
  useEffect(() => { latestAccount.current = account; }, [account]);
  const replacePost = (updated: SocialPost) => {
    const next = { ...latestAccount.current, posts: latestAccount.current.posts.map((p) => (p.id === updated.id ? updated : p)) };
    latestAccount.current = next;
    onChange(next);
  };
  // The reel list shows the outcome beside the reel itself (and runs approvals in bulk), so errors go back to it.
  const review = async (post: SocialPost, status: "approved" | "rejected", note?: string): Promise<{ ok: true } | { error: string }> => {
    try {
      const { post: updated } = await adminPost<{ post: SocialPost }>({ action: "review_post", id: post.id, status, note });
      replacePost(updated);
      return { ok: true };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "The review couldn't be saved." };
    }
  };
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = account.snapshots.at(-1);
  const followers = metricChange(account.snapshots, "followers");
  const observedTotal = (key: "views" | "likes") => {
    const measured = countedReels(account.posts, account.linkedAt).filter((post) => typeof post[key] === "number");
    return { value: measured.length ? measured.reduce((sum, post) => sum + (post[key] ?? 0), 0) : undefined, count: measured.length };
  };
  const reelViews = observedTotal("views");
  const viewMeasurements = reelMeasurementSummary(account.posts, account.linkedAt);
  const reelLikes = observedTotal("likes");
  const earnings = reelEarnings(account);
  // Wallet truth: what's already credited vs view growth (and open claims) not credited yet. Same split as Workers.
  const wallet = summarizeAccountEarnings([account]).breakdown[0];
  const due = isDue(account, now);
  const days = daysSinceSnapshot(account.snapshots, now);

  const run = async <T,>(key: string, body: Record<string, unknown>, apply: (payload: T) => void) => {
    setBusy(key);
    setError(null);
    try {
      const payload = await adminPost<T>(body);
      apply(payload);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The change couldn't be saved.");
    } finally {
      setBusy(null);
    }
  };

  // Remove and restore report errors back to the reel list, which shows them beside the reel (and runs them in bulk).
  const reelAction = async <T,>(id: string, body: Record<string, unknown>): Promise<T | { error: string }> => {
    setBusy(id);
    try {
      return await adminPost<T>(body);
    } catch (e) {
      return { error: e instanceof Error ? e.message : "The change couldn't be saved." };
    } finally {
      setBusy((current) => (current === id ? null : current));
    }
  };

  return (
    <article className={`${cardClass} overflow-hidden`}>
      <header className="flex flex-wrap items-start gap-3 border-b border-[#eef0ec] px-4 py-4 sm:px-5">
        {onBack ? (
          <button type="button" className={`${btnIcon} -ml-1`} onClick={onBack} aria-label="Back to accounts">
            <Icon d={ICONS.chevronLeft} />
          </button>
        ) : null}
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] bg-[#1f2b24] text-white">
          <PlatformGlyph platform={platform} className="h-5.5 w-5.5" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <a href={account.profileUrl} target="_blank" rel="noreferrer" className="truncate text-[17px] font-semibold text-[#1a201c] underline-offset-2 hover:underline">
              @{account.handle}
            </a>
            <StatusChip label={account.status[0].toUpperCase() + account.status.slice(1)} tone={STATUS_TONE[account.status]} />
          </div>
          <p className="mt-0.5 truncate text-[12.5px] text-[#616a64]">
            {platform.label} · {account.gigTitle ?? account.gigId} · creator {account.workerCode}
          </p>
          <p className="mt-0.5 text-[11.5px] text-[#8a928c]">Linked {formatDate(account.linkedAt)}</p>
          {account.previousHandles?.length ? (
            <p className="mt-0.5 text-[11.5px] text-[#616a64]" title={account.previousHandles.map((h) => `@${h.handle} until ${formatDate(h.changedAt)}`).join("\n")}>
              Previously {account.previousHandles.slice(0, 2).map((h) => `@${h.handle}`).join(", ")}{account.previousHandles.length > 2 ? ` +${account.previousHandles.length - 2}` : ""}
              {" · "}renamed {formatDate(account.previousHandles[0].changedAt)}{account.previousHandles[0].detectedBy === "sync" ? ", found automatically" : ""}
            </p>
          ) : null}
          <div className="mt-2"><SocialSyncStatus account={account} now={now} /></div>
          <div className="mt-1 flex flex-wrap gap-x-4">
            {account.status !== "unlinked" || account.profileHealth?.status === "missing" ? <button type="button" onClick={() => setRename(true)} className="inline-flex min-h-9 items-center rounded-md text-[11.5px] font-medium text-[#2b5d4a] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[#2b5d4a]">Username changed?</button> : null}
            {account.status !== "unlinked" ? <button type="button" onClick={() => setReportMissing(true)} className="inline-flex min-h-9 items-center rounded-md text-[11.5px] font-medium text-[#8a6a36] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-[#8a6a36]">Profile not found?</button> : null}
          </div>
        </div>
        <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
          {account.sync.available ? (
            <button
              type="button"
              className={`${btnGhost} whitespace-nowrap sm:flex-none`}
              disabled={!!busy || account.status !== "active" || account.sync.inProgress}
              onClick={async () => {
                setBusy("sync");
                setError(null);
                try {
                  const { account: fresh } = await adminPost<{ account: LinkedSocialAccount }>({ action: "sync", accountId: account.id });
                  if (fresh) onChange(fresh);
                } catch (e) {
                  setError(e instanceof Error ? e.message : "Sync failed.");
                } finally {
                  setBusy(null);
                }
              }}
            >
              {busy === "sync" ? <Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /> : <Icon d={ICONS.refresh} />}
              {busy === "sync" || account.sync.inProgress ? "Syncing…" : "Sync now"}
            </button>
          ) : null}
          <a href={`/addgigs/applications?gig=${encodeURIComponent(account.gigId)}`} className={`${btnGhost} whitespace-nowrap sm:flex-none`} title="Login details are on the application">
            <Icon d={ICONS.lock} />
            Login details
          </a>
          <label className="sr-only" htmlFor={`status-${account.id}`}>
            Account status
          </label>
          <select
            id={`status-${account.id}`}
            value={account.status}
            disabled={busy === "status" || needsProfileRecovery(account)}
            onChange={(e) => {
              const status = e.target.value as SocialAccountStatus;
              void run("status", { action: "status", accountId: account.id, status }, () => onChange({ ...account, status }));
            }}
            className={`${fieldClass} col-span-2 h-9 w-full sm:w-auto sm:flex-none`}
          >
            <option value="active">Active</option>
            <option value="paused">Paused</option>
            <option value="unlinked">Unlinked</option>
          </select>
          <button type="button" onClick={() => setRemoving(true)} className="col-span-2 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-[10px] border border-[#f0c6c1] bg-white text-[#b42318] transition hover:bg-[#fdf0ef] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#b42318]/30 sm:w-9 sm:flex-none" title="Remove permanently" aria-label={`Remove @${account.handle} permanently`}>
            <Icon d={ICONS.trash} />
            <span className="text-[12.5px] font-semibold sm:hidden">Remove permanently</span>
          </button>
          {removing ? <RemoveAccountDialog accountId={account.id} handle={account.handle} onClose={() => setRemoving(false)} onRemoved={(result) => { setRemoving(false); onRemoved(result); }} /> : null}
        </div>
      </header>

      <div className="space-y-5 p-4 sm:p-5">
        {error ? <Banner tone="danger" onDismiss={() => setError(null)}>{error}</Banner> : null}
        {siblings.length ? (
          <div className="flex items-start gap-2.5 rounded-[12px] border border-[#dbe4f0] bg-[#f4f8fc] px-3.5 py-2.5 text-[12.5px] leading-5 text-[#22405f]">
            <Icon d={ICONS.copy} className="mt-0.5 h-4 w-4 shrink-0 text-[#1f5fa8]" />
            <div className="min-w-0">
              <p>
                <span className="font-semibold">@{account.handle} is linked to {siblings.length + 1} gigs.</span> Each reel counts once, on one gig. New reels go to the gig whose brand the caption names, otherwise to the gig linked most recently before the reel went live. Use <span className="font-semibold">Count for…</span> on a reel to change that before it earns.
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {siblings.map((sibling) => (
                  <button
                    key={sibling.id}
                    type="button"
                    onClick={() => onOpenAccount?.(sibling.id)}
                    className="inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-[999px] border border-[#c9d8ea] bg-white px-2.5 text-[11.5px] font-semibold text-[#1f4a73] transition hover:bg-[#eaf2fb] focus-visible:outline-2 focus-visible:outline-[#1f5fa8]"
                    title={`Open @${sibling.handle} for ${gigLabel(sibling)}`}
                  >
                    <span className="truncate">{gigLabel(sibling)}</span>
                    {sibling.status !== "active" ? <span className="shrink-0 font-medium text-[#6b746e]">· {sibling.status}</span> : null}
                    {toReview(sibling) ? <span className="shrink-0 rounded-full bg-[#fdf1dc] px-1.5 text-[10.5px] text-[#9a5b00]">{toReview(sibling)}</span> : null}
                    <Icon d={ICONS.chevronRight} className="h-3 w-3 shrink-0" />
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : null}
        {needsProfileRecovery(account) ? <LinkedAccountRecovery key={account.profileHealth?.recovery?.submittedAt ?? account.id} account={account} admin onChange={next => onChange(next)} /> : null}
        {due ? (
          <div className="flex items-start gap-2 rounded-[12px] border border-[#ecd8a8] bg-[#fff8e8] px-3.5 py-2.5 text-[12.5px] text-[#6b4a05]">
            <Icon d={ICONS.clock} className="mt-0.5 h-4 w-4 shrink-0" />
            {days === undefined ? account.sync.status === "error" ? "The platform has not returned readable statistics yet. Check the connection in Auto-sync above; retries are scheduled automatically. You can add private insights below." : "Waiting for the first automatic reading. Private insights can also be added below." : `Last check-in was ${days} days ago. Creators expect weekly updates.`}
          </div>
        ) : null}

        <section>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <SectionLabel>Latest numbers</SectionLabel>
            {latest ? <span className="text-[11.5px] text-[#7a827c]">{formatDateTime(latest.capturedAt)} · last {latest.periodDays} days</span> : null}
          </div>
          <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              { label: "Followers", value: formatCompact(followers.value), sub: followers.change !== undefined ? `${followers.change >= 0 ? "+" : ""}${formatCompact(followers.change)} vs prev` : "" },
              ...(platform.id === "instagram" ? [
                { label: "Tracked reel views", value: formatCompact(reelViews.value), sub: reelViews.count ? `Counts from ${reelViews.count} tracked reel${reelViews.count === 1 ? "" : "s"}${viewMeasurements.pinned ? ` · ${viewMeasurements.pinned} pinned by team` : ""}` : account.posts.length ? "Instagram has not exposed views for these reels" : "Instagram has not exposed reel links; add one below" },
                { label: "Tracked reel likes", value: formatCompact(reelLikes.value), sub: reelLikes.count ? `Public counts from ${reelLikes.count} tracked posts` : "Read when exposed on public reel pages" },
              ] : []),
              { label: "Reach", value: formatCompact(latest?.reach), sub: "" },
              { label: "Engagement", value: formatPct(engagementRate(latest)), sub: "interactions ÷ reach" },
              earnings
                ? earnings.basis === "views"
                  ? wallet?.walletVerified
                    ? {
                        label: "View earnings",
                        value: rupees(wallet.approved + wallet.pending),
                        sub: `${rupees(wallet.approved)} credited · ${wallet.pending ? `${rupees(wallet.pending)} not yet credited` : "nothing waiting"} · ${"plan" in earnings && earnings.plan ? `Plan: ${shortPlan(earnings.plan)}` : `${earnings.rate} / 1,000 views`}${wallet.missingCounts ? ` · ${wallet.missingCounts} missing counts` : ""}`,
                      }
                    : { label: "Estimated view earnings", value: earnings.earned, sub: `${formatCompact(earnings.approvedViews)} approved views at ${"plan" in earnings && earnings.plan ? `plan ${shortPlan(earnings.plan)}` : `${earnings.rate} / 1,000`}${earnings.unmeasuredApproved ? ` · ${earnings.unmeasuredApproved} missing counts` : ""}${earnings.pending ? ` · ${earnings.pendingValue} in review` : ""}${earnings.unmeasuredPending ? ` · ${earnings.unmeasuredPending} pending counts` : ""}` }
                  : { label: "Approved reels", value: String(earnings.approved), sub: `${earnings.earned} owed at ${earnings.rate}${earnings.pending ? ` · ${earnings.pending} to review` : ""}` }
                : { label: "Approved reels", value: String(countedReels(account.posts, account.linkedAt).filter((p) => p.status === "approved").length), sub: account.payout ? `${account.payout}${account.payoutType ? ` · ${account.payoutType}` : ""}` : "" },
            ].map((item) => (
              <div key={item.label} className="min-w-0 rounded-[10px] border border-[#eef0ec] bg-[#fafbf9] px-3 py-2">
                <dt className="text-[11px] font-medium text-[#8a928c]">{item.label}</dt>
                <dd className="text-[16px] font-semibold tabular-nums text-[#1a201c]">{item.value}</dd>
                {item.sub ? <dd className="break-words text-[10.5px] leading-4 text-[#8a928c]">{item.sub}</dd> : null}
              </div>
            ))}
          </dl>
          {platform.id === "instagram" && viewMeasurements.total > 0 ? <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] leading-5 text-[#616a64]" aria-label="Reel view measurements">
            <span>{viewMeasurements.measured} of {viewMeasurements.total} reels have view counts</span>
            {viewMeasurements.oldestMeasuredAt ? <time dateTime={viewMeasurements.oldestMeasuredAt} title="Oldest view measurement among the tracked reels">Views measured {formatDateTime(viewMeasurements.oldestMeasuredAt)}</time> : null}
            {viewMeasurements.awaiting ? <span className="font-medium text-[#8a5300]">{viewMeasurements.awaiting} awaiting public counts</span> : null}
            {viewMeasurements.undated ? <span>{viewMeasurements.undated} count{viewMeasurements.undated === 1 ? " has" : "s have"} no measurement time</span> : null}
            {viewMeasurements.pinned ? <span className="font-medium text-[#1f5fa8]">{viewMeasurements.pinned} team-set count{viewMeasurements.pinned === 1 ? "" : "s"}; live tracking paused</span> : null}
          </div> : null}
          {platform.id === "instagram" && latest?.note ? <p className="mt-2 text-[11.5px] leading-5 text-[#616a64]">{latest.note}</p> : null}
          {account.snapshots.length > 1 ? (
            <div className="mt-3">
              <div className="mb-2 flex flex-wrap gap-1.5">
                {(["followers", "reach", "impressions", "engagements"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setChartMetric(m)}
                    className={`h-7 rounded-full border px-2.5 text-[11.5px] font-semibold ${chartMetric === m ? "border-[#1f2b24] bg-[#1f2b24] text-white" : "border-[#d9ddd8] bg-white text-[#3b443e]"}`}
                  >
                    {SNAPSHOT_FIELDS.find((f) => f.key === m)?.label}
                  </button>
                ))}
              </div>
              <MetricChart points={metricSeries(account.snapshots, chartMetric, 0, now)} label={chartMetric} format={formatCompact} height={180} zeroBased={chartMetric !== "followers"} />
            </div>
          ) : null}
        </section>

        <CheckInForm key={account.id} account={account} screenshotReader={screenshotReader} onSaved={(snapshot) => onChange({ ...account, snapshots: [...account.snapshots, snapshot].sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt)) })} />

        <section>
          <div className="flex items-center justify-between gap-2">
            <SectionLabel>Reels</SectionLabel>
            {!postEditor ? (
              <button type="button" className={btnGhost} onClick={() => setPostEditor({ post: null })}>
                <Icon d={ICONS.send} />
                Add reel
              </button>
            ) : null}
          </div>
          {postEditor ? (
            <div className="mt-2">
              <PostEditor
                key={postEditor.post?.id ?? "new"}
                account={account}
                editing={postEditor.post}
                screenshotReader={screenshotReader}
                onCancel={() => setPostEditor(null)}
                onSaved={(post) => {
                  onChange({ ...account, posts: [post, ...account.posts.filter((p) => p.id !== post.id && p.url !== post.url)] });
                  setPostEditor(null);
                }}
              />
            </div>
          ) : null}
          {account.posts.length ? (
            <ReelList
              account={account}
              now={now}
              busyId={busy}
              onReview={review}
              onEdit={(post) => setPostEditor({ post })}
              onRemove={async (post, reason, silent) => {
                const outcome = await reelAction<{ post: SocialPost; pendingClaims: number; mailStatus: { sent: boolean } | null }>(post.id, { action: "remove_post", id: post.id, reason: reason.trim() || undefined, silent });
                if ("error" in outcome) return outcome;
                replacePost(outcome.post);
                return { pendingClaims: outcome.pendingClaims ?? 0, emailed: outcome.mailStatus?.sent ?? false };
              }}
              onRestore={async (post) => {
                const outcome = await reelAction<{ post: SocialPost }>(post.id, { action: "restore_post", id: post.id });
                if ("error" in outcome) return outcome;
                replacePost(outcome.post);
                return { ok: true as const };
              }}
              onSetCpm={async (post, input) => {
                const outcome = await reelAction<{ post: SocialPost; wallet?: { walletChangeINR: number; unrecoveredINR: number } }>(post.id, { action: "set_cpm", id: post.id, ...input });
                if ("error" in outcome) return outcome;
                replacePost(outcome.post);
                return { ok: true as const, wallet: outcome.wallet };
              }}
              onSetPayoutBasis={async (post, basis, reason) => {
                const outcome = await reelAction<{ post: SocialPost; wallet?: { walletChangeINR: number; unrecoveredINR: number; clearedCpmINR?: number } }>(post.id, { action: "set_payout_basis", id: post.id, basis, reason });
                if ("error" in outcome) return outcome;
                replacePost(outcome.post);
                return { ok: true as const, wallet: outcome.wallet };
              }}
              onResumeViews={async (post) => {
                const outcome = await reelAction<{ post: SocialPost }>(post.id, { action: "resume_views", id: post.id });
                if ("error" in outcome) return outcome;
                replacePost(outcome.post);
                return { ok: true as const };
              }}
              moveTargets={siblings.map((sibling) => ({ id: sibling.id, label: gigLabel(sibling), status: sibling.status }))}
              onMove={onMoved ? async (post, accountId) => {
                const outcome = await reelAction<{ post: SocialPost; fromAccountId: string; toAccountId: string }>(post.id, { action: "move_post", id: post.id, accountId });
                if ("error" in outcome) return outcome;
                onMoved(outcome.post, outcome.fromAccountId, outcome.toAccountId);
                return { ok: true as const };
              } : undefined}
              locateCounted={locateCounted}
              onOpenAccount={onOpenAccount}
            />
          ) : !postEditor ? (
            <p className="mt-2 rounded-[12px] border border-dashed border-[#e3e5e1] px-3.5 py-3 text-[12.5px] text-[#7a827c]">No reels recorded yet. Add each reel the creator posts with its views and interactions.</p>
          ) : null}
        </section>

        {account.snapshots.length ? (
          <section>
            <div className="flex items-center justify-between gap-2">
              <SectionLabel>Check-in history</SectionLabel>
              <button
                type="button"
                className={`${btnGhost} h-8 px-2.5 text-[12px]`}
                onClick={() => {
                  const header = ["captured_at", "period_days", ...SNAPSHOT_FIELDS.map((f) => f.key), "note"];
                  const escape = (v: unknown) => {
                    const text = v === undefined || v === null ? "" : String(v);
                    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
                  };
                  const rows = account.snapshots.map((snap) => [snap.capturedAt, snap.periodDays, ...SNAPSHOT_FIELDS.map((f) => snap[f.key]), snap.note ?? ""].map(escape).join(","));
                  const blob = new Blob([[header.join(","), ...rows].join("\n")], { type: "text/csv" });
                  const href = URL.createObjectURL(blob);
                  const link = Object.assign(document.createElement("a"), { href, download: `${account.handle}-check-ins.csv` });
                  link.click();
                  URL.revokeObjectURL(href);
                }}
              >
                <Icon d={ICONS.download} className="h-3.5 w-3.5" />
                CSV
              </button>
            </div>
            <div className="mt-2 overflow-x-auto rounded-[12px] border border-[#e3e5e1]">
              <table className="w-full min-w-[640px] text-left text-[12px]">
                <thead className="bg-[#fafbf9] text-[11px] text-[#7a827c]">
                  <tr>
                    <th className="px-3 py-2 font-medium">Captured</th>
                    {SNAPSHOT_FIELDS.map((f) => (
                      <th key={f.key} className="px-2 py-2 text-right font-medium">
                        {f.label.split(" ")[0]}
                      </th>
                    ))}
                    <th className="w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#eef0ec]">
                  {[...account.snapshots].reverse().map((s) => (
                    <tr key={s.id}>
                      <td className="whitespace-nowrap px-3 py-2 text-[#1a201c]" title={s.note || undefined}>
                        {formatDate(s.capturedAt)}
                        <span className="ml-1 text-[#8a928c]">· {s.periodDays}d</span>
                        {s.source !== "manual" ? (
                          <span className={`ml-1.5 rounded-[999px] px-1.5 py-px text-[10px] font-semibold ${(s.source === "api" || s.source === "profile") ? "bg-[#e6f0fb] text-[#1f4a73]" : "bg-[#f3ecfb] text-[#5b3a87]"}`}>
                            {(s.source === "api" || s.source === "profile") ? "Auto" : "Screenshot"}
                          </span>
                        ) : null}
                        {s.note ? <Icon d={ICONS.chat} className="ml-1 inline h-3 w-3 text-[#8a928c]" /> : null}
                      </td>
                      {SNAPSHOT_FIELDS.map((f) => (
                        <td key={f.key} className="px-2 py-2 text-right tabular-nums text-[#3b443e]">
                          {formatCompact(s[f.key])}
                        </td>
                      ))}
                      <td className="px-1 py-1 text-right">
                        <button
                          type="button"
                          className={btnIcon}
                          disabled={busy === s.id}
                          onClick={() => void run(s.id, { action: "delete_snapshot", id: s.id }, () => onChange({ ...account, snapshots: account.snapshots.filter((x) => x.id !== s.id) }))}
                          aria-label={`Delete check-in from ${formatDate(s.capturedAt)}`}
                          title="Delete"
                        >
                          {busy === s.id ? <Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /> : <Icon d={ICONS.x} className="h-3.5 w-3.5" />}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}
      </div>
      {rename ? <RenameAccountDialog account={account} onCancel={() => setRename(false)} onRenamed={(next) => { onChange(next); setRename(false); }} /> : null}
      {reportMissing ? <ConfirmDialog title={`Mark @${account.handle} as missing?`} body="Confirm that you opened the profile and it could not be found. This removes it from Linked and asks the creator to verify or correct it. Saved reels and earnings are retained." confirmLabel="I checked — profile not found" icon={ICONS.alert} busy={busy === "missing"} onCancel={() => setReportMissing(false)} onConfirm={() => { void run<{ account: LinkedSocialAccount }>("missing", { action: "report_missing_profile", accountId: account.id, notFoundConfirmed: true }, payload => { onChange(payload.account); setReportMissing(false); }); }} /> : null}
    </article>
  );
}

export default function LinkedAccountsPanel({ isDesktop, adminId }: { isDesktop: boolean; adminId: string }) {
  const [filter, setFilter] = useState<Filter>(() => readAdminFilter());
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<Error | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const collectionState = useRef({ revision: 0 });
  const activeSync = useRef<object | null>(null);
  useEffect(() => {
    const state = collectionState.current;
    mounted.current = true;
    return () => { mounted.current = false; state.revision++; };
  }, []);
  const invalidateCollectionSync = useCallback(() => {
    // Aborting handles pending reads; the revision also fences a settled response awaiting its continuation.
    collectionState.current.revision++;
    adminSessionCache.invalidate(adminId, LINKED_SYNC_CACHE_KEY);
  }, [adminId]);
  const read = useCallback((signal: AbortSignal, sync = false) => readAdminLinkedAccounts(adminId, signal, sync), [adminId]);
  const resource = useAdminCachedResource<LinkedAccountsData>({
    scope: adminId, key: LINKED_ACCOUNTS_CACHE_KEY, load: read,
    ttlMs: LINKED_ACCOUNTS_FRESH_MS, maxAgeMs: 15 * 60_000, persist: true, validate: isLinkedAccountsData,
  });
  const { refresh: refreshSaved, update: updateSaved } = resource;
  const accounts = resource.data?.accounts ?? null;
  const screenshotReader = resource.data?.screenshotReader ?? false;
  const error = resource.error ?? syncError;
  const loading = resource.refreshing || syncing || resource.loading;

  const syncAccounts = useCallback(async (force = false) => {
    if (!mounted.current || !isCurrentAdminCacheIdentity(adminId) || document.hidden || !navigator.onLine) return;
    const lastAttempt = adminSessionCache.read<{ at: number }>(adminId, LINKED_SYNC_ATTEMPT_KEY, { maxAgeMs: 30 * 60_000, validate: isLinkedSyncAttempt })?.data.at;
    if (!linkedSyncDue(lastAttempt, Date.now(), force)) return;
    adminSessionCache.write(adminId, LINKED_SYNC_ATTEMPT_KEY, { at: Date.now() }, { persist: true });
    const revision = collectionState.current.revision;
    const request = {};
    activeSync.current = request;
    if (mounted.current) { setSyncing(true); setSyncError(null); }
    try {
      const data = await adminSessionCache.load(adminId, LINKED_SYNC_CACHE_KEY, signal => read(signal, true), { force: true, validate: isLinkedAccountsData });
      if (!mounted.current || !isCurrentAdminCacheIdentity(adminId) || revision !== collectionState.current.revision) return;
      // Confirmed sync wins over any older saved-data read still in flight.
      updateSaved(data);
      setNow(Date.now());
    } catch (error) {
      if (mounted.current && isCurrentAdminCacheIdentity(adminId) && revision === collectionState.current.revision && !(error instanceof Error && error.name === "AbortError")) setSyncError(error instanceof Error ? error : new Error("Profile checks couldn't finish. Saved data is still shown."));
    } finally {
      if (activeSync.current === request) {
        activeSync.current = null;
        if (mounted.current && isCurrentAdminCacheIdentity(adminId)) setSyncing(false);
      }
    }
  }, [adminId, read, updateSaved]);
  const refreshVisible = useCallback(async () => {
    if (!navigator.onLine) return;
    const data = await refreshSaved({ force: false });
    if (data && mounted.current) { setNow(Date.now()); void syncAccounts(); }
  }, [refreshSaved, syncAccounts]);
  // Check deadlines frequently; database leases and per-account schedules bound platform traffic.
  useVisibleRefresh(refreshVisible, 30_000);
  useEffect(() => {
    const refresh = () => { void syncAccounts(true); };
    const live = (event: Event) => {
      const kinds = (event as CustomEvent<AdminLiveKind[] | null>).detail;
      if (!kinds) void refreshSaved({ force: false });
      else if (kinds.some(kind => ["gig_applications", "social_account_requests", "linked_social_accounts", "social_account_snapshots", "social_account_posts"].includes(kind))) void refreshSaved({ force: true, afterCurrent: true });
    };
    const online = () => { void refreshVisible(); };
    window.addEventListener("admin-refresh", refresh);
    window.addEventListener("admin-live", live);
    window.addEventListener("online", online);
    return () => {
      window.removeEventListener("admin-refresh", refresh);
      window.removeEventListener("admin-live", live);
      window.removeEventListener("online", online);
    };
  }, [refreshSaved, refreshVisible, syncAccounts]);
  const refreshAll = () => {
    window.dispatchEvent(new Event("admin-linked-accounts-refresh"));
    void syncAccounts(true);
  };

  const counts = useMemo(() => {
    const list = accounts ?? [];
    return {
      all: list.length,
      attention: list.filter(needsProfileRecovery).length,
      due: list.filter((a) => isDue(a, now)).length,
      reels: list.filter((a) => toReview(a) > 0).length,
      twice: list.filter((a) => countedTwice(a) > 0).length,
      active: list.filter((a) => a.status === "active").length,
      paused: list.filter((a) => a.status === "paused").length,
      unlinked: list.filter((a) => a.status === "unlinked").length,
    } satisfies Record<Filter, number>;
  }, [accounts, now]);

  const visible = useMemo(() => {
    const text = query.trim().toLowerCase();
    return (accounts ?? [])
      .filter((a) =>
        filter === "all"
          ? a.status !== "unlinked"
          : filter === "attention"
            ? needsProfileRecovery(a)
          : filter === "due"
            ? isDue(a, now)
            : filter === "reels"
              ? toReview(a) > 0
              : filter === "twice"
                ? countedTwice(a) > 0
                : a.status === filter,
      )
      .filter((a) => !text || [a.handle, a.gigTitle, a.company, a.workerCode, a.platform].some((v) => String(v ?? "").toLowerCase().includes(text)))
      // Most overdue first, so the queue doubles as a to-do list.
      .sort((a, b) => (daysSinceSnapshot(b.snapshots, now) ?? 9999) - (daysSinceSnapshot(a.snapshots, now) ?? 9999));
  }, [accounts, filter, query, now]);

  const selected = visible.find((a) => a.id === selectedId) ?? (isDesktop ? visible[0] : undefined);
  const [removedNotice, setRemovedNotice] = useState<RemovalResult | null>(null);
  const [showRemoved, setShowRemoved] = useState(false);
  const removeFromList = (result: RemovalResult) => {
    window.dispatchEvent(new Event("admin-overview-refresh"));
    invalidateCollectionSync();
    updateSaved(previous => linkedAccountsData({
      accounts: (previous?.accounts ?? accounts ?? []).filter(account => account.id !== result.accountId),
      screenshotReader: previous?.screenshotReader ?? screenshotReader,
    }));
    setSelectedId(null);
    setRemovedNotice(result);
    // The removal reopens the gig's setup: it shows up in Replacement accounts straight away.
    window.dispatchEvent(new Event("admin-linked-accounts-refresh"));
  };
  const update = (next: LinkedSocialAccount) => {
    window.dispatchEvent(new Event("admin-overview-refresh"));
    invalidateCollectionSync();
    updateSaved(previous => linkedAccountsData({
      accounts: (previous?.accounts ?? accounts ?? []).map(account => account.id === next.id ? next : account),
      screenshotReader: previous?.screenshotReader ?? screenshotReader,
    }));
  };

  // The same profile linked to several gigs, and where each reel is counted: one reel counts once.
  const siblingsById = useMemo(() => profileSiblings(accounts ?? []), [accounts]);
  const postHomes = useMemo(() => {
    const homes = new Map<string, LinkedSocialAccount>();
    for (const account of accounts ?? []) for (const post of account.posts) homes.set(post.id, account);
    return homes;
  }, [accounts]);
  const locateCounted = useCallback((postId: string): CountedReelHome | undefined => {
    const home = postHomes.get(postId);
    return home ? { accountId: home.id, label: `@${home.handle} · ${gigLabel(home)}` } : undefined;
  }, [postHomes]);
  const moved = (post: SocialPost, fromId: string, toId: string) => {
    window.dispatchEvent(new Event("admin-overview-refresh"));
    invalidateCollectionSync();
    updateSaved(previous => linkedAccountsData({
      accounts: (previous?.accounts ?? accounts ?? []).map(account =>
        account.id === fromId ? { ...account, posts: account.posts.filter(p => p.id !== post.id) }
        : account.id === toId ? { ...account, posts: [post, ...account.posts.filter(p => p.id !== post.id)] }
        : account),
      screenshotReader: previous?.screenshotReader ?? screenshotReader,
    }));
  };
  const openAccount = (id: string) => {
    // Show it even when the current filter or search would hide it.
    if (!visible.some((account) => account.id === id)) { setFilter("all"); setQuery(""); }
    select(id);
  };

  const select = (id: string) => {
    setSelectedId(id);
    if (!isDesktop) requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight text-[#1a201c] sm:text-[24px]">Linked accounts</h1>
          <p className="mt-1 max-w-[70ch] text-[13px] text-[#616a64]">
            Linked accounts refresh automatically on their own schedules. Track connection health, upcoming retries and the last successful reading. Add private insights from screenshots or check-ins; creators see saved updates in their dashboard.
          </p>
        </div>
        <div className="flex gap-2 self-start sm:self-auto">
          <button type="button" className={btnGhost} onClick={() => setShowRemoved(true)}>
            <Icon d={ICONS.trash} />
            Removed
          </button>
          <button type="button" className={btnGhost} onClick={refreshAll} disabled={loading}>
            {loading ? <Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /> : <Icon d={ICONS.refresh} />}
            Refresh
          </button>
        </div>
      </div>
      {showRemoved ? <RemovedAccountsDialog onClose={() => setShowRemoved(false)} /> : null}
      {removedNotice ? (
        <Banner tone="success" onDismiss={() => setRemovedNotice(null)}>
          Removed @{removedNotice.handle} permanently: {removedNotice.reels} reel{removedNotice.reels === 1 ? "" : "s"} and {removedNotice.checkIns} check-in{removedNotice.checkIns === 1 ? "" : "s"} deleted.
          {" "}₹{Number(removedNotice.creditedINR).toLocaleString("en-IN")} in wallet credits and {removedNotice.claims} claim{removedNotice.claims === 1 ? "" : "s"} kept.
          {removedNotice.blockRelink ? " The handle is blocked from being linked again." : ""}
          {removedNotice.relinkOpened ? " The creator can link a new account from the gig page; it shows up in Account requests for approval." : ""}
          {removedNotice.email?.sent ? ` The creator was emailed at ${removedNotice.email.recipient} with the reason and next steps.` : removedNotice.email ? ` No email went to the creator: ${removedNotice.email.reason ?? "it couldn't be sent."}` : ""}
        </Banner>
      ) : null}

      <AccountRequestsLink />

      <AutoSyncCard adminId={adminId} onChanged={() => {
        invalidateCollectionSync();
        void syncAccounts(true);
      }} />

      {error ? (
        <Banner tone="danger"><div className="flex flex-wrap items-center justify-between gap-3"><span>{(error as Error & { unavailable?: boolean }).unavailable ? "Linked accounts need the latest database update." : error.message}{accounts ? " Saved data is still shown." : ""}</span><button type="button" className="rounded-lg border border-current px-3 py-1.5 font-semibold" onClick={() => { setSyncError(null); void refreshSaved({ force: true }); }}>Retry</button></div></Banner>
      ) : null}

      <div className={`${cardClass} flex flex-col gap-2.5 p-2.5 xl:flex-row xl:items-center`}>
        <div className="dashboard-chip-scroller flex min-w-0 gap-1 overflow-x-auto">
          {FILTERS.filter((f) => !f.hideEmpty || counts[f.id] > 0 || filter === f.id).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => { setFilter(f.id); saveAdminFilter(f.id); }}
              aria-pressed={filter === f.id}
              className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[9px] px-2.5 text-[12.5px] font-semibold transition ${
                filter === f.id ? "bg-[#1f2b24] text-white" : "text-[#4b544e] hover:bg-[#f1f3f0]"
              }`}
            >
              {f.label}
              <span
                className={`rounded-full px-1.5 text-[10.5px] tabular-nums ${filter === f.id ? "bg-white/20" : f.id === "twice" && counts[f.id] ? "bg-[#fdf0ef] text-[#b42318]" : (f.id === "due" || f.id === "reels") && counts[f.id] ? "bg-[#fdf1dc] text-[#9a5b00]" : "bg-[#eef0ed]"}`}
              >
                {accounts === null ? "–" : counts[f.id]}
              </span>
            </button>
          ))}
        </div>
        <label className="relative min-w-0 xl:ml-auto xl:w-64 xl:shrink-0">
          <span className="sr-only">Search accounts</span>
          <Icon d={ICONS.search} className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8a928c]" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search handle, gig, creator" className={`${fieldClass} h-9 pl-8`} />
        </label>
      </div>

      {accounts === null && !error ? (
        <AdminSectionLoading label="Loading saved accounts" />
      ) : accounts && !visible.length ? (
        <EmptyState
          icon={ICONS.user}
          title={accounts.length ? "Nothing matches" : "No linked accounts yet"}
          body={accounts.length ? "Try another filter or search." : "Approve a Content Posting application with a verified account and it appears here."}
        />
      ) : accounts ? (
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,320px)_minmax(0,1fr)] 2xl:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
          <ul
            className={`${cardClass} divide-y divide-[#eef0ec] overflow-hidden xl:sticky xl:top-20 xl:max-h-[calc(100dvh-6rem)] xl:overflow-y-auto xl:overscroll-contain ${
              selected && !isDesktop ? "hidden" : ""
            }`}
          >
            {visible.map((account) => {
              const followers = metricChange(account.snapshots, "followers").value;
              const active = selected?.id === account.id;
              return (
                <li key={account.id}>
                  <button
                    type="button"
                    onClick={() => select(account.id)}
                    aria-current={active ? "true" : undefined}
                    className={`flex w-full items-center gap-3 px-3.5 py-3 text-left transition ${active ? "bg-[#f1f5f0] shadow-[inset_3px_0_0_#1f2b24]" : "hover:bg-[#fafbf9]"}`}
                  >
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[#eef1ed] text-[#2b5d4a]">
                      <PlatformGlyph platform={accountPlatformFor(account.platform)} className="h-4.5 w-4.5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className="truncate text-[13.5px] font-semibold text-[#1a201c]">@{account.handle}</span>
                        <span className="shrink-0 text-[12px] font-semibold tabular-nums text-[#3b443e]">{followers !== undefined ? formatCompact(followers) : "–"}</span>
                      </span>
                      <span className="mt-0.5 flex items-center justify-between gap-2 text-[11.5px]">
                        <span className="truncate text-[#7a827c]">
                          {toReview(account) ? (
                            <span className="mr-1 font-semibold text-[#9a5b00]">{toReview(account)} to review ·</span>
                          ) : null}
                          {account.gigTitle ?? account.gigId}
                        </span>
                        {siblingsById.get(account.id)?.length ? (
                          <span className="shrink-0 rounded-full bg-[#eaf2fb] px-1.5 text-[10.5px] font-semibold text-[#1f4a73]" title="This profile is linked to several gigs; each reel counts once">
                            {(siblingsById.get(account.id)?.length ?? 0) + 1} gigs
                          </span>
                        ) : null}
                        <SocialSyncStatus account={account} now={now} compact />
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div ref={detailRef} className="min-w-0 scroll-mt-20">
            {selected ? (
              <AccountDetail key={selected.id} account={selected} now={now} screenshotReader={screenshotReader} onChange={update} onRemoved={removeFromList} onBack={isDesktop ? undefined : () => setSelectedId(null)} siblings={siblingsById.get(selected.id) ?? []} onOpenAccount={openAccount} onMoved={moved} locateCounted={locateCounted} />
            ) : (
              <p className="hidden rounded-[14px] border border-dashed border-[#e3e5e1] px-4 py-10 text-center text-[13px] text-[#7a827c] xl:block">Select an account to record its numbers.</p>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** The request queues have their own page under Operations; this points there while any of them needs a decision. */
function AccountRequestsLink() {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const load = () => fetch("/api/social-accounts?scope=summary", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((payload) => { if (payload) setCount(Math.max(0, Number(payload.accountRequests) || 0) + Math.max(0, Number(payload.relinksToReview) || 0)); })
      .catch(() => undefined);
    void load();
    window.addEventListener("admin-linked-accounts-refresh", load);
    return () => { controller.abort(); window.removeEventListener("admin-linked-accounts-refresh", load); };
  }, []);
  if (!count) return null;
  return (
    <Link href={adminSectionHref("account-requests")} className={`${cardClass} group flex items-center gap-3 p-3 transition hover:bg-[#fafbf9] sm:p-3.5`}>
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[#fdf1dc] text-[#9a5b00]"><Icon d={ICONS.user} className="h-4 w-4" /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13.5px] font-semibold text-[#1a201c]">{count} account request{count === 1 ? "" : "s"} to review</span>
        <span className="block truncate text-[12px] text-[#7a827c]">Additional and replacement accounts are reviewed in Operations → Account requests.</span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-1 text-[12.5px] font-semibold text-[#2b5d4a]">Open<Icon d={ICONS.chevronRight} className="h-3.5 w-3.5 transition group-hover:translate-x-0.5" /></span>
    </Link>
  );
}
