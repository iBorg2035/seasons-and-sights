"use client";

import {
  findActiveLeg,
  climateForMonth,
  earliestRange,
  legQuality,
  monthsToDays,
  MONTH_NAMES,
  MONTH_NAMES_LONG,
  SIGHT_TYPE_META,
  estimateTripCost,
  estimateSpendSoFar,
  formatLegStay,
  formatTripLength,
  formatUsd,
  legDays,
} from "@/lib/season";
import {
  isFlexibleStart,
  resolveStartMonth,
  tripDateRanges,
  tripIcsEvents,
} from "@/lib/trip-plan";
import { buildIcs } from "@/lib/ics";
import { useEffect, useState } from "react";
import Link from "next/link";
import { formatCents, listExpenses, totalCents } from "@/lib/expenses";
import { listReservations, reservationTotalCents } from "@/lib/reservations";
import { TRIP_RECORDS_EVENT } from "@/lib/trip-records";
import { tripSlimLegs, tripToSlimStops } from "@/lib/trip-plan-slim";
import { isBooked, type SavedTripLite } from "@/lib/saved-trips";
import { assessTripHealth } from "@/lib/trip-health";
import type { SightType } from "@/types";

const INTEREST_TYPES = Object.keys(SIGHT_TYPE_META) as SightType[];

