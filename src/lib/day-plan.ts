import type { DayStamp } from "@/lib/saved-trips";
import {
  deleteRecord,
  loadRecords,
  saveRecords,
  loadRecordsRaw,
  upsertRecord,
  type TripRecord,
} from "@/lib/trip-records";

/**
 * What you mean to do each day of a trip: "09:00 Samaná whale boat",
 * "Lunch at the market", in order.
 *
 * Timed items sort by their time; untimed ones keep the order you gave them
 * (or "best order", which walks them nearest-first when they have a place on
 * the map). Per-trip records like the journal, so they sync and are cleared
 * with the trip.
 */

export const PLAN_ENTITY = "planitem";
export const MAX_PLAN_TITLE = 120;
export const MAX_PLAN_NOTE = 500;

export interface PlanItem extends TripRecord {
  day: DayStamp;
  /** "HH:MM", 24-hour. Absent for "sometime that day". */
  time?: string;
  title: string;
  note?: string;
  /** Where it is, when it came from a sight — enables map links and best order. */
  lat?: number;
  lng?: number;
  /**
   * The sight the coordinates belong to. A title can grow ("El Limón
   * waterfall at 8") and keep the place; one that no longer names it can't.
   */
  place?: string;
  /** Position among the day's untimed items. */
  order: number;
}

export interface PlanDraft {
  id?: string;
  day: DayStamp;
  time?: string;
  title: string;
  note?: string;
  lat?: number;
  lng?: number;
  place?: string;
}

/** ISO date, but only a real calendar date — "2027-02-30" is not one. */
export function isoDay(v: unknown): string | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [y, m, d] = v.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? v : null;
}

/** "HH:MM", or null. Accepts "9:05" and returns "09:05". */
export function normalizeTime(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

function validCoords(lat: unknown, lng: unknown): boolean {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180
  );
}

/**
 * Rows come from storage and the cloud, written by any version of the app:
 * drop what can't be shown, repair what can — and never let a wrong-typed
 * field reach rendering (an object as a note throws) or sorting ("9:05"
 * sorts after "10:00" as text).
 */
function normalize(r: PlanItem): PlanItem | null {
  if (!isoDay(r.day)) return null;
  if (typeof r.title !== "string" || !r.title.trim()) return null;
  const out: PlanItem = {
    ...r,
    title: r.title.slice(0, MAX_PLAN_TITLE),
    order: Number.isFinite(r.order) ? r.order : 0,
  };
  const time = normalizeTime(r.time);
  if (time) out.time = time;
  else delete out.time;
  if (typeof r.note === "string" && r.note.trim()) out.note = r.note.slice(0, MAX_PLAN_NOTE);
  else delete out.note;
  if (!validCoords(r.lat, r.lng)) {
    delete out.lat;
    delete out.lng;
    delete out.place;
  } else if (typeof r.place !== "string" || !r.place.trim()) {
    delete out.place;
  }
  return out;
}

/** Timed first, by time; then untimed, in their given order. */
export function compareItems(a: PlanItem, b: PlanItem): number {
  if (a.time && b.time) return a.time.localeCompare(b.time) || a.order - b.order;
  if (a.time) return -1;
  if (b.time) return 1;
  return a.order - b.order || a.updatedAt - b.updatedAt;
}

export function listPlan(tripId: string): PlanItem[] {
  return loadRecords<PlanItem>(PLAN_ENTITY, tripId)
    .map(normalize)
    .filter((r): r is PlanItem => r !== null)
    .sort((a, b) => a.day.localeCompare(b.day) || compareItems(a, b));
}

export function itemsOn(items: PlanItem[], day: DayStamp): PlanItem[] {
  return items.filter((i) => i.day === day).sort(compareItems);
}

export type PlanResult = { ok: true; item: PlanItem } | { ok: false; error: string };

