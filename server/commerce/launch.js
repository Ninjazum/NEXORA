// Autonomous Product Launch Engine.
// One launch = one product taken from idea to a measured ad test, as a persistent state machine:
//   market → supplier → economics → content → draft → creatives → live → campaign → activate → monitor → decide
// Every stage is resumable (state in SQLite, advanced by a queued job), idempotent (each external step goes through an
// Autopilot action with a stable idempotency key) and auditable (every step is an event). It only ORCHESTRATES the
// existing modules: Product Pipeline, Pricing, Shopify (DRAFT only), Creatives, Meta Ads, Autopilot approvals and budgets.
// Hard rules it never bypasses: Shopify products are created as drafts and going live is YOUR click in Shopify; spending
// starts only after your approval ("ads.activate"); budget increases always need approval; stopping spend is protective.
import { z } from "zod";
import { db, uid, kvGet, kvSet, execLog } from "../core/db.js";
import { bus, log } from "../bus.js";
import { requestAction, getApproval, effectiveMode, getPolicy, budgetLeft } from "../core/policy.js";
import { fxGuard } from "../core/money.js";
import { listProducts, patchProduct, patchProductMeta, upsertProduct, ProductInput } from "./products.js";
import { validateSupplier, getPipelineSettings } from "./pipeline.js";
import { profitAt } from "./pricing.js";
import { productEvidence } from "./intel.js";
import { productEconomics } from "./insights.js";
import { listReturns } from "./returns.js";
import { listStores, getStoreProducts } from "./shopify.js";
import { listCreatives, saveCreative } from "../ads/creatives.js";
import { adsDb, getEntity } from "../ads/store.js";
import { connected as adsConnected } from "../ads/ops.js";

export const STAGES = ["market", "supplier", "economics", "content", "draft", "creatives", "live", "campaign", "activate", "monitor", "decide"];
export const STAGE_LABEL = {
  market: "Пазарна проверка", supplier: "Доставчик", economics: "Икономика", content: "Продуктова страница", draft: "Shopify чернова",
  creatives: "Рекламни варианти", live: "Пускане в Shopify", campaign: "Кампания (на пауза)", activate: "Старт на рекламата", monitor: "Тест", decide: "Решение",
};

const Settings = z.object({
  minConfidence: z.number().int().min(0).max(100), // product evidence confidence needed (Product Intelligence)
  minMarginPct: z.number().min(0).max(90), // net margin after the planned ad cost
  testDailyBudget: z.number().positive().max(500), // € per day for the ad test
  testDays: z.number().int().min(2).max(60),
  maxTestSpend: z.number().positive().max(10000), // € — the test stops here without profit
  earlyStopCpaX: z.number().min(1).max(10), // stop early: spend ≥ this × break-even CPA with no order
  scaleFactor: z.number().min(1.1).max(3), // proposed budget increase for a winner (always with approval)
  country: z.string().regex(/^[A-Z]{2}$/),
  storeId: z.string().nullable(),
});
const DEFAULTS = { minConfidence: 40, minMarginPct: 15, testDailyBudget: 10, testDays: 7, maxTestSpend: 70, earlyStopCpaX: 2, scaleFactor: 1.5, country: "BG", storeId: null };
export const launchSettings = () => ({ ...DEFAULTS, ...kvGet("launch.settings", {}) });
export const setLaunchSettings = (patch) => kvSet("launch.settings", Settings.parse({ ...launchSettings(), ...patch }));

