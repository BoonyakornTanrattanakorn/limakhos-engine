/* Limakhos service worker: offline play against the computer.
 * The placeholders below are filled in by scripts/pwa.mjs at build time. */
const VERSION = "__VERSION__";
const CACHE = `limakhos-${VERSION}`;
const PRECACHE = __PRECACHE__;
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

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !url.href.startsWith(SCOPE)) return;
  const rel = url.pathname.slice(new URL(SCOPE).pathname.length);
  if (rel.startsWith("api/") || rel.startsWith("ws")) return;

  if (request.mode === "navigate") {
    event.respondWith(navigate(request, url));
  } else if (rel.startsWith("assets/")) {
    // Content-hashed build output never changes.
    event.respondWith(cacheFirst(request));
  } else {
    event.respondWith(staleWhileRevalidate(request));
  }
});
