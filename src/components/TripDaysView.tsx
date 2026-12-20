"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
  MAX_PLAN_NOTE,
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
import { useRefreshOnFocus } from "@/lib/use-refresh-on-focus";
import type { Sight } from "@/types";

interface TripDay {
  day: DayStamp;
  regionId: string;
  place: string;
}

/**
 * Every day of the trip, in order, with where you are. End is exclusive.
 *
 * Only for a trip with exact dates. A trip still planned by month gets its
 * dates from today — the start month rolls on as months pass — so plans
 * pinned to those days would drift out of the trip without anyone changing
 * it. Until the dates are locked in there are no days to plan.
 */
export function tripDays(trip: SavedTripLite): TripDay[] {
  if (!isBooked(trip)) return [];
  const legs = tripSlimLegs(trip);
  const ranges = tripDateRanges(trip, legs);
  // In date order, so when two stays overlap the shared day goes to the one
  // that started first — the stop you're leaving — whatever the stop order.
  const dated = legs
    .map((leg, i) => ({ leg, r: ranges[i] }))
    .filter((x): x is { leg: (typeof legs)[number]; r: NonNullable<(typeof ranges)[number]> } => !!x.r)
    .sort((a, b) => a.r.start.getTime() - b.r.start.getTime());
  const out: TripDay[] = [];
  const seen = new Set<string>();
  for (const { leg, r } of dated) {
    for (let d = new Date(r.start); d < r.end; d.setDate(d.getDate() + 1)) {
      const day = formatDay(d);
      if (seen.has(day)) continue;
      seen.add(day);
      out.push({ day, regionId: leg.region.id, place: leg.region.name });
    }
  }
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

/**
 * Bookings that pin a day: arrivals, departures, check-ins and check-outs.
 * Keyed by booking and line, not text — two flights on one day with the same
 * airline and no code read the same.
 */
function anchorsOn(reservations: Reservation[], day: DayStamp): { key: string; text: string }[] {
  const out: { key: string; text: string }[] = [];
  for (const r of reservations) {
    const who = r.provider || KIND_META[r.kind].label;
    const ref = r.reference ? ` · ${r.reference}` : "";
    if (r.start === day) {
      out.push({
        key: `${r.id}:start`,
        text:
          r.kind === "stay"
            ? `${KIND_META.stay.icon} Check in: ${who}${ref}`
            : `${KIND_META[r.kind].icon} ${who}${ref}`,
      });
    }
    if (r.kind === "stay" && r.end === day) {
      out.push({ key: `${r.id}:end`, text: `${KIND_META.stay.icon} Check out: ${who}` });
    }
  }
  return out;
}

/**
 * One fetch per destination for as long as the app is open (sights are
 * static data). Only a good answer is kept: a failed or refused fetch is
 * forgotten, so the next form asks again rather than showing no ideas until
 * a full reload.
 */
const sightCache = new Map<string, Promise<Sight[]>>();
function sightsFor(regionId: string): Promise<Sight[]> {
  let p = sightCache.get(regionId);
  if (!p) {
    const forget = () => {
      sightCache.delete(regionId);
      return [] as Sight[];
    };
    p = fetch(`/api/region-detail?id=${encodeURIComponent(regionId)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((d: { sights?: Sight[] }) => (Array.isArray(d.sights) ? d.sights : forget()))
      .catch(forget);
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
  place?: string;
}

/** A pin as one string, to tell whether it's changed. */
const pinKey = (pin: Pin | null) => (pin ? `${pin.lat},${pin.lng},${pin.name}` : "");

/** Whether a plan's title still names its pin's place ("… at 8" does). */
const names = (title: string, pin: Pin) => title.toLowerCase().includes(pin.name.toLowerCase());

/** What a plan's form holds. */
interface PlanFields {
  day: string;
  time: string;
  title: string;
  note: string;
  pin: Pin | null;
}

/** A plan as stored, in its form's terms; all empty for a new one. */
function fieldsOf(item?: PlanItem): PlanFields {
  return {
    day: item?.day ?? "",
    time: item?.time ?? "",
    title: item?.title ?? "",
    note: item?.note ?? "",
    pin:
      item?.lat != null && item?.lng != null
        ? { lat: item.lat, lng: item.lng, name: item.place ?? item.title }
        : null,
  };
}

const sameFields = (a: PlanFields, b: PlanFields) =>
  a.day === b.day &&
  a.time === b.time &&
  a.title === b.title &&
  a.note === b.note &&
  pinKey(a.pin) === pinKey(b.pin);

/**
 * A form's fields once its plan has changed elsewhere from `was` to `now`:
 * the ones changed in the form stay as they are, the rest follow the plan.
 */
function follow(form: PlanFields, was: PlanFields, now: PlanFields): PlanFields {
  const next: PlanFields = {
    day: form.day === was.day ? now.day : form.day,
    time: form.time === was.time ? now.time : form.time,
    title: form.title === was.title ? now.title : form.title,
    note: form.note === was.note ? now.note : form.note,
    pin: pinKey(form.pin) === pinKey(was.pin) ? now.pin : form.pin,
  };
  // A pin goes with the title naming it, as typing in the title has it: a
  // title changed here keeps the form's own pin over one from elsewhere
  // that it doesn't name.
  if (form.title !== was.title && next.pin && !names(next.title, next.pin)) next.pin = form.pin;
  return next;
}

/** Where focus is in a plan's form: the field (its data-field), and what's
 *  selected in it, where it can say. */
interface FocusSpot {
  field: string;
  start: number | null;
  end: number | null;
  direction: "forward" | "backward" | "none" | null;
}

/** The focused field of a form, and what's selected in it. */
function focusIn(box: HTMLElement): FocusSpot | null {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement) || !box.contains(el) || !el.dataset.field) return null;
  const spot: FocusSpot = { field: el.dataset.field, start: null, end: null, direction: null };
  if (el instanceof HTMLInputElement) {
    try {
      // null for a field with no text to select, such as the time.
      spot.start = el.selectionStart;
      spot.end = el.selectionEnd;
      spot.direction = el.selectionDirection;
    } catch {
      // Older browsers throw there instead.
    }
  }
  return spot;
}

/** An edit open in a plan's form: the plan as it last drew it, and what it
 *  holds; and where focus was in it, as it was last drawn. */
interface KeptEdit {
  id: string;
  seen: PlanFields;
  form: PlanFields;
  focus?: FocusSpot | null;
}

interface Pin {
  lat: number;
  lng: number;
  /** The sight's name: the title keeps the pin while it still says this. */
  name: string;
}

function ItemForm({
  initial,
  days,
  regionId,
  plannedTitles,
  onSave,
  onCancel,
  onDirtyChange,
  kept,
}: {
  initial?: PlanItem;
  /** Offered when editing, so a plan can move to another day. */
  days?: TripDay[];
  regionId?: string;
  plannedTitles: Set<string>;
  onSave: (draft: FormDraft) => string | null;
  onCancel?: () => void;
  /** Told whether the form holds anything that closing it would lose. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Where an edit is kept as it goes, to carry on from if the form is drawn
   *  again (see TripDaysView's editKept). */
  kept?: { current: KeptEdit | null };
}) {
  // Drawn again mid-edit, it carries on from what was in the form rather
  // than starting over from the plan as stored.
  const [seed] = useState(() =>
    initial && kept?.current?.id === initial.id ? kept.current : null
  );
  const stored = fieldsOf(initial);
  const start = seed?.form ?? stored;
  const [day, setDay] = useState(start.day);
  const [time, setTime] = useState(start.time);
  const [title, setTitle] = useState(start.title);
  const [note, setNote] = useState(start.note);
  const [pin, setPin] = useState<Pin | null>(start.pin);
  const [error, setError] = useState<string | null>(null);
  const [ideas, setIdeas] = useState<Sight[]>([]);
  const form: PlanFields = { day, time, title, note, pin };

  // The plan as stored when last drawn, to tell what's been changed here from
  // what's been changed elsewhere since.
  const [seen, setSeen] = useState<PlanFields>(() => seed?.seen ?? stored);
  if (!sameFields(seen, stored)) {
    // Changed elsewhere while open, by a sync or the other device's move:
    // what's been changed here stays, and the rest follows, so saving
    // doesn't put back what the plan held before.
    const next = follow(form, seen, stored);
    setDay(next.day);
    setTime(next.time);
    setTitle(next.title);
    setNote(next.note);
    setPin(next.pin);
    setSeen(stored);
  }
  // What closing it would lose: never a change made elsewhere, followed above.
  const dirty = !sameFields(form, stored);
  useEffect(() => {
    onDirtyChange?.(dirty);
    // Closed, it has nothing left to lose.
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  const id = initial?.id;
  useEffect(() => {
    if (kept && id) kept.current = { id, seen, form: { day, time, title, note, pin } };
  }, [kept, id, seen, day, time, title, note, pin]);

  // Moved to another list, by a sync or the trip's dates, the form is drawn
  // anew there (see TripDaysView's editKept), and the field being typed in
  // leaves the page, taking focus with it: typing would go nowhere. So as the
  // form goes, note where focus is in it, and put it back in the one drawn
  // anew. Only if it was in it: focus moved on purpose, such as to another
  // plan's buttons, stays put. (Moved within its list, the form stays the
  // same, and React keeps focus where it was.)
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    // Noted on the edit this form carries on from, as the form before it went.
    const spot = seed?.focus;
    if (el && spot) {
      const field = el.querySelector<HTMLElement>(`[data-field="${spot.field}"]`);
      field?.focus();
      // Not for a field with no text to select, such as the time.
      if (field instanceof HTMLInputElement && spot.start !== null) {
        field.setSelectionRange(spot.start, spot.end, spot.direction ?? undefined);
      }
    }
    return () => {
      if (el && kept && id && kept.current?.id === id) kept.current.focus = focusIn(el);
    };
  }, [kept, id, seed]);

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
      ...(pin ? { lat: pin.lat, lng: pin.lng, place: pin.name } : {}),
    });
    if (err) {
      setError(err);
      return;
    }
    if (!initial) {
      setTime("");
      setTitle("");
      setNote("");
      setPin(null);
    }
    setError(null);
  }

  const unplanned = ideas.filter((s) => !plannedTitles.has(s.name.toLowerCase()));

  return (
    <div ref={box} className="space-y-2">
      {unplanned.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-slate-400">Ideas:</span>
          {unplanned.slice(0, 8).map((s) => (
            <button
              key={s.name}
              type="button"
              onClick={() => {
                setTitle(s.name);
                setPin({ lat: s.lat, lng: s.lng, name: s.name });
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
              data-field="day"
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
            data-field="time"
            className="mt-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
          />
        </label>
        <label className="min-w-[10rem] flex-1 text-xs font-medium text-slate-600">
          <span className="block">Plan</span>
          <input
            value={title}
            onChange={(e) => {
              const next = e.target.value;
              setTitle(next);
              // Adding to a sight's name ("… at 8") keeps its place; typing
              // something that no longer names it is a different plan.
              if (pin && !names(next, pin)) setPin(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
            maxLength={MAX_PLAN_TITLE}
            placeholder="Whale-watching boat, lunch at the market…"
            aria-label="What's the plan"
            data-field="title"
            className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
          />
        </label>
      </div>
      {pin && (
        <p className="flex items-center gap-1 text-[11px] text-slate-500">
          📍 On the map as {pin.name}
          <button
            type="button"
            onClick={() => setPin(null)}
            aria-label="Remove the map pin"
            data-field="unpin"
            className="rounded px-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            ×
          </button>
        </p>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={MAX_PLAN_NOTE}
          placeholder="Note (optional): meeting point, what to bring…"
          aria-label="Note"
          data-field="note"
          className="min-w-[12rem] flex-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
        />
        <button
          type="button"
          onClick={submit}
          data-field="save"
          className="rounded-lg bg-sky-800 px-3 py-1.5 text-sm font-semibold text-white hover:bg-sky-900"
        >
          {initial ? "Save" : "Add to this day"}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            data-field="cancel"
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
    // Another tab changing the trip's dates moves the days as well as the plans.
    const onStorage = () => {
      loadTrip();
      reload();
    };
    loadTrip();
    reload();
    window.addEventListener(SAVED_TRIPS_EVENT, loadTrip);
    window.addEventListener(TRIP_RECORDS_EVENT, reload);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(SAVED_TRIPS_EVENT, loadTrip);
      window.removeEventListener(TRIP_RECORDS_EVENT, reload);
      window.removeEventListener("storage", onStorage);
    };
  }, [tripId, reload]);

  // Reconcile with the cloud on sign-in, like the journal does for its own —
  // and again when the tab comes back, so a laptop left open on this page
  // picks up what was planned on the phone.
  const userId = user?.id;
  const cancelSync = useRef<() => void>(() => {});
  const syncPlans = useCallback(() => {
    if (!userId) return;
    cancelSync.current();
    let cancelled = false;
    cancelSync.current = () => {
      cancelled = true;
    };
    void (async () => {
      for (const entity of [PLAN_ENTITY, RESERVATION_ENTITY]) {
        await syncRecords(userId, tripId, entity);
        if (cancelled) return;
      }
      reload();
    })();
  }, [userId, tripId, reload]);
  useEffect(() => {
    syncPlans();
    return () => cancelSync.current();
  }, [syncPlans]);
  useRefreshOnFocus(syncPlans);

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

  // Whether the plan form open for editing, and the one open for adding,
  // hold anything that closing them would lose (see openEdit and openAdd).
  const editDirty = useRef(false);
  // The plan being edited, as its form stands, and where focus is in it. Kept
  // here as well as in the form: a sync moving the plan to another day, or the
  // trip's dates moving it into or out of "Outside the trip's dates", draws it
  // in another list, where React builds its form anew. Cleared when an edit is opened, so one opened
  // anew starts from the plan as stored; a form for another plan wouldn't
  // take it up anyway (see ItemForm's kept).
  const editKept = useRef<KeptEdit | null>(null);
  const addDirty = useRef(false);
  const markEditDirty = useCallback((dirty: boolean) => {
    editDirty.current = dirty;
  }, []);
  const markAddDirty = useCallback((dirty: boolean) => {
    addDirty.current = dirty;
  }, []);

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

  // One plan open for editing at a time, and one for adding: opening another
  // closes it, so first asks if that would lose what's in it.
  function openEdit(id: string) {
    if (
      editing !== null &&
      editDirty.current &&
      !window.confirm("Discard your unsaved changes to the plan you're editing?")
    ) {
      return;
    }
    if (id !== editing) editKept.current = null;
    setEditing(id);
  }
  function openAdd(day: DayStamp) {
    if (
      adding !== null &&
      addDirty.current &&
      !window.confirm(`Discard the plan you were adding for ${fmtLong(adding)}?`)
    ) {
      return;
    }
    setAdding(day);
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
      place: d.place,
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
            onDirtyChange={markEditDirty}
            kept={editKept}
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
            onClick={() => openEdit(item.id)}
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
        </p>
      </header>

      {stranded.length > 0 && (
        <section
          aria-label="Plans outside the trip's dates"
          className="rounded-2xl border border-amber-300 bg-amber-50 p-4"
        >
          <h2 className="font-semibold text-amber-900">Outside the trip&apos;s dates now</h2>
          <p className="text-sm text-amber-900">
            {isBooked(trip)
              ? "The trip's dates changed. Move these to a day you'll be there, or delete them."
              : "These were planned for exact dates this trip doesn't have now. Lock in its dates to move them back, or delete them."}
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
                      onDirtyChange={markEditDirty}
                      kept={editKept}
                    />
                  </div>
                ) : (
                  <span className="flex items-center gap-2 py-1.5">
                    <span className="w-24 flex-none text-xs text-amber-800">{fmtLong(i.day)}</span>
                    <span className="min-w-0 flex-1 truncate">{i.title}</span>
                    <button
                      type="button"
                      onClick={() => openEdit(i.id)}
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
        <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
          {isBooked(trip) ? (
            <p>Give this trip&apos;s stops dates, and each day will appear here to plan.</p>
          ) : (
            <>
              <p>
                A day-by-day plan needs the trip&apos;s exact dates. While it&apos;s
                planned by month, its dates move as the months pass, and plans
                would drift off their days.
              </p>
              <Link
                href={`/trips/${tripId}`}
                className="mt-3 inline-block font-medium text-teal-700 hover:underline"
              >
                Lock in dates on the trip page →
              </Link>
            </>
          )}
        </div>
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
                      <li key={a.key}>{a.text}</li>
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
                      onDirtyChange={markAddDirty}
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => openAdd(day)}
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
