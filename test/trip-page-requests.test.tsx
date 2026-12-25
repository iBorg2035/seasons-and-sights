// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { SavedTripLite } from "@/lib/saved-trips";

/**
 * Regression: every stop on a trip page asked for the same exchange rates, and
 * for a Tripadvisor rating even where ratings aren't set up, as in production.
 * An eight-stop trip made 14 requests that told it nothing new.
 */

const STOPS = [
  "thailand-chiangmai",
  "thailand-krabi",
  "vietnam-hoian",
  "indonesia-bali",
  "vietnam-hanoi",
  "cambodia-siemreap",
  "thailand-bangkok",
  "vietnam-dalat",
];
const trip = (stops = STOPS): SavedTripLite => ({
  id: "t",
  name: "t",
  start: 11,
  stops: stops.map((id) => [id, 1]),
});

const detail = {
  sights: [],
  events: [],
  toolkit: { phrases: [], emergency: "110", tipping: "None", water: "Tap OK" },
  advisory: { level: "low", text: "Safe." },
};
const rates = { rates: { THB: 32, VND: 26_000, IDR: 16_000, KHR: 4_000 } };

type Answer = (signal?: AbortSignal | null) => Promise<Response>;
const json = (body: unknown, status = 200) => async () =>
  new Response(JSON.stringify(body), { status });

let asked: string[];
const count = (path: string) => asked.filter((u) => u.startsWith(path)).length;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

/** Shows a trip's stops, as on a fresh page load: nothing asked for yet. */
async function open(answers: Record<string, Answer>, stops = STOPS) {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      asked.push(url);
      const answer = answers[url.split("?")[0]];
      return answer ? answer(init?.signal) : Promise.reject(new Error("not answered in this test"));
    })
  );
  vi.resetModules();
  const { StopsSection } = await import("@/components/StopsSection");
  render(<StopsSection today={new Date(2026, 10, 1)} trip={trip(stops)} onEdit={() => {}} />);
  await settle();
}
/** What each stop's converter makes of $20. */
const converted = () =>
  screen
    .getAllByLabelText("Amount in USD")
    .map((input) => input.parentElement!.textContent!.replace(/^.*≈/, ""));

const later = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
/** A connection that has died: no answer, until the page gives up on it. */
const stalled = (signal?: AbortSignal | null) =>
  new Promise<Response>((_, reject) =>
    signal?.addEventListener("abort", () => reject(signal.reason))
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  asked = [];
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("exchange rates", () => {
  it("are asked for once, and reach every stop", async () => {
    await open({ "/api/region-detail": json(detail), "/api/fx": json(rates) });
    expect(count("/api/fx")).toBe(1);
    expect(converted()).toEqual([
      "640 THB",
      "640 THB",
      "520,000 VND",
      "320,000 IDR",
      "520,000 VND",
      "80,000 KHR",
      "640 THB",
      "520,000 VND",
    ]);
  });

  it.each([
    ["the request fails", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["the server has none", json({ rates: null }, 502)],
    ["the answer has none", json({ rates: null })],
  ])("are asked for again by the next stop opened when %s", async (_, failure) => {
    const answers: Record<string, Answer> = {
      "/api/region-detail": json(detail),
      "/api/fx": failure as Answer,
    };
    await open(answers, ["thailand-krabi"]);
    await later(1_000);
    expect(count("/api/fx")).toBe(2);
    expect(converted()).toEqual(["—"]);

    answers["/api/fx"] = json(rates);
    const toggle = screen.getByRole("button", { name: /Krabi.*Thailand/s });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    await settle();
    expect(converted()).toEqual(["640 THB"]);
  });
});

// Every converter waits on the one request, so it has to be a sturdy one.
describe.each([
  ["dropped", () => Promise.reject(new TypeError("Failed to fetch")), 1_000],
  ["stalled", stalled, 11_000],
])("when the shared rates request is %s", (_, trouble, wait) => {
  it("tries again, and every stop still gets its amount", async () => {
    let calls = 0;
    await open({
      "/api/region-detail": json(detail),
      "/api/fx": (signal) => (++calls === 1 ? trouble(signal) : json(rates)()),
    });
    await later(wait);
    expect(count("/api/fx")).toBe(2);
    expect(converted()).toHaveLength(STOPS.length);
    expect(converted()).not.toContain("—");
    expect(converted()).not.toContain("…");
  });
});

describe("Tripadvisor ratings", () => {
  const rating = json({ found: true, rating: 4.5, reviewCount: 1200, webUrl: null, ranking: null });

  it("are asked about once where they aren't set up", async () => {
    await open({ "/api/tripadvisor": json({ configured: false }) });
    expect(count("/api/tripadvisor")).toBe(1);
    expect(screen.queryByText(/on Tripadvisor/)).toBeNull();
  });

  it("are asked for at every stop where they are", async () => {
    await open({ "/api/tripadvisor": rating });
    expect(new Set(asked.filter((u) => u.startsWith("/api/tripadvisor"))).size).toBe(STOPS.length);
    expect(count("/api/tripadvisor")).toBe(STOPS.length);
    expect(screen.getAllByText(/1,200 reviews on Tripadvisor/)).toHaveLength(STOPS.length);
  });

  it("still reach the other stops when the first lookup fails", async () => {
    let calls = 0;
    await open({
      "/api/tripadvisor": () => (++calls === 1 ? Promise.reject(new Error("dropped")) : rating()),
    });
    expect(screen.getAllByText(/on Tripadvisor/)).toHaveLength(STOPS.length - 1);
  });
});

it("doesn't hold up the other ratings for one that has stalled", async () => {
  let calls = 0;
  await open({
    "/api/tripadvisor": () =>
      ++calls === 1
        ? stalled()
        : json({ found: true, rating: 4, reviewCount: 9, webUrl: null, ranking: null })(),
  });
  await later(3_000);
  expect(screen.getAllByText(/on Tripadvisor/)).toHaveLength(STOPS.length - 1);
});

it("asks for what differs by stop once per stop", async () => {
  await open({
    "/api/region-detail": json(detail),
    "/api/fx": json(rates),
    "/api/tripadvisor": json({ configured: false }),
  });
  for (const path of ["/api/region-detail", "/api/weather", "/api/climate"]) {
    expect([path, count(path)]).toEqual([path, STOPS.length]);
  }
  expect(asked).toHaveLength(3 * STOPS.length + 2);
});