// ── records ──────────────────────────────────────────────────
const parse = (r) => r && { ...r, data: JSON.parse(r.data), events: JSON.parse(r.events) };
export const getLaunch = (id) => parse(db.prepare("SELECT * FROM launches WHERE id = ?").get(id));
export const listLaunches = (limit = 50) => db.prepare("SELECT * FROM launches ORDER BY created_at DESC LIMIT ?").all(limit).map(parse);
const ACTIVE = ["running", "waiting_user", "waiting_approval", "blocked"];
function save(L) {
  L.updated_at = Date.now();
  db.prepare("UPDATE launches SET status = ?, stage = ?, data = ?, events = ?, updated_at = ?, next_at = ? WHERE id = ?").run(L.status, L.stage, JSON.stringify(L.data), JSON.stringify(L.events.slice(-120)), L.updated_at, L.next_at || 0, L.id);
  bus.emit("launch.changed", { id: L.id });
}
function event(L, text, level = "info") {
  const last = L.events.at(-1);
  if (last && last.text === text && last.stage === L.stage) return; // the same wait is logged once
  L.events.push({ at: Date.now(), stage: L.stage, level, text: String(text).slice(0, 300) });
  execLog("commerce", "launch", level === "error" ? "failed" : "done", `Launch „${L.name}“ · ${STAGE_LABEL[L.stage] || L.stage}: ${text}`, L.id);
}

/** Start a launch for a product (or the best candidate when no product is given). */
export function createLaunch({ productId = null, by = "ти", limits = null } = {}) {
  const busy = new Set(db.prepare(`SELECT product_id FROM launches WHERE status IN (${ACTIVE.map(() => "?").join(",")})`).all(...ACTIVE).map((r) => r.product_id));
  let p;
  if (productId) {
    p = listProducts().find((x) => x.id === productId);
    if (!p) throw new Error("Няма такъв продукт.");
    if (busy.has(p.id)) throw new Error("За този продукт вече тече пускане.");
  } else {
    p = listProducts()
      .filter((x) => ["research", "candidate"].includes(x.status || "research") && x.supplier?.vid && !busy.has(x.id) && x.verdict !== "skip")
      .map((x) => ({ x, conf: productEvidence(x).confidence }))
      .sort((a, b) => b.x.score * (0.5 + b.conf / 200) - a.x.score * (0.5 + a.conf / 200))[0]?.x;
    if (!p) throw new Error("Няма подходящ кандидат: нужен е продукт с CJ доставчик в Pipeline (пусни Product Hunter).");
  }
  if (!["research", "candidate", "listed"].includes(p.status || "research")) throw new Error(`Продуктът е в етап „${p.status}“ — Launch Engine пуска само нови продукти.`);
  const id = uid(10);
  // a mission may only make the test SMALLER than your launch settings
  const base = launchSettings();
  const settings = { ...base };
  for (const k of ["testDailyBudget", "maxTestSpend", "testDays"]) if (limits?.[k] > 0) settings[k] = Math.min(base[k], limits[k]);
  const L = { id, product_id: p.id, name: p.name, status: "running", stage: "market", data: { by, settings, ...(limits?.missionId ? { missionId: limits.missionId } : {}) }, events: [], created_at: Date.now(), next_at: 0 };
  db.prepare("INSERT INTO launches (id, product_id, name, status, stage, data, events, created_at, updated_at, next_at) VALUES (?,?,?,?,?,?,?,?,?,0)").run(id, p.id, p.name, L.status, L.stage, "{}", "[]", L.created_at, L.created_at);
  event(L, `започнато от ${by}`);
  save(L);
  return getLaunch(id);
}

/** Cancel: stops the workflow; if a campaign is spending it is paused (protective). */
export async function cancelLaunch(id, by = "ти") {
  const L = getLaunch(id);
  if (!L) throw new Error("Няма такова пускане.");
  if (!ACTIVE.includes(L.status)) throw new Error("Пускането вече е приключило.");
  let paused = null;
  if (L.data.campaignId && getEntity("campaign", "meta", L.data.campaignId)?.status === "ACTIVE") {
    paused = await requestAction("ads.pause", { platform: "meta", level: "campaign", id: L.data.campaignId, name: L.name, reason: "пускането е спряно", protective: true }, { trigger: "user", requestedBy: by, idemKey: `launch:${L.id}:cancel-pause` }).catch((e) => ({ status: "error", reason: e.message }));
  }
  L.status = "cancelled";
  event(L, `спряно от ${by}${paused ? ` · кампания: ${paused.status}` : ""}`, "warn");
  save(L);
  return getLaunch(id);
}

