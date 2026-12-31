require("dotenv").config({ path: require("path").join(__dirname, ".env") });
const express = require("express");
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");
const cors = require("cors");
const crypto = require("crypto");

const fallbackEmail = process.env.SHOPKEEPER_DEFAULT_EMAIL?.trim().toLowerCase();
const SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET || Buffer.byteLength(SESSION_SECRET) < 32) {
  throw new Error("Set SESSION_SECRET to a random secret of at least 32 bytes in .env");
}
const admin = require("./admin");
const adminSession = require("./adminSession");
const smtp = require("./smtpMailer");
const app = express();
app.disable("x-powered-by");
const allowedOrigins = (process.env.FRONTEND_ORIGIN || "").split(",")
  .map(origin => origin.trim().replace(/\/$/, "")).filter(Boolean);
if (process.env.RENDER === "true") app.set("trust proxy", 1);
allowedOrigins.push("https://kiranakhatabook.vercel.app");
app.use(cors({
  origin: allowedOrigins,
  credentials: true,
  allowedHeaders: ["Content-Type", "Authorization", "x-admin-key"],
}));
app.use((req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
app.use(admin.monitor);
app.use(express.json({ limit: "16kb" }));
const route = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
adminSession.mount(app, route, allowedOrigins);
app.use((req, res, next) => {
  if (req.method === "POST" && (!req.body || typeof req.body !== "object" || Array.isArray(req.body))) {
    return res.status(400).json({ error: "A JSON object is required." });
  }
  next();
});
const phoneOK = value => typeof value === "string" && /^\d{10}$/.test(value);
const emailOK = value => typeof value === "string" && value.length <= 254 && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(value.trim());
const normalizeEmail = email => email.trim().toLowerCase();
const shopLanguages = ["hinglish", "hi", "en"];
const pinOK = value => typeof value === "string" && /^\d{4}$/.test(value);
const bad = (res, message) => res.status(400).json({ error: message });
const digest = value => crypto.createHash("sha256").update(value).digest("hex");

const shopkeeperSchema = new mongoose.Schema({
  shopName: { type: String, required: true, trim: true, maxlength: 100 },
  phone: { type: String, required: true, unique: true, match: /^\d{10}$/ },
  email: { type: String, required: true, lowercase: true, trim: true, validate: emailOK },
  pinHash: { type: String, required: true },
  status: { type: String, enum: ["active", "disabled"], default: "active" },
  preferredLanguage: { type: String, enum: shopLanguages, default: "hinglish" },
  lastActiveAt: Date,
  authVersion: { type: Number, default: 0 },
  failedLogins: { type: Number, default: 0 },
  lockedUntil: Date,
  resetTokenHash: String,
  resetExpiresAt: Date, // Legacy field cleared on rotation.
  resetTokenExpiresAt: Date,
  resetRequestedAt: Date,
}, { timestamps: true });
// Only admin-assisted recovery can use the fallback for legacy shops without an email.
shopkeeperSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: "string", $gt: "" } } });
const entrySchema = new mongoose.Schema({
  clientEntryId: String,
  date: { type: String, required: true },
  type: { type: String, enum: ["UDHAAR", "JAMA"], required: true },
  amount: { type: Number, required: true, min: 0.01 },
  items: { type: String, default: "" },
  source: { type: String, enum: ["MANUAL", "VOICE"], default: "MANUAL" },
}, { timestamps: true });
const customerSchema = new mongoose.Schema({
  shopkeeperPhone: { type: String, required: true, index: true },
  name: { type: String, required: true, trim: true },
  phone: { type: String, required: true, match: /^\d{10}$/ },
  balance: { type: Number, default: 0 },
  entries: [entrySchema],
}, { timestamps: true });
customerSchema.index({ shopkeeperPhone: 1, phone: 1 }, { unique: true });
const Shopkeeper = mongoose.model("Shopkeeper", shopkeeperSchema);
const Customer = mongoose.model("Customer", customerSchema);

