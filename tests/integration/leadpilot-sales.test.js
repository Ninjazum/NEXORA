// NEXORA(6) P1 — LeadPilot for real clients + Stripe, end to end against mocks (Gemini, Resend, Stripe, a website):
//   catalog prices are the only prices (the AI cannot set one; a range is an estimate); a quote is sent once after an
//   employee's approval and the customer accepts with a POST button (a GET never decides); visits come from free
//   slots, are confirmed by the customer, and reminders go out only when the client enabled them; inbound e-mail joins
//   the conversation or creates an inquiry, "стоп" opts out; the form check finds the widget on the site; Stripe
//   Checkout creates the workspace ONLY on the signature-verified webhook; plan / status follow Stripe; reconciliation.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import crypto from "node:crypto";
import { startServer, listenFree, until } from "../helpers.js";

let c, gem, resend, stripeApi, site;
const mails = [];
const stripeCalls = [];
const SECRET = "whsec_test_sales_123456789";
let tenant, pa, inq, catalog;
before(async () => {
  gem = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const body = JSON.parse(b || "{}");
      const text = (body.contents || []).map((m) => m.parts.map((p) => p.text || "").join(" ")).join("\n");
      let out;
      if (/Pick the catalog items/.test(text)) {
        const id = (name) => (text.match(new RegExp(`- (\\w+): ${name}`)) || [])[1];
        out = { lines: [{ catalogId: id("Монтаж на климатик"), description: "монтаж", qty: 2 }, { catalogId: "invented-id", description: "Демонтаж на стар климатик", qty: 1 }, { catalogId: id("Оглед"), description: "оглед", qty: 1 }], questions: ["етаж и достъп"] };
      } else out = { category: "quote", urgency: "high", language: "bg", summary: "Иска оферта за два климатика.", needs: ["монтаж"], missingInfo: [], replySubject: "Относно запитването", replyBody: "Здравейте, [име]!" };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(out) }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 }, modelVersion: "m" }));
    });
  });
  resend = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      mails.push(JSON.parse(b || "{}"));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: `re_${mails.length}` }));
    });
  });
  stripeApi = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const p = Object.fromEntries(new URLSearchParams(b));
      stripeCalls.push({ path: req.url, method: req.method, auth: req.headers.authorization, body: p });
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url === "/v1/products") return res.end(JSON.stringify({ id: "prod_1" }));
      if (req.url === "/v1/prices") return res.end(JSON.stringify({ id: "price_basic" }));
      if (req.url === "/v1/checkout/sessions") return res.end(JSON.stringify({ id: "cs_test_1", url: "https://checkout.stripe.test/pay/cs_test_1" }));
      if (req.url === "/v1/billing_portal/sessions") return res.end(JSON.stringify({ url: "https://billing.stripe.test/p/1" }));
      if (req.url.startsWith("/v1/subscriptions")) return res.end(JSON.stringify({ data: [{ id: "sub_1", status: "past_due" }, { id: "sub_other", status: "active" }] }));
      res.end("{}");
    });
  });
  site = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<html><body><h1>Контакти</h1><div id="leadpilot-form"></div><script src="https://nexora.example/lp/v1/widget/${tenant?.tenant.form_key}.js" async></script></body></html>`);
  });
  c = await startServer({
    env: {
      GEMINI_API_KEY: "AQ.test-sales", NEXORA_GEMINI_URL: `http://127.0.0.1:${await listenFree(gem)}/v1beta`, NEXORA_GEMINI_MODELS: "m",
      RESEND_API_KEY: "re_test", NEXORA_RESEND_URL: `http://127.0.0.1:${await listenFree(resend)}/emails`, MAIL_FROM: "NEXORA <noreply@example.com>", NEXORA_MAIL_TRANSPORT: "",
      STRIPE_SECRET_KEY: "sk_test_sales", NEXORA_STRIPE_API_URL: `http://127.0.0.1:${await listenFree(stripeApi)}`, STRIPE_WEBHOOK_SECRET: SECRET,
      NEXORA_ALLOW_PRIVATE_FETCH: "1",
    },
  });
  await listenFree(site);
});
after(async () => {
  await c?.stop();
  for (const s of [gem, resend, stripeApi, site]) s?.close();
});
function portalClient() {
  let cookie = "";
  return async (method, url, body) => {
    const r = await fetch(c.base + url, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), "x-lp": "1" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get("set-cookie");
    if (set?.startsWith("lp_session=")) cookie = set.split(";")[0];
    return { status: r.status, body: await r.json().catch(() => null) };
  };
}
const linkIn = (mail, kind) => (mail.text.match(new RegExp(`http://[^\\s]+/lp/v1/${kind}/[\\w-]+`)) || [])[0];

