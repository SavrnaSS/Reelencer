"use client";

import { useState } from "react";
import { cx, formatRelative } from "@/app/dashboard/dashboardUi";
import type { BrandView, CampaignView } from "@/lib/api/brandCampaigns";
import GigPreview from "./GigPreview";
import { CAMPAIGN_TEMPLATES, STATUS_LABELS, creatorRate, forecastCampaign, workloadLabel, templateInput, type CampaignInput, type CampaignTemplate } from "@/lib/brandCampaigns";
import { CampaignStatusBadge, Eyebrow, formatCount, formatInr, formatInrCompact, studio, type BrandDashboardData } from "./brandUi";

type StepState = "done" | "current" | "todo";

type Focus = "payment" | "changes" | "review" | "draft" | "none";

/**
 * A new brand's overview, before anything has gone live. What it leads with follows the brand's real state, most
 * urgent first: changes requested, then a campaign in review, then an unfinished draft, then templates to start one.
 * Once a campaign exists, templates step back into a compact, collapsed "start another" section.
 */
export default function GettingStarted({ data, onTemplate, onScratch, onOpen, onEdit }: {
  data: BrandDashboardData; onTemplate: (id: CampaignTemplate["id"]) => void; onScratch: () => void; onOpen: (id: string) => void; onEdit: (id: string) => void;
}) {
  const [showTemplates, setShowTemplates] = useState(false);
  const campaigns = data.campaigns.filter((c) => c.status !== "rejected");
  const byNewest = [...campaigns].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const payment = byNewest.find((c) => c.status === "awaiting_payment");
  const changes = byNewest.find((c) => c.status === "changes_requested");
  const review = byNewest.find((c) => c.status === "in_review");
  const draft = byNewest.find((c) => c.status === "draft");
  const focus: Focus = payment ? "payment" : changes ? "changes" : review ? "review" : draft ? "draft" : "none";
  const primary = payment ?? changes ?? review ?? draft ?? null;
  const others = byNewest.filter((c) => c.id !== primary?.id);

  const steps: Array<{ label: string; detail: string; state: StepState }> = [
    { label: "Brand approved", detail: "Account ready", state: "done" },
    {
      label: "Create a campaign",
      detail: focus === "review" || focus === "payment" ? "Approved" : focus === "changes" ? "Changes requested" : focus === "draft" ? "Draft saved" : "Pick a template",
      state: focus === "review" || focus === "payment" ? "done" : "current",
    },
    { label: "Go live", detail: focus === "payment" ? "Payment due" : focus === "review" ? "In review" : "After review and payment", state: focus === "review" || focus === "payment" ? "current" : "todo" },
    { label: "Track results", detail: "Views and spend", state: "todo" },
  ];
  const progress = steps.filter((s) => s.state === "done").length;

  const copy: Record<Focus, { heading: string; sub: string }> = {
    payment: { heading: "Approved. Pay to go live", sub: "Our team approved your campaign. Pay the budget securely through Payoneer and it opens to creators straight away." },
    changes: { heading: "A few changes before launch", sub: "Our team reviewed your campaign and left a note. Update it and resubmit; it goes back to the front of the queue." },
    review: { heading: "Your campaign is in review", sub: "Nothing to do right now. We'll email you when it's approved; then you pay the budget and it goes live." },
    draft: { heading: "Finish your first campaign", sub: "Your draft is saved. Check the brief and budget, then submit it for review." },
    none: { heading: "Launch your first campaign", sub: "Start from a template. Each one pre-fills the pay model, budget and brief, and you can change everything before you submit." },
  };

  return (
    <div className="space-y-6 sm:space-y-8">
      {/* Progress */}
      <nav aria-label="Getting started" className={cx(studio.glass, "w-full rounded-[14px] px-3 py-5 sm:px-6")}>
        <ol className="relative grid grid-cols-4">
          <span aria-hidden className="absolute left-[12.5%] right-[12.5%] top-[15px] h-[3px] rounded-full bg-[#0f2d24]/[0.08] sm:top-[17px]" />
          <span aria-hidden className="absolute left-[12.5%] top-[15px] h-[3px] rounded-full bg-[#2f7d3a] transition-[width] duration-700 sm:top-[17px]" style={{ width: `${(Math.min(progress, 3) / 3) * 75}%` }} />
          {steps.map((step, index) => (
            <li key={step.label} className="relative flex flex-col items-center text-center" aria-current={step.state === "current" ? "step" : undefined}>
              <span className={cx(
                "relative z-10 grid h-8 w-8 place-items-center rounded-full text-[13px] font-black sm:h-9 sm:w-9",
                step.state === "done" && "bg-[#17251d] text-white",
                step.state === "current" && (focus === "changes" && index === 1 ? "bg-white text-[#b42318] ring-2 ring-[#d03b3b]" : "bg-white text-[#14381f] ring-2 ring-[#2f7d3a]"),
                step.state === "todo" && "bg-white text-[#9aaba1] ring-2 ring-[#0f2d24]/[0.08]",
              )}>
                {step.state === "done" ? "✓" : focus === "changes" && index === 1 ? "!" : index + 1}
              </span>
              <span className={cx("mt-2 text-[11.5px] font-bold leading-tight sm:text-[13px]", step.state === "todo" ? "text-[#8a958e]" : "text-[#111814]")}>{step.label}</span>
              <span className={cx("mt-0.5 hidden text-[11.5px] sm:block", focus === "changes" && index === 1 ? "font-semibold text-[#b42318]" : "text-[#7a8f84]")}>{step.detail}</span>
            </li>
          ))}
        </ol>
      </nav>

      <section className="space-y-6">
        <div className="max-w-2xl">
          <Eyebrow>{data.brand?.companyName} · Getting started</Eyebrow>
          <h1 className="mt-2 text-[24px] font-semibold leading-tight tracking-[-0.02em] text-[#111814] sm:text-[28px]">{copy[focus].heading}</h1>
          <p className="mt-2 max-w-[60ch] text-pretty text-[14px] leading-6 text-[#5f6b64]">{copy[focus].sub}</p>
        </div>

        {primary ? <FocusCard focus={focus as Exclude<Focus, "none">} campaign={primary} brand={data.brand} onOpen={() => onOpen(primary.id)} onEdit={() => onEdit(primary.id)} /> : null}

        {others.length ? (
          <div>
            <h2 className="text-[13px] font-semibold text-[#111814]">Other campaigns</h2>
            <ul className="mt-2 grid gap-2 sm:grid-cols-2">
              {others.slice(0, 4).map((c) => <InProgress key={c.id} campaign={c} onOpen={() => onOpen(c.id)} />)}
            </ul>
          </div>
        ) : null}

        {focus === "none" ? (
          <>
            {/* Each card spans five shared rows (header, pitch, specs, points, action), so sections line up across a row. */}
            <div className="grid gap-x-4 gap-y-0 sm:grid-cols-2 lg:grid-cols-3">
              {CAMPAIGN_TEMPLATES.map((template, index) => (
                <TemplateCard key={template.id} template={template} recommended={index === 0} onUse={() => onTemplate(template.id)} />
              ))}
            </div>
            <p className="text-[13px] text-[#5f6b64]">
              Know exactly what you want?{" "}
              <button type="button" onClick={onScratch} className="font-semibold text-[#14381f] underline-offset-4 hover:underline">Start from scratch</button>
            </p>
          </>
        ) : (
          <div className={cx(studio.glass, "rounded-[14px]")}>
            <button
              type="button"
              onClick={() => setShowTemplates((v) => !v)}
              aria-expanded={showTemplates}
              aria-controls="more-templates"
              className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left sm:px-5"
            >
              <span>
                <span className="block text-[14px] font-semibold text-[#111814]">Start another campaign</span>
                <span className="block text-[12.5px] text-[#6b7770]">Run more than one at a time, from a template or from scratch.</span>
              </span>
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" className={cx("h-4 w-4 shrink-0 text-[#6b7770] transition-transform", showTemplates && "rotate-180")} aria-hidden><path d="m5.5 8 4.5 4.5L14.5 8" strokeLinecap="round" strokeLinejoin="round" /></svg>
            </button>
            {showTemplates ? (
              <div id="more-templates" className="border-t border-[#eceee9]">
                <ul className="divide-y divide-[#eceee9]">
                  {CAMPAIGN_TEMPLATES.map((template) => <CompactTemplate key={template.id} template={template} onUse={() => onTemplate(template.id)} />)}
                </ul>
                <div className="border-t border-[#eceee9] px-4 py-3 sm:px-5">
                  <button type="button" onClick={onScratch} className="text-[13px] font-semibold text-[#14381f] underline-offset-4 hover:underline">Start from scratch →</button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}

const REVIEW_HOURS = 24;
const ICON = {
  eye: "M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5Z M10 12.2a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4Z",
  open: "M8 5H5.5A1.5 1.5 0 0 0 4 6.5v8A1.5 1.5 0 0 0 5.5 16h8a1.5 1.5 0 0 0 1.5-1.5V12M11 4h5v5M16 4l-7 7",
  edit: "M4 16h3l8.5-8.5a2.1 2.1 0 0 0-3-3L4 13v3Z",
  check: "m5 10.5 3.2 3.2L15 7",
  lock: "M5.5 9.5h9a1 1 0 0 1 1 1V16a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-5.5a1 1 0 0 1 1-1ZM7 9.5V7a3 3 0 0 1 6 0v2.5",
};

function Glyph({ d, className = "h-4 w-4" }: { d: string; className?: string }) {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden><path d={d} /></svg>;
}

const secondaryBtn = "inline-flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-[10px] border border-[#dde2db] bg-white px-3.5 text-[13.5px] font-semibold text-[#111814] transition hover:bg-[#f6f7f4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2f7d3a]/40";
const primaryBtn = "inline-flex h-10 min-w-0 items-center justify-center gap-1.5 rounded-[10px] bg-[#17251d] px-4 text-[13.5px] font-semibold text-white transition hover:bg-[#253a2d] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2f7d3a]/50 focus-visible:ring-offset-2";

/** "in 6h", "in 40m", or null once the time has passed. */
function timeUntil(target: number, now: number) {
  const minutes = Math.round((target - now) / 60_000);
  if (minutes <= 0) return null;
  return minutes < 60 ? `in ${minutes}m` : `in ${Math.round(minutes / 60)}h`;
}

/** How complete a draft is, from the parts that most affect creator response. */
function draftChecklist(i: CampaignInput) {
  return [
    { label: "Campaign name", done: i.title.trim().length >= 3 },
    { label: "A description of the reel", done: i.brief.trim().length >= 30 },
    { label: "At least one requirement", done: i.requirements.some((h) => h.trim()) || i.dos.some((d) => d.trim()) },
    { label: "A sample video", done: i.samples.length > 0 },
  ];
}

/**
 * The one campaign that needs attention right now: its key numbers, the next step for its state, and (for drafts)
 * what's still missing. Header, stats and actions reflow from one column on phones to a two-column layout on wide
 * screens; actions become full-width buttons on phones.
 */
function FocusCard({ focus, campaign, brand, onOpen, onEdit }: { focus: Exclude<Focus, "none">; campaign: CampaignView; brand: BrandView | null; onOpen: () => void; onEdit: () => void }) {
  const i = campaign.input;
  const [previewing, setPreviewing] = useState(false);
  const [now] = useState(() => Date.now());
  const forecast = forecastCampaign(i);
  const submittedAt = campaign.submittedAt ?? campaign.updatedAt;
  const stats: Array<{ label: string; value: string; hint?: string }> = [
    { label: "Pricing", value: pricing(i) },
    { label: "Budget", value: formatInrCompact(i.budgetINR), hint: workloadLabel(i) + " per creator" },
    { label: "Expected reach", value: `~${formatCount(forecast.views)}`, hint: `~${formatCount(forecast.posts)} reels` },
    focus === "payment"
      ? { label: "Approved", value: formatRelative(campaign.approvedAt ?? campaign.updatedAt) }
      : { label: focus === "review" ? "Submitted" : "Last edited", value: formatRelative(focus === "review" ? submittedAt : campaign.updatedAt) },
  ];
  const meta = ["Content Posting", i.platforms[0]].filter(Boolean).join(" · ");

  const actions = focus === "payment"
    ? { primary: { label: `Pay ${formatInr(i.budgetINR)} and go live`, icon: ICON.lock, run: onOpen }, secondary: [] as Array<{ label: string; short: string; icon: string; run: () => void }> }
    : focus === "review"
    ? { primary: null, secondary: [{ label: "View campaign", short: "View campaign", icon: ICON.open, run: onOpen }] }
    : focus === "changes"
      ? { primary: { label: "Update campaign", icon: ICON.edit, run: onEdit }, secondary: [{ label: "View details", short: "Details", icon: ICON.open, run: onOpen }] }
      : { primary: { label: "Continue editing", icon: ICON.edit, run: onEdit }, secondary: [{ label: "Review & submit", short: "Review", icon: ICON.open, run: onOpen }] };
  const buttons = [
    ...(brand ? [{ label: "Preview as creator", short: "Preview", icon: ICON.eye, run: () => setPreviewing(true) }] : []),
    ...actions.secondary,
  ];

  return (
    <article className={cx(studio.glass, "overflow-hidden rounded-[14px]", focus === "changes" && "border-[#f1c9c4]")} aria-labelledby={`focus-${campaign.id}`}>
      {brand ? <GigPreview open={previewing} onClose={() => setPreviewing(false)} input={i} brand={brand} feeRate={campaign.platformFeeRate || undefined} /> : null}

      <div className="flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-start lg:justify-between lg:gap-8">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 id={`focus-${campaign.id}`} className="min-w-0 break-words text-[17px] font-semibold tracking-[-0.01em] text-[#111814] sm:text-[18px]">{i.title}</h2>
            <CampaignStatusBadge status={campaign.status} />
          </div>
          {meta ? <p className="mt-1 text-[12.5px] text-[#6b7770]">{meta}</p> : null}
        </div>

        {/* Phones: primary full width, then the rest as an even grid. Wider: one row, right aligned. */}
        <div className="grid w-full grid-cols-2 gap-2 lg:flex lg:w-auto lg:shrink-0 lg:justify-end">
          {actions.primary ? (
            <button type="button" onClick={actions.primary.run} className={cx(primaryBtn, "col-span-2 lg:order-last")}>
              <Glyph d={actions.primary.icon} />{actions.primary.label}
            </button>
          ) : null}
          {buttons.map((b, index) => (
            <button key={b.label} type="button" onClick={b.run} className={cx(secondaryBtn, buttons.length === 1 || (buttons.length % 2 === 1 && index === buttons.length - 1) ? "col-span-2" : "")}>
              <Glyph d={b.icon} />
              <span className="truncate sm:hidden">{b.short}</span>
              <span className="hidden truncate sm:inline">{b.label}</span>
            </button>
          ))}
        </div>
      </div>

      <dl className="grid grid-cols-2 border-t border-[#eceee9] sm:grid-cols-4">
        {stats.map((stat, index) => (
          <div key={stat.label} className={cx(
            "min-w-0 px-4 py-3 sm:px-5",
            index % 2 === 1 && "border-l border-[#eceee9]",
            index >= 2 && "border-t border-[#eceee9] sm:border-t-0",
            index === 2 && "sm:border-l",
          )}>
            <dt className="text-[12px] text-[#6b7770]">{stat.label}</dt>
            <dd className="mt-0.5 truncate text-[15px] font-semibold tabular-nums text-[#111814]">{stat.value}</dd>
            {stat.hint ? <dd className="truncate text-[11.5px] text-[#7a857e]">{stat.hint}</dd> : null}
          </div>
        ))}
      </dl>

      {focus === "review" ? <ReviewProgress submittedAt={submittedAt} now={now} /> : null}

      {focus === "payment" ? (
        <div className="flex flex-col gap-1 border-t border-[#eceee9] bg-[#fafbf9] px-4 py-3 text-[12.5px] text-[#5f6b64] sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <span>Secure checkout by Payoneer. Card and bank details never touch our servers.</span>
          <span className="tabular-nums">Creators receive {formatInr(creatorRate(i.budgetINR, campaign.platformFeeRate || 0.2))} of {formatInr(i.budgetINR)}</span>
        </div>
      ) : null}

      {focus === "changes" ? (
        <div className="flex gap-3 border-t border-[#f1c9c4] bg-[#fdf6f5] px-4 py-3.5 sm:px-5">
          <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#fde4e1] text-[11px] font-black text-[#b42318]" aria-hidden>!</span>
          <div className="min-w-0 text-[13px] leading-5 text-[#8e1f1a]">
            <div className="font-semibold">Note from our team</div>
            <p className="mt-0.5 break-words">{campaign.reviewNote || "Please review the brief and resubmit."}</p>
          </div>
        </div>
      ) : null}

      {focus === "draft" ? <DraftProgress input={i} onEdit={onEdit} /> : null}
    </article>
  );
}

/** Submitted → In review → Live, with an honest expected time. Horizontal on wide screens, vertical on phones. */
function ReviewProgress({ submittedAt, now }: { submittedAt: string; now: number }) {
  const start = new Date(submittedAt).getTime();
  const expected = start + REVIEW_HOURS * 3_600_000;
  const remaining = timeUntil(expected, now);
  const stages: Array<{ title: string; detail: string; state: "done" | "current" | "todo" }> = [
    { title: "Submitted", detail: formatRelative(submittedAt), state: "done" },
    { title: "In review", detail: remaining ? `Expected ${remaining}` : "Taking a little longer than usual", state: "current" },
    { title: "Live to creators", detail: "We email you", state: "todo" },
  ];
  return (
    <div className="border-t border-[#eceee9] bg-[#fafbf9] px-4 py-4 sm:px-5">
      <ol className="relative flex flex-col gap-3 sm:flex-row sm:gap-0">
        {stages.map((stage, index) => (
          <li key={stage.title} className="relative flex min-w-0 flex-1 items-start gap-3 sm:flex-col sm:items-start sm:gap-2" aria-current={stage.state === "current" ? "step" : undefined}>
            {index < stages.length - 1 ? (
              <>
                <span aria-hidden className={cx("absolute left-[11px] top-6 h-[calc(100%-0.25rem)] w-0.5 sm:hidden", stage.state === "done" ? "bg-[#2f7d3a]" : "bg-[#e3e7e1]")} />
                <span aria-hidden className={cx("absolute left-6 right-2 top-[11px] hidden h-0.5 sm:block", stage.state === "done" ? "bg-[#2f7d3a]" : "bg-[#e3e7e1]")} />
              </>
            ) : null}
            <span className={cx(
              "relative z-10 grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-bold",
              stage.state === "done" && "bg-[#17251d] text-white",
              stage.state === "current" && "bg-white text-[#14381f] ring-2 ring-[#2f7d3a]",
              stage.state === "todo" && "bg-white text-[#9aa49e] ring-2 ring-[#e3e7e1]",
            )}>
              {stage.state === "done" ? <Glyph d={ICON.check} className="h-3.5 w-3.5" /> : stage.state === "current" ? <span className="h-2 w-2 animate-pulse rounded-full bg-[#2f7d3a] motion-reduce:animate-none" /> : index + 1}
            </span>
            <span className="min-w-0 pr-2">
              <span className={cx("block text-[13px] font-semibold", stage.state === "todo" ? "text-[#7a857e]" : "text-[#111814]")}>{stage.title}</span>
              <span className="block text-[12px] text-[#6b7770]">{stage.detail}</span>
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-[#eceee9] pt-3">
        <span className="mr-1 text-[12px] font-medium text-[#6b7770]">We check</span>
        {["Brand safety", "Disclosure (#ad)", "Pricing & budget", "The brief"].map((item) => (
          <span key={item} className="inline-flex items-center gap-1 rounded-md bg-white px-2 py-1 text-[12px] font-medium text-[#3c4a42] ring-1 ring-[#e3e7e1]">
            <Glyph d={ICON.check} className="h-3 w-3 text-[#2f7d3a]" />{item}
          </span>
        ))}
      </div>
    </div>
  );
}

/** What's still missing from a draft, so "finish" has a clear meaning. */
function DraftProgress({ input, onEdit }: { input: CampaignInput; onEdit: () => void }) {
  const items = draftChecklist(input);
  const done = items.filter((item) => item.done).length;
  return (
    <div className="border-t border-[#eceee9] bg-[#fafbf9] px-4 py-4 sm:px-5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[13px] font-semibold text-[#111814]">Ready to submit</span>
        <span className="text-[12.5px] tabular-nums text-[#6b7770]">{done} of {items.length}</span>
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[#e6e9e4]" role="progressbar" aria-label="Draft completeness" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done}>
        <div className="h-full rounded-full bg-[#2f7d3a] transition-[width] duration-500" style={{ width: `${(done / items.length) * 100}%` }} />
      </div>
      <ul className="mt-3 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
        {items.map((item) => (
          <li key={item.label} className="flex items-center gap-2 text-[13px]">
            {item.done ? (
              <Glyph d={ICON.check} className="h-4 w-4 shrink-0 text-[#2f7d3a]" />
            ) : (
              <span className="grid h-4 w-4 shrink-0 place-items-center rounded-full border border-[#c9d1c7]" aria-hidden />
            )}
            {item.done ? <span className="text-[#5f6b64]">{item.label}</span> : (
              <button type="button" onClick={onEdit} className="text-left font-medium text-[#111814] underline-offset-4 hover:underline">{item.label}</button>
            )}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-[12px] text-[#7a857e]">Drafts stay private. Creators see nothing until you submit and we approve it.</p>
    </div>
  );
}

/** A template as one row, for when templates are secondary. */
function CompactTemplate({ template, onUse }: { template: CampaignTemplate; onUse: () => void }) {
  const input = templateInput(template.id)!;
  return (
    <li className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
      <div className="min-w-0">
        <div className="text-[14px] font-semibold text-[#111814]">{template.name}</div>
        <div className="text-[12.5px] text-[#6b7770]">{template.meta} · {pricing(input)} · {formatInrCompact(input.budgetINR)} budget</div>
      </div>
      <button type="button" onClick={onUse} className="inline-flex h-9 shrink-0 items-center justify-center rounded-[10px] border border-[#dde2db] bg-white px-3.5 text-[13px] font-semibold text-[#111814] hover:bg-[#f6f7f4]">Use template</button>
    </li>
  );
}

function InProgress({ campaign, onOpen }: { campaign: CampaignView; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen} className="flex w-full items-center justify-between gap-3 rounded-2xl border border-[#0f2d24]/[0.08] bg-white/80 px-4 py-3 text-left transition hover:-translate-y-px hover:border-[#0f2d24]/15 hover:bg-white">
        <span className="min-w-0">
          <span className="block truncate text-[14px] font-bold text-[#0f2d24]">{campaign.input.title}</span>
          <span className="block text-[12px] text-[#6b8577]">{formatInrCompact(campaign.input.budgetINR)} budget · {campaign.status === "draft" ? "Continue editing" : STATUS_LABELS[campaign.status]}</span>
        </span>
        <CampaignStatusBadge status={campaign.status} />
      </button>
    </li>
  );
}

function pricing(input: CampaignInput) {
  if (input.payModel === "cpm") return `${formatInr(input.cpmINR)} per 1K views`;
  if (input.payModel === "per_post") return `${formatInr(input.perPostINR)} per reel`;
  return `${formatInr(input.perPostINR)} + ${formatInr(input.cpmINR)} CPM`;
}

function TemplateCard({ template, recommended, onUse }: { template: CampaignTemplate; recommended: boolean; onUse: () => void }) {
  const input = templateInput(template.id)!;
  const forecast = forecastCampaign(input);
  const specs: Array<[string, string]> = [
    ["Pricing", pricing(input)],
    ["Budget", formatInrCompact(input.budgetINR)],
    ["Expected reach", `~${formatCount(forecast.views)} views`],
  ];
  return (
    <article aria-label={template.name} className={cx(
      "row-span-5 mb-4 grid grid-rows-subgrid gap-y-4 rounded-[14px] border bg-white p-5 transition-colors",
      recommended ? "border-[#2f7d3a] shadow-[0_0_0_1px_#2f7d3a]" : "border-[#e3e7e1] hover:border-[#c9d1c7]"
    )}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-[12px] font-medium text-[#6b7770]">{template.meta}</div>
          <h3 className="mt-0.5 text-[17px] font-semibold tracking-[-0.01em] text-[#111814]">{template.name}</h3>
        </div>
        {recommended ? <span className="shrink-0 rounded-md bg-[#eef6ec] px-2 py-0.5 text-[11.5px] font-semibold text-[#14381f]">Recommended</span> : null}
      </div>
      <p className="text-[13px] leading-5 text-[#5f6b64]">{template.pitch}</p>
      <dl className="self-start divide-y divide-[#eceee9] rounded-[10px] border border-[#eceee9] text-[13px]">
        {specs.map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-[#6b7770]">{label}</dt>
            <dd className="font-semibold tabular-nums text-[#111814]">{value}</dd>
          </div>
        ))}
      </dl>
      <ul className="space-y-1.5">
        {template.points.map((point) => (
          <li key={point} className="flex items-center gap-2 text-[13px] text-[#3c4a42]">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4 shrink-0 text-[#2f7d3a]" aria-hidden><path d="m5 10.5 3.2 3.2L15 7" /></svg>
            {point}
          </li>
        ))}
      </ul>
      <div className="self-end pt-1">
        <button
          type="button"
          onClick={onUse}
          className={cx(
            "inline-flex h-10 w-full items-center justify-center rounded-[10px] text-[14px] font-semibold transition",
            recommended ? "bg-[#17251d] text-white hover:bg-[#253a2d]" : "border border-[#dde2db] bg-white text-[#111814] hover:bg-[#f6f7f4]"
          )}
        >
          Use this template
        </button>
      </div>
    </article>
  );
}
