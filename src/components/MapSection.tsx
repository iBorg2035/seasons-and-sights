"use client";

import {
  earliestRange,
  formatLegStay,
  formatTripLength,
  legDays,
  legQuality,
  monthsToDays,
  MONTH_NAMES,
} from "@/lib/season";
import { resolveStartMonth, tripDateRanges } from "@/lib/trip-plan";
import { tripSlimLegs } from "@/lib/trip-plan-slim";
import { isBooked, type SavedTripLite } from "@/lib/saved-trips";
import { RouteMap } from "@/components/RouteMap";

function fmtDate(d: Date): string {
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function MapSection({
  trip,
  today,
}: {
  trip: SavedTripLite;
  /** Today in the visitor's browser, from the trip page (see useToday). A trip with no start month is
   *  planned from it. */
  today: Date;
}) {
  const start = resolveStartMonth(trip.start, today);
  const legs = tripSlimLegs(trip, today);
  const ranges = tripDateRanges(trip, legs, today);
  const totalDays = legs.reduce((sum, l) => sum + legDays(l), 0);
  // The earliest dated stay, as the route header and trip card say: dates
  // can be entered out of order.
  const firstRange = earliestRange(ranges);
  // An undated stop still takes its planned share of the bar, in grey, so
  // every stop shows (as on the trip card) — its real length is zero days.
  const plannedDays = new Map(trip.stops.map(([id, months]) => [id, monthsToDays(months)]));
  const barDays = (leg: (typeof legs)[number]) =>
    leg.months.length > 0 ? legDays(leg) : (plannedDays.get(leg.region.id) ?? 0);

  if (legs.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-slate-500">
        Add stops to see your route on the map.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="h-[320px] w-full sm:h-[420px]">
          <RouteMap legs={legs} />
        </div>
      </div>

      {/* Per-trip timeline: colored segments by leg duration/season */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4">
        <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-100">
          {legs.map((leg) => {
            const q = legQuality(leg);
            return (
              <div
                key={leg.region.id}
                className={`${q.dot}`}
                style={{ flexGrow: barDays(leg) }}
                title={`${leg.region.name} · ${q.label}`}
              />
            );
          })}
        </div>
        <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {legs.map((leg, i) => (
            <li
              key={leg.region.id}
              className="flex items-center gap-2 text-xs text-slate-600"
            >
              <span
                className={`h-2.5 w-2.5 flex-none rounded-full ${legQuality(leg).dot}`}
                aria-hidden
              />
              <span className="font-medium text-slate-800">
                {i + 1}. {leg.region.name}
              </span>
              <span className="text-slate-400">·</span>
              <span>
                {leg.months.length === 0 ? (
                  // A locked-in stop with no dates: no months, no length yet.
                  "Dates TBD"
                ) : (
                  <>
                    {ranges[i] ? fmtDate(ranges[i]!.start) : "Dates TBD"} —{" "}
                    {leg.months.map((m) => MONTH_NAMES[m - 1]).join("/")} (
                    {formatLegStay(leg)})
                  </>
                )}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-slate-400">
          {isBooked(trip) ? (
            <>
              {totalDays} day{totalDays === 1 ? "" : "s"}
              {firstRange && <> · from {fmtDate(firstRange.start)}</>}
            </>
          ) : (
            <>
              {formatTripLength(totalDays)} · starting{" "}
              {MONTH_NAMES[start - 1]}
            </>
          )}
        </p>
      </div>
    </div>
  );
}
