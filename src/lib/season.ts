import type { Region, Season, MonthClimate, CrowdLevel, MonthlyClimate, SightType } from "@/types";

/** Minimal region shape needed by the planner and season helpers. */
export type ClimateRegion = { months: MonthlyClimate };

/** Normalize any integer to a 1-12 month, wrapping across the year. */
export function wrapMonth(month: number): number {
  return ((((month - 1) % 12) + 12) % 12) + 1;
}

export const MONTH_NAMES = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

export const MONTH_NAMES_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

/** Display metadata for each season, reused across badges, strips, and legends. */
export const SEASON_META: Record<
  Season,
  { label: string; short: string; letter: string; tone: string; dot: string; chip: string }
> = {
  dry: {
    label: "Dry season",
    short: "Dry",
    letter: "D",
    tone: "text-amber-700",
    dot: "bg-amber-500",
    chip: "bg-amber-100 text-amber-800 border-amber-200",
  },
  wet: {
    label: "Wet season",
    short: "Wet",
    letter: "W",
    tone: "text-sky-700",
    dot: "bg-sky-500",
    chip: "bg-sky-100 text-sky-800 border-sky-200",
  },
  shoulder: {
    label: "Shoulder season",
    short: "Shoulder",
    letter: "S",
    tone: "text-emerald-700",
    dot: "bg-emerald-500",
    chip: "bg-emerald-100 text-emerald-800 border-emerald-200",
  },
};

/** Display metadata for each crowd/price level. */
export const CROWD_META: Record<
  CrowdLevel,
  { label: string; short: string; letter: string; dot: string; chip: string }
> = {
  high: {
    label: "Busy & pricey",
    short: "Peak",
    letter: "$$$",
    dot: "bg-rose-500",
    chip: "bg-rose-100 text-rose-800 border-rose-200",
  },
  mid: {
    label: "Moderate",
    short: "Mid",
    letter: "$$",
    dot: "bg-violet-400",
    chip: "bg-violet-100 text-violet-800 border-violet-200",
  },
  low: {
    label: "Quiet & cheap",
    short: "Low",
    letter: "$",
    dot: "bg-teal-500",
    chip: "bg-teal-100 text-teal-800 border-teal-200",
  },
};

/** Display metadata for each sight type — same taxonomy/emoji as the Explore
 *  filter, reused for the trip-level "travel interests" picker. */
export const SIGHT_TYPE_META: Record<SightType, { label: string }> = {
  beach: { label: "🏖️ Beach" },
  nature: { label: "🏔️ Nature" },
  wildlife: { label: "🦜 Wildlife" },
  culture: { label: "🏛️ Culture" },
  city: { label: "🏙️ City" },
};

const CROWD_BY_SEASON: Record<Season, CrowdLevel> = {
  dry: "high",
  shoulder: "mid",
  wet: "low",
};

/**
 * Crowd/price level for a month: the region's explicit override if set,
 * otherwise derived from the season (dry→busy, shoulder→moderate, wet→quiet).
 */
export function crowdForMonth(region: ClimateRegion, month: number): CrowdLevel {
  const entry = region.months[month];
  return entry?.crowd ?? CROWD_BY_SEASON[entry?.season ?? "shoulder"];
}

/** 1-based month (1=Jan) for a Date, defaulting to now. */
export function monthOf(date: Date = new Date()): number {
  return date.getMonth() + 1;
}

/** The climate entry for a given month (1-12). */
export function climateForMonth(region: ClimateRegion, month: number): MonthClimate {
  return region.months[month] ?? { season: "shoulder" };
}

/** 0-100 desirability score for visiting a region in a given month. */
export function seasonFitScore(region: ClimateRegion, month: number): number {
  switch (climateForMonth(region, month).season) {
    case "dry":
      return 100;
    case "shoulder":
      return 60;
    case "wet":
      return 20;
  }
}

/**
 * Contiguous runs of months matching `seasons`, treating the calendar as a
 * circle so ranges like Nov-Apr are returned as one run. Each run is a list of
 * 1-based month numbers in order.
 */
