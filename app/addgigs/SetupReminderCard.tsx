"use client";

import { useState } from "react";
import { SETUP_REMINDER_MAX, type ReminderState, type SetupReminders } from "@/lib/setupReminder";
import { formatDateTime, formatRelative } from "./adminUi";

// In the application panel, under "Waiting for the creator to set up the account": one tap emails the creator a
// reminder written for them and this gig. Shows which reminder it is, a preview of what goes out, how many went
// before, and when the next one is possible.

export type ReminderPreview = { subject: string; title: string; intro: string };

type Props = {
  state: ReminderState;
  reminders: SetupReminders;
  preview: ReminderPreview | null;
  busy?: boolean;
  onSend: () => Promise<unknown>;
};

export default function SetupReminderCard({ state, reminders, preview, busy, onSend }: Props) {
  const [sending, setSending] = useState(false);
  const [open, setOpen] = useState(false);
  if (!state.eligible && (state.code === "not_posting" || state.code === "decided" || state.code === "submitted")) return null;

  const dots = Array.from({ length: SETUP_REMINDER_MAX }, (_, index) => index < reminders.count);
  const history = reminders.count
    ? `${reminders.count} of ${SETUP_REMINDER_MAX} sent${reminders.lastAt ? ` · last ${formatRelative(reminders.lastAt)}` : ""}`
    : "No reminder sent yet";
  const send = async () => {
    setSending(true);
    try { await onSend(); } finally { setSending(false); }
  };

  return (
    <section className="rounded-[12px] border border-[#e3e5e1] bg-white">
      <div className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-[13.5px] font-semibold text-[#1a201c]">Email a reminder</span>
            <span className="flex items-center gap-1" aria-label={history}>
              {dots.map((filled, index) => (
                <span key={index} className={`h-1.5 w-4 rounded-full ${filled ? "bg-[#2e7d4f]" : "bg-[#e3e5e1]"}`} />
              ))}
            </span>
          </div>
          <p className="mt-0.5 text-[12.5px] leading-5 text-[#616a64]" title={reminders.lastAt ? formatDateTime(reminders.lastAt) : undefined}>
            {state.eligible
              ? `${history}. This would be ${state.stage === SETUP_REMINDER_MAX ? "the last reminder" : `reminder ${state.stage} of ${SETUP_REMINDER_MAX}`}${state.kind === "changes" ? ", about the change the team asked for" : ""}.`
              : `${history}. ${state.reason}`}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {state.eligible && preview ? (
            <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="h-9 rounded-[10px] px-3 text-[13px] font-semibold text-[#2b5d4a] transition hover:bg-[#f1f3f0]">
              {open ? "Hide preview" : "Preview"}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => void send()}
            disabled={!state.eligible || sending || busy}
            className="inline-flex h-9 flex-1 items-center justify-center gap-2 rounded-[10px] bg-[#1f2b24] px-3.5 text-[13px] font-semibold text-white transition hover:bg-[#2b3a31] disabled:cursor-not-allowed disabled:bg-[#c9cec9] sm:flex-none"
          >
            {sending ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" /> : null}
            {sending ? "Sending…" : state.eligible ? (state.stage === SETUP_REMINDER_MAX ? "Send last reminder" : "Send reminder") : state.code === "max" ? "All reminders sent" : "Sent recently"}
          </button>
        </div>
      </div>
      {open && state.eligible && preview ? (
        <div className="border-t border-[#eef0ec] bg-[#fafbf9] px-3.5 py-3 text-[12.5px] leading-5">
          <div className="text-[11.5px] font-semibold uppercase tracking-wide text-[#8a928c]">Subject</div>
          <div className="mt-0.5 font-semibold text-[#1a201c]">{preview.subject}</div>
          <div className="mt-2 text-[13px] font-semibold text-[#1a201c]">{preview.title}</div>
          <p className="mt-0.5 text-[#4b544e]">{preview.intro}</p>
          <p className="mt-2 text-[11.5px] text-[#8a928c]">Plus their bio code, the 3 setup steps, the brand&apos;s account brief and a button to the gig page.</p>
        </div>
      ) : null}
    </section>
  );
}
