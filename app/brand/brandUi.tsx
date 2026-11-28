"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CampaignStatus } from "@/lib/brandCampaigns";
import { STATUS_LABELS } from "@/lib/brandCampaigns";
import type { CampaignView, BrandView } from "@/lib/api/brandCampaigns";
import type { ApplicationStatusView } from "@/lib/api/brandApplications";
import type { AttentionItem, PortfolioSummary } from "@/lib/brandCampaigns";
import { StatusBadge, cx, formatMoney, formatMoneyCompact, type BadgeTone } from "@/app/dashboard/dashboardUi";
import styles from "./brandStudio.module.css";

export { styles as studio };

/* ------------------------------------------------------------------ */
/* Hero language: the homepage's headline, eyebrow, lime CTA, proof     */
/* ------------------------------------------------------------------ */

/**
 * Page title. Plain, sans and calm in the app; the public landing passes `display` for the homepage-style serif
 * headline with its green accent.
 */
export function HeroTitle({ before, accent, after, as: Tag = "h1", size = "lg", underline = false, display = false, className }: {
  before?: ReactNode; accent: ReactNode; after?: ReactNode; as?: "h1" | "h2"; size?: "xl" | "lg" | "md"; underline?: boolean; display?: boolean; className?: string;
}) {
  if (!display) {
    const plain = { xl: "text-[26px] sm:text-[30px]", lg: "text-[22px] sm:text-[26px]", md: "text-[18px]" };
    return (
      <Tag className={cx("font-semibold leading-tight tracking-[-0.02em] text-[#111814]", plain[size], className)}>
        {before ? <>{before} </> : null}{accent}{after ? <> {after}</> : null}
      </Tag>
    );
  }
  const sizes = { xl: "text-[2.05rem] leading-[1.05] sm:text-[2.8rem] lg:text-[3.5rem]", lg: "text-[1.7rem] leading-[1.1] sm:text-[2.1rem] lg:text-[2.3rem]", md: "text-[1.3rem] leading-tight" };
  return (
    <Tag className={cx(styles.serif, "font-bold text-[#0f2d24]", sizes[size], className)}>
      {before ? <>{before} </> : null}
      <span className={cx("relative inline-block", underline && "pb-1.5")}>
        <span className={cx(styles.accent, "italic")}>{accent}</span>
        {underline ? (
          <svg aria-hidden viewBox="0 0 300 14" preserveAspectRatio="none" className={cx(styles.underline, "absolute -bottom-0.5 left-0 h-[0.24em] w-full text-[#8fe05f]")}>
            <path d="M3 10C60 3.5 150 1.5 297 7" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" pathLength={1} />
          </svg>
        ) : null}
      </span>
      {after ? <> {after}</> : null}
    </Tag>
  );
}

export function Eyebrow({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cx("text-[12.5px] font-medium text-[#5f6b64]", className)}>{children}</p>;
}

/** A small spinner for buttons that are working. */
function ButtonSpinner() {
  return <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white motion-reduce:animate-none" />;
}

/**
 * The primary action: a solid dark button. `next` shows a forward arrow (moving on within a flow); otherwise a small
 * outward arrow. `busy` swaps the arrow for a spinner. The names stay for compatibility with existing call sites.
 */