function contiguousRuns(region: ClimateRegion, seasons: Season[]): number[][] {
  const matches = (m: number) =>
    seasons.includes(climateForMonth(region, m).season);

  // If every month qualifies, it's a single year-round run.
  if ([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].every(matches)) {
    return [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]];
  }

  const runs: number[][] = [];
  let current: number[] = [];
  // Walk twice around the circle so a wrap-around run is captured intact.
  for (let i = 0; i < 24; i++) {
    const month = (i % 12) + 1;
    if (matches(month)) {
      current.push(month);
    } else if (current.length) {
      runs.push(current);
      current = [];
    }
  }
  if (current.length) runs.push(current);

  // De-duplicate runs produced by the double pass (a wrap-around run shows up
  // as the longest; shorter duplicates of the same months are dropped).
  const seen = new Set<string>();
  const unique: number[][] = [];
  for (const run of runs.sort((a, b) => b.length - a.length)) {
    const key = [...run].sort((a, b) => a - b).join(",");
    if (seen.has(key)) continue;
    // Skip a run whose months are a subset of one we already kept.
    if (unique.some((u) => run.every((m) => u.includes(m)))) continue;
    seen.add(key);
    unique.push(run.slice(0, 12));
  }
  return unique;
}

function formatRun(run: number[]): string {
  if (run.length >= 12) return "Year-round";
  if (run.length === 1) return MONTH_NAMES[run[0] - 1];
  return `${MONTH_NAMES[run[0] - 1]}–${MONTH_NAMES[run[run.length - 1] - 1]}`;
}

