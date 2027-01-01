// What a trade really costs, per market. Every backtest, validation and paper trade uses these numbers, so a strategy
// that only works with free fills is rejected before it trades.
// perSideBps: commission + half the spread + slippage on each fill. carryBpsPerDay: swap or funding for a day held.
// 1 bp = 0.01 % of the price. The defaults are assumptions for a typical retail account; set your broker's own numbers.
import { z } from "zod";
import { kvGet, kvSet } from "../core/db.js";
import { SYMBOLS } from "./symbols.js";
import { quoteStates } from "./data-quality.js";

const DEFAULTS = {
  crypto: { perSideBps: 7, carryBpsPerDay: 3 },
  fx: { perSideBps: 1, carryBpsPerDay: 0.7 },
  metal: { perSideBps: 2, carryBpsPerDay: 1.5 },
  index: { perSideBps: 1.5, carryBpsPerDay: 1.5 },
};
const Cost = z.object({ perSideBps: z.number().min(0).max(200), carryBpsPerDay: z.number().min(0).max(100) });

export function marketClass(symbol) {
  if (/^XA[UG]|^PAXG/.test(symbol)) return "metal";
  if (/USDT$/.test(symbol) || /^(BTC|ETH|SOL|BNB|XRP|ADA|LTC|DOGE|LINK|AVAX)/.test(symbol)) return "crypto";
  if (/^[A-Z]{6}$/.test(symbol)) return "fx";
  return SYMBOLS[symbol] ? "index" : null;
}

/** Costs of a market, or null when the market is unknown (then the strategy's own flat costR applies). */
export function costModel(symbol) {
  const kind = symbol && marketClass(symbol);
  if (!kind) return null;
  const own = kvGet("trading.costs", {})[symbol];
  if (own) return { ...own, source: "твои" };
  // a broker spread that is wider than the assumption wins
  const spread = quoteStates().find((q) => q.symbol === symbol)?.typicalBp;
  const base = DEFAULTS[kind];
  return spread / 2 > base.perSideBps ? { ...base, perSideBps: +(spread / 2).toFixed(2), source: "спред на брокера" } : { ...base, source: "по подразбиране" };
}

/** Set your broker's costs for a market, or null to go back to the defaults. */
export function setCosts(symbol, cost) {
  if (!marketClass(symbol)) throw new Error(`Непознат пазар ${symbol}.`);
  const all = { ...kvGet("trading.costs", {}) };
  if (cost) all[symbol] = Cost.parse({ perSideBps: Number(cost.perSideBps), carryBpsPerDay: Number(cost.carryBpsPerDay) });
  else delete all[symbol];
  kvSet("trading.costs", all);
  return costModel(symbol);
}

/** The same costs made x times worse, for stress tests. */
export const stressCosts = (costs, x) => costs && { ...costs, perSideBps: costs.perSideBps * x, carryBpsPerDay: costs.carryBpsPerDay * x };
