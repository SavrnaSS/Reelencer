"use client";

import { useCallback, useEffect, useId, useImperativeHandle, useRef, useState, type KeyboardEvent, type Ref } from "react";
import {
  guideStats, guideTabLabel, instagramSearchUrl, localDayKey, personalizeMessage,
  type ClientGuide, type GuideBlock,
} from "@/lib/clientGuide";
import { Icon as UiIcon, cx } from "./dashboardUi";
import { WhatsAppGlyph } from "./WhatsAppGroupInvite";

// The gig's client guide inside the Your clients card, made to be worked from rather than read once:
// - one tab per part, ticked once read, with arrow-key navigation;
// - search keywords that copy on tap or open Instagram's own search, plus "Copy all";
// - the reference message with the client's name in its greeting, editable, then copied or shared;
// - a daily checklist that starts fresh each day;
// - its open state, tab and progress remembered per application on this device.
// Open on the first visit; a single row with progress once the creator has started sending clients.

/** Lets the card's steps open a part: "Find people" opens the keywords, "Send the DM" the message. */
export type ClientGuideHandle = { openPart: (index: number) => void };

type Saved = { open?: boolean; tab?: number; seen?: number[]; day?: string; done?: string[] };
const storageKey = (id: string) => `reelencer:client-guide:${id}`;
function readSaved(id: string): Saved {
  try {
    const value = JSON.parse(window.localStorage.getItem(storageKey(id)) ?? "{}") as Saved;
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // A blocked clipboard: the text stays visible and selectable.
      return;
    }
    setCopied(key);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(null), 1800);
  }, []);
  return { copied, copy };
}

const CopyGlyph = ({ className = "h-3.5 w-3.5" }: { className?: string }) => (
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" className={className} aria-hidden="true">
    <rect x="7" y="7" width="9.5" height="9.5" rx="2" />
    <path d="M13 7V5.5A2 2 0 0 0 11 3.5H5.5a2 2 0 0 0-2 2V11a2 2 0 0 0 2 2H7" />
  </svg>
);
const SearchGlyph = ({ className = "h-3.5 w-3.5" }: { className?: string }) => (
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className={className} aria-hidden="true"><circle cx="9" cy="9" r="5" /><path d="m13 13 3.5 3.5" strokeLinecap="round" /></svg>
);
const smallButton = "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2.5 text-[12px] font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/40";

