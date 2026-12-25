/**
 * Today's exchange rates, for the "$20 is about…" converter on each stop.
 *
 * One answer covers every currency, so everything on the page shares one
 * request: each stop has a converter, and an eight-stop trip asked eight times.
 *
 * Not for expenses: those use the trip's own confirmed rates (see fx.ts).
 */

/** Units of each currency, by code, that buy one US dollar. */
export type LiveRates = Record<string, number>;

/** For a tab left open for days. The rates themselves change once a day. */
const MAX_AGE = 60 * 60 * 1000;

let shared: { rates: Promise<LiveRates>; askedAt: number } | null = null;

export function liveRates(): Promise<LiveRates> {
  if (shared && Date.now() - shared.askedAt < MAX_AGE) return shared.rates;

  const rates = fetch("/api/fx")
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`Request failed (${r.status})`))))
    .then((d: { rates: LiveRates | null }) => d.rates ?? Promise.reject(new Error("No rates")));
  const asked = { rates, askedAt: Date.now() };
  shared = asked;
  // A failure isn't an answer to share: the next converter to open asks again.
  rates.catch(() => {
    if (shared === asked) shared = null;
  });
  return rates;
}
