import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// Browser code must call this app's signed-in APIs through apiFetch, which attaches the session token. A plain
// fetch() reaches the route without it and the person sees "Sign in to continue." even while signed in.

// Public endpoints, or code that attaches the token itself.
const ALLOWED = new Set(["app/signup/page.tsx", "app/brand/ApplicationStatus.tsx", "app/brand/BrandApplication.tsx", "lib/usePayoutIdentity.ts"]);

async function files(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const nested = await Promise.all(entries.map((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : files(path);
    return /\.(tsx?|jsx?)$/.test(entry.name) ? [path] : [];
  }));
  return nested.flat();
}

test("browser code calls signed-in APIs with the session token", async () => {
  const offenders: string[] = [];
  for (const file of [...await files("app"), ...await files("lib")]) {
    const source = await readFile(file, "utf8");
    if (!/^\s*["']use client["']/m.test(source) || ALLOWED.has(file)) continue;
    if (/\bfetch\(\s*[`"']\/api\//.test(source) && !/apiFetch/.test(source)) offenders.push(file);
  }
  assert.deepEqual(offenders, [], `Import { apiFetch as fetch } from "@/lib/api/client" in: ${offenders.join(", ")}`);
});
