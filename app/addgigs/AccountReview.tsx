"use client";

import { useState } from "react";
import { accountOwnershipDetail, type AccountOwnership, type AccountSetupView } from "@/lib/accountSetup";
import { ICONS, Icon, SectionLabel, Spinner, StatusChip, btnGhost, btnIcon, btnPrimary, fieldClass, formatDateTime, formatRelative } from "./adminUi";

// Content Posting applications: the account the creator made for the gig. Ownership is proven by the application's
// code in the bio (read automatically on Instagram), so no login is needed. The admin opens the profile, ticks the
// checks, then approves (sidebar) or sends it back with a note. Older submissions may still carry a password.

const CHANGE_PRESETS = [
  "Add the verification code to the bio and save it, then check again.",
  "Make the account public for a moment so we can read the bio.",
  "The username doesn't match the format in the brief.",
  "This account isn't new: it already has posts or followers.",
  "Switch it to a Professional / Creator account.",
  "Add the profile photo and bio from the brief.",
];

const CHECKS = ["Verification code is in the bio", "Username and profile match the brief", "Fresh account: no old posts or followers"];

const OWNERSHIP: Record<AccountOwnership, { label: string; tone: "info" | "warning" | "success" | "neutral" }> = {
  found: { label: "Found in bio", tone: "success" },
  missing: { label: "Not in bio yet", tone: "warning" },
  unreadable: { label: "Verification pending", tone: "neutral" },
  manual: { label: "Check on profile", tone: "info" },
};

const STATUS: Record<AccountSetupView["status"], { label: string; tone: "info" | "warning" | "success" }> = {
  Submitted: { label: "Ready to check", tone: "info" },
  ChangesRequested: { label: "Waiting on creator", tone: "warning" },
  Verified: { label: "Verified", tone: "success" },
};

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(key);
      window.setTimeout(() => setCopied((current) => (current === key ? null : current)), 1500);
    } catch {
      // clipboard unavailable
    }
  };
  return { copied, copy };
}

