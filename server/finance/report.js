// Reports: an HTML report (always — Bulgarian, every number with its source) and a PDF made by the skill pack's own
// generator script, run in an isolated worker ONLY when you approved that exact script hash and Python + reportlab
// are installed. The generator script fills missing fields with DEMO numbers (e.g. a sample entry price), so NEXORA
// passes EVERY field it reads — unknown values as "unknown" — and refuses to run if the script reads a field NEXORA
// does not provide. The reportlab fonts have no Cyrillic, so the PDF text is transliterated to Latin.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { pythonCommand } from "../core/python.js";
import { DATA_DIR } from "../config.js";
import { db } from "../core/db.js";
import { approvedScriptPath } from "../skills/registry.js";
import { DIMENSIONS, gradeOf } from "./score.js";
import { DISCLAIMER, analyzeAsset, getReport } from "./engine.js";

export const REPORT_DIR = () => path.join(DATA_DIR, "finance-reports");
const SCRIPT_ID = { trade: "trading-skills-scripts-generate-trade-pdf-py", crypto: "crypto-skills-scripts-generate-crypto-pdf-py", fx: "trading-skills-scripts-generate-trade-pdf-py" };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const num = (v, unit = "") => (v == null ? "неизвестно" : typeof v === "number" ? `${Math.abs(v) >= 1e6 ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : +v.toPrecision(6)}${unit ? ` ${unit}` : ""}` : String(v));

const BG = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sht", ъ: "a", ь: "y", ю: "yu", я: "ya", ё: "yo", э: "e", ы: "y", є: "ye", і: "i", ї: "yi", ґ: "g" };
/** Bulgarian (Cyrillic) → Latin for the PDF fonts; other characters outside Latin-1 become "?". */
export function translit(s) {
  return String(s ?? "").replace(/[Ѐ-ӿ]/g, (ch) => {
    const l = BG[ch.toLowerCase()] ?? "";
    return ch === ch.toLowerCase() ? l : l.charAt(0).toUpperCase() + l.slice(1);
  }).replace(/[„“”]/g, '"').replace(/[–—]/g, "-").replace(/[^\x00-\xFF]/g, "?");
}

/** The analysis to report on: a given report id, the latest analyze of the symbol, or a fresh one. */
async function source(pack, args) {
  if (args.reportId) {
    const r = getReport(String(args.reportId));
    if (!r || r.status !== "done" || !r.result?.dims) throw new Error("Докладът няма завършен анализ (пусни първо analyze).");
    return { id: r.id, a: r.result };
  }
  const sym = String(args.symbol || [].concat(args.symbols || [])[0] || "").toUpperCase();
  if (!sym) throw new Error("Дай символ или reportId.");
  const row = db.prepare("SELECT id FROM fin_reports WHERE pack = ? AND command = 'analyze' AND status = 'done' AND symbols LIKE ? ORDER BY created_at DESC LIMIT 1").get(pack, `%"${sym}"%`);
  if (row && Date.now() - getReport(row.id).finished_at < 24 * 3600e3) return { id: row.id, a: getReport(row.id).result };
  return { id: `fresh-${Date.now()}`, a: await analyzeAsset(pack, sym) };
}

