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
const hub = await import("../../server/business/hub.js");
const tenants = await import("../../server/leadpilot/tenants.js");
const inquiries = await import("../../server/leadpilot/inquiries.js");
const { setConfigured } = await import("../../server/ai-gateway.js");
const { housekeeping } = await import("../../server/core/runtime.js");

const DAY = 86400e3;
process.env.NEXORA_MAIL_TRANSPORT = "json";
for (const k of ["ANTHROPIC_API_KEY", "GEMINI_API_KEY"]) process.env[k] = "";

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

describe("business money", () => {
  const b = hub.createBusiness({ name: "Studio Ltd", type: "other" });
  const line = (x = {}) => ({ id: "new", label: "Хостинг", direction: "expense", category: "infrastructure", amountEur: 20, day: 5, posted: "2000-01", ...x });
  const rows = () => db.prepare("SELECT day, amount_cents FROM biz_money WHERE business_id = ? AND note = 'Хостинг' ORDER BY day").all(b.id);

  test("a monthly cost is written once a month, catches up after a break and does not come back when deleted", () => {
    let r = hub.updateBusiness(b.id, { recurring: [line()] }).recurring[0];
    assert.notEqual(r.posted, "2000-01", "a new line never fills in the past");
    hub.updateBusiness(b.id, { recurring: [{ ...r, amountEur: 25, posted: "2000-01" }] });
    assert.equal(hub.getBusiness(b.id).recurring[0].posted, r.posted, "an edit keeps what is already posted");
    const [y, m] = r.posted.split("-").map(Number);
    assert.equal(hub.postRecurring(new Date(y, m, 4).getTime()).posted, 0);
    assert.equal(hub.postRecurring(new Date(y, m + 2, 6).getTime()).posted, 3);
    assert.equal(hub.postRecurring(new Date(y, m + 2, 7).getTime()).posted, 0);
    assert.equal(rows().length, 3);
    assert.ok(rows().every((x) => x.amount_cents === 2500 && x.day.endsWith("-05")));
    db.prepare("DELETE FROM biz_money WHERE business_id = ?").run(b.id);
    assert.equal(hub.postRecurring(new Date(y, m + 2, 8).getTime()).posted, 0);
    assert.throws(() => hub.updateBusiness(b.id, { recurring: [line({ amountEur: -5 })] }));
  });

  test("the trend uses real money only and sees a run of losing months; a budget warns before it is spent", () => {
    const c = hub.createBusiness({ name: "Trend Ltd", type: "other", budgets: { software: { monthly: 100 } } });
    const now = new Date(2026, 5, 15).getTime();
    for (const [day, direction, amountEur, nature] of [["2026-02-10", "revenue", 500, "actual"], ["2026-03-10", "expense", 30, "actual"], ["2026-04-10", "expense", 60, "actual"], ["2026-05-10", "expense", 90, "actual"], ["2026-05-11", "revenue", 9000, "forecast"]]) hub.recordMoney(c.id, { direction, amountEur, nature, day });
    const t = hub.businessTrend(c.id, 12, now);
    assert.deepEqual(t.months.map((x) => x.net), [500, -30, -60, -90, 0]);
    assert.deepEqual([t.avgNet3, t.lossMonths], [-60, 3]);
    assert.equal(hub.businessSignals().filter((s) => s.businessId === c.id).length, 0);
    hub.recordMoney(c.id, { direction: "expense", category: "software", amountEur: 85 });
    assert.equal(hub.businessSignals().find((s) => s.businessId === c.id).level, "warn");
    hub.recordMoney(c.id, { direction: "expense", category: "software", amountEur: 20 });
    assert.equal(hub.businessSignals().find((s) => s.businessId === c.id).level, "alert");
  });
});

test("LeadPilot tells the staff about a new customer even when there is no AI, once", async () => {
  const { tenant } = tenants.createTenant({ name: "Клима ООД", ownerEmail: "owner@klima.example" });
  const { id } = inquiries.captureInquiry(tenant.form_key ?? tenant.formKey, { name: "Мария", email: "maria@example.com", message: "Имам нужда от монтаж на климатик." }, { ip: "1.2.3.4" });
  for (let i = 0; i < 2; i++) await assert.rejects(inquiries.processInquiry(id, tenant.id), /няма AI/);
  const mails = db.prepare("SELECT * FROM comm_messages WHERE tenant_id = ? AND kind = 'notification'").all(tenant.id);
  assert.equal(mails.length, 1);
  assert.match(mails[0].body, /монтаж на климатик/);
  assert.equal(inquiries.getInquiry(tenant.id, id).status, "new", "it still waits for a draft");

  // its job gave up long ago; nothing happens without AI, one new job when AI is back
  const again = () => db.prepare("SELECT COUNT(*) n FROM jobs WHERE idem_key LIKE ?").get(`lp:${id}:again:%`).n;
  db.prepare("UPDATE jobs SET status = 'failed' WHERE idem_key = ?").run(`lp:${id}`);
  assert.equal(inquiries.retryUnprocessed(), 0);
  setConfigured("ollama", () => true);
  assert.equal(inquiries.retryUnprocessed(), 1);
  assert.equal(inquiries.retryUnprocessed(), 0);
  assert.equal(again(), 1);
});
