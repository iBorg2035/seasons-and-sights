import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as climate } from "@/app/api/climate/route";
import { GET as weather } from "@/app/api/weather/route";

/**
 * Regression: "Weather right now" was days old for the first person to open a
 * place in a while. Next keeps a fetched answer, and once it expires hands it
 * out one more time while it gets the next. Climate had the opposite problem:
 * averages that never change were worked out again on every visit.
 */
const forecast = {
  timezone: "America/Lima",
  current: { temperature_2m: 15, precipitation: 0, weather_code: 1 },
  daily: {
    time: ["2026-12-25"],
    temperature_2m_max: [18],
    temperature_2m_min: [7],
    precipitation_sum: [0],
    weather_code: [1],
  },
};
const archive = {
  daily: { time: ["2019-01-01"], temperature_2m_mean: [12], precipitation_sum: [3] },
};

function upstream(answer: () => Promise<Response>) {
  const spy = vi.fn((_url: URL, _init?: RequestInit & { next?: unknown }) => answer());
  vi.stubGlobal("fetch", spy);
  return spy;
}
const ok = (body: unknown) => async () => new Response(JSON.stringify(body));
type Route = (req: Request) => Promise<Response>;
const ask = (get: Route, query = "lat=-13.532&lng=-71.9675") =>
  get(new Request(`http://localhost/api?${query}`));

/** What the header asks for, e.g. { public: true, "s-maxage": 1800 }. */
function kept(res: Response) {
  const header = res.headers.get("cache-control");
  if (!header) return null;
  return Object.fromEntries(
    header.split(",").map((part) => {
      const [name, seconds] = part.trim().split("=");
      return [name, seconds ? Number(seconds) : true];
    })
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("live weather", () => {
  it("is never an expired copy", async () => {
    const spy = upstream(ok(forecast));
    const res = await ask(weather);
    expect(res.status).toBe(200);
    // Not one kept by Next...
    expect(spy.mock.calls[0][1]).toEqual({ cache: "no-store" });
    // ...nor one kept by Vercel, which would do the same if asked to.
    expect(kept(res)).toEqual({ public: true, "s-maxage": 1800 });
  });
});

describe("climate averages", () => {
  it("are kept for a month, and shown while a new copy is fetched", async () => {
    upstream(ok(archive));
    const res = await ask(climate);
    expect(res.status).toBe(200);
    expect(kept(res)).toEqual({
      public: true,
      "s-maxage": 30 * 24 * 60 * 60,
      "stale-while-revalidate": 365 * 24 * 60 * 60,
    });
  });
});

describe.each<[string, Route]>([
  ["weather", weather],
  ["climate", climate],
])("a %s error", (_, get) => {
  it.each([
    ["the service fails", async () => new Response("busy", { status: 429 }), undefined, 502],
    ["the service can't be reached", () => Promise.reject(new TypeError("fetch failed")), undefined, 502],
    ["the place isn't valid", ok({}), "lat=91&lng=0", 400],
  ])("isn't kept when %s", async (_why, answer, query, status) => {
    upstream(answer as () => Promise<Response>);
    const res = await ask(get, query);
    expect(res.status).toBe(status);
    expect(kept(res)).toBeNull();
  });
});
