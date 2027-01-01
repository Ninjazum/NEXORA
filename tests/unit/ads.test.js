// Phase 4 unit tests: A/B statistics, ad-policy check, protective actions in the policy engine.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-ads-"));
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_MASTER_KEY_FILE = path.join(dir, "master.key");
process.env.NEXORA_FX_RATES ||= "USD=1.08,GBP=0.85,BGN=1.95583,JPY=162";

const cr = await import("../../server/ads/creatives.js");
const policy = await import("../../server/core/policy.js");

describe("A/B statistics", () => {
  test("z-test: clear difference is significant, noise is not", () => {
    const big = cr.zTest(150, 5000, 60, 5000);
    assert.ok(big.z > 5 && big.p < 0.001, JSON.stringify(big));
    const small = cr.zTest(52, 5000, 50, 5000);
    assert.ok(small.p > 0.5, JSON.stringify(small));
    assert.deepEqual(cr.zTest(0, 0, 1, 10), { z: 0, p: 1 });
  });
});

describe("ad policy check", () => {
  test("red flags block, length warns", () => {
    assert.equal(cr.checkCompliance({ primaryText: "Гарантира резултат!", platform: "meta" }).ok, false);
    assert.equal(cr.checkCompliance({ primaryText: "Lose 10 kg in a week", platform: "meta" }).ok, false);
    assert.equal(cr.checkCompliance({ primaryText: "Only 3 left!", platform: "meta" }).ok, false);
    assert.equal(cr.checkCompliance({ primaryText: "x".repeat(101), platform: "tiktok" }).ok, false, "TikTok ad text max 100");
    const long = cr.checkCompliance({ primaryText: "Уютна светлина за всяка вечер. ".repeat(6), headline: "Залез у дома", platform: "meta" });
    assert.equal(long.ok, true);
    assert.ok(long.issues.some((i) => i.level === "warn"));
    assert.equal(cr.checkCompliance({ primaryText: "Превърни всяка вечер в залез у дома.", platform: "meta" }).issues.length, 0);
  });
});

describe("protective actions", () => {
  test("in ASSISTED a protective action runs; the same action otherwise waits for approval", async () => {
    policy.updatePolicy({ globalMode: "assisted", engines: { marketing: { enabled: true, mode: "assisted" } } });
    let runs = 0;
    policy.registerAction("test.pause", { engine: "marketing", external: true, protective: (p) => p.protective === true, title: () => "test pause", run: async () => ++runs });
    const a = await policy.requestAction("test.pause", { protective: true }, { idemKey: "p1" });
    assert.equal(a.status, "executed");
    const b = await policy.requestAction("test.pause", { protective: false }, { idemKey: "p2" });
    assert.equal(b.status, "awaiting_approval");
    assert.equal(runs, 1);
    policy.updatePolicy({ engines: { marketing: { enabled: false } } });
    const c = await policy.requestAction("test.pause", { protective: true }, { idemKey: "p3" });
    assert.equal(c.status, "skipped", "a disabled engine does nothing on its own");
  });
});

test.after(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
});
