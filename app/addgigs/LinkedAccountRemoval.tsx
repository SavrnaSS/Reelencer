"use client";

import { useEffect, useId, useRef, useState } from "react";
import { apiFetch as fetch } from "@/lib/api/client";
import { ICONS, Icon, Spinner, btnDanger, btnGhost, fieldClass, formatDateTime } from "./adminUi";

// Permanently removing a linked account: an impact preview, a reason, an optional re-link block, and a second click
// on the remove button to confirm. The database refuses while a claim is pending and always keeps payout history and wallet credits.

type Reason = "off_brief" | "duplicate" | "fraud" | "creator_request" | "wrong_account" | "other";
const REASONS: Array<{ id: Reason; label: string; hint: string }> = [
  { id: "off_brief", label: "Not posting gig content", hint: "No gig reels after linking, or unrelated reels instead." },
  { id: "duplicate", label: "Duplicate", hint: "The same account is linked twice." },
  { id: "fraud", label: "Fake or fraud", hint: "Bought views, someone else's account, or misuse." },
  { id: "wrong_account", label: "Wrong account", hint: "Linked by mistake to the wrong creator or gig." },
  { id: "creator_request", label: "Creator asked", hint: "The creator wants it removed." },
  { id: "other", label: "Other", hint: "Explain in the note." },
];

type Preview = {
  accountId: string; handle: string; platform: string; status: string; workerCode: string; gigId: string; linkedAt: string;
  reels: number; measurements: number; checkIns: number; claims: number; pendingClaims: number;
  claimsCreditedINR: number; reelCreditsINR: number; otherAccounts: number; previouslyRemoved: number;
  approvedReels: number; rejectedReels: number; waitingReels: number; lastReelAt: string | null;
};
export type RemovalResult = { removalId: string; accountId: string; handle: string; reels: number; measurements: number; checkIns: number; claims: number; creditedINR: number; blockRelink: boolean };
type Removed = {
  id: string; handle: string; platform: string; workerCode: string; gigId: string | null; reason: Reason; note: string; blockRelink: boolean;
  reels: number; claims: number; creditedINR: number; removedAt: string; unblockedAt: string | null;
};

