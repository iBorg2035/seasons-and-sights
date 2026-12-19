// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createTrip, setStopDates, updateTrip } from "@/lib/saved-trips";
import { listPlan, removePlanItem, savePlanItem } from "@/lib/day-plan";
import { TRIP_RECORDS_EVENT } from "@/lib/trip-records";

// Bug: one plan is edited at a time, and one added at a time, so opening
// another closed the first, and whatever had been changed or typed in it was
// gone. Now it asks first, if there's anything to lose.
//
// Bug: a plan moved while it was being edited, by another device or by the
// trip's dates, had its form drawn again in its new place, starting over:
// what had been typed was gone, without a word. Now the form carries on.
//
// Review finding: carrying on, it held on to the day and everything else it
// opened with, so saving put back the other device's move and changes. And,
// older, a form left open never took in changes made elsewhere, so saving
// undid them. Now what's changed here stays, and the rest follows the plan.
//
// Bug: carrying on, the form lost focus: drawn anew, its field was a new
// one, and typing went nowhere until it was clicked. Now focus goes to it,
// with the text that was selected.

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
// As another device does it: the change lands in storage, then the page is told.
const elsewhere = (change: () => void) =>
  act(() => {
    change();
    window.dispatchEvent(new Event(TRIP_RECORDS_EVENT));
  });
/** The trip's three days, from `start`, as set on another device or tab. */
const tripFrom = (tripId: string, start: string, end: string) =>
  act(() => {
    updateTrip(tripId, (t) => setStopDates(t, 0, { start, end }));
  });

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

