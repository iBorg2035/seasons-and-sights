"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SavedTripLite } from "@/lib/saved-trips";
import { tripDateRanges } from "@/lib/trip-plan";
import { tripSlimLegs } from "@/lib/trip-plan-slim";
import { fallbackOrigin, type NearbyOrigin } from "@/lib/nearby-origin";
import { useGeolocation } from "@/lib/use-geolocation";
import { sessionEpoch } from "@/lib/session-epoch";
import {
  NEARBY_CATEGORIES,
  type NearbyCategory,
  type NearbyPlace,
} from "@/lib/places";
import {
  nearbyCacheKey,
  readNearbyCache,
  writeNearbyCache,
  STALE_AFTER,
} from "@/lib/nearby-cache";

/** Metres. "Walk" is the honest default; "wider" covers a scooter ride. */
const RADII = [
  { m: 1500, label: "Walk" },
  { m: 5000, label: "Wider" },
] as const;

const PRICE: Record<string, string> = {
  PRICE_LEVEL_FREE: "",
  PRICE_LEVEL_INEXPENSIVE: "$",
  PRICE_LEVEL_MODERATE: "$$",
  PRICE_LEVEL_EXPENSIVE: "$$$",
  PRICE_LEVEL_VERY_EXPENSIVE: "$$$$",
};

function formatDistance(km: number): string {
  return km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;
}