/** Human-readable best window(s) to visit, e.g. "Nov–Apr" or "May–Sep, Dec". */
export function bestMonths(region: ClimateRegion): string {
  const dryRuns = contiguousRuns(region, ["dry"]);
  const runs = dryRuns.length
    ? dryRuns
    : contiguousRuns(region, ["dry", "shoulder"]);
  if (!runs.length) return "No clear dry season";
  return runs
    .sort((a, b) => b.length - a.length)
    .slice(0, 2)
    .map(formatRun)
    .join(", ");
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function toISODate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Format a Date as a local "YYYY-MM-DD" day. Inverse of parseDay. */
export function formatDay(d: Date): string {
  return toISODate(d);
}

export interface ItineraryLeg<R extends ClimateRegion = Region> {
  region: R;
  /** 0-based order in the trip. */
  position: number;
  /** 1-based months of this stay (consecutive, may wrap the year). Empty for
   *  a booked stop that hasn't been dated yet. */
  months: number[];
  /** Average season fit (0-100) across the stay's months. */
  fit: number;
  /**
   * Days of stay. Booked legs carry the real calendar count; planning legs
   * carry the nominal `durationMonths × 30`, which is exactly what
   * estimateLegCost's fallback computed for them before sub-month stays
   * existed — so whole-month costs are unchanged.
   */
  days?: number;
  /**
   * The stay's length in months, possibly fractional (0.5 = a fortnight).
   * Planning legs only. `months.length` can't stand in for it once stays can
   * be shorter than a month or straddle a boundary: a fortnight from Sep 25
   * touches two months but lasts half of one.
   */
  durationMonths?: number;
}

/** A concrete calendar range. `end` is exclusive. */
export interface DateRange {
  start: Date;
  end: Date;
}

export interface PlannerStop<R extends ClimateRegion = Region> {
  region: R;
  /** How many whole months to stay. */
  durationMonths: number;
}

/**
 * Move a date forward by a duration in months, which may be fractional.
 *
 * Whole months advance by CALENDAR month, not by 30 days: a one-month stay
 * from Jan 1 has to end Feb 1, not Jan 31. That's what keeps every existing
 * whole-month itinerary byte-identical now that the planner walks dates
 * instead of month numbers. Only the fractional remainder is counted in days.
 */
function advanceByMonths(from: Date, months: number): Date {
  const whole = Math.floor(months);
  const days = Math.round((months - whole) * DAYS_PER_MONTH);
  const next = new Date(from);
  if (whole) {
    const targetMonth = next.getMonth() + whole;
    const day = next.getDate();
    next.setMonth(targetMonth);
    // setMonth OVERFLOWS rather than clamping: Jan 31 + 1 month lands on Mar 3,
    // which turns a one-month stay into 31 days and hands it an extra month of
    // season fit. Only reachable since sub-month stays can leave the cursor
    // mid-month. Clamp to the last day of the intended month instead.
    if (next.getDate() !== day) next.setDate(0);
  }
  if (days) next.setDate(next.getDate() + days);
  return next;
}

/** Nominal month length used for costing and sub-month stay arithmetic. */
const DAYS_PER_MONTH = 30;
const MS_PER_DAY = 86_400_000;

/** A week, expressed in the months unit stays are stored in. */
export const WEEK_MONTHS = 7 / DAYS_PER_MONTH;

/**
 * Render a stay length the way it was chosen: "2w", "1m", "3m".
 *
 * Every display site used to interpolate `{n}m` directly, which is fine while
 * durations are whole months and nonsense the moment they aren't — a
 * fortnight would read "0.4666666666666667m".
 */
export function formatStay(months: number): string {
  if (Number.isInteger(months)) return `${months}m`;
  const days = Math.round(months * DAYS_PER_MONTH);
  if (days % 7 === 0) return `${days / 7}w`;
  return `${days}d`;
}

/**
 * A whole trip's length in words — "3 months", "2 months, 1 week", "10 days" —
 * from its total days, in the 30-day months the planner sizes stays in.
 *
 * Summing the months each stop *touches* is not a length: after one week-long
 * stop every later stay starts mid-month and touches two, so a 2-month-1-week
 * trip read "5 months total". And the raw sum of stored durations is a float —
 * the trip card printed "2.2333333333333334 months".
 */
export function formatTripLength(totalDays: number): string {
  const days = Math.max(0, Math.round(totalDays));
  const months = Math.floor(days / DAYS_PER_MONTH);
  const rest = days - months * DAYS_PER_MONTH;
  const parts: string[] = [];
  if (months > 0) parts.push(`${months} month${months === 1 ? "" : "s"}`);
  if (rest > 0) {
    parts.push(
      rest % 7 === 0
        ? `${rest / 7} week${rest === 7 ? "" : "s"}`
        : `${rest} day${rest === 1 ? "" : "s"}`
    );
  }
  return parts.join(", ") || "0 days";
}

/** Planned months → days, at the same 30-day month as everything else here. */
export function monthsToDays(months: number): number {
  return Math.round(months * DAYS_PER_MONTH);
}

type LegLength = Pick<ItineraryLeg, "days" | "durationMonths" | "months">;

/**
 * How many days a leg lasts.
 *
 * Planning legs are sized in months (`durationMonths`); booked legs carry the
 * real night count from their dates in `days` and have no `durationMonths`.
 * `months.length` is only the number of calendar months a stay *touches*, so
 * using it as a length made every booked stop inside a single month read as a
 * whole month — an 11-night stay shown as "1m".
 */
export function legDays(leg: LegLength): number {
  if (leg.durationMonths != null) {
    return Math.round(leg.durationMonths * DAYS_PER_MONTH);
  }
  if (leg.days != null) return leg.days;
  return leg.months.length * DAYS_PER_MONTH;
}

/**
 * A leg's length, labelled the way it was decided.
 *
 * Planning stays were chosen in months, so they keep formatStay's "2m" / "2w".
 * Booked stays come from real dates, so they read as the actual nights — "11d",
 * or whole weeks like "1w" — never rounded up to the month they fall in. A
 * booked stop with no dates yet has no length to show.
 */
export function formatLegStay(leg: LegLength): string {
  if (leg.durationMonths != null) return formatStay(leg.durationMonths);
  if (leg.days != null) {
    if (leg.days <= 0) return "dates TBD";
    return leg.days % 7 === 0 ? `${leg.days / 7}w` : `${leg.days}d`;
  }
  return formatStay(leg.months.length);
}

/**
 * Average season fit over the months a stay touches.
 *
 * Deliberately unweighted. Weighting by days in each month would be more
 * precise, but it would also change the score of every existing multi-month
 * trip — a Sep+Oct stay is 30 days against 31 — and keeping whole-month
 * itineraries identical is worth more than that precision. A fortnight
 * straddling a boundary therefore counts both months equally.
 */
function fitOverMonths(region: ClimateRegion, months: number[]): number {
  if (months.length === 0) return 0;
  return (
    months.reduce((sum, m) => sum + seasonFitScore(region, m), 0) /
    months.length
  );
}

function range(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i);
}

