// Product lifecycle: Product Hunter → supplier validation → AI page → Shopify DRAFT → testing → winner | dropped,
// plus supplier inventory/price monitoring. Analysis runs on its own; anything that changes the store goes through
// Autopilot actions (shopify.publish_draft, shopify.set_status) so modes, approvals and idempotency apply.
import { z } from "zod";
import { kvGet, kvSet, execLog } from "../core/db.js";
import { budgetLeft, effectiveMode, requestAction } from "../core/policy.js";
import { bus, log } from "../bus.js";
import { addTask, listTasks } from "../tasks.js";
import { aiEnabled } from "../config.js";
import { listProducts, upsertProduct, patchProduct, patchProductMeta } from "./products.js";
import { searchProducts, productVariants, freightOptions, variantStock, cjStatus } from "./suppliers.js";
import { listStores, getStoreProducts, allOrders } from "./shopify.js";
import { trendSignals } from "./competitors.js";
import { suggestPrice, profitAt, getPricingRules } from "./pricing.js";
import { supplierToBase } from "../core/money.js";
import { productEconomics } from "./insights.js";
import { returnsForOrder } from "./returns.js";
import { aiAvailable, whyNoAi } from "../ai-gateway.js";

// ── settings ────────────────────────────────────────────────

const Settings = z.object({
  keywords: z.array(z.string().min(2).max(60)).max(30),
  useTrends: z.boolean(), // also hunt the terms that several competitor stores launched recently
  country: z.string().regex(/^[A-Z]{2}$/),
  maxPerRun: z.number().int().min(1).max(20),
  maxShippingDays: z.number().int().min(3).max(60),
  minInventory: z.number().int().min(0).max(100000),
  maxCostDriftPct: z.number().min(0).max(100), // supplier price increase that triggers a re-check / alert
  minScore: z.number().int().min(0).max(100), // candidates below this are not sent to Shopify automatically
  storeId: z.string().nullable(), // where drafts go (null = first connected store)
  autoCopy: z.boolean(), // let AI write product pages for candidates (uses the AI budget)
  testDays: z.number().int().min(3).max(90),
  winnerMinOrders: z.number().int().min(1).max(1000),
  winnerMinDays: z.number().int().min(1).max(90), // never call a winner before this many days of data
  maxReturnRatePct: z.number().min(0).max(100), // above this a product is not a winner, however many orders
});
const DEFAULTS = { keywords: [], useTrends: true, country: "BG", maxPerRun: 5, maxShippingDays: 20, minInventory: 50, maxCostDriftPct: 10, minScore: 65, storeId: null, autoCopy: false, testDays: 14, winnerMinOrders: 5, winnerMinDays: 7, maxReturnRatePct: 15 };

export const getPipelineSettings = () => ({ ...DEFAULTS, ...kvGet("commerce.pipeline", {}) });
export function setPipelineSettings(patch) {
  const next = { ...getPipelineSettings(), ...patch };
  if (typeof next.keywords === "string") next.keywords = next.keywords.split(/[,\n]/);
  next.keywords = [...new Set(next.keywords.map((k) => String(k).trim().toLowerCase()).filter((k) => k.length >= 2))].slice(0, 30);
  if (next.country) next.country = String(next.country).toUpperCase();
  return kvSet("commerce.pipeline", Settings.parse(next));
}

const clamp = (x) => Math.max(0, Math.min(100, Math.round(x)));

// ── Product Hunter ──────────────────────────────────────────