function sessionFor(shop) {
  const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const payload = Buffer.from(JSON.stringify({ sub: String(shop._id), phone: shop.phone, version: shop.authVersion || 0, exp: expiresAt })).toString("base64url");
  const signature = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest("base64url");
  return { ok: true, token: `${payload}.${signature}`, expiresAt,
    shopkeeper: { id: String(shop._id), preferredLanguage: shop.preferredLanguage, shopName: shop.shopName, phone: shop.phone, email: shop.email } };
}
const authenticate = route(async (req, res, next) => {
  const authorization = req.get("Authorization") || "";
  let claims;
  try {
    if (!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization) || authorization.length > 2048) throw new Error();
    const [payload, signature] = authorization.slice(7).split(".");
    const expected = crypto.createHmac("sha256", SESSION_SECRET).update(payload).digest();
    const actual = Buffer.from(signature, "base64url");
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) throw new Error();
    claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (!phoneOK(claims.phone) || !Number.isFinite(claims.exp) || claims.exp <= Date.now() || !mongoose.isValidObjectId(claims.sub)) throw new Error();
  } catch { return res.status(401).json({ error: "Session expired or invalid. Please log in." }); }
  const shop = await Shopkeeper.findById(claims.sub);
  if (!shop || shop.status === "disabled" || shop.phone !== claims.phone || (shop.authVersion || 0) !== claims.version) {
    return res.status(401).json({ error: "Session expired or invalid. Please log in." });
  }
  if (!shop.lastActiveAt || Date.now() - shop.lastActiveAt.getTime() > 60000) {
    await Shopkeeper.updateOne({ _id: shop._id }, { $set: { lastActiveAt: new Date() } });
  }
  req.shop = shop;
  next();
});

