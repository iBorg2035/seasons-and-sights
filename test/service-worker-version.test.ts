import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The service worker cache used to be a hand-bumped constant. Four releases
 * shipped without the bump, and each time the symptom was the worst kind:
 * everything deployed correctly, no error anywhere, and returning visitors
 * simply kept seeing the old app. These assertions exist because a code review
 * cannot catch a step someone forgot to perform.
 */

const root = process.cwd();
const sw = readFileSync(join(root, "public/sw.js"), "utf8");
const register = readFileSync(
  join(root, "src/components/ServiceWorkerRegister.tsx"),
  "utf8"
);
const config = readFileSync(join(root, "next.config.ts"), "utf8");

describe("the service worker cache name", () => {
  it("is derived from the registration URL, never a hardcoded literal", () => {
    expect(sw).toMatch(/searchParams\.get\(\s*["']v["']\s*\)/);
    // A literal like `const CACHE = "ss-v3"` is exactly the failure mode.
    expect(sw).not.toMatch(/const CACHE\s*=\s*["'][^"'$]+["']/);
  });

  it("is stamped with the build id at registration", () => {
    expect(register).toMatch(/\/sw\.js\?v=\$\{/);
    expect(register).toMatch(/NEXT_PUBLIC_BUILD_ID/);
  });

  it("gets a build id that actually changes between deployments", () => {
    expect(config).toMatch(/NEXT_PUBLIC_BUILD_ID/);
    expect(config).toMatch(/VERCEL_GIT_COMMIT_SHA/);
  });
});

describe("serving a document", () => {
  it("prefers the network, so a live visitor cannot be served a stale page", () => {
    expect(sw).toMatch(/req\.mode\s*===\s*["']navigate["']/);
    // The network answer is awaited before the saved copy is considered (the
    // tests below run the worker to check what that serves).
    expect(sw).toMatch(/if \(networkFirst\) \{\s*const res = await network;[\s\S]*?return res \|\| cached;/);
  });

  it("still falls back to cache, which is the whole point of having one", () => {
    expect(sw).toMatch(/\.catch\(\(\) => cached \|\| savedByOtherRelease\(req\)\)/);
  });
});

/**
 * Runs the real sw.js against a stand-in for the worker's globals, so what is
 * asserted is what it does with a request, not how its source reads.
 */
function loadWorker(saved: Record<string, Response> = {}) {
  const handlers: Record<string, (event: unknown) => void> = {};
  const puts: string[] = [];
  const self = {
    location: { href: "https://app.test/sw.js?v=b1", origin: "https://app.test" },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      handlers[type] = fn;
    },
    skipWaiting() {},
  };
  const caches = {
    keys: async () => [],
    open: async () => ({
      match: async (req: { url: string }) => saved[req.url]?.clone(),
      put: async (req: { url: string }) => {
        puts.push(req.url);
      },
    }),
  };
  let response: Response | Error = new Response("{}", { status: 200 });
  const fetchStub = async () => {
    if (response instanceof Error) throw response;
    return response;
  };
  new Function("self", "caches", "fetch", sw)(self, caches, fetchStub);

  async function request(url: string, mode = "cors") {
    let responded: Promise<unknown> | undefined;
    handlers.fetch({
      request: { method: "GET", url, mode },
      respondWith: (p: Promise<unknown>) => {
        responded = p;
      },
    });
    const served = (await responded) as Response | undefined;
    await new Promise((r) => setTimeout(r, 0)); // let the cache write land
    return {
      handled: responded !== undefined,
      body: served ? await served.text() : undefined,
    };
  }
  return {
    request,
    puts,
    respondWith: (r: Response | Error) => {
      response = r;
    },
  };
}

describe("what the offline cache keeps", () => {
  // Regression: nearby lookups, whose URLs carry the traveler's coordinates,
  // were stored here and outlived sign-out.
  it("never stores a lookup made from where the traveler stood", async () => {
    const worker = loadWorker();
    const { handled } = await worker.request(
      "https://app.test/api/places?lat=13.756&lng=100.502&category=food&radius=800"
    );
    expect(handled).toBe(false);
    expect(worker.puts).toEqual([]);
  });

  it("still keeps destination data for offline use", async () => {
    const worker = loadWorker();
    await worker.request("https://app.test/api/climate?lat=-13.5&lng=-71.9");
    expect(worker.puts).toEqual(["https://app.test/api/climate?lat=-13.5&lng=-71.9"]);
  });

  it("doesn't store a response that says not to", async () => {
    const worker = loadWorker();
    worker.respondWith(
      new Response("{}", { status: 200, headers: { "cache-control": "private, no-store" } })
    );
    await worker.request("https://app.test/api/weather?lat=1&lng=2");
    expect(worker.puts).toEqual([]);
  });

  it("purges at sign-out the same paths it refuses to store", async () => {
    const { PRIVATE_CACHED_PATHS } = await import("@/lib/local-user-data");
    for (const path of PRIVATE_CACHED_PATHS) expect(sw).toContain(`"${path}"`);
  });
});

describe("which copy a visitor sees", () => {
  const WEATHER = "https://app.test/api/weather?lat=13.75&lng=100.5";
  const saved = () => ({
    [WEATHER]: new Response('{"temp":99}', { status: 200 }),
    "https://app.test/api/fx?base=USD": new Response('{"rate":"old"}', { status: 200 }),
    "https://app.test/api/climate?lat=-13.5&lng=-71.9": new Response('{"saved":true}'),
    "https://app.test/trips": new Response("old page"),
  });

  // Regression: "Weather right now" rendered the copy saved on the previous
  // visit — a planted 99°C showed while online — and the fresh reading only
  // replaced it in the cache, for next time.
  it("shows live weather from the network when there is one", async () => {
    const worker = loadWorker(saved());
    worker.respondWith(new Response('{"temp":31}', { status: 200 }));
    expect((await worker.request(WEATHER)).body).toBe('{"temp":31}');
  });

  it("treats exchange rates as live too", async () => {
    const worker = loadWorker(saved());
    worker.respondWith(new Response('{"rate":"new"}', { status: 200 }));
    expect((await worker.request("https://app.test/api/fx?base=USD")).body).toBe('{"rate":"new"}');
  });

  it("still shows the saved weather when offline", async () => {
    const worker = loadWorker(saved());
    worker.respondWith(new TypeError("Failed to fetch"));
    expect((await worker.request(WEATHER)).body).toBe('{"temp":99}');
  });

  // Review finding: network-first returned whatever arrived, so a 502 or a
  // rate limit from the weather service replaced a perfectly good saved copy.
  it("falls back to the saved weather when the live request errors", async () => {
    const worker = loadWorker(saved());
    worker.respondWith(new Response('{"error":"upstream"}', { status: 502 }));
    expect((await worker.request(WEATHER)).body).toBe('{"temp":99}');
  });

  it("passes the error on when nothing is saved to fall back to", async () => {
    const worker = loadWorker({});
    worker.respondWith(new Response('{"error":"rate limited"}', { status: 429 }));
    expect((await worker.request(WEATHER)).body).toBe('{"error":"rate limited"}');
  });

  it("keeps the instant saved copy for seasonal destination data", async () => {
    const worker = loadWorker(saved());
    worker.respondWith(new Response('{"saved":false}', { status: 200 }));
    const { body } = await worker.request("https://app.test/api/climate?lat=-13.5&lng=-71.9");
    expect(body).toBe('{"saved":true}');
  });

  it("still serves pages from the network first", async () => {
    const worker = loadWorker(saved());
    worker.respondWith(new Response("new page"));
    expect((await worker.request("https://app.test/trips", "navigate")).body).toBe("new page");
  });

  it("shows a page's own error rather than an old copy of it", async () => {
    const worker = loadWorker(saved());
    worker.respondWith(new Response("server error page", { status: 500 }));
    expect((await worker.request("https://app.test/trips", "navigate")).body).toBe("server error page");
  });
});
