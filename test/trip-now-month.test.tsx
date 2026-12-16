// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { getSlimRegion } from "@/data/regions-slim";
import { createTrip } from "@/lib/saved-trips";
import { MONTH_NAMES } from "@/lib/season";
import { CalendarView } from "@/components/CalendarView";
import { StopDetail } from "@/components/StopDetail";
import { TripView } from "@/components/TripView";

// Bug: the trip calendar read the month once, when it opened, and a trip's
// stop read it only when something else re-rendered it. A tab left open into
// a new month kept showing the old one as "now", while the other pages moved
// on at midnight.
//
// Review finding on the first fix: a trip with no start month is planned from
// the current month, and its bars, stops and dates stayed on the old one while
// the calendar's "today" guide and the stop's season strip moved on. Each page
// now reads today once and works everything out from it.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => "/trips/x",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/contexts/auth-context", () => ({
  useAuth: () => ({ user: null }),
  useOptionalAuth: () => ({ user: null }),
}));
vi.mock("@/components/RouteMap", () => ({ RouteMap: () => null }));
vi.mock("@/components/WorldMap", () => ({ WorldMap: () => null }));

const MONTHS: readonly string[] = MONTH_NAMES;
const cusco = getSlimRegion("peru-cusco")!;
const kyoto = getSlimRegion("japan-kyoto")!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date(2026, 9, 31, 23, 59, 30)); // 30 seconds before November
  // The page's panels load their data: keep them loading, so nothing updates
  // after a test ends.
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** Lets a minute pass, midnight included, with nothing else happening. */
async function passMidnight() {
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
}

/** The month a stop's season strip picks out, e.g. "Oct: Shoulder season". */
const ringedMonth = () =>
  screen
    .getByRole("heading", { name: "When to go" })
    .parentElement!.querySelector(".ring-2")
    ?.getAttribute("title");

/** The booking card's dates, e.g. "October 31, 2026 → November 1, 2026". */
const bookingDates = () =>
  screen.getByText(/^Dates set for/).nextElementSibling?.textContent?.split(" · ")[0];

describe("the trip calendar left open into a new month", () => {
  // The month header picks out the current month.
  const currentMonth = () =>
    [...document.querySelectorAll(".text-teal-700")]
      .map((el) => el.textContent ?? "")
      .filter((label) => MONTHS.includes(label));

  it("moves its current month on at midnight", async () => {
    createTrip("Andes", { start: 10, stops: [["peru-cusco", 2]] });
    render(<CalendarView />);
    expect(currentMonth()).toEqual(["Oct"]);

    await passMidnight();
    expect(currentMonth()).toEqual(["Nov"]);
  });

  it("moves the bars of a trip with no start month on with it", async () => {
    // Planned from the current month: October, when Cusco is in shoulder
    // season, then November, when it's wet.
    createTrip("Someday", { stops: [["peru-cusco", 1]] });
    render(<CalendarView />);
    const start = () => screen.getByRole("button", { name: "Someday" }).title.split(" · ")[0];
    const bars = () =>
      [...document.querySelectorAll(`[title*="— ${cusco.name}"]`)].map((el) => el.getAttribute("title"));
    expect(currentMonth()).toEqual(["Oct"]);
    expect(start()).toBe("Someday: Oct start");
    expect(bars()).toEqual([`Oct 1 – Oct 31 — ${cusco.name} (shoulder)`]);

    await passMidnight();
    expect(currentMonth()).toEqual(["Nov"]);
    expect(start()).toBe("Someday: Nov start");
    expect(bars()).toEqual([`Nov 1 – Nov 30 — ${cusco.name} (wet)`]);
  });
});

describe("a trip page left open into a new month", () => {
  const section = (id: string) => document.getElementById(id)!.textContent!.replace(/\s+/g, " ");

  it("moves every section of a trip with no start month on together at midnight", async () => {
    const trip = createTrip("Someday", { stops: [["peru-cusco", 1]] })!;
    render(<TripView tripId={trip.id} />);
    await act(async () => {});
    expect(section("route")).toContain(`${cusco.name} — Oct 1, 2026`);
    expect(section("stops")).toContain("Shoulder — good");
    expect(ringedMonth()).toBe("Oct: Shoulder season");
    expect(bookingDates()).toBe("October 31, 2026 → November 1, 2026");
    expect(section("map")).toContain("starting Oct");

    await passMidnight();
    expect(section("route")).toContain(`${cusco.name} — Nov 1, 2026`);
    expect(section("stops")).toContain("Wet — risky");
    expect(ringedMonth()).toBe("Nov: Wet season");
    expect(bookingDates()).toBe("November 1, 2026 → December 1, 2026");
    expect(section("map")).toContain("starting Nov");
  });

  it("moves on to the next stop of a trip with dates at midnight", async () => {
    const trip = createTrip("Booked", {
      stops: [["peru-cusco", 1], ["japan-kyoto", 1]],
      mode: "booked",
      bookedDates: [
        { start: "2026-10-01", end: "2026-11-01" },
        { start: "2026-11-01", end: "2026-12-01" },
      ],
    })!;
    render(<TripView tripId={trip.id} />);
    await act(async () => {});
    expect(section("route")).toContain(`You're in ${cusco.name} — day 31 of 31`);
    expect(section("nearby")).toContain(`Near ${cusco.name}`);

    await passMidnight();
    expect(section("route")).toContain(`You're in ${kyoto.name} — day 1 of 30`);
    expect(section("nearby")).toContain(`Near ${kyoto.name}`);
  });
});

describe("a stop's details", () => {
  it("take today from the page, not the clock", () => {
    // The clock says October; the page says July.
    render(<StopDetail region={kyoto} today={new Date(2027, 6, 15)} />);
    expect(ringedMonth()).toMatch(/^Jul:/);
    expect(screen.getByText("Dates set for July:")).toBeTruthy();
  });
});
