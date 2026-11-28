"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api/client";
import AdminSectionLoading from "@/app/_components/AdminSectionLoading";
import { Button, Card, EmptyState, FilterTabs, StatusBadge, formatRelative } from "@/app/dashboard/dashboardUi";
import { PAY_MODELS, forecastCampaign, type CampaignInput } from "@/lib/brandCampaigns";
import type { ApplicationScope, ApplicationStatusView, BrandActivity } from "@/lib/api/brandApplications";
import { formatCount, formatInr, inputClass, textareaClass } from "@/app/brand/brandUi";

type QueueApplication = ApplicationStatusView & {
  website: string; category: string; logoUrl: string; phone: string; monthlyBudget: string; goals: string;
  campaign: Record<string, unknown> | null; brandId: string | null; campaignId: string | null; brand: BrandActivity | null;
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
export default function BrandApplicationQueue({ revision = 0, counts: liveCounts, onChanged, onViewCampaigns }: {
  revision?: number; counts?: { pending: number; approved: number; rejected: number }; onChanged?: () => void; onViewCampaigns?: (brand: { id: string; name: string }) => void;
}) {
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
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't load brand applications.");
    }
  }, [scope]);

  useEffect(() => { void load(); }, [load, revision]);

  const changeScope = (next: Scope) => { setData(null); setScope(next); };
  // The live counts lead; the list's own counts fill in until they arrive.
  const counts = liveCounts ?? data?.counts;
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
      {shown.map((a) => a.status === "approved" && a.brand ? (
        <ApprovedBrandCard key={a.id} application={a} brand={a.brand} onChanged={() => { void load(); onChanged?.(); }} onViewCampaigns={onViewCampaigns} />
      ) : (
        <ApplicationCard
          key={a.id}
          application={a}
          onDone={(result) => {
            if (result === "approved") setNotice({ text: `${a.companyName} approved. Their account is ready and a sign-in link was sent to ${a.email}.`, scope: "approved" });
            if (result === "rejected") setNotice({ text: `${a.companyName} rejected. They'll see your note on their status page.`, scope: "rejected" });
            void load();
            onChanged?.();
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

/* ------------------------------------------------------------------ */
/* Approved brands: what they've done since approval                  */
/* ------------------------------------------------------------------ */

const CAMPAIGN_STATE_LABELS: Array<[string, string]> = [
  ["live", "Live"], ["in_review", "In review"], ["awaiting_payment", "Awaiting payment"], ["changes_requested", "Changes requested"],
  ["draft", "Draft"], ["paused", "Paused"], ["completed", "Completed"], ["rejected", "Rejected"],
];

/** The single most useful next step for the team, from the brand's progress. */
function nextStep(a: QueueApplication, b: BrandActivity): { tone: "warn" | "info" | "ok" | "critical"; text: string; action?: "resend" | "campaigns" } {
  if (b.status === "suspended") return { tone: "critical", text: "Access suspended. The brand can't sign in to Brand Studio or launch campaigns." };
  if (!b.lastSignInAt) return { tone: "warn", text: `Hasn't signed in since approval ${formatRelative(a.reviewedAt)}. The sign-in link may have expired or gone to spam.`, action: "resend" };
  if ((b.campaigns.in_review ?? 0) > 0) return { tone: "warn", text: `${b.campaigns.in_review} campaign${b.campaigns.in_review === 1 ? "" : "s"} waiting for your review.`, action: "campaigns" };
  if ((b.campaigns.awaiting_payment ?? 0) > 0) return { tone: "info", text: "An approved campaign is waiting for the brand's payment before it goes live.", action: "campaigns" };
  if ((b.campaigns.live ?? 0) > 0) return { tone: "ok", text: `${b.campaigns.live} campaign${b.campaigns.live === 1 ? "" : "s"} live with ${formatInr(b.liveBudgetINR)} in budget.`, action: "campaigns" };
  if (!b.campaigns.total) return { tone: "info", text: "Signed in, but hasn't started a campaign yet. A quick follow-up email often helps." };
  return { tone: "info", text: "Campaigns in progress.", action: "campaigns" };
}

const TONE_CLASSES = {
  warn: "border-[#f3d19e] bg-[#fff8ec] text-[#825317]",
  info: "border-[#d9e3f0] bg-[#f4f8fd] text-[#2b4a6f]",
  ok: "border-[#cfe5c9] bg-[#eef7eb] text-[#1f5131]",
  critical: "border-[#f3c9c4] bg-[#fdf2f1] text-[#b42318]",
};

function ApprovedBrandCard({ application: a, brand: b, onChanged, onViewCampaigns }: {
  application: QueueApplication; brand: BrandActivity; onChanged: () => void; onViewCampaigns?: (brand: { id: string; name: string }) => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmSuspend, setConfirmSuspend] = useState(false);
  const [suspendNote, setSuspendNote] = useState("");
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [details, setDetails] = useState(false);
  const step = nextStep(a, b);
  const suspended = b.status === "suspended";
  const websiteHref = a.website ? (/^https?:\/\//i.test(a.website) ? a.website : `https://${a.website}`) : "";

  async function act(action: "resend" | "suspend" | "reactivate") {
    setBusy(action);
    setMessage(null);
    try {
      const response = await apiFetch("/api/admin/brand-applications", { method: "POST", body: JSON.stringify({ id: a.id, action, note: action === "suspend" ? suspendNote.trim() : "" }) });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? "That didn't work.");
      if (action === "resend") setMessage({ tone: "ok", text: `Sent a fresh sign-in link to ${a.email}.` });
      else { setConfirmSuspend(false); setSuspendNote(""); onChanged(); }
    } catch (cause) {
      setMessage({ tone: "error", text: cause instanceof Error ? cause.message : "That didn't work." });
    } finally {
      setBusy(null);
    }
  }

  async function copyEmail() {
    try { await navigator.clipboard.writeText(a.email); setMessage({ tone: "ok", text: "Email copied." }); } catch { setMessage({ tone: "error", text: "Couldn't copy. Select the address instead." }); }
  }

  const journey: Array<{ label: string; at: string | null }> = [
    { label: "Applied", at: a.submittedAt },
    { label: "Approved", at: a.reviewedAt },
    { label: "Signed in", at: b.lastSignInAt },
    { label: "First campaign", at: b.firstCampaignAt },
    { label: "Paid", at: b.firstPaidAt },
    { label: "Live", at: b.firstLaunchAt },
  ];
  const reached = journey.filter((s) => s.at).length;
  const states = CAMPAIGN_STATE_LABELS.filter(([key]) => (b.campaigns[key] ?? 0) > 0);

  return (
    <Card as="article" className={`overflow-hidden p-0 ${suspended ? "opacity-[0.92]" : ""}`}>
      <div className="p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            {a.logoUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={a.logoUrl} alt="" className="h-11 w-11 shrink-0 rounded-xl border border-[#e3e7e1] object-cover" />
            ) : (
              <span aria-hidden className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-[#e5efe2] text-[15px] font-semibold uppercase text-[#14381f]">{a.companyName.slice(0, 2)}</span>
            )}
            <div className="min-w-0">
              <h2 className="truncate text-[17px] font-semibold text-[#1a201c]">{a.companyName}</h2>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12.5px] text-[#616a64]">
                {a.category ? <span>{a.category}</span> : null}
                {websiteHref ? <a href={websiteHref} target="_blank" rel="noreferrer noopener" className="font-medium text-[#2b5d4a] underline-offset-2 hover:underline">{a.website.replace(/^https?:\/\//i, "")}</a> : null}
              </div>
              <div className="mt-0.5 truncate text-[12.5px] text-[#7a827c]">{a.contactName} · {a.email}{a.phone ? ` · ${a.phone}` : ""}</div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <StatusBadge status={suspended ? "Suspended" : "Active"} tone={suspended ? "critical" : "success"} />
          </div>
        </div>

        <div className={`mt-4 flex flex-col gap-2 rounded-xl border px-3.5 py-2.5 text-[13px] sm:flex-row sm:items-center sm:justify-between ${TONE_CLASSES[step.tone]}`} role="status">
          <span className="font-medium">{step.text}</span>
          {step.action === "resend" ? (
            <Button size="sm" variant="primary" disabled={!!busy} onClick={() => void act("resend")}>{busy === "resend" ? "Sending…" : "Resend sign-in link"}</Button>
          ) : step.action === "campaigns" && onViewCampaigns && a.brandId ? (
            <Button size="sm" onClick={() => onViewCampaigns({ id: a.brandId!, name: a.companyName })}>{(b.campaigns.in_review ?? 0) > 0 ? "Review campaigns" : "View campaigns"}</Button>
          ) : null}
        </div>

        <dl className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-[#eceee9] bg-[#eceee9] text-[12.5px] sm:grid-cols-4">
          {[
            { label: "Last sign-in", value: b.lastSignInAt ? formatRelative(b.lastSignInAt) : "Never", hint: b.lastSignInAt ? "" : "since approval" },
            { label: "Campaigns", value: String(b.campaigns.total), hint: b.campaigns.total ? `${b.campaigns.live ?? 0} live` : "none yet" },
            { label: "Paid", value: formatInr(b.paidINR), hint: b.firstPaidAt ? `first ${formatRelative(b.firstPaidAt)}` : "no payments yet" },
            { label: "Live budget", value: formatInr(b.liveBudgetINR), hint: a.monthlyBudget ? `said ${a.monthlyBudget}/month` : "" },
          ].map((stat) => (
            <div key={stat.label} className="bg-white px-3 py-2.5">
              <dt className="text-[#7a827c]">{stat.label}</dt>
              <dd className="mt-0.5 text-[16px] font-semibold tabular-nums text-[#1a201c]">{stat.value}</dd>
              {stat.hint ? <dd className="text-[11.5px] text-[#8a928c]">{stat.hint}</dd> : null}
            </div>
          ))}
        </dl>

        <ol className="mt-4 grid grid-cols-3 gap-y-3 sm:grid-cols-6" aria-label={`Onboarding: ${reached} of ${journey.length} steps`}>
          {journey.map((s, index) => {
            const done = !!s.at;
            const current = !done && index === reached;
            return (
              <li key={s.label} className="relative pr-2">
                <div className="flex items-center gap-1.5">
                  <span aria-hidden className={`grid h-5 w-5 shrink-0 place-items-center rounded-full text-[10px] font-bold ${done ? "bg-[#2f7d3a] text-white" : current ? "border-2 border-[#2f7d3a] bg-white text-[#2f7d3a]" : "border border-[#d5dbd3] bg-white text-[#9aa29c]"}`}>
                    {done ? "✓" : index + 1}
                  </span>
                  {index < journey.length - 1 ? <span aria-hidden className={`hidden h-px flex-1 sm:block ${done && journey[index + 1].at ? "bg-[#2f7d3a]" : "bg-[#e1e5df]"}`} /> : null}
                </div>
                <div className={`mt-1 text-[12px] font-semibold ${done ? "text-[#1a201c]" : "text-[#8a928c]"}`}>{s.label}</div>
                <div className="text-[11px] text-[#8a928c]">{s.at ? formatRelative(s.at) : current ? "Next" : "—"}</div>
              </li>
            );
          })}
        </ol>

        {states.length ? (
          <div className="mt-4 flex flex-wrap items-center gap-1.5 text-[12px]">
            {states.map(([key, label]) => (
              <span key={key} className="inline-flex items-center gap-1 rounded-full bg-[#f2f4f1] px-2.5 py-1 font-medium text-[#3c4a42]">{label}<span className="font-semibold tabular-nums text-[#1a201c]">{b.campaigns[key]}</span></span>
            ))}
            {b.latestCampaign ? <span className="text-[#7a827c]">Latest: “{b.latestCampaign.title}”, updated {formatRelative(b.latestCampaign.updatedAt)}</span> : null}
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-3 border-t border-[#eef0ed] bg-[#fafbf9] px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-5">
        <div className="flex flex-wrap items-center gap-2">
          {onViewCampaigns && a.brandId && b.campaigns.total ? <Button size="sm" onClick={() => onViewCampaigns({ id: a.brandId!, name: a.companyName })}>Campaigns ({b.campaigns.total})</Button> : null}
          {step.action !== "resend" ? <Button size="sm" disabled={!!busy || suspended} onClick={() => void act("resend")}>{busy === "resend" ? "Sending…" : "Resend sign-in link"}</Button> : null}
          <a href={`mailto:${a.email}`} className="inline-flex h-8 items-center rounded-lg border border-[#dde2db] bg-white px-3 text-[12.5px] font-semibold text-[#1a201c] hover:bg-[#f6f7f4]">Email</a>
          <button type="button" onClick={() => void copyEmail()} className="inline-flex h-8 items-center rounded-lg border border-[#dde2db] bg-white px-3 text-[12.5px] font-semibold text-[#1a201c] hover:bg-[#f6f7f4]">Copy email</button>
          <button type="button" onClick={() => setDetails((v) => !v)} aria-expanded={details} className="inline-flex h-8 items-center rounded-lg px-2.5 text-[12.5px] font-semibold text-[#2b5d4a] hover:bg-white">{details ? "Hide application" : "Application"}</button>
        </div>
        {suspended ? (
          <Button size="sm" variant="primary" disabled={!!busy} onClick={() => void act("reactivate")}>{busy === "reactivate" ? "Restoring…" : "Restore access"}</Button>
        ) : confirmSuspend ? null : (
          <button type="button" onClick={() => setConfirmSuspend(true)} className="self-start text-[12.5px] font-semibold text-[#b42318] underline-offset-4 hover:underline sm:self-auto">Suspend access</button>
        )}
      </div>

      {confirmSuspend && !suspended ? (
        <div className="space-y-2 border-t border-[#f3c9c4] bg-[#fdf6f5] px-4 py-3 sm:px-5">
          <p className="text-[12.5px] text-[#8a2a1f]">The brand won&apos;t be able to use Brand Studio until you restore access. Live gigs keep running; pause them from Campaigns if needed.</p>
          <textarea className={textareaClass} rows={2} maxLength={500} value={suspendNote} onChange={(e) => setSuspendNote(e.target.value)} placeholder="Reason (internal, kept in the audit log)" aria-label="Reason for suspending" />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="critical" disabled={!!busy} onClick={() => void act("suspend")}>{busy === "suspend" ? "Suspending…" : "Suspend access"}</Button>
            <Button size="sm" variant="plain" onClick={() => setConfirmSuspend(false)}>Cancel</Button>
          </div>
        </div>
      ) : null}

      {details ? (
        <dl className="grid gap-3 border-t border-[#eef0ed] px-4 py-3 text-[12.5px] sm:grid-cols-3 sm:px-5">
          <div><dt className="text-[#7a827c]">Applied</dt><dd className="font-semibold">{new Date(a.submittedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}</dd></div>
          <div><dt className="text-[#7a827c]">Approved</dt><dd className="font-semibold">{a.reviewedAt ? new Date(a.reviewedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "—"}</dd></div>
          <div><dt className="text-[#7a827c]">Monthly budget</dt><dd className="font-semibold">{a.monthlyBudget || "Not given"}</dd></div>
          {a.goals ? <div className="sm:col-span-3"><dt className="text-[#7a827c]">Goals</dt><dd className="font-semibold">{a.goals}</dd></div> : null}
          {a.reviewNote ? <div className="sm:col-span-3"><dt className="text-[#7a827c]">Approval note</dt><dd className="font-semibold">{a.reviewNote}</dd></div> : null}
        </dl>
      ) : null}

      {message ? <p className={`mx-4 mb-4 rounded-lg px-3 py-2 text-[12.5px] font-medium sm:mx-5 ${message.tone === "ok" ? "bg-[#e3f1df] text-[#1f5131]" : "bg-[#fdf2f1] text-[#b42318]"}`} role="status">{message.text}</p> : null}
    </Card>
  );
}
