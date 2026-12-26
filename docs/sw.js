/* TradeMatrix Service Worker — Network-First with Safe Offline Fallback */
const CACHE_NAME = "tradematrix-v20261227a";
const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./favicon.svg",
  "./icon-192.png",
  "./icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("tradematrix-") && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Same-origin only; never intercept external APIs or analytics
  if (url.origin !== self.location.origin) return;
  // Never cache sw.js, admin, or auth paths
  if (
    url.pathname.endsWith("/sw.js") ||
    url.pathname === "/sw.js" ||
    url.pathname.includes("/admin") ||
    url.pathname.includes("/auth")
  ) return;

  // Network-first for HTML, JS, CSS, and data/*.json so updates never get stuck
  event.respondWith(
    fetch(req, { cache: "no-cache" })
      .then((resp) => {
        const cc = (resp && resp.headers && resp.headers.get("Cache-Control") || "").toLowerCase();
        const cacheable = resp && resp.ok && resp.type === "basic" && !cc.includes("no-store") && !cc.includes("private");
        if (cacheable) {
          const copy = resp.clone();
          event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(req, copy).catch(() => {})));
        }
        return resp;
      })
      .catch(() =>
        caches.match(req, { ignoreSearch: !url.pathname.includes("/data/") }).then((cached) => {
          if (cached) return cached;
          if (req.mode === "navigate") {
            return caches.match("./index.html");
          }
          return new Response("Offline — no cached copy available.", {
            status: 503,
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        })
      )
  );
});
