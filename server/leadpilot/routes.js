// LeadPilot HTTP surface — three separate doors:
//   /lp/v1/…        PUBLIC: the embeddable form (script + iframe page) and the lead capture endpoint (CORS, rate limits,
//                   honeypot, idempotency). Knows only a form key; can only ADD an inquiry to that one workspace.
//   /portal/api/…   CLIENT PORTAL: a client's users, with their own cookie (Path=/portal) and CSRF header. The tenant comes
//                   from the session; nothing in the URL or body can point at another workspace.
//   /api/leadpilot/… OWNER: you manage client workspaces (behind your normal NEXORA login).
import express from "express";
import { bus } from "../bus.js";
import { WIDGET } from "../core/i18n.js";
import { config } from "../config.js";
import { isRemoteRequest } from "../core/remote.js";
import { db, uid } from "../core/db.js";
import { listTenants, getTenant, createTenant, updateTenant, rotateFormKey, addUser, listUsers, resetUserPassword, removeUser, login, logout, sessionFor, changePassword, sessionCookie, clearSessionCookie, portalToken, lpAudit, tenantAudit, Settings, settingsOf } from "./tenants.js";
import { captureInquiry, CaptureError, listInquiries, getInquiry, approveAndSend, updateInquiry, analytics, followUpsDue, kbFor, CATEGORIES, STAGES } from "./inquiries.js";
import { enqueue } from "../core/queue.js";
import { exportTenant, eraseContact, deleteTenant, initRetentionSchedule } from "./data.js";
import * as sales from "./sales.js";
import { receiveInbound } from "./inbound.js";
import { listMessages, mailStatus, createMessage, sendMessage, retryMessage, listOptOuts, optOut } from "../comms/engine.js";

const baseUrl = (req) => (config.remote.enabled && isRemoteRequest(req) ? config.remote.publicUrl : `${req.protocol}://${req.headers.host}`);

// ── the embeddable widget (plain JS, no dependencies; posts with text/plain → no CORS preflight) ──
function widgetJs(base, key, t) {
  // the form speaks the page's language (data-lang, else the visitor's browser), 16 languages; replies follow the customer
  const L = WIDGET;
  return `(function(){var s=document.currentScript,lang=((s&&s.getAttribute("data-lang"))||(navigator.language||"${t.settings.languages[0]}")).slice(0,2).toLowerCase(),L=${JSON.stringify(L)}[lang]||${JSON.stringify(L.en)};
var host=document.getElementById((s&&s.getAttribute("data-target"))||"leadpilot-form");if(!host){host=document.createElement("div");s.parentNode.insertBefore(host,s);}
var f=document.createElement("form");f.setAttribute("novalidate","");f.style.cssText="display:grid;gap:8px;max-width:520px;font:inherit";
function el(t,n,p,r){var e=document.createElement(t);e.name=n;e.placeholder=p;if(t==="input")e.type=n==="email"?"email":n==="phone"?"tel":"text";if(r)e.required=true;e.style.cssText="padding:10px;border:1px solid #bbb;border-radius:8px;font:inherit";f.appendChild(e);return e;}
el("input","name",L.name);el("input","email",L.email);el("input","phone",L.phone);var m=el("textarea","message",L.msg,1);m.rows=5;
var hp=document.createElement("input");hp.name="website";hp.tabIndex=-1;hp.autocomplete="off";hp.style.cssText="position:absolute;left:-9999px;opacity:0";f.appendChild(hp);
var b=document.createElement("button");b.type="submit";b.textContent=L.send;b.style.cssText="padding:10px 14px;border:0;border-radius:8px;background:#111;color:#fff;cursor:pointer;font:inherit";f.appendChild(b);
var p=document.createElement("small");p.textContent=L.privacy;p.style.opacity=".7";f.appendChild(p);var out=document.createElement("div");f.appendChild(out);
var key=Math.random().toString(36).slice(2)+Date.now();
f.addEventListener("submit",function(e){e.preventDefault();b.disabled=true;var d={idempotencyKey:key,lang:lang,page:location.href};["name","email","phone","message","website"].forEach(function(k){d[k]=f.elements[k].value;});
fetch("${base}/lp/v1/inquiries/${key}",{method:"POST",headers:{"content-type":"text/plain"},body:JSON.stringify(d)}).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||"");return j;});}).then(function(){f.reset();out.textContent=L.ok;}).catch(function(x){out.textContent=x.message||L.err;b.disabled=false;});});
host.appendChild(f);})();`;
}
const publicCors = (res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  res.setHeader("Access-Control-Max-Age", "600");
};

