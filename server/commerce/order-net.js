// What one Shopify order really brings in, in the store currency. Shopify's total, subtotal and tax are the amounts
// BEFORE returns, and the refunded amount includes the VAT that goes back to the customer. So a refund takes back the
// same share of the net revenue, not its full amount: a fully refunded order is worth 0, not minus the VAT.

const keptShare = (o) => (o.total > 0 ? Math.max(0, 1 - (o.refunded || 0) / o.total) : 0);

/** Order revenue without VAT and after refunds. */
export const orderNet = (o) => (o.total - o.tax) * keptShare(o);

/**
 * The part of the order that belongs to some of its lines: their share, and their revenue without VAT, after discounts
 * and refunds. Line prices are list prices, so the discount comes from the subtotal.
 */
export function linesNet(o, lines) {
  const sum = (items) => items.reduce((a, li) => a + li.price * li.quantity, 0);
  // orders over 50 lines arrive incomplete: then the subtotal is the larger and better whole
  const whole = Math.max(sum(o.items), o.subtotal || 0);
  const share = whole > 0 ? sum(lines) / whole : 0;
  // stores that add tax on top (e.g. in the US) have a subtotal without tax
  const taxOnTop = o.tax > 0 && Math.abs(o.subtotal + (o.shipping || 0) + o.tax - o.total) < 0.02;
  const net = taxOnTop || !(o.total > 0) ? o.subtotal : (o.subtotal * (o.total - o.tax)) / o.total;
  return { share, revenue: net * share * keptShare(o) };
}