describe("a plan moved while it's being edited", () => {
  it("keeps what's typed when another device moves it to another day", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const trip = planned();
    const beach = listPlan(trip.id).find((i) => i.title === "Beach")!;
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    type(plan(), "Beach at 4");
    type(screen.getByLabelText("Note"), "Bring cash");

    elsewhere(() => savePlanItem(trip.id, { ...beach, day: "2027-03-13" }));
    expect(within(day(/Mar 12/)).queryByLabelText("What's the plan")).toBeNull();
    expect(plan(day(/Mar 13/)).value).toBe("Beach at 4");
    expect((within(day(/Mar 13/)).getByLabelText("Note") as HTMLInputElement).value).toBe(
      "Bring cash"
    );
    // Still changed, so still asked about.
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(plan().value).toBe("Beach at 4");
  });

  it("keeps the time and map pin changed here, and takes the day it was moved to", () => {
    const trip = planned();
    const falls = listPlan(trip.id).find((i) => i.title === "El Limón waterfall")!;
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    type(screen.getByLabelText("Time (optional)"), "09:00");
    fireEvent.click(screen.getByLabelText("Remove the map pin"));

    elsewhere(() => savePlanItem(trip.id, { ...falls, day: "2027-03-14" }));
    const form = day(/Mar 14/);
    expect((within(form).getByLabelText("Time (optional)") as HTMLInputElement).value).toBe("09:00");
    expect((within(form).getByLabelText("Day") as HTMLSelectElement).value).toBe("2027-03-14");
    expect(within(form).queryByText(/On the map as/)).toBeNull();

    fireEvent.click(within(form).getByText("Save"));
    expect(listPlan(trip.id).find((i) => i.id === falls.id)).toMatchObject({
      day: "2027-03-14",
      time: "09:00",
    });
  });

  it("keeps a day picked here over the one it was moved to elsewhere", () => {
    const trip = planned();
    const beach = listPlan(trip.id).find((i) => i.title === "Beach")!;
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    type(screen.getByLabelText("Day"), "2027-03-14");

    elsewhere(() => savePlanItem(trip.id, { ...beach, day: "2027-03-13" }));
    const form = day(/Mar 13/);
    expect((within(form).getByLabelText("Day") as HTMLSelectElement).value).toBe("2027-03-14");
    fireEvent.click(within(form).getByText("Save"));
    expect(listPlan(trip.id).find((i) => i.id === beach.id)!.day).toBe("2027-03-14");
  });

  it("doesn't ask about a plan that was only moved elsewhere", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const trip = planned();
    const beach = listPlan(trip.id).find((i) => i.title === "Beach")!;
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    elsewhere(() => savePlanItem(trip.id, { ...beach, day: "2027-03-13" }));
    expect(plan(day(/Mar 13/)).value).toBe("Beach");
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    expect(confirm).not.toHaveBeenCalled();
    expect(plan().value).toBe("El Limón waterfall");
  });

  // Review finding: told to discard one plan's changes and open another, it
  // kept them in case that form came back, until the other's form took the
  // place. With the other plan gone that same moment, they came back.
  it("doesn't bring back changes discarded for a plan gone the same moment", () => {
    const trip = planned();
    const falls = listPlan(trip.id).find((i) => i.title === "El Limón waterfall")!;
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    type(plan(), "Beach at 4");
    vi.spyOn(window, "confirm").mockImplementation(() => {
      // A sync deleting it lands as the switch is confirmed.
      removePlanItem(trip.id, falls.id);
      window.dispatchEvent(new Event(TRIP_RECORDS_EVENT));
      return true;
    });
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    expect(screen.queryByLabelText("What's the plan")).toBeNull();
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    expect(plan().value).toBe("Beach");
  });

  it("keeps what's typed when the trip's dates leave it out, and take it back in", () => {
    const trip = planned();
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    type(plan(), "Beach at 4");
    const outside = () => screen.getByRole("region", { name: "Plans outside the trip's dates" });

    tripFrom(trip.id, "2027-03-13", "2027-03-16");
    expect(plan(outside()).value).toBe("Beach at 4");
    tripFrom(trip.id, "2027-03-12", "2027-03-15");
    expect(plan(day(/Mar 12/)).value).toBe("Beach at 4");

    // Closed, it's over: the next edit starts from the plan as stored.
    tripFrom(trip.id, "2027-03-13", "2027-03-16");
    fireEvent.click(within(outside()).getByText("Cancel"));
    fireEvent.click(screen.getByLabelText("Move Beach"));
    expect(plan(outside()).value).toBe("Beach");
  });

  it("starts the plan's next edit from what's stored, once that one is closed", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const trip = planned();
    const beach = listPlan(trip.id).find((i) => i.title === "Beach")!;
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    type(plan(), "Beach at 4");
    elsewhere(() => savePlanItem(trip.id, { ...beach, day: "2027-03-13" }));
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    expect(plan().value).toBe("Beach");

    type(plan(), "Beach at 5");
    fireEvent.click(screen.getByText("Save"));
    fireEvent.click(screen.getByLabelText("Edit Beach at 5"));
    expect(plan().value).toBe("Beach at 5");
    // Opened afresh, so nothing in it is a change.
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    expect(confirm).not.toHaveBeenCalled();
    expect(plan().value).toBe("El Limón waterfall");
  });
});

