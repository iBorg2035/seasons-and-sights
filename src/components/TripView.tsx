"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  getTrip,
  updateTrip,
  editedTrip,
  saveTrip,
  hasUnsavedChanges,
  reconcileDraft,
  deleteSavedTrip,
  duplicateTrip,
  SAVED_TRIPS_EVENT,
  type SavedTripLite,
} from "@/lib/saved-trips";
import {
  setActiveTripId,
  ACTIVE_TRIP_EVENT,
} from "@/lib/active-trip";
import { useAuth } from "@/lib/contexts/auth-context";
import { useToday } from "@/lib/use-today";
import {
  upsertRemoteTrip,
  type SavedTrip,
} from "@/lib/supabase/trips";
import { SyncBadge } from "@/components/SyncBadge";
import { useObservedHeight } from "@/lib/use-observed-height";
import { ShareTripButton } from "@/components/ShareTripButton";
import { InviteEditorDialog } from "@/components/InviteEditorDialog";
import { leaveSharedTrip } from "@/lib/supabase/collaborate";
import { deleteTripFromCloud } from "@/lib/supabase/trip-deletions";
import { applySuggestedStops } from "@/lib/assistant/suggested-stops";
import { RouteSection } from "@/components/RouteSection";
import { StopsSection } from "@/components/StopsSection";
import { PrepSection } from "@/components/PrepSection";
import { MapSection } from "@/components/MapSection";
import { NearbySection } from "@/components/NearbySection";
import { TripCopilot } from "@/components/TripCopilot";
import { TripModeToggle } from "@/components/TripModeToggle";
import { lockInRanges, seedBookedDates, wouldReorder } from "@/lib/trip-plan";
import { tripSlimLegs } from "@/lib/trip-plan-slim";
import { TRIP_RECORDS_EVENT } from "@/lib/trip-records";
import { clearTripData } from "@/lib/local-user-data";
import { CHECKLIST_ENTITY, migrateLegacyTicks } from "@/lib/checklist-progress";
import { PACKING_ENTITY } from "@/lib/packing-progress";
import { FX_ENTITY } from "@/lib/fx";
import {
  deleteRemoteRecords,
  mirrorRecord,
  syncRecords,
} from "@/lib/supabase/trip-records";
import { JOURNAL_ENTITY } from "@/lib/journal";
import { EXPENSE_ENTITY } from "@/lib/expenses";
import {
  RESERVATION_ENTITY,
  listReservations,
  type Reservation,
} from "@/lib/reservations";
import { useUnsavedGuard } from "@/lib/use-unsaved-guard";
import { useRefreshOnFocus } from "@/lib/use-refresh-on-focus";
import { useDocumentTitle } from "@/lib/use-document-title";

const SECTIONS = [
  { id: "copilot", label: "Co-pilot" },
  { id: "route", label: "Route" },
  { id: "stops", label: "Stops" },
  { id: "prep", label: "Prep" },
  { id: "nearby", label: "Nearby" },
  { id: "map", label: "Map" },
] as const;

