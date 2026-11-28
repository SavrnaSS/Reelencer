"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { cx } from "@/app/dashboard/dashboardUi";
import type { CampaignView } from "@/lib/api/brandCampaigns";
import { CAMPAIGN_TEMPLATES, STATUS_LABELS } from "@/lib/brandCampaigns";
import studio from "./brandStudio.module.css";

export type Command = {
  id: string;
  group: "Go to" | "Create" | "Campaigns" | "Help";
  label: string;
  hint?: string;
  keys?: string[];
  keywords?: string;
  run: () => void;
};

/** Commands for the palette, built from the brand's navigation and campaigns. */
export function brandCommands(options: {
  campaigns: CampaignView[];
  go: (view: "overview" | "campaigns" | "settings" | "new") => void;
  open: (id: string) => void;
  template: (id: string) => void;
  showShortcuts: () => void;
}): Command[] {
  const { campaigns, go, open, template, showShortcuts } = options;
  return [
    { id: "go-overview", group: "Go to", label: "Overview", hint: "Performance across campaigns", keys: ["G", "O"], run: () => go("overview") },
    { id: "go-campaigns", group: "Go to", label: "Campaigns", hint: "Every campaign and its status", keys: ["G", "C"], run: () => go("campaigns") },
    { id: "go-profile", group: "Go to", label: "Brand profile", hint: "Name, logo and budget", keys: ["G", "P"], run: () => go("settings") },
    { id: "new", group: "Create", label: "Launch a campaign", hint: "Start from scratch", keys: ["N"], keywords: "new create campaign", run: () => go("new") },
    ...CAMPAIGN_TEMPLATES.map((t) => ({
      id: `template-${t.id}`, group: "Create" as const, label: `New from template: ${t.name}`, hint: t.meta, keywords: `template ${t.name}`, run: () => template(t.id),
    })),
    ...campaigns.map((c) => ({
      id: `campaign-${c.id}`, group: "Campaigns" as const, label: c.input.title, hint: STATUS_LABELS[c.status], keywords: `${c.input.product} ${c.status}`, run: () => open(c.id),
    })),
    { id: "shortcuts", group: "Help", label: "Keyboard shortcuts", hint: "See every shortcut", keys: ["?"], run: showShortcuts },
    { id: "managed", group: "Help", label: "Talk to our team", hint: "Get a campaign fully managed", keywords: "support help managed", run: () => { window.location.href = "mailto:support@reelencer.com?subject=Managed%20creator%20campaign"; } },
  ];
}

/** Rank by how well the query matches: label start, word start, then anywhere (label, hint or keywords). */
function score(command: Command, query: string) {
  if (!query) return 1;
  const q = query.toLowerCase();
  const label = command.label.toLowerCase();
  if (label.startsWith(q)) return 4;
  if (label.split(/\s+/).some((word) => word.startsWith(q))) return 3;
  if (label.includes(q)) return 2;
  return `${command.hint ?? ""} ${command.keywords ?? ""}`.toLowerCase().includes(q) ? 1 : 0;
}

export function Keys({ keys, dark = false }: { keys: string[]; dark?: boolean }) {
  return (
    <span className="flex shrink-0 items-center gap-1">
      {keys.map((key, index) => (
        <kbd key={`${key}-${index}`} className={cx("grid h-6 min-w-6 place-items-center rounded-md border px-1.5 font-sans text-[11px] font-bold", dark ? "border-white/15 bg-white/10 text-white/80" : "border-[#0f2d24]/12 bg-white text-[#3c5447] shadow-[0_1px_0_rgba(15,45,36,0.08)]")}>
          {key}
        </kbd>
      ))}
    </span>
  );
}

