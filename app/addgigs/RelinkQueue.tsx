"use client";

import { apiFetch as fetch } from "@/lib/api/client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { accountPlatformFor } from "@/lib/accountSetup";
import { RELINK_RISK_LABEL, type RelinkCheck, type RelinkRisk } from "@/lib/accountRelinkChecks";
import { rejectReason, type RelinkRejectMode } from "@/lib/relinkRejection";
import RelinkRejectDialog from "./RelinkRejectDialog";
import type { AdminRelinkItem, RelinkState } from "@/lib/api/accountRelink";
import { REVIEW_TARGET_HOURS } from "@/lib/accountRequests";
import { useAdminCachedResource } from "@/lib/useAdminCachedResource";
import { isCurrentAdminCacheIdentity } from "@/lib/adminCacheIdentity";
import { useVisibleRefresh } from "@/lib/useVisibleRefresh";
import PlatformGlyph from "../dashboard/PlatformGlyph";
import { WEEK_MS, matchesQuery, type QueueCounts, type QueueStage } from "./accountQueueTypes";
import { Banner, ConfirmDialog, CopyButton, ICONS, Icon, Spinner, StatusChip, btnDanger, btnGhost, btnPrimary, cardClass, fieldClass, formatDateTime, formatRelative, type Tone } from "./adminUi";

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
const handleKey = (handle: string) => handle.trim().replace(/^@+/, "").toLowerCase();
/** How often the latest removed handle was removed from this gig. */
const sameHandleRemovals = (item: AdminRelinkItem) => item.removedHandles.filter((h) => handleKey(h) === handleKey(item.removed.handle)).length || 1;
/** What the creator is asked for on their gig page: a fresh account once the handle is blocked or removed repeatedly. */
const needsFresh = (item: AdminRelinkItem) => item.removed.blockRelink || sameHandleRemovals(item) > 1;
const canRemind = (item: AdminRelinkItem, now: number) => (item.state === "awaiting" || item.state === "changes") && (!item.remindedAt || hoursSince(item.remindedAt, now) >= REMINDER_HOURS);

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
  const [rejecting, setRejecting] = useState<RelinkRejectMode | null>(null);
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
  const reject = (mode: RelinkRejectMode, reason: string, note: string) => run("reject", async () => {
    const { mailStatus } = await post<{ mailStatus?: { sent: boolean; recipient?: string; reason?: string } }>({ action: "reject", applicationId: item.applicationId, mode, reason, note: note.trim() || undefined });
    setRejecting(null);
    onNotice({
      tone: "success",
      text: mode === "gig"
        ? `${item.workerName ?? item.workerCode}'s approval for ${item.gigTitle} has ended.${mailNote(mailStatus)}`
        : `@${account?.handle} turned down. ${item.workerName ?? item.workerCode} stays approved and can link a different account.${mailNote(mailStatus)}`,
    });
    onDone();
  });
  const remind = () => run("remind", async () => {
    const { mailStatus } = await post<{ mailStatus?: { sent: boolean; recipient?: string; reason?: string } }>({ action: "remind", applicationId: item.applicationId });
    onNotice({ tone: mailStatus?.sent === false ? "danger" : "success", text: `Reminder for ${item.workerName ?? item.workerCode}.${mailNote(mailStatus)}` });
    onDone();
  });

  return (
    <li className={`transition ${expanded ? "bg-[#fafbf9]" : ""}`}>
      <button type="button" onClick={onToggle} aria-expanded={expanded} className="flex w-full items-center gap-2.5 px-3.5 py-3 text-left hover:bg-[#fafbf9] sm:gap-3 sm:px-4">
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
            {item.removed.blockRelink ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-[#fdf0ef] px-1.5 py-px text-[10.5px] font-semibold text-[#b42318]"><Icon d={ICONS.lock} className="h-2.5 w-2.5" />Blocked</span>
            ) : null}
            {sameHandleRemovals(item) > 1 ? <span className="rounded-full bg-[#fbe7c2] px-1.5 py-px text-[10.5px] font-semibold text-[#7a4a0c]">Removed {sameHandleRemovals(item)}×</span> : item.removedHandles.length > 1 ? <span className="rounded-full bg-[#fbe7c2] px-1.5 py-px text-[10.5px] font-semibold text-[#7a4a0c]">{item.removedHandles.length} removals</span> : null}
          </span>
          <span className="mt-0.5 block truncate text-[11.5px] text-[#7a827c]">
            {item.workerName ?? item.workerCode} · {item.gigTitle}
            {issues.length && item.state !== "approved" ? <span className="text-[#9a5b00]"> · {issues.map((c) => c.label.toLowerCase()).join(", ")}</span> : null}
            {!account && item.remindedAt ? <span className="hidden sm:inline"> · reminded {formatRelative(item.remindedAt)}</span> : null}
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
          <div className={`grid gap-3 ${account ? "md:grid-cols-2 xl:grid-cols-3" : "md:grid-cols-2"}`}>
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
              <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11.5px] text-[#7a827c]">
                <span>Removed {formatDateTime(item.removed.removedAt)}</span>
                <span aria-hidden="true">·</span>
                {item.removed.blockRelink
                  ? <span className="inline-flex items-center gap-1 font-semibold text-[#b42318]"><Icon d={ICONS.lock} className="h-3 w-3" />Blocked from relinking</span>
                  : <span>Not blocked</span>}
              </p>
              {item.rejected.length ? (
                <div className="mt-2 border-t border-[#f0d3cf] pt-2">
                  <p className="text-[11.5px] font-semibold text-[#3b443e]">Turned down before</p>
                  <ul className="mt-1 space-y-1">
                    {item.rejected.slice().reverse().map((r) => (
                      <li key={r.handle + r.rejectedAt} className="text-[11.5px] leading-4 text-[#616a64]">
                        <span className="font-semibold text-[#1a201c]">@{r.handle}</span> · {rejectReason(r.reason).label} · {formatRelative(r.rejectedAt)}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {item.removedHandles.length > 1 ? <p className="mt-1 text-[11.5px] font-medium text-[#9a5b00]">Removed {item.removedHandles.length} times on this gig: {Object.entries(item.removedHandles.reduce<Record<string, number>>((acc, h) => ({ ...acc, [`@${h}`]: (acc[`@${h}`] ?? 0) + 1 }), {})).map(([h, n]) => (n > 1 ? `${h} ×${n}` : h)).join(", ")}</p> : null}
            </div>

            {!account ? (
              <div className="rounded-[12px] border border-[#e3e5e1] bg-white p-3">
                <p className="text-[12px] font-semibold text-[#3b443e]">Creator</p>
                <p className="mt-2 text-[12px] leading-5 text-[#3b443e]">
                  Still approved for {item.gigTitle}. Their Linked page, Jobs card and gig page ask for {needsFresh(item) ? "a fresh" : "a new"} {platform.label} account{item.removed.blockRelink ? `, and @${item.removed.handle} is refused if they try it again` : ""}. Nothing is tracked or paid until one is approved here.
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
              <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:justify-end">
                <button type="button" className={btnDanger} onClick={() => setRejecting("account")} disabled={busy !== null}>
                  <Icon d={ICONS.x} />Reject
                </button>
                <button type="button" className={btnGhost} onClick={() => setDialog("changes")} disabled={busy !== null}>
                  <Icon d={ICONS.chat} />Request changes
                </button>
                <button type="button" className={`${btnPrimary} col-span-2 sm:col-span-1`} onClick={() => (isReady(item) ? void approve() : setDialog("approve"))} disabled={busy !== null || hardFail} title={hardFail ? "This account fails a required check." : undefined}>
                  {busy === "approve" ? <Spinner /> : <Icon d={ICONS.check} />}Approve and link
                </button>
              </div>
            </div>
          ) : item.state === "awaiting" || item.state === "changes" ? (
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-[11.5px] text-[#7a827c]">
                {reminderWait > 0 ? `You can remind them again in ${Math.ceil(reminderWait)}h.` : item.state === "changes" ? "The email repeats your note with a link to update the account." : "The email has their bio code and a link straight to the gig's account setup."}
              </p>
              <div className="flex flex-wrap gap-2 sm:justify-end">
                <button type="button" className={btnDanger} onClick={() => setRejecting("gig")} disabled={busy !== null}>
                  <Icon d={ICONS.x} />End approval
                </button>
                <button type="button" className={btnGhost} onClick={() => void remind()} disabled={busy !== null || reminderWait > 0}>
                  {busy === "remind" ? <Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /> : <Icon d={ICONS.send} />}Remind creator
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {rejecting ? (
        <RelinkRejectDialog
          who={item.workerName ?? item.workerCode}
          gigTitle={item.gigTitle}
          removedHandle={item.removed.handle}
          newHandle={account?.handle ?? null}
          removals={item.removedHandles.length}
          rejectedBefore={item.rejected.length}
          checks={item.checks}
          initialMode={rejecting}
          canRejectAccount={!!account && item.state !== "approved"}
          busy={busy === "reject"}
          onCancel={() => setRejecting(null)}
          onConfirm={(mode, reason, note) => void reject(mode, reason, note)}
        />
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
                    <button key={index} type="button" onClick={() => setNote(text)} className="rounded-[999px] border border-[#e3e5e1] px-2.5 py-1 text-left text-[11.5px] text-[#3b443e] hover:bg-[#f7f8f6]">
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

export default function RelinkQueue({ adminId, onLinked, alwaysShow = false, onCounts, stage, query = "", embedded = false }: {
  adminId: string; onLinked?: () => void;
  /** On its own page the queue stays visible (with an empty state) even with nothing in it. */
  alwaysShow?: boolean;
  onCounts?: (counts: QueueCounts) => void;
  /** Controlled by the page: which stage to list. */
  stage?: QueueStage;
  /** Page search: creator, handle, gig. */
  query?: string;
  /** Inside the Account requests page: no tabs or tiles of its own, and nothing rendered when no row matches. */
  embedded?: boolean;
}) {
  const [notice, setNotice] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  // null: follow the work (the first tab with items); a click pins the tab.
  const [filter, setFilter] = useState<Filter | null>(null);
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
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

  const remindable = useMemo(() => groups.creator.filter((i) => canRemind(i, now)), [groups, now]);
  // Land on the first tab with work in it, so an empty "To approve" never hides creators who need a nudge.
  const shown: Filter = stage ? (stage === "done" ? "approved" : stage) : filter ?? (groups.review.length ? "review" : groups.creator.length ? "creator" : groups.approved.length ? "approved" : "review");
  const matching = useMemo(
    () => groups[shown].filter((i) => matchesQuery(query, [i.account?.handle, i.removed.handle, ...i.removedHandles, i.workerName, i.workerCode, i.gigTitle, i.company, i.platform])),
    [groups, shown, query],
  );
  useEffect(() => {
    onCounts?.({
      review: groups.review.length,
      creator: groups.creator.length,
      doneWeek: groups.approved.filter((i) => now - Date.parse(i.waitingSince) < WEEK_MS).length,
      overdue: stats.overdue,
      oldestHours: groups.review.reduce((max, i) => Math.max(max, hoursSince(i.waitingSince, now)), 0),
      remindable: remindable.length,
      matches: matching.length,
      loaded: items !== null,
    });
  }, [groups, stats.overdue, items, onCounts, remindable.length, matching.length, now]);
  const remindAll = async () => {
    const targets = remindable;
    if (!targets.length || bulk) return;
    setBulk({ done: 0, total: targets.length });
    let sent = 0;
    const failed: string[] = [];
    for (const item of targets) {
      try {
        const { mailStatus } = await post<{ mailStatus?: { sent: boolean } }>({ action: "remind", applicationId: item.applicationId });
        if (mailStatus?.sent === false) failed.push(item.workerName ?? item.workerCode);
        else sent += 1;
      } catch {
        failed.push(item.workerName ?? item.workerCode);
      }
      setBulk((current) => (current ? { ...current, done: current.done + 1 } : current));
    }
    setBulk(null);
    setNotice(failed.length
      ? { tone: "danger", text: `${sent} reminder${sent === 1 ? "" : "s"} sent. Not sent to ${failed.join(", ")}.` }
      : { tone: "success", text: `${sent} creator${sent === 1 ? "" : "s"} reminded to link a new account.` });
    void refresh({ force: true });
    setNow(Date.now());
  };
  if (items && !items.length && !error && !alwaysShow) return null;
  if (embedded && !error && !notice && (items === null || !matching.length)) return null;
  const visible = matching;
  const done = (linked?: boolean) => {
    void refresh({ force: true });
    setNow(Date.now());
    if (linked) onLinked?.();
  };

  return (
    <section className={`${cardClass} overflow-hidden`} aria-labelledby="relink-queue-title">
      <div className="@container border-b border-[#eef0ec]">
        <div className="flex flex-col gap-3 p-3.5 sm:p-4 @3xl:flex-row @3xl:items-center @3xl:justify-between">
          <div className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[#f6f2e8] text-[#9a5b00]">
              <Icon d={ICONS.refresh} className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 id="relink-queue-title" className="text-[15px] font-semibold text-[#1a201c]">Replacement accounts</h2>
              <p className="mt-0.5 text-[12.5px] leading-5 text-[#616a64]">
                {embedded
                  ? shown === "review"
                    ? `${visible.length} new account${visible.length === 1 ? "" : "s"} to approve${stats.ready ? ` · ${stats.ready} ready` : ""}${stats.overdue ? ` · ${stats.overdue} over ${REVIEW_TARGET_HOURS}h` : ""}`
                    : shown === "creator" ? `${visible.length} creator${visible.length === 1 ? " hasn't" : "s haven't"} linked a replacement yet` : `${visible.length} approved in the last 30 days`
                  : groups.review.length
                  ? `${groups.review.length} new account${groups.review.length === 1 ? "" : "s"} to approve${stats.ready ? `, ${stats.ready} ready` : ""}.`
                  : groups.creator.length
                    ? `Nothing to approve. ${groups.creator.length} creator${groups.creator.length === 1 ? " hasn't" : "s haven't"} linked a replacement yet.`
                    : "Creators whose account was removed link a fresh one here for approval."}
              </p>
            </div>
          </div>
          <div role="tablist" aria-label="Replacement accounts" hidden={embedded} className="dashboard-chip-scroller -mx-3.5 flex gap-1 overflow-x-auto px-3.5 sm:-mx-4 sm:px-4 @3xl:mx-0 @3xl:px-0">
            {([{ id: "review", label: "To approve" }, { id: "creator", label: "Waiting on creator" }, { id: "approved", label: "Approved" }] as const).map((f) => (
              <button key={f.id} type="button" role="tab" onClick={() => setFilter(f.id)} aria-selected={shown === f.id}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[9px] px-2.5 text-[12.5px] font-semibold transition ${shown === f.id ? "bg-[#1f2b24] text-white" : "text-[#4b544e] hover:bg-[#f1f3f0]"}`}>
                {f.label}
                <span className={`rounded-full px-1.5 text-[10.5px] tabular-nums ${shown === f.id ? "bg-white/20" : (f.id === "review" || f.id === "creator") && groups[f.id].length ? "bg-[#fdf1dc] text-[#9a5b00]" : "bg-[#eef0ed]"}`}>{groups[f.id].length}</span>
              </button>
            ))}
          </div>
        </div>
        {items?.length && !embedded ? (
          <dl className="grid grid-cols-2 border-t border-[#eef0ec] @2xl:grid-cols-4">
            {[
              { label: "To approve", value: groups.review.length, hint: stats.overdue ? `${stats.overdue} over ${REVIEW_TARGET_HOURS}h` : stats.ready ? `${stats.ready} ready` : "Queue clear", tone: stats.overdue ? "text-[#b42318]" : "text-[#1a201c]" },
              { label: "Waiting on creator", value: groups.creator.length, hint: stats.stale ? `${stats.stale} for 3+ days` : remindable.length ? `${remindable.length} can be reminded` : groups.creator.length ? "All reminded today" : "None", tone: stats.stale ? "text-[#9a5b00]" : "text-[#1a201c]" },
              { label: "Blocked handles", value: (items ?? []).filter((i) => i.state !== "approved" && i.removed.blockRelink).length, hint: "Can't be relinked", tone: "text-[#1a201c]" },
              { label: "Approved · 30 days", value: groups.approved.length, hint: groups.approved[0] ? `Last ${formatRelative(groups.approved[0].waitingSince)}` : "None yet", tone: "text-[#1a201c]" },
            ].map((tile, index) => (
              <div key={tile.label} className={`min-w-0 px-3.5 py-2.5 sm:px-4 ${index % 2 ? "border-l border-[#eef0ec]" : ""} ${index >= 2 ? "border-t border-[#eef0ec] @2xl:border-t-0" : ""} ${index === 2 ? "@2xl:border-l" : ""}`}>
                <dt className="truncate text-[11px] font-medium text-[#7a827c]">{tile.label}</dt>
                <dd className="mt-0.5 flex min-w-0 items-baseline gap-1.5">
                  <span className={`text-[18px] font-semibold tabular-nums leading-6 ${tile.tone}`}>{tile.value}</span>
                  <span className="truncate text-[11px] text-[#8a928c]">{tile.hint}</span>
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>

      {notice ? <div className="px-3.5 pt-3 sm:px-4"><Banner tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Banner></div> : null}
      {error ? <div className="px-3.5 pt-3 sm:px-4"><Banner tone="danger">{error} <button type="button" onClick={() => void refresh()} className="font-semibold underline underline-offset-2">Try again</button></Banner></div> : null}

      {items === null && !error ? (
        <div className="grid place-items-center py-8"><Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /></div>
      ) : items === null ? null : visible.length ? (
        <>
        {shown === "creator" && groups.creator.length > 1 ? (
          <div className="flex flex-col gap-2 border-b border-[#eef0ec] bg-[#fafbf9] px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-4">
            <p className="text-[11.5px] text-[#616a64]">
              {remindable.length ? `${remindable.length} of ${groups.creator.length} can be reminded now. Each email has their bio code and a link to the gig's account setup.` : `Everyone here was reminded in the last ${REMINDER_HOURS}h.`}
            </p>
            <button type="button" className={btnGhost} onClick={() => void remindAll()} disabled={!remindable.length || !!bulk}>
              {bulk ? <Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /> : <Icon d={ICONS.send} />}
              {bulk ? `Reminding ${bulk.done}/${bulk.total}…` : `Remind ${remindable.length || "all"}`}
            </button>
          </div>
        ) : null}
        <ul className="divide-y divide-[#eef0ec]">
          {visible.map((item, index) => (
            <Divided key={item.applicationId} label={shown === "review" ? (index === 0 && isReady(item) ? "Ready to approve · every check passes" : index === stats.ready ? "Needs a closer look" : null) : null}>
              <Row item={item} now={now} expanded={expanded === item.applicationId} onToggle={() => setExpanded((id) => (id === item.applicationId ? null : item.applicationId))} onDone={done} onNotice={setNotice} />
            </Divided>
          ))}
        </ul>
        </>
      ) : (
        <div className="flex flex-col items-center gap-2 px-4 py-7 text-center">
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#eef6ec] text-[#226b40]"><Icon d={ICONS.check} className="h-4 w-4" /></span>
          <p className="text-[13px] font-semibold text-[#1a201c]">{shown === "review" ? "Nothing to approve" : shown === "creator" ? "No one is waiting" : "No approvals yet"}</p>
          <p className="max-w-md text-[12px] leading-5 text-[#7a827c]">
            {shown === "review"
              ? "New accounts land here as soon as a creator links one, with automated checks against the removed account."
              : shown === "creator" ? "Every creator with a removed account has linked a replacement." : "Replacements you approve stay here for 30 days."}
          </p>
          {shown === "review" && groups.creator.length ? (
            <button type="button" className={`${btnGhost} mt-1`} onClick={() => setFilter("creator")}>
              See {groups.creator.length} waiting creator{groups.creator.length === 1 ? "" : "s"}<Icon d={ICONS.chevronRight} className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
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
