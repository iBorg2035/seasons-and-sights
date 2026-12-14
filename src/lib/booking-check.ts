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
import {
  CURRENCIES,
  CURRENCY_CODES,
  isCurrencyCode,
  type CurrencyCode,
} from "@/lib/money";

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
  /**
   * The total as printed, when it's in the email but its currency can't be
   * told for sure ("$" is a dozen currencies) — so the form can name it
   * rather than guess what it is in USD.
   */
  printedTotal: string | null;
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
  printedTotal: null,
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

const isLetterOrDigit = (c: string) => /[\p{L}\p{N}]/u.test(c);
const isDigit = (c: string) => /\p{N}/u.test(c);

/**
 * Like `appearsIn`, but only as a whole value: not the front or back of a
 * longer one. "HCL-4821" isn't in "HCL-48213", and "640.00" isn't in
 * "€6,640.00", even though both are substrings. `joiners` are characters
 * that continue a value when there's more of it on the other side — the
 * "-" in a booking code, the "," in a price.
 */
export function appearsWhole(
  needle: string,
  haystack: string,
  { isPart = isLetterOrDigit, joiners = "" }: { isPart?: (c: string) => boolean; joiners?: string } = {}
): boolean {
  const n = squash(needle);
  const h = squash(haystack);
  if (!n) return false;
  const continues = (c: string, next: string) =>
    (c !== "" && isPart(c)) || (c !== "" && joiners.includes(c) && next !== "" && isPart(next));
  const checkStart = isPart(n[0]);
  const checkEnd = isPart(n[n.length - 1]);
  for (let i = h.indexOf(n); i !== -1; i = h.indexOf(n, i + 1)) {
    const startOk = !checkStart || !continues(h[i - 1] ?? "", h[i - 2] ?? "");
    const endOk =
      !checkEnd || !continues(h[i + n.length] ?? "", h[i + n.length + 1] ?? "");
    if (startOk && endOk) return true;
  }
  return false;
}

// ── Currency ──────────────────────────────────────────────────────────────

/** Written forms that name one currency, beyond its ISO code and table symbol. */
const NAMED_FORMS: Record<string, CurrencyCode> = {
  US$: "USD",
  U$S: "USD",
  CA$: "CAD",
  C$: "CAD",
  AU$: "AUD",
  A$: "AUD",
  MX$: "MXN",
  NZ$: "NZD",
  S$: "SGD",
  HK$: "HKD",
  COL$: "COP",
  CLP$: "CLP",
};

/** Every written form, longest first, with the currencies it could mean. */
const FORMS: [string, CurrencyCode[]][] = (() => {
  const m = new Map<string, CurrencyCode[]>();
  for (const code of CURRENCY_CODES) {
    const sym: string = CURRENCIES[code].symbol;
    m.set(sym, [...(m.get(sym) ?? []), code]);
  }
  for (const [form, code] of Object.entries(NAMED_FORMS)) m.set(form, [code]);
  return [...m].sort((a, b) => b[0].length - a[0].length);
})();

const isLetter = (c: string) => /\p{L}/u.test(c);

/** ISO codes written in `text`, as upper-case whole words ("ALL" the code, not "all"). */
function isoCodesIn(text: string): CurrencyCode[] {
  return CURRENCY_CODES.filter((c) =>
    new RegExp(`(?<![\\p{L}])${c}(?![\\p{L}])`, "u").test(text)
  );
}

/** Currency forms written in `text`, a longer form hiding the shorter inside it ("R$" not "$"). */
function formsIn(text: string): CurrencyCode[][] {
  let rest = text;
  const found: CurrencyCode[][] = [];
  for (const [form, codes] of FORMS) {
    for (let i = rest.indexOf(form); i !== -1; i = rest.indexOf(form, i + 1)) {
      // Not part of a word or a longer form: the "L" of "Total" is not
      // Albanian lek, and the "$" of "US$" is not every dollar at once.
      if (isLetter(rest[i - 1] ?? "")) continue;
      if (isLetter(form[form.length - 1]) && isLetter(rest[i + form.length] ?? "")) continue;
      found.push(codes);
      rest = rest.slice(0, i) + " ".repeat(form.length) + rest.slice(i + form.length);
    }
  }
  return found;
}

/**
 * Whether the email backs the model's currency for a printed total. An ISO
 * code in the total settles it; so does a symbol only one currency uses.
 * "$" or "¥" alone, or no symbol at all, needs the email to name exactly one
 * of the currencies it could be — a Mexican hotel's "$3,450" is not USD.
 */
export function currencyFits(code: CurrencyCode, printed: string, source: string): boolean {
  const isoInTotal = isoCodesIn(printed);
  if (isoInTotal.length) return isoInTotal.length === 1 && isoInTotal[0] === code;

  const forms = formsIn(printed);
  const candidates = forms.length ? [...new Set(forms.flat())] : CURRENCY_CODES;
  if (!candidates.includes(code)) return false;
  if (candidates.length === 1) return true;
  const named = new Set([
    ...isoCodesIn(source),
    ...formsIn(source)
      .filter((codes) => codes.length === 1)
      .flat(),
  ]);
  const namedCandidates = candidates.filter((c) => named.has(c));
  return namedCandidates.length === 1 && namedCandidates[0] === code;
}

// ── Dates ─────────────────────────────────────────────────────────────────

