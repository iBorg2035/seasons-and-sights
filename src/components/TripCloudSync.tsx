"use client";

import { useCallback, useEffect } from "react";
import { useAuth } from "@/lib/contexts/auth-context";
import {
  deleteRemoteTrip,
  fetchRemoteTrips,
  upsertRemoteTrip,
  mergeTrips,
  type SavedTrip,
} from "@/lib/supabase/trips";
import { deleteRemoteRecords } from "@/lib/supabase/trip-records";
import { syncTripDeletions } from "@/lib/supabase/trip-deletions";
import {
  SAVED_TRIPS_KEY,
  notifySavedTripsChanged,
} from "@/lib/saved-trips";
import { clearTripData } from "@/lib/local-user-data";
import { useRefreshOnFocus } from "@/lib/use-refresh-on-focus";
import { sessionEpoch } from "@/lib/session-epoch";

/**
 * Pull the signed-in user's cloud trips, merge them into localStorage
 * (last-write-wins) and push any local-only trips up.
 *
 * Headless and mounted once in the root layout, which is the whole point. This
 * effect used to live inside TripView, and there it could never run for the
 * person who needed it most: a new device has no local trips, so it lands on
 * /trips, sees an empty list, and offers no way into /trips/[id] — the only
 * page that would have fetched them. Signing in on a second device looked
 * exactly like having no trips at all. The sync has to be reachable from
 * wherever you land, not from the page you can only open once it has already
 * worked.
 *
 * Absence is never read as deletion: a trip the cloud lacks is "not uploaded
 * yet", so a bad or empty read can't erase anything. What removes a trip is an
 * explicit deletion marker (see trip-deletions.ts), synced before the trips so
 * the merge knows about every deletion made on any device. Without them, a trip
 * deleted on one device was re-uploaded by the next one to sync and came back
 * everywhere.
 */
export function TripCloudSync() {
  const { user } = useAuth();
  const userId = user?.id;

  const sync = useCallback(async () => {
    if (!userId) return;
    const epoch = sessionEpoch();
    // Side by side: the merge needs the deletion markers as well as the trips,
    // and neither read waits on the other.
    const [deletedAt, remote] = await Promise.all([
      syncTripDeletions(userId),
      fetchRemoteTrips(),
    ]);
    // Signed out while the read was in flight: writing now would put the
    // account's trips back on a device that was just cleared.
    if (sessionEpoch() !== epoch) return;

    let local: SavedTrip[] = [];
    try {
      local = JSON.parse(localStorage.getItem(SAVED_TRIPS_KEY) || "[]");
    } catch {
      // A corrupt store shouldn't block the cloud copy from arriving.
    }

    const { merged, toPush, toDelete, dropped } = mergeTrips(local, remote, deletedAt);
    try {
      localStorage.setItem(SAVED_TRIPS_KEY, JSON.stringify(merged));
      notifySavedTripsChanged();
      // Deleted on another device: its diary, spending and held photos go
      // too, exactly as when it is deleted here.
      for (const id of dropped) clearTripData(id);
    } catch {
      // Quota or private mode — the merge is lost, but nothing is corrupted.
    }

    // Outside setState so StrictMode's double-invoke can't double-upload.
    const inCloud = new Set(remote.map((t) => t.id));
    for (const t of toPush) {
      // Someone else's trip the cloud no longer returns: its owner deleted it,
      // or this account left it on another device. Only its owner can create
      // it again, so uploading is futile — it failed the sync on every focus,
      // forever. It stays on this device; absence alone never deletes.
      if (t.ownerId && t.ownerId !== userId && !inCloud.has(t.id)) continue;
      void upsertRemoteTrip(userId, t);
    }
    // Deleted, but still in the cloud: the original delete failed, or another
    // device uploaded it again. Only the owner's rows — RLS would refuse
    // anyone else's anyway, and a shared trip is not this account's to delete.
    for (const t of toDelete) {
      if (t.ownerId && t.ownerId !== userId) continue;
      void deleteRemoteTrip(t.id);
      void deleteRemoteRecords(t.id);
    }
  }, [userId]);

  // Keyed on the id, not the user object: a token refresh swaps the object
  // identity and would otherwise re-run the whole sync every hour.
  useEffect(() => {
    void sync();
  }, [sync]);

  // And again whenever the tab comes back — otherwise a browser left open
  // shows yesterday's trips while the other one has today's.
  useRefreshOnFocus(() => void sync());

  return null;
}
