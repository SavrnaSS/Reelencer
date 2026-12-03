import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticate } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { NO_STORE_HEADERS } from "@/lib/api/gigApplications";
import { withApi } from "@/lib/api/route";
import { clientTaskSummary, listClientTaskQueue, reviewClientTasks } from "@/lib/api/clientTasks";
import { CLIENT_TASK_REJECT_REASONS } from "@/lib/clientTasks";

// Team review of client tasks. GET ?status=Pending|Approved|Rejected&gigId= for the queue with authenticity
// signals (?scope=summary for the nav badge); POST {action:"review", ids, decision, reason?, note?}.

export const GET = withApi({ auth: "admin" }, async (req) => {
  const params = req.nextUrl.searchParams;
  if (params.get("scope") === "summary") return NextResponse.json(await clientTaskSummary(), { headers: NO_STORE_HEADERS });
  return NextResponse.json(await listClientTaskQueue({ status: params.get("status"), gigId: params.get("gigId") || null }), { headers: NO_STORE_HEADERS });
});

const review = z.object({
  action: z.literal("review"),
  ids: z.array(z.uuid()).min(1).max(100),
  decision: z.enum(["Approved", "Rejected"]),
  reason: z.enum(CLIENT_TASK_REJECT_REASONS.map((r) => r.id) as [string, ...string[]]).optional(),
  note: z.string().trim().max(1000).optional(),
}).refine((v) => v.decision !== "Rejected" || !!v.reason, { message: "Pick a reason for the creator.", path: ["reason"] })
  .refine((v) => v.reason !== "other" || (v.note?.length ?? 0) >= 5, { message: "Write a short note for the creator.", path: ["note"] });

export const POST = withApi({ auth: "admin", rateLimit: 120 }, async (req) => {
  const actor = await authenticate(req);
  const parsed = review.safeParse(await req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? "Invalid request.", "invalid_input");
  const { ids, decision, reason, note } = parsed.data;
  return NextResponse.json(await reviewClientTasks({ userId: actor.user.id }, { ids: [...new Set(ids)], decision, reason, note }), { headers: NO_STORE_HEADERS });
});
