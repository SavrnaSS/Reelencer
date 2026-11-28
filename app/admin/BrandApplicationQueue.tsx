"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api/client";
import AdminSectionLoading from "@/app/_components/AdminSectionLoading";
import { Button, Card, EmptyState, FilterTabs, StatusBadge, formatRelative } from "@/app/dashboard/dashboardUi";
import { PAY_MODELS, forecastCampaign, type CampaignInput } from "@/lib/brandCampaigns";
import type { ApplicationScope, ApplicationStatusView } from "@/lib/api/brandApplications";
import { formatCount, formatInr, inputClass, textareaClass } from "@/app/brand/brandUi";

type QueueApplication = ApplicationStatusView & {
  website: string; category: string; logoUrl: string; phone: string; monthlyBudget: string; goals: string;
  campaign: Record<string, unknown> | null; brandId: string | null; campaignId: string | null;
};

/** The stored campaign columns, read back as the builder's input for display and a forecast. */
function campaignInput(c: Record<string, unknown>): CampaignInput {
  const num = (v: unknown) => Number(v ?? 0) || 0;
  return {
    title: String(c.title ?? ""), product: String(c.product ?? ""), productUrl: String(c.product_url ?? ""),
    objective: (c.objective ?? "awareness") as CampaignInput["objective"], platforms: (c.platforms ?? ["Instagram"]) as CampaignInput["platforms"],
    payModel: (c.pay_model ?? "cpm") as CampaignInput["payModel"], cpmINR: num(c.cpm_inr), perPostINR: num(c.per_post_inr),
    maxPayoutPerPostINR: c.max_payout_per_post_inr == null ? null : num(c.max_payout_per_post_inr), minViews: num(c.min_views),
    budgetINR: num(c.budget_inr), targetCreators: num(c.target_creators) || 10, minFollowers: num(c.min_followers),
    niches: (c.niches ?? []) as string[], languages: (c.languages ?? []) as string[], regions: String(c.regions ?? ""), brief: String(c.brief ?? ""),
    hooks: (c.hooks ?? []) as string[], dos: (c.dos ?? []) as string[], donts: (c.donts ?? []) as string[], hashtags: String(c.hashtags ?? ""),
    referenceUrls: (c.reference_urls ?? []) as string[], reviewMode: (c.review_mode ?? "draft_review") as CampaignInput["reviewMode"],
    startsOn: (c.starts_on as string | null) ?? null, endsOn: (c.ends_on as string | null) ?? null,
    reelsPerCreator: num(c.reels_per_creator) || 7, cadence: (c.cadence ?? "week") as CampaignInput["cadence"],
    establishedOnly: c.established_only === true, askForPitch: c.ask_for_pitch === true, accountInstructions: String(c.account_instructions ?? ""),
    requirements: (c.requirements ?? []) as string[], samples: [],
  };
}

type Scope = ApplicationScope;
type QueueData = { pending: number; counts?: { pending: number; approved: number; rejected: number }; applications: QueueApplication[] };

/**
 * Brand Studio applications: waiting ones to review, plus the approved and rejected history. Approving creates the
 * brand's account, profile and first campaign, and emails a sign-in link.
 */
