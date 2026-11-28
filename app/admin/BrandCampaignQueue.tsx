"use client";

import { useCallback, useEffect, useState } from "react";
import { useAdminLive, type AdminLiveKind } from "@/lib/useAdminLive";
import { apiFetch } from "@/lib/api/client";
import AdminSectionLoading from "@/app/_components/AdminSectionLoading";
import BrandApplicationQueue from "./BrandApplicationQueue";
import { Button, Card, EmptyState, FilterTabs, formatRelative } from "@/app/dashboard/dashboardUi";
import type { BrandView, CampaignView } from "@/lib/api/brandCampaigns";
import type { Forecast } from "@/lib/brandCampaigns";
import { PAY_MODELS, workloadLabel } from "@/lib/brandCampaigns";
import { CampaignStatusBadge, formatCount, formatInr, textareaClass } from "@/app/brand/brandUi";

type QueueCampaign = Omit<CampaignView, "summary"> & {
  payment: { status: string; provider: string; createdAt: string } | null;
  brand: BrandView | null;
  forecast: Forecast;
  gigPreview: { title: string; company: string; payout: string; payout_type: string; requirements: string[] } | null;
};

/** The team's launch review for campaigns brands built in Brand Studio. Approval publishes the creator gig. */
/** Brand Studio for the team: applications from new brands, and campaigns waiting to go live. */
type StudioCounts = { applications: { pending: number; approved: number; rejected: number }; campaigns: { review: number; awaitingPayment: number; live: number } };
const BRAND_KINDS: AdminLiveKind[] = ["brand_applications", "brand_campaigns", "campaign_payments", "brand_accounts"];

export default function BrandStudioQueues() {
  const [tab, setTab] = useState<"applications" | "campaigns">("applications");
  const [counts, setCounts] = useState<StudioCounts | null>(null);
  const [brandFilter, setBrandFilter] = useState<{ id: string; name: string } | null>(null);
  // Bumped when the live admin channel reports a brand change: the open list re-reads quietly, keeping its place.
  const [revision, setRevision] = useState(0);

  // Counts are a convenience; the lists show their own errors.
  const loadCounts = useCallback(() => apiFetch("/api/admin/brand-studio")
    .then((response) => (response.ok ? response.json() : null))
    .then((body: StudioCounts | null) => { if (body) setCounts(body); })
    .catch(() => undefined), []);
  useEffect(() => { void loadCounts(); }, [loadCounts]);

  // Realtime when connected; otherwise the shared coordinator polls (and refreshes on returning to the tab).
  useAdminLive(true, (kinds) => {
    if (kinds && !BRAND_KINDS.some((kind) => kinds.has(kind))) return;
    void loadCounts();
    setRevision((n) => n + 1);
  }, { refreshOnConnect: false });
  const changed = () => { void loadCounts(); };
  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-[20px] font-semibold tracking-[-0.01em] text-[#1a201c]">Brand Studio</h1>
          <p className="text-[13px] text-[#616a64]">Approve new brands, then the campaigns they launch.</p>
        </div>
        <FilterTabs label="Brand Studio queue" value={tab} onChange={(next) => { setTab(next); if (next === "applications") setBrandFilter(null); }} tabs={[{ id: "applications", label: "Applications", count: counts?.applications.pending }, { id: "campaigns", label: "Campaigns", count: counts?.campaigns.review }]} />
      </div>
      {tab === "applications"
        ? <BrandApplicationQueue revision={revision} counts={counts?.applications} onChanged={changed} onViewCampaigns={(brand) => { setBrandFilter(brand); setTab("campaigns"); }} />
        : <BrandCampaignQueue revision={revision} reviewCount={counts?.campaigns.review} onChanged={changed} brand={brandFilter} onClearBrand={() => setBrandFilter(null)} />}
    </div>
  );
}

