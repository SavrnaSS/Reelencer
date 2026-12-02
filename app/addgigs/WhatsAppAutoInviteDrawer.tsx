"use client";

import { apiFetch as fetch } from "@/lib/api/client";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_INVITE_DELAY_SECONDS,
  DELAY_PRESETS,
  SKIP_REASON_LABEL,
  formatDelay,
  normalizeWhatsAppLink,
} from "@/lib/whatsappAutoInvite";
import { ICONS, Icon, SectionLabel, Spinner, StatusChip, btnGhost, btnIcon, btnPrimary, fieldClass, formatRelative } from "./adminUi";

const API = "/api/admin/whatsapp-invites";

type Config = { gigId: string; whatsappLink: string; enabled: boolean; delaySeconds: number; note: string; updatedAt: string };
type Stats = { queued: number; sent: number; skipped: number; failed: number; lastSentAt: string | null };
type Delivery = { applicationId: string; gigId: string; workerName: string; status: string; dueAt: string; sentAt: string | null; emailSent: boolean; attempts: number; reason: string | null };
type Data = { configs: Config[]; stats: Record<string, Stats>; recent: Delivery[]; offset: number };
type GigOption = { id: string; title: string; company?: string; status?: string; applicants?: number; postedAt?: string };
type Draft = { gigId: string; whatsappLink: string; delaySeconds: number; note: string; enabled: boolean };

const EMPTY_STATS: Stats = { queued: 0, sent: 0, skipped: 0, failed: 0, lastSentAt: null };

// Kept between openings so the drawer shows the last known state instantly, then refreshes.
let cached: Data | null = null;

function WhatsAppMark({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden="true">
      <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38a9.9 9.9 0 0 0 4.74 1.21c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.82 9.82 0 0 0 12.04 2Zm4.52 11.99c-.25-.12-1.47-.72-1.69-.81-.23-.08-.39-.12-.56.13-.17.25-.64.81-.78.97-.14.17-.29.19-.54.06-.25-.12-1.05-.39-1.99-1.23-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.02-.38.11-.51.11-.11.25-.29.37-.43.12-.15.17-.25.25-.41.08-.17.04-.31-.02-.43-.06-.12-.56-1.34-.76-1.84-.2-.48-.41-.42-.56-.43h-.48c-.17 0-.43.06-.66.31-.22.25-.86.85-.86 2.07 0 1.22.89 2.4 1.01 2.56.12.17 1.75 2.67 4.23 3.74.59.26 1.05.41 1.41.52.59.19 1.13.16 1.56.1.48-.07 1.47-.6 1.67-1.18.21-.58.21-1.07.14-1.18-.06-.1-.22-.16-.47-.28Z" />
    </svg>
  );
}

function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-10 shrink-0 items-center rounded-[999px] transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#25d366]/50 disabled:opacity-50 ${checked ? "bg-[#1f9d55]" : "bg-[#d9ddd8]"}`}
    >
      <span className={`inline-block size-5 rounded-full bg-[#fff] shadow transition-transform duration-200 ${checked ? "translate-x-[18px]" : "translate-x-[2px]"}`} />
    </button>
  );
}

async function request<T>(input: string, init?: RequestInit): Promise<T> {
  const response = await fetch(input, init);
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error || "Something went wrong. Please try again.");
  return body as T;
}

const shortDate = (value?: string) => {
  const time = Date.parse(String(value ?? ""));
  return Number.isFinite(time) ? new Date(time).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : null;
};

/**
 * Per-gig WhatsApp auto-invite: each gig gets its own group; new applicants receive it on their dashboard and by
 * email after a short delay (50 s by default). Shows live delivery status so the team can see invites going out.
 */