test("catalog: only real prices; a range is an estimate; staff cannot change prices", async () => {
  tenant = (await c.call("POST", "/api/leadpilot/tenants", { name: "Климат Про ООД", ownerEmail: "owner@klimat.example" })).body;
  pa = portalClient();
  assert.equal((await pa("POST", "/portal/api/login", { email: "owner@klimat.example", password: tenant.tempPassword })).status, 200);
  assert.equal((await pa("POST", "/portal/api/catalog", { name: "Без цена" })).status, 400, "a service needs a price or a range");
  const m = (await pa("POST", "/portal/api/catalog", { name: "Монтаж на климатик", priceEur: 120, durationMin: 120 })).body;
  const o = (await pa("POST", "/portal/api/catalog", { name: "Оглед", priceFromEur: 30, priceToEur: 50 })).body;
  catalog = { m, o };
  assert.equal((await pa("GET", "/portal/api/catalog")).body.length, 2);
  const staff = (await pa("POST", "/portal/api/users", { email: "staff@klimat.example", name: "Иван" })).body;
  const ps = portalClient();
  await ps("POST", "/portal/api/login", { email: "staff@klimat.example", password: staff.tempPassword });
  assert.equal((await ps("POST", "/portal/api/catalog", { name: "Евтино", priceEur: 1 })).status, 403);
});

test("a quote: AI picks items, prices come from the catalog; sent once after approval; the customer accepts with a POST", async () => {
  await fetch(`${c.base}/lp/v1/inquiries/${tenant.tenant.form_key}`, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ name: "Мария Петрова", email: "maria@client.example", phone: "0888123456", message: "Искам монтаж на два климатика и демонтаж на стария. Спешно, преди лятото — апартамент в Пловдив, 4 етаж." }) });
  inq = await until(async () => (await pa("GET", "/portal/api/inquiries")).body.list.find((x) => x.status === "awaiting_approval" && x.score != null), { timeout: 15000 });
  assert.ok(inq.score >= 70, `score ${inq.score}`);
  assert.match(inq.score_why, /иска оферта/);
  const d = (await pa("POST", `/portal/api/inquiries/${inq.id}/quotes/draft`)).body;
  const [mont, dem, og] = d.lines;
  assert.deepEqual([mont.unitCents, mont.qty, mont.source], [12000, 2, "catalog"]);
  assert.deepEqual([dem.catalogId, dem.unitCents, dem.source], [null, null, "manual"], "an id the AI invented is not a catalog price");
  assert.deepEqual([og.unitCents, og.fromCents, og.estimate], [5000, 3000, true]);
  assert.equal(d.missingPrices, 1);
  assert.equal((await pa("POST", `/portal/api/quotes/${d.id}/send`)).status, 400, "a line without a price cannot be sent");
  // the employee prices the manual line — and cannot lower a catalog price
  const lines = d.lines.map((l) => (l.catalogId === null ? { ...l, unitCents: 4000 } : { ...l, unitCents: 1 }));
  const saved = (await pa("PUT", `/portal/api/quotes/${d.id}`, { lines })).body;
  assert.equal(saved.lines[0].unitCents, 12000, "catalog prices stay the catalog's");
  assert.equal(saved.total_cents, 2 * 12000 + 4000 + 5000);
  assert.equal(saved.estimate, true);
  const s = (await pa("POST", `/portal/api/quotes/${d.id}/send`)).body;
  assert.equal(s.message.status, "sent");
  const mail = mails.find((m) => /Оферта №/.test(m.subject));
  assert.match(mail.text, /Ориентировъчно общо \(до\): 330,00 €/);
  const url = linkIn(mail, "q");
  assert.ok(url, mail.text);
  assert.equal((await pa("POST", `/portal/api/quotes/${d.id}/send`)).status, 400, "sent once");
  // the GET only shows; the POST decides
  const page = await fetch(url).then((r) => r.text());
  assert.match(page, /Приемам офертата/);
  assert.equal((await pa("GET", `/portal/api/inquiries/${inq.id}/quotes`)).body[0].status, "sent", "opening the link changed nothing");
  const acc = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "decision=accept" });
  assert.match(await acc.text(), /приета/);
  assert.equal((await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "decision=accept" })).status, 409);
  const q2 = (await pa("GET", `/portal/api/inquiries/${inq.id}`)).body;
  assert.equal(q2.stage, "won");
  assert.equal(q2.valueEur, 330);
  const thread = (await pa("GET", `/portal/api/inquiries/${inq.id}/thread`)).body;
  assert.ok(thread.some((t) => t.direction === "in" && /ПРИЕ/.test(t.body)));
  assert.ok(thread.some((t) => t.direction === "out" && /Оферта/.test(t.subject)));
});

