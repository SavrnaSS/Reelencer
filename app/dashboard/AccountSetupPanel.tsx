"use client";

import { apiFetch as fetch } from "@/lib/api/client";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ACCOUNT_REQUEST_LIMITS } from "@/lib/accountRequests";
import {
  ACCOUNT_SETUP_ANCHOR,
  ACCOUNT_LIMITS,
  accountOwnershipDetail,
  accountPlatformFor,
  blockedRemovedHandle,
  canReadBio,
  handleBlocked,
  INSTAGRAM_USERNAME_ALREADY_LINKED,
  INSTAGRAM_USERNAME_ALREADY_LINKED_MESSAGE,
  latestPrimaryRemoval,
  needsRelink,
  readRemovedAccounts,
  removedHandleMessage,
  readRejectedAccounts,
  rejectedHandle,
  rejectedHandleMessage,
  instructionLines,
  isPlatformProfileUrl,
  normalizeHandle,
  ownershipProven,
  parseAccountInstructions,
  payoutPhrase,
  validateAccountOwnership,
  type AccountOwnershipInput,
  type AccountSetupView,
  type RemovedAccountRecord,
} from "@/lib/accountSetup";
import { removalHeadline } from "@/lib/linkedAccountRemovalCopy";
import { LEGAL } from "@/lib/legal";
import { formatCompact } from "@/lib/socialAnalytics";
import { BIO_PREVIEW_DEBOUNCE_MS, BIO_PREVIEW_TIMEOUT_MS, bioCheckWithSignal, bioPreviewNextDelay, bioPreviewRetryAfter, submittedBioNextDelay } from "@/lib/bioPreviewSchedule";
import { Button, Icon as UiIcon, Skeleton, buttonClassName, cx, formatRelative } from "./dashboardUi";
import PlatformGlyph from "./PlatformGlyph";

// Content Posting gigs: after applying, the creator creates or brings an account on the gig's platform and proves it's
// theirs by putting the application's code in the bio. No password is asked for: Instagram bios are read
// automatically (and re-read in the background until the code shows up); other platforms are checked by the team.

type Gig = { id: string; title: string; company: string; platform: string; payout?: string; payoutType?: string; requirements: string[] };
export type AccountSetupApplication = { id: string; status: string; proposal?: { accountSetup?: AccountSetupView; removedAccounts?: RemovedAccountRecord[]; rejectedAccounts?: unknown } };

const ENDPOINT = "/api/gig-applications/account-setup";
/** Instagram's edit-profile page: opens the app on phones, so the creator lands straight on the bio. */
const INSTAGRAM_EDIT_PROFILE = "https://www.instagram.com/accounts/edit/";
const PROGRESS = ["Submitted", "Code in bio", "Team review", "Verified"];
/** "Just now" reads oddly mid-sentence ("Last checked Just now"). */
const relative = (value?: string) => {
  const text = formatRelative(value);
  return text === "Just now" ? "just now" : text;
};

const fieldClass =
  "h-11 w-full min-w-0 rounded-lg border bg-white px-3 text-[16px] text-[#1a201c] shadow-[0_1px_2px_rgba(26,32,28,0.04)] outline-none transition placeholder:text-[#9aa29c] focus:ring-2 sm:text-[14px]";
const fieldTone = (error?: string) => (error ? "border-[#e7a19a] focus:border-[#d03b3b] focus:ring-[#d03b3b]/15" : "border-[#d9ddd8] focus:border-[#7fa58c] focus:ring-[#2e7d4f]/20");

function Field({ label, optional, error, hint, htmlFor, children }: { label: string; optional?: boolean; error?: string; hint?: ReactNode; htmlFor: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <label htmlFor={htmlFor} className="mb-1.5 flex items-baseline justify-between gap-2 text-[12.5px] font-semibold text-[#1a201c]">
        {label}
        {optional ? <span className="text-[11.5px] font-normal text-[#8a928c]">Optional</span> : null}
      </label>
      {children}
      {error ? (
        <p id={`${htmlFor}-error`} className="mt-1.5 flex items-start gap-1 text-[12px] text-[#b42318]">
          <UiIcon.Close className="mt-0.5 h-3 w-3 shrink-0" />
          {error}
        </p>
      ) : hint ? (
        <p className="mt-1.5 text-[11.5px] leading-relaxed text-[#7a827c]">{hint}</p>
      ) : null}
    </div>
  );
}

function CopyCode({ code, size = "md" }: { code: string; size?: "md" | "lg" }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard?.writeText(code).then(() => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1500);
        });
      }}
      className={cx(
        "inline-flex max-w-full items-center gap-2.5 rounded-lg border border-dashed border-[#9cc3a7] bg-white font-mono font-semibold tracking-[0.1em] text-[#1f5131] transition hover:bg-[#f4f9f2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/30",
        size === "lg" ? "h-11 px-3.5 text-[17px]" : "h-9 px-3 text-[15px]"
      )}
      aria-label={`Copy code ${code}`}
    >
      {code}
      <span className={cx("rounded px-1.5 py-0.5 font-sans text-[11px] font-semibold tracking-normal", copied ? "bg-[#e3f1df] text-[#1f5131]" : "bg-[#eef1ed] text-[#2b5d4a]")} aria-live="polite">
        {copied ? "Copied" : "Copy"}
      </span>
    </button>
  );
}