/**
 * Sequence stops — each with its own duration — into back-to-back stays from
 * `startMonth`, ordered so every stop lands in the best season possible. Since
 * durations vary, a stop's months depend on the order, so this is a sequencing
 * problem: solved exactly for up to 8 stops, greedily beyond that.
 */
export function planItinerary<R extends ClimateRegion>(
  stops: PlannerStop<R>[],
  startMonth: number
): ItineraryLeg<R>[] {
  const n = stops.length;
  if (n === 0) return [];

  // A notional year to walk dates in. Only the month numbers escape (via
  // monthsInRange), so which year it is never shows up in the result — but
  // walking real dates is what lets a stay be shorter than a month.
  const anchor = new Date(2001, startMonth - 1, 1).getTime();

  // What stop `i` is like if you arrive on a given day. Worked out once per
  // arrival day and stop: the orders tried below share nearly all of them, and
  // redoing the date arithmetic for each froze the trip page for seconds.
  const stays = new Map<number, { months: number[]; fit: number; end: number }[]>();
  const stayFrom = (arrive: number, i: number) => {
    let row = stays.get(arrive);
    if (!row) stays.set(arrive, (row = []));
    if (!row[i]) {
      const start = new Date(arrive);
      const end = advanceByMonths(start, stops[i].durationMonths);
      const months = monthsInRange(start, end);
      row[i] = { months, fit: fitOverMonths(stops[i].region, months), end: end.getTime() };
    }
    return row[i];
  };

  const order = n <= 8 ? bestOrder(n, anchor, stayFrom) : greedyOrder(n, anchor, stayFrom);

  let cursor = anchor;
  return order.map((i, position) => {
    const { region, durationMonths } = stops[i];
    const { months, fit, end } = stayFrom(cursor, i);
    cursor = end;
    return {
      region,
      position,
      months,
      fit,
      // Only sub-month stays carry an explicit day count, so a whole-month
      // trip keeps exactly the shape it always had. Lengths and costs come
      // from durationMonths via legDays either way — never months.length,
      // which counts the months a stay touches, not how long it lasts.
      ...(Number.isInteger(durationMonths)
        ? {}
        : { days: Math.round(durationMonths * DAYS_PER_MONTH) }),
      durationMonths,
    };
  });
}

/** Stop `i`'s season fit when arriving at `arrive`, and when it ends (epoch ms). */
type StayFrom = (arrive: number, i: number) => { fit: number; end: number };

/**
 * The order of `n` stops with the best total fit, by trying every one.
 *
 * Builds orders a stop at a time, so those that begin alike share that part.
 * Lower-numbered stops are tried first and only a strictly better total wins,
 * so ties favour the order the stops were given in.
 */
function bestOrder(n: number, anchor: number, stayFrom: StayFrom): number[] {
  let best: number[] = [];
  let bestTotal = -Infinity;
  const order: number[] = [];
  const used = new Array<boolean>(n).fill(false);

  const extend = (cursor: number, total: number) => {
    if (order.length === n) {
      if (total > bestTotal) {
        bestTotal = total;
        best = [...order];
      }
      return;
    }
    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const { fit, end } = stayFrom(cursor, i);
      used[i] = true;
      order.push(i);
      extend(end, total + fit);
      order.pop();
      used[i] = false;
    }
  };
  extend(anchor, 0);
  return best;
}

/** For too many stops to try every order: at each step, go where it's best next. */
function greedyOrder(n: number, anchor: number, stayFrom: StayFrom): number[] {
  const remaining = range(n);
  const order: number[] = [];
  let cursor = anchor;
  while (remaining.length) {
    let pick = 0;
    let pickFit = -Infinity;
    for (let j = 0; j < remaining.length; j++) {
      const { fit } = stayFrom(cursor, remaining[j]);
      if (fit > pickFit) {
        pickFit = fit;
        pick = j;
      }
    }
    const chosen = remaining.splice(pick, 1)[0];
    order.push(chosen);
    cursor = stayFrom(cursor, chosen).end;
  }
  return order;
}