export function reportHtml(a) {
  const g = a.composite;
  const dims = Object.values(a.dims || {});
  const facts = (a.facts || []).filter((f) => f.status !== "unknown");
  const unknown = (a.facts || []).filter((f) => f.status === "unknown");
  return `<!doctype html><html lang="bg"><head><meta charset="utf-8"><title>${esc(a.symbol)} — анализ</title><style>
body{font:14px/1.5 system-ui,Segoe UI,Arial;margin:32px auto;max-width:900px;color:#111}h1{margin:0}h2{margin-top:28px;border-bottom:1px solid #ddd}table{border-collapse:collapse;width:100%}td,th{border:1px solid #ddd;padding:5px 8px;text-align:left;vertical-align:top}th{background:#f4f4f4}.big{font-size:28px;font-weight:700}.mute{color:#666;font-size:12px}.warn{background:#fff6e0;padding:8px;border-left:3px solid #e0a000}
</style></head><body>
<h1>${esc(a.symbol)} <span class="mute">${esc(a.kind)} · ${new Date().toLocaleString("bg-BG")}</span></h1>
<p class="warn">${esc(DISCLAIMER)}</p>
<p class="big">${g?.score != null ? `${g.score}/100 · ${esc(g.grade)} · ${esc(g.signal)}` : esc(g?.why || "Оценка по измерения (без обща оценка)")}</p>${g?.partial && g?.why ? `<p class="mute">${esc(g.why)}</p>` : ""}
<h2>Измерения</h2><table><tr><th>Измерение</th><th>Тегло</th><th>Оценка</th><th>Подоценки (0–20)</th></tr>
${dims.map((d) => `<tr><td>${esc(d.label)}</td><td>${d.weight ?? "—"}%</td><td><b>${d.score ?? "недостатъчно данни"}</b><div class="mute">${d.known}/${d.of} известни</div></td><td>${Object.values(d.subs).map((s) => `${esc(s.label)}: <b>${s.score ?? "?"}</b>${s.source === "ai" ? " (AI, с доказателства)" : ""} — <span class="mute">${esc(s.why)}</span>`).join("<br>")}</td></tr>`).join("")}</table>
${a.levels ? `<h2>Ориентировъчни нива</h2><p>Цена ${num(a.levels.price)} · стоп ${num(a.levels.stop)} · цел ${num(a.levels.target)} · печалба/риск ${a.levels.riskReward}</p><p class="mute">${esc(a.levels.note)}</p>` : ""}
${a.narrative ? `<h2>Обобщение</h2><p>${esc(a.narrative.summary || "—")}</p><h3>Бичи аргументи</h3><ul>${a.narrative.bull.map((x) => `<li>${esc(x.text)} <span class="mute">[${x.evidence.join(", ")}]</span></li>`).join("") || "<li>—</li>"}</ul><h3>Мечи аргументи</h3><ul>${a.narrative.bear.map((x) => `<li>${esc(x.text)} <span class="mute">[${x.evidence.join(", ")}]</span></li>`).join("") || "<li>—</li>"}</ul>${a.narrative.catalysts.length ? `<h3>Катализатори</h3><ul>${a.narrative.catalysts.map((x) => `<li>${esc(x.text)}</li>`).join("")}</ul>` : ""}${a.narrative.invalidation ? `<p><b>Какво би опровергало картината:</b> ${esc(a.narrative.invalidation)}</p>` : ""}` : `<p class="mute">${esc(a.reviewNote || "")}</p>`}
<h2>Факти и източници</h2><table><tr><th>id</th><th>Факт</th><th>Стойност</th><th>Източник</th><th>Към</th><th>Статус</th></tr>
${facts.map((f) => `<tr><td class="mute">${esc(f.id)}</td><td>${esc(f.label)}</td><td>${esc(num(f.value, f.unit))}</td><td>${f.url ? `<a href="${esc(f.url)}">${esc(f.source)}</a>` : esc(f.source)}</td><td>${esc(f.asOf?.slice(0, 10) || "—")}</td><td>${esc(f.status)}</td></tr>`).join("")}</table>
${unknown.length ? `<h2>Неизвестно (не е налично — не е измислено)</h2><ul>${unknown.map((f) => `<li>${esc(f.label)}: ${esc(f.note)}</li>`).join("")}</ul>` : ""}
<p class="mute">Източници: ${esc((a.sources || []).join(", "))}. Генерирано от NEXORA Financial Intelligence.</p></body></html>`;
}

