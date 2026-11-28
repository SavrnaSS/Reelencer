import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/route";
import { authenticate } from "@/lib/api/auth";
import { databaseError } from "@/lib/api/errors";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { BRAND_HOME_HREF, CREATOR_HOME_HREF } from "@/lib/routes";

export const POST = withApi({ auth: "user" }, async req => {
  const actor = await authenticate(req);
  const { data, error } = await supabaseAdmin().rpc("bootstrap_worker", { p_user: actor.user.id });
  databaseError(error);
  // Brands land in Brand Studio. Before the brand migration the table is missing, so everyone else carries on as before.
  const brand = actor.isAdmin ? null : await supabaseAdmin().from("brand_accounts").select("id").eq("user_id", actor.user.id).maybeSingle();
  const home = actor.isAdmin ? "/admin" : brand?.data ? BRAND_HOME_HREF : CREATOR_HOME_HREF;
  return NextResponse.json({ ...data, role: actor.isAdmin ? "Admin" : "Worker", ok: true, redirectTo: home });
});
