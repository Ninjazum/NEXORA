// Phase B: Business Hub, universal mission budgets, Lead Intelligence and the Business Launch Engine — no AI key,
// mock search and real local company websites.
// Budgets: a business's missions can never together hold more than its monthly budget per category; a cost category
// needs a business with a budget. Money: actual / forecast / simulated never mixed. Leads: directories, duplicates
// and companies already in the CRM are skipped; observations come from the site, the score shows its reasons; the
// CRM gets a company once. Launch Engine: no AI → research is blocked, not faked; demand needs real evidence;
// feasibility is exact arithmetic; the decision waits for you.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, listenFree } from "../helpers.js";

let c, ddg;
const sites = [];
const site = (html) => {
  const s = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  });
  sites.push(s);
  return s;
};
before(async () => {
  const alpha = site(`<html><head><title>Алфа Климатици ЕООД | Монтаж и сервиз</title></head><body><main><h1>Алфа Климатици</h1><p>Монтаж, сервиз и профилактика на климатици в Пловдив. Обадете се за оглед.</p><a href="mailto:office@alpha-klima.example">office@alpha-klima.example</a> <a href="tel:+359888123456">0888 123 456</a> <a href="/kontakti">Контакти</a></main><footer>© 2019 Алфа</footer></body></html>`);
  const beta = site(`<html><head><title>Beta Climate</title><meta name="viewport" content="width=device-width"></head><body><main><p>Climate systems for homes and offices across the city with fast installation.</p><form><input type="email" name="e"><textarea name="m"></textarea></form><script src="https://embed.tawk.to/x"></script></main></body></html>`);
  const gamma = site(`<html><head><title>Гама Отопление</title><meta name="viewport" content="width=device-width"></head><body><main><p>Отоплителни системи, термопомпи и котли. Запази час за консултация онлайн.</p><form><input type="email"><textarea></textarea></form></main></body></html>`);
  const urls = [];
  for (const s of [alpha, beta, gamma]) urls.push(`http://127.0.0.1:${await listenFree(s)}/`);
  ddg = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    const link = (u, t) => `<a class="result__a" href="${u}">${t}</a><a class="result__snippet">s</a>`;
    res.end([link(urls[0], "Алфа Климатици ЕООД | Монтаж и сервиз"), link("https://www.facebook.com/alpha", "Алфа във Facebook"), link(urls[1], "Beta Climate – климатици"), link(urls[0] + "uslugi", "Алфа услуги"), link(urls[2], "Гама Отопление")].join("\n"));
  });
  c = await startServer({ env: { NEXORA_DDG_URL: `http://127.0.0.1:${await listenFree(ddg)}/html/`, NEXORA_ALLOW_PRIVATE_FETCH: "1", GEMINI_API_KEY: "" } });
});
after(async () => {
  await c?.stop();
  for (const s of [ddg, ...sites]) s?.close();
});

const biz = async (type) => (await c.call("GET", "/api/business")).body.list.find((b) => b.type === type);

test("Business Hub: your three businesses exist; money is kept apart as actual / forecast / simulated", async () => {
  const d = (await c.call("GET", "/api/business")).body;
  assert.deepEqual(d.list.map((b) => b.type).sort(), ["commerce", "leadpilot", "trading"]);
  const lp = await biz("leadpilot");
  await c.call("POST", `/api/business/${lp.id}/money`, { direction: "revenue", amountEur: 100, nature: "actual", note: "първи клиент" });
  await c.call("POST", `/api/business/${lp.id}/money`, { direction: "revenue", amountEur: 590, nature: "forecast" });
  await c.call("POST", `/api/business/${lp.id}/money`, { direction: "expense", category: "software", amountEur: 15.5, nature: "actual" });
  const f = (await c.call("GET", `/api/business/${lp.id}`)).body.financeDetail;
  assert.equal(f.actual.revenue, 100);
  assert.equal(f.actual.net, 84.5);
  assert.equal(f.forecast.revenue, 590, "the forecast is not added to the real money");
  assert.equal(f.actual.byCategory.software, 15.5);
  assert.equal((await c.call("POST", `/api/business/${lp.id}/money`, { direction: "expense", category: "bribes", amountEur: 5 })).status, 400);
});

