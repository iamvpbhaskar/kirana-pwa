const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const crypto = require("node:crypto");
const html = fs.readFileSync(require("node:path").join(__dirname, "../../frontend/index.html"), "utf8");
const script = fs.readFileSync(require("node:path").join(__dirname, "../../frontend/languages.js"), "utf8") + "\n" + html.match(/<script>([\s\S]*?)<\/script>/)[1];
function browser(data = new Map(), search = "") {
  const nodes = new Map();
  const element = () => ({ setAttribute() {}, value: "", checked: false, checkValidity: () => true, classList: { add() {}, remove() {} }, appendChild() {}, addEventListener() {} });
  const context = vm.createContext({
    localStorage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) },
    location: { hostname: "localhost", search }, URLSearchParams,
    document: { documentElement: {}, querySelectorAll: () => [], getElementById: id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); }, createElement: element },
    navigator: { onLine: false }, window: { RENDER_API_URL: data.get("testOrigin") || "http://localhost:3000", addEventListener() {} }, crypto, URL, AbortController, setTimeout, clearTimeout, setInterval() {}, alert() {},
  });
  context.history = context.window.history = { replaceState: (_, __, path) => { context.location.pathname = path; context.location.search = ""; } };
  vm.runInContext(script, context);
  return { context, data, run: source => vm.runInContext(source, context) };
}
test("Hinglish voice parser chooses credit/payment and avoids phone/item quantities", () => {
  const { run } = browser();
  for (const [text, type, amount] of [
    ["Ramesh 250 udhaar", "UDHAAR", 250], ["Sita 100 jama", "JAMA", 100],
    ["राम ने २५० रुपये जमा किए", "JAMA", 250], ["पांच सौ रुपये उधार", "UDHAAR", 500],
    ["do sau pachaas rupaye jama", "JAMA", 250], ["9876543210 2 kg atta 150 rupaye udhaar", "UDHAAR", 150],
    ["udhaar jama 100", null, 100], ["2 kg atta udhaar", "UDHAAR", null],
  ]) {
    const parsed = run(`parseVoiceEntry(${JSON.stringify(text)})`);
    assert.equal(parsed.type, type, text);
    assert.equal(parsed.amount, amount, text);
  }
  assert.equal(run('escapeHTML("<img src=x onerror=alert(1)>")'), "&lt;img src=x onerror=alert(1)&gt;");
});
test("queue survives failure, retries with auth, and only syncs current account/API", async () => {
  const { context, data, run } = browser();
  run(`SHOPKEEPER_PHONE = "9876543210";
    session = { token: "session-token", expiresAt: Date.now() + 100000, shopkeeper: { phone: SHOPKEEPER_PHONE } };
    customers = []; document.getElementById("custPhone").value = "9876500001";
    document.getElementById("entryAmount").value = "50";`);
  await run("saveEntry()");
  assert.equal(JSON.parse(data.get(run("queueKey()"))).length, 1);
  run('pendingQueue.push({ apiBase: "https://other.example.com", shopkeeperPhone: SHOPKEEPER_PHONE, entry: { clientEntryId: "other" } }); localStorage.setItem(queueKey(), JSON.stringify(pendingQueue)); navigator.onLine = true;');
  context.fetch = async () => { throw new Error("offline"); };
  await run("retryPendingQueue()");
  assert.equal(JSON.parse(data.get(run("queueKey()"))).length, 2);
  let writes = 0;
  context.fetch = async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer session-token");
    if (options.method === "POST") { writes++; return { ok: true, json: async () => ({entries: [JSON.parse(options.body)]}) }; }
    return { ok: true, json: async () => [] };
  };
  await run("retryPendingQueue()");
  assert.equal(writes, 1);
  assert.equal(JSON.parse(data.get(run("queueKey()"))).length, 1);
  await run("retryPendingQueue()");
  assert.equal(writes, 1);
});

