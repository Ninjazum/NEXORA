import { valuePerPoint } from "./symbols.js";
export * from "./symbols.js";
export function positionSize({ symbol, entry, stopLoss, riskAmount, accountCurrency, rates }) {
  const vpp = valuePerPoint(symbol, entry, accountCurrency, rates);
  const distance = Math.abs(entry - stopLoss);
  if (!vpp || !distance) return { lots: 0, vpp, distance };
  // The epsilon absorbs float noise (0.0050000000000001 pips) so 0.1 lots does not become 0.09.
  const lots = Math.floor((riskAmount / (distance * vpp)) * 100 + 1e-6) / 100;
  return { lots, vpp, distance, riskAtLots: +(lots * distance * vpp).toFixed(2) };
}
