// Model Shelf — every model NEXORA could use, with an honest "can it answer NOW, and if not, why": provider, kind
// (local / cloud), cost (free / paid), whether the current privacy mode and the paid-provider switch allow it.
// Plus the deterministic commands (Bulgarian and English, typed or spoken) that switch the model, the privacy mode
// and the personality style WITHOUT asking an AI — the AI can never change these by itself.
import { config } from "./config.js";
import { geminiEnabled } from "./ai-gemini.js";
import { gatewaySettings, setGatewaySettings, geminiChain, discoveredModels, isPaid, isLocalUrl, providerDown, providerOrder, ollamaModelName, PRIVACY } from "./ai-gateway.js";
import { ollamaModels } from "./ai-ollama.js";
import { lastReceipt, commandReceipt } from "./ai-receipts.js";
import { personality, setPersonality, STYLES } from "./personality.js";
import { audit } from "./audit.js";

export const PRIVACY_BG = { "strict-offline": "строго офлайн (само локален модел, без интернет)", "free-only": "само безплатни", hybrid: "хибриден (безплатни първо, платен само като резерва)", paid: "платен разрешен" };
const NAME = { anthropic: "Claude", gemini: "Gemini", ollama: "Ollama (локален)", venice: "Venice" };

/** Why this provider may not answer right now in the current settings (null = it may). */
function blockedWhy(provider, s) {
  if (s.privacy === "strict-offline" && (provider !== "ollama" || !isLocalUrl(s.ollamaUrl))) return "режим „строго офлайн“ — само локален модел";
  if (isPaid(provider)) {
    if (s.privacy === "free-only") return "режим „само безплатни“";
    if (!s.allowPaid) return "платените доставчици са забранени (AI Gateway)";
  }
  const d = providerDown(provider);
  if (d) return `пауза: ${d.why}`;
  return null;
}

export async function listShelf() {
  const s = gatewaySettings();
  const shelf = [];
  const add = (e) => shelf.push({ ...e, pinned: Boolean(s.pin && s.pin.provider === e.provider && (!s.pin.model || s.pin.model === e.model)) });
  // Claude
  const aKey = Boolean(config.ai.apiKey);
  add({ provider: "anthropic", model: config.ai.model, kind: "cloud", cost: "paid", installed: aKey, usable: aKey && !blockedWhy("anthropic", s), why: aKey ? blockedWhy("anthropic", s) : "няма ANTHROPIC_API_KEY" });
  // Gemini: the chain in use, then other discovered text models
  const chain = geminiChain();
  const gKey = geminiEnabled();
  const gCost = isPaid("gemini") ? "paid" : "free";
  for (const m of chain) add({ provider: "gemini", model: m, kind: "cloud", cost: gCost, installed: gKey, inChain: true, usable: gKey && !blockedWhy("gemini", s), why: gKey ? blockedWhy("gemini", s) : "няма GEMINI_API_KEY" });
  for (const m of (discoveredModels().models || []).filter((x) => !chain.includes(x) && /^gemini-/.test(x) && !/image|tts|audio|live|embed|veo|imagen/.test(x)).slice(0, 12)) add({ provider: "gemini", model: m, kind: "cloud", cost: gCost, installed: gKey, inChain: false, usable: false, why: "не е във веригата — закачи го („използвай gemini …“)" });
  // Ollama: what is installed locally
  let local = [];
  let ollamaErr = null;
  try {
    local = await ollamaModels();
  } catch (err) {
    ollamaErr = `Ollama не отговаря на ${s.ollamaUrl} (${String(err.message).slice(0, 80)})`;
  }
  const active = ollamaModelName();
  for (const m of local) add({ provider: "ollama", model: m, kind: isLocalUrl(s.ollamaUrl) ? "local" : "network", cost: "free", installed: true, active: m === active || m.split(":")[0] === active, usable: (m === active || m.split(":")[0] === active) && !blockedWhy("ollama", s), why: m === active || m.split(":")[0] === active ? blockedWhy("ollama", s) : "инсталиран, но не е избран" });
  if (!local.length) add({ provider: "ollama", model: active || "—", kind: "local", cost: "free", installed: false, usable: false, why: ollamaErr || (active ? "моделът не е инсталиран (ollama pull …)" : "не е избран локален модел") });
  // Venice: optional, disabled by default — not built in (listed so the shelf is complete and honest)
  add({ provider: "venice", model: "—", kind: "cloud", cost: "paid", installed: false, usable: false, why: "не е вграден в тази версия; по избор и изключен по подразбиране" });
  return { privacy: s.privacy, privacyLabel: PRIVACY_BG[s.privacy], allowPaid: s.allowPaid, pin: s.pin, order: providerOrder(), last: lastReceipt(), shelf };
}

