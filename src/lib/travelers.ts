import {
  deleteRecord,
  loadRecords,
  upsertRecord,
  type TripRecord,
} from "@/lib/trip-records";

/**
 * Who is on a trip, for splitting costs.
 *
 * Names, not accounts: the people you split a taxi with mostly don't use this
 * app, and needing them to sign up before you can record who paid would make
 * the feature useless on the day it's needed. A per-trip record like any
 * other, so it syncs, and it's cleared with the trip.
 */

export const TRAVELER_ENTITY = "traveler";

/** More than a group trip, fewer than a tour bus. */
export const MAX_TRAVELERS = 12;
export const MAX_TRAVELER_NAME = 40;

export interface Traveler extends TripRecord {
  name: string;
  /** Keeps the list in the order people were added, whatever was edited. */
  createdAt?: number;
}

function validName(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0 && v.trim().length <= MAX_TRAVELER_NAME;
}

/** A trip's travelers, in the order they were added. Untrusted rows dropped. */
export function listTravelers(tripId: string): Traveler[] {
  return loadRecords<Traveler>(TRAVELER_ENTITY, tripId)
    .filter((t) => validName(t.name))
    .sort((a, b) => (a.createdAt ?? a.updatedAt) - (b.createdAt ?? b.updatedAt));
}

export type TravelerResult = { ok: true; traveler: Traveler } | { ok: false; error: string };

/** Add someone by name. Names are unique per trip, ignoring case. */
export function addTraveler(
  tripId: string,
  name: string,
  now: number = Date.now()
): TravelerResult {
  const trimmed = name.trim().replace(/\s+/g, " ");
  if (!validName(trimmed)) {
    return { ok: false, error: `Enter a name of up to ${MAX_TRAVELER_NAME} characters.` };
  }
  const existing = listTravelers(tripId);
  if (existing.some((t) => t.name.toLowerCase() === trimmed.toLowerCase())) {
    return { ok: false, error: `${trimmed} is already on this trip.` };
  }
  if (existing.length >= MAX_TRAVELERS) {
    return { ok: false, error: `A trip can have up to ${MAX_TRAVELERS} travelers.` };
  }
  const traveler: Traveler = {
    id: crypto.randomUUID(),
    name: trimmed,
    createdAt: now,
    updatedAt: now,
  };
  return upsertRecord<Traveler>(TRAVELER_ENTITY, tripId, traveler, now)
    ? { ok: true, traveler }
    : { ok: false, error: "Couldn't save that — check that browser storage is enabled." };
}

/**
 * Remove someone — only once no expense names them. Their share of a dinner
 * doesn't stop being owed because they left the list, and quietly dropping
 * it would move that money onto everyone else.
 */
export function removeTraveler(
  tripId: string,
  id: string,
  usedBy: number
): { ok: true } | { ok: false; error: string } {
  if (usedBy > 0) {
    return {
      ok: false,
      error: `They're on ${usedBy} expense${usedBy === 1 ? "" : "s"} — change ${
        usedBy === 1 ? "it" : "those"
      } first.`,
    };
  }
  return deleteRecord(TRAVELER_ENTITY, tripId, id)
    ? { ok: true }
    : { ok: false, error: "Couldn't remove them." };
}
