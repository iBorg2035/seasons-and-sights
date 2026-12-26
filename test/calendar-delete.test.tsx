// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { listEntries, saveEntry } from "@/lib/journal";
import { createTrip, getSavedTrips } from "@/lib/saved-trips";
import { CalendarView } from "@/components/CalendarView";

/**
 * Regression: the calendar's ✕ deleted a trip, with its journal and expenses,
 * the moment it was clicked, while the trip page asks first. It also only
 * showed on hover, so a touch screen, which can't hover, never showed it.
 */
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/lib/contexts/auth-context", () => ({
  useAuth: () => ({ user: null }),
  useOptionalAuth: () => ({ user: null }),
}));

const confirm = vi.fn();
beforeEach(() => vi.stubGlobal("confirm", confirm));
afterEach(() => {
  cleanup();
  confirm.mockReset();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const names = () => getSavedTrips().map((trip) => trip.name).sort();

function twoTrips() {
  const lima = createTrip("Lima", { start: 5, stops: [["peru-cusco", 1]] })!;
  const kyoto = createTrip("Kyoto", { start: 4, stops: [["japan-kyoto", 1]] })!;
  for (const { id } of [lima, kyoto]) {
    saveEntry(id, { day: "2026-05-02", text: "Arrived." });
  }
  render(<CalendarView />);
  return { lima, kyoto };
}

describe("deleting a trip from the calendar", () => {
  it("asks first, and keeps everything if the answer is no", () => {
    const { lima } = twoTrips();
    confirm.mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Delete Lima" }));
    expect(confirm).toHaveBeenCalledWith(`Delete "Lima"? This can't be undone.`);
    expect(names()).toEqual(["Kyoto", "Lima"]);
    expect(listEntries(lima.id)).toHaveLength(1);
  });

  it("deletes only that trip if the answer is yes", () => {
    const { lima, kyoto } = twoTrips();
    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Delete Lima" }));
    expect(names()).toEqual(["Kyoto"]);
    expect(listEntries(lima.id)).toHaveLength(0);
    expect(listEntries(kyoto.id)).toHaveLength(1);
  });

  it("hides the button only where there's a pointer that can hover", () => {
    twoTrips();
    const classes = screen.getByRole("button", { name: "Delete Lima" }).parentElement!.className.split(" ");
    expect(classes).toContain("[@media(hover:hover)]:opacity-0");
    expect(classes).not.toContain("opacity-0");
  });
});