// ── deterministic commands ──
const norm = (t) => String(t || "").trim().toLowerCase().replace(/[.!?…]+$/g, "").replace(/\s+/g, " ");
const isEn = (t) => !/[а-яёъьюя]/i.test(t);
const MODEL_Q = /^(какъв|кой|с какъв) (модел|ai|ии)( (използваш|ползваш|си|отговаря|отговори|работиш))?( сега)?$|^(which|what) (model|ai)( are you( using)?| answered| is (this|answering)| is that)?( now)?$/;
const UNPIN = /^(автоматичен( избор на)? модел|махни закачения модел|без закачен модел|auto(matic)? model( selection)?|unpin( the)?( model)?)$/;
const SWITCH = /^(използвай|ползвай|превключи( се)? на|мини на|смени на|switch to|use)\s+(.+)$/;
const PRIV = [
  [/^((включи|премини в|мини на|пусни|go|switch to|enable|turn on) )?(строго )?(офлайн|strict[- ]offline|offline)( режим| mode)?$/, "strict-offline"],
  [/^((включи|премини в|мини на|go|switch to|enable) )?(режим )?(само безплатни|безплатен режим|free[- ]only)( режим| mode)?$/, "free-only"],
  [/^((включи|премини в|мини на|go|switch to|enable) )?(хибрид(ен)?|hybrid)( режим| mode)?$/, "hybrid"],
  [/^((включи|премини в|мини на|go|switch to|enable) )?(платен|paid)( режим| mode)?$/, "paid"],
];
const STYLE_WORDS = { кратък: "concise", кратко: "concise", "по-кратко": "concise", concise: "concise", short: "concise", brief: "concise", подробен: "detailed", подробно: "detailed", "по-подробно": "detailed", detailed: "detailed", официален: "formal", официално: "formal", formal: "formal", приятелски: "friendly", friendly: "friendly", технически: "technical", technical: "technical", балансиран: "balanced", нормален: "balanced", нормално: "balanced", balanced: "balanced", normal: "balanced" };
const STYLE = /^(стил|style|говори|отговаряй|be|talk)\s+(\S+)$/;

/** Parse a provider/model target ("gemini", "claude", "локален qwen3", "gemini-2.5-flash", "ollama llama3.1"). */
function parseTarget(t) {
  const m = t.match(/^(claude|anthropic|клод)$/);
  if (m) return { provider: "anthropic", model: "" };
  const g = t.match(/^(gemini|джемини)(?:\s+(?:model\s+|модел\s+)?([a-z0-9.\-]{3,60}))?$|^(gemini-[a-z0-9.\-]{1,55})$/);
  if (g) return { provider: "gemini", model: g[2] ? (g[2].startsWith("gemini-") ? g[2] : `gemini-${g[2]}`) : g[3] || "" };
  const o = t.match(/^(ollama|локален|локалния|локалният|local)(?: модел| model)?(?:\s+([a-z0-9._:\/\-]{2,80}))?$/);
  if (o) return { provider: "ollama", model: o[2] || "" };
  return null;
}

/**
 * Handle a command without any AI. Returns { reply } when the text was a command, null otherwise (then it goes to
 * the AI as usual). canChange=false (Discord members): only questions are answered, nothing is switched.
 */
