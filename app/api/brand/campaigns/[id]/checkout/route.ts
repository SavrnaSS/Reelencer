import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/route";
import { authenticate } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { requireBrand } from "@/lib/api/brandCampaigns";
import { startCheckout } from "@/lib/api/campaignPayments";

/** Starts a Payoneer checkout for an approved campaign; returns where to send the brand. */
export const POST = withApi({ auth: "user", rateLimit: 10, maxBytes: 8 * 1024 }, async (req, context: { params: Promise<{ id: string }> }) => {
  const actor = await authenticate(req);
  const brand = await requireBrand(actor);
  const { id } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new ApiError(404, "Campaign not found.", "not_found");
  const body = await req.json().catch(() => null);
  return NextResponse.json({ ok: true, ...(await startCheckout(req, brand, id, body?.billing, actor.user.email)) });
});
