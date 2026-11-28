"use client";

import { useEffect, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from "react";
import { cx } from "@/app/dashboard/dashboardUi";
import { supabase } from "@/lib/supabaseClient";
import { inputClass, studio } from "./brandUi";

// The brand's logo: dropped or picked, cropped square in the browser (drag to position, zoom), exported as a 512px
// PNG and uploaded to the brand's own storage folder. Creators see it on every gig the brand publishes.

const ACCEPT = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"];
const MAX_INPUT_BYTES = 10 * 1024 * 1024;
const OUTPUT = 512;
const MIN_SIDE = 64;
const FRAME = 224; // crop frame size on screen, in CSS pixels

type Draft = { src: string; image: HTMLImageElement; width: number; height: number };
type Fill = "transparent" | "white" | "dark";
const FILLS: Array<{ id: Fill; label: string; swatch: string }> = [
  { id: "transparent", label: "Transparent", swatch: "bg-[conic-gradient(#e5e7e4_25%,#fff_0_50%,#e5e7e4_0_75%,#fff_0)] bg-[length:12px_12px]" },
  { id: "white", label: "White", swatch: "bg-white" },
  { id: "dark", label: "Dark", swatch: "bg-[#0f2d24]" },
];

function loadImage(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("That file couldn't be read as an image."));
    image.src = src;
  });
}

/** POSTs the logo with upload progress (fetch can't report it). */
function upload(blob: Blob, token: string, onProgress: (ratio: number) => void) {
  return new Promise<string>((resolve, reject) => {
    const form = new FormData();
    form.append("file", blob, "logo.png");
    form.append("purpose", "logo");
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/brand/uploads");
    xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (event) => { if (event.lengthComputable) onProgress(event.loaded / event.total); };
    xhr.onload = () => {
      let body: { url?: string; error?: string } = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* fall through */ }
      if (xhr.status >= 200 && xhr.status < 300 && body.url) resolve(body.url);
      else reject(new Error(body.error || "The upload didn't go through. Please try again."));
    };
    xhr.onerror = () => reject(new Error("Network error while uploading. Check your connection and try again."));
    xhr.send(form);
  });
}

