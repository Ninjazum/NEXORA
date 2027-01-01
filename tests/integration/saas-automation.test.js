// Phase D: SaaS Manager and Automation Builder (no AI key, JSON mail transport, Stripe test secret).
// SaaS: MRR only from active subscriptions; revenue only from recorded or signature-verified payments (once per
// reference); plan limits keep customers but stop extras; churn and client health. Automation: invalid workflows
// cannot be activated (an outgoing e-mail needs an approval on every path, no cycles, no dangling references); a test
// run simulates every side effect; a real run waits for your approval and sends once; webhook and event triggers;
// versions.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { startServer, until } from "../helpers.js";

let c, product, plan, tenant, sub;
const SECRET = "whsec_test_1234567890abcdef";
before(async () => {
  c = await startServer({ env: { NEXORA_MAIL_TRANSPORT: "json", STRIPE_WEBHOOK_SECRET: SECRET, GEMINI_API_KEY: "" } });
});
after(async () => c?.stop());
const saas = async () => (await c.call("GET", "/api/saas")).body;
const stripe = (payload, { secret = SECRET, t = Math.floor(Date.now() / 1000) } = {}) => {
  const raw = JSON.stringify(payload);
  const sig = crypto.createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
  return fetch(`${c.base}/api/webhook/stripe`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=${sig}` }, body: raw });
};

test("SaaS: plans are yours; MRR counts only active subscriptions; a payment is real revenue of the business", async () => {
  const d = await saas();
  product = d.products.find((p) => p.name === "LeadPilot");
  assert.ok(product, "the LeadPilot product exists");
  assert.equal(product.plans.length, 0, "no invented prices — plans are your decision");
  plan = (await c.call("POST", `/api/saas/products/${product.id}/plans`, { name: "Старт", priceEur: 29, interval: "month", limits: { inquiriesPerMonth: 2, users: 2 } })).body;
  const yearly = (await c.call("POST", `/api/saas/products/${product.id}/plans`, { name: "Годишен", priceEur: 300, interval: "year", limits: {} })).body;
  tenant = (await c.call("POST", "/api/leadpilot/tenants", { name: "Гама ООД", ownerEmail: "boss@gama.example" })).body.tenant;
  sub = (await c.call("POST", "/api/saas/subscriptions", { productId: product.id, planId: plan.id, tenantId: tenant.id })).body;
  assert.equal(sub.status, "active");
  assert.equal((await c.call("POST", "/api/saas/subscriptions", { productId: product.id, planId: plan.id, tenantId: tenant.id })).status, 400, "one subscription per client");
  await c.call("POST", "/api/saas/subscriptions", { productId: product.id, planId: yearly.id, customer: "Делта ЕТ" });
  await c.call("POST", "/api/saas/subscriptions", { productId: product.id, planId: plan.id, customer: "Пробна фирма", trialDays: 14 });
  let m = (await saas()).products.find((p) => p.id === product.id).metrics;
  assert.equal(m.mrrEur, 54, "29 + 300/12; the trial is not revenue");
  assert.equal(m.arrEur, 648);
  assert.equal(m.trialing, 1);
  assert.equal(m.collected30Eur, 0, "no payment recorded → nothing collected");
  await c.call("POST", `/api/saas/subscriptions/${sub.id}/payments`, { amountEur: 29, note: "банков превод" });
  m = (await saas()).products.find((p) => p.id === product.id).metrics;
  assert.equal(m.collected30Eur, 29);
  const lp = (await c.call("GET", "/api/business")).body.list.find((b) => b.type === "leadpilot");
  assert.equal(lp.finance.actual.revenue, 29, "the payment is actual revenue of the LeadPilot business");
});

test("plan limits: an extra user is refused; an inquiry over the limit is kept but gets no AI work", async () => {
  const one = await c.call("POST", `/api/leadpilot/tenants/${tenant.id}/users`, { email: "staff1@gama.example" });
  assert.equal(one.status, 200);
  const two = await c.call("POST", `/api/leadpilot/tenants/${tenant.id}/users`, { email: "staff2@gama.example" });
  assert.equal(two.status, 400);
  assert.match(two.body.error, /до 2 потребители/);
  const key = tenant.form_key;
  for (const i of [1, 2, 3]) await fetch(`${c.base}/lp/v1/inquiries/${key}`, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ email: `c${i}@x.example`, message: `Запитване номер ${i}` }) });
  const rows = (await c.call("GET", "/api/leadpilot")).body.tenants.find((x) => x.id === tenant.id).stats;
  assert.equal(rows.total, 3, "every customer inquiry is kept");
  const h = (await c.call("GET", `/api/saas/health/${tenant.id}`)).body;
  assert.ok(h.health.score < 100 && h.health.reasons.length);
  assert.equal(h.onboarding.steps.find((s) => s.key === "form").done, true);
});

test("Stripe: only signature-verified EUR events count, each once; failures mark the subscription past due", async () => {
  assert.equal((await c.call("PATCH", `/api/saas/subscriptions/${sub.id}`, { stripeSubscriptionId: "nope" })).status, 400);
  await c.call("PATCH", `/api/saas/subscriptions/${sub.id}`, { stripeSubscriptionId: "sub_ABC123xyz" });
  const ev = { id: "evt_1", type: "invoice.paid", created: Math.floor(Date.now() / 1000), data: { object: { id: "in_1", subscription: "sub_ABC123xyz", amount_paid: 2900, currency: "eur", number: "F-0001" } } };
  assert.equal((await stripe(ev, { secret: "whsec_wrong_secret_value" })).status, 400, "a forged signature is refused");
  assert.equal((await stripe(ev, { t: Math.floor(Date.now() / 1000) - 3600 })).status, 400, "an old signature is refused");
  assert.equal((await stripe(ev)).status, 200);
  assert.equal((await stripe(ev)).status, 200, "a redelivered event…");
  let m = (await saas()).products.find((p) => p.id === product.id);
  assert.equal(m.metrics.collected30Eur, 58, "…is counted once (29 manual + 29 Stripe)");
  assert.equal((await stripe({ ...ev, id: "evt_2", data: { object: { ...ev.data.object, id: "in_2", currency: "usd" } } })).status, 200);
  m = (await saas()).products.find((p) => p.id === product.id);
  assert.equal(m.metrics.collected30Eur, 58, "non-EUR money is not guessed into EUR");
  await stripe({ id: "evt_3", type: "invoice.payment_failed", data: { object: { id: "in_3", subscription: "sub_ABC123xyz", amount_due: 2900, currency: "eur" } } });
  assert.equal((await saas()).products.find((p) => p.id === product.id).subscriptions.find((s) => s.id === sub.id).status, "past_due");
  await c.call("PATCH", `/api/saas/subscriptions/${sub.id}`, { status: "cancelled", cancelReason: "смени доставчик" });
  const after = (await saas()).products.find((p) => p.id === product.id).metrics;
  assert.equal(after.churned30, 1);
  assert.equal(after.mrrEur, 25, "only the yearly customer remains");
});

const wf = (steps, trigger = { type: "manual" }) => ({ trigger, steps });
test("Automation: invalid workflows cannot be activated — approval before e-mail on every path, no cycles, no dangling steps", async () => {
  const noApproval = wf([{ id: "s1", type: "email", config: { to: "{{input.email}}", subject: "Здравейте", body: "Текст на писмото" } }]);
  let v = (await c.call("POST", "/api/automations/validate", { definition: noApproval })).body;
  assert.equal(v.ok, false);
  assert.match(v.errors.join(" "), /Одобрение/);
  // approval only on one branch of a condition is not enough
  const oneBranch = wf([
    { id: "s1", type: "condition", config: { left: "{{input.vip}}", op: "eq", right: "yes", then: "s2", else: "s3" } },
    { id: "s2", type: "approval", config: { title: "Да пиша ли?" } },
    { id: "s3", type: "email", config: { to: "{{input.email}}", subject: "Здравейте", body: "Текст на писмото" } },
  ]);
  v = (await c.call("POST", "/api/automations/validate", { definition: oneBranch })).body;
  assert.match(v.errors.join(" "), /s3 .*Одобрение/);
  const cycle = wf([{ id: "a", type: "transform", config: { set: { x: "1" } }, next: "b" }, { id: "b", type: "transform", config: { set: { y: "2" } }, next: "a" }]);
  assert.match((await c.call("POST", "/api/automations/validate", { definition: cycle })).body.errors.join(" "), /цикъл/);
  assert.match((await c.call("POST", "/api/automations/validate", { definition: wf([{ id: "a", type: "task", config: { title: "Задача" }, next: "zzz" }]) })).body.errors.join(" "), /несъществуваща/);
  const saved = (await c.call("POST", "/api/automations", { name: "Невалиден", definition: noApproval })).body;
  assert.equal(saved.validation.ok, false);
  assert.equal((await c.call("POST", `/api/automations/${saved.workflow.id}/status`, { status: "active" })).status, 400);
});

let flow;
test("Automation: a test run simulates everything; a real run waits for your approval and sends once; versions", async () => {
  const def = wf([
    { id: "s1", type: "condition", config: { left: "{{input.category}}", op: "eq", right: "quote", then: "s2", else: "end" } },
    { id: "s2", type: "transform", config: { set: { greeting: "Здравейте, {{input.name}}" } } },
    { id: "s3", type: "approval", config: { title: "Оферта до {{input.email}}?", body: "{{vars.greeting}}" } },
    { id: "s4", type: "email", config: { to: "{{input.email}}", subject: "Вашата оферта", body: "{{vars.greeting}}! Изпращаме офертата." } },
    { id: "s5", type: "task", config: { title: "Проследи офертата към {{input.name}}" } },
  ]);
  const saved = (await c.call("POST", "/api/automations", { name: "Оферти", definition: def })).body;
  assert.equal(saved.validation.ok, true, JSON.stringify(saved.validation));
  flow = saved.workflow;
  const input = { category: "quote", name: "Иван", email: "ivan@client.example" };
  // test run
  const t = (await c.call("POST", `/api/automations/${flow.id}/test`, { input })).body;
  const tr = await until(async () => {
    const r = (await c.call("GET", `/api/automations/runs/${t.id}`)).body;
    return r.status === "done" && r;
  });
  assert.deepEqual(tr.steps.map((s) => [s.id, s.status]), [["s1", "done"], ["s2", "done"], ["s3", "approved"], ["s4", "simulated"], ["s5", "simulated"]]);
  assert.equal(tr.steps.find((s) => s.id === "s4").output.wouldDo.body, "Здравейте, Иван! Изпращаме офертата.");
  assert.equal((await c.call("GET", "/api/tasks")).body.tasks.filter((x) => /Проследи офертата/.test(x.title)).length, 0, "the test created nothing");
  // a real run needs the workflow active
  assert.equal((await c.call("POST", `/api/automations/${flow.id}/run`, { input })).status, 400);
  await c.call("POST", `/api/automations/${flow.id}/status`, { status: "active" });
  const run = (await c.call("POST", `/api/automations/${flow.id}/run`, { input })).body;
  await until(async () => (await c.call("GET", `/api/automations/runs/${run.id}`)).body.status === "waiting");
  const dec = (await c.call("GET", "/api/decisions")).body.open.find((d) => d.title === "Оферта до ivan@client.example?");
  assert.ok(dec, "the approval is in the Decision Center");
  await c.call("POST", `/api/decisions/${dec.id}/answer`, { option: "yes" });
  const done = await until(async () => {
    const r = (await c.call("GET", `/api/automations/runs/${run.id}`)).body;
    return ["done", "failed"].includes(r.status) && r;
  });
  assert.equal(done.status, "done", JSON.stringify(done.steps));
  assert.equal((await c.call("GET", "/api/tasks")).body.tasks.filter((x) => /Проследи офертата към Иван/.test(x.title)).length, 1);
  // a "no" ends the run without an e-mail
  const run2 = (await c.call("POST", `/api/automations/${flow.id}/run`, { input: { ...input, email: "maria@client.example", name: "Мария" } })).body;
  await until(async () => (await c.call("GET", `/api/automations/runs/${run2.id}`)).body.status === "waiting");
  const dec2 = (await c.call("GET", "/api/decisions")).body.open.find((d) => d.title === "Оферта до maria@client.example?");
  await c.call("POST", `/api/decisions/${dec2.id}/answer`, { option: "no" });
  const r2 = await until(async () => {
    const r = (await c.call("GET", `/api/automations/runs/${run2.id}`)).body;
    return r.status === "done" && r;
  });
  assert.deepEqual(r2.steps.map((s) => s.id), ["s1", "s2", "s3"]);
  assert.equal(r2.steps.at(-1).status, "rejected");
  // versions: every save is a new version; editing an active workflow into an invalid one pauses it
  await c.call("PUT", `/api/automations/${flow.id}`, { definition: def });
  const bad = (await c.call("PUT", `/api/automations/${flow.id}`, { definition: wf([def.steps[3]]) })).body;
  assert.equal(bad.workflow.version, 3);
  assert.equal(bad.workflow.status, "paused", "an invalid edit stops an active workflow");
  assert.equal((await c.call("GET", `/api/automations/${flow.id}`)).body.versions.length, 3);
});

test("Automation: webhook trigger with secret and idempotency; event trigger on a payment", async () => {
  const hook = (await c.call("POST", "/api/automations", { name: "Webhook", definition: wf([{ id: "s1", type: "task", config: { title: "От webhook: {{input.ref}}" } }], { type: "webhook" }) })).body.workflow;
  const url = (await c.call("GET", `/api/automations/${hook.id}`)).body.hookUrl;
  const post = (u, body, key) => fetch(c.base + u, { method: "POST", headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) }, body: JSON.stringify(body) });
  assert.equal((await post(url.replace(/[^/]+$/, "wrong-secret-xx"), { ref: "A" })).status, 404);
  assert.equal((await post(url, { ref: "A" })).status, 409, "not active yet");
  await c.call("POST", `/api/automations/${hook.id}/status`, { status: "active" });
  assert.equal((await post(url, { ref: "A" }, "k-1")).status, 202);
  assert.equal((await post(url, { ref: "A" }, "k-1")).status, 200, "the same delivery again is not a second run");
  await until(async () => (await c.call("GET", "/api/tasks")).body.tasks.some((x) => x.title === "От webhook: A"));
  // event: a recorded payment starts a run
  const ev = (await c.call("POST", "/api/automations", { name: "Плащания", definition: wf([{ id: "s1", type: "memory", config: { title: "Плащане {{input.customer}}", text: "{{input.amountEur}} € ({{input.status}})" } }], { type: "event", event: "saas.payment" }) })).body.workflow;
  await c.call("POST", `/api/automations/${ev.id}/status`, { status: "active" });
  const delta = (await saas()).products.find((p) => p.id === product.id).subscriptions.find((s) => s.customer === "Делта ЕТ");
  await c.call("POST", `/api/saas/subscriptions/${delta.id}/payments`, { amountEur: 300 });
  await until(async () => (await c.call("GET", "/api/memory?q=Делта")).body.items.some((m) => /300 € \(paid\)/.test(m.content)));
});
