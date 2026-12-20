"use client";

import Link from "next/link";
import type { Season } from "@/types";
import type { SlimRegion } from "@/data/regions-slim";
import { getSlimRegion } from "@/data/regions-slim";
import { isBooked, type SavedTripLite } from "@/lib/saved-trips";
import {
  MONTH_NAMES_LONG,
  climateForMonth,
  formatTripLength,
  legDays,
  monthsToDays,
  wrapMonth,
  earliestRange,
} from "@/lib/season";
import { isFlexibleStart, resolveStartMonth, tripDateRanges } from "@/lib/trip-plan";
import { tripSlimLegs } from "@/lib/trip-plan-slim";
import { useNow } from "@/lib/use-today";

/**
 * Season → brand hex used for the card's gradient header and the proportional
 * season timeline. Matches the palette called out in the /trips design.
 */
const SEASON_HEX: Record<Season, string> = {
  dry: "#f59e0b", // amber-500
  shoulder: "#10b981", // emerald-500
  wet: "#38bdf8", // sky-400
};

const NEUTRAL_GRADIENT = "linear-gradient(135deg, #94a3b8, #cbd5e1)";

/** A locked-in stop with no dates yet: no season to colour it by. */
const UNDATED_HEX = "#cbd5e1"; // slate-300

function fmtDate(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** Coarse relative-time label with no date library. */
function relativeTime(ts: number | undefined, now: number): string {
  if (!ts) return "earlier";
  const sec = Math.floor((now - ts) / 1000);
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}d ago`;
  const wk = Math.floor(day / 7);
  if (wk < 5) return `${wk}w ago`;
  return "older";
}

/**
 * "Last edited 5m ago", kept current while the page stays open: it read the
 * clock only when the card was drawn, so it stayed "just now" until something
 * else redrew it.
 */
function LastEdited({ at }: { at?: number }) {
  const now = useNow();
  return (
    <span className="text-xs text-slate-400">
      Last edited {now !== null && relativeTime(at, now)}
    </span>
  );
}

interface StopSegment {
  duration: number;
  /** null for a locked-in stop that has no dates yet. */
  season: Season | null;
  region?: SlimRegion;
}

const segmentHex = (s: StopSegment) => (s.season ? SEASON_HEX[s.season] : UNDATED_HEX);

export function TripCard({
  trip,
  active,
  today,
}: {
  trip: SavedTripLite;
  active: boolean;
  /**
   * Today in the visitor's browser, from the page (see useToday). The trip's
   * months and dates are worked out from it, not the clock, so every card
   * moves on with the page at midnight.
   */
  today: Date;
}) {
  // A trip with a flexible start has no fixed departure; colour by the current
  // month so the card still reflects "right now" seasonally.
  const startMonth = resolveStartMonth(trip.start, today);

  // Walk the stops month-by-month, recording each leg's season so the timeline
  // can be coloured and the header gradient can be derived from the first legs.
  // Accumulated as a float and only rounded at lookup. Wrapping the running
  // total directly would leave it fractional after any sub-month stay, and
  // `region.months[9.47]` is undefined — so every stop after the first
  // week-long one would silently render as "shoulder".
  // A locked-in trip is described by its dates: when it starts, how many
  // days, and the season of each stay's real months. Walking it from its start
  // month (unset → this month) labelled a 12-day July trip "Flexible ·
  // 1 month" and coloured it by December's weather.
  const lockedLegs = isBooked(trip) ? tripSlimLegs(trip, today) : null;
  const lockedRanges = lockedLegs ? tripDateRanges(trip, lockedLegs, today) : null;
  const lockedLegById = new Map(lockedLegs?.map((leg) => [leg.region.id, leg]));

  let cursor = startMonth;
  const segments: StopSegment[] = lockedLegs
    ? // Walks the stops, not the legs: a destination retired from the data has
      // no leg, and would otherwise drop off the bar while the badge counts it.
      trip.stops.map(([id, duration]) => {
        const leg = lockedLegById.get(id);
        if (!leg || leg.months.length === 0) {
          // Undated (or unknown): its planned share of the bar, in grey.
          return { duration, season: null, region: leg?.region ?? getSlimRegion(id) };
        }
        return {
          duration: legDays(leg) / 30,
          season: climateForMonth(leg.region, leg.months[0]).season,
          region: leg.region,
        };
      })
    : trip.stops.map(([id, duration]) => {
        const region = getSlimRegion(id);
        const season = region
          ? climateForMonth(region, wrapMonth(Math.round(cursor))).season
          : "shoulder";
        cursor += duration;
        return { duration, season, region };
      });

  const totalDuration = trip.stops.reduce((sum, [, d]) => sum + d, 0);

  // Header gradient: from the first 1-2 stops' seasons. Falls back to a neutral
  // slate gradient when there are no stops (or the first region is missing).
  const colors = segments.slice(0, 2).map(segmentHex);
  const headerGradient =
    colors.length > 0
      ? `linear-gradient(135deg, ${colors[0]}, ${colors[colors.length - 1]})`
      : NEUTRAL_GRADIENT;

  // Meta line: unique countries of resolved stops, then start month + duration.
  const countries = Array.from(
    new Set(
      segments
        .map((s) => s.region?.country)
        .filter((c): c is string => Boolean(c))
    )
  );
  const metaParts: string[] = [];
  if (countries.length) metaParts.push(countries.join(" · "));
  if (lockedLegs && lockedRanges) {
    const earliest = earliestRange(lockedRanges);
    metaParts.push(earliest ? `From ${fmtDate(earliest.start)}` : "Dates not set");
    // The real days, as the trip page counts a locked-in trip.
    const days = lockedLegs.reduce((sum, leg) => sum + legDays(leg), 0);
    if (days > 0) metaParts.push(`${days} day${days === 1 ? "" : "s"}`);
  } else {
    metaParts.push(isFlexibleStart(trip.start) ? "Flexible" : MONTH_NAMES_LONG[trip.start - 1]);
    if (totalDuration > 0) {
      // Stays are stored as fractional months (a week is 7/30), so the raw sum
      // printed "2.2333333333333334 months".
      metaParts.push(formatTripLength(monthsToDays(totalDuration)));
    }
  }

  return (
    <Link
      href={`/trips/${trip.id}`}
      className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:border-teal-400 hover:shadow-md"
    >
      {/* Gradient thumbnail derived from the first stop(s)' season. */}
      <div className="relative h-24 w-full" style={{ background: headerGradient }}>
        <span className="absolute right-2 top-2 inline-flex items-center rounded-full bg-white/85 px-2 py-0.5 text-xs font-semibold text-slate-700 shadow-sm backdrop-blur dark:bg-black/60">
          {trip.stops.length} {trip.stops.length === 1 ? "stop" : "stops"}
        </span>
      </div>

      <div className="flex flex-col gap-3 p-5">
        <div>
          <h3 className="font-semibold text-slate-900 group-hover:text-teal-700">
            {trip.name}
          </h3>
          <p className="mt-0.5 text-sm text-slate-500">
            {metaParts.join(" · ") || "No stops yet"}
          </p>
        </div>

        {/* Mini season timeline: each stop sized by duration, coloured by season. */}
        <div className="flex h-[7px] w-full overflow-hidden rounded-full bg-slate-100">
          {segments.length > 0 &&
            segments.map((seg, i) => (
              <span
                key={i}
                style={{
                  flexGrow: seg.duration,
                  backgroundColor: segmentHex(seg),
                }}
              />
            ))}
        </div>

        <div className="flex items-center justify-between">
          <LastEdited at={trip.updatedAt} />
          {active && (
            <span className="inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
              Active
            </span>
          )}
        </div>
      </div>
    </Link>
  );
}
