// Business Hub — every business NEXORA runs for you (Trading, Commerce, LeadPilot, a new idea…) as its own workspace:
// profile (model, market, objectives), status, linked modules, agents, budgets per category, money (actual / forecast /
// simulated, never mixed), risks, roadmap, memory scope "business:<id>" and an activity history.
// Money is in integer cents; budgets are YOUR limits — no AI, agent or mission can raise them.
import { z } from "zod";
import { db, uid, kvGet, kvSet, tx } from "../core/db.js";
import { bus } from "../bus.js";
import { audit } from "../audit.js";

export const TYPES = { trading: "Трейдинг", commerce: "Електронна търговия", leadpilot: "LeadPilot (SaaS)", automation: "AI автоматизации", saas: "SaaS продукт", research: "Проучване", other: "Друго" };
export const STATUSES = { idea: "Идея", validating: "Валидиране", building: "Изграждане", active: "Активен", paused: "Пауза", archived: "Архив" };
// budget categories shared by businesses and missions (EUR unless noted)
export const CATEGORIES = {
  ai: { label: "AI заявки", field: "aiEur" },
  research: { label: "Интернет проучвания", field: "researchEur" },
  ads: { label: "Реклама", field: "adsEur" },
  suppliers: { label: "Доставчици", field: "suppliersEur" },
  infrastructure: { label: "Инфраструктура", field: "infrastructureEur" },
  software: { label: "Софтуерни абонаменти", field: "softwareEur" },
  development: { label: "Разработка", field: "developmentEur" },
  other: { label: "Други разходи", field: "otherEur" },
};
const money = z.number().min(0).max(1_000_000);
export const Profile = z.object({
  objective: z.string().max(1000).default(""),
  model: z.string().max(600).default(""), // how it makes money
  market: z.string().max(300).default(""),
  description: z.string().max(2000).default(""),
  website: z.string().url().max(300).or(z.literal("")).default(""), // the business's own site (public address only — never a login)
  platform: z.string().max(60).default(""), // e.g. OpenCart, Shopify, WordPress
  modules: z.array(z.enum(["trading", "commerce", "marketing", "research", "leads"])).max(5).default([]),
  agents: z.array(z.string().max(20)).max(20).default([]),
  permissions: z.array(z.string().max(60)).max(40).default([]), // capability ids this business's missions may use ([] = all enabled)
  budgets: z.partialRecord(z.enum(Object.keys(CATEGORIES)), z.object({ monthly: money })).default({}),
  kpis: z.array(z.object({ name: z.string().max(80), target: z.string().max(80) })).max(10).default([]),
  risks: z.array(z.object({ text: z.string().max(300), level: z.enum(["low", "medium", "high"]) })).max(20).default([]),
  roadmap: z.array(z.object({ title: z.string().max(160), status: z.enum(["planned", "doing", "done"]).default("planned"), due: z.string().max(20).default("") })).max(30).default([]),
  integrations: z.array(z.string().max(80)).max(20).default([]),
  // fixed monthly money you set up once (hosting, rent, a retainer); posted = the last month already written down
  recurring: z.array(z.object({ id: z.string().max(20), label: z.string().trim().min(2).max(120), direction: z.enum(["revenue", "expense"]), category: z.enum(Object.keys(CATEGORIES)).default("other"), amountEur: z.number().positive().max(1_000_000), day: z.number().int().min(1).max(28), posted: z.string().regex(/^\d{4}-\d{2}$/) })).max(40).default([]),
});
const parse = (r) => r && { id: r.id, name: r.name, type: r.type, status: r.status, ...JSON.parse(r.profile), validation: r.validation ? JSON.parse(r.validation) : null, events: JSON.parse(r.events), created_at: r.created_at, updated_at: r.updated_at };
export const getBusiness = (id) => parse(db.prepare("SELECT * FROM businesses WHERE id = ?").get(id));
export const listBusinesses = ({ includeArchived = false } = {}) => db.prepare(`SELECT * FROM businesses ${includeArchived ? "" : "WHERE status != 'archived'"} ORDER BY created_at`).all().map(parse);