describe("focus in a plan's form, as the plan moves", () => {
  it("stays in the field, with what was selected, when another device moves it to another day", () => {
    const trip = planned();
    const beach = listPlan(trip.id).find((i) => i.title === "Beach")!;
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    type(plan(), "Beach at 4");
    plan().focus();
    plan().setSelectionRange(6, 8);

    elsewhere(() => savePlanItem(trip.id, { ...beach, day: "2027-03-13" }));
    const moved = plan(day(/Mar 13/));
    expect(document.activeElement).toBe(moved);
    expect([moved.selectionStart, moved.selectionEnd]).toEqual([6, 8]);
    // And what's typed next goes into it, as typed: the caret isn't put back.
    type(document.activeElement!, "Beach at 5");
    expect(moved.value).toBe("Beach at 5");
    expect(moved.selectionStart).toBe("Beach at 5".length);
  });

  it("stays in the field as the trip's dates leave the plan out, and take it back in", () => {
    const trip = planned();
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    const note = () => screen.getByLabelText("Note") as HTMLInputElement;
    const outside = () => screen.getByRole("region", { name: "Plans outside the trip's dates" });
    type(note(), "Bring cash");
    note().focus();

    tripFrom(trip.id, "2027-03-13", "2027-03-16");
    expect(document.activeElement).toBe(within(outside()).getByLabelText("Note"));
    tripFrom(trip.id, "2027-03-12", "2027-03-15");
    expect(document.activeElement).toBe(within(day(/Mar 12/)).getByLabelText("Note"));
  });

  // Review finding, checked: moved later in its own day, the plan's form
  // stays the same one, and React moves it in the page. A browser takes focus
  // off a field moved that way; React gives it back.
  it("stays in the field, with what was selected, when it moves later in its own day", () => {
    // jsdom keeps focus in a field moved in the page, so here it's taken off
    // as a browser does.
    for (const method of ["insertBefore", "appendChild"] as const) {
      const real = Node.prototype[method] as (this: Node, ...args: Node[]) => Node;
      vi.spyOn(Node.prototype, method).mockImplementation(function (this: Node, ...args: Node[]) {
        const active = document.activeElement;
        if (active instanceof HTMLElement && args[0].isConnected && args[0].contains(active)) {
          active.blur();
        }
        return real.apply(this, args);
      } as never);
    }
    const trip = planned((id) => {
      savePlanItem(id, { day: "2027-03-12", time: "09:00", title: "Breakfast" });
      savePlanItem(id, { day: "2027-03-12", time: "10:00", title: "Kayaks" });
    });
    const kayaks = listPlan(trip.id).find((i) => i.title === "Kayaks")!;
    fireEvent.click(screen.getByLabelText("Edit Breakfast"));
    plan().focus();
    plan().setSelectionRange(2, 5);

    elsewhere(() => savePlanItem(trip.id, { ...kayaks, time: "08:00" }));
    const rows = within(day(/Mar 12/)).getAllByRole("listitem");
    expect(rows.map((li) => li.textContent?.match(/Kayaks|Beach/)?.[0] ?? "form")).toEqual([
      "Kayaks",
      "form",
      "Beach",
    ]);
    expect(document.activeElement).toBe(plan());
    expect([plan().selectionStart, plan().selectionEnd]).toEqual([2, 5]);
  });

  it.each([
    ["the day", () => screen.getByLabelText("Day")],
    ["the time, with no text to select", () => screen.getByLabelText("Time (optional)")],
    ["the map pin's remove button", () => screen.getByLabelText("Remove the map pin")],
    ["Save", () => screen.getByText("Save")],
    ["Cancel", () => screen.getByText("Cancel")],
  ])("stays on %s", (_, get) => {
    const trip = planned();
    const falls = listPlan(trip.id).find((i) => i.title === "El Limón waterfall")!;
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    get().focus();

    elsewhere(() => savePlanItem(trip.id, { ...falls, day: "2027-03-14" }));
    expect(document.activeElement).toBe(get());
    expect(day(/Mar 14/).contains(document.activeElement)).toBe(true);
  });

  it("stays where it was moved to, out of the form, even into another plan's", () => {
    const trip = planned();
    const beach = listPlan(trip.id).find((i) => i.title === "Beach")!;
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    plan().focus();
    fireEvent.click(screen.getByLabelText(/^Add a plan for .*Mar 14/));
    const adding = plan(day(/Mar 14/));
    adding.focus();

    elsewhere(() => savePlanItem(trip.id, { ...beach, day: "2027-03-13" }));
    expect(document.activeElement).toBe(adding);
  });

  it("isn't put back in a form opened afresh", () => {
    const trip = planned();
    const beach = listPlan(trip.id).find((i) => i.title === "Beach")!;
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    plan().focus();
    fireEvent.click(screen.getByText("Cancel"));
    elsewhere(() => savePlanItem(trip.id, { ...beach, day: "2027-03-13" }));
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    expect(document.activeElement).not.toBe(plan());
  });
});

