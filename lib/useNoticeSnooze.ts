"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api/client";
import { supabase } from "@/lib/supabaseClient";
import {
  applyPendingNoticeOps,
  noticeSnoozeRemaining,
  restoreNotice,
  sanitizeNoticeSnoozes,
  sanitizePendingNoticeOps,
  snoozeNotice,
  type NoticeAction,
  type NoticeId,
  type NoticeSnoozeState,
  type PendingNoticeOps,
} from "@/lib/noticeSnooze";

const CACHE_PREFIX = "reelencer:notice-snoozes:v2:";
const CHANNEL = "reelencer-notice-snoozes";
const MAX_TIMEOUT = 2 ** 31 - 1;
const RETRY_MS = [2_000, 10_000, 60_000];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Cache = { notices: NoticeSnoozeState; pending: PendingNoticeOps };
type ServerReply = { notices: unknown; now: string };

/** Each signed-in creator gets their own device copy; nothing is cached without a verified user id. */
const cacheKey = (userId: string) => `${CACHE_PREFIX}${userId.toLowerCase()}`;

function readCache(userId: string): Cache {
  try {
    const raw = JSON.parse(window.localStorage.getItem(cacheKey(userId)) ?? "{}");
    return { notices: sanitizeNoticeSnoozes(raw?.notices), pending: sanitizePendingNoticeOps(raw?.pending) };
  } catch {
    return { notices: {}, pending: {} };
  }
}

function writeCache(userId: string, cache: Cache) {
  try {
    window.localStorage.setItem(cacheKey(userId), JSON.stringify(cache));
  } catch {
    /* Storage blocked or full: the account copy still applies. */
  }
  try {
    const channel = new BroadcastChannel(CHANNEL);
    channel.postMessage(userId);
    channel.close();
  } catch {
    /* Browsers without BroadcastChannel fall back to the storage event. */
  }
}

async function send(notice: NoticeId, action: NoticeAction, at: string) {
  const response = await apiFetch("/api/me/notices", { method: "POST", body: JSON.stringify({ notice, action, at }) });
  if (!response.ok) throw Object.assign(new Error(`notice ${action} failed`), { status: response.status });
  return (await response.json()) as ServerReply;
}

/**
 * Shows a notice unless the creator closed it within its snooze window (7 days for views verification).
 *
 * - The account copy (server clock) is the source of truth, so the choice follows the creator across devices.
 * - A per-user device copy hides a closed notice instantly on load, before the network answers.
 * - Closes and undos made offline are queued, retried with backoff, and replayed when the device reconnects.
 * - Open tabs stay in step, and the notice returns by itself when the window ends, even after sleep.
 */
