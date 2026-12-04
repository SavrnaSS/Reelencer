"use client";

import { forwardRef, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { DIAL_CODES, parseWhatsappNumber, type DialCode } from "@/lib/whatsappNumber";
import { cx } from "./dashboardUi";
import { WhatsAppGlyph } from "./WhatsAppGroupInvite";

// The WhatsApp number field: a country code and the number in one field, checked as it's typed. The hint says why
// it's asked; an error shows only once the creator has left the field or tried to submit. The country picker is
// our own: a searchable list anchored under the field on larger screens, a bottom sheet on phones. It renders above
// the page (and the apply dialog), so a scrolling container can't clip it.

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

const HINT = "The team may contact you here if they find any corrections needed in your reels, to guide you better.";

const WhatsappNumberField = forwardRef<HTMLInputElement, Props>(function WhatsappNumberField(
  { id, value, onChange, showError, onBlur, prefilled, hideLabel, disabled },
  ref,
) {
  const parsed = parseWhatsappNumber(value.national, value.dial);
  const dial = DIAL_CODES.find((d) => d.code === value.dial);
  const error = showError && !parsed.ok ? parsed.error : null;
  const hintId = `${id}-hint`;
  const rowRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(false);

  const setInputRef = (node: HTMLInputElement | null) => {
    inputRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  };

  return (
    <div>
      <label htmlFor={id} className={hideLabel ? "sr-only" : "flex items-center gap-1.5 text-[12.5px] font-semibold text-[#616a64]"}>
        <span className="flex h-4 w-4 items-center justify-center rounded-[999px] bg-[#25d366] text-white" aria-hidden="true"><WhatsAppGlyph className="h-2.5 w-2.5" /></span>
        WhatsApp number
      </label>
      <div
        ref={rowRef}
        className={cx(
          hideLabel ? "" : "mt-1.5",
          "flex h-11 items-stretch overflow-hidden rounded-lg border bg-white transition focus-within:ring-2",
          error ? "border-[#e7a19a] focus-within:border-[#d03b3b] focus-within:ring-[#d03b3b]/15" : "border-[#d9ddd8] focus-within:border-[#7fa58c] focus-within:ring-[#2e7d4f]/20",
          open && !error && "border-[#7fa58c] ring-2 ring-[#2e7d4f]/20",
        )}
      >
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-label={`Country code: ${dial ? `${dial.country} +${dial.code}` : `+${value.dial}`}. Change`}
          onClick={() => setOpen((current) => !current)}
          className="flex shrink-0 items-center gap-1 border-r border-[#e6e9e5] bg-[#fafbf9] pl-2.5 pr-2 text-[14px] text-[#1a201c] outline-none transition hover:bg-[#f1f3f0] focus-visible:bg-[#eef3ee] disabled:opacity-60"
        >
          <span className="text-[15px] leading-none" aria-hidden="true">{dial?.flag ?? "🌐"}</span>
          <span className="tabular-nums">+{value.dial}</span>
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className={cx("h-3.5 w-3.5 text-[#8a928c] transition-transform", open && "rotate-180")} aria-hidden="true"><path d="m5.5 8 4.5 4.5L14.5 8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <input
          ref={setInputRef}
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
        {error ?? (prefilled && parsed.ok ? `From your last application. ${HINT}` : `${HINT} Only the hiring team sees it.`)}
      </p>
      {open ? (
        <CountryPicker
          anchor={rowRef}
          selected={value.dial}
          onClose={(returnFocus) => {
            setOpen(false);
            if (returnFocus) triggerRef.current?.focus();
          }}
          onPick={(code) => {
            setOpen(false);
            onChange({ ...value, dial: code });
            // Straight on to the number, the next thing to type.
            window.requestAnimationFrame(() => inputRef.current?.focus());
          }}
        />
      ) : null}
    </div>
  );
});

export default WhatsappNumberField;

/** Phones get a bottom sheet; anything wider gets a list anchored to the field. */
function useWideScreen() {
  const [wide, setWide] = useState(() => typeof window === "undefined" || window.matchMedia("(min-width: 640px)").matches);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 640px)");
    const update = () => setWide(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return wide;
}

/** "ind" finds India, "+97" or "97" finds the codes starting 97. */
function matches(d: DialCode, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const digits = q.replace(/\D/g, "");
  return d.country.toLowerCase().includes(q) || (!!digits && digits.length === q.replace(/^\+/, "").length && d.code.startsWith(digits));
}

type Placement = { left: number; width: number; top?: number; bottom?: number; maxHeight: number };

function CountryPicker({
  anchor,
  selected,
  onPick,
  onClose,
}: {
  anchor: React.RefObject<HTMLDivElement | null>;
  selected: string;
  onPick: (code: string) => void;
  onClose: (returnFocus: boolean) => void;
}) {
  const wide = useWideScreen();
  const listId = useId();
  const [query, setQuery] = useState("");
  const options = useMemo(() => DIAL_CODES.filter((d) => matches(d, query)), [query]);
  const [active, setActive] = useState(() => Math.max(0, DIAL_CODES.findIndex((d) => d.code === selected)));
  const [position, setPosition] = useState<Placement | null>(null);
  const placed = position !== null;
  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  // Anchored under the field, or above it when there isn't room below; follows the field as the page scrolls.
  useLayoutEffect(() => {
    if (!wide) return;
    const place = () => {
      const rect = anchor.current?.getBoundingClientRect();
      if (!rect) return;
      const gap = 6;
      const below = window.innerHeight - rect.bottom - gap - 12;
      const above = rect.top - gap - 12;
      const width = Math.max(rect.width, 260);
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - width - 12));
      if (below >= 240 || below >= above) setPosition({ left, width, top: rect.bottom + gap, maxHeight: Math.min(340, below) });
      else setPosition({ left, width, bottom: window.innerHeight - rect.top + gap, maxHeight: Math.min(340, above) });
    };
    const frame = window.requestAnimationFrame(place);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, wide]);

  // Search is focused right away on larger screens; on phones that would throw the keyboard over the list.
  useEffect(() => {
    if (wide) searchRef.current?.focus({ preventScroll: true });
    else panelRef.current?.focus({ preventScroll: true });
  }, [wide, placed]);

  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || anchor.current?.contains(target)) return;
      onClose(false);
    };
    document.addEventListener("pointerdown", onPointer, true);
    return () => document.removeEventListener("pointerdown", onPointer, true);
  }, [anchor, onClose]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, placed]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      // Close only the picker, not the dialog behind it.
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      onClose(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((i) => Math.min(options.length - 1, i + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const choice = options[active];
      if (choice) onPick(choice.code);
    } else if (event.key === "Tab") {
      onClose(false);
    }
  };

  const list = (
    <ul ref={listRef} id={listId} role="listbox" aria-label="Country code" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
      {options.length ? (
        options.map((d, index) => {
          const isSelected = d.code === selected;
          return (
            <li
              key={d.code}
              data-index={index}
              role="option"
              aria-selected={isSelected}
              onPointerEnter={() => { if (wide) setActive(index); }}
              onClick={() => onPick(d.code)}
              className={cx(
                "flex cursor-pointer items-center gap-3 rounded-lg px-3 py-3 text-[15px] text-[#1a201c] active:bg-[#eef3ee] sm:py-2 sm:text-[13.5px]",
                wide && index === active && "bg-[#f1f5f1]",
                isSelected && "font-semibold",
              )}
            >
              <span className="text-[18px] leading-none sm:text-[16px]" aria-hidden="true">{d.flag}</span>
              <span className="min-w-0 flex-1 truncate">{d.country}</span>
              <span className="shrink-0 tabular-nums text-[#7a827c]">+{d.code}</span>
              <span className="flex w-4 shrink-0 justify-end text-[#2e7d4f]" aria-hidden="true">
                {isSelected ? <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" className="h-4 w-4"><path d="m4.5 10.5 3.5 3.5 7.5-8" strokeLinecap="round" strokeLinejoin="round" /></svg> : null}
              </span>
            </li>
          );
        })
      ) : (
        <li className="px-3 py-6 text-center text-[13px] leading-5 text-[#7a827c]">
          Not listed? Type your number with its code instead, like +49 1512 3456789.
        </li>
      )}
    </ul>
  );

  const search = (
    <div className="relative shrink-0 border-b border-[#eef0ec] p-2">
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className="pointer-events-none absolute left-[18px] top-1/2 h-4 w-4 -translate-y-1/2 text-[#8a928c]" aria-hidden="true"><circle cx="9" cy="9" r="5.5" /><path d="m13.5 13.5 3 3" strokeLinecap="round" /></svg>
      <input
        ref={searchRef}
        type="search"
        value={query}
        onChange={(event) => { setQuery(event.target.value); setActive(0); }}
        placeholder="Search country or code"
        aria-label="Search country or code"
        aria-controls={listId}
        className="h-10 w-full rounded-lg border border-[#e3e7e2] bg-[#fafbf9] pl-9 pr-3 text-[16px] text-[#1a201c] outline-none placeholder:text-[#9aa29c] focus:border-[#7fa58c] focus:bg-white sm:h-9 sm:text-[13.5px]"
      />
    </div>
  );

  if (typeof document === "undefined") return null;

  if (!wide) {
    return createPortal(
      <div className="fixed inset-0 z-[10040] flex items-end" role="presentation" onKeyDown={onKeyDown}>
        <div className="absolute inset-0 bg-[#0f1411]/40" aria-hidden="true" onClick={() => onClose(true)} />
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label="Choose your country code"
          tabIndex={-1}
          className="relative flex max-h-[75vh] w-full flex-col rounded-t-2xl bg-white shadow-[0_-12px_40px_rgba(15,20,17,0.18)] outline-none"
          style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        >
          <div className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-[#d9ddd8]" aria-hidden="true" />
          <div className="flex shrink-0 items-center justify-between px-4 pb-1 pt-2">
            <span className="text-[15px] font-semibold text-[#1a201c]">Country code</span>
            <button type="button" onClick={() => onClose(true)} className="rounded-lg px-2 py-1 text-[14px] font-semibold text-[#2b5d4a] hover:bg-[#f1f3f0]">Done</button>
          </div>
          {search}
          {list}
        </div>
      </div>,
      document.body,
    );
  }

  if (!position) return null;
  return createPortal(
    <div
      ref={panelRef}
      onKeyDown={onKeyDown}
      className="fixed z-[10040] flex flex-col overflow-hidden rounded-xl border border-[#e3e7e2] bg-white shadow-[0_16px_40px_rgba(15,20,17,0.16)]"
      style={{ left: position.left, width: position.width, top: position.top, bottom: position.bottom, maxHeight: position.maxHeight }}
    >
      {search}
      {list}
    </div>,
    document.body,
  );
}
