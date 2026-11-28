import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/lib/api/route";
import { authenticate } from "@/lib/api/auth";
import { ApiError, databaseError } from "@/lib/api/errors";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { brandDashboard, brandView, findBrand } from "@/lib/api/brandCampaigns";
import { latestApplicationForEmail } from "@/lib/api/brandApplications";

const https = z.string().trim().max(2048).refine((value) => {
  if (!value) return true;
  try { return new URL(value).protocol === "https:"; } catch { return false; }
}, "Use an https:// link.");

const profileInput = z.object({
  companyName: z.string().trim().min(2, "Enter your brand name.").max(120),
  website: z.string().trim().max(300).default(""),
  category: z.string().trim().max(60).default(""),
  contactName: z.string().trim().max(120).default(""),
  phone: z.string().trim().max(30).default(""),
  logoUrl: https.default(""),
  monthlyBudget: z.string().trim().max(40).default(""),
}).strict();

/** The signed-in brand's profile, campaigns and live results; `brand: null` until they set up a profile. */
export const GET = withApi({ auth: "user" }, async (req) => {
  const actor = await authenticate(req);
  const brand = await findBrand(actor.user.id);
  // A cheap check used after sign-in to choose between Brand Studio and the creator dashboard.
  if (new URL(req.url).searchParams.get("probe") === "1") return NextResponse.json({ isBrand: !!brand });
  // No brand yet: show where their application stands (matched on the verified sign-in email).
  if (!brand) return NextResponse.json({ brand: null, campaigns: [], portfolio: null, attention: [], application: await latestApplicationForEmail(actor.user.email) });
  const days = Number(new URL(req.url).searchParams.get("days")) || 30;
  return NextResponse.json(await brandDashboard(brand, Math.min(90, Math.max(7, days))));
});

/** Updates the signed-in brand's profile. New brands apply instead; approval creates the profile. */
export const POST = withApi({ auth: "user", rateLimit: 20 }, async (req) => {
  const actor = await authenticate(req);
  if (!(await findBrand(actor.user.id))) throw new ApiError(403, "Apply to Brand Studio first; we'll set up your brand when it's approved.", "brand_application_required");
  const parsed = profileInput.safeParse(await req.json());
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? "Check the brand details.", "invalid_input");
  const p = parsed.data;
  const { data, error } = await supabaseAdmin().from("brand_accounts").update({
    company_name: p.companyName, website: p.website, category: p.category,
    contact_name: p.contactName, phone: p.phone, logo_url: p.logoUrl, monthly_budget: p.monthlyBudget,
    updated_at: new Date().toISOString(),
  }).eq("user_id", actor.user.id).select("*").single();
  databaseError(error);
  return NextResponse.json({ ok: true, brand: brandView(data) });
});
