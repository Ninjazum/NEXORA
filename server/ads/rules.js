// Spend guard and profit-based optimisation. Everything that touches an ad account is requested as an Autopilot action:
//   • hard spending limit reached → pause all active campaigns (protective: runs in ASSISTED too)
//   • losing ads → pause (autonomous) / approval (assisted) — only for campaigns linked to a product (real margins)
//   • winners → budget increase, which ALWAYS needs your approval
//   • A/B tests → pause the losers once the winner is statistically significant
import { kvGet, kvSet, execLog } from "../core/db.js";
import { getPolicy, requestAction, effectiveMode } from "../core/policy.js";
import { bus } from "../bus.js";
import { addTask, listTasks } from "../tasks.js";
import { adsDb } from "./store.js";
import { performance, spendToday, spendMonth, activeDailyBudget, budgetHolders, minutesSinceSync } from "./ops.js";
import { listExperiments, evaluateExperiment, setExperiment } from "./creatives.js";

const today = () => new Date().toLocaleDateString("sv-SE");
// One key per guard run: a campaign switched back on while still over the cap is stopped again at the next check
// (pausing an already paused campaign is refused in prepare, so repeating is harmless).
function oncePerDay(tag, fn) {
  const k = `ads.once.${tag}`;
  if (kvGet(k, null) === today()) return;
  kvSet(k, today());
  fn();
}
const event = (title, text) => bus.emit("commerce.event", { kind: "ads", title, text });

/** Hard limit: the ad_spend budget (daily + monthly) against real platform spend. */
export async function spendGuard() {
  const P = getPolicy();
  const cap = P.budgets.ad_spend, L = P.limits.marketing;
  const runId = Date.now().toString(36);
  const spentDay = spendToday(), spentMonth = spendMonth();
  const active = adsDb.get().campaigns.filter((c) => c.status === "ACTIVE");
  // Platforms report spend with a delay: add what the active budgets can have spent since the data was produced.
  const lagMin = Math.min(24 * 60, (Number.isFinite(minutesSinceSync()) ? minutesSinceSync() : 0) + L.reportingLagMin);
  const reserve = +(activeDailyBudget() * (1 + L.platformOverspendPct / 100) * (lagMin / 1440)).toFixed(2);
  const effDay = +(spentDay + reserve).toFixed(2), effMonth = +(spentMonth + reserve).toFixed(2);
  const stopAt = (v) => v * (1 - L.safetyMarginPct / 100);
  const out = { spentDay, spentMonth, reserve, effDay, capDay: cap.daily, capMonth: cap.monthly, stopAtDay: +stopAt(cap.daily).toFixed(2), active: active.length, paused: [], level: "ok" };
  if (!active.length) return finish(out);
  if (!(cap.daily > 0) || !(cap.monthly > 0)) {
    out.level = "nocap";
    if (L.noCapAction === "pause") {
      for (const c of active) {
        const r = await requestAction("ads.pause", { platform: c.platform, level: "campaign", id: c.id, name: c.name, reason: "няма лимит на разхода в NEXORA", protective: true }, { trigger: "auto", requestedBy: "Spend Guard", idemKey: `nocap:${c.platform}:${c.id}:${runId}` }).catch((e) => ({ status: "error", reason: e.message }));
        out.paused.push({ name: c.name, status: r.status });
      }
      oncePerDay("nocap", () => event("🛑 Реклами без лимит — спрени", `${active.length} активни кампании без лимит „Реклама“ в NEXORA. Спрени са (правило „при лимит 0: спри“). Задай лимит в Autopilot › Бюджети.`));
    } else oncePerDay("nocap", () => event("⚠ Реклами без лимит в NEXORA", `${active.length} активни кампании, а бюджетът „Реклама“ е 0. Задай дневен и месечен лимит в Autopilot › Бюджети — без него NEXORA не може да пази разхода. (Може да избереш автоматично спиране в Реклама › Правила.)`));
    return finish(out);
  }
  const over = effDay >= stopAt(cap.daily) ? `дневният лимит ${cap.daily} € е почти достигнат (отчетени ${spentDay} € + резерв за неотчетено ${reserve} €)` : effMonth >= stopAt(cap.monthly) ? `месечният лимит ${cap.monthly} € е почти достигнат (${spentMonth} € + резерв ${reserve} €)` : null;
  if (over) {
    out.level = "stop";
    for (const c of active) {
      const r = await requestAction("ads.pause", { platform: c.platform, level: "campaign", id: c.id, name: c.name, reason: over, protective: true }, { trigger: "auto", requestedBy: "Spend Guard", idemKey: `cap:${c.platform}:${c.id}:${runId}` }).catch((e) => ({ status: "error", reason: e.message }));
      out.paused.push({ name: c.name, status: r.status });
    }
    oncePerDay("capstop", () => event("🛑 Рекламите са спрени — лимит", `${over}. Спрени ${out.paused.filter((p) => p.status === "executed").length} кампании.`));
  } else if (effDay >= (cap.daily * L.warnAtPct) / 100) {
    out.level = "warn";
    oncePerDay("capwarn", () => event("⚠ Рекламен разход", `${spentDay} от дневния лимит ${cap.daily} (${L.warnAtPct}%+).`));
  }
  const planned = activeDailyBudget();
  if (planned * (1 + L.platformOverspendPct / 100) > cap.daily) {
    out.overPlanned = planned;
    oncePerDay("planned", () => event("⚠ Бюджетите са над лимита", `Активните дневни бюджети са общо ${planned}, лимитът е ${cap.daily}. Spend Guard ще спре всичко при достигане на лимита.`));
  }
  return finish(out);
}
function finish(out) {
  kvSet("ads.guard", { at: Date.now(), ...out });
  return out;
}
export const lastGuard = () => kvGet("ads.guard", null);

