// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { bookableStay } from "@/lib/season";
import { getSlimRegion } from "@/data/regions-slim";
import { saveExpense } from "@/lib/expenses";
import type { SavedTripLite } from "@/lib/saved-trips";

/**
 * Regression: a brand-new trip has no start month, so it is planned from the
 * current month — and its first stop's dates began on the 1st. Mid-December
 * that trip announced "You're in Chiang Mai — day 15 of 31" and "~$581 spent
 * so far", and its Booking.com link searched from a check-in two weeks gone.
 *
 * Planned-from-today dates are a planning aid. Only dates someone chose — a
 * start month they picked, or dates locked in — can put a trip under way.
 */

vi.mock("@/components/RouteMap", () => ({ RouteMap: () => null }));
const { RouteSection } = await import("@/components/RouteSection");
const { StopDetail } = await import("@/components/StopDetail");

// Mid-month, so a range starting on the 1st is genuinely in the past.
const NOW = new Date(2026, 11, 15, 12, 0, 0);

beforeEach(() => {
  // Only Date: testing-library's waitFor needs real timers.
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const newTrip: SavedTripLite = {
  id: "fresh",
  name: "Fresh trip",
  start: 0, // no start month yet — the state every new trip is in
  stops: [["thailand-chiangmai", 1]],
};

describe("a trip with no start month", () => {
  it("doesn't claim the traveler is already there", () => {
    const { container } = render(<RouteSection trip={newTrip} />);
    const text = container.textContent ?? "";
    expect(text).not.toContain("You're in");
    expect(text).not.toContain("spent so far");
  });

  it("shows what was spent without measuring it against days that haven't happened", () => {
    saveExpense(newTrip.id, {
      day: "2026-12-10",
      amountCents: 12000,
      category: "lodging",
      note: "Deposit",
    });
    const { container } = render(<RouteSection trip={newTrip} />);
    const text = container.textContent ?? "";
    expect(text).toContain("$120.00 spent");
    expect(text).not.toContain("estimated for the days so far");
  });
});

describe("a trip whose dates were chosen", () => {
  it("is under way when its picked start month has begun", () => {
    const { container } = render(<RouteSection trip={{ ...newTrip, start: 12 }} />);
    expect(container.textContent).toContain("You're in Chiang Mai");
  });

  it("is under way when today falls inside its locked-in dates", () => {
    const booked: SavedTripLite = {
      ...newTrip,
      mode: "booked",
      bookedDates: [{ start: "2026-12-10", end: "2026-12-20" }],
    };
    const { container } = render(<RouteSection trip={booked} />);
    const text = container.textContent ?? "";
    expect(text).toContain("You're in Chiang Mai — day 6 of 10");
    // Locked-in dates aren't an estimate, even with no start month set.
    expect(text).not.toContain("Flexible start is estimated");
  });
});

describe("Booking.com dates for a stay", () => {
  const range = (start: string, end: string) => ({
    start: new Date(`${start}T00:00:00`),
    end: new Date(`${end}T00:00:00`),
  });

  it("move a check-in that has already passed up to today", () => {
    expect(bookableStay(range("2026-12-01", "2027-01-01"), NOW)).toEqual({
      checkin: "2026-12-15",
      checkout: "2027-01-01",
    });
  });

  it("keep a stay that hasn't started exactly as planned", () => {
    expect(bookableStay(range("2027-01-01", "2027-02-01"), NOW)).toEqual({
      checkin: "2027-01-01",
      checkout: "2027-02-01",
    });
  });

  it("leave a stay that is already over alone", () => {
    expect(bookableStay(range("2026-11-01", "2026-12-01"), NOW)).toEqual({
      checkin: "2026-11-01",
      checkout: "2026-12-01",
    });
    // Checking out today: no night of it is left to book.
    expect(bookableStay(range("2026-12-10", "2026-12-15"), NOW).checkin).toBe("2026-12-10");
  });

  it("reach the stop's Booking link", () => {
    vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in test")));
    render(
      <StopDetail
        region={getSlimRegion("thailand-chiangmai")!}
        stayRange={range("2026-12-01", "2027-01-01")}
        stayLabel="your planned stay"
      />
    );
    const link = screen.getByRole("link", { name: /booking\.com/i });
    expect(link.getAttribute("href")).toContain("checkin=2026-12-15");
    expect(screen.getByText(/December 15, 2026 → January 1, 2027/)).toBeTruthy();
  });
});
