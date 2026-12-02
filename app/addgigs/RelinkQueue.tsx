"use client";

import { apiFetch as fetch } from "@/lib/api/client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { accountPlatformFor } from "@/lib/accountSetup";
import { RELINK_RISK_LABEL, type RelinkCheck, type RelinkRisk } from "@/lib/accountRelinkChecks";
import type { AdminRelinkItem, RelinkState } from "@/lib/api/accountRelink";
import { REVIEW_TARGET_HOURS } from "@/lib/accountRequests";
import { useAdminCachedResource } from "@/lib/useAdminCachedResource";
import { isCurrentAdminCacheIdentity } from "@/lib/adminCacheIdentity";
import { useVisibleRefresh } from "@/lib/useVisibleRefresh";
import PlatformGlyph from "../dashboard/PlatformGlyph";
import { Banner, ConfirmDialog, CopyButton, ICONS, Icon, Spinner, StatusChip, btnGhost, btnPrimary, cardClass, fieldClass, formatDateTime, formatRelative, type Tone } from "./adminUi";

// Admin: replacement accounts. After the team permanently removes a creator's gig account, the creator stays approved
// and links a fresh one from the gig page. This queue shows who still has to link one, which new accounts are ready
// for review (with automated checks against the removed account), and recent approvals.

type Filter = "review" | "creator" | "approved";
type QueueData = { items: AdminRelinkItem[] };
const ENDPOINT = "/api/admin/social-accounts/relinks";
const REMINDER_HOURS = 24;

const valid = (value: unknown): value is QueueData => {
  const data = value as QueueData | null;
  return !!data && Array.isArray(data.items) && data.items.every((item) => !!item && typeof item.applicationId === "string" && !!item.removed && Array.isArray(item.checks));
};

const RISK_TONE: Record<RelinkRisk, Tone> = { low: "success", medium: "warning", high: "danger", unknown: "neutral" };
const CHECK_TONE: Record<RelinkCheck["status"], string> = { pass: "text-[#226b40]", warn: "text-[#9a5b00]", fail: "text-[#b42318]", pending: "text-[#8a928c]" };
const CHECK_ICON: Record<RelinkCheck["status"], string> = { pass: ICONS.check, warn: ICONS.alert, fail: ICONS.x, pending: ICONS.clock };
const STATE_LABEL: Record<RelinkState, string> = { awaiting: "Not linked yet", review: "To review", changes: "Changes requested", approved: "Approved" };

const CHANGE_TEMPLATES = [
  (i: AdminRelinkItem) => `This looks like the same or a similar account to @${i.removed.handle}. Link a different account, dedicated only to this gig's content.`,
  () => "The account has personal or unrelated posts. Use an account that only carries gig content.",
  (i: AdminRelinkItem) => `Add ${i.account?.verifyCode ?? "your code"} to the bio and keep the profile public so we can verify it.`,
  () => "Set the username, photo and bio the gig brief asks for, then check again.",
];

