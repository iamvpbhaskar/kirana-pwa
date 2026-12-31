const mongoose = require("mongoose");
const crypto = require("node:crypto");

const logSchema = new mongoose.Schema({
  kind: { type: String, enum: ["audit", "error"], required: true },
  action: String, actorEmail: String, shopId: mongoose.Schema.Types.ObjectId,
  reason: String, changedFields: [String], httpStatus: Number,
  timestamp: { type: Date, default: Date.now },
}, { collection: "adminLogs", bufferCommands: false });
logSchema.index({ kind: 1, timestamp: -1 });
const AdminLog = mongoose.model("AdminLog", logSchema);

const hash = value => crypto.createHash("sha256").update(value).digest();
const actorEmail = process.env.ADMIN_EMAIL || "iamved99@gmail.com";
const key = process.env.ADMIN_API_KEY;
const expected = key?.trim() && actorEmail === "iamved99@gmail.com" ? hash(key) : null;

function guard(req, res, next) {
  const supplied = hash(req.get("x-admin-key") || "");
  if (!expected || !crypto.timingSafeEqual(expected, supplied) || req.get("Authorization")) {
    return res.status(401).json({ error: "Admin key required." });
  }
  next();
}

// Never copy raw URLs, queries, headers, payloads, exceptions or provider responses.
function monitor(req, res, next) {
  const area = /^\/api\/(auth|customers|admin)(?:\/|$)/i.exec(req.path)?.[1]?.toLowerCase();
  if (area) res.once("finish", () => {
    if (res.statusCode < 400 || mongoose.connection.readyState !== 1) return;
    const action = res.locals.failure || ({
      auth: "auth.failure", customers: "sync.failure", admin: "admin.failure",
    })[area];
    AdminLog.create({ kind: "error", action, shopId: req.shop?._id || res.locals.shopId,
      httpStatus: res.statusCode }).catch(() => console.error("Operational logging unavailable"));
  });
  next();
}

const audit = (action, shopId, reason, changedFields = []) =>
  ({ kind: "audit", actorEmail, action, shopId, reason, changedFields });
const counts = {
  customerCount: { $sum: 1 },
  entryCount: { $sum: { $size: { $ifNull: ["$entries", []] } } },
};
const languages = ["hinglish", "en", "hi"];
function problem(status, message) {
  return Object.assign(new Error(message), { supportStatus: status });
}

