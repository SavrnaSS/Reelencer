import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/route";
import { ApiError } from "@/lib/api/errors";
import { sendAccessForToken } from "@/lib/api/brandApplications";

/** Approved brands sign in with a link, not a password: this emails a fresh one to the application's address. */
export const POST = withApi({ auth: "public", maxBytes: 4 * 1024 }, async (req) => {
  const body = await req.json().catch(() => null);
  const token = typeof body?.token === "string" ? body.token : "";
  if (!token) throw new ApiError(400, "Invalid request.", "invalid_input");
  return NextResponse.json(await sendAccessForToken(req, token));
});
