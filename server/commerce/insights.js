// Real profit analytics: Shopify orders − product cost − shipping − payment fees − ad spend.
import crypto from "node:crypto";
import { z } from "zod";
import { jsonFile } from "../jsonfile.js";
import { allOrders } from "./shopify.js";
import { listProducts, costsBase } from "./products.js";
import { toBaseSafe, BASE } from "../core/money.js";

const db = jsonFile("commerce-insights.json", { adSpend: [], settings: { paymentFeePct: 2.9, paymentFeeFixed: 0.3 } });

export const insightSettings = () => db.get().settings;
export function setInsightSettings(patch) {
  const s = db.get().settings;
  if (patch.paymentFeePct !== undefined) s.paymentFeePct = Math.max(0, Math.min(20, Number(patch.paymentFeePct) || 0));
  if (patch.paymentFeeFixed !== undefined) s.paymentFeeFixed = Math.max(0, Math.min(5, Number(patch.paymentFeeFixed) || 0));
  db.save();
  return s;
}

const AdSpend = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  platform: z.enum(["meta", "tiktok", "google", "pinterest", "snapchat", "other"]),
  amount: z.number().positive().max(1e6),
  productId: z.string().optional().nullable(),
  note: z.string().max(200).optional().default(""),
});

export const listAdSpend = () => [...db.get().adSpend].sort((a, b) => b.date.localeCompare(a.date));
export function addAdSpend(raw) {
  const e = { id: crypto.randomUUID().slice(0, 8), ...AdSpend.parse(raw), createdAt: Date.now() };
  db.get().adSpend.push(e);
  db.save();
  return e;
}
/** Ad spend synced from Meta / TikTok: one entry per day, platform and product (replaced on every sync). */
export function upsertSyncedAdSpend(date, platform, amount, productId = null) {
  const list = db.get().adSpend;
  const i = list.findIndex((x) => x.synced && x.date === date && x.platform === platform && (x.productId ?? null) === productId);
  if (!(amount > 0)) {
    if (i >= 0) list.splice(i, 1);
  } else if (i >= 0) list[i].amount = +amount.toFixed(2);
  else list.push({ id: crypto.randomUUID().slice(0, 8), date, platform, amount: +amount.toFixed(2), productId, note: "синхронизирано от рекламния акаунт", synced: true, createdAt: Date.now() });
  db.save();
}

export function deleteAdSpend(id) {
  db.get().adSpend = db.get().adSpend.filter((x) => x.id !== id);
  db.save();
}

/** Unit cost (product + shipping) for an order line, via the link Research ↔ Shopify ↔ supplier. */
function unitCostResolver() {
  const byShopify = new Map();
  const bySku = new Map();
  for (const p of listProducts()) {
    let cost;
    try {
      const c = costsBase(p); // EUR incl. conversion fee
      cost = (c.cost || 0) + (c.shipping || 0);
    } catch {
      cost = (p.supplier?.cost ?? p.supplierCost ?? 0) + (p.supplier?.shipping ?? p.shippingCost ?? 0);
    }
    const entry = { cost, productId: p.id, name: p.name };
    if (p.shopify?.productId) byShopify.set(p.shopify.productId, entry);
    if (p.shopify?.variantId) byShopify.set(p.shopify.variantId, entry);
    if (p.shopify?.sku) bySku.set(p.shopify.sku, entry);
    if (p.supplier?.sku) bySku.set(p.supplier.sku, entry);
  }
  return (li) => byShopify.get(li.variantId) || byShopify.get(li.productId) || (li.sku && bySku.get(li.sku)) || null;
}

const day = (iso) => String(iso).slice(0, 10);