/** Profit rules over the last 3 days. */
export async function optimize() {
  const L = getPolicy().limits.marketing;
  const out = { paused: [], scale: [], notes: [] };
  if (effectiveMode("marketing") === "manual") return { skipped: "Marketing Engine е в ръчен режим или изключен" };
  // Meta: decide per ad; TikTok: per ad group (NEXORA cannot pause single TikTok ads)
  const units = [...performance("ad", { days: 3, platform: "meta" }).map((x) => ({ ...x, level: "ad" })), ...performance("adset", { days: 3, platform: "tiktok" }).map((x) => ({ ...x, level: "adset" }))];
  for (const u of units.filter((x) => x.status === "ACTIVE")) {
    if (!u.productId) {
      if (u.spend > 0 && u.roas != null && u.roas < L.defaultBreakEvenRoas * L.minRoasFactor) out.notes.push(`${u.name}: ROAS ${u.roas} — свържи кампанията с продукт, за да реша по печалба`);
      continue;
    }
    let reason = null;
    if (u.breakEvenCpa > 0 && u.purchases === 0 && u.spendEur >= u.breakEvenCpa * L.killSpendMultiple) reason = `${u.spendEur} € разход без продажба (праг ${(u.breakEvenCpa * L.killSpendMultiple).toFixed(2)} €)`;
    else if (u.breakEvenRoas && u.roas != null && u.spendEur >= 2 * u.breakEvenCpa && u.roas < u.breakEvenRoas * L.minRoasFactor) reason = `ROAS ${u.roas} < ${(u.breakEvenRoas * L.minRoasFactor).toFixed(2)} (break-even ${u.breakEvenRoas}), печалба ${u.profit}`;
    if (!reason) continue;
    const r = await requestAction("ads.pause", { platform: u.platform, level: u.level, id: u.id, name: u.name, reason }, { trigger: "auto", requestedBy: "Profit Rules", idemKey: `rule:${u.platform}:${u.id}:${today()}` }).catch((e) => ({ status: "error", reason: e.message }));
    out.paused.push({ name: u.name, reason, status: r.status });
  }
  for (const c of performance("campaign", { days: 3 }).filter((x) => x.status === "ACTIVE" && x.productId)) {
    if (c.purchases >= 3 && c.profit > 0 && c.breakEvenRoas && c.roas >= c.breakEvenRoas * L.scaleRoasFactor) {
      for (const h of budgetHolders(c.platform, c.id)) {
        const to = +Math.min(L.maxDailyBudgetPerCampaign, h.dailyBudget * (1 + L.scaleStepPct / 100)).toFixed(2);
        if (to <= h.dailyBudget) continue;
        const r = await requestAction("ads.set_budget", { platform: c.platform, level: h.level, id: h.id, name: h.name, from: h.dailyBudget, to, reason: `ROAS ${c.roas} ≥ ${(c.breakEvenRoas * L.scaleRoasFactor).toFixed(2)}, ${c.purchases} продажби, печалба ${c.profit}` }, { trigger: "auto", requestedBy: "Profit Rules", idemKey: `scale:${c.platform}:${h.id}:${today()}` }).catch((e) => ({ status: "error", reason: e.message }));
        out.scale.push({ name: h.name, from: h.dailyBudget, to, status: r.status });
      }
    }
  }
  out.experiments = await runExperiments();
  kvSet("ads.optimize", { at: Date.now(), ...out });
  if (out.notes.length) oncePerDay("unlinked", () => {
    const title = "Реклама: свържи кампаниите с продукти (решения по печалба)";
    if (!listTasks().some((t) => t.title === title && t.status !== "done")) addTask({ title, dept: "marketing", priority: "normal", createdBy: "Profit Rules" });
  });
  return out;
}
export const lastOptimize = () => kvGet("ads.optimize", null);

async function runExperiments() {
  const L = getPolicy().limits.marketing;
  const out = [];
  for (const e of listExperiments().filter((x) => x.status === "running")) {
    const res = evaluateExperiment(e, { minImpressions: L.minImpressionsAB });
    setExperiment(e.id, { result: res });
    if (!res.winner) continue;
    setExperiment(e.id, { status: "decided", result: res });
    execLog("marketing", "ab", "decided", `A/B „${e.name}“: печели ${res.winner}`, e.id);
    event(`🧪 A/B: „${e.name}“`, `Печели ${res.winner} (${e.metric.toUpperCase()}). Губещите вариации се спират.`);
    for (const v of e.variants.filter((x) => x.label !== res.winner)) {
      const level = e.platform === "meta" ? "ad" : null;
      if (!level) continue; // TikTok: single ads cannot be paused through NEXORA
      const r = await requestAction("ads.pause", { platform: e.platform, level, id: v.adId, name: `${e.name} · ${v.label}`, reason: `загуби A/B теста (${e.metric})` }, { trigger: "auto", requestedBy: "A/B Test", idemKey: `ab:${e.id}:${v.adId}` }).catch((err) => ({ status: "error", reason: err.message }));
      out.push({ experiment: e.name, variant: v.label, status: r.status });
    }
  }
  return out;
}
