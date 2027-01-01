import { holoFixture } from "../fixtures.js";
// Phase 10 + 11 — offline proof and hardening:
//   strict-offline blocks EVERY non-local connection of the process (not only the AI) and records it; the page
//   uses its own fonts and tells the scripts it is offline; the drill blocks the internet, shows what works locally and
//   proves nothing got out; Production Validation covers the upgrade.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, until } from "../helpers.js";

const holoDir = holoFixture();
let c;
before(async () => {
  // the real public hosts are used on purpose: in strict-offline / the drill they must never be reached
  c = await startServer({ env: { NEXORA_HOLO_DIR: holoDir, GEMINI_API_KEY: "AQ.test-offline", NEXORA_GEMINI_URL: "", NEXORA_DDG_URL: "", TAVILY_API_KEY: "" } });
});
after(async () => c?.stop());
const page = () => fetch(`${c.base}/`).then((r) => r.text());

test("strict-offline: the page never needs Google fonts and says it is offline; every connection out is blocked and recorded", async () => {
  const online = await page();
  assert.doesNotMatch(online, /fonts\.googleapis|fonts\.gstatic/, "the fonts are bundled, also online");
  assert.doesNotMatch(online, /nexora-offline/);
  const net0 = (await c.call("GET", "/api/netguard")).body;
  assert.ok(net0.webAssets.some((w) => w.host === "fonts.googleapis.com"), "the audit finds the brand fonts of Creative Studio");
  assert.equal(net0.enforcing, false);
  await c.call("POST", "/api/ai/command", { text: "офлайн режим" });
  const html = await page();
  assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic/);
  assert.match(html, /<meta name="nexora-offline" content="1" \/>/);
  // a background feature that needs the internet (financial data from Binance) is refused — not only the AI
  const r = (await c.call("POST", "/api/finance-intel/run", { pack: "crypto", command: "quick", args: { symbols: ["BTC"] } })).body;
  const rep = await until(async () => {
    const x = (await c.call("GET", `/api/finance-intel/reports/${r.id}`)).body;
    return x.status !== "running" && x;
  }, { timeout: 20000 });
  assert.equal(rep.status, "failed");
  assert.match(rep.error, /офлайн/);
  const net = (await c.call("GET", "/api/netguard")).body;
  assert.equal(net.enforcing, true);
  await c.call("POST", "/api/ai/command", { text: "само безплатни" });
  assert.doesNotMatch(await page(), /nexora-offline/, "back online");
});

test("the offline drill: local things work, internet things refuse cleanly, nothing gets out", async () => {
  await c.call("POST", "/api/memory", { kind: "fact", title: "Офлайн проверка", content: "Работи без интернет." });
  const d = (await c.call("POST", "/api/offline/drill")).body;
  const by = (n) => d.steps.find((s) => s.name.startsWith(n));
  assert.equal(d.leaked.length, 0, "every attempt was blocked");
  assert.ok(d.blocked >= 3, `blocked ${d.blocked}`);
  assert.ok(d.hosts.some((h) => /googleapis|duckduckgo|discord|binance/.test(h)));
  for (const n of ["База данни", "Памет", "Knowledge Galaxy", "HOLO", "Решения"]) assert.equal(by(n).result, "works", `${n}: ${by(n).detail}`);
  for (const n of ["AI в облака", "Търсене в интернет", "Финансови данни", "Discord"]) assert.equal(by(n).result, "refused", `${n}: ${by(n).detail}`);
  assert.equal(by("Локален AI").result, "failed", "no Ollama model here — reported, not hidden");
  assert.equal(d.verdict, "pass");
  assert.equal((await c.call("GET", "/api/netguard")).body.enforcing, false, "the drill ends: online again");
  assert.equal((await c.call("GET", "/api/netguard")).body.lastDrill.id, d.id);
});

test("Production Validation covers the upgrade", async () => {
  const { jobId } = (await c.call("POST", "/api/validation/run")).body;
  await until(async () => (await c.call("GET", `/api/system/jobs/${jobId}`)).body.status === "done", { timeout: 60000 });
  const v = (await c.call("GET", "/api/validation")).body.last;
  const get = (id) => v.results.find((x) => x.id === id);
  for (const id of ["privacy", "skills", "finance", "holo", "recall", "localai", "localvoice", "offline", "webassets"]) assert.ok(get(id), id);
  assert.equal(get("holo").status, "pass", get("holo").detail);
  assert.equal(get("offline").status, "pass", get("offline").detail);
  assert.equal(get("webassets").status, "warn");
  assert.match(get("recall").detail, /само на този компютър/);
});
