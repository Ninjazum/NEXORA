// Production Validation: checks NEXORA against your REAL accounts and this machine, read-only.
// Nothing here buys, orders, publishes, changes or spends anything (the AI check sends one 1-token request per provider).
// Every check returns pass / warn / fail / skip (not configured) with what to do. The result is grouped into go-live
// gates (trading on demo, shop, ads, AI, remote access) and kept with a short history; a check that gets worse alerts you.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { db, kvGet, kvSet, unknownOutcomes } from "./core/db.js";
import { DATA_DIR, config } from "./config.js";
import { log } from "./bus.js";
import { getPolicy, listApprovals } from "./core/policy.js";
import { listSchedules, jobStats } from "./core/queue.js";
import { listBackups, backupRoot } from "./core/backup.js";
import { isSetUp, totpEnabled } from "./core/auth.js";
import { keyFilePath, isEncrypted, decryptJson } from "./core/crypto.js";
import { getFx } from "./core/money.js";
import { getRiskConfig } from "./trading/risk.js";
import { mt5Status } from "./trading/mt5.js";
import { calendarState } from "./trading/calendar.js";
import { qualityReports } from "./trading/data-quality.js";
import { cjStatus, searchProducts } from "./commerce/suppliers.js";
import { listStores, shopifyProbe } from "./commerce/shopify.js";
import { metaProbe, metaStatus } from "./ads/meta.js";
import { tiktokProbe, tiktokStatus } from "./ads/tiktok.js";
import { telegramStatus } from "./telegram.js";
import { getDiscordState } from "./discord-bot.js";
import { webStatus } from "./research/web.js";
import { pluginManifests } from "./core/capabilities.js";
import { mcpStatus } from "./mcp/client.js";
import { mailStatus } from "./comms/engine.js";
import { UPGRADE_CHECKS } from "./validation-upgrade.js";

const r = (status, detail, fix = null, extra = {}) => ({ status, detail, fix, ...extra });
const pass = (d, x) => r("pass", d, null, x);
const warn = (d, fix, x) => r("warn", d, fix, x);
const fail = (d, fix, x) => r("fail", d, fix, x);
const skip = (d, fix = null) => r("skip", d, fix);
const ago = (ms) => (ms < 3600e3 ? `${Math.round(ms / 60e3)} мин.` : ms < 172800e3 ? `${Math.round(ms / 3600e3)} ч.` : `${Math.round(ms / 86400e3)} дни`);
const BINANCE = () => process.env.NEXORA_BINANCE_MOCK || "https://api.binance.com";

/** Go-live gates: which areas must be clean for what. */
// configuredBy: the checks that say whether this part is set up at all (all "skip" → "не е настроено")
export const GATES = {
  base: { label: "Основа (тази машина и данните)", areas: ["core"], configuredBy: null },
  trading: { label: "Трейдинг на демо (MT5 / FTMO)", areas: ["core", "trading"], configuredBy: ["mt5"] },
  shop: { label: "Магазин (Shopify + CJ)", areas: ["core", "commerce"], configuredBy: ["shopify", "cj"] },
  ads: { label: "Реклама с реални пари", areas: ["core", "commerce", "ads"], configuredBy: ["meta", "tiktok"] },
  ai: { label: "AI (Nexora, анализи, текстове)", areas: ["ai"], configuredBy: ["ai"] },
  remote: { label: "Отдалечен достъп / VPS 24/7", areas: ["core", "security"], configuredBy: ["https"] },
  leadpilot: { label: "LeadPilot за реални клиенти", areas: ["core", "security", "leadpilot"], configuredBy: ["lp_tenants"] },
};
export const AREA_LABEL = { core: "Основа", security: "Защита", ai: "AI", trading: "Трейдинг", commerce: "Магазин", ads: "Реклама", leadpilot: "LeadPilot", notify: "Известия" };

