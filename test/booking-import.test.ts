// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { checkBooking, isoDay, NO_BOOKING, type ModelBooking } from "@/lib/booking-check";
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

  it("files an unknown kind under other rather than dropping the booking", () => {
    expect(checkBooking({ ...good, kind: "cruise" }, EMAIL).kind).toBe("other");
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
    expect(fill).toEqual({ kind: "stay", reference: "HCL-48213" });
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
