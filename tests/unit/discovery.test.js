// Strategy Discovery: statistics of the holdout test and the mutation generator.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-disc-"));
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_MASTER_KEY_FILE = path.join(dir, "master.key");

const d = await import("../../server/trading/discovery.js");
const { strategyFromAi } = await import("../../server/trading/lab.js");

test("inverse normal matches known quantiles", () => {
  for (const [p, z] of [[0.5, 0], [0.95, 1.6449], [0.975, 1.96], [0.99, 2.3263], [0.999, 3.0902], [0.05, -1.6449]]) assert.ok(Math.abs(d.invNorm(p) - z) < 1e-3, `${p}: ${d.invNorm(p)}`);
});

test("the bar rises with the number of experiments (multiple-testing control)", () => {
  const bars = [1, 5, 10, 50, 100, 1000].map((n) => d.requiredT(n, 0.05));
  assert.ok(Math.abs(bars[0] - 1.645) < 0.01, "one test: the usual 5 % one-sided");
  for (let i = 1; i < bars.length; i++) assert.ok(bars[i] > bars[i - 1], JSON.stringify(bars));
  assert.ok(bars[4] > 3, "after 100 experiments a strategy needs t > 3");
  assert.ok(d.requiredT(10, 0.2) < d.requiredT(10, 0.05), "a looser alpha lowers the bar");
});

test("t-statistic of mean R per trade", () => {
  assert.equal(d.tStat([1]), 0);
  assert.ok(d.tStat([1, -1, 1, -1]) === 0);
  const good = Array.from({ length: 40 }, (_, i) => (i % 3 === 0 ? -1 : 1.2));
  assert.ok(d.tStat(good) > 2);
});

test("mutation generator: valid, reproducible, only known indicators", () => {
  const a = d.mutateStrategy(12345, "1h"), b = d.mutateStrategy(12345, "1h");
  assert.deepEqual(a, b, "same seed → same strategy");
  const seen = new Set();
  for (let s = 1; s <= 200; s++) {
    const m = d.mutateStrategy(s, "1h");
    assert.ok(strategyFromAi(m), "passes the same indicator whitelist as AI drafts");
    assert.ok(m.long.length >= 1 && m.short.length >= 1);
    if (m.htf) assert.equal(m.htf.tf, "4h");
    seen.add(m.family);
  }
  assert.deepEqual([...seen].sort(), ["breakout", "meanrev", "pullback", "trend"]);
});

test.after(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
});
