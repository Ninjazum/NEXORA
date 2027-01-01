// FX engine: freshness by the PUBLICATION date (not the fetch time) and a feed that returns bad data with 200 OK.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-fx-"));
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_MASTER_KEY_FILE = path.join(dir, "master.key");
delete process.env.NEXORA_FX_RATES;

let feed = { date: null, usd: 1.08, gbp: 0.85 };
const server = http.createServer((_req, res) => {
  res.setHeader("content-type", "text/xml");
  const time = feed.date ? ` time='${feed.date}'` : "";
  res.end(`<Envelope><Cube><Cube${time}><Cube currency='USD' rate='${feed.usd}'/><Cube currency='GBP' rate='${feed.gbp}'/><Cube currency='JPY' rate='162'/></Cube></Cube></Envelope>`);
});
let m;
before(async () => {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  process.env.NEXORA_FX_URL = `http://127.0.0.1:${server.address().port}/ecb.xml`;
  m = await import("../../server/core/money.js");
});
after(() => {
  server.close();
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
});

const day = (offset) => new Date(Date.now() + offset * 86400_000).toISOString().slice(0, 10);

test("a 200 OK with rates published 8 days ago is stale, even though it was just fetched", async () => {
  feed = { date: day(-8), usd: 1.08, gbp: 0.85 };
  const fx = await m.refreshFx();
  assert.equal(fx.date, day(-8));
  assert.ok(Date.now() - fx.fetchedAt < 5000, "fetched right now");
  assert.equal(fx.stale, true);
  assert.match(m.fxGuard(), /остарели/);
});

test("fresh rates replace them; a long weekend is not stale", async () => {
  feed = { date: day(-3), usd: 1.09, gbp: 0.85 };
  const fx = await m.refreshFx();
  assert.equal(fx.stale, false);
  assert.equal(m.fxGuard(), null);
});

test("the feed going back in time, a missing date or a 10 %+ jump are refused — the stored rates stay", async () => {
  feed = { date: day(-6), usd: 1.2, gbp: 0.85 };
  assert.equal((await m.refreshFx()).date, day(-3), "older file ignored");
  feed = { date: null, usd: 1.09, gbp: 0.85 };
  assert.equal((await m.refreshFx()).date, day(-3), "no publication date ignored");
  feed = { date: day(-1), usd: 1.5, gbp: 0.85 };
  const fx = await m.refreshFx();
  assert.equal(fx.rates.USD, 1.09, "a 37 % move in a day is a broken feed");
  feed = { date: day(-1), usd: 1.1, gbp: 0.86 };
  assert.equal((await m.refreshFx()).rates.USD, 1.1);
});

test("unknown date counts as stale", () => {
  assert.equal(m.fxAge({ date: null }), Infinity);
  assert.ok(m.fxAge({ date: day(0) }) < 86400_000);
});
