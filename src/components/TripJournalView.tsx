"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { getTrip, type DayStamp, type SavedTripLite } from "@/lib/saved-trips";
import { SAVED_TRIPS_EVENT } from "@/lib/saved-trips";
import { TRIP_RECORDS_EVENT, notifyTripRecordsChanged } from "@/lib/trip-records";
import { listEntries, type JournalEntry } from "@/lib/journal";
import { listExpenses, type Expense } from "@/lib/expenses";
import { stopOnDay, tripDateRanges } from "@/lib/trip-plan";
import { currencyFromInfo } from "@/lib/money";
import { tripSlimLegs } from "@/lib/trip-plan-slim";
import { findActiveLeg, formatDay } from "@/lib/season";
import { JournalSection } from "@/components/JournalSection";
import { ExpenseSection } from "@/components/ExpenseSection";
import { useAuth } from "@/lib/contexts/auth-context";
import { JOURNAL_ENTITY } from "@/lib/journal";
import { DUP_OK_ENTITY, EXPENSE_ENTITY } from "@/lib/expenses";
import { FX_ENTITY } from "@/lib/fx";
import { TRAVELER_ENTITY } from "@/lib/travelers";
import { mirrorRecord, syncRecords } from "@/lib/supabase/trip-records";
import { useDocumentTitle } from "@/lib/use-document-title";
import { useToday } from "@/lib/use-today";

/**
 * The day a new entry should default to: today while the trip is under way,
 * otherwise its first dated day. Someone logging an expense mid-trip should
 * not have to fix the date first; someone writing up a finished trip is
 * better served starting at its beginning than at today's unrelated date.
 *
 * A day between two stays, a travel day say, is under way too: before, it
 * offered the trip's first day, weeks back.
 */
function defaultDayFor(
  ranges: ({ start: Date; end: Date } | null)[],
  now: Date
): DayStamp {
  if (findActiveLeg(ranges, now)) return formatDay(now);
  const dated = ranges.filter((r): r is { start: Date; end: Date } => r != null);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const today = day(now);
  if (
    dated.some((r) => day(r.start) <= today) &&
    dated.some((r) => today < day(r.end))
  ) {
    return formatDay(now);
  }
  return dated.length > 0 ? formatDay(dated[0].start) : formatDay(now);
}

