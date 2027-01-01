// Offline proof — the drill: for a minute NEXORA blocks every non-local connection (as if the internet were gone),
// then runs one check per capability and reports what WORKS offline, what correctly REFUSES (needs the internet),
// and whether anything got out anyway (it must be zero: every attempt is blocked and counted). Plus an audit of the
// web page itself: anything the browser would load from the internet (fonts, CDNs).
import fs from "node:fs";
import path from "node:path";
import { db, kvGet, kvSet, uid } from "./db.js";
import { PUBLIC_DIR } from "../config.js";
import { log } from "../bus.js";
import { withOfflineDrill, onConnection, isLocalHost } from "./net.js";

/** External addresses the browser would load from the NEXORA pages (not links the user clicks). */
export function webAssetsAudit() {
  const found = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(html|css|js|mjs)$/.test(e.name)) {
        const t = fs.readFileSync(p, "utf8");
        // things that LOAD: <link href>, <script src>, @import, url(), import(), fetch(), font / stylesheet hrefs built in code
        for (const m of t.matchAll(/(?:<link[^>]+href=|<script[^>]+src=|@import\s+(?:url\()?|url\(|import\(|fetch\(|\.href\s*=\s*)["'`]?(https?:\/\/[^"'`)\s>]+)/g)) {
          const u = m[1];
          let host = "";
          try {
            host = new URL(u.replace(/\$\{[^}]*\}/g, "x")).hostname;
          } catch {}
          if (!host || isLocalHost(host) || /example\.com$|trycloudflare\.com$/.test(host)) continue;
          found.push({ file: path.relative(PUBLIC_DIR, p).replace(/\\/g, "/"), host, url: u.slice(0, 160) });
        }
      }
    }
  };
  walk(PUBLIC_DIR);
  return found;
}

const step = async (name, kind, fn) => {
  const t0 = Date.now();
  try {
    const detail = await fn();
    return { name, kind, result: kind === "needs-internet" ? "unexpected" : "works", detail: String(detail || "ok").slice(0, 240), ms: Date.now() - t0 };
  } catch (err) {
    const offline = err?.offline || err?.cause?.offline || /офлайн|offline|ENOTALLOWED_OFFLINE|fetch failed|Блокирано/i.test(`${err?.message} ${err?.cause?.message || ""}`);
    if (kind === "needs-internet") return { name, kind, result: offline ? "refused" : "failed", detail: String(err?.message || err).slice(0, 240), ms: Date.now() - t0 };
    return { name, kind, result: "failed", detail: String(err?.message || err).slice(0, 240), ms: Date.now() - t0 };
  }
};

/** The drill. kind: "local" must work offline · "needs-internet" must refuse cleanly (not hang, not leak). */
export async function runOfflineDrill({ by = "ти" } = {}) {
  const attempts = [];
  const off = onConnection((c) => attempts.push({ host: c.host, port: c.port, blocked: c.blocked, at: Date.now() }));
  const t0 = Date.now();
  let steps;
  try {
    steps = await withOfflineDrill(async () => {
      const out = [];
      out.push(await step("База данни (запис и четене)", "local", () => {
        const k = `drill.${uid(6)}`;
        kvSet(k, { ok: true });
        const ok = kvGet(k, null)?.ok;
        db.prepare("DELETE FROM kv WHERE key = ?").run(k);
        if (!ok) throw new Error("не се прочете");
        return "SQLite работи";
      }));
      out.push(await step("Памет и търсене в нея", "local", async () => {
        const { searchMemory } = await import("./memory.js");
        const r = searchMemory({ query: "a", limit: 3 });
        return `${(r.items || r || []).length ?? 0} резултата`;
      }));
      out.push(await step("Knowledge Galaxy и Total Recall", "local", async () => {
        const { buildGraph } = await import("../knowledge/graph.js");
        const g = buildGraph({});
        return `${g.nodes.length} възела, ${g.edges.length} връзки`;
      }));
      out.push(await step("HOLO (ръце, 3D) без интернет", "local", async () => {
        const { holoBuild, HOLO_DIR } = await import("../knowledge/holo.js");
        const b = holoBuild();
        if (!b) throw new Error("HOLO файловете липсват");
        if (b.external.length) throw new Error(`страницата сочи навън: ${b.external.join(", ")}`);
        for (const f of ["vendor/vision_bundle.mjs", "vendor/hand_landmarker.task", "vendor/wasm/vision_wasm_internal.wasm", "vendor/three.module.js"]) if (!fs.existsSync(path.join(HOLO_DIR(), f))) throw new Error(`липсва ${f}`);
        return "всички библиотеки и моделът за ръцете са на диска";
      }));
      out.push(await step("Решения, мисии, задачи", "local", () => {
        const n = db.prepare("SELECT (SELECT COUNT(*) FROM decisions) d, (SELECT COUNT(*) FROM missions) m").get();
        return `${n.d} решения, ${n.m} мисии`;
      }));
      out.push(await step("Локален AI (Ollama)", "local", async () => {
        const { gatewaySettings, isLocalUrl, ollamaModelName } = await import("../ai-gateway.js");
        const s = gatewaySettings();
        if (!isLocalUrl(s.ollamaUrl)) throw new Error("адресът на Ollama не е на този компютър");
        const { ollamaModels } = await import("../ai-ollama.js");
        const models = await ollamaModels();
        const want = ollamaModelName();
        if (!want) throw new Error(`Ollama работи (${models.length} модела), но не е избран модел в AI Gateway`);
        if (!models.some((m) => m === want || m.split(":")[0] === want)) throw new Error(`моделът ${want} не е инсталиран`);
        return `Ollama · ${want}`;
      }));
      out.push(await step("Разпознаване на реч (локален Whisper)", "local", async () => {
        const { sttStatus } = await import("../voice/local.js");
        const s = await sttStatus();
        if (!s.ready) throw new Error(s.why);
        return `${s.engine} · ${s.model}`;
      }));
      out.push(await step("Локален глас (Piper)", "local", async () => {
        const { piperStatus } = await import("../voice/local.js");
        const s = piperStatus();
        if (!s.ready) throw new Error(`${s.why} (гласовете на системата в браузъра също работят офлайн)`);
        return `Piper · ${s.voice}`;
      }));
      out.push(await step("MT5 мост (локален)", "local", async () => {
        const { mt5Status } = await import("../trading/mt5.js");
        const m = mt5Status();
        if (!m.connected) throw new Error("EA не е свързан (мостът е локален; брокерът иска интернет)");
        return `EA свързан${m.account?.login ? ` · #${m.account.login}` : ""}`;
      }));
      // must refuse cleanly
      out.push(await step("AI в облака (Gemini)", "needs-internet", async () => {
        const r = await fetch(`${process.env.NEXORA_GEMINI_URL || "https://generativelanguage.googleapis.com/v1beta"}/models`, { signal: AbortSignal.timeout(8000) });
        return `HTTP ${r.status}`;
      }));
      out.push(await step("Търсене в интернет", "needs-internet", async () => {
        const r = await fetch(process.env.NEXORA_DDG_URL || "https://html.duckduckgo.com/html/", { signal: AbortSignal.timeout(8000) });
        return `HTTP ${r.status}`;
      }));
      out.push(await step("Финансови данни", "needs-internet", async () => {
        const { runCommand } = await import("../finance/engine.js");
        await runCommand("crypto", "quick", { symbols: ["BTC"] });
        return "получени";
      }));
      out.push(await step("Discord / Telegram / имейл", "needs-internet", async () => {
        const r = await fetch("https://discord.com/api/v10/gateway", { signal: AbortSignal.timeout(8000) });
        return `HTTP ${r.status}`;
      }));
      return out;
    });
  } finally {
    off();
  }
  const leaked = attempts.filter((a) => !a.blocked);
  const report = {
    id: uid(8),
    at: Date.now(),
    ms: Date.now() - t0,
    by,
    steps,
    attempts: attempts.length,
    blocked: attempts.filter((a) => a.blocked).length,
    leaked: leaked.map((a) => `${a.host}:${a.port ?? ""}`),
    hosts: [...new Set(attempts.map((a) => a.host))],
    webAssets: webAssetsAudit(),
    works: steps.filter((s) => s.result === "works").map((s) => s.name),
    notOffline: steps.filter((s) => s.kind === "local" && s.result !== "works").map((s) => `${s.name}: ${s.detail}`),
    verdict: leaked.length ? "fail" : steps.some((s) => s.result === "unexpected" || (s.kind === "needs-internet" && s.result === "failed")) ? "fail" : "pass",
  };
  kvSet("offline.lastDrill", report);
  log(report.verdict === "pass" ? "ok" : "warn", "core", `Офлайн тренировка: ${report.works.length} работят офлайн · ${report.blocked} блокирани опита · ${report.leaked.length} изтекли`);
  return report;
}
export const lastDrill = () => kvGet("offline.lastDrill", null);
