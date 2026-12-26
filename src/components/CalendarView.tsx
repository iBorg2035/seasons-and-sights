"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  getSavedTrips,
  deleteSavedTrip,
  SAVED_TRIPS_EVENT,
} from "@/lib/saved-trips";
import { useAuth } from "@/lib/contexts/auth-context";
import { useToday } from "@/lib/use-today";
import { deleteTripFromCloud } from "@/lib/supabase/trip-deletions";
import { clearTripData } from "@/lib/local-user-data";
import { eventsInMonthForRegions } from "@/data/events-slim";
import {
  climateForMonth,
  formatStay,
  monthOf,
  MONTH_NAMES,
  SEASON_META,
} from "@/lib/season";
import { resolveStartMonth, tripDateRanges } from "@/lib/trip-plan";
import { tripSlimLegs, tripToSlimStops } from "@/lib/trip-plan-slim";
import type { SavedTripLite } from "@/lib/saved-trips";
import {
  fmtRange,
  segmentRuns,
  splitAtYearEnd,
  type DaySegment,
} from "@/lib/calendar-track";
import type { Season } from "@/types";

const SEASON_BAR: Record<Season, string> = {
  dry: "bg-amber-400",
  shoulder: "bg-emerald-400",
  wet: "bg-sky-400",
};

interface Row {
  id: string;
  name: string;
  start: number;
  totalMonths: number;
  stopCount: number;
  /** Day-proportional bars across the twelve-column track. */
  segments: DaySegment[];
  trip: {
    id: string;
    ownerId?: string;
    name: string;
    start: number;
    stops: [string, number][];
    updatedAt?: number;
  } | null;
}

function buildRow(tripData: SavedTripLite, trip: Row["trip"], today: Date): Row | null {
  const { id, name, start } = tripData;
  const chosen = tripToSlimStops(tripData);
  if (chosen.length === 0) return null;

  const effectiveStart = resolveStartMonth(start, today);
  const legs = tripSlimLegs(tripData, today);

  // Day-proportional segments from the trip's real ranges. Undated stops on a
  // booked trip yield null and simply don't draw — there's nowhere to put them.
  const ranges = tripDateRanges(tripData, legs, today);
  const segments: DaySegment[] = [];
  let drawnDays = 0;
  legs.forEach((leg, i) => {
    const range = ranges[i];
    if (!range) return;
    // A trip longer than a year would wrap over itself, so later stays would
    // paint on top of earlier ones with no way to tell. Stop at a full year.
    const legDays = Math.round(
      (range.end.getTime() - range.start.getTime()) / 86_400_000
    );
    if (drawnDays >= 365) return;
    drawnDays += legDays;

    const month = leg.months[0] ?? range.start.getMonth() + 1;
    for (const piece of splitAtYearEnd(range.start, range.end)) {
      segments.push({
        ...piece,
        season: climateForMonth(leg.region, month).season,
        regionName: leg.region.name,
        festivals: eventsInMonthForRegions([leg.region.id], month).map(
          (f) => f.event.name
        ),
        label: `${fmtRange(range.start, range.end)} — ${leg.region.name}`,
      });
    }
  });
  segments.sort((a, b) => a.from - b.from);

  return {
    id,
    name,
    start: effectiveStart,
    totalMonths: chosen.reduce((n, s) => n + s.durationMonths, 0),
    stopCount: chosen.length,
    segments,
    trip,
  };
}

/**
 * One row per trip with stops, rebuilt when the trips change and when the day
 * does: a trip with no start month is planned from the current month, so its
 * bars have to move on at midnight with the "today" guide.
 */
function useRows(today: Date | null): Row[] | null {
  // null until the saved trips have been read. The server can't see them, nor
  // the page while it hydrates, and the "No trips" shown until then flashed up
  // for everyone who has some.
  const [trips, setTrips] = useState<SavedTripLite[] | null>(null);
  useEffect(() => {
    const sync = () => setTrips(getSavedTrips());
    sync();
    for (const evt of [SAVED_TRIPS_EVENT, "storage"]) {
      window.addEventListener(evt, sync);
    }
    return () => {
      for (const evt of [SAVED_TRIPS_EVENT, "storage"]) {
        window.removeEventListener(evt, sync);
      }
    };
  }, []);
  return useMemo(() => {
    if (!today || !trips) return null;
    const out: Row[] = [];
    for (const t of trips) {
      const row = buildRow(t, { ...t }, today);
      if (row) out.push(row);
    }
    return out;
  }, [trips, today]);
}

