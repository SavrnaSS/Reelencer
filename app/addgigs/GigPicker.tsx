"use client";

import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ICONS, Icon } from "./adminUi";

export type GigPickerOption = { id: string; title: string; company?: string; status?: string; applicants?: number; postedAt?: string };

const ALL = "All";

const shortDate = (value?: string) => {
  const time = Date.parse(String(value ?? ""));
  return Number.isFinite(time) ? new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : null;
};

/**
 * Gig filter for the applications queue: a searchable listbox (combobox pattern) that shows each gig's brand,
 * status and share of applicants, and tells gigs with the same title apart.
 * Keyboard: ↑/↓ move, Home/End jump, Enter selects, Esc closes and returns focus.
 */
export default function GigPicker({
  gigs,
  value,
  total,
  onChange,
}: {
  gigs: GigPickerOption[];
  value: string;
  total: number;
  onChange: (gigId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);
  const listId = useId();
  const optionId = (index: number) => `${listId}-opt-${index}`;

  const selected = value === ALL ? null : gigs.find((gig) => gig.id === value) ?? null;
  const duplicateTitles = useMemo(() => {
    const counts = new Map<string, number>();
    for (const gig of gigs) counts.set(gig.title.trim().toLowerCase(), (counts.get(gig.title.trim().toLowerCase()) ?? 0) + 1);
    return new Set([...counts].filter(([, n]) => n > 1).map(([title]) => title));
  }, [gigs]);
  const maxApplicants = useMemo(() => Math.max(1, ...gigs.map((gig) => gig.applicants ?? 0)), [gigs]);

  // "All gigs" first, then open gigs before paused and closed ones, each by applicants (busiest first).
  const options = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rank = (gig: GigPickerOption) => (gig.status === "Open" || !gig.status ? 0 : gig.status === "Paused" ? 1 : 2);
    const matches = gigs
      .filter((gig) => !q || gig.title.toLowerCase().includes(q) || (gig.company ?? "").toLowerCase().includes(q))
      .sort((a, b) => rank(a) - rank(b) || (b.applicants ?? 0) - (a.applicants ?? 0));
    return [...(q ? [] : [null]), ...matches] as (GigPickerOption | null)[];
  }, [gigs, query]);

  const openMenu = useCallback(() => {
    setQuery("");
    setOpen(true);
  }, []);
  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);
  const choose = useCallback(
    (option: GigPickerOption | null) => {
      onChange(option ? option.id : ALL);
      close();
    },
    [onChange, close],
  );

  // On open: highlight the current choice and focus the search field.
  useEffect(() => {
    if (!open) return;
    const index = options.findIndex((option) => (option ? option.id : ALL) === value);
    setActive(Math.max(0, index));
    const frame = requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
    // Only when the menu opens; typing changes the options without moving the highlight back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Keep the highlighted option in view while moving with the keyboard.
  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  // Close on a press outside, or when focus leaves the picker.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) close(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open, close]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open) return;
    const last = options.length - 1;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => (index >= last ? 0 : index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => (index <= 0 ? last : index - 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(last);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (options[active] !== undefined) choose(options[active]);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "Tab") {
      close(false);
    }
  };

  return (
    <div ref={rootRef} className="relative flex min-w-0 flex-1 items-center gap-1.5" onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={`Filter by gig: ${selected ? selected.title : "All gigs"}`}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={(event) => {
          if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            event.preventDefault();
            openMenu();
          }
        }}
        className={`group flex h-9 min-w-0 flex-1 touch-manipulation items-center gap-2 rounded-[10px] border px-2.5 text-left shadow-[0_1px_2px_rgba(26,32,28,0.06)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f2b24]/20 ${
          selected ? "border-[#9fd5b2] bg-[#f6fbf7]" : "border-[#d9ddd8] bg-[#fff] hover:border-[#c4cac3]"
        } ${open ? "ring-2 ring-[#1f2b24]/15" : ""}`}
      >
        <Icon d={ICONS.briefcase} className={`h-4 w-4 shrink-0 ${selected ? "text-[#1f9d55]" : "text-[#8a928c]"}`} />
        <span className="hidden shrink-0 text-[12px] font-medium text-[#8a928c] @[52rem]:inline">Gig</span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[#1a201c]">{selected ? selected.title : "All gigs"}</span>
        <span className={`hidden shrink-0 rounded-[999px] px-1.5 @[34rem]:inline text-[11px] font-semibold leading-[18px] tabular-nums ${selected ? "bg-[#e7f8ed] text-[#1f6b3c]" : "bg-[#f1f3f0] text-[#616a64]"}`}>
          {(selected ? selected.applicants ?? 0 : total).toLocaleString()}
        </span>
        <Icon d={ICONS.chevronDown} className={`h-3.5 w-3.5 shrink-0 text-[#8a928c] transition-transform duration-150 group-hover:text-[#3b443e] ${open ? "rotate-180" : ""}`} />
      </button>

      {selected ? (
        <button
          type="button"
          onClick={() => onChange(ALL)}
          aria-label="Show all gigs"
          title="Show all gigs"
          className="grid size-9 shrink-0 touch-manipulation place-items-center rounded-[10px] text-[#616a64] transition-colors hover:bg-[#eef0ec] hover:text-[#1a201c] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f2b24]/30"
        >
          <Icon d={ICONS.x} className="h-4 w-4" />
        </button>
      ) : null}

      {open ? (
        <div className="absolute left-0 top-[calc(100%+6px)] z-40 w-[min(440px,calc(100vw-1.5rem))] overflow-hidden rounded-[14px] border border-[#e3e5e1] bg-[#fff] shadow-[0_18px_48px_-12px_rgba(15,20,17,0.28),0_2px_6px_rgba(15,20,17,0.06)] motion-safe:animate-[slideDown_140ms_ease-out]">
          <div className="border-b border-[#eef0ec] p-2">
            <label className="relative block rounded-[9px] border border-transparent bg-[#f6f7f5] transition-colors focus-within:border-[#d9ddd8] focus-within:bg-[#fff]">
              <span className="sr-only">Search gigs</span>
              <Icon d={ICONS.search} className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8a928c]" />
              <input
                ref={searchRef}
                role="combobox"
                aria-expanded="true"
                aria-controls={listId}
                aria-autocomplete="list"
                aria-activedescendant={options.length ? optionId(active) : undefined}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActive(0);
                }}
                placeholder="Search gigs or brands"
                className="ops-bare-select h-9 w-full rounded-[9px] pl-8 pr-3 text-[13px] text-[#1a201c] outline-none placeholder:text-[#8a928c]"
              />
            </label>
          </div>
          <ul ref={listRef} id={listId} role="listbox" aria-label="Gigs" className="max-h-[min(360px,55dvh)] overflow-y-auto overscroll-contain p-1.5">
            {options.map((option, index) => {
              const id = option ? option.id : ALL;
              const isSelected = id === value;
              const isActive = index === active;
              const applicants = option ? option.applicants ?? 0 : total;
              const closed = !!option?.status && option.status !== "Open";
              const posted = option && duplicateTitles.has(option.title.trim().toLowerCase()) ? shortDate(option.postedAt) : null;
              const meta = option ? [option.company, posted ? `posted ${posted}` : null].filter(Boolean).join(" · ") : `${gigs.length} gig${gigs.length === 1 ? "" : "s"}`;
              return (
                <li
                  key={id}
                  id={optionId(index)}
                  data-index={index}
                  role="option"
                  aria-selected={isSelected}
                  onPointerMove={() => setActive(index)}
                  onClick={() => choose(option)}
                  className={`flex cursor-pointer items-center gap-2.5 rounded-[10px] px-2.5 py-2 ${isActive ? "bg-[#f1f3f0]" : ""} ${option === null ? "mb-1" : ""}`}
                >
                  <span className={`grid size-7 shrink-0 place-items-center rounded-lg ${isSelected ? "bg-[#1f2b24] text-[#fff]" : option === null ? "bg-[#eef0ec] text-[#3b443e]" : "bg-[#f6f7f5] text-[#8a928c]"}`}>
                    <Icon d={isSelected ? ICONS.check : option === null ? ICONS.list : ICONS.briefcase} className="h-3.5 w-3.5" />
                  </span>
                  <span className={`min-w-0 flex-1 ${closed ? "opacity-70" : ""}`}>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-[13px] font-semibold text-[#1a201c]" title={option?.title}>
                        {option ? option.title : "All gigs"}
                      </span>
                      {closed ? <span className="shrink-0 rounded-full bg-[#f1f3f0] px-1.5 py-px text-[10.5px] font-semibold text-[#616a64]">{option?.status}</span> : null}
                    </span>
                    {meta ? <span className="mt-0.5 block truncate text-[11.5px] text-[#7a827c]">{meta}</span> : null}
                  </span>
                  <span className="flex w-16 shrink-0 flex-col items-end gap-1">
                    <span className="text-[12px] font-semibold tabular-nums text-[#3b443e]">{applicants.toLocaleString()}</span>
                    {option ? (
                      <span className="h-1 w-full overflow-hidden rounded-full bg-[#eef0ec]" aria-hidden="true">
                        <span className="block h-full rounded-full bg-[#7fbf96]" style={{ width: `${Math.max(4, Math.round((applicants / maxApplicants) * 100))}%` }} />
                      </span>
                    ) : null}
                  </span>
                </li>
              );
            })}
            {!options.length ? <li className="px-3 py-6 text-center text-[12.5px] text-[#7a827c]">No gigs match “{query.trim()}”.</li> : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