/** One hunting pass: keywords + trending terms → CJ search → real cost & freight → scored research products. */
export async function runHunter({ by = "Product Hunter", keywords = null } = {}) {
  const S = getPipelineSettings();
  if (!cjStatus().connected) return { skipped: "CJ Dropshipping не е свързан (Доставчици)" };
  // keywords given by a mission replace the saved ones (and the competitor trends) for this run only
  const trends = S.useTrends && !keywords ? trendSignals({ days: 30 }).signals : [];
  const terms = [...new Map([...(keywords ?? S.keywords).map((k) => [k, { term: k, trend: trends.find((t) => t.term === k) || null }]), ...trends.slice(0, 3).map((t) => [t.term, { term: t.term, trend: t }])]).values()];
  if (!terms.length) return { skipped: "няма ключови думи, нито трендове от конкуренти" };

  const known = new Set(listProducts().map((p) => p.supplier?.pid).filter(Boolean));
  const seen = new Set(kvGet("hunter.seen", []));
  const created = [], rejected = [];
  for (const { term, trend } of terms) {
    if (created.length >= S.maxPerRun) break;
    let items = [];
    try {
      items = (await searchProducts(term)).items.slice(0, 4);
    } catch (err) {
      rejected.push({ term, reason: err.message });
      continue;
    }
    for (const it of items) {
      if (created.length >= S.maxPerRun) break;
      if (!it.pid || known.has(it.pid) || seen.has(it.pid)) continue;
      seen.add(it.pid);
      try {
        const variants = (await productVariants(it.pid)).filter((v) => v.price > 0).sort((a, b) => a.price - b.price);
        const v = variants[0];
        if (!v) throw new Error("няма вариант с цена");
        const ship = (await freightOptions(v.vid, S.country)).find((o) => o.maxDays == null || o.maxDays <= S.maxShippingDays);
        if (!ship) throw new Error(`няма доставка до ${S.country} до ${S.maxShippingDays} дни`);
        const supplier = { source: "cj", pid: it.pid, vid: v.vid, sku: v.sku, name: `${it.name} · ${v.name}`.slice(0, 200), image: v.image || it.image || null, cost: v.price, shipping: ship.price, logistic: ship.name, maxDays: ship.maxDays, country: S.country, linkedAt: Date.now() };
        // Demand / competition from what competitor stores are launching (an estimate, labelled); otherwise UNKNOWN —
        // never a made-up average. CJ does not publish supplier ratings, and video-ad potential needs a human or AI look.
        const demand = trend ? clamp(45 + trend.stores.length * 15 + trend.count * 3) : null;
        const competition = trend ? clamp(25 + trend.count * 8) : null;
        const draft = { name: it.name.slice(0, 120), category: it.category?.split(" › ")[0] || "", url: "", notes: `Product Hunter · „${term}“${trend ? ` · ${trend.stores.length} конкурентни магазина` : ""}`, supplierCost: +supplierToBase(v.price).toFixed(2), shippingCost: +supplierToBase(ship.price).toFixed(2), sellPrice: 1, adCostPerSale: 0, demand, competition, wowFactor: null, supplierRating: null, shippingDays: ship.maxDays ?? S.maxShippingDays, returnRatePct: 5 };
        // Planning assumption: ~25% of the price per sale goes to ads. Two passes so the price already carries that cost.
        const competitor = trend ? { median: trend.avgPrice, count: trend.count } : null;
        let price = suggestPrice({ ...draft, supplier }, getPricingRules(), { competitor }).price;
        if (price) {
          draft.adCostPerSale = +(price * 0.25).toFixed(2);
          price = suggestPrice({ ...draft, supplier }, getPricingRules(), { competitor }).price;
        }
        if (!price) throw new Error("целевият марж е непостижим");
        draft.sellPrice = price;
        draft.adCostPerSale = +(price * 0.25).toFixed(2);
        const p = upsertProduct(draft);
        patchProduct(p.id, { supplier });
        patchProductMeta(p.id, { source: "hunter", hunter: { term, trend: Boolean(trend), at: Date.now() }, estimated: trend ? ["demand", "competition"] : [], assumptions: { adCostPerSale: "25% от цената", returnRatePct: "5%" }, stats: { inventory: it.inventory ?? null } }, `открит от Product Hunter („${term}“) · CJ ${v.price} + ${ship.price} доставка · цена ${price}`);
        created.push({ id: p.id, name: p.name, term, price });
        known.add(it.pid);
      } catch (err) {
        rejected.push({ term, name: it.name, reason: err.message });
      }
    }
  }
  kvSet("hunter.seen", [...seen].slice(-2000));
  const report = { at: Date.now(), terms: terms.map((t) => t.term), created, rejected: rejected.slice(0, 30) };
  kvSet("hunter.last", report);
  execLog("intelligence", "hunter", "done", `Product Hunter: ${created.length} нови продукта от ${terms.length} търсения (${by})`);
  if (created.length) log("ok", "commerce", `Product Hunter: ${created.map((c) => c.name).join(", ").slice(0, 200)}`);
  bus.emit("products.changed");
  return report;
}
export const lastHunt = () => kvGet("hunter.last", null);

