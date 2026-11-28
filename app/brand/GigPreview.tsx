"use client";

import { useEffect, useMemo, useState } from "react";
import { cx } from "@/app/dashboard/dashboardUi";
import CompanyLogo from "@/app/dashboard/CompanyLogo";
import { gigLogoUrl } from "@/lib/gigLogo";
import { PLATFORM_FEE_RATE, campaignGigRow, creatorPayLine, creatorRate, postCost, type CampaignInput } from "@/lib/brandCampaigns";
import type { BrandView } from "@/lib/api/brandCampaigns";
import { formatCount, formatInr } from "./brandUi";
import studio from "./brandStudio.module.css";

/** What creators read: the brief, and the plain requirement lines (settings lines like Meta:: are never shown). */
function readGig(requirements: string[]) {
  const brief = requirements.find((line) => line.toLowerCase().startsWith("brief::"))?.replace(/^brief::/i, "").trim() ?? "";
  const lines = requirements.filter((line) => !/^(brief|meta|media|sample|account)::/i.test(line));
  return { brief, lines };
}

const EXAMPLE_VIEWS = [5_000, 25_000, 1_00_000];

/**
 * "Preview as creator": the campaign rendered the way it appears in a creator's Find tab once it's live, built from the
 * same gig row the platform publishes (creator rates after the platform fee, the final requirement lines).
 */
export default function GigPreview({ open, onClose, input, brand, feeRate = PLATFORM_FEE_RATE }: {
  open: boolean; onClose: () => void; input: CampaignInput; brand: BrandView; feeRate?: number;
}) {
  const [device, setDevice] = useState<"phone" | "desktop">("phone");
  const gig = useMemo(() => campaignGigRow(input, brand, feeRate), [brand, feeRate, input]);
  const { brief, lines } = useMemo(() => readGig(gig.requirements), [gig.requirements]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = previous; };
  }, [onClose, open]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-[#0b1914]/40 backdrop-blur-[2px] sm:items-center sm:p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-labelledby="gig-preview-title" className={cx(studio.menuIn, "flex max-h-[94vh] w-full flex-col overflow-hidden rounded-t-[18px] bg-[#f6f7f4] shadow-[0_40px_80px_-24px_rgba(15,45,36,0.55)] sm:max-w-5xl sm:rounded-[18px]")}>
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[#e3e7e1] bg-white px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2 id="gig-preview-title" className="text-[15px] font-semibold text-[#111814]">Creator preview</h2>
            <p className="truncate text-[12.5px] text-[#6b7770]">How “{input.title || "Untitled campaign"}” appears in creators&apos; Find tab once it&apos;s live.</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <div role="radiogroup" aria-label="Device" className="hidden items-center gap-0.5 rounded-[10px] bg-[#eceee9] p-1 md:inline-flex">
              {(["phone", "desktop"] as const).map((d) => (
                <button key={d} type="button" role="radio" aria-checked={device === d} onClick={() => setDevice(d)} className={cx("h-8 rounded-[7px] px-3 text-[12.5px] font-semibold capitalize transition", device === d ? "bg-white text-[#111814] shadow-[0_1px_2px_rgba(16,28,20,0.1)]" : "text-[#5f6b64] hover:text-[#111814]")}>
                  {d}
                </button>
              ))}
            </div>
            <button type="button" onClick={onClose} aria-label="Close preview" className="grid h-9 w-9 place-items-center rounded-[10px] text-[20px] text-[#5f6b64] hover:bg-[#f2f4f1]">×</button>
          </div>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-6 sm:py-6">
          <div className={cx("mx-auto", device === "phone" ? "md:max-w-[390px]" : "md:max-w-none")}>
            <div className={cx(device === "phone" && "md:rounded-[30px] md:border-[10px] md:border-[#17251d] md:bg-[#f3f4f1] md:p-3 md:shadow-[0_24px_60px_-28px_rgba(15,45,36,0.6)]")}>
              <div className={cx("grid gap-4", device === "desktop" && "md:grid-cols-[minmax(0,1fr)_320px] md:items-start")}>
                <div className="space-y-4">
                  <ListingCard gig={gig} />
                  <Details brief={brief} lines={lines} />
                  <SampleStrip samples={input.samples} company={gig.company} />
                </div>
                <EarningsCard input={input} gig={gig} feeRate={feeRate} />
              </div>
            </div>
          </div>
        </div>

        <footer className="flex shrink-0 flex-col gap-2 border-t border-[#e3e7e1] bg-white px-4 py-3 text-[12.5px] text-[#6b7770] sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <span>Rates shown are what creators earn, after the {Math.round(feeRate * 100)}% platform fee. Settings like your budget stay private.</span>
          <button type="button" onClick={onClose} className="inline-flex h-9 shrink-0 items-center justify-center rounded-[10px] border border-[#dde2db] bg-white px-3.5 font-semibold text-[#111814] hover:bg-[#f6f7f4]">Done</button>
        </footer>
      </div>
    </div>
  );
}

