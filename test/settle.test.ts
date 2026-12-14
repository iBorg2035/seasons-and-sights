// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { balances, settleUp, shares, usesOf } from "@/lib/settle";
import {
  addTraveler,
  listAllTravelers,
  listTravelers,
  removeTraveler,
  restoreTraveler,
  travelerLabel,
  MAX_TRAVELERS,
  UNKNOWN_TRAVELER,
} from "@/lib/travelers";
import { listExpenses, saveExpense, EXPENSE_ENTITY } from "@/lib/expenses";
import { recordsKey } from "@/lib/trip-records";

const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);

describe("shares", () => {
  it("adds back up to exactly the amount, odd cents to the first people", () => {
    const s = shares(1000, ["a", "b", "c"]);
    expect([...s.values()]).toEqual([334, 333, 333]);
    expect(sum(s)).toBe(1000);
  });

  it("never loses a cent, whatever the amount and group", () => {
    for (const amount of [1, 2, 7, 99, 100, 101, 12345, 9_999_999]) {
      for (let n = 1; n <= 12; n++) {
        const ids = Array.from({ length: n }, (_, i) => `p${i}`);
        expect(sum(shares(amount, ids))).toBe(amount);
      }
    }
  });
});

describe("balances and settling up", () => {
  it("ignores expenses that aren't split", () => {
    expect(balances([{ amountCents: 5000 }]).size).toBe(0);
  });

  it("one dinner for three, paid by one", () => {
    const net = balances([{ amountCents: 9000, paidBy: "ana", splitAmong: ["ana", "ben", "cy"] }]);
    expect(Object.fromEntries(net)).toEqual({ ana: 6000, ben: -3000, cy: -3000 });
    expect(settleUp(net)).toEqual([
      { from: "ben", to: "ana", cents: 3000 },
      { from: "cy", to: "ana", cents: 3000 },
    ]);
  });

  it("nets out payments that cross", () => {
    const net = balances([
      { amountCents: 4000, paidBy: "ana", splitAmong: ["ana", "ben"] },
      { amountCents: 3000, paidBy: "ben", splitAmong: ["ana", "ben"] },
    ]);
    expect(settleUp(net)).toEqual([{ from: "ben", to: "ana", cents: 500 }]);
  });

  it("paying for someone else: they owe the whole thing", () => {
    const net = balances([{ amountCents: 1250, paidBy: "ana", splitAmong: ["ben"] }]);
    expect(settleUp(net)).toEqual([{ from: "ben", to: "ana", cents: 1250 }]);
  });

  it("balances always sum to zero, and settling clears every balance", () => {
    const expenses = [
      { amountCents: 10001, paidBy: "a", splitAmong: ["a", "b", "c"] },
      { amountCents: 777, paidBy: "b", splitAmong: ["c", "d"] },
      { amountCents: 4321, paidBy: "d", splitAmong: ["a", "b", "c", "d"] },
      { amountCents: 50, paidBy: "c", splitAmong: ["a"] },
    ];
    const net = balances(expenses);
    expect(sum(net)).toBe(0);
    const after = new Map(net);
    for (const t of settleUp(net)) {
      after.set(t.from, after.get(t.from)! + t.cents);
      after.set(t.to, after.get(t.to)! - t.cents);
    }
    expect([...after.values()].every((v) => v === 0)).toBe(true);
    expect(settleUp(net).length).toBeLessThanOrEqual(3);
  });

  it("gives the same answer whatever order the expenses come in", () => {
    const e = [
      { amountCents: 3000, paidBy: "a", splitAmong: ["a", "b", "c"] },
      { amountCents: 3000, paidBy: "b", splitAmong: ["a", "b", "c"] },
    ];
    expect(settleUp(balances(e))).toEqual(settleUp(balances([...e].reverse())));
  });

  it("counts how many expenses name someone", () => {
    const e = [
      { amountCents: 1, paidBy: "a", splitAmong: ["b"] },
      { amountCents: 1, paidBy: "b", splitAmong: ["b", "c"] },
      { amountCents: 1 },
    ];
    expect([usesOf("a", e), usesOf("b", e), usesOf("c", e), usesOf("z", e)]).toEqual([1, 2, 1, 0]);
  });
});

