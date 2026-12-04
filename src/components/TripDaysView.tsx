"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  getTrip,
  isBooked,
  SAVED_TRIPS_EVENT,
  type DayStamp,
  type SavedTripLite,
} from "@/lib/saved-trips";
import { TRIP_RECORDS_EVENT } from "@/lib/trip-records";
import { tripDateRanges } from "@/lib/trip-plan";
import { tripSlimLegs } from "@/lib/trip-plan-slim";
import { formatDay } from "@/lib/season";
import {
  applyBestOrder,
  bestOrder,
  itemsOn,
  listPlan,
  mapLink,
  moveItem,
  PLAN_ENTITY,
  removePlanItem,
  routeKm,
  savePlanItem,
  MAX_PLAN_TITLE,
  type PlanItem,
} from "@/lib/day-plan";
import {
  KIND_META,
  listReservations,
  RESERVATION_ENTITY,
  type Reservation,
} from "@/lib/reservations";
import { useAuth } from "@/lib/contexts/auth-context";
import { mirrorRecord, syncRecords } from "@/lib/supabase/trip-records";
import { useDocumentTitle } from "@/lib/use-document-title";
import type { Sight } from "@/types";

interface TripDay {
  day: DayStamp;
  regionId: string;
  place: string;
}

/** Every dated day of the trip, in order, with where you are. End is exclusive. */
export function tripDays(trip: SavedTripLite): TripDay[] {
  const legs = tripSlimLegs(trip);
  const ranges = tripDateRanges(trip, legs);
  const out: TripDay[] = [];
  const seen = new Set<string>();
  legs.forEach((leg, i) => {
    const r = ranges[i];
    if (!r) return;
    for (let d = new Date(r.start); d < r.end; d.setDate(d.getDate() + 1)) {
      const day = formatDay(d);
      if (seen.has(day)) continue; // a travel day belongs to the stop you leave
      seen.add(day);
      out.push({ day, regionId: leg.region.id, place: leg.region.name });
    }
  });
  return out.sort((a, b) => a.day.localeCompare(b.day));
}

function fmtLong(day: DayStamp): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/** Bookings that pin a day: arrivals, departures, check-ins and check-outs. */
function anchorsOn(reservations: Reservation[], day: DayStamp): string[] {
  const out: string[] = [];
  for (const r of reservations) {
    const who = r.provider || KIND_META[r.kind].label;
    const ref = r.reference ? ` · ${r.reference}` : "";
    if (r.start === day) {
      out.push(
        r.kind === "stay"
          ? `${KIND_META.stay.icon} Check in: ${who}${ref}`
          : `${KIND_META[r.kind].icon} ${who}${ref}`
      );
    }
    if (r.kind === "stay" && r.end === day) {
      out.push(`${KIND_META.stay.icon} Check out: ${who}`);
    }
  }
  return out;
}

/** One fetch per destination per page visit; sights are static data. */
const sightCache = new Map<string, Promise<Sight[]>>();
function sightsFor(regionId: string): Promise<Sight[]> {
  let p = sightCache.get(regionId);
  if (!p) {
    p = fetch(`/api/region-detail?id=${encodeURIComponent(regionId)}`)
      .then((r) => (r.ok ? r.json() : { sights: [] }))
      .then((d: { sights?: Sight[] }) => (Array.isArray(d.sights) ? d.sights : []))
      .catch(() => {
        sightCache.delete(regionId); // offline: try again next time
        return [];
      });
    sightCache.set(regionId, p);
  }
  return p;
}

interface FormDraft {
  day?: DayStamp;
  time: string;
  title: string;
  note: string;
  lat?: number;
  lng?: number;
}

