import { pdfContract } from "../fixtures.js";
// Financial Intelligence — the deterministic parts: grade bands, unknowns never filled, composite re-weighting and
// the 60 % coverage floor, interpolation, Black-Scholes, the "numbers must come from the facts" guard, and the PDF
// guard (every field the skill pack's generator reads is provided, so its demo numbers can never appear).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-"));
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_MASTER_KEY_FILE = path.join(dir, "master.key");

const S = await import("../../server/finance/score.js");
const { Facts } = await import("../../server/finance/data.js");
const { grounded } = await import("../../server/finance/engine.js");
const R = await import("../../server/finance/report.js");

test("grade bands are the skill packs' (85 / 70 / 55 / 40 / 25)", () => {
  const g = (x) => S.gradeOf(x).grade;
  assert.deepEqual([100, 85, 84, 70, 69, 55, 54, 40, 39, 25, 24, 0].map(g), ["A+", "A+", "A", "A", "B", "B", "C", "C", "D", "D", "F", "F"]);
  assert.equal(S.gradeOf(null), null);
});

test("weights: trade 25/25/20/15/15, crypto 5 × 20, every dimension has 5 subs", () => {
  assert.deepEqual(Object.values(S.DIMENSIONS.trade).map((d) => d.weight), [25, 25, 20, 15, 15]);
  assert.deepEqual(Object.values(S.DIMENSIONS.crypto).map((d) => d.weight), [20, 20, 20, 20, 20]);
  for (const p of Object.values(S.DIMENSIONS)) {
    assert.equal(Object.values(p).reduce((a, d) => a + d.weight, 0), 100);
    for (const d of Object.values(p)) assert.equal(d.subs.length, 5);
  }
});

test("a dimension needs 3 of 5 known subs; unknowns are not counted as zero", () => {
  assert.equal(S.dimensionScore({ a: { score: 20 }, b: { score: 10 }, c: { score: null }, d: { score: null }, e: { score: null } }).score, null);
  const d = S.dimensionScore({ a: { score: 20 }, b: { score: 10 }, c: { score: 15 }, d: { score: null }, e: { score: null } });
  assert.equal(d.score, 75, "mean 15 × 5, not (45 / 5) × 5");
  assert.equal(d.known, 3);
  assert.equal(S.dimensionScore({ a: { score: 25 }, b: { score: -3 }, c: { score: 10 } }).score, 50, "clamped to 0-20");
});

test("composite re-weights the known dimensions and refuses below 60 % coverage", () => {
  const full = S.composite("trade", { technical: { score: 80 }, fundamental: { score: 60 }, sentiment: { score: 50 }, risk: { score: 40 }, thesis: { score: 70 } });
  assert.equal(full.score, Math.round((80 * 25 + 60 * 25 + 50 * 20 + 40 * 15 + 70 * 15) / 100));
  assert.equal(full.partial, false);
  const part = S.composite("trade", { technical: { score: 80 }, fundamental: { score: 60 }, sentiment: { score: null }, risk: { score: 40 }, thesis: { score: null } });
  assert.equal(part.coverage, 65);
  assert.equal(part.score, Math.round((80 * 25 + 60 * 25 + 40 * 15) / 65));
  assert.equal(part.partial, true);
  assert.match(part.why, /Настроение.*Теза/);
  const low = S.composite("crypto", { technical: { score: 90 }, sentiment: { score: 90 }, fundamental: { score: null }, tokenomics: { score: null }, onchain: { score: null } });
  assert.equal(low.score, null);
  assert.equal(low.grade, null);
  assert.match(low.why, /40%/);
});

test("band interpolates and clamps; Black-Scholes satisfies put-call parity", () => {
  assert.equal(S.band(5, [[0, 0], [10, 20]]), 10);
  assert.equal(S.band(-5, [[0, 0], [10, 20]]), 0);
  assert.equal(S.band(null, [[0, 0], [10, 20]]), null);
  const a = { S: 100, K: 105, t: 0.5, r: 0.04, sigma: 0.3 };
  const c = S.blackScholes({ ...a, type: "call" }), p = S.blackScholes({ ...a, type: "put" });
  assert.ok(Math.abs(c.price - p.price - (a.S - a.K * Math.exp(-a.r * a.t))) < 0.01, "C − P = S − K·e^(−rt)");
  assert.ok(c.delta > 0 && c.delta < 1 && p.delta < 0);
  assert.throws(() => S.blackScholes({ S: 100, K: 100, t: 0, sigma: 0.2 }));
});

test("max drawdown and correlation", () => {
  assert.equal(S.maxDrawdown([100, 120, 60, 90]), -0.5);
  const day = 86400e3;
  const a = Array.from({ length: 60 }, (_, i) => ({ t: i * day, c: 100 + Math.sin(i) * 5 + i }));
  const cb = S.corrBeta(a, a);
  assert.equal(cb.corr, 1);
  assert.equal(cb.beta, 1);
  assert.equal(S.corrBeta(a.slice(0, 10), a).corr, null, "too few days");
});

test("AI text may only contain numbers that are in the facts", () => {
  const F = new Facts();
  F.add({ id: "pe", label: "P/E", value: 31.4, source: "calc" });
  F.add({ id: "rev", label: "Приходи", value: 391035000000, source: "sec" });
  F.add({ id: "margin", label: "Марж", value: 0.245, source: "calc" });
  assert.ok(grounded("P/E е 31.4, а приходите са 391035 млн.", F));
  assert.ok(grounded("Маржът е 24.5%.", F), "a fraction may be written as a percentage");
  assert.ok(grounded("Растеж през 2026 г.", F), "a year is not a figure");
  assert.ok(!grounded("Целта е 250 долара.", F), "an invented price target is caught");
  assert.ok(grounded("Силна позиция на пазара.", F));
});

test("the PDF guard: every field the generator reads is provided; translit for its fonts", () => {
  const a = {
    symbol: "AAPL", kind: "stock", pack: "trade",
    dims: { technical: { label: "Технически", weight: 25, score: 70, subs: { trend: { label: "Тренд", score: 16, why: "цена над EMA" }, pattern: { label: "Формация", score: 12, why: "близо до върха" } } }, risk: { label: "Риск", weight: 15, score: 50, subs: { volatility: { label: "Волатилност", score: 10, why: "28%" } } } },
    composite: { score: 64, grade: "B", signal: "Задържане" },
    levels: { price: 200, stop: 190, target: 220, riskReward: 2, support: 160, resistance: 220 },
    narrative: null,
    facts: [{ id: "rsi14", label: "RSI", value: 55, status: "calculated" }, { id: "company", label: "Компания", value: "Apple Inc.", status: "historical" }],
  };
  for (const pack of ["trade","crypto"]) {
    const script = pdfContract(pack);
    const input = R.pdfInput(pack, { ...a, pack });
    assert.deepEqual(R.missingKeys(script, input), [], `${pack}: all fields provided`);
    assert.ok(Object.keys(input.categories).length > 0, "never empty (the script would insert demo categories)");
    assert.ok(!/\$178|\$62,000|Bull flag/.test(JSON.stringify(input)), "no demo values");
    assert.ok(!/[Ѐ-ӿ]/.test(JSON.stringify(input)), "no Cyrillic for the Latin-only fonts");
  }
  assert.deepEqual(R.missingKeys('x = data.get("ticker"); y = data.get("brand_new_field", "DEMO")', { ticker: "A" }), ["brand_new_field"], "a new field in the script stops the run");
  assert.equal(R.translit("Щука и Юлия"), "Shtuka i Yuliya");
});
