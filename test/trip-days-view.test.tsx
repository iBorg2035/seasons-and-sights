// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createTrip, updateTrip, setStopDates } from "@/lib/saved-trips";
import { saveReservation } from "@/lib/reservations";
import { listPlan, savePlanItem } from "@/lib/day-plan";

vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/lib/supabase/trip-records", () => ({
  syncRecords: vi.fn(async () => []),
  mirrorRecord: vi.fn(async () => true),
}));

import { TripDaysView } from "@/components/TripDaysView";

/** Three days in Las Terrenas, then two in Cancún. */
function tripWithDates() {
  return createTrip("Caribbean", {
    stops: [
      ["dominicanrepublic-lasterrenas", 1],
      ["mexico-cancun", 1],
    ],
    mode: "booked",
    bookedDates: [
      { start: "2027-03-12", end: "2027-03-15" },
      { start: "2027-03-15", end: "2027-03-17" },
    ],
  })!;
}

const day = (label: RegExp) => screen.getByRole("listitem", { name: label });

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      new Response(
        JSON.stringify({
          sights: [
            { name: "El Limón waterfall", type: "nature", lat: 19.28, lng: -69.44, blurb: "" },
            { name: "Playa Cosón", type: "beach", lat: 19.33, lng: -69.58, blurb: "" },
          ],
        })
      )
    )
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Days page", () => {
  it("shows every day of the trip with where you are", () => {
    const t = tripWithDates();
    render(<TripDaysView tripId={t.id} />);
    const days = screen.getAllByRole("listitem", { name: /2027|Mar/ });
    expect(days.map((d) => d.getAttribute("aria-label"))).toEqual([
      "Fri, Mar 12, Las Terrenas",
      "Sat, Mar 13, Las Terrenas",
      "Sun, Mar 14, Las Terrenas",
      "Mon, Mar 15, Cancún",
      "Tue, Mar 16, Cancún",
    ]);
  });

  it("adds a timed plan, sorted ahead of untimed ones", async () => {
    const t = tripWithDates();
    render(<TripDaysView tripId={t.id} />);
    const first = day(/Mar 12/);
    fireEvent.click(within(first).getByText("+ Add a plan"));
    fireEvent.change(within(first).getByLabelText("What's the plan"), { target: { value: "Beach" } });
    fireEvent.click(within(first).getByText("Add to this day"));
    fireEvent.change(within(first).getByLabelText("Time (optional)"), { target: { value: "08:00" } });
    fireEvent.change(within(first).getByLabelText("What's the plan"), { target: { value: "Whale boat" } });
    fireEvent.click(within(first).getByText("Add to this day"));
    expect(listPlan(t.id).map((i) => [i.time ?? "", i.title])).toEqual([
      ["08:00", "Whale boat"],
      ["", "Beach"],
    ]);
    expect(within(first).getAllByText(/Whale boat|Beach/).map((n) => n.textContent)).toEqual([
      "Whale boat",
      "Beach",
    ]);
  });

  it("offers the destination's sights, and a picked one gets a map link", async () => {
    const t = tripWithDates();
    render(<TripDaysView tripId={t.id} />);
    const first = day(/Mar 12/);
    await act(async () => {
      fireEvent.click(within(first).getByText("+ Add a plan"));
    });
    fireEvent.click(await within(first).findByText("+ El Limón waterfall"));
    fireEvent.click(within(first).getByText("Add to this day"));
    expect(listPlan(t.id)[0]).toMatchObject({ title: "El Limón waterfall", lat: 19.28, lng: -69.44 });
    expect(within(first).getByLabelText("El Limón waterfall on Google Maps")).toBeTruthy();
    // Already planned today, so no longer suggested.
    expect(within(first).queryByText("+ El Limón waterfall")).toBeNull();
  });

  it("shows bookings on the days they pin", () => {
    const t = tripWithDates();
    saveReservation(t.id, {
      kind: "stay", regionId: "dominicanrepublic-lasterrenas", provider: "Casa Linda",
      start: "2027-03-12", end: "2027-03-15",
    });
    saveReservation(t.id, { kind: "flight", regionId: "mexico-cancun", provider: "Arajet", reference: "DM 1234", start: "2027-03-15" });
    render(<TripDaysView tripId={t.id} />);
    expect(within(day(/Mar 12/)).getByText(/Check in: Casa Linda/)).toBeTruthy();
    const mar15 = day(/Mar 15/);
    expect(within(mar15).getByText(/Check out: Casa Linda/)).toBeTruthy();
    expect(within(mar15).getByText(/Arajet · DM 1234/)).toBeTruthy();
  });

  // The transition: plans made, then the trip's dates move. The plans must
  // not vanish with the days they were on.
  it("keeps plans whose day left the trip, and lets them be moved back in", () => {
    const t = tripWithDates();
    savePlanItem(t.id, { day: "2027-03-16", title: "Cenote swim" });
    render(<TripDaysView tripId={t.id} />);
    expect(within(day(/Mar 16/)).getByText("Cenote swim")).toBeTruthy();

    act(() => {
      updateTrip(t.id, (trip) => setStopDates(trip, 1, { start: "2027-03-15", end: "2027-03-16" }));
    });
    const stranded = screen.getByRole("region", { name: "Plans outside the trip's dates" });
    expect(within(stranded).getByText("Cenote swim")).toBeTruthy();
    expect(screen.queryByRole("listitem", { name: /Mar 16/ })).toBeNull();

    fireEvent.click(within(stranded).getByLabelText("Move Cenote swim"));
    fireEvent.change(within(stranded).getByLabelText("Day"), { target: { value: "2027-03-15" } });
    fireEvent.click(within(stranded).getByText("Save"));
    expect(screen.queryByRole("region", { name: "Plans outside the trip's dates" })).toBeNull();
    expect(within(day(/Mar 15/)).getByText("Cenote swim")).toBeTruthy();
  });

  it("offers best order only when it shortens the day", () => {
    const t = tripWithDates();
    const at = (km: number) => ({ lat: 19.3, lng: -69.5 + km / 105 });
    savePlanItem(t.id, { day: "2027-03-13", title: "Start", ...at(0) });
    savePlanItem(t.id, { day: "2027-03-13", title: "Far", ...at(10) });
    savePlanItem(t.id, { day: "2027-03-13", title: "Near", ...at(1) });
    render(<TripDaysView tripId={t.id} />);
    const d = day(/Mar 13/);
    fireEvent.click(within(d).getByText("Best order"));
    expect(listPlan(t.id).map((i) => i.title)).toEqual(["Start", "Near", "Far"]);
    expect(within(d).queryByText("Best order")).toBeNull();
  });

  it("keeps one trip's plans off another trip", () => {
    const a = tripWithDates();
    const b = tripWithDates();
    savePlanItem(a.id, { day: "2027-03-12", title: "Only on A" });
    render(<TripDaysView tripId={b.id} />);
    expect(screen.queryByText("Only on A")).toBeNull();
  });

  // Regression: a trip planned by month took its dates from today, so plans
  // slid "outside the trip's dates" as the months passed.
  it("asks for exact dates before planning days, and keeps plans already made", () => {
    const t = createTrip("Someday", { stops: [["dominicanrepublic-lasterrenas", 1]] })!;
    savePlanItem(t.id, { day: "2027-03-12", title: "Whale boat" });
    render(<TripDaysView tripId={t.id} />);
    expect(screen.queryAllByRole("listitem", { name: /Las Terrenas/ })).toEqual([]);
    expect(screen.getByText(/Lock in dates on the trip page/)).toBeTruthy();
    const kept = screen.getByRole("region", { name: "Plans outside the trip's dates" });
    expect(within(kept).getByText("Whale boat")).toBeTruthy();
  });

  // Regression: editing a sight's title silently dropped its map place.
  it("keeps a sight's map place through a title edit that still names it", () => {
    const t = tripWithDates();
    savePlanItem(t.id, {
      day: "2027-03-12", title: "El Limón waterfall", lat: 19.28, lng: -69.44, place: "El Limón waterfall",
    });
    render(<TripDaysView tripId={t.id} />);
    const d = day(/Mar 12/);
    fireEvent.click(within(d).getByLabelText("Edit El Limón waterfall"));
    fireEvent.change(within(d).getByLabelText("What's the plan"), { target: { value: "El Limón waterfall at 8" } });
    fireEvent.click(within(d).getByText("Save"));
    expect(listPlan(t.id)[0]).toMatchObject({ title: "El Limón waterfall at 8", lat: 19.28, lng: -69.44 });
    expect(within(d).getByLabelText("El Limón waterfall at 8 on Google Maps")).toBeTruthy();

    // Renamed to something else, it's no longer that place.
    fireEvent.click(within(d).getByLabelText("Edit El Limón waterfall at 8"));
    fireEvent.change(within(d).getByLabelText("What's the plan"), { target: { value: "Rest day" } });
    fireEvent.click(within(d).getByText("Save"));
    expect(listPlan(t.id)[0].lat).toBeUndefined();
  });

  it("can take the map place off on purpose", () => {
    const t = tripWithDates();
    savePlanItem(t.id, {
      day: "2027-03-12", title: "El Limón waterfall", lat: 19.28, lng: -69.44, place: "El Limón waterfall",
    });
    render(<TripDaysView tripId={t.id} />);
    const d = day(/Mar 12/);
    fireEvent.click(within(d).getByLabelText("Edit El Limón waterfall"));
    fireEvent.click(within(d).getByLabelText("Remove the map pin"));
    fireEvent.click(within(d).getByText("Save"));
    expect(listPlan(t.id)[0].lat).toBeUndefined();
  });

  // Regression: lines keyed by their text collided for two look-alike flights.
  it("shows both of two look-alike bookings on one day", () => {
    const t = tripWithDates();
    for (let i = 0; i < 2; i++) {
      saveReservation(t.id, { kind: "flight", regionId: "mexico-cancun", provider: "Arajet", start: "2027-03-15" });
    }
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<TripDaysView tripId={t.id} />);
    expect(within(day(/Mar 15/)).getAllByText(/Arajet/)).toHaveLength(2);
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(/same key/);
    errors.mockRestore();
  });

  // Regression: overlapping stays gave the shared day to whichever stop was
  // listed first, not the one you're leaving.
  it("gives a day two stays share to the one that started first", () => {
    const t = createTrip("Overlap", {
      stops: [
        ["mexico-cancun", 1],
        ["dominicanrepublic-lasterrenas", 1],
      ],
      mode: "booked",
      bookedDates: [
        { start: "2027-03-15", end: "2027-03-17" },
        { start: "2027-03-12", end: "2027-03-16" },
      ],
    })!;
    render(<TripDaysView tripId={t.id} />);
    expect(day(/Mar 15/).getAttribute("aria-label")).toBe("Mon, Mar 15, Las Terrenas");
    expect(day(/Mar 16/).getAttribute("aria-label")).toBe("Tue, Mar 16, Cancún");
  });

  // Regression: one failed fetch hid the ideas until a full reload.
  it("asks for ideas again after a failed fetch", async () => {
    const t = createTrip("Retry", {
      stops: [["dominicanrepublic-puertoplata", 1]],
      mode: "booked",
      bookedDates: [{ start: "2027-03-12", end: "2027-03-14" }],
    })!;
    const sights = { sights: [{ name: "Fort San Felipe", type: "history", lat: 19.8, lng: -70.7, blurb: "" }] };
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 500 }))
      .mockResolvedValue(new Response(JSON.stringify(sights)));
    vi.stubGlobal("fetch", fetchMock);
    render(<TripDaysView tripId={t.id} />);
    const d = day(/Mar 12/);
    await act(async () => {
      fireEvent.click(within(d).getByText("+ Add a plan"));
    });
    expect(within(d).queryByText("+ Fort San Felipe")).toBeNull();
    fireEvent.click(within(d).getByText("Cancel"));
    await act(async () => {
      fireEvent.click(within(d).getByText("+ Add a plan"));
    });
    expect(within(d).getByText("+ Fort San Felipe")).toBeTruthy();
  });
});