function BrandCampaignQueue({ brand, onClearBrand, revision, reviewCount, onChanged }: {
  brand: { id: string; name: string } | null; onClearBrand: () => void; revision: number; reviewCount?: number; onChanged: () => void;
}) {
  // Coming from an approved brand shows all of that brand's campaigns, not just the review queue.
  const [scope, setScope] = useState<"review" | "all">(brand ? "all" : "review");
  const [data, setData] = useState<{ pending: number; campaigns: QueueCampaign[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const response = await apiFetch(`/api/admin/brand-campaigns?scope=${scope}`);
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? "Couldn't load brand campaigns.");
      setData(body);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't load brand campaigns.");
    }
  }, [scope]);

  useEffect(() => { void load(); }, [load, revision]);
  const visible = (data?.campaigns ?? []).filter((c) => !brand || c.brand?.id === brand.id);

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <p className="text-[13px] text-[#616a64]">Approving a campaign publishes it as a Content Posting gig at the creator rate.</p>
        <FilterTabs label="Campaign scope" value={scope} onChange={setScope} tabs={[{ id: "review", label: "Waiting for review", count: reviewCount ?? data?.pending }, { id: "all", label: "All submitted" }]} />
      </div>
      {error ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-[#f3d19e] bg-[#fff8ec] px-4 py-3 text-[13px] text-[#825317]">
          <span>{error}</span><Button size="sm" onClick={() => void load()}>Retry</Button>
        </div>
      ) : null}
      {!data && !error ? <AdminSectionLoading label="Loading brand campaigns" /> : null}
      {brand ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-[#e3e7e1] bg-white px-4 py-2.5 text-[13px] text-[#3c4a42]">
          <span>Showing campaigns from <span className="font-semibold text-[#1a201c]">{brand.name}</span></span>
          <Button size="sm" variant="plain" onClick={onClearBrand}>Show all brands</Button>
        </div>
      ) : null}
      {data && !visible.length ? (
        <Card><EmptyState title={brand ? `No ${scope === "review" ? "campaigns waiting" : "submitted campaigns"} from ${brand.name}` : scope === "review" ? "No campaigns waiting" : "No brand campaigns yet"} description={brand ? "Drafts the brand hasn't submitted stay private to them." : "New submissions from Brand Studio appear here."} /></Card>
      ) : null}
      {visible.map((c) => <ReviewCard key={c.id} campaign={c} onDone={() => { void load(); onChanged(); }} />)}
    </div>
  );
}

/** Team override for brands paying by invoice or bank transfer: publish without an online payment, after confirming. */
function OfflinePublish({ busy, confirm, setConfirm, onPublish, amount }: { busy: string | null; confirm: boolean; setConfirm: (v: boolean) => void; onPublish: () => void; amount: number }) {
  return confirm ? (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#f3d19e] bg-[#fff8ec] px-3 py-2 text-[12.5px] text-[#825317]">
      Only if {formatInr(amount)} has been received offline (invoice or bank transfer).
      <Button size="sm" variant="primary" disabled={!!busy} onClick={onPublish}>{busy === "publish_offline" ? "Publishing…" : "Confirm and publish"}</Button>
      <Button size="sm" variant="plain" onClick={() => setConfirm(false)}>Cancel</Button>
    </div>
  ) : (
    <button type="button" onClick={() => setConfirm(true)} className="text-[12.5px] font-semibold text-[#2b5d4a] underline-offset-4 hover:underline">Paid offline? Publish without online payment</button>
  );
}

