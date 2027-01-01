// One NEXORA per data folder: a second process on the same data refuses to start (no duplicate schedules, no files
// written by two processes); after the first one is gone, a new start works (a stale lock is ignored).
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawn } from "node:child_process";
import { startServer, ROOT, sleep } from "../helpers.js";

function second(dir) {
  return new Promise((resolve) => {
    let out = "";
    const p = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(ROOT, "server", "index.js")], { cwd: dir, env: { ...process.env, PORT: "0", NEXORA_DATA_DIR: dir, NEXORA_MASTER_KEY_FILE: path.join(dir, "master.key"), ANTHROPIC_API_KEY: "", GEMINI_API_KEY: "" } });
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const t = setTimeout(() => {
      p.kill();
      resolve({ code: "still running", out });
    }, 15000);
    p.on("exit", (code) => {
      clearTimeout(t);
      resolve({ code, out });
    });
  });
}

test("a second NEXORA on the same data refuses to start; after a crash the lock is ignored", async () => {
  const c = await startServer();
  const r = await second(c.dir);
  assert.equal(r.code, 1, r.out.slice(-500));
  assert.match(r.out, /вече работи върху тези данни/);
  assert.equal((await c.call("GET", "/api/health")).status, 200, "the first one keeps running");
  const dir = c.dir;
  await c.stop({ keep: true }); // killed: the lock file stays behind with a dead PID
  await sleep(300);
  const again = await startServer({ dir });
  assert.equal((await again.call("GET", "/api/health")).status, 200, "a stale lock does not block a new start");
  await again.stop();
});
