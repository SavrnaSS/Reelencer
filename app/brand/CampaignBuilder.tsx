"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { apiFetch } from "@/lib/api/client";
import { Button, Card, cx, formatRelative } from "@/app/dashboard/dashboardUi";
import { useToast } from "./toast";
import GigPreview from "./GigPreview";
import type { BrandView, CampaignView } from "@/lib/api/brandCampaigns";
import {
  CADENCES, DEFAULT_BRAND_CPM_INR, DEFAULT_VIEWS_PER_POST, MIN_BUDGET_INR, MIN_CPM_INR, MIN_PER_POST_INR, OFFERED_PAY_MODELS, PAY_MODELS, PLATFORMS,
  PLATFORM_FEE_RATE, STANDARD_CREATOR_CPM_INR, STANDARD_PLAN, brandPriceFor, campaignInputSchema, creatorPayLine, creatorRate, emptyCampaignInput,
  forecastCampaign, workloadLabel, type CampaignInput,
} from "@/lib/brandCampaigns";
import { AmountField, Eyebrow, Field, HeroTitle, LimeButton, LineList, formatCount, formatInr, formatInrCompact, inputClass, studio, textareaClass } from "./brandUi";
import { GigSampleVideosField } from "@/app/addgigs/GigSampleVideosField";
import { supabase } from "@/lib/supabaseClient";
import { MAX_GIG_SAMPLES } from "@/lib/gigSamples";

// The same settings the admin gig form uses for a Content Posting gig, in the order creators read them on the gig page.
const STEPS = [
  { id: "gig", label: "Gig", fields: ["title", "platforms", "brief"] },
  { id: "pay", label: "Payout & budget", fields: ["payModel", "cpmINR", "perPostINR", "minViews", "budgetINR"] },
  { id: "creators", label: "Creators", fields: ["targetCreators", "reelsPerCreator", "cadence", "establishedOnly", "askForPitch", "accountInstructions"] },
  { id: "work", label: "Requirements", fields: ["requirements", "samples"] },
  { id: "review", label: "Review", fields: [] },
] as const;

const MIN_DESCRIPTION = 30;

const BUDGET_PRESETS = [10_000, 20_000, 50_000, 1_00_000, 2_50_000];

/** Empty list rows are UI only; never save them. */
function clean(input: CampaignInput): CampaignInput {
  const tidy = (list: string[]) => list.map((s) => s.trim()).filter(Boolean);
  return { ...input, requirements: tidy(input.requirements), hooks: tidy(input.hooks), dos: tidy(input.dos), donts: tidy(input.donts), referenceUrls: tidy(input.referenceUrls) };
}

/** The builder's number fields: the shared touch-friendly amount field (grouping, unit, − / +, no spinners). */
type StoredDraft = { form: CampaignInput; at: string };
const DRAFT_KEY = "reelencer:brand:builder-draft";

function readStoredDraft(): StoredDraft | null {
  if (typeof window === "undefined") return null;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DRAFT_KEY) ?? "null") as StoredDraft | null;
    if (!parsed?.form || !parsed.at) return null;
    // Old drafts aren't worth offering back.
    if (Date.now() - new Date(parsed.at).getTime() > 14 * 86_400_000) return null;
    return { form: { ...emptyCampaignInput(), ...parsed.form }, at: parsed.at };
  } catch {
    return null;
  }
}
function writeStoredDraft(form: CampaignInput) {
  try { window.localStorage.setItem(DRAFT_KEY, JSON.stringify({ form, at: new Date().toISOString() })); } catch { /* Autosave is best effort. */ }
}
function clearStoredDraft() {
  try { window.localStorage.removeItem(DRAFT_KEY); } catch { /* Nothing to clear. */ }
}

const CREATOR_CPM_PRESETS = [25, STANDARD_CREATOR_CPM_INR, 75];

/** An on/off setting as one row of a bordered list. */
function SwitchRow({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className="flex w-full items-start justify-between gap-4 px-3.5 py-3 text-left transition-colors hover:bg-[#fafbf9] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2f7d3a]/50">
      <span className="min-w-0">
        <span className="block text-[13.5px] font-semibold text-[#111814]">{label}</span>
        <span className="mt-0.5 block text-[12.5px] leading-5 text-[#6b7770]">{hint}</span>
      </span>
      <span aria-hidden className={cx("mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors", checked ? "bg-[#2f7d3a]" : "bg-[#d5dbd3]")}>
        <span className={cx("h-4 w-4 rounded-full bg-white shadow-[0_1px_2px_rgba(16,28,20,0.25)] transition-transform", checked && "translate-x-4")} />
      </span>
    </button>
  );
}