test("reload restores account session and recovers queued entries from storage", () => {
  const data = new Map([
    ["testOrigin", "https://api.example.com"],
    ["shopkeeperSession", JSON.stringify({ token: "test-session", apiBase: "https://api.example.com", expiresAt: Date.now() + 100000,
      shopkeeper: { phone: "9876543210", email: "iamved99@gmail.com", shopName: "My Shop" } })],
    ["pendingQueue", JSON.stringify([{ apiBase: "https://api.example.com", shopkeeperPhone: "9876543210",
      entry: { clientEntryId: "reload-123456789012345", phone: "9876500001", type: "UDHAAR", amount: 75 } }])],
  ]);
  const { run } = browser(data, "?dev=1");
  assert.equal(run("SHOPKEEPER_PHONE"), "9876543210");
  assert.equal(run("customers.length"), 1);
  assert.equal(run("customers[0].balance"), 75);
  assert.equal(run("customers[0].entries.length"), 1);
  const key = run("queueKey()");
  run("logoutShop()");
  assert.equal(data.has("shopkeeperSession"), false);
  assert.equal(JSON.parse(data.get(key)).length, 1);
  assert.equal(run("customers.length"), 0);
});

test("switching shops clears active fields and separates offline ledgers", async () => {
  const { context, run } = browser();
  context.fetch = async (url, { body }) => {
    const { phone, email, shopName } = JSON.parse(body);
    return Response.json({ shopkeeper: { id: "shop-" + phone, phone, email, shopName }, token: phone, expiresAt: Date.now()+60000 });
  };
  async function enter(id) {
    await run(`document.getElementById("authPhone").value="900000000${id}";
      document.getElementById("authShopName").value="Shop ${id}";
      document.getElementById("authEmail").value="s${id}@example.org";
      document.getElementById("authPin").value="1234"; registerShop()`);
    assert.equal(run("document.title"), "Shop " + id);
  }
  await enter(1);
  await run('document.getElementById("custPhone").value="8888888888";document.getElementById("entryAmount").value="75";saveEntry()');
  run('openLedgerModal("8888888888"); logoutShop()');
  assert.equal(run("document.title"), "Kirana Khata");
  assert.equal(run('document.getElementById("custPhone").value'), "");
  await enter(2);
  assert.equal(run("customers.length + currentPending().length"), 0);
  await run('document.getElementById("custPhone").value="8888888888";document.getElementById("entryAmount").value="20";saveEntry()');
  assert.equal(run("customers[0].balance"), 20);
  run("logoutShop()");
  await enter(1);
  assert.equal(run("customers[0].balance"), 75);
  assert.equal(run("currentPending().length"), 1);
});

test("invite language persists before login and URL flags cannot expose developer controls", () => {
  const data = new Map([["API_BASE", "https://ignored.invalid"], ["USE_API", "false"]]);
  const {run} = browser(data, "?invite=shop");
  assert.doesNotMatch(html, /devPanel|syncBadge|localhost|admin\.html|ADMIN_EMAIL|MongoDB/);
  assert.equal(run("API_BASE"), "http://localhost:3000");
  run('openAuthModal("register"); el("authShopName").value="My Store";setLanguage("hi")');
  assert.equal(run('el("authShopName").value'), "My Store");
  assert.equal(run('el("authSubmit").textContent'), run('copy.register[1]'));
  assert.equal(browser(data).run("language"), "hi");
  run('setLanguage("en");showAuth("forgot")');
  assert.equal(run('el("authSubmit").textContent'), "Email reset link");
  assert.equal(browser(data,"?dev=1").run("API_BASE"), "http://localhost:3000");
});

test("login sends only normalized email and PIN, then restores shop language and contact", async () => {
  const { context, data, run } = browser();
  run('setLanguage("en");openAuthModal("register")');
  assert.equal(run('el("phoneField").hidden || el("languageField").hidden'), false);
  run('el("authPhone").value="9000000099";showAuth("login")');
  assert.ok(run('el("phoneField").hidden && el("authPhone").disabled && el("languageField").hidden'));
  assert.ok(run('!el("emailField").hidden && !el("pinField").hidden'));
  const shopkeeper = { id: "owner", phone: "9000000001", shopName: "Test", preferredLanguage: "hi" };
  let login;
  context.fetch = async (url, options) => {
    assert.ok(url.endsWith("/api/auth/login"));
    login = JSON.parse(options.body);
    return Response.json({ token: "test", expiresAt: Date.now()+60000, shopkeeper });
  };
  await run('el("authEmail").value=" SHOP@Example.ORG ";el("authPin").value="0123";submitAccount()');
  assert.deepEqual(Object.keys(login).sort(), ["email", "pin"]);
  assert.ok(login.email === "shop@example.org" && login.pin === "0123");
  assert.equal(run("SHOPKEEPER_PHONE"), shopkeeper.phone);
  assert.equal(run("language"), "hi");
  assert.equal(data.get("kiranaLanguage"), "hi");
  run("openAuthModal()");
  assert.equal(run('el("languageField").hidden'), false);
  assert.ok(run('el("shopPhone").textContent').includes(shopkeeper.phone));
  await run('chooseLanguage("hinglish")');
  assert.equal(run('localStorage.getItem(languageKey())'), "hinglish");
  context.navigator.onLine = true;
  context.fetch = async (url, options) => {
    assert.ok(url.endsWith("/api/shopkeeper/language"));
    assert.deepEqual(JSON.parse(options.body), { preferredLanguage: "hinglish" });
    assert.ok(options.headers.Authorization === "Bearer test");
    return Response.json({ ok: true });
  };
  await run("syncLanguage()");
  assert.equal(run("localStorage.getItem(languageKey())"), null);
  run('logoutShop();openAuthModal()');
  assert.equal(run('el("shopPhone").textContent'), "");
});