describe("a plan changed elsewhere while it's being edited", () => {
  it("takes in changes to what hasn't been changed here, so Save keeps them", () => {
    const trip = planned();
    const falls = listPlan(trip.id).find((i) => i.title === "El Limón waterfall")!;
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    type(screen.getByLabelText("Note"), "Bring cash");

    elsewhere(() =>
      savePlanItem(trip.id, {
        ...falls,
        title: "Limón falls",
        time: "10:00",
        lat: undefined,
        lng: undefined,
        place: undefined,
      })
    );
    expect(plan().value).toBe("Limón falls");
    expect((screen.getByLabelText("Time (optional)") as HTMLInputElement).value).toBe("10:00");
    expect(screen.queryByText(/On the map as/)).toBeNull();
    expect((screen.getByLabelText("Note") as HTMLInputElement).value).toBe("Bring cash");

    fireEvent.click(screen.getByText("Save"));
    const saved = listPlan(trip.id).find((i) => i.id === falls.id)!;
    expect(saved).toMatchObject({ title: "Limón falls", time: "10:00", note: "Bring cash" });
    expect(saved.lat).toBeUndefined();
  });

  it("keeps what's typed here over a change elsewhere to the same field", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const trip = planned();
    const beach = listPlan(trip.id).find((i) => i.title === "Beach")!;
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    type(plan(), "Beach at 4");

    elsewhere(() => savePlanItem(trip.id, { ...beach, title: "Beach club" }));
    expect(plan().value).toBe("Beach at 4");
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    expect(confirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Save"));
    expect(listPlan(trip.id).find((i) => i.id === beach.id)!.title).toBe("Beach at 4");
  });

  // Review finding: merged field by field, a title changed here could be
  // saved with a pin picked elsewhere for another place.
  it("keeps the map pin a title changed here names, over one picked elsewhere", () => {
    const trip = planned();
    const falls = listPlan(trip.id).find((i) => i.title === "El Limón waterfall")!;
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    type(plan(), "El Limón waterfall at 9");

    elsewhere(() =>
      savePlanItem(trip.id, {
        ...falls,
        title: "Playa Rincón",
        lat: 19.03,
        lng: -69.21,
        place: "Playa Rincón",
      })
    );
    expect(plan().value).toBe("El Limón waterfall at 9");
    expect(screen.getByText(/On the map as/).textContent).toMatch(/El Limón waterfall/);
    fireEvent.click(screen.getByText("Save"));
    expect(listPlan(trip.id).find((i) => i.id === falls.id)).toMatchObject({
      title: "El Limón waterfall at 9",
      lat: 19.28,
      lng: -69.44,
      place: "El Limón waterfall",
    });
  });

  it("takes a pin moved elsewhere that the title changed here still names", () => {
    const trip = planned();
    const falls = listPlan(trip.id).find((i) => i.title === "El Limón waterfall")!;
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    type(plan(), "El Limón waterfall at 9");
    elsewhere(() => savePlanItem(trip.id, { ...falls, lat: 19.3, lng: -69.45 }));
    fireEvent.click(screen.getByText("Save"));
    expect(listPlan(trip.id).find((i) => i.id === falls.id)).toMatchObject({
      title: "El Limón waterfall at 9",
      lat: 19.3,
      lng: -69.45,
    });
  });

  it("takes a pin changed elsewhere when the title wasn't changed here", () => {
    const trip = planned();
    const falls = listPlan(trip.id).find((i) => i.title === "El Limón waterfall")!;
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    type(screen.getByLabelText("Note"), "Bring cash");
    elsewhere(() =>
      savePlanItem(trip.id, { ...falls, lat: 19.03, lng: -69.21, place: "Playa Rincón" })
    );
    expect(screen.getByText(/On the map as/).textContent).toMatch(/Playa Rincón/);
  });

  it("doesn't ask once what's typed here has been saved elsewhere too", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const trip = planned();
    const beach = listPlan(trip.id).find((i) => i.title === "Beach")!;
    fireEvent.click(screen.getByLabelText("Edit Beach"));
    type(screen.getByLabelText("Note"), "Bring cash");
    elsewhere(() => savePlanItem(trip.id, { ...beach, note: "Bring cash" }));
    fireEvent.click(screen.getByLabelText("Edit El Limón waterfall"));
    expect(confirm).not.toHaveBeenCalled();
    expect(plan().value).toBe("El Limón waterfall");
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
