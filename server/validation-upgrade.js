// Production Validation checks for the upgrade (Phases 1-3, 6-8, 10). Read-only like the others: nothing is
// downloaded, run or sent — the PDF generator, Whisper and Piper are only looked for, never started here.
import fs from "node:fs";
import path from "node:path";
import { db } from "./core/db.js";

const r = (status, detail, fix = null) => ({ status, detail, fix });
const pass = (d) => r("pass", d);
const warn = (d, fix) => r("warn", d, fix);
const fail = (d, fix) => r("fail", d, fix);
const skip = (d, fix = null) => r("skip", d, fix);
const days = (ms) => Math.round(ms / 86400e3);

export const UPGRADE_CHECKS = [
  { id: "privacy", area: "ai", title: "Поверителност и разписки на AI", run: async () => {
    const { gatewaySettings } = await import("./ai-gateway.js");
    const s = gatewaySettings();
    const n = db.prepare("SELECT COUNT(*) n, SUM(1 - ok) bad FROM ai_receipts WHERE at > ?").get(Date.now() - 7 * 86400e3);
    return pass(`режим ${s.privacy}${s.pin ? ` · закачен ${s.pin.provider} ${s.pin.model}` : ""} · ${n.n} разписки за 7 дни${n.bad ? ` (${n.bad} неуспешни)` : ""}`);
  } },
  { id: "skills", area: "security", title: "Skills (недоверени пакети)", run: async () => {
    const { listSkills, listScripts } = await import("./skills/registry.js");
    const s = listSkills(), sc = listScripts();
    if (!s.length) return skip("няма внесени skills");
    const changed = s.filter((x) => x.status === "changed");
    const staleScripts = sc.filter((x) => x.approved_sha && !x.approved);
    if (changed.length || staleScripts.length) return warn(`${changed.length} променени skills (изключени), ${staleScripts.length} скрипта променени след одобрение`, "Nexora › Skills — прегледай текста и разреши/одобри отново.");
    const enabled = s.filter((x) => x.enabled).length;
    return pass(`${s.length} внесени · ${enabled} разрешени · ${sc.filter((x) => x.approved).length}/${sc.length} скрипта одобрени (по хеш)`);
  } },
  { id: "finance", area: "ai", title: "Финансов анализ", run: async () => {
    const { listSkills } = await import("./skills/registry.js");
    const rub = listSkills().filter((x) => x.enabled && x.allowed.includes("finance")).length;
    const fails = db.prepare("SELECT COUNT(*) n FROM fin_reports WHERE status = 'failed' AND created_at > ?").get(Date.now() - 7 * 86400e3).n;
    if (!rub) return warn("рубриките от skill пакетите не са разрешени — оценките работят, но AI прегледът е без тях", "Nexora › Skills › „Разреши всички за Financial Intelligence“.");
    return fails > 5 ? warn(`${fails} неуспешни анализа за 7 дни`, "Трейдинг › Финансов анализ — виж грешките (често: източник недостъпен или SEC иска NEXORA_SEC_USER_AGENT).") : pass(`${rub} рубрики разрешени`);
  } },
  { id: "holo", area: "core", title: "HOLO и Knowledge Galaxy (без интернет)", run: async () => {
    const { holoBuild, HOLO_DIR } = await import("./knowledge/holo.js");
    const b = holoBuild();
    if (!b) return warn("HOLO файловете липсват", "Върни папката references/nexora-upgrade/holo-gestures-free или задай NEXORA_HOLO_DIR.");
    if (b.external.length) return fail(`страницата сочи към интернет: ${b.external.join(", ")}`, "Провери server/knowledge/holo.js (премахването на CDN).");
    const missing = ["vendor/vision_bundle.mjs", "vendor/hand_landmarker.task", "vendor/three.module.js"].filter((f) => !fs.existsSync(path.join(HOLO_DIR(), f)));
    return missing.length ? fail(`липсват ${missing.join(", ")}`, "Върни vendor/ от архива holo-gestures-free.") : pass("всички библиотеки и моделът за ръцете са локални");
  } },
  { id: "recall", area: "security", title: "Total Recall (разговорите се пазят локално)", run: async () => {
    const { recallSettings } = await import("./knowledge/graph.js");
    const n = db.prepare("SELECT COUNT(*) n FROM recall").get().n;
    return pass(`${recallSettings().chats ? "пази разговорите" : "разговорите НЕ се пазят"} · ${n} момента · само на този компютър`);
  } },
  { id: "localai", area: "ai", title: "Локален AI (Ollama)", run: async () => {
    const { gatewaySettings, isLocalUrl, ollamaModelName } = await import("./ai-gateway.js");
    const s = gatewaySettings();
    const want = ollamaModelName();
    let models = null;
    try {
      const { ollamaModels } = await import("./ai-ollama.js");
      models = await ollamaModels();
    } catch {}
    if (!models) return s.privacy === "strict-offline" ? fail("строго офлайн, но Ollama не отговаря — AI не работи", "Пусни Ollama и инсталирай модел (Nexora › Глас › Voice Studio).") : skip("Ollama не отговаря (не е нужен, освен за офлайн)");
    if (!want) return s.privacy === "strict-offline" ? fail(`строго офлайн, но не е избран локален модел (${models.length} инсталирани)`, "Nexora › AI Gateway › Ollama модел.") : warn(`Ollama работи (${models.length} модела), но не е избран модел`, "Инсталирай препоръчания (Voice Studio) и го избери в AI Gateway, за да работи AI и без интернет.");
    if (!models.some((m) => m === want || m.split(":")[0] === want)) return fail(`избраният модел ${want} не е инсталиран`, `ollama pull ${want}`);
    return isLocalUrl(s.ollamaUrl) ? pass(`Ollama · ${want} (на този компютър)`) : warn(`Ollama · ${want} на ${s.ollamaUrl} (не е на този компютър)`, "За офлайн сложи Ollama на този компютър.");
  } },
  { id: "localvoice", area: "ai", title: "Локален глас (Whisper / Piper)", run: async () => {
    const { sttStatus, piperStatus, studioSettings } = await import("./voice/local.js");
    const stt = await sttStatus(), pi = piperStatus(), st = studioSettings();
    if (st.wakeWord && !stt.ready) return fail("wake word е включен, но няма локален Whisper", "Инсталирай Whisper (Voice Studio) или изключи wake word.");
    if (!stt.ready && !pi.ready) return skip("не са инсталирани — слушането е през браузъра (облак)", "Voice Studio показва какво да инсталираш.");
    return pass(`${stt.ready ? `разпознаване: ${stt.engine} · ${stt.model}` : "разпознаване: браузъра"} · ${pi.ready ? `глас: Piper` : "глас: ElevenLabs / системата"}`);
  } },
  { id: "offline", area: "core", title: "Офлайн тренировка", run: async () => {
    const { lastDrill } = await import("./core/offline.js");
    const d = lastDrill();
    if (!d) return warn("още не е пускана", "Контрол › Мрежа и офлайн › „Офлайн тренировка“.");
    if (d.leaked.length) return fail(`при тренировката излязоха връзки: ${d.leaked.join(", ")}`, "Виж кой модул ги прави (Контрол › Мрежа и офлайн).");
    const age = Date.now() - d.at;
    return age > 30 * 86400e3 ? warn(`последна преди ${days(age)} дни`, "Пусни я отново след големи промени.") : pass(`${d.works.length} неща работят офлайн · ${d.blocked} опита навън, всички блокирани`);
  } },
  { id: "webassets", area: "core", title: "Страницата не зарежда нищо отвън", run: async () => {
    const { webAssetsAudit } = await import("./core/offline.js");
    const w = webAssetsAudit();
    if (!w.length) return pass("всичко се зарежда от NEXORA");
    const hosts = [...new Set(w.map((x) => x.host))];
    return warn(`зарежда от ${hosts.join(", ")} (шрифтове) — в строго офлайн се пропускат`, "Само Creative Studio тегли шрифт на марката от Google. Самият интерфейс ползва вградени шрифтове.");
  } },
];
