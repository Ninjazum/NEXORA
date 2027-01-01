// Automated pricing rules: price = what reaches the target net margin after VAT, fees, ad cost and returns,
// rounded to a price ending, capped by competitor prices and by the maximum change per update.
// Deterministic — AI never sets prices.
import { z } from "zod";
import { kvGet, kvSet } from "../core/db.js";
import { calcProfit, listProducts, costsBase } from "./products.js";
import { BASE, convert } from "../core/money.js";
import { listStores } from "./shopify.js";
import { insightSettings } from "./insights.js";
import { getStoreProducts } from "./shopify.js";
import { listCompetitors, competitorCatalog } from "./competitors.js";

const Rules = z.object({
  targetMarginPct: z.number().min(0).max(80),
  vatPct: z.number().min(0).max(30), // VAT included in shop prices (BG: 20)
  ending: z.enum([".99", ".95", ".90", ".00"]),
  competitorCapPct: z.number().min(-50).max(200).nullable(), // never more than X% above the competitor median (null = off)
  minPrice: z.number().min(0),
  maxPrice: z.number().min(0),
  minDiffPct: z.number().min(0).max(50), // ignore changes smaller than this
});
const DEFAULT_RULES = { targetMarginPct: 25, vatPct: 20, ending: ".99", competitorCapPct: 15, minPrice: 9.99, maxPrice: 199, minDiffPct: 2 };

export const getPricingRules = () => ({ ...DEFAULT_RULES, ...kvGet("commerce.pricing", {}) });
export function setPricingRules(patch) {
  const next = Rules.parse({ ...getPricingRules(), ...patch });
  return kvSet("commerce.pricing", next);
}

const fees = () => {
  const s = insightSettings();
  return { paymentFeePct: s.paymentFeePct, paymentFeeFixed: s.paymentFeeFixed };
};

/** Full profit breakdown for a product at a given price, using the real supplier cost when linked. */
export function profitAt(product, price, rules = getPricingRules()) {
  const { cost, shipping: ship } = costsBase(product); // EUR, incl. currency conversion fee
  return calcProfit({ sellPrice: price, productCost: cost, shippingCost: ship, adCostPerSale: product.adCostPerSale || 0, returnRatePct: product.returnRatePct ?? 3, vatPct: rules.vatPct, ...fees() });
}

export function roundTo(price, ending) {
  const cents = { ".99": 0.99, ".95": 0.95, ".90": 0.9, ".00": 0 }[ending];
  const whole = Math.floor(price);
  let p = whole + cents;
  if (p < price - 1e-9) p += 1; // always round UP so the margin target still holds
  return +p.toFixed(2);
}

/** Lowest price that reaches the target margin (margin rises monotonically with price → bisection). */
export function priceForMargin(product, marginPct, rules = getPricingRules()) {
  let lo = 0.5, hi = 5000;
  if (profitAt(product, hi, rules).marginPct < marginPct) return null;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (profitAt(product, mid, rules).marginPct >= marginPct) hi = mid;
    else lo = mid;
  }
  return hi;
}

const words = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9а-я\s]/gi, " ").split(/\s+/).filter((w) => w.length > 2);

/** Median price of competitor products that share ≥2 words with the product name. */
export function competitorPrice(product) {
  const mine = new Set(words(`${product.name} ${product.supplier?.name || ""}`));
  const prices = [];
  for (const s of listCompetitors()) {
    for (const p of competitorCatalog(s.id)) {
      const shared = words(p.title).filter((w) => mine.has(w)).length;
      if (shared >= 2 && p.price > 0) prices.push(p.price);
    }
  }
  if (!prices.length) return null;
  prices.sort((a, b) => a - b);
  return { median: prices[Math.floor(prices.length / 2)], count: prices.length };
}

/** The price the rules want, with an explanation. */
export function suggestPrice(product, rules = getPricingRules(), { competitor = competitorPrice(product) } = {}) {
  const notes = [];
  const raw = priceForMargin(product, rules.targetMarginPct, rules);
  if (raw == null) return { price: null, notes: ["целевият марж е непостижим при тези разходи"] };
  let price = roundTo(raw, rules.ending);
  notes.push(`${rules.targetMarginPct}% марж → ${price}`);
  if (competitor && rules.competitorCapPct != null) {
    const cap = competitor.median * (1 + rules.competitorCapPct / 100);
    if (price > cap) {
      const capped = roundTo(Math.max(0, cap - 1), rules.ending);
      notes.push(`таван по конкуренцията (медиана ${competitor.median} от ${competitor.count}) → ${capped}`);
      price = capped;
    }
  }
  if (price < rules.minPrice) {
    price = roundTo(rules.minPrice, rules.ending);
    notes.push(`минимална цена ${price}`);
  }
  if (price > rules.maxPrice) {
    price = rules.maxPrice;
    notes.push(`максимална цена ${price}`);
  }
  const p = profitAt(product, price, rules);
  return { price, marginPct: p.marginPct, profit: p.profit, competitor, notes };
}

/** Every Shopify-linked product: current price vs the rules. Prices are computed in EUR and shown in the store's currency. */
export function pricingPlan(rules = getPricingRules()) {
  const out = [];
  const stores = new Map(listStores().map((s) => [s.id, s]));
  for (const product of listProducts()) {
    const link = product.shopify;
    if (!link?.storeId || !link.variantId) continue;
    const cur = stores.get(link.storeId)?.currency || BASE;
    const sp = getStoreProducts(link.storeId).find((x) => x.id === link.productId);
    const currentStore = sp?.variants.find((v) => v.id === link.variantId)?.price ?? null;
    let row;
    try {
      const currentBase = currentStore != null ? convert(currentStore, cur, BASE) : product.sellPrice;
      const s = suggestPrice(product, rules);
      const suggestedStore = s.price == null ? null : cur === BASE ? s.price : roundTo(convert(s.price, BASE, cur), rules.ending);
      const current = currentStore ?? convert(product.sellPrice, BASE, cur);
      const changePct = suggestedStore != null && current ? +(((suggestedStore - current) / current) * 100).toFixed(1) : null;
      const c = costsBase(product);
      row = {
        currency: cur,
        cost: +(c.cost + c.shipping).toFixed(2),
        current,
        currentMargin: profitAt(product, currentBase, rules).marginPct,
        suggested: suggestedStore,
        suggestedMargin: s.marginPct ?? null,
        changePct,
        competitor: s.competitor,
        notes: [...s.notes, ...(cur !== BASE ? [`магазинът е в ${cur}: цената е превалутирана`] : [])],
        action: suggestedStore != null && Math.abs(changePct) >= rules.minDiffPct,
      };
    } catch (err) {
      row = { currency: cur, cost: null, current: currentStore, currentMargin: null, suggested: null, suggestedMargin: null, changePct: null, competitor: null, notes: [err.message], action: false };
    }
    out.push({ productId: product.id, name: product.name, storeId: link.storeId, shopifyProductId: link.productId, variantId: link.variantId, shopifyStatus: sp?.status ?? null, ...row });
  }
  return out;
}
