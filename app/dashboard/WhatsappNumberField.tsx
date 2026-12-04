"use client";

import { forwardRef } from "react";
import { DIAL_CODES, parseWhatsappNumber } from "@/lib/whatsappNumber";
import { cx } from "./dashboardUi";
import { WhatsAppGlyph } from "./WhatsAppGroupInvite";

// The apply form's WhatsApp number: a country code and the number in one field, checked as it's typed. The hint
// says why it's asked; an error shows only once the creator has left the field or tried to submit.

export type WhatsappValue = { dial: string; national: string };

type Props = {
  id: string;
  value: WhatsappValue;
  onChange: (value: WhatsappValue) => void;
  /** Show the problem, if any (after leaving the field or trying to submit). */
  showError: boolean;
  onBlur?: () => void;
  /** The number came from the creator's last application. */
  prefilled?: boolean;
  /** Hide the visible label when the surrounding card already says what this is. */
  hideLabel?: boolean;
  disabled?: boolean;
};

const WhatsappNumberField = forwardRef<HTMLInputElement, Props>(function WhatsappNumberField({ id, value, onChange, showError, onBlur, prefilled, hideLabel, disabled }, ref) {
  const parsed = parseWhatsappNumber(value.national, value.dial);
  const dial = DIAL_CODES.find((d) => d.code === value.dial);
  const error = showError && !parsed.ok ? parsed.error : null;
  const hintId = `${id}-hint`;

  return (
    <div>
      <label htmlFor={id} className={hideLabel ? "sr-only" : "flex items-center gap-1.5 text-[12.5px] font-semibold text-[#616a64]"}>
        <span className="flex h-4 w-4 items-center justify-center rounded-[999px] bg-[#25d366] text-white" aria-hidden="true"><WhatsAppGlyph className="h-2.5 w-2.5" /></span>
        WhatsApp number
      </label>
      <div
        className={cx(
          hideLabel ? "" : "mt-1.5",
          "flex h-11 items-stretch overflow-hidden rounded-lg border bg-white transition focus-within:ring-2",
          error ? "border-[#e7a19a] focus-within:border-[#d03b3b] focus-within:ring-[#d03b3b]/15" : "border-[#d9ddd8] focus-within:border-[#7fa58c] focus-within:ring-[#2e7d4f]/20",
        )}
      >
        <div className="relative flex shrink-0 items-center border-r border-[#e6e9e5] bg-[#fafbf9]">
          <span className="pointer-events-none flex items-center gap-1 pl-2.5 pr-6 text-[14px] text-[#1a201c]" aria-hidden="true">
            <span className="text-[15px] leading-none">{dial?.flag ?? "🌐"}</span>
            <span className="tabular-nums">+{value.dial}</span>
          </span>
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className="pointer-events-none absolute right-1.5 h-3.5 w-3.5 text-[#8a928c]" aria-hidden="true"><path d="m5.5 8 4.5 4.5L14.5 8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <select
            aria-label="Country code"
            disabled={disabled}
            value={value.dial}
            onChange={(event) => onChange({ ...value, dial: event.target.value })}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          >
            {DIAL_CODES.map((d) => <option key={d.code} value={d.code}>{d.flag} {d.country} (+{d.code})</option>)}
          </select>
        </div>
        <input
          ref={ref}
          id={id}
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          value={value.national}
          maxLength={20}
          disabled={disabled}
          placeholder={dial?.example ?? "Your number"}
          aria-invalid={!!error}
          aria-describedby={hintId}
          onChange={(event) => onChange({ ...value, national: event.target.value })}
          onBlur={onBlur}
          className="min-w-0 flex-1 bg-transparent px-3 text-[16px] tabular-nums text-[#1a201c] outline-none placeholder:text-[#9aa29c] sm:text-[14px]"
        />
        {parsed.ok ? (
          <span className="flex shrink-0 items-center pr-3 text-[#2e7d4f]" aria-hidden="true">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" className="h-4 w-4"><path d="m4.5 10.5 3.5 3.5 7.5-8" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </span>
        ) : null}
      </div>
      <p id={hintId} aria-live="polite" className={cx("mt-1.5 text-[12px] leading-5", error ? "text-[#b42318]" : "text-[#7a827c]")}>
        {error ?? (prefilled && parsed.ok ? "From your last application. The team may contact you here if they find any corrections needed in your reels, to guide you better." : "The team may contact you here if they find any corrections needed in your reels, to guide you better. Only the hiring team sees it.")}
      </p>
    </div>
  );
});

export default WhatsappNumberField;
