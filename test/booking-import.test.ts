// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  checkBooking,
  currencyFits,
  dateInSource,
  isoDay,
  NO_BOOKING,
  type ModelBooking,
} from "@/lib/booking-check";
import { fillFromBooking, parseBooking } from "@/lib/booking-import";
import { setRate } from "@/lib/fx";

/**
 * Filling a reservation from a pasted confirmation email. The model is told
 * the text is data, but it will still "find" bookings — so everything that
 * matters has to be traceable to what was pasted, and the result only ever
 * fills a form the traveler reviews.
 */

const EMAIL = `Your reservation is confirmed!
Hotel Casa Linda — Las Terrenas
Confirmation number: HCL-48213
Check-in: Friday, 12 March 2027   Check-out: Monday, 15 March 2027
Total charged: US$ 312.00`;

const good: ModelBooking = {
  found: true,
  kind: "stay",
  provider: "Hotel Casa Linda",
  reference: "HCL-48213",
  start: "2027-03-12",
  end: "2027-03-15",
  totalAsPrinted: "US$ 312.00",
  amount: "312.00",
  currency: "USD",
};

describe("checkBooking", () => {
  it("passes a reading that matches the email", () => {
    expect(checkBooking(good, EMAIL)).toEqual({
      found: true,
      kind: "stay",
      provider: "Hotel Casa Linda",
      reference: "HCL-48213",
      start: "2027-03-12",
      end: "2027-03-15",
      amount: "312.00",
      currency: "USD",
      printedTotal: null,
    });
  });

  it("drops a confirmation code that isn't in the email", () => {
    expect(checkBooking({ ...good, reference: "HCL48213" }, EMAIL).reference).toBeNull();
    expect(checkBooking({ ...good, reference: "XYZ-11111" }, EMAIL).reference).toBeNull();
  });

  it("matches across case and re-wrapped lines", () => {
    const wrapped = EMAIL.replace("Hotel Casa Linda", "HOTEL CASA\n  LINDA");
    expect(checkBooking(good, wrapped).provider).toBe("Hotel Casa Linda");
  });

  it("drops a price that isn't printed, or doesn't match what is", () => {
    expect(checkBooking({ ...good, totalAsPrinted: "US$ 299.00", amount: "299.00" }, EMAIL).amount).toBeNull();
    const wrong = checkBooking({ ...good, amount: "31200" }, EMAIL);
    expect(wrong.amount).toBeNull();
    expect(wrong.currency).toBeNull();
  });

  it("keeps no dates when check-out comes before check-in", () => {
    const r = checkBooking({ ...good, start: "2027-03-15", end: "2027-03-12" }, EMAIL);
    expect([r.start, r.end]).toEqual([null, null]);
  });

  it("gives only a stay an end date", () => {
    expect(checkBooking({ ...good, kind: "flight" }, EMAIL).end).toBeNull();
  });

  it("refuses dates that are digit-shaped but not real", () => {
    expect(isoDay("2027-02-30")).toBeNull();
    expect(isoDay("12/03/2027")).toBeNull();
    expect(isoDay("2028-02-29")).toBe("2028-02-29");
  });

  it("reports nothing found when nothing survives the checks", () => {
    const invented: ModelBooking = {
      ...good,
      provider: "Marriott",
      reference: "ABC123",
      start: null,
      end: null,
      totalAsPrinted: null,
    };
    expect(checkBooking(invented, EMAIL)).toEqual(NO_BOOKING);
    expect(checkBooking({ ...good, found: false }, EMAIL)).toEqual(NO_BOOKING);
  });

  // Regression: an unclassified booking came back as "other", which switched
  // the form away from the kind the traveler picked and dropped the check-out.
  it("leaves an unclassified kind to the form, check-out included", () => {
    const r = checkBooking({ ...good, kind: null }, EMAIL);
    expect(r.kind).toBeNull();
    expect(r.end).toBe("2027-03-15");
    expect(checkBooking({ ...good, kind: "cruise" }, EMAIL).kind).toBeNull();
  });

  // Regression: a plain substring test let a cut-short code or the tail of a
  // bigger price through.
  it("keeps a code or price only as a whole value, not part of a longer one", () => {
    expect(checkBooking({ ...good, reference: "HCL-4821" }, EMAIL).reference).toBeNull();
    expect(checkBooking({ ...good, reference: "48213" }, EMAIL).reference).toBeNull();
    expect(checkBooking({ ...good, provider: "Hotel Casa Lin" }, EMAIL).provider).toBeNull();
    const bigger = EMAIL.replace("US$ 312.00", "€6,640.00 (EUR)");
    const tail = checkBooking(
      { ...good, totalAsPrinted: "640.00", amount: "640.00", currency: "EUR" },
      bigger
    );
    expect(tail.amount).toBeNull();
    expect(tail.printedTotal).toBeNull();
    const whole = checkBooking(
      { ...good, totalAsPrinted: "€6,640.00", amount: "6640.00", currency: "EUR" },
      bigger
    );
    expect([whole.amount, whole.currency]).toEqual(["6640.00", "EUR"]);
  });

  // Regression: any currency the model named was believed, so a Mexican
  // hotel's "$3,450.00" could be filled in as US dollars.
  it("needs the email to back the currency, and names an unsure price instead", () => {
    const mexico = EMAIL.replace("US$ 312.00", "$3,450.00");
    const r = checkBooking(
      { ...good, totalAsPrinted: "$3,450.00", amount: "3450.00", currency: "USD" },
      mexico
    );
    expect([r.amount, r.currency, r.printedTotal]).toEqual([null, null, "$3,450.00"]);
    const named = checkBooking(
      { ...good, totalAsPrinted: "$3,450.00", amount: "3450.00", currency: "MXN" },
      `${mexico}\nAll prices in MXN, taxes included.`
    );
    expect([named.amount, named.currency]).toEqual(["3450.00", "MXN"]);
  });

  // Regression: dates were taken on the model's word — including a year it
  // made up for "Thu 12 Mar", or "03/12" read the wrong way round.
  it("keeps a date only when the email shows it, year included", () => {
    const noYear = EMAIL.replace("Friday, 12 March 2027", "Fri 12 Mar").replace(
      "Monday, 15 March 2027",
      "Mon 15 Mar"
    );
    const r = checkBooking(good, noYear);
    expect([r.start, r.end]).toEqual([null, null]);
    expect(r.found).toBe(true); // the code and price still stand
  });
});

