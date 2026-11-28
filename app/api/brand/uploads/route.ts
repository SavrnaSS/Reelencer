import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/route";
import { authenticate } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { validateUpload } from "@/lib/api/uploads";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { requireBrand } from "@/lib/api/brandCampaigns";

export const runtime = "nodejs";

// Sample videos (and their poster frames) brands attach to a campaign: the same public "See the work" samples gigs
// show, plus the brand's logo (cropped square in the browser). Stored in the same bucket as gig media under the
// brand's own folder.
const BUCKET = "gig-brief-media";
const PURPOSES = {
  sample: { types: ["video/mp4", "video/webm", "video/quicktime"], maxBytes: 50 * 1024 * 1024 },
  "sample-poster": { types: ["image/jpeg", "image/png", "image/webp"], maxBytes: 2 * 1024 * 1024 },
  logo: { types: ["image/png", "image/jpeg", "image/webp"], maxBytes: 2 * 1024 * 1024 },
} as const;
const FOLDERS: Record<keyof typeof PURPOSES, string> = { sample: "samples", "sample-poster": "posters", logo: "logos" };

const safeName = (name: string) => name.replace(/[^a-zA-Z0-9._-]/g, "-").slice(-80);

export const POST = withApi({ auth: "user", maxBytes: 52 * 1024 * 1024, rateLimit: 20 }, async (req) => {
  const actor = await authenticate(req);
  const brand = await requireBrand(actor);
  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new ApiError(400, "Choose a file to upload.", "invalid_input");
  const purpose = String(form.get("purpose") ?? "sample") as keyof typeof PURPOSES;
  const rule = PURPOSES[purpose];
  if (!rule) throw new ApiError(400, "Unknown upload purpose.", "invalid_input");
  await validateUpload(file, [...rule.types], rule.maxBytes);

  const ext = (file.name.split(".").pop() || (purpose === "sample" ? "mp4" : "png")).toLowerCase().replace(/[^a-z0-9]/g, "");
  const path = `brands/${brand.id}/${FOLDERS[purpose]}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName(file.name || `upload.${ext}`)}`;
  const sb = supabaseAdmin();
  const { error } = await sb.storage.from(BUCKET).upload(path, new Uint8Array(await file.arrayBuffer()), {
    contentType: file.type || "application/octet-stream",
    cacheControl: "31536000",
    upsert: false,
  });
  if (error) throw new ApiError(503, "The upload didn't go through. Please try again.", "upload_failed");
  const { data } = sb.storage.from(BUCKET).getPublicUrl(path);
  return NextResponse.json({ ok: true, url: data.publicUrl });
});
