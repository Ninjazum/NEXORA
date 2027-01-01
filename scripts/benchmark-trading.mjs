// How good is the strategy selection on data it has never seen?
//   node scripts/benchmark-trading.mjs [--period=dev|test|both] [--seeds=14] [--tfs=1h,4h,1d] [--data=DIR]
// Every half year the same random candidate rules go through two gates that see only the past: the one of NEXORA 1.2.1
// and the current Strategy Lab. What each gate accepts then "trades" the next six months with the costs of costs.js.
// The design was chosen on "dev" (6 markets, 2019–2023). "test" is the rest: 2024 onwards, and 6 markets never used.
// Candles: Binance public data (downloaded once into --data). Past results do not promise future ones.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

const DEV = ["BTCUSDT", "ETHUSDT", "BNBUSDT", "LTCUSDT", "XRPUSDT", "ADAUSDT"];
const NEW = ["SOLUSDT", "LINKUSDT", "DOGEUSDT", "AVAXUSDT", "EURUSDT", "PAXGUSDT"];
const COST_OF = { EURUSDT: "EURUSD", PAXGUSDT: "XAUUSD" }; // priced like the market they follow
const HALF = 183 * 86400e3;
const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;

async function download(symbol, file) {
  const out = [];
  let start = Date.UTC(2018, 0, 1);
  for (;;) {
    const res = await fetch(`https://data-api.binance.vision/api/v3/klines?symbol=${symbol}&interval=1h&limit=1000&startTime=${start}`, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`${symbol}: Binance ${res.status}`);
    const rows = await res.json();
    out.push(...rows.filter((r) => r[0] + 3600e3 <= Date.now()).map((r) => [r[0], +r[1], +r[2], +r[3], +r[4], +r[7]]));
    if (rows.length < 1000) break;
    start = rows.at(-1)[0] + 1;
  }
  fs.writeFileSync(file, JSON.stringify(out));
}

function summary(groups) {
  const rs = groups.flat();
  const n = rs.length;
  if (!n) return { strategies: groups.length, trades: 0 };
  const sum = rs.reduce((a, b) => a + b, 0), mean = sum / n;
  const gain = rs.filter((r) => r > 0).reduce((a, b) => a + b, 0);
  return { strategies: groups.length, "profitable %": Math.round((groups.filter((g) => g.reduce((a, b) => a + b, 0) > 0).length / groups.length) * 100), trades: n, "R per trade": +mean.toFixed(3), "profit factor": +(gain / (gain - sum)).toFixed(2), "total R": Math.round(sum) };
}

