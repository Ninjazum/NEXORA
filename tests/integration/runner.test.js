// Phase 2 end to end: market data (Binance mock) → Strategy Lab validation job → Runner deployment →
// one signal per closed bar through the trading gate → reconciliation, scanner and calendar.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, listenFree, until, sleep } from "../helpers.js";

const H = 3600e3;
let c, binance, calendar;
const seen = { klines: 0 };

/** Deterministic uptrend with noise, aligned to 1h, the last bar still forming. */
function buildCandles(n) {
  let a = 12345;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const last = Math.floor(Date.now() / H) * H; // forming bar
  const out = [];
  let p = 20000;
  for (let i = 0; i < n; i++) {
    const t = last - (n - 1 - i) * H;
    const ramp = i > n - 40; // make sure the newest closed bars are clearly above their averages
    const o = p;
    const cl = o * (1 + (ramp ? 0.003 : 0.0009) + (rand() - 0.5) * (ramp ? 0.002 : 0.009));
    out.push([t, o.toFixed(2), (Math.max(o, cl) * (1 + rand() * 0.002)).toFixed(2), (Math.min(o, cl) * (1 - rand() * 0.002)).toFixed(2), cl.toFixed(2), "10", t + H - 1]);
    p = cl;
  }
  return out;
}
const CANDLES = buildCandles(3600);

before(async () => {
  binance = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname !== "/api/v3/klines") return res.writeHead(404).end();
    seen.klines++;
    const limit = Math.min(1000, Number(u.searchParams.get("limit")) || 500);
    const end = Number(u.searchParams.get("endTime")) || Infinity;
    const rows = CANDLES.filter((r) => r[0] <= end).slice(-limit);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(rows));
  });
  calendar = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify([
      { title: "ECB Press Conference", country: "EUR", date: new Date(Date.now() + 5 * 60_000).toISOString(), impact: "High", forecast: "", previous: "" },
      { title: "Retail Sales", country: "USD", date: new Date(Date.now() + 26 * H).toISOString(), impact: "Medium", forecast: "0.3%", previous: "0.1%" },
    ]));
  });
  const bp = await listenFree(binance);
  const cp = await listenFree(calendar);
  c = await startServer({ env: { NEXORA_BINANCE_MOCK: `http://127.0.0.1:${bp}`, NEXORA_CALENDAR_URL: `http://127.0.0.1:${cp}/ff.json` } });
  await c.call("PUT", "/api/trading/config", { weekendTrading: true, sessionStart: "00:00", sessionEnd: "23:59", mode: "paper" });
});
after(async () => {
  await c.stop();
  binance.close();
  calendar.close();
});

const STRAT = {
  name: "Trend EMA",
  description: "дълга над EMA 50 в тренд",
  long: [{ left: "close", op: ">", right: "ema:50" }],
  short: [{ left: "close", op: "<", right: "ema:200" }],
  atrPeriod: 14,
  slAtr: 2,
  tpRR: 2,
  riskPct: 0.5,
  costR: 0.05,
  exitOnOpposite: true,
};
let sid;

