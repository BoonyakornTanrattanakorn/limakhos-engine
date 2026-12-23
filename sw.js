/* Limakhos service worker: offline play against the computer.
 * The placeholders below are filled in by scripts/pwa.mjs at build time. */
const VERSION = "9bac69e46b";
const CACHE = `limakhos-${VERSION}`;
const PRECACHE = [
  "apple-touch-icon.png",
  "assets/main-DJGgF5SB.js",
  "assets/main-ZukZdSVq.css",
  "assets/pages-D2lEwlJ8.css",
  "assets/worker-TBAs7abl.js",
  "favicon-32x32.png",
  "favicon.svg",
  "icon-192.png",
  "icon-512.png",
  "index.html",
  "learn/index.html",
  "manifest.webmanifest",
  "openings/index.html",
  "puzzles/index.html",
  "puzzles/puzzles.json",
  "rules/index.html",
  "wasm/makhos_wasm.wasm"
];
const SCOPE = self.registration.scope; // ends with "/", honours VITE_BASE_PATH

const abs = (path) => new URL(path, SCOPE).href;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        // `reload` bypasses the HTTP cache: unhashed files (wasm, puzzles, html) must come from this deploy.
        cache.addAll(PRECACHE.map((path) => new Request(abs(path), { cache: "reload" }))),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith("limakhos-") && k !== CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

async function fromCache(request, url) {
  const cache = await caches.open(CACHE);
  return (
    (await cache.match(request, { ignoreSearch: true })) ||
    (url.pathname.endsWith("/") ? await cache.match(abs(url.pathname.slice(new URL(SCOPE).pathname.length) + "index.html")) : undefined) ||
    (await cache.match(abs("index.html")))
  );
}

async function navigate(request, url) {
  try {
    const fresh = await fetch(request);
    if (fresh.ok) {
      const cache = await caches.open(CACHE);
      cache.put(request, fresh.clone()).catch(() => {});
    }
    return fresh;
  } catch {
    const cached = await fromCache(request, url);
    if (cached) return cached;
    throw new Error("offline");
  }
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((res) => {
      if (res.ok) cache.put(request, res.clone()).catch(() => {});
      return res;
    })
    .catch(() => undefined);
  return cached || (await network) || Response.error();
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const res = await fetch(request);
  if (res.ok) cache.put(request, res.clone()).catch(() => {});
  return res;
}

/** Live traffic that must always hit the network: the game API, WebSockets and Google sign-in. */
function isNetworkOnly(request, url) {
  if (request.method !== "GET") return true;
  // Cross-origin requests (accounts.google.com, gstatic.com, a separate API host) are never ours to cache.
  if (url.origin !== self.location.origin || !url.href.startsWith(SCOPE)) return true;
  if (request.headers && request.headers.has("authorization")) return true;
  const rel = url.pathname.slice(new URL(SCOPE).pathname.length);
  return rel === "api" || rel.startsWith("api/") || rel === "ws" || rel.startsWith("ws/");
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  // Returning without `respondWith` leaves the request to the browser's normal network path.
  if (isNetworkOnly(request, url)) return;
  const rel = url.pathname.slice(new URL(SCOPE).pathname.length);

  if (request.mode === "navigate") {
    event.respondWith(navigate(request, url));
  } else if (rel.startsWith("assets/")) {
    // Content-hashed build output never changes.
    event.respondWith(cacheFirst(request));
  } else {
    event.respondWith(staleWhileRevalidate(request));
  }
});
