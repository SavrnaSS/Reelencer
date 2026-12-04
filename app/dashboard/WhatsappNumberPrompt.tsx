"use client";

import { useRef, useState } from "react";
import { apiFetch as fetch } from "@/lib/api/client";
import { formatWhatsappNumber, parseWhatsappNumber, splitWhatsappNumber, storedWhatsappNumber } from "@/lib/whatsappNumber";
import WhatsappNumberField, { type WhatsappValue } from "./WhatsappNumberField";
import { WhatsAppGlyph } from "./WhatsAppGroupInvite";

// For applications made before the apply form asked for a WhatsApp number: one quiet card on the gig page that
// asks for it once. It never blocks the work, and after saving it says so briefly and then goes away for good.

type Props = {
  applicationId: string;
  /** The number already on the application, if any: the card shows nothing then. */
  number?: string;
  /** A number this creator gave elsewhere (another application or this device), offered as the starting value. */
  suggested?: string;
  onSaved: (e164: string, proposal?: Record<string, unknown>) => void;
};

export default function WhatsappNumberPrompt({ applicationId, number, suggested, onSaved }: Props) {
  const [value, setValue] = useState<WhatsappValue>(() => splitWhatsappNumber(storedWhatsappNumber(suggested)));
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  if (saved) {
    return (
      <div role="status" className="flex items-center gap-2.5 rounded-2xl border border-[#cfe8d6] bg-[#f1f8ef] px-4 py-3 text-[13px] text-[#1d6b3a]">
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#25d366] text-white" aria-hidden="true"><WhatsAppGlyph className="h-3.5 w-3.5" /></span>
        <span className="min-w-0">
          Saved <span className="font-semibold tabular-nums">{formatWhatsappNumber(saved)}</span>. The team can reach you here now.
        </span>
      </div>
    );
  }
  if (storedWhatsappNumber(number)) return null;

  const save = async () => {
    const parsed = parseWhatsappNumber(value.national, value.dial);
    if (!parsed.ok) { setTouched(true); inputRef.current?.focus(); return; }
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/gig-applications", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: applicationId, updates: { proposal: { whatsappNumber: parsed.e164 } } }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(payload?.error || "Couldn't save your number. Please try again.");
      try { window.localStorage.setItem("reelencer:whatsapp-number", parsed.e164); } catch {}
      setSaved(parsed.e164);
      onSaved(parsed.e164, payload?.proposal);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Couldn't save your number. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      onSubmit={(event) => { event.preventDefault(); void save(); }}
      className="rounded-2xl border border-[#e3e7e2] bg-white p-4 sm:p-5"
      aria-labelledby={`wa-prompt-${applicationId}`}
    >
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#e8f7ec] text-[#1d9b4f]" aria-hidden="true"><WhatsAppGlyph className="h-[18px] w-[18px]" /></span>
        <div className="min-w-0 pt-0.5">
          <h3 id={`wa-prompt-${applicationId}`} className="text-[14.5px] font-semibold text-[#1a201c]">Add your WhatsApp number</h3>
          <p className="mt-0.5 text-[12.5px] leading-5 text-[#616a64]">It takes a few seconds and doesn&apos;t change anything about your work.</p>
        </div>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
        <WhatsappNumberField
          ref={inputRef}
          id={`wa-prompt-field-${applicationId}`}
          value={value}
          onChange={(next) => { setValue(next); setError(null); }}
          onBlur={() => { if (value.national.trim()) setTouched(true); }}
          showError={touched}
          hideLabel
          disabled={saving}
        />
        <button
          type="submit"
          disabled={saving}
          className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-[#1f2b24] px-4 text-[13.5px] font-semibold text-white transition hover:bg-[#2b3a31] disabled:opacity-60"
        >
          {saving ? <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" aria-hidden="true" /> : null}
          {saving ? "Saving…" : "Save number"}
        </button>
      </div>
      {error ? <p role="alert" className="mt-2 text-[12.5px] text-[#b42318]">{error}</p> : null}
    </form>
  );
}
