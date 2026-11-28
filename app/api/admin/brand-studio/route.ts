import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/route";
import { databaseError } from "@/lib/api/errors";
import { supabaseAdmin } from "@/lib/supabaseAdmin";

/** Brand Studio queue counts for the admin tabs, re-read whenever the live admin channel reports a brand change. */
export const GET = withApi({ auth: "admin" }, async () => {
  const sb = supabaseAdmin();
  const count = (table: "brand_applications" | "brand_campaigns", status: string) =>
    sb.from(table).select("id", { count: "exact", head: true }).eq("status", status);
  const results = await Promise.all([
    count("brand_applications", "pending"), count("brand_applications", "approved"), count("brand_applications", "rejected"),
    count("brand_campaigns", "in_review"), count("brand_campaigns", "awaiting_payment"), count("brand_campaigns", "live"),
  ]);
  for (const result of results) databaseError(result.error);
  const [pending, approved, rejected, review, awaitingPayment, live] = results.map((r) => r.count ?? 0);
  return NextResponse.json(
    { applications: { pending, approved, rejected }, campaigns: { review, awaitingPayment, live } },
    { headers: { "Cache-Control": "no-store" } },
  );
});
