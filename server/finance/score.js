// Financial Intelligence — the scoring is DETERMINISTIC code, never the AI:
//   • every dimension has 5 sub-scores 0-20 (the rubric of the imported trading / crypto skill packs)
//   • a sub-score is a number, or null = unknown (no data) — an unknown is never filled with a guess
//   • dimension = round(mean of known subs × 5) when at least 3 of 5 are known, else null ("insufficient data")
//   • composite = weighted mean of the known dimensions, re-normalised; only when known weights cover ≥ 60 %,
//     else null. Coverage < 100 % is shown as "partial".
//   • grade bands (both packs): 85-100 A+ · 70-84 A · 55-69 B · 40-54 C · 25-39 D · 0-24 F
// The AI may PROPOSE qualitative sub-scores (moat, thesis…) with evidence; they are validated and clamped here.

export const DIMENSIONS = {
  trade: {
    technical: { label: "Технически", weight: 25, subs: ["trend", "momentum", "volume", "pattern", "relative_strength"] },
    fundamental: { label: "Фундаментален", weight: 25, subs: ["valuation", "growth", "profitability", "financial_health", "moat"] },
    sentiment: { label: "Настроение и инерция", weight: 20, subs: ["news", "social", "analysts", "institutional", "insider"] },
    risk: { label: "Риск (повече = по-нисък риск)", weight: 15, subs: ["volatility", "drawdown", "liquidity", "correlation", "event"] },
    thesis: { label: "Теза", weight: 15, subs: ["catalyst", "asymmetry", "timeline", "edge", "conviction"] },
  },
  crypto: {
    fundamental: { label: "Фундаментален", weight: 20, subs: ["viability", "team", "technology", "adoption", "moat"] },
    tokenomics: { label: "Токеномика", weight: 20, subs: ["supply_health", "unlock_risk", "staking", "distribution", "utility"] },
    onchain: { label: "On-chain", weight: 20, subs: ["network_activity", "whales", "exchange_flows", "holders", "growth"] },
    sentiment: { label: "Настроение", weight: 20, subs: ["social", "news", "community", "developers", "narrative"] },
    technical: { label: "Технически", weight: 20, subs: ["trend", "momentum", "volume", "pattern", "structure"] },
  },
  // NEXORA extension (not in the skill packs): currency pairs, metals and indices from MT5 — no company fundamentals
  fx: {
    technical: { label: "Технически", weight: 50, subs: ["trend", "momentum", "volume", "pattern", "relative_strength"] },
    risk: { label: "Риск (повече = по-нисък риск)", weight: 30, subs: ["volatility", "drawdown", "liquidity", "correlation", "event"] },
    macro: { label: "Макро събития", weight: 20, subs: ["calendar", "rates", "news", "positioning", "seasonality"] },
  },
};
export const SUB_LABEL = {
  trend: "Тренд", momentum: "Инерция", volume: "Обем", pattern: "Качество на формацията", relative_strength: "Относителна сила", structure: "Пазарна структура",
  valuation: "Оценка (цена)", growth: "Растеж", profitability: "Рентабилност", financial_health: "Финансово здраве", moat: "Конкурентно предимство",
  news: "Новини", social: "Социални мрежи", analysts: "Анализатори", institutional: "Институционални", insider: "Вътрешни лица / къси позиции",
  volatility: "Волатилност", drawdown: "Риск от спад", liquidity: "Ликвидност", correlation: "Корелация", event: "Риск от събития",
  catalyst: "Ясен катализатор", asymmetry: "Асиметрия печалба/риск", timeline: "Срок", edge: "Предимство", conviction: "Убеденост",
  viability: "Жизнеспособност", team: "Екип", technology: "Технология", adoption: "Приемане",
  supply_health: "Предлагане", unlock_risk: "Риск от отключвания", staking: "Стейкинг", distribution: "Разпределение", utility: "Полезност на токена",
  network_activity: "Мрежова активност", whales: "Китове", exchange_flows: "Потоци към борси", holders: "Притежатели", community: "Общност", developers: "Разработчици", narrative: "Наратив",
  calendar: "Икономически календар", rates: "Лихви", positioning: "Позициониране", seasonality: "Сезонност",
  tvl_health: "TVL", revenue: "Качество на приходите", yield: "Устойчивост на доходността", security: "Сигурност", position: "Конкурентна позиция",
};

export const clampSub = (x) => (x == null || !Number.isFinite(Number(x)) ? null : Math.max(0, Math.min(20, Math.round(Number(x)))));
/** Linear interpolation of a value through (x, score) breakpoints, clamped at the ends. */
export function band(x, points) {
  if (x == null || !Number.isFinite(x)) return null;
  const p = [...points].sort((a, b) => a[0] - b[0]);
  if (x <= p[0][0]) return clampSub(p[0][1]);
  if (x >= p.at(-1)[0]) return clampSub(p.at(-1)[1]);
  for (let i = 1; i < p.length; i++) if (x <= p[i][0]) return clampSub(p[i - 1][1] + ((x - p[i - 1][0]) / (p[i][0] - p[i - 1][0])) * (p[i][1] - p[i - 1][1]));
  return null;
}

export const MIN_SUBS = 3;
/** subs: { key: { score: 0-20|null, why, source } } → { score|null, known, coverage, subs } */
export function dimensionScore(subs) {
  const vals = Object.values(subs).map((s) => clampSub(s?.score));
  const known = vals.filter((v) => v != null);
  const score = known.length >= MIN_SUBS ? Math.round((known.reduce((a, b) => a + b, 0) / known.length) * 5) : null;
  return { score, known: known.length, of: vals.length, coverage: +(known.length / Math.max(1, vals.length)).toFixed(2) };
}

