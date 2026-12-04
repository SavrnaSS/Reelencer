import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticate } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { NO_STORE_HEADERS } from "@/lib/api/gigApplications";
import { withApi } from "@/lib/api/route";
import { remindAccountSetup, SETUP_REMINDER_BATCH } from "@/lib/api/setupReminders";

// Admin: email personalised reminders to creators who applied to a Content Posting gig but haven't linked their
// account yet. Up to 25 applications per request; the console sends bigger selections in batches.

const body = z.object({ applicationIds: z.array(z.uuid()).min(1, "Pick at least one application.").max(SETUP_REMINDER_BATCH) });

export const POST = withApi({ auth: "admin", rateLimit: 60 }, async (req) => {
  const actor = await authenticate(req);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? "Invalid request.", "invalid_input");
  return NextResponse.json(await remindAccountSetup({ userId: actor.user.id }, parsed.data.applicationIds), { headers: NO_STORE_HEADERS });
});
