"use client";

import { useEffect, useRef, useState } from "react";
import { cx } from "@/app/dashboard/dashboardUi";
import { saveApplicationToken } from "@/lib/brandIntent";
import { BRAND_CATEGORIES, Field, LimeButton, SelectMenu, inputClass, studio, type ApplicationStatusView } from "./brandUi";

const BUDGETS = ["Under ₹50K", "₹50K–1L", "₹1–5L", "₹5–20L", "₹20L+"];
/** Business outcomes brands come to creator marketing for, in their own words. Sent to the team with the application. */
const INTERESTS = [
  "More sales",
  "App installs",
  "Website traffic",
  "Product launch",
  "Brand awareness",
  "Videos for ads",
];

const STEPS = [
  { title: "Tell us about your brand", sub: "So we can match you with the right creators." },
  { title: "How do we reach you?", sub: "Who we'll talk to, and where your sign-in link goes once you're approved." },
  { title: "Review and apply", sub: "Our team checks every brand, usually within one working day." },
] as const;

type Form = {
  companyName: string; website: string; category: string; monthlyBudget: string;
  interests: string[]; notes: string;
  contactName: string; email: string; phone: string;
  website2: string;
};

/**
 * The application's goals text for the team: what the brand wants from creators, and anything else they said.
 * Campaigns are planned after approval, inside Brand Studio.
 */
function goalsText(form: Form) {
  return [
    form.interests.length ? `Looking for: ${form.interests.join(", ")}` : "",
    form.notes.trim(),
  ].filter(Boolean).join("\n").slice(0, 1000);
}

/**
 * Applying to Brand Studio, no account required: brand, contact, review. On success the parent shows the
 * application's status. Approval creates the account; campaigns are launched from Brand Studio afterwards.
 */
