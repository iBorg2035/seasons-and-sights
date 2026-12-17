// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

  // Review finding: timers don't run while the computer sleeps, so with the
  // lid closed through midnight the page stayed on yesterday for hours.
  it("moves on within a minute of waking, after sleeping through midnight", async () => {
    vi.setSystemTime(new Date(2026, 9, 31, 22, 0));
    createTrip("Andes", { start: 10, stops: [["peru-cusco", 2]] });
    render(<CalendarView />);
    expect(currentMonth()).toEqual(["Oct"]);

    // Asleep until 07:00: the clock moves on, no timer runs.
    vi.setSystemTime(new Date(2026, 10, 1, 7, 0));
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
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

describe("locking in a trip's dates", () => {
  // Review findings: the lock-in prompt took the page's today while locking in
  // read the clock, so the two could disagree. Once both took the page's
  // today, a computer asleep through midnight left the page on yesterday, and
  // the trip was locked in from a day already gone. The page now re-reads the
  // date when the visitor clicks, before acting on it.
  it("starts from today's real date after a night asleep, as its prompt then says", async () => {
    vi.setSystemTime(new Date(2026, 9, 31, 22, 0));
    const trip = createTrip("Someday", { stops: [["peru-cusco", 1]] })!;
    render(<TripView tripId={trip.id} />);
    await act(async () => {});
    const lockIn = () => screen.getAllByRole("button", { name: "Lock in dates" });
    // The toggle asks first; the second "Lock in dates" commits.
    fireEvent.pointerDown(lockIn()[0]);
    fireEvent.click(lockIn()[0]);
    expect(screen.getByText(/its dates start today, Oct 31\./)).toBeTruthy();

    // The lid closes overnight: the clock moves on, no timer runs, and the
    // page still says October 31.
    vi.setSystemTime(new Date(2026, 10, 1, 7, 0));
    expect(screen.getByText(/its dates start today, Oct 31\./)).toBeTruthy();

    // The pointer going down on "Lock in dates" re-reads the date first.
    fireEvent.pointerDown(lockIn().at(-1)!);
    expect(screen.getByText(/its dates start today, Nov 1\./)).toBeTruthy();
    fireEvent.click(lockIn().at(-1)!);
    await act(async () => {});
    expect(screen.getByText("From Nov 1, 2026")).toBeTruthy();
    expect(screen.getByText(/You're in .* day\s*1\s*of/)).toBeTruthy();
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
