"use client";

import { useEffect, useMemo, useState } from "react";
import { apiFetch } from "@/lib/api/client";
import { Button, Card, CardHeader, EmptyState, FilterTabs, MetricTile, StatusBadge, formatRelative } from "@/app/dashboard/dashboardUi";
import type { BrandView, CampaignView } from "@/lib/api/brandCampaigns";
import GigPreview from "./GigPreview";
import PaymentPanel from "./PaymentPanel";
import { EDITABLE_STATUSES, type PostResult, creatorPayLine, workloadLabel } from "@/lib/brandCampaigns";
import { BrandSearch, BudgetMeter, CampaignStatusBadge, PlatformDot, formatCount, formatInr, formatInrCompact, formatPercent, studio } from "./brandUi";
import { downloadCsv, useToast } from "./toast";
import { cx } from "@/app/dashboard/dashboardUi";
import { CreatorLeaderboard, TopReels, TrendCard } from "./BrandOverview";
import { pricingLabel } from "./CampaignList";
import { demoCampaignPosts } from "./brandDemo";

type Action = "submit" | "pause" | "resume" | "end" | "duplicate" | "delete";
type ReelFilter = "all" | "approved" | "submitted" | "rejected";

const REEL_STATUS: Record<string, string> = { approved: "Live", submitted: "In review", rejected: "Rejected" };