// ── helpers ──────────────────────────────────────────────────
const product = (L) => listProducts().find((x) => x.id === L.product_id);
const storeOf = (L, S) => S.storeId || getPipelineSettings().storeId || listStores()[0]?.id || null;
const r2 = (x) => Math.round(x * 100) / 100;
const wait = (kind, text, retryMin = 10) => ({ wait: kind, text, retryMin });
const next = (text, data = {}) => ({ next: true, text, data });

/**
 * Ask the Autopilot for an external action once per stage. Returns { done, result } | { wait } | { fail }.
 * Re-running a stage never duplicates the action: the approval id is stored and the idempotency key is stable.
 */
async function action(L, step, actionId, payload, by = "Launch Engine") {
  const slot = (L.data.actions ||= {});
  const prev = slot[step];
  if (prev?.approvalId) {
    const a = getApproval(prev.approvalId);
    if (a?.status === "executed") return { done: true, result: a.result };
    if (a?.status === "pending" || a?.status === "approved") return wait("approval", `чака одобрение: ${a.title}`, 5);
    if (a?.status === "rejected") return { fail: `отказано от теб: ${a.title}` };
    if (a?.status === "failed") return { fail: `неуспешно: ${a.result?.error || a.title}` };
    // expired → ask again with a fresh key
    slot[step] = { tries: (prev.tries || 0) + 1 };
  }
  const key = `launch:${L.id}:${step}:${slot[step]?.tries || 0}`;
  const r = await requestAction(actionId, payload, { trigger: "auto", requestedBy: by, idemKey: key });
  if (r.status === "executed" || r.status === "duplicate") return { done: true, result: r.result };
  if (r.status === "awaiting_approval") {
    slot[step] = { ...(slot[step] || {}), approvalId: r.approvalId };
    return wait("approval", "чака твоето одобрение в Autopilot › Одобрения", 5);
  }
  if (r.status === "skipped") return wait("user", `${r.reason} — превключи Commerce/Marketing на ASSISTED или AUTONOMOUS`, 30);
  return wait("blocked", r.reason || r.status, 30);
}

