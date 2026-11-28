"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api/client";
import { cx } from "@/app/dashboard/dashboardUi";
import type { BrandView, CampaignView } from "@/lib/api/brandCampaigns";
import { creatorRate } from "@/lib/brandCampaigns";
import { Field, SelectMenu, formatInr, inputClass } from "./brandUi";
import { useToast } from "./toast";
import studio from "./brandStudio.module.css";

const COUNTRIES = [
  ["IN", "India"], ["AE", "United Arab Emirates"], ["SG", "Singapore"], ["US", "United States"], ["GB", "United Kingdom"],
  ["AU", "Australia"], ["CA", "Canada"], ["DE", "Germany"], ["HK", "Hong Kong"], ["SA", "Saudi Arabia"],
].map(([value, label]) => ({ value, label }));

type Billing = { legalName: string; street: string; city: string; zip: string; state: string; country: string; gstin: string };
type Redirect = { url: string; method: "GET" | "POST"; parameters: Array<{ name: string; value: string }> };

/** Sends the browser to the provider's hosted page (GET link, or an auto-submitted form for POST). */
function follow(redirect: Redirect) {
  if (redirect.method === "GET" && !redirect.parameters.length) { window.location.assign(redirect.url); return; }
  const form = document.createElement("form");
  form.method = redirect.method;
  form.action = redirect.url;
  for (const p of redirect.parameters) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = p.name;
    input.value = p.value;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
}

/**
 * Paying for an approved campaign. Shows what the budget pays for, takes billing details (kept for invoices), and
 * hands off to Payoneer's hosted page. On return it confirms the payment with the server, polling briefly while the
 * provider settles, and the campaign goes live as soon as the payment is confirmed.
 */
