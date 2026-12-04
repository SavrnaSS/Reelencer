import test from "node:test";
import assert from "node:assert/strict";
import { formatWhatsappNumber, parseWhatsappNumber, splitWhatsappNumber, storedWhatsappNumber, whatsappChatUrl } from "../../lib/whatsappNumber";

const e164 = (input: string, dial?: string) => { const r = parseWhatsappNumber(input, dial); return r.ok ? r.e164 : r.error; };

test("numbers are read however they're typed and stored one way", () => {
  for (const typed of ["98765 43210", "9876543210", "+91 98765-43210", "09876543210", "919876543210", "0091 98765 43210", "(98765) 43210"]) {
    assert.equal(e164(typed), "+919876543210", typed);
  }
  assert.equal(e164("415 555 0132", "1"), "+14155550132");
  assert.equal(e164("+971 50 123 4567"), "+971501234567", "a + code wins over the selection");
  assert.equal(e164("+49 1512 3456789"), "+4915123456789", "other countries are accepted by length");
});

test("wrong numbers explain what's wrong", () => {
  assert.equal(e164(""), "Enter your WhatsApp number.");
  assert.equal(e164("98765"), "That number looks too short.");
  assert.equal(e164("987654321012"), "That number looks too long.");
  assert.match(e164("1234567890"), /India mobile number/);
  assert.match(e164("call me"), /digits only/);
});

test("stored numbers are checked, formatted, linked and split back", () => {
  assert.equal(storedWhatsappNumber("+919876543210"), "+919876543210");
  assert.equal(storedWhatsappNumber("9876543210"), undefined);
  assert.equal(storedWhatsappNumber("+91 98765"), undefined);
  assert.equal(formatWhatsappNumber("+919876543210"), "+91 98765 43210");
  assert.equal(formatWhatsappNumber("+14155550132"), "+1 415 555 0132");
  assert.equal(whatsappChatUrl("+919876543210", "Hi"), "https://wa.me/919876543210?text=Hi");
  assert.deepEqual(splitWhatsappNumber("+971501234567"), { dial: "971", national: "501234567" });
  assert.deepEqual(splitWhatsappNumber(undefined), { dial: "91", national: "" });
});
