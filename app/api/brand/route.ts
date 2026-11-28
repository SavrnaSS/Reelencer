import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/lib/api/route";
import { authenticate } from "@/lib/api/auth";
import { ApiError, databaseError } from "@/lib/api/errors";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { brandDashboard, brandView, findBrand } from "@/lib/api/brandCampaigns";
import { withGigLogo } from "@/lib/gigLogo";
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
  const current = await findBrand(actor.user.id);
  if (!current) throw new ApiError(403, "Apply to Brand Studio first; we'll set up your brand when it's approved.", "brand_application_required");
  const parsed = profileInput.safeParse(await req.json());
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? "Check the brand details.", "invalid_input");
  const p = parsed.data;
  const { data, error } = await supabaseAdmin().from("brand_accounts").update({
    company_name: p.companyName, website: p.website, category: p.category,
    contact_name: p.contactName, phone: p.phone, logo_url: p.logoUrl, monthly_budget: p.monthlyBudget,
    updated_at: new Date().toISOString(),
  }).eq("user_id", actor.user.id).select("*").single();
  databaseError(error);
  // A new logo also shows on the brand's published gigs, so creators see the same brand everywhere.
  const logoSynced = current.logo_url === p.logoUrl ? 0 : await syncGigLogos(current.id, p.logoUrl);
  return NextResponse.json({ ok: true, brand: brandView(data), logoSynced });
});

async function syncGigLogos(brandId: string, logoUrl: string) {
  const sb = supabaseAdmin();
  const campaigns = await sb.from("brand_campaigns").select("gig_id").eq("brand_id", brandId).not("gig_id", "is", null);
  databaseError(campaigns.error);
  const gigIds = [...new Set((campaigns.data ?? []).map((c) => String(c.gig_id)))];
  if (!gigIds.length) return 0;
  const gigs = await sb.from("gigs").select("id,requirements").in("id", gigIds);
  databaseError(gigs.error);
  let synced = 0;
  for (const gig of gigs.data ?? []) {
    const requirements = Array.isArray(gig.requirements) ? (gig.requirements as string[]) : [];
    const next = withGigLogo(requirements, logoUrl);
    if (JSON.stringify(next) === JSON.stringify(requirements)) continue;
    const { error } = await sb.from("gigs").update({ requirements: next }).eq("id", gig.id);
    databaseError(error);
    synced += 1;
  }
  return synced;
}