function ReviewCard({ campaign: c, onDone }: { campaign: QueueCampaign; onDone: () => void }) {
  const [note, setNote] = useState("");
  const [confirmOffline, setConfirmOffline] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showGig, setShowGig] = useState(false);
  const i = c.input;

  async function decide(decision: "approve" | "publish_offline" | "request_changes" | "reject") {
    if ((decision === "request_changes" || decision === "reject") && !note.trim()) { setError("Add a note so the brand knows what to change."); return; }
    setBusy(decision);
    setError(null);
    try {
      const response = await apiFetch("/api/admin/brand-campaigns", { method: "POST", body: JSON.stringify({ id: c.id, decision, note: note.trim() }) });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? "That didn't work.");
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card as="article" className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[12.5px] font-semibold text-[#616a64]">{c.brand?.companyName ?? "Unknown brand"}{c.brand?.website ? ` · ${c.brand.website}` : ""}</div>
          <h2 className="text-[17px] font-semibold text-[#1a201c]">{i.title}</h2>
          <div className="mt-1 text-[12.5px] text-[#7a827c]">Content Posting · {i.platforms[0]} · submitted {formatRelative(c.submittedAt)}</div>
        </div>
        <CampaignStatusBadge status={c.status} />
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-3 rounded-xl bg-[#fafbf9] p-3 text-[12.5px] sm:grid-cols-4">
        <div><dt className="text-[#7a827c]">Pay model</dt><dd className="font-semibold">{PAY_MODELS.find((m) => m.id === i.payModel)?.label}</dd></div>
        <div><dt className="text-[#7a827c]">Brand price</dt><dd className="font-semibold">{i.payModel !== "per_post" ? `${formatInr(i.cpmINR)} CPM` : ""}{i.payModel === "hybrid" ? " + " : ""}{i.payModel !== "cpm" ? `${formatInr(i.perPostINR)}/reel` : ""}</dd></div>
        <div><dt className="text-[#7a827c]">Creator sees</dt><dd className="font-semibold">{c.gigPreview ? `${c.gigPreview.payout} ${c.gigPreview.payout_type.toLowerCase()}` : "—"}</dd></div>
        <div><dt className="text-[#7a827c]">Budget</dt><dd className="font-semibold">{formatInr(i.budgetINR)} · ~{formatCount(c.forecast.views)} views</dd></div>
        <div><dt className="text-[#7a827c]">Posting</dt><dd className="font-semibold">{workloadLabel(i)}{i.establishedOnly ? " · established" : ""}{i.askForPitch ? " · pitch" : ""}</dd></div>
        <div><dt className="text-[#7a827c]">Creators</dt><dd className="font-semibold">{i.targetCreators}</dd></div>
        <div><dt className="text-[#7a827c]">Requirements</dt><dd className="font-semibold">{i.requirements.length + i.dos.length || "None"}</dd></div>
        <div><dt className="text-[#7a827c]">Sample videos</dt><dd className="font-semibold">{i.samples.length || "None"}</dd></div>
      </dl>
      {i.brief ? <p className="mt-3 whitespace-pre-line text-[13px] leading-6 text-[#2a322d]">{i.brief}</p> : <p className="mt-3 text-[13px] text-[#b42318]">No brief written.</p>}
      {c.gigPreview ? (
        <div className="mt-3">
          <button type="button" className="text-[12.5px] font-semibold text-[#2b5d4a] hover:underline" onClick={() => setShowGig((v) => !v)} aria-expanded={showGig}>
            {showGig ? "Hide" : "Show"} the gig creators will see
          </button>
          {showGig ? (
            <ul className="mt-2 space-y-1 rounded-lg border border-[#e3e5e1] p-3 font-mono text-[11.5px] leading-5 text-[#4b544e]">
              {c.gigPreview.requirements.map((line, index) => <li key={index} className="whitespace-pre-wrap break-words">{line}</li>)}
            </ul>
          ) : null}
        </div>
      ) : null}
      {c.status === "in_review" ? (
        <div className="mt-4 space-y-3 border-t border-[#eef0ed] pt-4">
          <textarea className={textareaClass} rows={2} placeholder="Note to the brand (required to request changes or reject)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} aria-label="Note to the brand" />
          <p className="text-[12px] text-[#616a64]">Approving sends the brand to payment ({formatInr(i.budgetINR)} via Payoneer). The gig is published automatically once the payment is confirmed.</p>
          {error ? <p className="text-[12.5px] font-medium text-[#b42318]" role="alert">{error}</p> : null}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={!!busy} onClick={() => void decide("approve")}>{busy === "approve" ? "Approving…" : "Approve: brand pays to go live"}</Button>
            <Button disabled={!!busy} onClick={() => void decide("request_changes")}>{busy === "request_changes" ? "Sending…" : "Request changes"}</Button>
            <Button variant="critical" disabled={!!busy} onClick={() => void decide("reject")}>{busy === "reject" ? "Rejecting…" : "Reject"}</Button>
          </div>
          <OfflinePublish busy={busy} confirm={confirmOffline} setConfirm={setConfirmOffline} onPublish={() => void decide("publish_offline")} amount={i.budgetINR} />
        </div>
      ) : c.status === "awaiting_payment" ? (
        <div className="mt-4 space-y-3 border-t border-[#eef0ed] pt-4">
          <p className="text-[12.5px] text-[#4b544e]">
            <strong>Waiting for payment</strong> of {formatInr(i.budgetINR)}.{" "}
            {c.payment ? `Latest checkout: ${c.payment.status} (${c.payment.provider}) ${formatRelative(c.payment.createdAt)}.` : "The brand hasn't started checkout yet."}
          </p>
          {error ? <p className="text-[12.5px] font-medium text-[#b42318]" role="alert">{error}</p> : null}
          <OfflinePublish busy={busy} confirm={confirmOffline} setConfirm={setConfirmOffline} onPublish={() => void decide("publish_offline")} amount={i.budgetINR} />
        </div>
      ) : c.reviewNote ? <p className="mt-3 text-[12.5px] text-[#616a64]"><strong>Review note:</strong> {c.reviewNote}</p> : null}
      {c.status === "live" && i.payModel === "hybrid" ? (
        <p className="mt-3 rounded-lg border border-[#f3d19e] bg-[#fff8ec] px-3 py-2 text-[12.5px] text-[#825317]">
          <strong>Base + views:</strong> assign creators you accept on this gig to the plan “{`${c.brand?.companyName ?? ""} · ${i.title}`.slice(0, 80)}” in Payout plans, so they earn the base.
        </p>
      ) : null}
    </Card>
  );
}