export function LimeButton({ children, small = false, next = false, busy = false, className, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { small?: boolean; next?: boolean; busy?: boolean }) {
  return (
    <button
      type="button"
      aria-busy={busy || undefined}
      {...rest}
      className={cx(
        styles.lime,
        "group inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[10px] font-semibold transition duration-150 active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2f7d3a]/50 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-60",
        small ? "h-9 px-3.5 text-[13px]" : "h-11 px-5 text-[14.5px]",
        className
      )}
    >
      <span className="truncate">{children}</span>
      {busy ? <ButtonSpinner /> : (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 shrink-0 opacity-80 transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden>
          {next ? <path d="M4.5 10h11M11 5.5 15.5 10 11 14.5" /> : <path d="M6 14 14 6M7.5 6H14v6.5" />}
        </svg>
      )}
    </button>
  );
}

export type BrandDashboardData = {
  brand: BrandView | null;
  campaigns: CampaignView[];
  portfolio: PortfolioSummary | null;
  attention: AttentionItem[];
  /** For someone without a brand yet: their Brand Studio application, if they've applied. */
  application?: ApplicationStatusView | null;
};

export type { ApplicationStatusView };

const STATUS_TONES: Record<CampaignStatus, BadgeTone> = {
  draft: "neutral",
  in_review: "info",
  changes_requested: "critical",
  awaiting_payment: "attention",
  live: "success",
  paused: "attention",
  completed: "neutral",
  rejected: "critical",
};

export function CampaignStatusBadge({ status }: { status: CampaignStatus }) {
  return <StatusBadge status={STATUS_LABELS[status]} tone={STATUS_TONES[status]} />;
}

const compact = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 });
export const formatCount = (value: number) => (value < 10_000 ? Math.round(value).toLocaleString("en-IN") : compact.format(value));
export const formatPercent = (value: number, digits = 1) => `${(value * 100).toFixed(digits).replace(/\.0$/, "")}%`;
export const formatInr = (value: number) => formatMoney(Math.round(value * 100) / 100);
export const formatInrCompact = (value: number) => formatMoneyCompact(Math.round(value));

/** Budget used as a meter: green while healthy, amber past 80%, red once spent. */
export function BudgetMeter({ used, label, className }: { used: number; label?: string; className?: string }) {
  const pct = Math.max(0, Math.min(1, used));
  const tone = pct >= 1 ? "bg-[#d03b3b]" : pct >= 0.8 ? "bg-[#d99a06]" : "bg-[#2f7d3a]";
  return (
    <div className={cx("min-w-0", className)}>
      <div
        className="h-1.5 w-full overflow-hidden rounded-full bg-[#eceeea]"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct * 100)}
        aria-label={label ?? "Budget used"}
      >
        <div className={cx("h-full rounded-full transition-[width] duration-500", tone)} style={{ width: `${Math.max(pct > 0 ? 2 : 0, pct * 100)}%` }} />
      </div>
    </div>
  );
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-[15px] font-semibold text-[#111814]">{children}</h2>
      {action}
    </div>
  );
}

export function Field({ label, hint, error, children, htmlFor }: { label: string; hint?: ReactNode; error?: string | null; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="min-w-0">
      <label htmlFor={htmlFor} className="block text-[13px] font-semibold text-[#1a201c]">{label}</label>
      {hint ? <p className="mt-0.5 text-[12px] leading-5 text-[#616a64]">{hint}</p> : null}
      <div className="mt-1.5">{children}</div>
      {error ? <p className="mt-1 text-[12px] font-medium text-[#b42318]" role="alert">{error}</p> : null}
    </div>
  );
}

export const inputClass =
  "h-10 w-full rounded-[10px] border border-[#dde2db] bg-white px-3 text-[16px] text-[#111814] outline-none transition placeholder:text-[#98a49d] hover:border-[#c4ccc2] focus:border-[#2f7d3a] focus:ring-[3px] focus:ring-[#2f7d3a]/15 sm:text-[14px]";
export const textareaClass = cx(inputClass, "h-auto min-h-[110px] py-2.5 leading-6");

/** Toggle chips for multi-select lists (platforms, niches, languages). */
export function ChipSelect<T extends string>({ options, value, onChange, label, max }: { options: readonly T[]; value: T[]; onChange: (next: T[]) => void; label: string; max?: number }) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((option) => {
        const on = value.includes(option);
        const disabled = !on && max !== undefined && value.length >= max;
        return (
          <button
            key={option}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(on ? value.filter((v) => v !== option) : [...value, option])}
            className={cx(
              "inline-flex h-8 items-center gap-1 rounded-lg border px-3 text-[12.5px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/40 disabled:cursor-not-allowed disabled:opacity-40",
              on ? "border-[#2f7d3a] bg-[#eef6ec] text-[#14381f]" : "border-[#dde2db] bg-white text-[#3c4a42] hover:border-[#c4ccc2]"
            )}
          >
            {on ? <span aria-hidden="true">✓</span> : null}
            {option}
          </button>
        );
      })}
    </div>
  );
}

