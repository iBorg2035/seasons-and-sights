import { isoDay, type CheckedBooking, NO_BOOKING } from "@/lib/booking-check";
import { RESERVATION_KINDS, type ReservationKind } from "@/lib/reservations";
import {
  formatMoney,
  isCurrencyCode,
  parseAmountToMinor,
  toUsdCents,
} from "@/lib/money";
import { rateFor } from "@/lib/fx";

/**
 * Turn a pasted confirmation email into reservation-form values.
 *
 * Nothing here saves anything: the result fills the same form a traveler
 * types into, and they press Save. That keeps every existing rule (a stay
 * can't end before it starts, amounts are USD cents) in one place, and a
 * misreading costs a glance rather than a wrong booking in the trip.
 */

export type BookingFailure = { error: string };

/** Send the pasted text; get back only what survived both checks. */
export async function extractBooking(
  text: string
): Promise<CheckedBooking | BookingFailure> {
  let res: Response;
  try {
    res = await fetch("/api/booking/extract", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
  } catch {
    return { error: "Couldn't reach the server — check your connection." };
  }
  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    return { error: "Couldn't read that — fill it in by hand." };
  }
  if (!res.ok) {
    const message =
      typeof raw === "object" && raw && "error" in raw && typeof raw.error === "string"
        ? raw.error
        : "Couldn't read that — fill it in by hand.";
    return { error: message };
  }
  return parseBooking(raw);
}

/**
 * Re-check what crossed the network against the same closed sets the form
 * uses. The server already did, but this is the boundary that counts.
 */
export function parseBooking(raw: unknown): CheckedBooking {
  if (typeof raw !== "object" || raw === null) return { ...NO_BOOKING };
  const r = raw as Record<string, unknown>;
  if (r.found !== true) return { ...NO_BOOKING };
  const str = (v: unknown) =>
    typeof v === "string" && v.trim() ? v.trim().slice(0, 120) : null;
  const kind = (RESERVATION_KINDS as readonly string[]).includes(r.kind as string)
    ? (r.kind as ReservationKind)
    : null;
  const amount =
    typeof r.amount === "string" && /^\d+(\.\d+)?$/.test(r.amount) ? r.amount : null;
  const currency = isCurrencyCode(r.currency) ? r.currency : null;
  const printedTotal =
    typeof r.printedTotal === "string" && r.printedTotal.trim()
      ? r.printedTotal.trim().slice(0, 40)
      : null;
  return {
    found: true,
    kind,
    provider: str(r.provider),
    reference: str(r.reference),
    start: isoDay(typeof r.start === "string" ? r.start : null),
    end: isoDay(typeof r.end === "string" ? r.end : null),
    amount: amount && currency ? amount : null,
    currency: amount && currency ? currency : null,
    printedTotal: amount && currency ? null : printedTotal,
  };
}

export interface BookingFill {
  kind?: ReservationKind;
  provider?: string;
  reference?: string;
  start?: string;
  end?: string;
  /** USD, as the form's text field expects ("312.00"). */
  amountUsd?: string;
  /** Said under the form when the price needed converting, or couldn't be. */
  priceNote?: string;
  /**
   * Whether the email had a price at all. When it did, whatever was in the
   * amount field before belongs to something else — it's replaced, with a
   * blank if the price couldn't be put in USD.
   */
  hasPrice: boolean;
}

/**
 * Form values for a reading. Reservations are kept in USD, so a price in
 * another currency is converted at this trip's confirmed rate (or the
 * suggested one) — and the traveler is told which, because a card statement
 * will differ. With no rate at all the price is left out and named instead,
 * rather than guessed.
 */
export function fillFromBooking(b: CheckedBooking, tripId: string): BookingFill {
  const fill: BookingFill = { hasPrice: !!(b.amount && b.currency) || !!b.printedTotal };
  if (b.kind) fill.kind = b.kind;
  if (b.provider) fill.provider = b.provider;
  if (b.reference) fill.reference = b.reference;
  if (b.start) fill.start = b.start;
  // A check-out only for a stay — or an unclassified booking, where the
  // form's own kind decides whether it's used.
  if (b.end && (b.kind === null || b.kind === "stay")) fill.end = b.end;

  if (!(b.amount && b.currency) && b.printedTotal) {
    fill.priceNote = `The email says ${b.printedTotal}, but not clearly in which currency — enter what that came to in USD.`;
  }

  if (b.amount && b.currency) {
    const minor = parseAmountToMinor(b.amount, b.currency);
    if (minor != null) {
      if (b.currency === "USD") {
        fill.amountUsd = (minor / 100).toFixed(2);
      } else {
        const paid = formatMoney(minor, b.currency);
        const rate = rateFor(tripId, b.currency);
        const cents = rate ? toUsdCents(minor, b.currency, rate.unitsPerUsd) : null;
        if (rate && cents != null) {
          fill.amountUsd = (cents / 100).toFixed(2);
          fill.priceNote = `Converted from ${paid} at ${rate.unitsPerUsd} ${b.currency} per USD (${
            rate.source === "trip" ? "this trip's rate" : "a suggested rate"
          }) — check it against what you were charged.`;
        } else {
          fill.priceNote = `The email says ${paid} — enter what that came to in USD.`;
        }
      }
    }
  }
  return fill;
}
