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
    expect(sw).toMatch(/if \(documentFirst\) return \(await network\) \|\| cached/);
  });

  it("still falls back to cache, which is the whole point of having one", () => {
    expect(sw).toMatch(/\.catch\(\(\) => cached\)/);
  });
});

/**
 * Runs the real sw.js against a stand-in for the worker's globals, so what is
 * asserted is what it does with a request, not how its source reads.
 */
function loadWorker() {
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
    open: async () => ({
      match: async () => undefined,
      put: async (req: { url: string }) => {
        puts.push(req.url);
      },
    }),
  };
  let response = new Response("{}", { status: 200 });
  const fetchStub = async () => response;
  new Function("self", "caches", "fetch", sw)(self, caches, fetchStub);

  async function request(url: string) {
    let responded: Promise<unknown> | undefined;
    handlers.fetch({
      request: { method: "GET", url, mode: "cors" },
      respondWith: (p: Promise<unknown>) => {
        responded = p;
      },
    });
    await responded;
    await new Promise((r) => setTimeout(r, 0)); // let the cache write land
    return { handled: responded !== undefined };
  }
  return {
    request,
    puts,
    respondWith: (r: Response) => {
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
