// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getSlimRegion } from "@/data/regions-slim";
import { createTrip } from "@/lib/saved-trips";
import { listEntries, saveEntry } from "@/lib/journal";
import { listExpenses, saveExpense } from "@/lib/expenses";
import { MONTH_NAMES } from "@/lib/season";
import { SEASON_HEX } from "@/lib/map";
import type { ReceiptExtraction } from "@/lib/receipt";
import TripsPage from "@/app/trips/page";
import { CalendarView } from "@/components/CalendarView";
import { StopDetail } from "@/components/StopDetail";
import { TripCard } from "@/components/TripCard";
import { TripJournalView } from "@/components/TripJournalView";
import { TripView } from "@/components/TripView";

// Bug: the trip calendar read the month once, when it opened, and a trip's
// stop read it only when something else re-rendered it. A tab left open into
// a new month kept showing the old one as "now", while the other pages moved
// on at midnight.
//
// Review finding on the first fix: a trip with no start month is planned from
// the current month, and its bars, stops and dates stayed on the old one while
// the calendar's "today" guide and the stop's season strip moved on. Each page
// now reads today once and works everything out from it.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => "/trips/x",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/contexts/auth-context", () => ({
  useAuth: () => ({ user: null }),
  useOptionalAuth: () => ({ user: null }),
}));
vi.mock("@/components/RouteMap", () => ({ RouteMap: () => null }));
vi.mock("@/components/WorldMap", () => ({ WorldMap: () => null }));
// The journal's receipt scanning, with its IndexedDB queue, is covered
// elsewhere: here a scan just hands over a result.
vi.mock("@/components/ReceiptScanButton", () => ({
  ReceiptScanButton: ({ onExtracted }: { onExtracted: (result: ReceiptExtraction) => void }) => (
    <button
      type="button"
      onClick={() =>
        onExtracted({
          found: true,
          merchant: "Mercado San Pedro",
          amount: "12.50",
          currency: null,
          category: "food",
          day: null,
        })
      }
    >
      Scan a receipt
    </button>
  ),
}));
vi.mock("@/lib/use-receipt-queue", () => ({
  useReceiptQueue: () => ({
    waiting: [],
    failed: [],
    ready: [],
    discard: vi.fn(),
    retry: vi.fn(),
    refresh: vi.fn(),
  }),
}));

const MONTHS: readonly string[] = MONTH_NAMES;
const cusco = getSlimRegion("peru-cusco")!;
const kyoto = getSlimRegion("japan-kyoto")!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date(2026, 9, 31, 23, 59, 30)); // 30 seconds before November
  // The page's panels load their data: keep them loading, so nothing updates
  // after a test ends.
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** Lets a minute pass, midnight included, with nothing else happening. */
async function passMidnight() {
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
}

/** The month a stop's season strip picks out, e.g. "Oct: Shoulder season". */
const ringedMonth = () =>
  screen
    .getByRole("heading", { name: "When to go" })
    .parentElement!.querySelector(".ring-2")
    ?.getAttribute("title");

/** The booking card's dates, e.g. "October 31, 2026 → November 1, 2026". */
const bookingDates = () =>
  screen.getByText(/^Dates set for/).nextElementSibling?.textContent?.split(" · ")[0];

