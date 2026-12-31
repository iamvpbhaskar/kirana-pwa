const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
process.env.SESSION_SECRET = crypto.randomBytes(32).toString("hex");
process.env.ADMIN_API_KEY = crypto.randomBytes(32).toString("hex");
process.env.ADMIN_EMAIL = "iamved99@gmail.com";
const { app } = require("../server");
const { AdminSession } = require("../adminSession");

test("admin key exchange, cookie reload, bearer, logout revocation and hard expiry", async t => {
  const active = new Set();
  t.mock.method(AdminSession, "create", async record => active.add(record._id));
  t.mock.method(AdminSession, "exists", async filter => active.has(filter._id));
  t.mock.method(AdminSession, "deleteOne", async filter => active.delete(filter._id));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await new Promise(resolve => server.once("listening", resolve));
  const url = "http://127.0.0.1:" + server.address().port + "/api/admin/";
  const origin = "https://kiranakhatabook.vercel.app";
  function call(path, headers = {}, body) {
    return fetch(url + path, {
      method: body ? "POST" : "GET", headers: { Origin: origin, "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  }
  const key = process.env.ADMIN_API_KEY;
  assert.equal((await call("auth/session", {}, { apiKey: "wrong" })).status, 401);
  assert.equal((await call("auth/me")).status, 401);
  const now = Date.now();
  const clock = t.mock.method(Date, "now", () => now);
  const login = await call("auth/session", {}, { apiKey: key });
  assert.equal(login.status, 200);
  assert.equal(login.headers.get("access-control-allow-origin"), origin);
  assert.equal(login.headers.get("access-control-allow-credentials"), "true");
  const set = login.headers.get("set-cookie");
  for (const attr of ["HttpOnly", "Secure", "SameSite=None", "Path=/api/admin", "Max-Age=900"]) assert.ok(set.includes(attr));
  const Cookie = set.split(";")[0];
  const result = await login.json();
  assert.ok(!JSON.stringify(result).includes(key) && !set.includes(key));
  assert.equal(result.expiresAt, now + 900000);
  const bearer = { Authorization: "Bearer " + result.sessionToken };
  for (const headers of [{ Cookie }, bearer]) {
    assert.deepEqual(await (await call("auth/me", headers)).json(), { authenticated: true, expiresAt: result.expiresAt });
    assert.equal((await call("unknown", headers)).status, 404);
  }
  assert.equal((await call("auth/me", { Cookie, Origin: "https://untrusted.example" })).status, 403);
  assert.equal((await call("auth/me", { Authorization: bearer.Authorization + "a" })).status, 401);
  const logout = await call("auth/logout", { Cookie }, {});
  assert.equal(logout.status, 200);
  assert.ok(logout.headers.get("set-cookie").includes("1970"));
  assert.equal((await call("auth/me", { Cookie })).status, 401);
  assert.equal((await call("auth/me", bearer)).status, 401);
  const fresh = await call("auth/session", { "x-admin-key": key }, {});
  const second = { Cookie: fresh.headers.get("set-cookie").split(";")[0] };
  clock.mock.mockImplementation(() => now + 899999);
  assert.equal((await call("auth/me", second)).status, 200);
  clock.mock.mockImplementation(() => now + 900000);
  assert.equal((await call("auth/me", second)).status, 401);
  assert.equal((await call("overview", second)).status, 401);
});