function event(b, text, level = "info") {
  b.events.push({ at: Date.now(), text: String(text).slice(0, 300), level });
  if (b.events.length > 150) b.events.splice(0, b.events.length - 150);
}
export function saveBusiness(b) {
  const { id, name, type, status, validation, events, created_at, updated_at, ...profile } = b;
  db.prepare("UPDATE businesses SET name = ?, type = ?, status = ?, profile = ?, validation = ?, events = ?, updated_at = ? WHERE id = ?").run(name, type, status, JSON.stringify(Profile.parse(profile)), validation ? JSON.stringify(validation) : null, JSON.stringify(events), Date.now(), id);
  bus.emit("business.changed", id);
  return getBusiness(id);
}

export function createBusiness({ name, type = "other", status = "idea", ...profile }, by = "ти") {
  if (String(name || "").trim().length < 2) throw new Error("Дай име на бизнеса.");
  if (!TYPES[type]) throw new Error("Непознат тип бизнес.");
  if (!STATUSES[status]) throw new Error("Непознат статус.");
  const p = Profile.parse(profile);
  const id = uid(10);
  db.prepare("INSERT INTO businesses (id, name, type, status, profile, events, created_at, updated_at) VALUES (?,?,?,?,?, '[]', ?, ?)").run(id, String(name).trim().slice(0, 80), type, status, JSON.stringify(p), Date.now(), Date.now());
  const b = getBusiness(id);
  event(b, `създаден от ${by}`);
  audit("info", "business", `Нов бизнес „${b.name}“ (${TYPES[type]}) от ${by}`);
  return saveBusiness(b);
}

/** Edit a business. Budgets can only be changed here — by you (the API is owner-only; no AI tool calls this). */
export function updateBusiness(id, patch, by = "ти") {
  const b = getBusiness(id);
  if (!b) throw new Error("Няма такъв бизнес.");
  const before = JSON.stringify(b.budgets);
  for (const k of ["name", "type", "status"]) if (patch[k] !== undefined) b[k] = patch[k];
  if (!TYPES[b.type] || !STATUSES[b.status]) throw new Error("Непознат тип или статус.");
  for (const k of Object.keys(Profile.shape)) if (k !== "recurring" && patch[k] !== undefined) b[k] = patch[k];
  if (patch.recurring !== undefined) {
    // what is already posted is decided here: a new line starts with its next date, an edited one keeps its history
    const known = new Map(b.recurring.map((r) => [r.id, r.posted]));
    const today = new Date();
    b.recurring = patch.recurring.map((r) => ({ ...r, id: known.has(r.id) ? r.id : uid(8), posted: known.get(r.id) || (today.getDate() >= r.day ? monthOf(today) : shiftMonth(monthOf(today), -1)) }));
  }
  Profile.parse(b);
  if (JSON.stringify(b.budgets) !== before) {
    event(b, `бюджетите са сменени от ${by}: ${Object.entries(b.budgets).map(([c, v]) => `${CATEGORIES[c].label} ${v.monthly} €/мес.`).join(", ") || "няма"}`, "warn");
    audit("warn", "business", `„${b.name}“: бюджети сменени от ${by}`);
  }
  if (patch.status && patch.status !== getBusiness(id).status) event(b, `статус: ${STATUSES[patch.status]} (${by})`);
  return saveBusiness(b);
}
export function businessEvent(id, text, level) {
  const b = getBusiness(id);
  if (!b) return;
  event(b, text, level);
  saveBusiness(b);
}

