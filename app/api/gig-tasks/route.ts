import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticate } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { NO_STORE_HEADERS } from "@/lib/api/gigApplications";
import { withApi } from "@/lib/api/route";
import { listOwnClientTasks, submitClientTasks, withdrawClientTask } from "@/lib/api/clientTasks";
import { CLIENT_TASK_LIMITS } from "@/lib/clientTasks";

// Client tasks on Project gigs paid per task. Creators: GET ?applicationId= for their clients and earnings,
// POST {applicationId, entries:[{email, name?, proofUrl?, note?}]} to send clients for review,
// DELETE {applicationId, id} to take back a client that hasn't been reviewed yet.

export const GET = withApi({ auth: "user" }, async (req) => {
  const actor = await authenticate(req);
  const parsed = z.uuid().safeParse(req.nextUrl.searchParams.get("applicationId"));
  if (!parsed.success) throw new ApiError(400, "applicationId is required.", "invalid_input");
  return NextResponse.json(await listOwnClientTasks({ aliases: actor.aliases }, parsed.data), { headers: NO_STORE_HEADERS });
});

const proof = z.string().trim().max(CLIENT_TASK_LIMITS.proof).refine((v) => !v || /^https:\/\/\S+$/i.test(v), "Proof must be an https:// link.").optional();
const body = z.object({
  applicationId: z.uuid(),
  entries: z.array(z.object({
    email: z.string().trim().min(1, "Enter the client's email.").max(254),
    name: z.string().trim().max(CLIENT_TASK_LIMITS.name).optional(),
    proofUrl: proof,
    note: z.string().trim().max(CLIENT_TASK_LIMITS.note).optional(),
  })).min(1, "Add at least one client email.").max(CLIENT_TASK_LIMITS.batch, `Send up to ${CLIENT_TASK_LIMITS.batch} clients at a time.`),
});

export const POST = withApi({ auth: "user", rateLimit: 30 }, async (req) => {
  const actor = await authenticate(req);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? "Invalid request.", "invalid_input");
  const result = await submitClientTasks({ userId: actor.user.id, email: actor.user.email, aliases: actor.aliases }, parsed.data.applicationId, parsed.data.entries);
  return NextResponse.json(result, { headers: NO_STORE_HEADERS });
});

const withdrawal = z.object({ applicationId: z.uuid(), id: z.uuid() });

export const DELETE = withApi({ auth: "user", rateLimit: 30 }, async (req) => {
  const actor = await authenticate(req);
  const parsed = withdrawal.safeParse(await req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(400, "Choose a client to remove.", "invalid_input");
  const result = await withdrawClientTask({ userId: actor.user.id, aliases: actor.aliases }, parsed.data.applicationId, parsed.data.id);
  return NextResponse.json(result, { headers: NO_STORE_HEADERS });
});
