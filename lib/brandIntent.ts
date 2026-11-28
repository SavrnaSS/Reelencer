"use client";

// Remembers, on this device, that someone set out to use Brand Studio, so finishing sign-up (which goes through an
// email link and /post-login) lands them there. Cleared once their brand profile exists.
const KEY = "reelencer:brand-intent";
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function rememberBrandIntent() {
  try { window.localStorage.setItem(KEY, String(Date.now())); } catch { /* Private mode: they can open /brand directly. */ }
}

export function hasBrandIntent() {
  try {
    const at = Number(window.localStorage.getItem(KEY));
    return Number.isFinite(at) && at > 0 && Date.now() - at < TTL_MS;
  } catch {
    return false;
  }
}

export function clearBrandIntent() {
  try { window.localStorage.removeItem(KEY); } catch { /* Nothing to clear. */ }
}

// The brand's name from the last visit on this device, so Brand Studio's loading screen can already show the
// brand's navigation (or, for someone without a profile yet, no navigation) instead of a shell that changes shape.
const KNOWN_KEY = "reelencer:brand-studio:brand";
const listeners = new Set<() => void>();

export function rememberKnownBrand(name: string | null) {
  try {
    if (name) window.localStorage.setItem(KNOWN_KEY, name.slice(0, 120));
    else window.localStorage.removeItem(KNOWN_KEY);
  } catch { /* A hint only. */ }
  listeners.forEach((listener) => listener());
}

export function readKnownBrand(): string | null {
  try { return window.localStorage.getItem(KNOWN_KEY); } catch { return null; }
}

export function subscribeKnownBrand(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

// The private status link token of the application submitted on this device, so returning visitors see where
// their application stands without signing in.
const APPLICATION_KEY = "reelencer:brand-application";

export function saveApplicationToken(token: string) {
  try { window.localStorage.setItem(APPLICATION_KEY, token); } catch { /* The emailed link still works. */ }
}

export function readApplicationToken(): string | null {
  try { return window.localStorage.getItem(APPLICATION_KEY); } catch { return null; }
}

export function clearApplicationToken() {
  try { window.localStorage.removeItem(APPLICATION_KEY); } catch { /* Nothing to clear. */ }
}