function NumberInput({ id, value, onChange, prefix, suffix, min = 0, step = 1, placeholder }: { id: string; value: number | null; onChange: (v: number | null) => void; prefix?: string; suffix?: string; min?: number; step?: number; placeholder?: string }) {
  return <AmountField id={id} value={value} onChange={onChange} prefix={prefix ?? ""} unit={suffix} min={min} step={step} placeholder={placeholder} allowEmpty={placeholder !== undefined} decimals={prefix === "₹"} />;
}

type Option<T extends string> = { id: T; title: string; hint: string; tag?: string };

/**
 * A single-choice list in one bordered group: compact rows with a plain radio, the label, and a one-line description.
 * Arrow keys move between options (one tab stop for the group), like a native radio group.
 */
function OptionList<T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (value: T) => void; options: Array<Option<T>> }) {
  const move = (event: React.KeyboardEvent, index: number) => {
    const delta = event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    const next = options[(index + delta + options.length) % options.length];
    onChange(next.id);
    (event.currentTarget.parentElement?.querySelector(`[data-option="${next.id}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div>
      <div id={`${label}-label`} className="text-[13px] font-semibold text-[#111814]">{label}</div>
      <div role="radiogroup" aria-labelledby={`${label}-label`} className="mt-2 divide-y divide-[#eceee9] overflow-hidden rounded-xl border border-[#dde2db] bg-white">
        {options.map((option, index) => {
          const on = option.id === value;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={on}
              data-option={option.id}
              tabIndex={on ? 0 : -1}
              onClick={() => onChange(option.id)}
              onKeyDown={(event) => move(event, index)}
              className={cx(
                "relative flex w-full items-start gap-3 px-3.5 py-2.5 text-left transition-colors focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2f7d3a]/50",
                on ? "bg-[#f4f8f2]" : "hover:bg-[#fafbf9]"
              )}
            >
              {on ? <span aria-hidden className="absolute inset-y-0 left-0 w-[3px] bg-[#2f7d3a]" /> : null}
              <span aria-hidden className={cx("mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded-full border transition", on ? "border-[#2f7d3a] bg-[#2f7d3a]" : "border-[#b9c2bb] bg-white")}>
                {on ? <span className="h-1.5 w-1.5 rounded-full bg-white" /> : null}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className="text-[13.5px] font-semibold text-[#111814]">{option.title}</span>
                  {option.tag ? <span className="rounded bg-[#eef1ec] px-1.5 py-px text-[10.5px] font-semibold text-[#4b5a51]">{option.tag}</span> : null}
                </span>
                <span className="mt-0.5 block text-[12.5px] leading-5 text-[#6b7770]">{option.hint}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default function CampaignBuilder({ brand, existing, initial, onSaved, onCancel, preview }: {
  brand: BrandView; existing?: CampaignView; initial?: CampaignInput | null; onSaved: (campaign: CampaignView) => void; onCancel: () => void; preview: boolean;
}) {
  const startingForm = useMemo(() => existing?.input ?? initial ?? emptyCampaignInput(), [existing, initial]);
  const [form, setForm] = useState<CampaignInput>(startingForm);
  const notify = useToast();
  // New campaigns autosave on this device, so a closed tab or a lost connection never loses the work.
  const [restorable, setRestorable] = useState<StoredDraft | null>(() => (existing ? null : readStoredDraft()));
  const dirty = JSON.stringify(form) !== JSON.stringify(startingForm);
  const savedRef = useRef(false);
  const [step, setStep] = useState(0);
  const [viewsPerPost, setViewsPerPost] = useState(DEFAULT_VIEWS_PER_POST);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<null | "draft" | "submit">(null);
  const [serverError, setServerError] = useState<string | null>(null);
  const [busyUploading, setBusyUploading] = useState(false);

  const set = <K extends keyof CampaignInput>(key: K, value: CampaignInput[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => { const { [key]: _drop, ...rest } = e; void _drop; return rest; });
  };
  const num = (key: "cpmINR" | "perPostINR" | "budgetINR" | "minViews" | "targetCreators") => (v: number | null) => set(key, (v ?? 0) as CampaignInput[typeof key]);

  const forecast = useMemo(() => forecastCampaign(form, viewsPerPost), [form, viewsPerPost]);
  const usesCpm = form.payModel !== "per_post";
  const usesFee = form.payModel !== "cpm";

  /** Checks every step up to `upTo`. A gig needs a description before it moves on or is submitted; drafts can skip it. */
  function validate(upTo: number, requireDescription = true) {
    const parsed = campaignInputSchema.safeParse(clean(form));
    const relevant = new Set<string>(STEPS.slice(0, upTo + 1).flatMap((s) => [...s.fields]));
    const next: Record<string, string> = {};
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? "");
        if (relevant.has(key) && !next[key]) next[key] = issue.message;
      }
    }
    if (requireDescription && relevant.has("brief") && !next.brief && form.brief.trim().length < MIN_DESCRIPTION) {
      next.brief = form.brief.trim() ? `Add a little more detail (at least ${MIN_DESCRIPTION} characters).` : "Describe the reel you want creators to make.";
    }
    if (busyUploading && relevant.has("samples")) next.samples = "Wait for the sample videos to finish uploading.";
    setErrors(next);
    if (Object.keys(next).length) {
      const first = STEPS.findIndex((s) => s.fields.some((f) => next[f]));
      if (first >= 0 && first !== step) setStep(first);
      return false;
    }
    return true;
  }

  async function save(submit: boolean) {
    // Drafts are stored with the same rules as submissions, so both check every step (the defaults already pass).
    if (!validate(STEPS.length - 1, submit)) return;
    setSaving(submit ? "submit" : "draft");
    setServerError(null);
    try {
      if (preview) {
        const now = new Date().toISOString();
        savedRef.current = true;
        clearStoredDraft();
        notify(submit ? "Submitted for review. We'll email you when it's live." : "Draft saved.");
        onSaved({
          ...(existing ?? { id: `demo-${Date.now()}`, fundingStatus: "unfunded", gigId: null, reviewNote: "", platformFeeRate: PLATFORM_FEE_RATE, launchedAt: null, endedAt: null, createdAt: now, summary: null }),
          status: submit ? "in_review" : "draft", submittedAt: submit ? now : null, updatedAt: now, input: clean(form),
        } as CampaignView);
        return;
      }
      const response = existing
        ? await apiFetch("/api/brand/campaigns", { method: "PATCH", body: JSON.stringify({ id: existing.id, action: submit ? "submit" : "save", campaign: clean(form) }) })
        : await apiFetch("/api/brand/campaigns", { method: "POST", body: JSON.stringify({ campaign: clean(form), submit }) });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? "Couldn't save the campaign.");
      savedRef.current = true;
      if (!existing) clearStoredDraft();
      notify(submit ? "Submitted for review. We'll email you when it's live." : "Draft saved.");
      onSaved(body.campaign as CampaignView);
    } catch (cause) {
      setServerError(cause instanceof Error ? cause.message : "Couldn't save the campaign.");
    } finally {
      setSaving(null);
    }
  }

  const next = () => { if (validate(step)) setStep((s) => Math.min(STEPS.length - 1, s + 1)); };

  useEffect(() => {
    if (existing || !dirty || savedRef.current) return;
    const timer = window.setTimeout(() => writeStoredDraft(form), 600);
    return () => window.clearTimeout(timer);
  }, [dirty, existing, form]);

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { if (!savedRef.current) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  // ⌘/Ctrl + Enter: next step, or submit on the last one.
  const onShortcut = (event: React.KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.key !== "Enter") return;
    event.preventDefault();
    if (step < STEPS.length - 1) next(); else void save(true);
  };

  return (
    <div className="space-y-4 sm:space-y-5" onKeyDown={onShortcut}>
      {restorable ? (
        <div className="flex flex-col gap-3 rounded-2xl border border-[#cfe7c2] bg-[#f3f8f1] px-4 py-3 sm:flex-row sm:items-center sm:justify-between" role="status">
          <p className="text-[13px] text-[#14381f]">
            <span className="font-bold">Pick up where you left off?</span> You have an unsaved campaign{restorable.form.title ? ` (“${restorable.form.title}”)` : ""} from {formatRelative(restorable.at).toLowerCase()}.
          </p>
          <div className="flex shrink-0 gap-2">
            <Button size="sm" variant="primary" onClick={() => { setForm(restorable.form); setRestorable(null); notify("Draft restored.", { tone: "info" }); }}>Restore</Button>
            <Button size="sm" onClick={() => { clearStoredDraft(); setRestorable(null); }}>Discard</Button>
          </div>
        </div>
      ) : null}
      <div>
        <div className="flex items-center justify-between gap-3">
          <button type="button" onClick={onCancel} className="text-[12.5px] font-semibold text-[#2b5d4a] hover:underline">← {existing ? "Back to campaign" : "Campaigns"}</button>
          <Button size="sm" onClick={() => void save(false)} disabled={!!saving || form.title.trim().length < 3}>{saving === "draft" ? "Saving…" : "Save draft"}</Button>
        </div>
        {existing ? (
          <HeroTitle className="mt-2" before="Edit" accent={existing.input.title} />
        ) : (
          <>
            <Eyebrow className="mt-3">New campaign</Eyebrow>
            <HeroTitle className="mt-3" before="Launch a" accent="creator campaign" />
          </>
        )}
        {existing?.reviewNote ? (
          <p className="mt-3 rounded-2xl border border-[#f1c9c4] bg-[#fdf2f1] px-3.5 py-2.5 text-[13px] text-[#8e1f1a]"><strong>Reviewer note:</strong> {existing.reviewNote}</p>
        ) : null}
      </div>

      {/* Phones: a compact progress line instead of five tabs. */}
      <div className={cx(studio.glass, "rounded-2xl px-4 py-3 md:hidden")}>
        <div className="flex items-center justify-between text-[12.5px]">
          <span className="font-bold text-[#0f2d24]">Step {step + 1} of {STEPS.length} · {STEPS[step].label}</span>
          {step < STEPS.length - 1 ? <span className="text-[#557063]">Next: {STEPS[step + 1].label}</span> : null}
        </div>
        <div className="mt-2 grid gap-1" style={{ gridTemplateColumns: `repeat(${STEPS.length}, minmax(0, 1fr))` }}>
          {STEPS.map((s, index) => (
            <button
              key={s.id}
              type="button"
              aria-label={`Go to ${s.label}`}
              onClick={() => { if (index <= step || validate(index - 1)) setStep(index); }}
              className={cx("h-1.5 rounded-full transition", index <= step ? "bg-[#2f7d3a]" : "bg-[#0f2d24]/10", s.fields.some((f) => errors[f]) && "bg-[#d03b3b]")}
            />
          ))}
        </div>
      </div>

      <ol className={cx(studio.glass, "hidden gap-1 rounded-[12px] p-1 md:flex")} aria-label="Campaign steps">
        {STEPS.map((s, index) => {
          const hasError = s.fields.some((f) => errors[f]);
          return (
            <li key={s.id} className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => { if (index <= step || validate(index - 1)) setStep(index); }}
                aria-current={index === step ? "step" : undefined}
                className={cx(
                  "flex w-full items-center justify-center gap-2 rounded-[9px] px-3 py-2 text-[12.5px] font-semibold transition",
                  index === step ? "bg-[#17251d] text-white" : index < step ? "text-[#14381f] hover:bg-[#eef6ec]" : "text-[#557063] hover:bg-[#0f2d24]/[0.04]"
                )}
              >
                <span className={cx("flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px]", index === step ? "bg-white/20 text-white" : hasError ? "bg-[#fde4e1] text-[#b42318]" : index < step ? "bg-[#e3f1df] text-[#1f5131]" : "bg-[#eef0ed]")}>
                  {index < step && !hasError ? "✓" : index + 1}
                </span>
                {s.label}
              </button>
            </li>
          );
        })}
      </ol>

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="p-4 min-[420px]:p-5 sm:p-6">
          <MobileForecast form={form} forecast={forecast} />
          {step === 0 && (
            <div className="space-y-5">
              <Field label="Gig title" hint="What creators see in the gig list. Say what the reel is, e.g. “Record an indoor reaction video using our app”." error={errors.title} htmlFor="c-title">
                <input id="c-title" className={inputClass} value={form.title} maxLength={120} onChange={(e) => set("title", e.target.value)} placeholder="e.g. Show your morning routine with Glow Serum" />
              </Field>
              <Field label="Platform" hint="Creators post from their own account on this platform." error={errors.platforms}>
                <div role="radiogroup" aria-label="Platform" className="flex flex-wrap gap-1.5">
                  {PLATFORMS.map((p) => {
                    const on = form.platforms[0] === p;
                    return (
                      <button key={p} type="button" role="radio" aria-checked={on} onClick={() => set("platforms", [p])} className={cx("h-9 rounded-[10px] border px-3.5 text-[13px] font-semibold transition active:scale-[0.97]", on ? "border-[#2f7d3a] bg-[#eef6ec] text-[#14381f]" : "border-[#dde2db] bg-white text-[#3c4a42] hover:border-[#c4ccc2]")}>
                        {p}
                      </button>
                    );
                  })}
                </div>
              </Field>
              <div className="grid gap-2 rounded-xl border border-[#e3e7e1] bg-[#fafbf9] p-3 text-[12.5px] text-[#3c4a42] sm:grid-cols-2">
                <div><span className="text-[#7a827c]">Project type</span><div className="font-semibold text-[#111814]">Content Posting</div></div>
                <div><span className="text-[#7a827c]">Location</span><div className="font-semibold text-[#111814]">Remote</div></div>
              </div>
              <Field label="Description" hint="What should the reel show? This is the brief at the top of the gig page." error={errors.brief} htmlFor="c-brief">
                <textarea id="c-brief" className={textareaClass} rows={6} maxLength={6000} value={form.brief} onChange={(e) => set("brief", e.target.value)} placeholder={"Record a short reel showing how you use our app in your day.\nKeep it casual and real. Mention the offer and the link in your bio."} />
              </Field>
            </div>
          )}

          {step === 1 && (
            <div className="space-y-5">
              <OptionList
                label="Payout type"
                value={form.payModel}
                onChange={(id) => {
                  set("payModel", id);
                  if (id !== "per_post" && form.cpmINR < MIN_CPM_INR) set("cpmINR", DEFAULT_BRAND_CPM_INR);
                  if (id === "per_post" && form.perPostINR < MIN_PER_POST_INR) set("perPostINR", 600);
                  if (id === "hybrid") {
                    if (form.perPostINR < MIN_PER_POST_INR) set("perPostINR", brandPriceFor(STANDARD_PLAN.baseINR));
                    if (form.minViews < 1000) set("minViews", STANDARD_PLAN.thresholdViews);
                  }
                }}
                options={(form.payModel === "hybrid" ? PAY_MODELS : OFFERED_PAY_MODELS).map((m) => ({ id: m.id, title: m.id === "cpm" ? "Per 1k Views" : m.id === "per_post" ? "Per post" : m.label, hint: m.hint, tag: m.id === "cpm" ? "Standard" : undefined }))}
              />

              <div className="space-y-4 rounded-xl border border-[#e3e7e1] bg-[#fafbf9] p-4">
                {usesFee ? (
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label={form.payModel === "hybrid" ? "Base per approved reel" : "Pay per approved reel"} hint={`Creators earn ${formatInr(creatorRate(form.perPostINR))}.`} error={errors.perPostINR} htmlFor="c-fee">
                      <NumberInput id="c-fee" prefix="₹" value={form.perPostINR} onChange={num("perPostINR")} step={50} />
                    </Field>
                    {form.payModel === "hybrid" ? (
                      <Field label="The base covers the first" hint="After this, the view rate applies to all of the reel's views." error={errors.minViews} htmlFor="c-threshold">
                        <NumberInput id="c-threshold" value={form.minViews} onChange={num("minViews")} step={1000} suffix="views" />
                      </Field>
                    ) : null}
                  </div>
                ) : null}

                {usesCpm ? (
                  <div>
                    <Field label={form.payModel === "hybrid" ? "Then, per 1,000 views" : "Rate per 1,000 views"} hint={`You pay ${formatInr(form.cpmINR)}; creators earn ${formatInr(creatorRate(form.cpmINR))} after our ${Math.round(PLATFORM_FEE_RATE * 100)}% fee.`} error={errors.cpmINR} htmlFor="c-cpm">
                      <NumberInput id="c-cpm" prefix="₹" value={form.cpmINR} onChange={num("cpmINR")} step={5} />
                    </Field>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="Creator rate presets">
                      <span className="mr-1 text-[12px] text-[#6b7770]">Creators earn</span>
                      {CREATOR_CPM_PRESETS.map((rate) => {
                        const price = brandPriceFor(rate);
                        const on = Math.abs(form.cpmINR - price) < 0.005;
                        return (
                          <button key={rate} type="button" aria-pressed={on} onClick={() => set("cpmINR", price)} className={cx("inline-flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[12.5px] font-medium transition", on ? "border-[#2f7d3a] bg-[#eef6ec] text-[#14381f]" : "border-[#dde2db] bg-white text-[#3c4a42] hover:border-[#c4ccc2]")}>
                            {formatInr(rate)}
                            {rate === STANDARD_CREATOR_CPM_INR ? <span className="text-[11px] text-[#6b7770]">· standard</span> : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                <p className="rounded-lg bg-white px-3 py-2 text-[12.5px] leading-5 text-[#3c4a42] ring-1 ring-[#e3e7e1]">
                  <span className="font-semibold text-[#111814]">Creators see:</span> {creatorPayLine(form)}
                  {form.payModel === "hybrid" ? <span className="text-[#6b7770]"> Our team applies the base to the creators you accept, as with our Premium plan.</span> : null}
                </p>
              </div>

              <Field label="Total budget" hint={`Paid before launch; creators stop earning when it's spent. Minimum ${formatInr(MIN_BUDGET_INR)}.`} error={errors.budgetINR} htmlFor="c-budget">
                <NumberInput id="c-budget" prefix="₹" value={form.budgetINR} onChange={num("budgetINR")} step={5000} />
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {BUDGET_PRESETS.map((b) => (
                    <button key={b} type="button" onClick={() => set("budgetINR", b)} className={cx("h-8 rounded-lg border px-3 text-[12.5px] font-medium transition", form.budgetINR === b ? "border-[#2f7d3a] bg-[#eef6ec] text-[#14381f]" : "border-[#dde2db] bg-white text-[#3c4a42] hover:border-[#c4ccc2]")}>
                      {formatInrCompact(b)}
                    </button>
                  ))}
                </div>
              </Field>
              <div className="rounded-xl border border-[#e3e7e1] bg-[#fafbf9] p-4">
                <label htmlFor="c-assume" className="flex items-center justify-between text-[13px] font-semibold">
                  <span>Typical views per reel (for the forecast)</span>
                  <span className="tabular-nums text-[#14381f]">{formatCount(viewsPerPost)}</span>
                </label>
                <input id="c-assume" type="range" min={1000} max={100000} step={1000} value={viewsPerPost} onChange={(e) => setViewsPerPost(Number(e.target.value))} className={cx(studio.range, "mt-2 w-full")} style={{ ["--fill" as string]: `${((viewsPerPost - 1000) / 99000) * 100}%` }} />
                <p className="mt-1 text-[12px] text-[#7a827c]">Only changes the estimate. You always pay for real, verified views.</p>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <Field label="Creators you want" hint="We'll accept up to this many. Creators of every size can apply; you choose who joins." error={errors.targetCreators} htmlFor="c-target">
                <NumberInput id="c-target" value={form.targetCreators} onChange={num("targetCreators")} min={1} suffix="creators" />
              </Field>

              <Field label="Duration (posting volume per creator)" hint={`Shown on the gig as “${workloadLabel(form)}”.`} error={errors.reelsPerCreator} htmlFor="c-reels">
                <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
                  <NumberInput id="c-reels" value={form.reelsPerCreator} onChange={(v) => set("reelsPerCreator", Math.max(1, Math.min(100, v ?? 1)))} min={1} suffix={form.reelsPerCreator === 1 ? "reel" : "reels"} />
                  <div role="radiogroup" aria-label="Cadence" className="grid grid-cols-3 gap-0.5 rounded-[10px] bg-[#eceee9] p-1">
                    {CADENCES.map((c) => (
                      <button key={c.id} type="button" role="radio" aria-checked={form.cadence === c.id} onClick={() => set("cadence", c.id)} className={cx("h-9 whitespace-nowrap rounded-[7px] px-3 text-[12.5px] font-semibold transition", form.cadence === c.id ? "bg-white text-[#111814] shadow-[0_1px_2px_rgba(16,28,20,0.1)]" : "text-[#5f6b64] hover:text-[#111814]")}>
                        {c.label.replace(/^a /, "per ")}
                      </button>
                    ))}
                  </div>
                </div>
              </Field>

              <div>
                <div className="text-[13px] font-semibold text-[#111814]">Level and applications</div>
                <div className="mt-2 divide-y divide-[#eceee9] overflow-hidden rounded-xl border border-[#dde2db] bg-white">
                  <SwitchRow
                    label="Established creators only"
                    hint="Off: open level, anyone can apply. On: new creators see it once they've completed another project or have been on Reelencer for 20 days."
                    checked={form.establishedOnly}
                    onChange={(v) => set("establishedOnly", v)}
                  />
                  <SwitchRow
                    label="Ask for a short pitch"
                    hint="Off: quick apply in one step. On: creators send a proposal explaining why they're a fit."
                    checked={form.askForPitch}
                    onChange={(v) => set("askForPitch", v)}
                  />
                </div>
              </div>

              <Field label="Account requirements (optional)" hint="Shown to creators when they link the account they'll post from, e.g. a public profile, or a page dedicated to your brand." error={errors.accountInstructions} htmlFor="c-account">
                <textarea id="c-account" className={cx(textareaClass, "min-h-[84px]")} rows={3} maxLength={2000} value={form.accountInstructions} onChange={(e) => set("accountInstructions", e.target.value)} placeholder={"1. Keep your profile public\n2. Use your real name and photo"} />
              </Field>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-5">
              <Field label="Requirements" hint="What every reel must do, one per line. Shown as the gig's checklist." error={errors.requirements}>
                <LineList label="Requirement" value={form.requirements} onChange={(v) => set("requirements", v)} placeholder="e.g. Ensure clear audio and stable video" max={20} />
              </Field>
              <Field label={`Sample videos (optional, up to ${MAX_GIG_SAMPLES})`} hint="Shown on the gig as “See the work”. Short vertical videos of the kind of reel you want; creators copy what they see." error={errors.samples}>
                {preview ? (
                  <p className="rounded-xl border border-dashed border-[#d5dbd3] bg-[#fafbf9] px-4 py-6 text-center text-[13px] text-[#6b7770]">Uploading is turned off in preview mode.</p>
                ) : (
                  <GigSampleVideosField
                    samples={form.samples}
                    onChange={(nextSamples) => setForm((f) => ({ ...f, samples: typeof nextSamples === "function" ? nextSamples(f.samples) : nextSamples }))}
                    getToken={sessionToken}
                    onBusyChange={setBusyUploading}
                    uploadEndpoint="/api/brand/uploads"
                  />
                )}
              </Field>
            </div>
          )}

          {step === 4 && <ReviewStep form={form} brand={brand} />}

          {serverError ? <p className="mt-5 rounded-lg bg-[#fdf2f1] px-3 py-2 text-[13px] font-medium text-[#b42318]" role="alert">{serverError}</p> : null}

          <div className="mt-6 flex items-center justify-between gap-3 border-t border-[#0f2d24]/[0.07] pt-5">
            <Button variant="plain" onClick={() => (step === 0 ? onCancel() : setStep(step - 1))}>{step === 0 ? "Cancel" : "← Back"}</Button>
            {step < STEPS.length - 1 ? (
              <Button variant="primary" onClick={next}>Continue →</Button>
            ) : (
              <LimeButton onClick={() => void save(true)} disabled={!!saving}>{saving === "submit" ? "Submitting…" : "Submit for launch"}</LimeButton>
            )}
          </div>
        </Card>

        <ForecastPanel form={form} forecast={forecast} />
      </div>
    </div>
  );
}

