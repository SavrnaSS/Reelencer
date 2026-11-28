import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/route";
import { authenticate } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { requireBrand } from "@/lib/api/brandCampaigns";
import { syncLatestForCampaign } from "@/lib/api/campaignPayments";

/** Re-checks the campaign's latest payment with the provider (after returning from checkout, or "check again"). */
export const POST = withApi({ auth: "user", rateLimit: 30 }, async (req, context: { params: Promise<{ id: string }> }) => {
  const actor = await authenticate(req);
  const brand = await requireBrand(actor);
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(404, "Campaign not found.", "not_found");
  return NextResponse.json({ ok: true, ...(await syncLatestForCampaign(req, brand, id)) });
});
