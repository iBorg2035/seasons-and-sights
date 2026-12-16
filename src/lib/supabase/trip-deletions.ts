import {
  deleteRemoteRecords,
  pushRecords,
  syncRecords,
} from "@/lib/supabase/trip-records";
import { deleteRemoteTrip } from "@/lib/supabase/trips";
import {
  DELETIONS_BUCKET,
  TRIP_DELETION_ENTITY,
  deletionTimes,
  recordTripDeletion,
  type TripDeletion,
} from "@/lib/trip-deletions";

/**
 * Reconcile this device's trip-deletion markers with the account's: pull,
 * merge, push whatever only this device knew. Returns trip id → deletion time
 * for the trips merge. A failed read still returns this device's own markers.
 */
export async function syncTripDeletions(userId: string): Promise<Map<string, number>> {
  return deletionTimes(
    await syncRecords<TripDeletion>(userId, DELETIONS_BUCKET, TRIP_DELETION_ENTITY)
  );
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
  const marker = recordTripDeletion(trip);
  // Sent as built, not re-read from storage, so a full or blocked store
  // can't keep it from the devices that need it.
  void pushRecords(userId, DELETIONS_BUCKET, TRIP_DELETION_ENTITY, [marker]);
  void deleteRemoteTrip(trip.id);
  // trip_records has no FK to trips (a journal write can race ahead of the
  // trip's own upsert), so nothing cascades — the rows must go explicitly.
  void deleteRemoteRecords(trip.id);
}