export async function handleAiCommand(text, { canChange = true, by = "ти" } = {}) {
  const t = norm(text);
  if (!t || t.length > 120) return null;
  const en = isEn(t);
  const s = gatewaySettings();
  const say = (bg, eng, label) => {
    commandReceipt(label, gatewaySettings().privacy);
    return { reply: en ? eng : bg, command: label };
  };
  if (MODEL_Q.test(t)) {
    const r = lastReceipt();
    const mode = PRIVACY_BG[s.privacy];
    if (!r) return say(`Още няма AI отговор в този запис. Режим: ${mode}${s.pin ? ` · закачен: ${NAME[s.pin.provider]} ${s.pin.model}` : ""}.`, `No AI answer recorded yet. Privacy mode: ${s.privacy}${s.pin ? ` · pinned: ${s.pin.provider} ${s.pin.model}` : ""}.`, "which-model");
    const when = new Date(r.at).toLocaleTimeString("bg-BG", { hour: "2-digit", minute: "2-digit" });
    return say(
      `Последният отговор (${when}) беше от ${NAME[r.provider] || r.provider}, модел ${r.models.join(", ") || "неизвестен"} · ${r.calls} заявки · ${r.tokens_in + r.tokens_out} токена${r.usd ? ` · ≈ $${r.usd.toFixed(4)}` : " · без разход"}. Режим: ${mode}${s.pin ? ` · закачен: ${NAME[s.pin.provider]} ${s.pin.model}` : ""}.`,
      `The last answer (${when}) came from ${r.provider}, model ${r.models.join(", ") || "unknown"} · ${r.calls} calls · ${r.tokens_in + r.tokens_out} tokens${r.usd ? ` · ≈ $${r.usd.toFixed(4)}` : " · no cost"}. Privacy mode: ${s.privacy}.`,
      "which-model",
    );
  }
  const deny = () => say("Това може да се смени само от собственика в NEXORA.", "Only the owner can change that in NEXORA.", "denied");
  if (UNPIN.test(t)) {
    if (!canChange) return deny();
    setGatewaySettings({ pin: null });
    audit("info", "ai", `Моделът е откачен — автоматичен избор (${by})`);
    return say("Добре — моделът вече се избира автоматично по реда на AI Gateway.", "OK — the model is chosen automatically again.", "unpin");
  }
  for (const [re, mode] of PRIV) {
    if (!re.test(t)) continue;
    if (!canChange) return deny();
    if (mode === "paid") {
      // money: switching paid usage on is never done by a sentence — only on the AI Gateway screen
      if (!s.allowPaid) return say("Платен режим не се включва с команда: платените доставчици харчат пари. Включи ги в Jarvis › AI Gateway, ако искаш.", "Paid mode is not switched on by a command — paid providers spend money. Enable them in Jarvis › AI Gateway.", "privacy-paid-refused");
    }
    setGatewaySettings({ privacy: mode });
    audit(mode === "strict-offline" ? "warn" : "info", "ai", `Режим на поверителност: ${mode} (${by})`);
    const warn = mode === "strict-offline" && !(s.ollamaModel || s.pin?.provider === "ollama") ? " Внимание: няма избран локален модел (Ollama), така че AI няма да отговаря, докато не зададеш такъв." : "";
    return say(`Режим: ${PRIVACY_BG[mode]}.${mode === "strict-offline" ? " Интернет инструментите (търсене, сайтове, проучвания) са изключени за AI." : ""}${warn}`, `Privacy mode: ${mode}.${warn ? " Warning: no local model is set." : ""}`, `privacy-${mode}`);
  }
  const vis = t.match(/^(погледни|виж|разгледай|какво има на|what'?s on|look at)( (моя|ми|my))? (екрана|екран|screen)( ми)?(?:[,:]?\s+(.+))?$/);
  if (vis) {
    if (!canChange) return deny();
    return { ...say("Покажи ми го: натисни „Погледни екрана“ и избери прозорец — снимката се праща само след като я видиш.", "Show me: press “Look at the screen” and pick a window — the picture is sent only after you see it.", "vision"), question: vis[6] || "" };
  }
  if (/^(тихо|млъкни|заглуши( се)?|без глас|mute|be quiet|silence)$/.test(t) || /^(говори( пак)?|включи гласа|unmute|speak again)$/.test(t)) {
    if (!canChange) return deny();
    const { setStudioSettings } = await import("./voice/local.js");
    const mute = /^(тихо|млъкни|заглуши|без глас|mute|be quiet|silence)/.test(t);
    setStudioSettings({ mute });
    return say(mute ? "Заглушен съм. Кажи „говори пак“, когато искаш." : "Гласът е включен.", mute ? "Muted. Say “unmute” when you want me back." : "Voice is on.", mute ? "mute" : "unmute");
  }
  const st = t.match(STYLE);
  if (st && STYLE_WORDS[st[2]]) {
    if (!canChange) return deny();
    const p = setPersonality({ style: STYLE_WORDS[st[2]] });
    return say(`Стил: ${STYLES[p.style].label.toLowerCase()}.`, `Style: ${p.style}.`, `style-${p.style}`);
  }
  const sw = t.match(SWITCH);
  if (sw) {
    const target = parseTarget(sw[3]);
    if (!target) return null; // "използвай web_search за…" etc. — a normal request for the AI
    if (!canChange) return deny();
    if (isPaid(target.provider) && (!s.allowPaid || s.privacy === "free-only" || s.privacy === "strict-offline"))
      return say(`${NAME[target.provider]} е платен, а в момента платените не са разрешени (${PRIVACY_BG[s.privacy]}${s.allowPaid ? "" : ", забранени в AI Gateway"}). Не го закачам.`, `${target.provider} is paid and paid providers are not allowed right now — not pinned.`, "pin-refused");
    if (s.privacy === "strict-offline" && target.provider !== "ollama") return say("В режим „строго офлайн“ може само локален модел.", "Strict-offline mode allows only a local model.", "pin-refused");
    if (target.provider === "ollama" && target.model) {
      const installed = await ollamaModels().catch(() => null);
      if (installed && !installed.some((m) => m === target.model || m.split(":")[0] === target.model)) return say(`Локалният модел „${target.model}“ не е инсталиран (ollama pull ${target.model}).`, `Local model "${target.model}" is not installed.`, "pin-refused");
    }
    setGatewaySettings({ pin: { provider: target.provider, model: target.model } });
    audit("info", "ai", `Закачен модел: ${target.provider} ${target.model || "(по подразбиране)"} (${by})`);
    return say(`Добре — оттук нататък първо отговаря ${NAME[target.provider]}${target.model ? ` (${target.model})` : ""}. Ако не може, AI Gateway минава на следващия и разписката го показва.`, `OK — ${target.provider}${target.model ? ` (${target.model})` : ""} answers first from now on; if it cannot, the receipt shows who did.`, "pin");
  }
  return null;
}
export { PRIVACY };
