// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import {
  applyBestOrder,
  bestOrder,
  compareItems,
  distanceKm,
  itemsOn,
  listPlan,
  mapLink,
  moveItem,
  normalizeTime,
  PLAN_ENTITY,
  routeKm,
  savePlanItem,
  type PlanItem,
} from "@/lib/day-plan";
import { recordsKey } from "@/lib/trip-records";

beforeEach(() => localStorage.clear());

const add = (title: string, extra: Partial<Parameters<typeof savePlanItem>[1]> = {}, trip = "t1") => {
  const r = savePlanItem(trip, { day: "2027-03-12", title, ...extra });
  if (!r.ok) throw new Error(r.error);
  return r.item;
};
const titles = (trip = "t1", day = "2027-03-12") => itemsOn(listPlan(trip), day).map((i) => i.title);

describe("saving a plan", () => {
  it("accepts a time in either form and stores it as HH:MM", () => {
    expect(normalizeTime("9:05")).toBe("09:05");
    expect(normalizeTime("23:59")).toBe("23:59");
    expect(normalizeTime("24:00")).toBeNull();
    expect(normalizeTime("9.30")).toBeNull();
    expect(add("Boat", { time: "7:30" }).time).toBe("07:30");
  });

  it("refuses a missing title, a bad time, and a day that doesn't exist", () => {
    expect(savePlanItem("t1", { day: "2027-03-12", title: "  " })).toMatchObject({ ok: false });
    expect(savePlanItem("t1", { day: "2027-03-12", title: "x", time: "25:00" })).toMatchObject({ ok: false });
    expect(savePlanItem("t1", { day: "2027-02-30", title: "x" })).toMatchObject({ ok: false });
  });

  it("puts timed plans first, by time, then the rest in the order added", () => {
    add("Wander the old town");
    add("Dinner", { time: "19:30" });
    add("Beach");
    add("Boat", { time: "08:00" });
    expect(titles()).toEqual(["Boat", "Dinner", "Wander the old town", "Beach"]);
  });

  it("keeps plans per trip: adding on A leaves B clean, and A keeps them", () => {
    add("Boat", {}, "A");
    expect(listPlan("B")).toEqual([]);
    add("Hike", {}, "B");
    expect(titles("A")).toEqual(["Boat"]);
  });

  it("an edit that moves a plan to another day puts it last there", () => {
    add("One", {}, "t1");
    const moving = savePlanItem("t1", { day: "2027-03-11", title: "Mover" });
    if (!moving.ok) throw new Error();
    savePlanItem("t1", { id: moving.item.id, day: "2027-03-12", title: "Mover" });
    expect(titles()).toEqual(["One", "Mover"]);
    expect(itemsOn(listPlan("t1"), "2027-03-11")).toEqual([]);
  });

  it("an edit on the same day keeps its place", () => {
    const a = add("A");
    add("B");
    savePlanItem("t1", { id: a.id, day: "2027-03-12", title: "A, renamed" });
    expect(titles()).toEqual(["A, renamed", "B"]);
  });

  it("drops unreadable rows and repairs half-broken ones from storage", () => {
    localStorage.setItem(
      recordsKey(PLAN_ENTITY, "t1"),
      JSON.stringify([
        { id: "a", updatedAt: 1, day: "someday", title: "x", order: 0 },
        { id: "b", updatedAt: 1, day: "2027-03-12", title: "", order: 0 },
        { id: "c", updatedAt: 1, day: "2027-03-12", title: "Kept", time: "noon", lat: 999, lng: 1, order: "x" },
      ])
    );
    const [only] = listPlan("t1");
    expect(listPlan("t1")).toHaveLength(1);
    expect(only).toMatchObject({ id: "c", title: "Kept", order: 0 });
    expect(only.time).toBeUndefined();
    expect(only.lat).toBeUndefined();
  });
});

describe("ordering a day", () => {
  it("moves an untimed plan up and down, and not past the ends", () => {
    const a = add("A");
    const b = add("B");
    add("C");
    expect(moveItem("t1", b.id, -1)).toHaveLength(2);
    expect(titles()).toEqual(["B", "A", "C"]);
    expect(moveItem("t1", b.id, -1)).toEqual([]);
    moveItem("t1", a.id, 1);
    expect(titles()).toEqual(["B", "C", "A"]);
  });

  it("doesn't move a timed plan — its time decides", () => {
    const t = add("Boat", { time: "08:00" });
    add("A");
    expect(moveItem("t1", t.id, 1)).toEqual([]);
  });

  // Three places on a line: 0, 10 and 1 km east. Visiting them as added
  // doubles back; nearest-first doesn't.
  const at = (km: number) => ({ lat: 0, lng: km / 111.32 });

  it("best order walks nearest-first from where the day starts", () => {
    add("Start", at(0));
    add("Far", at(10));
    add("Near", at(1));
    add("Somewhere unmapped");
    const before = routeKm(itemsOn(listPlan("t1"), "2027-03-12"));
    applyBestOrder("t1", "2027-03-12");
    expect(titles()).toEqual(["Start", "Near", "Far", "Somewhere unmapped"]);
    expect(routeKm(itemsOn(listPlan("t1"), "2027-03-12"))).toBeLessThan(before);
  });

  it("leaves fewer than three places as they are", () => {
    const items = [
      { id: "a", order: 0, ...at(0) },
      { id: "b", order: 1, ...at(10) },
    ].map((i) => ({ ...i, day: "2027-03-12", title: i.id, updatedAt: 1 })) as PlanItem[];
    expect(bestOrder(items)).toEqual(["a", "b"]);
  });

  it("measures distance on the globe", () => {
    expect(distanceKm({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111.2, 0);
  });

  it("orders by time before order, whatever the stored order says", () => {
    const base = { day: "2027-03-12", title: "x", updatedAt: 1 };
    expect(compareItems({ ...base, id: "a", order: 0 }, { ...base, id: "b", order: 5, time: "10:00" })).toBeGreaterThan(0);
  });
});

describe("map links", () => {
  it("links a place, and nothing without one", () => {
    expect(mapLink({ title: "x", lat: 19.3, lng: -69.5 })).toBe(
      "https://www.google.com/maps/search/?api=1&query=19.3,-69.5"
    );
    expect(mapLink({ title: "x" })).toBeNull();
  });
});