describe("the trip calendar left open into a new month", () => {
  // The month header picks out the current month.
  const currentMonth = () =>
    [...document.querySelectorAll(".text-teal-700")]
      .map((el) => el.textContent ?? "")
      .filter((label) => MONTHS.includes(label));

  it("moves its current month on at midnight", async () => {
    createTrip("Andes", { start: 10, stops: [["peru-cusco", 2]] });
    render(<CalendarView />);
    expect(currentMonth()).toEqual(["Oct"]);

    await passMidnight();
    expect(currentMonth()).toEqual(["Nov"]);
  });

  // Review finding: timers don't run while the computer sleeps, so with the
  // lid closed through midnight the page stayed on yesterday for hours.
  it("moves on within a minute of waking, after sleeping through midnight", async () => {
    vi.setSystemTime(new Date(2026, 9, 31, 22, 0));
    createTrip("Andes", { start: 10, stops: [["peru-cusco", 2]] });
    render(<CalendarView />);
    expect(currentMonth()).toEqual(["Oct"]);

    // Asleep until 07:00: the clock moves on, no timer runs.
    vi.setSystemTime(new Date(2026, 10, 1, 7, 0));
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(currentMonth()).toEqual(["Nov"]);
  });

  it("moves the bars of a trip with no start month on with it", async () => {
    // Planned from the current month: October, when Cusco is in shoulder
    // season, then November, when it's wet.
    createTrip("Someday", { stops: [["peru-cusco", 1]] });
    render(<CalendarView />);
    const start = () => screen.getByRole("button", { name: "Someday" }).title.split(" · ")[0];
    const bars = () =>
      [...document.querySelectorAll(`[title*="— ${cusco.name}"]`)].map((el) => el.getAttribute("title"));
    expect(currentMonth()).toEqual(["Oct"]);
    expect(start()).toBe("Someday: Oct start");
    expect(bars()).toEqual([`Oct 1 – Oct 31 — ${cusco.name} (shoulder)`]);

    await passMidnight();
    expect(currentMonth()).toEqual(["Nov"]);
    expect(start()).toBe("Someday: Nov start");
    expect(bars()).toEqual([`Nov 1 – Nov 30 — ${cusco.name} (wet)`]);
  });
});

describe("a trip page left open into a new month", () => {
  const section = (id: string) => document.getElementById(id)!.textContent!.replace(/\s+/g, " ");

  it("moves every section of a trip with no start month on together at midnight", async () => {
    const trip = createTrip("Someday", { stops: [["peru-cusco", 1]] })!;
    render(<TripView tripId={trip.id} />);
    await act(async () => {});
    expect(section("route")).toContain(`${cusco.name} — Oct 1, 2026`);
    expect(section("stops")).toContain("Shoulder — good");
    expect(ringedMonth()).toBe("Oct: Shoulder season");
    expect(bookingDates()).toBe("October 31, 2026 → November 1, 2026");
    expect(section("map")).toContain("starting Oct");

    await passMidnight();
    expect(section("route")).toContain(`${cusco.name} — Nov 1, 2026`);
    expect(section("stops")).toContain("Wet — risky");
    expect(ringedMonth()).toBe("Nov: Wet season");
    expect(bookingDates()).toBe("November 1, 2026 → December 1, 2026");
    expect(section("map")).toContain("starting Nov");
  });

  it("moves on to the next stop of a trip with dates at midnight", async () => {
    const trip = createTrip("Booked", {
      stops: [["peru-cusco", 1], ["japan-kyoto", 1]],
      mode: "booked",
      bookedDates: [
        { start: "2026-10-01", end: "2026-11-01" },
        { start: "2026-11-01", end: "2026-12-01" },
      ],
    })!;
    render(<TripView tripId={trip.id} />);
    await act(async () => {});
    expect(section("route")).toContain(`You're in ${cusco.name} — day 31 of 31`);
    expect(section("nearby")).toContain(`Near ${cusco.name}`);

    await passMidnight();
    expect(section("route")).toContain(`You're in ${kyoto.name} — day 1 of 30`);
    expect(section("nearby")).toContain(`Near ${kyoto.name}`);
  });
});