/** An editable list of short lines (hooks, do's, don'ts). */
export function LineList({ value, onChange, placeholder, label, max = 12 }: { value: string[]; onChange: (next: string[]) => void; placeholder: string; label: string; max?: number }) {
  const rows = value.length ? value : [""];
  return (
    <div className="space-y-2" role="group" aria-label={label}>
      {rows.map((line, index) => (
        <div key={index} className="flex gap-2">
          <input
            className={inputClass}
            value={line}
            maxLength={240}
            placeholder={placeholder}
            aria-label={`${label} ${index + 1}`}
            onChange={(event) => {
              const next = [...rows];
              next[index] = event.target.value;
              onChange(next);
            }}
          />
          {rows.length > 1 || line ? (
            <button
              type="button"
              aria-label={`Remove ${label.toLowerCase()} ${index + 1}`}
              onClick={() => onChange(rows.filter((_, i) => i !== index))}
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-[#0f2d24]/10 text-[#7a827c] hover:bg-[#f5f7f4] hover:text-[#1a201c]"
            >
              ×
            </button>
          ) : null}
        </div>
      ))}
      {rows.length < max ? (
        <button type="button" onClick={() => onChange([...rows, ""])} className="text-[12.5px] font-semibold text-[#2b5d4a] hover:underline">
          + Add another
        </button>
      ) : null}
    </div>
  );
}

export function PlatformDot({ platform }: { platform: string }) {
  const colors: Record<string, string> = { Instagram: "#d6249f", YouTube: "#e62117", TikTok: "#111111", X: "#1a1a1a" };
  return <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: colors[platform] ?? "#8a938d" }} aria-hidden="true" />;
}

const grouped = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });

/**
 * A touch-friendly amount field: ₹ (or any) prefix, Indian digit grouping while you type, a unit on the right,
 * and − / + buttons. No browser spinners, numeric keyboard on phones.
 */
export function AmountField({
  id, value, onChange, prefix = "₹", unit, step = 1, min = 0, max, placeholder, allowEmpty = false, decimals = false, size = "md", ariaLabel,
}: {
  id: string; value: number | null; onChange: (value: number | null) => void; prefix?: string; unit?: string; step?: number; min?: number; max?: number;
  placeholder?: string; allowEmpty?: boolean; decimals?: boolean; size?: "md" | "lg"; ariaLabel?: string;
}) {
  const shown = value === null || Number.isNaN(value) ? "" : grouped.format(value);
  const clamp = (n: number) => Math.min(max ?? Number.MAX_SAFE_INTEGER, Math.max(min, n));
  const nudge = (direction: 1 | -1) => {
    const base = value ?? 0;
    // Snap to the step so repeated taps land on round numbers.
    const next = direction > 0 ? Math.floor(base / step) * step + step : Math.ceil(base / step) * step - step;
    onChange(clamp(next));
  };
  const button = "grid h-full w-11 shrink-0 place-items-center text-[18px] font-bold text-[#2f7d3a] transition hover:bg-[#f4f6f2] active:bg-[#eef6ec] disabled:text-[#c3cec7] disabled:hover:bg-transparent";
  return (
    <div className={cx(
      "flex w-full items-stretch overflow-hidden rounded-xl border border-[#0f2d24]/12 bg-white/90 shadow-[inset_0_1px_2px_rgba(15,45,36,0.04)] transition focus-within:border-[#2f7d3a] focus-within:bg-white focus-within:ring-4 focus-within:ring-[#2f7d3a]/15",
      size === "lg" ? "h-14" : "h-12"
    )}>
      <button type="button" className={cx(button, "border-r border-[#0f2d24]/[0.07]")} onClick={() => nudge(-1)} disabled={(value ?? 0) <= min} aria-label="Decrease" tabIndex={-1}>−</button>
      <label htmlFor={id} className="flex min-w-0 flex-1 items-center gap-1 px-3">
        {prefix ? <span className={cx("shrink-0 font-semibold text-[#6b8577]", size === "lg" ? "text-[18px]" : "text-[15px]")}>{prefix}</span> : null}
        <input
          id={id}
          type="text"
          inputMode={decimals ? "decimal" : "numeric"}
          autoComplete="off"
          aria-label={ariaLabel}
          placeholder={placeholder}
          value={shown}
          onChange={(event) => {
            const raw = event.target.value.replace(decimals ? /[^0-9.]/g : /[^0-9]/g, "");
            if (!raw) { onChange(allowEmpty ? null : 0); return; }
            const n = Number(raw);
            if (Number.isFinite(n)) onChange(max !== undefined ? Math.min(max, n) : n);
          }}
          className={cx("min-w-0 flex-1 bg-transparent font-semibold text-[#0f2d24] tabular-nums outline-none placeholder:font-normal placeholder:text-[#93a59a]", size === "lg" ? "text-[22px]" : "text-[16px] sm:text-[15px]")}
        />
        {unit ? <span className="shrink-0 whitespace-nowrap text-[12px] font-medium text-[#6b8577]">{unit}</span> : null}
      </label>
      <button type="button" className={cx(button, "border-l border-[#0f2d24]/[0.07]")} onClick={() => nudge(1)} disabled={max !== undefined && (value ?? 0) >= max} aria-label="Increase" tabIndex={-1}>+</button>
    </div>
  );
}

