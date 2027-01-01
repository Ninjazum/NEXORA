// LeadPilot data rights + isolation audit:
//   • export contains ONE tenant's data only, never password hashes or session tokens
//   • erasing a contact deletes their inquiries and messages and keeps them opted out
//   • retention deletes old inquiries (and their messages) per tenant; 0 = keep
//   • deleting a workspace needs the exact name, removes everything of it, keeps billing unlinked, leaves others intact
//   • static audit: every SQL statement on a tenant table in the LeadPilot / Communication code filters by tenant_id
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-"));
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_MASTER_KEY_FILE = path.join(dir, "master.key");

const { db } = await import("../../server/core/db.js");
const { createTenant, updateTenant, getTenant, login } = await import("../../server/leadpilot/tenants.js");
const { exportTenant, eraseContact, deleteTenant, applyRetention } = await import("../../server/leadpilot/data.js");
const { createMessage, isOptedOut } = await import("../../server/comms/engine.js");

const now = Date.now();
const inq = (tenantId, id, email, at) =>
  db.prepare("INSERT INTO lp_inquiries (id, tenant_id, email, message, status, stage, received_at, updated_at) VALUES (?,?,?,?, 'awaiting_approval', 'new', ?, ?)").run(id, tenantId, email, `Запитване ${id}`, at, at);

const A = createTenant({ name: "Алфа ООД", ownerEmail: "owner@alfa.example" });
const B = createTenant({ name: "Бета ЕООД", ownerEmail: "owner@beta.example" });
inq(A.tenant.id, "a1", "ivan@x.example", now);
inq(A.tenant.id, "a2", "old@x.example", now - 400 * 86400e3);
inq(B.tenant.id, "b1", "secret@beta-customer.example", now);
createMessage({ tenantId: A.tenant.id, kind: "reply", to: "ivan@x.example", subject: "Re", body: "Здравейте, Иван", idemKey: "r:a1", related: { inquiryId: "a1" } });
createMessage({ tenantId: A.tenant.id, kind: "reply", to: "old@x.example", subject: "Re", body: "Здравейте отдавна", idemKey: "r:a2", related: { inquiryId: "a2" } });
login("owner@alfa.example", A.tempPassword);

test("export: one tenant only, no password hashes or session tokens", () => {
  const e = exportTenant(A.tenant.id);
  const json = JSON.stringify(e);
  assert.equal(e.inquiries.length, 2);
  assert.ok(!json.includes("beta-customer"), "nothing of another workspace");
  assert.ok(!/"(hash|salt|token_hash)"/.test(json), "no secrets");
  assert.equal(e.users[0].email, "owner@alfa.example");
  assert.ok(db.prepare("SELECT 1 FROM lp_audit WHERE tenant_id = ? AND action = 'data.export'").get(A.tenant.id));
});

test("erase a contact: their inquiries and messages go, the opt-out stays", () => {
  const r = eraseContact(A.tenant.id, "IVAN@x.example");
  assert.deepEqual([r.inquiries, r.messages], [1, 1]);
  assert.ok(isOptedOut(A.tenant.id, "ivan@x.example"));
  assert.ok(!db.prepare("SELECT 1 FROM lp_audit WHERE detail LIKE '%ivan@%'").get(), "the audit does not repeat the erased address");
  assert.equal(db.prepare("SELECT COUNT(*) n FROM lp_inquiries WHERE tenant_id = ?").get(B.tenant.id).n, 1, "other workspace untouched");
  assert.throws(() => eraseContact(A.tenant.id, "not-an-email"), /Невалиден/);
});

test("retention: 0 keeps everything; 365 days deletes the old inquiry and its message", () => {
  assert.deepEqual(applyRetention().tenants, []);
  updateTenant(A.tenant.id, { settings: { retentionDays: 365 } });
  const r = applyRetention();
  assert.equal(r.tenants.length, 1);
  assert.equal(r.tenants[0].inquiries, 1);
  assert.equal(r.tenants[0].messages, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM lp_inquiries WHERE tenant_id = ?").get(A.tenant.id).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM lp_inquiries WHERE tenant_id = ?").get(B.tenant.id).n, 1, "B has no retention set");
  assert.throws(() => updateTenant(A.tenant.id, { settings: { retentionDays: -5 } }));
});

test("delete a workspace: exact name required; all its data goes, billing stays unlinked, the other stays", () => {
  db.prepare("INSERT INTO saas_subscriptions (id, product_id, plan_id, tenant_id, customer, email, status, price_cents, interval, started_at, updated_at) VALUES ('s1','p','pl',?, 'Алфа ООД','owner@alfa.example','active',2900,'month',?,?)").run(A.tenant.id, now, now);
  assert.throws(() => deleteTenant(A.tenant.id, { confirmName: "алфа" }), /точното име/);
  const r = deleteTenant(A.tenant.id, { confirmName: "Алфа ООД" });
  assert.equal(r.counts.users, 1);
  assert.equal(r.counts.subscriptionsUnlinked, 1);
  assert.ok(!getTenant(A.tenant.id));
  for (const t of ["lp_users", "lp_sessions", "lp_inquiries", "lp_kb", "lp_audit", "comm_messages", "comm_optout"]) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t} WHERE tenant_id = ?`).get(A.tenant.id).n, 0, t);
  const sub = db.prepare("SELECT * FROM saas_subscriptions WHERE id = 's1'").get();
  assert.equal(sub.tenant_id, null);
  assert.equal(sub.status, "cancelled");
  assert.equal(sub.email, "");
  assert.ok(getTenant(B.tenant.id));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM lp_inquiries WHERE tenant_id = ?").get(B.tenant.id).n, 1);
});

test("isolation audit: every SQL statement on a tenant table filters by tenant_id", () => {
  const TENANT_TABLES = ["lp_users", "lp_inquiries", "lp_kb", "lp_audit", "comm_optout"];
  // statements that legitimately do not filter by tenant: global lookups by a unique secret or id, and the owner's
  // cross-tenant maintenance (each listed with why)
  const ALLOWED = [
    /FROM lp_users WHERE email = \?/, // login: the e-mail is unique across all workspaces; the tenant comes from the row
    /UPDATE lp_users SET (failed|last_login|locked_until)[^"`]*WHERE id = \?/, // the row was loaded by e-mail/session first
    /UPDATE lp_users SET [^"`]*WHERE id = \?/, // password change / reset: the user row was checked against the tenant first
    /INSERT INTO/, // inserts always carry the tenant_id value
  ];
  const files = ["server/leadpilot/tenants.js", "server/leadpilot/inquiries.js", "server/leadpilot/routes.js", "server/leadpilot/data.js", "server/comms/engine.js"];
  const bad = [];
  for (const f of files) {
    const src = fs.readFileSync(path.join(process.cwd(), f), "utf8");
    for (const m of src.matchAll(/["`]((?:SELECT|UPDATE|DELETE)[^"`]*)["`]/g)) {
      const sql = m[1];
      if (!TENANT_TABLES.some((t) => new RegExp(`\\b${t}\\b`).test(sql))) continue;
      if (/tenant_id\s*=/.test(sql) || /\$\{table\}/.test(sql)) continue;
      if (ALLOWED.some((re) => re.test(sql))) continue;
      bad.push(`${f}: ${sql.slice(0, 120)}`);
    }
  }
  assert.deepEqual(bad, [], `SQL without a tenant filter:\n${bad.join("\n")}`);
});
