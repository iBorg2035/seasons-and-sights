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
      // Keep the last release's cache, for when there's no network (see the
      // fetch handler), and drop any older so they can't grow unbounded. The
      // page that brought this worker in was loaded under the previous one, so
      // that cache holds the only copy of it: deleting it too meant the first
      // page opened after every release didn't open offline.
      const older = (await caches.keys()).filter((k) => k !== CACHE);
      // Caches are listed oldest first.
      const previous = older.filter((k) => k.startsWith("ss-")).pop();
      await Promise.all(
        older.filter((k) => k !== previous).map((k) => caches.delete(k))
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

// A trip's own pages. Next marks them no-store, as it does every page it
// renders per request, but all they hold is the trip's id: the trip itself is
// read from this device. Refusing to save them (as below, for anything marked
// no-store) meant no trip ever opened offline. Not /trip/<token>, a shared
// link: that address is all it takes to open someone's trip. Sign-out removes
// what is saved here (see local-user-data.ts).
const TRIP_PAGE = /^\/trips\/[^/]+(\/(days|journal))?$/;

/**
 * Saves a trip page opened by a click. That only fetches the page's data, never
 * the page, so without this there would be nothing to show on a reload — or a
 * click, which falls back to loading the page — once the signal is gone. One
 * copy per release will do.
 */
async function saveTripPage(pathname) {
  const cache = await caches.open(CACHE);
  if (await cache.match(pathname)) return;
  const res = await fetch(pathname);
  if (res.ok) await cache.put(pathname, res);
}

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

  const tripPage = TRIP_PAGE.test(url.pathname);
  // Without its query: ?add=<place> would add the place again when reopened.
  const savedTripPage = tripPage && req.mode === "navigate" && !url.search;
  // Next's own headers: a page's data, and not just a link being warmed up.
  if (tripPage && req.headers.get("RSC") && !req.headers.get("Next-Router-Prefetch")) {
    event.waitUntil(saveTripPage(url.pathname).catch(() => {}));
  }

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const cached = await cache.match(req);
      const network = fetch(req)
        .then((res) => {
          // A response that asks not to be stored isn't, offline or not —
          // other than a trip's own page (see TRIP_PAGE).
          const noStore =
            !savedTripPage && /no-store/i.test(res?.headers.get("cache-control") || "");
          if (res && res.ok && !noStore) cache.put(req, res.clone());
          return res;
        })
        // No network: this release's copy, or else the last one's. Only here —
        // with a network, the last release must never shadow this one.
        .catch(() => cached || caches.match(req));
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
