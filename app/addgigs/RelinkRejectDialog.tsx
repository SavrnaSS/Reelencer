"use client";

import { useState } from "react";
import type { RelinkCheck } from "@/lib/accountRelinkChecks";
import { reasonsFor, rejectionMessage, type RelinkRejectMode } from "@/lib/relinkRejection";
import { ConfirmDialog, ICONS, Icon, fieldClass } from "./adminUi";

const NOTE_LIMIT = 1000;
const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

/** What a flagged check means, in a few words: a check's own label ("Different account") reads like a pass. */
const FLAG_LABEL: Record<RelinkCheck["id"], string> = {
  ownership: "Code not in the bio",
  public: "Private profile",
  distinct: "Looks like the removed account",
  dedicated: "Has many existing posts",
  unused: "Used by someone else",
  history: "Removed more than once",
};

type Suggestion = { id: string; why: string | null };

/** The reason the checks point to, and why: shown on the chip so the reviewer sees what drove it. */
function suggest(mode: RelinkRejectMode, { checks, removals, rejectedBefore, newHandle }: { checks: RelinkCheck[]; removals: number; rejectedBefore: number; newHandle: string | null }): Suggestion {
  const failed = (id: RelinkCheck["id"], status: RelinkCheck["status"][] = ["fail"]) => checks.find((c) => c.id === id && status.includes(c.status));
  if (mode === "gig") {
    if (removals > 1 || rejectedBefore > 0) return { id: "repeat_violations", why: `${removals} removal${removals === 1 ? "" : "s"}${rejectedBefore ? ` and ${rejectedBefore} turned-down account${rejectedBefore === 1 ? "" : "s"}` : ""} on this gig.` };
    if (!newHandle) return { id: "no_account", why: "No replacement account has been sent." };
    const same = failed("distinct", ["fail", "warn"]);
    return { id: "same_account", why: same?.detail ?? null };
  }
  const used = failed("unused");
  if (used) return { id: "used_elsewhere", why: used.detail };
  const same = failed("distinct", ["fail", "warn"]);
  if (same) return { id: "same_account", why: same.detail };
  const hidden = failed("public");
  if (hidden) return { id: "inauthentic", why: hidden.detail };
  const owned = failed("ownership");
  if (owned) return { id: "ownership", why: owned.detail };
  const dedicated = failed("dedicated", ["warn"]);
  if (dedicated) return { id: "not_dedicated", why: dedicated.detail };
  return { id: "same_account", why: null };
}

/**
 * Reject, with the two outcomes the platform's application review has: turn this account down (the creator stays
 * approved and links a different one) or end their approval for the gig. Shows what the checks found, suggests a
 * reason from them, and previews the exact email before anything is sent.
 */
