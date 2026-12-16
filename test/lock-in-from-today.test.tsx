// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { rangesFromToday } from "@/lib/season";
import { createTrip } from "@/lib/saved-trips";

/**
 * Regression: locking in a trip with no start month committed the plan's
 * dates, and the plan starts on the 1st of this month. Mid-December the first
 * stop was booked from December 1st, so the trip immediately read as under
 * way: "You're in Chiang Mai — day 15", spending so far, a past check-in.
 */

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
const { TripView } = await import("@/components/TripView");

const NOW = new Date(2026, 11, 15, 12, 0, 0);
const day = (s: string) => new Date(`${s}T00:00:00`);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in test")));
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("rangesFromToday", () => {
  it("moves a plan that began on the 1st up to today, keeping every stay's length", () => {
    const moved = rangesFromToday(
      [
        { start: day("2026-12-01"), end: day("2027-01-01") },
        { start: day("2027-01-01"), end: day("2027-01-08") },
      ],
      NOW
    );
    expect(moved).toEqual([
      { start: day("2026-12-15"), end: day("2027-01-15") },
      { start: day("2027-01-15"), end: day("2027-01-22") },
    ]);
  });

  it("leaves a plan that starts today or later alone", () => {
    const later = [{ start: day("2027-03-01"), end: day("2027-04-01") }];
    expect(rangesFromToday(later, NOW)).toBe(later);
    const today = [{ start: day("2026-12-15"), end: day("2027-01-15") }];
    expect(rangesFromToday(today, NOW)).toBe(today);
  });
});

describe("locking in a trip with no start month", () => {
  it("dates it from today, not from a 1st already gone", async () => {
    const trip = createTrip("Fresh", { start: 0, stops: [["thailand-chiangmai", 1]] })!;
    render(<TripView tripId={trip.id} />);
    // The toggle asks first; the second "Lock in dates" commits.
    fireEvent.click((await screen.findAllByRole("button", { name: "Lock in dates" }))[0]);
    fireEvent.click(screen.getAllByRole("button", { name: "Lock in dates" }).at(-1)!);

    expect(await screen.findByText("From Dec 15, 2026")).toBeTruthy();
    // Its first stay starts today: day 1 of it, if anything — never "day 15"
    // of a stay that supposedly began on the 1st.
    expect(screen.queryByText(/— day\s*15\s*of/)).toBeNull();
  });
});

// Review finding: shifting every stay to start today also moved the plans of
// people who had picked this month — maybe already travelling, as planned,
// since the 1st. Only a trip with no start month starts today, and the
// confirm says so before anything is committed.
describe("locking in a trip whose start month was picked", () => {
  it("keeps the plan's dates, from the 1st of that month", async () => {
    const trip = createTrip("December", { start: 12, stops: [["thailand-chiangmai", 1]] })!;
    render(<TripView tripId={trip.id} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Lock in dates" }))[0]);
    expect(screen.queryByText(/dates start today/)).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Lock in dates" }).at(-1)!);
    expect(await screen.findByText("From Dec 1, 2026")).toBeTruthy();
  });
});

describe("the lock-in confirm for a trip with no start month", () => {
  it("says the dates start today, before anything is committed", async () => {
    const trip = createTrip("Fresh", { start: 0, stops: [["thailand-chiangmai", 1]] })!;
    render(<TripView tripId={trip.id} />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Lock in dates" }))[0]);
    expect(
      screen.getByText(/This trip has no start month, so its dates start today, Dec 15\. Each stop keeps its length\./)
    ).toBeTruthy();
  });
});
