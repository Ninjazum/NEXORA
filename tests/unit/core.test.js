// Unit tests for the autonomous core. Each test file runs in its own process with its own data folder.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-"));
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_MASTER_KEY_FILE = path.join(dir, "master.key");
process.env.NEXORA_FX_RATES ||= "USD=1.08,GBP=0.85,BGN=1.95583,JPY=162";

const { encryptJson, decryptJson } = await import("../../server/core/crypto.js");
const { isPrivateAddress, assertPublicUrl } = await import("../../server/core/netguard.js");
const { db, claimOnce, finishOnce, releaseOnce, kvSet } = await import("../../server/core/db.js");
const queue = await import("../../server/core/queue.js");
const policy = await import("../../server/core/policy.js");
const { secureJsonFile } = await import("../../server/jsonfile.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

describe("encryption at rest", () => {
  test("round trip and tamper detection", () => {
    const box = encryptJson({ token: "shpat_secret" });
    assert.ok(!JSON.stringify(box).includes("shpat_secret"));
    assert.deepEqual(decryptJson(box), { token: "shpat_secret" });
    const bad = { ...box, data: Buffer.from("tampered").toString("base64") };
    assert.throws(() => decryptJson(bad));
  });
  test("secureJsonFile migrates plaintext to encrypted", async () => {
    fs.writeFileSync(path.join(dir, "legacy.json"), JSON.stringify({ apiKey: "plain-key-123" }));
    const f = secureJsonFile("legacy.json", { apiKey: null });
    assert.equal(f.get().apiKey, "plain-key-123");
    await sleep(20);
    const onDisk = fs.readFileSync(path.join(dir, "legacy.json"), "utf8");
    assert.ok(!onDisk.includes("plain-key-123"), "file must be encrypted after migration");
    assert.equal(secureJsonFile("legacy.json", {}).get().apiKey, "plain-key-123");
  });
});

describe("SSRF guard", () => {
  test("private and special addresses are recognised", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.5.4", "192.168.1.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "::1", "fe80::1", "fd12::1", "::ffff:127.0.0.1"]) assert.ok(isPrivateAddress(ip), ip);
    for (const ip of ["8.8.8.8", "1.1.1.1", "23.227.38.65", "2606:4700::1111"]) assert.ok(!isPrivateAddress(ip), ip);
  });
  test("internal URLs are rejected", async () => {
    for (const u of ["http://127.0.0.1/products.json", "http://localhost:7777/api/tasks", "http://169.254.169.254/latest/meta-data", "file:///etc/passwd", "http://user:pw@example.com", "https://example.com:8443/", "http://192.168.0.1/"]) {
      await assert.rejects(assertPublicUrl(u), undefined, u);
    }
  });
});

describe("idempotency", () => {
  test("only one caller can claim a key; failed keys can be retried, done keys never", () => {
    assert.equal(claimOnce("k1").claimed, true);
    assert.equal(claimOnce("k1").claimed, false);
    finishOnce("k1", false, { error: "x" });
    releaseOnce("k1");
    assert.equal(claimOnce("k1").claimed, true);
    finishOnce("k1", true, { ok: 1 });
    releaseOnce("k1");
    const again = claimOnce("k1");
    assert.equal(again.claimed, false);
    assert.equal(again.status, "done");
  });
});

describe("budgets", () => {
  test("daily cap is enforced and released reservations free the money", () => {
    policy.updatePolicy({ budgets: { supplier_orders: { daily: 100, monthly: 1000 } } }, "test");
    const a = policy.reserveBudget("supplier_orders", 60, "t1");
    assert.throws(() => policy.reserveBudget("supplier_orders", 50, "t2"), /Дневният бюджет/);
    policy.releaseBudget(a);
    const b = policy.reserveBudget("supplier_orders", 90, "t3");
    policy.commitBudget(b);
    assert.equal(policy.budgetUsage("supplier_orders").day, 90);
    assert.ok(Math.abs(policy.budgetLeft("supplier_orders") - 10) < 1e-9);
  });
});