test("mission budgets: reserved from the business per category; together they never exceed it; costs need a business", async () => {
  const lp = await biz("leadpilot");
  await c.call("PATCH", `/api/business/${lp.id}`, { budgets: { software: { monthly: 50 } } });
  const mk = async () => (await c.call("POST", "/api/commander/template", { template: "weekly", days: 7, businessId: lp.id })).body;
  const m1 = await mk();
  assert.equal(m1.data.businessId, lp.id);
  // 15.50 already spent this month → 34.50 free
  assert.equal((await c.call("PUT", `/api/commander/${m1.id}/budget`, { softwareEur: 30 })).status, 200);
  const ok = await c.call("POST", `/api/commander/${m1.id}/approve`, {});
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const m2 = await mk();
  await c.call("PUT", `/api/commander/${m2.id}/budget`, { softwareEur: 10 });
  const no = await c.call("POST", `/api/commander/${m2.id}/approve`, {});
  assert.equal(no.status, 400);
  assert.match(no.body.error, /над свободното в бюджета на „NEXORA LeadPilot“ \(4\.5 €/);
  const check = (await c.call("GET", `/api/commander/${m2.id}/budget-check`)).body;
  assert.equal(check[0].ok, false);
  // a category the business has no budget for
  await c.call("PUT", `/api/commander/${m2.id}/budget`, { softwareEur: 0, developmentEur: 5 });
  assert.match((await c.call("POST", `/api/commander/${m2.id}/approve`, {})).body.error, /няма бюджет за „Разработка“/);
  // no business at all
  await c.call("PUT", `/api/commander/${m2.id}/business`, { businessId: null });
  assert.match((await c.call("POST", `/api/commander/${m2.id}/approve`, {})).body.error, /изисква мисията да е към бизнес/);
  await c.call("POST", `/api/commander/${m1.id}/cancel`, {});
});

test("Lead Intelligence: directories, duplicates and CRM companies are skipped; the analysis shows what was seen and why the score", async () => {
  const lp = await biz("leadpilot");
  // Beta Climate gets into the CRM first (through another business), so LeadPilot must skip it
  const tr = await biz("trading");
  const pre = (await c.call("POST", "/api/prospects/discover", { businessId: tr.id, industry: "климатици", city: "Пловдив" })).body;
  assert.equal((await c.call("POST", `/api/prospects/${pre.prospects.find((p) => /Beta/.test(p.name)).id}/crm`)).status, 200);
  const r = (await c.call("POST", "/api/prospects/discover", { businessId: lp.id, industry: "климатици", city: "Пловдив", count: 10 })).body;
  assert.equal(r.added, 2, JSON.stringify(r));
  assert.ok(r.skipped.directory >= 1, "facebook is not a company");
  assert.ok(r.skipped.crm >= 1, "Beta Climate is already in the CRM");
  assert.ok(!r.prospects.some((p) => /Beta/.test(p.name)));
  assert.ok(r.skipped.duplicate >= 1, "the second Alpha page is the same company");
  const again = (await c.call("POST", "/api/prospects/discover", { businessId: lp.id, industry: "климатици", city: "Пловдив" })).body;
  assert.equal(again.added, 0, "nothing twice");
  const alpha = r.prospects.find((p) => /Алфа/.test(p.name));
  assert.equal(alpha.name, "Алфа Климатици ЕООД");
  const a = (await c.call("POST", `/api/prospects/${alpha.id}/analyze`)).body;
  const kinds = a.analysis.observations.map((o) => o.kind);
  for (const k of ["no_form", "no_chat", "no_booking", "no_mobile", "no_https", "old_year"]) assert.ok(kinds.includes(k), k);
  assert.deepEqual(a.analysis.contacts.map((x) => x.value).sort(), ["+359888123456", "office@alpha-klima.example"]);
  assert.equal(a.score, 15 + 20 + 10 + 10 + 10 + 5 + 5);
  assert.equal(a.status, "qualified");
  assert.equal(a.analysis.hypotheses.length, 0, "no AI → no hypotheses invented");
  const gamma = r.prospects.find((p) => /Гама/.test(p.name));
  const g = (await c.call("POST", `/api/prospects/${gamma.id}/analyze`)).body;
  assert.ok(!g.analysis.observations.some((o) => o.kind === "no_form" || o.kind === "no_booking"), "a form and online booking were seen");
  assert.ok(g.score < a.score);
  // proposal needs AI: refused, not faked
  assert.equal((await c.call("POST", `/api/prospects/${alpha.id}/proposal`)).status, 400);
  const crm = (await c.call("POST", `/api/prospects/${alpha.id}/crm`)).body;
  assert.equal(crm.already, false);
  assert.equal(crm.lead.contact, "office@alpha-klima.example");
  assert.equal((await c.call("POST", `/api/prospects/${alpha.id}/crm`)).body.already, true, "into the CRM once");
  const tasks = (await c.call("GET", "/api/tasks")).body.tasks;
  assert.ok(tasks.some((t) => /Свържи се с Алфа/.test(t.title)));
});

test("Business Launch Engine: research is blocked without AI, demand needs real evidence, feasibility is exact, the decision waits for you", async () => {
  const cm = await biz("commerce");
  let b = (await c.call("POST", `/api/business/${cm.id}/validation/start`, { idea: "Абонамент за храна за домашни любимци с доставка до вратата", market: "България" })).body;
  const st = (key) => b.validation.stages.find((s) => s.key === key);
  assert.equal(st("opportunity").status, "blocked");
  assert.match(st("opportunity").note, /AI/);
  for (const k of ["opportunity", "market", "problems", "competitors"]) b = (await c.call("POST", `/api/business/${cm.id}/validation/stage/${k}`, { skip: true, note: "тест без AI" })).body;
  assert.equal(st("demand").status, "waiting_owner");
  const early = await c.call("POST", `/api/business/${cm.id}/validation/stage/demand`, {});
  assert.equal(early.status, 400, "no evidence → cannot be marked done");
  b = (await c.call("POST", `/api/business/${cm.id}/validation/evidence`, { type: "signup", count: 3, note: "списък за чакане" })).body;
  assert.equal(st("demand").status, "waiting_owner", "3 sign-ups are not enough");
  b = (await c.call("POST", `/api/business/${cm.id}/validation/evidence`, { type: "interview", count: 2, note: "разговори със собственици" })).body;
  assert.equal(st("demand").status, "done");
  assert.equal(st("model").status, "blocked", "the model is an AI proposal — no AI, no model");
  for (const k of ["model", "pricing"]) b = (await c.call("POST", `/api/business/${cm.id}/validation/stage/${k}`, { skip: true, note: "без AI" })).body;
  assert.equal(st("feasibility").status, "waiting_owner");
  b = (await c.call("POST", `/api/business/${cm.id}/validation/feasibility`, { priceEur: 49, customersPerMonth: 10, variableCostPerCustomerEur: 5, fixedCostsPerMonthEur: 85, setupCostEur: 710 })).body;
  const r = b.validation.feasibility.result;
  assert.deepEqual([r.revenueEur, r.profitPerMonthEur, r.contributionPerCustomerEur, r.breakEvenCustomers, r.paybackMonths], [490, 355, 44, 2, 2]);
  assert.equal(st("decision").status, "waiting_owner");
  const dec = (await c.call("GET", "/api/decisions")).body.open.find((d) => d.title.startsWith(`${cm.name}: Твоето решение`));
  assert.ok(dec, "the decision is in the Decision Center");
  assert.match(dec.body, /5 разговора\/записвания\/отговора — достатъчно/);
  await c.call("POST", `/api/decisions/${dec.id}/answer`, { option: "go" });
  b = (await c.call("GET", `/api/business/${cm.id}`)).body;
  assert.equal(st("decision").status, "done");
  assert.equal(st("decision").answer.option, "go");
  assert.equal(st("mvp").status, "blocked");
});
