// Product Intelligence: where every number of a product comes from.
// Each metric is "measured" (from an API or your own orders), "estimated" (AI or a competitor-store trend — labelled),
// "assumption" (a planning default, never presented as data) or "unknown". Unknown stays unknown: it is never replaced
// by an average. Confidence = how much of the score rests on measured data.
import { productEconomics } from "./insights.js";
import { listReturns } from "./returns.js";
import { SCORE_WEIGHTS } from "./products.js";

const QUALITY = { measured: 1, manual: 0.8, estimated: 0.5, assumption: 0, unknown: 0 };
const LABEL = { measured: "измерено", manual: "въведено от теб", estimated: "оценка", assumption: "допускане", unknown: "неизвестно" };

/** Evidence for one product. own: { orders, returnRatePct, cpa } from its real orders (null when too few). */
export function productEvidence(p, { minOrders = 10, now = Date.now() } = {}) {
  const est = new Set(p.estimated || []);
  const hunter = p.source === "hunter";
  const fromAi = Boolean(p.ai);
  const ev = {};
  const put = (k, status, source, value = p[k]) => (ev[k] = { value: status === "unknown" ? null : value ?? null, status, label: LABEL[status], source });

  // supplier side: CJ answers with real prices, freight and delivery times
  if (p.supplier?.source === "cj") {
    put("supplierCost", "measured", `CJ API · ${p.supplier.linkedAt ? new Date(p.supplier.linkedAt).toLocaleDateString("bg-BG") : ""}`.trim());
    put("shippingDays", "measured", `CJ доставка: ${p.supplier.logistic || "—"}`);
  } else {
    put("supplierCost", "manual", "въведено ръчно");
    put("shippingDays", "manual", "въведено ръчно");
  }

  // market side
  const trend = p.hunter?.trend;
  for (const k of ["demand", "competition"]) {
    if (p[k] == null) put(k, "unknown", "няма данни");
    else if (trend && !est.has(k)) put(k, "estimated", "конкурентни магазини пускат подобни продукти (Shopify каталози)");
    else if (est.has(k) || (fromAi && p.ai?.[k] != null)) put(k, "estimated", fromAi ? "AI оценка (без пазарни данни)" : "оценка");
    else put(k, hunter ? "unknown" : "manual", hunter ? "няма данни" : "въведено от теб");
  }
  if (p.wowFactor == null) put("wowFactor", "unknown", "няма данни");
  else put("wowFactor", est.has("wowFactor") || fromAi ? "estimated" : "manual", est.has("wowFactor") || fromAi ? "AI оценка" : "въведено от теб");
  if (p.supplierRating == null) put("supplierRating", "unknown", "CJ API не дава рейтинг");
  else put("supplierRating", est.has("supplierRating") ? "estimated" : "manual", est.has("supplierRating") ? "оценка" : "въведено от теб");

  // own sales: real return rate and cost per acquisition replace the planning assumptions
  let own = null;
  if (p.shopify) {
    try {
      const since = p.testingSince || p.createdAt || 0;
      const e = productEconomics(p, since, { returnsForOrder: (oid) => listReturns().filter((r) => r.orderId === oid) });
      own = { orders: e.orders, returnRatePct: e.returnRatePct, cpa: e.orders ? +(e.adSpend / e.orders).toFixed(2) : null, adSpend: e.adSpend };
    } catch {
      own = null;
    }
  }
  if (own && own.orders >= minOrders) put("returnRatePct", "measured", `твоите ${own.orders} поръчки`, own.returnRatePct);
  else put("returnRatePct", hunter || p.assumptions?.returnRatePct ? "assumption" : "manual", hunter || p.assumptions?.returnRatePct ? `допускане за плана${own ? ` (${own.orders}/${minOrders} поръчки)` : ""}` : "въведено от теб");
  if (own && own.orders >= minOrders && own.adSpend > 0) put("adCostPerSale", "measured", `реклама ${own.adSpend} € / ${own.orders} поръчки`, own.cpa);
  else put("adCostPerSale", hunter || p.assumptions?.adCostPerSale ? "assumption" : "manual", hunter || p.assumptions?.adCostPerSale ? "допускане: 25% от цената" : "въведено от теб");

  // confidence: weight of each score input × the quality of its source
  const parts = {
    demand: [SCORE_WEIGHTS.demand, ev.demand.status],
    adPotential: [SCORE_WEIGHTS.adPotential, ev.wowFactor.status],
    competition: [SCORE_WEIGHTS.competition, ev.competition.status],
    // margin depends on supplier cost (measured) and on the ad cost and returns (often assumptions)
    margin: [SCORE_WEIGHTS.margin, ev.adCostPerSale.status === "assumption" || ev.returnRatePct.status === "assumption" ? "estimated" : ev.supplierCost.status],
    supplier: [SCORE_WEIGHTS.supplier, ev.supplierRating.status === "unknown" ? "estimated" : ev.shippingDays.status],
  };
  const confidence = Math.round(Object.values(parts).reduce((a, [w, st]) => a + w * QUALITY[st], 0) * 100);
  const counts = {};
  for (const e of Object.values(ev)) counts[e.status] = (counts[e.status] || 0) + 1;
  return { confidence, counts, metrics: ev, own, history: (p.priceHistory || []).slice(-30), at: now };
}
