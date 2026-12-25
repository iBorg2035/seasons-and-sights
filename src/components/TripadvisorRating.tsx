"use client";

import { useEffect, useState } from "react";

interface TaData {
  found: boolean;
  rating: number | null;
  reviewCount: number | null;
  webUrl: string | null;
  ranking: string | null;
}

/** Whether ratings are set up on this deployment, once a first lookup says. */
let setUp: Promise<boolean> | null = null;
/** How long the others wait to hear, so one slow lookup can't hold them up. */
const MAX_WAIT = 3_000;

/**
 * Null when ratings aren't set up. The first lookup finds that out for the
 * rest, which wait for it: a trip has one per stop, and without a key every
 * one of them was a request that could only come back empty.
 */
async function lookUp(destination: string): Promise<TaData | null> {
  const ask = async () => {
    const res = await fetch(`/api/tripadvisor?q=${encodeURIComponent(destination)}`);
    return (await res.json()) as TaData & { configured?: boolean };
  };
  if (setUp) return (await setUp) ? ask() : null;

  const first = ask();
  // Can't tell, or not in time: the others find out for themselves.
  setUp = Promise.race([
    first.then((d) => d.configured !== false, () => true),
    new Promise<boolean>((r) => setTimeout(() => r(true), MAX_WAIT)),
  ]);
  return first;
}

/**
 * Fetches and displays Tripadvisor rating for a destination. Degrades
 * gracefully — renders nothing if the API key is absent or the lookup fails.
 */
export function TripadvisorRating({ destination }: { destination: string }) {
  const [data, setData] = useState<TaData | null>(null);

  useEffect(() => {
    let cancelled = false;
    lookUp(destination)
      .then((d) => {
        if (!cancelled && d?.found) setData(d);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [destination]);

  if (!data) return null;

  const stars = data.rating
    ? (() => {
        // Clamp to 0–5 so an out-of-range value can't make the empty-star
        // count negative (which would silently drop the ☆ padding) or print
        // more than five filled stars.
        const r = Math.max(0, Math.min(5, Math.round(data.rating)));
        return "★".repeat(r) + "☆".repeat(5 - r);
      })()
    : null;

  return (
    <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm">
      <div className="flex items-center gap-2">
        <span className="text-lg font-bold text-emerald-600">
          {data.rating?.toFixed(1)}
        </span>
        {stars && (
          <span className="text-sm text-amber-500" aria-label={`${data.rating} out of 5`}>
            {stars}
          </span>
        )}
      </div>
      <div className="text-sm text-slate-600">
        {data.reviewCount != null
          ? `${data.reviewCount.toLocaleString()} reviews on Tripadvisor`
          : "Reviews on Tripadvisor"}
        {data.ranking && (
          <span className="ml-1 text-xs text-slate-400">· {data.ranking}</span>
        )}
      </div>
      {data.webUrl && (
        <a
          href={data.webUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-auto text-sm font-medium text-emerald-600 hover:underline"
        >
          Read reviews ↗
        </a>
      )}
    </div>
  );
}