describe("travelers", () => {
  beforeEach(() => localStorage.clear());

  it("are kept per trip: adding on A leaves B clean, and A keeps them", () => {
    addTraveler("A", "Ana");
    expect(listTravelers("B")).toEqual([]);
    addTraveler("B", "Ben");
    expect(listTravelers("A").map((t) => t.name)).toEqual(["Ana"]);
  });

  it("keep the order they were added in", () => {
    addTraveler("t1", "Cy", 3);
    addTraveler("t1", "Ana", 5);
    addTraveler("t1", "Ben", 4);
    expect(listTravelers("t1").map((t) => t.name)).toEqual(["Cy", "Ben", "Ana"]);
  });

  it("refuses a blank name, a repeat in any case, and a 13th person", () => {
    expect(addTraveler("t1", "   ").ok).toBe(false);
    addTraveler("t1", "Ana");
    expect(addTraveler("t1", " ana ")).toEqual({ ok: false, error: "ana is already on this trip." });
    for (let i = 1; i < MAX_TRAVELERS; i++) addTraveler("t1", `P${i}`);
    expect(listTravelers("t1")).toHaveLength(MAX_TRAVELERS);
    expect(addTraveler("t1", "One more").ok).toBe(false);
  });

  it("can't be removed while an expense names them", () => {
    const r = addTraveler("t1", "Ana");
    if (!r.ok) throw new Error();
    expect(removeTraveler("t1", r.traveler.id, 2)).toEqual({
      ok: false,
      error: "They're on 2 expenses — change those first.",
    });
    expect(removeTraveler("t1", r.traveler.id, 0)).toEqual({ ok: true });
    expect(listTravelers("t1")).toEqual([]);
  });

  it("keep their name when removed, and come back as the same person", () => {
    const r = addTraveler("t1", "Cy", 1);
    if (!r.ok) throw new Error();
    removeTraveler("t1", r.traveler.id, 0, 2);
    expect(listTravelers("t1")).toEqual([]);
    expect(travelerLabel(r.traveler.id, listAllTravelers("t1"))).toBe("Cy (removed)");
    // Typing the name again restores them rather than making a stranger.
    const again = addTraveler("t1", "cy", 3);
    expect(again.ok && again.traveler.id).toBe(r.traveler.id);
    expect(travelerLabel(r.traveler.id, listAllTravelers("t1"))).toBe("Cy");
    expect(travelerLabel("nobody", listAllTravelers("t1"))).toBe(UNKNOWN_TRAVELER);
  });

  it("don't count removed people towards the limit", () => {
    for (let i = 0; i < MAX_TRAVELERS; i++) addTraveler("t1", `P${i}`);
    const [first] = listTravelers("t1");
    removeTraveler("t1", first.id, 0);
    expect(addTraveler("t1", "New").ok).toBe(true);
    // Full again: the removed person can't come back over the limit.
    expect(restoreTraveler("t1", first.id).ok).toBe(false);
  });
});

describe("split fields on an expense", () => {
  beforeEach(() => localStorage.clear());
  const base = { day: "2027-03-12", amountCents: 900, category: "food" as const };

  it("are saved together", () => {
    const e = saveExpense("t1", { ...base, paidBy: "a", splitAmong: ["a", "b"] });
    expect(e).toMatchObject({ paidBy: "a", splitAmong: ["a", "b"] });
    expect(listExpenses("t1")[0]).toMatchObject({ paidBy: "a", splitAmong: ["a", "b"] });
  });

  it("are refused half-filled, empty, or with someone twice", () => {
    expect(saveExpense("t1", { ...base, paidBy: "a" })).toBeNull();
    expect(saveExpense("t1", { ...base, splitAmong: ["a"] })).toBeNull();
    expect(saveExpense("t1", { ...base, paidBy: "a", splitAmong: [] })).toBeNull();
    expect(saveExpense("t1", { ...base, paidBy: "a", splitAmong: ["b", "b"] })).toBeNull();
  });

  it("a broken split read from storage leaves the expense, unsplit", () => {
    localStorage.setItem(
      recordsKey(EXPENSE_ENTITY, "t1"),
      JSON.stringify([{ id: "x", updatedAt: 1, ...base, paidBy: "a", splitAmong: "everyone" }])
    );
    const [e] = listExpenses("t1");
    expect(e.amountCents).toBe(900);
    expect(e.paidBy).toBeUndefined();
    expect(e.splitAmong).toBeUndefined();
  });
});
