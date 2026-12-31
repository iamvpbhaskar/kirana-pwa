const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const mongoose = require("mongoose");
process.env.SESSION_SECRET = require("node:crypto").randomBytes(32).toString("hex");
Object.assign(process.env, { SMTP_HOST: "smtp.example.org", SMTP_PORT: "465", SMTP_USER: "test",
  SMTP_PASS: require("node:crypto").randomBytes(16).toString("hex"), SMTP_FROM: "from@example.org" });
process.env.ADMIN_API_KEY = require("node:crypto").randomBytes(32).toString("hex");
process.env.ADMIN_EMAIL = process.env.SHOPKEEPER_DEFAULT_EMAIL = "iamved99@gmail.com";
const { app, Shopkeeper, Customer } = require("../server");

test("replica set: shop isolation, private support, atomic migration and recovery routing", {
  skip: spawnSync("mongod", ["--version"]).status !== 0 && "Requires local mongod",
  timeout: 100000,
}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kirana-test-"));
  const db = spawn("mongod", ["--replSet", "kiranaTest", "--dbpath", dir, "--bind_ip", "127.0.0.1", "--port", "0"], { windowsHide: true });
  const exited = new Promise(resolve => db.once("exit", resolve));
  t.after(async () => {
    await mongoose.disconnect();
    if (db.exitCode === null) db.kill();
    await exited;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const port = await new Promise((resolve, reject) => {
    db.once("exit", () => reject(new Error("Temporary MongoDB stopped")));
    db.stdout.on("data", chunk => {
      const match = chunk.toString().match(/Waiting for connections.*?"port":(\d+)/);
      if (match) resolve(Number(match[1]));
    });
  });
  const uri = "mongodb://127.0.0.1:" + port + "/kirana_khata";
  const setup = new mongoose.mongo.MongoClient(uri + "?directConnection=true");
  try {
    await setup.db("admin").command({ replSetInitiate: { _id: "kiranaTest", members: [{ _id: 0, host: "localhost:" + port }] } });
  } finally { await setup.close(); }
  await mongoose.connect(uri + "?replicaSet=kiranaTest", { family: 4 });
  await Promise.all([Shopkeeper.init(), Customer.init(), require("../admin").AdminLog.init()]);
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => server.close());
  const http = fetch;
  let mail;
  let failEmail = false;
  t.mock.method(require("../smtpMailer"), "sendMail", async message => {
    mail = message;
    if (failEmail) throw Error("sensitive provider detail");
  });
  async function waitForMail() {
    for (let i = 0; i < 100 && !mail; i++) await new Promise(resolve => setTimeout(resolve, 20));
    assert.ok(mail);
    const token = mail.text.split("?resetToken=")[1];
    assert.ok(/^[a-f0-9]{64}$/.test(token));
    assert.ok(mail.html.includes("https://kiranakhatabook.vercel.app/?resetToken=" + token));
    return token;
  }
  async function call(route, body, token, status = 200) {
    const res = await http("http://127.0.0.1:" + server.address().port + "/api/" + route, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status, status, result.error);
    return result;
  }
  const a = { phone: "9000000001", email: "a@example.org", shopName: "Shop A", pin: "0123", language: "hi" };
  const b = { phone: "9000000002", email: "b@example.org", shopName: "Shop B", pin: "4567", preferredLanguage: "en" };
  const entry = { phone: "9000000003", clientEntryId: "same-id-for-both-shops", type: "UDHAAR", amount: 80 };
  const first = await call("auth/register", a, null, 201);
  await call("customers/entry", { ...entry, name: "First", items: "private groceries" }, first.token);
  const second = await call("auth/register", b, null, 201);
  const spoof = "customers?shopkeeperPhone=" + a.phone;
  assert.deepEqual(await call(spoof, undefined, second.token), []);
  await call("customers/entry", { ...entry, shopkeeperPhone: a.phone, name: "Second", amount: 20 }, second.token);
  for (const [token, name, balance] of [[first.token, "First", 80], [second.token, "Second", 20]]) {
    const rows = await call(spoof, undefined, token);
    assert.deepEqual(rows.map(c => [c.name, c.balance, c.entries.length]), [[name, balance, 1]]);
  }
  await call("auth/register", { ...a, phone: "9000000004", email: "A@example.org" }, null, 409);
  await call("auth/register", { ...b, email: "new@example.org" }, null, 409);
  const signedIn = await call("auth/login", { email: "  B@EXAMPLE.ORG  ", pin: b.pin });
  assert.equal(signedIn.shopkeeper.phone, b.phone);
  assert.equal(signedIn.shopkeeper.preferredLanguage, "en");
  await call("shopkeeper/language", { preferredLanguage: "hi" }, null, 401);
  await call("shopkeeper/language", { preferredLanguage: "invalid" }, signedIn.token, 400);
  await call("shopkeeper/language", { preferredLanguage: "hinglish", phone: a.phone }, signedIn.token);
  assert.equal((await Shopkeeper.findOne({ phone: a.phone })).preferredLanguage, "hi");
  const unknown = await call("auth/login", { email: "missing@example.org", pin: b.pin }, null, 401);
  assert.equal(unknown.errorCode, "USER_NOT_REGISTERED");
  assert.equal(unknown.message, "User is not registered");
  const generic = { ok: true, message: "If an account matches, a reset link has been sent." };
  assert.deepEqual(await call("auth/forgot-pin", { email: "unknown@example.org" }), generic);
  assert.deepEqual(await call("auth/forgot-pin", { phone: b.phone, email: a.email }), generic);
  assert.deepEqual(await call("auth/forgot-pin", { email: b.email }), generic);
  const token = await waitForMail();
  assert.equal(mail.to, b.email);
  const pending = await Shopkeeper.findOne({ phone: b.phone });
  assert.ok(pending.resetTokenHash === require("node:crypto").createHash("sha256").update(token).digest("hex"));
  assert.equal(pending.resetTokenExpiresAt - pending.resetRequestedAt, 1200000);
  mail = null;
  assert.deepEqual(await call("auth/forgot-pin", { identifier: b.phone }), generic);
  const reset = { token, newPin: "3456" };
  await call("auth/reset-pin", { ...reset, newPin: "123" }, null, 400);
  await call("auth/reset-pin", reset);
  assert.equal(mail, null);
  await call("auth/reset-pin", reset, null, 400);
  await call("customers", undefined, second.token, 401);
  const afterReset = await call("auth/login", { email: b.email, pin: reset.newPin });
  assert.equal(afterReset.shopkeeper.preferredLanguage, "hinglish");
  const changed = await Shopkeeper.findOne({ phone: b.phone });
  assert.equal(changed.resetTokenExpiresAt, undefined);
  assert.ok(!changed.resetTokenHash);
  await Shopkeeper.updateOne({ phone: b.phone }, { $unset: { resetRequestedAt: 1 } });
  await call("auth/forgot-pin", { identifier: b.phone });
  const expired = await waitForMail();
  await Shopkeeper.updateOne({ phone: b.phone }, { resetTokenExpiresAt: new Date(Date.now() - 1) });
  await call("auth/reset-pin", { ...reset, token: expired }, null, 400);
  const admin = async (path, status = 200, body, headers = { "x-admin-key": process.env.ADMIN_API_KEY }) => {
    const response = await http("http://127.0.0.1:" + server.address().port + "/api/admin/" + path, {
      method: !body ? "GET" : path.endsWith("reset-pin") ? "POST" : "PATCH",
      headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const result = await response.json();
    assert.equal(response.status, status, result.error);
    assert.doesNotMatch(JSON.stringify(result), /First|Second|9000000003|private groceries|same-id-for|"(amount|balance|items|entries|pinHash|resetTokenHash|token|pin|authVersion)":/);
    return result;
  };
  const root = "shops/" + first.shopkeeper.id;
  for (const headers of [{}, { "x-admin-key": "wrong" }, { Authorization: "Bearer " + first.token }]) {
    await admin("overview", 401, undefined, headers);
    await admin(root + "/status", 401, { status: "disabled", reason: "Test" }, headers);
  }
  await admin("customers", 404);
  const reason = "Verified owner lost phone";
  const phone = "9000000005";
  await admin(root + "/account", 400, { phone });
  await admin(root + "/account", 409, { phone: b.phone, reason });
  await admin(root + "/account", 400, { phone, balance: 10, reason });
  await admin(root + "/account", 409, { email: b.email, phone, reason });
  assert.equal((await call("customers", undefined, first.token)).length, 1);
  await admin(root + "/account", 200, { phone, reason, preferredLanguage: "hi" });
  const oldPhone = await call("auth/login", { email: a.email, pin: a.pin, phone: b.phone });
  assert.equal(oldPhone.shopkeeper.phone, phone);
  assert.equal(oldPhone.shopkeeper.id, first.shopkeeper.id);
  await call("customers", undefined, first.token, 401);
  await call("customers/entry", entry, first.token, 401);
  const migrated = await call("auth/login", { email: a.email, pin: a.pin });
  assert.equal((await call("customers", undefined, migrated.token))[0].balance, 80);
  assert.equal(await Customer.countDocuments({ shopkeeperPhone: a.phone }), 0);
  const directory = await admin("shops?q=" + phone);
  assert.equal(directory.length, 1);
  assert.equal(directory[0].customerCount, 1);
  assert.equal(directory[0].entryCount, 1);
  assert.equal(directory[0].preferredLanguage, "hi");
  await admin(root + "/reset-pin", 200, { reason });
  assert.equal(mail.to, a.email);
  await call("customers", undefined, migrated.token, 401);
  await admin(root + "/status", 200, { status: "disabled", reason });
  assert.equal((await Shopkeeper.findById(first.shopkeeper.id)).status, "disabled");
  const denied = await call("auth/login", { ...a, phone }, null, 403);
  assert.equal(denied.code, "SHOP_DISABLED");
  assert.match(denied.error, /Contact Developer/);
  const overview = await admin("overview");
  assert.equal(overview.disabledShops, 1);
  assert.equal(overview.entryCount, 2);
  assert.equal(overview.customerCount, 2);
  assert.ok(overview.recentErrors.some(row => row.action === "sync.failure"));
  assert.ok(overview.recentAudits.some(row => row.shopId === first.shopkeeper.id &&
    row.actorEmail === process.env.ADMIN_EMAIL && row.reason === reason && row.changedFields.includes("phone")));
  await Shopkeeper.updateOne({ phone }, { $set: { failedLogins: 4, lockedUntil: new Date(Date.now() + 900000) } });
  await admin(root + "/status", 200, { status: "active", reason });
  assert.equal((await Shopkeeper.findById(first.shopkeeper.id)).status, "active");
  const enabled = await call("auth/login", { ...a, phone });
  assert.ok(enabled.token);
  await Shopkeeper.updateOne({ phone }, { $set: { failedLogins: 4 } });
  const incorrect = await call("auth/login", { email: a.email, pin: "9999" }, null, 401);
  assert.equal(incorrect.code, "INVALID_PIN");
  assert.equal(incorrect.errorCode, "INVALID_PIN");
  assert.equal(incorrect.message, "Invalid PIN");
  const locked = await call("auth/login", { email: a.email, pin: a.pin }, null, 429);
  assert.equal(locked.code, "LOGIN_LOCKED");
  await admin(root + "/status", 200, { status: "disabled", reason });
  await call("customers/entry", entry, enabled.token, 401);
  await admin(root + "/status", 200, { status: "active", reason });
  await call("customers", undefined, enabled.token, 401);
  await Shopkeeper.collection.updateOne({ phone }, { $unset: { email: 1 } });
  const legacy = await call("auth/login", { email: process.env.SHOPKEEPER_DEFAULT_EMAIL, phone, pin: a.pin }, null, 401);
  assert.equal(legacy.errorCode, "USER_NOT_REGISTERED");
  await admin(root + "/reset-pin", 200, { reason });
  assert.equal(mail.to, process.env.SHOPKEEPER_DEFAULT_EMAIL);
  mail = null;
  assert.deepEqual(await call("auth/forgot-pin", { phone, email: process.env.SHOPKEEPER_DEFAULT_EMAIL }), generic);
  failEmail = true;
  await admin(root + "/reset-pin", 503, { reason });
  assert.equal((await Shopkeeper.findById(first.shopkeeper.id)).resetTokenHash, undefined);
  // The monitor writes after the HTTP response. Wait before inspecting logs and shutting MongoDB down.
  const { AdminLog } = require("../admin");
  for (let i = 0; i < 100 && !await AdminLog.exists({ action: "email.delivery" }); i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const logs = await AdminLog.find().lean();
  assert.ok(logs.some(log => log.action === "email.delivery"));
  const loginFailures = logs.filter(log => log.action === "auth.failure" && log.httpStatus === 401);
  assert.ok(loginFailures.length >= 3);
  for (const log of loginFailures) {
    assert.ok(Object.keys(log).every(key => ["_id", "__v", "kind", "action", "httpStatus", "timestamp", "changedFields"].includes(key)));
    assert.deepEqual(log.changedFields, []);
  }
  const serialized = JSON.stringify(logs);
  for (const value of [token, expired, process.env.ADMIN_API_KEY, process.env.SESSION_SECRET,
    "sensitive provider detail", entry.phone, first.token, "private groceries"]) {
    assert.equal(serialized.includes(value), false);
  }
});
