// One interface over Meta and TikTok: sync (+ real spend into the budget ledger and profit analytics),
// status changes, budgets, and profit-aware performance numbers.
import { log, bus } from "../bus.js";
import { setActualSpend } from "../core/policy.js";
import { toBaseSafe } from "../core/money.js";
import { listProducts } from "../commerce/products.js";
import { profitAt } from "../commerce/pricing.js";
import { upsertSyncedAdSpend } from "../commerce/insights.js";
import { adsDb, adsSecrets, setSyncError, patchEntity, getEntity } from "./store.js";
import { syncMeta, metaSetStatus, metaSetDailyBudget } from "./meta.js";
import { syncTiktok, tiktokSetAdgroupStatus, tiktokSetCampaignBudget } from "./tiktok.js";

export const connected = () => ["meta", "tiktok"].filter((p) => adsSecrets.get()[p]);

export async function syncAds() {
  const out = {};
  for (const p of connected()) {
    try {
      out[p] = p === "meta" ? await syncMeta() : await syncTiktok();
    } catch (err) {
      setSyncError(p, err.message);
      out[p] = { error: err.message };
      log("warn", "ads", `${p}: ${err.message}`);
    }
  }
  recordSpend();
  bus.emit("ads.changed");
  return out;
}

/** The ad account's currency (Meta/TikTok report spend in it). */
export const accountCurrency = (platform) => adsDb.get().accounts[platform]?.currency || "EUR";
/** Amount from an ad account → EUR (budgets and limits are EUR). */
export const eur = (platform, amount) => toBaseSafe(amount, accountCurrency(platform)).value;

/** Platform spend → ledger (budget "ad_spend" usage) and → commerce analytics (per product when linked), in EUR. */
function recordSpend() {
  const st = adsDb.get();
  const byDay = new Map(), byProduct = new Map();
  for (const d of st.daily) {
    const k = `${d.platform}|${d.date}`;
    const v = eur(d.platform, d.spend);
    byDay.set(k, (byDay.get(k) || 0) + v);
    const pid = st.links[`${d.platform}:${d.campaignId}`] ?? null;
    const kp = `${d.platform}|${d.date}|${pid ?? ""}`;
    byProduct.set(kp, (byProduct.get(kp) || 0) + v);
  }
  for (const [k, amount] of byDay) {
    const [platform, date] = k.split("|");
    setActualSpend("ad_spend", `ads:${platform}:${date}`, +amount.toFixed(2), date);
  }
  for (const [k, amount] of byProduct) {
    const [platform, date, pid] = k.split("|");
    upsertSyncedAdSpend(date, platform, amount, pid || null);
  }
}

// ── write operations (only called from Autopilot actions or the emergency stop) ──

export async function setStatus(level, platform, id, status) {
  if (platform === "meta") {
    const r = await metaSetStatus(id, status);
    patchEntity(level, platform, id, { status, effective: status });
    return r;
  }
  // TikTok: pause/resume happens on ad groups
  let groups;
  if (level === "adset") groups = [id];
  else if (level === "campaign") groups = adsDb.get().adsets.filter((g) => g.platform === "tiktok" && g.campaignId === id).map((g) => g.id);
  else throw new Error("В TikTok NEXORA паузира ad group-и или цели кампании, не отделни реклами.");
  if (!groups.length) throw new Error("Кампанията няма ad group-и.");
  const r = await tiktokSetAdgroupStatus(groups, status);
  for (const g of groups) patchEntity("adset", "tiktok", g, { status, effective: status });
  if (level === "campaign") patchEntity("campaign", "tiktok", id, { effective: status });
  return r;
}

export async function setDailyBudget(level, platform, id, amount) {
  if (platform === "tiktok" && level !== "campaign") throw new Error("В TikTok NEXORA сменя бюджета на кампанията.");
  const r = platform === "meta" ? await metaSetDailyBudget(id, amount) : await tiktokSetCampaignBudget(id, amount);
  patchEntity(level, platform, id, { dailyBudget: Number(amount) });
  return r;
}

/** Where a campaign's daily budget lives: campaign (CBO / TikTok) or its ad sets. */
export function budgetHolders(platform, campaignId) {
  const c = getEntity("campaign", platform, campaignId);
  if (c?.dailyBudget) return [{ level: "campaign", id: c.id, dailyBudget: c.dailyBudget, name: c.name }];
  return adsDb.get().adsets.filter((g) => g.platform === platform && g.campaignId === campaignId && g.dailyBudget).map((g) => ({ level: "adset", id: g.id, dailyBudget: g.dailyBudget, name: g.name }));
}