export default function LogoField({ value, onChange, brandName, preview, onBusyChange }: {
  value: string; onChange: (url: string) => void; brandName: string; preview: boolean; onBusyChange?: (busy: boolean) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [fill, setFill] = useState<Fill>("transparent");
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [broken, setBroken] = useState(false);
  const [linkMode, setLinkMode] = useState(false);
  const [linkDraft, setLinkDraft] = useState("");
  const pan = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const busy = progress !== null;

  useEffect(() => { onBusyChange?.(busy || !!draft); }, [busy, draft, onBusyChange]);
  useEffect(() => () => { if (draft) URL.revokeObjectURL(draft.src); }, [draft]);

  // Base scale: the whole image fits the frame ("contain"), so nothing is cut off until the brand zooms in.
  const baseScale = draft ? FRAME / Math.max(draft.width, draft.height) : 1;
  const shownW = draft ? draft.width * baseScale * zoom : 0;
  const shownH = draft ? draft.height * baseScale * zoom : 0;
  /** Keeps at least part of the image inside the frame. */
  const clamp = (x: number, y: number, w = shownW, h = shownH) => {
    const limitX = Math.max(0, (w - FRAME) / 2) + FRAME / 3;
    const limitY = Math.max(0, (h - FRAME) / 2) + FRAME / 3;
    return { x: Math.max(-limitX, Math.min(limitX, x)), y: Math.max(-limitY, Math.min(limitY, y)) };
  };

  async function pick(file: File | undefined) {
    setError(null);
    if (!file) return;
    if (!ACCEPT.includes(file.type)) { setError("Use a PNG, JPG, WebP or SVG image."); return; }
    if (file.size > MAX_INPUT_BYTES) { setError("Images must be 10 MB or smaller."); return; }
    const src = URL.createObjectURL(file);
    try {
      const image = await loadImage(src);
      // SVGs without an intrinsic size report 0: treat them as square.
      const width = image.naturalWidth || OUTPUT;
      const height = image.naturalHeight || OUTPUT;
      if (Math.min(width, height) < MIN_SIDE) throw new Error(`This image is too small (${width}×${height}). Use one at least ${MIN_SIDE}px on each side; 512px or more looks sharpest.`);
      setDraft({ src, image, width, height });
      setZoom(1);
      setOffset({ x: 0, y: 0 });
      setFill(file.type === "image/jpeg" ? "white" : "transparent");
    } catch (cause) {
      URL.revokeObjectURL(src);
      setError(cause instanceof Error ? cause.message : "That file couldn't be read as an image.");
    }
  }

  /** Renders the crop at 512×512, exactly as framed on screen. */
  function render(): Promise<Blob> {
    if (!draft) return Promise.reject(new Error("Choose an image first."));
    const canvas = document.createElement("canvas");
    canvas.width = OUTPUT;
    canvas.height = OUTPUT;
    const ctx = canvas.getContext("2d");
    if (!ctx) return Promise.reject(new Error("Your browser couldn't prepare the image."));
    if (fill !== "transparent") { ctx.fillStyle = fill === "white" ? "#ffffff" : "#0f2d24"; ctx.fillRect(0, 0, OUTPUT, OUTPUT); }
    const k = OUTPUT / FRAME;
    const w = shownW * k;
    const h = shownH * k;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(draft.image, OUTPUT / 2 + offset.x * k - w / 2, OUTPUT / 2 + offset.y * k - h / 2, w, h);
    return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Couldn't export the image."))), "image/png"));
  }

  async function save() {
    setError(null);
    try {
      const blob = await render();
      if (preview) {
        // Preview mode saves nothing: show the result on this screen only.
        onChange(URL.createObjectURL(blob));
        setBroken(false);
        setDraft(null);
        return;
      }
      setProgress(0);
      const { data } = await supabase.auth.getSession();
      if (!data.session?.access_token) throw new Error("Your session has ended. Please sign in again.");
      const url = await upload(blob, data.session.access_token, setProgress);
      onChange(url);
      setBroken(false);
      setDraft(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The upload didn't go through. Please try again.");
    } finally {
      setProgress(null);
    }
  }

  function applyLink() {
    const raw = linkDraft.trim();
    let ok = false;
    try { ok = new URL(raw).protocol === "https:"; } catch { ok = false; }
    if (!ok) { setError("Use an https:// link to an image."); return; }
    setError(null);
    setBroken(false);
    onChange(raw);
    setLinkMode(false);
    setLinkDraft("");
  }

  const onDrop = (event: DragEvent) => { event.preventDefault(); setDragging(false); void pick(event.dataTransfer.files?.[0]); };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId);
    pan.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pan.current) return;
    setOffset(clamp(pan.current.ox + event.clientX - pan.current.x, pan.current.oy + event.clientY - pan.current.y));
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = event.shiftKey ? 10 : 2;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const move = moves[event.key];
    if (move) { event.preventDefault(); setOffset((o) => clamp(o.x + move[0], o.y + move[1])); return; }
    if (event.key === "+" || event.key === "=") { event.preventDefault(); changeZoom(Math.min(3, zoom + 0.1)); }
    if (event.key === "-") { event.preventDefault(); changeZoom(Math.max(0.5, zoom - 0.1)); }
  };
  const changeZoom = (next: number) => {
    if (!draft) return;
    setZoom(next);
    const w = draft.width * baseScale * next;
    const h = draft.height * baseScale * next;
    setOffset((o) => clamp(o.x, o.y, w, h));
  };
  const initials = brandName.trim().split(/\s+/).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "B";
  const showLogo = value && !broken;

  if (draft) {
    return (
      <div className={cx(studio.menuIn, "rounded-xl border border-[#dde2db] bg-white p-4")}>
        <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
          <div className="mx-auto shrink-0 sm:mx-0">
            <div
              role="application"
              aria-label="Logo crop. Drag or use the arrow keys to position, plus and minus to zoom."
              tabIndex={0}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={() => { pan.current = null; }}
              onPointerCancel={() => { pan.current = null; }}
              onKeyDown={onKeyDown}
              onWheel={(e) => changeZoom(Math.max(0.5, Math.min(3, zoom - e.deltaY * 0.002)))}
              className={cx("relative cursor-grab touch-none select-none overflow-hidden rounded-2xl outline-none ring-[#2f7d3a]/30 focus-visible:ring-4 active:cursor-grabbing", FILLS.find((f) => f.id === fill)!.swatch)}
              style={{ width: FRAME, height: FRAME }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={draft.src}
                alt=""
                draggable={false}
                className="pointer-events-none absolute left-1/2 top-1/2 max-w-none"
                style={{ width: shownW, height: shownH, transform: `translate(calc(-50% + ${offset.x}px), calc(-50% + ${offset.y}px))` }}
              />
              <div aria-hidden className="pointer-events-none absolute inset-0 rounded-2xl shadow-[inset_0_0_0_1px_rgba(15,45,36,0.12)]" />
              {/* Safe area: gig cards round the corners, so keep the mark inside this. */}
              <div aria-hidden className="pointer-events-none absolute inset-[10%] rounded-[24%] border border-dashed border-[#2f7d3a]/60" />
            </div>
            <p className="mt-2 text-center text-[11.5px] text-[#7a827c]">Drag to position · keep it inside the dashed line</p>
          </div>

          <div className="min-w-0 flex-1 space-y-4">
            <div>
              <label htmlFor="logo-zoom" className="flex items-center justify-between text-[13px] font-semibold text-[#111814]">
                <span>Zoom</span><span className="tabular-nums text-[#557063]">{Math.round(zoom * 100)}%</span>
              </label>
              <input id="logo-zoom" type="range" min={0.5} max={3} step={0.01} value={zoom} onChange={(e) => changeZoom(Number(e.target.value))} className={cx(studio.range, "mt-2 w-full")} style={{ ["--fill" as string]: `${((zoom - 0.5) / 2.5) * 100}%` }} />
            </div>
            <div>
              <div className="text-[13px] font-semibold text-[#111814]">Background</div>
              <div role="radiogroup" aria-label="Background" className="mt-2 flex flex-wrap gap-1.5">
                {FILLS.map((f) => (
                  <button key={f.id} type="button" role="radio" aria-checked={fill === f.id} onClick={() => setFill(f.id)} className={cx("inline-flex h-9 items-center gap-2 rounded-[10px] border px-3 text-[12.5px] font-semibold transition", fill === f.id ? "border-[#2f7d3a] bg-[#eef6ec] text-[#14381f]" : "border-[#dde2db] bg-white text-[#3c4a42] hover:border-[#c4ccc2]")}>
                    <span aria-hidden className={cx("h-4 w-4 rounded-full ring-1 ring-[#0f2d24]/15", f.swatch)} />{f.label}
                  </button>
                ))}
              </div>
            </div>
            <button type="button" onClick={() => { setZoom(1); setOffset({ x: 0, y: 0 }); }} className="text-[12.5px] font-semibold text-[#2b5d4a] underline-offset-4 hover:underline">Reset position</button>
            {progress !== null ? (
              <div className="space-y-1" role="status" aria-live="polite">
                <div className="h-1.5 overflow-hidden rounded-full bg-[#eceee9]"><div className="h-full rounded-full bg-[#2f7d3a] transition-[width] duration-200" style={{ width: `${Math.max(6, progress * 100)}%` }} /></div>
                <p className="text-[12px] text-[#557063]">Uploading… {Math.round(progress * 100)}%</p>
              </div>
            ) : null}
            {error ? <p className="rounded-lg bg-[#fdf2f1] px-3 py-2 text-[12.5px] font-medium text-[#b42318]" role="alert">{error}</p> : null}
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => void save()} className="inline-flex h-10 items-center justify-center rounded-[10px] bg-[#17251d] px-4 text-[13.5px] font-semibold text-white transition hover:bg-[#0f1a14] disabled:opacity-60">
                {busy ? "Uploading…" : preview ? "Use this logo" : "Upload logo"}
              </button>
              <button type="button" disabled={busy} onClick={() => { setDraft(null); setError(null); }} className="inline-flex h-10 items-center justify-center rounded-[10px] border border-[#dde2db] bg-white px-4 text-[13.5px] font-semibold text-[#111814] hover:bg-[#f6f7f4] disabled:opacity-60">Cancel</button>
            </div>
            {preview ? <p className="text-[12px] text-[#7a827c]">Preview mode: the logo stays on this screen and isn&apos;t uploaded.</p> : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cx("flex flex-col gap-4 rounded-xl border border-dashed p-4 transition sm:flex-row sm:items-center", dragging ? "border-[#2f7d3a] bg-[#eef6ec]" : "border-[#d5dbd3] bg-white/70")}
      >
        <div className="flex min-w-0 items-center gap-3">
          {showLogo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={value} alt={`${brandName || "Brand"} logo`} className="h-16 w-16 shrink-0 rounded-2xl border border-[#e3e7e1] bg-white object-cover" onError={() => setBroken(true)} />
          ) : (
            <span aria-hidden className="grid h-16 w-16 shrink-0 place-items-center rounded-2xl bg-[#e5efe2] text-[18px] font-bold text-[#14381f]">{initials}</span>
          )}
          {/* How it reads on a gig: the logo next to the brand name, as in creators' Find tab. */}
          <div className="min-w-0 rounded-xl border border-[#eceee9] bg-white px-3 py-2 shadow-[0_1px_2px_rgba(16,28,20,0.05)]">
            <div className="flex min-w-0 items-center gap-2">
              {showLogo ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={value} alt="" className="h-7 w-7 shrink-0 rounded-lg border border-[#eceee9] object-cover" />
              ) : (
                <span aria-hidden className="grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[#e5efe2] text-[10px] font-bold text-[#14381f]">{initials}</span>
              )}
              <span className="truncate text-[13px] font-semibold text-[#1a201c]">{brandName || "Your brand"}</span>
              <span className="shrink-0 text-[12px] font-medium text-[#2e7d4f]">✓ Verified</span>
            </div>
            <div className="mt-0.5 text-[11px] text-[#8a928c]">How creators see you on gigs</div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <button type="button" onClick={() => inputRef.current?.click()} className="inline-flex h-10 items-center gap-1.5 rounded-[10px] bg-[#17251d] px-4 text-[13.5px] font-semibold text-white transition hover:bg-[#0f1a14]">
            <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4" aria-hidden><path d="M10 13V4M6.5 7.5 10 4l3.5 3.5M4 13.5V15a1.5 1.5 0 0 0 1.5 1.5h9A1.5 1.5 0 0 0 16 15v-1.5" /></svg>
            {value ? "Replace" : "Upload logo"}
          </button>
          {value ? <button type="button" onClick={() => { onChange(""); setBroken(false); }} className="inline-flex h-10 items-center rounded-[10px] border border-[#dde2db] bg-white px-3.5 text-[13.5px] font-semibold text-[#b42318] hover:bg-[#fdf6f5]">Remove</button> : null}
        </div>
        <input ref={inputRef} type="file" accept={ACCEPT.join(",")} className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#7a827c]">
        <span>PNG, JPG, WebP or SVG. You&apos;ll crop it square next. You can also drop a file here.</span>
        <button type="button" onClick={() => { setLinkMode((v) => !v); setError(null); }} className="font-semibold text-[#2b5d4a] underline-offset-4 hover:underline">{linkMode ? "Cancel" : "Use a link instead"}</button>
      </div>
      {linkMode ? (
        <div className="flex gap-2">
          <input aria-label="Logo link" className={inputClass} value={linkDraft} onChange={(e) => setLinkDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); applyLink(); } }} maxLength={2048} placeholder="https://…/logo.png" inputMode="url" />
          <button type="button" onClick={applyLink} className="h-11 shrink-0 rounded-[10px] border border-[#dde2db] bg-white px-4 text-[13.5px] font-semibold text-[#111814] hover:bg-[#f6f7f4]">Use</button>
        </div>
      ) : null}
      {broken ? <p className="rounded-lg bg-[#fff8ec] px-3 py-2 text-[12.5px] font-medium text-[#825317]" role="alert">This logo couldn&apos;t be loaded. Upload it again or use another link.</p> : null}
      {error ? <p className="rounded-lg bg-[#fdf2f1] px-3 py-2 text-[12.5px] font-medium text-[#b42318]" role="alert">{error}</p> : null}
    </div>
  );
}