// ── stages ───────────────────────────────────────────────────
// Each returns next(...) to move on, wait(...) to come back later, or { fail } to stop the launch.
const STAGE_FN = {
  async market(L, p, S, deps) {
    let ev = productEvidence(p);
    if ((ev.confidence < S.minConfidence || p.verdict === "unknown") && deps.ai?.available() && !L.data.aiEstimated) {
      // fill the unknown market inputs with an AI ESTIMATE — labelled as such, never as data
      L.data.aiEstimated = true;
      let est;
      try {
        est = await deps.ai.estimate(p);
      } catch (err) {
        return wait("user", `AI оценката не мина (${String(err.message).slice(0, 120)}) — добави търсене/конкуренция ръчно в Магазин › Проучване`, 60);
      }
      const input = Object.fromEntries(Object.keys(ProductInput.shape).filter((k) => p[k] !== undefined).map((k) => [k, p[k]]));
      upsertProduct({ ...input, demand: p.demand ?? est.demand, competition: p.competition ?? est.competition, wowFactor: p.wowFactor ?? est.wowFactor }, { id: p.id, ai: est });
      patchProductMeta(p.id, { estimated: [...new Set([...(p.estimated || []), ...["demand", "competition", "wowFactor"].filter((k) => p[k] == null)])] }, "AI оценка на пазара (Launch Engine)");
      p = listProducts().find((x) => x.id === p.id);
      ev = productEvidence(p);
    }
    if (p.verdict === "skip") return { fail: `оценката е „пропусни“ (${p.flags?.[0] || "губи пари"})` };
    if (p.verdict === "unknown" || ev.confidence < S.minConfidence) return wait("user", `малко данни (увереност ${ev.confidence}% < ${S.minConfidence}%) — добави търсене/конкуренция в Магазин › Проучване${deps.ai?.available() ? "" : " или включи AI"}`, 60);
    return next(`увереност ${ev.confidence}% · оценка ${p.score} (${p.verdict})`, { confidence: ev.confidence, score: p.score });
  },

  async supplier(L, p) {
    if (!p.supplier?.vid) return wait("user", "свържи CJ доставчик към продукта (Магазин › Доставчици)", 60);
    if (L.data.supplierCheckedAt && Date.now() - L.data.supplierCheckedAt < 6 * 3600e3 && L.data.supplierOk === false) return wait("blocked", L.data.supplierWhy, 60);
    const r = await validateSupplier(p.id);
    L.data.supplierCheckedAt = Date.now();
    L.data.supplierOk = r.ok;
    if (!r.ok) {
      L.data.supplierWhy = `доставчикът не мина: ${r.checks.filter((c) => c.ok === false).map((c) => `${c.name} (${c.detail})`).join("; ")} — нова проверка след 6 ч.`;
      return wait("blocked", L.data.supplierWhy, 360);
    }
    return next(`CJ: наличност ${r.stock ?? "?"} бр., доставка и марж в лимита`);
  },

  async economics(L, p, S) {
    const g = fxGuard();
    if (g) return wait("blocked", `валутни курсове: ${g}`, 60);
    const e = profitAt(p, p.sellPrice);
    if (e.marginPct < S.minMarginPct) return { fail: `нетен марж ${e.marginPct}% < ${S.minMarginPct}% при планиран рекламен разход ${p.adCostPerSale} €` };
    if (!(e.breakEvenCpa > 0)) return { fail: "няма място за реклама: печалбата преди реклама е ≤ 0" };
    const cap = getPolicy().budgets.ad_spend;
    if (!(cap.daily > 0) || !(cap.monthly > 0)) return wait("user", "задай дневен и месечен лимит „Реклама“ в Autopilot › Бюджети", 60);
    const daily = Math.min(S.testDailyBudget, cap.daily, getPolicy().limits.marketing.maxDailyBudgetPerCampaign);
    const maxSpend = Math.min(S.maxTestSpend, daily * S.testDays);
    return next(`цена ${p.sellPrice} € · марж ${e.marginPct}% · break-even CPA ${e.breakEvenCpa} € · тест ${daily} €/ден, до ${maxSpend} €`, { economics: { price: p.sellPrice, marginPct: e.marginPct, profitPerOrder: e.profit, breakEvenCpa: e.breakEvenCpa, plannedCpa: p.adCostPerSale }, dailyBudget: daily, maxSpend });
  },

  async content(L, p, S, deps) {
    if (p.copy) return next("продуктовата страница е готова");
    if (deps.ai?.available()) {
      let copy;
      try {
        copy = await deps.ai.copy(p);
      } catch (err) {
        return wait("user", `AI не написа страницата (${String(err.message).slice(0, 120)}) — опитай пак в Магазин › AI текстове или я добави ръчно`, 60);
      }
      patchProduct(p.id, { copy: { ...copy, createdAt: Date.now() } });
      patchProductMeta(p.id, {}, "AI написа продуктовата страница (Launch Engine)");
      return next("AI написа продуктовата страница");
    }
    return wait("user", "няма продуктова страница: генерирай я в Магазин › AI текстове (нужен е AI) или я добави ръчно", 60);
  },

  async draft(L, p, S) {
    if (p.shopify?.productId) return next(`чернова в Shopify (${p.shopify.handle || p.shopify.productId})`);
    const storeId = storeOf(L, S);
    if (!storeId) return wait("user", "свържи Shopify магазин", 60);
    const r = await action(L, "draft", "shopify.publish_draft", { productId: p.id, productName: p.name, storeId });
    if (r.done) return next("черновата е създадена (статус DRAFT)");
    return r;
  },

  async creatives(L, p, S, deps) {
    const ready = () => listCreatives(p.id).filter((c) => c.platform === "meta" && c.status === "ready");
    if (ready().length >= 2) return next(`${ready().length} одобрени от проверката варианта`, { creativeIds: ready().slice(0, 3).map((c) => c.id) });
    if (deps.ai?.available() && !L.data.creativesGenerated) {
      L.data.creativesGenerated = true;
      let g;
      try {
        g = await deps.ai.creatives(p);
      } catch (err) {
        return wait("user", `AI не създаде рекламни варианти (${String(err.message).slice(0, 120)}) — създай поне 2 в Реклама › Криейтиви`, 60);
      }
      g.variants.forEach((v, i) => saveCreative({ productId: p.id, platform: "meta", label: `${String.fromCharCode(65 + i)} · ${v.angle}`.slice(0, 60), angle: v.angle, hook: v.hook, primaryText: v.primaryText, headline: v.headline, description: v.description, cta: v.cta, videoScript: i === 0 ? g.videoScript : "", source: "AI · Launch Engine" }));
      if (ready().length >= 2) return next(`AI създаде ${g.variants.length} варианта · ${ready().length} минаха проверката за рекламна политика`, { creativeIds: ready().slice(0, 3).map((c) => c.id) });
    }
    return wait("user", `нужни са поне 2 рекламни варианта, минали проверката (има ${ready().length}) — Реклама › Криейтиви`, 60);
  },

  async live(L, p) {
    const sp = getStoreProducts(p.shopify.storeId).find((x) => x.id === p.shopify.productId);
    if (sp?.status === "ACTIVE") return next("продуктът е ACTIVE в Shopify");
    if (!L.data.liveNotified) {
      L.data.liveNotified = true;
      bus.emit("commerce.event", { kind: "product", title: `🚀 ${p.name}: готов за пускане`, text: "Прегледай черновата в Shopify и я направи ACTIVE — NEXORA никога не пуска продукт сама. После рекламата чака твоето одобрение." });
    }
    return wait("user", "прегледай черновата в Shopify и я направи ACTIVE (NEXORA не пуска продукти сама)", 10);
  },

  async campaign(L, p, S) {
    if (!adsConnected().includes("meta")) return wait("user", "свържи Meta рекламния акаунт (Реклама › Акаунти)", 60);
    const r = await action(L, "campaign", "ads.create_campaign", { productId: p.id, creativeIds: L.data.creativeIds, dailyBudget: L.data.dailyBudget, country: S.country, name: `NEXORA тест · ${p.name}`.slice(0, 80) });
    if (r.done) return next(`кампанията е създадена НА ПАУЗА (${r.result?.campaignId})`, { campaignId: r.result?.campaignId, experimentId: r.result?.experiment ?? null });
    return r;
  },

  async activate(L, p) {
    const c = getEntity("campaign", "meta", L.data.campaignId);
    if (c?.status === "ACTIVE") return start(L, p);
    const r = await action(L, "activate", "ads.activate", { platform: "meta", level: "campaign", id: L.data.campaignId, name: `NEXORA тест · ${p.name}` });
    if (r.done) return start(L, p);
    return r;
  },

  async monitor(L, p, S) {
    const since = L.data.testStartedAt;
    const eco = productEconomics(p, since, { returnsForOrder: (oid) => listReturns().filter((x) => x.orderId === oid) });
    const days = (Date.now() - since) / 86400e3;
    L.data.result = { days: r2(days), orders: eco.orders, revenue: eco.revenue, adSpend: eco.adSpend, profit: eco.profit, roas: eco.roas, returnRatePct: eco.returnRatePct, at: Date.now() };
    const be = L.data.economics.breakEvenCpa;
    // stop-loss rules: protective pause, runs without asking in ASSISTED too
    let stop = null;
    if (eco.adSpend >= L.data.maxSpend && eco.profit <= 0) stop = `харчени ${eco.adSpend} € (лимит на теста ${L.data.maxSpend} €) без печалба`;
    else if (eco.orders === 0 && eco.adSpend >= S.earlyStopCpaX * be) stop = `${eco.adSpend} € реклама без нито една поръчка (${S.earlyStopCpaX}× break-even CPA ${be} €)`;
    if (stop) {
      L.data.stopReason = stop;
      await pauseCampaign(L, stop);
      return next(`стоп: ${stop}`, { verdict: "loser" });
    }
    const status = listProducts().find((x) => x.id === p.id)?.status;
    if (status === "winner") return next(`winner: ${eco.orders} поръчки · реална печалба ${eco.profit} €`, { verdict: "winner" });
    if (days >= S.testDays) return next(`тестът приключи след ${days.toFixed(1)} дни: ${eco.orders} поръчки · печалба ${eco.profit} €`, { verdict: eco.profit > 0 && eco.orders >= 2 ? "promising" : "loser" });
    return wait("monitor", `ден ${days.toFixed(1)}/${S.testDays} · ${eco.orders} поръчки · реклама ${eco.adSpend} € · печалба ${eco.profit} €`, 60);
  },

  async decide(L, p, S) {
    const v = L.data.verdict;
    if (v === "winner" || v === "promising") {
      const c = getEntity("campaign", "meta", L.data.campaignId);
      const holder = c?.dailyBudget ? { level: "campaign", id: c.id, from: c.dailyBudget } : (() => {
        const g = adsDb.get().adsets.find((x) => x.platform === "meta" && x.campaignId === L.data.campaignId);
        return g ? { level: "adset", id: g.id, from: g.dailyBudget } : null;
      })();
      if (holder?.from > 0) {
        const to = r2(holder.from * S.scaleFactor);
        const r = await action(L, "scale", "ads.set_budget", { platform: "meta", level: holder.level, id: holder.id, from: holder.from, to, name: `NEXORA тест · ${p.name}`, reason: `${v === "winner" ? "winner" : "обещаващ"}: ${L.data.result?.orders} поръчки, печалба ${L.data.result?.profit} €` });
        if (r.wait) return r;
        return { finish: v === "winner" ? "winner" : "promising", text: r.done ? `бюджетът е увеличен ${holder.from} → ${to} €/ден` : `предложението за увеличение не мина: ${r.fail}` };
      }
      return { finish: v, text: "резултатът е добър — увеличението на бюджета е твое решение" };
    }
    await pauseCampaign(L, L.data.stopReason || "тестът не донесе печалба");
    patchProductMeta(p.id, { suggestion: "drop" }, `Launch Engine: тестът не мина (${L.data.stopReason || "без печалба"})`);
    return { finish: "loser", text: "кампанията е на пауза · продуктът е предложен за спиране" };
  },
};

