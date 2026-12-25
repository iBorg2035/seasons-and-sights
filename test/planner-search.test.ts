import { describe, it, expect } from "vitest";
import { planItinerary, seasonFitScore, WEEK_MONTHS, type PlannerStop } from "@/lib/season";
import { REGIONS_SLIM, type SlimRegion } from "@/data/regions-slim";

/**
 * Up to 8 stops, the planner tries every order. It used to redo the date
 * arithmetic for all 40,320 of them, several times per redraw: opening an
 * 8-stop trip froze the page for about 3 seconds, and so did each letter typed
 * into its name. Sharing that work must not change a single saved trip's plan.
 */

type Stop = PlannerStop<SlimRegion>;

// ── The search this replaced, kept as the answer to check against ──

function advance(from: Date, months: number): Date {
  const whole = Math.floor(months);
  const days = Math.round((months - whole) * 30);
  const next = new Date(from);
  if (whole) {
    const day = next.getDate();
    next.setMonth(next.getMonth() + whole);
    if (next.getDate() !== day) next.setDate(0);
  }
  if (days) next.setDate(next.getDate() + days);
  return next;
}

function monthsBetween(start: Date, end: Date): number[] {
  const out: number[] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
  const last = new Date(end.getFullYear(), end.getMonth(), 1);
  while (cursor <= last) {
    if (cursor.getTime() === last.getTime() && end.getDate() === 1) break;
    out.push(cursor.getMonth() + 1);
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return out;
}

function permutations(items: number[]): number[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest])
  );
}

function everyOrder(stops: Stop[], startMonth: number) {
  let best: { id: string; months: number[]; fit: number }[] = [];
  let bestTotal = -Infinity;
  for (const order of permutations(stops.map((_, i) => i))) {
    let cursor = new Date(2001, startMonth - 1, 1);
    let total = 0;
    const legs = order.map((i) => {
      const { region, durationMonths } = stops[i];
      const end = advance(cursor, durationMonths);
      const months = monthsBetween(cursor, end);
      const fit = months.length
        ? months.reduce((sum, m) => sum + seasonFitScore(region, m), 0) / months.length
        : 0;
      total += fit;
      cursor = end;
      return { id: region.id, months, fit };
    });
    if (total > bestTotal) {
      bestTotal = total;
      best = legs;
    }
  }
  return best;
}

/** Repeatable "random" numbers in [0, 1), so a failure can be run again. */
function seeded(seed: number) {
  return () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x80000000;
}

const LENGTHS = [WEEK_MONTHS, WEEK_MONTHS * 2, 0.5, 1, 2, 3];

function randomTrip(random: () => number, size: number): Stop[] {
  const pool = [...REGIONS_SLIM];
  return Array.from({ length: size }, () => ({
    region: pool.splice(Math.floor(random() * pool.length), 1)[0],
    durationMonths: LENGTHS[Math.floor(random() * LENGTHS.length)],
  }));
}

describe("the order the planner picks", () => {
  it("is exactly what trying every order picked, ties included", () => {
    const random = seeded(7);
    for (let k = 0; k < 300; k++) {
      const stops = randomTrip(random, 1 + (k % 6));
      const start = 1 + Math.floor(random() * 12);
      const legs = planItinerary(stops, start);
      expect(
        legs.map((l) => ({ id: l.region.id, months: l.months, fit: l.fit })),
        `trip ${k}: ${stops.map((s) => `${s.region.id}×${s.durationMonths}`).join(", ")} from month ${start}`
      ).toEqual(everyOrder(stops, start));
    }
  });

  it("is the same for a full 8 stops", () => {
    const stops = randomTrip(seeded(11), 8);
    const legs = planItinerary(stops, 11);
    expect(legs.map((l) => ({ id: l.region.id, months: l.months, fit: l.fit }))).toEqual(
      everyOrder(stops, 11)
    );
  });

  it("keeps the order given when no order is better", () => {
    // One place five times over: every order scores the same.
    const [region] = REGIONS_SLIM;
    const stops = ["a", "b", "c", "d", "e"].map((id) => ({
      region: { ...region, id },
      durationMonths: 1,
    }));
    expect(planItinerary(stops, 3).map((l) => l.region.id)).toEqual(["a", "b", "c", "d", "e"]);
  });
});

describe("the work the planner does", () => {
  // Counted, not timed, so a slow machine can't fail it.
  it("looks up the weather a few hundred times for 8 stops, not hundreds of thousands", () => {
    let lookups = 0;
    const stops = randomTrip(seeded(3), 8).map(({ region }) => ({
      region: new Proxy(region, {
        get(target, key, receiver) {
          if (key === "months") lookups++;
          return Reflect.get(target, key, receiver);
        },
      }),
      durationMonths: 1,
    }));
    planItinerary(stops, 11);
    expect(lookups).toBeGreaterThan(0);
    expect(lookups).toBeLessThan(1000);
  });
});
