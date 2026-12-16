import { getSupabase } from "@/lib/supabase/client";
import { recordSyncResult } from "@/lib/sync-status";
import type { BookedRange } from "@/lib/saved-trips";
import type { SightType } from "@/types";

export interface SavedTrip {
  id: string;
  /** Remote owner id. For shared trips this differs from the signed-in user. */
  ownerId?: string;
  name: string;
  start: number;
  stops: [string, number][];
  interests?: SightType[];
  mode?: "planning" | "booked";
  bookedDates?: (BookedRange | null)[];
  /** Epoch ms of the last edit; drives last-write-wins on sync. */
  updatedAt?: number;
}

/** The jsonb payload. Every field past `stops` is optional, so rows written by
 *  older clients still parse. */
interface TripData {
  start: number;
  stops: [string, number][];
  interests?: SightType[];
  mode?: "planning" | "booked";
  bookedDates?: (BookedRange | null)[];
}

interface TripRow {
  id: string;
  user_id?: string;
  name: string;
  data: TripData;
  updated_at?: string;
}

/**
 * Re-align a remote row's dates to its stops. A row written by an older
 * client and then edited elsewhere can arrive with the two out of step;
 * correcting on read is safer than trusting the wire, since a misaligned
 * array silently attributes every stay to the wrong destination.
 */
function normalizeRemoteDates(data: TripData): (BookedRange | null)[] | undefined {
  if (!data.bookedDates) return undefined;
  const n = data.stops?.length ?? 0;
  const aligned = Array.from({ length: n }, (_, k) => data.bookedDates?.[k] ?? null);
  return aligned.some((d) => d != null) ? aligned : undefined;
}

function fromRow(row: TripRow): SavedTrip {
  return {
    id: row.id,
    ownerId: row.user_id,
    name: row.name,
    start: row.data.start,
    stops: row.data.stops,
    interests: row.data.interests,
    mode: row.data.mode,
    bookedDates: normalizeRemoteDates(row.data),
    updatedAt: row.updated_at ? Date.parse(row.updated_at) : 0,
  };
}

/**
 * Record one remote trips-table outcome (the SyncBadge reads it) and normalize
 * to a boolean. Every trips-table call in this file funnels through here, so
 * error surfacing can't be added to one function and missed on its sibling —
 * which is exactly how deleteRemoteTrip shipped silent while upsert got fixed.
 */
function reportSync(
  kind: "read" | "write",
  error: { message: string } | null
): boolean {
  if (error) {
    recordSyncResult({ kind, ok: false, message: error.message });
    console.warn(`[trips] cloud ${kind} failed:`, error.message);
    return false;
  }
  recordSyncResult({ kind, ok: true });
  return true;
}

/** All of the signed-in user's trips (RLS scopes this to them). */
export async function fetchRemoteTrips(): Promise<SavedTrip[]> {
  return (await fetchRemoteTripsOrNull()) ?? [];
}

/** Like fetchRemoteTrips, but null when the read failed — for callers that
 *  must tell "no trips" from "couldn't ask" (sign-out's final sync). */
export async function fetchRemoteTripsOrNull(): Promise<SavedTrip[] | null> {
  const sb = await getSupabase();
  if (!sb) return null;
  const { data, error } = await sb
    .from("trips")
    .select("id, user_id, name, data, updated_at")
    .order("updated_at", { ascending: false });
  if (!reportSync("read", error) || !data) return null;
  return (data as TripRow[]).map(fromRow);
}

/** Persist a trip to the signed-in user's cloud. Returns true only if it
 *  actually landed — callers use this to confirm a save instead of assuming it. */
