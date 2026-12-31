const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
process.env.SESSION_SECRET = crypto.randomBytes(32).toString("hex");
process.env.FRONTEND_ORIGIN = "http://localhost:8080, https://shop.example.org/";
const { app, Shopkeeper, Customer, sessionFor } = require("../server");

test("HTTP validation, account isolation, retry safety, reset and sanitized failures", async t => {
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => { server.close(); t.mock.restoreAll(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const origin of ["http://localhost:8080", "https://shop.example.org", "https://other.example.org"]) {
    const preflight = await fetch(base + "/api/auth/login", { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST" } });
    assert.equal(preflight.headers.get("access-control-allow-origin"), origin.includes("other") ? null : origin);
  }
  const shop = { _id: "0123456789abcdef01234567", phone: "9876543210", email: "iamved99@gmail.com", authVersion: 0 };
  t.mock.method(Shopkeeper, "findById", async () => shop);
  t.mock.method(Shopkeeper, "exists", async () => true);
  t.mock.method(Shopkeeper, "updateOne", async () => ({ matchedCount: 1 }));
  t.mock.method(require("mongoose").connection, "transaction", async fn => fn(null));
  const token = sessionFor(shop).token;
  async function request(path, body, auth = token) {
    const response = await fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: {
      "Content-Type": "application/json", ...(auth ? { Authorization: `Bearer ${auth}` } : {}),
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  }
  assert.equal((await request("/api/customers", undefined, null)).status, 401);
  t.mock.method(Customer, "find", filter => {
    assert.equal(filter.shopkeeperPhone, shop.phone);
    return { sort: () => ({ lean: async () => [] }) };
  });
  assert.equal((await request("/api/customers?shopkeeperPhone=1111111111")).status, 200);
  const entry = { phone: "9876500001", type: "UDHAAR", amount: 50, date: "2026-12-31", clientEntryId: "entry-123456789012345", items: "Rice", source: "MANUAL" };
  for (const body of [{ ...entry, phone: "123" }, { ...entry, amount: -1 }, { ...entry, amount: 0 }, { ...entry, amount: "5" }, { ...entry, amount: 1.123 }, { ...entry, type: "OTHER" }, { ...entry, date: "2026-02-30" }]) {
    assert.equal((await request("/api/customers/entry", body)).status, 400);
  }
  let row = { phone: entry.phone, balance: 0, entries: [] };
  t.mock.method(Customer, "updateOne", async () => ({}));
  t.mock.method(Customer, "findOneAndUpdate", async (filter, update) => {
    assert.equal(filter.shopkeeperPhone, shop.phone);
    if (row.entries.some(e => e.clientEntryId === filter["entries.clientEntryId"].$ne)) return null;
    row.balance += update.$inc.balance;
    row.entries.push(update.$push.entries);
    return row;
  });
  t.mock.method(Customer, "findOne", async () => row);
  assert.equal((await request("/api/customers/entry", entry)).data.balance, 50);
  assert.equal((await request("/api/customers/entry", entry)).data.balance, 50);
  assert.equal(row.entries.length, 1);
  assert.equal((await request("/api/customers/entry", { ...entry, amount: 60 })).status, 409);
  assert.equal((await request("/api/customers/entry", { ...entry, clientEntryId: "jama-123456789012345", type: "JAMA", amount: 20 })).data.balance, 30);
  assert.equal((await request("/api/auth/register", { shopName: "First Shop", phone: shop.phone, email: "invalid", pin: "1234" })).status, 400);
  t.mock.method(Shopkeeper, "create", async fields => {
    assert.notEqual(fields.pinHash, "1234");
    assert.ok(await require("bcryptjs").compare("1234", fields.pinHash));
    Object.assign(shop, fields);
    return shop;
  });
  const registration = { shopName: "First Shop", phone: shop.phone, email: shop.email, pin: "1234", language: "hi" };
  for (const missing of ["phone", "email", "shopName", "pin", "language"]) {
    assert.equal((await request("/api/auth/register", { ...registration, [missing]: undefined })).status, 400);
  }
  assert.equal((await request("/api/auth/register", { ...registration, language: "unsupported" })).status, 400);
  const registered = await request("/api/auth/register", registration);
  assert.equal(registered.status, 201);
  assert.ok(registered.data.token);
  assert.equal(registered.data.shopkeeper.pinHash, undefined);
  assert.equal(registered.data.shopkeeper.preferredLanguage, "hi");
  t.mock.method(Shopkeeper, "findOne", async filter => {
    assert.deepEqual(filter, { email: shop.email });
    return shop;
  });

  assert.equal((await request("/api/auth/login", { email: "  " + shop.email.toUpperCase() + " ", pin: "1234" })).status, 200);
  assert.equal((await request("/api/auth/login", { email: shop.email, pin: "123" })).status, 400);
  t.mock.method(Shopkeeper, "create", async () => { throw Object.assign(new Error("private database details"), { code: 11000 }); });
  const duplicate = await request("/api/auth/register", registration);
  assert.equal(duplicate.status, 409);
  assert.ok(!JSON.stringify(duplicate).includes("private"));
  assert.equal((await request("/api/auth/login", { phone: shop.phone, pin: "1234" })).status, 400);
  delete process.env.RESET_WEBHOOK_URL;
  delete process.env.SMTP_HOST;
  assert.equal((await request("/api/auth/forgot-pin", { phone: shop.phone, email: shop.email })).status, 200);
  const resetToken = crypto.randomBytes(32).toString("hex");
  let resetAvailable = true;
  t.mock.method(Shopkeeper, "findOneAndUpdate", async (filter, update) => {
    assert.equal(filter.resetTokenHash, crypto.createHash("sha256").update(resetToken).digest("hex"));
    assert.ok(filter.resetTokenExpiresAt.$gt instanceof Date);
    if (!resetAvailable) return null;
    resetAvailable = false;
    assert.ok(await require("bcryptjs").compare("5678", update.$set.pinHash));
    assert.equal(update.$unset.resetTokenHash, 1);
    shop.authVersion += update.$inc.authVersion;
    return shop;
  });
  const resetBody = { token: resetToken, newPin: "5678" };
  assert.equal((await request("/api/auth/reset-pin", resetBody)).status, 200);
  assert.equal((await request("/api/auth/reset-pin", resetBody)).status, 400);
  assert.equal((await request("/api/customers")).status, 401);
  t.mock.method(Customer, "find", () => { throw new Error("secret MongoDB URI"); });
  const failure = await request("/api/customers", undefined, sessionFor(shop).token);
  assert.equal(failure.status, 500);
  assert.ok(!JSON.stringify(failure).includes("MongoDB"));
});