function mount(app, { Shopkeeper, Customer, route, phoneOK, emailOK, resetFields, deliverReset, configured }) {
  app.get("/api/admin/overview", route(async (req, res) => {
    await AdminLog.create(audit("overview.view", null, "Dashboard overview"));
    const recent = kind => AdminLog.find({ kind }, "timestamp action actorEmail shopId reason changedFields httpStatus -_id")
      .sort({ timestamp: -1 }).limit(50).lean();
    const [totalShops, disabledShops, totals, recentErrors, recentAudits, errorCount] = await Promise.all([
      Shopkeeper.countDocuments(), Shopkeeper.countDocuments({ status: "disabled" }),
      Customer.aggregate([{ $group: { _id: null, ...counts } }]),
      recent("error"), recent("audit"), AdminLog.countDocuments({ kind: "error",
        timestamp: { $gte: new Date(Date.now() - 86400000) } }),
    ]);
    res.json({ adminEmail: actorEmail, totalShops, disabledShops, activeShops: totalShops - disabledShops,
      customerCount: totals[0]?.customerCount || 0, entryCount: totals[0]?.entryCount || 0,
      errorCount, recentErrors, recentAudits });
  }));

  app.get("/api/admin/shops", route(async (req, res) => {
    const { q = "" } = req.query;
    if (typeof q !== "string" || q.length > 120) return res.status(400).json({ error: "Invalid search." });
    const pattern = new RegExp(q.trim().replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&"), "i");
    const filter = q ? { $or: [{ shopName: pattern }, { phone: pattern }, { email: pattern }] } : {};
    await AdminLog.create(audit("shops.view", null, q ? "Shop search" : "Shop directory"));
    const shops = await Shopkeeper.aggregate([
      { $match: filter },
      { $project: { shopName: 1, phone: 1, email: 1, createdAt: 1,
        lastActiveAt: { $ifNull: ["$lastActiveAt", null] }, status: { $ifNull: ["$status", "active"] },
        preferredLanguage: { $ifNull: ["$preferredLanguage", "hinglish"] } } },
      { $sort: { createdAt: -1 } },
      { $lookup: { from: "customers", localField: "phone", foreignField: "shopkeeperPhone",
        pipeline: [{ $group: { _id: null, ...counts } }], as: "stats" } },
      { $set: {
        customerCount: { $ifNull: [{ $first: "$stats.customerCount" }, 0] },
        entryCount: { $ifNull: [{ $first: "$stats.entryCount" }, 0] },
      } },
      { $unset: "stats" },
    ]);
    res.json(shops);
  }));

  function intervention(action) {
    return route(async (req, res) => {
      const id = req.params.id;
      if (!/^[a-f\d]{24}$/i.test(id)) return res.status(400).json({ error: "Invalid shop ID." });
      res.locals.shopId = id;
      const body = req.body || {};
      const reason = typeof body.reason === "string" ? body.reason.trim() : "";
      if (reason.length < 3 || reason.length > 160 || reason.includes(key) ||
          /[\r\n]|\d{4,}|[a-z0-9_-]{28,}|@|\b(?:password|secret|token|pin)\s*[:=]/i.test(reason)) {
        return res.status(400).json({ error: "Give a short reason without personal details, codes or secrets." });
      }
      const fields = action === "account" ? ["shopName", "phone", "email", "preferredLanguage"]
        : action === "status" ? ["status"] : [];
      if (Object.keys(body).some(k => k !== "reason" && !fields.includes(k))) {
        return res.status(400).json({ error: "Unsupported field." });
      }
      if (action === "reset-pin" && !configured()) {
        res.locals.failure = "email.unconfigured";
        return res.status(503).json({ error: "Email reset is not configured." });
      }
      const token = action === "reset-pin" ? crypto.randomBytes(32).toString("hex") : null;
      let updated;
      try {
        updated = await mongoose.connection.transaction(async session => {
          const shop = await Shopkeeper.findById(id).session(session);
          if (!shop) throw problem(404, "Shop not found.");
          const changes = {};
          for (const field of fields) {
            if (!(field in body)) continue;
            if (typeof body[field] !== "string") throw problem(400, "Invalid account details.");
            let value = body[field].trim();
            if (field === "email") value = value.toLowerCase();
            if (!value || (field === "phone" && !phoneOK(value)) || (field === "email" && !emailOK(value))
              || (field === "shopName" && value.length > 100)
              || (field === "preferredLanguage" && !languages.includes(value))
              || (field === "status" && !["active", "disabled"].includes(value))) throw problem(400, "Invalid account details.");
            if (shop[field] !== value) changes[field] = value;
          }
          const changed = Object.keys(changes);
          if (!changed.length && !token) throw problem(400, "No changes to save.");
          if (changes.phone) {
            if (await Shopkeeper.exists({ phone: changes.phone }).session(session) ||
                await Customer.countDocuments({ shopkeeperPhone: changes.phone }).session(session)) {
              throw problem(409, "Phone unavailable.");
            }
            await Customer.updateMany({ shopkeeperPhone: shop.phone }, { $set: { shopkeeperPhone: changes.phone } },
              { session, timestamps: false });
          }
          // Session and outstanding recovery code revocation share the migration commit.
          const update = { $set: changes, $inc: { authVersion: 1 } };
          if (token) {
            Object.assign(changes, resetFields(token));
            changed.push("resetRequestedAt");
          } else update.$unset = { resetTokenHash: 1, resetExpiresAt: 1 };
          if (changes.status === "active") {
            update.$set.failedLogins = 0;
            update.$unset.lockedUntil = 1;
          }
          const result = await Shopkeeper.findByIdAndUpdate(id, update, { session, new: true, runValidators: true });
          await AdminLog.create([audit("shop." + action, id, reason, changed)], { session });
          return result;
        });
      } catch (err) {
        if (err.supportStatus) return res.status(err.supportStatus).json({ error: err.message });
        throw err;
      }
      if (token && !await deliverReset(updated, token, updated.preferredLanguage, res)) return;
      res.json({ ok: true });
    });
  }
  app.patch("/api/admin/shops/:id/account", intervention("account"));
  app.patch("/api/admin/shops/:id/status", intervention("status"));
  app.post("/api/admin/shops/:id/reset-pin", intervention("reset-pin"));
}
module.exports = { guard, monitor, mount, AdminLog };