/** The application's bio code. Stored on submitted setups; fetched for a new one so it can go in the bio up front. */
function useVerifyCode(applicationId: string, known: string | undefined, enabled: boolean) {
  const [fetched, setFetched] = useState<{ id: string; code: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const needed = enabled && !known && fetched?.id !== applicationId;
  useEffect(() => {
    if (!needed) return;
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(`${ENDPOINT}?applicationId=${encodeURIComponent(applicationId)}`);
        const payload = await response.json().catch(() => null);
        if (!response.ok || !payload?.verifyCode) throw new Error(payload?.error || "Your code couldn't load.");
        if (!cancelled) setFetched({ id: applicationId, code: String(payload.verifyCode) });
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Your code couldn't load.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [needed, applicationId, attempt]);
  return {
    code: known ?? (fetched?.id === applicationId ? fetched.code : null),
    error,
    retry: () => {
      setError(null);
      setAttempt((value) => value + 1);
    },
  };
}


type ResolvedPreview =
  | { state: "not_found" | "unreadable" | "error"; handle: string; at: number; message?: string; reason?: string }
  | { state: "already_linked"; handle: string; at: number }
  | { state: "found"; handle: string; at: number; codeFound: boolean; isPrivate?: boolean; followers?: number; posts?: number };
type LivePreview = { state: "idle" | "manual" } | { state: "checking"; handle: string; previous?: ResolvedPreview } | ResolvedPreview;
type PreviewRecord = { key: string; value: LivePreview; failures: number; retryAt?: number; notBefore?: number };
type PreviewActivity = "active" | "offline" | "hidden";
const isResolved = (preview: LivePreview): preview is ResolvedPreview => preview.state !== "idle" && preview.state !== "manual" && preview.state !== "checking";
const previewComplete = (preview?: LivePreview) => preview?.state === "manual" || preview?.state === "already_linked" || (preview?.state === "found" && preview.codeFound);
const previewActivity = (): PreviewActivity => !navigator.onLine ? "offline" : document.hidden ? "hidden" : "active";
const serverPreviewActivity = (): PreviewActivity => "active";
const subscribePreviewActivity = (listener: () => void) => {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
    document.removeEventListener("visibilitychange", listener);
  };
};

/** Read-only checks are scoped to the application, handle and code, paused offscreen, and respect provider cooldowns. */
function useLivePreview(applicationId: string, handle: string | null, code: string | null, enabled: boolean) {
  const [record, setRecord] = useState<PreviewRecord | null>(null);
  const [requested, setRequested] = useState<{ key: string; sequence: number } | null>(null);
  const handledRequest = useRef<typeof requested>(null);
  const previousActivity = useRef<PreviewActivity>("active");
  const activity = useSyncExternalStore(subscribePreviewActivity, previewActivity, serverPreviewActivity);
  const target = enabled && handle && code ? handle : null;
  const key = JSON.stringify([applicationId, target, code]);
  const active = record?.key === key ? record : null;
  const preview = active?.value;
  const settled = previewComplete(preview);
  const retryAt = active?.retryAt;
  const notBefore = active?.notBefore;

  useEffect(() => {
    const resuming = activity === "active" && previousActivity.current !== "active";
    previousActivity.current = activity;
    if (!target || settled || activity !== "active") return;
    const controller = new AbortController();
    const now = Date.now();
    const manual = requested?.key === key && requested !== handledRequest.current;
    const due = manual || resuming ? Math.max(now, notBefore ?? now) : Math.max(notBefore ?? 0, retryAt ?? now + BIO_PREVIEW_DEBOUNCE_MS);
    const timer = window.setTimeout(async () => {
      if (manual) handledRequest.current = requested;
      setRecord(current => ({
        key, failures: current?.key === key ? current.failures : 0, retryAt, notBefore,
        value: { state: "checking", handle: target, previous: current?.key !== key ? undefined : isResolved(current.value) ? current.value : current.value.state === "checking" ? current.value.previous : undefined },
      }));
      const finish = (value: LivePreview, retryAfterMs = 0) => {
        setRecord(current => {
          if (current?.key !== key) return current;
          const failed = value.state === "unreadable" || value.state === "error";
          const failures = failed ? current.failures + 1 : 0;
          const complete = previewComplete(value);
          const delay = complete ? 0 : bioPreviewNextDelay(value.state, failures, retryAfterMs);
          return {
            key, value, failures,
            retryAt: complete ? undefined : Date.now() + delay,
            notBefore: complete || (!failed && retryAfterMs === 0) ? undefined : Date.now() + (failed ? delay : retryAfterMs),
          };
        });
      };
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(BIO_PREVIEW_TIMEOUT_MS)]);
        const response = await bioCheckWithSignal(() => fetch(`${ENDPOINT}?applicationId=${encodeURIComponent(applicationId)}&handle=${encodeURIComponent(target)}`, { cache: "no-store", signal }), signal);
        const payload = await response.json().catch(() => null);
        if (controller.signal.aborted) return;
        const receivedAt = Date.now();
        const checkedAt = typeof payload?.checkedAt === "string" ? Date.parse(payload.checkedAt) : NaN;
        const at = Number.isFinite(checkedAt) ? checkedAt : receivedAt;
        const retryAfterMs = bioPreviewRetryAfter(response.headers.get("Retry-After"), payload?.retryAfterSeconds, receivedAt);
        if (payload?.code === INSTAGRAM_USERNAME_ALREADY_LINKED) {
          finish({ state: "already_linked", handle: target, at });
        } else if (!response.ok) {
          finish({ state: "error", handle: target, at, reason: response.status === 429 ? "rate_limited" : payload?.code, message: payload?.error || "Couldn't check the bio. We'll try again." }, retryAfterMs);
        } else if (payload?.state === "manual") finish({ state: "manual" });
        else if (payload?.state === "found" && typeof payload.handle === "string" && payload.handle.toLowerCase() === target.toLowerCase()) {
          finish({ state: "found", handle: target, at, codeFound: payload.codeFound === true, isPrivate: payload.isPrivate, followers: payload.followers, posts: payload.posts }, retryAfterMs);
        } else finish({ state: payload?.state === "not_found" ? "not_found" : "unreadable", handle: target, at, reason: typeof payload?.reason === "string" ? payload.reason : undefined }, retryAfterMs);
      } catch (error) {
        if (controller.signal.aborted) return;
        finish({ state: "error", handle: target, at: Date.now(), message: error instanceof Error && error.name === "TimeoutError" ? "The bio check took too long. We'll try again." : "Couldn't connect to the bio checker. We'll try again." });
      }
    }, Math.min(2_147_000_000, Math.max(0, due - now)));
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [applicationId, target, key, requested, retryAt, notBefore, settled, activity]);

  // A short provider cooldown may end before the next automatic check; unlock manual retry at that boundary.
  useEffect(() => {
    if (notBefore === undefined || retryAt === undefined || notBefore >= retryAt) return;
    const timer = window.setTimeout(() => setRecord(current => current?.key === key && current.notBefore === notBefore ? { ...current, notBefore: undefined } : current), Math.min(2_147_000_000, Math.max(0, notBefore - Date.now())));
    return () => window.clearTimeout(timer);
  }, [key, notBefore, retryAt]);

  const checkNow = useCallback(() => {
    if (!target || activity !== "active" || (notBefore !== undefined && Date.now() < notBefore)) return;
    setRequested(current => ({ key, sequence: (current?.sequence ?? 0) + 1 }));
  }, [target, activity, notBefore, key]);
  const current: LivePreview = !target ? { state: "idle" } : preview ?? { state: "checking", handle: target };
  return { preview: current, checkNow, activity, retryAt, notBefore };
}

type SubmittedCheck = { key: string; request: number; checking: boolean; message: string | null; retryAt: number; blocked?: boolean };
const timestamp = (value?: string) => value && Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;

/** Submitted-account reads must also respect the write endpoint's cooldown and avoid overlapping checks. */
function useSubmittedBioCheck(applicationId: string, setup: AccountSetupView | undefined, enabled: boolean, onUpdated: (application: AccountSetupApplication & Record<string, unknown>) => void) {
  const [record, setRecord] = useState<SubmittedCheck | null>(null);
  const runtime = useRef<{ key: string; sequence: number; failures: number; retryAt: number; controller?: AbortController } | null>(null);
  const previousActivity = useRef<PreviewActivity>("active");
  const updatedRef = useRef(onUpdated);
  const activity = useSyncExternalStore(subscribePreviewActivity, previewActivity, serverPreviewActivity);
  const key = JSON.stringify([applicationId, setup?.handle, setup?.verifyCode]);
  const minimum = (ACCOUNT_REQUEST_LIMITS.recheckSeconds + 5) * 1000;
  const serverNotBefore = Math.max(timestamp(setup?.checkedAt) ? timestamp(setup?.checkedAt) + minimum : 0, timestamp(setup?.ownershipRetryAt));
  const active = record?.key === key ? record : null;
  const blocked = !!active?.blocked;
  const retryAt = Math.max(active?.retryAt ?? 0, serverNotBefore);
  useEffect(() => { updatedRef.current = onUpdated; }, [onUpdated]);

  const recheck = useCallback(async (silent = false) => {
    if (!enabled || blocked || activity !== "active") return;
    if (!runtime.current || runtime.current.key !== key) runtime.current = { key, sequence: 0, failures: 0, retryAt: 0 };
    const current = runtime.current;
    if (current.controller && !current.controller.signal.aborted) return;
    const due = Math.max(current.retryAt, serverNotBefore);
    if (Date.now() < due) {
      if (!silent) setRecord({ key, request: current.sequence, checking: false, message: `Your next bio check is available at ${new Date(due).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" })}. Keep the code in your saved bio.`, retryAt: due });
      return;
    }
    const controller = new AbortController();
    current.controller = controller;
    const request = ++current.sequence;
    current.retryAt = Date.now() + minimum;
    setRecord(previous => ({ key, request, checking: true, message: silent && previous?.key === key ? previous.message : null, retryAt: current.retryAt }));
    const finish = (state: string, message: string | null, retryAfterMs = 0) => {
      current.failures = state === "unreadable" || state === "error" ? current.failures + 1 : 0;
      const blocked = state === "already_linked";
      current.retryAt = blocked ? 0 : Date.now() + submittedBioNextDelay(state, current.failures, retryAfterMs, minimum);
      setRecord(previous => previous?.key === key && previous.request === request ? { key, request, checking: false, message, retryAt: current.retryAt, blocked } : previous);
    };
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(BIO_PREVIEW_TIMEOUT_MS)]);
      const response = await bioCheckWithSignal(() => fetch(ENDPOINT, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "check", applicationId }), signal }), signal);
      const payload = await response.json().catch(() => null);
      if (controller.signal.aborted) return;
      const nextSetup = payload?.proposal?.accountSetup;
      const retryAfterMs = Math.max(bioPreviewRetryAfter(response.headers.get("Retry-After"), payload?.retryAfterSeconds), timestamp(nextSetup?.ownershipRetryAt) - Date.now());
      if (!response.ok) {
        if (payload?.code === INSTAGRAM_USERNAME_ALREADY_LINKED) finish("already_linked", null);
        else finish("error", response.status === 429 ? "Bio checks are taking a short pause. Keep your code in the bio; we'll retry automatically." : payload?.error || "Couldn't check right now. We'll retry after a short pause.", retryAfterMs);
        return;
      }
      if (payload?.id !== applicationId || !nextSetup) {
        finish("error", "The bio check didn't return this account. We'll try again after a short pause.", retryAfterMs);
        return;
      }
      const ownership = nextSetup.ownership;
      finish(ownership === "unreadable" ? "unreadable" : "found", ownership === "found" ? "Code found. Your account is now with the team." : ownership === "unreadable" ? accountOwnershipDetail(nextSetup) ?? null : ownership === "manual" ? "Your account is with the team for an ownership check. Keep the code in your bio." : silent ? null : "The code isn't in the bio yet. Save it to your profile; changes can take a minute to appear.", retryAfterMs);
      updatedRef.current(payload);
    } catch (error) {
      if (!controller.signal.aborted) finish("error", error instanceof Error && error.name === "TimeoutError" ? "The bio check took too long. We'll retry after a short pause." : "Couldn't connect to the bio checker. We'll retry after a short pause.");
    } finally {
      if (current.controller === controller) current.controller = undefined;
      setRecord(previous => previous?.key === key && previous.request === request && previous.checking ? { ...previous, checking: false } : previous);
    }
  }, [activity, applicationId, blocked, enabled, key, minimum, serverNotBefore]);

  useEffect(() => {
    const resuming = activity === "active" && previousActivity.current !== "active";
    previousActivity.current = activity;
    if (!enabled || blocked || activity !== "active") return;
    const current = runtime.current?.key === key ? runtime.current : null;
    const due = Math.max(retryAt, current?.retryAt ?? 0, Date.now() + (resuming ? 0 : 1500));
    const timer = window.setTimeout(() => void recheck(true), Math.min(2_147_000_000, Math.max(0, due - Date.now())));
    return () => window.clearTimeout(timer);
  }, [activity, blocked, enabled, key, recheck, retryAt]);

  useEffect(() => () => { runtime.current?.controller?.abort(); }, [key, enabled, activity]);
  return { checking: activity === "active" && !!active?.checking, checkMessage: active?.message, blocked, recheck, activity, retryAt };
}

