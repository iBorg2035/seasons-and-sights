// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SAVED_TRIPS_KEY, getSavedTrips } from "@/lib/saved-trips";
import { mergeTrips, type SavedTrip } from "@/lib/supabase/trips";
import { loadRecordsRaw, recordsKey, upsertRecord } from "@/lib/trip-records";
import { JOURNAL_ENTITY, type JournalEntry } from "@/lib/journal";
import {
  TRIP_DELETION_ENTITY,
  deletionsBucket,
  localTripDeletions,
  recordTripDeletion,
  tripDeletionsKey,
} from "@/lib/trip-deletions";

/**
 * Regression: deleting a trip didn't stick for anyone signed in on two
 * devices. Nothing recorded the deletion, so the other device saw a trip the
 * cloud lacked, took it for one it had made offline, and uploaded it again —
 * it came back everywhere. A failed cloud delete did the same on its own.
 *
 * Two devices share one in-memory cloud here, and the deletion goes through
 * the real trip page, so the test follows the transition the bug lived in:
 * delete on A → sync B → B is clean and the cloud stays clean → back to A.
 */

const USER = "user-1";
const BUCKET = deletionsBucket(USER);

// ── An in-memory stand-in for the two Supabase tables involved ─────────────
type Row = Record<string, unknown>;
type Write = { table: string; op: "upsert" | "update" | "delete"; rows: Row[] };
const cloud = {
  trips: [] as Row[],
  trip_records: [] as Row[],
  offline: false,
  /** Every write that reached the cloud, in order — what a sync costs. */
  writes: [] as Write[],
};
const KEYS: Record<string, string[]> = {
  trips: ["user_id", "id"],
  trip_records: ["user_id", "trip_id", "entity", "id"],
};

