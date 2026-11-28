import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { mapPayoneerStatus, payoneerConfig, providerAmount } from "@/lib/payments/payoneer";

const KEYS = ["PAYONEER_MERCHANT_CODE", "PAYONEER_PAYMENT_TOKEN", "PAYONEER_DIVISION", "PAYONEER_ENV", "PAYONEER_CURRENCY", "PAYONEER_INR_PER_UNIT", "PAYONEER_NOTIFICATION_SECRET"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => { for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
const setEnv = (values: Record<string, string>) => { for (const k of KEYS) delete process.env[k]; Object.assign(process.env, values); };

test("only a charged session counts as paid; fraud holds stay pending", () => {
  assert.equal(mapPayoneerStatus("charged", "debited"), "succeeded");
  assert.equal(mapPayoneerStatus("paid_out", "paid_out"), "succeeded");
  assert.equal(mapPayoneerStatus("charged", "fraud_suspected"), "pending");
  assert.equal(mapPayoneerStatus("listed"), "pending");
  assert.equal(mapPayoneerStatus("preauthorized"), "pending");
  assert.equal(mapPayoneerStatus("declined"), "failed");
  assert.equal(mapPayoneerStatus("failed"), "failed");
  assert.equal(mapPayoneerStatus("aborted"), "cancelled");
  assert.equal(mapPayoneerStatus("canceled"), "cancelled");
  assert.equal(mapPayoneerStatus("expired"), "expired");
});

test("amounts are charged in INR as-is, or converted and rounded up to the cent", () => {
  assert.equal(providerAmount(20000, { currency: "INR", inrPerUnit: 1 }), 20000);
  assert.equal(providerAmount(20000, { currency: "USD", inrPerUnit: 84 }), 238.1);
  assert.equal(providerAmount(10000, { currency: "USD", inrPerUnit: 83.33 }), 120.01);
});

test("configuration is all-or-nothing, and live mode needs a notification secret", () => {
  setEnv({});
  assert.equal(payoneerConfig(), null);
  setEnv({ PAYONEER_MERCHANT_CODE: "m" });
  assert.throws(() => payoneerConfig(), /partly configured/);
  setEnv({ PAYONEER_MERCHANT_CODE: "m", PAYONEER_PAYMENT_TOKEN: "t", PAYONEER_DIVISION: "d" });
  const sandbox = payoneerConfig()!;
  assert.equal(sandbox.host, "https://api.sandbox.oscato.com");
  assert.equal(sandbox.currency, "INR");
  setEnv({ PAYONEER_MERCHANT_CODE: "m", PAYONEER_PAYMENT_TOKEN: "t", PAYONEER_DIVISION: "d", PAYONEER_CURRENCY: "USD" });
  assert.throws(() => payoneerConfig(), /PAYONEER_INR_PER_UNIT/);
  setEnv({ PAYONEER_MERCHANT_CODE: "m", PAYONEER_PAYMENT_TOKEN: "t", PAYONEER_DIVISION: "d", PAYONEER_ENV: "live" });
  assert.throws(() => payoneerConfig(), /NOTIFICATION_SECRET/);
  setEnv({ PAYONEER_MERCHANT_CODE: "m", PAYONEER_PAYMENT_TOKEN: "t", PAYONEER_DIVISION: "d", PAYONEER_ENV: "live", PAYONEER_NOTIFICATION_SECRET: "x".repeat(32) });
  assert.equal(payoneerConfig()!.host, "https://api.live.oscato.com");
});