describe("locking in a trip's dates", () => {
  // Review findings: the lock-in prompt took the page's today while locking in
  // read the clock, so the two could disagree. Once both took the page's
  // today, a computer asleep through midnight left the page on yesterday, and
  // the trip was locked in from a day already gone. The page now re-reads the
  // date when the visitor clicks, before acting on it.
  it("starts from today's real date after a night asleep, as its prompt then says", async () => {
    vi.setSystemTime(new Date(2026, 9, 31, 22, 0));
    const trip = createTrip("Someday", { stops: [["peru-cusco", 1]] })!;
    render(<TripView tripId={trip.id} />);
    await act(async () => {});
    const lockIn = () => screen.getAllByRole("button", { name: "Lock in dates" });
    // The toggle asks first; the second "Lock in dates" commits.
    fireEvent.pointerDown(lockIn()[0]);
    fireEvent.click(lockIn()[0]);
    expect(screen.getByText(/its dates start today, Oct 31\./)).toBeTruthy();

    // The lid closes overnight: the clock moves on, no timer runs, and the
    // page still says October 31.
    vi.setSystemTime(new Date(2026, 10, 1, 7, 0));
    expect(screen.getByText(/its dates start today, Oct 31\./)).toBeTruthy();

    // The pointer going down on "Lock in dates" re-reads the date first.
    fireEvent.pointerDown(lockIn().at(-1)!);
    expect(screen.getByText(/its dates start today, Nov 1\./)).toBeTruthy();
    fireEvent.click(lockIn().at(-1)!);
    await act(async () => {});
    expect(screen.getByText("From Nov 1, 2026")).toBeTruthy();
    expect(screen.getByText(/You're in .* day\s*1\s*of/)).toBeTruthy();
  });
});

describe("a stop's details", () => {
  it("take today from the page, not the clock", () => {
    // The clock says October; the page says July.
    render(<StopDetail region={kyoto} today={new Date(2027, 6, 15)} />);
    expect(ringedMonth()).toMatch(/^Jul:/);
    expect(screen.getByText("Dates set for July:")).toBeTruthy();
  });
});

// The /trips cards, a trip's journal and the shared-trip page read the clock
// whenever they happened to render, so left open past midnight they could
// disagree with the calendar. Each now takes today from its page.
describe("the trips list left open into a new month", () => {
  const rgb = (hex: string) => {
    const n = parseInt(hex.slice(1), 16);
    return `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
  };
  /** The colour of each stop on a trip card's season strip. */
  const stripColours = (name: string) =>
    [
      ...screen
        .getByRole("link", { name: new RegExp(name) })
        .querySelectorAll<HTMLElement>('span[style*="flex-grow"]'),
    ].map((stop) => stop.style.backgroundColor);

  it("colours a trip with no start month by the new month at midnight", async () => {
    createTrip("Someday", { stops: [["peru-cusco", 1]] });
    render(<TripsPage />);
    expect(stripColours("Someday")).toEqual([rgb(SEASON_HEX.shoulder)]);

    await passMidnight();
    expect(stripColours("Someday")).toEqual([rgb(SEASON_HEX.wet)]);
  });

  // Bug: a card's "Last edited" read the clock only when the card was drawn,
  // so a page left open kept saying "just now". Edited half a minute past
  // twelve: review finding, the first fix counted from the start of the
  // minute, so the label could run up to two minutes behind.
  it("keeps each card's \"Last edited\" current", async () => {
    vi.setSystemTime(new Date(2026, 9, 31, 12, 0, 30));
    createTrip("Someday", { stops: [["peru-cusco", 1]] });
    render(<TripsPage />);
    const edited = () => screen.getByText(/^Last edited/).textContent;
    expect(edited()).toBe("Last edited just now");

    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(edited()).toBe("Last edited 1m ago");
    await act(async () => {
      vi.advanceTimersByTime(59 * 60_000);
    });
    expect(edited()).toBe("Last edited 1h ago");
  });

  it("colours each card by its page's today, not the clock", () => {
    const trip = createTrip("Someday", { stops: [["peru-cusco", 1]] })!;
    render(<TripCard trip={trip} active={false} today={new Date(2027, 6, 15)} />);
    expect(stripColours("Someday")).toEqual([rgb(SEASON_HEX.dry)]);
  });
});

describe("a trip's journal left open into a new day", () => {
  // While a trip is under way, a new journal entry or expense is for today.
  // That day was worked out once, so a journal left open overnight offered
  // yesterday, and each form kept whatever day it had first.
  const dayFields = () => ({
    journal: (document.getElementById("entry-day") as HTMLInputElement).value,
    expense: (document.getElementById("expense-day") as HTMLInputElement).value,
  });

  /** Under way: October 20 to November 10. */
  const underWay = () =>
    createTrip("Booked", {
      stops: [["peru-cusco", 1]],
      mode: "booked",
      bookedDates: [{ start: "2026-10-20", end: "2026-11-10" }],
    })!;

  async function openJournal(trip = underWay()) {
    render(<TripJournalView tripId={trip.id} />);
    await act(async () => {});
    return trip;
  }

  it("offers the new day for a new entry and expense after midnight", async () => {
    await openJournal();
    expect(dayFields()).toEqual({ journal: "2026-10-31", expense: "2026-10-31" });

    await passMidnight();
    expect(dayFields()).toEqual({ journal: "2026-11-01", expense: "2026-11-01" });
  });

  // A trip with no start month is drawn from this month, so its dates have to
  // move on too: drawn from October, it would have ended at midnight.
  it("does the same for a trip with no start month", async () => {
    await openJournal(createTrip("Someday", { stops: [["peru-cusco", 1]] })!);
    expect(dayFields()).toEqual({ journal: "2026-10-31", expense: "2026-10-31" });

    await passMidnight();
    expect(dayFields()).toEqual({ journal: "2026-11-01", expense: "2026-11-01" });
  });

  it("keeps a day picked by hand, and an expense partly entered", async () => {
    await openJournal();
    fireEvent.change(document.getElementById("entry-day")!, { target: { value: "2026-10-25" } });
    fireEvent.change(document.getElementById("expense-amount")!, { target: { value: "12" } });

    await passMidnight();
    expect(dayFields()).toEqual({ journal: "2026-10-25", expense: "2026-10-31" });
  });

  // Review finding: only the amount counted, so an expense started with its
  // note moved to the next day.
  it("keeps the day of an expense with only its note filled in", async () => {
    await openJournal();
    fireEvent.change(document.getElementById("expense-note")!, {
      target: { value: "Dinner at the market" },
    });

    await passMidnight();
    expect(dayFields()).toEqual({ journal: "2026-11-01", expense: "2026-10-31" });
  });

  // Second review: an expense set up with a currency and rate but no amount
  // yet counted as idle, so at midnight its day moved on. And the currency
  // went back to the itinerary's whenever the journal worked its stops out
  // afresh, taking the rate with it, even with the day held.
  it("keeps the day, currency and rate of an expense being set up", async () => {
    await openJournal();
    const currency = screen.getByRole("combobox", { name: "Currency" }) as HTMLSelectElement;
    expect(currency.value).toBe("PEN");
    fireEvent.change(currency, { target: { value: "EUR" } });
    const rate = () => document.getElementById("expense-rate") as HTMLInputElement;
    fireEvent.change(rate(), { target: { value: "0.92" } });

    await passMidnight();
    expect(dayFields().expense).toBe("2026-10-31");
    expect(currency.value).toBe("EUR");
    expect(rate().value).toBe("0.92");
  });

  it("keeps the day of a receipt scanned but not yet added", async () => {
    await openJournal();
    fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));
    expect((document.getElementById("expense-amount") as HTMLInputElement).value).toBe("12.50");

    await passMidnight();
    expect(dayFields()).toEqual({ journal: "2026-11-01", expense: "2026-10-31" });
  });

  // Second review: on a day between two stays, a travel day say, the forms
  // offered the trip's first day, weeks back.
  it("offers today on a day between two stays", async () => {
    await openJournal(
      createTrip("Two stays", {
        stops: [["peru-cusco", 1], ["japan-kyoto", 1]],
        mode: "booked",
        bookedDates: [
          { start: "2026-10-10", end: "2026-10-30" },
          { start: "2026-11-03", end: "2026-11-20" },
        ],
      })!
    );
    expect(dayFields()).toEqual({ journal: "2026-10-31", expense: "2026-10-31" });

    await passMidnight();
    expect(dayFields()).toEqual({ journal: "2026-11-01", expense: "2026-11-01" });
  });

  // Review finding: the form went on to the new default while it was held, so
  // once the entry was added it never caught up, and offered yesterday again.
  it("keeps the day of an entry started before midnight, and offers the new day next", async () => {
    const trip = await openJournal();
    fireEvent.change(screen.getByRole("textbox", { name: "Journal entry" }), {
      target: { value: "Rain all morning" },
    });
    fireEvent.change(document.getElementById("expense-amount")!, { target: { value: "12" } });

    await passMidnight();
    expect(dayFields()).toEqual({ journal: "2026-10-31", expense: "2026-10-31" });
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(listEntries(trip.id).map((entry) => entry.day)).toEqual(["2026-10-31"]);
    expect(listExpenses(trip.id).map((expense) => expense.day)).toEqual(["2026-10-31"]);
    expect(dayFields()).toEqual({ journal: "2026-11-01", expense: "2026-11-01" });
  });

  // Review finding: after editing an older row, each form stayed on that row's
  // day, so it never followed the default again.
  it.each([
    ["journal's saved, expense's cancelled", "Save changes", "Cancel"],
    ["journal's cancelled, expense's saved", "Cancel", "Save changes"],
  ])(
    "goes back to its day after an edit, and catches up if midnight passed meanwhile (%s)",
    async (_, finishJournal, finishExpense) => {
      const trip = underWay();
      saveEntry(trip.id, { day: "2026-10-25", text: "Market day" });
      saveExpense(trip.id, { day: "2026-10-25", amountCents: 1200, category: "food" });
      await openJournal(trip);
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      fireEvent.click(screen.getByRole("button", { name: /^Edit .*expense/ }));
      expect(dayFields()).toEqual({ journal: "2026-10-25", expense: "2026-10-25" });

      await passMidnight();
      // The journal's buttons come first.
      fireEvent.click(screen.getAllByRole("button", { name: finishJournal })[0]);
      fireEvent.click(screen.getByRole("button", { name: finishExpense }));
      expect(dayFields()).toEqual({ journal: "2026-11-01", expense: "2026-11-01" });
    }
  );

  // What was half written when Edit was clicked comes back when the edit ends,
  // on the day it was started, even with midnight passed meanwhile.
  it("puts back an entry and expense half written before an edit, on their day", async () => {
    const trip = underWay();
    saveEntry(trip.id, { day: "2026-10-25", text: "Market day" });
    saveExpense(trip.id, { day: "2026-10-25", amountCents: 1200, category: "food" });
    await openJournal(trip);
    const entry = () => screen.getByRole("textbox", { name: "Journal entry" }) as HTMLTextAreaElement;
    const amount = () => document.getElementById("expense-amount") as HTMLInputElement;
    fireEvent.change(entry(), { target: { value: "Rain all morning" } });
    fireEvent.change(amount(), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: /^Edit .*expense/ }));

    await passMidnight();
    // The journal's Cancel comes first.
    fireEvent.click(screen.getAllByRole("button", { name: "Cancel" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(dayFields()).toEqual({ journal: "2026-10-31", expense: "2026-10-31" });
    expect([entry().value, amount().value]).toEqual(["Rain all morning", "30"]);
  });

  // Review finding: once a trip has ended, its default falls back to its first
  // day, so at the midnight it ended the forms jumped weeks back.
  it("keeps the last day of a trip that ends at midnight", async () => {
    await openJournal(
      createTrip("Booked", {
        stops: [["peru-cusco", 1]],
        mode: "booked",
        bookedDates: [{ start: "2026-10-20", end: "2026-11-01" }],
      })!
    );
    expect(dayFields()).toEqual({ journal: "2026-10-31", expense: "2026-10-31" });

    await passMidnight();
    expect(dayFields()).toEqual({ journal: "2026-10-31", expense: "2026-10-31" });
  });

  // Review finding: a trip planned by month is next year's once its start
  // month has passed, as on the calendar and trip page, so at the first
  // midnight of a new month the forms jumped to next October.
  it("keeps its day when a trip planned from October reaches November", async () => {
    await openJournal(createTrip("Andes", { start: 10, stops: [["peru-cusco", 2]] })!);
    expect(dayFields()).toEqual({ journal: "2026-10-31", expense: "2026-10-31" });

    await passMidnight();
    expect(dayFields()).toEqual({ journal: "2026-10-31", expense: "2026-10-31" });
  });
});