function start(L, p) {
  if (!["testing", "winner"].includes(p.status)) patchProductMeta(p.id, { status: "testing", testingSince: Date.now() }, "рекламният тест започна (Launch Engine)");
  return next(`рекламата върви · ${L.data.dailyBudget} €/ден, до ${L.data.maxSpend} €`, { testStartedAt: listProducts().find((x) => x.id === p.id)?.testingSince || Date.now() });
}

async function pauseCampaign(L, reason) {
  const c = getEntity("campaign", "meta", L.data.campaignId);
  if (c?.status !== "ACTIVE") return null;
  return requestAction("ads.pause", { platform: "meta", level: "campaign", id: L.data.campaignId, name: L.name, reason, protective: true }, { trigger: "auto", requestedBy: "Launch Engine", idemKey: `launch:${L.id}:pause` }).catch((e) => ({ status: "error", reason: e.message }));
}

// ── the engine ───────────────────────────────────────────────
let running = false;
/** Advance every active launch as far as it can go right now. deps.ai: { available(), estimate, copy, creatives }. */
export async function advanceLaunches({ deps = {}, only = null, force = false } = {}) {
  if (running) return { skipped: "вече тече" };
  running = true;
  const out = [];
  try {
    const rows = db.prepare(`SELECT id FROM launches WHERE status IN (${ACTIVE.map(() => "?").join(",")}) ${force ? "" : "AND next_at <= ?"} ORDER BY created_at`).all(...ACTIVE, ...(force ? [] : [Date.now()]));
    for (const { id } of rows) {
      if (only && id !== only) continue;
      out.push(await advanceOne(id, deps));
    }
  } finally {
    running = false;
  }
  return { launches: out.length, out };
}

