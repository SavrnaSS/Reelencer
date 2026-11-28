"use client";

import { useState } from "react";
import { apiFetch } from "@/lib/api/client";
import type { BrandView } from "@/lib/api/brandCampaigns";
import { cx } from "@/app/dashboard/dashboardUi";
import { BRAND_CATEGORIES, Eyebrow, Field, HeroTitle, LimeButton, SelectMenu, formatInr, inputClass, studio } from "./brandUi";
import { MIN_BUDGET_INR, MIN_CPM_INR } from "@/lib/brandCampaigns";
import LogoField from "./LogoField";

const BUDGETS = ["Under ₹50K", "₹50K–1L", "₹1–5L", "₹5–20L", "₹20L+"];

const STEPS = [
  ["Apply in a minute", "Tell us about your brand and who to contact. No account or card needed."],
  ["We review your brand", "A quick brand-safety check, usually within one working day."],
  ["Your account is created", "We email you a secure sign-in link. No password to remember."],
  ["Launch and track live", "Plan your first campaign in Brand Studio, then watch views and spend in real time."],
];

/** What brands get, stated plainly with the platform's real limits (see lib/brandCampaigns). */
const PROMISES = [
  { label: "Pricing", title: "Pay per view, per reel, or both", sub: `CPM from ${formatInr(MIN_CPM_INR)} per 1,000 verified views.` },
  { label: "Budget", title: "Spend stops at your budget", sub: `You only pay for approved work. Campaigns from ${formatInr(MIN_BUDGET_INR)}.` },
  { label: "Control", title: "Nothing posts without you", sub: "Approve every draft before it goes live." },
] as const;

/**
 * The brand profile editor for existing brands, and for everyone else the hero-style landing with the application
 * (or its status) in `applyPanel`.
 */
