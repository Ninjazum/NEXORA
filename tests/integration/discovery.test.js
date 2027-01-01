// Strategy Discovery end to end on mocked Binance candles: experiment caps, research/holdout split,
// rejected strategies leave no clutter, passed ones are proposed for demo trading through the Autopilot.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, listenFree, until } from "../helpers.js";

const H = 3600e3;
let c, binance;

function buildCandles(n) {
  let a = 777;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const last = Math.floor(Date.now() / H) * H;
  const out = [];
  let p = 20000;
  for (let i = 0; i < n; i++) {
    const t = last - (n - 1 - i) * H;
    const o = p, cl = o * (1 + 0.0007 + (rand() - 0.5) * 0.009);
    out.push([t, o.toFixed(2), (Math.max(o, cl) * (1 + rand() * 0.002)).toFixed(2), (Math.min(o, cl) * (1 - rand() * 0.002)).toFixed(2), cl.toFixed(2), "10", t + H - 1]);
    p = cl;
  }
  return out;
}
const CANDLES = buildCandles(3200);

before(async () => {
  binance = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname !== "/api/v3/klines") return res.writeHead(404).end();
    const end = Number(u.searchParams.get("endTime")) || Infinity;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(CANDLES.filter((r) => r[0] <= end).slice(-Math.min(1000, Number(u.searchParams.get("limit")) || 500))));
  });
  const port = await listenFree(binance);
  c = await startServer({ env: { NEXORA_BINANCE_MOCK: `http://127.0.0.1:${port}` } });
  // lenient bars so some mutations can pass on the mock; the defaults are much stricter
  await c.call("PUT", "/api/lab/criteria", { minOosTrades: 5, minOosProfitFactor: 1, minOosExpectancyR: 0, minWfe: -5, maxMcDrawdown95: 100, maxMcProbLoss: 1 });
  const set = await c.call("PUT", "/api/discovery/settings", { markets: [{ symbol: "BTCUSD", tf: "1h" }], generator: "mutation", perRun: 3, maxPerDay: 4, holdoutPct: 20, alpha: 0.45, minHoldoutTrades: 5, minHoldoutPf: 1, bars: 3000, vaultPct: 10, stressCostX: 1 });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const bad = await c.call("PUT", "/api/discovery/settings", { minHoldoutTrades: 1 });
  assert.equal(bad.status, 400, "settings outside the safe range are refused");
});
after(async () => {
  await c.stop();
  binance.close();
});

const run = async () => {
  const { jobId } = (await c.call("POST", "/api/discovery/run")).body;
  return until(async () => {
    const j = (await c.call("GET", `/api/lab/jobs/${jobId}`)).body;
    return ["done", "failed"].includes(j.status) && j;
  }, { timeout: 120000, every: 500 });
};

test("disabled by default: the schedule does nothing (manual run still works)", async () => {
  const s = (await c.call("GET", "/api/discovery")).body;
  assert.equal(s.settings.enabled, false);
  assert.equal(s.runs.length, 0);
  assert.ok(s.bar[0].t < s.bar.at(-1).t, "stricter bar with more experiments");
});

let first;
test("a run records every experiment; research and holdout never overlap", async () => {
  const j = await run();
  assert.equal(j.status, "done", j.last_error);
  first = j.result;
  assert.equal(first.experiments, 3, JSON.stringify(first.runs));
  const s = (await c.call("GET", "/api/discovery")).body;
  assert.equal(s.runs.length, 3);
  // the newest 10 % is locked away as the final test; research = first 80 % of the rest, holdout = last 20 %
  const vault = (await c.call("GET", "/api/discovery")).body.vaults[0].vault;
  assert.ok(vault && vault.from > 0 && vault.bars >= 290, JSON.stringify(vault));
  for (const r of s.runs.filter((x) => x.research)) assert.equal(r.research.bars, 2160, "Lab saw only the first 80 % before the vault");
  for (const r of s.runs.filter((x) => x.holdout)) {
    assert.equal(r.holdout.bars, 541);
    assert.ok(r.holdout.to < vault.from, "the holdout ends before the locked final test");
    assert.ok(r.holdout.need > 0 && r.holdout.tested >= 1);
    assert.ok(r.holdout.stress && r.holdout.stability, "cost stress and sub-period stability are recorded");
  }
  // rejected strategies leave no clutter in the strategy library; passed ones are validated and carry the holdout
  const lib = (await c.call("GET", "/api/lab")).body.strategies;
  for (const r of s.runs) {
    const inLib = lib.find((x) => x.id === r.strategy_id);
    if (r.verdict === "passed") {
      assert.equal(inLib.status, "validated");
      assert.equal(inLib.holdout.symbol, "BTCUSD");
    } else assert.ok(!lib.some((x) => x.name.startsWith(r.name)), `${r.name} should be removed`);
  }
});

test("passed strategies are proposed for demo trading → approval in ASSISTED", async () => {
  const s = (await c.call("GET", "/api/discovery")).body;
  const passed = s.runs.filter((r) => r.verdict === "passed");
  const ap = (await c.call("GET", "/api/autopilot")).body.approvals.pending.filter((a) => a.action === "trading.deploy_discovery");
  if (passed.length) {
    assert.ok(ap.length >= 1, "the best new strategy waits for your approval");
    assert.match(ap[0].details.note, /демо/);
  } else assert.equal(ap.length, 0);
});

test("the daily experiment cap holds", async () => {
  const j2 = await run();
  assert.equal(j2.result.experiments, 1, "4 per day: 3 + 1");
  const j3 = await run();
  assert.match(j3.result.skipped, /лимит на експериментите/);
  const s = (await c.call("GET", "/api/discovery")).body;
  assert.deepEqual([s.counters.today, s.counters.maxPerDay], [4, 4]);
});

test("deploy from the leaderboard puts a passed strategy into the forward test", async () => {
  const lb = (await c.call("GET", "/api/discovery")).body.leaderboard;
  if (!lb.length) return; // nothing passed on this data: nothing to deploy (valid outcome)
  const r = (await c.call("POST", `/api/discovery/${lb[0].id}/deploy`)).body;
  assert.equal(r.status, "executed");
  const dep = (await c.call("GET", "/api/runner")).body.deployments.find((x) => x.id === lb[0].id);
  assert.equal(dep.status, "forward");
  assert.deepEqual(dep.deployment.symbols, ["BTCUSD"]);
});
