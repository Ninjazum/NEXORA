// Nexora Market Watch end to end (no AI key): calendar news → alerts once, louder with an exposed position,
// rule brief, home attention; FTMO profile on the paper account and the new-challenge reset.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, listenFree, until } from "../helpers.js";

let c, calendar;
const inMin = (m) => new Date(Date.now() + m * 60e3).toISOString();

before(async () => {
  calendar = http.createServer((_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify([
      { title: "CPI m/m", country: "USD", date: inMin(20), impact: "High", forecast: "0.3%", previous: "0.2%" },
      { title: "Bank Holiday", country: "JPY", date: inMin(25), impact: "Holiday" },
      { title: "ECB Press Conference", country: "EUR", date: inMin(600), impact: "High" },
    ]));
  });
  const cp = await listenFree(calendar);
  c = await startServer({ env: { NEXORA_CALENDAR_URL: `http://127.0.0.1:${cp}/ff.json` } });
  // only a symbol without a live data source: the scanner makes no outside requests in this test
  const cfg = await c.call("PUT", "/api/trading/config", { allowedSymbols: ["EURUSD"], sessionStart: "00:00", sessionEnd: "23:59", weekendTrading: true });
  assert.equal(cfg.status, 200, JSON.stringify(cfg.body));
  await c.call("POST", "/api/calendar/refresh");
});
after(async () => {
  await c.stop();
  calendar.close();
});

const run = async () => {
  const { jobId } = (await c.call("POST", "/api/watch/run")).body;
  return until(async () => {
    const j = (await c.call("GET", `/api/lab/jobs/${jobId}`)).body;
    return ["done", "failed"].includes(j.status) && j;
  }, { timeout: 30000, every: 300 });
};

test("news for a watched market raises one alert; the brief comes from the rules without AI", async () => {
  const j = await run();
  assert.equal(j.status, "done", j.last_error);
  const s = (await c.call("GET", "/api/watch")).body;
  const news = s.alerts.filter((a) => a.kind === "news");
  assert.equal(news.length, 1, JSON.stringify(s.alerts));
  assert.equal(news[0].level, "warn", "≤ 30 min, no open position");
  assert.match(news[0].title, /USD CPI/);
  assert.equal(s.upcoming.length, 2, "only high impact, only currencies of watched markets");
  assert.equal(s.briefs[0].source, "rules");
  assert.equal(s.aiEnabled, false);
  const again = await run();
  assert.equal(again.result.alerts, 0, "the same situation is not announced twice");
});

test("an exposed open position makes the news alert louder and reaches the home screen", async () => {
  const sig = (await c.call("POST", "/api/trading/signal", { symbol: "EURUSD", action: "buy", price: 1.1, sl: 1.095, tp: 1.11 })).body;
  assert.equal(sig.status, "executed", JSON.stringify(sig));
  await run();
  const s = (await c.call("GET", "/api/watch")).body;
  const loud = s.alerts.find((a) => a.kind === "news" && a.level === "alert");
  assert.ok(loud, JSON.stringify(s.alerts.map((a) => [a.kind, a.level])));
  assert.match(loud.text, /EURUSD/);
  const home = (await c.call("GET", "/api/home")).body;
  assert.ok(home.attention.some((a) => a.area === "Market Watch"));
  await c.call("POST", "/api/watch/ack");
  assert.equal((await c.call("GET", "/api/watch")).body.unread, 0);
});

test("settings are validated", async () => {
  assert.equal((await c.call("PUT", "/api/watch/settings", { volSpike: 0.5 })).status, 400);
  const ok = await c.call("PUT", "/api/watch/settings", { speak: false, quietStart: "22:00" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.speak, false);
});

test("FTMO profile: prop status on the account, buffered limits, new-challenge reset", async () => {
  const r = await c.call("PUT", "/api/trading/config", { preset: "ftmoOneStep" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = (await c.call("GET", "/api/trading")).body;
  const p = t.account.prop;
  assert.equal(p.firm, "FTMO");
  assert.equal(p.target.amount, 500);
  assert.equal(p.daily.firmFloor < p.daily.nexoraFloor, true, "NEXORA stops before the firm's limit");
  assert.equal(t.presets.ftmoOneStep.hint.length > 10, true);
  assert.equal((await c.call("PUT", "/api/trading/config", { maxTotalDrawdownPct: 12 })).status, 400);
  const reset = await c.call("POST", "/api/trading/prop/reset");
  assert.equal(reset.status, 200);
  assert.equal(reset.body.account.days.length, 1, "only today");
});