// ── money (actual / forecast / simulated, integer cents) ─────
const cents = (eur) => Math.round(Number(eur) * 100);
export function recordMoney(businessId, { direction, category = "other", amountEur, nature = "actual", missionId = null, note = "", source = "ти", day = null }) {
  if (!getBusiness(businessId)) throw new Error("Няма такъв бизнес.");
  if (!["revenue", "expense"].includes(direction)) throw new Error("Посока: приход или разход.");
  if (!["actual", "forecast", "simulated"].includes(nature)) throw new Error("Вид: реално, прогноза или симулация.");
  if (direction === "expense" && !CATEGORIES[category]) throw new Error("Непозната разходна категория.");
  const c = cents(amountEur);
  if (!(c > 0) || c > 1e11) throw new Error("Невалидна сума.");
  const id = uid(10);
  db.prepare("INSERT INTO biz_money (id, business_id, direction, category, amount_cents, nature, mission_id, note, source, day, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(id, businessId, direction, direction === "revenue" ? "revenue" : category, c, nature, missionId, String(note).slice(0, 300), String(source).slice(0, 60), day || new Date().toLocaleDateString("sv-SE"), Date.now());
  bus.emit("business.changed", businessId);
  return id;
}
export const deleteMoney = (id) => db.prepare("DELETE FROM biz_money WHERE id = ?").run(id);

/** Month figures with the inputs shown — actual, forecast and simulated never added together. */
export function businessFinance(id, month = new Date().toLocaleDateString("sv-SE").slice(0, 7)) {
  const rows = db.prepare("SELECT * FROM biz_money WHERE business_id = ? AND substr(day,1,7) = ? ORDER BY day DESC, created_at DESC").all(id, month);
  const sum = (nature, dir, cat = null) => rows.filter((r) => r.nature === nature && r.direction === dir && (!cat || r.category === cat)).reduce((a, r) => a + r.amount_cents, 0) / 100;
  const out = { month, currency: "EUR" };
  for (const n of ["actual", "forecast", "simulated"]) {
    const rev = sum(n, "revenue"), exp = sum(n, "expense");
    out[n] = { revenue: rev, expenses: exp, net: +(rev - exp).toFixed(2), byCategory: Object.fromEntries(Object.keys(CATEGORIES).map((c) => [c, sum(n, "expense", c)]).filter(([, v]) => v)) };
  }
  out.entries = rows.slice(0, 100).map((r) => ({ ...r, amount: r.amount_cents / 100 }));
  out.note = "Реалните, прогнозните и симулираните суми се показват отделно и не се събират. Данъци не се приемат, докато не ги настроиш.";
  return out;
}
const monthOf = (d) => new Date(d).toLocaleDateString("sv-SE").slice(0, 7);
const shiftMonth = (ym, n) => {
  const [y, m] = ym.split("-").map(Number);
  return monthOf(new Date(y, m - 1 + n, 1));
};

/** Write down the recurring lines that are due, including months when the computer was off. Each month once, even after you delete the entry. */
export function postRecurring(now = Date.now()) {
  const month = monthOf(now), day = new Date(now).getDate();
  let posted = 0;
  for (const b of listBusinesses().filter((x) => x.recurring?.length)) {
    tx(() => {
      let changed = false;
      for (const r of b.recurring) {
        for (let m = shiftMonth(r.posted, 1); m < month || (m === month && day >= r.day); m = shiftMonth(m, 1)) {
          recordMoney(b.id, { direction: r.direction, category: r.category, amountEur: r.amountEur, nature: "actual", note: r.label, source: "повтарящ се запис", day: `${m}-${String(r.day).padStart(2, "0")}` });
          r.posted = m;
          changed = true;
          posted++;
        }
      }
      if (changed) saveBusiness(b);
    });
  }
  return { posted };
}

/** Real money month by month (never forecasts), with what the last complete months say. */
export function businessTrend(id, months = 12, now = Date.now()) {
  const cur = monthOf(now);
  const first = shiftMonth(cur, 1 - months);
  const rows = new Map(db.prepare("SELECT substr(day,1,7) m, SUM(CASE WHEN direction = 'revenue' THEN amount_cents ELSE 0 END) r, SUM(CASE WHEN direction = 'expense' THEN amount_cents ELSE 0 END) e FROM biz_money WHERE business_id = ? AND nature = 'actual' AND substr(day,1,7) BETWEEN ? AND ? GROUP BY m").all(id, first, cur).map((x) => [x.m, x]));
  const list = Array.from({ length: months }, (_, i) => shiftMonth(first, i)).map((m) => {
    const x = rows.get(m) || { r: 0, e: 0 };
    return { month: m, revenue: x.r / 100, expenses: x.e / 100, net: (x.r - x.e) / 100, partial: m === cur };
  });
  // leading months without a single entry are "before you started", not zero results
  while (list.length > 1 && !rows.has(list[0].month)) list.shift();
  const full = list.filter((x) => !x.partial && rows.size).slice(-3);
  let lossMonths = 0;
  for (const x of [...list].reverse().filter((y) => !y.partial)) {
    if (x.net >= 0) break;
    lossMonths++;
  }
  const fixed = (getBusiness(id)?.recurring || []).reduce((a, r) => a + (r.direction === "expense" ? r.amountEur : 0), 0);
  return { months: list, avgNet3: full.length === 3 ? +(full.reduce((a, x) => a + x.net, 0) / 3).toFixed(2) : null, lossMonths, fixedCostsEur: +fixed.toFixed(2) };
}

/** Budgets against real spending this month, and businesses that keep losing money. */
export function businessSignals() {
  const out = [];
  for (const b of listBusinesses()) {
    for (const [c, v] of Object.entries(b.budgets)) {
      const spent = spentThisMonth(b.id, c);
      if (!v.monthly || spent < v.monthly * 0.8) continue;
      out.push({ businessId: b.id, level: spent > v.monthly ? "alert" : "warn", text: `${b.name}: ${CATEGORIES[c].label} — похарчени ${spent.toFixed(2)} от ${v.monthly.toFixed(2)} € за месеца` });
    }
    const t = businessTrend(b.id, 6);
    if (t.lossMonths >= 3) out.push({ businessId: b.id, level: "warn", text: `${b.name}: ${t.lossMonths} поредни месеца на загуба${t.avgNet3 != null ? ` (средно ${t.avgNet3.toFixed(2)} €)` : ""}` });
  }
  return out;
}
export const spentThisMonth = (id, category) =>
  db.prepare("SELECT COALESCE(SUM(amount_cents),0) s FROM biz_money WHERE business_id = ? AND direction = 'expense' AND nature = 'actual' AND category = ? AND substr(day,1,7) = ?").get(id, category, new Date().toLocaleDateString("sv-SE").slice(0, 7)).s / 100;

// ── seed: your existing lines of business, created once ──────
export function seedBusinesses() {
  if (kvGet("business.seeded", false)) return;
  tx(() => {
    if (!db.prepare("SELECT COUNT(*) n FROM businesses").get().n) {
      createBusiness({ name: "NEXORA Trading", type: "trading", status: "active", objective: "Автономно изследване и тестване на търговски стратегии — само на демо, под пълния риск контрол.", model: "Собствен капитал / prop firm (FTMO) след доказани демо резултати.", market: "Форекс, злато, индекси, крипто", modules: ["trading", "research"], risks: [{ text: "Бектестовете не гарантират бъдещи резултати", level: "high" }] }, "NEXORA (начално създаване)");
      createBusiness({ name: "NEXORA Commerce", type: "commerce", status: "validating", objective: "Дропшипинг магазин: намиране, тестване и продажба на печеливши продукти.", model: "Марж между продажна цена и цена при доставчика минус реклама.", market: "ЕС", modules: ["commerce", "marketing", "research"] }, "NEXORA (начално създаване)");
      createBusiness({ name: "NEXORA LeadPilot", type: "leadpilot", status: "idea", objective: "SaaS за малки фирми: улавяне, класифициране и отговаряне на запитвания от клиенти.", model: "Месечен абонамент на фирма.", market: "България — малки и средни фирми в услугите", modules: ["leads", "research"] }, "NEXORA (начално създаване)");
    }
    kvSet("business.seeded", true);
  });
}
export const businessByType = (type) => listBusinesses().find((b) => b.type === type) || null;