function LinkedUsernameHelp() {
  return <>If you think this is a mistake, <a href={`mailto:${LEGAL.email}`} className="font-semibold underline underline-offset-2">contact support</a>.</>;
}

/** How long the creator has to keep typing or cancel before a found account is sent for verification. */
const AUTO_SEND_MS = 2400;

type PipelineStage = { label: string; state: "done" | "active" | "waiting" | "blocked" };
type PipelineTone = "active" | "good" | "bad" | "neutral";

/**
 * The automatic verification under the username: one line on what's happening now, and a three-part bar (account,
 * code in bio, sent) that fills as it goes. The last part counts down and sends on its own, so there's no button.
 */
function AutoVerifyStatus({ stages, tone, headline, detail, countdown, action }: { stages: PipelineStage[]; tone: PipelineTone; headline: string; detail?: ReactNode; countdown: boolean; action?: ReactNode }) {
  const busy = tone === "active";
  return (
    <div
      className={cx(
        "@container/auto mt-2 overflow-hidden rounded-xl border shadow-[0_1px_2px_rgba(26,32,28,0.04)] transition-colors duration-300",
        // The dashboard's own tints: soft green while working or verified, rose on a problem, warm grey when idle.
        tone === "good" ? "border-[#b9d5c0] bg-[#f1f8ef]" : tone === "bad" ? "border-[#f1c9c4] bg-[#fdf2f1]" : busy ? "border-[#dbe7dc] bg-[#f6faf5]" : "border-[#e3e5e1] bg-[#fafbf9]"
      )}
    >
      <div className={cx("flex items-start gap-2.5 px-3 py-2.5", busy && "verify-scan")}>
        <span aria-hidden="true" className="relative mt-px grid h-7 w-7 shrink-0 place-items-center">
          {busy ? <span className="verify-orbit absolute inset-0 rounded-full border-2 border-[#2e7d4f] border-b-transparent border-r-transparent" /> : null}
          <span
            className={cx(
              "grid h-[22px] w-[22px] place-items-center rounded-full",
              tone === "good" ? "verify-pop bg-[#2e7d4f] text-white" : tone === "bad" ? "bg-white text-[#b42318] ring-1 ring-[#f1c9c4]" : busy ? "bg-white text-[#2e7d4f] ring-1 ring-[#dbe7dc]" : "bg-white text-[#616a64] ring-1 ring-[#e3e5e1]"
            )}
          >
            {tone === "good" ? <UiIcon.Check className="h-3 w-3" /> : tone === "bad" ? <UiIcon.Close className="h-2.5 w-2.5" /> : <UiIcon.Shield className="h-3 w-3" />}
          </span>
        </span>
        <div className="min-w-0 flex-1" role="status" aria-live="polite">
          <p className={cx("break-words text-[13px] font-semibold leading-5", tone === "bad" ? "text-[#8e2b20]" : tone === "good" ? "text-[#1f5131]" : "text-[#1a201c]")}>{headline}</p>
          {detail ? <p className="break-words text-[12px] leading-[1.15rem] text-[#616a64]">{detail}</p> : null}
        </div>
        {action ? <div className="hidden shrink-0 items-center gap-1.5 @[380px]/auto:flex">{action}</div> : null}
      </div>

      {/* Account → code in bio → sent */}
      <div className="grid grid-cols-3 gap-1.5 px-3 pb-2.5">
        {stages.map((stage, index) => {
          const counting = countdown && index === stages.length - 1;
          return (
            <div key={stage.label} className="min-w-0">
              <div className="relative h-1 overflow-hidden rounded-full bg-[#1a201c]/[0.07]">
                {stage.state === "done" ? <div className="absolute inset-0 rounded-full bg-[#2e7d4f]" />
                  : stage.state === "blocked" ? <div className="absolute inset-0 rounded-full bg-[#e7a19a]" />
                  : counting ? <div key={String(countdown)} className="verify-countdown absolute inset-0 rounded-full bg-[#2e7d4f]" style={{ ["--verify-countdown" as string]: `${AUTO_SEND_MS}ms` }} />
                  : stage.state === "active" ? <div className="absolute inset-0"><div className="verify-scan h-full rounded-full bg-[#cfe6d5] [--verify-scan-color:rgba(46,125,79,0.55)]" /></div>
                  : null}
              </div>
              <p className={cx("mt-1 flex items-center gap-1 truncate text-[10.5px] font-semibold", stage.state === "done" ? "text-[#2e7d4f]" : stage.state === "blocked" ? "text-[#b42318]" : stage.state === "active" ? "text-[#3b443e]" : "text-[#9aa29c]")}>
                {stage.state === "done" ? <UiIcon.Check className="h-2.5 w-2.5 shrink-0" /> : null}
                <span className="truncate">{stage.label}</span>
              </p>
            </div>
          );
        })}
      </div>

      {action ? <div className="flex items-center justify-end gap-1.5 border-t border-black/[0.05] bg-white/60 px-3 py-2 @[380px]/auto:hidden">{action}</div> : null}
    </div>
  );
}

function CodeSlot({ code, error, onRetry, size }: { code: string | null; error: string | null; onRetry: () => void; size?: "md" | "lg" }) {
  if (code) return <CopyCode code={code} size={size} />;
  if (error)
    return (
      <span className="inline-flex flex-wrap items-center gap-2 text-[12px] text-[#8e1f1a]">
        {error}
        <Button size="sm" onClick={onRetry}>
          Try again
        </Button>
      </span>
    );
  return <Skeleton className={size === "lg" ? "h-11 w-40" : "h-9 w-36"} />;
}

const HIDDEN_NOTICES_KEY = "reelencer:relink-notice-hidden:v1";
const HIDDEN_NOTICES_EVENT = "reelencer:relink-notice-hidden";
let hiddenNoticesFallback = "[]";

function readHiddenNotices() {
  try {
    return window.localStorage.getItem(HIDDEN_NOTICES_KEY) ?? hiddenNoticesFallback;
  } catch {
    return hiddenNoticesFallback;
  }
}

function subscribeHiddenNotices(notify: () => void) {
  const onStorage = (event: StorageEvent) => { if (!event.key || event.key === HIDDEN_NOTICES_KEY) notify(); };
  window.addEventListener("storage", onStorage);
  window.addEventListener(HIDDEN_NOTICES_EVENT, notify);
  return () => { window.removeEventListener("storage", onStorage); window.removeEventListener(HIDDEN_NOTICES_EVENT, notify); };
}

/**
 * Whether the creator closed the removal notice for this removal, remembered on this device. Read synchronously, so a
 * closed notice never flashes back in on a refresh; other tabs follow along. A newer removal shows the notice again.
 */
function useRelinkNoticeHidden(removalId: string) {
  const raw = useSyncExternalStore(subscribeHiddenNotices, readHiddenNotices, () => "[]");
  const hidden = useMemo(() => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) && parsed.includes(removalId);
    } catch {
      return false;
    }
  }, [raw, removalId]);
  const setHidden = useCallback((next: boolean) => {
    let current: string[] = [];
    try {
      const parsed: unknown = JSON.parse(readHiddenNotices());
      if (Array.isArray(parsed)) current = parsed.filter((id): id is string => typeof id === "string");
    } catch { /* replaced below */ }
    const ids = next ? [...new Set([...current, removalId])].slice(-50) : current.filter((id) => id !== removalId);
    hiddenNoticesFallback = JSON.stringify(ids);
    try { window.localStorage.setItem(HIDDEN_NOTICES_KEY, hiddenNoticesFallback); } catch { /* private mode: hidden for this visit */ }
    window.dispatchEvent(new Event(HIDDEN_NOTICES_EVENT));
  }, [removalId]);
  return [hidden, setHidden] as const;
}

function CloseNoticeButton({ onClick, label, className }: { onClick: () => void; label: string; className?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title="Hide"
      className={cx("grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[#8a7443] transition hover:bg-[#f6ecd2] hover:text-[#1a201c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c9a24a]", className)}
    >
      <UiIcon.Close className="h-4 w-4" />
    </button>
  );
}

/**
 * Why the gig's previous account was removed, and what the new one has to be. Shown while a fresh account is set up.
 * The creator can close it; it then folds into a one-line reminder they can open again.
 */
