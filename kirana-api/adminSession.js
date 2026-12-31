"use strict";
const crypto = require("node:crypto");
const mongoose = require("mongoose");

const lifetime = 900000;
const cookie = "kirana_admin";
const options = { path: "/api/admin", httpOnly: true, secure: true, sameSite: "none" };
const hash = value => crypto.createHash("sha256").update(value).digest();
const key = process.env.ADMIN_API_KEY;
const expected = key?.trim() && (!process.env.ADMIN_EMAIL || process.env.ADMIN_EMAIL === "iamved99@gmail.com")
  ? hash(key) : null;
const secret = process.env.ADMIN_SESSION_SECRET || process.env.SESSION_SECRET;
if (Buffer.byteLength(secret) < 32) throw Error("Admin session secret must be at least 32 bytes.");
const signingKey = crypto.createHmac("sha256", secret).update("kirana/admin/v1").update(expected || "").digest();
const sign = payload => crypto.createHmac("sha256", signingKey).update(payload).digest("base64url");
const validKey = value => expected && typeof value === "string" && crypto.timingSafeEqual(expected, hash(value));

// Store only a digest so logout revokes both cookie and bearer across API instances.
const AdminSession = mongoose.model("AdminSession", new mongoose.Schema({
  _id: String, expiresAt: { type: Date, expires: 0 },
}, { collection: "adminSessions" }));

function tokenFrom(req) {
  const header = req.get("Authorization");
  if (header) return header.startsWith("Bearer ") ? header.slice(7) : "";
  return /(?:^|;\s*)kirana_admin=([^;]+)/.exec(req.get("Cookie") || "")?.[1] || "";
}

async function session(req) {
  const token = tokenFrom(req);
  if (!expected || token.length > 1024 || !/^[\w-]+\.[\w-]{43}$/.test(token)) return null;
  const [payload, mac] = token.split(".");
  if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(sign(payload)))) return null;
  const { role, exp } = JSON.parse(Buffer.from(payload, "base64url").toString());
  if (role !== "admin" || !Number.isSafeInteger(exp) || exp <= Date.now()) return null;
  const _id = hash(token).toString("hex");
  if (await AdminSession.exists({ _id, expiresAt: { $gt: new Date() } })) return exp;
  return null;
}

const denied = res => res.status(401).json({ error: "Admin sign-in required." });

function mount(app, route, origins) {
  // CORS alone cannot prevent cross-site writes with SameSite=None cookies.
  app.use("/api/admin", (req, res, next) => {
    if (req.get("Origin") && !origins.includes(req.get("Origin"))) return res.sendStatus(403);
    next();
  });
  app.post("/api/admin/auth/session", route(async (req, res) => {
    if (!validKey(req.get("x-admin-key") ?? req.body?.apiKey)) return denied(res);
    const expiresAt = Date.now() + lifetime;
    const payload = Buffer.from(JSON.stringify({
      role: "admin", exp: expiresAt, id: crypto.randomBytes(24).toString("hex"),
    })).toString("base64url");
    const sessionToken = payload + "." + sign(payload);
    await AdminSession.create({ _id: hash(sessionToken).toString("hex"), expiresAt: new Date(expiresAt) });
    res.cookie(cookie, sessionToken, { ...options, maxAge: lifetime }).json({ expiresAt, sessionToken });
  }));
  app.get("/api/admin/auth/me", route(async (req, res) => {
    const expiresAt = await session(req);
    if (!expiresAt) return denied(res);
    res.json({ authenticated: true, expiresAt });
  }));
  app.post("/api/admin/auth/logout", route(async (req, res) => {
    res.clearCookie(cookie, options);
    const token = tokenFrom(req);
    if (token) await AdminSession.deleteOne({ _id: hash(token).toString("hex") });
    res.json({ ok: true });
  }));
  app.use("/api/admin", route(async (req, res, next) => {
    if (req.get("x-admin-key") !== undefined) {
      if (!req.get("Authorization") && validKey(req.get("x-admin-key"))) return next();
    } else if (await session(req)) return next();
    denied(res);
  }));
}

module.exports = { mount, AdminSession };