/** ⌘K: jump anywhere or run an action by typing. Arrow keys move, Enter runs, Escape closes. */
export function CommandPalette({ open, onClose, commands }: { open: boolean; onClose: () => void; commands: Command[] }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const results = useMemo(() => commands
    .map((command, index) => ({ command, index, score: score(command, query.trim()) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, 40)
    .map((r) => r.command), [commands, query]);

  // Mounted fresh each time it opens (see BrandStudio), so the query always starts empty.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 10);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.clearTimeout(timer); document.body.style.overflow = previous; };
  }, [open]);

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  if (!open) return null;

  const run = (command: Command | undefined) => {
    if (!command) return;
    onClose();
    command.run();
  };

  // Group in result order so the best match stays on top.
  const groups: Array<{ name: Command["group"]; items: Array<{ command: Command; index: number }> }> = [];
  results.forEach((command, index) => {
    const group = groups.find((g) => g.name === command.group) ?? groups[groups.push({ name: command.group, items: [] }) - 1];
    group.items.push({ command, index });
  });

  return (
    <div className="fixed inset-0 z-[70] flex items-start justify-center bg-[#0b1914]/35 px-3 pt-[12vh] backdrop-blur-[3px] sm:pt-[14vh]" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Command menu" className={cx(studio.menuIn, "w-full max-w-xl overflow-hidden rounded-[14px] border border-[#0f2d24]/10 bg-white shadow-[0_40px_80px_-24px_rgba(15,45,36,0.5)]")}>
        <div className="flex items-center gap-3 border-b border-[#0f2d24]/[0.07] px-4">
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" className="h-5 w-5 shrink-0 text-[#6b8577]" aria-hidden><circle cx="9" cy="9" r="5.5" /><path d="m13.5 13.5 3.5 3.5" strokeLinecap="round" /></svg>
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => { setQuery(event.target.value); setActive(0); }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") { event.preventDefault(); setActive((i) => Math.min(results.length - 1, i + 1)); }
              else if (event.key === "ArrowUp") { event.preventDefault(); setActive((i) => Math.max(0, i - 1)); }
              else if (event.key === "Enter") { event.preventDefault(); run(results[active]); }
              else if (event.key === "Escape") { event.preventDefault(); onClose(); }
            }}
            placeholder="Search campaigns, pages and actions…"
            aria-label="Search commands"
            role="combobox"
            aria-expanded="true"
            aria-controls="brand-command-list"
            aria-activedescendant={results[active] ? `cmd-${results[active].id}` : undefined}
            className="h-14 min-w-0 flex-1 bg-transparent text-[16px] text-[#0f2d24] outline-none placeholder:text-[#93a59a]"
          />
          <button type="button" onClick={onClose} className="hidden shrink-0 sm:block" aria-label="Close"><Keys keys={["Esc"]} /></button>
        </div>
        <div ref={listRef} id="brand-command-list" role="listbox" className="max-h-[min(60vh,26rem)] overflow-y-auto overscroll-contain p-2">
          {results.length ? groups.map((group) => (
            <div key={group.name} className="pb-1">
              <div className="px-3 pb-1 pt-2 text-[10.5px] font-bold uppercase tracking-[0.14em] text-[#8a9b91]">{group.name}</div>
              {group.items.map(({ command, index }) => (
                <div
                  key={command.id}
                  id={`cmd-${command.id}`}
                  role="option"
                  aria-selected={index === active}
                  data-index={index}
                  onMouseMove={() => setActive(index)}
                  onClick={() => run(command)}
                  className={cx("flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5", index === active ? "bg-[#f4f6f2]" : "")}
                >
                  <span className={cx("grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[13px] font-black", command.group === "Create" ? "bg-[#17251d] text-white" : "bg-[#f4f6f2] text-[#2f7d3a]")} aria-hidden>
                    {command.group === "Create" ? "+" : command.group === "Campaigns" ? "▤" : command.group === "Help" ? "?" : "→"}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-bold text-[#0f2d24]">{command.label}</span>
                    {command.hint ? <span className="block truncate text-[12px] text-[#6b8577]">{command.hint}</span> : null}
                  </span>
                  {command.keys ? <span className="hidden sm:block"><Keys keys={command.keys} /></span> : null}
                </div>
              ))}
            </div>
          )) : (
            <p className="px-4 py-10 text-center text-[13.5px] text-[#6b8577]">No matches for “{query}”.</p>
          )}
        </div>
        <div className="hidden items-center justify-between gap-3 border-t border-[#0f2d24]/[0.07] bg-[#fafcf8] px-4 py-2.5 text-[11.5px] text-[#6b8577] sm:flex">
          <span className="flex items-center gap-2"><Keys keys={["↑", "↓"]} /> Move <Keys keys={["↵"]} /> Open</span>
          <span className="flex items-center gap-2"><Keys keys={["?"]} /> Shortcuts</span>
        </div>
      </div>
    </div>
  );
}

const SHORTCUTS: Array<{ keys: string[]; label: string }> = [
  { keys: ["⌘", "K"], label: "Open the command menu" },
  { keys: ["G", "O"], label: "Go to Overview" },
  { keys: ["G", "C"], label: "Go to Campaigns" },
  { keys: ["G", "P"], label: "Go to Brand profile" },
  { keys: ["N"], label: "Launch a new campaign" },
  { keys: ["/"], label: "Search the current list" },
  { keys: ["⌘", "↵"], label: "Next step in the campaign builder" },
  { keys: ["?"], label: "Show these shortcuts" },
];

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-[#0b1914]/35 px-4 backdrop-blur-[3px]" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="shortcuts-title" className={cx(studio.menuIn, "w-full max-w-md rounded-[14px] bg-white p-5 shadow-[0_40px_80px_-24px_rgba(15,45,36,0.5)] sm:p-6")}>
        <div className="flex items-center justify-between">
          <h2 id="shortcuts-title" className="text-[18px] font-extrabold text-[#0f2d24]">Keyboard shortcuts</h2>
          <button type="button" onClick={onClose} className="rounded-full p-1.5 text-[#6b8577] hover:bg-[#f1f5ef]" aria-label="Close">×</button>
        </div>
        <ul className="mt-4 divide-y divide-[#0f2d24]/[0.06]">
          {SHORTCUTS.map((s) => (
            <li key={s.label} className="flex items-center justify-between gap-4 py-2.5 text-[13.5px] text-[#3c5447]">
              {s.label}
              <Keys keys={s.keys} />
            </li>
          ))}
        </ul>
        <p className="mt-4 text-[12px] text-[#7a8f84]">On Windows and Linux, use Ctrl instead of ⌘.</p>
      </div>
    </div>
  );
}