export function CalendarView() {
  // Today in the visitor's browser. The "today" guide, the month header and the
  // bars of a trip with no start month all follow it, and move on together at
  // midnight (see useToday). Before, the calendar read it once when it opened,
  // so a tab left open into a new month kept the old one. It's null only while
  // the page hydrates, before any trips are drawn.
  const today = useToday();
  const nowMonth = today ? monthOf(today) : null;
  const rows = useRows(today);
  const router = useRouter();
  const { user } = useAuth();
  const [deleteError, setDeleteError] = useState(false);

  function open(row: Row) {
    router.push(`/trips/${row.id}`);
  }

  function remove(row: Row) {
    if (!row.trip) return;
    // As the trip page asks: the ✕ is small and next to the trip's name.
    if (!window.confirm(`Delete "${row.name}"? This can't be undone.`)) return;
    if (!deleteSavedTrip(row.trip.id)) {
      setDeleteError(true);
      return;
    }
    setDeleteError(false);
    // Same cleanup as deleting from the trip page: the diary, spending and
    // held photos used to outlive a trip deleted from here.
    clearTripData(row.trip.id);
    if (user && (!row.trip.ownerId || row.trip.ownerId === user.id)) {
      // With the deletion marker, so it doesn't come back from other devices.
      deleteTripFromCloud(user.id, row.trip);
    }
  }

  if (rows === null) {
    return (
      <div className="h-48 animate-pulse rounded-2xl bg-slate-100" aria-busy="true">
        <span className="sr-only">Loading your trips…</span>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-300 p-10 text-center">
        <p className="text-slate-600">No trips to show on the calendar yet.</p>
        <Link
          href="/trips"
          className="mt-4 inline-block rounded-xl bg-sky-800 px-4 py-2 text-sm font-semibold text-white transition hover:bg-sky-900"
        >
          Plan a trip →
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {deleteError && (
        <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
          Couldn&apos;t delete that trip. Check that browser storage is enabled
          and try again.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
        {(["dry", "shoulder", "wet"] as Season[]).map((s) => (
          <span key={s} className="inline-flex items-center gap-1.5">
            <span className={`h-2.5 w-2.5 rounded-full ${SEASON_META[s].dot}`} />
            {SEASON_META[s].label}
          </span>
        ))}
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full bg-white ring-1 ring-slate-300" />
          festival
        </span>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex min-w-[640px] gap-4">
          {/* Labels */}
          <div className="w-44 flex-none">
            <div className="h-6" />
            {rows.map((row) => (
              <div key={row.id} className="group flex h-9 items-center gap-1">
                <button
                  onClick={() => open(row)}
                  title={`${row.name}: ${MONTH_NAMES[row.start - 1]} start · ${formatStay(row.totalMonths)} · ${row.stopCount} ${row.stopCount === 1 ? "stop" : "stops"}. Open trip.`}
                  className="min-w-0 flex-1 truncate text-left text-sm font-medium text-slate-800 transition hover:text-teal-700"
                >
                  {row.name}
                </button>
                {/* Out of the way until hovered or focused. A touch screen
                    can't hover, so there it always shows. */}
                <span className="flex flex-none transition group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:hover)]:opacity-0">
                  <button
                    onClick={() => remove(row)}
                    aria-label={`Delete ${row.name}`}
                    title="Delete"
                    className="rounded px-1 text-xs text-slate-400 hover:text-rose-600 [@media(hover:none)]:px-3 [@media(hover:none)]:py-2"
                  >
                    ✕
                  </button>
                </span>
              </div>
            ))}
          </div>

          {/* Timeline */}
          <div className="relative min-w-0 flex-1">
            {/* Today guide */}
            {nowMonth !== null && (
              <div
                aria-hidden
                className="pointer-events-none absolute bottom-0 top-6 w-px bg-amber-400/60"
                style={{ left: `${((nowMonth - 0.5) / 12) * 100}%` }}
              />
            )}
            {/* Month header */}
            <div className="flex h-6">
              {MONTH_NAMES.map((m, i) => (
                <div
                  key={m}
                  className={`flex-1 text-center text-[11px] leading-6 ${
                    i + 1 === nowMonth
                      ? "font-semibold text-teal-700"
                      : "text-slate-400"
                  }`}
                >
                  {m}
                </div>
              ))}
            </div>
            {/* Bars */}
            {rows.map((row) => (
              <div key={row.id} className="relative h-9">
                <button
                  onClick={() => open(row)}
                  aria-label={`Open ${row.name}`}
                  className="absolute inset-y-2 left-0 right-0 rounded-full bg-slate-400/10 transition hover:bg-slate-400/20"
                />
                {segmentRuns(row.segments).map((run, ri) => (
                  <div
                    key={ri}
                    className="pointer-events-none absolute inset-y-2 overflow-hidden rounded-full"
                    style={{
                      left: `${run.from * 100}%`,
                      width: `${(run.to - run.from) * 100}%`,
                    }}
                  >
                    {run.segments.map((seg, k) => (
                      <div
                        key={k}
                        title={`${seg.label} (${SEASON_META[seg.season].short.toLowerCase()})${
                          seg.festivals.length
                            ? ` · 🎉 ${seg.festivals.join(", ")}`
                            : ""
                        }`}
                        className={`pointer-events-auto absolute inset-y-0 ${SEASON_BAR[seg.season]}`}
                        style={{
                          // Positioned within the run, so the run's rounded
                          // clip gives the group one pill outline.
                          left: `${((seg.from - run.from) / (run.to - run.from)) * 100}%`,
                          width: `${((seg.to - seg.from) / (run.to - run.from)) * 100}%`,
                        }}
                      >
                        {seg.festivals.length > 0 && (
                          <span className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/90" />
                        )}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      </div>

      <p className="text-xs text-slate-400">
        Click a trip or its bar to open it · hover a bar for the stop and season
        that month · white dots mark festivals · ✕ delete.
      </p>
    </div>
  );
}
