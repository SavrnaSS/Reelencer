import { NextResponse } from "next/server";
import { z } from "zod";
import { withApi } from "@/lib/api/route";
import { authenticate } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { approveApplication, listApplications, rejectApplication, resendAccess, setBrandAccess, type ApplicationScope } from "@/lib/api/brandApplications";

const SCOPES: ApplicationScope[] = ["pending", "approved", "rejected", "all"];

export const GET = withApi({ auth: "admin" }, async (req) => {
  const requested = new URL(req.url).searchParams.get("scope") as ApplicationScope | null;
  const scope = requested && SCOPES.includes(requested) ? requested : "pending";
  return NextResponse.json(await listApplications(scope));
});

const actionInput = z.object({
  id: z.uuid(),
  action: z.enum(["approve", "reject", "resend", "suspend", "reactivate"]),
  note: z.string().trim().max(1000).default(""),
  publishCampaign: z.boolean().default(true),
  funding: z.enum(["unfunded", "invoiced", "funded"]).default("invoiced"),
}).strict();

/** Approve (creates the brand's account, profile and first campaign), reject, resend the sign-in link, or suspend / reactivate access. */
export const POST = withApi({ auth: "admin", rateLimit: 60 }, async (req) => {
  const actor = await authenticate(req);
  const parsed = actionInput.safeParse(await req.json());
  if (!parsed.success) throw new ApiError(400, "Invalid request.", "invalid_input");
  const body = parsed.data;
  if (body.action === "approve") return NextResponse.json(await approveApplication(req, actor.user.id, body.id, { publish: body.publishCampaign, funding: body.funding, note: body.note }));
  if (body.action === "reject") return NextResponse.json(await rejectApplication(req, actor.user.id, body.id, body.note));
  if (body.action === "suspend" || body.action === "reactivate") return NextResponse.json(await setBrandAccess(actor.user.id, body.id, body.action === "suspend" ? "suspended" : "active", body.note));
  return NextResponse.json(await resendAccess(req, body.id));
});
