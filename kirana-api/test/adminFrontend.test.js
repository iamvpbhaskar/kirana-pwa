const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const vm = require("node:vm");
const script = require("node:fs").readFileSync(require("node:path").join(__dirname, "../../frontend/admin.js"), "utf8");

for (const cookies of [true, false]) test("admin reload and logout with cookies " + (cookies ? "enabled" : "blocked"), async () => {
  const key = randomBytes(32).toString("hex");
  const token = randomBytes(32).toString("hex");
  const storage = new Map();
  const expiresAt = Date.now() + 900000;
  let signedIn = false, exchanges = 0;
  async function fetch(url, options) {
    assert.equal(options.credentials, "include");
    assert.ok(!JSON.stringify(options.headers).includes(key));
    if (url.endsWith("auth/session")) {
      assert.ok(JSON.parse(options.body).apiKey === key);
      signedIn = true;
      exchanges++;
      return Response.json({ sessionToken: token, expiresAt });
    }
    if (!signedIn || (!cookies && options.headers.Authorization !== "Bearer " + token)) {
      return Response.json({}, { status: 401 });
    }
    if (url.endsWith("auth/me")) return Response.json({ authenticated: true, expiresAt });
    if (url.endsWith("auth/logout")) signedIn = false;
    return Response.json(url.includes("/shops") ? [] : {});
  }
  async function open() {
    const nodes = {};
    const node = () => ({ hidden: true, value: "", close() {}, replaceChildren() {}, append() {}, setAttribute() {} });
    const el = id => nodes[id] ||= node();
    vm.runInNewContext(script, {
      document: { getElementById: el, querySelectorAll: () => [], forms: [], createElement: node },
      window: { RENDER_API_URL: "https://api.example.org", addEventListener() {} },
      sessionStorage: { setItem: (k, v) => storage.set(k, v), getItem: k => storage.get(k), removeItem: k => storage.delete(k) },
      fetch, AbortSignal, setInterval() {}, clearInterval() {},
    });
    await new Promise(resolve => setImmediate(resolve));
    return el;
  }
  const first = await open();
  assert.equal(first("access").hidden, false);
  first("key").value = key;
  const pending = first("access").onsubmit({ preventDefault() {} });
  assert.ok(!first("key").value);
  await pending;
  assert.equal(first("dashboard").hidden, false);
  assert.ok(!JSON.stringify([...storage]).includes(key));
  assert.equal([...storage.values()].includes(token), !cookies);
  const second = await open();
  assert.equal(exchanges, 1);
  assert.equal(second("dashboard").hidden, false);
  assert.match(second("countdown").textContent, /Session: 15m/);
  await second("signout").onclick();
  assert.equal(storage.size, 0);
  assert.equal(signedIn, false);
  assert.equal(second("access").hidden, false);
});
