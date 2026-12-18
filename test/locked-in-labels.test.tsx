// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { legQuality } from "@/lib/season";
import { assessTripHealth } from "@/lib/trip-health";
import { tripSlimLegs } from "@/lib/trip-plan-slim";
import type { SavedTripLite } from "@/lib/saved-trips";

/**
 * Regression: a trip with locked-in dates was still described as a plan.
 * - A stop with no dates yet showed "Wet — risky": bookedLegs gives it a fit
 *   of 0, the worst there is, for a stop that simply has no timing yet.
 * - The trip card said "Flexible · 1 month" for a 12-day trip, coloured by
 *   this month's weather instead of the dates booked.
 * - The route offered a start-month picker that changed nothing, and its
 *   meta line said "Flexible start".
 */

vi.mock("@/components/RouteMap", () => ({ RouteMap: () => null }));
const { RouteSection } = await import("@/components/RouteSection");
const { StopsSection } = await import("@/components/StopsSection");
const { TripCard } = await import("@/components/TripCard");
const { MapSection } = await import("@/components/MapSection");

const NOW = new Date(2026, 11, 15, 12, 0, 0);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in test")));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** Locked in for July: Cusco (dry then) is dated, Bangkok not yet. */
const july: SavedTripLite = {
  id: "july",
  name: "July trip",
  start: 0,
  mode: "booked",
  stops: [
    ["peru-cusco", 1],
    ["thailand-bangkok", 1],
  ],
  bookedDates: [{ start: "2027-07-03", end: "2027-07-15" }, null],
};

const toggle = (regionId: string) => document.getElementById(`stop-toggle-${regionId}`)!;

describe("a locked-in stop with no dates yet", () => {
  it("is labelled as undated, not as the worst possible timing", () => {
    expect(legQuality({ months: [], fit: 0 }).label).toBe("Dates not set");
    expect(legQuality({ months: [7], fit: 90 }).label).toBe("Dry — ideal");

    render(<StopsSection today={new Date()} trip={july} onEdit={() => {}} />);
    expect(toggle("thailand-bangkok").textContent).toContain("Dates not set");
    expect(toggle("thailand-bangkok").textContent).not.toContain("Wet — risky");
    expect(toggle("peru-cusco").textContent).toContain("Dry — ideal");
  });

  it("doesn't drag the trip's weather score down", () => {
    const datedOnly: SavedTripLite = {
      ...july,
      stops: [july.stops[0]],
      bookedDates: [july.bookedDates![0]],
    };
    const withUndated = assessTripHealth(tripSlimLegs(july)).metrics.weather;
    expect(withUndated).toBe(assessTripHealth(tripSlimLegs(datedOnly)).metrics.weather);
    expect(withUndated).toBeGreaterThanOrEqual(80);
  });

  it("doesn't make the route summary warn about wet weather", () => {
    render(<RouteSection today={new Date()} trip={july} />);
    expect(screen.getByText(/Every stop lands in dry season/)).toBeTruthy();
    expect(screen.queryByText(/Some stops hit wet weather/)).toBeNull();
  });
});

describe("the route section of a locked-in trip", () => {
  it("says when it starts instead of 'Flexible start'", () => {
    render(<RouteSection today={new Date()} trip={july} onStartChange={() => {}} />);
    expect(screen.getByText("From Jul 3, 2027")).toBeTruthy();
    expect(screen.queryByText(/Flexible start/)).toBeNull();
  });

  it("offers no start-month picker, which changed nothing on it", () => {
    render(<RouteSection today={new Date()} trip={july} onStartChange={() => {}} />);
    expect(screen.queryByText("Start month:")).toBeNull();
  });

  it("still offers the picker once it goes back to planning", () => {
    render(<RouteSection today={new Date()} trip={{ ...july, mode: "planning" }} onStartChange={() => {}} />);
    expect(screen.getByText("Start month:")).toBeTruthy();
    expect(screen.getByText("Flexible start")).toBeTruthy();
  });
});

