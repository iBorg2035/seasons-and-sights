// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import {
  WEEK_MONTHS,
  estimateLegCost,
  formatTripLength,
  type ItineraryLeg,
} from "@/lib/season";
import { getSlimRegion, type SlimRegion } from "@/data/regions-slim";
import { assessTripHealth } from "@/lib/trip-health";
import type { SavedTripLite } from "@/lib/saved-trips";

/**
 * Regression: cutting one stop of a three-month trip to a week made it read
 * "5 months total, ~$6,580" — more than the same trip with all three months —
 * and its card said "2.2333333333333334 months".
 *
 * The cause was using `months.length`, the calendar months a stay TOUCHES, as
 * its length. After a week-long stop every later stay starts mid-month and
 * touches two, so each was counted, and costed, as two months.
 */

// Leaflet can't run under jsdom, and the map isn't what's under test.
vi.mock("@/components/RouteMap", () => ({ RouteMap: () => null }));

const { RouteSection } = await import("@/components/RouteSection");
const { MapSection } = await import("@/components/MapSection");
const { TripCard } = await import("@/components/TripCard");

const chiangMai = getSlimRegion("thailand-chiangmai")!;

/** A planned month-long stay that starts mid-month, as it does after a week. */
function midMonthLeg(position: number, months: number[]): ItineraryLeg<SlimRegion> {
  return { region: chiangMai, position, months, fit: 80, durationMonths: 1 };
}

const weekLeg: ItineraryLeg<SlimRegion> = {
  region: chiangMai,
  position: 0,
  months: [1],
  fit: 80,
  days: 7,
  durationMonths: WEEK_MONTHS,
};

const weekThenMonths: SavedTripLite = {
  id: "week-then-months",
  name: "A week, then two months",
  start: 1,
  stops: [
    ["thailand-chiangmai", WEEK_MONTHS],
    ["thailand-bangkok", 1],
    ["thailand-kohsamui", 1],
  ],
};

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("a trip's length", () => {
  it("is written as months, weeks and days", () => {
    expect(formatTripLength(90)).toBe("3 months");
    expect(formatTripLength(30)).toBe("1 month");
    expect(formatTripLength(67)).toBe("2 months, 1 week");
    expect(formatTripLength(70)).toBe("2 months, 10 days");
    expect(formatTripLength(14)).toBe("2 weeks");
    expect(formatTripLength(1)).toBe("1 day");
    expect(formatTripLength(0)).toBe("0 days");
  });

  it("on the trip card is a label, not a float", () => {
    const { container } = render(<TripCard trip={weekThenMonths} active={false} today={new Date()} />);
    const text = container.textContent ?? "";
    expect(text).toContain("2 months, 1 week");
    expect(text).not.toMatch(/2\.2\d+/);
  });

  it("in the route header counts how long stays last, not the months they touch", () => {
    const { container } = render(<RouteSection today={new Date()} trip={weekThenMonths} />);
    const text = container.textContent ?? "";
    expect(text).toContain("2 months, 1 week total");
    expect(text).not.toMatch(/\d+ months? total/);
  });

  it("under the route map reads the same", () => {
    const { container } = render(<MapSection today={new Date()} trip={weekThenMonths} />);
    expect(container.textContent ?? "").toContain("2 months, 1 week · starting");
  });
});

describe("a stay's estimated cost", () => {
  it("charges a month-long stay one month even when it spans two calendar months", () => {
    const leg = midMonthLeg(1, [1, 2]);
    expect(estimateLegCost(leg)).toBe(30 * chiangMai.dailyBudget!);
  });

  it("still charges a week as seven days", () => {
    expect(estimateLegCost(weekLeg)).toBe(7 * chiangMai.dailyBudget!);
  });
});

describe("the health check", () => {
  it("doesn't call a five-month trip a long route because its stays straddle months", () => {
    const legs = [
      weekLeg,
      midMonthLeg(1, [1, 2]),
      midMonthLeg(2, [2, 3]),
      midMonthLeg(3, [3, 4]),
      midMonthLeg(4, [4, 5]),
      midMonthLeg(5, [5, 6]),
    ];
    const report = assessTripHealth(legs);
    expect(report.warnings.map((w) => w.title)).not.toContain("Long route");
  });

  it("still flags a trip that really is long, in words", () => {
    const legs = Array.from({ length: 7 }, (_, i) => ({
      ...midMonthLeg(i, [i + 1]),
    }));
    const report = assessTripHealth(legs);
    const long = report.warnings.find((w) => w.title === "Long route");
    expect(long?.detail).toMatch(/^7 months total\./);
  });

  // Review finding: a locked-in trip is measured in nights everywhere else on
  // its page, so "7 months, 1 week" here contradicted "217 days" in the header.
  it("measures a locked-in trip in days, as its route header does", () => {
    const legs = Array.from({ length: 7 }, (_, i) => ({
      region: chiangMai,
      position: i,
      months: [i + 1],
      fit: 80,
      days: 31,
    }));
    const long = assessTripHealth(legs).warnings.find((w) => w.title === "Long route");
    expect(long?.detail).toMatch(/^217 days total\./);
  });
});