test("a visit: free slots, the customer confirms, the slot is taken, a reminder only when enabled", async () => {
  const all = Object.fromEntries(["1", "2", "3", "4", "5", "6", "7"].map((d) => [d, [["00:00", "23:59"]]]));
  await pa("PUT", "/portal/api/settings", { schedule: all, slotMin: 60 });
  const slots = (await pa("GET", "/portal/api/slots?days=2")).body;
  assert.ok(slots.length > 5);
  assert.equal((await pa("POST", `/portal/api/inquiries/${inq.id}/booking`, { startsAt: slots[0].startsAt + 7 * 60e3 })).status, 400, "only real free slots");
  const b = (await pa("POST", `/portal/api/inquiries/${inq.id}/booking`, { startsAt: slots[0].startsAt, address: "Пловдив, ул. Тест 1" })).body;
  assert.equal(b.booking.status, "proposed");
  assert.ok(!(await pa("GET", "/portal/api/slots?days=2")).body.some((s) => s.startsAt === slots[0].startsAt), "a proposed slot is held");
  const mail = mails.find((m) => /Предложение за час/.test(m.subject));
  const url = linkIn(mail, "b");
  assert.equal((await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "decision=confirm" })).status, 200);
  assert.equal((await pa("GET", "/portal/api/bookings")).body.find((x) => x.id === b.booking.id).status, "confirmed");
  // reminders: off by default → none; on → one, once
  const run = async () => {
    const r = (await c.call("POST", "/api/autopilot/schedules/sys:lp-reminders/run")).body;
    await until(async () => (await c.call("GET", "/api/autopilot")).body.jobs?.recent?.some?.((j) => j.type === "lp.reminders" && j.status === "done") ?? true, { timeout: 5000 }).catch(() => {});
    await new Promise((r2) => setTimeout(r2, 800));
    return r;
  };
  await run();
  assert.equal(mails.filter((m) => /Напомняне/.test(m.subject)).length, 0, "reminders are off unless the client enables them");
  await pa("PUT", "/portal/api/settings", { bookingReminders: true });
  await run();
  await run();
  assert.equal(mails.filter((m) => /Напомняне/.test(m.subject)).length, 1, "one reminder, once");
});