test("unregistered login renders one localized inline alert and registration link, without a toast", async () => {
  assert.doesNotMatch(html, /loginToast|showToast|toastTimer/i);
  assert.equal(html.match(/id="authMessage" role="alert"/g)?.length, 1);
  assert.equal(html.match(/onsubmit="[^"]*submitAccount\(\)/g)?.length, 1);
  assert.match(html, /id="authBanner"[^>]*>\s*<span id="authMessage"[^>]*><\/span>\s*<a id="registerNow" href="\/register-shop"[^>]*data-t="newShop"/);
  const expected = {
    en: "This email is not registered. Please register your shop first.",
    hi: "यह ईमेल रजिस्टर नहीं है। कृपया पहले नयी दुकान रजिस्टर करें।",
    hinglish: "Ye email registered nahi hai. Pehle nayi dukaan register karein.",
  };
  const { context, run } = browser();
  let text = "", announcements = 0, requests = 0;
  Object.defineProperty(run('el("authMessage")'), "textContent", {
    get: () => text,
    set: value => { text = value; if (value) announcements++; },
  });
  run('openAuthModal();el("authEmail").value="shop@example.org";el("authPin").value="1234"');
  for (const [language, message] of Object.entries(expected)) {
    run(`setLanguage("${language}")`);
    announcements = requests = 0;
    context.fetch = async () => {
      requests++;
      return Response.json({ errorCode: "USER_NOT_REGISTERED", message: "User is not registered" },
        { status: language === "hi" ? 404 : 401 });
    };
    await run("Promise.all([submitAccount(), submitAccount()])");
    run('authError({ code: "USER_NOT_REGISTERED", status: 401 }); showAuth("login")');
    assert.equal(requests, 1);
    assert.equal(announcements, 1);
    assert.equal(run('el("authSubmit").disabled'), false);
    assert.equal(run('el("authBanner").hidden || el("registerNow").hidden'), false);
    assert.equal(run('el("registerTab").hidden'), true);
    assert.equal(run('el("authMessage").textContent'), message);
  }
  run('setLanguage("en")');
  assert.equal(run('el("authMessage").textContent'), expected.en);
  context.fetch = async () => Response.json({ errorCode: "INVALID_PIN" }, { status: 401 });
  await run("submitAccount()");
  assert.equal(run('el("authMessage").textContent'), "Incorrect PIN. Please try again.");
  assert.equal(run('el("registerNow").hidden && !el("registerTab").hidden && !el("authSubmit").disabled'), true);
});

test("worker upgrades refresh only old plain login windows and preserve unrelated caches", async () => {
  const source = fs.readFileSync(require("node:path").join(__dirname, "../../frontend/sw.js"), "utf8");
  const scope = "https://shop.example.org/";
  const listeners = {}, refreshed = [];
  const windows = ["", "register-shop", "admin", "login-shop?resetToken=example", "login-shop"].map(path => ({
    frameType: "top-level", url: scope + path, navigate: async url => refreshed.push(url),
  }));
  const names = new Set(["another-app", "khushi-kirana-v28", "khushi-kirana-v30"]);
  const context = vm.createContext({
    URL, caches: { keys: async () => [...names], delete: async name => names.delete(name) },
    self: {
      registration: { scope }, clients: { claim: async () => {}, matchAll: async () => windows },
      addEventListener: (type, fn) => { listeners[type] = fn; },
    },
  });
  vm.runInContext(source, context);
  const current = vm.runInContext("CACHE_NAME", context);
  names.add(current);
  let ready;
  const event = { waitUntil: task => { ready = task; } };
  listeners.activate(event);
  await ready;
  assert.deepEqual([...names], ["another-app", current]);
  assert.deepEqual(refreshed, [scope + "login-shop"]);
  listeners.activate(event);
  await ready;
  assert.equal(refreshed.length, 1);
});

