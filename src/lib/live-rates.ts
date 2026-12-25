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

/** Past this, a request has stalled rather than being slow. */
const TIMEOUT = 10_000;
const RETRY_AFTER = 1_000;

async function ask(): Promise<LiveRates> {
  const giveUp = new AbortController();
  const timer = setTimeout(() => giveUp.abort(new Error("Timed out")), TIMEOUT);
  try {
    const res = await fetch("/api/fx", { signal: giveUp.signal });
    if (!res.ok) throw new Error(`Request failed (${res.status})`);
    const { rates } = (await res.json()) as { rates: LiveRates | null };
    if (!rates) throw new Error("No rates");
    return rates;
  } finally {
    clearTimeout(timer);
  }
}

let shared: { rates: Promise<LiveRates>; askedAt: number } | null = null;

export function liveRates(): Promise<LiveRates> {
  if (shared && Date.now() - shared.askedAt < MAX_AGE) return shared.rates;

  // Tried twice, since every converter on the page is waiting on this one.
  const rates = ask().catch(async () => {
    await new Promise((r) => setTimeout(r, RETRY_AFTER));
    return ask();
  });
  const asked = { rates, askedAt: Date.now() };
  shared = asked;
  // A failure isn't an answer to share: the next converter to open asks again.
  rates.catch(() => {
    if (shared === asked) shared = null;
  });
  return rates;
}