export function TripView({
  tripId,
  addRegionId,
}: {
  tripId: string;
  addRegionId?: string;
}) {
  const router = useRouter();
  const { user } = useAuth();
  // Today in the visitor's browser, read once here and passed to every section
  // that works out dates from it, so they agree and all move on together at
  // midnight (see useToday). A trip with no start month is planned from it.
  const today = useToday();
  // The working copy shown and edited on this page. Nothing reaches storage
  // until Save. `saved` is the last committed copy, kept so the page can tell
  // whether there are real changes and can discard back to it.
  const [trip, setTrip] = useState<SavedTripLite | undefined>(undefined);
  const [saved, setSaved] = useState<SavedTripLite | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  // `undefined` = not yet loaded (distinguish from a confirmed "missing" trip).
  const [loaded, setLoaded] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<string>("route");
  const [saveError, setSaveError] = useState(false);
  const [leaveError, setLeaveError] = useState(false);

  // Snapshot of the trip as it was when the page loaded, for the "reset to
  // last saved" escape hatch. In-memory only (per page session); reloading
  // makes the last auto-saved state the new baseline, which is correct.
  const dirty = !!trip && !!saved && hasUnsavedChanges(trip, saved);

  // The saved name, not the draft: the tab shouldn't retitle per keystroke.
  useDocumentTitle(saved?.name);

  // Covers tab close, reload, and every in-app link — including the global
  // header, which this page doesn't render and so can't guard link by link.
  // The label also lets sign-out (which clears the device without navigating)
  // warn about the draft before it's thrown away.
  useUnsavedGuard(
    dirty,
    "This trip has unsaved changes. Leave without saving?",
    saved ? `changes to "${saved.name}"` : undefined
  );
  // Ownership comes from the stored trip, never the draft: sync sets it, and
  // a draft opened before that sync would otherwise still say "nobody's".
  const ownerId = saved?.ownerId;
  const canManageEditors = !!user && !!trip && (!ownerId || ownerId === user.id);
  // Someone else's trip, shared with this account. It can't be deleted from
  // here — only left — because the row belongs to its owner.
  const isSharedWithMe = !!user && !!ownerId && ownerId !== user.id;

  // The stored copy the working copy was last reconciled against. A ref, not
  // `saved`, so refresh reads the true previous value even when several
  // refreshes land before a re-render.
  const baselineRef = useRef<SavedTripLite | undefined>(undefined);

  /**
   * Pull the stored trip in as the new baseline. An untouched working copy
   * follows it; one with unsaved edits is left alone, so a cloud sync or
   * another tab can't overwrite what someone is in the middle of editing.
   * See reconcileDraft.
   */
  const refresh = useCallback(() => {
    const stored = getTrip(tripId);
    const previous = baselineRef.current;
    baselineRef.current = stored;
    setSaved(stored);
    setTrip((current) => reconcileDraft(previous, current, stored));
  }, [tripId]);

  /** Apply an edit to the working copy. Does not touch storage. */
  const editDraft = useCallback(
    (mutate: (t: SavedTripLite) => void) => {
      setTrip((current) => (current ? editedTrip(current, mutate) : current));
    },
    []
  );

  /** Mirror a local trip edit to the cloud when signed in. No-op signed-out. */
  const mirrorToCloud = useCallback(
    (id: string) => {
      if (!user) return;
      const t = getTrip(id);
      if (t) void upsertRemoteTrip(user.id, t as SavedTrip);
    },
    [user]
  );

  /**
   * Edit and commit in one go. Reserved for actions that complete elsewhere —
   * adding a stop from a region page arrives already decided, so leaving it
   * unsaved would look like the click didn't work.
   */
  const persistTripEdit = useCallback(
    (id: string, mutate: (trip: SavedTripLite) => void): boolean => {
      const ok = updateTrip(id, mutate);
      if (!ok) {
        setSaveError(true);
        return false;
      }
      setSaveError(false);
      refresh();
      mirrorToCloud(id);
      return true;
    },
    [mirrorToCloud, refresh]
  );

  /** Commit the working copy. */
  const handleSave = useCallback(() => {
    if (!trip) return;
    setSaving(true);
    const ok = saveTrip(trip);
    setSaving(false);
    if (!ok) {
      setSaveError(true);
      return;
    }
    setSaveError(false);
    const stored = getTrip(trip.id);
    baselineRef.current = stored;
    setSaved(stored);
    mirrorToCloud(trip.id);
  }, [trip, mirrorToCloud]);

  /** Throw the working copy away and go back to what's stored. */
  const handleDiscard = useCallback(() => {
    if (!saved) return;
    if (!window.confirm("Discard your unsaved changes to this trip?")) return;
    setTrip(structuredClone(saved));
    setSaveError(false);
  }, [saved]);

  const reloadReservations = useCallback(() => {
    setReservations(listReservations(tripId));
  }, [tripId]);

  // Reservations save on write, like the journal and expenses — they're a
  // record of something that already happened, not part of the trip draft the
  // Save button commits.
  useEffect(() => {
    reloadReservations();
    window.addEventListener(TRIP_RECORDS_EVENT, reloadReservations);
    window.addEventListener("storage", reloadReservations);
    return () => {
      window.removeEventListener(TRIP_RECORDS_EVENT, reloadReservations);
      window.removeEventListener("storage", reloadReservations);
    };
  }, [reloadReservations]);

  // Pull them down on sign-in, the same reconcile the journal page does for
  // its own entities — otherwise a reservation saved on your phone never
  // reaches the laptop unless you happen to open the journal.
  const syncTripRecords = useCallback(() => {
    if (!user) return;
    const userId = user.id;
    void syncRecords(userId, tripId, RESERVATION_ENTITY).then(reloadReservations);
    // Checklist ticks ride the same reconcile. Migrate first: the legacy
    // `string[]` shares this entity's storage key, and pushing it unconverted
    // would upload rows with no id.
    migrateLegacyTicks(tripId);
    void syncRecords(userId, tripId, CHECKLIST_ENTITY);
    void syncRecords(userId, tripId, PACKING_ENTITY);
  }, [user?.id, tripId, reloadReservations]);

  useEffect(() => {
    syncTripRecords();
  }, [syncTripRecords]);

  // Again when the tab comes back, so a browser left open on this trip picks
  // up what was ticked on the phone instead of sitting on a stale copy.
  useRefreshOnFocus(syncTripRecords);

  // Load + mark this trip active + subscribe to change events.
  useEffect(() => {
    setActiveTripId(tripId);
    const initial = getTrip(tripId);
    baselineRef.current = initial;
    setTrip(initial);
    setSaved(initial);
    setLoaded(true);

    const onSaved = () => refresh();
    const onActive = () => refresh();
    window.addEventListener(SAVED_TRIPS_EVENT, onSaved);
    window.addEventListener(ACTIVE_TRIP_EVENT, onActive);
    window.addEventListener("storage", onSaved);
    return () => {
      window.removeEventListener(SAVED_TRIPS_EVENT, onSaved);
      window.removeEventListener(ACTIVE_TRIP_EVENT, onActive);
      window.removeEventListener("storage", onSaved);
    };
  }, [tripId, refresh]);

  // Handle ?add=<regionId>: add as a stop if not already present, then strip
  // the query param so a refresh/reload doesn't re-add it.
  useEffect(() => {
    if (!addRegionId || !trip) return;
    const already = trip.stops.some(([id]) => id === addRegionId);
    if (!already) {
      const saved = persistTripEdit(tripId, (t) => {
        t.stops.push([addRegionId, 1]);
      });
      if (!saved) return;
    }
    router.replace(`/trips/${tripId}`);
  }, [addRegionId, trip, tripId, router, persistTripEdit]);

  // The sign-in sync used to live here. It now runs from the root layout
  // (TripCloudSync) so it also reaches someone who lands on /trips with an
  // empty local store. Its merge fires SAVED_TRIPS_EVENT, which the listener
  // above already turns into a refresh, so nothing is needed here.

  // If the trip still has the default name, invite a rename on first load —
  // the user almost certainly wants to name a fresh trip.
  useEffect(() => {
    if (loaded && trip && trip.name === "Untitled trip" && !renaming) {
      setNameDraft("");
      setRenaming(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, trip?.name]);

  // The trip's bar sticks just below the site header rather than at the very
  // top, where the header (z-[1000], also sticky) covered its first row — so
  // Save, Discard and ⋯ vanished as soon as the page scrolled, and a click
  // aimed at Save landed on the header's Calendar link. Both bars wrap on
  // narrow screens, so their heights are measured, not assumed.
  const barRef = useRef<HTMLDivElement>(null);
  const siteHeaderHeight = useObservedHeight(
    () => document.querySelector<HTMLElement>("[data-site-header]"),
    []
  );
  const barHeight = useObservedHeight(() => barRef.current, [loaded]);
  // Where a section's heading should land: just under both bars. Unmeasured
  // (0) means no layout yet, so keep the old fixed guess.
  const stickyOffset = barHeight ? siteHeaderHeight + barHeight + 8 : 0;

  // Scroll-spy: highlight the section currently in view.
  useEffect(() => {
    const sections = SECTIONS.map((s) => document.getElementById(s.id)).filter(
      (el): el is HTMLElement => el !== null
    );
    if (sections.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        // Pick the topmost intersecting section (largest intersectionRatio, but
        // prefer the one nearest the top of the viewport).
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0) {
          setActiveSection(visible[0].target.id);
        }
      },
      {
        // Anchor at the bottom of both sticky bars.
        rootMargin: `-${stickyOffset || 140}px 0px -55% 0px`,
        threshold: [0, 0.25, 0.5, 1],
      }
    );
    sections.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [loaded, trip?.stops.length, stickyOffset]);

  // Close the ⋯ menu on outside click / escape.
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  function commitRename() {
    const trimmed = nameDraft.trim();
    setRenaming(false);
    if (trimmed && trimmed !== trip?.name) {
      editDraft((t) => {
        t.name = trimmed;
      });
    }
  }

  /**
   * Put the trip onto real dates. Shared by the mode toggle and the "Set
   * exact dates" button on a stop's booking card — one implementation, so the
   * plan-before-flip ordering below can't be got right in one place and wrong
   * in the other.
   */
  const switchMode = useCallback(
    (next: "planning" | "booked", alreadyConfirmed = false) => {
      if (!trip || !today) return;
      if (next === "planning") {
        // Keep bookedDates in storage so switching back restores the dates
        // rather than making the user re-enter them.
        editDraft((t) => {
          t.mode = "planning";
        });
        return;
      }
      // Committing the plan also adopts the planner's ORDER. TripModeToggle
      // asks first and passes alreadyConfirmed; any other entry point (the
      // booking card's "Set exact dates") has to ask here, or stops would
      // rearrange with no warning.
      if (
        !alreadyConfirmed &&
        !trip.bookedDates?.some((d) => d != null) &&
        wouldReorder(trip.stops, tripSlimLegs(trip, today)) &&
        !window.confirm(
          "Setting exact dates will also reorder your stops into the sequence " +
            "that suits the seasons. Continue?"
        )
      ) {
        return;
      }
      editDraft((t) => {
        // Already has dates (switched back and forth) — keep the user's edits
        // rather than overwriting from the plan.
        if (t.bookedDates?.some((d) => d != null)) {
          t.mode = "booked";
          return;
        }
        // Plan BEFORE flipping the mode: tripSlimLegs dispatches on mode, so a
        // trip already marked booked would be planned from its (still empty)
        // dates — yielding zero-length stays and no reorder, instead of the
        // derived plan we mean to commit.
        const legs = tripSlimLegs(t, today);
        // A trip with no start month starts today, not on a 1st already gone
        // (see lockInRanges); the toggle's confirm says so beforehand. It's
        // the page's today, as in that confirm, so the dates committed are
        // the ones it showed. The page re-reads the date when the visitor
        // clicks (see useToday), so it's today's real date, even after the
        // computer slept through midnight.
        const ranges = lockInRanges(t, legs, today);
        const seeded = seedBookedDates(t.stops, legs, ranges);
        t.stops = seeded.stops;
        t.bookedDates = seeded.bookedDates;
        t.mode = "booked";
      });
    },
    [trip, today, editDraft]
  );

  /**
   * Copy the plan into a new trip and open it. Copies the working copy, so
   * what's on screen is what gets duplicated; any unsaved edits therefore live
   * on in the copy but not in this trip, which is worth saying first.
   */
  function handleDuplicate() {
    if (!trip) return;
    if (
      dirty &&
      !window.confirm(
        "The copy will include your unsaved changes, but they won't be saved " +
          "to this trip. Continue?"
      )
    ) {
      return;
    }
    const copy = duplicateTrip(trip);
    if (!copy) {
      setSaveError(true);
      return;
    }
    setSaveError(false);
    mirrorToCloud(copy.id);
    router.push(`/trips/${copy.id}`);
  }

  /** Remove this trip and everything stored under it from this device. */
  function removeLocally(id: string): boolean {
    if (!deleteSavedTrip(id)) {
      setSaveError(true);
      return false;
    }
    setSaveError(false);
    clearTripData(id);
    setActiveTripId(null);
    return true;
  }

  /**
   * Step out of a trip someone else shared. The cloud row goes first: removing
   * it only locally is what used to happen via "Delete trip", and the trip
   * simply came back on the next sync because this account was still an editor.
   */
  async function handleLeave() {
    if (!trip || !user || !ownerId) return;
    const ok = window.confirm(
      `Leave "${trip.name}"? It stays with its owner, and you'll need a new ` +
        "invite to get it back."
    );
    if (!ok) return;
    setMenuOpen(false);
    if (!(await leaveSharedTrip(trip.id, ownerId, user.id))) {
      setLeaveError(true);
      return;
    }
    setLeaveError(false);
    // This account's own journal, expenses and ticks for the trip are stored
    // under its own user id, so they are its to remove.
    void deleteRemoteRecords(trip.id);
    if (removeLocally(trip.id)) router.push("/trips");
  }

  function handleDelete() {
    if (!trip) return;
    const ok = window.confirm(`Delete "${trip.name}"? This can't be undone.`);
    if (!ok) return;
    if (!deleteSavedTrip(trip.id)) {
      setSaveError(true);
      return;
    }
    setSaveError(false);
    // Deleting the trip must take its journal and expenses with it — leaving
    // personal entries in localStorage under a trip the user just deleted
    // would be both a leak and a surprise. (Cloud rows: Stage 4.)
    // Held receipt photos too: they're just as much this trip's data.
    clearTripData(trip.id);
    if (user && (!ownerId || ownerId === user.id)) {
      // Leaves the deletion marker too, so other devices that still have
      // this trip drop it instead of uploading it again.
      deleteTripFromCloud(user.id, {
        id: trip.id,
        updatedAt: saved?.updatedAt ?? trip.updatedAt,
      });
    }
    // Clear the now-stale active pointer; /trips will repair it on arrival
    // via ensureActiveTripId if other trips remain.
    setActiveTripId(null);
    router.push("/trips");
  }

  // today is known by the time the trip has loaded: both wait for the browser.
  if (!loaded || !today) {
    return <div className="h-40 animate-pulse rounded-2xl bg-slate-100" />;
  }

  if (!trip) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-300 p-10 text-center">
        <h1 className="text-lg font-semibold text-slate-900">This trip couldn&apos;t be found.</h1>
        <Link
          href="/trips"
          className="mt-4 inline-block rounded-xl bg-sky-800 px-4 py-2 text-sm font-semibold text-white transition hover:bg-sky-900"
        >
          ← Back to trips
        </Link>
      </div>
    );
  }

  const sectionLink = (s: (typeof SECTIONS)[number]) => {
    const isActive = activeSection === s.id;
    return (
      <a
        key={s.id}
        href={`#${s.id}`}
        aria-current={isActive ? "true" : undefined}
        className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition ${
          isActive
            ? "border-teal-500 text-teal-700"
            : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"
        }`}
      >
        {s.label}
      </a>
    );
  };

  return (
    <div
      className="min-h-screen"
      style={
        stickyOffset
          ? ({ "--trip-sticky-offset": `${stickyOffset}px` } as CSSProperties)
          : undefined
      }
    >
      {/* Sticky bar, pinned under the site header. */}
      <div
        ref={barRef}
        data-trip-bar
        className="sticky z-20 border-b border-slate-200 bg-white"
        style={{ top: siteHeaderHeight }}
      >
        {/* Row 1: identity + actions. On a phone the actions take a line of
            their own: in one line they pushed the name to nothing and the ⋯
            menu (Duplicate, Delete) off the edge of the screen. */}
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2.5">
          <Link
            href="/trips"
            className="flex-none text-sm font-medium text-slate-500 transition hover:text-slate-800"
          >
            ← Trips
          </Link>
          <span className="flex-none text-slate-200" aria-hidden>
            /
          </span>
          {/* In the text font, not the headings' display one. */}
          <h1 className="flex min-w-0 flex-1 [&>*]:font-[family-name:var(--font-body)] [&>*]:tracking-normal">
            {renaming ? (
              <input
                autoFocus
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitRename();
                  if (e.key === "Escape") setRenaming(false);
                }}
                aria-label="Trip name"
                placeholder="Name this trip…"
                className="min-w-0 flex-1 rounded-lg border border-teal-400 px-2 py-1 text-sm font-semibold text-slate-900 outline-none focus:border-teal-500"
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  setNameDraft(trip.name);
                  setRenaming(true);
                }}
                title="Rename trip"
                className="min-w-0 flex-1 truncate text-left text-base font-bold text-slate-900 hover:text-teal-700"
              >
                {trip.name}
              </button>
            )}
          </h1>
          <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto sm:flex-none">
            <SyncBadge />
            {/* Saving is explicit now, so whether there are pending changes is
                the most important state on this page — and it changes without
                anyone moving focus. Announced politely so it lands between
                edits rather than interrupting each keystroke. */}
            <span role="status" aria-live="polite" className="sr-only">
              {saving
                ? "Saving trip"
                : dirty
                  ? "Trip has unsaved changes"
                  : "Trip saved"}
            </span>
            {dirty && (
              <>
                <span aria-hidden className="text-xs font-medium text-amber-700">
                  Unsaved
                </span>
                {/* Phones: in the ⋯ menu instead, which always offers it
                    while there are unsaved changes. */}
                <button
                  type="button"
                  onClick={handleDiscard}
                  className="hidden rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-600 transition hover:bg-slate-100 sm:inline-block"
                >
                  Discard
                </button>
              </>
            )}
            <button
              type="button"
              onClick={handleSave}
              disabled={!dirty || saving}
              className="rounded-lg bg-amber-500 px-3 py-1.5 text-sm font-semibold text-black transition hover:bg-amber-600 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400"
            >
              {saving ? "Saving…" : dirty ? "Save" : "Saved"}
            </button>
            <button
              type="button"
              onClick={() => {
                setNameDraft(trip.name);
                setRenaming(true);
              }}
              // Phones: tap the trip name, which does the same thing.
              className="hidden rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-100 sm:inline-block"
            >
              Rename
            </button>
            <ShareTripButton trip={trip} />
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((v) => !v)}
                aria-label="More actions"
                aria-expanded={menuOpen}
                className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-100"
              >
                ⋯
              </button>
              {menuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 z-30 mt-1 w-44 overflow-hidden rounded-xl border border-slate-200 bg-white py-1 shadow-lg"
                >
                  {canManageEditors && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        setInviteOpen(true);
                      }}
                      className="block w-full px-4 py-2 text-left text-sm text-slate-700 transition hover:bg-slate-50"
                    >
                      Invite partner
                    </button>
                  )}
                  {dirty && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        handleDiscard();
                      }}
                      className="block w-full px-4 py-2 text-left text-sm text-slate-700 transition hover:bg-slate-50"
                    >
                      Discard unsaved changes
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      setNameDraft(trip.name);
                      setRenaming(true);
                    }}
                    className="block w-full px-4 py-2 text-left text-sm text-slate-700 transition hover:bg-slate-50 sm:hidden"
                  >
                    Rename trip
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      handleDuplicate();
                    }}
                    className="block w-full px-4 py-2 text-left text-sm text-slate-700 transition hover:bg-slate-50"
                  >
                    Duplicate trip
                  </button>
                  {isSharedWithMe ? (
                    <button
                      type="button"
                      onClick={() => void handleLeave()}
                      className="block w-full px-4 py-2 text-left text-sm text-rose-600 transition hover:bg-rose-50"
                    >
                      Leave trip
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleDelete}
                      className="block w-full px-4 py-2 text-left text-sm text-rose-600 transition hover:bg-rose-50"
                    >
                      Delete trip
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Row 2: section nav */}
        <nav className="mx-auto flex max-w-5xl gap-1 overflow-x-auto px-4">
          {SECTIONS.map(sectionLink)}
          {/* A route, not a scroll-spy section — the journal has its own page
              because it grows without bound as a trip goes on. */}
          <Link
            href={`/trips/${tripId}/days`}
            className="-mb-px border-b-2 border-transparent px-3 py-2 text-sm font-medium text-slate-500 transition hover:border-slate-300 hover:text-slate-800"
          >
            Days →
          </Link>
          <Link
            href={`/trips/${tripId}/journal`}
            className="-mb-px border-b-2 border-transparent px-3 py-2 text-sm font-medium text-slate-500 transition hover:border-slate-300 hover:text-slate-800"
          >
            Journal →
          </Link>
        </nav>
      </div>

      {/* Sections */}
      <div className="mx-auto max-w-5xl space-y-12 px-4 py-8">
        {saveError && (
          <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">
            Couldn&apos;t save this trip. Check that browser storage is enabled
            and try again.
          </p>
        )}
        {leaveError && (
          <p
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700"
          >
            Couldn&apos;t leave this trip. Check your connection and try again,
            or ask its owner to remove you.
          </p>
        )}
        <TripCopilot
          // The whole working copy, not a hand-picked subset: the subset left
          // out the mode and dates, so the co-pilot judged a trip locked in for
          // July on this month's weather. TripCopilot picks what it sends.
          trip={trip}
          // Into the working copy, not storage: the co-pilot's suggestion
          // becomes an ordinary unsaved edit, so Save commits it and Discard
          // undoes it like anything typed by hand.
          onAddStops={(stops) => {
            const added = applySuggestedStops(structuredClone(trip), stops);
            if (added > 0) editDraft((t) => void applySuggestedStops(t, stops));
            return added;
          }}
        />
        <section id="route" className="scroll-mt-[var(--trip-sticky-offset,8rem)]">
          <h2 className="mb-4 text-lg font-semibold text-slate-900">Route</h2>
          <RouteSection
            trip={trip}
            today={today}
            onStartChange={(month) => {
              editDraft((t) => {
                t.start = month;
              });
            }}
            onInterestsChange={(interests) => {
              editDraft((t) => {
                t.interests = interests;
              });
            }}
          />
        </section>

        <section id="stops" className="scroll-mt-[var(--trip-sticky-offset,8rem)]">
          {/* TripModeToggle does its own confirming, so this passes
              alreadyConfirmed; switchMode holds the rest of the logic. */}
          <TripModeToggle
            trip={trip}
            today={today}
            onSwitch={(next) => switchMode(next, true)}
          />
          <h2 className="mb-4 text-lg font-semibold text-slate-900">
            Stops{" "}
            <span className="text-sm font-normal text-slate-400">
              ({trip.stops.length})
            </span>
          </h2>
          <StopsSection
            trip={trip}
            today={today}
            onEdit={editDraft}
            onLockInDates={() => switchMode("booked")}
            reservations={reservations}
            onReservationChanged={(id) => {
              reloadReservations();
              if (user) void mirrorRecord(user.id, trip.id, RESERVATION_ENTITY, id);
            }}
          />
        </section>

        <section id="prep" className="scroll-mt-[var(--trip-sticky-offset,8rem)]">
          <h2 className="mb-4 text-lg font-semibold text-slate-900">
            Pre-departure prep
          </h2>
          <PrepSection trip={trip} />
        </section>

        <section id="nearby" className="scroll-mt-[var(--trip-sticky-offset,8rem)]">
          <h2 className="mb-4 text-lg font-semibold text-slate-900">
            Nearby right now
          </h2>
          {/* Keyed on the trip so a client-side move between two /trips/[id]
              pages remounts it, rather than leaving the previous trip's
              places on screen while the new origin resolves. */}
          <NearbySection key={trip.id} trip={trip} today={today} />
        </section>

        <section id="map" className="scroll-mt-[var(--trip-sticky-offset,8rem)]">
          <h2 className="mb-4 text-lg font-semibold text-slate-900">Map</h2>
          <MapSection trip={trip} today={today} />
        </section>
      </div>

      {inviteOpen && user && canManageEditors && (
        <InviteEditorDialog
          tripId={trip.id}
          ownerId={ownerId ?? user.id}
          onClose={() => setInviteOpen(false)}
        />
      )}
    </div>
  );
}
