import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as climate } from "@/app/api/climate/route";
import { GET as weather } from "@/app/api/weather/route";
import { getLiveWeatherForRegion } from "@/lib/assistant/tools-data";

/**
 * Regression: "Weather right now" was days old for the first person to open a
 * place in a while. Next keeps a fetched answer, and once it expires hands it
 * out one more time while it gets the next. Climate had the opposite problem:
 * averages that never change were worked out again on every visit.
 */
const NOW = Date.parse("2026-12-25T21:50:00Z");
const HOUR = 60 * 60 * 1000;
const LIMA = -5 * HOUR;

/** A forecast for Cusco measured this long ago, in its own time as sent. */
const forecast = (hoursAgo: number, temperature: number) => {
  const time = new Date(NOW - hoursAgo * HOUR + LIMA).toISOString().slice(0, 16);
  return {
    timezone: "America/Lima",
    utc_offset_seconds: LIMA / 1000,
    current: { time, temperature_2m: temperature, precipitation: 0, weather_code: 1 },
    daily: {
      time: [time.slice(0, 10)],
      temperature_2m_max: [18],
      temperature_2m_min: [7],
      precipitation_sum: [0],
      weather_code: [1],
    },
  };
};
const months = Array.from({ length: 12 }, (_, i) => `2019-${String(i + 1).padStart(2, "0")}-01`);
type Values = (number | null)[];
const archive = (time = months, temps: Values = time.map(() => 12), rain: Values = time.map(() => 3)) => ({
  daily: { time, temperature_2m_mean: temps, precipitation_sum: rain },
});

type Init = RequestInit & { next?: { revalidate?: number } };
type Answer = () => Promise<Response>;
const ok = (body: unknown): Answer => async () => new Response(JSON.stringify(body));
const busy: Answer = async () => new Response("busy", { status: 429 });
const down: Answer = () => Promise.reject(new TypeError("fetch failed"));

/** `saved` is what Next hands out, `live` what the service says right now. */
function upstream({ saved, live }: { saved: Answer; live?: Answer }) {
  const asked: ("saved" | "live")[] = [];
  const signals: unknown[] = [];
  vi.stubGlobal("fetch", (_url: URL, init: Init) => {
    const which = init.cache === "no-store" ? "live" : "saved";
    asked.push(which);
    signals.push(init.signal);
    return which === "live" ? (live ?? down)() : saved();
  });
  return { asked, signals };
}

type Route = (req: Request) => Promise<Response>;
const ask = (get: Route, query = "lat=-13.532&lng=-71.9675") =>
  get(new Request(`http://localhost/api?${query}`));
const temperature = async (res: Response) => (await res.json()).current.temperature;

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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("live weather", () => {
  it("is fetched again when the saved copy is old", async () => {
    upstream({ saved: ok(forecast(6 * 24, 14)), live: ok(forecast(0, 21)) });
    expect(await temperature(await ask(weather))).toBe(21);
  });

  it("isn't fetched again while the saved copy is recent", async () => {
    const { asked } = upstream({ saved: ok(forecast(0.75, 20)), live: ok(forecast(0, 21)) });
    expect(await temperature(await ask(weather))).toBe(20);
    expect(asked).toEqual(["saved"]);
  });

  it("falls back to the saved copy when the service fails, and says how old it is", async () => {
    upstream({ saved: ok(forecast(23, 19)), live: busy });
    const res = await ask(weather);
    // Kept longer, it would still be shown once the service is back. Not kept,
    // every visit would ask a service that's already struggling.
    expect(kept(res)).toEqual({ public: true, "s-maxage": 60 });
    expect(await res.json()).toMatchObject({
      current: { temperature: 19 },
      measuredAt: new Date(NOW - 23 * HOUR).toISOString(),
    });
  });

  it("isn't more than a day old, even then", async () => {
    upstream({ saved: ok(forecast(25, 18)), live: busy });
    expect((await ask(weather)).status).toBe(502);
  });

  it.each([
    ["sooner when there's a copy to show instead", 9, 2000],
    ["later when there isn't", 48, 8000],
  ])("gives up on a service that has stalled, %s", async (_, hoursAgo, wait) => {
    const limit = vi.spyOn(AbortSignal, "timeout");
    const { signals } = upstream({ saved: ok(forecast(hoursAgo, 14)), live: ok(forecast(0, 21)) });
    await ask(weather);
    expect(signals).toEqual(limit.mock.results.map((r) => r.value));
    expect(limit.mock.calls).toEqual([[8000], [wait]]);
  });

  it.each([
    ["half an hour when it's new", 0, 1800],
    ["until it's an hour old otherwise", 0.75, 900],
  ])("is kept by Vercel for %s, and not shown after", async (_, hoursAgo, seconds) => {
    upstream({ saved: ok(forecast(hoursAgo, 21)) });
    expect(kept(await ask(weather))).toEqual({ public: true, "s-maxage": seconds });
  });

  it("is the same for the assistant, which shares the saved copy", async () => {
    const recent = upstream({ saved: ok(forecast(0.5, 20)) });
    expect(await getLiveWeatherForRegion("peru-cusco")).toMatchObject({
      current: { temperature: 20 },
    });
    expect(recent.asked).toEqual(["saved"]);

    upstream({ saved: ok(forecast(6 * 24, 14)), live: ok(forecast(0, 21)) });
    expect(await getLiveWeatherForRegion("peru-cusco")).toMatchObject({
      current: { temperature: 21 },
    });
  });
});