export default function RelinkRejectDialog({ who, gigTitle, removedHandle, newHandle, removals, rejectedBefore, checks = [], initialMode, canRejectAccount, busy, onCancel, onConfirm }: {
  who: string; gigTitle: string; removedHandle: string;
  /** The replacement account under review, if one was sent. */
  newHandle: string | null;
  /** Removals and earlier turned-down accounts on this gig: they steer the suggested reason. */
  removals: number; rejectedBefore: number;
  checks?: RelinkCheck[];
  initialMode: RelinkRejectMode; canRejectAccount: boolean; busy: boolean;
  onCancel: () => void; onConfirm: (mode: RelinkRejectMode, reason: string, note: string) => void;
}) {
  const context = { checks, removals, rejectedBefore, newHandle };
  const startMode: RelinkRejectMode = canRejectAccount ? initialMode : "gig";
  const [mode, setMode] = useState<RelinkRejectMode>(startMode);
  const [reason, setReason] = useState(() => suggest(startMode, context).id);
  // A reason the reviewer chose by hand survives an outcome switch; a suggested one follows the new suggestion.
  const [picked, setPicked] = useState(false);
  const [note, setNote] = useState("");
  const [understood, setUnderstood] = useState(false);
  const suggestion = suggest(mode, context);

  const switchMode = (next: RelinkRejectMode) => {
    if (next === mode) return;
    setMode(next);
    // Keep the chosen reason when it also fits the other outcome; otherwise take that outcome's suggestion.
    setReason((current) => (picked && reasonsFor(next).some((r) => r.id === current) ? current : suggest(next, context).id));
    setUnderstood(false);
  };

  const message = rejectionMessage(reason, note);
  const needsNote = reason === "other" && note.trim().length < 5;
  const blocked = needsNote || (mode === "gig" && !understood);
  const flagged = checks.filter((c) => c.status === "fail" || c.status === "warn");
  const turnedDownCount = rejectedBefore + 1;
  // A third strike is usually a pattern, not bad luck: offer the stronger outcome.
  const nudgeToGig = mode === "account" && (rejectedBefore >= 1 || removals >= 2);

  const options: Array<{ id: RelinkRejectMode; title: string; body: string; icon: string; disabled?: boolean }> = [
    { id: "account", title: "Turn down this account", icon: ICONS.refresh, disabled: !canRejectAccount, body: canRejectAccount ? `${who} stays approved and links a different account. @${newHandle} can't be sent again.` : "No account has been sent to turn down yet." },
    { id: "gig", title: "End approval for this gig", icon: ICONS.x, body: `Rejects ${who}'s application, like rejecting it in Applications. Wallet and past payouts stay.` },
  ];
  const followUps = mode === "gig"
    ? ["Their wallet balance and past payouts aren't affected.", "A link to find other gigs."]
    : ["They're still approved for this gig.", "Their bio code and the steps to link a different account."];

  return (
    <ConfirmDialog
      wide
      title={newHandle && mode === "account" ? `Reject @${newHandle}?` : `End ${who}'s approval?`}
      body={<span className="[overflow-wrap:anywhere]">{gigTitle}</span>}
      confirmLabel={mode === "gig" ? "End approval and email" : "Turn down and email"}
      tone="danger"
      icon={ICONS.x}
      busy={busy}
      confirmDisabled={blocked}
      footerHint={blocked ? (needsNote ? "Write a short note for “Other”." : "Tick the box above to end the approval.") : <span className="hidden sm:inline"><kbd className="rounded-[4px] border border-[#e3e5e1] bg-[#fafbf9] px-1 font-sans text-[10.5px]">⌘/Ctrl</kbd> + <kbd className="rounded-[4px] border border-[#e3e5e1] bg-[#fafbf9] px-1 font-sans text-[10.5px]">Enter</kbd> to send</span>}
      onCancel={onCancel}
      onConfirm={() => onConfirm(mode, reason, note)}
    >
      <div
        className="@container mt-4 space-y-4"
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !blocked && !busy) {
            event.preventDefault();
            onConfirm(mode, reason, note);
          }
        }}
      >
        {/* What's being decided: the removed account, the one under review, and what the checks flagged. */}
        <div className="rounded-[12px] border border-[#e3e5e1] bg-[#fafbf9] p-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
            <span className="min-w-0 truncate text-[#8a928c] line-through decoration-[#c9cdc8]" title="Removed by the team">@{removedHandle}</span>
            <Icon d="M4 10h11M11 6l4 4-4 4" className="h-3.5 w-3.5 shrink-0 text-[#9aa29c]" />
            {newHandle
              ? <span className="min-w-0 truncate font-semibold text-[#1a201c]" title="Replacement under review">@{newHandle}</span>
              : <span className="text-[#9a5b00]">No new account yet</span>}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {removals > 1 ? <Tag tone="warn">Removed {removals}× on this gig</Tag> : null}
            {rejectedBefore > 0 ? <Tag tone="warn">{rejectedBefore} turned down before</Tag> : null}
            {flagged.filter((c) => !(c.id === "history" && removals > 1)).map((c) => (
              <Tag key={c.id} tone={c.status === "fail" ? "fail" : "warn"} title={c.detail}>{c.id === "ownership" && c.status === "warn" ? "Check the code by hand" : FLAG_LABEL[c.id]}</Tag>
            ))}
            {checks.length > 0 && flagged.length === 0 ? <Tag tone="pass">Checks didn&apos;t flag anything</Tag> : null}
          </div>
        </div>

        <fieldset>
          <legend className="text-[12px] font-semibold text-[#3b443e]">Outcome</legend>
          <div className="mt-1.5 grid gap-2 @lg:grid-cols-2">
            {options.map((option) => {
              const active = mode === option.id;
              const danger = option.id === "gig";
              return (
                <label
                  key={option.id}
                  className={`relative flex gap-2.5 rounded-[12px] border p-3 transition ${option.disabled ? "cursor-not-allowed opacity-55" : "cursor-pointer"} ${
                    active ? danger ? "border-[#b42318] bg-[#fdf6f5] shadow-[0_0_0_1px_#b42318]" : "border-[#1f2b24] bg-[#f7f8f6] shadow-[0_0_0_1px_#1f2b24]" : "border-[#e3e5e1] bg-[#fff] hover:border-[#cfd4ce]"
                  }`}
                >
                  <input type="radio" name="reject-mode" value={option.id} checked={active} disabled={option.disabled} onChange={() => switchMode(option.id)} className="sr-only" />
                  <span aria-hidden className={`grid size-7 shrink-0 place-items-center rounded-[999px] ${active ? danger ? "bg-[#b42318] text-[#fff]" : "bg-[#1f2b24] text-[#fff]" : "bg-[#f1f3f0] text-[#616a64]"}`}>
                    <Icon d={active ? ICONS.check : option.icon} className="h-3.5 w-3.5" />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold text-[#1a201c]">{option.title}</span>
                    <span className="mt-0.5 block text-[11.5px] leading-[1.45] text-[#616a64] [overflow-wrap:anywhere]">{option.body}</span>
                  </span>
                </label>
              );
            })}
          </div>
          {nudgeToGig ? (
            <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-[10px] bg-[#fff8e8] px-3 py-2 text-[12px] leading-5 text-[#6b4a05]">
              <Icon d={ICONS.alert} className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1">
                {rejectedBefore >= 1 ? `This would be the ${ordinal(turnedDownCount)} account turned down for this gig.` : `This gig's account was removed ${removals} times.`} Ending the approval may fit better.
              </span>
              <button type="button" onClick={() => switchMode("gig")} className="shrink-0 font-semibold text-[#8a5a12] underline underline-offset-2 hover:text-[#6b4a05]">
                End approval instead
              </button>
            </p>
          ) : null}
        </fieldset>

        <fieldset>
          <legend className="text-[12px] font-semibold text-[#3b443e]">Reason</legend>
          {/* rounded-[999px], not rounded-full: the admin skin repaints `.rounded-full.border.px-2.5.py-1` with !important. */}
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {reasonsFor(mode).map((r) => {
              const active = reason === r.id;
              const suggested = suggestion.id === r.id && r.id !== "other";
              return (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => { setReason(r.id); setPicked(true); }}
                  className={`inline-flex items-center gap-1.5 rounded-[999px] border px-3 py-1.5 text-left text-[12px] font-medium leading-4 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f2b24]/30 ${
                    active ? "border-[#1f2b24] bg-[#1f2b24] text-[#fff]" : "border-[#e3e5e1] bg-[#fff] text-[#3b443e] hover:border-[#cfd4ce] hover:bg-[#f7f8f6]"
                  }`}
                >
                  {active ? <Icon d={ICONS.check} className="h-3 w-3 shrink-0" /> : null}
                  {r.label}
                  {suggested ? <span className={`rounded-[999px] px-1.5 py-px text-[10px] font-semibold uppercase tracking-[0.04em] ${active ? "bg-[#fff]/15 text-[#fff]" : "bg-[#ebf5ee] text-[#226b40]"}`}>Suggested</span> : null}
                </button>
              );
            })}
          </div>
          {reason === suggestion.id && suggestion.why ? (
            <p className="mt-1.5 text-[11.5px] leading-[1.45] text-[#7a827c] [overflow-wrap:anywhere]">Why it&apos;s suggested: {suggestion.why}</p>
          ) : null}
        </fieldset>

        <label className="block">
          <span className="flex items-baseline justify-between gap-2">
            <span className="text-[12px] font-semibold text-[#3b443e]">
              Note to the creator {reason === "other" ? <span className="text-[#b42318]">(required)</span> : <span className="font-normal text-[#8a928c]">(optional)</span>}
            </span>
            <span className={`text-[11px] tabular-nums ${note.length > NOTE_LIMIT * 0.9 ? "text-[#9a5b00]" : "text-[#9aa29c]"}`}>{note.length}/{NOTE_LIMIT}</span>
          </span>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={NOTE_LIMIT}
            rows={2}
            placeholder={reason === "other" ? "Explain the decision in a sentence or two" : mode === "gig" ? "Anything they should know about the decision" : "What a suitable account looks like"}
            className={`${fieldClass} mt-1.5 min-h-[64px] resize-y border-[#d9ddd8] py-2`}
          />
        </label>

        {/* The email as the creator gets it. */}
        <div className="overflow-hidden rounded-[12px] border border-[#e3e5e1]">
          <p className="flex items-center gap-1.5 border-b border-[#eef0ec] bg-[#fafbf9] px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.05em] text-[#7a827c]">
            <Icon d={ICONS.mail} className="h-3.5 w-3.5" />Email preview
          </p>
          <div className="px-3 py-2.5">
            <p className="text-[13px] font-semibold text-[#1a201c] [overflow-wrap:anywhere]">{mode === "gig" ? `Your approval for ${gigTitle} has ended` : `@${newHandle} wasn't accepted`}</p>
            <p className="mt-1 text-[12.5px] leading-5 text-[#3b443e] [overflow-wrap:anywhere]">
              {message || <span className="italic text-[#9aa29c]">Write a note to say why.</span>}
            </p>
            <ul className="mt-2 space-y-0.5 text-[11.5px] leading-[1.45] text-[#7a827c]">
              {followUps.map((line) => (
                <li key={line} className="flex gap-1.5"><span aria-hidden className="mt-[7px] size-1 shrink-0 rounded-[999px] bg-[#c9cdc8]" />{line}</li>
              ))}
            </ul>
          </div>
        </div>

        {mode === "gig" ? (
          <label className={`flex cursor-pointer items-start gap-2.5 rounded-[10px] border px-3 py-2.5 text-[12.5px] leading-5 transition ${understood ? "border-[#f0c6c1] bg-[#fdf6f5] text-[#5c1a16]" : "border-[#e3e5e1] text-[#3b443e]"}`}>
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#b42318]" />
            <span>I understand {who} loses their place on this gig and would have to apply again to come back.</span>
          </label>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}

function Tag({ tone, title, children }: { tone: "pass" | "warn" | "fail"; title?: string; children: React.ReactNode }) {
  const styles = { pass: "bg-[#ebf5ee] text-[#226b40]", warn: "bg-[#fff4dc] text-[#8a5a12]", fail: "bg-[#fdecea] text-[#b42318]" }[tone];
  return (
    <span title={title} className={`inline-flex max-w-full items-center gap-1 rounded-[999px] px-2 py-0.5 text-[11px] font-semibold ${styles}`}>
      <Icon d={tone === "pass" ? ICONS.check : ICONS.alert} className="h-3 w-3 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}

