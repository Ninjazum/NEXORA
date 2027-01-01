import crypto from "node:crypto";
import { z } from "zod";
import { jsonFile } from "../jsonfile.js";
import { supplierToBase } from "../core/money.js";

// ── profit calculator ────────────────────────────────────────

export const ProfitInput = z.object({
  sellPrice: z.number().min(0),
  productCost: z.number().min(0),
  shippingCost: z.number().min(0).default(0),
  adCostPerSale: z.number().min(0).default(0), // CPA
  paymentFeePct: z.number().min(0).max(30).default(2.9),
  paymentFeeFixed: z.number().min(0).default(0.3),
  platformFeePct: z.number().min(0).max(30).default(0),
  returnRatePct: z.number().min(0).max(100).default(3),
  vatPct: z.number().min(0).max(50).default(0), // VAT included in the sell price
  ordersPerDay: z.number().min(0).default(10),
});

/** Real profit per order after VAT, fees, ads and returns, plus break-even ad metrics. */
export function calcProfit(raw) {
  const i = ProfitInput.parse(raw);
  const netRevenue = i.sellPrice / (1 + i.vatPct / 100);
  const vat = i.sellPrice - netRevenue;
  const paymentFees = (i.sellPrice * i.paymentFeePct) / 100 + i.paymentFeeFixed;
  const platformFees = (i.sellPrice * i.platformFeePct) / 100;
  // A returned order loses the shipping both ways and usually the product; revenue is refunded.
  const returnsCost = (i.returnRatePct / 100) * (netRevenue + i.shippingCost);
  const costsBeforeAds = i.productCost + i.shippingCost + paymentFees + platformFees + returnsCost;
  const profitBeforeAds = netRevenue - costsBeforeAds;
  const profit = profitBeforeAds - i.adCostPerSale;
  const r2 = (x) => Math.round(x * 100) / 100;
  return {
    netRevenue: r2(netRevenue),
    vat: r2(vat),
    paymentFees: r2(paymentFees),
    platformFees: r2(platformFees),
    returnsCost: r2(returnsCost),
    totalCosts: r2(costsBeforeAds + i.adCostPerSale),
    profitBeforeAds: r2(profitBeforeAds),
    profit: r2(profit),
    marginPct: netRevenue ? r2((profit / netRevenue) * 100) : 0,
    markup: i.productCost ? r2(i.sellPrice / i.productCost) : null,
    breakEvenCpa: r2(Math.max(0, profitBeforeAds)),
    breakEvenRoas: profitBeforeAds > 0 ? r2(i.sellPrice / profitBeforeAds) : null,
    daily: { orders: i.ordersPerDay, revenue: r2(i.sellPrice * i.ordersPerDay), profit: r2(profit * i.ordersPerDay) },
    monthly: { revenue: r2(i.sellPrice * i.ordersPerDay * 30), profit: r2(profit * i.ordersPerDay * 30) },
  };
}

// ── opportunity score ────────────────────────────────────────

export const ProductInput = z.object({
  name: z.string().min(1).max(120),
  category: z.string().max(60).optional().default(""),
  url: z.string().max(500).optional().default(""),
  notes: z.string().max(1500).optional().default(""),
  supplierCost: z.number().min(0),
  shippingCost: z.number().min(0).default(0),
  sellPrice: z.number().min(0),
  adCostPerSale: z.number().min(0).default(0),
  // null = unknown. Unknown is never replaced by an average: it lowers the coverage of the score instead.
  demand: z.number().min(0).max(100).nullable().default(null), // search / social demand
  competition: z.number().min(0).max(100).nullable().default(null), // 100 = saturated
  wowFactor: z.number().min(0).max(100).nullable().default(null), // how well it sells in a short video ad
  supplierRating: z.number().min(0).max(5).nullable().default(null),
  shippingDays: z.number().min(0).max(90),
  returnRatePct: z.number().min(0).max(100).default(3),
});

export const SCORE_WEIGHTS = { demand: 0.25, margin: 0.25, adPotential: 0.2, competition: 0.15, supplier: 0.15 };

const clamp = (x) => Math.max(0, Math.min(100, Math.round(x)));

export function scoreProduct(raw) {
  const p = ProductInput.parse(raw);
  const profit = calcProfit({
    sellPrice: p.sellPrice,
    productCost: p.supplierCost,
    shippingCost: p.shippingCost,
    adCostPerSale: p.adCostPerSale,
    returnRatePct: p.returnRatePct,
  });
  // 35 %+ net margin after ads scores 100; break-even scores 0.
  const margin = clamp((profit.marginPct / 35) * 100);
  const shippingScore = p.shippingDays <= 5 ? 100 : p.shippingDays >= 30 ? 10 : 100 - ((p.shippingDays - 5) / 25) * 90;
  const supplier = p.supplierRating == null ? clamp(shippingScore) : clamp(((p.supplierRating / 5) * 100) * 0.6 + shippingScore * 0.4);
  const sub = { demand: p.demand == null ? null : clamp(p.demand), margin, adPotential: p.wowFactor == null ? null : clamp(p.wowFactor), competition: p.competition == null ? null : clamp(100 - p.competition), supplier };
  // the score is the weighted average of what is KNOWN; coverage says how much of the model that is
  const known = Object.entries(SCORE_WEIGHTS).filter(([k]) => sub[k] != null);
  const coverage = known.reduce((s, [, w]) => s + w, 0);
  const total = clamp(known.reduce((s, [k, w]) => s + sub[k] * w, 0) / (coverage || 1));
  const unknown = ["demand", "competition", "wowFactor", "supplierRating"].filter((k) => p[k] == null);
  const verdict = profit.profit <= 0 ? "skip" : coverage < 0.6 ? "unknown" : total >= 80 ? "strong" : total >= 65 ? "test" : total >= 50 ? "risky" : "skip";
  const flags = [];
  if (profit.profit <= 0) flags.push("Губи пари на всяка поръчка при този рекламен разход.");
  if (p.sellPrice < p.supplierCost * 2.5) flags.push("Надценката е под 2.5× — малко място за реклама.");
  if (p.shippingDays > 15) flags.push("Дълга доставка → повече откази и рекламации.");
  if (p.competition > 80) flags.push("Пазарът изглежда наситен.");
  if (p.supplierRating != null && p.supplierRating < 4) flags.push("Нисък рейтинг на доставчика.");
  if (unknown.length) flags.push(`Неизвестно: ${unknown.map((k) => ({ demand: "търсене", competition: "конкуренция", wowFactor: "рекламен потенциал", supplierRating: "рейтинг на доставчика" })[k]).join(", ")} — оценката стъпва на ${Math.round(coverage * 100)}% от модела.`);
  return { score: total, verdict, subscores: sub, profit, flags, coverage: Math.round(coverage * 100), unknown };
}