export default function BrandApplication({ prefillEmail, preview, onSubmitted }: {
  prefillEmail?: string | null; preview: boolean; onSubmitted: (status: ApplicationStatusView) => void;
}) {
  const [step, setStepState] = useState(0);
  // Which way the last move went (1 forward, -1 back), for the slide; and a counter that replays the shake.
  const [dir, setDir] = useState(1);
  const [shakes, setShakes] = useState(0);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const setStep = (next: number) => {
    setDir(next >= step ? 1 : -1);
    moved.current = true;
    setStepState(next);
  };
  // After a move, put focus on the new step's heading so keyboard and screen-reader users land in the right place.
  useEffect(() => {
    if (moved.current) headingRef.current?.focus({ preventScroll: true });
  }, [step]);
  const [form, setForm] = useState<Form>({
    companyName: "", website: "", category: "", monthlyBudget: "", interests: [], notes: "",
    contactName: "", email: prefillEmail ?? "", phone: "", website2: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const update = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => { const { [key]: _drop, ...rest } = e; void _drop; return rest; });
  };
  const set = (key: "companyName" | "website" | "category" | "notes" | "contactName" | "email" | "phone" | "website2") =>
    (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => update(key, event.target.value);

  function validate(index: number) {
    const next: Record<string, string> = {};
    if (index === 0 && form.companyName.trim().length < 2) next.companyName = "Enter your brand name.";
    if (index === 1) {
      if (form.contactName.trim().length < 2) next.contactName = "Enter your name.";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = "Enter a valid work email.";
    }
    setErrors(next);
    const ok = Object.keys(next).length === 0;
    if (!ok) setShakes((n) => n + 1);
    return ok;
  }

  const go = (index: number) => {
    for (let i = 0; i < index; i += 1) if (!validate(i)) { setStep(i); return; }
    setStep(index);
    setServerError(null);
  };

  async function submit() {
    for (let i = 0; i < 2; i += 1) if (!validate(i)) { setStep(i); return; }
    if (!agreed) { setErrors({ agreed: "Please confirm to continue." }); setShakes((n) => n + 1); return; }
    setBusy(true);
    setServerError(null);
    try {
      const payload = {
        companyName: form.companyName, website: form.website, category: form.category, monthlyBudget: form.monthlyBudget, goals: goalsText(form),
        contactName: form.contactName, email: form.email.trim().toLowerCase(), phone: form.phone, website2: form.website2,
      };
      if (preview) {
        onSubmitted({ id: "preview", status: "pending", companyName: form.companyName, contactName: form.contactName, email: payload.email, submittedAt: new Date().toISOString(), reviewedAt: null, reviewNote: "", hasCampaign: false, campaignTitle: null });
        return;
      }
      const response = await fetch("/api/brand/applications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? "We couldn't send your application. Please try again.");
      if (body?.token) saveApplicationToken(body.token);
      if (body?.status) onSubmitted(body.status as ApplicationStatusView);
    } catch (cause) {
      setServerError(cause instanceof Error ? cause.message : "We couldn't send your application. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const shaking = shakes > 0 && Object.keys(errors).length > 0;
  const pill = (on: boolean) => cx(
    "h-9 rounded-full border px-3.5 text-[12.5px] font-bold transition duration-200 active:scale-[0.96]",
    on ? "border-transparent bg-[#17251d] text-white" : "border-[#0f2d24]/12 bg-white/80 text-[#3c5447] hover:border-[#0f2d24]/25 hover:bg-white"
  );

  return (
    <div id="brand-application" className={cx(studio.glass, "scroll-mt-28 rounded-[14px] p-4 min-[420px]:p-5 sm:p-7")}>
      <div className="text-[12px] font-medium text-[#6b8577]">Step {step + 1}/{STEPS.length}</div>
      <div className="mt-2 grid grid-cols-3 gap-1" role="progressbar" aria-label="Application progress" aria-valuemin={1} aria-valuemax={STEPS.length} aria-valuenow={step + 1}>
        {STEPS.map((_, index) => (
          <button
            key={index}
            type="button"
            tabIndex={-1}
            aria-hidden
            onClick={() => index < step && go(index)}
            className={cx(studio.segment, "h-1 rounded-full", index < step && "cursor-pointer")}
            style={{ ["--fill" as string]: index <= step ? 1 : 0, transitionDelay: `${Math.max(0, index - (step - 1)) * 80}ms` }}
          />
        ))}
      </div>
      <div key={`head-${step}`} className={studio.fadeUp}>
        <h2 ref={headingRef} tabIndex={-1} className="mt-4 text-[22px] font-extrabold tracking-[-0.02em] text-[#0b1914] outline-none sm:text-[26px]">{STEPS[step].title}</h2>
        <p className="mt-1.5 max-w-[48ch] text-[13.5px] leading-5 text-[#7a8f84]">{STEPS[step].sub}</p>
      </div>

      {/* Bots fill every field; people never see this one. */}
      <input type="text" name="website2" tabIndex={-1} autoComplete="off" value={form.website2} onChange={set("website2")} className="hidden" aria-hidden />

      <div
        key={`step-${step}-${shakes}`}
        className={cx("mt-5", step < 2 && "sm:min-h-[22rem]", shaking ? studio.shake : studio.stepIn)}
        style={{ ["--dir" as string]: dir }}
      >
        {step === 0 && (
          <div className={cx("grid gap-4 sm:grid-cols-2", !shaking && studio.stagger)}>
            <div className="sm:col-span-2">
              <Field label="Brand name" htmlFor="a-company" error={errors.companyName}>
                <input id="a-company" className={inputClass} value={form.companyName} onChange={set("companyName")} maxLength={120} placeholder="e.g. Lumi Naturals" autoComplete="organization" />
              </Field>
            </div>
            <Field label="Website" htmlFor="a-web">
              <input id="a-web" className={inputClass} value={form.website} onChange={set("website")} maxLength={300} placeholder="https://yourbrand.com" inputMode="url" />
            </Field>
            <Field label="Category" htmlFor="a-cat">
              <SelectMenu id="a-cat" value={form.category} onChange={(v) => update("category", v)} options={BRAND_CATEGORIES} placeholder="Choose a category" searchable searchPlaceholder="Search categories" />
            </Field>
            <div className="sm:col-span-2">
              <Field label="What do you want to achieve?" hint="Pick any. It helps us match the right creators.">
                <div role="group" aria-label="What you want creators to help with" className="flex flex-wrap gap-1.5">
                  {INTERESTS.map((label) => {
                    const on = form.interests.includes(label);
                    return (
                      <button key={label} type="button" aria-pressed={on} className={pill(on)} onClick={() => update("interests", on ? form.interests.filter((i) => i !== label) : [...form.interests, label])}>
                        {on ? <span className={cx(studio.pop, "mr-1")} aria-hidden>✓</span> : null}{label}
                      </button>
                    );
                  })}
                </div>
              </Field>
            </div>
            <div className="sm:col-span-2">
              <Field label="Monthly creator budget">
                <div role="radiogroup" aria-label="Monthly creator budget" className="flex flex-wrap gap-1.5">
                  {BUDGETS.map((b) => {
                    const on = form.monthlyBudget === b;
                    return (
                      <button key={b} type="button" role="radio" aria-checked={on} className={pill(on)} onClick={() => update("monthlyBudget", on ? "" : b)}>
                        {b}
                      </button>
                    );
                  })}
                </div>
              </Field>
            </div>
          </div>
        )}

        {step === 1 && (
          <div className={cx("grid gap-4 sm:grid-cols-2", !shaking && studio.stagger)}>
            <div className="sm:col-span-2">
              <Field label="Your name" htmlFor="a-name" error={errors.contactName}>
                <input id="a-name" className={inputClass} value={form.contactName} onChange={set("contactName")} maxLength={120} autoComplete="name" placeholder="Riya Shah" />
              </Field>
            </div>
            <Field label="Work email" htmlFor="a-email" error={errors.email}>
              <input id="a-email" type="email" className={inputClass} value={form.email} onChange={set("email")} maxLength={254} autoComplete="email" placeholder="you@yourbrand.com" />
            </Field>
            <Field label="Phone (optional)" htmlFor="a-phone">
              <input id="a-phone" className={inputClass} value={form.phone} onChange={set("phone")} maxLength={30} inputMode="tel" autoComplete="tel" placeholder="+91" />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Anything we should know? (optional)" htmlFor="a-notes">
                <input id="a-notes" className={inputClass} value={form.notes} onChange={set("notes")} maxLength={500} placeholder="e.g. launching a new serum in January" />
              </Field>
            </div>
            <ul className="space-y-2.5 rounded-2xl bg-[#f4f6f2] p-4 text-[12.5px] leading-5 text-[#3c5447] sm:col-span-2">
              {[
                ["Your sign-in email", "Approval creates your Brand Studio account on this address. You sign in with a secure link, so there's no password to set up."],
                ["Updates, not spam", "We only email you about your application and your campaigns."],
              ].map(([title, body]) => (
                <li key={title} className="flex gap-2.5">
                  <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-white text-[11px] font-black text-[#2f7d3a] ring-1 ring-[#2f7d17]/15" aria-hidden>✓</span>
                  <span><span className="font-bold text-[#0f2d24]">{title}.</span> {body}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {step === 2 && (
          <div className={cx("space-y-4", !shaking && studio.stagger)}>
            <dl className="divide-y divide-[#0f2d24]/[0.06] rounded-2xl border border-[#0f2d24]/[0.07] bg-white/60 text-[13px]">
              {([
                ["Brand", [form.companyName, form.category].filter(Boolean).join(" · "), 0],
                ["Looking for", form.interests.join(", ") || "Not specified", 0],
                ["Budget", form.monthlyBudget || "Not specified", 0],
                ["Contact", `${form.contactName} · ${form.email}`, 1],
              ] as const).map(([label, value, target]) => (
                <div key={label} className="flex items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <dt className="text-[12px] text-[#6b8577]">{label}</dt>
                    <dd className="mt-0.5 break-words font-semibold text-[#0f2d24]">{value}</dd>
                  </div>
                  <button type="button" onClick={() => go(target)} className="shrink-0 text-[12.5px] font-bold text-[#2b5d4a] hover:underline">Edit</button>
                </div>
              ))}
            </dl>
            <ol className="space-y-2.5 rounded-2xl bg-[#f4f6f2] p-4 text-[12.5px] leading-5 text-[#3c5447]">
              {[
                "We review your brand, usually within one working day.",
                `When approved, we create your account and email a secure sign-in link to ${form.email || "you"}.`,
                "Launch your first campaign from Brand Studio in a few minutes: pay model, budget, creators and brief.",
              ].map((line, index) => (
                <li key={line} className="flex gap-2.5">
                  <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-white text-[11px] font-black text-[#2f7d3a] ring-1 ring-[#2f7d17]/15">{index + 1}</span>
                  {line}
                </li>
              ))}
            </ol>
            <label className="flex items-start gap-2.5 text-[12.5px] leading-5 text-[#3c5447]">
              <input type="checkbox" checked={agreed} onChange={(e) => { setAgreed(e.target.checked); setErrors({}); }} className="mt-0.5 h-4 w-4 accent-[#2f7d3a]" />
              <span>I&apos;m authorised to represent this brand and agree to the <a href="/terms" target="_blank" className="font-semibold text-[#2b5d4a] underline">Terms</a> and <a href="/privacy" target="_blank" className="font-semibold text-[#2b5d4a] underline">Privacy Policy</a>.</span>
            </label>
            {errors.agreed ? <p className="text-[12px] font-medium text-[#b42318]" role="alert">{errors.agreed}</p> : null}
          </div>
        )}
      </div>

      {serverError ? <p className="mt-4 rounded-xl bg-[#fdf2f1] px-3 py-2 text-[13px] font-medium text-[#b42318]" role="alert">{serverError}</p> : null}

      <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
        {step > 0 ? (
          <button type="button" onClick={() => setStep(step - 1)} className="h-11 rounded-full px-4 text-[13.5px] font-bold text-[#2b5d4a] hover:bg-[#0f2d24]/[0.04]">← Back</button>
        ) : <span className="hidden text-[12.5px] text-[#6b8577] sm:block">Takes about a minute.</span>}
        {step < STEPS.length - 1 ? (
          <LimeButton next className="w-full sm:w-auto" onClick={() => { if (validate(step)) { setStep(step + 1); setServerError(null); } }}>
            {step === 0 ? "Next: Contact details" : "Review application"}
          </LimeButton>
        ) : (
          <LimeButton next busy={busy} className="w-full sm:w-auto" disabled={busy} onClick={() => void submit()}>{busy ? "Sending…" : "Submit application"}</LimeButton>
        )}
      </div>
    </div>
  );
}
