import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/route";
import { runInviteWindow } from "@/lib/api/whatsappInvites";

// Called every minute by the scheduler (CRON_SECRET bearer). Drains due WhatsApp invites for ~45 s, waking for each
// one as it falls due. Safe to overlap with another run or an in-request send: every invite is leased to one sender.
export const runtime = "nodejs";
export const maxDuration = 60;
export const POST = withApi({ auth: "service" }, async () => NextResponse.json(await runInviteWindow()));
