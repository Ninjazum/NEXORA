// What differs between Windows, macOS and Linux: Python, free memory, MT5 folders, start and stop scripts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { ROOT, startServer, tempDir } from "../helpers.js";
import { pythonCommand } from "../../server/core/python.js";
import { parseVmStat, systemStats, freeMemory } from "../../server/system.js";
import { wineTerminals } from "../../server/trading/mt5-install.js";

process.env.NEXORA_DATA_DIR = tempDir(); // voice/local.js opens the database
const { recommend } = await import("../../server/voice/local.js");

test("python: the macOS stub is never run without the developer tools", () => {
  const mac = (files, tools) => pythonCommand({ platform: "darwin", searchPath: "/opt/homebrew/bin:/usr/bin", exists: (f) => files.includes(f), hasTools: () => tools });
  assert.equal(pythonCommand({ platform: "win32" }), "python");
  assert.equal(pythonCommand({ platform: "linux" }), "python3");
  assert.equal(mac(["/usr/bin/python3"], false), null);
  assert.equal(mac(["/usr/bin/python3"], true), "/usr/bin/python3");
  assert.equal(mac(["/usr/bin/python3", "/opt/homebrew/bin/python3"], false), "/opt/homebrew/bin/python3");
  assert.equal(mac([], true), null);
});

test("memory: macOS counts reclaimable pages as free", async () => {
  const out = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:                  100.\nPages active:                900.\nPages inactive:              300.\nPages speculative:            50.\n";
  assert.equal(parseVmStat(out), 450 * 16384);
  assert.equal(parseVmStat("something else"), null);
  if (process.platform === "darwin") {
    const real = parseVmStat(spawnSync("/usr/bin/vm_stat", { encoding: "utf8" }).stdout);
    assert.ok(real > 0 && real < os.totalmem(), `vm_stat gives ${real}`);
  }
  assert.ok(freeMemory() > 0);
  const s = systemStats();
  assert.ok(s.memPct > 0 && s.memPct < 100);
});

test("local models: Apple Silicon is not called a computer without a GPU", () => {
  const hw = (ramGb) => ({ ramGb, gpus: [{ name: "Apple M4 GPU", vramGb: null, cuda: false, unified: true }] });
  assert.equal(recommend(hw(16)).llm.model, "qwen3:4b");
  assert.equal(recommend(hw(32)).llm.model, "qwen3:8b");
  assert.match(recommend(hw(16)).llm.why, /Apple Silicon/);
});

test("MT5: finds the Wine folder of the official macOS and Linux installers", () => {
  const home = tempDir();
  assert.deepEqual(wineTerminals("linux", home), []);
  for (const [platform, prefix] of [["linux", ".mt5"], ["darwin", "Library/Application Support/net.metaquotes.wine.metatrader5"]]) {
    const mql5 = path.join(home, prefix, "drive_c", "Program Files", "MetaTrader 5", "MQL5");
    fs.mkdirSync(mql5, { recursive: true });
    const [t] = wineTerminals(platform, home);
    assert.equal(path.join(t.dataDir, "MQL5"), mql5);
    assert.equal(t.canCompile, false);
    assert.equal(t.installed, false);
  }
  fs.rmSync(home, { recursive: true, force: true });
});

test("stop: ends the running NEXORA cleanly and leaves other programs alone", { skip: process.platform === "win32" }, async () => {
  const stop = (dir) => spawnSync(process.execPath, [path.join(ROOT, "scripts", "stop.mjs")], { encoding: "utf8", env: { ...process.env, NEXORA_DATA_DIR: dir } });
  const c = await startServer({ login: false });
  try {
    assert.match(stop(c.dir).stdout, /is stopped/);
    assert.equal(c.child.exitCode ?? (await new Promise((r) => c.child.once("exit", r))), 0);
    // a stale lock that names a living process which is not NEXORA
    fs.writeFileSync(path.join(c.dir, "nexora.lock"), JSON.stringify({ pid: process.pid, startedAt: Date.now() }));
    assert.match(stop(c.dir).stdout, /not running/);
  } finally {
    await c.stop();
  }
});
