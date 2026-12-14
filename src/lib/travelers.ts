import { loadRecords, upsertRecord, type TripRecord } from "@/lib/trip-records";

/**
 * Who is on a trip, for splitting costs.
 *
 * Names, not accounts: the people you split a taxi with mostly don't use this
 * app, and needing them to sign up before you can record who paid would make
 * the feature useless on the day it's needed. A per-trip record like any
 * other, so it syncs, and it's cleared with the trip.
 *
 * Removing someone marks them removed rather than deleting the row. An
 * expense logged offline on another phone can still name them, and when it
 * arrives it should read "Cy (removed)", with a way to add Cy back, not as a
 * stranger nobody can fix.
 */

export const TRAVELER_ENTITY = "traveler";

/** More than a group trip, fewer than a tour bus. */
export const MAX_TRAVELERS = 12;
export const MAX_TRAVELER_NAME = 40;

export interface Traveler extends TripRecord {
  name: string;
  /** Keeps the list in the order people were added, whatever was edited. */
  createdAt?: number;
  /** Set when taken off the trip; the name is kept for expenses that still say them. */
  removedAt?: number;
}

/** What a split says for an id no traveler row on this device has. */
export const UNKNOWN_TRAVELER = "Someone not synced to this device yet";

function validName(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0 && v.trim().length <= MAX_TRAVELER_NAME;
}

/** Everyone ever on the trip, removed people included, in the order they were added. */
export function listAllTravelers(tripId: string): Traveler[] {
  return loadRecords<Traveler>(TRAVELER_ENTITY, tripId)
    .filter((t) => validName(t.name))
    .sort((a, b) => (a.createdAt ?? a.updatedAt) - (b.createdAt ?? b.updatedAt));
}

/** Who's on the trip now, in the order they were added. */
export function listTravelers(tripId: string): Traveler[] {
  return listAllTravelers(tripId).filter((t) => !t.removedAt);
}

/** How a split names someone: "Ana", "Cy (removed)", or not-synced-yet. */
export function travelerLabel(id: string, everyone: Traveler[]): string {
  const t = everyone.find((x) => x.id === id);
  if (!t) return UNKNOWN_TRAVELER;
  return t.removedAt ? `${t.name} (removed)` : t.name;
}

function write(tripId: string, traveler: Traveler, now: number): boolean {
  return upsertRecord<Traveler>(TRAVELER_ENTITY, tripId, traveler, now);
}

const STORAGE_ERROR = "Couldn't save that — check that browser storage is enabled.";

export type TravelerResult = { ok: true; traveler: Traveler } | { ok: false; error: string };

/**
 * Add someone by name. Names are unique per trip, ignoring case. Adding back
 * someone who was removed brings back the same person, so expenses that
 * still name them read right again.
 */
export function addTraveler(
  tripId: string,
  name: string,
  now: number = Date.now()
): TravelerResult {
  const trimmed = name.trim().replace(/\s+/g, " ");
  if (!validName(trimmed)) {
    return { ok: false, error: `Enter a name of up to ${MAX_TRAVELER_NAME} characters.` };
  }
  const everyone = listAllTravelers(tripId);
  const same = everyone.find((t) => t.name.toLowerCase() === trimmed.toLowerCase());
  if (same && !same.removedAt) {
    return { ok: false, error: `${trimmed} is already on this trip.` };
  }
  if (same) return restoreTraveler(tripId, same.id, now);
  if (everyone.filter((t) => !t.removedAt).length >= MAX_TRAVELERS) {
    return { ok: false, error: `A trip can have up to ${MAX_TRAVELERS} travelers.` };
  }
  const traveler: Traveler = {
    id: crypto.randomUUID(),
    name: trimmed,
    createdAt: now,
    updatedAt: now,
  };
  return write(tripId, traveler, now) ? { ok: true, traveler } : { ok: false, error: STORAGE_ERROR };
}

/** Put a removed person back on the trip, under the same id. */
export function restoreTraveler(
  tripId: string,
  id: string,
  now: number = Date.now()
): TravelerResult {
  const everyone = listAllTravelers(tripId);
  const t = everyone.find((x) => x.id === id);
  if (!t) return { ok: false, error: "They aren't on this device." };
  if (!t.removedAt) return { ok: true, traveler: t };
  if (everyone.filter((x) => !x.removedAt).length >= MAX_TRAVELERS) {
    return { ok: false, error: `A trip can have up to ${MAX_TRAVELERS} travelers.` };
  }
  const traveler: Traveler = { ...t, updatedAt: now };
  delete traveler.removedAt;
  return write(tripId, traveler, now) ? { ok: true, traveler } : { ok: false, error: STORAGE_ERROR };
}

/**
 * Remove someone — only once no expense on this device names them. Their
 * share of a dinner doesn't stop being owed because they left the list, and
 * quietly dropping it would move that money onto everyone else. (An expense
 * still on its way from another device can't be counted here; that's what
 * keeping the name is for.)
 */
export function removeTraveler(
  tripId: string,
  id: string,
  usedBy: number,
  now: number = Date.now()
): { ok: true } | { ok: false; error: string } {
  if (usedBy > 0) {
    return {
      ok: false,
      error: `They're on ${usedBy} expense${usedBy === 1 ? "" : "s"} — change ${
        usedBy === 1 ? "it" : "those"
      } first.`,
    };
  }
  const t = listTravelers(tripId).find((x) => x.id === id);
  if (!t) return { ok: true };
  return write(tripId, { ...t, removedAt: now, updatedAt: now }, now)
    ? { ok: true }
    : { ok: false, error: "Couldn't remove them." };
}