// ── supplier validation ─────────────────────────────────────

/** Re-check the linked supplier against CJ right now: variant, price drift, stock, delivery, margin. */
export async function validateSupplier(productId) {
  const S = getPipelineSettings();
  const product = listProducts().find((p) => p.id === productId);
  if (!product) throw new Error("Няма такъв продукт.");
  const sup = product.supplier;
  if (!sup?.vid) throw new Error("Продуктът няма свързан CJ вариант.");
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  const variant = (await productVariants(sup.pid)).find((v) => v.vid === sup.vid);
  add("Вариантът съществува", Boolean(variant), variant ? variant.sku || variant.vid : "CJ вече не предлага този вариант");
  let cost = sup.cost;
  if (variant?.price > 0) {
    const drift = ((variant.price - sup.cost) / sup.cost) * 100;
    cost = variant.price;
    add("Цена при доставчика", drift <= S.maxCostDriftPct, `${sup.cost} → ${variant.price} (${drift >= 0 ? "+" : ""}${drift.toFixed(1)}%)`);
  }
  let stock = null;
  try {
    stock = await variantStock(sup.vid);
  } catch (err) {
    add("Наличност", null, `CJ не върна наличност: ${err.message}`);
  }
  if (stock) add("Наличност", stock.total >= S.minInventory, `${stock.total} бр. (мин. ${S.minInventory})`);
  const ship = (await freightOptions(sup.vid, S.country)).find((o) => o.name === sup.logistic) || (await freightOptions(sup.vid, S.country))[0];
  add("Доставка", Boolean(ship) && (ship.maxDays == null || ship.maxDays <= S.maxShippingDays), ship ? `${ship.name} · ${ship.price} · ${ship.aging || "?"} дни` : `няма доставка до ${S.country}`);
  const shipping = ship?.price ?? sup.shipping;
  const p = profitAt({ ...product, supplier: { ...sup, cost, shipping } }, product.sellPrice);
  const minM = getPricingRules().targetMarginPct * 0.6;
  add("Марж при текущата цена", p.marginPct >= minM, `${p.marginPct}% (печалба ${p.profit}) · мин. ${minM.toFixed(0)}%`);

  const ok = checks.every((c) => c.ok !== false);
  // keep the real numbers
  if (variant?.price > 0 || ship) patchProduct(product.id, { supplier: { ...sup, cost, shipping, logistic: ship?.name ?? sup.logistic, maxDays: ship?.maxDays ?? sup.maxDays } });
  const result = { ok, at: Date.now(), checks, stock: stock?.total ?? null };
  const stageUp = ok && product.status === "research";
  patchProductMeta(product.id, { supplierCheck: result, ...(stageUp ? { status: "candidate" } : {}) }, ok ? (stageUp ? "доставчикът е валидиран → кандидат" : null) : `проверка на доставчика: ${checks.filter((c) => c.ok === false).map((c) => c.name).join(", ")}`);
  bus.emit("products.changed");
  return result;
}

// ── lifecycle pass ──────────────────────────────────────────

