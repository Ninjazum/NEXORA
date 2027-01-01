// Regression: the features built before the Autopilot keep working behind login + policy engine.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { startServer, startCommerceMock, seedLinkedProduct, until, sleep, listenFree } from "../helpers.js";

let c, mock, tg, tgQueue = [], tgSent = [], storeId;

before(async () => {
  mock = await startCommerceMock();
  // Telegram Bot API mock
  tg = http.createServer((req, res) => {
    let b = "";
    req.on("data", (x) => (b += x));
    req.on("end", async () => {
      const body = b ? JSON.parse(b) : {};
      const method = req.url.split("/").pop();
      const ok = (result) => res.end(JSON.stringify({ ok: true, result }));
      if (method === "getMe") return ok({ username: "nexora_test_bot" });
      if (method === "sendMessage") {
        tgSent.push(body);
        return ok({});
      }
      if (method === "getUpdates") {
        const t0 = Date.now();
        while (!tgQueue.length && Date.now() - t0 < 800) await sleep(50);
        const out = tgQueue.splice(0);
        return ok(out);
      }
      ok(true);
    });
  });
  const tgPort = await listenFree(tg);
  c = await startServer({ env: { NEXORA_SHOPIFY_MOCK: mock.url, NEXORA_CJ_MOCK: mock.url, NEXORA_TELEGRAM_MOCK: `http://127.0.0.1:${tgPort}`, NEXORA_ALLOW_PRIVATE_FETCH: "1" } });
  await c.call("PUT", "/api/trading/config", { weekendTrading: true });
});
after(async () => {
  await c.stop();
  mock.close();
  tg.close();
});

describe("trading", () => {
  test("position sizing, paper execution, risk rejections, TP close", async () => {
    const size = await c.call("POST", "/api/trading/size", { symbol: "EURUSD", entry: 1.08, stopLoss: 1.075 });
    assert.equal(size.body.lots, 0.1);
    const buy = await c.call("POST", "/api/trading/signal", { symbol: "OANDA:EURUSD", action: "buy", price: "1.0800", sl: "1.0750", tp: "1.0900" });
    assert.equal(buy.body.status, "executed");
    assert.equal((await c.call("POST", "/api/trading/signal", { symbol: "EURUSD", action: "buy", price: 1.081, sl: 1.076 })).body.status, "rejected");
    assert.equal((await c.call("POST", "/api/trading/signal", { symbol: "GBPUSD", action: "sell", price: 1.27 })).body.status, "rejected", "no stop loss");
    await c.call("POST", "/api/trading/price", { symbol: "EURUSD", price: 1.0905 });
    const st = (await c.call("GET", "/api/trading")).body;
    // 2R minus the costs a broker would charge: 1 bp of the price on each fill
    assert.equal(st.trades[0].costs, 2.17);
    assert.equal(st.trades[0].r, 1.96);
  });

  test("webhook secret, backtest on synthetic data", async () => {
    assert.equal((await c.call("POST", "/api/webhook/tradingview", { secret: "nope", symbol: "XAUUSD", action: "buy", price: 2400, sl: 2390 }, { csrf: false })).status, 401);
    const ds = await c.call("POST", "/api/datasets/synthetic", { bars: 1500 });
    const tpl = (await c.call("GET", "/api/trading")).body.templates[2];
    const bt = await c.call("POST", "/api/backtest", { datasetId: ds.body.id, strategy: tpl });
    assert.equal(bt.status, 200);
    assert.ok(bt.body.stats.trades > 0);
  });

  test("tunnel host is blocked from the dashboard API", async () => {
    const code = await new Promise((resolve) => {
      const rq = http.request({ host: "127.0.0.1", port: c.port, path: "/api/trading", headers: { host: "x.trycloudflare.com" } }, (rs) => {
        rs.resume();
        resolve(rs.statusCode);
      });
      rq.end();
    });
    assert.equal(code, 403);
  });
});