export function profitReport({ days = 30 } = {}) {
  const s = db.get().settings;
  const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  const resolve = unitCostResolver();
  const orders = allOrders().filter((o) => day(o.createdAt) >= since && !o.cancelled);
  const daily = new Map();
  const products = new Map();
  const D = (d) => {
    if (!daily.has(d)) daily.set(d, { date: d, orders: 0, revenue: 0, cogs: 0, fees: 0, ads: 0 });
    return daily.get(d);
  };
  let revenue = 0, cogs = 0, fees = 0, unknownLines = 0, units = 0, fxMissing = 0;
  const currencies = new Set();
  const eur = (v, cur) => {
    const r = toBaseSafe(v, cur);
    if (!r.ok) fxMissing++;
    return r.value;
  };
  for (const o of orders) {
    currencies.add(o.currency);
    // everything in EUR: revenue converted from the store currency, costs from the supplier currency
    const net = eur(o.total - o.tax - o.refunded, o.currency); // VAT is not your money
    const fee = o.total > 0 ? eur((o.total * s.paymentFeePct) / 100, o.currency) + s.paymentFeeFixed : 0;
    let c = 0;
    for (const li of o.items) {
      units += li.quantity;
      const r = resolve(li);
      const key = r?.productId || li.productId || li.title;
      if (!products.has(key)) products.set(key, { key, name: r?.name || li.title, units: 0, revenue: 0, cogs: 0, costKnown: Boolean(r) });
      const p = products.get(key);
      p.units += li.quantity;
      p.revenue += eur(li.price * li.quantity, o.currency);
      if (r) {
        c += r.cost * li.quantity;
        p.cogs += r.cost * li.quantity;
      } else unknownLines++;
    }
    revenue += net;
    cogs += c;
    fees += fee;
    const d = D(day(o.createdAt));
    d.orders++;
    d.revenue += net;
    d.cogs += c;
    d.fees += fee;
  }
  let ads = 0;
  for (const a of db.get().adSpend) {
    if (a.date < since) continue;
    ads += a.amount;
    D(a.date).ads += a.amount;
  }
  const r2 = (x) => Math.round(x * 100) / 100;
  const profit = revenue - cogs - fees - ads;
  return {
    days,
    currency: BASE,
    storeCurrencies: [...currencies],
    fxMissing, // amounts that could not be converted (no exchange rate): the report is then approximate
    orders: orders.length,
    units,
    revenue: r2(revenue),
    cogs: r2(cogs),
    fees: r2(fees),
    adSpend: r2(ads),
    profit: r2(profit),
    marginPct: revenue ? r2((profit / revenue) * 100) : 0,
    aov: orders.length ? r2(revenue / orders.length) : 0,
    roas: ads ? r2(revenue / ads) : null,
    breakEvenRoas: revenue - cogs - fees > 0 ? r2(revenue / (revenue - cogs - fees)) : null,
    unknownCostLines: unknownLines,
    unfulfilled: allOrders().filter((o) => !o.cancelled && /UNFULFILLED|PARTIALLY/.test(o.fulfillment || "")).length,
    daily: [...daily.values()].sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({ ...d, revenue: r2(d.revenue), profit: r2(d.revenue - d.cogs - d.fees - d.ads), ads: r2(d.ads) })),
    products: [...products.values()].map((p) => ({ ...p, revenue: r2(p.revenue), cogs: r2(p.cogs), gross: r2(p.revenue - p.cogs) })).sort((a, b) => b.revenue - a.revenue),
  };
}

/**
 * Real economics of one product since a moment (its test start), in EUR:
 * revenue without VAT and minus refunds, supplier cost (converted), payment fees, the product's synced ad spend,
 * returned units. This is what decides "winner" — not just the number of orders.
 */
export function productEconomics(product, since, { returnsForOrder = null } = {}) {
  const s = db.get().settings;
  const ids = new Set([product.shopify?.productId, product.shopify?.variantId].filter(Boolean));
  let orders = 0, units = 0, revenue = 0, cogs = 0, fees = 0, returnedUnits = 0, fxMissing = 0;
  let unitCost = 0;
  try {
    const c = costsBase(product);
    unitCost = (c.cost || 0) + (c.shipping || 0);
  } catch {
    fxMissing++;
  }
  const eur = (v, cur) => {
    const r = toBaseSafe(v, cur);
    if (!r.ok) fxMissing++;
    return r.value;
  };
  for (const o of allOrders()) {
    if (o.cancelled || Date.parse(o.createdAt) < since) continue;
    const lines = o.items.filter((li) => ids.has(li.productId) || ids.has(li.variantId));
    if (!lines.length) continue;
    orders++;
    const gross = lines.reduce((a, li) => a + li.price * li.quantity, 0);
    const share = o.subtotal > 0 ? gross / o.subtotal : 1;
    const netFactor = o.total > 0 ? (o.total - o.tax) / o.total : 1; // prices include VAT
    revenue += eur(gross * netFactor - o.refunded * share, o.currency);
    fees += o.total > 0 ? eur(((o.total * s.paymentFeePct) / 100) * share, o.currency) + s.paymentFeeFixed * share : 0;
    for (const li of lines) {
      units += li.quantity;
      cogs += unitCost * li.quantity;
    }
    if (returnsForOrder) for (const r of returnsForOrder(o.id).filter((x) => !["rejected", "closed"].includes(x.status))) for (const it of r.items) if (lines.some((li) => li.id === it.lineItemId)) returnedUnits += it.quantity;
  }
  const sinceDay = new Date(since).toLocaleDateString("sv-SE");
  const ads = db.get().adSpend.filter((a) => a.productId === product.id && a.date >= sinceDay).reduce((a, x) => a + x.amount, 0);
  const r2 = (x) => Math.round(x * 100) / 100;
  const profit = revenue - cogs - fees - ads;
  return { currency: BASE, orders, units, revenue: r2(revenue), cogs: r2(cogs), fees: r2(fees), adSpend: r2(ads), profit: r2(profit), roas: ads ? r2(revenue / ads) : null, returnRatePct: units ? r2((returnedUnits / units) * 100) : 0, returnedUnits, fxMissing };
}