export function TripJournalView({ tripId }: { tripId: string }) {
  const { user } = useAuth();
  // Today in the visitor's browser. A trip planned by month gets its dates from
  // it, and a new entry defaults to it while the trip is under way; both move
  // on at midnight (see useToday). Before, the default day was worked out once,
  // so a journal left open overnight offered yesterday. Null only while the
  // page hydrates.
  const today = useToday();
  const [trip, setTrip] = useState<SavedTripLite | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);

  useDocumentTitle(trip ? `${trip.name} — journal` : undefined);

  const reloadRecords = useCallback(() => {
    setEntries(listEntries(tripId));
    setExpenses(listExpenses(tripId));
  }, [tripId]);

  /**
   * A local write already succeeded before this runs, so the cloud push is
   * fire-and-forget: a failure shows on the sync badge rather than blocking
   * the entry or rolling it back. Signed out, it's a no-op and the journal
   * simply stays on this device.
   */
  const onRecordChanged = useCallback(
    (entity: string) => (id: string) => {
      reloadRecords();
      if (user) void mirrorRecord(user.id, tripId, entity, id);
    },
    [reloadRecords, tripId, user]
  );

  useEffect(() => {
    setTrip(getTrip(tripId));
    setLoaded(true);
    reloadRecords();

    const onTrips = () => setTrip(getTrip(tripId));
    // `storage` catches another tab editing the same trip's journal.
    window.addEventListener(SAVED_TRIPS_EVENT, onTrips);
    window.addEventListener(TRIP_RECORDS_EVENT, reloadRecords);
    window.addEventListener("storage", reloadRecords);
    return () => {
      window.removeEventListener(SAVED_TRIPS_EVENT, onTrips);
      window.removeEventListener(TRIP_RECORDS_EVENT, reloadRecords);
      window.removeEventListener("storage", reloadRecords);
    };
  }, [tripId, reloadRecords]);

  // On sign-in (and on arriving signed in), reconcile both entities with the
  // cloud: pull, last-write-wins merge including tombstones, write back, push
  // whatever local won. Keyed on user.id so a token refresh doesn't re-run it.
  useEffect(() => {
    if (!user) return;
    const userId = user.id;
    let cancelled = false;
    (async () => {
      // FX rates ride along: a rate confirmed on the phone should not have
      // to be re-entered on the laptop. So do "these look-alikes are really
      // separate" marks — they were uploaded but never pulled back down, so
      // the warning came back on every other device. Travelers come before
      // the expenses that name them, so a fresh device never shows a split
      // between people it hasn't heard of yet.
      for (const entity of [JOURNAL_ENTITY, TRAVELER_ENTITY, EXPENSE_ENTITY, FX_ENTITY, DUP_OK_ENTITY]) {
        await syncRecords(userId, tripId, entity);
        if (cancelled) return;
      }
      // An event, not just our own reload: the expense list keeps its marks
      // in its own state and re-reads them on it.
      notifyTripRecordsChanged();
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.id, tripId, reloadRecords]);

  // Slim regions only — this is a client route, per the bundle-hygiene rule.
  const { ranges, placeFor } = useMemo(() => {
    if (!trip || !today) {
      return { ranges: [], placeFor: () => null };
    }
    const legs = tripSlimLegs(trip, today);
    const r = tripDateRanges(trip, legs, today);
    return {
      ranges: r,
      placeFor: (day: DayStamp) => stopOnDay(legs, r, day),
    };
  }, [trip, today]);

  const defaultDay = useMemo(
    () => (today ? defaultDayFor(ranges, today) : null),
    [ranges, today]
  );
  // The forms move on with the default only while it's today: at the midnight
  // a trip ends it falls back to the first day, and for a trip planned by
  // month it moves to next year's dates once the start month has passed.
  const defaultIsToday = today !== null && defaultDay === formatDay(today);

  // What you were most likely paying in on a given day. Reuses placeFor rather
  // than re-deriving the itinerary, and reads the currency off the slim
  // region's practical info — no heavy dataset reaches this route.
  const currencyForDay = useCallback(
    (day: DayStamp) => currencyFromInfo(placeFor(day)?.info?.currency),
    [placeFor]
  );

  // defaultDay is null only before the page knows today's date.
  if (!loaded || defaultDay === null) {
    return <div className="h-40 animate-pulse rounded-2xl bg-slate-100" />;
  }

  if (!trip) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-300 p-10 text-center">
        <p className="text-slate-600">This trip couldn&apos;t be found.</p>
        <Link
          href="/trips"
          className="mt-4 inline-block rounded-xl bg-sky-800 px-4 py-2 text-sm font-semibold text-white transition hover:bg-sky-900"
        >
          ← Back to trips
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-10 px-4 py-8">
      <header>
        <Link
          href={`/trips/${tripId}`}
          className="text-sm font-medium text-slate-500 transition hover:text-slate-800"
        >
          ← {trip.name}
        </Link>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-900">
          Journal
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Notes and spending for this trip. Stored on this device, and synced to
          your account when you&apos;re signed in.
        </p>
      </header>

      <JournalSection
        tripId={tripId}
        entries={entries}
        expenses={expenses}
        defaultDay={defaultDay}
        defaultIsToday={defaultIsToday}
        placeFor={placeFor}
        onChanged={onRecordChanged(JOURNAL_ENTITY)}
      />

      <ExpenseSection
        tripId={tripId}
        expenses={expenses}
        defaultDay={defaultDay}
        defaultIsToday={defaultIsToday}
        onChanged={onRecordChanged(EXPENSE_ENTITY)}
        currencyForDay={currencyForDay}
        placeFor={placeFor}
      />
    </div>
  );
}
