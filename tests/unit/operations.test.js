// The parts that work while you are away: subscription calendar, forgotten automation runs, checked backups,
// database housekeeping and memory search.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-ops-"));
const dir = path.join(root, "data");
fs.mkdirSync(dir);
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_BACKUP_DIR = path.join(root, "backups");
process.env.NEXORA_MASTER_KEY_FILE = path.join(root, "master.key");

const { db, uid, kvGet } = await import("../../server/core/db.js");
const { bus } = await import("../../server/bus.js");
const saas = await import("../../server/saas/manager.js");
const auto = await import("../../server/automation/engine.js");
const backup = await import("../../server/core/backup.js");
const memory = await import("../../server/core/memory.js");
const { housekeeping } = await import("../../server/core/runtime.js");

const DAY = 86400e3;

describe("subscription calendar", () => {
  const p = saas.createProduct({ name: "Calendar product" });
  const plan = saas.createPlan(p.id, { name: "Pro", priceEur: 50 });
  const free = saas.createPlan(p.id, { name: "Free", priceEur: 0 });
  const make = (customer, extra = {}) => saas.createSubscription({ productId: p.id, planId: plan.id, customer, ...extra });

  test("an ended trial and an unpaid period become overdue, once, with an event; paid, free and Stripe ones do not", () => {
    const events = [];
    bus.on("saas.overdue", (e) => events.push(e));
    const old = Date.now() - 40 * DAY;
    const trial = make("Trial Ltd", { trialDays: 7, startsAt: old });
    const unpaid = make("Unpaid Ltd", { startsAt: old });
    const fresh = make("Fresh Ltd");
    const gratis = make("Gratis Ltd", { planId: free.id, startsAt: old });
    const viaStripe = make("Stripe Ltd", { startsAt: old });
    db.prepare("UPDATE saas_subscriptions SET provider = 'stripe', provider_ref = 'sub_x1' WHERE id = ?").run(viaStripe.id);
    saas.advanceSubscriptions();
    const st = (s) => saas.getSubscription(s.id).status;
    assert.deepEqual([trial, unpaid, fresh, gratis, viaStripe].map(st), ["past_due", "past_due", "active", "active", "active"]);
    assert.ok(saas.getSubscription(gratis.id).current_period_end > Date.now());
    assert.match(saas.getSubscription(trial.id).history.at(-1).text, /пробният период изтече/);
    saas.advanceSubscriptions();
    assert.equal(events.length, 2);
    // the payment brings the client back
    saas.recordPayment(unpaid.id, { amountEur: 50 });
    assert.equal(st(unpaid), "active");
    saas.advanceSubscriptions();
    assert.equal(st(unpaid), "active");
  });

  test("a bank transfer has three days before the client counts as overdue", () => {
    const s = make("Slow bank Ltd", { startsAt: Date.now() - 33 * DAY });
    db.prepare("UPDATE saas_subscriptions SET current_period_end = ? WHERE id = ?").run(Date.now() - 2 * DAY, s.id);
    saas.advanceSubscriptions();
    assert.equal(saas.getSubscription(s.id).status, "active");
    saas.advanceSubscriptions(Date.now() + 2 * DAY);
    assert.equal(saas.getSubscription(s.id).status, "past_due");
  });

  test("a client you reactivate by hand is not overdue again an hour later", () => {
    const s = make("Paused Ltd", { startsAt: Date.now() - 90 * DAY });
    saas.updateSubscription(s.id, { status: "paused" });
    saas.updateSubscription(s.id, { status: "active" });
    saas.advanceSubscriptions();
    assert.equal(saas.getSubscription(s.id).status, "active");
  });

  test("today's list puts a critical incident and money owed first", () => {
    saas.createTicket({ productId: p.id, kind: "incident", title: "Формата не работи", priority: "critical" });
    const a = saas.saasActions();
    assert.equal(a[0].kind, "ticket");
    assert.equal(a[1].kind, "overdue");
    assert.ok(a.some((x) => x.kind === "renewal"));
  });

  test("MRR change is measured from the daily figures; expected money stays apart from collected", () => {
    const q = saas.createProduct({ name: "Growth product" });
    const pl = saas.createPlan(q.id, { name: "A", priceEur: 100 });
    saas.createSubscription({ productId: q.id, planId: pl.id, customer: "One Ltd" });
    assert.equal(saas.productMetrics(q.id).mrrChange, null, "no history → no claim");
    saas.advanceSubscriptions(Date.now() - 30 * DAY);
    saas.createSubscription({ productId: q.id, planId: pl.id, customer: "Two Ltd" });
    const m = saas.productMetrics(q.id);
    assert.deepEqual([m.mrrChange.eur, m.mrrChange.pct], [100, 100]);
    assert.equal(m.collected30Eur, 0);
    assert.equal(m.ltvEur, null);
  });
});