export default function CampaignDetail({ campaign, brand, preview, paymentReturn = null, onBack, onEdit, onChanged, onDeleted, onOpenCampaign }: {
  campaign: CampaignView; brand: BrandView; preview: boolean; paymentReturn?: string | null; onBack: () => void; onEdit: () => void;
  onChanged: (campaign: CampaignView | null) => void; onDeleted: () => void; onOpenCampaign: (id: string) => void;
}) {
  const [posts, setPosts] = useState<PostResult[] | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState<Action | null>(null);
  const notify = useToast();
  const [error, setError] = useState<string | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [filter, setFilter] = useState<ReelFilter>("all");
  const s = campaign.summary;
  const i = campaign.input;

  useEffect(() => {
    let alive = true;
    if (!campaign.gigId) { setPosts([]); return; }
    if (preview) { setPosts(demoCampaignPosts(campaign)); return; }
    void apiFetch(`/api/brand/campaigns/${campaign.id}`).then(async (response) => {
      const body = await response.json().catch(() => null);
      if (alive) setPosts(response.ok ? (body?.campaign?.posts ?? []) : []);
    }).catch(() => { if (alive) setPosts([]); });
    return () => { alive = false; };
  }, [campaign, preview]);

  async function act(action: Action) {
    setBusy(action);
    setError(null);
    try {
      const done = {
        submit: "Submitted for review. We'll email you when it's live.",
        pause: "Campaign paused. Creators can't join until you resume.",
        resume: "Campaign resumed and open to creators.",
        end: "Campaign ended.",
        duplicate: "Copied as a new draft.",
        delete: "Draft deleted.",
      }[action];
      if (preview) {
        const status = { submit: "in_review", pause: "paused", resume: "live", end: "completed" } as const;
        notify(done);
        if (action === "delete") { onDeleted(); return; }
        if (action === "duplicate") { onChanged({ ...campaign, id: `demo-${Date.now()}`, status: "draft", gigId: null, summary: null, input: { ...i, title: `${i.title} (copy)` } }); return; }
        onChanged({ ...campaign, status: status[action] });
        return;
      }
      const response = await apiFetch("/api/brand/campaigns", { method: "PATCH", body: JSON.stringify({ id: campaign.id, action }) });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? "That didn't work. Try again.");
      notify(done);
      if (action === "delete") onDeleted();
      else if (action === "duplicate") { onChanged(body.campaign); onOpenCampaign(body.campaign.id); }
      else onChanged(null);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "That didn't work. Try again.";
      setError(message);
      notify(message, { tone: "error" });
    } finally {
      setBusy(null);
      setConfirmEnd(false);
    }
  }

  const [reelQuery, setReelQuery] = useState("");
  const [sortKey, setSortKey] = useState<"postedAt" | "views" | "engagementRate" | "cost">("postedAt");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const shownPosts = useMemo(() => {
    const q = reelQuery.trim().toLowerCase().replace(/^@/, "");
    const list = (posts ?? []).filter((p) => (filter === "all" || p.status === filter) && (!q || `${p.handle} ${p.caption}`.toLowerCase().includes(q)));
    const dir = sortDir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortKey === "postedAt") return dir * String(a.postedAt ?? "").localeCompare(String(b.postedAt ?? ""));
      return dir * ((a[sortKey] as number) - (b[sortKey] as number));
    });
  }, [filter, posts, reelQuery, sortDir, sortKey]);
  const sortBy = (key: typeof sortKey) => {
    if (key === sortKey) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else { setSortKey(key); setSortDir("desc"); }
  };
  const exportReels = () => {
    const rows = shownPosts.map((p) => [p.caption || "", p.handle, p.platform, REEL_STATUS[p.status] ?? p.status, p.postedAt ? p.postedAt.slice(0, 10) : "", p.views, p.engagements, Number((p.engagementRate * 100).toFixed(2)), p.cost, p.url]);
    const slug = i.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "campaign";
    downloadCsv(`${slug}-reels-${new Date().toISOString().slice(0, 10)}.csv`, ["Caption", "Creator", "Platform", "Status", "Posted", "Views", "Interactions", "Engagement %", "Cost (INR)", "Link"], rows);
    notify(`Exported ${rows.length} reel${rows.length === 1 ? "" : "s"} to CSV.`);
  };
  const header = (key: typeof sortKey, label: string, align: "left" | "right" = "right", extra = "") => (
    <th className={cx("px-3 py-2 font-semibold", align === "right" && "text-right", extra)} aria-sort={sortKey === key ? (sortDir === "asc" ? "ascending" : "descending") : "none"}>
      <button type="button" onClick={() => sortBy(key)} className={cx("inline-flex items-center gap-1 uppercase tracking-[0.04em] hover:text-[#0f2d24]", align === "right" && "flex-row-reverse")}>
        {label}
        <span aria-hidden className={cx("text-[10px]", sortKey === key ? "text-[#2f7d3a]" : "text-transparent")}>{sortDir === "asc" ? "▲" : "▼"}</span>
      </button>
    </th>
  );
  const editable = EDITABLE_STATUSES.has(campaign.status);

  return (
    <div className="space-y-5 sm:space-y-6">
      <GigPreview open={previewing} onClose={() => setPreviewing(false)} input={i} brand={brand} feeRate={campaign.platformFeeRate || undefined} />

      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <button type="button" onClick={onBack} className="text-[12.5px] font-semibold text-[#2b5d4a] hover:underline">← Campaigns</button>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.02em] text-[#111814] sm:text-[26px]">{i.title}</h1>
            <CampaignStatusBadge status={campaign.status} />
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[#616a64]">
            <span>Content Posting</span>
            <span>{pricingLabel(campaign)}</span>
            <span className="flex items-center gap-1">{i.platforms.map((p) => <PlatformDot key={p} platform={p} />)}{i.platforms.join(", ")}</span>
            {campaign.launchedAt ? <span>Launched {formatRelative(campaign.launchedAt)}</span> : null}
          </p>
        </div>
        <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0 lg:justify-end">
          {editable && <Button onClick={onEdit}>Edit</Button>}
          {editable && <Button variant="primary" disabled={!!busy} onClick={() => void act("submit")}>{busy === "submit" ? "Submitting…" : "Submit for launch"}</Button>}
          {campaign.status === "live" && <Button disabled={!!busy} onClick={() => void act("pause")}>{busy === "pause" ? "Pausing…" : "Pause"}</Button>}
          {campaign.status === "paused" && <Button variant="primary" disabled={!!busy} onClick={() => void act("resume")}>{busy === "resume" ? "Resuming…" : "Resume"}</Button>}
          {(campaign.status === "live" || campaign.status === "paused") && (
            confirmEnd ? (
              <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-[#f1c9c4] bg-[#fdf2f1] py-1 pl-3 pr-1 text-[12.5px] text-[#8e1f1a]">
                End for good?
                <Button size="sm" variant="critical" disabled={!!busy} onClick={() => void act("end")}>End campaign</Button>
                <Button size="sm" variant="plain" onClick={() => setConfirmEnd(false)}>Keep</Button>
              </span>
            ) : <Button variant="critical" onClick={() => setConfirmEnd(true)}>End</Button>
          )}
          <Button onClick={() => setPreviewing(true)}>
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden><path d="M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5Z" /><circle cx="10" cy="10" r="2.2" /></svg>
            <span className="hidden sm:inline">Preview as creator</span><span className="sm:hidden">Preview</span>
          </Button>
          <Button disabled={!!busy} onClick={() => void act("duplicate")}>{busy === "duplicate" ? "Copying…" : "Duplicate"}</Button>
          {(editable || campaign.status === "rejected") && <Button variant="critical" disabled={!!busy} onClick={() => void act("delete")}>Delete</Button>}
        </div>
      </div>

      {error ? <p className="rounded-lg bg-[#fdf2f1] px-3 py-2 text-[13px] font-medium text-[#b42318]" role="alert">{error}</p> : null}
      {campaign.status === "awaiting_payment" ? (
        <PaymentPanel
          campaign={campaign}
          brand={brand}
          preview={preview}
          returning={paymentReturn}
          onPaid={() => onChanged(preview ? { ...campaign, status: "live", fundingStatus: "funded" } : null)}
          onChanged={() => onChanged(null)}
        />
      ) : null}

      {campaign.status === "in_review" && (
        <Banner tone="info" title="Our team is reviewing this campaign">We check brand safety, disclosure and pricing, usually within one working day. You&apos;ll see it go live here.</Banner>
      )}
      {campaign.status === "changes_requested" && (
        <Banner tone="critical" title="Changes requested">{campaign.reviewNote || "Update the campaign and resubmit."}</Banner>
      )}
      {campaign.status === "rejected" && <Banner tone="critical" title="Not approved">{campaign.reviewNote || "This campaign couldn't be approved."} Duplicate it to start again.</Banner>}
      {campaign.status === "completed" && s?.budgetExhausted && <Banner tone="info" title="Budget fully spent">This campaign completed automatically when its budget ran out. Duplicate it to run it again.</Banner>}

      {s ? (
        <>
          <div className={cx(studio.glass, "rounded-[14px] p-4 sm:p-5")}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <div className="text-[12.5px] font-medium text-[#5f6b64]">Budget spent</div>
                <div className="mt-1 text-[26px] font-semibold leading-none tracking-[-0.02em] text-[#111814] tabular-nums sm:text-[30px]">{formatInr(Math.round(s.spend))} <span className="text-[14px] font-medium tracking-normal text-[#6b7770]">of {formatInr(s.budget)}</span></div>
              </div>
              <div className="text-[12.5px] text-[#6b7770] sm:text-right">
                <div className="text-[14px] font-semibold text-[#111814]">{formatInr(Math.round(s.remaining))} left</div>
                {s.daysOfBudgetLeft !== null && !s.budgetExhausted ? <div>~{s.daysOfBudgetLeft} day{s.daysOfBudgetLeft === 1 ? "" : "s"} at the current pace</div> : null}
              </div>
            </div>
            <BudgetMeter used={s.budgetUsed} className="mt-4" />
          </div>
          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-5 [&>*:last-child]:col-span-2 lg:[&>*:last-child]:col-span-1">
            <MetricTile label="Verified views" value={formatCount(s.views)} />
            <MetricTile label="Effective CPM" value={s.effectiveCpm ? formatInr(s.effectiveCpm) : "—"} />
            <MetricTile label="Engagement" value={s.views ? formatPercent(s.engagementRate) : "—"} caption={`${formatCount(s.engagements)} interactions`} />
            <MetricTile label="Reels" value={String(s.posts.live)} caption={s.posts.pending ? `${s.posts.pending} in review` : "All reviewed"} />
            <MetricTile label="Creators" value={`${s.creators.posting}/${s.creators.target}`} caption={`${s.creators.applied} applied · ${s.creators.accepted} accepted`} />
          </div>
          <FunnelCard summary={s} />
          <TrendCard trend={s.trend} title="Daily performance" />
          <div className="grid gap-6 lg:grid-cols-2">
            <TopReels posts={s.topPosts} />
            <CreatorLeaderboard creators={s.leaderboard.filter((c) => c.posts > 0)} />
          </div>
          <Card>
            <CardHeader
              title="Every reel"
              description="Live links, verified views and what each one cost"
              action={(posts ?? []).length ? (
                <button type="button" onClick={exportReels} className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[#0f2d24]/12 bg-white/80 px-3.5 text-[12.5px] font-bold text-[#0f2d24] transition hover:border-[#0f2d24]/25 hover:bg-white">
                  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden><path d="M10 3.5v9M6 8.5l4 4 4-4M4 15.5h12" /></svg>
                  <span className="hidden sm:inline">Export CSV</span>
                  <span className="sm:hidden">CSV</span>
                </button>
              ) : undefined}
            />
            <div className="mt-3 flex flex-col gap-3 px-4 sm:px-5 lg:flex-row lg:items-center lg:justify-between">
              <FilterTabs label="Filter reels" value={filter} onChange={setFilter} tabs={(["all", "approved", "submitted", "rejected"] as ReelFilter[]).map((id) => ({ id, label: id === "all" ? "All" : REEL_STATUS[id], count: (posts ?? []).filter((p) => id === "all" || p.status === id).length }))} />
              <BrandSearch value={reelQuery} onChange={setReelQuery} placeholder="Search by creator or caption" label="Search reels" className="w-full lg:w-72" />
            </div>
            {posts === null ? (
              <p className="px-5 py-8 text-center text-[13px] text-[#7a827c]" role="status">Loading reels…</p>
            ) : shownPosts.length ? (
              <>
              <ul className="mt-3 divide-y divide-[#0f2d24]/[0.06] border-t border-[#0f2d24]/[0.06] sm:hidden">
                {shownPosts.map((p) => (
                  <li key={p.id} className="px-4 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <a href={p.url} target="_blank" rel="noreferrer noopener" className="min-w-0 truncate text-[13.5px] font-semibold hover:underline">{p.caption || "Reel"}</a>
                      <StatusBadge status={REEL_STATUS[p.status] ?? p.status} tone={p.status === "approved" ? "success" : p.status === "rejected" ? "critical" : "info"} />
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-[#557063]"><PlatformDot platform={p.platform} />@{p.handle}{p.postedAt ? ` · ${formatRelative(p.postedAt)}` : ""}</div>
                    <div className="mt-2 grid grid-cols-3 gap-2 text-[12px]">
                      <span><span className="block text-[#557063]">Views</span><span className="font-semibold tabular-nums">{formatCount(p.views)}</span></span>
                      <span><span className="block text-[#557063]">Engagement</span><span className="font-semibold tabular-nums">{p.views ? formatPercent(p.engagementRate) : "—"}</span></span>
                      <span><span className="block text-[#557063]">Cost</span><span className="font-semibold tabular-nums">{p.cost ? formatInr(p.cost) : "—"}</span></span>
                    </div>
                  </li>
                ))}
              </ul>
              <div className="mt-2 hidden overflow-x-auto sm:block">
                <table className="w-full min-w-[680px] text-left text-[13px]">
                  <thead>
                    <tr className="border-y border-[#0f2d24]/[0.06] bg-[#f6f7f4] text-[11.5px] uppercase tracking-[0.04em] text-[#557063]">
                      {header("postedAt", "Reel", "left", "pl-5")}
                      <th className="px-3 py-2 font-semibold">Status</th>
                      {header("views", "Views")}
                      {header("engagementRate", "Engagement")}
                      {header("cost", "Cost", "right", "pr-5")}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#eef0ed]">
                    {shownPosts.map((p) => (
                      <tr key={p.id}>
                        <td className="max-w-[320px] px-5 py-2.5">
                          <a href={p.url} target="_blank" rel="noreferrer noopener" className="block truncate font-semibold hover:underline">{p.caption || p.url}</a>
                          <div className="flex items-center gap-1.5 text-[12px] text-[#7a827c]"><PlatformDot platform={p.platform} />@{p.handle}{p.postedAt ? ` · ${formatRelative(p.postedAt)}` : ""}</div>
                        </td>
                        <td className="px-3 py-2.5"><StatusBadge status={REEL_STATUS[p.status] ?? p.status} tone={p.status === "approved" ? "success" : p.status === "rejected" ? "critical" : "info"} /></td>
                        <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{formatCount(p.views)}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[#4b544e]">{p.views ? formatPercent(p.engagementRate) : "—"}</td>
                        <td className="px-5 py-2.5 text-right tabular-nums">{p.cost ? formatInr(p.cost) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </>
            ) : (
              <EmptyState title={reelQuery ? "No reels match" : "No reels here yet"} description={reelQuery ? "Try another creator or caption." : "Reels appear as soon as creators submit their live links."} className="py-10" />
            )}
          </Card>
        </>
      ) : null}

      <BriefCard campaign={campaign} />
    </div>
  );
}

function Banner({ tone, title, children }: { tone: "info" | "critical"; title: string; children: React.ReactNode }) {
  return (
    <div className={tone === "critical" ? "rounded-xl border border-[#f1c9c4] bg-[#fdf2f1] p-4 text-[#8e1f1a]" : "rounded-xl border border-[#c8dcf0] bg-[#eef5fc] p-4 text-[#1f4a73]"}>
      <div className="text-[14px] font-semibold">{title}</div>
      <p className="mt-0.5 text-[13px] leading-5">{children}</p>
    </div>
  );
}

/** Where creators drop off between seeing the campaign and earning on it. */
function FunnelCard({ summary }: { summary: NonNullable<CampaignView["summary"]> }) {
  const stages = [
    { label: "Applied", value: summary.creators.applied },
    { label: "Accepted", value: summary.creators.accepted },
    { label: "Posting", value: summary.creators.posting },
    { label: "Live reels", value: summary.posts.live },
  ];
  const max = Math.max(1, ...stages.map((s) => s.value), summary.creators.target);
  return (
    <Card>
      <CardHeader title="Creator funnel" description={`Target: ${summary.creators.target} creators`} />
      <div className="grid grid-cols-2 gap-x-4 gap-y-5 px-4 pb-5 pt-4 sm:grid-cols-4 sm:px-5">
        {stages.map((stage, index) => (
          <div key={stage.label}>
            <div className="flex items-baseline justify-between">
              <span className="text-[12.5px] font-medium text-[#616a64]">{stage.label}</span>
              {index > 0 && stages[index - 1].value > 0 && index < 3 ? <span className="text-[11px] tabular-nums text-[#9aa29c]">{formatPercent(stage.value / stages[index - 1].value, 0)}</span> : null}
            </div>
            <div className="mt-1 text-[20px] font-semibold tabular-nums">{formatCount(stage.value)}</div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-[#eef0ed]">
              <div className="h-full rounded-full bg-[#2f7d3a]" style={{ width: `${(stage.value / max) * 100}%`, opacity: 1 - index * 0.15 }} />
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function BriefCard({ campaign }: { campaign: CampaignView }) {
  const i = campaign.input;
  const list = (title: string, items: string[]) => items.length ? (
    <div>
      <div className="text-[12px] font-bold uppercase tracking-[0.1em] text-[#7a827c]">{title}</div>
      <ul className="mt-1.5 space-y-1 text-[13px] leading-5">{items.map((x) => <li key={x}>• {x}</li>)}</ul>
    </div>
  ) : null;
  return (
    <Card>
      <CardHeader title="Brief and settings" description="What creators were asked to make" />
      <div className="grid gap-5 px-4 pb-5 pt-4 sm:gap-6 sm:px-5 lg:grid-cols-[1.4fr_1fr]">
        <div className="space-y-4">
          <p className="whitespace-pre-line text-[13.5px] leading-6 text-[#2a322d]">{i.brief || "No brief added."}</p>
          {list("Requirements", [...i.requirements, ...i.dos])}
          {list("Hooks", i.hooks)}
          {list("Don't", i.donts)}
        </div>
        <dl className="space-y-2 rounded-2xl bg-[#f6f7f4] p-4 text-[13px]">
          {[
            ["Payout type", i.payModel === "cpm" ? "Per 1k Views" : i.payModel === "per_post" ? "Per post" : "Base + views"],
            ["Pricing", pricingLabel(campaign)],
            ["Creators see", creatorPayLine(i, campaign.platformFeeRate || undefined)],
            ["Duration", workloadLabel(i)],
            ["Level", i.establishedOnly ? "Established creators" : "Open level"],
            ["Applications", i.askForPitch ? "Proposal" : "Quick apply"],
            ["Budget", formatInrCompact(i.budgetINR)],
            ["Creators", `Up to ${i.targetCreators}`],
            ["Sample videos", i.samples.length ? String(i.samples.length) : "None"],
            ["Funding", campaign.fundingStatus === "funded" ? "Funded" : campaign.fundingStatus === "invoiced" ? "Invoice sent" : "Not funded yet"],
          ].map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3"><dt className="text-[#7a827c]">{k}</dt><dd className="text-right font-semibold">{v}</dd></div>
          ))}
        </dl>
      </div>
    </Card>
  );
}
