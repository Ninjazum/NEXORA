import { z } from "zod";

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
