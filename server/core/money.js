// Currency engine. NEXORA's base currency is EUR (Bulgaria uses the euro since 1 Jan 2026): product economics,
// budgets ("Реклама", "Възстановени суми") and profit reports are in EUR. Everything else is converted:
//   • CJ supplier prices are USD  → EUR, plus the conversion fee your card/PayPal charges when paying in USD
//   • Shopify orders in any store currency → EUR
//   • ad spend in the ad account's currency → EUR
// Rates: European Central Bank daily reference rates (official, free), cached; NEXORA_FX_RATES="USD=1.08,…" overrides.
// Freshness is judged by the PUBLICATION date of the rates, not by when NEXORA fetched them: a feed that answers
// 200 OK with an old file is still stale. Stale rates make money-moving automations ask for approval instead of guessing.
import { kvGet, kvSet } from "./db.js";
import { log } from "../bus.js";

export const BASE = "EUR";
const ECB_URL = () => process.env.NEXORA_FX_URL || "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";
// ECB publishes around 16:00 CET on TARGET working days; the longest normal gap (Easter, Christmas) is about 5 days.
const STALE_MS = 5.5 * 86400_000;
const MAX_JUMP = 0.1; // a day-to-day move of more than 10 % in a major rate = a broken feed, not a market move

/** Milliseconds since the rates were published (the date at ~15:00 UTC). Infinity when the date is unknown. */
export function fxAge(fx, now = Date.now()) {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(fx?.date || "") ? Date.parse(`${fx.date}T15:00:00Z`) : NaN;
  return Number.isFinite(t) ? Math.max(0, now - t) : Infinity;
}

export const fxSettings = () => ({ conversionFeePct: 2.5, ...kvGet("fx.settings", {}) });
export function setFxSettings(patch) {
  const s = fxSettings();
  if (patch.conversionFeePct !== undefined) s.conversionFeePct = Math.max(0, Math.min(10, Number(patch.conversionFeePct) || 0));
  return kvSet("fx.settings", s);
}

function envRates() {
  const raw = process.env.NEXORA_FX_RATES;
  if (!raw) return null;
  const rates = { EUR: 1 };
  for (const part of raw.split(",")) {
    const [c, v] = part.split("=").map((x) => x.trim());
    if (/^[A-Z]{3}$/.test(c) && Number(v) > 0) rates[c] = Number(v);
  }
  return { base: "EUR", rates, date: new Date().toISOString().slice(0, 10), fetchedAt: Date.now(), source: "NEXORA_FX_RATES" };
}

/** Current rates (EUR → X), with a staleness flag. null if never loaded. */
export function getFx() {
  const env = envRates();
  if (env) return { ...env, stale: false };
  const st = kvGet("fx.rates", null);
  if (!st) return null;
  return { ...st, stale: fxAge(st) > STALE_MS };
}

export async function refreshFx() {
  if (envRates()) return getFx();
  try {
    const res = await fetch(ECB_URL(), { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    const rates = { EUR: 1 };
    for (const m of xml.matchAll(/currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g)) rates[m[1]] = Number(m[2]);
    const date = xml.match(/time=['"](\d{4}-\d{2}-\d{2})['"]/)?.[1] ?? null;
    if (!rates.USD) throw new Error("в отговора няма курс за USD");
    if (!date) throw new Error("в отговора няма дата на публикуване");
    if (Date.parse(`${date}T00:00:00Z`) > Date.now() + 86400_000) throw new Error(`датата на курсовете ${date} е в бъдещето`);
    for (const [c, v] of Object.entries(rates)) if (!Number.isFinite(v) || v <= 0) throw new Error(`невалиден курс ${c}=${v}`);
    const prev = kvGet("fx.rates", null);
    if (prev?.date && date < prev.date) throw new Error(`източникът върна по-стари курсове (${date}) от запазените (${prev.date})`);
    // only against recent rates: after a long gap a large real move is possible
    const recent = prev?.date && Date.parse(`${date}T00:00:00Z`) - Date.parse(`${prev.date}T00:00:00Z`) <= 7 * 86400_000;
    for (const c of ["USD", "GBP", "JPY"]) {
      if (!recent || !prev.rates?.[c] || !rates[c]) continue;
      const jump = Math.abs(rates[c] / prev.rates[c] - 1);
      if (jump > MAX_JUMP) throw new Error(`курсът ${c} се е променил с ${(jump * 100).toFixed(1)}% — приемам го за грешка в източника`);
    }
    kvSet("fx.rates", { base: "EUR", rates, date, fetchedAt: Date.now(), source: "ECB" });
    const fx = getFx();
    if (fx.stale) log("warn", "core", `Валутни курсове: източникът отговори, но курсовете са публикувани на ${date} — остарели`);
    return fx;
  } catch (err) {
    log("warn", "core", `Валутни курсове: ${err.message}${getFx() ? " — ползвам последните запазени" : ""}`);
    return getFx();
  }
}

export class FxError extends Error {}

/** amount in `from` → `to`. fee: add the conversion fee (you pay in a foreign currency). Throws FxError if a rate is missing. */
export function convert(amount, from, to = BASE, { fee = false } = {}) {
  const a = Number(amount) || 0;
  from = String(from || BASE).toUpperCase();
  to = String(to || BASE).toUpperCase();
  if (from === to || a === 0) return a;
  const fx = getFx();
  const rf = fx?.rates[from], rt = fx?.rates[to];
  if (!rf || !rt) throw new FxError(`Няма валутен курс ${from}→${to} (провери Финанси › Валути).`);
  const v = (a / rf) * rt;
  return fee ? v * (1 + fxSettings().conversionFeePct / 100) : v;
}
export const toBase = (amount, from, opts) => convert(amount, from, BASE, opts);
/** Never throws: falls back to the raw amount and flags it (for display-only numbers). */
export function toBaseSafe(amount, from, opts) {
  try {
    return { value: toBase(amount, from, opts), ok: true };
  } catch {
    return { value: Number(amount) || 0, ok: false };
  }
}

/** Supplier prices (CJ) are USD; what it costs you in EUR including the conversion fee. */
export const supplierToBase = (amount, currency = "USD") => toBase(amount, currency, { fee: currency !== BASE });

/** Reason to hold a money-moving automation for approval, or null. */
export function fxGuard() {
  const fx = getFx();
  if (!fx) return "няма заредени валутни курсове";
  if (fx.stale) return `валутните курсове са от ${fx.date || "?"} (остарели)`;
  return null;
}