test("inbound e-mail: a reply joins the conversation, a new sender becomes an inquiry, 'стоп' opts out", async () => {
  const { url } = (await pa("GET", "/portal/api/inbound")).body;
  const post = (body) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  // a second inquiry from the same customer that is still open
  const open = (await pa("GET", "/portal/api/inquiries")).body.list.find((x) => x.stage !== "won");
  assert.equal(open, undefined, "the only inquiry is won (closed for threading)");
  let r = await post({ From: "Мария <maria@client.example>", Subject: "Re: Оферта", TextBody: "Кога можете?\n\nOn Mon wrote:\n> старо", MessageID: "<m1@x>" });
  const first = await r.json();
  assert.ok(first.inquiry, `a won deal is closed → a new inquiry: ${JSON.stringify(first)}`);
  r = await post({ From: "Мария <maria@client.example>", Subject: "Re: Кога", TextBody: "Утре след 10 става ли?", MessageID: "<m2@x>" });
  const j = await r.json();
  assert.ok(j.thread, JSON.stringify(j));
  assert.equal((await (await post({ From: "maria@client.example", TextBody: "Утре след 10 става ли?", MessageID: "<m2@x>" })).json()).duplicate, true);
  const th = (await pa("GET", `/portal/api/inquiries/${j.thread}/thread`)).body;
  assert.ok(th.some((x) => x.channel === "email" && /Утре след 10/.test(x.body)));
  assert.ok(!th.some((x) => /старо/.test(x.body)), "the quoted old text is dropped");
  r = await post({ From: "spammer@x.example", TextBody: "стоп" });
  assert.equal((await r.json()).optedOut, true);
  assert.equal((await fetch(url.replace(/[^/]+$/, "wrong-key"), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 404);
});

test("assignment and the form check on the client's website", async () => {
  const team = (await pa("GET", "/portal/api/team")).body;
  const id = (await pa("GET", "/portal/api/inquiries")).body.list[0].id;
  assert.equal((await pa("POST", `/portal/api/inquiries/${id}/assign`, { userId: team[1].id })).status, 200);
  assert.equal((await pa("GET", `/portal/api/inquiries/${id}`)).body.assigned_user_id, team[1].id);
  assert.equal((await pa("POST", `/portal/api/inquiries/${id}/assign`, { userId: "nobody" })).status, 400);
  const v = (await pa("POST", "/portal/api/form/verify", { url: `http://127.0.0.1:${site.address().port}/kontakti` })).body;
  assert.equal(v.found, true);
  assert.ok((await pa("GET", "/portal/api/account")).body.onboarding.steps.find((s) => s.key === "verified").done);
});

test("Stripe: plan → price, Checkout link, the workspace appears ONLY on the verified webhook; status follows Stripe; reconcile", async () => {
  const product = (await c.call("GET", "/api/saas")).body.products[0];
  const plan = (await c.call("POST", `/api/saas/products/${product.id}/plans`, { name: "Basic", priceEur: 29, interval: "month" })).body;
  assert.equal((await c.call("POST", "/api/saas/checkout", { planId: plan.id, email: "boss@gama.example", tenantName: "Гама ЕООД" })).status, 409, "the plan must be in Stripe first");
  assert.equal((await c.call("POST", `/api/saas/plans/${plan.id}/stripe`)).body.priceId, "price_basic");
  const price = stripeCalls.find((x) => x.path === "/v1/prices");
  assert.equal(price.body.currency, "eur");
  assert.equal(Number(price.body.unit_amount), plan.price_cents);
  assert.equal(price.auth, "Bearer sk_test_sales");
  const co = (await c.call("POST", "/api/saas/checkout", { planId: plan.id, email: "boss@gama.example", tenantName: "Гама ЕООД", trialDays: 14 })).body;
  assert.equal(co.url, "https://checkout.stripe.test/pay/cs_test_1");
  const sent = stripeCalls.find((x) => x.path === "/v1/checkout/sessions").body;
  assert.equal(sent["subscription_data[trial_period_days]"], "14");
  assert.equal(sent["line_items[0][price]"], "price_basic");
  // the redirect page does NOT activate anything
  assert.match(await fetch(`${c.base}/lp/v1/checkout/done`).then((r) => r.text()), /обработва/);
  assert.ok(!(await c.call("GET", "/api/leadpilot")).body.tenants.some((t) => t.name === "Гама ЕООД"));
  const hook = (ev, secret = SECRET) => {
    const raw = JSON.stringify(ev), t = Math.floor(Date.now() / 1000);
    const sig = crypto.createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
    return fetch(`${c.base}/api/webhook/stripe`, { method: "POST", headers: { "content-type": "application/json", "stripe-signature": `t=${t},v1=${sig}` }, body: raw });
  };
  const done = { id: "evt_1", type: "checkout.session.completed", data: { object: { id: "cs_test_1", client_reference_id: co.id, payment_status: "no_payment_required", customer: "cus_1", subscription: "sub_1" } } };
  assert.equal((await hook(done, "whsec_forged_value_123")).status, 400, "a forged event creates nothing");
  assert.equal((await hook(done)).status, 200);
  assert.equal((await hook(done)).status, 200, "redelivered");
  const tenants = (await c.call("GET", "/api/leadpilot")).body.tenants.filter((t) => t.name === "Гама ЕООД");
  assert.equal(tenants.length, 1, "exactly one workspace");
  const sub = (await c.call("GET", "/api/saas")).body.products[0].subscriptions.find((s) => s.tenant_id === tenants[0].id);
  assert.equal(sub.status, "trialing");
  assert.equal(sub.provider, "stripe");
  await hook({ id: "evt_2", type: "customer.subscription.updated", data: { object: { id: "sub_1", status: "active", items: { data: [{ price: { id: "price_basic" } }] } } } });
  assert.equal((await c.call("GET", "/api/saas")).body.products[0].subscriptions.find((s) => s.id === sub.id).status, "active");
  assert.equal((await c.call("POST", `/api/saas/subscriptions/${sub.id}/portal`)).body.url, "https://billing.stripe.test/p/1");
  const rec = (await c.call("POST", "/api/saas/stripe/reconcile", { apply: false })).body;
  assert.equal(rec.diffs.length, 1);
  assert.match(rec.diffs[0].issue, /past_due/);
  assert.equal(rec.unknown.length, 1);
  assert.equal((await c.call("GET", "/api/saas")).body.products[0].subscriptions.find((s) => s.id === sub.id).status, "active", "a report changes nothing");
});