export type SelectOption = { value: string; label: string; icon?: string };

/**
 * A styled dropdown that replaces the browser's native select: a panel with a check on the selected option,
 * arrow-key / Enter / Escape / type-ahead keyboard support, and it closes on outside clicks. With `searchable`, a
 * filter box sits at the top of the panel (for long lists like categories).
 */
export function SelectMenu({ id, value, onChange, options, placeholder = "Choose…", ariaLabel, searchable = false, searchPlaceholder = "Search" }: {
  id: string; value: string; onChange: (value: string) => void; options: SelectOption[]; placeholder?: string; ariaLabel?: string;
  searchable?: boolean; searchPlaceholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const typed = useRef({ text: "", at: 0 });
  // A stored value that isn't in the list any more (an older category) still shows as chosen.
  const selected = options.find((o) => o.value === value) ?? (value ? { value, label: value } : null);
  const q = query.trim().toLowerCase();
  // While searching, "Other" always stays available, so every brand can finish the form.
  const other = options.find((o) => o.value === "Other");
  const filtered = q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  const shown = q && other && !filtered.includes(other) ? [...filtered, other] : filtered;

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  useEffect(() => {
    if (open && searchable) searchRef.current?.focus({ preventScroll: true });
  }, [open, searchable]);

  useEffect(() => {
    if (!open || active < 0) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const openMenu = () => {
    setQuery("");
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus({ preventScroll: true });
  };
  const choose = (index: number) => {
    const option = shown[index];
    if (option) onChange(option.value);
    close();
  };

  /** Keys shared by the button and the search box. */
  function navigate(event: React.KeyboardEvent) {
    if (event.key === "Escape") { if (open) { event.preventDefault(); close(); } return true; }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) { openMenu(); return true; }
      setActive((i) => (event.key === "ArrowDown" ? Math.min(shown.length - 1, i + 1) : Math.max(0, i - 1)));
      return true;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (open && active >= 0) choose(active); else openMenu();
      return true;
    }
    if (event.key === "Tab") { setOpen(false); return true; }
    return false;
  }

  function onButtonKeyDown(event: React.KeyboardEvent) {
    if (navigate(event)) return;
    if (event.key === " ") { event.preventDefault(); if (!open) openMenu(); return; }
    if (event.key === "Home" && open) { event.preventDefault(); setActive(0); return; }
    if (event.key === "End" && open) { event.preventDefault(); setActive(shown.length - 1); return; }
    // Type-ahead: jump to the first option starting with what was typed (or start a search).
    if (event.key.length === 1 && /\S/.test(event.key)) {
      if (searchable) { openMenu(); setQuery(event.key); return; }
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : "") + event.key.toLowerCase(), at: now };
      const index = options.findIndex((o) => o.label.toLowerCase().startsWith(typed.current.text));
      if (index >= 0) { if (!open) openMenu(); setActive(index); }
    }
  }

  const listId = `${id}-list`;
  return (
    <div ref={rootRef} className={cx("relative", open && "z-30")}>
      <button
        ref={buttonRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={ariaLabel}
        aria-activedescendant={open && active >= 0 && !searchable ? `${id}-opt-${active}` : undefined}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={onButtonKeyDown}
        className={cx(inputClass, "flex items-center justify-between gap-2 text-left", open && "border-[#2f7d3a] ring-[3px] ring-[#2f7d3a]/15")}
      >
        <span className={cx("flex min-w-0 items-center gap-2", !selected && "text-[#93a59a]")}>
          {selected && "icon" in selected && selected.icon ? <span aria-hidden className="text-[16px] leading-none">{selected.icon}</span> : null}
          <span className="truncate">{selected?.label ?? placeholder}</span>
        </span>
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" className={cx("h-4 w-4 shrink-0 text-[#6b8577] transition-transform duration-200", open && "rotate-180")} aria-hidden>
          <path d="m5.5 8 4.5 4.5L14.5 8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open ? (
        <div className={cx(styles.menuIn, "absolute left-0 right-0 top-[calc(100%+0.35rem)] z-40 overflow-hidden rounded-xl border border-[#e3e7e1] bg-white shadow-[0_12px_32px_-12px_rgba(16,28,20,0.25)]")}>
          {searchable ? (
            <div className="border-b border-[#eceee9] p-1.5">
              <label className="relative block">
                <span className="sr-only">{searchPlaceholder}</span>
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8a958e]" aria-hidden><circle cx="9" cy="9" r="5.5" /><path d="m13.5 13.5 3.5 3.5" strokeLinecap="round" /></svg>
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(event) => { setQuery(event.target.value); setActive(0); }}
                  onKeyDown={(event) => { navigate(event); }}
                  placeholder={searchPlaceholder}
                  role="searchbox"
                  aria-controls={listId}
                  aria-activedescendant={active >= 0 ? `${id}-opt-${active}` : undefined}
                  className="h-9 w-full rounded-lg bg-[#f6f7f4] pl-8 pr-3 text-[16px] text-[#111814] outline-none placeholder:text-[#98a49d] focus:bg-[#f2f4f1] sm:text-[13.5px]"
                />
              </label>
            </div>
          ) : null}
          <ul ref={listRef} id={listId} role="listbox" aria-labelledby={id} className="max-h-64 overflow-y-auto overscroll-contain p-1">
            {shown.length ? shown.map((option, index) => {
              const isSelected = option.value === value;
              return (
                <li
                  key={option.value}
                  id={`${id}-opt-${index}`}
                  data-index={index}
                  role="option"
                  aria-selected={isSelected}
                  onPointerEnter={() => setActive(index)}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => choose(index)}
                  className={cx(
                    "flex cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-[14px] transition-colors",
                    index === active ? "bg-[#f2f4f1]" : "",
                    isSelected ? "font-bold text-[#0f2d24]" : "font-medium text-[#3c5447]"
                  )}
                >
                  {option.icon ? <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[#f4f6f2] text-[15px] leading-none">{option.icon}</span> : null}
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {isSelected ? <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 shrink-0 text-[#2f7d3a]" aria-hidden><path d="m5 10.5 3.2 3.2L15 7" /></svg> : null}
                </li>
              );
            }) : (
              <li className="px-3 py-6 text-center text-[13px] text-[#6b7770]">No matches.</li>
            )}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** Brand categories, shared by the application and the brand profile. */
export const BRAND_CATEGORIES: SelectOption[] = [
  { value: "Beauty & skincare", label: "Beauty & skincare" },
  { value: "Fashion & apparel", label: "Fashion & apparel" },
  { value: "Jewellery & accessories", label: "Jewellery & accessories" },
  { value: "Food & beverages", label: "Food & beverages" },
  { value: "Restaurants & cafés", label: "Restaurants & cafés" },
  { value: "Health & wellness", label: "Health & wellness" },
  { value: "Fitness & sportswear", label: "Fitness & sportswear" },
  { value: "Electronics & gadgets", label: "Electronics & gadgets" },
  { value: "Mobile apps", label: "Mobile apps" },
  { value: "SaaS & software", label: "SaaS & software" },
  { value: "Fintech & banking", label: "Fintech & banking" },
  { value: "Insurance", label: "Insurance" },
  { value: "Education & edtech", label: "Education & edtech" },
  { value: "Gaming & esports", label: "Gaming & esports" },
  { value: "Travel & hotels", label: "Travel & hotels" },
  { value: "Home & kitchen", label: "Home & kitchen" },
  { value: "Furniture & decor", label: "Furniture & decor" },
  { value: "Baby & kids", label: "Baby & kids" },
  { value: "Pet care", label: "Pet care" },
  { value: "Automotive", label: "Automotive" },
  { value: "Real estate", label: "Real estate" },
  { value: "Events & entertainment", label: "Events & entertainment" },
  { value: "Ecommerce & marketplaces", label: "Ecommerce & marketplaces" },
  { value: "Other", label: "Other" },
];

/** A search box that the "/" shortcut focuses, with the shortcut shown as a hint. */
export function BrandSearch({ value, onChange, placeholder, label, className }: { value: string; onChange: (value: string) => void; placeholder: string; label: string; className?: string }) {
  return (
    <label className={cx("relative block min-w-0", className)}>
      <span className="sr-only">{label}</span>
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" className="pointer-events-none absolute left-3.5 top-1/2 h-[18px] w-[18px] -translate-y-1/2 text-[#6b8577]" aria-hidden><circle cx="9" cy="9" r="5.5" /><path d="m13.5 13.5 3.5 3.5" strokeLinecap="round" /></svg>
      <input
        type="search"
        data-brand-search
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape" && value) { event.preventDefault(); onChange(""); } }}
        placeholder={placeholder}
        aria-label={label}
        enterKeyHint="search"
        className={cx(inputClass, "pl-10 pr-10 [&::-webkit-search-cancel-button]:hidden")}
      />
      {value ? (
        <button type="button" onClick={() => onChange("")} aria-label="Clear search" className="absolute right-2 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full text-[#6b8577] hover:bg-[#f1f5ef]">×</button>
      ) : (
        <kbd className="pointer-events-none absolute right-3 top-1/2 hidden h-6 min-w-6 -translate-y-1/2 place-items-center rounded-md border border-[#0f2d24]/12 bg-white px-1.5 font-sans text-[11px] font-bold text-[#6b8577] lg:grid">/</kbd>
      )}
    </label>
  );
}

/** Two-option icon switch (cards / table). */
export function ViewToggle<T extends string>({ value, onChange, options, label, className }: { value: T; onChange: (value: T) => void; options: Array<{ id: T; label: string; icon: string }>; label: string; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cx("inline-flex h-10 items-center gap-0.5 rounded-[10px] bg-[#eceee9] p-1", className)}>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="radio"
          aria-checked={value === option.id}
          aria-label={option.label}
          title={option.label}
          onClick={() => onChange(option.id)}
          className={cx("grid h-8 w-8 place-items-center rounded-md transition", value === option.id ? "bg-white text-[#111814] shadow-[0_1px_2px_rgba(16,28,20,0.1)]" : "text-[#6b7770] hover:text-[#111814]")}
        >
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]" aria-hidden><path d={option.icon} /></svg>
        </button>
      ))}
    </div>
  );
}
