// Phase 6–7: financial reliability — currency engine, and recovery of external actions interrupted by a crash.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-rel-"));
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_MASTER_KEY_FILE = path.join(dir, "master.key");
delete process.env.NEXORA_FX_RATES; // this file tests the real ECB parser against a local copy of the feed

const money = await import("../../server/core/money.js");
const db = await import("../../server/core/db.js");
const policy = await import("../../server/core/policy.js");

const publicationDay = new Date(Date.now()-86400000).toISOString().slice(0,10);
const ECB_XML = `<?xml version="1.0" encoding="UTF-8"?><gesmes:Envelope><Cube><Cube time='${publicationDay}'>
<Cube currency='USD' rate='1.0800'/><Cube currency='GBP' rate='0.8500'/><Cube currency='BGN' rate='1.95583'/></Cube></Cube></gesmes:Envelope>`;

describe("currency engine", () => {
  test("no rates → conversions refuse instead of guessing; money automations are held", () => {
    assert.equal(money.getFx(), null);
    assert.throws(() => money.toBase(10, "USD"), money.FxError);
    assert.match(money.fxGuard(), /няма/);
    assert.equal(money.toBase(10, "EUR"), 10, "same currency needs no rate");
  });

  test("ECB feed: parse, convert, supplier conversion fee", async () => {
    const srv = http.createServer((_q, r) => r.end(ECB_XML));
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    process.env.NEXORA_FX_URL = `http://127.0.0.1:${srv.address().port}/eurofxref-daily.xml`;
    const fx = await money.refreshFx();
    srv.close();
    assert.equal(fx.source, "ECB");
    assert.equal(fx.date, publicationDay);
    assert.equal(fx.rates.USD, 1.08);
    assert.ok(Math.abs(money.toBase(108, "USD") - 100) < 1e-9);
    assert.ok(Math.abs(money.convert(100, "EUR", "GBP") - 85) < 1e-9);
    assert.ok(Math.abs(money.convert(1.08, "USD", "GBP") - 0.85) < 1e-9, "cross rate through EUR");
    // CJ charges USD: paying it costs the rate + the card conversion fee
    assert.ok(Math.abs(money.supplierToBase(10.8) - 10 * 1.025) < 1e-9);
    money.setFxSettings({ conversionFeePct: 0 });
    assert.ok(Math.abs(money.supplierToBase(10.8) - 10) < 1e-9);
    money.setFxSettings({ conversionFeePct: 2.5 });
    assert.equal(money.fxGuard(), null);
  });

  test("stale rates (published 7 days ago) → automations ask for approval", () => {
    const st = db.kvGet("fx.rates");
    // freshness is the publication date, not the fetch time: a just-fetched old file is still stale
    db.kvSet("fx.rates", { ...st, fetchedAt: Date.now(), date: new Date(Date.now() - 7 * 86400_000).toISOString().slice(0, 10) });
    assert.equal(money.getFx().stale, true);
    assert.match(money.fxGuard(), /остарели/);
    db.kvSet("fx.rates", st);
  });
});

describe("crash recovery of external actions", () => {
  // a key left "pending" by a process that died before it could record the outcome
  const leftover = (actionId, idem) => db.db.prepare("INSERT INTO idempotency (key, status, created_at, updated_at) VALUES (?, 'pending', ?, ?)").run(`act:${actionId}:${idem}`, db.BOOT_AT - 60_000, db.BOOT_AT - 60_000);

  test("the outside system says it happened → recorded, NOT repeated", async () => {
    let runs = 0;
    policy.registerAction("t.order", { engine: "core", external: true, title: () => "test order", reconcile: async () => ({ done: true, result: { orderId: "CJ-9" } }), run: async () => ++runs });
    leftover("t.order", "k1");
    const r = await policy.requestAction("t.order", {}, { trigger: "user", idemKey: "k1" });
    assert.equal(r.status, "executed");
    assert.equal(r.reconciled, true);
    assert.deepEqual(r.result, { orderId: "CJ-9" });
    assert.equal(runs, 0);
    assert.equal((await policy.requestAction("t.order", {}, { trigger: "user", idemKey: "k1" })).status, "duplicate");
  });

  test("the outside system says it did not happen → run once", async () => {
    let runs = 0;
    policy.registerAction("t.refund", { engine: "core", external: true, title: () => "test refund", reconcile: async () => ({ done: false }), run: async () => ++runs });
    leftover("t.refund", "k2");
    const r = await policy.requestAction("t.refund", {}, { trigger: "user", idemKey: "k2" });
    assert.equal(r.status, "executed");
    assert.equal(runs, 1);
  });

  test("cannot tell + money action → unknown, a task, never retried until you decide", async () => {
    let runs = 0;
    policy.registerAction("t.pay", { engine: "core", external: true, title: () => "test payment", run: async () => ++runs });
    leftover("t.pay", "k3");
    await assert.rejects(policy.requestAction("t.pay", {}, { trigger: "user", idemKey: "k3" }), /Неизвестен изход/);
    await assert.rejects(policy.requestAction("t.pay", {}, { trigger: "user", idemKey: "k3" }), /неизвестен/);
    assert.equal(runs, 0);
    const u = policy.listUnknownOutcomes();
    assert.equal(u.length, 1);
    assert.equal(u[0].title, "test payment");
    policy.resolveUnknownOutcome(u[0].key, "retry");
    assert.equal((await policy.requestAction("t.pay", {}, { trigger: "user", idemKey: "k3" })).status, "executed");
    assert.equal(runs, 1);
  });

  test("cannot tell + retry-safe action (absolute value) → repeated", async () => {
    let runs = 0;
    policy.registerAction("t.price", { engine: "core", external: true, retrySafe: true, title: () => "test price", run: async () => ++runs });
    leftover("t.price", "k4");
    assert.equal((await policy.requestAction("t.price", {}, { trigger: "user", idemKey: "k4" })).status, "executed");
    assert.equal(runs, 1);
  });

  test("a pending action from THIS run is still treated as in progress", async () => {
    policy.registerAction("t.slow", { engine: "core", external: true, title: () => "slow", run: () => new Promise((r) => setTimeout(r, 200)) });
    const first = policy.requestAction("t.slow", {}, { trigger: "user", idemKey: "k5" });
    await assert.rejects(policy.requestAction("t.slow", {}, { trigger: "user", idemKey: "k5" }), /вече се изпълнява/);
    await first;
  });
});

test.after(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
});
