// Simple offline cache so visited pages and assets keep working with no signal.
// Cross-origin (photos, map tiles, weather APIs) is left to the network.
//
// The cache name comes from the `?v=` on the registration URL, which
// ServiceWorkerRegister stamps with the build id. It used to be a constant that
// every release was supposed to bump by hand; three releases went out without
// it, and then a fourth, which is the point at which "remember to bump it" stops
// being a workable design. A returning visitor kept rendering the previously
// cached bundle — old behaviour, no error, nothing to see — until they hard
// refreshed. Deriving it from the build makes the bump automatic: a new
// deployment is a new URL, so it is a new service worker with an empty cache.
const VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const CACHE = `ss-${VERSION}`;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      // Drop caches from previous releases so they can't grow unbounded or
      // shadow the current bundle.
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  )
);

// Lookups whose URL says where the traveler was standing. The page keeps its
// own copy for offline use (the `seasons-nearby:` keys, cleared at sign-out);
// this cache kept a second one that outlived sign-out, so the next person at
// the computer could read off where the last one had been. Never stored here.
const NEVER_CACHE = ["/api/places"];

// Answers about the world right now. Cache-first is right for hashed assets
// (a new build is a new filename) and for destination data that changes with
// the seasons, but for these it meant "Weather right now" showed whatever was
// saved on the previous visit — hours or days old — while the fresh answer
// only went into the cache for next time. Network first; the saved copy is
// for when there is no network.
const NETWORK_FIRST = ["/api/weather", "/api/fx"];

function inPaths(pathname, paths) {
  return paths.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (inPaths(url.pathname, NEVER_CACHE)) return;

  // Documents go to the network first, falling back to cache only when the
  // request actually fails. Belt and braces alongside the versioned cache
  // above: even if a stale worker somehow survives, it can no longer serve a
  // stale page to someone who has signal. Hashed assets keep the fast path —
  // their filenames change when their contents do, so a hit is never stale.
  // Live data (NETWORK_FIRST) has no such guarantee, so it goes the slow way.
  const liveData = inPaths(url.pathname, NETWORK_FIRST);
  const networkFirst = req.mode === "navigate" || liveData;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(req);
      const network = fetch(req)
        .then((res) => {
          // A response that asks not to be stored isn't, offline or not.
          const noStore = /no-store/i.test(res?.headers.get("cache-control") || "");
          if (res && res.ok && !noStore) cache.put(req, res.clone());
          return res;
        })
        .catch(() => cached);
      if (networkFirst) {
        const res = await network;
        // An upstream hiccup (a 502, a rate limit) mustn't hide yesterday's
        // forecast when one is saved — that is what cache-first used to
        // guarantee for these. A page keeps the server's own error response.
        if (liveData && res && !res.ok && cached) return cached;
        return res || cached;
      }
      return cached || network;
    })()
  );
});
