const CACHE_NAME = "khushi-kirana-v32";
// Cache the canonical URL. Clean URLs redirect index.html, which cannot
// be replayed as a navigation response in Chromium.
const SHELL = "./";
const ASSETS = [
  SHELL,
  "./manifest.json", "./languages.js", "./config.js", "./app.css",
  "./icon-192.png", "./icon-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(ASSETS.map(url => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(activateShell());
});

async function activateShell() {
  await self.clients.claim();
  const old = (await caches.keys()).filter(key => key.startsWith("khushi-kirana-") && key !== CACHE_NAME);
  if (!old.length) return;
  await Promise.all(old.map(key => caches.delete(key)));

  // Claiming an existing login window changes its worker but leaves old inline JS running.
  // Only refresh the plain login route. Leave ledgers, reset links and other forms alone.
  const login = new URL("login-shop", self.registration.scope).href;
  for (const client of await self.clients.matchAll({ type: "window" })) {
    if (client.frameType === "top-level" && client.url === login) {
      // The navigation can only finish after activation, so don't await it here.
      client.navigate(login).catch(() => {});
    }
  }
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.includes("/api/")) return;
  // Only the shopkeeper shell can fall back to the offline index.
  const root = new URL("./", self.location.href);
  const shopPaths = ["", "index.html", "register-shop", "login-shop"];
  if (event.request.mode === "navigate" && !shopPaths.some(path => root.pathname + path === url.pathname)) return;
  const key = event.request.mode === "navigate" ? SHELL : event.request;
  event.respondWith(caches.open(CACHE_NAME).then(async cache => {
    if (url.pathname.endsWith("/config.js")) {
      try {
        const response = await fetch(event.request);
        if (response.ok) {
          await cache.put(key, response.clone());
          return response;
        }
      } catch { /* Use the last successful configuration offline. */ }
    }
    return (await cache.match(key)) || fetch(event.request);
  }));
});
