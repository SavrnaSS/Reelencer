import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/route";
import { applicationByToken, submitApplication } from "@/lib/api/brandApplications";

/** Apply to Brand Studio. No account needed: one is created when the team approves the application. */
export const POST = withApi({ auth: "public", maxBytes: 64 * 1024 }, async (req) => {
  return NextResponse.json({ ok: true, ...(await submitApplication(req, await req.json())) });
});

/** An application's status, for the private link the applicant was given. */
export const GET = withApi({ auth: "public" }, async (req) => {
  const token = new URL(req.url).searchParams.get("token") ?? "";
  return NextResponse.json({ application: await applicationByToken(token) });
});
