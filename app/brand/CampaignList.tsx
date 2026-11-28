"use client";

import { useMemo, useState } from "react";
import { Button, Card, EmptyState, FilterTabs } from "@/app/dashboard/dashboardUi";
import { useStoredPreference } from "./toast";
import type { CampaignView } from "@/lib/api/brandCampaigns";
import { PAY_MODELS } from "@/lib/brandCampaigns";
import { BrandSearch, BudgetMeter, CampaignStatusBadge, HeroTitle, LimeButton, PlatformDot, SelectMenu, ViewToggle, formatCount, formatInr, formatInrCompact } from "./brandUi";
import { cx } from "@/app/dashboard/dashboardUi";

type Tab = "all" | "active" | "review" | "drafts" | "ended";
const TAB_MATCH: Record<Tab, (c: CampaignView) => boolean> = {
  all: () => true,
  active: (c) => c.status === "live" || c.status === "paused",
  review: (c) => c.status === "in_review" || c.status === "changes_requested" || c.status === "awaiting_payment",
  drafts: (c) => c.status === "draft",
  ended: (c) => c.status === "completed" || c.status === "rejected",
};

export function pricingLabel(c: CampaignView) {
  const i = c.input;
  if (i.payModel === "cpm") return `${formatInr(i.cpmINR)} per 1K views`;
  if (i.payModel === "per_post") return `${formatInr(i.perPostINR)} per reel`;
  return `${formatInr(i.perPostINR)} base, then ${formatInr(i.cpmINR)} per 1K`;
}

const SORTS = ["recent", "newest", "budget", "views", "spend", "name"] as const;
type Sort = (typeof SORTS)[number];
const SORT_OPTIONS = [
  { value: "recent", label: "Recently updated" },
  { value: "newest", label: "Newest first" },
  { value: "budget", label: "Most budget used" },
  { value: "views", label: "Most views" },
  { value: "spend", label: "Highest spend" },
  { value: "name", label: "Name (A–Z)" },
];
const SORTERS: Record<Sort, (a: CampaignView, b: CampaignView) => number> = {
  recent: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  newest: (a, b) => b.createdAt.localeCompare(a.createdAt),
  budget: (a, b) => (b.summary?.budgetUsed ?? -1) - (a.summary?.budgetUsed ?? -1),
  views: (a, b) => (b.summary?.views ?? -1) - (a.summary?.views ?? -1),
  spend: (a, b) => (b.summary?.spend ?? -1) - (a.summary?.spend ?? -1),
  name: (a, b) => a.input.title.localeCompare(b.input.title),
};
const VIEWS = ["cards", "table"] as const;

export default function CampaignList({ campaigns, onOpen, onLaunch }: { campaigns: CampaignView[]; onOpen: (id: string) => void; onLaunch: () => void }) {
  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useStoredPreference<Sort>("reelencer:brand:campaign-sort", "recent", SORTS);
  const [layout, setLayout] = useStoredPreference<(typeof VIEWS)[number]>("reelencer:brand:campaign-view", "cards", VIEWS);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return campaigns
      .filter((c) => TAB_MATCH[tab](c) && (!q || `${c.input.title} ${c.input.product}`.toLowerCase().includes(q)))
      .sort(SORTERS[sort]);
  }, [campaigns, query, sort, tab]);

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <HeroTitle before="Your" accent="campaigns" />
          <p className="mt-1 text-[13px] text-[#557063]">{campaigns.length} campaign{campaigns.length === 1 ? "" : "s"} · drafts stay private until you submit them</p>
        </div>
        {/* Phones launch from the bottom bar. */}
        <span className="hidden md:inline-flex"><LimeButton small onClick={onLaunch}>New campaign</LimeButton></span>
      </div>
      <div className="flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <FilterTabs
          label="Filter campaigns"
          value={tab}
          onChange={setTab}
          tabs={(["all", "active", "review", "drafts", "ended"] as Tab[]).map((id) => ({ id, label: { all: "All", active: "Active", review: "In review", drafts: "Drafts", ended: "Ended" }[id], count: campaigns.filter(TAB_MATCH[id]).length }))}
        />
        <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
          <BrandSearch value={query} onChange={setQuery} placeholder="Search campaigns" label="Search campaigns" className="w-full sm:w-64" />
          <div className="min-w-0 flex-1 sm:w-48 sm:flex-none">
            <SelectMenu id="campaign-sort" value={sort} onChange={(v) => setSort(v as Sort)} options={SORT_OPTIONS} ariaLabel="Sort campaigns" />
          </div>
          {/* Phones always get cards. */}
          <span className="hidden md:inline-flex">
          <ViewToggle
            label="Layout"
            value={layout}
            onChange={setLayout}
            options={[
              { id: "cards", label: "Cards", icon: "M3.5 3.5h5v5h-5zM11.5 3.5h5v5h-5zM3.5 11.5h5v5h-5zM11.5 11.5h5v5h-5z" },
              { id: "table", label: "Table", icon: "M3.5 5h13M3.5 10h13M3.5 15h13" },
            ]}
          />
          </span>
        </div>
      </div>

      {shown.length && layout === "table" ? <CampaignTable campaigns={shown} onOpen={onOpen} /> : null}
      {shown.length ? (
        <div className={cx("grid gap-4 md:grid-cols-2 xl:grid-cols-3", layout === "table" && "md:hidden")}>
          {shown.map((c) => (
            <Card key={c.id} as="article" className="flex flex-col transition duration-300 hover:-translate-y-1">
              <button type="button" onClick={() => onOpen(c.id)} className="flex flex-1 flex-col p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2e7d4f]/40 sm:p-5">
                <div className="flex items-start justify-between gap-2">
                  <CampaignStatusBadge status={c.status} />
                  <span className="text-[11.5px] font-medium text-[#7a827c]">Content Posting</span>
                </div>
                <h2 className="mt-3 text-[16px] font-semibold leading-snug text-[#111814]">{c.input.title}</h2>
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[#616a64]">
                  <span>{pricingLabel(c)}</span>
                  <span className="flex items-center gap-1">{c.input.platforms.map((p) => <PlatformDot key={p} platform={p} />)}{c.input.platforms.join(", ")}</span>
                </div>
                <div className="mt-4 grid grid-cols-3 gap-2 rounded-2xl bg-[#f6f7f4] p-3 text-[12px]">
                  <Stat label="Views" value={c.summary ? formatCount(c.summary.views) : "—"} />
                  <Stat label="Reels" value={c.summary ? String(c.summary.posts.live) : "—"} />
                  <Stat label="Creators" value={c.summary ? `${c.summary.creators.posting}/${c.input.targetCreators}` : `0/${c.input.targetCreators}`} />
                </div>
                <div className="mt-auto pt-4">
                  <div className="mb-1.5 flex justify-between text-[12px] tabular-nums text-[#4b544e]">
                    <span>{c.summary ? `${formatInrCompact(c.summary.spend)} spent` : PAY_MODELS.find((m) => m.id === c.input.payModel)?.label}</span>
                    <span>{formatInrCompact(c.input.budgetINR)} budget</span>
                  </div>
                  <BudgetMeter used={c.summary?.budgetUsed ?? 0} label={`${c.input.title} budget used`} />
                </div>
              </button>
            </Card>
          ))}
        </div>
      ) : (
        <Card>
          <EmptyState title={campaigns.length ? "No campaigns match" : "No campaigns yet"} description={campaigns.length ? "Try another filter or search." : "Launch your first campaign to start working with creators."} action={campaigns.length ? undefined : <Button variant="primary" onClick={onLaunch}>Launch a campaign</Button>} />
        </Card>
      )}
    </div>
  );
}