describe("currencyFits", () => {
  const src = "Booking total below.";
  it("takes a symbol only one currency uses, or an ISO code in the total", () => {
    expect(currencyFits("EUR", "€1.240,50", src)).toBe(true);
    expect(currencyFits("USD", "€1.240,50", src)).toBe(false);
    expect(currencyFits("EUR", "1,240.50 EUR", src)).toBe(true);
    expect(currencyFits("USD", "1,240.50 EUR", src)).toBe(false);
    expect(currencyFits("DOP", "RD$6,000.00", src)).toBe(true);
    expect(currencyFits("USD", "US$ 312.00", src)).toBe(true);
    expect(currencyFits("BRL", "R$ 1.200,00", src)).toBe(true);
    expect(currencyFits("USD", "R$ 1.200,00", src)).toBe(false);
  });

  it("needs the email to name the currency when the symbol is shared", () => {
    expect(currencyFits("USD", "$312.00", src)).toBe(false);
    expect(currencyFits("USD", "$312.00", "Prices in USD.")).toBe(true);
    expect(currencyFits("USD", "$312.00", "Prices in USD or CAD.")).toBe(false);
    expect(currencyFits("JPY", "¥32,000", "JPY")).toBe(true);
    expect(currencyFits("JPY", "¥32,000", src)).toBe(false);
  });

  it("doesn't read a currency into ordinary words", () => {
    // "all" isn't Albanian lek, and the "L" of "Total" isn't either.
    expect(currencyFits("ALL", "1,200.00", "Total for all guests")).toBe(false);
    expect(currencyFits("ALL", "L 1,200.00", "Total for all guests")).toBe(true);
  });
});