function ItemForm({
  initial,
  days,
  regionId,
  plannedTitles,
  onSave,
  onCancel,
}: {
  initial?: PlanItem;
  /** Offered when editing, so a plan can move to another day. */
  days?: TripDay[];
  regionId?: string;
  plannedTitles: Set<string>;
  onSave: (draft: FormDraft) => string | null;
  onCancel?: () => void;
}) {
  const [day, setDay] = useState(initial?.day ?? "");
  const [time, setTime] = useState(initial?.time ?? "");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(
    initial?.lat != null && initial?.lng != null ? { lat: initial.lat, lng: initial.lng } : null
  );
  const [error, setError] = useState<string | null>(null);
  const [ideas, setIdeas] = useState<Sight[]>([]);

  useEffect(() => {
    if (!regionId || initial) return;
    let live = true;
    void sightsFor(regionId).then((s) => {
      if (live) setIdeas(s);
    });
    return () => {
      live = false;
    };
  }, [regionId, initial]);

  function submit() {
    const err = onSave({
      day: days ? day : undefined,
      time,
      title,
      note,
      ...(coords ?? {}),
    });
    if (err) {
      setError(err);
      return;
    }
    if (!initial) {
      setTime("");
      setTitle("");
      setNote("");
      setCoords(null);
    }
    setError(null);
  }

  const unplanned = ideas.filter((s) => !plannedTitles.has(s.name.toLowerCase()));

  return (
    <div className="space-y-2">
      {unplanned.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-slate-400">Ideas:</span>
          {unplanned.slice(0, 8).map((s) => (
            <button
              key={s.name}
              type="button"
              onClick={() => {
                setTitle(s.name);
                setCoords({ lat: s.lat, lng: s.lng });
              }}
              className="rounded-full border border-slate-200 px-2 py-0.5 text-xs text-slate-600 hover:border-teal-400 hover:text-teal-800"
            >
              + {s.name}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-end gap-2">
        {days && (
          <label className="text-xs font-medium text-slate-600">
            <span className="block">Day</span>
            <select
              value={day}
              onChange={(e) => setDay(e.target.value)}
              aria-label="Day"
              className="mt-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
            >
              {!days.some((d) => d.day === day) && day && (
                <option value={day}>{fmtLong(day)} (outside the trip)</option>
              )}
              {days.map((d) => (
                <option key={d.day} value={d.day}>
                  {fmtLong(d.day)} · {d.place}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="text-xs font-medium text-slate-600">
          <span className="block">Time</span>
          <input
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            aria-label="Time (optional)"
            className="mt-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
          />
        </label>
        <label className="min-w-[10rem] flex-1 text-xs font-medium text-slate-600">
          <span className="block">Plan</span>
          <input
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              // A typed-over idea is no longer that place.
              setCoords(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
            maxLength={MAX_PLAN_TITLE}
            placeholder="Whale-watching boat, lunch at the market…"
            aria-label="What's the plan"
            className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
          />
        </label>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Note (optional): meeting point, what to bring…"
          aria-label="Note"
          className="min-w-[12rem] flex-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
        />
        <button
          type="button"
          onClick={submit}
          className="rounded-lg bg-sky-800 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-900"
        >
          {initial ? "Save" : "Add to this day"}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-100"
          >
            Cancel
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-sm text-rose-700">
          {error}
        </p>
      )}
    </div>
  );
}

export function TripDaysView({ tripId }: { tripId: string }) {
  const { user } = useAuth();
  const [trip, setTrip] = useState<SavedTripLite | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  const [items, setItems] = useState<PlanItem[]>([]);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [adding, setAdding] = useState<DayStamp | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  useDocumentTitle(trip ? `${trip.name} — days` : undefined);

  const reload = useCallback(() => {
    setItems(listPlan(tripId));
    setReservations(listReservations(tripId));
  }, [tripId]);

  useEffect(() => {
    const loadTrip = () => {
      setTrip(getTrip(tripId));
      setLoaded(true);
    };
    loadTrip();
    reload();
    window.addEventListener(SAVED_TRIPS_EVENT, loadTrip);
    window.addEventListener(TRIP_RECORDS_EVENT, reload);
    window.addEventListener("storage", reload);
    return () => {
      window.removeEventListener(SAVED_TRIPS_EVENT, loadTrip);
      window.removeEventListener(TRIP_RECORDS_EVENT, reload);
      window.removeEventListener("storage", reload);
    };
  }, [tripId, reload]);

  // Reconcile with the cloud on sign-in, like the journal does for its own.
  useEffect(() => {
    if (!user) return;
    const userId = user.id;
    let cancelled = false;
    (async () => {
      for (const entity of [PLAN_ENTITY, RESERVATION_ENTITY]) {
        await syncRecords(userId, tripId, entity);
        if (cancelled) return;
      }
      reload();
    })();
    return () => {
      cancelled = true;
    };
  }, [user?.id, tripId, reload]);

  const changed = useCallback(
    (ids: string[]) => {
      reload();
      if (user) for (const id of ids) void mirrorRecord(user.id, tripId, PLAN_ENTITY, id);
    },
    [reload, tripId, user]
  );

  const days = useMemo(() => (trip ? tripDays(trip) : []), [trip]);
  const dayset = useMemo(() => new Set(days.map((d) => d.day)), [days]);
  // Kept, not hidden: plans for days the trip no longer covers (its dates
  // moved) are still the traveler's, and they need to see them to move them.
  const stranded = useMemo(() => items.filter((i) => !dayset.has(i.day)), [items, dayset]);

  if (!loaded) return <div className="h-40 animate-pulse rounded-2xl bg-slate-100" />;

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

  function save(existing: PlanItem | undefined, day: DayStamp, d: FormDraft) {
    const r = savePlanItem(tripId, {
      id: existing?.id,
      day: d.day || day,
      time: d.time,
      title: d.title,
      note: d.note,
      lat: d.lat,
      lng: d.lng,
    });
    if (!r.ok) return r.error;
    if (existing) setEditing(null);
    changed([r.item.id]);
    return null;
  }

  function remove(item: PlanItem) {
    if (removePlanItem(tripId, item.id)) changed([item.id]);
  }

  function renderItem(item: PlanItem, dayItems: PlanItem[], regionId?: string) {
    if (editing === item.id) {
      return (
        <li key={item.id} className="rounded-xl border border-amber-300 bg-amber-50 p-3">
          <ItemForm
            initial={item}
            days={days}
            regionId={regionId}
            plannedTitles={new Set()}
            onSave={(d) => save(item, item.day, d)}
            onCancel={() => setEditing(null)}
          />
        </li>
      );
    }
    const untimed = dayItems.filter((i) => !i.time);
    const pos = untimed.findIndex((i) => i.id === item.id);
    const link = mapLink(item);
    return (
      <li key={item.id} className="flex items-start gap-3 px-3 py-2">
        <span className="w-12 flex-none pt-0.5 text-xs font-semibold tabular-nums text-slate-500">
          {item.time ?? "—"}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm text-slate-800">
            {item.title}
            {link && (
              <a
                href={link}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`${item.title} on Google Maps`}
                className="ml-1.5 text-xs text-teal-700 hover:underline"
              >
                map ↗
              </a>
            )}
          </span>
          {item.note && <span className="block text-xs text-slate-500">{item.note}</span>}
        </span>
        <span className="flex flex-none items-center gap-2 text-xs">
          {!item.time && untimed.length > 1 && (
            <>
              <button
                type="button"
                disabled={pos === 0}
                onClick={() => changed(moveItem(tripId, item.id, -1))}
                aria-label={`Move ${item.title} earlier`}
                className="text-slate-500 hover:text-slate-900 disabled:opacity-30"
              >
                ↑
              </button>
              <button
                type="button"
                disabled={pos === untimed.length - 1}
                onClick={() => changed(moveItem(tripId, item.id, 1))}
                aria-label={`Move ${item.title} later`}
                className="text-slate-500 hover:text-slate-900 disabled:opacity-30"
              >
                ↓
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setEditing(item.id)}
            aria-label={`Edit ${item.title}`}
            className="font-medium text-teal-700 hover:underline"
          >
            Edit
          </button>
          <button
            type="button"
            onClick={() => remove(item)}
            aria-label={`Delete ${item.title}`}
            className="font-medium text-rose-600 hover:underline"
          >
            Delete
          </button>
        </span>
      </li>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6 px-4 py-8">
      <header>
        <Link
          href={`/trips/${tripId}`}
          className="text-sm font-medium text-slate-500 transition hover:text-slate-800"
        >
          ← {trip.name}
        </Link>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-900">Day by day</h1>
        <p className="mt-1 text-sm text-slate-500">
          What you&apos;re doing each day, with your bookings alongside.
          {!isBooked(trip) &&
            " These dates follow your planned months — lock in exact dates on the trip page and plans stay on their days."}
        </p>
      </header>

      {stranded.length > 0 && (
        <section
          aria-label="Plans outside the trip's dates"
          className="rounded-2xl border border-amber-300 bg-amber-50 p-4"
        >
          <h2 className="font-semibold text-amber-900">Outside the trip&apos;s dates now</h2>
          <p className="text-sm text-amber-900">
            The trip&apos;s dates changed. Move these to a day you&apos;ll be there, or delete them.
          </p>
          <ul className="mt-2 divide-y divide-amber-200">
            {stranded.map((i) => (
              <li key={i.id} className="text-sm">
                {editing === i.id ? (
                  <div className="py-2">
                    <ItemForm
                      initial={i}
                      days={days}
                      plannedTitles={new Set()}
                      onSave={(d) => save(i, i.day, d)}
                      onCancel={() => setEditing(null)}
                    />
                  </div>
                ) : (
                  <span className="flex items-center gap-2 py-1.5">
                    <span className="w-24 flex-none text-xs text-amber-800">{fmtLong(i.day)}</span>
                    <span className="min-w-0 flex-1 truncate">{i.title}</span>
                    <button
                      type="button"
                      onClick={() => setEditing(i.id)}
                      aria-label={`Move ${i.title}`}
                      className="text-xs font-medium text-teal-700 hover:underline"
                    >
                      Move
                    </button>
                    <button
                      type="button"
                      onClick={() => remove(i)}
                      aria-label={`Delete ${i.title}`}
                      className="text-xs font-medium text-rose-600 hover:underline"
                    >
                      Delete
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {days.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
          Add stops with dates to this trip, and each day will appear here to plan.
        </p>
      ) : (
        <ol className="space-y-3">
          {days.map(({ day, regionId, place }, index) => {
            const dayItems = itemsOn(items, day);
            const anchors = anchorsOn(reservations, day);
            const placed = dayItems.filter((i) => !i.time && i.lat != null);
            const km = routeKm(dayItems);
            const suggested = bestOrder(dayItems);
            const current = dayItems.filter((i) => !i.time).map((i) => i.id);
            const canReorder =
              placed.length >= 3 && suggested.join() !== current.join() && routeKm(
                suggested.map((id) => dayItems.find((i) => i.id === id)!)
              ) < km - 0.05;
            const newPlace = index === 0 || days[index - 1].regionId !== regionId;
            return (
              <li
                key={day}
                aria-label={`${fmtLong(day)}, ${place}`}
                className="rounded-2xl border border-slate-200 bg-white shadow-sm"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-100 px-4 py-2.5">
                  <h2 className="text-sm font-semibold text-slate-900">
                    {fmtLong(day)}{" "}
                    <span className={newPlace ? "text-teal-700" : "font-normal text-slate-500"}>
                      · {place}
                    </span>
                  </h2>
                  <span className="flex items-center gap-3 text-xs text-slate-500">
                    {placed.length >= 2 && <span>≈ {km.toFixed(1)} km between stops</span>}
                    {canReorder && (
                      <button
                        type="button"
                        onClick={() => changed(applyBestOrder(tripId, day))}
                        className="font-medium text-teal-700 hover:underline"
                      >
                        Best order
                      </button>
                    )}
                  </span>
                </div>
                {anchors.length > 0 && (
                  <ul className="border-b border-slate-100 px-4 py-1.5 text-xs text-slate-600">
                    {anchors.map((a) => (
                      <li key={a}>{a}</li>
                    ))}
                  </ul>
                )}
                {dayItems.length > 0 && (
                  <ul className="divide-y divide-slate-100">
                    {dayItems.map((i) => renderItem(i, dayItems, regionId))}
                  </ul>
                )}
                <div className="px-4 py-2.5">
                  {adding === day ? (
                    <ItemForm
                      regionId={regionId}
                      plannedTitles={new Set(dayItems.map((i) => i.title.toLowerCase()))}
                      onSave={(d) => save(undefined, day, d)}
                      onCancel={() => setAdding(null)}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => setAdding(day)}
                      aria-label={`Add a plan for ${fmtLong(day)}`}
                      className="text-xs font-medium text-teal-700 hover:underline"
                    >
                      + Add a plan
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
