"use client";

import { useMemo, useState } from "react";
import MetricChart from "@/app/dashboard/MetricChart";
import { Button, Card, CardHeader, EmptyState, FilterTabs, MetricTile, cx } from "@/app/dashboard/dashboardUi";
import type { CampaignView } from "@/lib/api/brandCampaigns";
import type { DayPoint, PostResult, CreatorResult } from "@/lib/brandCampaigns";
import { BudgetMeter, CampaignStatusBadge, Eyebrow, HeroTitle, LimeButton, PlatformDot, formatCount, formatInr, formatInrCompact, formatPercent, studio, type BrandDashboardData } from "./brandUi";

export function trendPoints(trend: DayPoint[], metric: "views" | "spend") {
  return trend.map((d) => {
    const t = new Date(`${d.day}T12:00:00Z`).getTime();
    return { t, v: d[metric], capturedAt: new Date(t).toISOString() };
  });
}

export function TrendCard({ trend, title, days, onDays }: { trend: DayPoint[]; title: string; days?: number; onDays?: (days: number) => void }) {
  const [metric, setMetric] = useState<"views" | "spend">("views");
  const total = trend.reduce((sum, d) => sum + d[metric], 0);
  const points = trendPoints(trend, metric);
  return (
    <Card>
      <CardHeader
        title={title}
        description={metric === "views" ? `${formatCount(total)} views gained in this period` : `${formatInr(total)} earned by creators' reels in this period`}
        action={onDays ? (
          <div role="radiogroup" aria-label="Period" className="inline-flex items-center gap-0.5 rounded-full border border-[#0f2d24]/10 bg-white/70 p-0.5">
            {[7, 30, 90].map((d) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={days === d}
                onClick={() => onDays(d)}
                className={cx("h-7 rounded-full px-2.5 text-[12px] font-bold tabular-nums transition", days === d ? "bg-[#17251d] text-white" : "text-[#6b8577] hover:text-[#0f2d24]")}
              >
                {d}D
              </button>
            ))}
          </div>
        ) : undefined}
      />
      <div className="px-4 pt-3 sm:px-5">
        <FilterTabs label="Chart metric" value={metric} onChange={setMetric} tabs={[{ id: "views", label: "Views" }, { id: "spend", label: "Spend" }]} />
      </div>
      <div className="px-2 pb-3 pt-1 sm:px-3">
        {points.some((p) => p.v > 0) ? (
          <MetricChart points={points} label={metric === "views" ? "Views per day" : "Spend per day"} format={metric === "views" ? formatCount : formatInrCompact} zeroBased height={240} color={metric === "views" ? "#2f9e3f" : "#0f9f8f"} />
        ) : (
          <EmptyState title="No tracked views yet" description="Views appear here as soon as creators' reels go live and are tracked." className="py-14" />
        )}
      </div>
    </Card>
  );
}