describe("dateInSource", () => {
  it("finds dates written out, in more than one language", () => {
    expect(dateInSource("2027-03-12", "Check-in: Friday, 12 March 2027")).toBe(true);
    expect(dateInSource("2027-03-12", "Arrive March 12th, 2027 after 3pm")).toBe(true);
    expect(dateInSource("2027-03-12", "Llegada: 12 de marzo de 2027")).toBe(true);
    expect(dateInSource("2027-03-12", "Anreise: 12. März 2027")).toBe(true);
    expect(dateInSource("2027-03-12", "Date: 2027-03-12")).toBe(true);
  });

  it("refuses a date without its year, or a different day", () => {
    expect(dateInSource("2027-03-12", "Check-in: Fri 12 Mar")).toBe(false);
    expect(dateInSource("2027-03-01", "Check-in: Mar 12, 2027")).toBe(false);
    expect(dateInSource("2026-03-12", "Check-in: 12 March 2027")).toBe(false);
  });

  it("reads 03/12 only once another date shows which way round it's written", () => {
    expect(dateInSource("2027-03-12", "In 03/12/2027")).toBe(false);
    expect(dateInSource("2027-12-03", "In 03/12/2027")).toBe(false);
    const us = "In 03/12/2027, out 03/15/2027";
    expect(dateInSource("2027-03-12", us)).toBe(true);
    expect(dateInSource("2027-12-03", us)).toBe(false);
    const eu = "In 12/03/27, out 15/03/27";
    expect(dateInSource("2027-03-12", eu)).toBe(true);
    expect(dateInSource("2027-07-07", "On 07/07/2027")).toBe(true);
  });
});

describe("parseBooking (the client's own check)", () => {
  it("rejects fields outside the form's closed sets", () => {
    const r = parseBooking({
      found: true,
      kind: "spaceship",
      provider: "  Iberia  ",
      reference: 42,
      start: "2027-13-01",
      end: "2027-03-15",
      amount: "1,240.50",
      currency: "EUR",
    });
    expect(r).toEqual({
      found: true,
      kind: null,
      provider: "Iberia",
      reference: null,
      start: null,
      end: "2027-03-15",
      amount: null,
      currency: null,
      printedTotal: null,
    });
  });

  it("treats anything but found: true as nothing found", () => {
    expect(parseBooking(null).found).toBe(false);
    expect(parseBooking({ found: "yes" }).found).toBe(false);
  });
});

describe("fillFromBooking", () => {
  beforeEach(() => localStorage.clear());

  const booked = { ...NO_BOOKING, found: true, kind: "stay" as const };

  it("fills a USD price as it is", () => {
    const fill = fillFromBooking({ ...booked, amount: "312", currency: "USD" }, "t1");
    expect(fill.amountUsd).toBe("312.00");
    expect(fill.priceNote).toBeUndefined();
  });

  it("converts another currency at the trip's own rate, and says so", () => {
    setRate("t1", "EUR", 0.8);
    const fill = fillFromBooking({ ...booked, amount: "400", currency: "EUR" }, "t1");
    expect(fill.amountUsd).toBe("500.00");
    expect(fill.priceNote).toMatch(/Converted from €400\.00 at 0\.8 EUR per USD \(this trip's rate\)/);
  });

  it("falls back to the suggested rate, and says that instead", () => {
    const fill = fillFromBooking({ ...booked, amount: "6000", currency: "DOP" }, "t1");
    expect(fill.amountUsd).toMatch(/^\d+\.\d{2}$/);
    expect(fill.priceNote).toMatch(/a suggested rate/);
  });

  it("leaves out fields the email didn't have, so typed ones survive", () => {
    const fill = fillFromBooking({ ...booked, reference: "HCL-48213" }, "t1");
    expect(fill).toEqual({ kind: "stay", reference: "HCL-48213", hasPrice: false });
  });

  it("never gives a flight an end date", () => {
    const fill = fillFromBooking(
      { ...booked, kind: "flight", start: "2027-03-12", end: "2027-03-15" },
      "t1"
    );
    expect(fill.end).toBeUndefined();
  });
});

describe("fillFromBooking with no rate at all", () => {
  afterEach(() => vi.doUnmock("@/lib/fx"));

  it("names the price instead of guessing a conversion", async () => {
    vi.resetModules();
    vi.doMock("@/lib/fx", () => ({ rateFor: () => undefined }));
    const { fillFromBooking: fill } = await import("@/lib/booking-import");
    const r = fill({ ...NO_BOOKING, found: true, kind: "stay", amount: "6000", currency: "DOP" }, "t1");
    expect(r.amountUsd).toBeUndefined();
    expect(r.priceNote).toBe("The email says RD$6,000.00 — enter what that came to in USD.");
  });
});