/**
 * Parse a "YYYY-MM-DD" day as LOCAL midnight.
 *
 * Deliberately not `new Date("2026-07-03")`, which the spec says to parse as
 * UTC — west of Greenwich that lands on the 2nd, silently shifting every
 * booked date by a day.
 */
export function parseDay(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

/** The 1-based months a real date range touches. `end` is exclusive, so a
 *  stay ending on the 1st doesn't count that month. */
function monthsInRange(start: Date, end: Date): number[] {
  const out: number[] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), 1);
  const last = new Date(end.getFullYear(), end.getMonth(), 1);
  const endsOnFirst = end.getDate() === 1;
  while (cursor <= last) {
    if (cursor.getTime() === last.getTime() && endsOnFirst) break;
    out.push(cursor.getMonth() + 1);
    cursor.setMonth(cursor.getMonth() + 1);
  }
  return out;
}

/**
 * Legs for a trip whose dates are committed.
 *
 * Unlike planItinerary this does NOT reorder: real dates are facts the
 * traveler has booked around, so permuting them for season fit would produce
 * an itinerary that contradicts their own bookings. Season fit is still
 * computed — telling you your committed dates land in the wet season is the
 * whole point — it just never rearranges them.
 *
 * `ranges` is index-aligned with `stops`; a null means that stop isn't dated
 * yet, and yields an empty leg (no months, no days, zero fit) rather than
 * being dropped, so leg indices keep matching stop indices.
 */
export function bookedLegs<R extends ClimateRegion>(
  stops: PlannerStop<R>[],
  ranges: (DateRange | null)[]
): ItineraryLeg<R>[] {
  return stops.map((stop, i) => {
    const range = ranges[i];
    if (!range) {
      return { region: stop.region, position: i, months: [], fit: 0, days: 0 };
    }
    const months = monthsInRange(range.start, range.end);
    const days = Math.max(
      0,
      Math.round((range.end.getTime() - range.start.getTime()) / MS_PER_DAY)
    );
    const fit = months.length
      ? months.reduce((sum, m) => sum + seasonFitScore(stop.region, m), 0) /
        months.length
      : 0;
    return { region: stop.region, position: i, months, fit, days };
  });
}

/**
 * Estimated cost of a single leg (daily budget × days).
 *
 * Booked legs carry a real day count; planning legs are their planned length
 * in 30-day months. Not `months.length`: once one stop is a week long, every
 * later stay starts mid-month and touches two calendar months, and costing
 * those as two months each priced a 2-month-1-week trip above a 3-month one.
 */
export function estimateLegCost(leg: ItineraryLeg<ClimateRegion>): number {
  const days = legDays(leg);
  return ((leg.region as { dailyBudget?: number }).dailyBudget ?? 0) * days;
}

/** Estimated total cost across all legs of an itinerary. */
export function estimateTripCost(legs: ItineraryLeg<ClimateRegion>[]): number {
  return legs.reduce((sum, leg) => sum + estimateLegCost(leg), 0);
}

/**
 * Estimated spend so far for a trip in progress: prorates each leg's
 * already-computed estimateLegCost by the fraction of that leg's real
 * calendar days elapsed. No second cost model — spent + (total - spent)
 * always equals estimateTripCost's total exactly.
 */
