"use client";

import { useState } from "react";
import type { RelinkCheck } from "@/lib/accountRelinkChecks";
import { reasonsFor, rejectionMessage, type RelinkRejectMode } from "@/lib/relinkRejection";
import { ConfirmDialog, ICONS, Icon, fieldClass } from "./adminUi";

/**
 * Reject, with the two outcomes the platform's application review has: turn this account down (the creator stays
 * approved and links a different one) or end their approval for the gig. Preset reasons, a note, and the exact line
 * the creator reads, before anything is sent.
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
  const [mode, setMode] = useState<RelinkRejectMode>(canRejectAccount ? initialMode : "gig");
  const suggested = (m: RelinkRejectMode) => {
    const removedOften = removals > 1 || rejectedBefore > 0;
    const same = checks.find((c) => c.id === "distinct" && c.status !== "pass");
    const owned = checks.find((c) => c.id === "ownership" && c.status === "fail");
    const dedicated = checks.find((c) => c.id === "dedicated" && c.status === "warn");
    const used = checks.find((c) => c.id === "unused" && c.status === "fail");
    if (m === "gig") return removedOften ? "repeat_violations" : newHandle ? "same_account" : "no_account";
    return used ? "used_elsewhere" : same ? "same_account" : owned ? "ownership" : dedicated ? "not_dedicated" : "same_account";
  };
  const [reason, setReason] = useState(() => suggested(canRejectAccount ? initialMode : "gig"));
  const [note, setNote] = useState("");
  const [understood, setUnderstood] = useState(false);
  const switchMode = (next: RelinkRejectMode) => {
    setMode(next);
    setReason(suggested(next));
    setUnderstood(false);
  };
  const message = rejectionMessage(reason, note);
  const needsNote = reason === "other" && note.trim().length < 5;
  const options: Array<{ id: RelinkRejectMode; title: string; body: string; disabled?: boolean }> = [
    { id: "account", title: "Turn down this account", body: `${who} stays approved and links a different account. @${newHandle ?? "this handle"} can't be sent again for this gig.`, disabled: !canRejectAccount },
    { id: "gig", title: "End approval for this gig", body: `Rejects ${who}'s application, like rejecting it in Applications. Their wallet and past payouts stay.` },
  ];

  return (
    <ConfirmDialog
      wide
      title={newHandle ? `Reject @${newHandle}?` : `End ${who}'s approval?`}
      body={<>For <span className="font-medium text-[#3b443e]">{gigTitle}</span>, replacing <span className="font-medium text-[#3b443e]">@{removedHandle}</span>.</>}
      confirmLabel={mode === "gig" ? "End approval and email" : "Turn down and email"}
      tone="danger"
      icon={ICONS.x}
      busy={busy}
      confirmDisabled={needsNote || (mode === "gig" && !understood)}
      onCancel={onCancel}
      onConfirm={() => onConfirm(mode, reason, note)}
    >
      <div className="mt-4 space-y-4">
        <fieldset>
          <legend className="text-[12px] font-semibold text-[#3b443e]">Outcome</legend>
          <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
            {options.map((option) => (
              <label key={option.id} className={`relative flex cursor-pointer gap-2.5 rounded-[12px] border p-3 transition ${option.disabled ? "cursor-not-allowed opacity-50" : ""} ${mode === option.id ? option.id === "gig" ? "border-[#b42318] bg-[#fdf6f5] ring-1 ring-[#b42318]" : "border-[#1f2b24] bg-[#f7f8f6] ring-1 ring-[#1f2b24]" : "border-[#e3e5e1] hover:bg-[#fafbf9]"}`}>
                <input type="radio" name="reject-mode" value={option.id} checked={mode === option.id} disabled={option.disabled} onChange={() => switchMode(option.id)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#1f2b24]" />
                <span className="min-w-0">
                  <span className="block text-[13px] font-semibold text-[#1a201c]">{option.title}</span>
                  <span className="mt-0.5 block text-[11.5px] leading-4 text-[#616a64]">{option.body}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="text-[12px] font-semibold text-[#3b443e]">Reason</legend>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {reasonsFor(mode).map((r) => (
              <button key={r.id} type="button" aria-pressed={reason === r.id} onClick={() => setReason(r.id)}
                className={`rounded-full border px-2.5 py-1 text-[12px] font-medium transition ${reason === r.id ? "border-[#1f2b24] bg-[#1f2b24] text-white" : "border-[#e3e5e1] text-[#3b443e] hover:bg-[#f7f8f6]"}`}>
                {r.label}
              </button>
            ))}
          </div>
        </fieldset>

        <label className="block">
          <span className="text-[12px] font-semibold text-[#3b443e]">Note to the creator {reason === "other" ? <span className="text-[#b42318]">(required)</span> : <span className="font-normal text-[#8a928c]">(optional)</span>}</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2}
            placeholder={mode === "gig" ? "Anything they should know about the decision" : "What a suitable account looks like"}
            className={`${fieldClass} mt-1.5 border-[#d9ddd8] py-2`} />
        </label>

        <div className="rounded-[12px] border border-[#e3e5e1] bg-[#fafbf9] p-3">
          <p className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-[0.04em] text-[#7a827c]"><Icon d={ICONS.mail} className="h-3.5 w-3.5" />The creator reads</p>
          <p className="mt-1.5 text-[13px] font-semibold text-[#1a201c]">{mode === "gig" ? `Your approval for ${gigTitle} has ended` : `@${newHandle} wasn't accepted`}</p>
          <p className="mt-0.5 text-[12.5px] leading-5 text-[#3b443e] [overflow-wrap:anywhere]">{message || <span className="text-[#9aa29c]">Pick a reason or write a note.</span>}</p>
          <p className="mt-1.5 text-[11.5px] text-[#7a827c]">
            {mode === "gig" ? "Followed by: wallet and payouts unaffected, and a link to find new gigs." : "Followed by: they're still approved, their bio code and the steps to link a different account."}
          </p>
        </div>

        {mode === "gig" ? (
          <label className="flex cursor-pointer items-start gap-2 text-[12.5px] text-[#3b443e]">
            <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0 accent-[#b42318]" />
            I understand {who} loses their place on this gig. They&apos;d have to apply again to come back.
          </label>
        ) : null}
      </div>
    </ConfirmDialog>
  );
}
