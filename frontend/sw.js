const CACHE_NAME = "khushi-kirana-v29";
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

self.addEventListener("activate", (event) => {
  // Take over first so a navigation cannot reopen the old cache during cleanup.
  event.waitUntil(
    self.clients.claim().then(() => caches.keys()).then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith("khushi-kirana-") && k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
});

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