export function mountLeadPilot(app, api, broadcast) {
  // ── PUBLIC ──
  const pub = express.Router();
  pub.use(express.text({ type: ["text/plain", "application/json"], limit: "24kb" }));
  pub.use(express.urlencoded({ extended: false, limit: "24kb" }));
  pub.options("/inquiries/:key", (_req, res) => {
    publicCors(res);
    res.status(204).end();
  });
  pub.post("/inquiries/:key", (req, res) => {
    publicCors(res);
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body || "{}");
      } catch {
        return res.status(400).json({ error: "Невалидни данни." });
      }
    }
    try {
      const r = captureInquiry(req.params.key, body || {}, { ip: req.ip, origin: String(req.headers.origin || "") });
      res.status(r.duplicate ? 200 : 201).json({ ok: true });
    } catch (err) {
      const status = err instanceof CaptureError ? err.status : err.issues ? 400 : 500;
      res.status(status).json({ error: status === 500 ? "Грешка — опитайте отново." : err.issues ? "Попълнете запитването (поне няколко думи)." : err.message });
    }
  });
  pub.get("/widget/:key.js", (req, res) => {
    const t = getTenantByKeySafe(req.params.key);
    if (!t) return res.status(404).type("text/javascript").send("/* LeadPilot: формата не е активна */");
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.type("text/javascript").send(widgetJs(baseUrl(req), req.params.key, t));
  });
  pub.get("/form/:key", (req, res) => {
    const t = getTenantByKeySafe(req.params.key);
    if (!t) return res.status(404).send("Формата не е активна.");
    // this one page may be framed by the client's website
    res.removeHeader("X-Frame-Options");
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors *");
    res.type("html").send(`<!doctype html><html lang="${t.settings.languages[0]}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(t.settings.displayName || t.name)}</title><body style="margin:0;padding:12px;font-family:system-ui,sans-serif"><div id="leadpilot-form"></div><script src="/lp/v1/widget/${encodeURIComponent(req.params.key)}.js" data-lang="${t.settings.languages[0]}"></script></body></html>`);
  });
  // the customer's answer to a quote / a proposed visit: the page shows it, only a POST (a button) decides — so a mail
  // scanner that opens links cannot accept anything
  const page = (title, body) => `<!doctype html><html lang="bg"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:32px auto;padding:0 16px;color:#111">${body}</body></html>`;
  const buttons = (yes, no) => `<form method="post" style="display:flex;gap:10px;margin-top:20px"><button name="decision" value="${yes[0]}" style="padding:12px 18px;border:0;border-radius:8px;background:#0a7d3c;color:#fff;font:inherit;cursor:pointer">${yes[1]}</button><button name="decision" value="${no[0]}" style="padding:12px 18px;border:1px solid #999;border-radius:8px;background:#fff;font:inherit;cursor:pointer">${no[1]}</button></form>`;
  pub.get("/q/:token", (req, res) => {
    const x = sales.quoteByToken(req.params.token);
    if (!x) return res.status(404).type("html").send(page("Офертата не е намерена", "<p>Връзката е невалидна.</p>"));
    const open = ["sent", "simulated", "approved"].includes(x.q.status) && (!x.q.valid_until || x.q.valid_until > Date.now());
    res.type("html").send(page(`Оферта ${x.q.number}`, `<h2>${escapeHtml(settingsOfSafe(x.t).displayName || x.t.name)}</h2><pre style="white-space:pre-wrap;font:inherit">${escapeHtml(sales.quoteText(x.q, x.t))}</pre>${open ? buttons(["accept", "Приемам офертата"], ["decline", "Отказвам"]) : `<p><b>Статус: ${escapeHtml({ accepted: "приета", declined: "отказана" }[x.q.status] || "неактивна")}</b></p>`}`));
  });
  pub.post("/q/:token", (req, res) => {
    try {
      const r = sales.decideQuote(req.params.token, req.body?.decision === "accept" ? "accept" : "decline");
      res.type("html").send(page("Благодарим", `<h2>${r.status === "accepted" ? "Благодарим! Офертата е приета." : "Благодарим за отговора."}</h2><p>Фирмата ще се свърже с вас.</p>`));
    } catch (err) {
      res.status(err.status || 400).type("html").send(page("Офертата", `<p>${escapeHtml(err.message)}</p>`));
    }
  });
  pub.get("/b/:token", (req, res) => {
    const x = sales.bookingByToken(req.params.token);
    if (!x) return res.status(404).type("html").send(page("Часът не е намерен", "<p>Връзката е невалидна.</p>"));
    const S = settingsOfSafe(x.t);
    const when = new Date(x.b.starts_at).toLocaleString("bg-BG", { timeZone: S.timezone, weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
    res.type("html").send(page("Предложен час", `<h2>${escapeHtml(S.displayName || x.t.name)}</h2><p>Предложен час: <b>${escapeHtml(when)}</b>${x.b.address ? `<br>Адрес: ${escapeHtml(x.b.address)}` : ""}</p>${x.b.status === "proposed" ? buttons(["confirm", "Потвърждавам"], ["decline", "Не мога тогава"]) : `<p><b>Статус: ${escapeHtml({ confirmed: "потвърден", declined: "отказан", cancelled: "отменен" }[x.b.status] || x.b.status)}</b></p>`}`));
  });
  pub.post("/b/:token", (req, res) => {
    try {
      const r = sales.decideBooking(req.params.token, req.body?.decision === "confirm" ? "confirm" : "decline");
      res.type("html").send(page("Благодарим", `<h2>${r.status === "confirmed" ? "Часът е потвърден. Благодарим!" : "Благодарим — фирмата ще предложи друг час."}</h2>`));
    } catch (err) {
      res.status(err.status || 400).type("html").send(page("Часът", `<p>${escapeHtml(err.message)}</p>`));
    }
  });
  // Stripe Checkout returns here — it only SHOWS a page; the client is activated by the verified webhook
  pub.get("/checkout/done", (_req, res) => res.type("html").send(page("Благодарим", "<h2>Благодарим!</h2><p>Плащането се обработва. Ще получите достъп веднага щом Stripe го потвърди.</p>")));
  pub.get("/checkout/cancelled", (_req, res) => res.type("html").send(page("Плащането е отказано", "<p>Плащането не е направено. Можете да опитате отново по-късно.</p>")));
  // inbound e-mail (forwarded mailbox / an inbound e-mail service): its own parser with a larger limit
  const inbound = express.Router();
  inbound.use(express.json({ limit: "2mb" }));
  inbound.use(express.urlencoded({ extended: false, limit: "2mb" }));
  inbound.post("/:key", (req, res) => {
    try {
      res.json(receiveInbound(req.params.key, req.body || {}));
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });
  app.use("/lp/v1/inbound", inbound);
  app.use("/lp/v1", pub);

  // ── CLIENT PORTAL ──
  const portal = express.Router();
  portal.use(express.json({ limit: "200kb" }));
  const secure = (req) => req.secure || isRemoteRequest(req);
  const attempts = new Map();
  portal.post("/login", (req, res) => {
    const k = `${req.ip}`;
    const now = Date.now();
    const recent = (attempts.get(k) || []).filter((x) => now - x < 15 * 60e3);
    if (recent.length >= 20) return res.status(429).json({ error: "Твърде много опити — изчакайте 15 минути." });
    attempts.set(k, [...recent, now]);
    try {
      const r = login(req.body?.email, req.body?.password, req.ip);
      res.setHeader("Set-Cookie", sessionCookie(r.token, secure(req)));
      res.json({ user: r.user, tenant: r.tenant });
    } catch (err) {
      res.status(401).json({ error: err.message });
    }
  });
  // everything below needs a client session; the tenant is req.lp.tenant.id — taken from the session only
  portal.use((req, res, next) => {
    const s = sessionFor(portalToken(req.headers.cookie));
    if (!s) return res.status(401).json({ error: "Нужен е вход.", auth: true });
    if (req.method !== "GET" && req.headers["x-lp"] !== "1") return res.status(403).json({ error: "Липсва X-LP заглавка (CSRF защита)." });
    req.lp = s;
    next();
  });
  const ownerOnly = (req, res, next) => (req.lp.user.role === "owner" ? next() : res.status(403).json({ error: "Само собственикът на акаунта може това." }));
  const T = (req) => req.lp.tenant.id;
  portal.post("/logout", (req, res) => {
    logout(portalToken(req.headers.cookie));
    res.setHeader("Set-Cookie", clearSessionCookie(secure(req)));
    res.json({ ok: true });
  });
  portal.get("/me", (req, res) => res.json({ user: req.lp.user, tenant: { id: req.lp.tenant.id, name: req.lp.tenant.name, settings: { ...settingsOf(req.lp.tenant), inboundKey: undefined } }, categories: CATEGORIES, stages: STAGES, mail: mailStatus().configured }));
  portal.post("/password", (req, res) => {
    changePassword(req.lp.user.id, T(req), req.body?.oldPassword, req.body?.newPassword);
    res.setHeader("Set-Cookie", clearSessionCookie(secure(req)));
    res.json({ ok: true, relogin: true });
  });
  portal.get("/inquiries", (req, res) => res.json({ list: listInquiries(T(req), { status: req.query.status || null, stage: req.query.stage || null }), followUps: followUpsDue(T(req)).map((q) => q.id) }));
  portal.get("/inquiries/:id", (req, res) => {
    const q = getInquiry(T(req), req.params.id);
    if (!q) return res.status(404).json({ error: "Няма такова запитване." });
    res.json({ ...q, messages: db.prepare("SELECT id, kind, to_addr, subject, status, error, approved_by, sent_at, created_at FROM comm_messages WHERE tenant_id = ? AND related LIKE ?").all(T(req), `%"inquiryId":"${q.id}"%`) });
  });
  portal.post("/inquiries/:id/send", async (req, res) => {
    const r = await approveAndSend(T(req), req.params.id, { userId: req.lp.user.id, by: `${req.lp.user.name} <${req.lp.user.email}>`, subject: req.body?.subject, body: req.body?.body });
    res.json(r);
  });
  portal.post("/inquiries/:id/redraft", (req, res) => {
    const q = getInquiry(T(req), req.params.id);
    if (!q) return res.status(404).json({ error: "Няма такова запитване." });
    db.prepare("UPDATE lp_inquiries SET status = 'new', updated_at = ? WHERE id = ? AND tenant_id = ?").run(Date.now(), q.id, T(req));
    enqueue("lp.process", { id: q.id, tenantId: T(req) }, { idemKey: `lp:${q.id}:${Date.now()}`, maxAttempts: 6, source: "нова чернова" });
    res.json({ ok: true });
  });
  portal.patch("/inquiries/:id", (req, res) => res.json(updateInquiry(T(req), req.params.id, req.body || {}, req.lp.user.id)));
  portal.get("/kb", (req, res) => res.json(kbFor(T(req))));
  portal.post("/kb", (req, res) => {
    const title = String(req.body?.title || "").trim().slice(0, 160), content = String(req.body?.content || "").trim().slice(0, 8000);
    if (title.length < 2 || content.length < 2) return res.status(400).json({ error: "Заглавие и съдържание." });
    const id = uid(10);
    db.prepare("INSERT INTO lp_kb (id, tenant_id, title, content, updated_at) VALUES (?,?,?,?,?)").run(id, T(req), title, content, Date.now());
    lpAudit(T(req), req.lp.user.id, "kb.add", title);
    res.json({ id });
  });
  portal.put("/kb/:id", (req, res) => {
    const r = db.prepare("UPDATE lp_kb SET title = ?, content = ?, updated_at = ? WHERE id = ? AND tenant_id = ?").run(String(req.body?.title || "").slice(0, 160), String(req.body?.content || "").slice(0, 8000), Date.now(), req.params.id, T(req));
    if (!r.changes) return res.status(404).json({ error: "Няма такъв запис." });
    res.json({ ok: true });
  });
  portal.delete("/kb/:id", (req, res) => {
    const r = db.prepare("DELETE FROM lp_kb WHERE id = ? AND tenant_id = ?").run(req.params.id, T(req));
    if (!r.changes) return res.status(404).json({ error: "Няма такъв запис." });
    lpAudit(T(req), req.lp.user.id, "kb.delete", req.params.id);
    res.json({ ok: true });
  });
  portal.get("/analytics", (req, res) => res.json(analytics(T(req), Math.min(365, Number(req.query.days) || 30))));
  portal.get("/messages", (req, res) => res.json(listMessages(T(req), 100)));
  portal.post("/messages/:id/retry", async (req, res) => {
    const m = db.prepare("SELECT id FROM comm_messages WHERE id = ? AND tenant_id = ?").get(req.params.id, T(req));
    if (!m) return res.status(404).json({ error: "Няма такова съобщение." });
    res.json(await retryMessage(m.id, req.lp.user.email));
  });
  portal.get("/optout", (req, res) => res.json(listOptOuts(T(req))));
  portal.post("/optout", (req, res) => {
    optOut(T(req), String(req.body?.address || ""), `служител ${req.lp.user.email}`);
    res.json({ ok: true });
  });
  portal.get("/form", (req, res) => {
    const base = baseUrl(req), key = req.lp.tenant.form_key;
    res.json({ script: `<div id="leadpilot-form"></div>\n<script src="${base}/lp/v1/widget/${key}.js" data-lang="${req.lp.tenant.settings.languages[0]}" async></script>`, iframe: `<iframe src="${base}/lp/v1/form/${key}" style="width:100%;max-width:560px;height:520px;border:0" title="Запитване"></iframe>`, api: `${base}/lp/v1/inquiries/${key}`, publicReachable: config.remote.enabled, note: config.remote.enabled ? null : "NEXORA работи само на този компютър — за истински сайт трябва публичен адрес (VPS или тунел, вж. docs/DEPLOY)." });
  });
  portal.get("/account", async (req, res) => {
    const { onboarding, tenantSubscription } = await import("../saas/manager.js");
    const { tenantLimits, inquiriesThisMonth } = await import("../saas/limits.js");
    const sub = tenantSubscription(T(req));
    res.json({ onboarding: onboarding(T(req)), limits: tenantLimits(T(req)), usage: { inquiriesThisMonth: inquiriesThisMonth(T(req)), users: listUsers(T(req)).length }, subscription: sub ? { status: sub.status, priceEur: sub.priceEur, interval: sub.interval, periodEnd: sub.current_period_end, trialEnd: sub.trial_end, stripe: sub.provider === "stripe" && Boolean(sub.provider_customer) } : null, tickets: db.prepare("SELECT id, kind, title, status, created_at FROM saas_tickets WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 50").all(T(req)) });
  });
  portal.post("/tickets", async (req, res) => {
    const { createTicket, listProducts } = await import("../saas/manager.js");
    const p = listProducts().find((x) => /leadpilot/i.test(x.name)) || listProducts()[0];
    if (!p) return res.status(400).json({ error: "Няма продукт." });
    const kind = req.body?.kind === "feature" ? "feature" : "ticket";
    res.json(createTicket({ productId: p.id, tenantId: T(req), kind, title: req.body?.title, body: req.body?.body || "", priority: "normal" }));
  });
  portal.get("/settings", ownerOnly, (req, res) => res.json({ settings: { ...settingsOf(req.lp.tenant), inboundKey: undefined }, users: listUsers(T(req)), audit: tenantAudit(T(req), 60) }));
  portal.put("/settings", ownerOnly, (req, res) => {
    // the inbound address and the form check are set by NEXORA, not typed in
    const s = Settings.partial().omit({ inboundKey: true, formVerifiedAt: true }).parse(req.body || {});
    res.json(updateTenant(T(req), { settings: s }, `клиент ${req.lp.user.email}`).settings);
  });
  portal.post("/users", ownerOnly, (req, res) => res.json(addUser(T(req), { email: req.body?.email, name: req.body?.name, role: req.body?.role === "owner" ? "owner" : "staff" }, `клиент ${req.lp.user.email}`)));
  portal.post("/users/:id/reset", ownerOnly, (req, res) => res.json(resetUserPassword(T(req), req.params.id, `клиент ${req.lp.user.email}`)));
  // data rights: the client's owner can download all their data and erase one end customer's data
  portal.get("/export", ownerOnly, (req, res) => {
    res.setHeader("content-disposition", `attachment; filename="leadpilot-export-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json(exportTenant(T(req), { by: `клиент ${req.lp.user.email}`, userId: req.lp.user.id }));
  });
  portal.post("/erase", ownerOnly, (req, res) => res.json(eraseContact(T(req), req.body?.email, { by: `клиент ${req.lp.user.email}`, userId: req.lp.user.id })));
  // ── sales: catalog, quotes, bookings, thread, assignment, onboarding ──
  const who = (req) => `${req.lp.user.name} <${req.lp.user.email}>`;
  const U = (req) => ({ userId: req.lp.user.id, by: who(req) });
  portal.get("/team", (req, res) => res.json(listUsers(T(req)).filter((u) => !u.disabled).map((u) => ({ id: u.id, name: u.name, role: u.role }))));
  portal.get("/catalog", (req, res) => res.json(sales.listCatalog(T(req), { all: true })));
  portal.post("/catalog", ownerOnly, (req, res) => res.json(sales.saveCatalogItem(T(req), req.body || {}, null, req.lp.user.id)));
  portal.put("/catalog/:id", ownerOnly, (req, res) => res.json(sales.saveCatalogItem(T(req), req.body || {}, req.params.id, req.lp.user.id)));
  portal.delete("/catalog/:id", ownerOnly, (req, res) => (sales.deleteCatalogItem(T(req), req.params.id, req.lp.user.id), res.json({ ok: true })));
  portal.get("/inquiries/:id/thread", (req, res) => res.json(sales.threadFor(T(req), req.params.id)));
  portal.post("/inquiries/:id/notes", (req, res) => (sales.addNote(T(req), req.params.id, req.body?.text, U(req)), res.json({ ok: true })));
  portal.post("/inquiries/:id/assign", (req, res) => (sales.assignInquiry(T(req), req.params.id, req.body?.userId || null, U(req)), res.json({ ok: true })));
  portal.get("/inquiries/:id/quotes", (req, res) => res.json(sales.listQuotes(T(req), req.params.id)));
  portal.post("/inquiries/:id/quotes/draft", async (req, res) => res.json(await sales.draftQuote(T(req), req.params.id, U(req))));
  portal.post("/quotes", (req, res) => res.json(sales.saveQuote(T(req), req.body || {}, null, U(req))));
  portal.put("/quotes/:id", (req, res) => res.json(sales.saveQuote(T(req), req.body || {}, req.params.id, U(req))));
  portal.post("/quotes/:id/send", async (req, res) => res.json(await sales.sendQuote(T(req), req.params.id, U(req))));
  portal.get("/slots", (req, res) => res.json(sales.freeSlots(T(req), { days: Math.min(31, Number(req.query.days) || 7), durationMin: Number(req.query.duration) || null })));
  portal.get("/bookings", (req, res) => res.json(sales.listBookings(T(req))));
  portal.post("/inquiries/:id/booking", async (req, res) => res.json(await sales.proposeBooking(T(req), req.params.id, req.body || {}, U(req))));
  portal.post("/bookings/:id/cancel", (req, res) => (sales.cancelBooking(T(req), req.params.id, U(req)), res.json({ ok: true })));
  portal.get("/inbound", ownerOnly, (req, res) => res.json({ url: sales.inboundUrl(T(req)), formats: "Postmark (JSON), общ JSON {from, subject, text, messageId}, x-www-form-urlencoded" }));
  portal.post("/form/verify", ownerOnly, async (req, res) => res.json(await sales.verifyForm(T(req), req.body?.url, U(req))));
  portal.get("/billing-portal", ownerOnly, async (req, res) => {
    const { tenantSubscription } = await import("../saas/manager.js");
    const { billingPortal } = await import("../saas/stripe-api.js");
    const s = tenantSubscription(T(req));
    if (!s) return res.status(404).json({ error: "Няма активен абонамент." });
    res.json(await billingPortal(s.id, "/portal/"));
  });
  portal.delete("/users/:id", ownerOnly, (req, res) => {
    removeUser(T(req), req.params.id, req.lp.user.id);
    res.json({ ok: true });
  });
  portal.use((err, _req, res, _next) => res.status(err.issues ? 400 : err.status || 400).json({ error: err.issues ? err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : err.message }));
  app.use("/portal/api", portal);

  // ── OWNER (your NEXORA login) ──
  api.get("/leadpilot", (_req, res) =>
    res.json({
      tenants: listTenants().map((t) => ({ id: t.id, name: t.name, status: t.status, created_at: t.created_at, settings: t.settings, formKey: t.form_key, users: listUsers(t.id).length, stats: analytics(t.id, 30) })),
      mail: mailStatus(),
      publicUrl: config.remote.enabled ? config.remote.publicUrl : null,
      categories: CATEGORIES,
    }),
  );
  api.post("/leadpilot/tenants", (req, res) => res.json(createTenant({ name: req.body?.name, ownerEmail: req.body?.ownerEmail, ownerName: req.body?.ownerName }, "ти")));
  api.patch("/leadpilot/tenants/:id", (req, res) => res.json(updateTenant(req.params.id, { name: req.body?.name, status: req.body?.status, settings: req.body?.settings }, "ти")));
  api.post("/leadpilot/tenants/:id/rotate", (req, res) => res.json({ formKey: rotateFormKey(req.params.id).form_key }));
  api.get("/leadpilot/tenants/:id/export", (req, res) => {
    res.setHeader("content-disposition", `attachment; filename="leadpilot-${req.params.id}-${new Date().toISOString().slice(0, 10)}.json"`);
    res.json(exportTenant(req.params.id, { by: "ти (NEXORA)" }));
  });
  api.post("/leadpilot/tenants/:id/erase", (req, res) => res.json(eraseContact(req.params.id, req.body?.email, { by: "ти (NEXORA)" })));
  // irreversible: only with the exact name typed
  api.post("/leadpilot/tenants/:id/delete", (req, res) => res.json(deleteTenant(req.params.id, { confirmName: req.body?.confirmName, by: "ти" })));
  api.get("/leadpilot/tenants/:id/users", (req, res) => res.json(listUsers(req.params.id)));
  api.post("/leadpilot/tenants/:id/users", (req, res) => res.json(addUser(req.params.id, { email: req.body?.email, name: req.body?.name, role: req.body?.role === "owner" ? "owner" : "staff" }, "ти")));
  api.post("/leadpilot/tenants/:id/users/:uid/reset", (req, res) => res.json(resetUserPassword(req.params.id, req.params.uid, "ти")));
  // a test e-mail to an address YOU type (your own) — shows whether the transport works
  api.post("/leadpilot/mail/test", async (req, res) => {
    const m = createMessage({ kind: "test", to: String(req.body?.to || ""), subject: "NEXORA · тестов имейл", body: "Ако четеш това, изпращането на имейли от NEXORA работи.", idemKey: `test:${Date.now()}`, approvedBy: "ти (тест)", fromName: "NEXORA" });
    res.json(await sendMessage(m.id));
  });
  let t;
  const ping = () => {
    clearTimeout(t);
    t = setTimeout(() => broadcast({ type: "commerce.changed", what: "leadpilot" }), 400);
  };
  for (const ev of ["leadpilot.changed", "leadpilot.inquiry", "comms.changed"]) bus.on(ev, ping);
}
function getTenantByKeySafe(key) {
  const t = db.prepare("SELECT * FROM lp_tenants WHERE form_key = ? AND status = 'active'").get(String(key || ""));
  return t ? { ...t, settings: JSON.parse(t.settings) } : null;
}
const settingsOfSafe = (t) => {
  try {
    return settingsOf(t);
  } catch {
    return { displayName: t?.name || "", timezone: "Europe/Sofia" };
  }
};
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
