import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * What opens with no signal. Two ways it didn't:
 *
 * - A new release is a new worker, and it used to delete every other cache as
 *   it took over — including the one holding the page that had just brought it
 *   in, so the first page opened after a release was gone.
 * - No trip was ever saved. Next marks a trip's pages no-store, and the worker
 *   had started to refuse anything so marked.
 *
 * Runs the real sw.js, one worker per release, over one shared cache store.
 */

const sw = readFileSync(join(process.cwd(), "public/sw.js"), "utf8");
const ORIGIN = "https://app.test";

/** The browser takes a path wherever it takes a request. */
type Req = string | { url: string };

/** Enough of the browser's CacheStorage: named caches, listed oldest first. */
function cacheStorage() {
  const stores = new Map<string, Map<string, Response>>();
  const urlOf = (req: Req) => (typeof req === "string" ? ORIGIN + req : req.url);
  const read = (name: string, url: string) => stores.get(name)?.get(url)?.clone();
  return {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      return {
        match: async (req: Req) => read(name, urlOf(req)),
        put: async (req: Req, res: Response) => {
          stores.get(name)?.set(urlOf(req), res);
        },
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (req: Req) => {
      for (const name of stores.keys()) {
        const hit = read(name, urlOf(req));
        if (hit) return hit;
      }
      return undefined;
    },
  };
}

type Network = (url: string) => Response;
const offline: Network = () => {
  throw new TypeError("Failed to fetch");
};

/** Installs release `version`'s worker, as the browser does after a deploy. */
async function release(version: string, caches: ReturnType<typeof cacheStorage>) {
  const handlers: Record<string, (event: unknown) => void> = {};
  let network: Network = offline;
  const self = {
    location: { href: `${ORIGIN}/sw.js?v=${version}`, origin: ORIGIN },
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      handlers[type] = fn;
    },
    skipWaiting() {},
    clients: { claim: async () => {} },
  };
  new Function("self", "caches", "fetch", sw)(self, caches, async (req: Req) =>
    network(typeof req === "string" ? ORIGIN + req : req.url)
  );
  let activated: Promise<unknown> | undefined;
  handlers.activate({ waitUntil: (p: Promise<unknown>) => (activated = p) });
  await activated;

  return {
    async get(
      path: string,
      from: Network,
      mode = "cors",
      headers: Record<string, string> = {}
    ): Promise<string | undefined> {
      network = from;
      let responded: Promise<Response | undefined> | undefined;
      let background: Promise<unknown> | undefined;
      handlers.fetch({
        request: { method: "GET", url: ORIGIN + path, mode, headers: new Headers(headers) },
        respondWith: (p: Promise<Response | undefined>) => (responded = p),
        waitUntil: (p: Promise<unknown>) => (background = p),
      });
      const body = await (await responded)?.text();
      await background;
      await new Promise((r) => setTimeout(r, 0)); // let the cache write land
      return body;
    },
  };
}

const serving =
  (body: string): Network =>
  () =>
    new Response(body);

describe("offline after a release", () => {
  it("still opens the page that was loaded as the release arrived", async () => {
    const caches = cacheStorage();
    const old = await release("r1", caches);
    // The first load after a deploy: the new page, fetched by the old worker.
    await old.get("/trips/a", serving("trip page r2"), "navigate");
    await old.get("/_next/static/chunks/r2.js", serving("r2 code"));

    const current = await release("r2", caches);
    expect(await current.get("/trips/a", offline, "navigate")).toBe("trip page r2");
    expect(await current.get("/_next/static/chunks/r2.js", offline)).toBe("r2 code");
  });

  it("prefers this release's copy to the last one's", async () => {
    const caches = cacheStorage();
    const old = await release("r1", caches);
    await old.get("/trips/a", serving("old"), "navigate");
    const current = await release("r2", caches);
    await current.get("/trips/a", serving("new"), "navigate");
    expect(await current.get("/trips/a", offline, "navigate")).toBe("new");
  });

  it("keeps one release back, and no further", async () => {
    const caches = cacheStorage();
    await (await release("r1", caches)).get("/trips/a", serving("r1"), "navigate");
    await (await release("r2", caches)).get("/trips/b", serving("r2"), "navigate");
    await (await release("r3", caches)).get("/trips/c", serving("r3"), "navigate");
    expect(await caches.keys()).toEqual(["ss-r2", "ss-r3"]);
  });

  it("drops caches that aren't a release's", async () => {
    const caches = cacheStorage();
    await (await release("r1", caches)).get("/trips/a", serving("r1"), "navigate");
    await caches.open("something-else");
    await release("r2", caches);
    expect(await caches.keys()).toEqual(["ss-r1"]);
  });
});

