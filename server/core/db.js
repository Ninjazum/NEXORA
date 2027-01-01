// Transactional storage for the autonomous core (jobs, schedules, approvals, budgets, idempotency, logs, sessions).
// Uses Node's built-in SQLite (no native dependency). WAL mode so reads never block the worker.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { DATA_DIR } from "../config.js";

fs.mkdirSync(DATA_DIR, { recursive: true });
export const db = new DatabaseSync(path.join(DATA_DIR, "nexora.db"));
db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;");

const MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
   CREATE TABLE IF NOT EXISTS jobs (
     id TEXT PRIMARY KEY, type TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL,
     run_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT 3,
     idem_key TEXT UNIQUE, source TEXT, last_error TEXT, result TEXT,
     created_at INTEGER NOT NULL, started_at INTEGER, finished_at INTEGER);
   CREATE INDEX IF NOT EXISTS jobs_due ON jobs(status, run_at);
   CREATE TABLE IF NOT EXISTS schedules (
     id TEXT PRIMARY KEY, label TEXT NOT NULL, engine TEXT NOT NULL, job_type TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}',
     kind TEXT NOT NULL, time TEXT, days TEXT, every_min INTEGER, enabled INTEGER NOT NULL DEFAULT 1,
     last_run INTEGER, last_slot TEXT, system INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE IF NOT EXISTS approvals (
     id TEXT PRIMARY KEY, action TEXT NOT NULL, engine TEXT NOT NULL, title TEXT NOT NULL, details TEXT, payload TEXT NOT NULL,
     status TEXT NOT NULL, requested_by TEXT, idem_key TEXT UNIQUE, amount REAL, currency TEXT,
     created_at INTEGER NOT NULL, expires_at INTEGER, decided_at INTEGER, decided_by TEXT, result TEXT);
   CREATE TABLE IF NOT EXISTS ledger (
     id TEXT PRIMARY KEY, category TEXT NOT NULL, amount REAL NOT NULL, currency TEXT, status TEXT NOT NULL,
     ref TEXT, note TEXT, day TEXT NOT NULL, month TEXT NOT NULL, created_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS ledger_period ON ledger(category, day, month, status);
   CREATE TABLE IF NOT EXISTS idempotency (key TEXT PRIMARY KEY, status TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS execlog (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, engine TEXT, action TEXT, status TEXT, message TEXT, ref TEXT);
   CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, agent TEXT);`,
  // Phase 3: customer support tickets and returns
  `CREATE TABLE IF NOT EXISTS tickets (
     id TEXT PRIMARY KEY, ext_id TEXT UNIQUE, channel TEXT NOT NULL, name TEXT, email TEXT, subject TEXT, message TEXT NOT NULL,
     order_name TEXT, store_id TEXT, order_id TEXT, category TEXT, priority TEXT, status TEXT NOT NULL, draft TEXT, draft_by TEXT,
     return_id TEXT, due_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS tickets_status ON tickets(status, created_at);
   CREATE TABLE IF NOT EXISTS returns (
     id TEXT PRIMARY KEY, store_id TEXT NOT NULL, order_id TEXT NOT NULL, order_name TEXT, ticket_id TEXT, items TEXT NOT NULL,
     reason TEXT NOT NULL, note TEXT, status TEXT NOT NULL, refund_amount REAL, currency TEXT, decision TEXT, refund TEXT,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS returns_order ON returns(order_id);`,
  // Phase 4: ad creatives and A/B experiments
  `CREATE TABLE IF NOT EXISTS creatives (
     id TEXT PRIMARY KEY, product_id TEXT, platform TEXT NOT NULL, label TEXT NOT NULL, angle TEXT, hook TEXT,
     primary_text TEXT NOT NULL, headline TEXT, description TEXT, cta TEXT, image TEXT, video_script TEXT,
     source TEXT NOT NULL, compliance TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS experiments (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, platform TEXT NOT NULL, product_id TEXT, campaign_id TEXT, adset_id TEXT,
     variants TEXT NOT NULL, metric TEXT NOT NULL, status TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);`,
  // Phase 9: Strategy Discovery — every experiment is recorded (also the rejected ones: their count makes the bar stricter)
  `CREATE TABLE IF NOT EXISTS discovery_runs (
     id TEXT PRIMARY KEY, at INTEGER NOT NULL, symbol TEXT NOT NULL, tf TEXT NOT NULL, generator TEXT NOT NULL,
     name TEXT, rules TEXT NOT NULL, rules_hash TEXT NOT NULL, strategy_id TEXT, version INTEGER, verdict TEXT NOT NULL,
     research TEXT, holdout TEXT, score REAL, reasons TEXT);
   CREATE INDEX IF NOT EXISTS discovery_market ON discovery_runs(symbol, tf, at);`,
  // Product Launch Engine: one persistent, resumable workflow per product launch
  `CREATE TABLE IF NOT EXISTS launches (
     id TEXT PRIMARY KEY, product_id TEXT NOT NULL, name TEXT, status TEXT NOT NULL, stage TEXT NOT NULL,
     data TEXT NOT NULL, events TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, next_at INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX IF NOT EXISTS launches_status ON launches(status, next_at);`,
  // Creative Studio: images, videos, voiceovers, scripts and landing pages per product
  `CREATE TABLE IF NOT EXISTS creative_assets (
     id TEXT PRIMARY KEY, product_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL, mime TEXT,
     file TEXT, size INTEGER, content TEXT, meta TEXT, created_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS creative_assets_product ON creative_assets(product_id, created_at);`,
  // Business Commander: a goal → an approved plan of steps over the existing engines
  `CREATE TABLE IF NOT EXISTS missions (
     id TEXT PRIMARY KEY, title TEXT NOT NULL, goal TEXT NOT NULL, status TEXT NOT NULL, plan TEXT NOT NULL, data TEXT NOT NULL,
     events TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, next_at INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX IF NOT EXISTS missions_status ON missions(status, next_at);`,
  // Decision Center: questions, choices, consultations, warnings… linked to missions / agents, answered by you
  `CREATE TABLE IF NOT EXISTS decisions (
     id TEXT PRIMARY KEY, code TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT, options TEXT NOT NULL,
     allow_text INTEGER NOT NULL DEFAULT 0, mission_id TEXT, step_id TEXT, agent TEXT, priority TEXT NOT NULL DEFAULT 'normal',
     status TEXT NOT NULL, answer TEXT, notes TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
     due_at INTEGER, postponed_until INTEGER);
   CREATE INDEX IF NOT EXISTS decisions_status ON decisions(status, created_at);
   CREATE UNIQUE INDEX IF NOT EXISTS decisions_code ON decisions(code);`,
  // Structured memory (facts, decisions, procedures, experience, preferences, rules) with scope, source and confidence
  `CREATE TABLE IF NOT EXISTS memories (
     id TEXT PRIMARY KEY, kind TEXT NOT NULL, scope TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '[]',
     source TEXT NOT NULL, confidence REAL NOT NULL DEFAULT 0.7, status TEXT NOT NULL DEFAULT 'active', mission_id TEXT, agent_id TEXT,
     pinned INTEGER NOT NULL DEFAULT 0, version INTEGER NOT NULL DEFAULT 1, history TEXT NOT NULL DEFAULT '[]', uses INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER);
   CREATE INDEX IF NOT EXISTS memories_scope ON memories(scope, status, kind);
   -- Agent Factory: your own agents and every run they make
   CREATE TABLE IF NOT EXISTS agents (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, config TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS agent_runs (
     id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, source TEXT NOT NULL, input TEXT, output TEXT, ok INTEGER NOT NULL, error TEXT,
     tools TEXT NOT NULL DEFAULT '[]', provider TEXT, rating INTEGER, comment TEXT, started_at INTEGER NOT NULL, ms INTEGER);
   CREATE INDEX IF NOT EXISTS agent_runs_agent ON agent_runs(agent_id, started_at);`,
  // Web Research Engine: every search / page read (history + daily quotas) and persistent deep-research jobs
  `CREATE TABLE IF NOT EXISTS web_log (
     id TEXT PRIMARY KEY, kind TEXT NOT NULL, query TEXT NOT NULL, provider TEXT, ok INTEGER NOT NULL, results INTEGER NOT NULL DEFAULT 0,
     error TEXT, by TEXT, at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS web_log_at ON web_log(kind, at);
   CREATE TABLE IF NOT EXISTS research (
     id TEXT PRIMARY KEY, objective TEXT NOT NULL, depth TEXT NOT NULL, status TEXT NOT NULL, state TEXT NOT NULL, report TEXT,
     by TEXT, business_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, finished_at INTEGER);
   CREATE INDEX IF NOT EXISTS research_status ON research(status, created_at);`,
  // Business Hub: each business with its own budgets, money, validation stages and prospects
  `CREATE TABLE IF NOT EXISTS businesses (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL, profile TEXT NOT NULL, validation TEXT,
     events TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS biz_money (
     id TEXT PRIMARY KEY, business_id TEXT NOT NULL, direction TEXT NOT NULL, category TEXT NOT NULL, amount_cents INTEGER NOT NULL,
     currency TEXT NOT NULL DEFAULT 'EUR', nature TEXT NOT NULL, mission_id TEXT, note TEXT, source TEXT, day TEXT NOT NULL, created_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS biz_money_biz ON biz_money(business_id, day);
   CREATE TABLE IF NOT EXISTS prospects (
     id TEXT PRIMARY KEY, business_id TEXT, name TEXT NOT NULL, domain TEXT NOT NULL, website TEXT NOT NULL, country TEXT, city TEXT, industry TEXT,
     status TEXT NOT NULL, score INTEGER, analysis TEXT, proposal TEXT, crm_lead_id TEXT, found_by TEXT, source TEXT,
     created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, analyzed_at INTEGER);
   CREATE UNIQUE INDEX IF NOT EXISTS prospects_domain ON prospects(business_id, domain);`,
  // LeadPilot: client workspaces (tenants) with their own users, sessions, inquiries, knowledge base, and the
  // Communication Engine's message log and opt-out list. EVERY tenant table carries tenant_id and every query filters by it.
  `CREATE TABLE IF NOT EXISTS lp_tenants (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL, form_key TEXT NOT NULL UNIQUE, settings TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS lp_users (
     id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, email TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL,
     must_change INTEGER NOT NULL DEFAULT 1, disabled INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, locked_until INTEGER, created_at INTEGER NOT NULL, last_login INTEGER);
   CREATE UNIQUE INDEX IF NOT EXISTS lp_users_email ON lp_users(email);
   CREATE TABLE IF NOT EXISTS lp_sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, tenant_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS lp_inquiries (
     id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT, email TEXT, phone TEXT, message TEXT NOT NULL, page_url TEXT, lang TEXT,
     status TEXT NOT NULL, stage TEXT NOT NULL DEFAULT 'new', category TEXT, urgency TEXT, summary TEXT, ai TEXT, draft TEXT, value_cents INTEGER,
     idem_key TEXT, ip_hash TEXT, received_at INTEGER NOT NULL, first_response_at INTEGER, replied_at INTEGER, follow_up_at INTEGER, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS lp_inquiries_tenant ON lp_inquiries(tenant_id, received_at);
   CREATE UNIQUE INDEX IF NOT EXISTS lp_inquiries_idem ON lp_inquiries(tenant_id, idem_key);
   CREATE TABLE IF NOT EXISTS lp_kb (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS lp_kb_tenant ON lp_kb(tenant_id);
   CREATE TABLE IF NOT EXISTS lp_audit (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT, action TEXT NOT NULL, detail TEXT, at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS lp_audit_tenant ON lp_audit(tenant_id, at);
   CREATE TABLE IF NOT EXISTS comm_messages (
     id TEXT PRIMARY KEY, tenant_id TEXT, channel TEXT NOT NULL, kind TEXT NOT NULL, to_addr TEXT NOT NULL, subject TEXT, body TEXT NOT NULL,
     status TEXT NOT NULL, idem_key TEXT NOT NULL UNIQUE, related TEXT, approved_by TEXT, approved_at INTEGER, provider TEXT, provider_id TEXT,
     error TEXT, created_at INTEGER NOT NULL, sent_at INTEGER);
   CREATE INDEX IF NOT EXISTS comm_messages_tenant ON comm_messages(tenant_id, created_at);
   CREATE TABLE IF NOT EXISTS comm_optout (tenant_id TEXT NOT NULL, address TEXT NOT NULL, at INTEGER NOT NULL, source TEXT, PRIMARY KEY (tenant_id, address));`,
  // SaaS Manager: products, plans, subscriptions (manual or a verified payment provider), payments, tickets
  `CREATE TABLE IF NOT EXISTS saas_products (id TEXT PRIMARY KEY, business_id TEXT, name TEXT NOT NULL, description TEXT, status TEXT NOT NULL, roadmap TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS saas_plans (id TEXT PRIMARY KEY, product_id TEXT NOT NULL, name TEXT NOT NULL, price_cents INTEGER NOT NULL, interval TEXT NOT NULL, limits TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS saas_subscriptions (
     id TEXT PRIMARY KEY, product_id TEXT NOT NULL, plan_id TEXT NOT NULL, tenant_id TEXT, customer TEXT NOT NULL, email TEXT, status TEXT NOT NULL,
     price_cents INTEGER NOT NULL, interval TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'manual', provider_ref TEXT, started_at INTEGER NOT NULL,
     trial_end INTEGER, current_period_end INTEGER, cancelled_at INTEGER, cancel_reason TEXT, history TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS saas_subs_product ON saas_subscriptions(product_id, status);
   CREATE UNIQUE INDEX IF NOT EXISTS saas_subs_ref ON saas_subscriptions(provider, provider_ref);
   CREATE TABLE IF NOT EXISTS saas_payments (
     id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL, amount_cents INTEGER NOT NULL, status TEXT NOT NULL, source TEXT NOT NULL, ref TEXT UNIQUE, period TEXT, note TEXT, at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS saas_tickets (
     id TEXT PRIMARY KEY, product_id TEXT NOT NULL, tenant_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT, status TEXT NOT NULL, priority TEXT NOT NULL, votes INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   -- Automation Builder: workflows with versions, and every run with its step states
   CREATE TABLE IF NOT EXISTS workflows (id TEXT PRIMARY KEY, name TEXT NOT NULL, business_id TEXT, status TEXT NOT NULL, version INTEGER NOT NULL, definition TEXT NOT NULL, hook_secret TEXT NOT NULL, created_by TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS workflow_versions (workflow_id TEXT NOT NULL, version INTEGER NOT NULL, definition TEXT NOT NULL, by TEXT, at INTEGER NOT NULL, PRIMARY KEY (workflow_id, version));
   CREATE TABLE IF NOT EXISTS workflow_runs (
     id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL, version INTEGER NOT NULL, trigger TEXT NOT NULL, dry INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL,
     ctx TEXT NOT NULL, steps TEXT NOT NULL, current TEXT, error TEXT, idem_key TEXT UNIQUE, started_at INTEGER NOT NULL, finished_at INTEGER, resume_at INTEGER);
   CREATE INDEX IF NOT EXISTS workflow_runs_wf ON workflow_runs(workflow_id, started_at);`,
  // AI receipts: which provider and exact model answered each request, tokens, cost, privacy mode
  `CREATE TABLE IF NOT EXISTS ai_receipts (
     id TEXT PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL, label TEXT, provider TEXT NOT NULL, models TEXT NOT NULL,
     calls INTEGER NOT NULL, tokens_in INTEGER NOT NULL, tokens_out INTEGER NOT NULL, usd REAL NOT NULL, privacy TEXT NOT NULL,
     pii INTEGER NOT NULL, ms INTEGER NOT NULL, ok INTEGER NOT NULL, error TEXT, tried TEXT NOT NULL, cached INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX IF NOT EXISTS ai_receipts_at ON ai_receipts(at);`,
  // Skill System: imported SKILL.md / agent files (untrusted text, off until you enable them) and their scripts
  // (never run unless you approved that exact file hash); Financial Intelligence reports
  `CREATE TABLE IF NOT EXISTS skills (
     id TEXT PRIMARY KEY, pack TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, description TEXT, path TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL,
     size INTEGER NOT NULL, body TEXT NOT NULL, manifest TEXT NOT NULL, status TEXT NOT NULL, allowed TEXT NOT NULL DEFAULT '[]', approved_sha TEXT,
     imported_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, changed_by TEXT);
   CREATE TABLE IF NOT EXISTS skill_scripts (
     id TEXT PRIMARY KEY, pack TEXT NOT NULL, path TEXT NOT NULL UNIQUE, sha256 TEXT NOT NULL, size INTEGER NOT NULL, runtime TEXT NOT NULL,
     imports TEXT NOT NULL, risky TEXT NOT NULL, approved_sha TEXT, approved_by TEXT, approved_at INTEGER, imported_at INTEGER NOT NULL);
   CREATE TABLE IF NOT EXISTS fin_reports (
     id TEXT PRIMARY KEY, pack TEXT NOT NULL, command TEXT NOT NULL, symbols TEXT NOT NULL, status TEXT NOT NULL, result TEXT, error TEXT,
     by TEXT, created_at INTEGER NOT NULL, finished_at INTEGER);
   CREATE INDEX IF NOT EXISTS fin_reports_at ON fin_reports(created_at);`,
  // Knowledge Galaxy · Total Recall: your Nexora conversations and captured moments (local only, can be switched off / forgotten)
  `CREATE TABLE IF NOT EXISTS recall (id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT, refs TEXT NOT NULL DEFAULT '[]', at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS recall_at ON recall(at);`,
  // LeadPilot for real clients: service & price catalog, quotes, bookings, the conversation thread (inbound e-mail,
  // notes), lead score and the assigned employee; Stripe price ids on plans and Checkout sessions
  `CREATE TABLE IF NOT EXISTS lp_catalog (
     id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT NOT NULL, unit TEXT NOT NULL DEFAULT 'бр.', price_cents INTEGER, price_from_cents INTEGER, price_to_cents INTEGER,
     vat_included INTEGER NOT NULL DEFAULT 1, duration_min INTEGER, notes TEXT, active INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS lp_catalog_tenant ON lp_catalog(tenant_id);
   CREATE TABLE IF NOT EXISTS lp_quotes (
     id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, inquiry_id TEXT, number TEXT NOT NULL, status TEXT NOT NULL, lines TEXT NOT NULL, total_cents INTEGER NOT NULL,
     estimate INTEGER NOT NULL DEFAULT 0, valid_until INTEGER, notes TEXT, token_hash TEXT, created_by TEXT, approved_by TEXT, approved_at INTEGER, message_id TEXT,
     decided_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS lp_quotes_tenant ON lp_quotes(tenant_id, created_at);
   CREATE TABLE IF NOT EXISTS lp_bookings (
     id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, inquiry_id TEXT, starts_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, status TEXT NOT NULL, address TEXT, notes TEXT,
     assigned_user_id TEXT, token_hash TEXT, reminder_at INTEGER, created_by TEXT, message_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS lp_bookings_tenant ON lp_bookings(tenant_id, starts_at);
   CREATE TABLE IF NOT EXISTS lp_thread (
     id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, inquiry_id TEXT NOT NULL, direction TEXT NOT NULL, channel TEXT NOT NULL, from_addr TEXT, subject TEXT, body TEXT NOT NULL,
     provider_ref TEXT, by TEXT, at INTEGER NOT NULL);
   CREATE INDEX IF NOT EXISTS lp_thread_inq ON lp_thread(tenant_id, inquiry_id, at);
   CREATE UNIQUE INDEX IF NOT EXISTS lp_thread_ref ON lp_thread(tenant_id, provider_ref);
   ALTER TABLE lp_inquiries ADD COLUMN assigned_user_id TEXT;
   ALTER TABLE lp_inquiries ADD COLUMN score INTEGER;
   ALTER TABLE lp_inquiries ADD COLUMN score_why TEXT;
   ALTER TABLE lp_inquiries ADD COLUMN source TEXT NOT NULL DEFAULT 'form';
   ALTER TABLE saas_plans ADD COLUMN stripe_price_id TEXT;
   ALTER TABLE saas_subscriptions ADD COLUMN provider_customer TEXT;
   CREATE TABLE IF NOT EXISTS saas_checkouts (
     id TEXT PRIMARY KEY, session_id TEXT UNIQUE, plan_id TEXT NOT NULL, email TEXT, tenant_name TEXT, tenant_id TEXT, trial_days INTEGER, status TEXT NOT NULL, url TEXT,
     customer_id TEXT, subscription_id TEXT, created_by TEXT, created_at INTEGER NOT NULL, completed_at INTEGER);`,
];

db.exec("CREATE TABLE IF NOT EXISTS meta (version INTEGER NOT NULL)");
const ver = db.prepare("SELECT version FROM meta").get()?.version ?? 0;
// All or nothing: a crash halfway must not leave columns added while the stored version still says "not migrated"
// (the next start would fail on ALTER TABLE … duplicate column).
if (ver < MIGRATIONS.length) {
  db.exec("BEGIN IMMEDIATE");
  try {
    for (let i = ver; i < MIGRATIONS.length; i++) db.exec(MIGRATIONS[i]);
    if (!ver) db.prepare("INSERT INTO meta (version) VALUES (?)").run(MIGRATIONS.length);
    else db.prepare("UPDATE meta SET version = ?").run(MIGRATIONS.length);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

/** When this process started: a "pending" action older than this was interrupted by a crash or restart. */
export const BOOT_AT = Date.now();

export const uid = (n = 12) => crypto.randomUUID().replace(/-/g, "").slice(0, n);

/** Run fn inside BEGIN IMMEDIATE … COMMIT. Nested calls join the outer transaction. */
let depth = 0;
export function tx(fn) {
  if (depth > 0) return fn();
  db.exec("BEGIN IMMEDIATE");
  depth++;
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  } finally {
    depth--;
  }
}

export function kvGet(key, fallback) {
  const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(key);
  return row ? JSON.parse(row.value) : fallback;
}
export function kvSet(key, value) {
  db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, JSON.stringify(value));
  return value;
}

// ── idempotency: an action with the same key runs at most once, even across concurrent requests or restarts ──

/** Returns { claimed: true } if this caller owns the key, otherwise the existing record. */
export function claimOnce(key) {
  const now = Date.now();
  const r = db.prepare("INSERT OR IGNORE INTO idempotency (key, status, created_at, updated_at) VALUES (?, 'pending', ?, ?)").run(key, now, now);
  if (r.changes === 1) return { claimed: true };
  const row = db.prepare("SELECT * FROM idempotency WHERE key = ?").get(key);
  return { claimed: false, status: row.status, result: row.result ? JSON.parse(row.result) : null, since: row.created_at };
}
export function finishOnce(key, ok, result) {
  db.prepare("UPDATE idempotency SET status = ?, result = ?, updated_at = ? WHERE key = ?").run(ok ? "done" : "failed", JSON.stringify(result ?? null), Date.now(), key);
}
/** Mark a key with a final status (e.g. "unknown": outcome after a crash could not be verified — never retried automatically). */
export function markOnce(key, status, result) {
  db.prepare("UPDATE idempotency SET status = ?, result = ?, updated_at = ? WHERE key = ?").run(status, JSON.stringify(result ?? null), Date.now(), key);
}
export const unknownOutcomes = () => db.prepare("SELECT key, result, created_at, updated_at FROM idempotency WHERE status = 'unknown' ORDER BY updated_at DESC").all().map((r) => ({ ...r, result: r.result ? JSON.parse(r.result) : null }));

/** A failed attempt may be retried: free the key. Successful keys are never released. */
export function releaseOnce(key) {
  db.prepare("DELETE FROM idempotency WHERE key = ? AND status != 'done'").run(key);
}

// ── persistent execution log ──
export function execLog(engine, action, status, message, ref = null) {
  db.prepare("INSERT INTO execlog (ts, engine, action, status, message, ref) VALUES (?, ?, ?, ?, ?, ?)").run(Date.now(), engine, action, status, String(message).slice(0, 600), ref);
}
export const recentExecLog = (limit = 200) => db.prepare("SELECT * FROM execlog ORDER BY id DESC LIMIT ?").all(limit);