describe("modes and approvals", () => {
  const runs = [];
  policy.registerAction("test.external", {
    engine: "commerce",
    external: true,
    title: (p) => `test ${p.n}`,
    prepare: async (p) => ({ amount: p.amount ?? 0, budget: p.amount ? "supplier_orders" : null, needsApproval: p.big ? "голямо" : null }),
    run: async (p) => {
      runs.push(p.n);
      await sleep(30);
      return { n: p.n };
    },
  });
  queue.startQueue();

  test("effective mode is capped by the global mode, disabled engines are manual", () => {
    policy.updatePolicy({ globalMode: "assisted", engines: { commerce: { enabled: true, mode: "autonomous" }, fulfillment: { enabled: false, mode: "autonomous" } } });
    assert.equal(policy.effectiveMode("commerce"), "assisted");
    assert.equal(policy.effectiveMode("fulfillment"), "manual");
    policy.updatePolicy({ globalMode: "autonomous" });
    assert.equal(policy.effectiveMode("commerce"), "autonomous");
  });

  test("manual → skipped, assisted → approval, autonomous → executed", async () => {
    policy.updatePolicy({ globalMode: "autonomous", engines: { commerce: { enabled: true, mode: "manual" } } });
    assert.equal((await policy.requestAction("test.external", { n: 1 })).status, "skipped");
    policy.updatePolicy({ engines: { commerce: { mode: "assisted" } } });
    const a = await policy.requestAction("test.external", { n: 2 }, { idemKey: "two" });
    assert.equal(a.status, "awaiting_approval");
    const dup = await policy.requestAction("test.external", { n: 2 }, { idemKey: "two" });
    assert.equal(dup.duplicate, true, "same request must not create a second approval");
    policy.updatePolicy({ engines: { commerce: { mode: "autonomous" } } });
    const r = await policy.requestAction("test.external", { n: 3 }, { idemKey: "three" });
    assert.equal(r.status, "executed");
    assert.equal((await policy.requestAction("test.external", { n: 3 }, { idemKey: "three" })).status, "duplicate");
    assert.deepEqual(runs, [3]);
  });

  test("autonomous still asks when outside limits or budget", async () => {
    const r1 = await policy.requestAction("test.external", { n: 4, big: true }, { idemKey: "four" });
    assert.equal(r1.status, "awaiting_approval");
    const r2 = await policy.requestAction("test.external", { n: 5, amount: 5000 }, { idemKey: "five" });
    assert.equal(r2.status, "awaiting_approval");
  });

  test("approving runs the action exactly once through the queue", async () => {
    const pending = policy.listApprovals("pending").find((a) => a.payload.n === 2);
    policy.decideApproval(pending.id, true, "test");
    assert.throws(() => policy.decideApproval(pending.id, true, "test"), /вече е решена/);
    for (let i = 0; i < 40 && !runs.includes(2); i++) await sleep(100);
    assert.ok(runs.includes(2));
    await sleep(300);
    assert.equal(runs.filter((n) => n === 2).length, 1);
    assert.equal(policy.getApproval(pending.id).status, "executed");
  });

  test("concurrent identical requests run once", async () => {
    const rs = await Promise.allSettled([1, 2, 3].map(() => policy.requestAction("test.external", { n: 9 }, { trigger: "user", idemKey: "nine" })));
    assert.equal(runs.filter((n) => n === 9).length, 1);
    assert.ok(rs.some((r) => r.status === "fulfilled" && r.value.status === "executed"));
  });

  test("emergency stop blocks automatic actions but not your own clicks; resume restores", async () => {
    await policy.emergencyStop("test");
    assert.equal(policy.effectiveMode("commerce"), "manual");
    assert.equal((await policy.requestAction("test.external", { n: 10 }, { idemKey: "ten" })).status, "blocked");
    const pending = policy.listApprovals("pending")[0];
    if (pending) assert.throws(() => policy.decideApproval(pending.id, true), /Emergency/);
    assert.equal((await policy.requestAction("test.external", { n: 11 }, { trigger: "user", idemKey: "eleven" })).status, "executed");
    policy.resumeAutopilot("test");
    assert.equal(policy.effectiveMode("commerce"), "autonomous");
  });

  test("approvals expire", () => {
    const p = policy.listApprovals("pending")[0];
    db.prepare("UPDATE approvals SET expires_at = ? WHERE id = ?").run(Date.now() - 1, p.id);
    policy.expireApprovals();
    assert.equal(policy.getApproval(p.id).status, "expired");
    assert.throws(() => policy.decideApproval(p.id, true), /изтекла/);
  });
});

describe("persistent queue", () => {
  let calls = 0;
  queue.registerJob("test.flaky", async () => {
    calls++;
    if (calls < 2) throw new Error("временна грешка");
    return { ok: true };
  });

  test("failed job is retried with backoff and then succeeds", async () => {
    const id = queue.enqueue("test.flaky", {}, { maxAttempts: 3 });
    for (let i = 0; i < 30 && queue.getJob(id).attempts < 1; i++) await sleep(100);
    assert.equal(queue.getJob(id).status, "queued");
    db.prepare("UPDATE jobs SET run_at = ? WHERE id = ?").run(Date.now(), id); // skip the backoff wait
    for (let i = 0; i < 30 && queue.getJob(id).status !== "done"; i++) await sleep(100);
    assert.equal(queue.getJob(id).status, "done");
  });

  test("duplicate enqueue with the same key is a no-op", () => {
    const a = queue.enqueue("test.flaky", {}, { idemKey: "same", runAt: Date.now() + 999999 });
    const b = queue.enqueue("test.flaky", {}, { idemKey: "same", runAt: Date.now() + 999999 });
    assert.equal(a, b);
  });

  test("jobs interrupted by a restart are recovered", () => {
    const id = queue.enqueue("test.flaky", {}, { runAt: Date.now() + 999999 });
    db.prepare("UPDATE jobs SET status = 'running' WHERE id = ?").run(id);
    assert.ok(queue.recoverInterrupted() >= 1);
    assert.equal(queue.getJob(id).status, "queued");
  });

  test("a new daily schedule does not fire immediately; a missed slot is caught up", () => {
    queue.registerJob("test.daily", async () => ({}));
    const hm = new Date(Date.now() - 2 * 3600_000).toTimeString().slice(0, 5); // two hours ago
    queue.upsertSchedule({ id: "t:daily", label: "test", engine: "core", jobType: "test.daily", kind: "daily", time: hm, enabled: true });
    queue._test.scheduleTick();
    assert.equal(db.prepare("SELECT COUNT(*) n FROM jobs WHERE type = 'test.daily'").get().n, 0, "must not fire on creation");
    db.prepare("UPDATE schedules SET last_slot = 'old' WHERE id = 't:daily'").run(); // simulate: PC was off at that time
    queue._test.scheduleTick();
    assert.equal(db.prepare("SELECT COUNT(*) n FROM jobs WHERE type = 'test.daily'").get().n, 1, "missed slot caught up once");
    queue._test.scheduleTick();
    assert.equal(db.prepare("SELECT COUNT(*) n FROM jobs WHERE type = 'test.daily'").get().n, 1, "never twice");
  });
});

test.after(() => {
  queue.stopQueue();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
});
