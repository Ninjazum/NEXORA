// Phase 4 — Autonomous Marketing: Autopilot actions, jobs, schedules and the emergency hook for ad accounts.
//   ads.pause          stops spend. Protective at the hard limit (runs in ASSISTED too), otherwise by mode.
//   ads.set_budget     decreases by mode; INCREASES always need approval; never above the hard caps.
//   ads.activate       starting spend always needs approval and a configured ad_spend cap.
//   ads.create_campaign  Meta sales campaign + A/B ads, created PAUSED.
import { log, bus } from "./bus.js";
import { registerJob, ensureSchedule, enqueue, getSchedule, upsertSchedule } from "./core/queue.js";
import { kvGet, kvSet } from "./core/db.js";
import { registerAction, getPolicy, onEmergencyStop, effectiveMode } from "./core/policy.js";
import { listProducts } from "./commerce/products.js";
import { listStores, getStoreProducts } from "./commerce/shopify.js";
import { adsDb, getEntity, setLink, key } from "./ads/store.js";
import { syncAds, setStatus, setDailyBudget, activeDailyBudget, connected, eur, accountCurrency } from "./ads/ops.js";
import { metaCreateCampaign, metaUploadImage } from "./ads/meta.js";
import { getAsset as getCreativeAsset, assetPath } from "./creative/studio.js";
import fs from "node:fs";
import { spendGuard, optimize } from "./ads/rules.js";
import { getCreative, createExperiment } from "./ads/creatives.js";

const L = () => getPolicy().limits.marketing;
const cap = () => getPolicy().budgets.ad_spend;

registerAction("ads.pause", {
  engine: "marketing",
  external: true,
  retrySafe: true,
  protective: (p) => p.protective === true,
  title: (p) => `Пауза: ${p.name || p.id} (${p.platform})`,
  prepare: async ({ platform, level, id, reason }) => {
    const e = getEntity(level, platform, id);
    if (!e) return { block: "няма такъв обект в рекламния акаунт (синхронизирай)" };
    if (e.status !== "ACTIVE") return { block: `вече е ${e.status}` };
    return { details: { level, platform, reason } };
  },
  run: async ({ platform, level, id }) => setStatus(level, platform, id, "PAUSED"),
});

function budgetCheck({ platform, level, id, to }) {
  const e = getEntity(level, platform, id);
  if (!e) return { block: "няма такъв обект (синхронизирай)" };
  const from = e.dailyBudget;
  if (!(to > 0)) return { block: "невалиден бюджет" };
  const toEur = eur(platform, to);
  if (toEur > L().maxDailyBudgetPerCampaign) return { block: `${to} ${accountCurrency(platform)} (${toEur.toFixed(2)} €) е над лимита за една кампания (${L().maxDailyBudgetPerCampaign} €)` };
  if (to > (from || 0)) {
    if (!(cap().daily > 0)) return { block: "няма дневен лимит „Реклама“ в Autopilot › Бюджети" };
    const campaign = level === "campaign" ? e : getEntity("campaign", platform, e.campaignId);
    const willSpend = campaign?.status === "ACTIVE" && e.status === "ACTIVE";
    const total = activeDailyBudget({ exclude: { platform, id } }) + (willSpend ? toEur : 0);
    const worst = total * (1 + L().platformOverspendPct / 100); // a platform may spend more than the daily budget on a single day
    if (worst > cap().daily + 1e-9) return { block: `активни дневни бюджети ${total.toFixed(2)} € (+${L().platformOverspendPct}% възможно превишение = ${worst.toFixed(2)} €) > лимит ${cap().daily} €` };
  }
  return { e, from };
}