const targetStore = (S) => S.storeId || listStores()[0]?.id || null;
/** Moves products through the pipeline. Store changes are requested through the Autopilot. */
export async function runLifecycle({ writeCopy = null } = {}) {
  const S = getPipelineSettings();
  const out = { validated: 0, copies: 0, drafts: [], testing: 0, winners: 0, dropSuggestions: 0 };
  const intelOn = effectiveMode("intelligence") !== "manual";
  const commerceMode = effectiveMode("commerce");

  for (const p of listProducts()) {
    // 1. research with a supplier → validate (read-only CJ calls) at most once a day
    if (intelOn && p.status === "research" && p.supplier?.vid && (!p.supplierCheck || Date.now() - p.supplierCheck.at > 86400_000)) {
      await validateSupplier(p.id).then(() => out.validated++).catch((e) => log("warn", "commerce", `${p.name}: ${e.message}`));
    }
  }
  for (const p of listProducts()) {
    // 2. candidates: AI product page (optional, budgeted), then a Shopify DRAFT through the Autopilot
    if (p.status === "candidate" && commerceMode !== "manual") {
      if (!p.copy && S.autoCopy && writeCopy && aiAvailable() && out.copies < 2) {
        try {
          const copy = await writeCopy(p);
          patchProduct(p.id, { copy });
          patchProductMeta(p.id, {}, "AI написа продуктовата страница");
          out.copies++;
        } catch (err) {
          log("warn", "commerce", `AI текст за ${p.name}: ${err.message}`);
        }
      }
      const fresh = listProducts().find((x) => x.id === p.id);
      const storeId = targetStore(S);
      if (fresh.copy && fresh.score >= S.minScore && fresh.verdict !== "unknown" && storeId && !fresh.shopify) {
        const r = await requestAction("shopify.publish_draft", { productId: fresh.id, productName: fresh.name, storeId }, { trigger: "auto", requestedBy: "Product Pipeline", idemKey: `pipe-draft:${fresh.id}` }).catch((e) => ({ status: "error", reason: e.message }));
        out.drafts.push({ name: fresh.name, status: r.status });
      }
    }
    // 3. a draft exists in Shopify → "listed"; you made it ACTIVE in Shopify → "testing"
    const cur = listProducts().find((x) => x.id === p.id);
    if (cur.shopify?.productId) {
      const sp = getStoreProducts(cur.shopify.storeId).find((x) => x.id === cur.shopify.productId);
      if (["research", "candidate"].includes(cur.status)) patchProductMeta(cur.id, { status: "listed" }, "Shopify чернова създадена → listed");
      if (sp?.status === "ACTIVE" && ["research", "candidate", "listed"].includes(listProducts().find((x) => x.id === p.id).status)) {
        patchProductMeta(cur.id, { status: "testing", testingSince: Date.now() }, "продуктът е активен в Shopify → тест");
        out.testing++;
      }
    }
    // 4. testing long enough → winner only on REAL profit (revenue − cost − fees − its ad spend − refunds), or a drop suggestion
    const t = listProducts().find((x) => x.id === p.id);
    if (t.status === "testing" && t.testingSince) {
      const days = (Date.now() - t.testingSince) / 86400_000;
      const eco = productEconomics(t, t.testingSince, { returnsForOrder });
      patchProductMeta(t.id, { stats: { ...(t.stats || {}), sales: { orders: eco.orders, units: eco.units, revenue: eco.revenue }, economics: eco, at: Date.now() } });
      const why = [];
      if (days < S.winnerMinDays) why.push(`${days.toFixed(1)}/${S.winnerMinDays} дни`);
      if (eco.orders < S.winnerMinOrders) why.push(`${eco.orders}/${S.winnerMinOrders} поръчки`);
      if (eco.profit <= 0) why.push(`печалба ${eco.profit} €`);
      if (eco.returnRatePct > S.maxReturnRatePct) why.push(`връщания ${eco.returnRatePct}%`);
      if (eco.fxMissing) why.push("липсват валутни курсове");
      if (!why.length) {
        patchProductMeta(t.id, { status: "winner", suggestion: null }, `winner: ${eco.orders} поръчки за ${days.toFixed(0)} дни · реална печалба ${eco.profit} € (реклама ${eco.adSpend} €, връщания ${eco.returnRatePct}%)`);
        bus.emit("commerce.event", { kind: "product", title: `🏆 Winner: ${t.name}`, text: `${eco.orders} поръчки · оборот ${eco.revenue} € · реклама ${eco.adSpend} € · реална печалба ${eco.profit} €` });
        out.winners++;
      } else {
        patchProductMeta(t.id, { stats: { ...(listProducts().find((x) => x.id === t.id).stats || {}), winnerBlockers: why } });
        if (days >= S.testDays && (eco.profit <= 0 || eco.orders < Math.max(2, Math.ceil(S.winnerMinOrders / 3))) && t.suggestion !== "drop") {
          patchProductMeta(t.id, { suggestion: "drop" }, `предложение за спиране след ${days.toFixed(0)} дни: ${why.join(", ")}`);
          const title = `Магазин: спри ли теста на „${t.name}“? (${why.join(", ")})`.slice(0, 180);
          if (!listTasks().some((x) => x.title === title)) addTask({ title, dept: "commerce", priority: "normal", createdBy: "Product Pipeline" });
          out.dropSuggestions++;
        }
      }
    }
  }
  kvSet("pipeline.last", { at: Date.now(), ...out });
  bus.emit("products.changed");
  return out;
}
export const lastLifecycle = () => kvGet("pipeline.last", null);