/** The PDF generator's input, with EVERY field it reads (unknown → "unknown"). */
export function pdfInput(pack, a) {
  const T = translit;
  const g = a.composite;
  const U = "unknown";
  const f = (id) => a.facts?.find((x) => x.id === id);
  const fv = (id, unit = "") => (f(id)?.value != null ? T(num(f(id).value, unit)) : U);
  const cats = Object.fromEntries(Object.values(a.dims).filter((d) => d.score != null).map((d) => [T(d.label), { score: d.score, weight: `${d.weight}%` }]));
  const nar = a.narrative || { bull: [], bear: [], catalysts: [], summary: null, invalidation: null };
  const lv = a.levels;
  const entry = { entry_price: lv ? T(`${num(lv.price)} (current close)`) : U, target_price: lv ? T(num(lv.target)) : U, stop_loss: lv ? T(num(lv.stop)) : U, timeframe: U };
  const scenarios = [];
  const keyLevels = lv ? [{ level: "Resistance (52w high)", price: T(num(lv.resistance)), value: T(num(lv.resistance)), notes: "calculated" }, { level: "Current", price: T(num(lv.price)), value: T(num(lv.price)), notes: "last daily close" }, { level: "Support (52w low)", price: T(num(lv.support)), value: T(num(lv.support)), notes: "calculated" }] : [];
  const common = { date: new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" }), overall_score: g?.score ?? 0, categories: cats, notes: T(DISCLAIMER) };
  if (pack === "crypto") {
    return {
      ...common, token_symbol: a.symbol, token_name: a.symbol,
      technical: { key_levels: keyLevels, trend: T(a.dims.technical?.subs?.trend?.why || U), pattern: T(a.dims.technical?.subs?.pattern?.why || U) },
      tokenomics: { metrics: ["circulating", "max_supply", "fdv_mcap", "circ_ratio"].filter((id) => f(id)).map((id) => ({ metric: T(f(id).label), value: fv(id), notes: T(f(id).status), assessment: "" })) },
      onchain: { metrics: [] },
      sentiment: { fear_greed: fv("fear_greed"), social_buzz: T(a.dims.sentiment?.subs?.social?.why || U), news_tone: T(a.dims.sentiment?.subs?.news?.why || U), community_health: T(a.dims.sentiment?.subs?.community?.why || U) },
      thesis: { bull_case: nar.bull.map((x) => T(x.text)), bear_case: nar.bear.map((x) => T(x.text)), catalysts: nar.catalysts.map((x) => ({ event: T(x.text), date: U, impact: U })), entry_exit: entry },
      risk: { risk_factors: Object.values(a.dims.risk?.subs || {}).map((s) => ({ factor: T(s.label), probability: U, impact: s.score ?? U, notes: T(s.why) })), position_recommendation: "Not provided (educational analysis, no position sizing advice).", scenarios },
    };
  }
  return {
    ...common, ticker: a.symbol, company_name: T(f("company")?.value || a.symbol),
    technical: { key_levels: keyLevels, indicators: ["rsi14", "ema50", "ema200", "atr14", "hv_annual"].filter((id) => f(id)).map((id) => ({ indicator: T(f(id).label), value: fv(id), interpretation: T(f(id).status) })) },
    fundamental: { metrics: ["pe", "ps", "revenue_growth", "op_margin", "debt_equity", "current_ratio"].filter((id) => f(id)).map((id) => ({ metric: T(f(id).label), value: fv(id), sector_avg: U, assessment: T(f(id).status) })), valuation_assessment: T(a.dims.fundamental?.subs?.valuation?.why || U), moat: { rating: a.dims.fundamental?.subs?.moat?.score != null ? String(a.dims.fundamental.subs.moat.score) + "/20" : U, sources: [] } },
    thesis: { bull_case: nar.bull.map((x) => T(x.text)), bear_case: nar.bear.map((x) => T(x.text)), catalysts: nar.catalysts.map((x) => ({ event: T(x.text), impact: U, probability: U })), entry_exit: entry },
    risk: { risk_reward_ratio: lv ? `${lv.riskReward}:1` : U, recommended_position_size: "Not provided (educational analysis).", max_drawdown_scenario: fv("max_drawdown", "%"), volatility: fv("hv_annual", "%"), correlation: fv("corr_bench"), sizing_methodology: "Not provided.", scenarios },
  };
}

/** Every key the script reads with .get("…") — all must be present in our input (or the script inserts demo data). */
export function missingKeys(scriptText, input) {
  const read = [...new Set([...scriptText.matchAll(/\.get\("([a-z_0-9]+)"/g)].map((m) => m[1]))];
  const have = new Set();
  const walk = (o) => {
    if (Array.isArray(o)) return o.forEach(walk);
    if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) {
      have.add(k);
      walk(v);
    }
  };
  walk(input);
  // keys of list items that may legitimately be absent when the list is empty
  const itemKeys = new Set(["level", "price", "notes", "indicator", "value", "interpretation", "metric", "sector_avg", "assessment", "event", "date", "impact", "probability", "scenario", "return", "trigger", "factor", "trend", "score", "weight"]);
  return read.filter((k) => !have.has(k) && !itemKeys.has(k));
}

export function pythonStatus() {
  const py = pythonCommand();
  if (!py) return { ok: false, why: "Python не е намерен" };
  const v = spawnSync(py, ["--version"], { encoding: "utf8", timeout: 8000, windowsHide: true });
  if (v.status !== 0) return { ok: false, why: "Python не е намерен" };
  const rl = spawnSync(py, ["-I", "-c", "import reportlab;print(reportlab.Version)"], { encoding: "utf8", timeout: 15000, windowsHide: true });
  if (rl.status !== 0) return { ok: false, python: (v.stdout || v.stderr).trim(), why: "липсва Python пакетът reportlab (инсталира се с: python -m pip install reportlab)" };
  return { ok: true, python: (v.stdout || v.stderr).trim(), reportlab: rl.stdout.trim() };
}

/** Run the approved generator in an isolated worker: own temp folder, minimal environment, no shell, time limit. */
export async function makePdf(pack, a, outPath) {
  const sc = approvedScriptPath(SCRIPT_ID[a.pack === "fx" ? "fx" : pack]);
  if (!sc.ok) return { ok: false, why: sc.why };
  const py = pythonStatus();
  if (!py.ok) return { ok: false, why: py.why };
  if (!a.composite || a.composite.score == null) return { ok: false, why: "няма обща оценка (недостатъчно данни) — PDF генераторът изисква такава" };
  const input = pdfInput(a.pack === "crypto" ? "crypto" : "trade", a);
  const missing = missingKeys(fs.readFileSync(sc.path, "utf8"), input);
  if (missing.length) return { ok: false, why: `скриптът чете полета, които NEXORA не подава (${missing.join(", ")}) — щеше да сложи примерни данни, затова не се пуска` };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-pdf-"));
  const inPath = path.join(work, "in.json"), tmpOut = path.join(work, "out.pdf");
  fs.writeFileSync(inPath, JSON.stringify(input));
  const env = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT || "", TEMP: work, TMP: work, TMPDIR: work, PYTHONDONTWRITEBYTECODE: "1", PYTHONNOUSERSITE: "1" };
  const code = await new Promise((resolve) => {
    const p = spawn(pythonCommand(), ["-I", sc.path, inPath, tmpOut], { cwd: work, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => (err += d).length > 4000 && (err = err.slice(-4000)));
    const t = setTimeout(() => p.kill(), 60000);
    p.on("close", (c) => {
      clearTimeout(t);
      resolve({ c, err });
    });
    p.on("error", (e) => {
      clearTimeout(t);
      resolve({ c: -1, err: e.message });
    });
  });
  try {
    if (code.c !== 0 || !fs.existsSync(tmpOut)) return { ok: false, why: `генераторът спря с грешка: ${String(code.err).trim().split("\n").slice(-2).join(" ").slice(0, 300)}` };
    const head = fs.readFileSync(tmpOut).subarray(0, 5).toString();
    if (head !== "%PDF-") return { ok: false, why: "генераторът не върна PDF" };
    fs.copyFileSync(tmpOut, outPath);
    return { ok: true, path: outPath, scriptSha: sc.sha256.slice(0, 12), note: "Текстът в PDF е на латиница (шрифтовете на генератора нямат кирилица); пълният доклад на български е HTML." };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

export async function buildReport(pack, args) {
  const { id, a } = await source(pack, args);
  fs.mkdirSync(REPORT_DIR(), { recursive: true });
  const base = String(id).replace(/[^a-zA-Z0-9-]/g, "");
  fs.writeFileSync(path.join(REPORT_DIR(), `${base}.html`), reportHtml(a));
  const pdf = await makePdf(pack, a, path.join(REPORT_DIR(), `${base}.pdf`));
  return { symbol: a.symbol, analysisId: id, html: `/api/finance/files/${base}.html`, pdf: pdf.ok ? `/api/finance/files/${base}.pdf` : null, pdfStatus: pdf, composite: a.composite, disclaimer: DISCLAIMER };
}
export { gradeOf, DIMENSIONS };