/** How each month starts, in the languages confirmations arrive in. */
const MONTH_STEMS: string[][] = [
  ["jan", "ene", "jän", "gen"],
  ["feb", "fév", "fev"],
  ["mar", "mär"],
  ["apr", "abr", "avr"],
  ["may", "mai", "mag"],
  ["jun", "juin", "giu"],
  ["jul", "juil", "lug"],
  ["aug", "ago", "aoû", "aou"],
  ["sep", "set"],
  ["oct", "okt", "out", "ott"],
  ["nov"],
  ["dec", "dic", "déc", "dez"],
];

/** Numeric dates in the email: "12/03/2027", "03-15-27". */
const NUMERIC_DATE = /(?<!\p{N})(\d{1,2})([./-])(\d{1,2})\2(\d{4}|\d{2})(?!\p{N})/gu;

/**
 * Whether the email itself shows this date, year included. A model told to
 * read "Thu 12 Mar" will supply a year, and "03/12" read the wrong way round
 * is a real date — so a date is kept only when the email says it.
 *
 * "03/12/2027" counts only once other dates in the same email show which
 * way round it's written (a 15 can only be a day); until then it's either.
 */
export function dateInSource(iso: string, source: string): boolean {
  const [y, m, d] = iso.split("-").map(Number);
  const text = source.toLowerCase();
  const pad = (n: number) => String(n).padStart(2, "0");

  const yearRe = `(?<!\\p{N})${y}(?!\\p{N})`;
  const dayRe = `(?<!\\p{N})0?${d}(?:st|nd|rd|th|er|º|\\.)?(?!\\p{N})`;
  const monthRe = `(?<!\\p{L})(?:${MONTH_STEMS[m - 1].join("|")})[\\p{L}.]*`;
  const gap = `[^\\p{N}]{0,15}?`;
  const written = [
    `${dayRe}${gap}${monthRe}${gap}${yearRe}`,
    `${monthRe}${gap}${dayRe}${gap}${yearRe}`,
    `${yearRe}${gap}${monthRe}${gap}${dayRe}`,
    `(?<!\\p{N})${y}[./-]0?${m}[./-]0?${d}(?!\\p{N})`,
  ];
  if (written.some((p) => new RegExp(p, "iu").test(text))) return true;

  const numeric = [...text.matchAll(NUMERIC_DATE)].map((x) => ({
    a: Number(x[1]),
    b: Number(x[3]),
    year: x[4],
  }));
  const dayFirst = numeric.some((x) => x.a > 12);
  const monthFirst = numeric.some((x) => x.b > 12);
  return numeric.some((x) => {
    const sameYear = x.year.length === 4 ? Number(x.year) === y : x.year === pad(y % 100);
    if (!sameYear) return false;
    const asDayMonth = x.a === d && x.b === m;
    const asMonthDay = x.a === m && x.b === d;
    if (dayFirst && !monthFirst) return asDayMonth;
    if (monthFirst && !dayFirst) return asMonthDay;
    // Can't tell the order: only a date that reads the same both ways.
    return asDayMonth && asMonthDay;
  });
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

  // Unclassified stays null, so the form keeps the kind the traveler picked
  // rather than being switched to "other" (which also loses a check-out).
  const kind = (RESERVATION_KINDS as readonly string[]).includes(r.kind ?? "")
    ? (r.kind as ReservationKind)
    : null;

  // Names and codes must be in the email as written, and whole. A
  // confirmation code the model "tidied" or cut short is a code the front
  // desk won't find.
  const keepIfQuoted = (v: string | null, minChars: number, joiners: string) => {
    const t = v?.trim();
    if (!t || t.length > 120) return null;
    if ((t.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < minChars) return null;
    return appearsWhole(t, source, { joiners }) ? t : null;
  };
  const provider = keepIfQuoted(r.provider, 2, "");
  const reference = keepIfQuoted(r.reference, 3, "-_/.#");

  // The price: printed in the email (all of it, not the tail of a bigger
  // number), the amount is that printed number, and the email backs the
  // currency. A right number in an unsure currency is passed on as printed
  // text only, for the traveler to convert.
  let amount: string | null = null;
  let currency: CurrencyCode | null = null;
  let printedTotal: string | null = null;
  const printed = r.totalAsPrinted?.trim() ?? "";
  const rawAmount = r.amount?.trim() ?? "";
  if (
    printed &&
    printed.length <= 40 &&
    appearsWhole(printed, source, { isPart: isDigit, joiners: ".,'’ " }) &&
    amountMatchesPrinted(rawAmount, printed)
  ) {
    if (isCurrencyCode(r.currency) && currencyFits(r.currency, printed, source)) {
      amount = rawAmount;
      currency = r.currency;
    } else {
      printedTotal = printed;
    }
  }

  const shownDay = (v: string | null) => {
    const day = isoDay(v);
    return day && dateInSource(day, source) ? day : null;
  };
  let start = shownDay(r.start);
  // A check-out is only a stay's; with the kind unknown, the form decides.
  let end = kind === "stay" || kind === null ? shownDay(r.end) : null;
  // Out before in is a misreading, not a booking: keep neither end.
  if (start && end && end < start) {
    start = null;
    end = null;
  }

  const anything = provider || reference || start || amount || printedTotal;
  if (!anything) return { ...NO_BOOKING };
  return { found: true, kind, provider, reference, start, end, amount, currency, printedTotal };
}