export const GRADES = [
  { min: 85, grade: "A+", signal: "Силен сигнал за покупка (образователно)", en: "Strong Buy" },
  { min: 70, grade: "A", signal: "Покупка (образователно)", en: "Buy" },
  { min: 55, grade: "B", signal: "Задържане / натрупване", en: "Hold / Accumulate" },
  { min: 40, grade: "C", signal: "Неутрално", en: "Neutral" },
  { min: 25, grade: "D", signal: "Внимание", en: "Caution" },
  { min: 0, grade: "F", signal: "Избягвай", en: "Avoid" },
];
export function gradeOf(score) {
  if (score == null || !Number.isFinite(score)) return null;
  const s = Math.max(0, Math.min(100, Math.round(score)));
  return { score: s, ...GRADES.find((g) => s >= g.min) };
}

export const MIN_COVERAGE = 60;
/** dims: { key: { score|null } } for a pack → composite with grade, or null when known weights < 60 %. */
export function composite(pack, dims) {
  const def = DIMENSIONS[pack];
  let wsum = 0, acc = 0;
  const used = [];
  for (const [k, d] of Object.entries(def)) {
    const s = dims[k]?.score;
    if (s == null) continue;
    wsum += d.weight;
    acc += s * d.weight;
    used.push(k);
  }
  const coverage = wsum; // weights are percentages summing to 100
  if (coverage < MIN_COVERAGE) return { score: null, grade: null, coverage, used, partial: true, why: `недостатъчно данни: известните измерения покриват ${coverage}% от теглата (нужни са ${MIN_COVERAGE}%)` };
  const score = Math.round(acc / wsum);
  return { ...gradeOf(score), coverage, used, partial: coverage < 100, why: coverage < 100 ? `частично: ${Object.keys(def).filter((k) => !used.includes(k)).map((k) => def[k].label).join(", ")} без достатъчно данни — теглата са преразпределени` : null };
}

// ── deterministic helpers on price series ──
export const returns = (closes) => closes.slice(1).map((c, i) => (closes[i] > 0 ? c / closes[i] - 1 : 0));
export const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
export const stdev = (a) => {
  const m = mean(a);
  return a.length > 1 ? Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)) : NaN;
};
export function maxDrawdown(closes) {
  let peak = -Infinity, dd = 0;
  for (const c of closes) {
    peak = Math.max(peak, c);
    if (peak > 0) dd = Math.min(dd, c / peak - 1);
  }
  return dd; // ≤ 0
}
/** Correlation and beta of a's returns vs b's, aligned by timestamp (day). */
export function corrBeta(a, b) {
  const day = (t) => Math.floor(t / 86400e3);
  const mb = new Map(b.map((x) => [day(x.t), x.c]));
  const pairs = a.map((x) => [x.c, mb.get(day(x.t))]).filter(([, y]) => y != null);
  if (pairs.length < 30) return { corr: null, beta: null, n: pairs.length };
  const ra = returns(pairs.map((p) => p[0])), rb = returns(pairs.map((p) => p[1]));
  const ma = mean(ra), mb2 = mean(rb);
  let cov = 0, va = 0, vb = 0;
  for (let i = 0; i < ra.length; i++) {
    cov += (ra[i] - ma) * (rb[i] - mb2);
    va += (ra[i] - ma) ** 2;
    vb += (rb[i] - mb2) ** 2;
  }
  return { corr: va && vb ? +(cov / Math.sqrt(va * vb)).toFixed(3) : null, beta: vb ? +(cov / vb).toFixed(3) : null, n: ra.length };
}
export const pct = (a, b) => (b > 0 && Number.isFinite(a) ? (a / b - 1) * 100 : null);

/** Black-Scholes price and greeks (European option; r and σ annual, t in years). */
export function blackScholes({ S, K, t, r = 0.04, sigma, type = "call" }) {
  if (!(S > 0 && K > 0 && t > 0 && sigma > 0)) throw new Error("Нужни са цена, страйк, срок и волатилност > 0.");
  const N = (x) => 0.5 * (1 + erf(x / Math.SQRT2));
  const n = (x) => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
  const d1 = (Math.log(S / K) + (r + (sigma * sigma) / 2) * t) / (sigma * Math.sqrt(t));
  const d2 = d1 - sigma * Math.sqrt(t);
  const call = type === "call";
  const price = call ? S * N(d1) - K * Math.exp(-r * t) * N(d2) : K * Math.exp(-r * t) * N(-d2) - S * N(-d1);
  return {
    price: +price.toFixed(4),
    delta: +(call ? N(d1) : N(d1) - 1).toFixed(4),
    gamma: +(n(d1) / (S * sigma * Math.sqrt(t))).toFixed(6),
    vega: +((S * n(d1) * Math.sqrt(t)) / 100).toFixed(4), // per 1 vol point
    theta: +((-(S * n(d1) * sigma) / (2 * Math.sqrt(t)) - (call ? 1 : -1) * r * K * Math.exp(-r * t) * N(call ? d2 : -d2)) / 365).toFixed(4), // per day
    probITM: +(call ? N(d2) : N(-d2)).toFixed(4),
  };
}
function erf(x) {
  // Abramowitz-Stegun 7.1.26
  const s = Math.sign(x);
  x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return s * y;
}