const money = (n: number) => `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const count = (n: number) => Number(n).toLocaleString("en-IN");

async function post<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch("/api/admin/social-accounts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const payload = await res.json().catch(() => null);
  if (!res.ok) throw new Error(payload?.error || "That didn't work. Try again.");
  return payload as T;
}

/** Shared modal frame: focus moves in on open, Escape closes, the page behind doesn't scroll. */
function Modal({ title, labelledBy, onClose, children, wide = false }: { title: React.ReactNode; labelledBy: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = overflow; previous?.focus?.(); };
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-[#101611]/45 backdrop-blur-[2px] sm:items-center sm:p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={labelledBy} className={`flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-[18px] bg-white shadow-[0_30px_80px_-20px_rgba(16,22,17,0.45)] outline-none sm:rounded-[16px] ${wide ? "sm:max-w-3xl" : "sm:max-w-xl"}`}>
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-[#eef0ec] px-5 py-4">
          <h2 id={labelledBy} className="text-[16px] font-semibold text-[#1a201c]">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Close" className="-mr-1 grid h-8 w-8 place-items-center rounded-lg text-[#616a64] hover:bg-[#f1f3f0]"><Icon d={ICONS.x} /></button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
      </div>
    </div>
  );
}

export function RemoveAccountDialog({ accountId, handle, onClose, onRemoved }: {
  accountId: string; handle: string; onClose: () => void; onRemoved: (result: RemovalResult) => void;
}) {
  const titleId = useId();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The usual case: linked, then no gig reels (or unrelated ones).
  const [reason, setReason] = useState<Reason | null>("off_brief");
  const [note, setNote] = useState("");
  const [blockRelink, setBlockRelink] = useState(true);
  // First click arms the button, a second click within a few seconds removes. Still sends the previewed handle so the
  // database refuses if the account changed since the preview loaded.
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    post<{ preview: Preview }>({ action: "removal_preview", accountId })
      .then(({ preview: next }) => { if (alive) setPreview(next); })
      .catch((cause: Error) => { if (alive) setLoadError(cause.message); });
    return () => { alive = false; };
  }, [accountId]);

  const credited = preview ? preview.claimsCreditedINR + preview.reelCreditsINR : 0;
  const noteRequired = reason === "other" || reason === "fraud";
  const blocked = !!preview && preview.pendingClaims > 0;
  const ready = !!preview && !blocked && !!reason && (!noteRequired || note.trim().length >= 5) && !busy;

  useEffect(() => {
    if (!armed) return;
    const timer = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(timer);
  }, [armed]);

  async function remove() {
    if (!ready || !reason || !preview) return;
    if (!armed) { setArmed(true); return; }
    setArmed(false);
    setBusy(true);
    setError(null);
    try {
      const { removed } = await post<{ removed: RemovalResult }>({ action: "remove_account", accountId, confirmHandle: preview.handle, reason, note: note.trim(), blockRelink });
      onRemoved(removed);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The account couldn't be removed.");
      setBusy(false);
    }
  }

  return (
    <Modal labelledBy={titleId} onClose={busy ? () => undefined : onClose} title={<span>Permanently remove <span className="text-[#b42318]">@{handle}</span></span>}>
      {!preview && !loadError ? (
        <div className="flex items-center gap-2 px-5 py-10 text-[13px] text-[#616a64]"><Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" />Checking what this affects…</div>
      ) : loadError ? (
        <div className="px-5 py-6"><p role="alert" className="rounded-lg bg-[#fdf0ef] px-3 py-2 text-[13px] text-[#b42318]">{loadError}</p></div>
      ) : preview ? (
        <div className="space-y-5 px-5 py-5">
          <p className="text-[13px] leading-5 text-[#3b443e]">
            {preview.platform} · creator <span className="font-semibold">{preview.workerCode}</span> · gig {preview.gigId} · linked {formatDateTime(preview.linkedAt)}.
            This can&apos;t be undone.
          </p>

          <ReelEvidence preview={preview} />

          {blocked ? (
            <div role="alert" className="flex gap-2.5 rounded-[12px] border border-[#ecd8a8] bg-[#fff8e8] px-3.5 py-3 text-[13px] text-[#6b4a05]">
              <Icon d={ICONS.alert} className="mt-0.5 h-4 w-4 shrink-0" />
              <span><span className="font-semibold">{preview.pendingClaims} earnings claim{preview.pendingClaims === 1 ? " is" : "s are"} waiting for review.</span> Approve or reject {preview.pendingClaims === 1 ? "it" : "them"} in Payouts first, so the creator gets a clear decision. Then remove the account.</span>
            </div>
          ) : null}

          <div className="grid gap-3 sm:grid-cols-2">
            <section className="rounded-[12px] border border-[#f0d3cf] bg-[#fdf6f5] p-3.5">
              <h3 className="flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-[0.08em] text-[#b42318]"><Icon d={ICONS.trash} className="h-3.5 w-3.5" />Deleted</h3>
              <ul className="mt-2 space-y-1 text-[13px] text-[#3b443e]">
                <li><span className="font-semibold tabular-nums">{count(preview.reels)}</span> reel{preview.reels === 1 ? "" : "s"} and their results</li>
                <li><span className="font-semibold tabular-nums">{count(preview.measurements)}</span> view reading{preview.measurements === 1 ? "" : "s"}</li>
                <li><span className="font-semibold tabular-nums">{count(preview.checkIns)}</span> insight check-in{preview.checkIns === 1 ? "" : "s"}</li>
                <li>Auto-sync, recovery requests, and the account in the creator&apos;s dashboard</li>
              </ul>
            </section>
            <section className="rounded-[12px] border border-[#d5e6d3] bg-[#f3f9f2] p-3.5">
              <h3 className="flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-[0.08em] text-[#226b40]"><Icon d={ICONS.shield} className="h-3.5 w-3.5" />Kept</h3>
              <ul className="mt-2 space-y-1 text-[13px] text-[#3b443e]">
                <li><span className="font-semibold tabular-nums">{money(credited)}</span> already credited to the creator&apos;s wallet</li>
                <li><span className="font-semibold tabular-nums">{count(preview.claims)}</span> earnings claim{preview.claims === 1 ? "" : "s"}, as history (shown as “@{preview.handle} (removed)”)</li>
                <li>Payouts, the gig application and its login details</li>
                <li>An audit record of this removal</li>
              </ul>
            </section>
          </div>

          {preview.otherAccounts || preview.previouslyRemoved ? (
            <p className="text-[12.5px] text-[#616a64]">
              {preview.otherAccounts ? `This creator has ${preview.otherAccounts} other linked account${preview.otherAccounts === 1 ? "" : "s"}; they aren't affected. ` : ""}
              {preview.previouslyRemoved ? `This handle has been removed ${preview.previouslyRemoved} time${preview.previouslyRemoved === 1 ? "" : "s"} before.` : ""}
            </p>
          ) : null}

          <fieldset disabled={blocked || busy} className="space-y-4 disabled:opacity-60">
            <div>
              <legend className="text-[13px] font-semibold text-[#1a201c]">Why is it being removed?</legend>
              <div role="radiogroup" className="mt-2 grid gap-1.5 sm:grid-cols-2">
                {REASONS.map((r) => (
                  <button key={r.id} type="button" role="radio" aria-checked={reason === r.id} onClick={() => { setReason(r.id); if (r.id === "wrong_account") setBlockRelink(false); else if (r.id === "fraud" || r.id === "duplicate" || r.id === "off_brief") setBlockRelink(true); }}
                    className={`rounded-[10px] border px-3 py-2 text-left transition ${reason === r.id ? "border-[#1f2b24] bg-[#f4f6f3] shadow-[inset_0_0_0_1px_#1f2b24]" : "border-[#e1e4df] hover:border-[#c9cec7]"}`}>
                    <span className="block text-[13px] font-semibold text-[#1a201c]">{r.label}</span>
                    <span className="block text-[11.5px] leading-4 text-[#7a827c]">{r.hint}</span>
                  </button>
                ))}
              </div>
            </div>
            <label className="block">
              <span className="text-[13px] font-semibold text-[#1a201c]">Note {noteRequired ? "(required)" : "(optional)"}</span>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} rows={2} className={`${fieldClass} mt-1.5 min-h-[64px] py-2`} placeholder={reason === "fraud" ? "What did you find? e.g. views bought on 12 Nov, flagged by the authenticity review" : reason === "off_brief" ? "Optional, e.g. posted travel vlogs instead of the reaction video" : "Internal; kept with the removal record"} />
            </label>
            <label className="flex items-start gap-2.5 rounded-[12px] border border-[#e1e4df] px-3.5 py-3">
              <input type="checkbox" checked={blockRelink} onChange={(e) => setBlockRelink(e.target.checked)} className="mt-0.5 h-4 w-4 accent-[#1f2b24]" />
              <span className="text-[13px] text-[#3b443e]">
                <span className="font-semibold text-[#1a201c]">Block @{preview.handle} on {preview.platform} from being linked again</span>
                <span className="block text-[12px] leading-4 text-[#7a827c]">
                  {credited > 0 || preview.claims > 0
                    ? "Recommended: this account has been paid, and if it's linked again its reels start from zero views and could be paid twice."
                    : "You can unblock it later from Removed accounts."}
                </span>
              </span>
            </label>
          </fieldset>

          {error ? <p role="alert" className="rounded-lg bg-[#fdf0ef] px-3 py-2 text-[13px] text-[#b42318]">{error}</p> : null}
        </div>
      ) : null}
      <footer className="sticky bottom-0 flex flex-col-reverse gap-2 border-t border-[#eef0ec] bg-white px-5 py-3 sm:flex-row sm:items-center sm:justify-end">
        {armed ? <span aria-live="polite" className="text-center text-[12.5px] font-medium text-[#b42318] sm:mr-auto sm:text-left">Click again to remove @{preview?.handle ?? handle}. This can&apos;t be undone.</span> : null}
        <button type="button" className={btnGhost} onClick={armed ? () => setArmed(false) : onClose} disabled={busy}>{armed ? "Not yet" : "Cancel"}</button>
        <button type="button" className={`${btnDanger} disabled:cursor-not-allowed disabled:opacity-50 ${armed || busy ? "!border-[#b42318] !bg-[#b42318] !text-white hover:!bg-[#9b1c13]" : ""}`} disabled={!ready} onClick={() => void remove()}>
          {busy ? <Spinner className="border-white/30 border-t-white" /> : <Icon d={ICONS.trash} />}
          {busy ? "Removing…" : armed ? "Yes, remove" : "Remove permanently"}
        </button>
      </footer>
    </Modal>
  );
}

