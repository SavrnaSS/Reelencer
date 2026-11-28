"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "@/app/dashboard/dashboardUi";
import studio from "./brandStudio.module.css";

type Tone = "success" | "error" | "info";
type Toast = { id: number; tone: Tone; text: string; action?: { label: string; run: () => void } };
type Notify = (text: string, options?: { tone?: Tone; action?: Toast["action"] }) => void;

const ToastContext = createContext<Notify>(() => undefined);

/** Short confirmations for actions ("Campaign paused"), stacked above the phone bottom bar. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);
  const notify = useCallback<Notify>((text, options) => {
    const id = nextId.current++;
    setToasts((list) => [...list.slice(-2), { id, text, tone: options?.tone ?? "success", action: options?.action }]);
  }, []);
  const dismiss = useCallback((id: number) => setToasts((list) => list.filter((t) => t.id !== id)), []);

  return (
    <ToastContext.Provider value={notify}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-[calc(5.75rem+env(safe-area-inset-bottom))] z-[60] flex flex-col items-center gap-2 px-4 lg:bottom-6 lg:items-end lg:px-6">
        {toasts.map((toast) => <ToastItem key={toast.id} toast={toast} onDone={() => dismiss(toast.id)} />)}
      </div>
    </ToastContext.Provider>
  );
}

function ToastItem({ toast, onDone }: { toast: Toast; onDone: () => void }) {
  useEffect(() => {
    const timer = window.setTimeout(onDone, toast.action ? 6000 : 3500);
    return () => window.clearTimeout(timer);
  }, [onDone, toast.action]);
  return (
    <div
      role={toast.tone === "error" ? "alert" : "status"}
      className={cx(studio.menuIn, "pointer-events-auto flex w-full max-w-sm items-center gap-3 rounded-2xl bg-[#0f2d24] px-4 py-3 text-[13.5px] font-semibold text-white shadow-[0_18px_40px_-14px_rgba(15,45,36,0.6)]")}
    >
      <span className={cx("grid h-6 w-6 shrink-0 place-items-center rounded-full text-[12px] font-black", toast.tone === "error" ? "bg-[#ef4444] text-white" : toast.tone === "info" ? "bg-white/15 text-white" : "bg-[#8fe05f] text-[#0b1914]")} aria-hidden>
        {toast.tone === "error" ? "!" : toast.tone === "info" ? "i" : "✓"}
      </span>
      <span className="min-w-0 flex-1">{toast.text}</span>
      {toast.action ? (
        <button type="button" onClick={() => { toast.action?.run(); onDone(); }} className="shrink-0 rounded-full px-2.5 py-1 text-[12.5px] font-bold text-[#a8ee7c] hover:bg-white/10">
          {toast.action.label}
        </button>
      ) : null}
      <button type="button" onClick={onDone} aria-label="Dismiss" className="shrink-0 rounded-full p-1 text-white/50 hover:bg-white/10 hover:text-white">×</button>
    </div>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

/** A preference remembered on this device (view mode, sort order). */
export function useStoredPreference<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(fallback);
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(key) as T | null;
      if (stored && allowed.includes(stored)) setValue(stored);
    } catch { /* Preferences are optional. */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const update = useCallback((next: T) => {
    setValue(next);
    try { window.localStorage.setItem(key, next); } catch { /* Preferences are optional. */ }
  }, [key]);
  return [value, update];
}

/** Download rows as a CSV file (values quoted; formulas neutralised so spreadsheets don't execute them). */
export function downloadCsv(filename: string, header: string[], rows: Array<Array<string | number | null>>) {
  const cell = (value: string | number | null) => {
    let text = value === null ? "" : String(value);
    if (/^[=+\-@]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const csv = [header, ...rows].map((row) => row.map(cell).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([`﻿${csv}`], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
