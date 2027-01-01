// Phase 5: remote mode behind an HTTPS proxy — setup token, mandatory 2FA, Secure cookies, security headers,
// host rules, backups and restore.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { startServer, until, tempDir, ROOT } from "../helpers.js";
import { hotp, counterAt } from "../../server/core/totp.js";

const PUBLIC = "nexora.test";
let c;

/** A request as Caddy would forward it: Host = public domain, X-Forwarded-Proto = https. */
function req(method, url, { body, host = PUBLIC, https = true, cookie = "", headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const r = http.request({ host: "127.0.0.1", port: c.port, path: url, method, headers: { host, ...(https ? { "x-forwarded-proto": "https" } : {}), ...(data ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), "x-nexora": "1", ...headers } }, (res) => {
      let t = "";
      res.on("data", (d) => (t += d));
      res.on("end", () => {
        let json = null;
        try {
          json = JSON.parse(t);
        } catch {}
        resolve({ status: res.statusCode, headers: res.headers, body: json ?? t });
      });
    });
    r.on("error", reject);
    if (data) r.write(data);
    r.end();
  });
}

before(async () => {
  c = await startServer({ login: false, env: { NEXORA_PUBLIC_URL: `https://${PUBLIC}` } });
});
after(() => c.stop());

let secret, cookie;
describe("remote first-time setup", () => {
  test("plain HTTP on the public host is refused; HTTPS reaches NEXORA", async () => {
    assert.equal((await req("GET", "/", { https: false })).status, 403);
    const s = await req("GET", "/api/auth/status");
    assert.equal(s.status, 200);
    assert.deepEqual([s.body.remote, s.body.needSetupToken, s.body.setup], [true, true, false]);
  });

  test("security headers", async () => {
    const r = await req("GET", "/");
    assert.match(r.headers["content-security-policy"], /script-src 'self'/);
    assert.match(r.headers["strict-transport-security"], /max-age=/);
    assert.equal(r.headers["x-frame-options"], "DENY");
    assert.equal(r.headers["x-powered-by"], undefined);
  });

  test("without the setup token from the server log nobody can claim the install", async () => {
    const r = await req("POST", "/api/auth/setup", { body: { password: "remote-pass-123", setupToken: "guess" } });
    assert.equal(r.status, 403);
    assert.equal(r.body.needSetupToken, true);
  });

  test("setup token → mandatory 2FA enrolment → Secure session cookie", async () => {
    const token = await until(() => c.log().match(/setup токен: (\S+)/)?.[1]);
    const r1 = await req("POST", "/api/auth/setup", { body: { password: "remote-pass-123", setupToken: token } });
    assert.equal(r1.status, 428);
    secret = r1.body.enroll.secret;
    assert.match(r1.body.enroll.uri, /^otpauth:\/\/totp\//);
    const bad = await req("POST", "/api/auth/setup", { body: { password: "remote-pass-123", setupToken: token, enrollId: r1.body.enroll.enrollId, code: "000000" } });
    assert.equal(bad.status, 401);
    const ok = await req("POST", "/api/auth/setup", { body: { password: "remote-pass-123", setupToken: token, enrollId: r1.body.enroll.enrollId, code: hotp(secret, counterAt()) } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.match(ok.headers["set-cookie"][0], /HttpOnly; SameSite=Strict.*Secure/);
    cookie = ok.headers["set-cookie"][0].split(";")[0];
    assert.equal((await req("GET", "/api/autopilot", { cookie })).status, 200);
  });
});

describe("remote login", () => {
  test("password alone is not enough; a used code cannot be replayed", async () => {
    const r = await req("POST", "/api/auth/login", { body: { password: "remote-pass-123" } });
    assert.equal(r.status, 401);
    assert.equal(r.body.need2fa, true);
    const code = hotp(secret, counterAt() + 1);
    const ok = await req("POST", "/api/auth/login", { body: { password: "remote-pass-123", code } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const replay = await req("POST", "/api/auth/login", { body: { password: "remote-pass-123", code } });
    assert.equal(replay.status, 401);
  });

  test("2FA cannot be switched off in remote mode", async () => {
    const r = await req("POST", "/api/auth/2fa/disable", { cookie, body: { password: "remote-pass-123", code: hotp(secret, counterAt()) } });
    assert.equal(r.status, 403);
  });

  test("sessions list and sign-out of the others", async () => {
    const s = await req("GET", "/api/auth/sessions", { cookie });
    assert.ok(s.body.sessions.length >= 2);
    assert.ok(s.body.sessions.some((x) => x.current));
    const r = await req("POST", "/api/auth/sessions/revoke-others", { cookie });
    assert.ok(r.body.revoked >= 1);
    assert.equal((await req("GET", "/api/autopilot", { cookie })).status, 200, "this session stays");
  });

  test("other host names: dashboard blocked, self-authenticating endpoints still reachable", async () => {
    assert.equal((await req("GET", "/api/autopilot", { host: "evil.test", cookie })).status, 403);
    assert.equal((await req("POST", "/api/mt5/poll", { host: "evil.test", body: { token: "x" } })).status, 401, "reaches the EA handler (bad token)");
  });

  test("the public health check reveals nothing; details need a session", async () => {
    const h = await req("GET", "/api/health");
    assert.deepEqual(h.body, { ok: true });
    assert.equal((await req("GET", "/api/system/runtime")).status, 401);
    const rt = await req("GET", "/api/system/runtime", { cookie });
    assert.equal(rt.body.remote.publicUrl, `https://${PUBLIC}`);
  });
});

describe("backup and restore", () => {
  test("backup now → consistent snapshot; restore into a fresh folder", async () => {
    const { jobId } = (await req("POST", "/api/system/backup", { cookie })).body;
    const job = await until(async () => {
      const j = (await req("GET", `/api/system/jobs/${jobId}`, { cookie })).body;
      return j.status === "done" && j;
    });
    assert.ok(fs.existsSync(path.join(job.result.dir, "nexora.db")));
    const manifest = JSON.parse(fs.readFileSync(path.join(job.result.dir, "manifest.json"), "utf8"));
    assert.equal(manifest.includesMasterKey, false, "the master key is never in a normal backup");
    const target = path.join(tempDir("nexora-restore-"), "data");
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "old.json"), "{}");
    const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(ROOT, "scripts", "restore.mjs"), job.result.dir], { env: { ...process.env, NEXORA_DATA_DIR: target, PORT: "1", NEXORA_MASTER_KEY_FILE: path.join(target, "..", "k.key") }, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(fs.existsSync(path.join(target, "nexora.db")));
    assert.ok(!fs.existsSync(path.join(target, "old.json")));
    assert.ok(fs.readdirSync(path.dirname(target)).some((d) => d.startsWith("data.before-restore-")), "old data moved aside, not deleted");
  });
});