export function savePlanItem(
  tripId: string,
  draft: PlanDraft,
  now: number = Date.now()
): PlanResult {
  if (!isoDay(draft.day)) return { ok: false, error: "Pick a day." };
  const title = draft.title.trim().replace(/\s+/g, " ");
  if (!title) return { ok: false, error: "Say what the plan is." };
  if (title.length > MAX_PLAN_TITLE) {
    return { ok: false, error: `Keep it under ${MAX_PLAN_TITLE} characters — add detail as a note.` };
  }
  let time: string | undefined;
  if (draft.time?.trim()) {
    const t = normalizeTime(draft.time);
    if (!t) return { ok: false, error: "Enter a time like 09:30, or leave it blank." };
    time = t;
  }
  const note = draft.note?.trim() || undefined;
  if (note && note.length > MAX_PLAN_NOTE) {
    return { ok: false, error: `Keep the note under ${MAX_PLAN_NOTE} characters.` };
  }
  const coords = validCoords(draft.lat, draft.lng);
  const place = coords ? draft.place?.trim().slice(0, MAX_PLAN_TITLE) || undefined : undefined;

  const existing = listPlan(tripId);
  const previous = draft.id ? existing.find((i) => i.id === draft.id) : undefined;
  // Moving to another day puts it at the end there, like adding it fresh —
  // and so does losing its time: its stored order was never a place among
  // the untimed ones.
  const keepsPlace = previous && previous.day === draft.day && !(previous.time && !time);
  const order = keepsPlace
    ? previous.order
    : Math.max(0, ...existing.filter((i) => i.day === draft.day).map((i) => i.order + 1));

  const item: PlanItem = {
    id: draft.id || crypto.randomUUID(),
    day: draft.day,
    ...(time ? { time } : {}),
    title,
    ...(note ? { note } : {}),
    ...(coords ? { lat: draft.lat, lng: draft.lng } : {}),
    ...(place ? { place } : {}),
    order,
    updatedAt: now,
  };
  return upsertRecord<PlanItem>(PLAN_ENTITY, tripId, item, now)
    ? { ok: true, item }
    : { ok: false, error: "Couldn't save that — check that browser storage is enabled." };
}

export function removePlanItem(tripId: string, id: string): boolean {
  return deleteRecord(PLAN_ENTITY, tripId, id);
}

/**
 * Write a new order for some of a day's untimed items in one go, returning
 * the ids that changed (so the caller mirrors only those).
 */
function writeOrder(tripId: string, orderedIds: string[], now: number): string[] {
  const raw = loadRecordsRaw<PlanItem>(PLAN_ENTITY, tripId);
  const changed: string[] = [];
  orderedIds.forEach((id, index) => {
    const row = raw.find((r) => r.id === id && !r.deletedAt);
    if (row && row.order !== index) {
      row.order = index;
      row.updatedAt = now;
      changed.push(id);
    }
  });
  if (changed.length && !saveRecords(PLAN_ENTITY, tripId, raw)) return [];
  return changed;
}

/** Swap an untimed item with its neighbour. Timed items go by their time. */
export function moveItem(
  tripId: string,
  id: string,
  direction: -1 | 1,
  now: number = Date.now()
): string[] {
  const item = listPlan(tripId).find((i) => i.id === id);
  if (!item || item.time) return [];
  const untimed = itemsOn(listPlan(tripId), item.day).filter((i) => !i.time);
  const at = untimed.findIndex((i) => i.id === id);
  const to = at + direction;
  if (to < 0 || to >= untimed.length) return [];
  const ids = untimed.map((i) => i.id);
  [ids[at], ids[to]] = [ids[to], ids[at]];
  return writeOrder(tripId, ids, now);
}

/** Great-circle distance in km. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Nearest-first walk over a day's untimed items that have a place, starting
 * from whichever is first now (you chose where the day begins). Items with
 * no place keep their order, after the walk. Not the shortest possible
 * route — for the handful of stops in a day the difference is small, and a
 * result you can predict beats an optimal one you can't.
 */
export function bestOrder(items: PlanItem[]): string[] {
  const untimed = [...items].filter((i) => !i.time).sort(compareItems);
  const placed = untimed.filter((i) => validCoords(i.lat, i.lng)) as (PlanItem & {
    lat: number;
    lng: number;
  })[];
  const unplaced = untimed.filter((i) => !validCoords(i.lat, i.lng));
  if (placed.length < 3) return untimed.map((i) => i.id);

  const route = [placed[0]];
  const left = placed.slice(1);
  while (left.length) {
    const here = route[route.length - 1];
    let best = 0;
    for (let k = 1; k < left.length; k++) {
      if (distanceKm(here, left[k]) < distanceKm(here, left[best])) best = k;
    }
    route.push(left.splice(best, 1)[0]);
  }
  return [...route, ...unplaced].map((i) => i.id);
}

/** Reorder a day by `bestOrder`; returns the ids that changed. */
export function applyBestOrder(
  tripId: string,
  day: DayStamp,
  now: number = Date.now()
): string[] {
  return writeOrder(tripId, bestOrder(itemsOn(listPlan(tripId), day)), now);
}

/**
 * Distance between a day's untimed, placed items, visited in the order given
 * — not re-sorted, so a proposed order can be measured before it's applied.
 */
export function routeKm(items: PlanItem[]): number {
  const placed = items.filter((i) => !i.time && validCoords(i.lat, i.lng)) as (PlanItem & {
    lat: number;
    lng: number;
  })[];
  let km = 0;
  for (let i = 1; i < placed.length; i++) km += distanceKm(placed[i - 1], placed[i]);
  return km;
}

/** A Google Maps link for a place, or null when the item has none. */
export function mapLink(i: Pick<PlanItem, "lat" | "lng" | "title">): string | null {
  if (!validCoords(i.lat, i.lng)) return null;
  return `https://www.google.com/maps/search/?api=1&query=${i.lat},${i.lng}`;
}
