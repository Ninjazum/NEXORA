// MetaTrader 5 bridge — server side.
// The NexoraBridge EA polls POST /api/mt5/poll every second with account, positions, quotes, symbol specs
// and closed deals; the response carries the commands to execute. Results come back on /api/mt5/result.
// Delivery is at-most-once: a command is handed out once and expires if the EA has not picked it up in time,
// so a stale signal is never executed late.
import crypto from "node:crypto";
import { jsonFile } from "../jsonfile.js";
import { bus, log } from "../bus.js";
import { getRiskConfig, riskLimits, propStatus, rollTradingDay } from "./risk.js";
import { audit } from "../audit.js";
import { observeQuote } from "./data-quality.js";

export const MAGIC = 7770777;
const STALE_MS = 6000; // no poll for this long = bridge offline
const PICKUP_MS = 20000; // a command not collected within this window expires
const RESULT_MS = 60000; // delivered but no result within this window = unknown

const store = jsonFile("mt5-state.json", {
  token: crypto.randomBytes(18).toString("base64url"),
  pinnedLogin: null, // NEXORA trades only on this account number
  dayKey: null,
  dayStartEquity: null,
  seenDeals: [],
  positionMeta: {}, // positionId → { signalId, strategy, timeframe, source, entry, sl, tp, risk }
  commands: [],
});
store.save();

const live = {
  lastSeen: 0,
  version: null,
  terminal: null,
  account: null,
  positions: [],
  symbols: {}, // nx → spec + quote
};


export const getBridgeToken = () => store.get().token;

