// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { ExpenseSection } from "@/components/ExpenseSection";
import { JournalSection } from "@/components/JournalSection";
import { listEntries, saveEntry } from "@/lib/journal";
import { listExpenses, saveExpense } from "@/lib/expenses";
import { rateFor, setRate } from "@/lib/fx";
import type { CurrencyCode } from "@/lib/money";
import type { ReceiptExtraction } from "@/lib/receipt";
import { addTraveler, listTravelers } from "@/lib/travelers";

// Bug: Edit loads an entry or expense into the same form a new one is written
// in, and threw away whatever was half written there. Now that is put aside
// while the edit lasts, and put back when it ends, however it ends.
//
// Bug: Edit on another entry or expense, while one was being edited, threw
// away the changes made to it. Now it asks first, if there are any.
//
// Bug: "use this?" has room for one receipt, and a second one waiting for it
// took its place, or was dropped when an edit ended. Now one with nowhere to
// wait is kept in the list of receipts read, to review from there.

// The receipt scanner and its IndexedDB queue are covered elsewhere: here a
// scan just hands over a result, which a test can change, and a test can
// queue one.
const scan: ReceiptExtraction = {
  found: true,
  merchant: "Night market",
  amount: "450",
  currency: "THB",
  category: "food",
  day: null,
};
const scanner = { result: scan };
vi.mock("@/components/ReceiptScanButton", () => ({
  ReceiptScanButton: ({ onExtracted }: { onExtracted: (result: ReceiptExtraction) => void }) => (
    <button type="button" onClick={() => onExtracted(scanner.result)}>
      Scan a receipt
    </button>
  ),
}));
const queued: {
  ready: { id: string; result: ReceiptExtraction }[];
  discard: ReturnType<typeof vi.fn>;
  hold: ReturnType<typeof vi.fn>;
} = { ready: [], discard: vi.fn(), hold: vi.fn() };
vi.mock("@/lib/use-receipt-queue", () => ({
  useReceiptQueue: () => ({
    waiting: [],
    failed: [],
    ready: queued.ready,
    discard: queued.discard,
    hold: queued.hold,
    retry: vi.fn(),
    refresh: vi.fn(),
  }),
}));
/** What's been kept in the list, by merchant. */
const held = () => queued.hold.mock.calls.map(([result]) => (result as ReceiptExtraction).merchant);

