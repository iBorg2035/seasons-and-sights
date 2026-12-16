// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createTrip, type SavedTripLite } from "@/lib/saved-trips";
import { listReservations, saveReservation } from "@/lib/reservations";

/**
 * Regression: removing a stop hid its reservations. They were grouped onto
 * stops by region, so with the stop gone they showed nowhere — yet still
 * counted toward "spent", and the only way to delete one was to add the stop
 * back. They now stay on the page under "Reservations for removed stops".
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
const { StopsSection } = await import("@/components/StopsSection");
const { TripView } = await import("@/components/TripView");

beforeEach(() => {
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const strandedGroup = () =>
  screen.queryByRole("region", { name: "Reservations for removed stops" });

describe("a reservation whose stop was removed", () => {
  const trip: SavedTripLite = { id: "t1", name: "Thailand", start: 1, stops: [["thailand-bangkok", 1]] };

  it("stays on the page, under the stop's name, where it can be deleted", () => {
    const inn = saveReservation("t1", {
      kind: "stay",
      regionId: "thailand-chiangmai",
      provider: "Chiang Mai Inn",
      amountCents: 12_000,
    })!;
    const onChanged = vi.fn();
    render(
      <StopsSection
        today={new Date()}
        trip={trip}
        onEdit={() => {}}
        reservations={listReservations("t1")}
        onReservationChanged={onChanged}
      />
    );

    const group = strandedGroup()!;
    expect(within(group).getByText("Chiang Mai")).toBeTruthy();
    expect(within(group).getByText("Chiang Mai Inn")).toBeTruthy();
    // New bookings belong on a stop you're visiting.
    expect(within(group).queryByRole("button", { name: /Add a reservation/ })).toBeNull();

    fireEvent.click(within(group).getByRole("button", { name: /Delete/ }));
    expect(listReservations("t1")).toEqual([]);
    expect(onChanged).toHaveBeenCalledWith(inn.id);
  });

  it("still shows when the last stop is gone", () => {
    saveReservation("t1", { kind: "stay", regionId: "thailand-chiangmai", provider: "Chiang Mai Inn" });
    render(
      <StopsSection
        today={new Date()}
        trip={{ ...trip, stops: [] }}
        onEdit={() => {}}
        reservations={listReservations("t1")}
      />
    );
    expect(within(strandedGroup()!).getByText("Chiang Mai Inn")).toBeTruthy();
  });

  it("isn't listed apart while its stop is on the trip", () => {
    saveReservation("t1", { kind: "stay", regionId: "thailand-bangkok", provider: "Bangkok Hostel" });
    render(<StopsSection today={new Date()} trip={trip} onEdit={() => {}} reservations={listReservations("t1")} />);
    expect(strandedGroup()).toBeNull();
    expect(screen.getByText("Bangkok Hostel")).toBeTruthy();
  });
});

describe("removing a stop on the trip page, then discarding", () => {
  it("moves its booking to the removed-stops group and back", async () => {
    const trip = createTrip("Thailand", {
      start: 1,
      stops: [
        ["thailand-chiangmai", 1],
        ["thailand-bangkok", 1],
      ],
    })!;
    saveReservation(trip.id, { kind: "stay", regionId: "thailand-chiangmai", provider: "Chiang Mai Inn" });
    render(<TripView tripId={trip.id} />);

    expect(await screen.findByText("Chiang Mai Inn")).toBeTruthy();
    expect(strandedGroup()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Remove Chiang Mai" }));
    expect(within(strandedGroup()!).getByText("Chiang Mai Inn")).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: /^Discard/ })[0]);
    expect(strandedGroup()).toBeNull();
    expect(screen.getByText("Chiang Mai Inn")).toBeTruthy();
    expect(listReservations(trip.id)).toHaveLength(1);
  });
});