export default function BrandApplicationQueue({ onPendingChange }: { onPendingChange?: (count: number) => void }) {
  const [scope, setScope] = useState<Scope>("pending");
  const [data, setData] = useState<QueueData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState<{ text: string; scope?: Scope } | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const response = await apiFetch(`/api/admin/brand-applications?scope=${scope}`);
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? "Couldn't load brand applications.");
      setData(body);
      onPendingChange?.(body.pending ?? 0);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't load brand applications.");
    }
  }, [onPendingChange, scope]);

  useEffect(() => { void load(); }, [load]);

  const changeScope = (next: Scope) => { setData(null); setScope(next); };
  const counts = data?.counts;
  const q = query.trim().toLowerCase();
  const shown = (data?.applications ?? []).filter((a) => !q || `${a.companyName} ${a.contactName} ${a.email} ${a.website} ${a.category}`.toLowerCase().includes(q));
  const empty = {
    pending: { title: "No applications waiting", description: "New brand applications from /brand appear here." },
    approved: { title: "No approved brands yet", description: "Brands you approve appear here, with their account and sign-in link." },
    rejected: { title: "No rejected applications", description: "Applications you reject appear here with your note." },
    all: { title: "No applications yet", description: "New brand applications from /brand appear here." },
  }[scope];

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <p className="text-[13px] text-[#616a64]">Brands apply without an account. Approving one creates their account and emails a secure sign-in link.</p>
        <div className="-mx-1 overflow-x-auto px-1 [scrollbar-width:none]">
          <FilterTabs
            label="Application status"
            value={scope}
            onChange={changeScope}
            tabs={[
              { id: "pending", label: "Waiting", count: counts?.pending ?? data?.pending },
              { id: "approved", label: "Approved", count: counts?.approved },
              { id: "rejected", label: "Rejected", count: counts?.rejected },
              { id: "all", label: "All" },
            ]}
          />
        </div>
      </div>

      {notice ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#cfe5c9] bg-[#eef7eb] px-4 py-3 text-[13px] text-[#1f5131]">
          <span>{notice.text}</span>
          <div className="flex items-center gap-2">
            {notice.scope && notice.scope !== scope ? <Button size="sm" onClick={() => { changeScope(notice.scope!); setNotice(null); }}>View</Button> : null}
            <button type="button" onClick={() => setNotice(null)} aria-label="Dismiss" className="grid h-7 w-7 place-items-center rounded-md text-[16px] hover:bg-white/60">×</button>
          </div>
        </div>
      ) : null}

      {(data?.applications.length ?? 0) > 3 || q ? (
        <label className="relative block max-w-sm">
          <span className="sr-only">Search applications</span>
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#8a958e]" aria-hidden><circle cx="9" cy="9" r="5.5" /><path d="m13.5 13.5 3.5 3.5" strokeLinecap="round" /></svg>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search brand, contact or email" className={`${inputClass} pl-9`} />
        </label>
      ) : null}

      {error ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-[#f3d19e] bg-[#fff8ec] px-4 py-3 text-[13px] text-[#825317]">
          <span>{error}</span><Button size="sm" onClick={() => void load()}>Retry</Button>
        </div>
      ) : null}
      {!data && !error ? <AdminSectionLoading label="Loading brand applications" /> : null}
      {data && !shown.length ? (
        <Card><EmptyState title={q ? "No matches" : empty.title} description={q ? "Try another name or email." : empty.description} /></Card>
      ) : null}
      {shown.map((a) => (
        <ApplicationCard
          key={a.id}
          application={a}
          onDone={(result) => {
            if (result === "approved") setNotice({ text: `${a.companyName} approved. Their account is ready and a sign-in link was sent to ${a.email}.`, scope: "approved" });
            if (result === "rejected") setNotice({ text: `${a.companyName} rejected. They'll see your note on their status page.`, scope: "rejected" });
            void load();
          }}
        />
      ))}
    </div>
  );
}