/** Lock trading to the account the EA is on right now. */
export function pinCurrentAccount() {
  if (!live.account?.login) throw new Error("EA-то не е свързано.");
  audit("info", "mt5", `Търговията е заключена за MT5 акаунт #${live.account.login} (${live.account.server})`);
  store.get().pinnedLogin = live.account.login;
  resetMt5Tracking(); // new account → new daily anchor and a fresh challenge history
  store.save();
  log("info", "mt5", `NEXORA е заключена за акаунт #${live.account.login} (${live.account.server})`);
  bus.emit("mt5.state");
  return live.account.login;
}
/** Forget the day anchor, the end-of-day high and the day history (new account or a new challenge). */
export function resetMt5Tracking() {
  const st = store.get();
  st.dayKey = null;
  st.dayOpenBalance = null;
  st.highEod = null;
  st.dayHistory = [];
  store.save();
}
export function rotateBridgeToken() {
  store.get().token = crypto.randomBytes(18).toString("base64url");
  store.save();
  return store.get().token;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? "")), y = Buffer.from(String(b ?? ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function mt5Status() {
  const now = Date.now();
  const connected = now - live.lastSeen < STALE_MS;
  const a = live.account;
  const demo = a?.tradeMode === "demo";
  let blocked = null;
  if (!live.lastSeen) blocked = "EA-то още не се е свързало";
  else if (!connected) blocked = "няма връзка с EA (MT5 затворен или EA спрян)";
  else if (!demo) blocked = `акаунтът е ${a?.tradeMode} — мостът търгува само на демо`;
  else if (!store.get().pinnedLogin) blocked = `потвърди акаунт #${a?.login} в MT5 Bridge, за да търгува NEXORA на него`;
  else if (a?.login !== store.get().pinnedLogin) blocked = `EA-то е на акаунт #${a?.login}, а NEXORA е заключена за #${store.get().pinnedLogin}`;
  else if (!a?.tradeAllowed) blocked = "Algo Trading е изключен в MT5";
  return {
    connected,
    ready: !blocked,
    blocked,
    lastSeen: live.lastSeen || null,
    version: live.version,
    terminal: live.terminal,
    account: a,
    demo,
    pinnedLogin: store.get().pinnedLogin,
    brokerOffsetSec: store.get().brokerOffsetSec ?? null,
    positions: live.positions,
    symbols: Object.values(live.symbols),
    commands: store.get().commands.slice(-40).reverse(),
    magic: MAGIC,
  };
}

/** MT5 reports positions and deals in the broker's server time (often UTC+2/+3) → real time in ms. */
const brokerToUtc = (sec) => (sec - (store.get().brokerOffsetSec ?? 0)) * 1000;

/** Account snapshot in the same shape as the paper account, built from live MT5 data. */
export function mt5Snapshot() {
  const a = live.account;
  if (!a) return null;
  const cfg = getRiskConfig();
  const st = store.get();
  const meta = st.positionMeta;
  const positions = live.positions.map((p) => {
    const spec = live.symbols[p.nx];
    let risk = meta[p.id]?.risk ?? null;
    if (risk == null && p.sl > 0 && spec?.tickSize > 0) {
      const dir = p.type === "buy" ? 1 : -1;
      risk = Math.max(0, ((p.open - p.sl) * dir) / spec.tickSize) * spec.tickValueLoss * p.volume;
    }
    return {
      id: String(p.ticket),
      ticket: p.ticket,
      positionId: p.id,
      venue: "mt5",
      symbol: p.nx,
      brokerSymbol: p.symbol,
      side: p.type,
      lots: p.volume,
      entry: p.open,
      sl: p.sl || null,
      tp: p.tp || null,
      price: p.price,
      pnl: p.profit,
      risk: risk == null ? null : +risk.toFixed(2),
      strategy: meta[p.id]?.strategy ?? (p.magic === MAGIC ? "NEXORA" : "ръчна в MT5"),
      source: p.magic === MAGIC ? "nexora" : "mt5",
      openedAt: brokerToUtc(p.time),
    };
  });
  // Open risk = loss to stop for every position; a position without SL counts its full margin-free exposure as unknown → flagged.
  const openRisk = positions.reduce((s, p) => {
    if (!p.sl) return s;
    const dir = p.side === "buy" ? 1 : -1;
    const spec = live.symbols[p.symbol];
    if (!spec?.tickSize) return s + (p.risk ?? 0);
    const lossToSl = Math.max(0, ((p.price - p.sl) * dir) / spec.tickSize) * spec.tickValueLoss * p.lots;
    return s + lossToSl;
  }, 0);
  const dayStart = st.dayStartEquity ?? a.equity;
  const base = { balance: a.balance, equity: a.equity, dayStartBalance: dayStart, highEod: st.highEod, dayOpenBalance: st.dayOpenBalance, dayHistory: st.dayHistory };
  const L = riskLimits(base, cfg);
  const prices = {};
  for (const s of Object.values(live.symbols)) if (s.bid > 0) prices[s.nx] = { price: (s.bid + s.ask) / 2, ts: live.lastSeen, source: "mt5" };
  return {
    venue: "mt5",
    connected: mt5Status().connected,
    mode: cfg.mode,
    halted: cfg.halted,
    currency: a.currency,
    startingBalance: cfg.startingBalance,
    balance: a.balance,
    equity: a.equity,
    floating: +(a.equity - a.balance).toFixed(2),
    openRisk: +openRisk.toFixed(2),
    unprotected: positions.filter((p) => !p.sl).length,
    dayStartBalance: +dayStart.toFixed(2),
    todayPnl: +(a.equity - dayStart).toFixed(2),
    dailyLoss: +L.dailyLoss.toFixed(2),
    dailyLimit: +L.dailyLimit.toFixed(2),
    totalLoss: +L.totalLoss.toFixed(2),
    ddLimit: +L.ddLimit.toFixed(2),
    highEod: st.highEod ?? null,
    dayOpenBalance: st.dayOpenBalance ?? null,
    dayHistory: st.dayHistory ?? [],
    prop: propStatus(base, cfg),
    positions,
    prices,
    rates: {},
  };
}

/** Lots from the broker's own tick value — exact for every symbol the broker offers. */
export function mt5Sizer(symbol, entry, stopLoss, riskAmount) {
  const s = live.symbols[symbol];
  if (!s?.broker) return { lots: 0, detail: `няма спецификация от брокера за ${symbol} (изчакай синхронизация с EA)` };
  if (!(s.tickSize > 0 && s.tickValueLoss > 0)) return { lots: 0, detail: `брокерът не дава tick value за ${s.broker}` };
  const lossPerLot = (Math.abs(entry - stopLoss) / s.tickSize) * s.tickValueLoss;
  if (!lossPerLot) return { lots: 0, detail: "нулево разстояние до SL" };
  const step = s.volumeStep || 0.01;
  let lots = Math.floor(riskAmount / lossPerLot / step + 1e-6) * step;
  lots = Math.min(lots, s.volumeMax || lots);
  lots = +lots.toFixed(2);
  if (lots < (s.volumeMin || 0.01)) return { lots: 0, detail: `под минималния обем ${s.volumeMin} (рискът е твърде малък за този SL)` };
  return { lots, risk: +(lots * lossPerLot).toFixed(2), detail: `${lots} лота @ ${s.broker} · риск ${(lots * lossPerLot).toFixed(2)} ${live.account?.currency ?? ""}` };
}

export const mt5Knows = (symbol) => Boolean(live.symbols[symbol]?.broker);

// ── commands ─────────────────────────────────────────────────

/**
 * Orders on their way: waiting for the EA, sent without an answer yet, or filled after the last position list we got.
 * Shaped like positions, so the risk engine counts them. Otherwise several signals within one second would each see
 * an empty account and together pass the limits.
 */
export function mt5InFlight() {
  const now = Date.now();
  return store.get().commands
    .filter((c) => c.type === "open" && ((c.status === "pending" && now - c.createdAt <= PICKUP_MS) || (c.status === "sent" && now - c.sentAt <= RESULT_MS) || (c.status === "done" && c.doneAt >= live.lastSeen)))
    .map((c) => ({ id: c.id, venue: "mt5", inFlight: true, symbol: c.symbol, side: c.side, lots: c.lots, entry: c.price, sl: c.sl, risk: c.risk ?? 0, strategy: c.strategy ?? null }));
}

function pushCommand(cmd) {
  const st = store.get();
  const full = { id: crypto.randomUUID().slice(0, 12), status: "pending", createdAt: Date.now(), ...cmd };
  st.commands.push(full);
  if (st.commands.length > 300) st.commands.splice(0, st.commands.length - 300);
  store.save();
  bus.emit("mt5.state");
  return full;
}

export function queueOrder({ signalId, symbol, side, lots, price, sl, tp, strategy, timeframe, source, risk }) {
  return pushCommand({ type: "open", signalId, symbol, side, lots, price, sl, tp: tp ?? 0, strategy, timeframe, source, risk });
}
export const queueClose = ({ signalId, symbol }) => pushCommand({ type: "close", signalId, symbol });
export const queueCloseAll = (signalId = null) => pushCommand({ type: "close_all", signalId, symbol: "" });
export const queueCloseTicket = (ticket, signalId = null) => pushCommand({ type: "close_ticket", ticket: Number(ticket), signalId, symbol: "" });
/** Move the stop (and optionally the target) of a NEXORA position — used by trailing stops. */
export const queueModify = ({ ticket, sl, tp = 0, symbol = "" }) => pushCommand({ type: "modify", ticket: Number(ticket), sl, tp, symbol });

// ── candle history from the broker (EA v1.1+) ──
const barRequests = new Map(); // reqId → { resolve, reject, timer, line }
const TF_MT5 = { "1m": "M1", "5m": "M5", "15m": "M15", "30m": "M30", "1h": "H1", "4h": "H4", "1d": "D1", "1w": "W1" };

/** Ask the EA for candles. Resolves with [{t,o,h,l,c,v}] (t in ms). Needs a connected EA v1.1+. */
export function requestBars(symbol, tf, count = 1500) {
  if (!mt5Status().connected) return Promise.reject(new Error("MT5 не е свързан"));
  if (live.version && live.version < "1.1") return Promise.reject(new Error("EA е стара версия — обнови NexoraBridge (MT5 Bridge › ОБНОВИ)"));
  const mtf = TF_MT5[tf];
  if (!mtf) return Promise.reject(new Error(`Таймфрейм ${tf} не се поддържа`));
  const reqId = crypto.randomUUID().slice(0, 10);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      barRequests.delete(reqId);
      reject(new Error("EA не върна свещи навреме"));
    }, 12000);
    barRequests.set(reqId, { resolve, reject, timer, line: ["BARS", reqId, symbol, mtf, Math.min(5000, count)].join("|"), sent: false });
  });
}