describe("strategy lifecycle", () => {
  test("a draft cannot be deployed", async () => {
    const s = await c.call("POST", "/api/strategies", { strategy: STRAT });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    sid = s.body.id;
    const r = await c.call("POST", `/api/runner/${sid}/deploy`, { symbols: ["BTCUSD"], tf: "1h" });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /валидирани/);
  });

  test("symbols without a data source are refused before queueing", async () => {
    const r = await c.call("POST", `/api/lab/strategies/${sid}/validate`, { symbol: "EURUSD", tf: "1h" });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Няма данни/);
  });

  test("validation runs as a background job on live (mocked) candles", async () => {
    // lenient criteria so the deterministic mock trend can pass; the default bar is much higher
    await c.call("PUT", "/api/lab/criteria", { minOosTrades: 5, minOosProfitFactor: 1, minOosExpectancyR: 0, minWfe: -5, maxMcDrawdown95: 100, maxMcProbLoss: 1, minForwardTrades: 3 });
    const { body } = await c.call("POST", `/api/lab/strategies/${sid}/validate`, { symbol: "BTCUSD", tf: "1h", bars: 3000 });
    assert.ok(body.jobId);
    const job = await until(async () => {
      const j = (await c.call("GET", `/api/lab/jobs/${body.jobId}`)).body;
      return ["done", "failed"].includes(j.status) && j;
    }, { timeout: 60000, every: 400 });
    assert.equal(job.status, "done", job.last_error);
    assert.equal(job.result.passed, true, JSON.stringify(job.result.checks));
    assert.ok(job.result.walkForward.folds.length === 4);
    assert.ok(job.result.monteCarlo.drawdown.p95 > 0);
    const lab = (await c.call("GET", "/api/lab")).body;
    const s = lab.strategies.find((x) => x.id === sid);
    assert.equal(s.status, "validated");
    assert.ok(seen.klines >= 3, "paged through Binance klines");
  });

  test("deploy → exactly one signal per closed bar, routed through the trading gate", async () => {
    const d = await c.call("POST", `/api/runner/${sid}/deploy`, { symbols: ["BTCUSD"], tf: "1h" });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.equal(d.body.status, "forward");
    await c.call("POST", "/api/runner/run-now");
    await sleep(1200);
    await c.call("POST", "/api/runner/run-now");
    const pending = await until(async () => {
      const ap = (await c.call("GET", "/api/autopilot")).body;
      const list = ap.approvals.pending.filter((a) => a.action === "trading.execute_signal");
      return list.length ? list : null;
    }, { timeout: 15000 });
    await sleep(1500); // give the second run time to (not) produce anything
    const ap = (await c.call("GET", "/api/autopilot")).body;
    const sig = ap.approvals.pending.filter((a) => a.action === "trading.execute_signal");
    assert.equal(sig.length, 1, "assisted mode → one approval, no duplicates for the same bar");
    assert.equal(pending[0].details?.symbol ?? sig[0].details?.symbol ?? "BTCUSD", "BTCUSD");
    const runner = (await c.call("GET", "/api/runner")).body;
    const dep = runner.deployments.find((x) => x.id === sid);
    assert.ok(dep.deployment.lastRun);
    assert.equal(dep.deployment.lastSignals.filter((x) => x.action === "buy").length, 1);
    const tr = (await c.call("GET", "/api/trading")).body;
    assert.ok(tr.signals.some((x) => x.source === "strategy" && x.status === "awaiting"));
  });

  test("a deployment cannot be approved before its forward test has enough trades", async () => {
    const r = await c.call("POST", `/api/runner/${sid}/approve`);
    assert.equal(r.status, 400);
  });

  test("changing the rules pauses the deployment until the new version is validated", async () => {
    const s = await c.call("POST", "/api/strategies", { strategy: { ...STRAT, slAtr: 2.5 } });
    const before = (await c.call("GET", "/api/lab")).body.strategies.find((x) => x.id === sid);
    assert.ok(s.body.version > before.deployment.version, "editing the rules creates a new version");
    assert.equal(s.body.status, "draft");
    await c.call("POST", "/api/runner/run-now");
    const dep = await until(async () => (await c.call("GET", "/api/runner")).body.deployments.find((x) => x.id === sid && x.deployment.paused));
    assert.ok(dep.deployment.paused);
  });
});

