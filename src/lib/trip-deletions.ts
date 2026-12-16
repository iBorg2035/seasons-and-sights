import {
  loadRecordsRaw,
  recordsKey,
  upsertRecord,
  type TripRecord,
} from "@/lib/trip-records";

/**
 * Remembering that a trip was deleted, so the deletion sticks everywhere.
 *
 * Trips used to have no tombstones. Delete one on the laptop, and the phone —
 * which still had it — saw a trip the cloud lacked, took it for one made
 * offline, and uploaded it again: it came back on every device. Absence can't
 * tell "deleted elsewhere" from "not uploaded yet", and the sync must never
 * guess (a bad read would then erase trips), so a deletion leaves an explicit
 * marker instead, synced like any other record.
 *
 * The markers live in the existing trip_records table in a per-account bucket
 * that is not a trip id (those are UUIDs). That needs no schema change,
 * inherits the table's owner-only access, and keeps them out of reach of the
 * per-trip cleanup that deletes a trip's own records — which would otherwise
 * sweep away the marker of the very deletion it belongs to.
 */

export const TRIP_DELETION_ENTITY = "trip-deletion";

/**
 * The bucket for one account's markers, in storage and in the cloud. Keyed by
 * the account, per the project's storage rule: a device still holding one
 * account's markers can never apply them to, or push them into, another's.
 */
export function deletionsBucket(userId: string): string {
  return `account:${userId}`;
}

export function tripDeletionsKey(userId: string): string {
  return recordsKey(TRIP_DELETION_ENTITY, deletionsBucket(userId));
}

/** `id` is the deleted trip's id; `updatedAt` is when it was deleted. */
export type TripDeletion = TripRecord;

/** A marker that can be trusted: anything else is ignored, never applied. */
export function isTripDeletion(row: unknown): row is TripDeletion {
  if (!row || typeof row !== "object") return false;
  const { id, updatedAt, deletedAt } = row as Partial<TripDeletion>;
  return typeof id === "string" && Number.isFinite(updatedAt) && !deletedAt;
}

/**
 * Note on this device that a trip was deleted.
 *
 * Stamped after the trip's own last edit even when this device's clock runs
 * behind the one that made that edit: otherwise the merge would read the
 * deleted copy as the newer of the two and bring it back.
 */
export function recordTripDeletion(
  userId: string,
  trip: { id: string; updatedAt?: number },
  now: number = Date.now()
): TripDeletion {
  const marker: TripDeletion = {
    id: trip.id,
    updatedAt: Math.max(now, (trip.updatedAt ?? 0) + 1),
  };
  // Best effort: storage may be full or blocked. The caller still sends the
  // marker to the cloud, which is where other devices read it from.
  upsertRecord<TripDeletion>(
    TRIP_DELETION_ENTITY,
    deletionsBucket(userId),
    marker,
    marker.updatedAt
  );
  return marker;
}

/** Every deletion marker this device holds for the account. */
export function localTripDeletions(userId: string): TripDeletion[] {
  return loadRecordsRaw<TripDeletion>(TRIP_DELETION_ENTITY, deletionsBucket(userId));
}

/** Trip id → when it was deleted (the latest, if it was deleted twice). */
export function deletionTimes(rows: unknown[]): Map<string, number> {
  const times = new Map<string, number>();
  for (const row of rows) {
    if (!isTripDeletion(row)) continue;
    times.set(row.id, Math.max(times.get(row.id) ?? 0, row.updatedAt));
  }
  return times;
}

/** The markers in `rows` that `known` lacks, or holds an older time for. */
export function newerThan(rows: unknown[], known: ReadonlyMap<string, number>): TripDeletion[] {
  return rows.filter(isTripDeletion).filter((m) => (known.get(m.id) ?? -Infinity) < m.updatedAt);
}
