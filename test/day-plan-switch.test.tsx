// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createTrip } from "@/lib/saved-trips";
import { listPlan, removePlanItem, savePlanItem } from "@/lib/day-plan";
import { TRIP_RECORDS_EVENT } from "@/lib/trip-records";

// Bug: one plan is edited at a time, and one added at a time, so opening
// another closed the first, and whatever had been changed or typed in it was
// gone. Now it asks first, if there's anything to lose.

vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/lib/supabase/trip-records", () => ({
  syncRecords: vi.fn(async () => []),
  mirrorRecord: vi.fn(async () => true),
}));

import { TripDaysView } from "@/components/TripDaysView";

/** Three days in Las Terrenas, with the beach planned on the first and the
 *  waterfall, on the map, on the second; and `more`. */
function planned(more?: (tripId: string) => void) {
  const trip = createTrip("Caribbean", {
    stops: [["dominicanrepublic-lasterrenas", 1]],
    mode: "booked",
    bookedDates: [{ start: "2027-03-12", end: "2027-03-15" }],
  })!;
  savePlanItem(trip.id, { day: "2027-03-12", title: "Beach" });
  savePlanItem(trip.id, {
    day: "2027-03-13",
    title: "El Limón waterfall",
    lat: 19.28,
    lng: -69.44,
    place: "El Limón waterfall",
  });
  more?.(trip.id);
  render(<TripDaysView tripId={trip.id} />);
  return trip;
}

const day = (label: RegExp) => screen.getByRole("listitem", { name: label });
const plan = (within_: HTMLElement = document.body) =>
  within(within_).getByLabelText("What's the plan") as HTMLInputElement;
const type = (element: Element, value: string) => fireEvent.change(element, { target: { value } });

beforeEach(() => {
  localStorage.clear();
  // The sights a new plan's form offers as ideas aren't tested here: left
  // loading, they can't arrive after a test's last step.
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("editing a plan, then another", () => {
  it("asks before dropping the changes made to the first, and keeps them if told no", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const trip = planned();
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    type(plan(), "Beach at 4");

    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    expect(confirm).toHaveBeenCalledWith("Discard your unsaved changes to the plan you're editing?");
    expect(plan().value).toBe("Beach at 4");

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    expect(plan().value).toBe("El Limón waterfall");
    expect(listPlan(trip.id).map((i) => i.title).sort()).toEqual(["Beach", "El Limón waterfall"]);
  });

  it.each([
    ["day", () => type(screen.getByLabelText("Day"), "2027-03-14")],
    ["time", () => type(screen.getByLabelText("Time (optional)"), "15:00")],
    ["note", () => type(screen.getByLabelText("Note"), "Bring cash")],
    ["map pin", () => fireEvent.click(screen.getByLabelText("Remove the map pin"))],
  ])("counts a changed %s as a change", (_, change) => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    planned();
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    change();
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(plan().value).toBe("El Limón waterfall");
  });

  it("switches without asking when nothing was changed, or a change was undone", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    planned();
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    expect(plan().value).toBe("El Limón waterfall");
    type(screen.getByLabelText("Note"), "Bring cash");
    type(screen.getByLabelText("Note"), "");
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    expect(plan().value).toBe("Beach");
    expect(confirm).not.toHaveBeenCalled();
  });

  // As another device does it: the change lands in storage, then the page is told.
  const elsewhere = (change: () => void) =>
    act(() => {
      change();
      window.dispatchEvent(new Event(TRIP_RECORDS_EVENT));
    });

  it("doesn't count a change synced from elsewhere as one made here", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const trip = planned();
    const beach = listPlan(trip.id).find((i) => i.title === "Beach")!;
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    elsewhere(() => savePlanItem(trip.id, { ...beach, note: "Bring cash" }));
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    expect(plan().value).toBe("El Limón waterfall");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("doesn't ask about a plan deleted elsewhere while it was being edited", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const trip = planned();
    const beach = listPlan(trip.id).find((i) => i.title === "Beach")!;
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    type(plan(), "Beach at 4");
    elsewhere(() => removePlanItem(trip.id, beach.id));
    expect(screen.queryByLabelText("What's the plan")).toBeNull();
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    expect(plan().value).toBe("El Limón waterfall");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("doesn't ask once the first is saved or cancelled", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const trip = planned();
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    type(plan(), "Beach at 4");
    fireEvent.click(screen.getByText("Save"));
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    type(plan(), "Waterfall hike");
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(screen.getByLabelText("Edit Beach at 4"));
    expect(plan().value).toBe("Beach at 4");
    expect(confirm).not.toHaveBeenCalled();
    expect(listPlan(trip.id).map((i) => i.title).sort()).toEqual(["Beach at 4", "El Limón waterfall"]);
  });
});

describe("moving a plan the trip's dates left behind", () => {
  it("asks the same way, going to it from another plan's edit and back", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    planned((id) => savePlanItem(id, { day: "2027-03-20", title: "Sunset cruise" }));
    fireEvent.click(screen.getByLabelText("Move Sunset cruise"));
    type(plan(), "Sunset cruise at 6");
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(plan().value).toBe("Sunset cruise at 6");

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    type(plan(), "Beach at 4");
    confirm.mockReturnValue(false);
    fireEvent.click(screen.getByLabelText("Move Sunset cruise"));
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(plan().value).toBe("Beach at 4");
  });
});

describe("adding a plan, then one for another day", () => {
  it("asks before dropping what was typed for the first, and keeps it if told no", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    planned();
    fireEvent.click(within(day(/Mar 12/)).getByText("+ Add a plan"));
    type(plan(day(/Mar 12/)), "Snorkelling");

    fireEvent.click(within(day(/Mar 14/)).getByText("+ Add a plan"));
    expect(confirm).toHaveBeenCalledWith("Discard the plan you were adding for Fri, Mar 12?");
    expect(plan(day(/Mar 12/)).value).toBe("Snorkelling");

    confirm.mockReturnValue(true);
    fireEvent.click(within(day(/Mar 14/)).getByText("+ Add a plan"));
    expect(within(day(/Mar 12/)).queryByLabelText("What's the plan")).toBeNull();
    expect(plan(day(/Mar 14/)).value).toBe("");
  });

  it("doesn't ask with nothing typed, or once what was typed is added", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const trip = planned();
    fireEvent.click(within(day(/Mar 12/)).getByText("+ Add a plan"));
    fireEvent.click(within(day(/Mar 13/)).getByText("+ Add a plan"));
    type(plan(day(/Mar 13/)), "Cooking class");
    fireEvent.click(within(day(/Mar 13/)).getByText("Add to this day"));
    fireEvent.click(within(day(/Mar 14/)).getByText("+ Add a plan"));
    expect(plan(day(/Mar 14/)).value).toBe("");
    expect(confirm).not.toHaveBeenCalled();
    expect(listPlan(trip.id).map((i) => i.title)).toContain("Cooking class");
  });

  it("leaves a plan being added alone while another is edited", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    planned();
    fireEvent.click(within(day(/Mar 14/)).getByText("+ Add a plan"));
    type(plan(day(/Mar 14/)), "Snorkelling");
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    expect(plan(day(/Mar 14/)).value).toBe("Snorkelling");
    expect(plan(day(/Mar 12/)).value).toBe("Beach");
    expect(confirm).not.toHaveBeenCalled();
  });
});