// Bounded, process-local throttling; account lockouts below also survive restarts.
const attempts = new Map();
app.use("/api/auth", (req, res, next) => {
  const now = Date.now();
  for (const [key, value] of attempts) if (value.until <= now) attempts.delete(key);
  const recovery = /^\/forgot-pin\/?$/i.test(req.path);
  const key = (recovery ? "reset:" : "auth:") + req.ip;
  const value = attempts.get(key) || { count: 0, until: now + 15 * 60 * 1000 };
  if ((!attempts.has(key) && attempts.size >= 10000) || ++value.count > (recovery ? 6 : 20)) {
    if (recovery) return genericReset(res);
    res.set("Retry-After", "900");
    return res.status(429).json({ error: "Too many attempts. Try again in 15 minutes." });
  }
  attempts.set(key, value);
  next();
});
app.get("/api/health", (req, res) => res.json({ ok: true, service: "Kirana Khata API" }));
app.post("/api/auth/register", route(async (req, res) => {
  const { phone, email, pin, shopName } = req.body;
  const preferredLanguage = req.body.preferredLanguage ?? req.body.language;
  if (!phoneOK(phone) || !emailOK(email) || !pinOK(pin)) return bad(res, "Use a 10-digit phone, a valid email and a 4-digit PIN.");
  if (typeof shopName !== "string" || !shopName.trim() || shopName.length > 100) return bad(res, "Invalid shop name.");
  if (!shopLanguages.includes(preferredLanguage)) return bad(res, "Select a preferred language.");
  const shop = await Shopkeeper.create({ phone, preferredLanguage, lastActiveAt: new Date(),
    email: normalizeEmail(email), shopName: shopName.trim(), pinHash: await bcrypt.hash(pin, 12) });
  res.status(201).json(sessionFor(shop));
}));
function loginDenied(res, shop) {
  if (shop?.status === "disabled") {
    return res.status(403).json({ code: "SHOP_DISABLED", error: "This shop account is disabled. Contact Developer." });
  }
  if (shop?.lockedUntil > new Date()) {
    return res.status(429).json({ code: "LOGIN_LOCKED", error: "Too many failed attempts. Try again later." });
  }
  const errorCode = shop ? "INVALID_PIN" : "USER_NOT_REGISTERED";
  const message = shop ? "Invalid PIN" : "User is not registered";
  // Keep code/error for clients still using the previous cached shell.
  return res.status(401).json({ errorCode, message, code: errorCode, error: message });
}
app.post("/api/auth/login", route(async (req, res) => {
  const { email, pin } = req.body;
  if (!emailOK(email) || !pinOK(pin)) return bad(res, "Use a valid email and a 4-digit PIN.");
  const shop = await Shopkeeper.findOne({ email: normalizeEmail(email) });
  if (!shop || shop.status === "disabled" || shop.lockedUntil > new Date()) return loginDenied(res, shop);
  // A support action can change the account while bcrypt is running.
  const current = { ...ownerFilter(shop), $or: [{ lockedUntil: null }, { lockedUntil: { $lte: new Date() } }] };
  if (!await bcrypt.compare(pin, shop.pinHash)) {
    // Count and lock in one write, including when requests arrive concurrently.
    const failures = { $add: [{ $ifNull: ["$failedLogins", 0] }, 1] };
    const lock = { $gte: [failures, 5] };
    const failed = await Shopkeeper.findOneAndUpdate(current, [{ $set: {
      failedLogins: { $cond: [lock, 0, failures] },
      lockedUntil: { $cond: [lock, { $add: ["$$NOW", 15 * 60 * 1000] }, "$$REMOVE"] },
    } }], { new: false });
    return loginDenied(res, failed || await Shopkeeper.findById(shop._id));
  }
  const result = await Shopkeeper.updateOne(current, { $set: { failedLogins: 0, lastActiveAt: new Date() }, $unset: { lockedUntil: 1 } });
  if (!result.matchedCount) return loginDenied(res, await Shopkeeper.findById(shop._id));
  res.json(sessionFor(shop));
}));
app.post("/api/shopkeeper/language", authenticate, route(async (req, res) => {
  const { preferredLanguage } = req.body;
  if (!shopLanguages.includes(preferredLanguage)) return bad(res, "Select a preferred language.");
  const result = await Shopkeeper.updateOne(ownerFilter(req.shop), { $set: { preferredLanguage } });
  if (!result.matchedCount) return res.status(401).json({ error: "Sign in again." });
  res.json({ ok: true, preferredLanguage });
}));
function configured() {
  if (!smtp.requested()) return Boolean(process.env.RESET_WEBHOOK_URL && process.env.RESET_WEBHOOK_SECRET);
  try { smtp.config(); return true; } catch { return false; }
}
function resetFields(token) {
  return { resetTokenHash: digest(token), resetRequestedAt: new Date(), resetTokenExpiresAt: new Date(Date.now() + 1200000) };
}
async function deliverReset(shop, token, language) {
  const to = shop.email || fallbackEmail;
  try {
    if (!emailOK(to)) throw new Error();
    if (smtp.requested()) {
      const link = "https://kiranakhatabook.vercel.app/?resetToken=" + token;
      const note = language === "hi" ? "20 मिनट में नया पिन सेट करें। अगर आपने अनुरोध नहीं किया है तो यह ईमेल अनदेखा करें।"
        : language === "hinglish" ? "20 minute mein naya PIN set karein. Agar aapne request nahi ki toh email ignore karein."
        : "Set a new PIN within 20 minutes. Ignore this email if you did not request a reset.";
      await smtp.sendMail({ to, subject: "Kirana Khata - Reset PIN", text: note + "\n\n" + link,
        html: '<p>' + note + '</p><p><a href="' + link + '">Reset PIN / नया पिन सेट करें</a></p>' });
    } else {
      const response = await fetch(process.env.RESET_WEBHOOK_URL, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ secret: process.env.RESET_WEBHOOK_SECRET, to, phone: shop.phone,
          language: ["en", "hi"].includes(language) ? language : "hinglish",
          resetToken: token, expiresAt: shop.resetTokenExpiresAt }),
      });
      if (!response.ok || (await response.json()).ok !== true) throw new Error();
    }
    return true;
  } catch {
    await Shopkeeper.updateOne({ _id: shop._id, resetTokenHash: digest(token) },
      { $unset: { resetTokenHash: 1, resetTokenExpiresAt: 1 } });
    return false;
  }
}
admin.mount(app, { Shopkeeper, Customer, route, phoneOK, emailOK, resetFields, deliverReset, configured });
function genericReset(res) {
  return res.json({ ok: true, message: "If an account matches, a reset link has been sent." });
}
async function requestReset(body) {
  const value = body.email ?? body.identifier;
  if (typeof value !== "string") return;
  const identifier = value.trim().toLowerCase();
  const filter = {};
  if (emailOK(identifier)) filter.email = identifier;
  else if (phoneOK(identifier)) filter.phone = identifier;
  else return;
  // Legacy clients submit both fields. Never ignore a mismatched phone.
  if (body.phone !== undefined) {
    if (!phoneOK(body.phone) || !filter.email) return;
    filter.phone = body.phone;
  }
  if (!configured()) throw Error();
  const token = crypto.randomBytes(32).toString("hex");
  const shop = await Shopkeeper.findOneAndUpdate({
    ...filter, email: filter.email || { $type: "string", $ne: "" },
    $or: [{ resetRequestedAt: null }, { resetRequestedAt: { $lte: new Date(Date.now() - 60000) } }],
  }, { $set: resetFields(token), $unset: { resetExpiresAt: 1 } }, { new: true });
  if (shop && !await deliverReset(shop, token, shop.preferredLanguage)) throw Error();
}
app.post("/api/auth/forgot-pin", (req, res) => {
  // Keep account lookup and mail latency out of the public response.
  genericReset(res);
  requestReset(req.body).catch(() => {
    if (mongoose.connection.readyState === 1) admin.AdminLog.create({
      kind: "error", action: configured() ? "email.delivery" : "email.unconfigured", httpStatus: 503,
    }).catch(() => {});
  });
});
app.post("/api/auth/reset-pin", route(async (req, res) => {
  const { token, newPin } = req.body;
  if (!pinOK(newPin) || typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return bad(res, "Invalid reset link or PIN.");
  const pinHash = await bcrypt.hash(newPin, 12);
  const shop = await Shopkeeper.findOneAndUpdate({ resetTokenHash: digest(token), resetTokenExpiresAt: { $gt: new Date() } }, {
    $set: { pinHash, failedLogins: 0 },
    $inc: { authVersion: 1 }, $unset: { resetTokenHash: 1, resetTokenExpiresAt: 1, resetExpiresAt: 1, lockedUntil: 1 },
  });
  if (!shop) return bad(res, "Reset link is invalid or expired.");
  res.json({ ok: true, message: "PIN reset. Please log in with the new PIN." });
}));

app.use("/api/customers", authenticate);
app.get("/api/customers", route(async (req, res) => {
  const { q = "", date = "" } = req.query;
  if (typeof q !== "string" || q.length > 100 || typeof date !== "string" || (date && !validDate(date))) return bad(res, "Invalid search or date.");
  const filter = { shopkeeperPhone: req.shop.phone };
  if (q) {
    const literal = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.$or = [{ name: { $regex: literal, $options: "i" } }, { phone: { $regex: literal, $options: "i" } }];
  }
  const rows = await Customer.find(filter).sort({ updatedAt: -1 }).lean();
  if (!await Shopkeeper.exists(ownerFilter(req.shop))) return res.status(401).json({ error: "Sign in again." });
  res.json(date ? rows.map(c => ({ ...c, entries: c.entries.filter(en => en.date === date) })) : rows);
}));
function ownerFilter(shop) {
  const version = shop.authVersion || 0;
  return { _id: shop._id, phone: shop.phone, status: { $ne: "disabled" },
    authVersion: version || { $in: [0, null] } };
}
function validDate(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}
app.post("/api/customers/entry", route(async (req, res) => {
  const { phone, name = "", type, amount, items = "", source = "MANUAL", date = new Date().toISOString().slice(0, 10), clientEntryId } = req.body;
  if (!phoneOK(phone)) return bad(res, "Customer phone must contain exactly 10 digits.");
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > 1e9 || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.00001) return bad(res, "Amount must be positive, at most 1 billion and have at most two decimal places.");
  if (!["UDHAAR", "JAMA"].includes(type) || !["MANUAL", "VOICE"].includes(source) || !validDate(date)) return bad(res, "Invalid entry type, source or date.");
  if (typeof name !== "string" || name.length > 100 || typeof items !== "string" || items.length > 1000) return bad(res, "Invalid customer name or items.");
  if (typeof clientEntryId !== "string" || !/^[a-zA-Z0-9_-]{16,80}$/.test(clientEntryId)) return bad(res, "A unique clientEntryId is required for safe retries.");
  const filter = { shopkeeperPhone: req.shop.phone, phone };
  const entry = { clientEntryId, date, type, amount, items, source };
  // A write on the owner record serializes ledger changes with phone migration and revocation.
  const result = await mongoose.connection.transaction(async session => {
    const owner = await Shopkeeper.updateOne(ownerFilter(req.shop), { $currentDate: { lastActiveAt: true } }, { session });
    if (!owner.matchedCount) return { status: 401, body: { error: "Sign in again." } };
    await Customer.updateOne(filter, { $setOnInsert: { ...filter, name: name.trim() || `Grahak ${phone.slice(-4)}`, balance: 0, entries: [] } },
      { session, upsert: true, runValidators: true });
    const customer = await Customer.findOneAndUpdate({ ...filter, "entries.clientEntryId": { $ne: clientEntryId } }, {
      $inc: { balance: type === "UDHAAR" ? amount : -amount }, $push: { entries: entry },
    }, { session, new: true, runValidators: true });
    if (customer) return { status: 200, body: customer };
    const existing = await Customer.findOne(filter, null, { session });
    const saved = existing?.entries.find(en => en.clientEntryId === clientEntryId);
    if (!saved || Object.keys(entry).some(key => saved[key] !== entry[key])) {
      return { status: 409, body: { error: "Entry ID already used with different data." } };
    }
    return { status: 200, body: existing };
  });
  res.status(result.status).json(result.body);
}));
app.use((req, res) => res.status(404).json({ error: "Route not found." }));
app.use((error, req, res, next) => {
  if (error.code === 11000) return res.status(409).json({ error: "Account already exists. Please log in or reset the PIN." });
  if (error.type === "entity.too.large") return res.status(413).json({ error: "Request too large." });
  if (error.type === "entity.parse.failed" || error.name === "ValidationError" || error.name === "CastError") return bad(res, "Invalid request data.");
  res.status(500).json({ error: "Request could not be completed. Please try again later." });
});
async function start() {
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  await Promise.all([Shopkeeper.init(), Customer.init(), admin.AdminLog.init(), adminSession.AdminSession.init()]);
  return app.listen(process.env.PORT || 3000, () => console.log("Kirana API ready"));
}
if (require.main === module) start().catch(() => { console.error("API startup failed. Check database and environment configuration."); process.exitCode = 1; });
module.exports = { app, Shopkeeper, Customer, sessionFor, start };