function fmtDate(d: Date): string {
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function RouteSection({
  trip,
  onStartChange,
  onInterestsChange,
  today,
}: {
  trip: SavedTripLite;
  /** Today in the visitor's browser, from the trip page (see useToday). A trip with no start month is
   *  planned from it, and it decides which stop is under way. */
  today: Date;
  /** Called when the user picks a new start month (1–12). */
  onStartChange?: (month: number) => void;
  /** Called when the user toggles a travel-interest chip. */
  onInterestsChange?: (interests: SightType[]) => void;
}) {
  // What the user has actually logged, against the curated estimate below.
  // Read in an effect rather than during render: TripView holds this behind a
  // `loaded` gate, but an effect keeps it correct if that ever changes, and it
  // lets another tab's journal edits refresh this line.
  const [loggedCents, setLoggedCents] = useState(0);
  const [bookedCents, setBookedCents] = useState(0);
  useEffect(() => {
    const reload = () => {
      setLoggedCents(totalCents(listExpenses(trip.id)));
      setBookedCents(reservationTotalCents(listReservations(trip.id)));
    };
    reload();
    window.addEventListener(TRIP_RECORDS_EVENT, reload);
    window.addEventListener("storage", reload);
    return () => {
      window.removeEventListener(TRIP_RECORDS_EVENT, reload);
      window.removeEventListener("storage", reload);
    };
  }, [trip.id]);

  const stops = tripToSlimStops(trip);
  // `start` is 1-based; anything outside 1-12 falls back to the current month.
  const start = resolveStartMonth(trip.start, today);
  const isFlexible = isFlexibleStart(trip.start);

  if (stops.length === 0) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-slate-500">
        No stops yet. Add destinations from a region page or the planner.
      </div>
    );
  }

  const legs = tripSlimLegs(trip, today);
  // tripDateRanges, not legDateRanges: a booked trip must show the dates the
  // user committed, not ones re-derived from its start month.
  const ranges = tripDateRanges(trip, legs, today);
  // A trip with no start month is planned from the current month, so its
  // first leg "began" on the 1st — two weeks ago, mid-month. Those dates are a
  // planning aid, not a claim the traveler has left: a brand-new trip said
  // "You're in Chiang Mai — day 15 of 31, ~$581 spent so far". Only dates
  // someone actually chose — locked in, or a start month they picked — can
  // put a trip under way.
  const datesAreReal = isBooked(trip) || !isFlexible;
  const active = datesAreReal ? findActiveLeg(ranges, today) : null;
  const health = assessTripHealth(legs, {
    // Locked-in dates aren't an estimate, whatever the start month says.
    isFlexibleStart: !datesAreReal,
    interests: trip.interests,
  });
  const interests = trip.interests ?? [];
  const totalCost = estimateTripCost(legs);
  const spendSoFar = active ? estimateSpendSoFar(legs, ranges, today) : 0;

  /**
   * The reconciliation the estimator has been missing. Compared against the
   * estimate for the days *elapsed*, not the whole trip — measuring what
   * you've spent in Peru so far against the cost of the entire itinerary
   * would show everyone wildly "under budget" until the last day.
   *
   * Computed unconditionally, unlike `spendSoFar` above: a finished trip is
   * exactly when this comparison is most worth seeing.
   */
  const estimatedToDate = datesAreReal ? estimateSpendSoFar(legs, ranges, today) : 0;
  // Reservations count as money spent — you paid it — but are shown apart from
  // logged expenses so it's clear which is a booking and which is day-to-day.
  // Without this, anyone who records a hotel as a reservation would have to
  // re-enter it as an expense, and most wouldn't, so the total would read low.
  const spentCents = loggedCents + bookedCents;
  const loggedUsd = spentCents / 100;
  // A trip entirely in the future has nothing elapsed to compare against, so
  // the total is shown on its own rather than against a meaningless zero.
  const hasComparison = spentCents > 0 && estimatedToDate > 0;
  const varianceUsd = loggedUsd - estimatedToDate;

  // Works in both modes: planning exports the derived months, booked exports
  // the committed dates. Undated stops simply don't appear.
  const icsEvents = tripIcsEvents(legs, ranges);

  function downloadIcs() {
    const blob = new Blob([buildIcs(icsEvents, trip.name, trip.id)], {
      type: "text/calendar;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${trip.name.replace(/[^\w-]+/g, "-").toLowerCase() || "trip"}.ics`;
    // Firefox ignores clicks on a detached anchor, and revoking synchronously
    // can cancel the download before it starts — hence the append and defer.
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function toggleInterest(type: SightType) {
    if (!onInterestsChange) return;
    const next = interests.includes(type)
      ? interests.filter((t) => t !== type)
      : [...interests, type];
    onInterestsChange(next);
  }
  const totalDays = legs.reduce((sum, l) => sum + legDays(l), 0);
  // Booked trips are measured in real nights; a month count would round a
  // 29-night trip across three stops up to "3 months". Planned trips in the
  // months they were planned in — not the months each stay touches.
  const tripLength = isBooked(trip)
    ? `${totalDays} day${totalDays === 1 ? "" : "s"}`
    : formatTripLength(totalDays);
  // Judged on the stops that have dates: an undated one's fit of 0 read as
  // "Some stops hit wet weather" on a locked-in trip still being filled in.
  const datedLegs = legs.filter((l) => l.months.length > 0);
  const fitSummary =
    datedLegs.length === 0
      ? "Add dates to see the seasons"
      : datedLegs.every((l) => l.fit >= 80)
        ? "Every stop lands in dry season"
        : datedLegs.some((l) => l.fit < 50)
          ? "Some stops hit wet weather — consider reordering"
          : "Mostly good timing across the route";
  // A locked-in trip starts when its earliest stay does; its start month is
  // only used for planning, so "Flexible start" said nothing true about it.
  const earliest = earliestRange(ranges);
  // An undated stop still takes its planned share of the bar, in grey, so
  // every stop shows (as on the trip card) — its real length is zero days.
  const plannedDays = new Map(trip.stops.map(([id, months]) => [id, monthsToDays(months)]));
  const barDays = (leg: (typeof legs)[number]) =>
    leg.months.length > 0 ? legDays(leg) : (plannedDays.get(leg.region.id) ?? 0);
  const startText = isBooked(trip)
    ? earliest
      ? `From ${fmtDate(earliest.start)}`
      : "Dates not set yet"
    : isFlexible
      ? "Flexible start"
      : `Starting ${MONTH_NAMES_LONG[start - 1]}`;

  return (
    <div className="space-y-5">
      {active && (
        <div className="rounded-xl border border-teal-200 bg-teal-50 px-4 py-2.5 text-sm font-medium text-teal-800">
          <p>
            📍 You&apos;re in {legs[active.index].region.name} — day{" "}
            {active.day} of {active.totalDays}
          </p>
          {totalCost > 0 && (
            <p className="mt-1 text-xs font-normal text-teal-700">
              Est. ~{formatUsd(spendSoFar)} of ~{formatUsd(totalCost)} spent so
              far ({formatUsd(totalCost - spendSoFar)} left) — curated
              daily-budget estimates
            </p>
          )}
        </div>
      )}

      {/* Estimate vs what's actually been logged. */}
      {spentCents > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm">
          <p className="font-medium text-slate-800">
            💵 {formatCents(spentCents)} spent
            {hasComparison && (
              <>
                {" "}
                vs ~{formatUsd(estimatedToDate)} estimated for the days so far —{" "}
                <span
                  className={
                    varianceUsd > 0 ? "text-rose-700" : "text-emerald-700"
                  }
                >
                  {formatUsd(Math.abs(varianceUsd))}{" "}
                  {varianceUsd > 0 ? "over" : "under"}
                </span>
              </>
            )}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            {bookedCents > 0 && (
              <>
                {formatCents(bookedCents)} from reservations
                {loggedCents > 0 && ` · ${formatCents(loggedCents)} logged`}.{" "}
              </>
            )}
            Only counts what you&apos;ve entered in the{" "}
            <Link
              href={`/trips/${trip.id}/journal`}
              className="font-medium text-teal-700 hover:underline"
            >
              journal
            </Link>
            .
          </p>
        </div>
      )}

      {/* Stop chips, colored by each leg's season fit */}
      <ol className="flex flex-wrap items-center gap-2">
        {legs.map((leg, i) => {
          const q = legQuality(leg);
          return (
            <li key={leg.region.id} className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium ${q.chip}`}
              >
                <span className="text-xs font-bold text-slate-400">
                  {i + 1}
                </span>
                {leg.region.name}
                <span className="text-xs text-slate-500/80">
                  · {formatLegStay(leg)}
                </span>
              </span>
              {i < legs.length - 1 && (
                <span className="text-slate-300" aria-hidden>
                  →
                </span>
              )}
            </li>
          );
        })}
      </ol>

      {/* Season timeline: flex row of colored segments by leg duration */}
      <div>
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
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
          {legs.map((leg, i) => (
            <span key={leg.region.id} className="inline-flex items-center gap-1.5">
              <span
                className={`h-2 w-2 rounded-full ${legQuality(leg).dot}`}
                aria-hidden
              />
              {i + 1}. {leg.region.name}
              {ranges[i] ? ` — ${fmtDate(ranges[i]!.start)}` : " — dates TBD"}
            </span>
          ))}
        </div>
      </div>

      {/* Trip health diagnostic */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-teal-700">
              Trip health
            </p>
            <h3 className="mt-1 text-lg font-semibold text-slate-900">
              {health.label} · {health.score}/100
            </h3>
            <p className="mt-1 text-sm text-slate-600">{health.summary}</p>
          </div>
          <div className="flex h-16 w-16 flex-none items-center justify-center rounded-full border-4 border-teal-200 bg-teal-50 text-lg font-bold text-teal-800">
            {health.score}
          </div>
        </div>

        {onInterestsChange && (
          <div className="mt-4">
            <p className="text-xs font-medium text-slate-500">
              What are you excited about on this trip?
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {INTEREST_TYPES.map((type) => {
                const active = interests.includes(type);
                return (
                  <button
                    key={type}
                    type="button"
                    onClick={() => toggleInterest(type)}
                    aria-pressed={active}
                    className={`rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? "border-teal-300 bg-teal-100 text-teal-800"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                    }`}
                  >
                    {SIGHT_TYPE_META[type].label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div
          className={`mt-4 grid grid-cols-2 gap-2 ${
            health.metrics.interestFit !== undefined ? "sm:grid-cols-5" : "sm:grid-cols-4"
          }`}
        >
          {(
            [
              ["Weather", health.metrics.weather],
              ["Crowds", health.metrics.crowds],
              ["Pace", health.metrics.pace],
              ["Prep", health.metrics.prep],
              ...(health.metrics.interestFit !== undefined
                ? [["Interests", health.metrics.interestFit]]
                : []),
            ] as [string, number][]
          ).map(([label, score]) => (
            <div key={label} className="rounded-lg border border-slate-100 px-3 py-2">
              <p className="text-xs font-medium text-slate-500">{label}</p>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100">
                <div
                  className="h-full rounded-full bg-teal-500"
                  style={{ width: `${score}%` }}
                />
              </div>
              <p className="mt-1 text-xs font-semibold text-slate-700">
                {score}/100
              </p>
            </div>
          ))}
        </div>

        {(health.warnings.length > 0 || health.strengths.length > 0) && (
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {health.warnings.length > 0 && (
              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Watchouts
                </h4>
                <ul className="space-y-2">
                  {health.warnings.slice(0, 4).map((warning) => (
                    <li
                      key={`${warning.title}:${warning.detail}`}
                      className={`rounded-lg border px-3 py-2 text-sm ${
                        warning.severity === "risk"
                          ? "border-rose-200 bg-rose-50 text-rose-800"
                          : warning.severity === "watch"
                            ? "border-amber-200 bg-amber-50 text-amber-800"
                            : "border-sky-200 bg-sky-50 text-sky-800"
                      }`}
                    >
                      <span className="block font-semibold">
                        {warning.title}
                      </span>
                      <span>{warning.detail}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {health.strengths.length > 0 && (
              <div>
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Working well
                </h4>
                <ul className="space-y-2">
                  {health.strengths.map((strength) => (
                    <li
                      key={strength}
                      className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800"
                    >
                      {strength}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Start month + meta */}
      <div className="space-y-2">
        {/* Planning only: a locked-in trip's dates are set stop by stop, and
            picking a month here changed nothing on it. */}
        {!isBooked(trip) && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-slate-800">
            Start month:
          </span>
          {onStartChange ? (
            <>
              {MONTH_NAMES.map((label, i) => {
                const m = i + 1;
                const isActive = !isFlexible && start === m;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => onStartChange(m)}
                    aria-pressed={isActive}
                    className={`rounded-md border px-2 py-0.5 text-xs font-medium transition ${
                      isActive
                        ? "border-amber-300 bg-amber-100 text-amber-800"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => onStartChange(0)}
                aria-pressed={isFlexible}
                className={`rounded-md border px-2 py-0.5 text-xs font-medium transition ${
                  isFlexible
                    ? "border-amber-300 bg-amber-100 text-amber-800"
                    : "border-slate-200 bg-white text-slate-500 hover:bg-slate-100"
                }`}
                title="Let the season planner pick the best month"
              >
                Flexible
              </button>
            </>
          ) : (
            <span className="text-sm text-slate-600">
              {isFlexible ? "Flexible" : MONTH_NAMES_LONG[start - 1]}
            </span>
          )}
        </div>
        )}
        <p className="text-sm text-slate-600">
          <span className="font-medium text-slate-800">{startText}</span>{" "}
          · {tripLength} total ·{" "}
          {fitSummary}
          {totalCost > 0 && <> · ~{formatUsd(totalCost)} estimated</>}
        </p>
        {icsEvents.length > 0 && (
          <button
            type="button"
            onClick={downloadIcs}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100"
          >
            📅 Add to calendar ({icsEvents.length}{" "}
            {icsEvents.length === 1 ? "stop" : "stops"})
          </button>
        )}
      </div>

      {/* Per-leg detail rows */}
      <ul className="divide-y divide-slate-100 rounded-2xl border border-slate-200 bg-white">
        {legs.map((leg, i) => {
          const q = legQuality(leg);
          const range = ranges[i];
          const end = range
            ? new Date(range.end.getTime() - 86400000)
            : null;
          return (
            <li key={leg.region.id} className="flex items-center gap-3 px-4 py-3">
              <span className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-slate-100 text-xs font-bold text-slate-500">
                {i + 1}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-slate-900">
                  {leg.region.name}
                  <span className="font-normal text-slate-400">
                    {" "}
                    · {leg.region.country}
                  </span>
                </p>
                <p className="text-xs text-slate-500">
                  {range && end
                    ? `${fmtDate(range.start)} → ${fmtDate(end)}`
                    : "Dates TBD"}
                  {leg.months.length > 0 && (
                    <>
                      {" · "}
                      {leg.months
                        .map((m) => climateForMonth(leg.region, m).season)
                        .join("/")}{" "}
                      season
                    </>
                  )}
                </p>
              </div>
              <span
                className={`flex-none rounded-full border px-2 py-0.5 text-xs font-semibold ${q.chip}`}
              >
                {q.label}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