function RelinkNotice({ removal, removals = 1, gigTitle, compact = false }: { removal: RemovedAccountRecord; removals?: number; gigTitle: string; compact?: boolean }) {
  const [hidden, setHidden] = useRelinkNoticeHidden(removal.removalId);
  const when = new Date(removal.removedAt);
  // A fixed "2 Dec" format (UTC), so the server and the browser render the same text whatever their locale.
  const date = Number.isNaN(when.getTime()) || when.getTime() === 0 ? null : `${when.getUTCDate()} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][when.getUTCMonth()]}`;
  if (compact) {
    if (hidden) return null;
    return (
      <div className="flex items-start gap-2 border-b border-[#ecdcb4] bg-[#fdf9ef] py-1.5 pl-4 pr-2 text-[12px] leading-5 text-[#6b4a05] @md:pl-5">
        <UiIcon.Shield className="mt-2 h-3.5 w-3.5 shrink-0" />
        <p className="min-w-0 flex-1 py-1 [overflow-wrap:anywhere]">Replacing @{removal.handle}, which was removed{date ? ` on ${date}` : ""}{removal.blockRelink ? " and blocked" : ""}. Your new account is reviewed before your reels are tracked again.</p>
        <CloseNoticeButton onClick={() => setHidden(true)} label="Hide this notice" className="h-7 w-7" />
      </div>
    );
  }
  if (hidden) {
    return (
      <div className="mx-4 mt-4 @md:mx-5">
        <button
          type="button"
          onClick={() => setHidden(false)}
          aria-expanded={false}
          className="group inline-flex max-w-full items-center gap-1.5 rounded-full border border-[#ecdcb4] bg-[#fdf9ef] px-2.5 py-1 text-[11.5px] font-medium text-[#6b4a05] transition hover:bg-[#f9f0d9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#c9a24a]"
        >
          <UiIcon.Shield className="h-3 w-3 shrink-0" />
          <span className="truncate">Why was @{removal.handle} removed?</span>
          {removal.blockRelink ? <span className="shrink-0 rounded-full bg-[#fdf0ef] px-1.5 text-[10.5px] font-semibold text-[#b42318]">Blocked</span> : null}
          <UiIcon.ChevronDown className="h-3 w-3 shrink-0 transition group-hover:translate-y-px" />
        </button>
      </div>
    );
  }
  const tips = [
    "Use an account only for gig content: no personal posts, reposts or unrelated reels.",
    "Follow the gig brief in every reel: topic, format, length, hook, caption, hashtags and tags.",
    removal.blockRelink
      ? `The Reelencer team blocked @${removal.handle}, so it can't be linked again: set up a fresh account instead.`
      : removals > 1
        ? `@${removal.handle} was removed ${removals} times, so don't link it again: set up a fresh account.`
        : `You can reuse @${removal.handle} only once it meets the gig norms.`,
  ];
  return (
    <div role="note" aria-label={`@${removal.handle} was removed`} className="mx-4 mt-4 overflow-hidden rounded-xl border border-[#ecdcb4] bg-[#fdf9ef] @md:mx-5">
      <div className="flex items-start gap-2.5 py-3 pl-3.5 pr-2">
        <span className="mt-0.5 hidden h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white text-[#9a5b00] ring-1 ring-[#ecdcb4] @xs:flex">
          <UiIcon.Shield className="h-3.5 w-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-semibold leading-5 text-[#1a201c]">
            <span className="min-w-0 [overflow-wrap:anywhere]">@{removal.handle} was removed from this gig{date ? ` on ${date}` : ""}</span>
            {removals > 1 ? <span className="rounded-full bg-[#fbe7c2] px-2 py-0.5 text-[11px] font-semibold text-[#7a4a0c]">Removed {removals}×</span> : null}
            {removal.blockRelink ? <span className="rounded-full bg-[#fdf0ef] px-2 py-0.5 text-[11px] font-semibold text-[#b42318]">Blocked</span> : null}
          </p>
          <p className="mt-0.5 text-[12.5px] leading-5 text-[#5f4407] [overflow-wrap:anywhere]">{removalHeadline(removal.reason, removal.handle, gigTitle)} Your wallet and past payouts aren&apos;t affected.</p>
        </div>
        <CloseNoticeButton onClick={() => setHidden(true)} label="Hide this notice" className="-mt-1" />
      </div>
      <ul className="space-y-1 border-t border-[#f1e5c6] bg-white/60 px-3.5 py-2.5">
        {tips.map((tip) => (
          <li key={tip} className="flex gap-2 text-[12.5px] leading-5 text-[#3b443e] [overflow-wrap:anywhere]">
            <UiIcon.Check className="mt-1 h-3 w-3 shrink-0 text-[#2e7d4f]" />
            {tip}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Progress({ step }: { step: number }) {
  return (
    <ol className="flex items-start" aria-label="Verification progress">
      {PROGRESS.map((label, index) => {
        const done = index < step;
        const current = index === step;
        return (
          <li key={label} className="relative flex min-w-0 flex-1 flex-col items-center gap-1.5 text-center">
            {/* Connector to the previous step */}
            {index > 0 ? <span className={cx("absolute right-1/2 top-[11px] h-0.5 w-full", done || current ? "bg-[#2e7d4f]" : "bg-[#e3e5e1]")} aria-hidden="true" /> : null}
            <span
              className={cx(
                "relative z-[1] flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-bold transition-colors",
                done ? "bg-[#2e7d4f] text-white" : current ? "bg-white text-[#1f5131] ring-2 ring-[#2e7d4f]" : "bg-[#f1f3f0] text-[#9aa29c] ring-1 ring-[#e3e5e1]"
              )}
              aria-hidden="true"
            >
              {done ? <UiIcon.Check className="h-3 w-3" /> : index + 1}
            </span>
            <span className={cx("max-w-full truncate px-0.5 text-[11px]", done || current ? "font-semibold text-[#3b443e]" : "text-[#9aa29c]")} aria-current={current ? "step" : undefined}>
              {label}
              <span className="sr-only">{done ? " (done)" : current ? " (current)" : ""}</span>
            </span>
          </li>
        );
      })}
    </ol>
  );
}

export default function AccountSetupPanel({
  gig,
  application,
  onUpdated,
  onOpenStats,
}: {
  gig: Gig;
  application: AccountSetupApplication;
  /** Called with the server's copy of the application after a submission or a bio check. */
  onUpdated: (application: AccountSetupApplication & Record<string, unknown>) => void;
  /** Once verified the account is linked: jump to its analytics. */
  onOpenStats?: () => void;
}) {
  const uid = useId();
  const platform = useMemo(() => accountPlatformFor(gig.platform), [gig.platform]);
  const readable = canReadBio(platform);
  const adminSteps = useMemo(() => instructionLines(parseAccountInstructions(gig.requirements)), [gig.requirements]);
  const setup = application.proposal?.accountSetup;
  const pay = payoutPhrase(gig.payout, gig.payoutType);
  // The team removed the gig's account: an approved application sets up a fresh one, exactly like a new creator.
  const relink = needsRelink(application);
  const removal = relink ? latestPrimaryRemoval(application.proposal?.removedAccounts) : null;
  // Blocked across every removal of that handle (the server keeps this in line with unblocks).
  const removedBlocked = !!removal && handleBlocked(readRemovedAccounts(application.proposal?.removedAccounts), removal.handle);
  // How often that same handle was removed from this gig: twice or more, and the creator is asked for a fresh account.
  const removalCount = removal ? readRemovedAccounts(application.proposal?.removedAccounts).filter((r) => r.handle.toLowerCase() === removal.handle.toLowerCase()).length : 0;
  // The last replacement the team turned down (after the latest removal): shown until the next one is sent.
  const lastRejection = relink && !setup ? readRejectedAccounts(application.proposal?.rejectedAccounts).filter((r) => !removal || Date.parse(r.rejectedAt) >= Date.parse(removal.removedAt)).at(-1) ?? null : null;
  const freshAccount = removedBlocked || removalCount > 1 || !!lastRejection;
  const verified = setup?.status === "Verified" || (application.status === "Accepted" && !relink);
  const changesRequested = setup?.status === "ChangesRequested";
  const owned = ownershipProven(setup);

  // Arriving from the setup email: bring the form into view once, then drop the hash so it doesn't happen again.
  useEffect(() => {
    if (window.location.hash !== `#${ACCOUNT_SETUP_ANCHOR}`) return;
    const frame = requestAnimationFrame(() => {
      document.getElementById(ACCOUNT_SETUP_ANCHOR)?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
      window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const [editing, setEditing] = useState(false);
  const formOpen = !verified && (!setup || changesRequested || editing);
  const { code, error: codeError, retry: retryCode } = useVerifyCode(application.id, setup?.verifyCode, !verified);
  const [values, setValues] = useState<Required<AccountOwnershipInput>>(() => ({
    handle: setup?.handle ?? "",
    profileUrl: setup?.profileUrl ?? "",
    notes: setup?.notes ?? "",
  }));
  // The profile link follows the username until the creator edits it themselves.
  const [urlTouched, setUrlTouched] = useState(!!setup?.profileUrl);
  const [touched, setTouched] = useState<Partial<Record<keyof AccountOwnershipInput, boolean>>>({});
  // The profile link is derived from the username; its field only opens when the creator wants to change it.
  const [linkOpen, setLinkOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(!!setup?.notes);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [conflictingHandle, setConflictingHandle] = useState<string | null>(null);
  const [justSent, setJustSent] = useState(false);

  /* Bio checks: manual "Check again", plus a quiet background re-check while the code hasn't shown up. */
  const autoCheck = !verified && !formOpen && setup?.status === "Submitted" && readable && !owned;
  const { checking, checkMessage, blocked: submittedConflict, recheck, activity: submittedActivity, retryAt: submittedRetryAt } = useSubmittedBioCheck(application.id, setup, autoCheck, onUpdated);

  // A removed, blocked handle is refused straight away, before any lookup or automatic send.
  const reused = values.handle ? blockedRemovedHandle(application.proposal?.removedAccounts, normalizeHandle(values.handle, platform), platform.label) : null;
  const baseErrors = validateAccountOwnership(values, platform);
  const turnedDown = !reused && values.handle ? rejectedHandle(application.proposal?.rejectedAccounts, normalizeHandle(values.handle, platform), platform.label) : null;
  const errors = reused ? { ...baseErrors, handle: removedHandleMessage(reused.handle) } : turnedDown ? { ...baseErrors, handle: rejectedHandleMessage(turnedDown.handle) } : baseErrors;
  const visibleError = (key: keyof AccountOwnershipInput) => (touched[key] || (key === "handle" && reused) ? errors[key] : undefined);
  // Live lookup of the account while the form is open: steps tick off as the account and the code appear.
  const handleName = normalizeHandle(values.handle, platform);
  const liveHandle = formOpen && readable && !!code && !!handleName && !errors.handle ? handleName : null;
  const { preview: live, checkNow, activity: liveActivity, retryAt: liveRetryAt, notBefore: liveNotBefore } = useLivePreview(application.id, liveHandle, code, formOpen && readable);
  // While a re-check runs, keep showing what the last one found for this username.
  const liveShown = live.state === "checking" ? live.previous : isResolved(live) ? live : undefined;
  const accountFound = liveShown?.state === "found";
  const codeLive = liveShown?.state === "found" && liveShown.codeFound;
  const alreadyLinked = liveShown?.state === "already_linked" || conflictingHandle === handleName;
  const ready = Object.keys(errors).length === 0 && !!code && !alreadyLinked;

  /* Automatic sending: once the username checks out, it's sent for verification on its own after a short countdown. */
  const sendKey = JSON.stringify([handleName, values.profileUrl.trim(), values.notes.trim()]);
  const savedKey = setup ? JSON.stringify([setup.handle, (setup.profileUrl ?? "").trim(), (setup.notes ?? "").trim()]) : null;
  const [pausedKey, setPausedKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  // Instagram must have answered for this username: found, or limiting lookups (the bio check keeps retrying after
  // sending). A username that doesn't exist is never sent.
  const lookupSettled = !readable || (!!liveHandle && !!liveShown && liveShown.handle === liveHandle && liveShown.state !== "not_found");
  const autoSending = formOpen && ready && !submitting && lookupSettled && liveActivity === "active"
    && sendKey !== savedKey && sendKey !== pausedKey && sendKey !== failedKey;

  const set = (key: keyof AccountOwnershipInput, raw: string) => {
    if (key === "handle" && conflictingHandle && normalizeHandle(raw, platform) !== conflictingHandle) setConflictingHandle(null);
    setValues((prev) => {
      // The field already shows an "@" prefix, so a typed or pasted "@" is dropped straight away.
      const value = key === "handle" ? raw.replace(/^\s*@+/, "") : raw;
      const next = { ...prev, [key]: value };
      if (key === "handle" && !urlTouched) {
        const handle = normalizeHandle(value, platform);
        next.profileUrl = handle && platform.handleRule.test(handle) ? platform.profileUrl(handle) : "";
      }
      return next;
    });
  };
  const blur = (key: keyof AccountOwnershipInput) => {
    setTouched((prev) => ({ ...prev, [key]: true }));
    // Tidy pasted values: "@Name" or a full profile link become the bare handle.
    if (key === "handle" && values.handle) setValues((prev) => ({ ...prev, handle: normalizeHandle(prev.handle, platform) }));
  };

  const submit = async () => {
    setTouched({ handle: true, profileUrl: true, notes: true });
    if (!ready || submitting) return;
    const key = sendKey;
    setSubmitting(true);
    setServerError(null);
    setFailedKey(null);
    try {
      const response = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ applicationId: application.id, handle: handleName, profileUrl: values.profileUrl, notes: values.notes }),
      });
      const payload = await response.json().catch(() => null);
      if (payload?.code === INSTAGRAM_USERNAME_ALREADY_LINKED) {
        setConflictingHandle(handleName);
        return;
      }
      if (!response.ok) throw new Error(payload?.error || "Your account couldn't be sent. Try again.");
      setEditing(false);
      setJustSent(true);
      onUpdated(payload);
    } catch (error) {
      // Don't resend the same details on a loop: the creator retries, or changes something.
      setFailedKey(key);
      setServerError(error instanceof Error ? error.message : "Your account couldn't be sent. Try again.");
    } finally {
      setSubmitting(false);
    }
  };
  const submitRef = useRef(submit);
  useEffect(() => { submitRef.current = submit; });
  useEffect(() => {
    if (!autoSending) return;
    const timer = window.setTimeout(() => void submitRef.current(), AUTO_SEND_MS);
    return () => window.clearTimeout(timer);
  }, [autoSending, sendKey]);

  /* ---------------- Verified ---------------- */
  if (verified) {
    return (
      <section aria-label={`${platform.label} account`} className="flex flex-wrap items-center gap-3 rounded-xl border border-[#b9d5c0] bg-[#f1f8ef] p-3.5 sm:flex-nowrap sm:p-4">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-[#2e7d4f] ring-1 ring-[#b9d5c0]">
          <PlatformGlyph platform={platform} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13.5px] font-semibold text-[#1a201c]">
            {platform.label} account verified
            <UiIcon.Check className="h-4 w-4 text-[#2e7d4f]" />
          </div>
          <p className="text-[12.5px] leading-5 text-[#3b443e]">
            {setup ? (
              <>
                <a href={setup.profileUrl} target="_blank" rel="noreferrer noopener" className="font-semibold text-[#2b5d4a] underline-offset-2 hover:underline">
                  @{setup.handle}
                </a>{" "}
                · post the gig&apos;s reels here. {pay ? `You earn ${pay}, paid to your wallet.` : "Approved posts are paid to your wallet."}
                {setup.verifyCode ? <span className="text-[#616a64]"> You can remove {setup.verifyCode} from the bio now.</span> : null}
              </>
            ) : (
              `Post the gig's reels on this account. ${pay ? `You earn ${pay}, paid to your wallet.` : "Approved posts are paid to your wallet."}`
            )}
          </p>
        </div>
        {onOpenStats ? (
          <Button size="sm" variant="primary" onClick={onOpenStats} className="w-full shrink-0 min-[460px]:w-auto">
            View stats
          </Button>
        ) : null}
      </section>
    );
  }

  /* ---------------- Submitted, waiting for screening ---------------- */
  if (!formOpen && setup) {
    const ownership = setup.ownership ?? (readable ? "missing" : "manual");
    const shownCode = code ?? setup.verifyCode ?? "your code";
    const status = submittedConflict
      ? {
          tone: "warning" as const,
          pill: "Already linked",
          title: INSTAGRAM_USERNAME_ALREADY_LINKED_MESSAGE,
          detail: <LinkedUsernameHelp />,
        }
      : owned
      ? {
          tone: "success" as const,
          pill: "Ownership confirmed",
          title: "Code found in your bio",
          detail: `The team is now reviewing @${setup.handle} against the brief. You'll get an email as soon as they decide.`,
        }
      : ownership === "manual"
        ? {
            tone: "info" as const,
            pill: "With the team",
            title: "The team will confirm your code",
            detail: `Keep ${shownCode} in your ${platform.label} bio. The reviewer looks for it when they open your profile.`,
          }
        : ownership === "unreadable"
          ? {
              tone: "neutral" as const,
              pill: "Pending",
              title: "Bio verification pending",
              detail: accountOwnershipDetail(setup),
            }
          : setup.isPrivate
            ? {
                tone: "warning" as const,
                pill: "Action needed",
                title: "Your account is private",
                detail: `Save your code in the bio and make @${setup.handle} public so the team can verify this account.`,
              }
            : {
                tone: "warning" as const,
                pill: "Action needed",
                title: "Add your code to the bio",
                detail: `Paste ${shownCode} anywhere in the @${setup.handle} bio and save. Changes can take a minute to show up.`,
              };
    // The dashboard's tints: green once the code is found, amber when the creator has something to do, blue while
    // it's with the team, sage while we keep retrying.
    const toneClass = {
      success: { panel: "border-[#b9d5c0] bg-[#f1f8ef]", icon: "bg-[#2e7d4f] text-white", pill: "bg-[#e3f1df] text-[#1f5131]", title: "text-[#1f5131]" },
      warning: { panel: "border-[#ecdcb4] bg-[#fdf9ef]", icon: "bg-white text-[#9a5b00] ring-1 ring-[#ecdcb4]", pill: "bg-[#fdf0d2] text-[#6b4a05]", title: "text-[#1a201c]" },
      info: { panel: "border-[#d7e4f3] bg-[#f5f9fd]", icon: "bg-white text-[#1f4a73] ring-1 ring-[#d7e4f3]", pill: "bg-[#e0ecf8] text-[#1f4a73]", title: "text-[#1a201c]" },
      neutral: { panel: "border-[#dbe7dc] bg-[#f6faf5]", icon: "bg-white text-[#2e7d4f] ring-1 ring-[#dbe7dc]", pill: "bg-[#eef1ed] text-[#4b544e]", title: "text-[#1a201c]" },
    }[status.tone];
    const stats = [
      setup.followers !== undefined ? `${formatCompact(setup.followers)} ${setup.followers === 1 ? "follower" : "followers"}` : null,
      setup.posts !== undefined ? `${formatCompact(setup.posts)} ${setup.posts === 1 ? "post" : "posts"}` : null,
    ].filter(Boolean);
    const editHref = platform.id === "instagram" ? INSTAGRAM_EDIT_PROFILE : setup.profileUrl || undefined;
    const nextCheck = submittedActivity === "offline" ? "You're offline. Checks resume when you reconnect."
      : submittedActivity === "hidden" ? "Checks resume when you return to this tab."
      : checking ? "Checking your saved bio…"
      : submittedRetryAt ? <>Next automatic check at <time dateTime={new Date(submittedRetryAt).toISOString()}>{new Date(submittedRetryAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</time></>
      : "Checks run automatically while this page is open.";
    return (
      <section aria-labelledby={`${uid}-title`} className="@container overflow-hidden rounded-2xl border border-[#dfe3de] bg-white shadow-[0_1px_2px_rgba(26,32,28,0.04)]">
        {justSent ? (
          <div role="status" className={cx("flex items-center gap-2 border-b px-4 py-2.5 text-[12.5px] font-semibold @md:px-5", owned ? "border-[#cfe3d4] bg-[#f1f8ef] text-[#1f5131]" : "border-[#dbe7dc] bg-[#f6faf5] text-[#1f5131]")}>
            <UiIcon.Check className="h-4 w-4 shrink-0" />
            {owned ? "Account sent and verified. It's now with the team." : readable ? "Account sent. Add your code to the bio to finish." : "Account sent. The team will confirm your code."}
          </div>
        ) : null}

        {removal ? <RelinkNotice removal={{ ...removal, blockRelink: removedBlocked }} removals={removalCount} gigTitle={gig.title} compact /> : null}

        {/* Header: account, status and a small edit link */}
        <div className="flex items-start gap-3 p-4 @md:p-5">
          <span className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#f1f3f0] text-[#1a201c] ring-1 ring-[#e3e5e1]">
            <PlatformGlyph platform={platform} />
            {owned ? (
              <span className="verify-pop absolute -bottom-1 -right-1 flex h-[18px] w-[18px] items-center justify-center rounded-full bg-[#2e7d4f] text-white ring-2 ring-white" aria-hidden="true">
                <UiIcon.Check className="h-2.5 w-2.5" />
              </span>
            ) : null}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <h3 id={`${uid}-title`} className="min-w-0 max-w-full truncate text-[15px] font-semibold text-[#1a201c]">
                @{setup.handle}
              </h3>
              <span className={cx("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold", toneClass.pill)}>{status.pill}</span>
            </div>
            <p className="mt-0.5 truncate text-[12px] text-[#616a64]">
              {platform.label} · {gig.company}
              {stats.length ? <span className="tabular-nums"> · {stats.join(" · ")}</span> : null}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="-mr-1.5 -mt-1 inline-flex h-9 shrink-0 items-center gap-1 rounded-lg px-2.5 text-[12.5px] font-semibold text-[#2b5d4a] transition hover:bg-[#f1f4f1] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/40"
          >
            Edit
          </button>
        </div>

        <div className="space-y-4 px-4 pb-4 @md:px-5 @md:pb-5">
          <Progress step={owned ? 2 : 1} />

          {/* Where verification stands, and what to do */}
          <div className={cx("overflow-hidden rounded-xl border", toneClass.panel)}>
            <div className="flex items-start gap-3 p-3.5 @md:p-4">
              <span className={cx("relative grid h-8 w-8 shrink-0 place-items-center rounded-full", toneClass.icon)} aria-hidden="true">
                {checking ? <span className="verify-orbit absolute -inset-1 rounded-full border-2 border-[#2e7d4f] border-b-transparent border-r-transparent" /> : null}
                {owned ? <UiIcon.Check className="h-4 w-4" /> : <UiIcon.Shield className="h-4 w-4" />}
              </span>
              <div className="min-w-0 flex-1">
                <p className={cx("text-[13.5px] font-semibold leading-5", toneClass.title)}>{status.title}</p>
                <p className="mt-0.5 text-[12.5px] leading-5 text-[#4b544e]">{status.detail}</p>
                {setup.checkedAt && ownership !== "manual" ? <p className="mt-1 text-[11px] text-[#7a827c]">Last checked {relative(setup.checkedAt)}</p> : null}
              </div>
            </div>

            {!owned && !submittedConflict ? (
              <div className="border-t border-black/[0.05] bg-white/70 p-3.5 @md:p-4">
                <p className="text-[12px] leading-5 text-[#4b544e]">
                  Copy your code, paste it anywhere in the {platform.label} bio and save.{readable ? " We'll spot it on our own." : " The reviewer looks for it."}
                </p>
                <div className="mt-2.5 grid grid-cols-1 gap-2 min-[400px]:flex min-[400px]:flex-wrap min-[400px]:items-center">
                  <CodeSlot code={code} error={codeError} onRetry={retryCode} />
                  {editHref ? (
                    <a href={editHref} target="_blank" rel="noreferrer noopener" className={buttonClassName("secondary", "md", "gap-1.5")}>
                      {platform.id === "instagram" ? "Open Instagram" : "Open profile"}
                      <UiIcon.External className="h-3.5 w-3.5" />
                    </a>
                  ) : null}
                </div>
              </div>
            ) : null}

            {((autoCheck && !submittedConflict) || checkMessage) ? (
              <div className="space-y-1.5 border-t border-black/[0.05] px-3.5 py-2.5 @md:px-4">
                {autoCheck ? (
                  <div className="flex items-center justify-between gap-3">
                    <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-[#616a64]">
                      <span className={cx("h-1.5 w-1.5 shrink-0 rounded-full bg-[#2e7d4f]", checking && "animate-pulse")} aria-hidden="true" />
                      <span className="min-w-0">{nextCheck}</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => void recheck()}
                      disabled={checking || submittedActivity !== "active"}
                      className="inline-flex h-8 shrink-0 items-center rounded-lg border border-[#d9ddd8] bg-white px-3 text-[12px] font-semibold text-[#1a201c] transition hover:bg-[#f7f8f6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/40 disabled:text-[#9aa29c]"
                    >
                      {checking ? "Checking…" : "Check now"}
                    </button>
                  </div>
                ) : null}
                {checkMessage ? (
                  <p role="status" className="text-[11.5px] font-medium leading-[1.1rem] text-[#3b443e]">
                    {checkMessage}
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Footer */}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-t border-[#ebedea] pt-3 text-[11.5px] text-[#7a827c]">
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              {setup.profileUrl ? (
                <a href={setup.profileUrl} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 font-semibold text-[#2b5d4a] underline-offset-2 hover:underline">
                  View profile
                  <UiIcon.External className="h-3 w-3 shrink-0" />
                </a>
              ) : null}
              <span>
                Sent {relative(setup.submittedAt)}
                {setup.revision > 1 ? ` (update ${setup.revision - 1})` : ""}
              </span>
            </span>
            <span className="flex items-center gap-1.5">
              <UiIcon.Shield className="h-3.5 w-3.5 shrink-0 text-[#2e7d4f]" />
              No password needed
            </span>
          </div>
        </div>
      </section>
    );
  }

  /* ---------------- Form (first time, after a change request, or editing) ---------------- */
  // Platform defaults stay one tap away; the gig's own instructions are shown up front because they differ per gig.
  const checklist = platform.steps.slice(0, -1);
  const ids = { handle: `${uid}-handle`, profileUrl: `${uid}-url`, notes: `${uid}-notes` };
  const urlLooksRight = !!values.profileUrl && isPlatformProfileUrl(values.profileUrl, platform);
  const showLinkField = linkOpen || !!visibleError("profileUrl") || (!!values.handle && !values.profileUrl);
  const handleOk = !!values.handle && !errors.handle;
  const handleError = alreadyLinked ? INSTAGRAM_USERNAME_ALREADY_LINKED_MESSAGE : visibleError("handle");
  /* ---------------- Automatic verification ---------------- */
  const shownCodeLabel = code ?? "your code";
  const failed = failedKey === sendKey;
  const paused = pausedKey === sendKey && !autoSending;
  const unchanged = !!setup && sendKey === savedKey;
  const lookedUp = !!liveShown && liveShown.handle === liveHandle ? liveShown : undefined;
  const limited = lookedUp && (lookedUp.state === "unreadable" || lookedUp.state === "error");
  const notFound = lookedUp?.state === "not_found";
  const facts = lookedUp?.state === "found"
    ? [
        lookedUp.followers !== undefined ? `${formatCompact(lookedUp.followers)} ${lookedUp.followers === 1 ? "follower" : "followers"}` : null,
        lookedUp.posts !== undefined ? `${formatCompact(lookedUp.posts)} ${lookedUp.posts === 1 ? "post" : "posts"}` : null,
        lookedUp.isPrivate === undefined ? null : lookedUp.isPrivate ? "Private" : "Public",
      ].filter(Boolean).join(" · ")
    : "";
  const nextLookup = liveRetryAt && live.state !== "checking"
    ? ` Next check at ${new Date(liveRetryAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}.`
    : "";
  const statusStages: PipelineStage[] = [
    {
      label: readable ? "Account" : "Username",
      state: !readable ? "done" : lookedUp?.state === "found" ? "done" : notFound ? "blocked" : "active",
    },
    {
      label: readable ? "Code in bio" : "Team checks code",
      state: !readable ? "waiting" : codeLive ? "done" : lookedUp?.state === "found" ? "active" : "waiting",
    },
    { label: "Sent", state: failed ? "blocked" : submitting || autoSending ? "active" : "waiting" },
  ];
  const statusButton = "inline-flex h-8 items-center justify-center gap-1 rounded-lg px-3 text-[12px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/40 disabled:opacity-50";
  const sendNow = (label: string) => (
    <button type="submit" disabled={submitting || !ready} className={cx(statusButton, "bg-[#1f2b24] text-white hover:bg-[#2b3a31]")}>
      {label}
    </button>
  );
  const status: { tone: PipelineTone; headline: string; detail?: string; action?: ReactNode } = submitting
    ? { tone: "active", headline: `Sending @${handleName} for verification…`, detail: readable ? "Reading the bio as we send it." : "This takes a few seconds." }
    : failed
      ? { tone: "bad", headline: "Couldn't send yet", detail: "Try again, or change the details.", action: sendNow("Try again") }
      : notFound
        ? {
            tone: "bad",
            headline: `No ${platform.label} account called @${handleName}`,
            detail: `Check the spelling, or finish creating it first.${nextLookup}`,
            action: (
              <button type="button" onClick={checkNow} disabled={live.state === "checking" || liveActivity !== "active" || (liveNotBefore !== undefined && Date.now() < liveNotBefore)} className={cx(statusButton, "border border-[#d9ddd8] bg-white text-[#1a201c] hover:bg-[#f7f8f6]")}>
                {live.state === "checking" ? "Checking…" : "Check again"}
              </button>
            ),
          }
        : autoSending
          ? {
              tone: codeLive ? "good" : "active",
              headline: codeLive ? `Code found in @${handleName}'s bio` : limited ? "Bio verification pending" : readable ? `Found @${handleName}` : `@${handleName} looks right`,
              detail: `Sending for verification automatically${codeLive || !readable ? "." : limited ? ". We'll keep checking the bio for you." : `. Add ${shownCodeLabel} to the bio any time; we'll spot it.`}`,
              action: (
                <>
                  <button type="button" onClick={() => setPausedKey(sendKey)} className={cx(statusButton, "text-[#616a64] hover:bg-[#f1f3f0] hover:text-[#1a201c]")}>
                    Cancel
                  </button>
                  {sendNow("Send now")}
                </>
              ),
            }
          : paused
            ? { tone: "neutral", headline: "Sending paused", detail: "Send it when you're ready, or edit the username.", action: sendNow("Send now") }
            : unchanged
              ? {
                  tone: "neutral",
                  headline: changesRequested ? "Update what the team asked for" : "No changes to send",
                  detail: changesRequested ? "Changes send automatically. If the fix was in your bio, resend as is." : "Change the username or link and the update sends automatically.",
                  action: changesRequested && ready ? sendNow("Resend as is") : undefined,
                }
              : !code
                ? { tone: "active", headline: "Preparing your code…" }
                : liveActivity === "offline"
                  ? { tone: "neutral", headline: "You're offline", detail: "We'll look the account up when you reconnect." }
                  : { tone: "active", headline: `Finding @${handleName} on ${platform.label}…`, detail: facts || "This takes a moment." };
  const showStatus = formOpen && handleOk && !handleError;

  const steps: { title: string; hint?: string; done?: boolean; body: ReactNode }[] = [
    {
      title: relink ? `Create a ${freshAccount ? "fresh" : "new"} ${platform.label} account` : `Create or choose your ${platform.label} account`,
      done: accountFound,
      hint: relink
        ? `Use it only for this gig's content, not @${removal?.handle ?? "the removed account"}. It needs to be public${platform.id === "instagram" ? " and set to Creator" : ""}.`
        : platform.id === "instagram" ? "Start a new one or use one you already run. It needs to be public and set to Creator." : "Start a new one or use one you already run. It needs to be public.",
      body: (
        <div className="space-y-2">
          {adminSteps.length ? (
            <ul className="space-y-1.5 rounded-lg bg-[#f7f8f6] p-3">
              <li className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#7a827c]">From {gig.company}</li>
              {adminSteps.map((step) => (
                <li key={step} className="flex gap-2 text-[12.5px] leading-5 text-[#3b443e]">
                  <UiIcon.Check className="mt-1 h-3 w-3 shrink-0 text-[#2e7d4f]" />
                  {step}
                </li>
              ))}
            </ul>
          ) : null}
          <details className="group text-[12.5px]">
            <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-semibold text-[#2b5d4a] hover:underline [&::-webkit-details-marker]:hidden">
              How to get it ready
              <UiIcon.ChevronDown className="h-3.5 w-3.5 transition group-open:rotate-180" />
            </summary>
            <ul className="mt-2 space-y-1.5">
              {checklist.map((step) => (
                <li key={step} className="flex gap-2 leading-5 text-[#4b544e]">
                  <span className="mt-2 h-1 w-1 shrink-0 rounded-full bg-[#9aa29c]" aria-hidden="true" />
                  {step}
                </li>
              ))}
            </ul>
          </details>
        </div>
      ),
    },
    {
      title: "Add this code to the bio",
      done: codeLive,
      hint: readable ? "Paste it anywhere in the bio and save. We'll spot it on our own." : "Paste it anywhere in the bio and save.",
      body: (
        <div className="flex flex-wrap items-center gap-2">
          <CodeSlot code={code} error={codeError} onRetry={retryCode} size="lg" />
          {platform.id === "instagram" ? (
            <a href={INSTAGRAM_EDIT_PROFILE} target="_blank" rel="noreferrer noopener" className={buttonClassName("secondary", "lg", "gap-1.5")}>
              Open Instagram
              <UiIcon.External className="h-3.5 w-3.5" />
            </a>
          ) : null}
        </div>
      ),
    },
    {
      title: "Enter its username",
      done: handleOk && !errors.profileUrl,
      body: (
        <div className="space-y-3">
          <div>
            <label htmlFor={ids.handle} className="sr-only">
              {platform.label} username
            </label>
            <div className={cx("flex items-center overflow-hidden rounded-lg border bg-white shadow-[0_1px_2px_rgba(26,32,28,0.04)] focus-within:ring-2", fieldTone(handleError))}>
              <span className="pl-3 text-[15px] text-[#8a928c]" aria-hidden="true">
                @
              </span>
              <input
                id={ids.handle}
                value={values.handle}
                onChange={(event) => set("handle", event.target.value)}
                onBlur={() => blur("handle")}
                placeholder="your.username"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="off"
                enterKeyHint="done"
                aria-invalid={!!handleError}
                aria-describedby={handleError ? `${ids.handle}-error` : `${ids.handle}-link`}
                className="h-11 min-w-0 flex-1 bg-transparent pl-0.5 pr-3 text-[16px] text-[#1a201c] outline-none placeholder:text-[#9aa29c] sm:text-[14px]"
              />
              {handleOk && !alreadyLinked ? <UiIcon.Check className="mr-3 h-4 w-4 shrink-0 text-[#2e7d4f]" /> : null}
            </div>
            {handleError ? (
              <p id={`${ids.handle}-error`} role={alreadyLinked ? "alert" : undefined} className="mt-1.5 text-[12px] text-[#b42318]">
                {handleError} {alreadyLinked ? <LinkedUsernameHelp /> : null}
              </p>
            ) : showStatus ? (
              <AutoVerifyStatus stages={statusStages} tone={status.tone} headline={status.headline} detail={status.detail} countdown={autoSending} action={status.action} />
            ) : (
              <p className="mt-1.5 flex items-center gap-1.5 text-[11.5px] text-[#7a827c]">
                <UiIcon.Shield className="h-3.5 w-3.5 shrink-0 text-[#2e7d4f]" />
                {readable ? "We verify it automatically as soon as you enter it. No button needed." : "It's sent to the team automatically once you enter it."}
              </p>
            )}
          </div>

          {showLinkField ? (
            <Field label="Profile link" htmlFor={ids.profileUrl} error={visibleError("profileUrl")} hint="Copy it from the profile's Share option.">
              <input
                id={ids.profileUrl}
                type="url"
                inputMode="url"
                value={values.profileUrl}
                onChange={(event) => {
                  setUrlTouched(true);
                  set("profileUrl", event.target.value);
                }}
                onBlur={() => blur("profileUrl")}
                placeholder={platform.profileUrl("your.username") || "https://"}
                autoCapitalize="none"
                spellCheck={false}
                aria-invalid={!!visibleError("profileUrl")}
                aria-describedby={visibleError("profileUrl") ? `${ids.profileUrl}-error` : undefined}
                className={cx(fieldClass, fieldTone(visibleError("profileUrl")))}
              />
            </Field>
          ) : urlLooksRight ? (
            <p id={`${ids.handle}-link`} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-[#616a64]">
              <a href={values.profileUrl} target="_blank" rel="noreferrer noopener" className="inline-flex min-w-0 items-center gap-1 font-medium text-[#2b5d4a] underline-offset-2 hover:underline">
                <span className="truncate">{values.profileUrl.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}</span>
                <UiIcon.External className="h-3 w-3 shrink-0" />
              </a>
              <button type="button" onClick={() => setLinkOpen(true)} className="font-semibold text-[#616a64] underline-offset-2 hover:text-[#1a201c] hover:underline">
                Change link
              </button>
            </p>
          ) : null}

          {noteOpen ? (
            <Field label="Note for the reviewer" optional htmlFor={ids.notes} error={visibleError("notes")}>
              <input
                id={ids.notes}
                value={values.notes}
                maxLength={ACCOUNT_LIMITS.notes}
                onChange={(event) => set("notes", event.target.value)}
                onBlur={() => blur("notes")}
                placeholder="e.g. The account is private until tonight"
                aria-invalid={!!visibleError("notes")}
                className={cx(fieldClass, fieldTone(visibleError("notes")))}
              />
            </Field>
          ) : (
            <button type="button" onClick={() => setNoteOpen(true)} className="text-[12px] font-semibold text-[#616a64] underline-offset-2 hover:text-[#1a201c] hover:underline">
              + Add a note for the team
            </button>
          )}
        </div>
      ),
    },
  ];

  return (
    <section aria-labelledby={`${uid}-title`} className="@container overflow-hidden rounded-2xl border border-[#dfe3de] bg-white shadow-[0_1px_2px_rgba(26,32,28,0.04)]">
      {/* Header */}
      <div className="flex items-start gap-3 p-4 @md:p-5">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#f1f3f0] text-[#1a201c] ring-1 ring-[#e3e5e1]">
          <PlatformGlyph platform={platform} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 id={`${uid}-title`} className="text-[15.5px] font-semibold tracking-[-0.01em] text-[#1a201c]">
            {changesRequested ? `Update your ${platform.label} account` : relink ? `Link a ${freshAccount ? "fresh" : "new"} ${platform.label} account` : `Set up your ${platform.label} account`}
          </h3>
          <p className="mt-0.5 text-[12.5px] leading-5 text-[#616a64]">
            {relink ? (
              <>
                Your approval for {gig.title} stays. Link an account used only for gig content{pay ? <> and keep earning <span className="font-semibold text-[#1f5131]">{pay}</span> once it&apos;s approved</> : null}.
              </>
            ) : pay ? (
              <>
                Earn <span className="font-semibold text-[#1f5131]">{pay}</span> posting {gig.company}&apos;s reels from a new or existing account.
              </>
            ) : (
              `Post ${gig.company}'s reels from a new or existing account and get paid for approved posts.`
            )}{" "}
            {relink ? "About 5 minutes." : "Takes about 5 minutes."}
          </p>
        </div>
      </div>

      <div className="h-1 bg-[#eef1ed]" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={steps.length} aria-valuenow={steps.filter((step) => step.done).length}>
        <div className="h-full bg-[#2e7d4f] transition-[width] duration-500 ease-out" style={{ width: `${(steps.filter((step) => step.done).length / steps.length) * 100}%` }} />
      </div>

      {lastRejection ? (
        <div role="alert" className="mx-4 mt-4 rounded-xl border border-[#f3cdc8] bg-[#fdf2f1] px-3.5 py-3 @md:mx-5">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] font-semibold text-[#8e1f1a]">
            <span className="[overflow-wrap:anywhere]">@{lastRejection.handle} wasn&apos;t accepted</span>
            <span className="text-[11.5px] font-normal text-[#a3524b]">{relative(lastRejection.rejectedAt)}</span>
          </p>
          {lastRejection.message ? <p className="mt-0.5 text-[12.5px] leading-5 text-[#5c1a16] [overflow-wrap:anywhere]">{lastRejection.message}</p> : null}
          <p className="mt-1 text-[12px] leading-5 text-[#7a3a34]">You&apos;re still approved for this gig. Link a different account below; @{lastRejection.handle} can&apos;t be sent again.</p>
        </div>
      ) : null}

      {removal && !changesRequested ? <RelinkNotice removal={{ ...removal, blockRelink: removedBlocked }} removals={removalCount} gigTitle={gig.title} /> : null}

      {changesRequested && setup?.reviewNote ? (
        <div role="alert" className="mx-4 mt-4 rounded-lg border border-[#f3cdc8] bg-[#fdf2f1] px-3.5 py-3 @md:mx-5">
          <div className="text-[12px] font-semibold text-[#8e1f1a]">
            What to fix{setup.reviewedAt ? ` · ${relative(setup.reviewedAt)}` : ""}
          </div>
          <p className="mt-0.5 whitespace-pre-line text-[13px] leading-5 text-[#5c1a16]">{setup.reviewNote}</p>
        </div>
      ) : null}

      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        aria-describedby={serverError ? `${uid}-server-error` : undefined}
        className="p-4 @md:p-5"
      >
        <ol className="space-y-0">
          {steps.map((step, index) => (
            <li key={step.title} className="relative flex gap-3.5 pb-6 last:pb-2">
              {/* Rail between step markers */}
              {index < steps.length - 1 ? <span className={cx("absolute left-[13px] top-8 bottom-1 w-px transition-colors", step.done ? "bg-[#9cc9a8]" : "bg-[#e3e5e1]")} aria-hidden="true" /> : null}
              <span
                className={cx(
                  "relative z-[1] flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[12px] font-bold transition-colors",
                  step.done ? "bg-[#2e7d4f] text-white" : "bg-[#1f2b24] text-white"
                )}
                aria-hidden="true"
              >
                {step.done ? <UiIcon.Check className="h-3.5 w-3.5" /> : index + 1}
              </span>
              <div className="min-w-0 flex-1 pt-0.5">
                <h4 className="text-[14px] font-semibold text-[#1a201c]">{step.title}</h4>
                {step.hint ? <p className="mt-0.5 text-[12.5px] leading-5 text-[#616a64]">{step.hint}</p> : null}
                <div className="mt-2.5">{step.body}</div>
              </div>
            </li>
          ))}
        </ol>

        <div className="mt-2 space-y-3 border-t border-[#ebedea] pt-4">
          {serverError ? (
            <p id={`${uid}-server-error`} role="alert" className="flex items-start gap-2 rounded-lg border border-[#f3cdc8] bg-[#fdf2f1] px-3 py-2.5 text-[12.5px] text-[#8e1f1a]">
              <UiIcon.Close className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {serverError}
            </p>
          ) : null}

          <div className="flex flex-col gap-2.5 @md:flex-row @md:items-center @md:justify-between">
            <p className="flex items-start gap-1.5 text-[11.5px] leading-[1.1rem] text-[#7a827c]">
              <UiIcon.Shield className="mt-px h-3.5 w-3.5 shrink-0 text-[#2e7d4f]" />
              <span>No password needed. By adding a username you confirm you own the account and will post the gig&apos;s reels on it.</span>
            </p>
            {editing ? (
              <Button
                size="md"
                className="w-full shrink-0 @md:w-auto"
                onClick={() => {
                  setEditing(false);
                  setServerError(null);
                }}
                disabled={submitting}
              >
                Cancel
              </Button>
            ) : null}
          </div>
        </div>
      </form>
    </section>
  );
}