function formatAge(ts: number): string {
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 60) return `${Math.max(1, mins)} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

interface Loaded {
  places: NearbyPlace[];
  ts: number;
  /** Set when these are old: "saved" ones nobody has asked to update yet, or
   *  "offline" ones shown because nothing newer could be fetched. */
  old: "saved" | "offline" | null;
}

/**
 * What a load may do. Every search is billed, so only something the traveler
 * did to ask for one gets past "saved".
 */
type LoadMode =
  /** Show what this device has for the spot, however old; never start a search. */
  | "saved"
  /** Search unless there are results from the last day. */
  | "search"
  /** Search regardless. */
  | "refresh";

/** Long enough for a slow connection; past it, one that has died. */
const SEARCH_TIMEOUT = 30_000;

/** Searches still out, by `searchId`. */
const searching = new Map<string, Promise<{ places: NearbyPlace[]; ts: number } | null>>();

/** The spot and what was asked for, and who by: whoever uses this device after
 *  a sign-out doesn't wait on a search from before it, which won't be saved. */
const searchId = (cacheKey: string) => `${sessionEpoch()} ${cacheKey}`;

/**
 * Searches, and saves the answer for next time whether or not anyone is still
 * waiting for it. Null when the search isn't set up on this deployment.
 *
 * Every search is billed, so asking again while the same one is out waits for
 * that answer. It also means a slow answer can't replace a newer one.
 *
 * Not saved if the traveler signed out meanwhile: sign-out has cleared these
 * from the device, and each says where they were.
 */
function searchPlaces(lat: number, lng: number, category: NearbyCategory, radiusM: number) {
  const key = nearbyCacheKey(lat, lng, category, radiusM);
  const id = searchId(key);
  const out = searching.get(id);
  if (out) return out;

  const epoch = sessionEpoch();
  const search = (async () => {
    const giveUp = new AbortController();
    const timer = setTimeout(
      () => giveUp.abort(new Error("Nearby search took too long. Try again.")),
      SEARCH_TIMEOUT
    );
    try {
      const res = await fetch(
        `/api/places?lat=${lat}&lng=${lng}&category=${category}&radius=${radiusM}`,
        { signal: giveUp.signal }
      );
      const data = (await res.json()) as {
        configured?: boolean;
        places?: NearbyPlace[];
        error?: string;
      };
      if (data.configured === false) return null;
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      const found = { places: data.places ?? [], ts: Date.now() };
      if (sessionEpoch() === epoch) {
        writeNearbyCache(key, { ...found, center: { lat, lng }, radiusM });
      }
      return found;
    } finally {
      clearTimeout(timer);
    }
  })().finally(() => searching.delete(id));
  searching.set(id, search);
  return search;
}

/**
 * "What's good right here" — the on-the-ground half of the app.
 *
 * Everything else in a trip is planned in advance from curated seasonal data.
 * This is the one section that only makes sense once you've arrived, so it is
 * built for arrival conditions: it works with location permission refused (it
 * falls back to the stop you're on), and it works with no signal at all (the
 * last results for that spot are kept in localStorage and shown, labelled, as
 * stale). A blank section on a bad connection would make it useless exactly
 * when it is needed.
 *
 * It never searches unasked. It used to as the page loaded, so opening a trip
 * — or moving a stop, which moves the point searched around — was a billed
 * search for a section most visits never scroll to.
 */
export function NearbySection({
  trip,
  today,
}: {
  trip: SavedTripLite;
  /** Today in the visitor's browser, from the trip page (see useToday). Picks the stop to search
   *  around when there's no location. */
  today: Date;
}) {
  const [query, setQuery] = useState<{
    category: NearbyCategory;
    radiusM: number;
    /** How many times the traveler has asked for results. */
    asks: number;
  }>({ category: "coffee", radiusM: RADII[0].m, asks: 0 });
  const { category, radiusM } = query;
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // "ask": nothing saved for this spot, and no search asked for yet.
  const [status, setStatus] = useState<
    "idle" | "ask" | "loading" | "error" | "off"
  >("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const geo = useGeolocation();

  const stopOrigin = useMemo(() => {
    const legs = tripSlimLegs(trip, today);
    const ranges = tripDateRanges(trip, legs, today);
    return fallbackOrigin(legs, ranges, today);
  }, [trip, today]);

  const origin: NearbyOrigin | null =
    geo.status === "ok" && geo.coords
      ? { ...geo.coords, label: "your location", source: "gps" }
      : stopOrigin;

  const lat = origin?.lat;
  const lng = origin?.lng;
  const ask = (change: { category?: NearbyCategory; radiusM?: number } = {}) =>
    setQuery((q) => ({ ...q, ...change, asks: q.asks + 1 }));

  // Each load takes a number; only the latest may touch the results. Switching
  // category, radius or place while a slow request was out let the older
  // answer land last — cafés listed under "Food", or a place you'd left.
  const latestLoad = useRef(0);

  const load = useCallback(
    async (mode: LoadMode) => {
      // Taken first, so even a load with nowhere to search supersedes one
      // still out for a place that's gone.
      const ticket = ++latestLoad.current;
      if (lat == null || lng == null) return;
      const superseded = () => ticket !== latestLoad.current;
      const key = nearbyCacheKey(lat, lng, category, radiusM);
      const cached = readNearbyCache(key);
      // A search for exactly this is out already, so wait for it whatever the
      // mode: it costs nothing more, and its answer beats anything saved.
      const underWay = searching.has(searchId(key));

      // A fresh local hit answers without a network round trip *or* a billed
      // API call. Only an explicit refresh looks past it.
      const fresh = cached != null && Date.now() - cached.ts < STALE_AFTER;
      if (cached && fresh && mode !== "refresh" && !underWay) {
        setLoaded({ places: cached.places, ts: cached.ts, old: null });
        setStatus("idle");
        return;
      }
      if (mode === "saved" && !underWay) {
        // Finding nothing a while ago isn't worth showing: offer to look again.
        const worthShowing = cached != null && cached.places.length > 0;
        if (worthShowing) setLoaded({ places: cached.places, ts: cached.ts, old: "saved" });
        setStatus(worthShowing ? "idle" : "ask");
        return;
      }

      // Whatever is saved stays up meanwhile: on a bad connection it may be
      // the only answer, and that can take a while to find out.
      if (cached && cached.places.length > 0) {
        setLoaded({ places: cached.places, ts: cached.ts, old: fresh ? null : "saved" });
      }
      setStatus("loading");
      setErrorMsg(null);
      try {
        const found = await searchPlaces(lat, lng, category, radiusM);
        if (superseded()) return;
        setLoaded(found && { ...found, old: null });
        setStatus(found ? "idle" : "off");
      } catch (err) {
        if (superseded()) return;
        // Offline or upstream down. Anything previously seen for this exact
        // spot beats an error message, as long as we say how old it is.
        if (cached) {
          setLoaded({ places: cached.places, ts: cached.ts, old: "offline" });
          setStatus("idle");
        } else {
          setLoaded(null);
          setStatus("error");
          setErrorMsg(
            err instanceof Error ? err.message : "Couldn't load nearby places."
          );
        }
      }
    },
    [lat, lng, category, radiusM]
  );

  // Re-runs whenever the point, category or radius changes — which is also
  // what clears results when the trip switches underneath this component
  // (Next reuses it across /trips/[id] navigations, so stale places from the
  // previous trip would otherwise sit there looking current). `query` is a new
  // object on every tap, so tapping the category already picked counts too.
  //
  // Each ask is good for one search. A later change that nobody asked to
  // search for — the trip's stops moving, even back to a spot asked about
  // before — only shows what's saved. A location only ever comes from pressing
  // "Use my location", so having one is having asked.
  const asksAnswered = useRef(0);
  const located = origin?.source === "gps";
  useEffect(() => {
    const asked = located || query.asks !== asksAnswered.current;
    asksAnswered.current = query.asks;
    setLoaded(null);
    void load(asked ? "search" : "saved");
  }, [load, query, located]);

  if (!origin) {
    return (
      <div className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-slate-500">
        Add a stop to see what&apos;s good nearby.
      </div>
    );
  }

  const meta = NEARBY_CATEGORIES[category];

  return (
    <div className="space-y-4">
      {/* Category chips */}
      <div className="flex flex-wrap gap-2">
        {(Object.keys(NEARBY_CATEGORIES) as NearbyCategory[]).map((c) => {
          const m = NEARBY_CATEGORIES[c];
          const active = c === category;
          return (
            <button
              key={c}
              type="button"
              aria-pressed={active}
              onClick={() => ask({ category: c })}
              className={`rounded-full border px-3 py-1.5 text-sm font-medium transition ${
                active
                  ? "border-teal-300 bg-teal-50 text-teal-800"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
              }`}
            >
              <span aria-hidden>{m.icon}</span> {m.label}
            </button>
          );
        })}
      </div>

      {/* Where we're searching from */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm">
        <span className="text-slate-600">
          Near <span className="font-medium text-slate-900">{origin.label}</span>
          {origin.source === "stop" && (
            <span className="text-slate-400"> · your trip stop</span>
          )}
        </span>

        {geo.status !== "ok" && (
          <button
            type="button"
            onClick={geo.request}
            disabled={geo.status === "locating"}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
          >
            {geo.status === "locating" ? "Locating…" : "📍 Use my location"}
          </button>
        )}

        <div className="flex gap-1">
          {RADII.map((r) => (
            <button
              key={r.m}
              type="button"
              aria-pressed={r.m === radiusM}
              onClick={() => ask({ radiusM: r.m })}
              // globals.css remaps a specific set of Tailwind classes for dark
              // mode; `bg-slate-900 text-white` is the app's vocabulary for a
              // selected pill (it inverts to light-on-black). Off-vocabulary
              // shades like slate-800/100 don't invert, which read as the
              // selection being on the wrong button.
              className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                r.m === radiusM
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-600 hover:bg-slate-100"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>

        {status !== "ask" && (
          <button
            type="button"
            onClick={() => void load("refresh")}
            disabled={status === "loading"}
            className="ml-auto text-xs font-medium text-teal-700 hover:underline disabled:opacity-60 disabled:hover:no-underline"
          >
            {status === "loading" ? "Searching…" : "Refresh"}
          </button>
        )}
      </div>

      {geo.status === "denied" && (
        <p className="text-xs text-slate-400">
          Location is blocked for this site, so results are centred on your trip
          stop. Allow location in your browser&apos;s site settings to search
          from where you actually are.
        </p>
      )}

      {status === "ask" && (
        <div className="rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center">
          <button
            type="button"
            onClick={() => ask()}
            className="rounded-xl bg-teal-700 px-4 py-2 text-sm font-semibold text-white transition hover:bg-teal-800"
          >
            Search for {category === "atm" ? "ATMs" : meta.label.toLowerCase()} near {origin.label}
          </button>
        </div>
      )}

      {status === "off" && (
        <p className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-500">
          Nearby search isn&apos;t configured on this deployment. Set{" "}
          <code className="rounded bg-slate-200 px-1 text-xs">
            GOOGLE_PLACES_API_KEY
          </code>{" "}
          to turn it on — see .env.example.
        </p>
      )}

      {status === "loading" && !loaded && (
        <div className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-16 animate-pulse rounded-xl bg-slate-100"
            />
          ))}
        </div>
      )}

      {status === "error" && (
        <p className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          {errorMsg}
        </p>
      )}

      {loaded?.old && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          {loaded.old === "offline"
            ? "Offline — showing the last results saved for this spot"
            : "Showing the last results saved for this spot"}{" "}
          ({formatAge(loaded.ts)}).
          {loaded.places.length > 0 && " Opening hours may be out of date."}
          {loaded.old === "saved" && status !== "loading" && " Refresh to search again."}
        </p>
      )}

      {loaded && loaded.places.length === 0 && status !== "loading" && (
        <p className="rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500">
          No {meta.label.toLowerCase()} found within{" "}
          {radiusM >= 1000 ? `${radiusM / 1000} km` : `${radiusM} m`}. Try a
          wider radius.
        </p>
      )}

      {loaded && loaded.places.length > 0 && (
        <>
          <ol className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {loaded.places.map((p, i) => (
              <li key={p.id} className="flex gap-3 px-4 py-3">
                <span className="w-5 flex-none pt-0.5 text-sm font-semibold text-slate-400">
                  {i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium text-slate-900">{p.name}</span>
                    {p.rating != null && (
                      <span className="text-sm text-slate-600">
                        <span aria-hidden>★</span> {p.rating.toFixed(1)}
                        {p.reviewCount != null && (
                          <span className="text-slate-400">
                            {" "}
                            ({p.reviewCount.toLocaleString()})
                          </span>
                        )}
                      </span>
                    )}
                    {p.priceLevel && PRICE[p.priceLevel] && (
                      <span className="text-xs text-slate-400">
                        {PRICE[p.priceLevel]}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                    <span>{formatDistance(p.distanceKm)}</span>
                    {p.openNow != null && (
                      <>
                        <span className="text-slate-300" aria-hidden>·</span>
                        <span
                          className={
                            p.openNow ? "text-emerald-600" : "text-slate-400"
                          }
                        >
                          {p.openNow ? "Open now" : "Closed"}
                        </span>
                      </>
                    )}
                    {p.address && (
                      <>
                        <span className="text-slate-300" aria-hidden>·</span>
                        <span className="truncate">{p.address}</span>
                      </>
                    )}
                  </div>
                </div>
                {p.mapsUrl && (
                  <a
                    href={p.mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex-none self-center rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-teal-700 transition hover:bg-slate-50"
                  >
                    Map ↗
                  </a>
                )}
              </li>
            ))}
          </ol>
          <p className="text-xs text-slate-400">
            Ranked by rating weighted for review count, so a single five-star
            review doesn&apos;t outrank a well-reviewed favourite. Ratings from
            Google.
          </p>
        </>
      )}
    </div>
  );
}
