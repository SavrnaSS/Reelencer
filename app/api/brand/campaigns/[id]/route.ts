import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/route";
import { authenticate } from "@/lib/api/auth";
import { campaignDetail, ownedCampaign, requireBrand } from "@/lib/api/brandCampaigns";

/** One campaign with every tracked reel, its creators and its daily trend. */
export const GET = withApi({ auth: "user" }, async (req, context: { params: Promise<{ id: string }> }) => {
  const actor = await authenticate(req);
  const brand = await requireBrand(actor);
  const { id } = await context.params;
  const days = Number(new URL(req.url).searchParams.get("days")) || 30;
  const row = await ownedCampaign(brand.id, id);
  return NextResponse.json({ campaign: await campaignDetail(row, Math.min(90, Math.max(7, days))) });
});