async function advanceOne(id, deps) {
  const L = getLaunch(id);
  const S = { ...launchSettings(), ...(L.data.settings || {}) };
  if (getPolicy().emergency.active) {
    L.status = "blocked";
    event(L, "Emergency Stop е активен", "warn");
    L.next_at = Date.now() + 30 * 60e3;
    save(L);
    return { id, stage: L.stage, status: L.status };
  }
  for (let guard = 0; guard < STAGES.length + 1; guard++) {
    const p = product(L);
    if (!p) {
      L.status = "failed";
      event(L, "продуктът е изтрит", "error");
      break;
    }
    let r;
    try {
      r = await STAGE_FN[L.stage](L, p, S, deps);
    } catch (err) {
      // a crash inside a stage is retried later; the stage itself is idempotent
      L.data.errors = (L.data.errors || 0) + 1;
      r = L.data.errors >= 5 ? { fail: `грешка 5 пъти подред: ${err.message}` } : wait("blocked", `грешка: ${err.message} — нов опит след 15 мин.`, 15);
    }
    if (r.next) {
      L.data.errors = 0;
      Object.assign(L.data, r.data || {});
      event(L, r.text, "ok");
      L.stage = STAGES[STAGES.indexOf(L.stage) + 1];
      L.status = "running";
      continue;
    }
    if (r.finish) {
      L.status = "done";
      L.data.outcome = r.finish;
      event(L, r.text, r.finish === "loser" ? "warn" : "ok");
      bus.emit("commerce.event", { kind: "product", title: `${r.finish === "loser" ? "⏹" : "🏁"} Launch: ${L.name}`, text: r.text });
      break;
    }
    if (r.fail) {
      L.status = "failed";
      L.data.failReason = r.fail;
      event(L, r.fail, "error");
      bus.emit("commerce.event", { kind: "product", title: `✕ Launch спря: ${L.name}`, text: r.fail });
      break;
    }
    L.status = { approval: "waiting_approval", user: "waiting_user", monitor: "running", blocked: "blocked" }[r.wait] || "blocked";
    L.data.waiting = r.text;
    L.next_at = Date.now() + (r.retryMin || 10) * 60e3;
    event(L, r.text, r.wait === "blocked" ? "warn" : "info");
    break;
  }
  if (["done", "failed"].includes(L.status)) L.data.waiting = null;
  save(L);
  log(L.status === "failed" ? "warn" : "info", "commerce", `Launch „${L.name}“: ${STAGE_LABEL[L.stage] || L.stage} · ${L.status}`);
  return { id, stage: L.stage, status: L.status };
}

/** Run a waiting launch again now (e.g. after you added data or approved something). */
export function nudge(id) {
  db.prepare("UPDATE launches SET next_at = 0 WHERE id = ?").run(id);
}
export const launchesActive = () => db.prepare(`SELECT COUNT(*) n FROM launches WHERE status IN (${ACTIVE.map(() => "?").join(",")})`).get(...ACTIVE).n;
export { effectiveMode, budgetLeft };