registerAction("ads.set_budget", {
  engine: "marketing",
  external: true,
  retrySafe: true, // absolute daily budget
  title: (p) => `Бюджет ${p.name || p.id}: ${p.from ?? "?"} → ${p.to}/ден (${p.platform})`,
  prepare: async (p) => {
    const c = budgetCheck(p);
    if (c.block) return { block: c.block };
    const increase = p.to > (c.from || 0);
    return { details: { platform: p.platform, level: p.level, from: c.from, to: p.to, why: p.reason || "" }, needsApproval: increase ? "увеличение на рекламен бюджет — винаги с одобрение" : null };
  },
  run: async ({ platform, level, id, to }) => setDailyBudget(level, platform, id, to),
});

registerAction("ads.activate", {
  engine: "marketing",
  external: true,
  retrySafe: true,
  title: (p) => `Пусни: ${p.name || p.id} (${p.platform}) — започва харчене`,
  prepare: async ({ platform, level, id }) => {
    const e = getEntity(level, platform, id);
    if (!e) return { block: "няма такъв обект (синхронизирай)" };
    if (!(cap().daily > 0) || !(cap().monthly > 0)) return { block: "задай дневен и месечен лимит „Реклама“ в Autopilot › Бюджети" };
    const own = level === "campaign" ? adsDb.get().adsets.filter((g) => g.platform === platform && g.campaignId === id).reduce((s, g) => s + (g.dailyBudget || 0), e.dailyBudget || 0) : e.dailyBudget || 0;
    const total = activeDailyBudget() + eur(platform, own);
    const worst = total * (1 + L().platformOverspendPct / 100);
    if (worst > cap().daily + 1e-9) return { block: `с тази кампания активните дневни бюджети стават ${total.toFixed(2)} € (до ${worst.toFixed(2)} € с превишение на платформата) > лимит ${cap().daily} €` };
    return { details: { platform, level, dailyBudget: own, totalAfter: +total.toFixed(2), capDaily: cap().daily }, needsApproval: "пускането започва реално харчене" };
  },
  run: async ({ platform, level, id }) => {
    const out = [await setStatus(level, platform, id, "ACTIVE")];
    if (platform === "meta" && level === "campaign") {
      // NEXORA creates the ad set and ads PAUSED too → switch them on together with the campaign
      for (const g of adsDb.get().adsets.filter((x) => x.platform === "meta" && x.campaignId === id && x.status === "PAUSED")) out.push(await setStatus("adset", "meta", g.id, "ACTIVE"));
      for (const a of adsDb.get().ads.filter((x) => x.platform === "meta" && x.campaignId === id && x.status === "PAUSED")) out.push(await setStatus("ad", "meta", a.id, "ACTIVE"));
    }
    return out;
  },
});

export function productLink(product) {
  if (!product?.shopify?.handle) return null;
  const store = listStores().find((s) => s.id === product.shopify.storeId);
  return store?.url ? `${store.url.replace(/\/$/, "")}/products/${product.shopify.handle}` : null;
}