export default function BrandOnboarding({ existing, onSaved, preview, applyPanel }: {
  existing: BrandView | null; onSaved: (brand: BrandView) => void; preview: boolean; applyPanel?: React.ReactNode;
}) {
  const [form, setForm] = useState({
    companyName: existing?.companyName ?? "",
    website: existing?.website ?? "",
    category: existing?.category ?? "",
    contactName: existing?.contactName ?? "",
    phone: existing?.phone ?? "",
    logoUrl: existing?.logoUrl ?? "",
    monthlyBudget: existing?.monthlyBudget ?? "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const dirty = !!existing && (Object.keys(form) as Array<keyof typeof form>).some((key) => form[key] !== (existing[key] ?? ""));
  const set = (key: keyof typeof form) => (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm((f) => ({ ...f, [key]: event.target.value }));

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (form.companyName.trim().length < 2) { setError("Enter your brand name."); return; }
    if (logoBusy) { setError("Finish the logo first: upload it or cancel the crop."); return; }
    setSaving(true);
    setError(null);
    try {
      if (preview) {
        onSaved({ ...(existing ?? { id: "demo", status: "active", createdAt: new Date().toISOString() }), ...form } as BrandView);
        return;
      }
      const response = await apiFetch("/api/brand", { method: "POST", body: JSON.stringify(form) });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? "Couldn't save your brand profile.");
      onSaved(body.brand as BrandView);
      setSaved(body.logoSynced ? `Saved. Your new logo now shows on ${body.logoSynced} live gig${body.logoSynced === 1 ? "" : "s"}.` : "Saved.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't save your brand profile.");
    } finally {
      setSaving(false);
    }
  }

  const formCard = (
    <form onSubmit={save} className={cx(studio.glass, "rounded-[14px] p-4 min-[420px]:p-5 sm:p-7")}>
      <h2 className="text-[22px] font-extrabold tracking-[-0.02em] text-[#0b1914]">Brand details</h2>
      <p className="mt-1.5 max-w-[46ch] text-[13.5px] leading-5 text-[#7a8f84]">Shown to creators on every campaign you launch.</p>
      <div className="mt-5 grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <Field label="Logo" hint="Shown on every gig you publish. Square, at least 512px, looks sharpest.">
            <LogoField value={form.logoUrl} onChange={(url) => { setForm((f) => ({ ...f, logoUrl: url })); setSaved(null); }} brandName={form.companyName} preview={preview} onBusyChange={setLogoBusy} />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label="Brand name" htmlFor="b-name">
            <input id="b-name" className={inputClass} value={form.companyName} onChange={set("companyName")} maxLength={120} placeholder="e.g. Lumi Naturals" required autoComplete="organization" />
          </Field>
        </div>
        <Field label="Website" htmlFor="b-web">
          <input id="b-web" className={inputClass} value={form.website} onChange={set("website")} maxLength={300} placeholder="https://yourbrand.com" inputMode="url" />
        </Field>
        <Field label="Category" htmlFor="b-cat">
          <SelectMenu id="b-cat" value={form.category} onChange={(v) => setForm((f) => ({ ...f, category: v }))} options={BRAND_CATEGORIES} placeholder="Choose a category" searchable searchPlaceholder="Search categories" />
        </Field>
        <Field label="Your name" htmlFor="b-contact">
          <input id="b-contact" className={inputClass} value={form.contactName} onChange={set("contactName")} maxLength={120} autoComplete="name" placeholder="Who should we talk to?" />
        </Field>
        <Field label="Phone (optional)" htmlFor="b-phone">
          <input id="b-phone" className={inputClass} value={form.phone} onChange={set("phone")} maxLength={30} inputMode="tel" autoComplete="tel" placeholder="+91" />
        </Field>
        <Field label="Monthly creator budget" htmlFor="b-budget">
          <SelectMenu id="b-budget" value={form.monthlyBudget} onChange={(v) => setForm((f) => ({ ...f, monthlyBudget: v }))} options={BUDGETS.map((b) => ({ value: b, label: b }))} placeholder="Choose a range" />
        </Field>
      </div>
      {error ? <p className="mt-4 rounded-xl bg-[#fdf2f1] px-3 py-2 text-[13px] font-medium text-[#b42318]" role="alert">{error}</p> : null}
      <div className="mt-6 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:gap-4">
        <LimeButton type="submit" disabled={saving || logoBusy} className="w-full sm:w-auto">
          {saving ? "Saving…" : "Save changes"}
        </LimeButton>
        {saved && !dirty ? <span className="text-[13px] font-medium text-[#2f7d3a]" role="status">{saved}</span> : dirty ? <span className="text-[13px] text-[#7a8f84]">You have unsaved changes.</span> : null}
      </div>
    </form>
  );

  if (existing) {
    return (
      <div className="mx-auto max-w-3xl space-y-6">
        <div>
          <Eyebrow>Brand profile</Eyebrow>
          <HeroTitle className="mt-4" before="How creators" accent="see you." />
        </div>
        {formCard}
      </div>
    );
  }

  return (
    <div className="space-y-12 lg:space-y-16">
      {/* Phones: headline, then the form, then the proof. Desktop: copy left, form right, like the homepage hero. */}
      <section className="grid gap-7 lg:grid-cols-[minmax(0,1.02fr)_minmax(0,0.98fr)] lg:grid-rows-[auto_1fr] lg:gap-x-14 lg:gap-y-8">
        <div className="min-w-0 lg:col-start-1 lg:row-start-1 lg:self-end">
          <Eyebrow>For brands · Apply in a minute</Eyebrow>
          <h1 className={cx(studio.serif, "mt-4 text-[2.15rem] font-bold leading-[1.05] text-[#0f2d24] min-[420px]:text-[2.5rem] sm:mt-5 sm:text-[2.9rem] xl:text-[3.25rem]")}>
            Launch creator <span className="italic text-[#1f8a4c]">campaigns</span> yourself,{" "}
            <span className="relative inline-block pb-1.5">
              <span className={studio.accent}>tracked live.</span>
              <svg aria-hidden viewBox="0 0 300 14" preserveAspectRatio="none" className={cx(studio.underline, "absolute -bottom-0.5 left-0 h-[0.24em] w-full text-[#8fe05f]")}>
                <path d="M3 10C60 3.5 150 1.5 297 7" fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round" pathLength={1} />
              </svg>
            </span>
          </h1>
          <p className="mt-4 max-w-[36rem] text-[15px] font-medium leading-[1.6] text-[#557063] sm:mt-5 sm:text-[1.05rem] sm:leading-[1.65]">
            Scale sales through creators, <span className="text-[#0f2d24]">not ad spend.</span> One brief, a budget that hard-stops, and vetted creators posting it from their own accounts.
          </p>
        </div>

        <div className="min-w-0 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-center">
          {applyPanel}
        </div>

        <div id="why-reelencer" className="min-w-0 scroll-mt-28 lg:col-start-1 lg:row-start-2">
          <dl className="max-w-[32rem] divide-y divide-[#0f2d24]/[0.08] border-t border-[#0f2d24]/[0.08]">
            {PROMISES.map(({ label, title, sub }) => (
              <div key={label} className="grid grid-cols-[4.75rem_minmax(0,1fr)] items-baseline gap-x-4 py-3.5 sm:grid-cols-[5.5rem_minmax(0,1fr)]">
                <dt className="text-[10.5px] font-bold uppercase tracking-[0.16em] text-[#2f7d3a]">{label}</dt>
                <dd className="min-w-0">
                  <span className="block text-[15px] font-bold leading-snug text-[#0f2d24]">{title}</span>
                  <span className="mt-0.5 block text-pretty text-[13px] leading-5 text-[#6b8577]">{sub}</span>
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </section>

      <section aria-labelledby="how-it-works" className="scroll-mt-28">
        <h2 id="how-it-works" className="text-[20px] font-semibold tracking-[-0.01em] text-[#111814] sm:text-[22px]">How it works</h2>
        <ol className="mt-5 grid gap-2.5 sm:mt-7 sm:grid-cols-2 sm:gap-3 lg:grid-cols-4">
          {STEPS.map(([title, body], index) => (
            <li key={title} className={cx(studio.glass, "flex gap-3.5 rounded-[14px] p-4 sm:block sm:p-5")}>
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#17251d] text-white text-[13px] font-black text-[#0b1914]">{index + 1}</span>
              <div className="min-w-0 sm:mt-3">
                <div className="text-[15px] font-bold">{title}</div>
                <p className="mt-0.5 text-[13px] leading-5 text-[#557063] sm:mt-1">{body}</p>
              </div>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