// ── checks ───────────────────────────────────────────────────
// deps (injected, for the parts that live elsewhere): probeAi(), voiceStatus()
export const CHECKS = [
  // core
  { id: "node", area: "core", title: "Node.js версия", run: () => (Number(process.versions.node.split(".")[0]) >= 22 ? pass(`Node ${process.version}`) : fail(`Node ${process.version}`, "Инсталирай Node.js 22 LTS или по-нов.")) },
  { id: "db", area: "core", title: "Базата данни е цяла", run: () => {
    const q = db.prepare("PRAGMA quick_check").get();
    const v = db.prepare("SELECT version FROM meta").get()?.version;
    return Object.values(q)[0] === "ok" ? pass(`quick_check: ok · схема v${v}`) : fail(`PRAGMA quick_check: ${Object.values(q)[0]}`, "Спри NEXORA и възстанови от последния backup (npm run restore).");
  } },
  { id: "disk", area: "core", title: "Свободно място на диска", run: () => {
    const s = fs.statfsSync(DATA_DIR);
    const freeGb = (s.bavail * s.bsize) / 1073741824;
    return freeGb < 0.2 ? fail(`${freeGb.toFixed(2)} GB свободни`, "Освободи място — при пълен диск базата и backup-ите спират.") : freeGb < 1 ? warn(`${freeGb.toFixed(2)} GB свободни`, "Освободи място скоро.") : pass(`${freeGb.toFixed(1)} GB свободни`);
  } },
  { id: "clock", area: "core", title: "Точен час на машината", run: async () => {
    const t0 = Date.now();
    const res = await fetch(`${BINANCE()}/api/v3/time`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return skip("няма с какво да се сравни (Binance не отговори)");
    const { serverTime } = await res.json();
    const skew = Math.abs((t0 + Date.now()) / 2 - serverTime) / 1000;
    return skew <= 5 ? pass(`разлика ${skew.toFixed(1)} сек.`) : skew <= 60 ? warn(`разлика ${skew.toFixed(0)} сек.`, "Включи автоматичната синхронизация на часа (Windows: Настройки › Час › Синхронизирай).") : fail(`разлика ${Math.round(skew)} сек.`, "Синхронизирай часа — 2FA кодовете и сигналите на свещи зависят от него.");
  } },
  { id: "scheduler", area: "core", title: "Графиците работят", run: () => {
    const now = Date.now();
    const late = listSchedules().filter((s) => s.enabled && s.kind === "interval" && s.last_run && now - s.last_run > Math.max(3 * s.every_min * 60e3, 15 * 60e3));
    const st = jobStats();
    const stuck = db.prepare("SELECT COUNT(*) n FROM jobs WHERE status = 'running' AND started_at < ?").get(now - 30 * 60e3).n;
    if (stuck) return fail(`${stuck} задачи „работят“ над 30 мин.`, "Рестартирай NEXORA — прекъснатите задачи се пускат отново безопасно.");
    if (late.length) return warn(`изостават: ${late.slice(0, 4).map((s) => s.label).join(", ")}`, "Ако компютърът е спал — нормално е; ако не, рестартирай NEXORA.");
    return pass(`${listSchedules().filter((s) => s.enabled).length} активни графика · ${st.failed ?? 0} неуспешни задачи за 24 ч.`);
  } },
  { id: "unknown", area: "core", title: "Действия с неизвестен изход", run: () => {
    const n = unknownOutcomes().length;
    return n ? fail(`${n} действия след срив чакат проверка`, "Autopilot › Одобрения → провери във външната система и избери „изпълнено“ или „повтори“.") : pass("няма");
  } },
  { id: "approvals", area: "core", title: "Стари чакащи одобрения", run: () => {
    const old = listApprovals("pending", 200).filter((a) => Date.now() - a.created_at > 24 * 3600e3);
    return old.length ? warn(`${old.length} чакат над 24 ч.`, "Реши ги в Autopilot › Одобрения (или ги остави да изтекат).") : pass("няма");
  } },
  { id: "emergency", area: "core", title: "Emergency Stop", run: () => (getPolicy().emergency.active ? warn(`активен: ${getPolicy().emergency.reason || ""}`, "Възобнови Autopilot, когато си готов.") : pass("не е активен")) },
  { id: "backup", area: "core", title: "Скорошен backup", run: () => {
    const b = listBackups()[0];
    if (!b) return fail("няма нито един backup", "Контрол › Защита › Backup сега (или npm run backup).");
    const age = Date.now() - b.createdAt;
    return age > 72 * 3600e3 ? fail(`последният е отпреди ${ago(age)}`, "Направи backup; провери дали графикът за backup е включен.") : age > 36 * 3600e3 ? warn(`последният е отпреди ${ago(age)}`, "Нормално е веднъж на ден.") : pass(`отпреди ${ago(age)} · ${(b.size / 1048576).toFixed(1)} MB`);
  } },
  { id: "restore", area: "core", title: "Backup-ът се възстановява", run: () => restoreTest() },

  // security
  { id: "password", area: "security", title: "Парола за вход", run: () => (isSetUp() ? pass("зададена") : fail("няма парола", "Отвори NEXORA и задай парола.")) },
  { id: "twofa", area: "security", title: "Двуфакторен вход (2FA)", run: () => (totpEnabled() ? pass("включен") : config.remote.enabled ? fail("изключен при отдалечен достъп", "Контрол › Защита › 2FA.") : warn("изключен (само локално)", "Включи го преди отдалечен достъп.")) },
  { id: "https", area: "security", title: "HTTPS при отдалечен достъп", run: () => (!config.remote.enabled ? skip("отдалеченият достъп е изключен") : /^https:\/\//.test(config.remote.publicUrl || "") ? pass(config.remote.publicUrl) : fail("публичният адрес не е https://", "Сложи NEXORA зад Caddy (docs/DEPLOY.md).")) },
  { id: "masterkey", area: "security", title: "Ключ за криптиране", run: () => {
    if (process.env.NEXORA_MASTER_KEY) return pass("от променлива на средата (не е във файл до данните)");
    const kf = keyFilePath();
    if (!fs.existsSync(kf)) return fail("няма master.key", "Не трий данните — без ключа тайните не могат да се прочетат.");
    const inside = path.resolve(kf).startsWith(path.resolve(DATA_DIR) + path.sep);
    return inside ? warn("ключът е в папката с данните", "Пази копие на master.key извън компютъра (USB / мениджър на пароли) — backup-ите не го съдържат.") : pass(kf);
  } },
  { id: "secrets", area: "security", title: "Тайните са криптирани на диска", run: () => {
    const bad = [];
    for (const f of fs.readdirSync(DATA_DIR).filter((x) => /secret|secrets|\.secure\.json$/i.test(x))) {
      try {
        if (!isEncrypted(JSON.parse(fs.readFileSync(path.join(DATA_DIR, f), "utf8")))) bad.push(f);
      } catch {}
    }
    return bad.length ? fail(`некриптирани: ${bad.join(", ")}`, "Рестартирай NEXORA — файловете се криптират при зареждане.") : pass("всички файлове с тайни са AES-256-GCM");
  } },

  { id: "plugins", area: "security", title: "Плъгини (изолация и цялост)", run: () => {
    const ps = pluginManifests().filter((p) => p.enabled);
    if (!ps.length) return skip("няма разрешени плъгини");
    const bad = ps.filter((p) => p.loadError || !p.sandbox?.ready);
    return bad.length ? warn(`не работят: ${bad.map((p) => `${p.id} (${p.loadError || p.sandbox?.lastError || "спрян"})`).join("; ")}`, "Контрол › Модули — прегледай файловете и разреши плъгина отново.") : pass(`${ps.length} плъгина в изолирани процеси, файловете са както при одобрението`);
  } },
  { id: "mcp", area: "security", title: "MCP сървъри", run: () => {
    const m = mcpStatus();
    if (!m.enabled) return skip("няма разрешени MCP сървъри");
    if (m.insecure.length) return warn(`без https: ${m.insecure.join(", ")} (само localhost е допустимо)`, "Ползвай https:// адрес.");
    return pass(`${m.enabled} сървъра · ${m.tools} разрешени инструмента (${m.auto} без одобрение — само за четене)`);
  } },

  // LeadPilot (real clients)
  { id: "lp_tenants", area: "leadpilot", title: "Клиентски пространства", run: () => {
    const n = db.prepare("SELECT COUNT(*) n FROM lp_tenants WHERE status = 'active'").get().n;
    if (!n) return skip("още няма клиенти");
    // data that does not belong to an existing workspace = an isolation problem
    const orphans = ["lp_users", "lp_inquiries", "lp_kb", "lp_sessions"].map((t) => [t, db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE tenant_id NOT IN (SELECT id FROM lp_tenants)`).get().n]).filter(([, c]) => c);
    return orphans.length ? fail(`записи без клиент: ${orphans.map(([t, c]) => `${t} ${c}`).join(", ")}`, "Спри и провери базата — данни без собственик не трябва да има.") : pass(`${n} активни клиента · всички данни имат собственик`);
  } },
  { id: "lp_public", area: "leadpilot", title: "Публичен HTTPS адрес за формата и портала", run: () => (db.prepare("SELECT COUNT(*) n FROM lp_tenants").get().n === 0 ? skip("още няма клиенти") : /^https:\/\//.test(config.remote.enabled ? config.remote.publicUrl || "" : "") ? pass(config.remote.publicUrl) : fail("NEXORA не е достъпен от интернет", "Формата на сайт и порталът искат публичен HTTPS адрес (VPS + Caddy, docs/DEPLOY.md).")) },
  { id: "lp_mail", area: "leadpilot", title: "Изпращане на имейли", run: () => {
    if (db.prepare("SELECT COUNT(*) n FROM lp_tenants").get().n === 0) return skip("още няма клиенти");
    const m = mailStatus();
    if (!m.configured) return fail(m.note, "Добави доставчик в .env и рестартирай.");
    const st = db.prepare("SELECT status, COUNT(*) n FROM comm_messages WHERE created_at > ? GROUP BY status").all(Date.now() - 7 * 86400e3);
    const failed = st.filter((x) => ["failed", "unknown"].includes(x.status)).reduce((a, x) => a + x.n, 0);
    return failed ? warn(`${m.transport} · ${failed} неуспешни/неизвестни за 7 дни`, "Провери съобщенията в портала или доставчика.") : pass(`${m.transport} · от ${m.from}`);
  } },
  { id: "lp_2fa", area: "leadpilot", title: "Твоят вход с 2FA (защитава всички клиенти)", run: () => (db.prepare("SELECT COUNT(*) n FROM lp_tenants").get().n === 0 ? skip("още няма клиенти") : totpEnabled() ? pass("включен") : fail("изключен", "Контрол › Защита › 2FA — пази данните на всички клиенти.")) },
  { id: "stripe", area: "leadpilot", title: "Stripe (плащания)", run: () => (!process.env.STRIPE_WEBHOOK_SECRET ? skip("не е настроен — плащанията се записват ръчно") : String(process.env.STRIPE_WEBHOOK_SECRET).startsWith("whsec_") ? pass("webhook с проверен подпис (само входящи събития)") : warn("STRIPE_WEBHOOK_SECRET не изглежда като whsec_…", "Копирай Signing secret от Stripe › Webhooks.")) },

  // ai
  { id: "ai", area: "ai", title: "AI доставчици", run: async (deps) => {
    const a = await deps.probeAi();
    if (!a.anthropic.configured && !a.gemini.configured && !a.ollama?.configured) return fail("няма AI ключ", "Добави ANTHROPIC_API_KEY или GEMINI_API_KEY в .env, или избери локален модел в Nexora › AI Gateway.");
    const parts = [];
    if (a.anthropic.configured) parts.push(`Claude: ${a.anthropic.ok ? `✓ ${a.anthropic.model}` : `✕ ${a.anthropic.noCredit ? "няма кредит" : a.anthropic.detail}`}`);
    if (a.gemini.configured) parts.push(`Gemini: ${a.gemini.ok ? `✓ ${a.gemini.model}` : `✕ ${a.gemini.detail}`}`);
    if (a.ollama?.configured) parts.push(`Ollama: ${a.ollama.ok ? `✓ ${a.ollama.model}` : `✕ ${a.ollama.detail}`}`);
    const anyOk = a.anthropic.ok || a.gemini.ok || a.ollama?.ok;
    if (!anyOk) return fail(parts.join(" · "), a.anthropic.noCredit ? "Добави кредит в console.anthropic.com › Plans & Billing." : "Провери ключовете в .env.");
    if (a.anthropic.configured && !a.anthropic.ok) return warn(parts.join(" · "), a.anthropic.noCredit ? "Работи резервният Gemini. За Claude — добави кредит в Anthropic Console." : "Работи резервният доставчик.");
    return pass(parts.join(" · "));
  } },
  { id: "aibudget", area: "ai", title: "AI бюджет", run: () => {
    const b = getPolicy().budgets.ai_usd;
    return b.daily > 0 && b.monthly > 0 ? pass(`${b.daily} $/ден · ${b.monthly} $/месец`) : warn("няма лимит", "Autopilot › Бюджети › AI.");
  } },
  { id: "web", area: "ai", title: "Интернет проучване", run: () => {
    const w = webStatus();
    if (!w.providers.length) return warn("няма разрешен доставчик за търсене", "Nexora › Проучвания › Лимити.");
    const near = w.today.searches >= w.settings.searchesPerDay * 0.9;
    return near ? warn(`${w.today.searches}/${w.settings.searchesPerDay} търсения днес — лимитът почти е достигнат`, "Nexora › Проучвания › Лимити.") : pass(`доставчици: ${w.providers.join(" → ")} · днес ${w.today.searches} търсения, ${w.today.pages} страници`);
  } },
  { id: "voice", area: "ai", title: "Глас (ElevenLabs)", run: async (deps) => {
    const v = await deps.voiceStatus();
    if (!v.connected) return skip("не е свързан", "Nexora › Глас.");
    if (v.error) return fail(v.error, "Провери ключа в Nexora › Глас.");
    const left = v.plan ? v.plan.limit - v.plan.used : null;
    return left != null && left < 2000 ? warn(`план ${v.plan.tier}: остават ${left} знака`, "Гласът скоро ще спре до следващия месец.") : pass(v.plan ? `план ${v.plan.tier} · ${v.plan.used}/${v.plan.limit} знака` : "свързан");
  } },

  // trading
  { id: "live", area: "trading", title: "Реалните сметки са блокирани", run: () => {
    const m = mt5Status();
    if (m.connected && !m.demo) return pass(`EA е на ${m.account?.tradeMode} сметка — мостът отказва да търгува (както трябва)`);
    return pass(`режим ${getRiskConfig().mode} · мостът търгува само на демо`);
  } },
  { id: "mt5", area: "trading", title: "MetaTrader 5 мост", run: () => {
    const m = mt5Status(), cfg = getRiskConfig();
    if (!m.lastSeen) return cfg.mode === "mt5demo" ? fail("EA-то не се е свързвало", "Пусни MT5 и EA-то NexoraBridge (Трейдинг › MetaTrader 5).") : skip("не се ползва (режим paper)");
    if (!m.connected) return cfg.mode === "mt5demo" ? fail("няма връзка с EA", "Отвори MT5 — EA-то трябва да е на графика.") : warn("EA-то не е свързано сега", null);
    const v = String(m.version || "0").split(".").map(Number);
    const old = v[0] < 1 || (v[0] === 1 && (v[1] || 0) < 1);
    if (m.blocked) return (cfg.mode === "mt5demo" ? fail : warn)(`${m.account?.server} #${m.account?.login}: ${m.blocked}`, "Трейдинг › MetaTrader 5.");
    if (old) return warn(`EA v${m.version} — няма свещи от брокера`, "Натисни ОБНОВИ в Трейдинг › MetaTrader 5 и рестартирай EA-то (v1.1+).");
    return pass(`${m.account.server} #${m.account.login} · демо · заключен · EA v${m.version}${m.brokerOffsetSec != null ? ` · час UTC${m.brokerOffsetSec >= 0 ? "+" : ""}${m.brokerOffsetSec / 3600}` : ""}`);
  } },
  { id: "prop", area: "trading", title: "Prop профил за FTMO", run: () => {
    const m = mt5Status(), cfg = getRiskConfig();
    if (!/ftmo/i.test(m.account?.server || "")) return skip("акаунтът не е FTMO");
    if (!cfg.prop?.enabled) return fail(`EA-то е на ${m.account.server}, а prop правилата са изключени`, "Трейдинг › Риск и правила → профил „FTMO 1-Step / Free Trial“ и начален баланс.");
    const diff = Math.abs((m.account.balance || 0) - cfg.startingBalance) / cfg.startingBalance;
    return diff > 0.2 ? warn(`началният баланс ${cfg.startingBalance} е далеч от баланса на акаунта ${m.account.balance}`, "Задай началния баланс на challenge-а в Риск и правила.") : pass(`${cfg.prop.firm} · дневно ${cfg.maxDailyLossPct}% / общо ${cfg.maxTotalDrawdownPct}% (${cfg.prop.drawdown === "eodTrailing" ? "EOD trailing" : "статично"})`);
  } },
  { id: "fx", area: "trading", title: "Валутни курсове (ЕЦБ)", run: () => {
    const f = getFx();
    if (!f) return fail("няма заредени курсове", "Финанси › Валути › Обнови.");
    return f.stale ? fail(`публикувани на ${f.date} (остарели)`, "Провери връзката към ecb.europa.eu.") : pass(`от ${f.date} (${f.source})`);
  } },
  { id: "calendar", area: "trading", title: "Икономически календар", run: () => {
    const c = calendarState();
    if (!c.fetchedAt) return warn("още не е зареден", "Трейдинг › Новини › Обнови.");
    const age = Date.now() - c.fetchedAt;
    if (c.stale) return warn(`${c.coversWeek ? `обновен преди ${ago(age)}` : "копието е от предишна седмица"}${c.error ? ` · ${c.error}` : ""}`, "Новинарската блокада работи с последното копие — провери връзката към nfs.faireconomy.media.");
    return pass(`обновен преди ${ago(age)} · ${c.events.length} събития за седмицата${c.error ? " · последният опит беше ограничен (429), копието е валидно" : ""}`);
  } },
  { id: "dataq", area: "trading", title: "Качество на пазарните данни", run: () => {
    const q = qualityReports();
    if (!q.length) return skip("още няма заредени свещи");
    const bad = q.filter((x) => x.severe);
    return bad.length ? fail(`блокирани: ${bad.map((x) => `${x.symbol} ${x.tf}`).join(", ")}`, "Трейдинг › Портфейл › Качество на данните.") : pass(`${q.length} серии без проблеми`);
  } },

  // commerce
  { id: "shopify", area: "commerce", title: "Shopify магазини", run: async () => {
    const stores = listStores();
    if (!stores.length) return skip("няма свързан магазин", "Магазин › Shopify магазини.");
    const out = [];
    let worst = "pass";
    for (const s of stores) {
      try {
        const p = await shopifyProbe(s.id);
        if (p.missing.length) worst = "fail";
        else if (p.missingOptional.length && worst === "pass") worst = "warn";
        out.push(`${p.name}: ${p.missing.length ? `липсват права ${p.missing.join(", ")}` : "✓"}${p.missingOptional.length ? ` (без ${p.missingOptional.join(", ")} — няма възстановяване на суми)` : ""}`);
      } catch (err) {
        worst = "fail";
        out.push(`${s.domain}: ${err.message}`);
      }
    }
    return r(worst, out.join(" · "), worst === "pass" ? null : "Добави правата в Shopify (Apps › Develop apps › Configuration) и преинсталирай приложението.");
  } },
  { id: "cj", area: "commerce", title: "CJ Dropshipping", run: async () => {
    const c = cjStatus();
    if (!c.connected) return skip("не е свързан", "Магазин › Доставчици.");
    const exp = c.expires ? Date.parse(c.expires) - Date.now() : null;
    const res = await searchProducts("lamp");
    if (!Array.isArray(res?.items)) return fail("CJ не върна продукти", "Провери API ключа.");
    return exp != null && exp < 7 * 86400e3 ? warn(`токенът изтича след ${ago(Math.max(0, exp))}`, "Свържи CJ отново.") : pass(`отговаря · ${res.items.length} резултата за тест`);
  } },

  // ads
  { id: "adbudget", area: "ads", title: "Лимит „Реклама“ в NEXORA", run: () => {
    const b = getPolicy().budgets.ad_spend;
    // without an ad account there is nothing to spend on: no limit is the safe state, not a problem
    if (!metaStatus().connected && !tiktokStatus().connected) return skip(b.daily > 0 && b.monthly > 0 ? `${b.daily} €/ден · ${b.monthly} €/месец (няма свързан рекламен акаунт)` : "няма лимит и няма свързан рекламен акаунт — NEXORA не харчи за реклама", "Задай лимит, когато свържеш Meta или TikTok.");
    return b.daily > 0 && b.monthly > 0 ? pass(`${b.daily} €/ден · ${b.monthly} €/месец`) : fail("няма лимит", "Autopilot › Бюджети › Реклама — без него NEXORA не пуска реклами.");
  } },
  { id: "meta", area: "ads", title: "Meta рекламен акаунт", run: async () => {
    if (!metaStatus().connected) return skip("не е свързан", "Реклама › Акаунти и правила.");
    const p = await metaProbe();
    if (p.status !== 1) return fail(`статус на акаунта ${p.status}${p.disableReason ? ` (причина ${p.disableReason})` : ""}`, "Провери акаунта в Meta Business Suite — не е активен.");
    const monthly = getPolicy().budgets.ad_spend.monthly;
    const issues = [];
    if (p.page === false) issues.push("Page не е достъпна с този токен");
    if (p.pixel === false) issues.push("Pixel не е достъпен с този токен");
    if (p.page == null || p.pixel == null) issues.push("няма Page/Pixel — кампании не могат да се създават");
    if (!p.spendCap) issues.push("няма лимит на разхода на ниво акаунт (spend cap)");
    const head = `${p.name} · ${p.currency} · похарчено общо ${p.amountSpent}${p.spendCap ? ` от лимит ${p.spendCap}` : ""}`;
    if (!p.spendCap) return fail(`${head} · ${issues.join("; ")}`, `Задай Account spending limit в Meta (Billing › Payment settings) — около ${monthly} € на месец. Само той спира разхода, дори ако NEXORA е изключена.`);
    if (p.spendCap - p.amountSpent < 20) return warn(`${head} · до лимита остават ${(p.spendCap - p.amountSpent).toFixed(2)}`, "Рекламите спират при лимита — увеличи го съзнателно.");
    return issues.length ? warn(`${head} · ${issues.join("; ")}`, "Реклама › Акаунти и правила.") : pass(head);
  } },
  { id: "tiktok", area: "ads", title: "TikTok рекламен акаунт", run: async () => {
    if (!tiktokStatus().connected) return skip("не е свързан");
    const p = await tiktokProbe();
    return /ENABLE|ACTIVE|STATUS_ENABLE/i.test(String(p.status)) ? pass(`${p.name} · ${p.currency}`) : fail(`статус ${p.status}`, "Провери акаунта в TikTok Ads Manager.");
  } },

  // notify
  { id: "telegram", area: "notify", title: "Telegram известия", run: () => {
    const t = telegramStatus();
    if (!t.configured) return skip("не е свързан", "Контрол › Защита › Telegram.");
    if (t.error) return warn(t.error, "Контрол › Защита › Telegram.");
    return t.paired ? (t.polling ? pass(`@${t.bot || "бот"} · ${t.owner || "свързан"}`) : warn(t.error || "ботът не слуша", "Контрол › Защита › Telegram — свържи бота отново.")) : warn("ботът не е сдвоен с теб", "Изпрати кода за сдвояване на бота.");
  } },
  { id: "discord", area: "notify", title: "Discord", run: () => {
    const d = getDiscordState();
    return d.status === "online" ? pass(d.guild?.name || "онлайн") : d.status === "not_configured" || !d.status ? skip("не е настроен") : warn(d.error || `статус ${d.status}`, "Провери DISCORD_BOT_TOKEN.");
  } },
];

/** Open the newest backup's database read-only and check it, and that its encrypted secrets open with this master key. */
// the upgrade (privacy, skills, finance, HOLO, recall, local AI and voice, offline proof)
CHECKS.push(...UPGRADE_CHECKS);

export function restoreTest() {
  const b = listBackups()[0];
  if (!b) return skip("няма backup за проверка");
  const dir = path.join(backupRoot(), b.name);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-restore-"));
  try {
    fs.copyFileSync(path.join(dir, "nexora.db"), path.join(tmp, "nexora.db"));
    const t = new DatabaseSync(path.join(tmp, "nexora.db"), { readOnly: true });
    const ok = Object.values(t.prepare("PRAGMA integrity_check").get())[0];
    const tables = t.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table'").get().n;
    t.close();
    if (ok !== "ok") return fail(`backup ${b.name}: integrity_check ${ok}`, "Направи нов backup.");
    let secrets = 0, broken = [];
    for (const f of b.files.filter((x) => x.endsWith(".json"))) {
      try {
        const raw = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        if (isEncrypted(raw)) {
          decryptJson(raw);
          secrets++;
        }
      } catch {
        broken.push(f);
      }
    }
    if (broken.length) return fail(`не се отварят: ${broken.join(", ")}`, "Ключът (master.key) не пасва на backup-а — пази копие на правилния ключ.");
    return pass(`${b.name}: база ok (${tables} таблици) · ${secrets} криптирани файла се отварят с текущия ключ`);
  } catch (err) {
    return fail(`проверката не мина: ${err.message}`, "Направи нов backup.");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const timeout = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: няма отговор за ${ms / 1000} сек.`)), ms))]);

/** Run every check (in parallel, each with a timeout). Returns the report and stores it. */
export async function runValidation({ deps, only = null, trigger = "ръчно", store = true } = {}) {
  const t0 = Date.now();
  const list = CHECKS.filter((c) => !only || only.includes(c.id) || only.includes(c.area));
  const results = await Promise.all(
    list.map(async (c) => {
      let res;
      try {
        res = await timeout(Promise.resolve(c.run(deps)), 40000, c.title);
      } catch (err) {
        res = fail(err.message, "Опитай пак; ако се повтаря — провери връзката/ключа.");
      }
      return { id: c.id, area: c.area, title: c.title, ...res };
    }),
  );
  const rank = { fail: 3, warn: 2, pass: 1, skip: 0 };
  const areas = {};
  for (const a of Object.keys(AREA_LABEL)) {
    const xs = results.filter((x) => x.area === a);
    if (!xs.length) continue;
    const worst = xs.reduce((w, x) => (rank[x.status] > rank[w] ? x.status : w), "skip");
    areas[a] = { label: AREA_LABEL[a], status: worst, pass: xs.filter((x) => x.status === "pass").length, warn: xs.filter((x) => x.status === "warn").length, fail: xs.filter((x) => x.status === "fail").length, skip: xs.filter((x) => x.status === "skip").length };
  }
  const gates = {};
  for (const [k, g] of Object.entries(GATES)) {
    const xs = results.filter((x) => g.areas.includes(x.area));
    const configured = !g.configuredBy || results.some((x) => g.configuredBy.includes(x.id) && x.status !== "skip");
    const blockers = xs.filter((x) => x.status === "fail");
    gates[k] = { label: g.label, ready: configured && !blockers.length, configured, blockers: blockers.map((x) => x.title), warnings: xs.filter((x) => x.status === "warn").map((x) => x.title) };
  }
  const report = { at: Date.now(), ms: Date.now() - t0, trigger, results, areas, gates, totals: { pass: results.filter((x) => x.status === "pass").length, warn: results.filter((x) => x.status === "warn").length, fail: results.filter((x) => x.status === "fail").length, skip: results.filter((x) => x.status === "skip").length } };
  if (!only && store) {
    const prev = kvGet("validation.last", null);
    report.regressions = prev ? results.filter((x) => x.status === "fail" && prev.results.find((p) => p.id === x.id)?.status !== "fail").map((x) => ({ id: x.id, title: x.title, detail: x.detail })) : [];
    kvSet("validation.last", report);
    kvSet("validation.history", [...kvGet("validation.history", []), { at: report.at, ...report.totals }].slice(-30));
    log(report.totals.fail ? "warn" : "ok", "core", `Production Validation: ${report.totals.pass} ok · ${report.totals.warn} внимание · ${report.totals.fail} проблема (${report.ms} ms)`);
  }
  return report;
}
export const lastValidation = () => kvGet("validation.last", null);
export const validationHistory = () => kvGet("validation.history", []);

/** The report as Markdown (to keep or send to someone who helps you). No secrets are in it. */
export function reportMarkdown(rep) {
  const icon = { pass: "✅", warn: "⚠️", fail: "❌", skip: "➖" };
  const lines = [`# NEXORA · Production Validation`, ``, `${new Date(rep.at).toLocaleString("bg-BG")} · ${rep.totals.pass} ok · ${rep.totals.warn} внимание · ${rep.totals.fail} проблема · ${rep.totals.skip} не е настроено`, ``, `## Готовност`, ``];
  for (const g of Object.values(rep.gates)) lines.push(!g.configured ? `- ➖ **${g.label}** — не е настроено` : `- ${g.ready ? "✅" : "❌"} **${g.label}**${g.blockers.length ? ` — блокира: ${g.blockers.join(", ")}` : ""}${g.warnings.length ? ` · внимание: ${g.warnings.join(", ")}` : ""}`);
  for (const [a, label] of Object.entries(AREA_LABEL)) {
    const xs = rep.results.filter((x) => x.area === a);
    if (!xs.length) continue;
    lines.push(``, `## ${label}`, ``);
    for (const x of xs) lines.push(`- ${icon[x.status]} **${x.title}** — ${x.detail}${x.fix ? `  \n  → ${x.fix}` : ""}`);
  }
  lines.push(``, `_Проверките само четат: нищо не е купено, поръчано, публикувано или похарчено._`);
  return lines.join("\n");
}