/** What the account actually posted since linking: the evidence behind "not posting gig content". */
function ReelEvidence({ preview }: { preview: Preview }) {
  const [now] = useState(() => Date.now());
  const days = preview.linkedAt ? Math.max(0, Math.floor((now - new Date(preview.linkedAt).getTime()) / 86_400_000)) : null;
  const quiet = preview.lastReelAt ? Math.max(0, Math.floor((now - new Date(preview.lastReelAt).getTime()) / 86_400_000)) : null;
  const signal = preview.reels === 0
    ? `No reels submitted${days !== null ? ` in ${days} day${days === 1 ? "" : "s"} since linking` : ""}.`
    : preview.approvedReels === 0
      ? `None of its ${preview.reels} reel${preview.reels === 1 ? " was" : "s were"} approved as gig content.`
      : preview.rejectedReels > preview.approvedReels
        ? `Most reels were rejected (${preview.rejectedReels} of ${preview.reels}).`
        : null;
  const stats = [
    { label: "Approved", value: preview.approvedReels, tone: "text-[#226b40]" },
    { label: "Rejected", value: preview.rejectedReels, tone: preview.rejectedReels ? "text-[#b42318]" : "text-[#1a201c]" },
    { label: "Waiting", value: preview.waitingReels, tone: preview.waitingReels ? "text-[#9a5b00]" : "text-[#1a201c]" },
    { label: "Last reel", value: quiet === null ? "Never" : quiet === 0 ? "Today" : `${quiet}d ago`, tone: "text-[#1a201c]" },
  ];
  return (
    <section aria-label="Reels since linking" className="rounded-[12px] border border-[#e1e4df] p-3.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[12px] font-bold uppercase tracking-[0.08em] text-[#616a64]">Reels since linking</h3>
        {days !== null ? <span className="text-[11.5px] text-[#8a928c]">linked {days} day{days === 1 ? "" : "s"} ago</span> : null}
      </div>
      <dl className="mt-2 grid grid-cols-4 gap-2 text-center">
        {stats.map((s) => (
          <div key={s.label} className="rounded-[10px] bg-[#f6f7f5] px-1 py-2">
            <dd className={`text-[16px] font-semibold tabular-nums ${s.tone}`}>{s.value}</dd>
            <dt className="text-[11px] text-[#7a827c]">{s.label}</dt>
          </div>
        ))}
      </dl>
      {signal ? <p className="mt-2 text-[12.5px] font-medium text-[#6b4a05]">{signal}</p> : null}
    </section>
  );
}