registerAction("ads.create_campaign", {
  engine: "marketing",
  external: true,
  title: (p) => `Нова Meta кампания (PAUSED): ${p.name}`,
  prepare: async ({ productId, creativeIds, dailyBudget, country }) => {
    const product = listProducts().find((x) => x.id === productId);
    if (!product) return { block: "няма такъв продукт" };
    const link = productLink(product);
    if (!link) return { block: "продуктът не е в Shopify (или магазинът няма домейн)" };
    const sp = getStoreProducts(product.shopify.storeId).find((x) => x.id === product.shopify.productId);
    if (sp?.status !== "ACTIVE") return { block: "първо пусни продукта в Shopify (ACTIVE) — иначе рекламата води към чернова" };
    if (!(dailyBudget > 0) || dailyBudget > L().maxDailyBudgetPerCampaign) return { block: `дневен бюджет 0 < x ≤ ${L().maxDailyBudgetPerCampaign}` };
    if (!/^[A-Z]{2}$/.test(country || "")) return { block: "невалидна държава" };
    const cr = creativeIds.map(getCreative);
    if (cr.some((c) => !c)) return { block: "липсва криейтив" };
    if (cr.some((c) => c.status !== "ready")) return { block: "има криейтив, който не мина проверката за рекламна политика" };
    if (cr.some((c) => c.platform !== "meta")) return { block: "криейтивите трябва да са за Meta" };
    return { details: { product: product.name, link, dailyBudget, country, variants: cr.map((c) => c.label), note: "създава се на пауза — харчене няма, докато не одобриш „Пусни“" } };
  },
  run: async ({ productId, creativeIds, dailyBudget, country, ageMin, ageMax, name }) => {
    const product = listProducts().find((x) => x.id === productId);
    const cr = creativeIds.map(getCreative);
    // Creative Studio images: upload the bytes to the ad account, use the returned hash
    const hashes = {};
    for (const c of cr.filter((x) => String(x.image || "").startsWith("asset:"))) {
      const a = getCreativeAsset(c.image.slice(6));
      if (a?.kind === "image") hashes[c.id] = await metaUploadImage(fs.readFileSync(assetPath(a)));
    }
    const r = await metaCreateCampaign({ name, dailyBudget, country, ageMin, ageMax, link: productLink(product), variants: cr.map((c) => ({ label: c.label, primaryText: c.primary_text, headline: c.headline, description: c.description, cta: c.cta, image: String(c.image || "").startsWith("asset:") ? null : c.image, imageHash: hashes[c.id] || null })) });
    setLink(key("meta", r.campaignId), productId);
    let experiment = null;
    if (r.ads.length >= 2) experiment = createExperiment({ name: `${name} · A/B`, platform: "meta", productId, campaignId: r.campaignId, adsetId: r.adsetId, variants: r.ads.map((a, i) => ({ label: a.variant, adId: a.adId, creativeId: creativeIds[i] })), metric: "ctr" }).id;
    syncAds().catch(() => {});
    return { ...r, experiment };
  },
});

// ── jobs ──
registerJob("ads.sync", async () => {
  if (!connected().length) return { skipped: "няма свързан рекламен акаунт" };
  const sync = await syncAds();
  const guard = await spendGuard();
  return { sync, guard };
}, { engine: "marketing" });
registerJob("ads.optimize", async () => (connected().length ? optimize() : { skipped: "няма свързан рекламен акаунт" }), { engine: "marketing" });

// Emergency stop: pause every active campaign in every connected ad account (direct — the stop is your command).
onEmergencyStop(async () => {
  const active = adsDb.get().campaigns.filter((c) => c.status === "ACTIVE");
  let ok = 0;
  for (const c of active) {
    try {
      await setStatus("campaign", c.platform, c.id, "PAUSED");
      ok++;
    } catch (err) {
      log("error", "ads", `Emergency: ${c.name}: ${err.message}`);
    }
  }
  return active.length ? `реклами: спрени ${ok}/${active.length} кампании` : null;
});

export function initAdsAutopilot() {
  ensureSchedule({ id: "sys:ads-sync", label: "Реклами: синхрон + лимит на разхода", engine: "marketing", jobType: "ads.sync", kind: "interval", everyMin: 5, enabled: true, system: true });
  // existing installs: the old 15-minute check becomes 5 minutes once (a later change by you is kept)
  if (!kvGet("migrated.adsSync5", false)) {
    const sch = getSchedule("sys:ads-sync");
    if (sch && sch.every_min === 15) upsertSchedule({ id: sch.id, label: sch.label, engine: sch.engine, jobType: sch.job_type, payload: sch.payload, kind: "interval", everyMin: 5, enabled: sch.enabled, system: true });
    kvSet("migrated.adsSync5", true);
  }
  ensureSchedule({ id: "sys:ads-optimize", label: "Реклами: правила по печалба + A/B", engine: "marketing", jobType: "ads.optimize", kind: "interval", everyMin: 60, enabled: true, system: true });
  if (connected().length) enqueue("ads.sync", {}, { idemKey: `boot:ads:${Math.floor(Date.now() / 60000)}`, source: "старт" });
  bus.emit("ads.changed");
}

export const marketingMode = () => effectiveMode("marketing");
