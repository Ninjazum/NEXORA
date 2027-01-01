// REST routes for the Autopilot control center and for login.
import { bus } from "./bus.js";
import {
  getPolicy, updatePolicy, effectiveMode, ENGINES, MODES, BUDGETS, budgetUsage, listApprovals, decideApproval,
  emergencyStop, resumeAutopilot, recentExecLog, listUnknownOutcomes, resolveUnknownOutcome,
} from "./core/policy.js";
import { listJobs, jobStats, retryJob, cancelJob, listSchedules, upsertSchedule, getSchedule, enqueue } from "./core/queue.js";
import { isSetUp, setupPassword, login, logout, cookieToken, validSession, sessionCookie, clearCookie, changePassword, totpEnabled, startEnrollment, enable2fa, disable2fa, listSessions, revokeOtherSessions } from "./core/auth.js";
import { isRemoteRequest } from "./core/remote.js";
import { config } from "./config.js";
import { masterKeyLocation } from "./core/crypto.js";
import { getRiskConfig, rotateWebhookSecret } from "./trading/risk.js";
import { rotateBridgeToken } from "./trading/mt5.js";
import { audit } from "./audit.js";
import { listStores } from "./commerce/shopify.js";

export function autopilotState() {
  const p = getPolicy();
  return {
    policy: p,
    modes: MODES,
    engines: Object.entries(ENGINES).map(([id, e]) => ({ id, ...e, ...p.engines[id], effective: effectiveMode(id) })),
    budgets: Object.entries(BUDGETS).map(([id, b]) => ({ id, ...b, ...p.budgets[id], usage: budgetUsage(id) })),
    approvals: { pending: listApprovals("pending", 50), recent: listApprovals(null, 30).filter((a) => a.status !== "pending") },
    unknown: listUnknownOutcomes(),
    jobs: { stats: jobStats(), recent: listJobs(60) },
    schedules: listSchedules(),
    log: recentExecLog(120),
    live: { trading: getRiskConfig().mode, tradingHalted: getRiskConfig().halted, stores: listStores().length },
  };
}

