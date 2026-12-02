/**
 * Dismissible dashboard notices that come back after a snooze window.
 * Shared by the API route (source of truth, server clock) and the client hook (instant local cache).
 */

export const SNOOZABLE_NOTICES = {
  "views-verification": { snoozeMs: 7 * 24 * 60 * 60 * 1000 },
} as const;

export type NoticeId = keyof typeof SNOOZABLE_NOTICES;
export type NoticeSnooze = { dismissedAt: string; until: string; count: number };
export type NoticeSnoozeState = Partial<Record<NoticeId, NoticeSnooze>>;

/** A tampered or far-future value can never hide a notice for longer than this. */
const MAX_SNOOZE_MS = 30 * 24 * 60 * 60 * 1000;

export function isNoticeId(value: unknown): value is NoticeId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SNOOZABLE_NOTICES, value);
}

function isoOrNull(value: unknown) {
  if (typeof value !== "string" || value.length > 40) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

/** Keeps only known notices with valid, bounded dates; anything else is dropped. */
export function sanitizeNoticeSnoozes(value: unknown): NoticeSnoozeState {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: NoticeSnoozeState = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isNoticeId(id) || !raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    const dismissedAt = isoOrNull(record.dismissedAt);
    const until = isoOrNull(record.until);
    if (!dismissedAt || !until) continue;
    const span = Date.parse(until) - Date.parse(dismissedAt);
    if (span <= 0 || span > MAX_SNOOZE_MS) continue;
    const count = Number(record.count);
    out[id] = { dismissedAt, until, count: Number.isSafeInteger(count) && count > 0 ? Math.min(count, 10_000) : 1 };
  }
  return out;
}

export function snoozeNotice(state: NoticeSnoozeState, id: NoticeId, at: number): NoticeSnoozeState {
  const previous = state[id];
  // Replaying the same close (a retry after a lost response) must not count it twice.
  const sameClose = previous && Date.parse(previous.dismissedAt) === at;
  return {
    ...state,
    [id]: {
      dismissedAt: new Date(at).toISOString(),
      until: new Date(at + SNOOZABLE_NOTICES[id].snoozeMs).toISOString(),
      count: sameClose ? previous.count : (previous?.count ?? 0) + 1,
    },
  };
}

export function restoreNotice(state: NoticeSnoozeState, id: NoticeId): NoticeSnoozeState {
  const next = { ...state };
  delete next[id];
  return next;
}

/** Milliseconds until the notice shows again; 0 means it is visible now. */
export function noticeSnoozeRemaining(state: NoticeSnoozeState, id: NoticeId, now: number) {
  const until = state[id]?.until;
  const left = until ? Date.parse(until) - now : 0;
  return Number.isFinite(left) && left > 0 ? Math.min(left, MAX_SNOOZE_MS) : 0;
}

/**
 * A close made while offline keeps its real time, but never earlier than one snooze ago
 * and never in the future, so a replayed or tampered value cannot extend the hidden period.
 */
export function clampDismissedAt(id: NoticeId, requested: unknown, now: number) {
  const at = typeof requested === "string" ? Date.parse(requested) : NaN;
  if (!Number.isFinite(at)) return now;
  return Math.min(now, Math.max(at, now - SNOOZABLE_NOTICES[id].snoozeMs));
}

export type NoticeAction = "dismiss" | "restore";
export type PendingNoticeOp = { action: NoticeAction; at: string };
export type PendingNoticeOps = Partial<Record<NoticeId, PendingNoticeOp>>;

export function sanitizePendingNoticeOps(value: unknown): PendingNoticeOps {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: PendingNoticeOps = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isNoticeId(id) || !raw || typeof raw !== "object") continue;
    const { action, at } = raw as Record<string, unknown>;
    const iso = isoOrNull(at);
    if ((action === "dismiss" || action === "restore") && iso) out[id] = { action, at: iso };
  }
  return out;
}

/**
 * Lays not-yet-saved choices over the account copy. A close older than its snooze window
 * no longer matters and is dropped instead of being replayed as a fresh week.
 */
export function applyPendingNoticeOps(server: NoticeSnoozeState, pending: PendingNoticeOps, now: number) {
  let notices = server;
  const live: PendingNoticeOps = {};
  for (const id of Object.keys(pending) as NoticeId[]) {
    const op = pending[id]!;
    const at = Date.parse(op.at);
    // The account already holds a newer close (another device, or this op already saved).
    const saved = notices[id] ? Date.parse(notices[id]!.dismissedAt) : -Infinity;
    if (saved > at || (op.action === "dismiss" && saved === at)) continue;
    if (op.action === "dismiss") {
      if (now - at >= SNOOZABLE_NOTICES[id].snoozeMs) continue;
      notices = snoozeNotice(notices, id, at);
    } else {
      notices = restoreNotice(notices, id);
    }
    live[id] = op;
  }
  return { notices, pending: live };
}