const isOn = (e) => e && e.status === "ACTIVE";

/** Sum of daily budgets of everything that can spend right now (both platforms). */
export function activeDailyBudget({ exclude = null } = {}) {
  const st = adsDb.get();
  let total = 0;
  for (const c of st.campaigns.filter(isOn)) {
    for (const h of budgetHolders(c.platform, c.id)) {
      if (exclude && exclude.platform === c.platform && exclude.id === h.id) continue;
      if (h.level === "adset" && !isOn(getEntity("adset", c.platform, h.id))) continue;
      total += eur(c.platform, h.dailyBudget);
    }
  }
  return +total.toFixed(2); // EUR
}

// ── performance ──

/** Unit economics of a product before ads: profit per sale and break-even ROAS / CPA. */
export function unitEconomics(product) {
  if (!product) return null;
  const p = profitAt({ ...product, adCostPerSale: 0 }, product.sellPrice);
  const perSale = p.profitBeforeAds;
  return { productId: product.id, name: product.name, price: product.sellPrice, profitPerSale: perSale, breakEvenCpa: Math.max(0, perSale), breakEvenRoas: perSale > 0 ? +(product.sellPrice / perSale).toFixed(2) : null };
}

/**
 * Aggregated stats per entity for the last `days` days (incl. today).
 * profit = units sold × profit per sale (from the linked product's real costs) − spend. Unlinked → ROAS only.
 */
export function performance(level = "campaign", { days = 7, platform = null } = {}) {
  const st = adsDb.get();
  const since = new Date(Date.now() - (days - 1) * 86400_000).toLocaleDateString("sv-SE");
  const field = { campaign: "campaignId", adset: "adsetId", ad: "adId" }[level];
  const list = st[{ campaign: "campaigns", adset: "adsets", ad: "ads" }[level]].filter((e) => !platform || e.platform === platform);
  const products = new Map(listProducts().map((p) => [p.id, p]));
  return list.map((e) => {
    const rows = st.daily.filter((d) => d.platform === e.platform && d[field] === e.id && d.date >= since);
    const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
    const spend = +sum("spend").toFixed(2), impressions = sum("impressions"), clicks = sum("clicks"), purchases = sum("purchases"), revenue = +sum("revenue").toFixed(2);
    const campaignId = level === "campaign" ? e.id : e.campaignId;
    const productId = st.links[`${e.platform}:${campaignId}`] ?? null;
    const ue = unitEconomics(products.get(productId));
    const units = ue ? (revenue > 0 && ue.price > 0 ? revenue / ue.price : purchases) : null;
    const spendEur = +eur(e.platform, spend).toFixed(2);
    const profit = ue ? +(units * ue.profitPerSale - spendEur).toFixed(2) : null; // EUR
    return {
      ...e,
      productId,
      product: ue?.name ?? null,
      spend, spendEur, currency: accountCurrency(e.platform), impressions, clicks, purchases, revenue,
      ctr: impressions ? +((clicks / impressions) * 100).toFixed(2) : 0,
      cpc: clicks ? +(spend / clicks).toFixed(2) : null,
      cpm: impressions ? +((spend / impressions) * 1000).toFixed(2) : null,
      cpa: purchases ? +(spend / purchases).toFixed(2) : null,
      roas: spend ? +(revenue / spend).toFixed(2) : null,
      breakEvenRoas: ue?.breakEvenRoas ?? null,
      breakEvenCpa: ue?.breakEvenCpa ?? null,
      profit,
      days,
    };
  });
}

/** Reported spend today / this month, in EUR. */
export function spendToday() {
  const today = new Date().toLocaleDateString("sv-SE");
  return +adsDb.get().daily.filter((d) => d.date === today).reduce((s, d) => s + eur(d.platform, d.spend), 0).toFixed(2);
}
export function spendMonth() {
  const m = new Date().toLocaleDateString("sv-SE").slice(0, 7);
  return +adsDb.get().daily.filter((d) => d.date.startsWith(m)).reduce((s, d) => s + eur(d.platform, d.spend), 0).toFixed(2);
}
/** Minutes since the oldest successful sync of a connected platform (how stale the reported spend can be). */
export function minutesSinceSync() {
  const ls = Object.values(adsDb.get().lastSync || {});
  return ls.length ? (Date.now() - Math.min(...ls)) / 60_000 : Infinity;
}