class Query implements PromiseLike<{ data: unknown; error: { message: string } | null }> {
  private filters: [string, unknown][] = [];
  private op: "select" | Write["op"] = "select";
  private rows: Row[] = [];
  private single = false;
  constructor(private table: string) {}
  select() {
    return this;
  }
  order() {
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push([column, value]);
    return this;
  }
  upsert(rows: Row | Row[]) {
    this.op = "upsert";
    this.rows = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  update(patch: Row) {
    this.op = "update";
    this.rows = [patch];
    return this;
  }
  maybeSingle() {
    this.single = true;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  private run() {
    if (cloud.offline) return { data: null, error: { message: "Failed to fetch" } };
    const store = (cloud as unknown as Record<string, Row[] | undefined>)[this.table];
    if (!store) return { data: [], error: null };
    const hit = (r: Row) => this.filters.every(([c, v]) => r[c] === v);
    if (this.op === "select") return { data: store.filter(hit).map((r) => ({ ...r })), error: null };
    cloud.writes.push({ table: this.table, op: this.op, rows: this.rows });
    if (this.op === "update") {
      // Like PostgREST: only the rows the filters match, and null from
      // maybeSingle when none do (RLS hides a deleted or unshared trip).
      const matched = store.filter(hit);
      for (const r of matched) Object.assign(r, this.rows[0]);
      const data = matched.map((r) => ({ id: r.id }));
      return { data: this.single ? (data[0] ?? null) : data, error: null };
    }
    if (this.op === "delete") {
      const keep = store.filter((r) => !hit(r));
      store.splice(0, store.length, ...keep);
      return { data: null, error: null };
    }
    const key = (r: Row) => KEYS[this.table].map((k) => r[k]).join("|");
    for (const row of this.rows) {
      const i = store.findIndex((r) => key(r) === key(row));
      if (i >= 0) store[i] = { ...row };
      else store.push({ ...row });
    }
    return { data: null, error: null };
  }
  then<A, B>(
    ok?: ((v: { data: unknown; error: { message: string } | null }) => A | PromiseLike<A>) | null,
    fail?: ((e: unknown) => B | PromiseLike<B>) | null
  ): PromiseLike<A | B> {
    return Promise.resolve(this.run()).then(ok, fail);
  }
}

const fakeSupabase = {
  from: (table: string) => new Query(table),
  auth: { getUser: async () => ({ data: { user: { id: USER } } }) },
  rpc: async () => ({ data: null, error: null }),
};

vi.mock("@/lib/supabase/client", () => ({
  isSupabaseConfigured: true,
  getSupabase: async () => fakeSupabase,
}));
vi.mock("@/lib/contexts/auth-context", () => ({
  useAuth: () => ({ user: { id: USER, email: "traveler@example.test" } }),
  useOptionalAuth: () => ({ user: { id: USER, email: "traveler@example.test" } }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => "/trips",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/RouteMap", () => ({ RouteMap: () => null }));

const { TripCloudSync } = await import("@/components/TripCloudSync");
const { TripView } = await import("@/components/TripView");
const { flushToCloud, clearLocalUserData } = await import("@/lib/local-user-data");

// ── Two devices, one localStorage: swap its contents to switch ─────────────
const devices: Record<string, Record<string, string>> = {};
let current = "A";
function onDevice(name: "A" | "B") {
  const snap: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)!;
    snap[k] = localStorage.getItem(k)!;
  }
  devices[current] = snap;
  localStorage.clear();
  for (const [k, v] of Object.entries(devices[name] ?? {})) localStorage.setItem(k, v);
  current = name;
}

/** A deletion marker as the cloud stores it. */
function markerRow(m: { id: string; updatedAt: number }, userId = USER): Row {
  return {
    user_id: userId,
    trip_id: deletionsBucket(userId),
    entity: TRIP_DELETION_ENTITY,
    id: m.id,
    data: {},
    updated_at: new Date(m.updatedAt).toISOString(),
    deleted_at: null,
  };
}

/** Ids of the deletion markers sent to the cloud since the log was cleared. */
const sentMarkers = () =>
  cloud.writes
    .filter((w) => w.table === "trip_records" && w.op === "upsert")
    .flatMap((w) => w.rows)
    .filter((r) => r.entity === TRIP_DELETION_ENTITY)
    .map((r) => r.id as string)
    .sort();

/** Writes to the trips table that touched this trip. */
const tripWrites = (id: string) =>
  cloud.writes.filter(
    (w) => w.table === "trips" && (w.op !== "upsert" || w.rows.some((r) => r.id === id))
  );

function cloudTripRow(t: SavedTrip): Row {
  return {
    id: t.id,
    user_id: USER,
    name: t.name,
    data: { start: t.start, stops: t.stops },
    updated_at: new Date(t.updatedAt ?? 0).toISOString(),
  };
}

const KYOTO: SavedTrip = {
  id: "11111111-1111-4111-8111-111111111111",
  ownerId: USER,
  name: "Kyoto in April",
  start: 4,
  stops: [["japan-kyoto", 1]],
  updatedAt: Date.parse("2026-12-01T10:00:00Z"),
};
const LIMA: SavedTrip = {
  id: "22222222-2222-4222-8222-222222222222",
  ownerId: USER,
  name: "Lima in May",
  start: 5,
  stops: [["peru-lima", 1]],
  updatedAt: Date.parse("2026-12-02T10:00:00Z"),
};

/** Both devices synced, holding both trips; Kyoto has a diary entry on B. */
function bothDevicesHold(trips: SavedTrip[]) {
  cloud.trips = trips.map(cloudTripRow);
  for (const d of ["A", "B"] as const) {
    onDevice(d);
    localStorage.setItem(SAVED_TRIPS_KEY, JSON.stringify(trips));
  }
  onDevice("B");
  upsertRecord<JournalEntry>(JOURNAL_ENTITY, KYOTO.id, { id: "j1", day: "2026-12-03", text: "Temples" });
  onDevice("A");
}

async function syncThisDevice() {
  const view = render(<TripCloudSync />);
  // Settled once the deletion markers have been read and the merge written.
  await new Promise((r) => setTimeout(r, 0));
  await waitFor(() => expect(localStorage.getItem(SAVED_TRIPS_KEY)).not.toBeNull());
  await new Promise((r) => setTimeout(r, 20));
  view.unmount();
}

const ids = () => getSavedTrips().map((t) => t.id).sort();
const cloudIds = () => cloud.trips.map((r) => r.id as string).sort();

beforeEach(() => {
  cloud.trips = [];
  cloud.trip_records = [];
  cloud.offline = false;
  cloud.writes = [];
  for (const k of Object.keys(devices)) delete devices[k];
  current = "A";
  localStorage.clear();
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in test")));
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.spyOn(window, "confirm").mockReturnValue(true);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

async function deleteOnTripPage(trip: SavedTrip) {
  render(<TripView tripId={trip.id} />);
  fireEvent.click(await screen.findByRole("button", { name: "More actions" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete trip" }));
  await new Promise((r) => setTimeout(r, 20));
  cleanup();
}

describe("deleting a trip while signed in on two devices", () => {
  it("stays deleted on the other device, and in the cloud", async () => {
    bothDevicesHold([KYOTO, LIMA]);

    onDevice("A");
    await deleteOnTripPage(KYOTO);
    expect(ids()).toEqual([LIMA.id]);
    expect(cloudIds()).toEqual([LIMA.id]);

    onDevice("B");
    expect(ids()).toEqual([KYOTO.id, LIMA.id].sort()); // not synced yet
    await syncThisDevice();
    expect(ids()).toEqual([LIMA.id]);
    // Not uploaded again — the bug.
    expect(cloudIds()).toEqual([LIMA.id]);
    // Its diary went with it, as when deleting on this device.
    expect(localStorage.getItem(recordsKey(JOURNAL_ENTITY, KYOTO.id))).toBeNull();

    onDevice("A");
    await syncThisDevice();
    expect(ids()).toEqual([LIMA.id]);
    expect(cloudIds()).toEqual([LIMA.id]);
  });

  it("finishes the job when the cloud delete failed at the time", async () => {
    bothDevicesHold([KYOTO, LIMA]);

    onDevice("A");
    cloud.offline = true;
    await deleteOnTripPage(KYOTO);
    cloud.offline = false;
    expect(cloudIds()).toEqual([KYOTO.id, LIMA.id].sort()); // the delete never landed

    // Back online, A's next sync sends the marker and deletes the leftover.
    await syncThisDevice();
    expect(ids()).toEqual([LIMA.id]);
    expect(cloudIds()).toEqual([LIMA.id]);

    onDevice("B");
    await syncThisDevice();
    expect(ids()).toEqual([LIMA.id]);
  });

  it("keeps a trip someone edited after it was deleted", async () => {
    bothDevicesHold([KYOTO, LIMA]);
    onDevice("A");
    await deleteOnTripPage(KYOTO);
    const deletedAt = localTripDeletions(USER).find((m) => m.id === KYOTO.id)!.updatedAt;

    // B edited Kyoto offline, after the deletion: the newer intent wins.
    onDevice("B");
    const edited = { ...KYOTO, name: "Kyoto, revised", updatedAt: deletedAt + 60_000 };
    localStorage.setItem(SAVED_TRIPS_KEY, JSON.stringify([edited, LIMA]));
    await syncThisDevice();
    expect(getSavedTrips().find((t) => t.id === KYOTO.id)?.name).toBe("Kyoto, revised");
    expect(cloudIds()).toEqual([KYOTO.id, LIMA.id].sort());
  });
});

describe("what still never deletes a trip", () => {
  it("absence: a trip the cloud lacks, with no marker, is uploaded as before", async () => {
    const offlineMade: SavedTrip = { ...LIMA, ownerId: undefined, id: "33333333-3333-4333-8333-333333333333" };
    localStorage.setItem(SAVED_TRIPS_KEY, JSON.stringify([offlineMade]));
    await syncThisDevice();
    expect(ids()).toEqual([offlineMade.id]);
    expect(cloudIds()).toEqual([offlineMade.id]);
  });

  it("a failed read: nothing local is touched", async () => {
    bothDevicesHold([KYOTO, LIMA]);
    onDevice("B");
    cloud.offline = true;
    await syncThisDevice();
    expect(ids()).toEqual([KYOTO.id, LIMA.id].sort());
  });
});

describe("mergeTrips with deletion markers", () => {
  const at = (ms: number) => new Map([[KYOTO.id, ms]]);

  it("drops a local copy last edited before the deletion, without pushing it", () => {
    const out = mergeTrips([KYOTO, LIMA], [LIMA], at(KYOTO.updatedAt! + 1));
    expect(out.merged.map((t) => t.id)).toEqual([LIMA.id]);
    expect(out.toPush.map((t) => t.id)).toEqual([LIMA.id]);
    expect(out.dropped).toEqual([KYOTO.id]);
    expect(out.toDelete).toEqual([]);
  });

  it("schedules a cloud copy the deletion outranks to be deleted again", () => {
    const out = mergeTrips([LIMA], [KYOTO, LIMA], at(KYOTO.updatedAt!));
    expect(out.merged.map((t) => t.id)).toEqual([LIMA.id]);
    expect(out.toDelete.map((t) => t.id)).toEqual([KYOTO.id]);
  });

  it("keeps the cloud's copy, and this device's data for it, when it was edited after the deletion", () => {
    const editedElsewhere = { ...KYOTO, updatedAt: KYOTO.updatedAt! + 10_000 };
    const out = mergeTrips([KYOTO], [editedElsewhere], at(KYOTO.updatedAt! + 1));
    expect(out.merged).toEqual([editedElsewhere]);
    // Not "dropped": that would wipe the diary of a trip that still exists.
    expect(out.dropped).toEqual([]);
    expect(out.toDelete).toEqual([]);
  });

  it("doesn't delete the cloud row it is about to replace with a newer local edit", () => {
    const editedHere = { ...KYOTO, updatedAt: KYOTO.updatedAt! + 10_000 };
    const out = mergeTrips([editedHere], [KYOTO], at(KYOTO.updatedAt! + 1));
    expect(out.toPush).toEqual([editedHere]);
    expect(out.toDelete).toEqual([]);
  });

  it("changes nothing without markers", () => {
    const out = mergeTrips([KYOTO], [LIMA]);
    expect(out.merged.map((t) => t.id).sort()).toEqual([KYOTO.id, LIMA.id].sort());
    expect(out.toPush.map((t) => t.id)).toEqual([KYOTO.id]);
    expect(out.dropped).toEqual([]);
    expect(out.toDelete).toEqual([]);
  });
});

describe("deletion markers and signing out", () => {
  it("are sent at sign-out even when no trips are left", async () => {
    recordTripDeletion(USER, KYOTO);
    expect(await flushToCloud(USER)).toBe(true);
    expect(
      cloud.trip_records.filter(
        (r) => r.trip_id === BUCKET && r.entity === TRIP_DELETION_ENTITY
      ).map((r) => r.id)
    ).toEqual([KYOTO.id]);
  });

  it("report a failed send, so sign-out asks before clearing", async () => {
    recordTripDeletion(USER, KYOTO);
    cloud.offline = true;
    expect(await flushToCloud(USER)).toBe(false);
  });

  it("are taken off the device with everything else", async () => {
    recordTripDeletion(USER, KYOTO);
    await clearLocalUserData();
    expect(localStorage.getItem(tripDeletionsKey(USER))).toBeNull();
    expect(loadRecordsRaw(TRIP_DELETION_ENTITY, BUCKET)).toEqual([]);
  });

  it("are stamped after the deleted copy's last edit, whatever this clock says", () => {
    const future = { ...KYOTO, updatedAt: Date.now() + 3_600_000 };
    recordTripDeletion(USER, future);
    expect(localTripDeletions(USER)[0].updatedAt).toBe(future.updatedAt + 1);
  });

  // Review finding: sign-out merged without the markers, so a trip deleted
  // on another device whose cloud row outlived its delete went back up, diary
  // and all, on the way out.
  it("keep sign-out from uploading a trip deleted elsewhere again", async () => {
    cloud.trips = [cloudTripRow(KYOTO), cloudTripRow(LIMA)];
    cloud.trip_records = [markerRow({ id: KYOTO.id, updatedAt: KYOTO.updatedAt! + 1 })];
    // This device hasn't synced since: it still holds Kyoto and its diary.
    localStorage.setItem(SAVED_TRIPS_KEY, JSON.stringify([KYOTO, LIMA]));
    upsertRecord<JournalEntry>(JOURNAL_ENTITY, KYOTO.id, { id: "j1", day: "2026-12-03", text: "Temples" });

    expect(await flushToCloud(USER)).toBe(true);
    expect(tripWrites(KYOTO.id)).toEqual([]);
    expect(cloud.trip_records.filter((r) => r.trip_id === KYOTO.id)).toEqual([]);
  });

  it("still reach the cloud when this device's storage is full", async () => {
    const { deleteTripFromCloud } = await import("@/lib/supabase/trip-deletions");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    deleteTripFromCloud(USER, KYOTO);
    await waitFor(() =>
      expect(
        cloud.trip_records.some(
          (r) => r.trip_id === BUCKET && r.entity === TRIP_DELETION_ENTITY && r.id === KYOTO.id
        )
      ).toBe(true)
    );
  });
});

// Review finding: every sync sent every marker this device held — and waited
// for that before even reading the trips. The list only grows.
describe("syncing deletion markers", () => {
  it("sends only the markers the cloud lacks, and learns the ones it has", async () => {
    const { syncTripDeletions } = await import("@/lib/supabase/trip-deletions");
    recordTripDeletion(USER, { id: "made-here" }, 300);
    recordTripDeletion(USER, { id: "known-to-both" }, 100);
    cloud.trip_records = [
      markerRow({ id: "known-to-both", updatedAt: 100 }),
      markerRow({ id: "made-elsewhere", updatedAt: 200 }),
    ];

    const times = await syncTripDeletions(USER);
    expect([...times.keys()].sort()).toEqual(["known-to-both", "made-elsewhere", "made-here"]);
    await waitFor(() => expect(sentMarkers()).toEqual(["made-here"]));
    // Kept here too, so this device applies it even when it next syncs offline.
    expect(localTripDeletions(USER).map((m) => m.id).sort()).toEqual([
      "known-to-both",
      "made-elsewhere",
      "made-here",
    ]);

    cloud.writes = [];
    await syncTripDeletions(USER);
    await new Promise((r) => setTimeout(r, 20));
    expect(cloud.writes).toEqual([]);
  });

  it("still applies this device's own markers when the cloud can't be read", async () => {
    const { syncTripDeletions } = await import("@/lib/supabase/trip-deletions");
    recordTripDeletion(USER, KYOTO, KYOTO.updatedAt! + 5);
    cloud.offline = true;
    expect((await syncTripDeletions(USER)).get(KYOTO.id)).toBe(KYOTO.updatedAt! + 5);
  });
});

// CLAUDE.md: a key holding per-entity state includes the entity id. The
// markers name trips, so they live under the account that deleted them.
describe("deletion markers belong to one account", () => {
  it("never applies or sends another account's markers", async () => {
    // Left on this browser by someone else who signed in here.
    recordTripDeletion("user-2", KYOTO);
    cloud.trips = [cloudTripRow(KYOTO)];
    localStorage.setItem(SAVED_TRIPS_KEY, JSON.stringify([KYOTO]));

    await syncThisDevice();
    expect(ids()).toEqual([KYOTO.id]);
    expect(cloudIds()).toEqual([KYOTO.id]);
    expect(sentMarkers()).toEqual([]);
  });

  it("stores them under a key that names the account", () => {
    recordTripDeletion(USER, KYOTO);
    expect(localStorage.getItem(tripDeletionsKey(USER))).toContain(KYOTO.id);
    expect(tripDeletionsKey(USER)).toContain(USER);
    expect(tripDeletionsKey("user-2")).not.toBe(tripDeletionsKey(USER));
  });
});

// Review finding (it predates the markers): a trip someone else owns that the
// cloud stopped returning — its owner deleted it, or this account left it on
// another device — was uploaded on every sync. Only its owner can create it,
// so each try failed and the badge said "Sync failed" for good.
describe("a co-edited trip the cloud no longer returns", () => {
  const SHARED: SavedTrip = {
    ...LIMA,
    id: "44444444-4444-4444-8444-444444444444",
    ownerId: "owner-9",
    name: "Owner's trip",
  };

  it("isn't uploaded again — and isn't erased just for being absent", async () => {
    localStorage.setItem(SAVED_TRIPS_KEY, JSON.stringify([SHARED]));
    await syncThisDevice();
    expect(tripWrites(SHARED.id)).toEqual([]);
    expect(ids()).toEqual([SHARED.id]);
  });

  it("is still uploaded while the cloud has it", async () => {
    cloud.trips = [{ ...cloudTripRow(SHARED), user_id: SHARED.ownerId }];
    const edited = { ...SHARED, name: "Edited by the co-planner", updatedAt: SHARED.updatedAt! + 1000 };
    localStorage.setItem(SAVED_TRIPS_KEY, JSON.stringify([edited]));
    await syncThisDevice();
    await waitFor(() => expect(cloud.trips[0].name).toBe("Edited by the co-planner"));
  });
});