export function useNoticeSnooze(id: NoticeId) {
  const [userId, setUserId] = useState<string | null>(null);
  const [cache, setCache] = useState<Cache | null>(null);
  const [now, setNow] = useState(0);
  const offset = useRef(0); // server clock minus device clock
  const flushing = useRef(false);
  const attempt = useRef(0);
  const retryTimer = useRef<number | undefined>(undefined);

  const commit = useCallback((owner: string, next: Cache) => {
    setNow(Date.now() + offset.current);
    setCache(next);
    writeCache(owner, next);
  }, []);

  /** Merge an account reply with whatever this device has not saved yet. */
  const adopt = useCallback(
    (owner: string, reply: ServerReply) => {
      const serverNow = Date.parse(reply.now);
      if (Number.isFinite(serverNow)) offset.current = serverNow - Date.now();
      const local = readCache(owner);
      commit(owner, applyPendingNoticeOps(sanitizeNoticeSnoozes(reply.notices), local.pending, Date.now() + offset.current));
    },
    [commit]
  );

  /** Send queued choices one at a time; a failure backs off and tries again later. */
  const flush = useCallback(
    async (owner: string) => {
      if (flushing.current) return;
      flushing.current = true;
      window.clearTimeout(retryTimer.current);
      try {
        for (;;) {
          const { pending } = readCache(owner);
          const next = (Object.keys(pending) as NoticeId[])[0];
          if (!next) break;
          const op = pending[next]!;
          const reply = await send(next, op.action, op.at);
          // Only clear the op that was sent; a newer click made meanwhile stays queued.
          const latest = readCache(owner);
          const queued = latest.pending[next];
          if (queued?.at === op.at && queued.action === op.action) delete latest.pending[next];
          writeCache(owner, latest);
          adopt(owner, reply);
        }
        attempt.current = 0;
      } catch (error) {
        const status = (error as { status?: number }).status ?? 0;
        if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
          // The request itself is unacceptable (signed out, invalid): drop the queue rather than loop forever.
          commit(owner, { ...readCache(owner), pending: {} });
        } else if (navigator.onLine !== false) {
          const delay = RETRY_MS[Math.min(attempt.current, RETRY_MS.length - 1)];
          attempt.current += 1;
          retryTimer.current = window.setTimeout(() => void flush(owner), delay);
        }
        // Offline: the "online" listener resumes the queue.
      } finally {
        flushing.current = false;
      }
    },
    [adopt, commit]
  );

  // Resolve the signed-in creator, then load device copy → account copy → replay queue.
  useEffect(() => {
    let cancelled = false;
    let owner: string | null = null;

    const load = (nextOwner: string | null) => {
      owner = nextOwner && uuid.test(nextOwner) ? nextOwner : null;
      setUserId(owner);
      setNow(Date.now() + offset.current);
      if (!owner) {
        setCache({ notices: {}, pending: {} });
        return;
      }
      const current = owner;
      setCache(readCache(current));
      apiFetch("/api/me/notices")
        .then((response) => (response.ok ? (response.json() as Promise<ServerReply>) : Promise.reject(new Error(String(response.status)))))
        .then((reply) => {
          if (cancelled || owner !== current) return;
          adopt(current, reply);
          void flush(current);
        })
        .catch(() => {
          /* Offline: the device copy decides until the account answers. */
        });
    };

    void supabase.auth.getSession().then(({ data }) => {
      if (!cancelled) load(data.session?.user.id ?? null);
    });
    const { data: auth } = supabase.auth.onAuthStateChange((_event, session) => {
      const nextOwner = session?.user.id ?? null;
      // Defer: Supabase forbids awaiting its own calls inside this callback.
      if (!cancelled && nextOwner !== owner) queueMicrotask(() => !cancelled && load(nextOwner));
    });

    const reload = () => {
      if (cancelled || !owner) return;
      setNow(Date.now() + offset.current);
      setCache(readCache(owner));
    };
    const onStorage = (event: StorageEvent) => {
      if (owner && (event.key === null || event.key === cacheKey(owner))) reload();
    };
    const onOnline = () => {
      attempt.current = 0;
      if (owner) void flush(owner);
    };
    let channel: BroadcastChannel | undefined;
    try {
      channel = new BroadcastChannel(CHANNEL);
      channel.onmessage = (event) => {
        if (event.data === owner) reload();
      };
    } catch {
      channel = undefined;
    }
    window.addEventListener("storage", onStorage);
    window.addEventListener("online", onOnline);
    return () => {
      cancelled = true;
      auth.subscription.unsubscribe();
      channel?.close();
      window.clearTimeout(retryTimer.current);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("online", onOnline);
    };
  }, [adopt, flush]);

  const remaining = cache ? noticeSnoozeRemaining(cache.notices, id, now) : 0;

  // Bring the notice back exactly when its window ends; re-check after sleep or a tab switch.
  useEffect(() => {
    if (!remaining) return;
    const recheck = () => setNow(Date.now() + offset.current);
    const timer = window.setTimeout(recheck, Math.min(remaining + 250, MAX_TIMEOUT));
    const onVisible = () => {
      if (document.visibilityState === "visible") recheck();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", recheck);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", recheck);
    };
  }, [remaining]);

  const apply = useCallback(
    (action: NoticeAction) => {
      const at = Date.now() + offset.current;
      if (!userId) {
        // No verified user: hide for this page view only, nothing is stored.
        setNow(at);
        setCache((current) => {
          const notices = current?.notices ?? {};
          return { notices: action === "dismiss" ? snoozeNotice(notices, id, at) : restoreNotice(notices, id), pending: {} };
        });
        return;
      }
      const base = readCache(userId);
      const notices = action === "dismiss" ? snoozeNotice(base.notices, id, at) : restoreNotice(base.notices, id);
      commit(userId, { notices, pending: { ...base.pending, [id]: { action, at: new Date(at).toISOString() } } });
      attempt.current = 0;
      void flush(userId);
    },
    [userId, id, commit, flush]
  );

  const snooze = cache?.notices[id];
  return {
    /** False until the device copy is read, so a closed notice never flashes on load. */
    ready: cache !== null,
    visible: cache !== null && remaining === 0,
    hiddenUntil: remaining && snooze ? new Date(snooze.until) : null,
    dismiss: useCallback(() => apply("dismiss"), [apply]),
    restore: useCallback(() => apply("restore"), [apply]),
  };
}