test("login errors are distinct and the same form can retry after re-enabling", async () => {
  const { context, run } = browser();
  run('setLanguage("en");openAuthModal();el("authEmail").value="shop@example.org";el("authPin").value="1234"');
  async function submit(fetch, expected) {
    context.fetch = fetch;
    const pending = run("submitAccount()");
    assert.equal(run('el("authSubmit").textContent'), "Please wait…");
    await pending;
    assert.equal(run('el("authSubmit").disabled'), false);
    assert.equal(run('el("authSubmit").textContent'), "Login");
    assert.match(run('el("authMessage").textContent'), expected);
  }
  await submit(async () => Response.json({ code: "SHOP_DISABLED" }, { status: 403 }), /disabled.*Support/);
  await submit(async () => Response.json({ error: "Invalid credentials" }, { status: 401 }), /Incorrect email/);
  await submit(async () => new Response("<html>", { status: 502 }), /service could not/);
  await submit(async () => { throw new TypeError("Failed to fetch"); }, /connection/);
  await submit(async () => { throw new DOMException("timeout", "AbortError"); }, /connection/);
  await submit(async () => Response.json({ token: "test", expiresAt: Date.now()+60000,
    shopkeeper: { id: "shop-1", phone: "9000000001", shopName: "Test" } }), /^$/);
  assert.equal(run("session.shopkeeper.id"), "shop-1");
});

test("pending entries follow the shop ID across a phone move and stay hidden on phone reuse", async () => {
  const {run} = browser();
  function activate(id, phone) {
    run(`SHOPKEEPER_PHONE = "${phone}";
      session = { token: "test", expiresAt: Date.now()+60000, shopkeeper: {id:"${id}",phone:SHOPKEEPER_PHONE} };
      resetShopView()`);
  }
  activate("old", "9999999999");
  await run('el("custPhone").value="8888888888";el("entryAmount").value="75";saveEntry()');
  activate("new", "9999999999");
  assert.equal(run("customers.length + currentPending().length"), 0);
  activate("old", "7777777777");
  assert.equal(run("currentPending().length"), 1);
  assert.equal(run("customers[0].balance"), 75);
});

test("email-only recovery and reset deep link clear the URL and return to login", async () => {
  const first = browser();
  first.context.fetch = async (url, options) => {
    assert.ok(url.endsWith("/api/auth/forgot-pin"));
    assert.deepEqual(JSON.parse(options.body), { email: "shop@example.org" });
    return Response.json({ ok: true });
  };
  await first.run('setLanguage("en");openAuthModal("forgot");el("authEmail").value="shop@example.org";submitAccount()');
  assert.equal(first.run('el("phoneField").hidden && !el("authSubmit").disabled && authIssue === "sent"'), true);
  const token = crypto.randomBytes(32).toString("hex");
  const { run, context, data } = browser(first.data, "?resetToken=" + token);
  assert.equal(run('authMode === "reset" && !el("confirmField").hidden && el("emailField").hidden'), true);
  assert.equal(context.location.search, "");
  assert.ok(!JSON.stringify([...data]).includes(token));
  await run('el("authPin").value="1234";el("confirmPin").value="1235";submitAccount()');
  assert.equal(run("authIssue"), "pinMismatch");
  context.fetch = async (url, options) => {
    assert.ok(url.endsWith("/api/auth/reset-pin"));
    const body = JSON.parse(options.body);
    assert.ok(body.token === token && body.newPin === "1234");
    return Response.json({ ok: true });
  };
  await run('el("confirmPin").value=el("authPin").value;submitAccount()');
  assert.equal(run('authMode === "login" && authIssue === "changed" && !resetToken && !el("authSubmit").disabled'), true);
  assert.equal(context.location.pathname, "/login-shop");
});