beforeEach(() => {
  localStorage.clear();
  scanner.result = scan;
  queued.ready = [];
  queued.discard = vi.fn();
  queued.hold = vi.fn(async () => true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const type = (element: Element, value: string) => fireEvent.change(element, { target: { value } });

function Journal() {
  const [entries, setEntries] = useState(() => listEntries("t1"));
  return (
    <JournalSection
      tripId="t1"
      entries={entries}
      expenses={[]}
      defaultDay="2027-03-12"
      placeFor={() => null}
      onChanged={() => setEntries(listEntries("t1"))}
    />
  );
}

function Expenses({ currencyForDay }: { currencyForDay?: (day: string) => CurrencyCode }) {
  const [expenses, setExpenses] = useState(() => listExpenses("t1"));
  return (
    <ExpenseSection
      tripId="t1"
      expenses={expenses}
      defaultDay="2027-03-12"
      onChanged={() => setExpenses(listExpenses("t1"))}
      currencyForDay={currencyForDay}
    />
  );
}

describe("editing a journal entry", () => {
  const entry = () => screen.getByRole("textbox", { name: "Journal entry" }) as HTMLTextAreaElement;
  const form = () => ({ day: field("entry-day").value, text: entry().value });

  it.each(["Save changes", "Cancel"])(
    "puts back an entry half written when the edit ends (%s)",
    (finish) => {
      saveEntry("t1", { day: "2027-03-10", text: "Market day" });
      render(<Journal />);
      type(field("entry-day"), "2027-03-11");
      type(entry(), "Rain all morning");

      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      expect(form()).toEqual({ day: "2027-03-10", text: "Market day" });
      type(entry(), "Market day, then a parade");
      fireEvent.click(screen.getByRole("button", { name: finish }));

      expect(form()).toEqual({ day: "2027-03-11", text: "Rain all morning" });
      expect(listEntries("t1").map((saved) => saved.text)).toEqual([
        finish === "Save changes" ? "Market day, then a parade" : "Market day",
      ]);
    }
  );

  it("puts it back when the entry being edited is deleted", () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    saveEntry("t1", { day: "2027-03-10", text: "Market day" });
    render(<Journal />);
    type(entry(), "Rain all morning");

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(form()).toEqual({ day: "2027-03-12", text: "Rain all morning" });
    expect(listEntries("t1")).toEqual([]);
  });

  describe("then another", () => {
    const two = () => {
      saveEntry("t1", { day: "2027-03-10", text: "Market day" });
      saveEntry("t1", { day: "2027-03-11", text: "Beach" });
      render(<Journal />);
    };
    /** Edit on the entry that says `text`, as saved. */
    const edit = (text: string) =>
      fireEvent.click(
        within(screen.getByText(text, { selector: "p" }).closest("li")!).getByRole("button", {
          name: "Edit",
        })
      );

    it("asks before dropping the changes made to the first, and keeps them if told no", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      two();
      type(entry(), "Rain all morning");
      edit("Market day");
      type(entry(), "Market day, then a parade");

      edit("Beach");
      expect(confirm).toHaveBeenCalledWith(
        "Discard your unsaved changes to the entry you're editing?"
      );
      expect(form()).toEqual({ day: "2027-03-10", text: "Market day, then a parade" });

      confirm.mockReturnValue(true);
      edit("Beach");
      expect(form()).toEqual({ day: "2027-03-11", text: "Beach" });
      // Behind both edits, still the entry being written before them.
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(form()).toEqual({ day: "2027-03-12", text: "Rain all morning" });
      expect(listEntries("t1").map((saved) => saved.text).sort()).toEqual(["Beach", "Market day"]);
    });

    it("counts a changed day as a change", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      two();
      edit("Market day");
      type(field("entry-day"), "2027-03-09");
      edit("Beach");
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(form()).toEqual({ day: "2027-03-09", text: "Market day" });
    });

    it("switches without asking when nothing was changed, or a change was undone", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      two();
      edit("Market day");
      edit("Beach");
      expect(form()).toEqual({ day: "2027-03-11", text: "Beach" });
      type(entry(), "Beach, then rain");
      type(entry(), "Beach");
      edit("Market day");
      expect(form()).toEqual({ day: "2027-03-10", text: "Market day" });
      expect(confirm).not.toHaveBeenCalled();
    });

    it("keeps the changes when Edit is clicked again on the same entry", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
      two();
      edit("Market day");
      type(entry(), "Market day, then a parade");
      edit("Market day");
      expect(form()).toEqual({ day: "2027-03-10", text: "Market day, then a parade" });
      expect(confirm).not.toHaveBeenCalled();
    });
  });
});