/** The signed-in brand's token, for sample uploads. */
async function sessionToken() {
  const { data } = await supabase.auth.getSession();
  if (!data.session?.access_token) throw new Error("Your session has ended. Please sign in again.");
  return data.session.access_token;
}

function ForecastPanel({ form, forecast }: { form: CampaignInput; forecast: ReturnType<typeof forecastCampaign> }) {
  return (
    <aside className="hidden space-y-3 lg:sticky lg:top-24 lg:block">
      <div className={cx(studio.glass, "rounded-[14px] p-5")}>
        <div className="text-[12.5px] font-medium text-[#5f6b64]">Forecast</div>
        <div className="mt-2 text-[13px] text-[#5f6b64]">{formatInrCompact(form.budgetINR)} buys about</div>
        <div className="mt-0.5 text-[34px] font-semibold leading-none tracking-[-0.02em] text-[#111814] tabular-nums">{formatCount(forecast.views)}</div>
        <div className="mt-1 text-[13px] text-[#5f6b64]">verified views</div>
        <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-3 border-t border-[#eceee9] pt-4 text-[12px]">
          <div><dt className="text-[#6b7770]">Reels</dt><dd className="text-[15px] font-semibold text-[#111814] tabular-nums">~{formatCount(forecast.posts)}</dd></div>
          <div><dt className="text-[#6b7770]">Effective CPM</dt><dd className="text-[15px] font-semibold text-[#111814] tabular-nums">{forecast.effectiveCpm ? formatInr(forecast.effectiveCpm) : "—"}</dd></div>
          <div><dt className="text-[#6b7770]">Cost per reel</dt><dd className="text-[15px] font-semibold text-[#111814] tabular-nums">{formatInr(forecast.costPerPost)}</dd></div>
          <div><dt className="text-[#6b7770]">Creators</dt><dd className="text-[15px] font-semibold text-[#111814] tabular-nums">up to {form.targetCreators}</dd></div>
        </dl>
        {forecast.plannedReels ? (
          <p className="mt-4 rounded-lg bg-[#f4f6f2] px-3 py-2 text-[12px] leading-5 text-[#3c4a42]">
            Your brief asks for ~{formatCount(forecast.plannedReels)} reels ({workloadLabel(form)} × {form.targetCreators} creators).{" "}
            {forecast.plannedReels > forecast.posts ? `The budget covers about ${formatCount(forecast.posts)} at this view level, so spend stops before then.` : "The budget covers them at this view level."}
          </p>
        ) : null}
      </div>
      <div className={cx(studio.glass, "rounded-[14px] p-4 text-[12.5px] leading-5 text-[#3c4a42]")}>
        <div className="font-semibold text-[#1a201c]">What creators see</div>
        <p className="mt-1">{creatorPayLine(form)} · {workloadLabel(form)}{form.establishedOnly ? " · established creators" : ""}.</p>
        <p className="mt-2 text-[12px] text-[#7a827c]">The {Math.round(PLATFORM_FEE_RATE * 100)}% platform fee covers creator vetting, view verification, fraud checks and payouts.</p>
      </div>
    </aside>
  );
}

/** Phones and tablets: the forecast as one line above the form, since the side panel doesn't fit. */
function MobileForecast({ form, forecast }: { form: CampaignInput; forecast: ReturnType<typeof forecastCampaign> }) {
  return (
    <div className="-mx-1 mb-5 flex items-center justify-between gap-3 rounded-xl border border-[#e3e7e1] bg-[#f8f9f7] px-4 py-3 lg:hidden">
      <div className="min-w-0">
        <div className="text-[11.5px] font-medium text-[#5f6b64]">{formatInrCompact(form.budgetINR)} buys about</div>
        <div className="text-[20px] font-semibold leading-tight text-[#111814] tabular-nums">{formatCount(forecast.views)} <span className="text-[12px] font-medium text-[#6b7770]">views</span></div>
      </div>
      <dl className="grid shrink-0 grid-cols-2 gap-x-4 text-right text-[11.5px] text-[#111814]">
        <dt className="text-[#6b7770]">Reels</dt><dt className="text-[#6b7770]">eCPM</dt>
        <dd className="text-[14px] font-bold tabular-nums">~{formatCount(forecast.posts)}</dd>
        <dd className="text-[14px] font-bold tabular-nums">{forecast.effectiveCpm ? formatInr(forecast.effectiveCpm) : "—"}</dd>
      </dl>
    </div>
  );
}

function ReviewStep({ form, brand }: { form: CampaignInput; brand: BrandView }) {
  const [previewing, setPreviewing] = useState(false);
  const rows: Array<[string, string]> = [
    ["Project type", "Content Posting · Remote"],
    ["Platform", form.platforms[0] ?? ""],
    ["Payout type", form.payModel === "cpm" ? "Per 1k Views" : form.payModel === "per_post" ? "Per post" : "Base + views"],
    ["You pay", form.payModel === "per_post" ? `${formatInr(form.perPostINR)} per approved reel` : form.payModel === "cpm" ? `${formatInr(form.cpmINR)} per 1K views` : `${formatInr(form.perPostINR)} base up to ${formatCount(form.minViews)} views, then ${formatInr(form.cpmINR)} per 1K`],
    ["Creators see", creatorPayLine(form)],
    ["Duration", workloadLabel(form)],
    ["Level", form.establishedOnly ? "Established creators" : "Open level"],
    ["Applications", form.askForPitch ? "Proposal" : "Quick apply"],
    ["Budget", formatInr(form.budgetINR)],
    ["Creators", `Up to ${form.targetCreators}`],
    ["Requirements", form.requirements.filter((l) => l.trim()).length ? `${form.requirements.filter((l) => l.trim()).length} listed` : "None"],
    ["Sample videos", form.samples.length ? String(form.samples.length) : "None"],
  ];
  return (
    <div className="space-y-5">
      <div>
        <h2 className="text-[16px] font-semibold">Review and submit</h2>
        <p className="mt-0.5 text-[13px] text-[#616a64]">Our team checks every campaign for brand safety and clear disclosure, usually within one working day. Once approved it goes live to creators straight away.</p>
      </div>
      <dl className="grid gap-x-6 gap-y-2.5 rounded-2xl border border-[#0f2d24]/[0.07] bg-white/60 p-4 text-[13px] sm:grid-cols-2">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3 border-b border-[#f1f3f0] pb-2 sm:block sm:border-0 sm:pb-0">
            <dt className="text-[#7a827c]">{k}</dt>
            <dd className="text-right font-semibold sm:text-left">{v}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-col gap-3 rounded-xl border border-[#e3e7e1] bg-[#f8f9f7] p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="text-[13.5px] font-semibold text-[#111814]">See it the way creators will</div>
          <p className="mt-0.5 text-[12.5px] leading-5 text-[#5f6b64]">The listing, brief, requirements and what a creator earns per reel, on phone or desktop.</p>
        </div>
        <button type="button" onClick={() => setPreviewing(true)} className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-[10px] border border-[#dde2db] bg-white px-4 text-[14px] font-semibold text-[#111814] hover:bg-[#f6f7f4]">
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden><path d="M2.5 10s2.8-5 7.5-5 7.5 5 7.5 5-2.8 5-7.5 5-7.5-5-7.5-5Z" /><circle cx="10" cy="10" r="2.2" /></svg>
          Preview as creator
        </button>
      </div>
      <GigPreview open={previewing} onClose={() => setPreviewing(false)} input={clean(form)} brand={brand} />
    </div>
  );
}