type GigRow = ReturnType<typeof campaignGigRow>;

/** The stored payout ("₹1200") as creators read it ("₹1,200"). */
function displayAmount(payout: string) {
  const value = Number(payout.replace(/[^0-9.]/g, ""));
  return Number.isFinite(value) && value > 0 ? formatInr(value) : payout;
}

function payoutUnit(gig: GigRow) {
  return gig.payout_type === "Per 1k Views" ? "per 1K views" : "per approved reel";
}

/** The card a creator sees in the gig feed. */
function ListingCard({ gig }: { gig: GigRow }) {
  return (
    <article className="rounded-[14px] border border-[#e3e5e1] bg-white p-4 shadow-[0_1px_2px_rgba(26,32,28,0.06)]">
      <div className="flex items-start gap-3">
        <CompanyLogo company={gig.company} logo={gigLogoUrl(gig.requirements)} className="grid h-11 w-11 place-items-center rounded-xl bg-[#e5efe2] text-[13px] font-semibold text-[#14381f]" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[#616a64]">
            <span className="truncate">{gig.company}</span>
            <svg viewBox="0 0 20 20" className="h-3.5 w-3.5 shrink-0 text-[#2e7d4f]" fill="currentColor" aria-label="Verified brand"><path d="M10 1.5 12.4 3l2.8-.2.9 2.7 2.3 1.6-.9 2.7.9 2.7-2.3 1.6-.9 2.7-2.8-.2L10 18.5 7.6 17l-2.8.2-.9-2.7-2.3-1.6.9-2.7-.9-2.7 2.3-1.6.9-2.7 2.8.2Zm-1.2 11.3 5-5-1.1-1.1-3.9 3.9-1.8-1.8-1.1 1.1Z" /></svg>
          </div>
          <h3 className="mt-0.5 text-[16px] font-semibold leading-snug text-[#1a201c]">{gig.title || "Untitled campaign"}</h3>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-baseline gap-x-1.5">
        <span className="text-[22px] font-semibold tabular-nums text-[#1a201c]">{displayAmount(gig.payout)}</span>
        <span className="text-[12.5px] font-medium text-[#616a64]">{payoutUnit(gig)}</span>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5 text-[12px]">
        {[gig.platform, gig.workload, gig.location, "Content posting"].filter(Boolean).map((chip) => (
          <span key={chip} className="rounded-full bg-[#f1f3f0] px-2.5 py-1 font-medium text-[#4b544e]">{chip}</span>
        ))}
      </div>
      <button type="button" disabled className="mt-4 inline-flex h-10 w-full cursor-not-allowed items-center justify-center rounded-lg bg-[#1f2b24] text-[13.5px] font-semibold text-white opacity-90">
        Apply now
      </button>
    </article>
  );
}

function Details({ brief, lines }: { brief: string; lines: string[] }) {
  return (
    <section className="rounded-[14px] border border-[#e3e5e1] bg-white p-4 shadow-[0_1px_2px_rgba(26,32,28,0.06)]">
      <h4 className="text-[14px] font-semibold text-[#1a201c]">About this gig</h4>
      {brief ? (
        <p className="mt-2 whitespace-pre-line text-[13.5px] leading-6 text-[#3c4a42]">{brief}</p>
      ) : (
        <p className="mt-2 rounded-lg bg-[#fdf6e0] px-3 py-2 text-[13px] text-[#6b4a05]">No description yet. Creators apply more often when they know what to make; add one in the Gig step.</p>
      )}
      {lines.length ? (
        <>
          <h4 className="mt-5 text-[14px] font-semibold text-[#1a201c]">Requirements</h4>
          <ul className="mt-2 space-y-2">
            {lines.map((line) => (
              <li key={line} className="flex gap-2.5 text-[13.5px] leading-5 text-[#3c4a42]">
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 h-4 w-4 shrink-0 text-[#2e7d4f]" aria-hidden><path d="m5 10.5 3.2 3.2L15 7" /></svg>
                {line}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

/** "See the work": the sample videos, as on the live gig page. */
function SampleStrip({ samples, company }: { samples: CampaignInput["samples"]; company: string }) {
  if (!samples.length) return null;
  return (
    <section className="rounded-[14px] border border-[#e3e5e1] bg-white p-4 shadow-[0_1px_2px_rgba(26,32,28,0.06)]">
      <div className="flex items-center gap-2">
        <h4 className="text-[14px] font-semibold text-[#1a201c]">See the work</h4>
        <span className="rounded-full bg-[#eef6ec] px-2 py-0.5 text-[11.5px] font-semibold text-[#2e7d4f]">{samples.length} sample{samples.length === 1 ? "" : "s"}</span>
      </div>
      <p className="mt-1 text-[12.5px] text-[#6b7770]">Examples of the reels {company} is looking for.</p>
      <div className="-mx-1 mt-3 flex snap-x gap-2.5 overflow-x-auto px-1 pb-1 [scrollbar-width:none]">
        {samples.map((sample) => (
          <video key={sample.url} src={sample.url} poster={sample.poster} muted playsInline controls preload="metadata" className="aspect-[9/16] w-[46%] max-w-[180px] shrink-0 snap-start rounded-xl bg-[#17251d] object-cover" />
        ))}
      </div>
    </section>
  );
}

/** What a creator would earn per reel at a few view counts, at their rates after the fee, computed like the real payout. */
function EarningsCard({ input, gig, feeRate }: { input: CampaignInput; gig: GigRow; feeRate: number }) {
  const creatorPricing = {
    payModel: input.payModel,
    cpmINR: creatorRate(input.cpmINR, feeRate),
    perPostINR: creatorRate(input.perPostINR, feeRate),
    minViews: input.minViews,
  };
  const examples = input.payModel === "per_post" ? [0] : input.payModel === "hybrid" ? [Math.round(input.minViews / 2), input.minViews * 2, input.minViews * 5] : EXAMPLE_VIEWS;
  return (
    <aside className="rounded-[14px] border border-[#e3e5e1] bg-white p-4 shadow-[0_1px_2px_rgba(26,32,28,0.06)]">
      <h4 className="text-[14px] font-semibold text-[#1a201c]">How you earn</h4>
      <p className="mt-1 text-[12.5px] leading-5 text-[#616a64]">{creatorPayLine(input, feeRate)}. {gig.workload}.</p>
      <dl className="mt-3 divide-y divide-[#eceee9] rounded-[10px] border border-[#eceee9] text-[13px]">
        {examples.map((views) => (
          <div key={views} className="flex items-center justify-between gap-3 px-3 py-2">
            <dt className="text-[#616a64]">{input.payModel === "per_post" ? "Each approved reel" : `A reel with ${formatCount(views)} views`}</dt>
            <dd className="font-semibold tabular-nums text-[#1a201c]">{formatInr(postCost(views, creatorPricing))}</dd>
          </div>
        ))}
      </dl>
      {input.payModel === "hybrid" ? (
        <p className="mt-2 text-[12px] text-[#7a827c]">The base is applied by our team once you&apos;re accepted, as with our Premium plan.</p>
      ) : null}
      <p className="mt-3 text-[12px] leading-5 text-[#7a827c]">Paid to your bank after the reel is approved. Views are verified from the public link.</p>
    </aside>
  );
}
