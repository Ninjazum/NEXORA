// LeadPilot MVP + client workspaces + Communication Engine, end to end (mock Gemini, mock Resend mail provider):
// public form → capture (CORS, honeypot, idempotency) → AI sees NO personal data → draft with the name put back →
// a client user approves → sent exactly once → response time + conversion. Tenant isolation: another client's
// session cannot read, send or change anything of the first; client sessions cannot reach the owner's /api and the
// owner's cookie does not open the portal; CSRF header required; suspended workspaces stop at once; opt-out blocks.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, listenFree, until } from "../helpers.js";

let c, gem, resend;
const prompts = [];
const mails = [];
before(async () => {
  gem = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const body = JSON.parse(b || "{}");
      const text = (body.contents || []).map((m) => m.parts.map((p) => p.text || "").join(" ")).join("\n");
      if (/customer_message/.test(text)) prompts.push(text);
      const spam = /VIAGRA/.test(text);
      const out = { category: spam ? "spam" : "quote", urgency: "normal", language: "bg", summary: "Клиент иска оферта за климатик.", needs: ["оферта", "монтаж"], missingInfo: ["адрес"], replySubject: "Относно вашето запитване", replyBody: "Здравейте, [име]! Благодарим за запитването. Монтажът е включен в цената според нашите условия; точната цена ще потвърдим след оглед." };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(out) }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 }, modelVersion: "good-model" }));
    });
  });
  // a mock mail provider (Resend API shape): a real delivery path, so "sent" means the provider accepted it
  resend = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      mails.push(JSON.parse(b || "{}"));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: `re_${mails.length}` }));
    });
  });
  c = await startServer({ env: { GEMINI_API_KEY: "AQ.test-gemini-lp", NEXORA_GEMINI_URL: `http://127.0.0.1:${await listenFree(gem)}/v1beta`, NEXORA_GEMINI_MODELS: "good-model", RESEND_API_KEY: "re_test_key", NEXORA_RESEND_URL: `http://127.0.0.1:${await listenFree(resend)}/emails`, MAIL_FROM: "NEXORA <noreply@example.com>", NEXORA_MAIL_TRANSPORT: "" } });
});
after(async () => {
  await c?.stop();
  gem?.close();
  resend?.close();
});