// ── inventory & supplier price monitoring ───────────────────

/** Listed / live products: supplier still has stock at a similar price? If not → alert, and request to take the listing off sale. */
export async function inventorySync() {
  const S = getPipelineSettings();
  const out = { checked: 0, alerts: [], paused: [] };
  for (const p of listProducts()) {
    if (!["listed", "testing", "winner"].includes(p.status) || !p.supplier?.vid) continue;
    out.checked++;
    let stock = null, variant = null;
    try {
      variant = (await productVariants(p.supplier.pid)).find((v) => v.vid === p.supplier.vid) ?? null;
      stock = await variantStock(p.supplier.vid);
    } catch (err) {
      out.alerts.push({ product: p.name, text: `CJ грешка: ${err.message}` });
      continue;
    }
    const problems = [];
    if (!variant) problems.push("вариантът вече не се предлага");
    if (stock && stock.total < S.minInventory) problems.push(`наличност ${stock.total} < ${S.minInventory}`);
    const drift = variant?.price > 0 ? ((variant.price - p.supplier.cost) / p.supplier.cost) * 100 : 0;
    if (drift > S.maxCostDriftPct) problems.push(`цената при CJ е +${drift.toFixed(1)}% (${p.supplier.cost} → ${variant.price})`);
    patchProductMeta(p.id, { supplierAlert: problems.length ? { at: Date.now(), problems } : null, stats: { ...(p.stats || {}), inventory: stock?.total ?? null, inventoryAt: Date.now() } });
    if (!problems.length) continue;
    out.alerts.push({ product: p.name, text: problems.join("; ") });
    const outOfStock = !variant || (stock && stock.total < S.minInventory);
    const sp = p.shopify ? getStoreProducts(p.shopify.storeId).find((x) => x.id === p.shopify.productId) : null;
    if (outOfStock && sp?.status === "ACTIVE") {
      const r = await requestAction("shopify.set_status", { storeId: p.shopify.storeId, productId: p.shopify.productId, productName: p.name, status: "DRAFT", reason: problems.join("; ") }, { trigger: "auto", requestedBy: "Inventory Sync", idemKey: `oos:${p.shopify.productId}:${new Date().toISOString().slice(0, 10)}` }).catch((e) => ({ status: "error", reason: e.message }));
      out.paused.push({ product: p.name, status: r.status });
    }
    const title = `Доставчик: ${p.name} — ${problems.join("; ")}`.slice(0, 160);
    if (!listTasks().some((x) => x.title === title && x.status !== "done")) addTask({ title, dept: "commerce", priority: outOfStock ? "high" : "normal", createdBy: "Inventory Sync" });
  }
  kvSet("inventory.last", { at: Date.now(), ...out });
  bus.emit("products.changed");
  return out;
}
export const lastInventory = () => kvGet("inventory.last", null);