export function estimateSpendSoFar(
  legs: ItineraryLeg<ClimateRegion>[],
  ranges: (DateRange | null)[],
  now: Date = new Date()
): number {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  return legs.reduce((sum, leg, i) => {
    const legCost = estimateLegCost(leg);
    if (legCost === 0) return sum;

    const range = ranges[i];
    // Undated stop: contributes 0, because "unknown" isn't "already spent".
    // Note this means spent + remaining < total for a partially-booked trip —
    // the total covers stops whose timing we don't know yet.
    if (!range) return sum;
    const start = new Date(range.start.getFullYear(), range.start.getMonth(), range.start.getDate());
    const end = new Date(range.end.getFullYear(), range.end.getMonth(), range.end.getDate());

    if (today >= end) return sum + legCost; // fully past: 100% spent
    if (today < start) return sum; // fully future: 0% spent

    const totalDays = Math.round((end.getTime() - start.getTime()) / MS_PER_DAY);
    const elapsedDays = Math.round((today.getTime() - start.getTime()) / MS_PER_DAY) + 1;
    const fraction = Math.min(1, Math.max(0, elapsedDays / totalDays));
    return sum + legCost * fraction;
  }, 0);
}

/** Whole-dollar USD, e.g. "$2,400". */
export function formatUsd(n: number): string {
  return `$${Math.round(n).toLocaleString("en-US")}`;
}

/** Concrete back-to-back date ranges for legs, anchored to the next startMonth. */
export function legDateRanges(
  startMonth: number,
  legs: ItineraryLeg<ClimateRegion>[],
  from = new Date()
): { start: Date; end: Date }[] {
  const year =
    startMonth >= from.getMonth() + 1
      ? from.getFullYear()
      : from.getFullYear() + 1;
  let cursor = new Date(year, startMonth - 1, 1);
  return legs.map((l) => {
    const start = new Date(cursor);
    // durationMonths, not months.length: a fortnight from Sep 25 touches two
    // months but only lasts half of one. Falls back to months.length so a leg
    // built before this field existed still advances as it always did.
    const end = advanceByMonths(cursor, l.durationMonths ?? l.months.length);
    cursor = new Date(end);
    return { start, end };
  });
}

export interface ActiveLeg {
  /** Index into the legs/ranges array. */
  index: number;
  /** 1-based day of the stay; the start date itself is day 1. */
  day: number;
  /** Whole-day span of the leg (end date, exclusive, minus start date). */
  totalDays: number;
}

/**
 * Which leg (if any) `now` falls within, given date ranges from
 * `legDateRanges`. Ranges are half-open [start, end) — `end` is the first day
 * of the next leg, so a boundary day belongs to the leg that's starting, not
 * the one ending. Both `now` and the range boundaries are normalized to
 * midnight-local before comparing, so time-of-day drift can't shift the day
 * count by one.
 */
export function findActiveLeg(
  ranges: (DateRange | null)[],
  now: Date = new Date()
): ActiveLeg | null {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  for (let i = 0; i < ranges.length; i++) {
    const range = ranges[i];
    // Undated stop (booked mode, partially filled in) — skip rather than
    // guess. Gaps between stays fall through the same way and correctly
    // report "not currently travelling".
    if (!range) continue;
    const start = new Date(
      range.start.getFullYear(),
      range.start.getMonth(),
      range.start.getDate()
    );
    const end = new Date(
      range.end.getFullYear(),
      range.end.getMonth(),
      range.end.getDate()
    );
    if (today >= start && today < end) {
      const day = Math.round((today.getTime() - start.getTime()) / MS_PER_DAY) + 1;
      const totalDays = Math.round((end.getTime() - start.getTime()) / MS_PER_DAY);
      return { index: i, day, totalDays };
    }
  }
  return null;
}

/** Map an average fit score to a season-like quality bucket for display. */
export function fitQuality(fit: number): { season: Season; label: string } {
  if (fit >= 80) return { season: "dry", label: "Dry — ideal" };
  if (fit >= 50) return { season: "shoulder", label: "Shoulder — good" };
  return { season: "wet", label: "Wet — risky" };
}

/** How a stop with no dates yet is shown: there is no season to judge. */
export const UNDATED_STOP = {
  label: "Dates not set",
  dot: "bg-slate-300",
  chip: "bg-slate-50 text-slate-500 border-slate-200",
} as const;

/**
 * A leg's season label and colours, for display.
 *
 * A locked-in trip's stop with no dates yet has no months, and bookedLegs
 * gives it a fit of 0 — which fitQuality reads as "Wet — risky", the worst
 * timing there is, for a stop that simply has no timing yet. It is shown as
 * undated instead.
 */
