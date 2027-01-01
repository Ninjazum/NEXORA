// Contract specifications used for position sizing. Brokers differ — check yours and edit if needed.
// contractSize: units per 1.0 lot. Profit for 1 lot moving 1.0 in price = contractSize (in quote currency).
export const SYMBOLS = {
  EURUSD: { base: "EUR", quote: "USD", contractSize: 100000, pip: 0.0001, digits: 5 },
  GBPUSD: { base: "GBP", quote: "USD", contractSize: 100000, pip: 0.0001, digits: 5 },
  AUDUSD: { base: "AUD", quote: "USD", contractSize: 100000, pip: 0.0001, digits: 5 },
  NZDUSD: { base: "NZD", quote: "USD", contractSize: 100000, pip: 0.0001, digits: 5 },
  USDJPY: { base: "USD", quote: "JPY", contractSize: 100000, pip: 0.01, digits: 3 },
  USDCHF: { base: "USD", quote: "CHF", contractSize: 100000, pip: 0.0001, digits: 5 },
  USDCAD: { base: "USD", quote: "CAD", contractSize: 100000, pip: 0.0001, digits: 5 },
  EURJPY: { base: "EUR", quote: "JPY", contractSize: 100000, pip: 0.01, digits: 3 },
  GBPJPY: { base: "GBP", quote: "JPY", contractSize: 100000, pip: 0.01, digits: 3 },
  XAUUSD: { base: "XAU", quote: "USD", contractSize: 100, pip: 0.1, digits: 2 },
  XAGUSD: { base: "XAG", quote: "USD", contractSize: 5000, pip: 0.01, digits: 3 },
  US30: { base: "US30", quote: "USD", contractSize: 1, pip: 1, digits: 1 },
  NAS100: { base: "NAS100", quote: "USD", contractSize: 1, pip: 1, digits: 1 },
  SPX500: { base: "SPX500", quote: "USD", contractSize: 1, pip: 0.1, digits: 1 },
  GER40: { base: "GER40", quote: "EUR", contractSize: 1, pip: 1, digits: 1 },
  BTCUSD: { base: "BTC", quote: "USD", contractSize: 1, pip: 1, digits: 2 },
  ETHUSD: { base: "ETH", quote: "USD", contractSize: 1, pip: 0.1, digits: 2 },
};

/** Normalise TradingView tickers like "OANDA:EURUSD", "EURUSD.pro", "BTCUSDT". */
export function normalizeSymbol(raw) {
  let s = String(raw || "").toUpperCase().trim();
  if (s.includes(":")) s = s.split(":").pop();
  s = s.replace(/[^A-Z0-9]/g, "");
  if (SYMBOLS[s]) return s;
  for (const suffix of ["PRO", "RAW", "M", "C", "I", "ECN"]) {
    if (s.endsWith(suffix) && SYMBOLS[s.slice(0, -suffix.length)]) return s.slice(0, -suffix.length);
  }
  if (s.endsWith("USDT") && SYMBOLS[s.slice(0, -4) + "USD"]) return s.slice(0, -4) + "USD";
  return s;
}

/**
 * Account-currency value of a 1.0 price move for 1 lot.
 * Returns null when the conversion rate is unknown (e.g. EURGBP without a GBP rate).
 */
export function valuePerPoint(symbol, price, accountCurrency = "USD", rates = {}) {
  const spec = SYMBOLS[symbol];
  if (!spec) return null;
  if (spec.quote === accountCurrency) return spec.contractSize;
  if (spec.base === accountCurrency && price > 0) return spec.contractSize / price;
  // quote → account conversion from a known rate, e.g. EUR for GER40 via EURUSD
  const direct = rates[spec.quote + accountCurrency];
  if (direct) return spec.contractSize * direct;
  const inverse = rates[accountCurrency + spec.quote];
  if (inverse) return spec.contractSize / inverse;
  return null;
}