export function TopReels({ posts, title = "Top performing reels" }: { posts: PostResult[]; title?: string }) {
  return (
    <Card>
      <CardHeader title={title} description="Ranked by verified views" />
      {posts.length ? (
        <ol className="mt-3 divide-y divide-[#eef0ed]">
          {posts.map((post, index) => (
            <li key={post.id} className="flex items-center gap-3 px-4 py-2.5 sm:px-5">
              <span className="w-5 text-[12px] font-bold tabular-nums text-[#9aa29c]">{index + 1}</span>
              <div className="min-w-0 flex-1">
                <a href={post.url} target="_blank" rel="noreferrer noopener" className="block truncate text-[13px] font-semibold text-[#1a201c] hover:underline">
                  {post.caption || "Reel"}
                </a>
                <div className="flex items-center gap-1.5 text-[12px] text-[#7a827c]"><PlatformDot platform={post.platform} />@{post.handle} · {formatPercent(post.engagementRate)} engagement</div>
              </div>
              <div className="text-right">
                <div className="text-[13px] font-semibold tabular-nums">{formatCount(post.views)}</div>
                <div className="text-[11.5px] tabular-nums text-[#7a827c]">{formatInr(post.cost)}</div>
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <EmptyState title="No live reels yet" description="Approved reels will be ranked here." className="py-10" />
      )}
    </Card>
  );
}

export function CreatorLeaderboard({ creators, title = "Creator leaderboard" }: { creators: CreatorResult[]; title?: string }) {
  const max = Math.max(1, ...creators.map((c) => c.views));
  return (
    <Card>
      <CardHeader title={title} description="Re-invite your best performers to future campaigns" />
      {creators.length ? (
        <ol className="mt-3 space-y-3 px-4 pb-4 sm:px-5">
          {creators.map((c, index) => (
            <li key={`${c.handle}-${index}`}>
              <div className="flex items-center justify-between gap-2 text-[13px]">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="w-4 text-[12px] font-bold text-[#9aa29c]">{index + 1}</span>
                  <PlatformDot platform={c.platform} />
                  {c.profileUrl ? <a className="truncate font-semibold hover:underline" href={c.profileUrl} target="_blank" rel="noreferrer noopener">@{c.handle}</a> : <span className="truncate font-semibold">@{c.handle}</span>}
                </span>
                <span className="shrink-0 tabular-nums text-[#4b544e]">{formatCount(c.views)} · {c.posts} reel{c.posts === 1 ? "" : "s"}</span>
              </div>
              <div className="ml-6 mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#eef0ed]">
                <div className="h-full rounded-full bg-[#2f7d3a]" style={{ width: `${(c.views / max) * 100}%` }} />
              </div>
            </li>
          ))}
        </ol>
      ) : (
        <EmptyState title="No creators posting yet" description="Creators show up once they're accepted and their first reel is live." className="py-10" />
      )}
    </Card>
  );
}

function CampaignHealth({ campaigns, onOpen }: { campaigns: CampaignView[]; onOpen: (id: string) => void }) {
  const rows = campaigns.filter((c) => c.status !== "rejected").slice(0, 8);
  return (
    <Card>
      <CardHeader title="Campaign health" description="Budget, creators and results at a glance" />
      {/* Phones get one card per campaign; the table needs room for five columns. */}
      <ul className="mt-3 divide-y divide-[#0f2d24]/[0.06] border-t border-[#0f2d24]/[0.06] sm:hidden">
        {rows.map((c) => (
          <li key={c.id}>
            <button type="button" onClick={() => onOpen(c.id)} className="block w-full px-4 py-3.5 text-left active:bg-[#f4f6f2]">
              <div className="flex items-start justify-between gap-3">
                <span className="min-w-0 text-[14px] font-semibold leading-snug text-[#0f2d24]">{c.input.title}</span>
                <CampaignStatusBadge status={c.status} />
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-[12px]">
                <span><span className="block text-[#557063]">Views</span><span className="font-semibold tabular-nums">{c.summary ? formatCount(c.summary.views) : "—"}</span></span>
                <span><span className="block text-[#557063]">Creators</span><span className="font-semibold tabular-nums">{c.summary ? c.summary.creators.posting : 0}/{c.input.targetCreators}</span></span>
                <span><span className="block text-[#557063]">eCPM</span><span className="font-semibold tabular-nums">{c.summary?.effectiveCpm ? formatInr(c.summary.effectiveCpm) : "—"}</span></span>
              </div>
              <div className="mt-2.5 flex items-center gap-3">
                <BudgetMeter used={c.summary?.budgetUsed ?? 0} label={`${c.input.title} budget used`} className="flex-1" />
                <span className="shrink-0 text-[11.5px] tabular-nums text-[#557063]">{c.summary ? `${formatInrCompact(c.summary.spend)} / ` : ""}{formatInrCompact(c.input.budgetINR)}</span>
              </div>
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-3 hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[640px] text-left text-[13px]">
          <thead>
            <tr className="border-y border-[#0f2d24]/[0.06] bg-[#f6f7f4] text-[11.5px] font-semibold uppercase tracking-[0.04em] text-[#557063]">
              <th className="px-5 py-2 font-semibold">Campaign</th>
              <th className="px-3 py-2 font-semibold">Budget used</th>
              <th className="px-3 py-2 font-semibold">Creators</th>
              <th className="px-3 py-2 text-right font-semibold">Views</th>
              <th className="px-5 py-2 text-right font-semibold">eCPM</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#eef0ed]">
            {rows.map((c) => (
              <tr key={c.id} className="cursor-pointer transition hover:bg-[#f6f7f4]" onClick={() => onOpen(c.id)}>
                <td className="px-5 py-3">
                  <button type="button" className="text-left font-semibold text-[#1a201c] hover:underline" onClick={(e) => { e.stopPropagation(); onOpen(c.id); }}>{c.input.title}</button>
                  <div className="mt-1"><CampaignStatusBadge status={c.status} /></div>
                </td>
                <td className="w-[200px] px-3 py-3">
                  {c.summary ? (
                    <>
                      <div className="mb-1 text-[12px] tabular-nums text-[#4b544e]">{formatInrCompact(c.summary.spend)} of {formatInrCompact(c.summary.budget)}</div>
                      <BudgetMeter used={c.summary.budgetUsed} label={`${c.input.title} budget used`} />
                    </>
                  ) : <span className="text-[12px] text-[#9aa29c]">{formatInrCompact(c.input.budgetINR)} budget</span>}
                </td>
                <td className="px-3 py-3 tabular-nums text-[#4b544e]">{c.summary ? `${c.summary.creators.posting} / ${c.summary.creators.target}` : `0 / ${c.input.targetCreators}`}</td>
                <td className="px-3 py-3 text-right font-semibold tabular-nums">{c.summary ? formatCount(c.summary.views) : "—"}</td>
                <td className="px-5 py-3 text-right tabular-nums text-[#4b544e]">{c.summary?.effectiveCpm ? formatInr(c.summary.effectiveCpm) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export default function BrandOverview({ data, days, onDays, onOpen, onLaunch, onAll }: {
  data: BrandDashboardData; days: number; onDays: (days: number) => void; onOpen: (id: string) => void; onLaunch: () => void; onAll: () => void;
}) {
  const p = data.portfolio;
  const [showAllAttention, setShowAllAttention] = useState(false);
  const topPosts = useMemo(() => data.campaigns.flatMap((c) => c.summary?.topPosts ?? []).sort((a, b) => b.views - a.views).slice(0, 6), [data.campaigns]);
  const leaders = useMemo(() => {
    const merged = new Map<string, CreatorResult>();
    for (const c of data.campaigns) for (const r of c.summary?.leaderboard ?? []) {
      const key = `${r.platform}:${r.handle}`;
      const cur = merged.get(key);
      merged.set(key, cur ? { ...cur, views: cur.views + r.views, posts: cur.posts + r.posts, cost: cur.cost + r.cost } : r);
    }
    return [...merged.values()].filter((c) => c.posts > 0).sort((a, b) => b.views - a.views).slice(0, 8);
  }, [data.campaigns]);

  if (!data.campaigns.length) {
    return (
      <section className="grid items-center gap-8 py-2 sm:gap-10 sm:py-4 lg:grid-cols-[1.1fr_0.9fr] lg:py-10">
        <div>
          <Eyebrow>Welcome, {data.brand?.companyName}</Eyebrow>
          <HeroTitle className="mt-5" size="xl" underline before="Your first" accent="creator campaign" after="starts here." />
          <p className="mt-5 max-w-[34rem] text-[1.04rem] font-medium leading-[1.65] text-[#557063]">Pick a pay model, set a budget that hard-stops and write one brief. Creators post it from their own accounts, and you watch every view land live.</p>
          <div className="mt-7 flex flex-wrap items-center gap-4">
            <LimeButton onClick={onLaunch}>Launch a campaign</LimeButton>
          </div>
        </div>
        <ul className={cx(studio.glass, "space-y-2.5 rounded-[14px] p-5 text-[13.5px] text-[#3c4a42] sm:p-6")}>
          <li className="pb-1 text-[15px] font-semibold text-[#111814]">What you get</li>
          {["Pay per view, per post, or both", "Prefunded budget with a cap per reel", "Approve drafts before anything posts", "Live views, eCPM and a creator leaderboard"].map((t) => (
            <li key={t} className="flex items-center gap-2.5 py-1">
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 shrink-0 text-[#2f7d3a]" aria-hidden><path d="m5 10.5 3.2 3.2L15 7" /></svg>{t}
            </li>
          ))}
        </ul>
      </section>
    );
  }

  return (
    <div className="space-y-5 sm:space-y-6">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <div className="min-w-0">
          <Eyebrow>{data.brand?.companyName} · Live</Eyebrow>
          <HeroTitle className="mt-3" before="Campaign" accent="performance" />
        </div>
        <div className="hidden items-center gap-2 md:flex">
          <Button onClick={onAll}>All campaigns</Button>
          <LimeButton small onClick={onLaunch}>New campaign</LimeButton>
        </div>
      </div>

      {p ? (
        <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
          <MetricTile label="Verified views" value={formatCount(p.views)} caption={`${p.postsLive} live reel${p.postsLive === 1 ? "" : "s"}`} />
          <MetricTile label="Spend" value={formatInrCompact(p.spend)} caption={p.committed ? `of ${formatInrCompact(p.committed)} committed` : "No active budget"} />
          <MetricTile label="Effective CPM" value={p.effectiveCpm ? formatInr(p.effectiveCpm) : "—"} caption="Cost per 1,000 views" />
          <MetricTile label="Engagement rate" value={p.views ? formatPercent(p.engagementRate) : "—"} caption={`${p.creatorsPosting} creator${p.creatorsPosting === 1 ? "" : "s"} posting`} />
        </div>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-[1fr_360px]">
        <TrendCard trend={p?.trend ?? []} title="Views across campaigns" days={days} onDays={onDays} />
        <Card>
          <CardHeader title="Needs your attention" description={data.attention.length ? `${data.attention.length} item${data.attention.length === 1 ? "" : "s"}` : "You're all caught up"} />
          <ul className="mt-3 space-y-2 px-4 pb-4 sm:px-5 xl:max-h-[330px] xl:overflow-y-auto">
            {data.attention.length ? data.attention.map((item, index) => (
              <li key={`${item.campaignId}-${index}`} className={!showAllAttention && index >= 3 ? "hidden xl:block" : undefined}>
                <button type="button" onClick={() => onOpen(item.campaignId)} className="flex w-full gap-3 rounded-2xl border border-[#0f2d24]/[0.07] bg-white/60 p-3 text-left transition hover:-translate-y-px hover:border-[#0f2d24]/15 hover:bg-white">
                  <span className={cx("mt-1 h-2 w-2 shrink-0 rounded-full", item.tone === "critical" ? "bg-[#d03b3b]" : item.tone === "attention" ? "bg-[#d99a06]" : "bg-[#2a78d6]")} aria-hidden="true" />
                  <span className="min-w-0">
                    <span className="block text-[13px] font-semibold text-[#1a201c]">{item.title}</span>
                    <span className="block text-[12px] leading-5 text-[#616a64]">{item.detail}</span>
                  </span>
                </button>
              </li>
            )) : (
              <li className="rounded-2xl bg-[#eef6ec] p-4 text-center text-[13px] font-semibold text-[#14381f]">Nothing needs you right now.</li>
            )}
          </ul>
          {data.attention.length > 3 && !showAllAttention ? (
            <div className="-mt-2 px-4 pb-4 xl:hidden">
              <button type="button" onClick={() => setShowAllAttention(true)} className="w-full rounded-full border border-[#0f2d24]/10 bg-white/70 py-2 text-[12.5px] font-bold text-[#2b5d4a]">
                Show {data.attention.length - 3} more
              </button>
            </div>
          ) : null}
        </Card>
      </div>

      <CampaignHealth campaigns={data.campaigns} onOpen={onOpen} />

      <div className="grid gap-6 lg:grid-cols-2">
        <TopReels posts={topPosts} />
        <CreatorLeaderboard creators={leaders} />
      </div>
    </div>
  );
}