export function legQuality(leg: { months: readonly number[]; fit: number }): {
  label: string;
  dot: string;
  chip: string;
  dated: boolean;
} {
  if (leg.months.length === 0) {
    return { label: UNDATED_STOP.label, dot: UNDATED_STOP.dot, chip: UNDATED_STOP.chip, dated: false };
  }
  const q = fitQuality(leg.fit);
  const meta = SEASON_META[q.season];
  return { label: q.label, dot: meta.dot, chip: meta.chip, dated: true };
}

/**
 * The range that starts first, whatever order the stops are in — dates can be
 * entered out of order — or null if none is dated.
 */
export function earliestRange(ranges: readonly (DateRange | null)[]): DateRange | null {
  return ranges.reduce<DateRange | null>(
    (first, r) => (r && (!first || r.start < first.start) ? r : first),
    null
  );
}

/**
 * Planned ranges moved later, if need be, so the first starts no earlier than
 * today. Every stay keeps its length.
 *
 * For committing a plan. A trip with no start month — or this month picked —
 * is planned from the 1st, so locking it in mid-month booked its first stop
 * from two weeks ago, and the trip then read as already under way.
 */
export function rangesFromToday(ranges: DateRange[], now: Date = new Date()): DateRange[] {
  if (ranges.length === 0) return ranges;
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const behind = Math.round(
    (midnight(now).getTime() - midnight(ranges[0].start).getTime()) / MS_PER_DAY
  );
  if (behind <= 0) return ranges;
  const later = (d: Date) => {
    const out = new Date(d);
    out.setDate(out.getDate() + behind);
    return out;
  };
  return ranges.map((r) => ({ start: later(r.start), end: later(r.end) }));
}

/**
 * Booking.com dates for a stay.
 *
 * A check-in already in the past never reaches the link. A stay under way
 * searches from today to its check-out — what is left of it. A planned stay
 * whose whole window has passed searches the same number of nights from
 * today: a trip with no start month is planned from the 1st of this month, so
 * mid-month its first week-long stop "ended" days ago, though nobody has
 * left. Only a stay on fixed dates (locked in) that is over keeps its dates —
 * it happened, and there is nothing left of it to book.
 */
export function bookableStay(
  range: DateRange,
  now: Date = new Date(),
  { fixed = false }: { fixed?: boolean } = {}
): { checkin: string; checkout: string } {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const asIs = { checkin: formatDay(range.start), checkout: formatDay(range.end) };
  if (range.start.getTime() >= today.getTime()) return asIs;
  if (range.end.getTime() > today.getTime()) {
    return { checkin: formatDay(today), checkout: formatDay(range.end) };
  }
  if (fixed) return asIs;
  const nights = Math.max(
    1,
    Math.round((range.end.getTime() - range.start.getTime()) / 86_400_000)
  );
  const checkout = new Date(today);
  checkout.setDate(checkout.getDate() + nights);
  return { checkin: formatDay(today), checkout: formatDay(checkout) };
}

/**
 * Check-in / check-out for the next occurrence of a specific month. Used when
 * the traveller picks a month directly. If it's the current month, nudges out
 * ~2 weeks; otherwise the 10th of the next time that month comes around.
 */
export function datesForMonth(
  month: number,
  from: Date = new Date(),
  nights = 15
): { checkin: string; checkout: string } {
  const current = monthOf(from);
  let checkin: Date;

  if (month === current) {
    checkin = new Date(from);
    checkin.setDate(checkin.getDate() + 14);
    // Late in the month that nudge lands in the NEXT month, and the caller has
    // already told the user these dates are for `month` — so it would promise
    // July and hand back August. If the month has no room left, roll to its
    // next occurrence instead of quietly changing which month this is.
    if (monthOf(checkin) !== month) {
      checkin = new Date(from.getFullYear() + 1, month - 1, 10);
    }
  } else {
    const year =
      month > current ? from.getFullYear() : from.getFullYear() + 1;
    checkin = new Date(year, month - 1, 10);
  }

  const checkout = new Date(checkin);
  checkout.setDate(checkout.getDate() + nights);
  return { checkin: toISODate(checkin), checkout: toISODate(checkout) };
}
