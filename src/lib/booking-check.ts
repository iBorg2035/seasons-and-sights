/**
 * Server-side sanity check on what the booking model reads from a pasted
 * confirmation email.
 *
 * The same lesson as the receipt check (see receipt-check.ts): a model asked
 * to find a booking will find one. So every value that matters has to be
 * traceable to the text the traveler pasted — a confirmation code that isn't
 * in the email, or a price that isn't printed there, is dropped rather than
 * passed on as a plausible wrong answer. What survives only ever pre-fills a
 * form the traveler reviews; nothing is saved from here.
 */

import { amountMatchesPrinted } from "@/lib/receipt-check";
import { RESERVATION_KINDS, type ReservationKind } from "@/lib/reservations";
import { isCurrencyCode, type CurrencyCode } from "@/lib/money";

/** Longest email body accepted. A long HTML-to-text confirmation runs ~10k. */
export const MAX_BOOKING_TEXT = 20_000;
/** Shorter than this can't hold a booking worth reading. */
export const MIN_BOOKING_TEXT = 20;

export interface ModelBooking {
  found: boolean;
  kind: string | null;
  provider: string | null;
  reference: string | null;
  start: string | null;
  end: string | null;
  /** The total exactly as printed, symbols and separators included. */
  totalAsPrinted: string | null;
  amount: string | null;
  currency: string | null;
}

export interface CheckedBooking {
  found: boolean;
  kind: ReservationKind | null;
  provider: string | null;
  reference: string | null;
  start: string | null;
  end: string | null;
  amount: string | null;
  currency: CurrencyCode | null;
}

export const NO_BOOKING: CheckedBooking = {
  found: false,
  kind: null,
  provider: null,
  reference: null,
  start: null,
  end: null,
  amount: null,
  currency: null,
};

/** Lower-case, every run of whitespace one space: how emails get re-wrapped. */
function squash(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Whether `needle` is written in `haystack`, ignoring case and wrapping. */
export function appearsIn(needle: string, haystack: string): boolean {
  const n = squash(needle);
  return n.length > 0 && squash(haystack).includes(n);
}

/** ISO date, but only a real calendar date — not just digit-shaped. */
export function isoDay(v: string | null | undefined): string | null {
  if (v == null || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [y, m, d] = v.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
    ? v
    : null;
}

export function checkBooking(r: ModelBooking, source: string): CheckedBooking {
  if (!r.found) return { ...NO_BOOKING };

  const kind = (RESERVATION_KINDS as readonly string[]).includes(r.kind ?? "")
    ? (r.kind as ReservationKind)
    : "other";

  // Names and codes must be in the email as written. A confirmation code the
  // model "tidied" is a code the front desk won't find.
  const keepIfQuoted = (v: string | null) => {
    const t = v?.trim();
    return t && t.length <= 120 && appearsIn(t, source) ? t : null;
  };
  const provider = keepIfQuoted(r.provider);
  const reference = keepIfQuoted(r.reference);

  // The price: printed in the email, and the amount is that printed number.
  let amount: string | null = null;
  let currency: CurrencyCode | null = null;
  const printed = r.totalAsPrinted?.trim() ?? "";
  const rawAmount = r.amount?.trim() ?? "";
  if (
    printed &&
    appearsIn(printed, source) &&
    amountMatchesPrinted(rawAmount, printed) &&
    isCurrencyCode(r.currency)
  ) {
    amount = rawAmount;
    currency = r.currency;
  }

  let start = isoDay(r.start);
  let end = kind === "stay" ? isoDay(r.end) : null;
  // Out before in is a misreading, not a booking: keep neither end.
  if (start && end && end < start) {
    start = null;
    end = null;
  }

  const anything = provider || reference || start || amount;
  if (!anything) return { ...NO_BOOKING };
  return { found: true, kind, provider, reference, start, end, amount, currency };
}