const REASON_LABEL: Record<Reason, string> = Object.fromEntries(REASONS.map((r) => [r.id, r.label])) as Record<Reason, string>;

/** Removal history: who was removed, why, what was kept, and unblocking a handle so it can be linked again. */
export function RemovedAccountsDialog({ onClose }: { onClose: () => void }) {
  const titleId = useId();
  const [list, setList] = useState<Removed[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    post<{ removed: Removed[] }>({ action: "removed_accounts" })
      .then(({ removed }) => { if (alive) setList(removed); })
      .catch((cause: Error) => { if (alive) setError(cause.message); });
    return () => { alive = false; };
  }, []);

  async function unblock(id: string) {
    setBusy(id);
    setError(null);
    try {
      await post({ action: "unblock_removed", removalId: id });
      setList((current) => (current ?? []).map((r) => (r.id === id ? { ...r, blockRelink: false, unblockedAt: new Date().toISOString() } : r)));
      setConfirming(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't unblock it.");
    } finally {
      setBusy(null);
    }
  }

  const q = query.trim().toLowerCase();
  const shown = (list ?? []).filter((r) => !q || `${r.handle} ${r.workerCode} ${r.gigId ?? ""} ${r.platform}`.toLowerCase().includes(q));

  return (
    <Modal labelledBy={titleId} onClose={onClose} wide title="Removed accounts">
      <div className="space-y-3 px-5 py-4">
        <p className="text-[13px] text-[#616a64]">Accounts the team removed permanently. Blocked handles can&apos;t be linked again until you unblock them.</p>
        {list && list.length > 5 ? (
          <label className="relative block">
            <span className="sr-only">Search removed accounts</span>
            <Icon d={ICONS.search} className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8a928c]" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search handle, creator, gig" className={`${fieldClass} h-9 pl-8`} />
          </label>
        ) : null}
        {error ? <p role="alert" className="rounded-lg bg-[#fdf0ef] px-3 py-2 text-[13px] text-[#b42318]">{error}</p> : null}
        {!list && !error ? <div className="flex items-center gap-2 py-6 text-[13px] text-[#616a64]"><Spinner className="border-[#1a201c]/20 border-t-[#1a201c]" />Loading…</div> : null}
        {list && !shown.length ? <p className="rounded-[12px] border border-dashed border-[#e1e4df] px-4 py-8 text-center text-[13px] text-[#7a827c]">{q ? "Nothing matches." : "No accounts have been removed."}</p> : null}
        <ul className="divide-y divide-[#eef0ec] overflow-hidden rounded-[12px] border border-[#eef0ec]">
          {shown.map((r) => (
            <li key={r.id} className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-[13.5px] font-semibold text-[#1a201c]">@{r.handle}</span>
                  <span className="rounded-full bg-[#f1f3f0] px-2 py-0.5 text-[11px] font-semibold text-[#4b544e]">{REASON_LABEL[r.reason] ?? r.reason}</span>
                  {r.blockRelink ? <span className="rounded-full bg-[#fdf0ef] px-2 py-0.5 text-[11px] font-semibold text-[#b42318]">Blocked</span> : <span className="rounded-full bg-[#eef6ec] px-2 py-0.5 text-[11px] font-semibold text-[#226b40]">Can be linked again</span>}
                </div>
                <div className="mt-0.5 text-[12px] text-[#7a827c]">
                  {r.platform} · creator {r.workerCode}{r.gigId ? ` · ${r.gigId}` : ""} · removed {formatDateTime(r.removedAt)} · {count(r.reels)} reels · {money(r.creditedINR)} kept
                </div>
                {r.note ? <div className="mt-0.5 text-[12px] text-[#3b443e]">“{r.note}”</div> : null}
              </div>
              {r.blockRelink ? (
                confirming === r.id ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <button type="button" className={btnGhost} onClick={() => setConfirming(null)} disabled={busy === r.id}>Cancel</button>
                    <button type="button" className={btnDanger} onClick={() => void unblock(r.id)} disabled={busy === r.id}>{busy === r.id ? "Unblocking…" : "Confirm unblock"}</button>
                  </div>
                ) : (
                  <button type="button" className={`${btnGhost} shrink-0`} onClick={() => setConfirming(r.id)}>Unblock</button>
                )
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