export async function upsertRemoteTrip(userId: string, trip: SavedTrip): Promise<boolean> {
  const sb = await getSupabase();
  if (!sb) return false;
  const ownerId = trip.ownerId ?? userId;
  const payload = {
    name: trip.name,
    data: {
      start: trip.start,
      stops: trip.stops,
      interests: trip.interests,
      mode: trip.mode,
      bookedDates: trip.bookedDates,
    },
    // Preserve the trip's own edit time so last-write-wins stays correct.
    updated_at: new Date(trip.updatedAt ?? Date.now()).toISOString(),
  };
  if (ownerId !== userId) {
    const { data, error } = await sb
      .from("trips")
      .update(payload)
      .eq("user_id", ownerId)
      .eq("id", trip.id)
      .select("id")
      .maybeSingle();
    if (error) return reportSync("write", error);
    if (!data) {
      return reportSync("write", {
        message: "Shared trip could not be updated",
      });
    }
    return reportSync("write", null);
  }
  const { error } = await sb.from("trips").upsert(
    {
      id: trip.id,
      user_id: ownerId,
      ...payload,
    },
    { onConflict: "user_id,id" }
  );
  return reportSync("write", error);
}

/**
 * Delete a trip row from the cloud. Returns whether the delete landed;
 * failures surface on the sync badge. Call it via deleteTripFromCloud, which
 * first leaves the deletion marker: without one, a failed delete here — or any
 * other device that still had the trip — brought it back on the next sync.
 */
export async function deleteRemoteTrip(id: string): Promise<boolean> {
  const sb = await getSupabase();
  if (!sb) return false;
  const { error } = await sb.from("trips").delete().eq("id", id);
  return reportSync("write", error);
}

/**
 * Publish a trip to a public, random-token share link. Works for anyone
 * (signed in or not). Returns the token, or null if Supabase isn't configured.
 */
export async function publishShare(trip: {
  id?: string;
  name: string;
  start: number;
  stops: [string, number][];
  interests?: SightType[];
  mode?: "planning" | "booked";
  bookedDates?: (BookedRange | null)[];
}): Promise<string | null> {
  const sb = await getSupabase();
  if (!sb) return null;
  // Stamp the creator when signed in so the share can be listed and revoked
  // later. Signed-out shares are still allowed — they just have no owner, and
  // therefore can't be revoked.
  const { data: auth } = await sb.auth.getUser();
  const token = crypto.randomUUID();
  const data: TripData = {
    start: trip.start,
    stops: trip.stops,
    interests: trip.interests,
    mode: trip.mode,
    bookedDates: trip.bookedDates,
  };

  // shared_trips.data has a CHECK (length(data::text) < 8192). Refuse rather
  // than let Postgres reject it opaquely — publishShare's contract is already
  // "null means it didn't publish", so the caller's error path handles it.
  if (JSON.stringify(data).length >= 8192) return null;

  const { error } = await sb.from("shared_trips").insert({
    token,
    name: trip.name,
    data,
    created_by: auth?.user?.id ?? null,
    trip_id: trip.id ?? null,
  });
  return error ? null : token;
}

/** A share link the signed-in user published and can revoke. */
export interface SharedLink {
  token: string;
  name: string;
  tripId: string | null;
  createdAt: number;
}

/**
 * The signed-in user's own share links, newest first. RLS scopes this to
 * `created_by = auth.uid()`, so it can never list anonymous or other people's
 * shares. Returns [] when signed out or unconfigured.
 */
export async function listMyShares(): Promise<SharedLink[]> {
  const sb = await getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from("shared_trips")
    .select("token, name, trip_id, created_at")
    .order("created_at", { ascending: false });
  if (!reportSync("read", error) || !data) return [];
  return (data as { token: string; name: string; trip_id: string | null; created_at: string }[])
    .map((r) => ({
      token: r.token,
      name: r.name,
      tripId: r.trip_id,
      createdAt: r.created_at ? Date.parse(r.created_at) : 0,
    }));
}

/**
 * Revoke a share link, breaking it for anyone holding the URL. Only the
 * creator can do this (RLS); returns whether the delete actually landed, so
 * the UI never shows a link as revoked when it isn't.
 */
export async function revokeShare(token: string): Promise<boolean> {
  const sb = await getSupabase();
  if (!sb) return false;
  // .select() so a delete that matched nothing (RLS filtered it — not yours,
  // or already gone) reports as a failure instead of a silent success. Same
  // reason upsertRemoteTrip checks its updated row: never tell the user a
  // link is revoked when it's still live.
  const { data, error } = await sb
    .from("shared_trips")
    .delete()
    .eq("token", token)
    .select("token");
  if (error) return reportSync("write", error);
  if (!data || data.length === 0) {
    return reportSync("write", {
      message: "That share link could not be revoked",
    });
  }
  return reportSync("write", null);
}

