// For tests that load one server module directly: a throwaway data folder, and a small scripted HTTP server.
// Import this file before the module under test.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-conn-"));
Object.assign(process.env, { NEXORA_DATA_DIR: dir, NEXORA_MASTER_KEY_FILE: path.join(dir, "master.key"), NEXORA_FX_RATES: "USD=1.08,GBP=0.85,BGN=1.95583,JPY=162", ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "", GEMINI_API_KEY: "", TELEGRAM_BOT_TOKEN: "", DISCORD_BOT_TOKEN: "" });
// Windows cannot delete the open database of this process; the system cleans its temp folder
process.on("exit", () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

/** answer({ path, query, method, headers, body, json, form }, res) → an object is sent as JSON; undefined = answered by hand. */
export async function mockServer(answer) {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", async () => {
      const u = new URL(req.url, "http://x");
      const r = { req, path: u.pathname, query: u.searchParams, method: req.method, headers: req.headers, body, get json() { return JSON.parse(body || "{}"); }, get form() { return Object.fromEntries(new URLSearchParams(body)); } };
      const out = await answer(r, res);
      if (out === undefined) return;
      const { status = 200, ...data } = out;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => (server.closeAllConnections(), server.close()) };
}
