// Phase 5 unit tests: TOTP (RFC 4226 / 6238 vectors), replay protection, base32.
import { test } from "node:test";
import assert from "node:assert/strict";
import { hotp, verifyTotp, base32Encode, base32Decode, counterAt, newSecret } from "../../server/core/totp.js";

const RFC_KEY = Buffer.from("12345678901234567890");

test("RFC 4226 HOTP vectors (6 digits)", () => {
  assert.deepEqual([0, 1, 2, 3, 9].map((c) => hotp(RFC_KEY, c)), ["755224", "287082", "359152", "969429", "520489"]);
});

test("RFC 6238 SHA-1 vector at T=59 s → …287082", () => {
  assert.equal(hotp(RFC_KEY, counterAt(59_000)), "287082");
});

test("base32 round trip", () => {
  const s = newSecret();
  assert.match(s, /^[A-Z2-7]{32}$/);
  assert.deepEqual(base32Decode(base32Encode(RFC_KEY)), RFC_KEY);
  assert.equal(base32Encode(RFC_KEY), "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
});

test("verify: ±1 step window, wrong code, replayed code", () => {
  const secret = newSecret();
  const now = Date.now();
  const ctr = counterAt(now);
  assert.equal(verifyTotp(secret, hotp(secret, ctr), { now }), ctr);
  assert.equal(verifyTotp(secret, hotp(secret, ctr - 1), { now }), ctr - 1, "previous step still accepted (clock drift)");
  assert.equal(verifyTotp(secret, hotp(secret, ctr - 3), { now }), null);
  assert.equal(verifyTotp(secret, "000000x", { now }), null);
  assert.equal(verifyTotp(secret, hotp(secret, ctr), { now, lastCounter: ctr }), null, "a code works only once");
});