export default function WhatsAppAutoInviteDrawer({ gigs, onClose }: { gigs: GigOption[]; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(cached);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busyGig, setBusyGig] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "live" | "off">("all");
  const [now, setNow] = useState(() => Date.now());
  const editorRef = useRef<HTMLFormElement | null>(null);

  const commit = useCallback((next: Data) => {
    cached = next;
    setData(next);
  }, []);

  const load = useCallback(async () => {
    try {
      const body = await request<Omit<Data, "offset"> & { now: string }>(API);
      const serverNow = Date.parse(body.now);
      commit({ configs: body.configs, stats: body.stats, recent: body.recent, offset: Number.isFinite(serverNow) ? serverNow - Date.now() : 0 });
      setLoadError(null);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Couldn't load invites.");
    }
  }, [commit]);

  // Live view: refresh while open (faster while an invite is waiting), tick countdowns every second.
  const hasQueued = !!data?.recent.some((d) => d.status === "queued" || d.status === "sending");
  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, hasQueued ? 3_000 : 15_000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, hasQueued]);
  useEffect(() => {
    if (!hasQueued) return;
    const id = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(id);
  }, [hasQueued]);

  // Esc closes the editor first, then the drawer. The page behind doesn't scroll while open.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (draft) setDraft(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [draft, onClose]);
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  // Bring the opened editor into view without a jump.
  const editingGig = draft?.gigId;
  useEffect(() => {
    if (!editingGig) return;
    const id = window.setTimeout(() => editorRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 60);
    return () => window.clearTimeout(id);
  }, [editingGig]);

  useEffect(() => {
    if (!notice) return;
    const id = window.setTimeout(() => setNotice(null), 4_000);
    return () => window.clearTimeout(id);
  }, [notice]);

  const configByGig = useMemo(() => new Map((data?.configs ?? []).map((c) => [c.gigId, c])), [data]);
  const gigById = useMemo(() => new Map(gigs.map((g) => [g.id, g])), [gigs]);
  const duplicateTitles = useMemo(() => {
    const counts = new Map<string, number>();
    for (const g of gigs) counts.set(g.title.trim().toLowerCase(), (counts.get(g.title.trim().toLowerCase()) ?? 0) + 1);
    return new Set([...counts].filter(([, n]) => n > 1).map(([title]) => title));
  }, [gigs]);
  const gigTitle = useCallback((id: string) => gigById.get(id)?.title ?? "Removed gig", [gigById]);

  const totals = useMemo(() => {
    const t = { live: 0, sent: 0, queued: 0, failed: 0 };
    for (const c of data?.configs ?? []) if (c.enabled) t.live += 1;
    for (const s of Object.values(data?.stats ?? {})) {
      t.sent += s.sent;
      t.queued += s.queued;
      t.failed += s.failed;
    }
    return t;
  }, [data]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rank = (g: GigOption) => (configByGig.get(g.id) ? 0 : 1) * 10 + (g.status === "Open" || !g.status ? 0 : g.status === "Paused" ? 1 : 2);
    return gigs
      .filter((g) => !q || g.title.toLowerCase().includes(q) || (g.company ?? "").toLowerCase().includes(q))
      .filter((g) => {
        const c = configByGig.get(g.id);
        return filter === "all" || (filter === "live" ? !!c?.enabled : !c?.enabled);
      })
      .map((g, index) => ({ g, index }))
      // Set-up gigs first, then open, paused, closed; otherwise keep the console's order.
      .sort((a, b) => rank(a.g) - rank(b.g) || a.index - b.index)
      .map(({ g }) => g);
  }, [gigs, query, filter, configByGig]);

  // Groups already in use, offered as one-tap reuse when setting up another gig.
  const reusable = useMemo(() => {
    const seen = new Map<string, string>();
    for (const c of data?.configs ?? []) if (!seen.has(c.whatsappLink)) seen.set(c.whatsappLink, c.gigId);
    return [...seen].map(([link, gigId]) => ({ link, gigId }));
  }, [data]);

  const openEditor = (gigId: string) => {
    const existing = configByGig.get(gigId);
    setDraft(
      existing
        ? { gigId, whatsappLink: existing.whatsappLink, delaySeconds: existing.delaySeconds, note: existing.note, enabled: existing.enabled }
        : { gigId, whatsappLink: "", delaySeconds: DEFAULT_INVITE_DELAY_SECONDS, note: "", enabled: true }
    );
    setFormError(null);
    setConfirmRemove(false);
  };

  const save = async () => {
    if (!draft) return;
    const link = normalizeWhatsAppLink(draft.whatsappLink);
    if (!link) {
      setFormError("Enter a WhatsApp group link like https://chat.whatsapp.com/…");
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const { config } = await request<{ config: Config }>(API, { method: "PUT", body: JSON.stringify({ ...draft, whatsappLink: link }) });
      // Show the saved row immediately; the background refresh fills in counts.
      if (data) commit({ ...data, configs: [config, ...data.configs.filter((c) => c.gigId !== config.gigId)] });
      setNotice(`${gigTitle(draft.gigId)}: new applicants get the group ${formatDelay(draft.delaySeconds)} after applying.`);
      setDraft(null);
      void load();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Couldn't save.");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!draft) return;
    if (!confirmRemove) {
      setConfirmRemove(true);
      return;
    }
    setSaving(true);
    try {
      await request(`${API}?gigId=${encodeURIComponent(draft.gigId)}`, { method: "DELETE" });
      if (data) commit({ ...data, configs: data.configs.filter((c) => c.gigId !== draft.gigId) });
      setNotice(`${gigTitle(draft.gigId)}: auto-invite removed. Queued invites will be skipped.`);
      setDraft(null);
      void load();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Couldn't remove.");
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (gigId: string, enabled: boolean) => {
    if (!data) return;
    setBusyGig(gigId);
    const flip = (on: boolean) => (d: Data) => ({ ...d, configs: d.configs.map((c) => (c.gigId === gigId ? { ...c, enabled: on } : c)) });
    commit(flip(enabled)(data));
    try {
      await request(API, { method: "PATCH", body: JSON.stringify({ gigId, enabled }) });
      setNotice(`${gigTitle(gigId)}: auto-invite ${enabled ? "resumed" : "paused"}.`);
    } catch (error) {
      if (cached) commit(flip(!enabled)(cached));
      setNotice(error instanceof Error ? error.message : "Couldn't update.");
    } finally {
      setBusyGig(null);
    }
  };

  const draftLink = draft ? normalizeWhatsAppLink(draft.whatsappLink) : null;
  const draftLinkInvalid = !!draft && draft.whatsappLink.trim().length > 0 && !draftLink;
  const serverNow = now + (data?.offset ?? 0);
  const nothingSetUp = !!data && data.configs.length === 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="wa-invite-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="admin-drawer-backdrop fixed inset-0 z-[60] flex items-end justify-center bg-[#0f1411]/40 sm:items-stretch sm:justify-end"
    >
      <div className="admin-drawer-panel flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[18px] bg-[#fff] shadow-[0_24px_64px_-16px_rgba(15,20,17,0.4)] sm:h-full sm:max-h-none sm:max-w-[600px] sm:rounded-none">
        {/* Grab handle on phones */}
        <div className="flex justify-center pt-2 sm:hidden" aria-hidden="true">
          <span className="h-1 w-10 rounded-full bg-[#d9ddd8]" />
        </div>

        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#eef0ec] px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="flex min-w-0 items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#25d366] text-[#fff] shadow-[0_6px_14px_-6px_rgba(37,211,102,0.8)]">
              <WhatsAppMark className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <h3 id="wa-invite-title" className="text-[16px] font-semibold leading-6 text-[#1a201c]">
                WhatsApp auto-invite
              </h3>
              <p className="text-[12.5px] leading-5 text-[#616a64]">
                <span className="font-medium text-[#3b443e]">Creator applies</span> → {formatDelay(DEFAULT_INVITE_DELAY_SECONDS)} later → group link on their dashboard and by email.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className={`${btnIcon} size-9 shrink-0`} aria-label="Close">
            <Icon d={ICONS.x} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain px-4 py-4 sm:px-5">
          {/* Totals: one compact row */}
          <dl className="grid grid-cols-4 overflow-hidden rounded-[12px] border border-[#eef0ec] text-center">
            {[
              { label: "Live", value: totals.live, tone: totals.live ? "text-[#1f7a46]" : "text-[#1a201c]" },
              { label: "Sent · 30d", value: totals.sent, tone: "text-[#1a201c]" },
              { label: "Queued", value: totals.queued, tone: totals.queued ? "text-[#1f5fa8]" : "text-[#1a201c]" },
              { label: "Failed", value: totals.failed, tone: totals.failed ? "text-[#b42318]" : "text-[#1a201c]" },
            ].map((item, i) => (
              <div key={item.label} className={`px-1.5 py-2 ${i ? "border-l border-[#eef0ec]" : ""}`}>
                <dd className={`text-[16px] font-semibold tabular-nums leading-6 ${item.tone}`}>{data ? item.value : "–"}</dd>
                <dt className="truncate text-[11px] text-[#7a827c]">{item.label}</dt>
              </div>
            ))}
          </dl>

          {nothingSetUp ? (
            <p className="mt-3 flex items-start gap-2 rounded-[12px] border border-[#cfe6d6] bg-[#f3faf5] px-3 py-2.5 text-[12.5px] leading-5 text-[#1f5131]">
              <WhatsAppMark className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#1f9d55]" />
              <span>
                No groups yet. Pick a gig below and tap <span className="font-semibold">Set up</span> to paste its WhatsApp group link.
              </span>
            </p>
          ) : null}

          <div aria-live="polite">
            {notice ? (
              <p role="status" className="mt-3 flex items-start gap-2 rounded-[10px] bg-[#ebf5ee] px-3 py-2 text-[12.5px] text-[#226b40] motion-safe:animate-[slideDown_200ms_ease-out]">
                <Icon d={ICONS.check} className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {notice}
              </p>
            ) : null}
          </div>
          {loadError ? (
            <p role="alert" className="mt-3 flex items-center justify-between gap-2 rounded-[10px] bg-[#fdf0ef] px-3 py-2 text-[12.5px] text-[#b42318]">
              {loadError}
              <button type="button" onClick={() => void load()} className="font-semibold underline">
                Retry
              </button>
            </p>
          ) : null}

          {/* Gigs */}
          <div className="sticky top-[-16px] z-[1] -mx-4 mt-4 flex flex-col gap-2 bg-[#fff]/95 px-4 py-2 backdrop-blur sm:-mx-5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
            <SectionLabel>
              Gigs <span className="font-normal normal-case tracking-normal text-[#a2a9a4]">· {rows.length}</span>
            </SectionLabel>
            <div className="flex gap-2">
              <label className="relative min-w-0 flex-1 sm:w-52 sm:flex-none">
                <span className="sr-only">Search gigs</span>
                <Icon d={ICONS.search} className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8a928c]" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search gigs or brands" className={`${fieldClass} h-9 border-[#d9ddd8] pl-8`} />
              </label>
              <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} aria-label="Filter gigs" className={`${fieldClass} h-9 w-auto border-[#d9ddd8]`}>
                <option value="all">All</option>
                <option value="live">Live</option>
                <option value="off">Not set</option>
              </select>
            </div>
          </div>

          <ul className="mt-2 space-y-2">
            {!data && !loadError
              ? [0, 1, 2, 3].map((i) => <li key={i} className="h-[72px] animate-pulse rounded-[14px] bg-[#f3f4f2]" />)
              : rows.map((gig) => {
                  const config = configByGig.get(gig.id);
                  const stats = data?.stats[gig.id] ?? EMPTY_STATS;
                  const editing = draft?.gigId === gig.id;
                  const closed = !!gig.status && gig.status !== "Open";
                  const posted = shortDate(gig.postedAt);
                  const meta = [
                    gig.company,
                    gig.applicants !== undefined ? `${gig.applicants} applicant${gig.applicants === 1 ? "" : "s"}` : null,
                    duplicateTitles.has(gig.title.trim().toLowerCase()) && posted ? `posted ${posted}` : null,
                  ].filter(Boolean);
                  return (
                    <li
                      key={gig.id}
                      className={`overflow-hidden rounded-[14px] border bg-[#fff] transition-[border-color,box-shadow] duration-200 ${editing ? "border-[#9fd5b2] shadow-[0_0_0_3px_rgba(37,211,102,0.12)]" : "border-[#e3e5e1] hover:border-[#cfd4cd]"}`}
                    >
                      <div className={`flex items-center gap-3 px-3 py-2.5 sm:px-3.5 sm:py-3 ${closed && !config ? "opacity-60" : ""}`}>
                        <span className={`grid size-8 shrink-0 place-items-center rounded-lg transition-colors ${config?.enabled ? "bg-[#e7f8ed] text-[#1f9d55]" : "bg-[#f1f3f0] text-[#8a928c]"}`}>
                          <WhatsAppMark className="h-4 w-4" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <p className="truncate text-[13.5px] font-semibold text-[#1a201c]" title={gig.title}>
                              {gig.title}
                            </p>
                            {closed ? <span className="shrink-0 rounded-full bg-[#f1f3f0] px-1.5 py-px text-[10.5px] font-semibold text-[#616a64]">{gig.status}</span> : null}
                          </div>
                          <p className="mt-0.5 truncate text-[12px] text-[#616a64]">
                            {config ? (
                              <>
                                <span className={config.enabled ? "font-semibold text-[#1f7a46]" : "font-semibold text-[#8a928c]"}>{config.enabled ? "Live" : "Paused"}</span>
                                {" · "}after {formatDelay(config.delaySeconds)}
                                {stats.sent ? ` · ${stats.sent} sent` : ""}
                                {stats.queued ? ` · ${stats.queued} queued` : ""}
                                {stats.failed ? <span className="text-[#b42318]">{` · ${stats.failed} failed`}</span> : null}
                              </>
                            ) : (
                              <span className="text-[#8a928c]">{meta.length ? meta.join(" · ") : "No group set"}</span>
                            )}
                          </p>
                        </div>
                        {config ? <Switch checked={config.enabled} onChange={(v) => void toggle(gig.id, v)} disabled={busyGig === gig.id} label={`Auto-invite for ${gig.title}`} /> : null}
                        <button
                          type="button"
                          onClick={() => (editing ? setDraft(null) : openEditor(gig.id))}
                          className={`${editing ? btnGhost : config ? btnGhost : btnPrimary} h-8 shrink-0 px-3 text-[12.5px]`}
                          aria-expanded={editing}
                        >
                          {editing ? "Close" : config ? "Edit" : "Set up"}
                        </button>
                      </div>

                      {/* Editor: expands smoothly in place */}
                      <div className={`grid transition-[grid-template-rows] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${editing ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}>
                        <div className="min-h-0 overflow-hidden">
                          {editing && draft ? (
                            <form
                              ref={editorRef}
                              className="space-y-3.5 border-t border-[#eef0ec] bg-[#fafbf9] px-3 py-3.5 sm:px-3.5"
                              onSubmit={(e) => {
                                e.preventDefault();
                                void save();
                              }}
                            >
                              <label className="block">
                                <span className="text-[12.5px] font-semibold text-[#1a201c]">WhatsApp group link</span>
                                <div className="relative mt-1.5">
                                  <input
                                    autoFocus
                                    inputMode="url"
                                    autoComplete="off"
                                    spellCheck={false}
                                    value={draft.whatsappLink}
                                    onChange={(e) => setDraft({ ...draft, whatsappLink: e.target.value })}
                                    onPaste={(e) => {
                                      // Clean a pasted invite (spaces, tracking hash, http) straight away.
                                      const clean = normalizeWhatsAppLink(e.clipboardData.getData("text"));
                                      if (clean) {
                                        e.preventDefault();
                                        setDraft({ ...draft, whatsappLink: clean });
                                      }
                                    }}
                                    onBlur={() => {
                                      const clean = normalizeWhatsAppLink(draft.whatsappLink);
                                      if (clean && clean !== draft.whatsappLink) setDraft({ ...draft, whatsappLink: clean });
                                    }}
                                    placeholder="https://chat.whatsapp.com/…"
                                    aria-invalid={draftLinkInvalid}
                                    className={`${fieldClass} h-10 pr-9 transition-colors ${draftLinkInvalid ? "border-[#f0c6c1]" : draftLink ? "border-[#9fd5b2]" : "border-[#d9ddd8]"}`}
                                  />
                                  {draftLink ? (
                                    <a href={draftLink} target="_blank" rel="noreferrer noopener" aria-label="Test the link" title="Test the link" className="absolute right-1.5 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-md text-[#1f9d55] hover:bg-[#e7f8ed]">
                                      <Icon d={ICONS.open} className="h-3.5 w-3.5" />
                                    </a>
                                  ) : null}
                                </div>
                                <span className={`mt-1 block text-[11.5px] ${draftLinkInvalid ? "text-[#b42318]" : "text-[#7a827c]"}`}>
                                  {draftLinkInvalid ? "That isn't a WhatsApp group link. Copy it from the group's Invite via link screen." : draftLink ? "Looks good. Tap the arrow to test it." : "Paste the group's invite link."}
                                </span>
                              </label>

                              {reusable.some((r) => r.gigId !== draft.gigId) ? (
                                <div>
                                  <span className="text-[11.5px] text-[#7a827c]">Or use the same group as</span>
                                  <div className="mt-1 flex flex-wrap gap-1.5">
                                    {reusable
                                      .filter((r) => r.gigId !== draft.gigId)
                                      .slice(0, 4)
                                      .map((r) => (
                                        <button
                                          key={r.link}
                                          type="button"
                                          onClick={() => setDraft({ ...draft, whatsappLink: r.link })}
                                          aria-pressed={draft.whatsappLink === r.link}
                                          className={`inline-flex max-w-full items-center gap-1 rounded-[999px] border px-2.5 py-1 text-[12px] font-medium transition-colors ${draft.whatsappLink === r.link ? "border-[#1f9d55] bg-[#e7f8ed] text-[#1f5131]" : "border-[#d9ddd8] bg-[#fff] text-[#3b443e] hover:bg-[#f7f8f6]"}`}
                                        >
                                          <WhatsAppMark className="h-3 w-3 shrink-0 text-[#1f9d55]" />
                                          <span className="truncate">{gigTitle(r.gigId)}</span>
                                        </button>
                                      ))}
                                  </div>
                                </div>
                              ) : null}

                              <fieldset>
                                <legend className="text-[12.5px] font-semibold text-[#1a201c]">Send after</legend>
                                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                                  {DELAY_PRESETS.map((preset) => (
                                    <button
                                      key={preset.seconds}
                                      type="button"
                                      aria-pressed={draft.delaySeconds === preset.seconds}
                                      onClick={() => setDraft({ ...draft, delaySeconds: preset.seconds })}
                                      className={`h-8 rounded-[999px] border px-3 text-[12.5px] font-semibold transition-colors ${draft.delaySeconds === preset.seconds ? "border-[#1f2b24] bg-[#1f2b24] text-[#fff]" : "border-[#d9ddd8] bg-[#fff] text-[#3b443e] hover:bg-[#f7f8f6]"}`}
                                    >
                                      {preset.label}
                                    </button>
                                  ))}
                                  <label className="flex items-center gap-1.5 text-[12px] text-[#616a64]">
                                    <input
                                      type="number"
                                      inputMode="numeric"
                                      min={0}
                                      max={86400}
                                      value={draft.delaySeconds}
                                      onChange={(e) => setDraft({ ...draft, delaySeconds: Math.max(0, Math.min(86400, Math.round(Number(e.target.value) || 0))) })}
                                      className={`${fieldClass} h-8 w-20 border-[#d9ddd8] tabular-nums`}
                                      aria-label="Custom delay in seconds"
                                    />
                                    sec
                                  </label>
                                </div>
                              </fieldset>

                              <label className="block">
                                <span className="text-[12.5px] font-semibold text-[#1a201c]">
                                  Note in the email <span className="font-normal text-[#8a928c]">(optional)</span>
                                </span>
                                <textarea
                                  value={draft.note}
                                  maxLength={1000}
                                  onChange={(e) => setDraft({ ...draft, note: e.target.value })}
                                  placeholder="e.g. Introduce yourself in the group with your worker ID."
                                  className={`${fieldClass} mt-1.5 h-20 resize-y border-[#d9ddd8] py-2 leading-5`}
                                />
                              </label>

                              <div className="rounded-[12px] border border-[#e3e5e1] bg-[#fff] p-3">
                                <SectionLabel>Creator receives</SectionLabel>
                                <p className="mt-1.5 text-[12.5px] font-semibold text-[#1a201c]">Join the {gig.title} WhatsApp group</p>
                                <p className="mt-0.5 text-[12px] leading-5 text-[#616a64]">
                                  Accurate instructions and a guide on how to approach USA clients will be provided in the group.
                                  {draft.note.trim() ? <span className="mt-1 block italic text-[#3b443e]">“{draft.note.trim()}”</span> : null}
                                </p>
                                <p className="mt-1.5 text-[11.5px] text-[#8a928c]">By email and on their application · {formatDelay(draft.delaySeconds)} after applying.</p>
                              </div>

                              <label className="flex items-center justify-between gap-3 text-[12.5px] text-[#3b443e]">
                                <span>Turn on now</span>
                                <Switch checked={draft.enabled} onChange={(v) => setDraft({ ...draft, enabled: v })} label="Turn on now" />
                              </label>

                              {formError ? (
                                <p role="alert" className="text-[12px] font-medium text-[#b42318]">
                                  {formError}
                                </p>
                              ) : null}

                              <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
                                {config ? (
                                  <button type="button" onClick={() => void remove()} disabled={saving} className={`${btnGhost} h-10 justify-center sm:h-9 ${confirmRemove ? "border-[#f0c6c1] text-[#b42318]" : ""}`}>
                                    <Icon d={ICONS.trash} className="h-3.5 w-3.5" />
                                    {confirmRemove ? "Click again to remove" : "Remove"}
                                  </button>
                                ) : (
                                  <span className="hidden sm:block" />
                                )}
                                <div className="flex flex-col-reverse gap-2 sm:flex-row">
                                  <button type="button" onClick={() => setDraft(null)} className={`${btnGhost} h-10 justify-center sm:h-9`}>
                                    Cancel
                                  </button>
                                  <button type="submit" disabled={saving || !draftLink} className={`${btnPrimary} h-10 justify-center disabled:opacity-50 sm:h-9`}>
                                    {saving ? <Spinner /> : <Icon d={ICONS.save} className="h-3.5 w-3.5" />}
                                    {config ? "Save changes" : "Turn on auto-invite"}
                                  </button>
                                </div>
                              </div>
                            </form>
                          ) : null}
                        </div>
                      </div>
                    </li>
                  );
                })}
            {data && !rows.length ? <li className="rounded-[14px] border border-dashed border-[#d9ddd8] px-4 py-6 text-center text-[12.5px] text-[#7a827c]">No gigs match.</li> : null}
          </ul>

          {/* Live delivery log */}
          {data?.recent.length ? (
            <section className="mt-6" aria-labelledby="wa-invite-recent">
              <div className="flex items-center justify-between">
                <h4 id="wa-invite-recent" className="text-[11.5px] font-semibold uppercase tracking-[0.06em] text-[#8a928c]">
                  Recent invites
                </h4>
                <span className="inline-flex items-center gap-1.5 text-[11px] text-[#8a928c]">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#2e7d4f]" aria-hidden="true" />
                  Live
                </span>
              </div>
              <ul className="mt-2 divide-y divide-[#eef0ec] overflow-hidden rounded-[14px] border border-[#e3e5e1]">
                {data.recent.map((item) => {
                  const left = Math.ceil((Date.parse(item.dueAt) - serverNow) / 1000);
                  const pending = item.status === "queued" || item.status === "sending";
                  const chip =
                    item.status === "sent" ? (
                      <StatusChip tone={item.emailSent ? "success" : "warning"} label={item.emailSent ? "Sent" : "Saved, no email"} />
                    ) : pending ? (
                      <StatusChip tone="info" label={item.status === "sending" || left <= 0 ? "Sending…" : `In ${left < 60 ? `${left}s` : formatDelay(left)}`} />
                    ) : item.status === "skipped" ? (
                      <StatusChip tone="neutral" label="Skipped" />
                    ) : (
                      <StatusChip tone="danger" label="Failed" />
                    );
                  return (
                    <li key={item.applicationId} className="flex items-center gap-3 px-3 py-2.5 sm:px-3.5">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-semibold text-[#1a201c]">{item.workerName}</p>
                        <p className="truncate text-[11.5px] text-[#7a827c]">
                          {gigTitle(item.gigId)}
                          {item.sentAt ? ` · ${formatRelative(item.sentAt)}` : ""}
                          {item.status === "skipped" && item.reason ? ` · ${SKIP_REASON_LABEL[item.reason] ?? item.reason}` : ""}
                          {(item.status === "failed" || (pending && item.attempts > 1)) && item.reason ? ` · ${item.reason}` : ""}
                        </p>
                      </div>
                      {chip}
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
