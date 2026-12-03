"use client";

import { apiFetch as fetch } from "@/lib/api/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CLIENT_TASK_REJECT_REASONS, clientTaskRejectionMessage, type ClientTaskSignal, type ClientTaskStatus } from "@/lib/clientTasks";
import {
  BulkBar, ConfirmDialog, CopyButton, ICONS, Icon, SelectAllCheckbox, Spinner, btnDanger, btnGhost, btnPrimary, bulkBtn, cardClass,
  fieldClass, formatDateTime, formatRelative,
} from "./adminUi";

// Admin → Operations → Client tasks: clients that approved creators sent on Project gigs paid per task.
// The team verifies each sign-up on the client's side, then approves (the per-task rate goes to the creator's wallet)
// or rejects with a reason the creator reads. Automatic signals flag throwaway inboxes, self-referrals and patterns.

type Item = {
  id: string; clientEmail: string; clientName?: string; proofUrl?: string; note?: string; status: ClientTaskStatus;
  reason?: string; reviewNote?: string; rewardINR?: number; submittedAt: string; reviewedAt?: string;
  applicationId: string; gigId: string; gigTitle: string; company: string; workerName: string; workerCode: string; creatorEmail?: string;
  signals: ClientTaskSignal[]; risk: "low" | "medium" | "high"; creator: { approved: number; rejected: number; pending: number };
};
type Queue = { status: ClientTaskStatus; counts: Record<ClientTaskStatus, number>; items: Item[]; gigs: Array<{ id: string; title: string; company: string; rateINR: number | null }> };
type Risk = "all" | "flagged" | "clean";
type Sort = "oldest" | "newest" | "risk";