/** Plain https URLs in guide text become links; everything else stays text. */
function Linkified({ text }: { text: string }) {
  const pieces = text.split(/(https:\/\/[^\s<>"')]+)/g);
  return (
    <>
      {pieces.map((piece, index) =>
        index % 2 ? (
          <a key={index} href={piece.replace(/[.,;:!?]+$/, "")} target="_blank" rel="noreferrer noopener" className="font-medium text-[#1f6b3d] underline decoration-[#1f6b3d]/30 underline-offset-2 [overflow-wrap:anywhere] hover:decoration-[#1f6b3d]">
            {piece}
          </a>
        ) : (
          piece
        ),
      )}
    </>
  );
}

function Keywords({ items, id, copied, copy }: { items: string[]; id: string; copied: string | null; copy: (key: string, text: string) => void }) {
  const allKey = `${id}-all`;
  return (
    <div className="grid gap-2">
      <ul className="grid gap-1.5 @md:flex @md:flex-wrap" aria-label="Search keywords">
        {items.map((item, index) => {
          const key = `${id}-k${index}`;
          const done = copied === key;
          return (
            <li key={key} className={cx("flex min-w-0 max-w-full items-stretch overflow-hidden rounded-lg border transition @md:rounded-[999px]", done ? "border-[#9fcfb0] bg-[#e3f1e7]" : "border-[#dfe3de] bg-white hover:border-[#b9c9bd]")}>
              <button
                type="button"
                onClick={() => copy(key, item)}
                aria-label={done ? `Copied ${item}` : `Copy ${item}`}
                className={cx("flex min-h-9 min-w-0 flex-1 items-center gap-1.5 py-1 pl-3 pr-2.5 text-left text-[12.5px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2e7d4f]/40 @md:min-h-8", done ? "text-[#1f5131]" : "text-[#2b332e] hover:bg-[#f6f9f6]")}
              >
                {done ? <UiIcon.Check className="h-3.5 w-3.5 shrink-0" /> : <CopyGlyph className="h-3.5 w-3.5 shrink-0 text-[#8a928c]" />}
                <span className="min-w-0 [overflow-wrap:anywhere]">{done ? "Copied" : item}</span>
              </button>
              <a
                href={instagramSearchUrl(item)} target="_blank" rel="noreferrer noopener"
                aria-label={`Search “${item}” on Instagram`} title="Search on Instagram"
                className="flex w-11 shrink-0 items-center justify-center border-l border-[#e6e9e5] text-[#4f6a58] transition hover:bg-[#eef5f0] hover:text-[#1f6b3d] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2e7d4f]/40 @md:w-9"
              >
                <SearchGlyph />
              </a>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p className="text-[11.5px] leading-4 text-[#7a827c]">Tap to copy, or <SearchGlyph className="inline h-3 w-3 align-[-2px]" /> to search it on Instagram. Open reels with busy comments.</p>
        <button type="button" onClick={() => copy(allKey, items.join("\n"))} className={cx(smallButton, "h-7 px-2", copied === allKey ? "text-[#1f5131]" : "text-[#1f6b3d] hover:bg-[#eef5f0]")}>
          {copied === allKey ? <><UiIcon.Check className="h-3.5 w-3.5" />Copied all</> : <><CopyGlyph />Copy all</>}
        </button>
      </div>
    </div>
  );
}

function Message({ text, id, copied, copy, canShare }: { text: string; id: string; copied: string | null; copy: (key: string, text: string) => void; canShare: boolean }) {
  const [name, setName] = useState("");
  const [edited, setEdited] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const message = edited ?? personalizeMessage(text, name);
  const done = copied === id;
  return (
    <figure className="overflow-hidden rounded-xl border border-[#d7e6dc] bg-[#f6faf7]">
      <div className="flex flex-col gap-2 border-b border-[#e1ece4] px-3 py-2.5 @md:flex-row @md:items-center @md:px-3.5">
        <label htmlFor={`${id}-name`} className="shrink-0 text-[12px] font-medium text-[#3d5a47]">Client&apos;s name</label>
        <input
          id={`${id}-name`} value={name} maxLength={40} autoComplete="off" placeholder="Optional, e.g. Riya"
          onChange={(e) => { setName(e.target.value); setEdited(null); }}
          className="h-9 w-full min-w-0 rounded-lg border border-[#d9ddd8] bg-white px-2.5 text-[16px] text-[#1a201c] outline-none transition placeholder:text-[#9aa29c] focus:border-[#7fa58c] focus:ring-2 focus:ring-[#2e7d4f]/20 @md:h-8 @md:max-w-[14rem] @md:text-[13px]"
        />
      </div>
      {editing ? (
        <textarea
          aria-label="Your message" value={message} rows={5} maxLength={1000} autoFocus
          onChange={(e) => setEdited(e.target.value)}
          className="block w-full resize-y border-0 bg-white px-3.5 py-3 text-[16px] leading-[1.6] text-[#1f2b24] outline-none focus:ring-2 focus:ring-inset focus:ring-[#2e7d4f]/25 @md:text-[13.5px]"
        />
      ) : (
        <blockquote className="whitespace-pre-line px-3.5 pb-2.5 pt-3 text-[13.5px] leading-[1.6] text-[#1f2b24] [overflow-wrap:anywhere]">{message}</blockquote>
      )}
      <figcaption className="flex flex-col gap-2 border-t border-[#e1ece4] px-3 py-2 @md:flex-row @md:items-center @md:justify-between @md:px-3.5">
        <span className="text-[11.5px] leading-4 text-[#5f6f65]">
          {edited !== null ? "Your edited version. " : ""}Mention their comment or reel so it doesn&apos;t read like a template.
        </span>
        <div className="grid grid-cols-[1fr_auto] gap-1.5 @md:flex">
          <button type="button" onClick={() => copy(id, message)}
            className={cx(smallButton, "h-9 @md:h-8", done ? "bg-[#e3f1e7] text-[#1f5131]" : "bg-[#1f2b24] text-white hover:bg-[#2b3a31]")}>
            {done ? <><UiIcon.Check className="h-3.5 w-3.5" />Copied</> : <><CopyGlyph />Copy message</>}
          </button>
          <div className="flex gap-1.5">
            {canShare ? (
              <button type="button" onClick={() => { void navigator.share({ text: message }).catch(() => undefined); }}
                className={cx(smallButton, "h-9 border border-[#d7e6dc] bg-white text-[#1a201c] hover:bg-[#f3f6f3] @md:h-8")}>
                Share
              </button>
            ) : null}
            <button type="button" onClick={() => setEditing(!editing)}
              className={cx(smallButton, "h-9 border border-[#d7e6dc] bg-white text-[#1a201c] hover:bg-[#f3f6f3] @md:h-8")}>
              {editing ? "Done" : "Edit"}
            </button>
            {edited !== null ? (
              <button type="button" onClick={() => { setEdited(null); setEditing(false); }} className={cx(smallButton, "h-9 text-[#616a64] hover:bg-[#eef1ed] @md:h-8")}>Reset</button>
            ) : null}
          </div>
        </div>
      </figcaption>
    </figure>
  );
}

function Checklist({ items, id, done, toggle }: { items: string[]; id: string; done: Set<string>; toggle: (key: string) => void }) {
  const count = items.filter((_, index) => done.has(`${id}:${index}`)).length;
  return (
    <div className="rounded-xl border border-[#ebedea] bg-[#fafbf9]">
      <div className="flex items-center justify-between gap-2 px-3 pt-2.5">
        <span className="text-[11.5px] font-medium text-[#616a64]">Today</span>
        <span className={cx("text-[11.5px] font-semibold tabular-nums", count === items.length ? "text-[#1f6b3d]" : "text-[#616a64]")}>
          {count === items.length ? "All done today" : `${count} of ${items.length} done`}
        </span>
      </div>
      <div className="mx-3 mt-1.5 h-1 overflow-hidden rounded-[999px] bg-[#e6e9e5]" aria-hidden="true">
        <div className="h-full rounded-[999px] bg-[#2e7d4f] transition-[width] duration-300" style={{ width: `${(count / items.length) * 100}%` }} />
      </div>
      <ul className="grid gap-0.5 p-1.5">
        {items.map((item, index) => {
          const key = `${id}:${index}`;
          const checked = done.has(key);
          return (
            <li key={key}>
              <label className="flex cursor-pointer items-start gap-2.5 rounded-lg px-1.5 py-1.5 transition hover:bg-white">
                <input type="checkbox" checked={checked} onChange={() => toggle(key)} className="peer sr-only" />
                <span className={cx("mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-md border transition peer-focus-visible:ring-2 peer-focus-visible:ring-[#2e7d4f]/40", checked ? "border-[#2e7d4f] bg-[#2e7d4f] text-white" : "border-[#c9cfc8] bg-white")} aria-hidden="true">
                  {checked ? <UiIcon.Check className="h-3 w-3" /> : null}
                </span>
                <span className={cx("min-w-0 text-[13px] leading-5 transition", checked ? "text-[#8a928c] line-through decoration-[#b5bcb6]" : "text-[#3f4842]")}><Linkified text={item} /></span>
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Block(props: { block: GuideBlock; id: string; copied: string | null; copy: (key: string, text: string) => void; canShare: boolean; done: Set<string>; toggle: (key: string) => void }) {
  const { block, id } = props;
  if (block.kind === "text") return <p className="text-[13px] leading-[1.55] text-[#3f4842]"><Linkified text={block.text} /></p>;
  if (block.kind === "keywords") return <Keywords items={block.items} id={id} copied={props.copied} copy={props.copy} />;
  if (block.kind === "message") return <Message text={block.text} id={id} copied={props.copied} copy={props.copy} canShare={props.canShare} />;
  if (block.kind === "checklist") return <Checklist items={block.items} id={id} done={props.done} toggle={props.toggle} />;
  if (block.kind === "list") {
    return (
      <ul className="grid gap-1.5">
        {block.items.map((item, index) => (
          <li key={index} className="flex items-start gap-2 text-[13px] leading-5 text-[#3f4842]">
            <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-[999px] bg-[#7fa58c]" aria-hidden="true" />
            <span className="min-w-0"><Linkified text={item} /></span>
          </li>
        ))}
      </ul>
    );
  }
  let host = block.url;
  try { host = new URL(block.url).host.replace(/^www\./, ""); } catch { /* shown as given */ }
  return (
    <a
      href={block.url} target="_blank" rel="noreferrer noopener"
      className="inline-flex max-w-full items-center gap-2 justify-self-start rounded-lg border border-[#dfe3de] bg-white px-3 py-2 text-[12.5px] transition hover:border-[#b9c9bd] hover:bg-[#f6f9f6] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/40"
    >
      <span className="text-[#616a64]">{block.label}</span>
      <span className="min-w-0 truncate font-semibold text-[#1f6b3d]">{host}</span>
      <UiIcon.External className="h-3.5 w-3.5 shrink-0 text-[#1f6b3d]" />
    </a>
  );
}

export default function ClientGuidePanel({ guide, company, groupLink, groupJoined, defaultOpen, applicationId, preview = false, ref }: {
  guide: ClientGuide;
  company: string;
  groupLink: string | null;
  groupJoined?: boolean;
  /** Open on the first visit; the creator's own choice wins after that. */
  defaultOpen: boolean;
  /** Remembers open state, tab, parts read and today's checklist per application on this device. */
  applicationId?: string;
  /** The admin form's preview: nothing is remembered. */
  preview?: boolean;
  ref?: Ref<ClientGuideHandle>;
}) {
  const uid = useId();
  const persist = !preview && !!applicationId;
  // The card only renders in the browser (after the dashboard loads), so reading storage up front is safe.
  const [saved, setSaved] = useState<Saved>(() => (persist && typeof window !== "undefined" ? readSaved(applicationId!) : {}));
  const [canShare] = useState(() => typeof navigator !== "undefined" && typeof navigator.share === "function" && /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent));
  const { copied, copy } = useCopy();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const today = localDayKey();
  const tab = Math.min(Math.max(saved.tab ?? 0, 0), guide.parts.length - 1);
  const isOpen = saved.open ?? defaultOpen;
  const seen = new Set([...(saved.seen ?? []), ...(isOpen ? [tab] : [])]);
  const done = new Set(saved.day === today ? saved.done ?? [] : []);
  const part = guide.parts[tab];
  const stats = guideStats(guide);

  const update = (next: Partial<Saved>) => {
    setSaved((prev) => {
      const merged = { ...prev, ...next };
      if (persist) {
        try { window.localStorage.setItem(storageKey(applicationId!), JSON.stringify(merged)); } catch { /* storage full or blocked */ }
      }
      return merged;
    });
  };
  const goTo = (index: number, focus = false) => {
    update({ tab: index, seen: [...new Set([...seen, index])] });
    if (focus) tabRefs.current[index]?.focus();
  };
  const toggle = (key: string) => {
    const next = new Set(done);
    if (next.has(key)) next.delete(key); else next.add(key);
    update({ day: today, done: [...next] });
  };
  const sectionRef = useRef<HTMLElement>(null);
  useImperativeHandle(ref, () => ({
    openPart: (index: number) => {
      const target = Math.min(Math.max(index, 0), guide.parts.length - 1);
      update({ open: true, tab: target, seen: [...new Set([...seen, target])] });
      window.requestAnimationFrame(() => {
        sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
        (guide.parts.length > 1 ? tabRefs.current[target] : sectionRef.current?.querySelector<HTMLElement>("button"))?.focus({ preventScroll: true });
      });
    },
  }));
  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = guide.parts.length - 1;
    const target = event.key === "ArrowRight" ? (index === last ? 0 : index + 1)
      : event.key === "ArrowLeft" ? (index === 0 ? last : index - 1)
      : event.key === "Home" ? 0 : event.key === "End" ? last : null;
    if (target === null) return;
    event.preventDefault();
    goTo(target, true);
  };

  const readCount = guide.parts.filter((_, index) => seen.has(index)).length;
  const checklistDone = done.size;
  const folded = [
    guide.parts.length > 1 ? (readCount === guide.parts.length ? "All read" : `${readCount} of ${guide.parts.length} read`) : null,
    stats.checklist ? `${Math.min(checklistDone, stats.checklist)}/${stats.checklist} done today` : null,
  ].filter(Boolean).join(" · ");
  const contents = [stats.keywords && `${stats.keywords} search keywords`, stats.messages && "a ready message", stats.checklist && "a daily checklist"].filter(Boolean).join(", ");

  return (
    <section ref={sectionRef} aria-labelledby={`${uid}-title`} className="scroll-mt-24 overflow-hidden rounded-xl border border-[#cfe5d6] bg-white">
      <button
        type="button"
        aria-expanded={isOpen}
        aria-controls={`${uid}-body`}
        onClick={() => update({ open: !isOpen, seen: [...new Set([...seen, tab])] })}
        className="flex w-full items-center gap-3 bg-[#f3faf5] px-3 py-2.5 text-left transition hover:bg-[#ecf6ef] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2e7d4f]/40 @md:px-4"
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#1f6b3d] text-white" aria-hidden="true">
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-4 w-4"><path d="M4 4.5A1.5 1.5 0 0 1 5.5 3H15v12.5H5.5A1.5 1.5 0 0 0 4 17V4.5Z" strokeLinejoin="round" /><path d="M4 17a1.5 1.5 0 0 0 1.5 1.5H15V15.5M7.5 6.5h4.5M7.5 9h3" strokeLinecap="round" /></svg>
        </span>
        <span className="min-w-0 flex-1">
          <span id={`${uid}-title`} className="block text-[13.5px] font-semibold leading-5 text-[#173f27]">How to find and convert clients</span>
          <span className="block text-[12px] leading-4 text-[#4f6a58]">
            {!isOpen && folded ? folded : `${company}'s guide${contents ? `: ${contents}` : ""}`}
          </span>
        </span>
        {!isOpen ? <span className="hidden shrink-0 text-[12px] font-semibold text-[#1f6b3d] @md:inline">Open</span> : null}
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className={cx("h-4 w-4 shrink-0 text-[#4f6a58] transition-transform", isOpen && "rotate-180")} aria-hidden="true"><path d="m5 7.5 5 5 5-5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>

      {isOpen ? (
        <div id={`${uid}-body`} className="border-t border-[#e1ece4]">
          {guide.parts.length > 1 ? (
            <div role="tablist" aria-label="Client guide" className={cx("grid gap-1 px-3 pt-3 @md:flex @md:px-4", guide.parts.length === 2 ? "grid-cols-2" : "grid-cols-1")}>
              {guide.parts.map((p, index) => {
                const active = tab === index;
                const read = seen.has(index);
                return (
                  <button
                    key={index} ref={(node) => { tabRefs.current[index] = node; }}
                    type="button" role="tab" id={`${uid}-tab-${index}`} aria-selected={active} aria-controls={`${uid}-panel`} tabIndex={active ? 0 : -1}
                    onClick={() => goTo(index)} onKeyDown={(event) => onTabKey(event, index)}
                    className={cx(
                      "inline-flex min-h-9 min-w-0 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-center text-[12.5px] font-semibold leading-4 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/40 @md:justify-start",
                      active ? "bg-[#1f2b24] text-white" : "bg-[#f3f4f1] text-[#4b544e] hover:bg-[#eaece8]",
                    )}
                  >
                    <span className={cx("inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-[999px] px-1 text-[10.5px] tabular-nums", active ? "bg-white/20" : read ? "bg-[#2e7d4f] text-white" : "bg-white text-[#616a64]")}>
                      {read && !active ? <UiIcon.Check className="h-2.5 w-2.5" /> : index + 1}
                    </span>
                    <span className="min-w-0 [overflow-wrap:anywhere]">{guideTabLabel(p.title)}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
          <div id={`${uid}-panel`} role={guide.parts.length > 1 ? "tabpanel" : undefined} aria-labelledby={guide.parts.length > 1 ? `${uid}-tab-${tab}` : undefined} className="grid gap-4 px-3 py-3.5 @md:px-4 @md:py-4">
            {part.sections.map((section, sIndex) => (
              <div key={`${tab}-${sIndex}`} className="grid gap-2">
                {section.heading ? <h4 className="text-[12px] font-semibold uppercase tracking-[0.05em] text-[#2e7d4f]">{section.heading}</h4> : null}
                {section.blocks.map((block, bIndex) => (
                  <Block key={bIndex} block={block} id={`g${tab}-${sIndex}-${bIndex}`} copied={copied} copy={copy} canShare={canShare} done={done} toggle={toggle} />
                ))}
              </div>
            ))}
            {guide.parts.length > 1 && tab < guide.parts.length - 1 ? (
              <button type="button" onClick={() => { goTo(tab + 1); document.getElementById(`${uid}-title`)?.scrollIntoView({ behavior: "smooth", block: "nearest" }); }}
                className="inline-flex h-9 items-center justify-center gap-1.5 justify-self-start rounded-lg border border-[#dfe3de] px-3 text-[12.5px] font-semibold text-[#1a201c] transition hover:bg-[#f6f7f5]">
                Next: {guideTabLabel(guide.parts[tab + 1].title)}
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-3.5 w-3.5" aria-hidden="true"><path d="M5 10h10m-4-4 4 4-4 4" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
            ) : null}
          </div>
          {groupLink ? (
            <div className="flex flex-col gap-2 border-t border-[#e1ece4] bg-[#fafcfa] px-3 py-2.5 @md:flex-row @md:items-center @md:justify-between @md:px-4">
              <p className="flex items-center gap-2 text-[12.5px] leading-5 text-[#3d5a47]">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[999px] bg-[#25d366] text-white"><WhatsAppGlyph className="h-3.5 w-3.5" /></span>
                Unsure what to tell a client? Ask in the WhatsApp group.
              </p>
              <a href={groupLink} target="_blank" rel="noreferrer noopener"
                className="inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-lg bg-[#1f6b3d] px-3 text-[12.5px] font-semibold text-white transition hover:bg-[#185a33] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/45 @md:h-8">
                {groupJoined ? "Open group" : "Join group"}<UiIcon.External className="h-3.5 w-3.5" />
              </a>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
