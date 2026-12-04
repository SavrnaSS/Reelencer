"use client";

import { useDeferredValue, useMemo, useState } from "react";
import ClientGuidePanel from "@/app/dashboard/ClientGuidePanel";
import { guideStats, parseClientGuide } from "@/lib/clientGuide";

// Under the gig form's Client guide box: what creators will get from the text as typed, what's missing, and a
// preview of the panel exactly as approved creators see it (nothing is remembered from the preview).
export default function ClientGuidePreview({ text, company, active }: { text: string; company: string; active: boolean }) {
  const deferred = useDeferredValue(text);
  const guide = useMemo(() => parseClientGuide(deferred), [deferred]);
  const [open, setOpen] = useState(false);
  if (!guide) return null;
  const stats = guideStats(guide);
  const found = [
    `${stats.parts} tab${stats.parts === 1 ? "" : "s"}`,
    stats.keywords ? `${stats.keywords} search keyword${stats.keywords === 1 ? "" : "s"}` : null,
    stats.messages ? `${stats.messages} copyable message${stats.messages === 1 ? "" : "s"}` : null,
    stats.checklist ? `${stats.checklist}-item daily checklist` : null,
    stats.links ? `${stats.links} link${stats.links === 1 ? "" : "s"}` : null,
  ].filter(Boolean) as string[];
  const tips = [
    !stats.keywords && "List search terms with • after a line mentioning \"keywords\" to make them tap-to-copy.",
    !stats.messages && "Put the DM under a **Reference DM** heading (or start its line with >) to give it a Copy button.",
    !active && "Creators see this only when the payout type is Per task.",
  ].filter(Boolean) as string[];

  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11.5px] font-medium text-[#5f6f65]">Creators get:</span>
        {found.map((item) => (
          <span key={item} className="rounded-[999px] bg-[#e8f3ec] px-2 py-0.5 text-[11.5px] font-semibold text-[#1f5131]">{item}</span>
        ))}
        <button type="button" onClick={() => setOpen(!open)} className="ml-auto rounded-md px-2 py-1 text-[12px] font-semibold text-[#1f6b3d] hover:bg-[#eef5f0]">
          {open ? "Hide preview" : "Preview as creator"}
        </button>
      </div>
      {tips.length ? (
        <ul className="grid gap-0.5">
          {tips.map((tip) => <li key={tip} className="text-[11.5px] leading-4 text-[#8a5a12]">• {tip}</li>)}
        </ul>
      ) : null}
      {open ? (
        <div className="@container rounded-xl border border-dashed border-[#cfd8d1] bg-[#f6f7f5] pb-4">
          <ClientGuidePanel guide={guide} company={company.trim() || "The brand"} groupLink="https://chat.whatsapp.com/" groupJoined defaultOpen preview />
        </div>
      ) : null}
    </div>
  );
}