/** Delete the signed-in user's account and all their trips (cascades). */
export async function deleteAccount(): Promise<boolean> {
  const sb = await getSupabase();
  if (!sb) return false;
  const { error } = await sb.rpc("delete_account");
  return !error;
}

/** Read a shared trip by token (via the enumeration-safe RPC). */
export async function fetchSharedTrip(token: string): Promise<{
  name: string;
  start: number;
  stops: [string, number][];
  interests?: SightType[];
  mode?: "planning" | "booked";
  bookedDates?: (BookedRange | null)[];
} | null> {
  const sb = await getSupabase();
  if (!sb) return null;
  const { data, error } = await sb.rpc("get_shared_trip", { p_token: token });
  const row = (data as { name: string; data: TripData }[] | null)?.[0];
  if (error || !row) return null;
  return {
    name: row.name,
    start: row.data.start,
    stops: row.data.stops,
    interests: row.data.interests,
    mode: row.data.mode,
    // Same re-alignment as fromRow: a shared payload is even less trustworthy
    // than an own-row one, since it was written by someone else's client.
    bookedDates: normalizeRemoteDates(row.data),
  };
}

/**
 * Union local + remote by id with last-write-wins (newer `updatedAt` per id).
 * `toPush` are the trips whose local copy should be written to the cloud —
 * local-only trips and ones edited locally more recently than the remote copy.
 *
 * `deletedAt` (trip id → deletion time, from the deletion markers) is the only
 * thing that removes a trip. A trip last edited at or before its deletion is
 * dropped: from `merged` and the push list, reported in `dropped` if this
 * device still had it, and in `toDelete` if the cloud still has it (a delete
 * that failed, or a device that re-uploaded it before markers existed). A trip
 * edited after its deletion wins and stays, the same rule mergeRecords applies
 * to journal rows. Absence alone still never deletes anything.
 */
export function mergeTrips(
  local: SavedTrip[],
  remote: SavedTrip[],
  deletedAt: ReadonlyMap<string, number> = new Map()
): {
  merged: SavedTrip[];
  toPush: SavedTrip[];
  /** Remote rows a deletion outranks — to be deleted from the cloud again. */
  toDelete: SavedTrip[];
  /** Ids of local trips removed because they were deleted elsewhere. */
  dropped: string[];
} {
  const isDeleted = (t: SavedTrip) => {
    const at = deletedAt.get(t.id);
    return at !== undefined && (t.updatedAt ?? 0) <= at;
  };

  const byId = new Map<string, SavedTrip>();
  const deletedRemote: SavedTrip[] = [];
  for (const r of remote) {
    if (isDeleted(r)) deletedRemote.push(r);
    else byId.set(r.id, r);
  }

  const toPush: SavedTrip[] = [];
  const dropped: string[] = [];
  for (const l of local) {
    if (isDeleted(l)) {
      // Unless another device edited it after the deletion: then the cloud's
      // newer copy stays, and so must everything this device holds for it.
      if (!byId.has(l.id)) dropped.push(l.id);
      continue;
    }
    const r = byId.get(l.id);
    // `>=` (not `>`): on a timestamp tie, keep the local copy and push it. This
    // matters for the degenerate updatedAt: 0 case (a malformed/legacy row),
    // where strict `>` would silently drop the local trip from the merge and
    // the push list. Local is also the user's freshest intent on a true tie.
    if (!r || (l.updatedAt ?? 0) >= (r.updatedAt ?? 0)) {
      const next = r ? { ...l, ownerId: l.ownerId ?? r.ownerId } : l;
      byId.set(l.id, next);
      toPush.push(next);
    }
  }

  const merged = [...byId.values()].sort(
    (a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)
  );
  // A cloud copy the deletion outranks goes — unless this device edited the
  // trip after the deletion and is about to push it: deleting the row at the
  // same moment as that upload would race it.
  const toDelete = deletedRemote.filter((r) => !byId.has(r.id));
  return { merged, toPush, toDelete, dropped };
}