// ── product store ────────────────────────────────────────────

const store = jsonFile("products.json", { items: [] });
export const listProducts = () => store.get().items;

export function upsertProduct(raw, { id, ai } = {}) {
  const input = ProductInput.parse(raw);
  const result = scoreProduct(input);
  const items = store.get().items;
  let item = id && items.find((x) => x.id === id);
  if (item) {
    if (item.supplierCost !== input.supplierCost || item.sellPrice !== input.sellPrice) trackPrice(item, input);
    Object.assign(item, input, result, { updatedAt: Date.now() }, ai ? { ai } : {});
  }
  else {
    item = { id: crypto.randomUUID().slice(0, 8), ...input, ...result, ai: ai ?? null, status: "research", createdAt: Date.now(), updatedAt: Date.now() };
    items.push(item);
  }
  store.save();
  return item;
}

export function patchProduct(id, patch) {
  const item = store.get().items.find((x) => x.id === id);
  if (!item) throw new Error("Няма такъв продукт.");
  if (patch.status) item.status = z.enum(STAGES).parse(patch.status);
  if (patch.copy) item.copy = patch.copy;
  if (patch.shopify !== undefined) item.shopify = patch.shopify;
  if (patch.supplier !== undefined) {
    item.supplier = patch.supplier;
    // A linked supplier gives real numbers: use them for cost, shipping and delivery time, then re-score.
    if (patch.supplier) {
      // supplier prices are in the supplier's currency (CJ: USD) → product economics are in EUR
      item.supplier.currency ||= "USD";
      let cost = patch.supplier.cost, ship = patch.supplier.shipping;
      try {
        if (cost != null) cost = +supplierToBase(cost, item.supplier.currency).toFixed(2);
        if (ship != null) ship = +supplierToBase(ship, item.supplier.currency).toFixed(2);
        item.fxMissing = false;
      } catch {
        item.fxMissing = true; // no exchange rate yet: raw numbers, flagged
      }
      const next = { ...item, supplierCost: cost ?? item.supplierCost, shippingCost: ship ?? item.shippingCost, shippingDays: patch.supplier.maxDays ?? item.shippingDays };
      if (next.supplierCost !== item.supplierCost) trackPrice(item, next);
      Object.assign(item, ProductInput.parse(pick(next)), scoreProduct(pick(next)));
    }
  }
  item.updatedAt = Date.now();
  store.save();
  return item;
}

/** Supplier cost and sell price history (for drift and margin history). */
function trackPrice(item, next) {
  item.priceHistory = [...(item.priceHistory || []), { at: Date.now(), supplierCost: next.supplierCost, sellPrice: next.sellPrice }].slice(-60);
}

const pick = (o) => Object.fromEntries(Object.keys(ProductInput.shape).filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

/** Lifecycle: research → candidate (supplier validated) → listed (Shopify draft) → testing (live) → winner | dropped. */
export const STAGES = ["research", "candidate", "listed", "testing", "winner", "dropped"];

/** Internal pipeline fields (supplier checks, history, hunter metadata). Not user-editable product data. */
export function patchProductMeta(id, meta, event = null) {
  const item = store.get().items.find((x) => x.id === id);
  if (!item) throw new Error("Няма такъв продукт.");
  for (const k of ["supplierCheck", "source", "hunter", "testingSince", "suggestion", "supplierAlert", "estimated", "stats", "assumptions"]) if (meta[k] !== undefined) item[k] = meta[k];
  if (meta.status && meta.status !== item.status) {
    item.status = z.enum(STAGES).parse(meta.status);
    event ||= `етап → ${item.status}`;
  }
  if (event) {
    item.history = [...(item.history || []), { at: Date.now(), text: String(event).slice(0, 200) }].slice(-40);
  }
  item.updatedAt = Date.now();
  store.save();
  return item;
}

/** Supplier cost and shipping of one unit in EUR (converted live from the supplier currency, incl. conversion fee). */
export function costsBase(product) {
  const s = product.supplier;
  if (!s) return { cost: product.supplierCost, shipping: product.shippingCost, converted: false };
  const cur = s.currency || "USD";
  return { cost: supplierToBase(s.cost ?? product.supplierCost, cur), shipping: supplierToBase(s.shipping ?? product.shippingCost, cur), converted: cur !== "EUR" };
}

export function deleteProduct(id) {
  const st = store.get();
  st.items = st.items.filter((x) => x.id !== id);
  store.save();
}
