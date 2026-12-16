import {
  deleteRemoteRecords,
  fetchRemoteRecordsOrNull,
  pushRecords,
} from "@/lib/supabase/trip-records";
import { deleteRemoteTrip } from "@/lib/supabase/trips";
import { mergeRecords, saveRecords } from "@/lib/trip-records";
import { sessionEpoch } from "@/lib/session-epoch";
import {
  TRIP_DELETION_ENTITY,
  deletionTimes,
  deletionsBucket,
  localTripDeletions,
  newerThan,
  recordTripDeletion,
  type TripDeletion,
} from "@/lib/trip-deletions";

/**
 * Reconcile this device's trip-deletion markers with the account's and return
 * trip id → deletion time for the trips merge.
 *
 * Sends only what the cloud lacks, and rewrites local storage only when the
 * cloud knew of a deletion this device didn't — this runs on every sync, so
 * re-sending every marker each time would be write traffic for nothing. The
 * sends don't hold up the merge; one that fails is retried next sync, because
 * the cloud still lacks it. A failed read still returns this device's own.
 */
export async function syncTripDeletions(userId: string): Promise<Map<string, number>> {
  const bucket = deletionsBucket(userId);
  const epoch = sessionEpoch();
  const remote = await fetchRemoteRecordsOrNull<TripDeletion>(bucket, TRIP_DELETION_ENTITY);
  // Signed out mid-read: the device was cleared, and this account's markers
  // must not be written back onto it.
  if (sessionEpoch() !== epoch) return new Map();
  const local = localTripDeletions(userId);
  if (!remote) return deletionTimes(local);

  const learned = newerThan(remote, deletionTimes(local));
  if (learned.length > 0) {
    saveRecords(TRIP_DELETION_ENTITY, bucket, mergeRecords(local, remote).merged);
  }
  const unsent = newerThan(local, deletionTimes(remote));
  if (unsent.length > 0) void pushRecords(userId, bucket, TRIP_DELETION_ENTITY, unsent);
  return deletionTimes([...local, ...remote]);
}

/**
 * Delete a trip the signed-in user owns from their account. The marker comes
 * first and is kept locally too, so even if every request below fails, the
 * next sync sends it again and finishes the job. Fire-and-forget like the
 * other cloud writes: failures show on the sync badge.
 */
export function deleteTripFromCloud(
  userId: string,
  trip: { id: string; updatedAt?: number }
): void {
  const marker = recordTripDeletion(userId, trip);
  // Sent as built, not re-read from storage, so a full or blocked store
  // can't keep it from the devices that need it.
  void pushRecords(userId, deletionsBucket(userId), TRIP_DELETION_ENTITY, [marker]);
  void deleteRemoteTrip(trip.id);
  // trip_records has no FK to trips (a journal write can race ahead of the
  // trip's own upsert), so nothing cascades — the rows must go explicitly.
  void deleteRemoteRecords(trip.id);
}