// a client of the portal (its own cookie jar, like a separate browser)
function portalClient() {
  let cookie = "";
  return async (method, url, body, { csrf = true, raw = false } = {}) => {
    const r = await fetch(c.base + url, { method, headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...(csrf ? { "x-lp": "1" } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get("set-cookie");
    if (set?.startsWith("lp_session=")) cookie = set.split(";")[0];
    return { status: r.status, body: raw ? await r.text() : await r.json().catch(() => null), headers: r.headers };
  };
}
const capture = (key, data, headers = {}) => fetch(`${c.base}/lp/v1/inquiries/${key}`, { method: "POST", headers: { "content-type": "text/plain", ...headers }, body: JSON.stringify(data) });
let A, B, pa, pb, inqA;

test("you create two client workspaces; each first user gets a one-time password", async () => {
  const a = await c.call("POST", "/api/leadpilot/tenants", { name: "Алфа Климатици", ownerEmail: "owner@alpha.example", ownerName: "Мария" });
  const b = await c.call("POST", "/api/leadpilot/tenants", { name: "Бета Сервиз", ownerEmail: "owner@beta.example" });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  A = a.body;
  B = b.body;
  assert.ok(A.tempPassword.length >= 16);
  assert.equal(A.user.mustChange, true);
  assert.equal((await c.call("POST", "/api/leadpilot/tenants", { name: "Дубликат", ownerEmail: "owner@alpha.example" })).status, 400, "one e-mail, one workspace");
  pa = portalClient();
  pb = portalClient();
  assert.equal((await pa("POST", "/portal/api/login", { email: "OWNER@alpha.example", password: A.tempPassword })).status, 200);
  assert.equal((await pb("POST", "/portal/api/login", { email: "owner@beta.example", password: B.tempPassword })).status, 200);
  assert.equal((await pa("POST", "/portal/api/kb", { title: "Цени и монтаж", content: "Монтажът е включен в цената на климатиците до 12000 BTU. Оглед е безплатен в Пловдив." })).status, 200);
});

test("public form: CORS, honeypot, idempotency; the AI never sees the customer's name, e-mail or phone", async () => {
  const key = A.tenant.form_key;
  const pre = await fetch(`${c.base}/lp/v1/inquiries/${key}`, { method: "OPTIONS" });
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get("access-control-allow-origin"), "*");
  const data = { name: "Иван Петров", email: "ivan.petrov@example.com", phone: "0888 111 222", message: "Здравейте, аз съм Иван. Искам оферта за климатик 12000 BTU с монтаж. Телефон 0888 111 222, имейл ivan.petrov@example.com", idempotencyKey: "abc-1", lang: "bg" };
  assert.equal((await capture(key, data)).status, 201);
  assert.equal((await capture(key, data)).status, 200, "the same submission again is not a new inquiry");
  assert.equal((await capture(key, { ...data, idempotencyKey: "bot", website: "http://spam.example" })).status, 201, "a bot gets a normal answer…");
  assert.equal((await capture("wrong-key", data)).status, 404);
  assert.equal((await capture(key, { message: "без контакт" })).status, 400, "an e-mail or phone is required");
  const js = await fetch(`${c.base}/lp/v1/widget/${key}.js`).then((r) => r.text());
  assert.match(js, new RegExp(`/lp/v1/inquiries/${key}`));
  const frame = await fetch(`${c.base}/lp/v1/form/${key}`);
  assert.match(frame.headers.get("content-security-policy"), /frame-ancestors \*/);
  assert.equal(frame.headers.get("x-frame-options"), null);

  const list = await until(async () => {
    const r = (await pa("GET", "/portal/api/inquiries")).body.list;
    return r.length === 1 && r[0].status === "awaiting_approval" && r;
  }, { timeout: 15000 });
  assert.equal(list.length, 1, "…but the honeypot submission was not stored");
  inqA = list[0];
  const p = prompts.at(-1);
  for (const secret of ["Иван", "Петров", "ivan.petrov@example.com", "0888 111 222", "0888"]) assert.ok(!p.includes(secret), `the AI saw ${secret}`);
  assert.match(p, /\[име\]/);
  assert.match(p, /\[телефон\]/);
  assert.match(p, /Монтажът е включен/, "the client's knowledge base is used");
  assert.match(inqA.draft.body, /^Здравейте, Иван!/, "the name is put back on the server");
  assert.match(inqA.draft.body, /Алфа Климатици$/, "signature");
});

test("isolation: another workspace cannot read, send or change anything; client and owner sessions do not mix", async () => {
  assert.deepEqual((await pb("GET", "/portal/api/inquiries")).body.list, []);
  assert.equal((await pb("GET", `/portal/api/inquiries/${inqA.id}`)).status, 404);
  assert.equal((await pb("POST", `/portal/api/inquiries/${inqA.id}/send`, { subject: "x", body: "hijack attempt" })).status, 400);
  assert.equal((await pb("PATCH", `/portal/api/inquiries/${inqA.id}`, { stage: "lost" })).status, 400);
  const kbA = (await pa("GET", "/portal/api/kb")).body;
  assert.equal((await pb("DELETE", `/portal/api/kb/${kbA[0].id}`)).status, 404);
  assert.equal((await pb("GET", "/portal/api/kb")).body.length, 0);
  // the client cookie is not an owner session, and the owner cookie does not open the portal
  const asOwner = await fetch(`${c.base}/api/leadpilot`, { headers: { cookie: (await (async () => { const r = await fetch(`${c.base}/portal/api/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "owner@beta.example", password: B.tempPassword }) }); return r.headers.get("set-cookie").split(";")[0]; })()) } });
  assert.equal(asOwner.status, 401);
  assert.equal((await fetch(`${c.base}/portal/api/me`, { headers: { cookie: c.cookie } })).status, 401);
  assert.equal((await pa("PATCH", `/portal/api/inquiries/${inqA.id}`, { stage: "quote" }, { csrf: false })).status, 403, "CSRF header required");
  // staff cannot change settings
  const staff = (await pa("POST", "/portal/api/users", { email: "staff@alpha.example", name: "Петя" })).body;
  const ps = portalClient();
  await ps("POST", "/portal/api/login", { email: "staff@alpha.example", password: staff.tempPassword });
  assert.equal((await ps("GET", "/portal/api/inquiries")).body.list.length, 1);
  assert.equal((await ps("PUT", "/portal/api/settings", { followUpDays: 9 })).status, 403);
  // data export: the owner gets their own data only; staff cannot export or erase
  const ex = (await pa("GET", "/portal/api/export")).body;
  assert.equal(ex.tenant.id, A.tenant.id);
  assert.ok(!JSON.stringify(ex).includes("owner@beta.example"), "nothing of the other workspace");
  assert.ok(!/"(hash|salt)"/.test(JSON.stringify(ex)));
  assert.equal((await pb("GET", "/portal/api/export")).body.inquiries.length, 0, "B exports only B");
  assert.equal((await ps("GET", "/portal/api/export")).status, 403);
  assert.equal((await ps("POST", "/portal/api/erase", { email: "x@y.example" })).status, 403);
  assert.equal((await c.call("POST", `/api/leadpilot/tenants/${B.tenant.id}/delete`, { confirmName: "бета" })).status, 400, "deleting needs the exact name");
});

test("approval sends the reply exactly once; response time and conversion are measured", async () => {
  const r = await pa("POST", `/portal/api/inquiries/${inqA.id}/send`, { subject: inqA.draft.subject, body: `${inqA.draft.body}\n(редактирано)` });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.message.status, "sent");
  assert.equal(r.body.message.provider, "resend");
  assert.equal(mails.filter((x) => x.to.includes(r.body.message.to_addr)).length, 1, "the provider received exactly one reply for this customer");
  assert.match(r.body.message.body, /редактирано/);
  assert.match(r.body.message.body, /отговорете с „стоп“/, "opt-out line");
  assert.equal(r.body.message.approved_by, "Мария <owner@alpha.example>");
  const again = await pa("POST", `/portal/api/inquiries/${inqA.id}/send`, { subject: "x", body: "втори път" });
  assert.equal(again.body.message.id, r.body.message.id, "the same reply is never sent twice");
  const q = (await pa("GET", `/portal/api/inquiries/${inqA.id}`)).body;
  assert.equal(q.status, "replied");
  assert.equal(q.stage, "contacted");
  assert.equal(q.messages.filter((m) => m.status === "sent").length, 1);
  await pa("PATCH", `/portal/api/inquiries/${inqA.id}`, { stage: "won", valueEur: 1290 });
  const an = (await pa("GET", "/portal/api/analytics")).body;
  assert.equal(an.total, 1);
  assert.equal(an.replied, 1);
  assert.equal(an.won, 1);
  assert.equal(an.conversionPct, 100);
  assert.equal(an.wonValueEur, 1290);
  assert.ok(an.avgResponseMin >= 0);
});

test("opt-out blocks a reply; spam is recognised; a suspended workspace stops at once; repeated wrong passwords lock", async () => {
  await pa("POST", "/portal/api/optout", { address: "nomore@example.com" });
  await capture(A.tenant.form_key, { name: "Някой", email: "nomore@example.com", message: "Колко струва профилактика?" });
  await capture(A.tenant.form_key, { email: "bot@spam.example", message: "BUY VIAGRA NOW cheap pills" });
  const list = await until(async () => {
    const l = (await pa("GET", "/portal/api/inquiries")).body.list;
    return l.length === 3 && l.every((x) => x.status !== "new") && l;
  }, { timeout: 15000 });
  assert.equal(list.find((x) => x.email === "bot@spam.example").status, "spam");
  const opted = list.find((x) => x.email === "nomore@example.com");
  const s = await pa("POST", `/portal/api/inquiries/${opted.id}/send`, {});
  assert.equal(s.status, 400);
  assert.match(s.body.error, /отказал/);
  // suspend Beta: its session and its form stop working
  await c.call("PATCH", `/api/leadpilot/tenants/${B.tenant.id}`, { status: "suspended" });
  assert.equal((await pb("GET", "/portal/api/inquiries")).status, 401);
  assert.equal((await capture(B.tenant.form_key, { email: "x@y.example", message: "здравейте" })).status, 404);
  const px = portalClient();
  for (let i = 0; i < 8; i++) await px("POST", "/portal/api/login", { email: "staff@alpha.example", password: "wrong-password" });
  const locked = await px("POST", "/portal/api/login", { email: "staff@alpha.example", password: "wrong-password" });
  assert.match(locked.body.error, /Твърде много/);
});