const hoursSince = (iso: string, now: number) => Math.max(0, (now - Date.parse(iso)) / 3_600_000);
function waitLabel(hours: number) {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))}m`;
  if (hours < 48) return `${Math.round(hours)}h`;
  return `${Math.round(hours / 24)}d`;
}
const isReady = (item: AdminRelinkItem) => item.state === "review" && item.risk === "low";

async function post<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const payload = await res.json().catch(() => null);
  if (!res.ok) throw new Error(payload?.error || "The change couldn't be saved.");
  return payload as T;
}

function Row({ item, now, expanded, onToggle, onDone, onNotice }: {
  item: AdminRelinkItem; now: number; expanded: boolean; onToggle: () => void;
  /** A change went through: re-read the queue. */
  onDone: (linked?: boolean) => void;
  onNotice: (notice: { tone: "success" | "danger"; text: string }) => void;
}) {
  const platform = accountPlatformFor(item.platform);
  const account = item.account;
  const [busy, setBusy] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"approve" | "changes" | null>(null);
  const [note, setNote] = useState("");
  const hours = hoursSince(item.waitingSince, now);
  const overdue = item.state === "review" && hours >= REVIEW_TARGET_HOURS;
  const issues = item.checks.filter((c) => c.status === "fail" || c.status === "warn");
  const hardFail = item.checks.some((c) => c.status === "fail" && (c.id === "distinct" || c.id === "unused"));
  const reminderWait = item.remindedAt ? REMINDER_HOURS - hoursSince(item.remindedAt, now) : 0;

  const run = async (key: string, task: () => Promise<void>) => {
    setBusy(key);
    try {
      await task();
    } catch (error) {
      onNotice({ tone: "danger", text: error instanceof Error ? error.message : "Something went wrong." });
    } finally {
      setBusy(null);
    }
  };
  const mailNote = (mail?: { sent: boolean; recipient?: string | null; reason?: string } | null) =>
    mail ? (mail.sent ? ` ${mail.recipient} was emailed.` : ` The email wasn't sent${mail.reason ? `: ${mail.reason}` : "."}`) : "";
  const approve = () => run("approve", async () => {
    const { mailStatus } = await post<{ mailStatus?: { sent: boolean; recipient?: string; reason?: string } }>({ action: "approve", applicationId: item.applicationId });
    setDialog(null);
    onNotice({ tone: "success", text: `@${account?.handle} approved and linked in place of @${item.removed.handle}.${mailNote(mailStatus)}` });
    onDone(true);
  });
  const changes = () => run("changes", async () => {
    const { mailStatus } = await post<{ mailStatus?: { sent: boolean; recipient?: string; reason?: string } }>({ action: "changes", applicationId: item.applicationId, note: note.trim() });
    setDialog(null);
    setNote("");
    onNotice({ tone: "success", text: `Change request sent for @${account?.handle}.${mailNote(mailStatus)}` });
    onDone();
  });
  const recheck = () => run("recheck", async () => {
    await post({ action: "recheck", applicationId: item.applicationId });
    onDone();
  });
  const remind = () => run("remind", async () => {
    const { mailStatus } = await post<{ mailStatus?: { sent: boolean; recipient?: string; reason?: string } }>({ action: "remind", applicationId: item.applicationId });
    onNotice({ tone: mailStatus?.sent === false ? "danger" : "success", text: `Reminder for ${item.workerName ?? item.workerCode}.${mailNote(mailStatus)}` });
    onDone();
  });

  return (
    <li className={`transition ${expanded ? "bg-[#fafbf9]" : ""}`}>
      <button type="button" onClick={onToggle} aria-expanded={expanded} className="flex w-full items-center gap-3 px-3.5 py-3 text-left hover:bg-[#fafbf9] sm:px-4">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] ${account ? "bg-[#eef1ed] text-[#2b5d4a]" : "bg-[#f6f2e8] text-[#9a5b00]"}`}>
          <PlatformGlyph platform={platform} className="h-4.5 w-4.5" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {account ? (
              <span className="truncate text-[13.5px] font-semibold text-[#1a201c]">
                @{account.handle} <span className="font-normal text-[#8a928c]">replacing</span> <span className="text-[#7a827c] line-through decoration-[#c9cec7]">@{item.removed.handle}</span>
              </span>
            ) : (
              <span className="truncate text-[13.5px] font-semibold text-[#1a201c]">
                Replacing <span className="text-[#7a827c] line-through decoration-[#c9cec7]">@{item.removed.handle}</span>
              </span>
            )}
            {account && item.state !== "approved" ? <StatusChip tone={RISK_TONE[item.risk]} label={RELINK_RISK_LABEL[item.risk]} /> : <StatusChip tone={item.state === "approved" ? "success" : item.state === "changes" ? "warning" : "neutral"} label={STATE_LABEL[item.state]} />}
            {item.removedHandles.length > 1 ? <span className="text-[11px] font-semibold text-[#9a5b00]">{item.removedHandles.length} removals</span> : null}
          </span>
          <span className="mt-0.5 block truncate text-[11.5px] text-[#7a827c]">
            {item.workerName ?? item.workerCode} · {item.gigTitle}
            {issues.length && item.state !== "approved" ? <span className="text-[#9a5b00]"> · {issues.map((c) => c.label.toLowerCase()).join(", ")}</span> : null}
          </span>
        </span>
        <span className="shrink-0 text-right">
          <span className={`block text-[12.5px] font-semibold tabular-nums ${overdue ? "text-[#b42318]" : "text-[#3b443e]"}`}>{item.state === "approved" ? formatRelative(item.waitingSince) : waitLabel(hours)}</span>
          <span className="block text-[10.5px] text-[#8a928c]">{item.state === "review" ? "waiting" : item.state === "approved" ? "approved" : item.state === "changes" ? "on creator" : "since removal"}</span>
        </span>
        <Icon d={expanded ? ICONS.chevronDown : ICONS.chevronRight} className="h-4 w-4 shrink-0 text-[#a3aaa4]" />
      </button>

      {expanded ? (
        <div className="space-y-3 px-3.5 pb-4 sm:px-4">
          <div className={`grid gap-3 ${account ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
            {account ? (
              <div className="rounded-[12px] border border-[#e3e5e1] bg-white p-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[12px] font-semibold text-[#3b443e]">Automated checks</p>
                  {item.state !== "approved" ? (
                    <button type="button" className="text-[11.5px] font-semibold text-[#2b5d4a] hover:underline disabled:opacity-50" onClick={() => void recheck()} disabled={busy !== null}>
                      {busy === "recheck" ? "Reading bio…" : "Read bio again"}
                    </button>
                  ) : null}
                </div>
                <ul className="mt-2 space-y-1.5">
                  {item.checks.map((check) => (
                    <li key={check.id} className="flex items-start gap-2 text-[12px]">
                      <Icon d={CHECK_ICON[check.status]} className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${CHECK_TONE[check.status]}`} />
                      <span className="min-w-0"><span className="font-semibold text-[#1a201c]">{check.label}</span><span className="text-[#616a64]"> · {check.detail}</span></span>
                    </li>
                  ))}
                </ul>
                {account.checkedAt ? <p className="mt-2 text-[11px] text-[#8a928c]">Bio read {formatRelative(account.checkedAt)}</p> : null}
              </div>
            ) : null}

            {account ? (
              <div className="rounded-[12px] border border-[#e3e5e1] bg-white p-3">
                <p className="text-[12px] font-semibold text-[#3b443e]">New account</p>
                <dl className="mt-2 space-y-1.5 text-[12px]">
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#7a827c]">Profile</dt>
                    <dd className="min-w-0 truncate">
                      <a href={account.profileUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-semibold text-[#1f5fa8] hover:underline">
                        Open @{account.handle} <Icon d={ICONS.open} className="h-3 w-3" />
                      </a>
                    </dd>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#7a827c]">Code</dt>
                    <dd className="flex items-center gap-1.5"><span className="font-mono font-semibold text-[#1a201c]">{account.verifyCode}</span><CopyButton value={account.verifyCode} /></dd>
                  </div>
                  {account.followers !== undefined || account.posts !== undefined ? (
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[#7a827c]">Profile</dt>
                      <dd className="font-medium tabular-nums text-[#1a201c]">
                        {[account.followers !== undefined ? `${account.followers.toLocaleString("en-IN")} followers` : null, account.posts !== undefined ? `${account.posts.toLocaleString("en-IN")} posts` : null, account.isPrivate ? "private" : null].filter(Boolean).join(" · ")}
                      </dd>
                    </div>
                  ) : null}
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[#7a827c]">Sent</dt>
                    <dd className="text-[#1a201c]">{formatDateTime(account.submittedAt)}{account.revision > 1 ? ` · revision ${account.revision}` : ""}</dd>
                  </div>
                </dl>
                {account.notes ? <p className="mt-2 rounded-[8px] bg-[#f7f8f6] px-2.5 py-1.5 text-[12px] text-[#3b443e]">“{account.notes}”</p> : null}
                {item.state === "changes" && account.reviewNote ? <p className="mt-2 rounded-[8px] bg-[#fff8e8] px-2.5 py-1.5 text-[12px] text-[#6b4a05]">Asked: {account.reviewNote}</p> : null}
              </div>
            ) : null}

            <div className="rounded-[12px] border border-[#f0d3cf] bg-[#fdf8f7] p-3">
              <p className="text-[12px] font-semibold text-[#3b443e]">Removed account</p>
              <p className="mt-2 text-[12px] leading-5 text-[#3b443e]">{item.removed.headline}</p>
              <p className="mt-1.5 text-[11.5px] text-[#7a827c]">
                Removed {formatDateTime(item.removed.removedAt)} · {item.removed.blockRelink ? "handle blocked" : "handle not blocked"}
              </p>
              {item.removedHandles.length > 1 ? <p className="mt-1 text-[11.5px] font-medium text-[#9a5b00]">Removed {item.removedHandles.length} times on this gig: {Object.entries(item.removedHandles.reduce<Record<string, number>>((acc, h) => ({ ...acc, [`@${h}`]: (acc[`@${h}`] ?? 0) + 1 }), {})).map(([h, n]) => (n > 1 ? `${h} ×${n}` : h)).join(", ")}</p> : null}
            </div>

            {!account ? (
              <div className="rounded-[12px] border border-[#e3e5e1] bg-white p-3">
                <p className="text-[12px] font-semibold text-[#3b443e]">Creator</p>
                <p className="mt-2 text-[12px] leading-5 text-[#3b443e]">
                  Still approved for {item.gigTitle}. Their gig page asks for a fresh {platform.label} account; nothing is tracked or paid until one is approved here.
                </p>
                <p className="mt-1.5 text-[11.5px] text-[#7a827c]">{item.remindedAt ? `Last reminded ${formatRelative(item.remindedAt)}` : "Not reminded yet"} · {item.workerCode}</p>
              </div>
            ) : null}
          </div>

          {item.state === "review" ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-[11.5px] text-[#7a827c]">
                {hardFail ? "Fix the failed checks first: this account can't replace the removed one as it is." : isReady(item) ? "All checks pass. Open the profile to confirm it only carries gig content, then approve." : "Open the profile and confirm the flagged checks yourself before approving."}
              </p>
              <div className="flex flex-wrap gap-2 sm:justify-end">
                <button type="button" className={btnGhost} onClick={() => setDialog("changes")} disabled={busy !== null}>
                  <Icon d={ICONS.chat} />Request changes
                </button>
                <button type="button" className={btnPrimary} onClick={() => (isReady(item) ? void approve() : setDialog("approve"))} disabled={busy !== null || hardFail} title={hardFail ? "This account fails a required check." : undefined}>
                  {busy === "approve" ? <Spinner /> : <Icon d={ICONS.check} />}Approve and link
                </button>
              </div>
            </div>
          ) : item.state === "awaiting" || item.state === "changes" ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-[11.5px] text-[#7a827c]">
                {reminderWait > 0 ? `You can remind them again in ${Math.ceil(reminderWait)}h.` : item.state === "changes" ? "The email repeats your note with a link to update the account." : "The email has their bio code and a link straight to the gig's account setup."}
              </p>
              <button type="button" className={btnGhost} onClick={() => void remind()} disabled={busy !== null || reminderWait > 0}>
                {busy === "remind" ? <Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /> : <Icon d={ICONS.send} />}Remind creator
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {dialog ? (
        <ConfirmDialog
          title={dialog === "approve" ? `Approve @${account?.handle}?` : "Ask for changes"}
          body={dialog === "approve"
            ? `Checks flagged: ${issues.map((c) => c.label.toLowerCase()).join(", ") || "nothing conclusive yet"}. Only approve if you've opened the profile and it's a different account, dedicated to gig content.`
            : "The creator gets an email with your note and can update the account from the gig page."}
          confirmLabel={dialog === "approve" ? "Approve and link" : "Send to creator"}
          tone="primary"
          icon={dialog === "approve" ? ICONS.check : ICONS.send}
          busy={busy === dialog}
          onCancel={() => setDialog(null)}
          onConfirm={() => void (dialog === "approve" ? approve() : note.trim().length >= 5 ? changes() : onNotice({ tone: "danger", text: "Write a short note for the creator first." }))}
        >
          {dialog === "changes" ? (
            <div className="mt-4 space-y-2">
              <div className="flex flex-wrap gap-1.5">
                {CHANGE_TEMPLATES.map((template, index) => {
                  const text = template(item);
                  return (
                    <button key={index} type="button" onClick={() => setNote(text)} className="rounded-full border border-[#e3e5e1] px-2.5 py-1 text-left text-[11.5px] text-[#3b443e] hover:bg-[#f7f8f6]">
                      {text.length > 56 ? `${text.slice(0, 54)}…` : text}
                    </button>
                  );
                })}
              </div>
              <label className="block">
                <span className="sr-only">Note to the creator</span>
                <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={3} placeholder="Note to the creator (required)" className={`${fieldClass} border-[#d9ddd8] py-2`} />
              </label>
            </div>
          ) : null}
        </ConfirmDialog>
      ) : null}
    </li>
  );
}

export default function RelinkQueue({ adminId, onLinked }: { adminId: string; onLinked?: () => void }) {
  const [notice, setNotice] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const [filter, setFilter] = useState<Filter>("review");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const read = useCallback(async (signal: AbortSignal): Promise<QueueData> => {
    const res = await fetch(ENDPOINT, { signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) });
    const payload = await res.json().catch(() => null);
    if ((res.status === 401 || res.status === 403) && !signal.aborted && isCurrentAdminCacheIdentity(adminId)) window.dispatchEvent(new Event("admin-auth-invalidated"));
    if (!res.ok || !valid(payload)) throw new Error(payload?.error || "Replacement accounts couldn't be loaded.");
    return payload;
  }, [adminId]);
  const resource = useAdminCachedResource<QueueData>({ scope: adminId, key: "relink-queue", load: read, ttlMs: 10_000, maxAgeMs: 5 * 60_000, persist: false, validate: valid });
  const { refresh } = resource;
  const items = resource.data?.items ?? null;
  const error = resource.error?.message ?? null;

  const poll = useCallback(async () => {
    if (!navigator.onLine) return;
    await refresh({ force: false });
    setNow(Date.now());
  }, [refresh]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (timer !== undefined) return;
      timer = setTimeout(() => { timer = undefined; void refresh({ afterCurrent: true }); }, 100);
    };
    // A creator linking, editing or a bio check landing all change the application row.
    const onLive = (event: Event) => {
      const kinds = (event as CustomEvent<string[] | null>).detail;
      if ((!kinds || kinds.includes("gig_applications") || kinds.includes("linked_social_accounts")) && !document.hidden && navigator.onLine) schedule();
    };
    window.addEventListener("admin-live", onLive);
    window.addEventListener("admin-refresh", schedule);
    window.addEventListener("admin-linked-accounts-refresh", schedule);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("admin-live", onLive);
      window.removeEventListener("admin-refresh", schedule);
      window.removeEventListener("admin-linked-accounts-refresh", schedule);
    };
  }, [refresh]);
  useVisibleRefresh(poll, adminId ? 15_000 : null);

  const groups = useMemo(() => {
    const list = items ?? [];
    return {
      review: list.filter((i) => i.state === "review").sort((a, b) => Number(isReady(b)) - Number(isReady(a)) || Date.parse(a.waitingSince) - Date.parse(b.waitingSince)),
      creator: list.filter((i) => i.state === "awaiting" || i.state === "changes").sort((a, b) => Date.parse(a.waitingSince) - Date.parse(b.waitingSince)),
      approved: list.filter((i) => i.state === "approved").sort((a, b) => Date.parse(b.waitingSince) - Date.parse(a.waitingSince)),
    };
  }, [items]);
  const stats = useMemo(() => ({
    ready: groups.review.filter(isReady).length,
    overdue: groups.review.filter((i) => hoursSince(i.waitingSince, now) >= REVIEW_TARGET_HOURS).length,
    stale: groups.creator.filter((i) => hoursSince(i.waitingSince, now) >= 72).length,
  }), [groups, now]);

  // Show the review tab while there's work in it; otherwise land on whatever has items.
  const shown: Filter = groups[filter].length || filter === "review" ? filter : "review";
  if (items && !items.length && !error) return null;
  const visible = groups[shown];
  const done = (linked?: boolean) => {
    void refresh({ force: true });
    setNow(Date.now());
    if (linked) onLinked?.();
  };

  return (
    <section className={`${cardClass} overflow-hidden`} aria-labelledby="relink-queue-title">
      <div className="flex flex-col gap-3 border-b border-[#eef0ec] p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-4">
        <div className="min-w-0">
          <h2 id="relink-queue-title" className="text-[15px] font-semibold text-[#1a201c]">Replacement accounts</h2>
          <p className="mt-0.5 text-[12.5px] text-[#616a64]">
            {groups.review.length
              ? `${groups.review.length} new account${groups.review.length === 1 ? "" : "s"} to approve · ${stats.ready} ready${stats.overdue ? ` · ${stats.overdue} over ${REVIEW_TARGET_HOURS}h` : ""}`
              : "No new accounts waiting for review."}
            {groups.creator.length ? ` · ${groups.creator.length} creator${groups.creator.length === 1 ? "" : "s"} yet to link one${stats.stale ? ` (${stats.stale} for 3+ days)` : ""}` : ""}
          </p>
        </div>
        <div className="dashboard-chip-scroller flex gap-1 overflow-x-auto">
          {([{ id: "review", label: "To approve" }, { id: "creator", label: "Waiting on creator" }, { id: "approved", label: "Approved" }] as const).map((f) => (
            <button key={f.id} type="button" onClick={() => setFilter(f.id)} aria-pressed={shown === f.id}
              className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[9px] px-2.5 text-[12.5px] font-semibold transition ${shown === f.id ? "bg-[#1f2b24] text-white" : "text-[#4b544e] hover:bg-[#f1f3f0]"}`}>
              {f.label}
              <span className={`rounded-full px-1.5 text-[10.5px] tabular-nums ${shown === f.id ? "bg-white/20" : f.id === "review" && groups.review.length ? "bg-[#fdf1dc] text-[#9a5b00]" : "bg-[#eef0ed]"}`}>{groups[f.id].length}</span>
            </button>
          ))}
        </div>
      </div>

      {notice ? <div className="px-3.5 pt-3 sm:px-4"><Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner></div> : null}
      {error ? <div className="px-3.5 pt-3 sm:px-4"><Banner tone="danger">{error} <button type="button" onClick={() => void refresh()} className="font-semibold underline underline-offset-2">Try again</button></Banner></div> : null}

      {items === null && !error ? (
        <div className="grid place-items-center py-8"><Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /></div>
      ) : items === null ? null : visible.length ? (
        <ul className="divide-y divide-[#eef0ec]">
          {visible.map((item, index) => (
            <Divided key={item.applicationId} label={shown === "review" ? (index === 0 && isReady(item) ? "Ready to approve · every check passes" : index === stats.ready ? "Needs a closer look" : null) : null}>
              <Row item={item} now={now} expanded={expanded === item.applicationId} onToggle={() => setExpanded((id) => (id === item.applicationId ? null : item.applicationId))} onDone={done} onNotice={setNotice} />
            </Divided>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-6 text-center text-[12.5px] text-[#7a827c]">{shown === "review" ? "Nothing to approve. New accounts appear here as soon as creators link them." : shown === "creator" ? "Every creator has linked a new account." : "No replacements approved in the last 30 days."}</p>
      )}
    </section>
  );
}

function Divided({ label, children }: { label: string | null; children: React.ReactNode }) {
  return (
    <>
      {label ? <li className={`px-4 py-1.5 text-[11px] font-semibold uppercase tracking-[0.04em] ${label.startsWith("Ready") ? "bg-[#f4f9f2] text-[#226b40]" : "bg-[#fafbf9] text-[#7a827c]"}`}>{label}</li> : null}
      {children}
    </>
  );
}