function ApplicationCard({ application: a, onDone }: { application: QueueApplication; onDone: (result: "approved" | "rejected") => void }) {
  const [note, setNote] = useState("");
  const [publish, setPublish] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const campaign = a.campaign ? campaignInput(a.campaign) : null;
  const forecast = campaign ? forecastCampaign(campaign) : null;

  async function act(action: "approve" | "reject" | "resend") {
    if (action === "reject" && !note.trim()) { setMessage({ tone: "error", text: "Add a short note for the brand." }); return; }
    setBusy(action);
    setMessage(null);
    try {
      const response = await apiFetch("/api/admin/brand-applications", { method: "POST", body: JSON.stringify({ id: a.id, action, note: note.trim(), publishCampaign: publish }) });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? "That didn't work.");
      if (action === "resend") { setMessage({ tone: "ok", text: `Sent a fresh sign-in link to ${a.email}.` }); return; }
      if (action === "approve" && (!body.emailed || body.publishError)) {
        setMessage({ tone: "error", text: [body.publishError, body.emailed ? null : "Account created, but the email didn't send. Use “Resend sign-in link”."].filter(Boolean).join(" ") });
      }
      onDone(action === "approve" ? "approved" : "rejected");
    } catch (cause) {
      setMessage({ tone: "error", text: cause instanceof Error ? cause.message : "That didn't work." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card as="article" className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold text-[#616a64]">{[a.category, a.website].filter(Boolean).join(" · ") || "No website given"}</div>
          <h2 className="text-[17px] font-semibold text-[#1a201c]">{a.companyName}</h2>
          <div className="mt-1 text-[12.5px] text-[#7a827c]">{a.contactName} · {a.email}{a.phone ? ` · ${a.phone}` : ""} · applied {formatRelative(a.submittedAt)}</div>
        </div>
        <StatusBadge status={a.status === "pending" ? "Waiting" : a.status === "approved" ? "Approved" : "Rejected"} tone={a.status === "pending" ? "attention" : a.status === "approved" ? "success" : "critical"} />
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-3 rounded-xl bg-[#fafbf9] p-3 text-[12.5px] sm:grid-cols-4">
        <div><dt className="text-[#7a827c]">Monthly budget</dt><dd className="font-semibold">{a.monthlyBudget || "Not given"}</dd></div>
        <div><dt className="text-[#7a827c]">First campaign</dt><dd className="font-semibold">{campaign ? campaign.title : "None"}</dd></div>
        {campaign ? (
          <>
            <div><dt className="text-[#7a827c]">Pricing</dt><dd className="font-semibold">{PAY_MODELS.find((m) => m.id === campaign.payModel)?.label} · {campaign.payModel === "per_post" ? `${formatInr(campaign.perPostINR)}/reel` : `${formatInr(campaign.cpmINR)} CPM`}</dd></div>
            <div><dt className="text-[#7a827c]">Budget</dt><dd className="font-semibold">{formatInr(campaign.budgetINR)} · ~{formatCount(forecast?.views ?? 0)} views</dd></div>
          </>
        ) : null}
      </dl>
      {a.goals ? <p className="mt-3 text-[13px] leading-6 text-[#2a322d]"><span className="font-semibold">Goals:</span> {a.goals}</p> : null}
      {campaign?.brief ? <p className="mt-2 whitespace-pre-line text-[13px] leading-6 text-[#2a322d]"><span className="font-semibold">Brief ({campaign.platforms[0]}):</span> {campaign.brief}</p> : null}

      {a.status === "pending" ? (
        <div className="mt-4 space-y-3 border-t border-[#eef0ed] pt-4">
          <textarea className={textareaClass} rows={2} placeholder="Note (shown to the brand; required to reject)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} aria-label="Note to the brand" />
          {campaign ? (
            <div className="flex flex-wrap items-center gap-4 text-[12.5px] text-[#4b544e]">
              <label className="flex items-center gap-2 font-semibold">
                <input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} className="h-4 w-4 accent-[#2f9e3f]" />
                Also approve “{campaign.title}”
              </label>
              <span className="text-[#7a827c]">The brand pays from Brand Studio, then it goes live.</span>
            </div>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={!!busy} onClick={() => void act("approve")}>{busy === "approve" ? "Creating account…" : "Approve and create account"}</Button>
            <Button variant="critical" disabled={!!busy} onClick={() => void act("reject")}>{busy === "reject" ? "Rejecting…" : "Reject"}</Button>
          </div>
        </div>
      ) : (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#eef0ed] pt-4 text-[12.5px] text-[#616a64]">
          <span>{a.status === "approved" ? `Approved ${formatRelative(a.reviewedAt)} · account created${a.campaignId ? " · first campaign added" : ""}${a.reviewNote ? ` · Note: ${a.reviewNote}` : ""}` : `Rejected ${formatRelative(a.reviewedAt)}${a.reviewNote ? `: ${a.reviewNote}` : ""}`}</span>
          {a.status === "approved" ? <Button size="sm" disabled={!!busy} onClick={() => void act("resend")}>{busy === "resend" ? "Sending…" : "Resend sign-in link"}</Button> : null}
        </div>
      )}
      {message ? <p className={`mt-3 rounded-lg px-3 py-2 text-[12.5px] font-medium ${message.tone === "ok" ? "bg-[#e3f1df] text-[#1f5131]" : "bg-[#fdf2f1] text-[#b42318]"}`} role="status">{message.text}</p> : null}
    </Card>
  );
}