export default function PaymentPanel({ campaign, brand, preview, returning, onPaid, onChanged }: {
  campaign: CampaignView; brand: BrandView; preview: boolean;
  /** "return" | "cancelled" when the brand has just come back from checkout. */
  returning: string | null;
  onPaid: () => void; onChanged: () => void;
}) {
  const notify = useToast();
  const amount = campaign.input.budgetINR;
  const feeRate = campaign.platformFeeRate || 0.2;
  const toCreators = creatorRate(amount, feeRate);
  const saved = brand.billing ?? {};
  const [billing, setBilling] = useState<Billing>({
    legalName: saved.legalName || brand.companyName, street: saved.street || "", city: saved.city || "", zip: saved.zip || "",
    state: saved.state || "", country: saved.country || "IN", gstin: saved.gstin || "",
  });
  const [errors, setErrors] = useState<Partial<Record<keyof Billing, string>>>({});
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [state, setState] = useState<"idle" | "confirming" | "failed">(() => (returning === "return" ? "confirming" : returning === "cancelled" ? "failed" : campaign.payment?.status === "pending" ? "confirming" : campaign.payment && ["failed", "expired"].includes(campaign.payment.status) ? "failed" : "idle"));
  const attempts = useRef(0);

  // Take ?payment= out of the address bar so a refresh doesn't replay the return.
  useEffect(() => {
    if (!returning) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("payment");
    window.history.replaceState(window.history.state, "", url);
    if (returning === "cancelled") notify("Payment cancelled. Nothing was charged.", { tone: "info" });
  }, [notify, returning]);

  const set = (key: keyof Billing) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setBilling((b) => ({ ...b, [key]: event.target.value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  /** Asks the server to confirm the latest payment with the provider. */
  const confirm = useCallback(async (manual = false) => {
    if (preview) { onPaid(); return "succeeded"; }
    setChecking(true);
    try {
      const response = await apiFetch(`/api/brand/campaigns/${campaign.id}/payment`, { method: "POST" });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? "We couldn't check your payment. Try again in a moment.");
      const status: string = body?.payment?.status ?? "none";
      if (status === "succeeded" || body?.campaignStatus === "live") {
        notify("Payment received. Your campaign is live.");
        onPaid();
        return "succeeded";
      }
      if (["failed", "cancelled", "expired"].includes(status)) {
        setState("failed");
        if (manual) notify("That payment didn't go through. You can try again.", { tone: "error" });
        onChanged();
        return status;
      }
      if (manual) notify("Still confirming with Payoneer. This can take a minute.", { tone: "info" });
      return status;
    } catch (cause) {
      if (manual) notify(cause instanceof Error ? cause.message : "We couldn't check your payment.", { tone: "error" });
      return "error";
    } finally {
      setChecking(false);
    }
  }, [campaign.id, notify, onChanged, onPaid, preview]);

  // After returning from checkout: confirm, then keep checking for ~2 minutes while the provider settles.
  useEffect(() => {
    if (state !== "confirming") return;
    let alive = true;
    let timer = 0;
    const tick = async () => {
      const result = await confirm();
      attempts.current += 1;
      if (!alive || result === "succeeded" || ["failed", "cancelled", "expired"].includes(result)) return;
      if (attempts.current < 24) timer = window.setTimeout(() => { void tick(); }, attempts.current < 6 ? 3000 : 6000);
    };
    void tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, [confirm, state]);

  function validate() {
    const next: Partial<Record<keyof Billing, string>> = {};
    if (billing.legalName.trim().length < 2) next.legalName = "Enter the billing name.";
    if (billing.street.trim().length < 3) next.street = "Enter the street address.";
    if (billing.city.trim().length < 2) next.city = "Enter the city.";
    if (!/^[A-Za-z0-9 -]{3,12}$/.test(billing.zip.trim())) next.zip = billing.country === "IN" ? "Enter a 6-digit PIN code." : "Enter a valid postal code.";
    else if (billing.country === "IN" && !/^\d{6}$/.test(billing.zip.trim())) next.zip = "Enter a 6-digit PIN code.";
    if (billing.gstin.trim() && !/^[0-9]{2}[A-Z0-9]{13}$/i.test(billing.gstin.trim())) next.gstin = "Enter a valid 15-character GSTIN, or leave it blank.";
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  async function pay() {
    if (!validate()) return;
    setBusy(true);
    try {
      if (preview) { notify("Preview: payment simulated."); onPaid(); return; }
      const response = await apiFetch(`/api/brand/campaigns/${campaign.id}/checkout`, { method: "POST", body: JSON.stringify({ billing: { ...billing, gstin: billing.gstin.trim().toUpperCase() } }) });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? "We couldn't start the payment. Please try again.");
      if (body?.simulated) notify("Payments aren't configured on this server, so this is a test payment.", { tone: "info" });
      follow(body.redirect as Redirect);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "We couldn't start the payment.", { tone: "error" });
      setBusy(false);
    }
  }

  if (state === "confirming") {
    return (
      <section id="payment" className={cx(studio.glass, "scroll-mt-28 rounded-[14px] p-5 sm:p-6")} aria-live="polite">
        <div className="flex items-start gap-3">
          <span aria-hidden className="mt-0.5 h-5 w-5 shrink-0 animate-spin rounded-full border-2 border-[#d5ddd3] border-t-[#2f7d3a] motion-reduce:animate-none" />
          <div className="min-w-0">
            <h2 className="text-[16px] font-semibold text-[#111814]">Confirming your payment</h2>
            <p className="mt-1 text-[13.5px] leading-5 text-[#5f6b64]">We&apos;re checking with Payoneer. Your campaign goes live the moment it&apos;s confirmed; you can leave this page and we&apos;ll email you.</p>
            <button type="button" disabled={checking} onClick={() => void confirm(true)} className="mt-3 inline-flex h-9 items-center rounded-[10px] border border-[#dde2db] bg-white px-3.5 text-[13px] font-semibold text-[#111814] hover:bg-[#f6f7f4] disabled:opacity-60">
              {checking ? "Checking…" : "Check again"}
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section id="payment" className={cx(studio.glass, "scroll-mt-28 overflow-hidden rounded-[14px]")} aria-labelledby="payment-title">
      <div className="border-b border-[#eceee9] px-4 py-4 sm:px-6">
        <h2 id="payment-title" className="text-[16px] font-semibold text-[#111814]">Pay to go live</h2>
        <p className="mt-0.5 text-[13px] text-[#5f6b64]">Approved by our team. Your campaign opens to creators as soon as the payment is confirmed.</p>
      </div>

      {state === "failed" ? (
        <div className="flex gap-3 border-b border-[#f1c9c4] bg-[#fdf6f5] px-4 py-3 text-[13px] text-[#8e1f1a] sm:px-6" role="alert">
          <span className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-[#fde4e1] text-[11px] font-black" aria-hidden>!</span>
          <div><span className="font-semibold">The payment didn&apos;t go through.</span> Nothing was charged. Check your details and try again, or use another method on the payment page.</div>
        </div>
      ) : null}

      <div className="grid gap-6 p-4 sm:p-6 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-8">
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2 text-[13px] font-semibold text-[#111814]">Billing details</div>
          <div className="sm:col-span-2">
            <Field label="Billing name" htmlFor="pay-name" error={errors.legalName}>
              <input id="pay-name" className={inputClass} value={billing.legalName} onChange={set("legalName")} maxLength={120} autoComplete="organization" />
            </Field>
          </div>
          <div className="sm:col-span-2">
            <Field label="Street address" htmlFor="pay-street" error={errors.street}>
              <input id="pay-street" className={inputClass} value={billing.street} onChange={set("street")} maxLength={160} autoComplete="street-address" />
            </Field>
          </div>
          <Field label="City" htmlFor="pay-city" error={errors.city}>
            <input id="pay-city" className={inputClass} value={billing.city} onChange={set("city")} maxLength={80} autoComplete="address-level2" />
          </Field>
          <Field label="State (optional)" htmlFor="pay-state">
            <input id="pay-state" className={inputClass} value={billing.state} onChange={set("state")} maxLength={80} autoComplete="address-level1" />
          </Field>
          <Field label={billing.country === "IN" ? "PIN code" : "Postal code"} htmlFor="pay-zip" error={errors.zip}>
            <input id="pay-zip" className={inputClass} value={billing.zip} onChange={set("zip")} maxLength={12} inputMode={billing.country === "IN" ? "numeric" : "text"} autoComplete="postal-code" />
          </Field>
          <Field label="Country" htmlFor="pay-country">
            <SelectMenu id="pay-country" value={billing.country} onChange={(v) => setBilling((b) => ({ ...b, country: v }))} options={COUNTRIES} />
          </Field>
          {billing.country === "IN" ? (
            <div className="sm:col-span-2">
              <Field label="GSTIN (optional)" hint="Added to your invoice for input tax credit." htmlFor="pay-gstin" error={errors.gstin}>
                <input id="pay-gstin" className={cx(inputClass, "uppercase")} value={billing.gstin} onChange={set("gstin")} maxLength={15} placeholder="22AAAAA0000A1Z5" />
              </Field>
            </div>
          ) : null}
        </div>

        <aside className="min-w-0 lg:border-l lg:border-[#eceee9] lg:pl-8">
          <div className="text-[13px] font-semibold text-[#111814]">Order summary</div>
          <dl className="mt-3 space-y-2 text-[13px]">
            <div className="flex justify-between gap-3"><dt className="text-[#5f6b64]">Campaign budget</dt><dd className="tabular-nums text-[#111814]">{formatInr(amount)}</dd></div>
            <div className="flex justify-between gap-3 text-[12.5px]"><dt className="pl-3 text-[#7a857e]">Paid to creators</dt><dd className="tabular-nums text-[#5f6b64]">{formatInr(toCreators)}</dd></div>
            <div className="flex justify-between gap-3 text-[12.5px]"><dt className="pl-3 text-[#7a857e]">Platform fee ({Math.round(feeRate * 100)}%, included)</dt><dd className="tabular-nums text-[#5f6b64]">{formatInr(amount - toCreators)}</dd></div>
            <div className="flex justify-between gap-3 border-t border-[#eceee9] pt-2 text-[15px] font-semibold"><dt className="text-[#111814]">Total due</dt><dd className="tabular-nums text-[#111814]">{formatInr(amount)}</dd></div>
          </dl>
          <button
            type="button"
            onClick={() => void pay()}
            disabled={busy}
            className="mt-4 inline-flex h-11 w-full items-center justify-center gap-2 rounded-[10px] bg-[#17251d] px-4 text-[14.5px] font-semibold text-white transition hover:bg-[#253a2d] disabled:opacity-60"
          >
            {busy ? <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white" /> : (
              <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden><rect x="4" y="9" width="12" height="8" rx="2" /><path d="M7 9V6.5a3 3 0 0 1 6 0V9" /></svg>
            )}
            {busy ? "Opening Payoneer…" : `Pay ${formatInr(amount)} securely`}
          </button>
          <ul className="mt-3 space-y-1.5 text-[12px] leading-5 text-[#6b7770]">
            <li>Processed by Payoneer. Card and bank details are entered on Payoneer&apos;s page; we never see them.</li>
            <li>Creators are paid from this budget as their reels are approved, and spend stops at the total.</li>
            <li>Your bank may show the charge in the processing currency.</li>
          </ul>
        </aside>
      </div>
    </section>
  );
}