/** Dense view for brands with many campaigns (tablet and up; phones keep cards). */
function CampaignTable({ campaigns, onOpen }: { campaigns: CampaignView[]; onOpen: (id: string) => void }) {
  return (
    <Card className="hidden overflow-hidden md:block">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-left text-[13px]">
          <thead>
            <tr className="border-b border-[#0f2d24]/[0.06] bg-[#f6f7f4] text-[11px] font-semibold uppercase tracking-[0.06em] text-[#557063]">
              <th className="px-5 py-3 font-semibold">Campaign</th>
              <th className="px-3 py-3 font-semibold">Pricing</th>
              <th className="w-[200px] px-3 py-3 font-semibold">Budget</th>
              <th className="px-3 py-3 text-right font-semibold">Views</th>
              <th className="px-3 py-3 text-right font-semibold">Reels</th>
              <th className="px-3 py-3 text-right font-semibold">Creators</th>
              <th className="px-5 py-3 text-right font-semibold">eCPM</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#0f2d24]/[0.06]">
            {campaigns.map((c) => (
              <tr key={c.id} onClick={() => onOpen(c.id)} className="cursor-pointer transition hover:bg-[#f6f7f4]">
                <td className="px-5 py-3">
                  <button type="button" onClick={(event) => { event.stopPropagation(); onOpen(c.id); }} className="block max-w-[260px] truncate text-left font-bold text-[#0f2d24] hover:underline">{c.input.title}</button>
                  <div className="mt-1 flex items-center gap-2"><CampaignStatusBadge status={c.status} /><span className="text-[11.5px] text-[#7a8f84]">Content Posting</span></div>
                </td>
                <td className="px-3 py-3 text-[#3c5447]">{pricingLabel(c)}</td>
                <td className="px-3 py-3">
                  <div className="mb-1 text-[12px] tabular-nums text-[#4b544e]">{c.summary ? `${formatInrCompact(c.summary.spend)} of ` : ""}{formatInrCompact(c.input.budgetINR)}</div>
                  <BudgetMeter used={c.summary?.budgetUsed ?? 0} label={`${c.input.title} budget used`} />
                </td>
                <td className="px-3 py-3 text-right font-semibold tabular-nums">{c.summary ? formatCount(c.summary.views) : "—"}</td>
                <td className="px-3 py-3 text-right tabular-nums text-[#3c5447]">{c.summary ? c.summary.posts.live : "—"}</td>
                <td className="px-3 py-3 text-right tabular-nums text-[#3c5447]">{c.summary ? c.summary.creators.posting : 0}/{c.input.targetCreators}</td>
                <td className="px-5 py-3 text-right tabular-nums text-[#3c5447]">{c.summary?.effectiveCpm ? formatInr(c.summary.effectiveCpm) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[11px] font-medium text-[#7a827c]">{label}</div>
      <div className="text-[14px] font-semibold tabular-nums text-[#1a201c]">{value}</div>
    </div>
  );
}