describe("automation runs nobody would finish", () => {
  const wf = auto.saveWorkflow({ name: "Wait", definition: { trigger: { type: "manual" }, steps: [{ id: "s1", type: "delay", name: "Wait", config: { minutes: 60 } }, { id: "s2", type: "transform", name: "Set", config: { set: { a: "1" } } }] } }).workflow;
  auto.setWorkflowStatus(wf.id, "active");
  const waiting = async () => {
    const r = auto.startRun(wf.id);
    db.prepare("UPDATE jobs SET status = 'done' WHERE idem_key = ?").run(`wfrun:${r.id}`);
    await auto.executeRun(r.id);
    assert.equal(auto.getRun(r.id).status, "waiting");
    return r.id;
  };
  const later = Date.now() + 2 * 3600e3;

  test("a run stopped by Emergency Stop is closed with the reason, not restarted", async () => {
    const id = await waiting();
    db.prepare("UPDATE jobs SET status = 'cancelled', last_error = 'Emergency Stop' WHERE idem_key = ?").run(`wfres:${id}:s1`);
    assert.equal(auto.sweepRuns(later).closed, 1);
    const r = auto.getRun(id);
    assert.equal(r.status, "cancelled");
    assert.match(r.error, /Emergency Stop/);
  });
  test("a run whose wake-up is lost continues; one that waits normally is left alone", async () => {
    const lost = await waiting(), normal = await waiting();
    db.prepare("DELETE FROM jobs WHERE idem_key = ?").run(`wfres:${lost}:s1`);
    assert.deepEqual(auto.sweepRuns(later), { closed: 0, resumed: 1 });
    assert.ok(db.prepare("SELECT 1 FROM jobs WHERE idem_key LIKE ?").get(`wfsweep:${lost}:%`));
    assert.equal(auto.getRun(normal).status, "waiting");
  });
});

describe("backups", () => {
  test("a backup is read back and checked; a damaged one is refused and your data stays in place", () => {
    fs.writeFileSync(path.join(dir, "notes.json"), '{"a":1}');
    const b = backup.createBackup({ label: "manual" });
    assert.equal(b.verified, true);
    assert.equal(backup.verifyBackup(b.dir).ok, true);
    const target = path.join(root, "target");
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "mine.json"), "{}");
    fs.writeFileSync(path.join(b.dir, "notes.json"), '{"a":2}');
    assert.throws(() => backup.restoreBackup(b.dir, target), /повреден/);
    assert.deepEqual(fs.readdirSync(target), ["mine.json"]);
    assert.equal(backup.restoreBackup(b.dir, target, { force: true }).restored, b.files.length);
  });
  test("damaged copies never push out the last usable one", () => {
    const made = [0, 1, 2].map((i) => {
      const name = `nexora-2026-01-0${i + 1}T00-00-00-auto`;
      fs.mkdirSync(path.join(process.env.NEXORA_BACKUP_DIR, name));
      fs.writeFileSync(path.join(process.env.NEXORA_BACKUP_DIR, name, "manifest.json"), JSON.stringify({ app: "NEXORA", label: "auto", createdAt: i + 1, files: [], verified: i === 0 }));
      return name;
    });
    assert.deepEqual(backup.pruneBackups(1), [made[1]]);
  });
});

test("housekeeping removes old schedule history, keeps idempotency keys and checks the database", () => {
  const ins = db.prepare("INSERT INTO jobs (id, type, payload, status, run_at, idem_key, created_at, finished_at) VALUES (?, 'x', '{}', ?, 0, ?, 0, ?)");
  const old = Date.now() - 30 * DAY;
  ins.run(uid(), "done", "sched:a:1", old);
  ins.run(uid(), "done", "sched:a:2", Date.now());
  ins.run(uid(), "failed", "sched:a:3", old);
  ins.run(uid(), "done", "order:77", old);
  const r = housekeeping();
  assert.deepEqual([r.jobs, r.ok], [1, true]);
  assert.equal(kvGet("db.health").ok, true);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM jobs WHERE idem_key IN ('sched:a:2','sched:a:3','order:77')").get().n, 3);
});

describe("memory", () => {
  test("automatic notes keep every letter of their title", () => {
    assert.equal(memory.systemRemember({ title: "Sales  process\nlessons", content: "x", source: "test" }).title, "Sales process lessons");
  });
  test("search finds other forms of a Bulgarian word and stays precise for short ones", () => {
    memory.remember({ kind: "fact", title: "Клиент от Пловдив", content: "Плаща навреме" });
    memory.remember({ kind: "fact", title: "Доставка", content: "Куриерът идва в петък" });
    const titles = (q) => memory.searchMemory({ query: q }).map((m) => m.title);
    for (const q of ["клиентите", "клиенти", "клиента"]) assert.ok(titles(q).includes("Клиент от Пловдив"), q);
    assert.ok(titles("доставките").includes("Доставка"));
    assert.ok(!titles("доставките").includes("Клиент от Пловдив"));
    assert.deepEqual(titles("автомобили"), []);
  });
});
