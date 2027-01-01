import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer } from "../helpers.js";

let c;
before(async () => (c = await startServer({ login: false })));
after(() => c.stop());

test("API is locked before a password exists and before login", async () => {
  const s = await c.call("GET", "/api/auth/status");
  assert.equal(s.body.setup, false);
  assert.equal((await c.call("GET", "/api/trading")).status, 401);
  assert.equal((await c.call("GET", "/api/state")).status, 401);
});

test("short passwords are rejected; setup logs you in", async () => {
  assert.equal((await c.call("POST", "/api/auth/setup", { password: "short" })).status, 400);
  const r = await c.call("POST", "/api/auth/setup", { password: "a-long-test-password" });
  assert.equal(r.status, 200);
  assert.match(c.cookie, /nx_session=/);
  assert.equal((await c.call("GET", "/api/trading")).status, 200);
  assert.equal((await c.call("POST", "/api/auth/setup", { password: "another-password-x" })).status, 400, "setup only once");
});

test("state-changing calls need the X-NEXORA header (CSRF)", async () => {
  const r = await c.call("POST", "/api/tasks", { title: "x" }, { csrf: false });
  assert.equal(r.status, 403);
  assert.equal((await c.call("POST", "/api/tasks", { title: "x" })).status, 200);
});

test("WebSocket refuses connections without a session", { timeout: 20_000 }, async () => {
  const code = await new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: c.port, path: "/ws", headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", host: `127.0.0.1:${c.port}` } });
    req.on("upgrade", (_res, socket, head) => {
      socket.on("error", () => {});
      socket.on("close", () => reject(new Error("socket closed without a close frame")));
      socket.on("data", (d) => {
        // close frame: 0x88, then payload with code
        if (d[0] === 0x88) {
          resolve(d.readUInt16BE(2));
          socket.destroy();
        }
      });
      // The close frame can arrive in the same packet as the 101 answer. Node then hands it over as `head`
      // and never emits it as "data" — ignoring it made this test wait forever (the CI hang).
      if (head.length) socket.unshift(head);
    });
    req.on("error", reject);
    req.end();
  });
  assert.equal(code, 4401);
});

test("logout ends the session; wrong passwords are rate-limited", async () => {
  await c.call("POST", "/api/auth/logout", {});
  c.cookie = "";
  assert.equal((await c.call("GET", "/api/trading")).status, 401);
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await c.call("POST", "/api/auth/login", { password: "wrong-password-0" })).status);
  assert.deepEqual(codes.slice(0, 5), [401, 401, 401, 401, 401]);
  assert.equal(codes[5], 429);
});

test("self-authenticating endpoints stay reachable without a session", async () => {
  c.cookie = "";
  assert.equal((await c.call("GET", "/api/health")).status, 200);
  assert.equal((await c.call("POST", "/api/webhook/tradingview", { secret: "wrong", symbol: "EURUSD", action: "price", price: 1 }, { csrf: false })).status, 401, "webhook answers with its own auth, not the session");
  assert.equal((await c.call("POST", "/api/mt5/poll", { token: "wrong" }, { csrf: false })).status, 401);
});