describe("editing an expense", () => {
  const currency = () => screen.getByRole("combobox", { name: "Currency" }) as HTMLSelectElement;
  /** What the new-expense form holds. There's no rate field for dollars. */
  const form = () => ({
    day: field("expense-day").value,
    amount: field("expense-amount").value,
    currency: currency().value,
    rate: field("expense-rate")?.value ?? null,
    category: field("expense-category").value,
    note: field("expense-note").value,
  });
  /** A $5 coffee, two days ago. */
  const coffee = () =>
    saveExpense("t1", { day: "2027-03-10", amountCents: 500, category: "food", note: "Coffee" });
  const editCoffee = () => fireEvent.click(screen.getByRole("button", { name: /^Edit \$5\.00/ }));
  /** Lunch two days ago, at a rate the trip has corrected since, or `rate`. */
  const lunch = (rate = 0.95) =>
    saveExpense("t1", {
      day: "2027-03-10",
      amountCents: Math.round(1000 / rate),
      category: "food",
      note: "Lunch",
      foreign: { amountMinor: 1000, currency: "EUR", unitsPerUsd: rate },
    });
  const editLunch = () => fireEvent.click(screen.getByRole("button", { name: /^Edit .*expense/ }));

  it.each(["Save changes", "Cancel"])(
    "puts back an expense half entered when the edit ends (%s)",
    (finish) => {
      setRate("t1", "EUR", 0.92);
      coffee();
      render(<Expenses currencyForDay={() => "PEN"} />);
      type(field("expense-day"), "2027-03-11");
      type(field("expense-amount"), "40");
      type(currency(), "EUR");
      type(field("expense-rate"), "0.9");
      type(field("expense-category"), "transport");
      type(field("expense-note"), "Taxi");
      const taxi = form();
      expect(taxi).toEqual({
        day: "2027-03-11",
        amount: "40",
        currency: "EUR",
        rate: "0.9",
        category: "transport",
        note: "Taxi",
      });

      editCoffee();
      expect(form()).toMatchObject({ amount: "5.00", currency: "USD", note: "Coffee" });
      type(field("expense-note"), "Coffee and cake");
      fireEvent.click(screen.getByRole("button", { name: finish }));

      expect(form()).toEqual(taxi);
      expect(listExpenses("t1").map((saved) => saved.note)).toEqual([
        finish === "Save changes" ? "Coffee and cake" : "Coffee",
      ]);
    }
  );

  // With no amount yet, the edit ending set the form back to the day's
  // currency, and so to its rate.
  it.each([
    ["a currency", null, "0.92"],
    ["a currency and rate", "0.9", "0.9"],
  ])("puts back %s picked for an expense being set up", (_, typed, rate) => {
    setRate("t1", "EUR", 0.92);
    coffee();
    render(<Expenses currencyForDay={() => "PEN"} />);
    expect(currency().value).toBe("PEN");
    type(currency(), "EUR");
    if (typed) type(field("expense-rate"), typed);

    editCoffee();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(form()).toMatchObject({ amount: "", currency: "EUR", rate });
  });

  it("puts it back when the row being edited is deleted", () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    coffee();
    render(<Expenses />);
    type(field("expense-amount"), "40");
    type(field("expense-note"), "Taxi");

    editCoffee();
    fireEvent.click(screen.getByRole("button", { name: /^Delete \$5\.00/ }));
    expect(form()).toMatchObject({ amount: "40", note: "Taxi" });
    expect(listExpenses("t1")).toEqual([]);
  });

  // Review finding: one nobody was down to share yet came back shared by
  // everyone.
  it.each([
    ["with someone left out", ["Cy"]],
    ["with nobody yet", ["Ana", "Ben", "Cy"]],
  ])("puts back who shares the next expense, %s", (_, leftOut) => {
    const everyone = ["Ana", "Ben", "Cy"];
    for (const name of everyone) addTraveler("t1", name);
    const [ana] = listTravelers("t1");
    coffee();
    render(<Expenses />);
    // Ana paid for the last one, so she's down to pay for the next.
    type(screen.getByLabelText("Paid by"), ana.id);
    type(field("expense-amount"), "4");
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    for (const name of leftOut) {
      fireEvent.click(screen.getByRole("button", { name, pressed: true }));
    }

    editCoffee();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect((screen.getByLabelText("Paid by") as HTMLSelectElement).value).toBe(ana.id);
    expect(
      everyone.map((name) => screen.getByRole("button", { name }).getAttribute("aria-pressed"))
    ).toEqual(everyone.map((name) => String(!leftOut.includes(name))));
  });

  // Review finding: a scan waiting on "use this?" stayed on screen during an
  // edit, and using it wrote it into the row being edited.
  it("puts a scan waiting for the new expense aside during an edit", () => {
    coffee();
    render(<Expenses />);
    type(field("expense-amount"), "30");
    fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));
    const waiting = () => screen.queryByText(/use this\?/);
    expect(waiting()).not.toBeNull();

    editCoffee();
    expect(waiting()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Use it" }));
    expect(form()).toMatchObject({ amount: "450", currency: "THB", note: "Night market" });
    expect(listExpenses("t1").map((saved) => saved.note)).toEqual(["Coffee"]);
  });

  // Review finding, on that fix: a receipt scanned during the edit was
  // dropped when the edit ended, for the one put aside. Then the one put
  // aside was dropped instead. Now the one on screen stays, and the one put
  // aside is kept in the list.
  it("keeps both receipts when one scanned during an edit is still waiting as it ends", () => {
    coffee();
    render(<Expenses />);
    type(field("expense-amount"), "30");
    fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));

    editCoffee();
    scanner.result = { ...scan, merchant: "Cafe", amount: "4" };
    fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));
    const waiting = () => screen.getByText(/use this\?/).textContent;
    expect(waiting()).toMatch(/Cafe/);
    expect(held()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(waiting()).toMatch(/Cafe/);
    expect(held()).toEqual(["Night market"]);
    expect(form().amount).toBe("30");
  });

  // A queued receipt reviewed mid-edit, with a scan put aside, was refused
  // ("Finish this edit first"), as the edit ending would have dropped one of
  // the two. Neither is dropped now, so it's reviewed like any other.
  it("reviews a queued receipt during an edit, with a scan put aside, and keeps both", () => {
    queued.ready = [{ id: "q1", result: { ...scan, merchant: "Cafe", amount: "4" } }];
    coffee();
    render(<Expenses />);
    type(field("expense-amount"), "30");
    fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));

    editCoffee();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(queued.discard).toHaveBeenCalledWith("q1");
    // Into a row with an amount, it waits on "use this?".
    expect(screen.getByText(/use this\?/).textContent).toMatch(/Cafe/);
    expect(form().amount).toBe("5.00");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText(/use this\?/).textContent).toMatch(/Cafe/);
    expect(held()).toEqual(["Night market"]);
    expect(form().amount).toBe("30");
  });

  it("keeps a receipt read while another waits in the list, rather than in its place", () => {
    render(<Expenses />);
    type(field("expense-amount"), "30");
    fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));
    scanner.result = { ...scan, merchant: "Cafe", amount: "4" };
    fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));

    expect(held()).toEqual(["Cafe"]);
    expect(screen.getByText(/use this\?/).textContent).toMatch(/Night market/);
    fireEvent.click(screen.getByRole("button", { name: "Use it" }));
    expect(form()).toMatchObject({ amount: "450", currency: "THB", note: "Night market" });
  });

  it("doesn't put a receipt in the form over one waiting, with the amount cleared", () => {
    render(<Expenses />);
    type(field("expense-amount"), "30");
    fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));
    type(field("expense-amount"), "");
    scanner.result = { ...scan, merchant: "Cafe", amount: "4" };
    fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));

    expect(held()).toEqual(["Cafe"]);
    expect(form()).toMatchObject({ amount: "", note: "" });
    expect(screen.getByText(/use this\?/).textContent).toMatch(/Night market/);
  });

  it("says what a receipt read when it can't be kept", async () => {
    queued.hold = vi.fn(async () => false);
    render(<Expenses />);
    type(field("expense-amount"), "30");
    fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));
    scanner.result = { ...scan, merchant: "Cafe", amount: "4" };
    fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't keep the receipt read as 4 THB at Cafe to review later: enter it by hand."
    );
    expect(screen.getByText(/use this\?/).textContent).toMatch(/Night market/);
  });

  // Review finding: one read with nothing legible came out as "read as  to
  // review later".
  it("says a receipt couldn't be kept, even one read with nothing to say", async () => {
    queued.hold = vi.fn(async () => false);
    render(<Expenses />);
    type(field("expense-amount"), "30");
    fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));
    scanner.result = { ...scan, merchant: null, amount: null, currency: null };
    fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't keep a receipt to review later: scan it again, or enter it by hand."
    );
  });

  it("takes a duplicate warning for the new expense away during an edit, and gives it again", () => {
    coffee();
    saveExpense("t1", { day: "2027-03-09", amountCents: 200, category: "transport", note: "Bus" });
    render(<Expenses />);
    // The coffee again.
    type(field("expense-day"), "2027-03-10");
    type(field("expense-amount"), "5");
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const warning = () => screen.queryByText(/Scanned it twice\?/);
    expect(warning()).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^Edit \$2\.00/ }));
    expect(warning()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(form()).toMatchObject({ day: "2027-03-10", amount: "5" });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(warning()).not.toBeNull();
  });

  // It stayed on the edited row's, as if the next expense were like that one.
  it("goes back to the category it had before an edit", () => {
    saveExpense("t1", { day: "2027-03-10", amountCents: 500, category: "transport", note: "Bus" });
    render(<Expenses />);
    expect(form().category).toBe("food");

    editCoffee();
    expect(form().category).toBe("transport");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(form().category).toBe("food");
  });

  // Bug: after editing a row in the day's own currency, the form kept the
  // rate that row was stored at. Where the trip's rate had been corrected
  // since, the next expense was saved at the old one, and made it the trip's
  // rate again.
  it.each(["Save changes", "Cancel"])(
    "offers the trip's rate again after editing a row stored at an older one (%s)",
    (finish) => {
      setRate("t1", "EUR", 0.92);
      lunch();
      render(<Expenses currencyForDay={() => "EUR"} />);
      expect(form().rate).toBe("0.92");

      editLunch();
      expect(form().rate).toBe("0.95");
      fireEvent.click(screen.getByRole("button", { name: finish }));
      expect(form().rate).toBe("0.92");

      type(field("expense-amount"), "8");
      fireEvent.click(screen.getByRole("button", { name: "Add" }));
      expect(rateFor("t1", "EUR")?.unitsPerUsd).toBe(0.92);
    }
  );

  it.each([
    ["the trip's corrected rate, if it had the trip's", null, "0.93"],
    ["the rate typed into it", "0.9", "0.9"],
  ])("puts an expense back at %s", (_, typed, rate) => {
    setRate("t1", "EUR", 0.92);
    lunch(0.92);
    render(<Expenses currencyForDay={() => "EUR"} />);
    type(field("expense-amount"), "8");
    if (typed) type(field("expense-rate"), typed);

    // Correcting the lunch's rate corrects the trip's.
    editLunch();
    type(field("expense-rate"), "0.93");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(rateFor("t1", "EUR")?.unitsPerUsd).toBe(0.93);
    expect(form()).toMatchObject({ amount: "8", currency: "EUR", rate });
  });

  // Review finding: picking a day swapped the currency and rate of an expense
  // started with no amount yet, though the form says it leaves those alone.
  // Anything else entered first, a note say, still leaves the currency to
  // follow the day.
  it.each([
    ["a currency is picked", () => type(currency(), "EUR"), { currency: "EUR" }],
    ["a rate is typed", () => type(field("expense-rate"), "150"), { currency: "JPY", rate: "150" }],
    [
      "a receipt gives one",
      () => {
        scanner.result = { ...scan, amount: null };
        fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));
      },
      { currency: "THB" },
    ],
  ])("follows a picked day with its currency until %s", (_, pick, kept) => {
    const byDay = (day: string): CurrencyCode => (day === "2027-03-10" ? "PEN" : "JPY");
    render(<Expenses currencyForDay={byDay} />);
    expect(currency().value).toBe("JPY");
    type(field("expense-note"), "Taxi");
    type(field("expense-day"), "2027-03-10");
    expect(currency().value).toBe("PEN");
    type(field("expense-day"), "2027-03-12");
    expect(currency().value).toBe("JPY");

    pick();
    type(field("expense-day"), "2027-03-10");
    expect(form()).toMatchObject({ day: "2027-03-10", ...kept });
  });

  // Review finding: whether a rate was typed was judged by comparing it with
  // the trip's. Once another device changed the trip's rate, the one filled in
  // looked typed, and came back over the new one.
  it("puts an expense back at the trip's rate after another device changes it", () => {
    setRate("t1", "EUR", 0.92);
    setRate("t1", "GBP", 0.79);
    lunch(0.92);
    render(<Expenses currencyForDay={() => "EUR"} />);
    // A rate typed for one currency isn't typed for the next one picked.
    type(field("expense-rate"), "0.9");
    type(currency(), "GBP");
    type(field("expense-amount"), "8");
    expect(form().rate).toBe("0.79");
    // From another device: the field stays as it is.
    act(() => {
      setRate("t1", "GBP", 0.8);
    });

    editLunch();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(form()).toMatchObject({ amount: "8", currency: "GBP", rate: "0.8" });
  });

  it("doesn't count a rate typed into a row being edited as typed for the next expense", () => {
    setRate("t1", "EUR", 0.92);
    lunch(0.92);
    render(<Expenses currencyForDay={() => "EUR"} />);
    editLunch();
    type(field("expense-rate"), "0.93");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    type(field("expense-amount"), "8");
    act(() => {
      setRate("t1", "EUR", 0.94); // from another device
    });

    editLunch();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(form()).toMatchObject({ amount: "8", rate: "0.94" });
  });

  describe("then another", () => {
    /** $3 of tea, the day after the coffee. */
    const tea = () =>
      saveExpense("t1", { day: "2027-03-11", amountCents: 300, category: "food", note: "Tea" });
    const editTea = () => fireEvent.click(screen.getByRole("button", { name: /^Edit \$3\.00/ }));
    /** Lunch in euros that Ana paid and shares with Ben (listed in that
     *  order), on a trip with Cy too. */
    function splitLunch() {
      for (const name of ["Ana", "Ben", "Cy"]) addTraveler("t1", name);
      const [ana, ben] = listTravelers("t1");
      saveExpense("t1", {
        day: "2027-03-10",
        amountCents: 1053,
        category: "food",
        note: "Lunch",
        foreign: { amountMinor: 1000, currency: "EUR", unitsPerUsd: 0.95 },
        paidBy: ana.id,
        splitAmong: [ben.id, ana.id],
      });
    }
    const editSplitLunch = () =>
      fireEvent.click(screen.getByRole("button", { name: /^Edit .*\(\$10\.53\) expense/ }));

    it("asks before dropping the changes made to the first, and keeps them if told no", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      coffee();
      tea();
      render(<Expenses />);
      type(field("expense-amount"), "40");
      editCoffee();
      type(field("expense-note"), "Coffee and cake");

      editTea();
      expect(confirm).toHaveBeenCalledWith("Discard your unsaved changes to the $5.00 expense?");
      expect(form()).toMatchObject({ amount: "5.00", note: "Coffee and cake" });

      confirm.mockReturnValue(true);
      editTea();
      expect(form()).toMatchObject({ day: "2027-03-11", amount: "3.00", note: "Tea" });
      // Behind both edits, still the expense being entered before them.
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(form()).toMatchObject({ amount: "40", note: "" });
      expect(listExpenses("t1").map((saved) => saved.note).sort()).toEqual(["Coffee", "Tea"]);
    });

    it.each([
      ["day", () => type(field("expense-day"), "2027-03-09")],
      ["amount", () => type(field("expense-amount"), "12")],
      ["currency", () => type(currency(), "GBP")],
      ["rate", () => type(field("expense-rate"), "0.9")],
      ["category", () => type(field("expense-category"), "transport")],
      ["note", () => type(field("expense-note"), "Lunch and wine")],
      ["payer", () => type(screen.getByLabelText("Paid by"), "")],
      ["sharers, one fewer", () => fireEvent.click(screen.getByRole("button", { name: "Ben", pressed: true }))],
      [
        "sharers, one swapped",
        () => {
          fireEvent.click(screen.getByRole("button", { name: "Ben", pressed: true }));
          fireEvent.click(screen.getByRole("button", { name: "Cy", pressed: false }));
        },
      ],
    ])("counts a changed %s as a change", (_, change) => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      splitLunch();
      tea();
      render(<Expenses />);
      editSplitLunch();
      change();
      editTea();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(field("expense-note").value).not.toBe("Tea");
    });

    // A dollar row has no rate to compare, so its currency is all that shows it.
    it("counts a dollar row put into another currency as a change", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      coffee();
      tea();
      render(<Expenses />);
      editCoffee();
      type(currency(), "EUR");
      editTea();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(form()).toMatchObject({ amount: "5.00", currency: "EUR", note: "Coffee" });
    });

    it("switches without asking when nothing was changed, or a change was undone", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      splitLunch();
      tea();
      render(<Expenses />);
      editSplitLunch();
      editTea();
      expect(form()).toMatchObject({ amount: "3.00", note: "Tea" });
      type(field("expense-note"), "Green tea");
      type(field("expense-note"), "Tea");
      editSplitLunch();
      expect(form()).toMatchObject({ amount: "10.00", currency: "EUR", rate: "0.95", note: "Lunch" });
      // Taken off and put back on: listed in another order, but the same people.
      fireEvent.click(screen.getByRole("button", { name: "Ana", pressed: true }));
      fireEvent.click(screen.getByRole("button", { name: "Ana", pressed: false }));
      editTea();
      expect(form()).toMatchObject({ amount: "3.00", note: "Tea" });
      expect(confirm).not.toHaveBeenCalled();
    });

    // Review finding: a receipt scanned while editing one row, and not used,
    // was still offered for the next row edited, where "Use it" filled that
    // row in from the first one's receipt.
    it("keeps a receipt scanned for the first for the new expense, not the next row", () => {
      coffee();
      tea();
      render(<Expenses />);
      editCoffee();
      fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));
      expect(screen.queryByText(/use this\?/)).not.toBeNull();

      editTea();
      expect(form()).toMatchObject({ amount: "3.00", note: "Tea" });
      expect(screen.queryByText(/use this\?/)).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.click(screen.getByRole("button", { name: "Use it" }));
      expect(form()).toMatchObject({ amount: "450", currency: "THB", note: "Night market" });
      expect(listExpenses("t1").map((saved) => saved.note).sort()).toEqual(["Coffee", "Tea"]);
    });

    // Review finding: put aside with the new expense, that receipt took the
    // place of one already waiting there, which was gone for good. Then the
    // switch was refused until it was used or dismissed. Now it's kept in
    // the list, and the switch goes ahead.
    it("keeps a receipt from the first in the list when one waits for the new expense", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
      coffee();
      tea();
      render(<Expenses />);
      type(field("expense-amount"), "30");
      fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));
      editCoffee();
      scanner.result = { ...scan, merchant: "Cafe", amount: "4" };
      fireEvent.click(screen.getByRole("button", { name: "Scan a receipt" }));

      editTea();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(form()).toMatchObject({ amount: "3.00", note: "Tea" });
      expect(screen.queryByText(/use this\?/)).toBeNull();
      expect(held()).toEqual(["Cafe"]);
      expect(confirm).not.toHaveBeenCalled();

      // And the one waiting for the new expense is back when the edit ends.
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.getByText(/use this\?/).textContent).toMatch(/Night market/);
      expect(form().amount).toBe("30");
      expect(held()).toEqual(["Cafe"]);
    });

    it("keeps the changes when Edit is clicked again on the same row", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
      coffee();
      render(<Expenses />);
      editCoffee();
      type(field("expense-amount"), "6");
      editCoffee();
      expect(form()).toMatchObject({ amount: "6", note: "Coffee" });
      expect(confirm).not.toHaveBeenCalled();
    });
  });
});