export function handleBars(body) {
  if (!safeEqual(body?.token, store.get().token)) return { status: 401 };
  const r = barRequests.get(body.reqId);
  if (!r) return { status: 404 };
  clearTimeout(r.timer);
  barRequests.delete(body.reqId);
  if (body.error) r.reject(new Error(`MT5: ${body.error}`));
  else {
    const off = store.get().brokerOffsetSec ?? 0; // broker server time → UTC
    r.resolve((body.bars || []).map(([t, o, h, l, c, v]) => ({ t: (t - off) * 1000, o, h, l, c, v })).filter((b) => [b.o, b.h, b.l, b.c].every(Number.isFinite)));
  }
  return { status: 200 };
}

function expireCommands() {
  const now = Date.now();
  let changed = false;
  for (const c of store.get().commands) {
    if (c.status === "pending" && now - c.createdAt > PICKUP_MS) {
      c.status = "expired";
      c.message = "EA не взе командата навреме — не е изпълнена";
      changed = true;
      bus.emit("mt5.result", { command: c, ok: false, message: c.message });
    } else if (c.status === "sent" && now - c.sentAt > RESULT_MS) {
      c.status = "unknown";
      c.message = "няма отговор от EA — провери позициите в MT5";
      changed = true;
      bus.emit("mt5.result", { command: c, ok: false, message: c.message });
    }
  }
  if (changed) store.save();
}
setInterval(expireCommands, 2000).unref();