describe("MT5 bridge", () => {
  test("poll → command → result → deal → journal", async () => {
    const token = (await c.call("GET", "/api/mt5")).body.token;
    const EURUSD = { nx: "EURUSD", broker: "EURUSD", bid: 1.08, ask: 1.08002, digits: 5, tickSize: 0.00001, tickValueLoss: 1, volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01 };
    let positions = [], deals = [];
    const account = { login: 5001, server: "Demo", currency: "USD", balance: 10000, equity: 10000, leverage: 100, tradeMode: "demo", tradeAllowed: true };
    const poll = () => fetch(`${c.base}/api/mt5/poll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, account, positions, symbols: [EURUSD], deals }) }).then((r) => r.text());
    await poll();
    await c.call("POST", "/api/mt5/pin", {});
    await c.call("PUT", "/api/trading/config", { mode: "mt5demo", halted: false });
    const sig = await c.call("POST", "/api/trading/signal", { symbol: "EURUSD", action: "sell", price: 1.08, sl: 1.085, tp: 1.07 });
    assert.equal(sig.body.status, "queued");
    const cmd = (await poll()).split("\n").find((l) => l.startsWith("CMD|"));
    assert.ok(cmd);
    const id = cmd.split("|")[1];
    await fetch(`${c.base}/api/mt5/result`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, id, ok: true, positionId: 99, price: 1.08, volume: 0.1, symbol: "EURUSD" }) });
    deals = [{ ticket: 1, positionId: 99, symbol: "EURUSD", nx: "EURUSD", type: "buy", volume: 0.1, price: 1.07, profit: 100, commission: -1, swap: 0, magic: 7770777, reason: 5, time: Math.floor(Date.now() / 1000) }];
    await poll();
    const st = (await c.call("GET", "/api/trading")).body;
    assert.equal(st.venue, "mt5");
    assert.equal(st.trades[0].pnl, 99);
    await c.call("PUT", "/api/trading/config", { mode: "paper" });
  });
});

describe("commerce", () => {
  test("store, publish draft, CJ supplier link, manual fulfil, tracking", async () => {
    storeId = (await c.call("POST", "/api/commerce/stores", { domain: "nexora-test.myshopify.com", mode: "token", token: "shpat_test" })).body.id;
    assert.ok(storeId);
    const secretsFile = fs.readFileSync(path.join(c.dir, "commerce-secrets.json"), "utf8");
    assert.ok(!secretsFile.includes("shpat_test"), "Shopify token must be encrypted on disk");
    await c.call("POST", "/api/commerce/suppliers/cj", { apiKey: "CJ-KEY-1234567890" });
    assert.ok(!fs.readFileSync(path.join(c.dir, "commerce-secrets.json"), "utf8").includes("CJ-KEY"), "CJ key must be encrypted on disk");
    await seedLinkedProduct(c, storeId);
    assert.equal(mock.seen.productSet.status, "DRAFT");
    await c.call("POST", `/api/commerce/stores/${storeId}/sync`);
    const oid = encodeURIComponent("gid://shopify/Order/1001");
    assert.equal((await c.call("POST", `/api/commerce/orders/${storeId}/${oid}/fulfil`, { confirm: "#9999" })).status, 400);
    const r = await c.call("POST", `/api/commerce/orders/${storeId}/${oid}/fulfil`, { confirm: "#1001" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await c.call("POST", `/api/commerce/orders/${storeId}/${oid}/fulfil`, { confirm: "#1001" })).status, 400, "second click must not order again");
    assert.equal(mock.seen.cjOrders.length, 1);
    await c.call("POST", `/api/commerce/orders/${storeId}/${oid}/supplier-status`, {});
    const t = await c.call("POST", `/api/commerce/orders/${storeId}/${oid}/tracking`, {});
    assert.equal(t.status, 200);
    assert.equal(mock.seen.fulfil.trackingInfo.number, "YT123");
  });

  test("profit analytics", async () => {
    await c.call("POST", "/api/commerce/adspend", { date: new Date().toLocaleDateString("sv-SE"), platform: "meta", amount: 12 });
    const r = (await c.call("GET", "/api/commerce/analytics?days=30")).body.report;
    assert.equal(r.revenue, 29.99);
    // CJ cost 6.2 + 3.9 USD → EUR at 1.08 + 2.5 % conversion fee (it used to be counted as 10.1 EUR — mixed currencies)
    assert.equal(r.cogs, +((10.1 / 1.08) * 1.025).toFixed(2));
    assert.equal(r.currency, "EUR");
    assert.equal(r.fxMissing, 0);
    assert.equal(r.adSpend, 12);
  });

  test("competitor tracking works (local mock allowed only in tests)", async () => {
    const r = await c.call("POST", "/api/commerce/competitors", { url: mock.url, name: "Rival" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });
});

describe("agents, brain, tasks, telegram", () => {
  test("playbooks without AI key, brain, tasks", async () => {
    await c.call("POST", "/api/network/playbooks/support.sweep/run", {});
    await c.call("POST", "/api/network/playbooks/security.audit/run", {});
    await until(async () => (await c.call("GET", "/api/network")).body.runs.length >= 2);
    await c.call("POST", "/api/brain/remember", { text: "Решение: бюджет 20 евро на ден", doc: "decisions" });
    assert.equal((await c.call("GET", "/api/brain/search?q=бюджет")).body.length, 1);
    const t = await c.call("POST", "/api/tasks", { title: "Тест" });
    assert.equal(t.status, 200);
  });

  test("telegram pairing, stranger refused, /approvals", async () => {
    const r = await c.call("POST", "/api/telegram", { token: "123456789:AAtestTokenTestTokenTestTokenTest1234" });
    assert.equal(r.body.bot, "nexora_test_bot");
    assert.ok(!fs.readFileSync(path.join(c.dir, "telegram.json"), "utf8").includes("AAtestToken"), "Telegram token must be encrypted on disk");
    tgQueue.push({ update_id: 1, message: { chat: { id: 777 }, from: { first_name: "Alex" }, text: `/start ${r.body.pairCode}` } });
    await until(async () => (await c.call("GET", "/api/telegram")).body.paired);
    tgQueue.push({ update_id: 2, message: { chat: { id: 555 }, from: { first_name: "X" }, text: "hi" } });
    tgQueue.push({ update_id: 3, message: { chat: { id: 777 }, from: { first_name: "Alex" }, text: "/approvals" } });
    await until(() => tgSent.some((m) => m.chat_id === 555) && tgSent.some((m) => m.chat_id === 777 && /одобрения/.test(m.text)));
  });
});