export default function AccountReview({
  setup,
  platformLabel,
  decided,
  onReveal,
  onCheck,
  onRequestChanges,
  relink,
}: {
  setup?: AccountSetupView;
  platformLabel: string;
  /** Application already approved or rejected: no more change requests. */
  decided: boolean;
  onReveal: () => Promise<string>;
  /** Re-reads the bio for the code now (no cooldown for the team). */
  onCheck: () => Promise<void>;
  onRequestChanges: (note: string) => Promise<void>;
  /** Approved application whose gig account the team removed: the creator links a fresh one, approved here. */
  relink?: { previousHandle: string; onApprove: () => Promise<void> };
}) {
  const { copied, copy } = useCopy();
  const [password, setPassword] = useState<string | null>(null);
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);
  // The code check ticks itself when the bio read found it; the other two are the reviewer's call.
  const [checks, setChecks] = useState<boolean[]>(() => CHECKS.map((_, index) => setup?.status === "Verified" || (index === 0 && setup?.ownership === "found")));
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);
  const approveRelink = async () => {
    if (!relink || approving) return;
    setApproving(true);
    setApproveError(null);
    try {
      await relink.onApprove();
    } catch (error) {
      setApproveError(error instanceof Error ? error.message : "Couldn't approve the account.");
    } finally {
      setApproving(false);
    }
  };
  const relinkBanner = relink ? (
    <p className="mt-2 flex items-start gap-2 rounded-[12px] border border-[#ecdcb4] bg-[#fff8e8] px-3.5 py-2.5 text-[12.5px] leading-5 text-[#6b4a05]">
      <Icon d={ICONS.alert} className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        <span className="font-semibold">Replacing @{relink.previousHandle}</span>, which the team removed. Review this account like a new application: approve it once every check passes, or reject it from the decision panel.
      </span>
    </p>
  ) : null;

  if (!setup) {
    return (
      <section>
        <SectionLabel>{platformLabel} account</SectionLabel>
        <div className="mt-2 flex items-start gap-3 rounded-[12px] border border-dashed border-[#e6cf9c] bg-[#fffaf0] px-3.5 py-3">
          <Icon d={ICONS.clock} className="mt-0.5 h-4 w-4 shrink-0 text-[#9a5b00]" />
          <div className="text-[13px] leading-5 text-[#5f4a1c]">
            <div className="font-semibold text-[#4a3a12]">{relink ? "Waiting for the creator to link a new account" : "Waiting for the creator to set up the account"}</div>
            {relink
              ? `@${relink.previousHandle} was removed. The creator's gig page asks for a fresh, dedicated ${platformLabel} account with their verification code in its bio.`
              : `They've been asked to create a fresh ${platformLabel} account and add their verification code to its bio. Approval unlocks once it arrives.`}
          </div>
        </div>
      </section>
    );
  }

  const status = STATUS[setup.status];
  const passwordKnown = password !== null;
  const loadPassword = async () => {
    if (passwordKnown) return password;
    setRevealing(true);
    setRevealError(null);
    try {
      const value = await onReveal();
      setPassword(value);
      return value;
    } catch (error) {
      setRevealError(error instanceof Error ? error.message : "Couldn't load the password.");
      return null;
    } finally {
      setRevealing(false);
    }
  };
  const checkBio = async () => {
    setChecking(true);
    setCheckError(null);
    try {
      await onCheck();
    } catch (error) {
      setCheckError(error instanceof Error ? error.message : "Couldn't read the bio.");
    } finally {
      setChecking(false);
    }
  };
  const ownership = setup.ownership === "unreadable" && setup.ownershipError === "not_found"
    ? { label: "Check username", tone: "warning" as const }
    : setup.ownership ? OWNERSHIP[setup.ownership] : null;
  const ownershipDetail = accountOwnershipDetail(setup, "admin");
  const owned = setup.ownership === "found";
  // A code found in the bio is a fact, not a judgement: that check stays ticked, even if found after the panel opened.
  const ticked = checks.map((value, index) => value || (index === 0 && owned));
  const stats = [
    setup.followers !== undefined ? `${setup.followers.toLocaleString("en-IN")} ${setup.followers === 1 ? "follower" : "followers"}` : null,
    setup.posts !== undefined ? `${setup.posts.toLocaleString("en-IN")} ${setup.posts === 1 ? "post" : "posts"}` : null,
    setup.isPrivate === true ? "Private" : setup.isPrivate === false ? "Public" : null,
  ].filter(Boolean);
  const sendChanges = async () => {
    if (!note.trim() || sending) return;
    setSending(true);
    setSendError(null);
    try {
      await onRequestChanges(note.trim());
      setComposing(false);
      setNote("");
    } catch (error) {
      setSendError(error instanceof Error ? error.message : "Couldn't send the request.");
    } finally {
      setSending(false);
    }
  };

  const rows: { key: string; label: string; value: string; href?: string; mono?: boolean }[] = [
    { key: "handle", label: "Username", value: `@${setup.handle}`, href: setup.profileUrl || undefined },
    ...(setup.email ? [{ key: "email", label: "Login email", value: setup.email, mono: true }] : []),
    ...(setup.phone ? [{ key: "phone", label: "Phone", value: setup.phone, mono: true }] : []),
  ];
  const checksDone = ticked.filter(Boolean).length;

  return (
    <section aria-label={`${platformLabel} account`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionLabel>{platformLabel} account</SectionLabel>
        <div className="flex items-center gap-2 text-[11.5px] text-[#7a827c]">
          <time dateTime={setup.submittedAt} title={formatDateTime(setup.submittedAt)}>
            {setup.revision > 1 ? "Resubmitted" : "Submitted"} {formatRelative(setup.submittedAt)}
            {setup.revision > 1 ? ` · revision ${setup.revision}` : ""}
          </time>
          <StatusChip label={status.label} tone={status.tone} />
        </div>
      </div>

      {relinkBanner}

      <div className="mt-2 overflow-hidden rounded-[14px] border border-[#e3e5e1]">
        <dl className="divide-y divide-[#eef0ec]">
          {rows.map((row) => (
            <div key={row.key} className="flex min-w-0 items-center gap-2 px-3.5 py-2">
              <dt className="w-24 shrink-0 text-[12px] text-[#7a827c] sm:w-28">{row.label}</dt>
              <dd className={`min-w-0 flex-1 truncate text-[13px] font-semibold text-[#1a201c] ${row.mono ? "tabular-nums" : ""}`}>
                {row.href ? (
                  <a href={row.href} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1 text-[#2b5d4a] underline-offset-2 hover:underline">
                    <span className="truncate">{row.value}</span>
                    <Icon d={ICONS.open} className="h-3.5 w-3.5 shrink-0" />
                  </a>
                ) : (
                  row.value
                )}
              </dd>
              <button type="button" className={btnIcon} onClick={() => void copy(row.key, row.key === "handle" ? setup.handle : row.value)} aria-label={`Copy ${row.label.toLowerCase()}`} title="Copy">
                <Icon d={copied === row.key ? ICONS.check : ICONS.copy} className={`h-4 w-4 ${copied === row.key ? "text-[#2e7d4f]" : ""}`} />
              </button>
            </div>
          ))}
          <div className="flex min-w-0 flex-wrap items-center gap-2 px-3.5 py-2">
            <dt className="w-24 shrink-0 text-[12px] text-[#7a827c] sm:w-28">Bio code</dt>
            <dd className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
              {setup.verifyCode ? <span className="font-mono text-[13px] font-semibold tracking-[0.06em] text-[#1a201c]">{setup.verifyCode}</span> : <span className="text-[12.5px] text-[#8a928c]">Not sent with this submission</span>}
              {ownership ? <StatusChip label={ownership.label} tone={ownership.tone} /> : null}
            </dd>
            {setup.verifyCode ? (
              <>
                <button type="button" className={btnIcon} onClick={() => void copy("code", setup.verifyCode ?? "")} aria-label="Copy code" title="Copy">
                  <Icon d={copied === "code" ? ICONS.check : ICONS.copy} className={`h-4 w-4 ${copied === "code" ? "text-[#2e7d4f]" : ""}`} />
                </button>
                {setup.ownership !== "manual" ? (
                  <button type="button" className={btnGhost} disabled={checking} onClick={() => void checkBio()}>
                    {checking ? <Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /> : <Icon d={ICONS.refresh} />}
                    {checking ? "Reading…" : decided || setup.status === "Verified" ? "Refresh bio" : "Check bio now"}
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
          {setup.biography !== undefined ? (
            <div className="flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1 px-3.5 py-2.5">
              <dt className="w-24 shrink-0 text-[12px] text-[#7a827c] sm:w-28">Bio read</dt>
              <dd className="min-w-0 flex-1 basis-40 whitespace-pre-wrap break-words text-[12.5px] leading-5 text-[#4b544e]">
                {setup.biography.trim() ? setup.biography : <span className="italic text-[#7a827c]">Bio is empty</span>}
              </dd>
            </div>
          ) : null}
          {ownershipDetail || setup.checkedAt ? (
            <div className="space-y-1 bg-[#fafbf9] px-3.5 py-2 text-[11.5px] leading-5 text-[#616a64]">
              {ownershipDetail ? <p>{ownershipDetail}</p> : null}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {setup.checkedAt && setup.ownership !== "manual" ? <span className="text-[#8a928c]">Last checked {formatRelative(setup.checkedAt)}</span> : null}
                {setup.ownership === "unreadable" && setup.profileUrl ? (
                  <a href={setup.profileUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-[#2b5d4a] underline-offset-2 hover:underline">
                    Review profile <Icon d={ICONS.open} className="h-3 w-3" />
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}
          {stats.length ? (
            <div className="flex min-w-0 items-center gap-2 px-3.5 py-2">
              <dt className="w-24 shrink-0 text-[12px] text-[#7a827c] sm:w-28">Public profile</dt>
              <dd className="min-w-0 flex-1 truncate text-[13px] font-semibold tabular-nums text-[#1a201c]">{stats.join(" · ")}</dd>
            </div>
          ) : null}
          {setup.hasPassword ? (
          <div className="flex min-w-0 items-center gap-2 px-3.5 py-2">
            <dt className="w-24 shrink-0 text-[12px] text-[#7a827c] sm:w-28">Password</dt>
            <dd className="min-w-0 flex-1 truncate font-mono text-[13px] font-semibold text-[#1a201c]">
              {!setup.hasPassword ? <span className="font-sans font-normal text-[#8a928c]">Not provided</span> : passwordVisible && passwordKnown ? password : "••••••••••"}
            </dd>
            {setup.hasPassword ? (
              <>
                <button
                  type="button"
                  className={btnIcon}
                  disabled={revealing}
                  onClick={async () => {
                    if (passwordVisible) return setPasswordVisible(false);
                    if ((await loadPassword()) !== null) setPasswordVisible(true);
                  }}
                  aria-label={passwordVisible ? "Hide password" : "Reveal password"}
                  title={passwordVisible ? "Hide" : "Reveal"}
                >
                  {revealing ? <Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /> : <Icon d={passwordVisible ? ICONS.eyeOff : ICONS.eye} className="h-4 w-4" />}
                </button>
                <button
                  type="button"
                  className={btnIcon}
                  disabled={revealing}
                  onClick={async () => {
                    const value = await loadPassword();
                    if (value !== null) void copy("password", value);
                  }}
                  aria-label="Copy password"
                  title="Copy"
                >
                  <Icon d={copied === "password" ? ICONS.check : ICONS.copy} className={`h-4 w-4 ${copied === "password" ? "text-[#2e7d4f]" : ""}`} />
                </button>
              </>
            ) : null}
          </div>
          ) : null}
        </dl>
        {checkError ? <p className="border-t border-[#f3d3cf] bg-[#fdf2f1] px-3.5 py-2 text-[12px] text-[#8e1f1a]">{checkError}</p> : null}
        {revealError ? <p className="border-t border-[#f3d3cf] bg-[#fdf2f1] px-3.5 py-2 text-[12px] text-[#8e1f1a]">{revealError}</p> : null}
        {setup.notes ? (
          <div className="border-t border-[#eef0ec] bg-[#fafbf9] px-3.5 py-2.5 text-[12.5px] leading-5 text-[#3b443e]">
            <span className="font-semibold text-[#1a201c]">Creator note: </span>
            {setup.notes}
          </div>
        ) : null}
        {setup.status === "ChangesRequested" && setup.reviewNote ? (
          <div className="border-t border-[#f1e2bf] bg-[#fffaf0] px-3.5 py-2.5 text-[12.5px] leading-5 text-[#5f4a1c]">
            <span className="font-semibold">You asked{setup.reviewedAt ? ` ${formatRelative(setup.reviewedAt)}` : ""}: </span>
            {setup.reviewNote}
          </div>
        ) : null}
      </div>

      {/* Verification aid: not saved, it just keeps the reviewer honest before approving. */}
      {setup.status !== "Verified" ? (
        <div className="mt-3 rounded-[12px] border border-[#e3e5e1] bg-[#fafbf9] p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-[#1a201c]">Before approving</span>
            <span className={`text-[11.5px] font-semibold tabular-nums ${checksDone === CHECKS.length ? "text-[#2e7d4f]" : "text-[#7a827c]"}`}>
              {checksDone}/{CHECKS.length}
            </span>
          </div>
          <div className="mt-2 grid gap-1.5 sm:grid-cols-3">
            {CHECKS.map((label, index) => (
              <label key={label} className="flex cursor-pointer items-start gap-2 rounded-[8px] px-1 py-1 text-[12.5px] leading-5 text-[#3b443e] hover:bg-[#f1f3f0]">
                <input
                  type="checkbox"
                  checked={ticked[index]}
                  disabled={index === 0 && owned}
                  onChange={(event) => setChecks((prev) => prev.map((value, i) => (i === index ? event.target.checked : value)))}
                  className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-[#1f2b24]"
                />
                {label}
              </label>
            ))}
          </div>
        </div>
      ) : null}

      {!decided && setup.status !== "Verified" ? (
        composing ? (
          <div className="mt-3 rounded-[12px] border border-[#e6cf9c] bg-[#fffaf0] p-3">
            <label htmlFor="account-change-note" className="text-[12.5px] font-semibold text-[#1a201c]">
              What should the creator change?
            </label>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {CHANGE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setNote((current) => (current.includes(preset) ? current : current.trim() ? `${current.trim()}\n${preset}` : preset))}
                  className="rounded-[999px] border border-[#e3d3ad] bg-[#fff] px-2.5 py-1 text-left text-[11.5px] font-medium text-[#5f4a1c] transition hover:bg-[#fdf3dc]"
                >
                  {preset}
                </button>
              ))}
            </div>
            <textarea
              id="account-change-note"
              className={`${fieldClass} mt-2 h-24 resize-y py-2.5 leading-6`}
              value={note}
              maxLength={1000}
              onChange={(event) => setNote(event.target.value)}
              placeholder="Be specific: the creator sees this note and gets an email."
            />
            {sendError ? <p className="mt-1.5 text-[12px] text-[#b42318]">{sendError}</p> : null}
            <div className="mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
              <button type="button" className={btnGhost} disabled={sending} onClick={() => setComposing(false)}>
                Cancel
              </button>
              <button type="button" className={btnPrimary} disabled={sending || !note.trim()} onClick={() => void sendChanges()}>
                {sending ? <Spinner /> : <Icon d={ICONS.send} />}
                Send to creator
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[12px] text-[#7a827c]">
              {setup.status === "ChangesRequested" ? "The creator can resubmit. You'll see the new details here." : relink ? "Approving links it to the creator's dashboard and emails them." : "Approve in the decision panel once every check passes."}
              {approveError ? <span role="alert" className="mt-1 block text-[#b42318]">{approveError}</span> : null}
            </p>
            <div className="flex flex-col gap-2 sm:flex-row">
              <button type="button" className={`${btnGhost} w-full sm:w-auto`} onClick={() => setComposing(true)}>
                <Icon d={ICONS.chat} />
                {setup.status === "ChangesRequested" ? "Send another note" : "Request changes"}
              </button>
              {relink && setup.status === "Submitted" ? (
                <button type="button" className={`${btnPrimary} w-full sm:w-auto`} disabled={approving} onClick={() => void approveRelink()}>
                  {approving ? <Spinner /> : <Icon d={ICONS.check} />}
                  Approve new account
                </button>
              ) : null}
            </div>
          </div>
        )
      ) : null}
    </section>
  );
}