describe("reconciliation, scanner, calendar", () => {
  test("reconciliation reports the paper venue", async () => {
    const r = (await c.call("POST", "/api/runner/reconcile")).body;
    assert.equal(r.venue, "paper");
    assert.ok(Array.isArray(r.issues));
  });

  test("scanner reports regimes for crypto and a missing source for forex", async () => {
    const r = (await c.call("POST", "/api/scanner/run", { symbols: ["BTCUSD", "EURUSD"] })).body;
    const btc = r.rows.find((x) => x.symbol === "BTCUSD");
    assert.equal(btc.source, "binance");
    assert.equal(btc.tfs["1h"].regime, "възходящ тренд");
    assert.ok(r.rows.find((x) => x.symbol === "EURUSD").error);
  });

  test("calendar refresh parses the feed and shows the blackout window", async () => {
    const r = (await c.call("POST", "/api/calendar/refresh")).body;
    assert.equal(r.events.length, 2);
    assert.equal(r.events[0].currency, "EUR");
    const g = (await c.call("GET", "/api/calendar")).body;
    assert.equal(g.blackoutMin, 30);
  });

  test("automatic EURUSD entries are blocked around high-impact EUR news; manual ones are not", async () => {
    await c.call("POST", "/api/trading/price", { symbol: "EURUSD", price: 1.08 });
    const { webhookSecret } = (await c.call("GET", "/api/trading")).body.config;
    const hook = await c.call("POST", "/api/webhook/tradingview", { secret: webhookSecret, symbol: "EURUSD", action: "buy", price: 1.08, sl: 1.075, tp: 1.09 }, { csrf: false });
    assert.equal(hook.body.status, "rejected", JSON.stringify(hook.body));
    const tr = (await c.call("GET", "/api/trading")).body;
    const rec = tr.signals.find((x) => x.id === hook.body.id);
    assert.ok(rec.checks.some((x) => x.name === "Новини" && !x.ok && /ECB/.test(x.detail)), JSON.stringify(rec.checks));
    const manual = (await c.call("POST", "/api/trading/signal", { symbol: "EURUSD", action: "buy", price: 1.08, sl: 1.075, tp: 1.09 })).body;
    assert.ok(!manual.checks?.some((x) => x.name === "Новини"), "manual orders skip the news filter");
  });
});

describe("MT5 candle history (EA v1.1 protocol)", () => {
  const EURUSD = { nx: "EURUSD", broker: "EURUSD", bid: 1.08, ask: 1.08002, digits: 5, tickSize: 0.00001, tickValueLoss: 1, volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01 };
  const account = { login: 7001, server: "Demo", currency: "USD", balance: 10000, equity: 10000, leverage: 100, tradeMode: "demo", tradeAllowed: true };
  let token;
  const poll = (version) => fetch(`${c.base}/api/mt5/poll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, version, account, positions: [], symbols: [EURUSD], deals: [] }) }).then((r) => r.text());
  /** EA side: answer every BARS request in the poll response with a synthetic series (seconds, like MQL5). */
  async function serveBars(version, stopWhen) {
    const answered = [];
    for (let i = 0; i < 80 && !stopWhen(); i++) {
      for (const line of (await poll(version)).split("\n").filter((l) => l.startsWith("BARS|"))) {
        const [, reqId, nx, tf, count] = line.split("|");
        const step = { H1: 3600, H4: 14400, D1: 86400 }[tf];
        const last = Math.floor(Date.now() / 1000 / step) * step;
        const bars = Array.from({ length: Number(count) }, (_, k) => {
          const t = last - (Number(count) - 1 - k) * step;
          const p = 1.05 + Math.sin(k / 9) * 0.004 + k * 0.00001;
          return [t, p, p + 0.0006, p - 0.0006, p + 0.0001, 100];
        });
        await fetch(`${c.base}/api/mt5/bars`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, reqId, nx, bars }) });
        answered.push(tf);
      }
      await sleep(100);
    }
    return answered;
  }

  test("an old EA is told to update; v1.1 serves candles to the scanner", async () => {
    token = (await c.call("GET", "/api/mt5")).body.token;
    await poll("1.0.0");
    const old = (await c.call("POST", "/api/scanner/run", { symbols: ["EURUSD"] })).body;
    assert.match(old.rows[0].tfs["1h"].error, /стара версия/);

    await poll("1.1.0");
    let done = null;
    const scan = c.call("POST", "/api/scanner/run", { symbols: ["EURUSD"] }).then((r) => (done = r.body));
    const answered = await serveBars("1.1.0", () => done);
    await scan;
    assert.deepEqual([...new Set(answered)].sort(), ["D1", "H1", "H4"]);
    const row = done.rows[0];
    assert.equal(row.source, "mt5");
    assert.ok(row.tfs["1h"].regime, JSON.stringify(row.tfs));
    assert.ok(!row.tfs["1h"].error);
  });

  test("a bars answer with the wrong token is ignored", async () => {
    const r = await fetch(`${c.base}/api/mt5/bars`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "nope", reqId: "x", bars: [] }) });
    assert.equal(r.status, 401);
  });
});