describe("the trip card of a locked-in trip", () => {
  const meta = () => screen.getByRole("heading", { name: "July trip" }).nextElementSibling!.textContent!;
  const firstSegmentColour = (container: HTMLElement) =>
    [...container.querySelectorAll<HTMLElement>("span")].find((s) => s.style.flexGrow)!.style
      .backgroundColor;

  it("shows its dates and real length, then the plan's again when unlocked", () => {
    render(<TripCard trip={july} active={false} today={new Date()} />);
    expect(meta()).toContain("From Jul 3, 2027 · 12 days");
    expect(meta()).not.toContain("Flexible");
    cleanup();

    // Back to planning: described as the plan it then is.
    render(<TripCard trip={{ ...july, mode: "planning" }} active={false} today={new Date()} />);
    expect(meta()).toContain("Flexible · 2 months");
    cleanup();

    render(<TripCard trip={july} active={false} today={new Date()} />);
    expect(meta()).toContain("From Jul 3, 2027 · 12 days");
  });

  it("is coloured by the season of the dates booked, not this month's", () => {
    // Cusco is dry in July and wet in December, when this test "runs".
    const { container } = render(<TripCard trip={july} active={false} today={new Date()} />);
    expect(firstSegmentColour(container)).toBe("rgb(245, 158, 11)"); // dry amber
  });
});

describe("the map section of a locked-in trip", () => {
  it("lists a stop with no dates as 'Dates TBD', with no empty months or length", () => {
    render(<MapSection today={new Date()} trip={july} />);
    const bangkok = screen.getByText("2. Bangkok").closest("li")!;
    expect(bangkok.textContent).toContain("Dates TBD");
    expect(bangkok.textContent).not.toMatch(/\(0d\)|—\s*\(/);
    expect(bangkok.querySelector(".bg-slate-300")).toBeTruthy();
  });
});

// Review findings: an undated stop had zero width in the route and map bars
// (the trip card kept it), and the map took its "from" date from the first
// stop in list order while the route and card used the earliest date.
describe("every view of a locked-in trip", () => {
  const segmentFor = (title: string) => document.querySelector<HTMLElement>(`[title="${title}"]`)!;

  it("keeps an undated stop visible in the route and map timelines", () => {
    render(<RouteSection today={new Date()} trip={july} />);
    expect(Number(segmentFor("Bangkok · Dates not set").style.flexGrow)).toBeGreaterThan(0);
    cleanup();
    render(<MapSection today={new Date()} trip={july} />);
    expect(Number(segmentFor("Bangkok · Dates not set").style.flexGrow)).toBeGreaterThan(0);
  });

  it("starts on the earliest date, even when stops were dated out of order", () => {
    const outOfOrder: SavedTripLite = {
      ...july,
      name: "Out of order",
      bookedDates: [
        { start: "2027-03-10", end: "2027-03-20" },
        { start: "2027-03-01", end: "2027-03-08" },
      ],
    };
    render(<MapSection today={new Date()} trip={outOfOrder} />);
    expect(screen.getByText(/from Mar 1\b/)).toBeTruthy();
    cleanup();
    render(<RouteSection today={new Date()} trip={outOfOrder} />);
    expect(screen.getByText("From Mar 1, 2027")).toBeTruthy();
    cleanup();
    render(<TripCard trip={outOfOrder} active={false} today={new Date()} />);
    expect(screen.getByText(/From Mar 1, 2027/)).toBeTruthy();
  });

  it("keeps a destination retired from the data on the trip card's bar", () => {
    const withRetired: SavedTripLite = {
      ...july,
      stops: [
        ["peru-cusco", 1],
        ["retired-destination", 1],
        ["thailand-bangkok", 1],
      ],
      bookedDates: [{ start: "2027-07-03", end: "2027-07-15" }, null, null],
    };
    const { container } = render(<TripCard trip={withRetired} active={false} today={new Date()} />);
    expect(screen.getByText("3 stops")).toBeTruthy();
    const segments = [...container.querySelectorAll<HTMLElement>("span")].filter((s) => s.style.flexGrow);
    expect(segments).toHaveLength(3);
  });
});
