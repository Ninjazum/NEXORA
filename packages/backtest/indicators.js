// Indicator series. Every function returns an array aligned with the input (NaN during warm-up).

export function sma(values, n) {
  const out = new Array(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

export function ema(values, n) {
  const out = new Array(values.length).fill(NaN);
  const k = 2 / (n + 1);
  let prev = NaN;
  let seed = 0;
  for (let i = 0; i < values.length; i++) {
    if (i < n - 1) { seed += values[i]; continue; }
    if (i === n - 1) { prev = (seed + values[i]) / n; out[i] = prev; continue; }
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

// no movement at all is neutral (50), not overbought
const strength = (gain, loss) => (loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss));

/** Wilder's RSI */
export function rsi(values, n = 14) {
  const out = new Array(values.length).fill(NaN);
  let gain = 0, loss = 0;
  for (let i = 1; i < values.length; i++) {
    const ch = values[i] - values[i - 1];
    const g = Math.max(0, ch), l = Math.max(0, -ch);
    if (i <= n) {
      gain += g; loss += l;
      if (i === n) { gain /= n; loss /= n; out[i] = strength(gain, loss); }
    } else {
      gain = (gain * (n - 1) + g) / n;
      loss = (loss * (n - 1) + l) / n;
      out[i] = strength(gain, loss);
    }
  }
  return out;
}

/** Wilder's ATR */
export function atr(candles, n = 14) {
  const out = new Array(candles.length).fill(NaN);
  let prev = NaN, sum = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const tr = i === 0 ? c.h - c.l : Math.max(c.h - c.l, Math.abs(c.h - candles[i - 1].c), Math.abs(c.l - candles[i - 1].c));
    if (i < n) { sum += tr; if (i === n - 1) { prev = sum / n; out[i] = prev; } }
    else { prev = (prev * (n - 1) + tr) / n; out[i] = prev; }
  }
  return out;
}

/** Extreme of the PREVIOUS n values for every bar (monotonic queue: one pass whatever n is). */
function rollingExtreme(values, n, better) {
  const out = new Array(values.length).fill(NaN);
  const queue = new Int32Array(values.length);
  let head = 0, tail = 0;
  for (let i = 0; i < values.length; i++) {
    if (i >= n) {
      while (head < tail && queue[head] < i - n) head++;
      out[i] = values[queue[head]];
    }
    while (head < tail && !better(values[queue[tail - 1]], values[i])) tail--;
    queue[tail++] = i;
  }
  return out;
}

/** Highest high of the PREVIOUS n bars (excludes the current bar, so breakouts are testable). */
export const highest = (candles, n) => rollingExtreme(candles.map((c) => c.h), n, (a, b) => a > b);

/** Lowest low of the PREVIOUS n bars. */
export const lowest = (candles, n) => rollingExtreme(candles.map((c) => c.l), n, (a, b) => a < b);

/** Wilder's ADX (trend strength 0-100; > 25 trending, < 20 ranging). */
export function adx(candles, n = 14) {
  const len = candles.length;
  const out = new Array(len).fill(NaN);
  if (len < n * 2 + 1) return out;
  let trS = 0, pS = 0, mS = 0, dxSum = 0, prevAdx = NaN;
  for (let i = 1; i < len; i++) {
    const c = candles[i], p = candles[i - 1];
    const up = c.h - p.h, down = p.l - c.l;
    const pdm = up > down && up > 0 ? up : 0;
    const mdm = down > up && down > 0 ? down : 0;
    const tr = Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
    if (i <= n) {
      trS += tr; pS += pdm; mS += mdm;
      if (i < n) continue;
    } else {
      trS = trS - trS / n + tr;
      pS = pS - pS / n + pdm;
      mS = mS - mS / n + mdm;
    }
    const pdi = trS ? (100 * pS) / trS : 0, mdi = trS ? (100 * mS) / trS : 0;
    const dx = pdi + mdi ? (100 * Math.abs(pdi - mdi)) / (pdi + mdi) : 0;
    if (i < 2 * n) { dxSum += dx; if (i === 2 * n - 1) { prevAdx = dxSum / n; out[i] = prevAdx; } continue; }
    prevAdx = (prevAdx * (n - 1) + dx) / n;
    out[i] = prevAdx;
  }
  return out;
}

/** Resolve a series reference: "close", "ema:20", "rsi:14", "highest:20", or a plain number. */
export function makeSeriesResolver(candles) {
  const cache = new Map();
  const closes = candles.map((c) => c.c);
  return function series(ref) {
    const key = String(ref).trim().toLowerCase();
    if (cache.has(key)) return cache.get(key);
    let out;
    if (/^-?\d+(\.\d+)?$/.test(key)) out = new Array(candles.length).fill(Number(key));
    else {
      const [name, arg] = key.split(":");
      const n = Math.max(1, Math.min(500, Number(arg) || 14));
      switch (name) {
        case "close": out = closes; break;
        case "open": out = candles.map((c) => c.o); break;
        case "high": out = candles.map((c) => c.h); break;
        case "low": out = candles.map((c) => c.l); break;
        case "sma": out = sma(closes, n); break;
        case "ema": out = ema(closes, n); break;
        case "rsi": out = rsi(closes, n); break;
        case "atr": out = atr(candles, n); break;
        case "highest": out = highest(candles, n); break;
        case "lowest": out = lowest(candles, n); break;
        case "adx": out = adx(candles, n); break;
        default: throw new Error(`Непознат индикатор „${ref}“. Позволени: close, open, high, low, sma:N, ema:N, rsi:N, atr:N, adx:N, highest:N, lowest:N или число.`);
      }
    }
    cache.set(key, out);
    return out;
  };
}