const RISK_RANK = { high: 0, medium: 1, low: 2 } as const;
const money = (value: number) => `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const waitLabel = (iso?: string) => {
  const hours = iso ? (Date.now() - Date.parse(iso)) / 3_600_000 : 0;
  if (!Number.isFinite(hours) || hours < 1) return `${Math.max(1, Math.round(Math.max(hours, 0) * 60))}m`;
  return hours < 48 ? `${Math.round(hours)}h` : `${Math.round(hours / 24)}d`;
};
const TONE = {
  pass: "bg-[#ebf5ee] text-[#226b40]",
  warn: "bg-[#fff4dc] text-[#8a5a12]",
  fail: "bg-[#fdecea] text-[#b42318]",
};

export default function ClientTasksPanel({ onPendingChange }: { onPendingChange?: (pending: number) => void }) {
  const [status, setStatus] = useState<ClientTaskStatus>("Pending");
  const [gigId, setGigId] = useState("");
  const [risk, setRisk] = useState<Risk>("all");
  const [sort, setSort] = useState<Sort>("oldest");
  const [query, setQuery] = useState("");
  const [queue, setQueue] = useState<Queue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string[]>([]);
  const [rejecting, setRejecting] = useState<string[] | null>(null);
  const [approving, setApproving] = useState<string[] | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const request = useRef(0);

  const load = useCallback(async (quiet = false) => {
    const id = ++request.current;
    if (!quiet) setRefreshing(true);
    try {
      const params = new URLSearchParams({ status });
      if (gigId) params.set("gigId", gigId);
      const res = await fetch(`/api/admin/gig-tasks?${params}`, { cache: "no-store" });
      const payload = await res.json().catch(() => null);
      if (!res.ok) throw new Error(payload?.error || "Couldn't load client tasks.");
      if (id !== request.current) return;
      setQueue(payload as Queue);
      setError(null);
      if (!gigId) onPendingChange?.((payload as Queue).counts.Pending);
    } catch (cause) {
      if (id === request.current) setError(cause instanceof Error ? cause.message : "Couldn't load client tasks.");
    } finally {
      if (id === request.current) setRefreshing(false);
    }
  }, [gigId, onPendingChange, status]);

  useEffect(() => { setSelected([]); setOpen(null); void load(); }, [load]);
  // New submissions and reviews from other admins arrive live; a manual refresh reads again too.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => { if (timer === undefined) timer = setTimeout(() => { timer = undefined; void load(true); }, 150); };
    const onLive = (event: Event) => {
      const kinds = (event as CustomEvent<string[] | null>).detail;
      if ((!kinds || kinds.includes("gig_task_submissions")) && !document.hidden) schedule();
    };
    window.addEventListener("admin-live", onLive);
    window.addEventListener("admin-refresh", schedule);
    return () => { window.removeEventListener("admin-live", onLive); window.removeEventListener("admin-refresh", schedule); if (timer) clearTimeout(timer); };
  }, [load]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = !!target && (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable);
      if (event.key === "/" && !typing && !event.metaKey && !event.ctrlKey) { event.preventDefault(); searchRef.current?.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const items = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const list = (queue?.items ?? []).filter((item) => {
      if (risk === "flagged" && item.risk === "low") return false;
      if (risk === "clean" && item.risk !== "low") return false;
      if (!needle) return true;
      return [item.clientEmail, item.clientName, item.workerName, item.workerCode, item.gigTitle, item.company, item.creatorEmail].some((v) => String(v ?? "").toLowerCase().includes(needle));
    });
    const time = (item: Item) => Date.parse(item.status === "Pending" ? item.submittedAt : item.reviewedAt ?? item.submittedAt);
    return [...list].sort((a, b) => sort === "risk" ? RISK_RANK[a.risk] - RISK_RANK[b.risk] || time(a) - time(b) : sort === "newest" ? time(b) - time(a) : time(a) - time(b));
  }, [query, queue, risk, sort]);

  const counts = queue?.counts ?? { Pending: 0, Approved: 0, Rejected: 0 };
  const pendingItems = status === "Pending" ? queue?.items ?? [] : [];
  const flagged = pendingItems.filter((i) => i.risk !== "low").length;
  const oldest = pendingItems.reduce<string | undefined>((min, i) => (!min || i.submittedAt < min ? i.submittedAt : min), undefined);
  const rateFor = (item: Item) => item.rewardINR ?? queue?.gigs.find((g) => g.id === item.gigId)?.rateINR ?? 0;
  const selectable = status !== "Approved";
  const selectedItems = items.filter((i) => selected.includes(i.id));
  const selectedTotal = selectedItems.reduce((sum, i) => sum + rateFor(i), 0);
  const cleanIds = items.filter((i) => i.risk === "low").map((i) => i.id);

  const review = async (ids: string[], decision: "Approved" | "Rejected", reason?: string, note?: string) => {
    setBusy(ids);
    setNotice(null);
    try {
      const res = await fetch("/api/admin/gig-tasks", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "review", ids, decision, reason, note: note?.trim() || undefined }),
      });
      const payload = await res.json().catch(() => null);
      if (!res.ok) throw new Error(payload?.error || "Couldn't save the review.");
      const results = (payload?.results ?? []) as Array<{ id: string; ok: boolean; amountINR?: number; error?: string }>;
      const done = results.filter((r) => r.ok);
      const failed = results.filter((r) => !r.ok);
      const paid = done.reduce((sum, r) => sum + (r.amountINR ?? 0), 0);
      const mailed = ((payload?.mailStatus ?? []) as Array<{ sent: boolean }>).filter((m) => m.sent).length;
      setQueue((prev) => prev ? {
        ...prev,
        items: prev.items.filter((i) => !done.some((r) => r.id === i.id)),
        counts: { ...prev.counts, [status]: Math.max(0, prev.counts[status] - done.length), [decision]: prev.counts[decision] + done.length },
      } : prev);
      if (status === "Pending" && !gigId) onPendingChange?.(Math.max(0, counts.Pending - done.length));
      setSelected((prev) => prev.filter((id) => !done.some((r) => r.id === id)));
      setNotice(failed.length
        ? { tone: "danger", text: `${done.length} saved, ${failed.length} not: ${failed[0].error ?? "try again"}` }
        : { tone: "success", text: `${decision === "Approved" ? `${done.length} approved · ${money(paid)} credited` : `${done.length} rejected`}${mailed ? ` · ${mailed} creator${mailed === 1 ? "" : "s"} emailed` : ""}.` });
      window.dispatchEvent(new Event("admin-overview-refresh"));
      return true;
    } catch (cause) {
      setNotice({ tone: "danger", text: cause instanceof Error ? cause.message : "Couldn't save the review." });
      return false;
    } finally {
      setBusy([]);
    }
  };

  const stages: Array<{ id: ClientTaskStatus; label: string; icon: string; hint: string; alert: boolean }> = [
    { id: "Pending", label: "To verify", icon: ICONS.eye, alert: status === "Pending" && flagged > 0, hint: status === "Pending" && queue ? (counts.Pending ? `${flagged ? `${flagged} flagged · ` : ""}oldest ${waitLabel(oldest)}` : "Queue clear") : "Waiting for review" },
    { id: "Approved", label: "Approved", icon: ICONS.check, alert: false, hint: "Paid to wallets" },
    { id: "Rejected", label: "Rejected", icon: ICONS.x, alert: false, hint: "Not paid" },
  ];
  const statusLine = !queue
    ? "Loading client tasks…"
    : counts.Pending
      ? `${counts.Pending} client${counts.Pending === 1 ? "" : "s"} to verify${status === "Pending" && flagged ? `, ${flagged} with red flags` : ""}${status === "Pending" ? ` · oldest waiting ${waitLabel(oldest)}` : ""}`
      : "All caught up. New clients appear here within seconds.";

  return (
    <section className="@container space-y-4" aria-labelledby="client-tasks-title">
      <div className="flex items-start justify-between gap-3 @2xl:items-end">
        <div className="min-w-0">
          <h1 id="client-tasks-title" className="text-[22px] font-semibold tracking-tight text-[#1a201c] sm:text-[24px]">Client tasks</h1>
          <p className="mt-1 flex items-start gap-2 text-[13px] leading-5 text-[#616a64]" aria-live="polite">
            <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-[999px] ${!queue ? "bg-[#c9cec7]" : flagged ? "bg-[#d04437]" : counts.Pending ? "bg-[#d39b2a]" : "bg-[#2e7d4f]"}`} aria-hidden="true" />
            <span>{statusLine}</span>
          </p>
        </div>
        <button type="button" className={`${btnGhost} shrink-0`} onClick={() => void load()} disabled={refreshing} aria-label="Refresh client tasks">
          <Icon d={ICONS.refresh} className={`h-4 w-4 ${refreshing ? "animate-spin motion-reduce:animate-none" : ""}`} />
          <span className="hidden @md:inline">Refresh</span>
        </button>
      </div>

      <div role="tablist" aria-label="Review stage" className="grid grid-cols-3 gap-2 @2xl:gap-3">
        {stages.map((item) => {
          const active = status === item.id;
          const value = counts[item.id];
          return (
            <button
              key={item.id} type="button" role="tab" aria-selected={active} onClick={() => setStatus(item.id)}
              className={`relative flex min-w-0 flex-col items-start gap-2 rounded-[16px] border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/40 @2xl:flex-row @2xl:items-center @2xl:gap-3 @2xl:p-4 ${active ? "border-[#1f2b24] bg-[#1f2b24] text-[#fff] shadow-[0_6px_18px_-8px_rgba(31,43,36,0.6)]" : "border-[#e3e5e1] bg-[#fff] text-[#1a201c] shadow-[0_1px_2px_rgba(26,32,28,0.05)] hover:border-[#cfd5ce]"}`}
            >
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] @2xl:h-10 @2xl:w-10 ${active ? "bg-[#fff]/15 text-[#fff]" : item.alert ? "bg-[#fdf0ef] text-[#b42318]" : item.id === "Pending" && value ? "bg-[#fdf1dc] text-[#9a5b00]" : "bg-[#eef1ed] text-[#2b5d4a]"}`}>
                <Icon d={item.icon} className="h-4 w-4" />
              </span>
              <span className="min-w-0 max-w-full">
                <span className={`block truncate text-[11.5px] font-medium @2xl:text-[12px] ${active ? "text-[#fff]/75" : "text-[#7a827c]"}`}>{item.label}</span>
                <span className="block text-[22px] font-semibold leading-7 tabular-nums @2xl:text-[24px]">
                  {queue ? value : <span className={`inline-block h-5 w-7 animate-pulse rounded align-middle ${active ? "bg-[#fff]/20" : "bg-[#eef0ed]"}`} />}
                </span>
                <span className={`hidden truncate text-[11.5px] @xl:block ${active ? "text-[#fff]/70" : item.alert ? "font-medium text-[#b42318]" : "text-[#8a928c]"}`}>{item.hint}</span>
              </span>
              {item.alert && !active ? <span className="absolute right-2.5 top-2.5 h-2 w-2 rounded-[999px] bg-[#d04437] ring-2 ring-[#fff]" aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>

      {/* Toolbar: gig, red flags, search and sort. Sticky on wider screens; on a phone it would cover the queue. */}
      <div className={`${cardClass} top-[68px] z-30 flex flex-col gap-2 p-2 lg:top-[72px] @2xl:sticky @4xl:flex-row @4xl:items-center`}>
        <div className="grid grid-cols-2 gap-2 @xl:flex @xl:items-center">
          <label className="min-w-0">
            <span className="sr-only">Gig</span>
            <select value={gigId} onChange={(e) => setGigId(e.target.value)} className="h-9 w-full min-w-0 rounded-[10px] border border-[#e3e5e1] bg-[#fafbf9] px-2.5 text-[12.5px] font-medium text-[#1a201c] outline-none focus:border-[#2e7d4f] @xl:w-[220px]">
              <option value="">All task gigs</option>
              {(queue?.gigs ?? []).map((g) => <option key={g.id} value={g.id}>{g.title}{g.rateINR ? ` · ${money(g.rateINR)}` : ""}</option>)}
            </select>
          </label>
          <label className="min-w-0">
            <span className="sr-only">Sort</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="h-9 w-full min-w-0 rounded-[10px] border border-[#e3e5e1] bg-[#fafbf9] px-2.5 text-[12.5px] font-medium text-[#1a201c] outline-none focus:border-[#2e7d4f] @xl:w-[150px]">
              <option value="oldest">Oldest first</option>
              <option value="newest">Newest first</option>
              <option value="risk">Red flags first</option>
            </select>
          </label>
          <div role="tablist" aria-label="Red flags" className="col-span-2 flex gap-1 rounded-[10px] bg-[#f3f4f1] p-0.5">
            {([["all", "All"], ["flagged", "Red flags"], ["clean", "Clean"]] as const).map(([id, label]) => (
              <button key={id} type="button" role="tab" aria-selected={risk === id} onClick={() => setRisk(id)}
                className={`h-8 flex-1 whitespace-nowrap rounded-[8px] px-3 text-[12.5px] font-semibold transition @xl:flex-none ${risk === id ? "bg-[#fff] text-[#1a201c] shadow-[0_1px_2px_rgba(26,32,28,0.1)]" : "text-[#616a64] hover:text-[#1a201c]"}`}>
                {label}
              </button>
            ))}
          </div>
        </div>
        <label className="relative block @4xl:ml-auto @4xl:w-[300px]">
          <span className="sr-only">Search clients</span>
          <Icon d={ICONS.search} className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8a928c]" />
          <input
            ref={searchRef} type="search" value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape") { setQuery(""); e.currentTarget.blur(); } }}
            placeholder="Search email, creator or gig"
            className="h-9 w-full rounded-[10px] border border-[#e3e5e1] bg-[#fafbf9] pl-9 pr-9 text-[13px] text-[#1a201c] outline-none transition placeholder:text-[#9aa29c] focus:border-[#2e7d4f] focus:bg-[#fff] focus:ring-2 focus:ring-[#2e7d4f]/15 [&::-webkit-search-cancel-button]:hidden"
          />
          <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded border border-[#e3e5e1] bg-[#fff] px-1.5 text-[10.5px] font-medium text-[#8a928c] @4xl:block">/</kbd>
        </label>
      </div>

      {notice ? (
        <div role="status" className={`flex items-start gap-2 rounded-[12px] border px-3.5 py-2.5 text-[13px] ${notice.tone === "success" ? "border-[#cfe5d6] bg-[#f3faf5] text-[#1d5c36]" : "border-[#f3cdc8] bg-[#fdf2f1] text-[#8e1f1a]"}`}>
          <Icon d={notice.tone === "success" ? ICONS.check : ICONS.alert} className="mt-0.5 h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="shrink-0 rounded-[6px] p-0.5 hover:bg-[#000]/5"><Icon d={ICONS.x} className="h-3.5 w-3.5" /></button>
        </div>
      ) : null}
      {error ? <div role="alert" className="rounded-[12px] border border-[#f3cdc8] bg-[#fdf2f1] px-3.5 py-2.5 text-[13px] text-[#8e1f1a]">{error}</div> : null}

      {!queue ? (
        <div className={`${cardClass} space-y-3 p-4`} aria-hidden="true">
          {[0, 1, 2, 3].map((row) => (
            <div key={row} className="flex items-center gap-3">
              <span className="h-9 w-9 animate-pulse rounded-[10px] bg-[#eef0ed]" />
              <span className="flex-1 space-y-1.5"><span className="block h-3 w-2/5 animate-pulse rounded bg-[#eef0ed]" /><span className="block h-2.5 w-3/5 animate-pulse rounded bg-[#f3f4f2]" /></span>
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className={`${cardClass} flex flex-col items-center gap-2 px-5 py-10 text-center`}>
          <span className="flex h-11 w-11 items-center justify-center rounded-[999px] bg-[#eef6ec] text-[#226b40]"><Icon d={query || risk !== "all" ? ICONS.search : ICONS.check} className="h-5 w-5" /></span>
          <p className="mt-1 text-[14.5px] font-semibold text-[#1a201c]">{query || risk !== "all" ? "Nothing matches" : status === "Pending" ? "All caught up" : `No ${status.toLowerCase()} clients yet`}</p>
          <p className="max-w-md text-[12.5px] leading-5 text-[#7a827c]">
            {query || risk !== "all" ? "Try another search or filter." : status === "Pending" ? "Clients appear here as soon as an approved creator sends them, with automatic checks already run." : "Reviewed clients show here."}
          </p>
          {query || risk !== "all" ? <button type="button" className={`${btnGhost} mt-2`} onClick={() => { setQuery(""); setRisk("all"); }}>Clear filters</button> : null}
        </div>
      ) : (
        <div className={`${cardClass} overflow-hidden`}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[#eef0ec] bg-[#fafbf9] px-3 py-2 @2xl:px-4">
            {selectable ? (
              <SelectAllCheckbox
                checked={items.length > 0 && items.every((i) => selected.includes(i.id))}
                indeterminate={selected.length > 0}
                onChange={() => setSelected((prev) => (items.every((i) => prev.includes(i.id)) ? [] : items.map((i) => i.id)))}
                label="Select all clients"
              />
            ) : null}
            <span className="text-[12px] font-semibold text-[#4b544e]">{items.length} client{items.length === 1 ? "" : "s"}</span>
            {status === "Pending" && cleanIds.length ? (
              <button type="button" onClick={() => setSelected(cleanIds)} className="ml-auto rounded-[8px] px-2 py-1 text-[12px] font-semibold text-[#2b5d4a] hover:bg-[#eef3ef]">
                Select {cleanIds.length} without red flags
              </button>
            ) : null}
          </div>
          <ul className="divide-y divide-[#eef0ec]">
            {items.map((item) => (
              <TaskRow
                key={item.id}
                item={item}
                rate={rateFor(item)}
                expanded={open === item.id}
                selectable={selectable}
                checked={selected.includes(item.id)}
                busy={busy.includes(item.id)}
                onToggle={() => setSelected((prev) => (prev.includes(item.id) ? prev.filter((id) => id !== item.id) : [...prev, item.id]))}
                onExpand={() => setOpen((prev) => (prev === item.id ? null : item.id))}
                onApprove={() => (item.risk === "high" ? setApproving([item.id]) : void review([item.id], "Approved"))}
                onReject={() => setRejecting([item.id])}
              />
            ))}
          </ul>
        </div>
      )}

      <BulkBar count={selectedItems.length} total={items.length} onSelectAll={() => setSelected(items.map((i) => i.id))} onClear={() => setSelected([])}>
        <button type="button" className={bulkBtn.danger} disabled={!!busy.length || status === "Rejected"} onClick={() => setRejecting(selectedItems.map((i) => i.id))}>
          <Icon d={ICONS.x} />Reject
        </button>
        <button type="button" className={bulkBtn.primary} disabled={!!busy.length} onClick={() => setApproving(selectedItems.map((i) => i.id))}>
          {busy.length ? <Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" /> : <Icon d={ICONS.check} />}Approve · {money(selectedTotal)}
        </button>
      </BulkBar>

      {approving ? (
        <ConfirmDialog
          title={approving.length === 1 ? "Approve this client?" : `Approve ${approving.length} clients?`}
          body={<>Credits {money((queue?.items ?? []).filter((i) => approving.includes(i.id)).reduce((s, i) => s + rateFor(i), 0))} to the creators&apos; wallets. An approval can&apos;t be undone.</>}
          confirmLabel="Approve and credit"
          icon={ICONS.check}
          busy={!!busy.length}
          onCancel={() => setApproving(null)}
          onConfirm={() => void review(approving, "Approved").then((ok) => ok && setApproving(null))}
        >
          {(() => {
            const risky = (queue?.items ?? []).filter((i) => approving.includes(i.id) && i.risk !== "low");
            return risky.length ? (
              <p className="mt-3 flex items-start gap-2 rounded-[10px] bg-[#fff8e8] px-3 py-2 text-[12.5px] leading-5 text-[#6b4a05]">
                <Icon d={ICONS.alert} className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {risky.length === approving.length ? "Flagged by the automatic checks." : `${risky.length} of these are flagged by the automatic checks.`} Make sure each sign-up is real on the client&apos;s side.
              </p>
            ) : null;
          })()}
        </ConfirmDialog>
      ) : null}

      {rejecting ? (
        <RejectDialog
          count={rejecting.length}
          email={rejecting.length === 1 ? (queue?.items ?? []).find((i) => i.id === rejecting[0])?.clientEmail : undefined}
          suggested={suggestReason((queue?.items ?? []).filter((i) => rejecting.includes(i.id)))}
          busy={!!busy.length}
          onCancel={() => setRejecting(null)}
          onConfirm={(reason, note) => void review(rejecting, "Rejected", reason, note).then((ok) => ok && setRejecting(null))}
        />
      ) : null}
    </section>
  );
}

/** The reason the signals point to, for the reject dialog's first choice. */
function suggestReason(items: Item[]) {
  const ids = new Set(items.flatMap((i) => i.signals.map((s) => s.id)));
  if (ids.has("self") || ids.has("reelencer")) return "self_referral";
  if (ids.has("disposable")) return "fake";
  if (ids.has("pattern")) return "duplicate";
  return "not_found";
}

function TaskRow({ item, rate, expanded, selectable, checked, busy, onToggle, onExpand, onApprove, onReject }: {
  item: Item; rate: number; expanded: boolean; selectable: boolean; checked: boolean; busy: boolean;
  onToggle: () => void; onExpand: () => void; onApprove: () => void; onReject: () => void;
}) {
  const flags = item.signals.filter((s) => s.tone !== "pass");
  const shown = flags.slice(0, 2);
  const when = item.status === "Pending" ? item.submittedAt : item.reviewedAt ?? item.submittedAt;
  const reason = item.status === "Rejected" ? CLIENT_TASK_REJECT_REASONS.find((r) => r.id === item.reason)?.label ?? "Rejected" : null;
  return (
    <li className={`@container/row transition ${checked ? "bg-[#f5faf6]" : expanded ? "bg-[#fafbf9]" : "hover:bg-[#fafbf9]"}`}>
      <div className="flex items-start gap-3 px-3 py-3 @2xl:px-4">
        {selectable ? (
          <input type="checkbox" checked={checked} onChange={onToggle} aria-label={`Select ${item.clientEmail}`} className="mt-1 h-4 w-4 shrink-0 cursor-pointer rounded" />
        ) : null}
        <button type="button" onClick={onExpand} aria-expanded={expanded} className="flex min-w-0 flex-1 items-start gap-3 text-left focus-visible:outline-none">
          <span aria-hidden className={`mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-[10px] ${item.risk === "high" ? "bg-[#fdecea] text-[#b42318]" : item.risk === "medium" ? "bg-[#fff4dc] text-[#8a5a12]" : "bg-[#eef3ef] text-[#2b5d4a]"}`}>
            <Icon d={item.risk === "low" ? ICONS.mail : ICONS.alert} className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="min-w-0 truncate text-[13.5px] font-semibold text-[#1a201c]">{item.clientEmail}</span>
              {item.clientName ? <span className="truncate text-[12px] text-[#7a827c]">{item.clientName}</span> : null}
            </span>
            <span className="mt-0.5 block truncate text-[12px] text-[#616a64]">
              {item.workerName} <span className="text-[#9aa29c]">·</span> {item.gigTitle}
            </span>
            <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {item.status === "Pending" ? shown.map((s) => (
                <span key={s.id} title={s.detail} className={`inline-flex max-w-full items-center gap-1 rounded-[999px] px-2 py-0.5 text-[11px] font-semibold ${TONE[s.tone]}`}>
                  <Icon d={ICONS.alert} className="h-3 w-3 shrink-0" /><span className="truncate">{s.label}</span>
                </span>
              )) : null}
              {item.status === "Pending" && flags.length > shown.length ? <span className="text-[11px] font-medium text-[#7a827c]">+{flags.length - shown.length} more</span> : null}
              {item.status === "Pending" && !flags.length ? <span className={`inline-flex items-center gap-1 rounded-[999px] px-2 py-0.5 text-[11px] font-semibold ${TONE.pass}`}><Icon d={ICONS.check} className="h-3 w-3" />No red flags</span> : null}
              {item.status === "Approved" ? <span className={`inline-flex items-center gap-1 rounded-[999px] px-2 py-0.5 text-[11px] font-semibold ${TONE.pass}`}><Icon d={ICONS.check} className="h-3 w-3" />{money(item.rewardINR ?? rate)} credited</span> : null}
              {reason ? <span className={`inline-flex items-center gap-1 rounded-[999px] px-2 py-0.5 text-[11px] font-semibold ${TONE.fail}`}>{reason}</span> : null}
              <time dateTime={when} title={formatDateTime(when)} className="text-[11px] text-[#8a928c]">{item.status === "Pending" ? "Sent" : "Reviewed"} {formatRelative(when)}</time>
            </span>
          </span>
        </button>
        {item.status !== "Approved" ? (
          <div className="hidden shrink-0 items-center gap-1.5 @xl/row:flex">
            {item.status === "Pending" ? (
              <button type="button" className={`${btnDanger} h-8 px-2.5 text-[12.5px]`} disabled={busy} onClick={onReject}><Icon d={ICONS.x} className="h-3.5 w-3.5" />Reject</button>
            ) : null}
            <button type="button" className={`${btnPrimary} h-8 whitespace-nowrap px-3 text-[12.5px]`} disabled={busy} onClick={onApprove}>
              {busy ? <Spinner /> : <Icon d={ICONS.check} className="h-3.5 w-3.5" />}{item.status === "Rejected" ? "Approve anyway" : `Approve · ${money(rate)}`}
            </button>
          </div>
        ) : null}
        <Icon d={ICONS.chevronDown} className={`mt-2 h-4 w-4 shrink-0 text-[#9aa29c] transition-transform ${expanded ? "rotate-180" : ""}`} />
      </div>

      {expanded ? (
        <div className="space-y-3 border-t border-[#eef0ec] px-3 pb-4 pt-3 @2xl:px-4 @2xl:pl-[4.25rem]">
          <div className="grid gap-3 @2xl/row:grid-cols-2">
            <dl className="space-y-1.5 rounded-[12px] border border-[#e3e5e1] bg-[#fff] p-3 text-[12.5px]">
              <Fact label="Client email"><span className="flex min-w-0 items-center gap-1.5"><span className="truncate font-medium">{item.clientEmail}</span><CopyButton value={item.clientEmail} label="Copy" className="h-6 shrink-0 px-1.5 text-[11px]" /></span></Fact>
              {item.clientName ? <Fact label="Client name">{item.clientName}</Fact> : null}
              <Fact label="Proof">
                {item.proofUrl ? <a href={item.proofUrl} target="_blank" rel="noreferrer noopener" className="inline-flex min-w-0 items-center gap-1 font-medium text-[#2b5d4a] hover:underline"><span className="truncate">Open proof</span><Icon d={ICONS.open} className="h-3.5 w-3.5 shrink-0" /></a> : <span className="text-[#9aa29c]">None attached</span>}
              </Fact>
              {item.note ? <Fact label="Creator's note"><span className="whitespace-pre-line [overflow-wrap:anywhere]">{item.note}</span></Fact> : null}
              <Fact label="Creator"><span className="[overflow-wrap:anywhere]">{item.workerName} · {item.workerCode}{item.creatorEmail ? ` · ${item.creatorEmail}` : ""}</span></Fact>
              <Fact label="On this gig"><span>{item.creator.approved} approved · {item.creator.rejected} rejected · {item.creator.pending} waiting</span></Fact>
              {item.status === "Rejected" ? <Fact label="Creator read"><span className="[overflow-wrap:anywhere]">{clientTaskRejectionMessage(item.reason, item.reviewNote)}</span></Fact> : null}
            </dl>
            <div className="rounded-[12px] border border-[#e3e5e1] bg-[#fff] p-3">
              <p className="text-[11px] font-semibold uppercase tracking-[0.05em] text-[#7a827c]">Automatic checks</p>
              <ul className="mt-2 space-y-2">
                {item.signals.map((s) => (
                  <li key={s.id} className="flex items-start gap-2 text-[12.5px] leading-5">
                    <span className={`mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-[999px] ${TONE[s.tone]}`}><Icon d={s.tone === "pass" ? ICONS.check : ICONS.alert} className="h-2.5 w-2.5" /></span>
                    <span className="min-w-0"><span className="font-semibold text-[#1a201c]">{s.label}.</span> <span className="text-[#616a64] [overflow-wrap:anywhere]">{s.detail}</span></span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
          {item.status !== "Approved" ? (
            <div className="flex gap-2 @xl/row:hidden">
              {item.status === "Pending" ? <button type="button" className={`${btnDanger} flex-1`} disabled={busy} onClick={onReject}><Icon d={ICONS.x} />Reject</button> : null}
              <button type="button" className={`${btnPrimary} flex-1 whitespace-nowrap`} disabled={busy} onClick={onApprove}>
                {busy ? <Spinner /> : <Icon d={ICONS.check} />}{item.status === "Rejected" ? "Approve anyway" : `Approve · ${money(rate)}`}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-2">
      <dt className="text-[#7a827c]">{label}</dt>
      <dd className="min-w-0 text-[#1a201c]">{children}</dd>
    </div>
  );
}

function RejectDialog({ count, email, suggested, busy, onCancel, onConfirm }: {
  count: number; email?: string; suggested: string; busy: boolean; onCancel: () => void; onConfirm: (reason: string, note: string) => void;
}) {
  const [reason, setReason] = useState(suggested);
  const [note, setNote] = useState("");
  const needsNote = reason === "other" && note.trim().length < 5;
  const message = clientTaskRejectionMessage(reason, note);
  return (
    <ConfirmDialog
      wide
      title={count === 1 ? `Reject ${email ?? "this client"}?` : `Reject ${count} clients?`}
      body="Not paid. The creator gets one email with the reason and can't send these clients again."
      confirmLabel={count === 1 ? "Reject and email" : `Reject ${count} and email`}
      tone="danger"
      icon={ICONS.x}
      busy={busy}
      confirmDisabled={needsNote}
      footerHint={needsNote ? "Write a short note for “Other”." : undefined}
      onCancel={onCancel}
      onConfirm={() => onConfirm(reason, note)}
    >
      <div className="mt-4 space-y-4">
        <fieldset>
          <legend className="text-[12px] font-semibold text-[#3b443e]">Reason</legend>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {CLIENT_TASK_REJECT_REASONS.map((r) => {
              const active = reason === r.id;
              return (
                <button key={r.id} type="button" aria-pressed={active} onClick={() => setReason(r.id)}
                  className={`inline-flex items-center gap-1.5 rounded-[999px] border px-3 py-1.5 text-[12px] font-medium transition ${active ? "border-[#1f2b24] bg-[#1f2b24] text-[#fff]" : "border-[#e3e5e1] bg-[#fff] text-[#3b443e] hover:bg-[#f7f8f6]"}`}>
                  {active ? <Icon d={ICONS.check} className="h-3 w-3" /> : null}{r.label}
                  {r.id === suggested && r.id !== "other" ? <span className={`rounded-[999px] px-1.5 text-[10px] font-semibold uppercase ${active ? "bg-[#fff]/15" : "bg-[#ebf5ee] text-[#226b40]"}`}>Suggested</span> : null}
                </button>
              );
            })}
          </div>
        </fieldset>
        <label className="block">
          <span className="text-[12px] font-semibold text-[#3b443e]">Note to the creator {reason === "other" ? <span className="text-[#b42318]">(required)</span> : <span className="font-normal text-[#8a928c]">(optional)</span>}</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} rows={2} placeholder="What you checked, or what would count" className={`${fieldClass} mt-1.5 min-h-[60px] border-[#d9ddd8] py-2`} />
        </label>
        <div className="rounded-[12px] border border-[#e3e5e1] bg-[#fafbf9] p-3">
          <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-[#7a827c]"><Icon d={ICONS.mail} className="h-3.5 w-3.5" />The creator reads</p>
          <p className="mt-1 text-[12.5px] leading-5 text-[#3b443e] [overflow-wrap:anywhere]">{message || <span className="italic text-[#9aa29c]">Write a note to say why.</span>}</p>
        </div>
      </div>
    </ConfirmDialog>
  );
}