export function mountAutopilotApi(api, broadcast) {
  let t;
  const push = () => {
    clearTimeout(t);
    t = setTimeout(() => broadcast({ type: "autopilot", pending: listApprovals("pending", 100).length, emergency: getPolicy().emergency.active }), 250);
  };
  for (const ev of ["autopilot.changed", "approvals.changed", "queue.changed", "emergency", "autopilot.action"]) bus.on(ev, push);

  // ── auth (open routes; see core/auth.js) ──
  const sendErr = (res, err) => res.status(err.status || 400).json({ error: err.message, ...(err.extra || {}) });
  const authed = (req) => validSession(cookieToken(req.headers.cookie)) && req.headers["x-nexora"] === "1";
  api.get("/auth/status", (req, res) =>
    res.json({ setup: isSetUp(), authed: validSession(cookieToken(req.headers.cookie)), remote: isRemoteRequest(req), twoFactor: totpEnabled(), needSetupToken: !isSetUp() && isRemoteRequest(req) }),
  );
  api.post("/auth/setup", (req, res) => {
    try {
      const remote = isRemoteRequest(req);
      const b = req.body || {};
      setupPassword(b.password, { remote, token: b.setupToken, enrollId: b.enrollId, code: b.code });
      // the 2FA code was just used to enrol → this first session is created without asking again
      const token = login(b.password, req.ip, req.headers["user-agent"], { remote: false, code: "" }, true);
      res.setHeader("Set-Cookie", sessionCookie(token, req.secure)).json({ ok: true });
    } catch (err) {
      sendErr(res, err);
    }
  });
  api.post("/auth/login", (req, res) => {
    try {
      const b = req.body || {};
      const token = login(b.password, req.ip, req.headers["user-agent"], { remote: isRemoteRequest(req), code: b.code, enrollId: b.enrollId });
      res.setHeader("Set-Cookie", sessionCookie(token, req.secure)).json({ ok: true });
    } catch (err) {
      sendErr(res, err);
    }
  });
  api.post("/auth/logout", (req, res) => {
    logout(cookieToken(req.headers.cookie));
    res.setHeader("Set-Cookie", clearCookie(req.secure)).json({ ok: true });
  });
  api.post("/auth/password", (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: "Нужен е вход." });
    try {
      changePassword(req.body.old, req.body.new);
      res.setHeader("Set-Cookie", clearCookie(req.secure)).json({ ok: true });
    } catch (err) {
      sendErr(res, err);
    }
  });
  // 2FA and sessions (need a session)
  api.post("/auth/2fa/start", (req, res) => (authed(req) ? res.json(startEnrollment()) : res.status(401).json({ error: "Нужен е вход." })));
  api.post("/auth/2fa/enable", (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: "Нужен е вход." });
    try {
      enable2fa(req.body.enrollId, req.body.code);
      res.json({ ok: true, twoFactor: true });
    } catch (err) {
      sendErr(res, err);
    }
  });
  api.post("/auth/2fa/disable", (req, res) => {
    if (!authed(req)) return res.status(401).json({ error: "Нужен е вход." });
    try {
      disable2fa(req.body.password, req.body.code, { remote: isRemoteRequest(req) || config.remote.enabled });
      res.json({ ok: true, twoFactor: false });
    } catch (err) {
      sendErr(res, err);
    }
  });
  api.get("/auth/sessions", (req, res) => (validSession(cookieToken(req.headers.cookie)) ? res.json({ sessions: listSessions(cookieToken(req.headers.cookie)), twoFactor: totpEnabled(), remote: config.remote }) : res.status(401).json({ error: "Нужен е вход." })));
  api.post("/auth/sessions/revoke-others", (req, res) => (authed(req) ? res.json({ revoked: revokeOtherSessions(cookieToken(req.headers.cookie)) }) : res.status(401).json({ error: "Нужен е вход." })));

  // ── autopilot ──
  api.get("/autopilot", (_req, res) => res.json(autopilotState()));
  api.put("/autopilot", (req, res) => {
    updatePolicy(req.body, "ти");
    res.json(autopilotState());
  });
  api.post("/autopilot/emergency", async (req, res) => res.json(await emergencyStop(String(req.body.reason || "ръчно").slice(0, 200), { closePositions: Boolean(req.body.closePositions), by: "ти" })));
  api.post("/autopilot/resume", (_req, res) => {
    resumeAutopilot("ти");
    res.json(autopilotState());
  });
  api.post("/autopilot/approvals/:id", (req, res) => res.json(decideApproval(req.params.id, Boolean(req.body.approve), "ти")));
  api.post("/autopilot/unknown/resolve", (req, res) => res.json(resolveUnknownOutcome(String(req.body.key || ""), String(req.body.outcome || ""), "ти")));
  api.post("/autopilot/jobs/:id/retry", (req, res) => res.json({ ok: retryJob(req.params.id) }));
  api.post("/autopilot/jobs/:id/cancel", (req, res) => res.json({ ok: cancelJob(req.params.id) }));
  api.put("/autopilot/schedules/:id", (req, res) => {
    const s = getSchedule(req.params.id);
    if (!s) throw new Error("Няма такъв график.");
    const next = { id: s.id, label: s.label, engine: s.engine, jobType: s.job_type, payload: s.payload, kind: s.kind, time: s.time, days: s.days, everyMin: s.every_min, enabled: s.enabled, system: s.system };
    if (req.body.enabled !== undefined) next.enabled = Boolean(req.body.enabled);
    if (req.body.everyMin !== undefined && s.kind === "interval") next.everyMin = Math.max(1, Math.min(1440, Number(req.body.everyMin)));
    if (req.body.time !== undefined && s.kind === "daily") {
      if (!/^\d\d:\d\d$/.test(req.body.time)) throw new Error("Час във формат ЧЧ:ММ.");
      next.time = req.body.time;
    }
    res.json(upsertSchedule(next));
  });
  api.post("/autopilot/schedules/:id/run", (req, res) => {
    const s = getSchedule(req.params.id);
    if (!s) throw new Error("Няма такъв график.");
    res.json({ jobId: enqueue(s.job_type, s.payload, { source: `ръчно · ${s.label}` }) });
  });

  // ── credential hygiene (Security screen) ──
  api.get("/security/keys", (_req, res) => res.json({ masterKey: masterKeyLocation() }));
  api.post("/security/rotate/:what", (req, res) => {
    if (req.params.what === "webhook") {
      rotateWebhookSecret();
      audit("info", "credentials", "TradingView webhook secret е сменен");
      return res.json({ ok: true, note: "Обнови JSON-а на alert-ите в TradingView." });
    }
    if (req.params.what === "mt5") {
      rotateBridgeToken();
      audit("info", "credentials", "MT5 bridge токенът е сменен");
      return res.json({ ok: true, note: "Постави новия токен в Inputs на NexoraBridge в MT5." });
    }
    throw new Error("Непознат ключ.");
  });
}
