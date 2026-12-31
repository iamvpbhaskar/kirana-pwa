const fs = require("node:fs");
const path = require("node:path");
const value = process.env.RENDER_API_URL?.trim();
if (!value) throw new Error("Set RENDER_API_URL to the public HTTPS origin of the Render service.");
const api = new URL(value);
if (api.protocol !== "https:" || api.origin + "/" !== api.href || api.username || api.password ||
    ["localhost", "127.0.0.1", "[::1]"].includes(api.hostname)) {
  throw new Error("RENDER_API_URL must be an HTTPS origin without credentials, path or query.");
}
const out = path.join(__dirname, "dist");
fs.mkdirSync(out, { recursive: true });
for (const asset of ["index.html", "admin.html", "admin.css", "admin.js", "languages.js", "app.css", "manifest.json", "sw.js", "icon-192.png", "icon-512.png"]) {
  fs.copyFileSync(path.join(__dirname, asset), path.join(out, asset));
}
fs.writeFileSync(path.join(out, "config.js"), "window.RENDER_API_URL = " + JSON.stringify(api.origin) + ";\n");