describe("online after a release", () => {
  // Why the old cache was dropped in the first place: answers served saved-copy
  // first would otherwise keep showing what the last release stored.
  it("never shows the last release's copy", async () => {
    const caches = cacheStorage();
    const old = await release("r1", caches);
    await old.get("/api/region-detail?id=x", serving("old sights"));
    await old.get("/trips/a", serving("old page"), "navigate");
    const current = await release("r2", caches);
    expect(await current.get("/api/region-detail?id=x", serving("new sights"))).toBe("new sights");
    expect(await current.get("/trips/a", serving("new page"), "navigate")).toBe("new page");
  });
});

describe("a trip with no signal", () => {
  /** How Next answers for a trip's page, and for just its data. */
  const nextServer: Network = (url) => {
    const { pathname, searchParams } = new URL(url);
    return new Response(`${searchParams.has("_rsc") ? "data" : "page"} ${pathname}`, {
      headers: { "cache-control": "private, no-cache, no-store, max-age=0, must-revalidate" },
    });
  };
  const click = { RSC: "1" };

  it.each(["/trips/a", "/trips/a/days", "/trips/a/journal"])("opens %s, once loaded", async (path) => {
    const worker = await release("r1", cacheStorage());
    await worker.get(path, nextServer, "navigate");
    expect(await worker.get(path, offline, "navigate")).toBe(`page ${path}`);
  });

  // The usual way in: from the trips list. That fetches the page's data only.
  it.each(["/trips/a", "/trips/a/days", "/trips/a/journal"])("opens %s, once clicked", async (path) => {
    const worker = await release("r1", cacheStorage());
    expect(await worker.get(`${path}?_rsc=x1`, nextServer, "cors", click)).toBe(`data ${path}`);
    expect(await worker.get(path, offline, "navigate")).toBe(`page ${path}`);
  });

  it("shows each trip its own page", async () => {
    const worker = await release("r1", cacheStorage());
    await worker.get("/trips/a?_rsc=x1", nextServer, "cors", click);
    expect(await worker.get("/trips/b", offline, "navigate")).toBeUndefined();
    await worker.get("/trips/b?_rsc=x1", nextServer, "cors", click);
    expect(await worker.get("/trips/a", offline, "navigate")).toBe("page /trips/a");
    expect(await worker.get("/trips/b", offline, "navigate")).toBe("page /trips/b");
  });

  it("still opens after a release", async () => {
    const caches = cacheStorage();
    await (await release("r1", caches)).get("/trips/a", nextServer, "navigate");
    const current = await release("r2", caches);
    expect(await current.get("/trips/a", offline, "navigate")).toBe("page /trips/a");
  });

  it("fetches a clicked trip's page once a release, not on every click", async () => {
    const worker = await release("r1", cacheStorage());
    const pages: string[] = [];
    const counting: Network = (url) => {
      if (!url.includes("_rsc")) pages.push(url);
      return nextServer(url);
    };
    for (let i = 0; i < 3; i++) await worker.get("/trips/a?_rsc=x1", counting, "cors", click);
    expect(pages).toEqual([`${ORIGIN}/trips/a`]);
  });

  it("doesn't fetch the page of every trip whose link is only warmed up", async () => {
    const worker = await release("r1", cacheStorage());
    await worker.get("/trips/a?_rsc=x1", nextServer, "cors", { ...click, "Next-Router-Prefetch": "1" });
    expect(await worker.get("/trips/a", offline, "navigate")).toBeUndefined();
  });

  it("a click still works when saving the page fails", async () => {
    const worker = await release("r1", cacheStorage());
    const dataOnly: Network = (url) => (url.includes("_rsc") ? nextServer(url) : offline(url));
    expect(await worker.get("/trips/a?_rsc=x1", dataOnly, "cors", click)).toBe("data /trips/a");
  });

  // Reopened offline, it would add the place to the trip a second time.
  it("doesn't save the address that adds a place", async () => {
    const worker = await release("r1", cacheStorage());
    await worker.get("/trips/a?add=peru-cusco", nextServer, "navigate");
    expect(await worker.get("/trips/a?add=peru-cusco", offline, "navigate")).toBeUndefined();
  });

  // The address alone opens someone's trip, so it isn't left on the device.
  it("doesn't save a shared link", async () => {
    const worker = await release("r1", cacheStorage());
    await worker.get("/trip/secret-token", nextServer, "navigate");
    await worker.get("/trip/secret-token?_rsc=x1", nextServer, "cors", click);
    expect(await worker.get("/trip/secret-token", offline, "navigate")).toBeUndefined();
  });
});