describe("the assistant, with the weather service down", () => {
  it("is told how old the forecast is, without the days that are over", async () => {
    upstream({ saved: ok(forecast(23, 19)), live: busy });
    const answer = await getLiveWeatherForRegion("peru-cusco");
    expect(answer).toMatchObject({ current: { temperature: 19 }, daily: [] });
    expect(answer).toHaveProperty("note", expect.stringMatching(/from Dec 24, 5:50\sPM, local time there/));
  });

  it("isn't told anything's wrong with a recent one", async () => {
    upstream({ saved: ok(forecast(0.5, 20)) });
    expect(await getLiveWeatherForRegion("peru-cusco")).not.toHaveProperty("note");
  });
});

describe("climate averages", () => {
  it("are kept for a month, and shown while a new copy is fetched", async () => {
    upstream({ saved: ok(archive()) });
    const res = await ask(climate);
    expect(res.status).toBe(200);
    expect(kept(res)).toEqual({
      public: true,
      "s-maxage": 30 * 24 * 60 * 60,
      "stale-while-revalidate": 365 * 24 * 60 * 60,
    });
  });

  describe.each([
    ["is empty", archive([])],
    ["has no temperatures", archive(months, months.map(() => null))],
    ["has no rainfall for a month", archive(months, undefined, months.map((_, i) => (i === 6 ? null : 3)))],
    ["is missing a month", archive(months.slice(1))],
  ])("when the answer %s", (_, partial) => {
    it("aren't made up, or kept", async () => {
      upstream({ saved: ok(partial), live: ok(partial) });
      const res = await ask(climate);
      expect(res.status).toBe(502);
      expect(kept(res)).toBeNull();
    });

    it("are asked for again, since Next keeps that answer for a month", async () => {
      const { asked } = upstream({ saved: ok(partial), live: ok(archive()) });
      const res = await ask(climate);
      expect(res.status).toBe(200);
      expect(asked).toEqual(["saved", "live"]);
    });
  });

  it("leave out a year with no rainfall data, rather than count it as dry", async () => {
    const next = months.map((day) => day.replace("2019", "2020"));
    upstream({
      saved: ok(archive([...months, ...next], undefined, [...months.map(() => 8), ...next.map(() => null)])),
    });
    const { normals } = await (await ask(climate)).json();
    expect(normals.map((n: { avgPrecipMm: number }) => n.avgPrecipMm)).toEqual(months.map(() => 8));
  });
});

describe.each<[string, Route]>([
  ["weather", weather],
  ["climate", climate],
])("a %s error", (_, get) => {
  it.each([
    ["the service fails", busy, undefined, 502],
    ["the service can't be reached", down, undefined, 502],
    ["the place isn't valid", ok({}), "lat=91&lng=0", 400],
  ])("isn't kept when %s", async (_why, answer, query, status) => {
    upstream({ saved: answer, live: answer });
    const res = await ask(get, query);
    expect(res.status).toBe(status);
    expect(kept(res)).toBeNull();
  });
});