if (isMainThread) {
  const dir = path.resolve(arg("data", path.join(os.tmpdir(), "nexora-benchmark")));
  fs.mkdirSync(dir, { recursive: true });
  const period = arg("period", "test"), tfs = arg("tfs", "1h,4h,1d").split(",");
  const symbols = period === "dev" ? DEV : [...DEV, ...NEW];
  for (const s of symbols) {
    const f = path.join(dir, `${s}.json`);
    if (!fs.existsSync(f)) {
      console.log(`downloading ${s}…`);
      await download(s, f);
    }
  }
  const jobs = tfs.flatMap((tf) => symbols.map((symbol) => ({ symbol, tf })));
  const rows = [];
  await Promise.all(Array.from({ length: Math.min(4, os.availableParallelism()) }, () => new Promise((resolve, reject) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { dir, period, seeds: Number(arg("seeds", 14)) } });
    const next = () => (jobs.length ? w.postMessage(jobs.shift()) : w.postMessage(null));
    w.on("message", (m) => {
      rows.push(...m);
      next();
    });
    w.on("error", reject);
    w.on("exit", resolve);
    next();
  })));
  if (arg("out")) fs.writeFileSync(arg("out"), JSON.stringify(rows));
  const show = (title, list) => {
    console.log(`\n${title}`);
    console.table({ "all candidates": summary(list.map((r) => r.raw)), "gate of 1.2.1": summary(list.filter((r) => r.old).map((r) => r.old)), "current Lab": summary(list.filter((r) => r.now).map((r) => r.now)) });
  };
  show(`${period}: everything`, rows);
  for (const tf of tfs) show(`${period}: ${tf}`, rows.filter((r) => r.tf === tf));
  if (period !== "dev") {
    show("markets used for the design, 2024 onwards", rows.filter((r) => !r.fresh));
    show("markets never used for the design", rows.filter((r) => r.fresh));
  }
  for (const y of [...new Set(rows.map((r) => r.year))].sort()) console.log(y, "1.2.1:", summary(rows.filter((r) => r.year === y && r.old).map((r) => r.old))["R per trade"] ?? "—", "· current:", summary(rows.filter((r) => r.year === y && r.now).map((r) => r.now))["R per trade"] ?? "—", "R per trade");
} else {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-bench-"));
  process.env.NEXORA_DATA_DIR = tmp;
  process.env.NEXORA_MASTER_KEY_FILE = path.join(tmp, "master.key");
  const { evaluateRules, variant, monteCarlo, objective, DEFAULT_CRITERIA, RESEARCH_BARS } = await import("../server/trading/lab.js");
  const { mutateStrategy } = await import("../server/trading/discovery.js");
  const { backtestCandles, prepareCandles, resample, TF_MS } = await import("../server/trading/backtest.js");
  const { costModel } = await import("../server/trading/costs.js");

  /** The gate of NEXORA 1.2.1: a flat cost of 0.05R, 3000 bars, the single best of 60 parameter sets, its criteria. */
  function oldGate(candles, base, tf, seed) {
    const data = prepareCandles(candles), n = candles.length;
    const best = (from, to) => {
      let top = null;
      for (const slAtr of [1, 1.5, 2, 2.5, 3]) for (const tpRR of [1, 1.5, 2, 3]) for (const scale of [0.75, 1, 1.25]) {
        const s = variant(base, { slAtr, tpRR, scale });
        const { stats } = backtestCandles(data, s, { from, to, end: to, tf });
        const score = objective(stats);
        if (Number.isFinite(score) && (!top || score > top.score)) top = { s, stats, score };
      }
      return top;
    };
    const warm = Math.min(210, Math.floor(n * 0.1)), split = Math.floor(n * 0.7), seg = Math.floor((n - warm) / 5);
    const chosen = best(warm, split);
    if (!chosen) return null;
    const oos = backtestCandles(data, chosen.s, { from: split, to: n - 1, tf });
    const wf = [], is = [], out = [];
    for (let k = 1; k <= 4; k++) {
      const b = best(warm, warm + seg * k);
      if (!b) continue;
      const r = backtestCandles(data, b.s, { from: warm + seg * k, to: k === 4 ? n - 1 : warm + seg * (k + 1), tf });
      wf.push(...r.trades);
      is.push(b.stats.rPerYear);
      out.push(r.stats.rPerYear);
    }
    const sum = (x) => x.reduce((a, b) => a + b, 0);
    const wfe = sum(is) > 0 ? sum(out) / sum(is) : 0;
    const mc = monteCarlo([...oos.trades, ...wf].map((t) => t.r), base.riskPct, { seed, runs: 300 });
    const o = oos.stats;
    return o.trades >= 30 && (o.profitFactor ?? 99) >= 1.15 && o.expectancyR >= 0.05 && wfe >= 0.4 && mc && mc.drawdown.p95 <= 25 && mc.probLoss <= 0.3 ? chosen.s : null;
  }

  const { dir, period, seeds } = workerData;
  parentPort.on("message", (job) => {
    if (!job) {
      fs.rmSync(tmp, { recursive: true, force: true });
      process.exit(0);
    }
    const { symbol, tf } = job;
    const hours = JSON.parse(fs.readFileSync(path.join(dir, `${symbol}.json`))).map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }));
    const all = tf === "1h" ? hours : resample(hours, TF_MS[tf]);
    const data = prepareCandles(all);
    const costs = costModel(COST_OF[symbol] ?? symbol);
    const fresh = NEW.includes(symbol);
    const rows = [];
    for (let year = 2019; year <= 2026; year++) for (const month of [0, 6]) {
      const isTest = year >= 2024 || fresh;
      if ((period === "dev" && isTest) || (period === "test" && !isTest)) continue;
      const at = Date.UTC(year, month, 1);
      const n = all.findIndex((c) => c.t >= at);
      if (n < 1000) continue;
      const later = all.findIndex((c) => c.t >= at + HALF);
      const to = later < 0 ? all.length - 1 : later;
      const past = all.slice(Math.max(0, n - RESEARCH_BARS[tf]), n);
      for (let k = 1; k <= seeds; k++) {
        const rules = mutateStrategy(k * 31 + year * 7 + month, tf);
        const live = (s) => s && backtestCandles(data, s, { from: n, to, end: Math.min(all.length - 1, to + 300), tf, costs }).trades.map((t) => t.r);
        const ev = evaluateRules(past, rules, { tf, costs, criteria: DEFAULT_CRITERIA, seed: k });
        rows.push({ symbol, tf, year, fresh, family: rules.family, raw: live(rules), old: live(oldGate(past.slice(-3000), rules, tf, k)), now: live(ev.passed ? ev.chosen : null) });
      }
    }
    parentPort.postMessage(rows);
  });
}