// ── EA endpoints ─────────────────────────────────────────────

const clean = (s) => String(s ?? "").replace(/[|\r\n]/g, " ");

/** Handles one EA poll. Returns the plain-text body the EA parses. */
export function handlePoll(body) {
  if (!safeEqual(body?.token, store.get().token)) {
    if (!handlePoll.lastBad || Date.now() - handlePoll.lastBad > 60_000) {
      handlePoll.lastBad = Date.now();
      audit("warn", "mt5", "MT5 EA с грешен токен (стар токен в Inputs?)");
    }
    return { status: 401, text: "ERR|bad token — copy it from NEXORA > MT5 Bridge" };
  }
  const first = !live.lastSeen || Date.now() - live.lastSeen > STALE_MS;
  live.lastSeen = Date.now();
  live.version = body.version ?? null;
  live.terminal = body.terminal ?? null;
  live.account = body.account ?? null;
  live.positions = Array.isArray(body.positions) ? body.positions : [];
  for (const s of body.symbols ?? []) {
    live.symbols[s.nx] = s;
    observeQuote(s.nx, Number(s.bid), Number(s.ask));
  }
  if (first) log("ok", "mt5", `EA свързан · ${live.account?.server ?? ""} #${live.account?.login ?? ""} (${live.account?.tradeMode ?? "?"})`);

  const st = store.get();
  // MT5 times are the BROKER's server time (FTMO: UTC+2/+3). Learn the offset while the market is live
  // (TimeCurrent = last tick, seconds behind now), rounded to 15 min; bar times are converted to real UTC with it.
  const bt = Number(body.time);
  if (Number.isFinite(bt) && bt > 0) {
    const raw = bt - Date.now() / 1000;
    const q = Math.round(raw / 900) * 900;
    const d = new Date().getUTCDay();
    if (Math.abs(raw - q) < 120 && Math.abs(q) <= 14 * 3600 && d >= 1 && d <= 5 && st.brokerOffsetSec !== q) {
      st.brokerOffsetSec = q;
      log("info", "mt5", `Часът на брокера е UTC${q >= 0 ? "+" : ""}${q / 3600} — свещите се превръщат в UTC`);
    }
  }
  // daily equity anchor for the daily-loss limit
  if (live.account) {
    const anchor = rollTradingDay(st, { balance: live.account.balance, equity: live.account.equity });
    if (anchor != null) {
      st.dayStartEquity = anchor;
      store.save();
    }
  }

  // closed deals → journal (dedup by deal ticket)
  const seen = new Set(st.seenDeals);
  let newestDeal = 0;
  for (const d of body.deals ?? []) {
    newestDeal = Math.max(newestDeal, d.time);
    if (seen.has(d.ticket)) continue;
    st.seenDeals.push(d.ticket);
    const meta = st.positionMeta[d.positionId];
    if (!meta && d.magic !== MAGIC) continue; // a trade NEXORA did not open
    bus.emit("mt5.deal", { deal: d, meta: meta ?? null, closedAt: brokerToUtc(d.time) });
    // after a partial close the rest of the position still belongs to its strategy
    if (!live.positions.some((p) => p.id === d.positionId)) delete st.positionMeta[d.positionId];
  }
  if (st.seenDeals.length > 1000) st.seenDeals.splice(0, st.seenDeals.length - 1000);

  // hand out pending commands once
  const lines = ["OK"];
  const cfg = getRiskConfig();
  lines.push(`WATCH|${[...new Set([...cfg.allowedSymbols, ...live.positions.map((p) => p.nx)])].join(",")}`);
  if (newestDeal) lines.push(`DEALS_FROM|${newestDeal}`);
  for (const r of barRequests.values()) {
    if (r.sent) continue;
    r.sent = true;
    lines.push(r.line);
  }
  const now = Date.now();
  for (const c of st.commands) {
    if (c.status !== "pending" || now - c.createdAt > PICKUP_MS) continue;
    if (c.type === "open" && cfg.halted) {
      // the kill switch was pressed after the order was queued
      c.status = "failed";
      c.message = "търговията е спряна — поръчката не е изпратена";
      bus.emit("mt5.result", { command: c, ok: false, message: c.message });
      continue;
    }
    c.status = "sent";
    c.sentAt = now;
    lines.push(["CMD", c.id, c.type, c.symbol || "", c.side || "", c.lots ?? 0, c.sl ?? 0, c.tp ?? 0, c.price ?? 0, c.ticket ?? 0, clean(`NX:${c.signalId ?? c.id}`.slice(0, 30))].map(clean).join("|"));
  }
  store.save();
  bus.emit("mt5.state");
  // in MT5 DEMO mode, say in the log whenever the bridge becomes ready / blocked (and why)
  if (cfg.mode === "mt5demo") {
    const s = mt5Status();
    const key = s.ready ? "ready" : s.blocked;
    if (key !== live.readyKey) {
      live.readyKey = key;
      log(s.ready ? "ok" : "warn", "mt5", s.ready ? `MT5 мостът е готов за търговия · ${live.account?.server} #${live.account?.login} · EA v${live.version}` : `MT5 мостът е блокиран: ${s.blocked}`);
    }
  }
  return { status: 200, text: lines.join("\n") + "\n" };
}

export function handleResult(body) {
  if (!safeEqual(body?.token, store.get().token)) return { status: 401 };
  const st = store.get();
  const c = st.commands.find((x) => x.id === body.id);
  if (!c) return { status: 404 };
  c.status = body.ok ? "done" : "failed";
  c.message = String(body.message ?? "").slice(0, 300);
  c.doneAt = Date.now();
  if (body.ok && c.type === "open") {
    c.fill = { price: body.price, volume: body.volume, order: body.order, positionId: body.positionId, brokerSymbol: body.symbol };
    st.positionMeta[body.positionId] = { signalId: c.signalId, strategy: c.strategy ?? null, timeframe: c.timeframe ?? null, source: c.source, entry: body.price, sl: c.sl, tp: c.tp || null, risk: c.risk, openedAt: Date.now() };
  }
  store.save();
  log(body.ok ? "ok" : "warn", "mt5", `${c.type.toUpperCase()} ${c.symbol || c.ticket || ""} → ${body.ok ? "изпълнено" : "отказано"}: ${c.message}`);
  bus.emit("mt5.result", { command: c, ok: Boolean(body.ok), message: c.message, fill: c.fill });
  bus.emit("mt5.state");
  return { status: 200 };
}
