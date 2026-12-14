// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ExpenseSection } from "@/components/ExpenseSection";
import { listExpenses, saveExpense } from "@/lib/expenses";
import { addTraveler, listTravelers, removeTraveler } from "@/lib/travelers";

/**
 * Splitting as a traveler uses it: add who's on the trip, log who paid, read
 * off who owes whom — and never have an edit quietly change a split.
 */

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function Harness({ tripId = "t1" }: { tripId?: string }) {
  const [expenses, setExpenses] = useState(() => listExpenses(tripId));
  return (
    <ExpenseSection
      tripId={tripId}
      expenses={expenses}
      defaultDay="2027-03-12"
      onChanged={() => setExpenses(listExpenses(tripId))}
    />
  );
}

function addPerson(name: string) {
  fireEvent.change(screen.getByLabelText("Traveler's name"), { target: { value: name } });
  fireEvent.click(screen.getByRole("button", { name: "Add traveler" }));
}

function logExpense(amount: string, note: string) {
  fireEvent.change(screen.getByLabelText("Amount"), { target: { value: amount } });
  fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: note } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
}

describe("splitting costs", () => {
  it("doesn't offer 'paid by' until there are two people to split between", () => {
    render(<Harness />);
    expect(screen.queryByLabelText("Paid by")).toBeNull();
    addPerson("Ana");
    expect(screen.queryByLabelText("Paid by")).toBeNull();
    addPerson("Ben");
    expect(screen.getByLabelText("Paid by")).toBeTruthy();
  });

  it("logs who paid, splits between everyone by default, and says who owes whom", () => {
    render(<Harness />);
    addPerson("Ana");
    addPerson("Ben");
    addPerson("Cy");
    const [ana] = listTravelers("t1");
    fireEvent.change(screen.getByLabelText("Paid by"), { target: { value: ana.id } });
    // Everyone starts selected.
    for (const name of ["Ana", "Ben", "Cy"]) {
      expect(screen.getByRole("button", { name, pressed: true })).toBeTruthy();
    }
    logExpense("90", "Dinner");

    const [saved] = listExpenses("t1");
    expect(saved.paidBy).toBe(ana.id);
    expect(saved.splitAmong).toHaveLength(3);
    const owed = screen.getByLabelText("Who owes whom");
    expect(owed.textContent).toContain("Ben pays Ana $30.00");
    expect(owed.textContent).toContain("Cy pays Ana $30.00");
    expect(screen.getByText(/Ana paid, split 3 ways/)).toBeTruthy();
  });

  it("can leave someone out of a split", () => {
    render(<Harness />);
    addPerson("Ana");
    addPerson("Ben");
    addPerson("Cy");
    const [ana] = listTravelers("t1");
    fireEvent.change(screen.getByLabelText("Paid by"), { target: { value: ana.id } });
    fireEvent.click(screen.getByRole("button", { name: "Cy", pressed: true }));
    logExpense("40", "Taxi");
    expect(screen.getByLabelText("Who owes whom").textContent).toBe("Ben pays Ana $20.00");
  });

  it("won't save a split nobody shares", () => {
    render(<Harness />);
    addPerson("Ana");
    addPerson("Ben");
    const [ana] = listTravelers("t1");
    fireEvent.change(screen.getByLabelText("Paid by"), { target: { value: ana.id } });
    fireEvent.click(screen.getByRole("button", { name: "Ana", pressed: true }));
    fireEvent.click(screen.getByRole("button", { name: "Ben", pressed: true }));
    logExpense("40", "Taxi");
    expect(screen.getByRole("alert").textContent).toMatch(/Pick who shared/);
    expect(listExpenses("t1")).toEqual([]);
  });

  // An edit must not quietly change who owes whom in either direction.
  it("editing a note keeps the split exactly as it was", () => {
    const a = addTraveler("t1", "Ana");
    const b = addTraveler("t1", "Ben");
    if (!a.ok || !b.ok) throw new Error();
    saveExpense("t1", {
      day: "2027-03-12", amountCents: 1000, category: "food", note: "Lunch",
      paidBy: b.traveler.id, splitAmong: [a.traveler.id],
    });
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /^Edit \$10\.00/ }));
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "Lunch by the beach" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(listExpenses("t1")[0]).toMatchObject({
      note: "Lunch by the beach",
      paidBy: b.traveler.id,
      splitAmong: [a.traveler.id],
    });
  });

  it("editing an unsplit expense keeps it unsplit, whoever paid last", () => {
    const a = addTraveler("t1", "Ana");
    addTraveler("t1", "Ben");
    if (!a.ok) throw new Error();
    saveExpense("t1", { day: "2027-03-11", amountCents: 500, category: "food", note: "Coffee" });
    render(<Harness />);
    // A payer is picked for the next expense...
    fireEvent.change(screen.getByLabelText("Paid by"), { target: { value: a.traveler.id } });
    // ...then an old, unsplit row is edited.
    fireEvent.click(screen.getByRole("button", { name: /^Edit \$5\.00/ }));
    expect((screen.getByLabelText("Paid by") as HTMLSelectElement).value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(listExpenses("t1")[0].paidBy).toBeUndefined();
  });

  it("won't remove someone an expense still names", () => {
    render(<Harness />);
    addPerson("Ana");
    addPerson("Ben");
    const [ana] = listTravelers("t1");
    fireEvent.change(screen.getByLabelText("Paid by"), { target: { value: ana.id } });
    logExpense("20", "Snacks");
    fireEvent.click(screen.getByRole("button", { name: "Remove Ben" }));
    expect(screen.getByRole("alert").textContent).toMatch(/Ben: They're on 1 expense/);
    expect(listTravelers("t1").map((t) => t.name)).toEqual(["Ana", "Ben"]);
  });

  it("keeps one trip's travelers off another trip", () => {
    const { unmount } = render(<Harness tripId="A" />);
    addPerson("Ana");
    addPerson("Ben");
    unmount();
    render(<Harness tripId="B" />);
    expect(within(screen.getByLabelText("Travelers")).queryByText("Ana")).toBeNull();
    expect(screen.queryByLabelText("Paid by")).toBeNull();
    cleanup();
    render(<Harness tripId="A" />);
    expect(within(screen.getByLabelText("Travelers")).getByText("Ana")).toBeTruthy();
  });

  it("picks up a traveler synced from another device", () => {
    render(<Harness />);
    addPerson("Ana");
    act(() => {
      addTraveler("t1", "Ben"); // what a sync writes
      window.dispatchEvent(new Event("seasons-trip-records-change"));
    });
    expect(screen.getByLabelText("Paid by")).toBeTruthy();
  });

  // Regression: finishing an edit left that row's payer picked, so the next
  // expense was split without anyone choosing to split it.
  it("goes back to the earlier payer choice after editing a split expense", () => {
    const a = addTraveler("t1", "Ana");
    const b = addTraveler("t1", "Ben");
    if (!a.ok || !b.ok) throw new Error();
    saveExpense("t1", {
      day: "2027-03-12", amountCents: 6000, category: "food", note: "Dinner",
      paidBy: b.traveler.id, splitAmong: [a.traveler.id, b.traveler.id],
    });
    render(<Harness />);
    expect((screen.getByLabelText("Paid by") as HTMLSelectElement).value).toBe("");
    for (const finish of ["Cancel", "Save changes"]) {
      fireEvent.click(screen.getByRole("button", { name: /^Edit \$60\.00/ }));
      expect((screen.getByLabelText("Paid by") as HTMLSelectElement).value).toBe(b.traveler.id);
      fireEvent.click(screen.getByRole("button", { name: finish }));
      expect((screen.getByLabelText("Paid by") as HTMLSelectElement).value).toBe("");
    }
    logExpense("4", "Coffee");
    const coffee = listExpenses("t1").find((e) => e.note === "Coffee");
    expect(coffee?.paidBy).toBeUndefined();
  });

  it("keeps a payer picked for new expenses through an edit", () => {
    const a = addTraveler("t1", "Ana");
    addTraveler("t1", "Ben");
    if (!a.ok) throw new Error();
    saveExpense("t1", { day: "2027-03-11", amountCents: 500, category: "food", note: "Coffee" });
    render(<Harness />);
    fireEvent.change(screen.getByLabelText("Paid by"), { target: { value: a.traveler.id } });
    fireEvent.click(screen.getByRole("button", { name: /^Edit \$5\.00/ }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect((screen.getByLabelText("Paid by") as HTMLSelectElement).value).toBe(a.traveler.id);
  });

  // Regression: with the controls hidden, a payer still picked kept splitting
  // every new expense.
  it("stops splitting new expenses when fewer than two people are left", () => {
    render(<Harness />);
    addPerson("Ana");
    addPerson("Ben");
    const [ana] = listTravelers("t1");
    fireEvent.change(screen.getByLabelText("Paid by"), { target: { value: ana.id } });
    fireEvent.click(screen.getByRole("button", { name: "Remove Ben" }));
    expect(screen.queryByLabelText("Paid by")).toBeNull();
    logExpense("12", "Lunch");
    expect(listExpenses("t1")[0].paidBy).toBeUndefined();
    // And Ana can still be removed — nothing names her.
    fireEvent.click(screen.getByRole("button", { name: "Remove Ana" }));
    expect(listTravelers("t1")).toEqual([]);
  });

  // Regression: someone this device hadn't received was dropped from a split
  // being edited — by a sync landing mid-edit, or by toggling anyone else —
  // moving their share onto the others.
  it("keeps people this device doesn't know in a split being edited", () => {
    const a = addTraveler("t1", "Ana");
    const b = addTraveler("t1", "Ben");
    if (!a.ok || !b.ok) throw new Error();
    saveExpense("t1", {
      day: "2027-03-12", amountCents: 9000, category: "food", note: "Dinner",
      paidBy: a.traveler.id, splitAmong: [a.traveler.id, b.traveler.id, "cy-from-the-phone"],
    });
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /^Edit \$90\.00/ }));
    const unknown = screen.getByRole("button", { name: /not synced to this device yet/, pressed: true });
    expect(unknown).toBeTruthy();
    act(() => {
      window.dispatchEvent(new Event("seasons-trip-records-change")); // a sync write
    });
    fireEvent.change(screen.getByLabelText("Note (optional)"), { target: { value: "Dinner at Luis'" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(listExpenses("t1")[0].splitAmong).toEqual([
      a.traveler.id, b.traveler.id, "cy-from-the-phone",
    ]);

    // Taken off only on purpose.
    fireEvent.click(screen.getByRole("button", { name: /^Edit \$90\.00/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ben", pressed: true }));
    expect(screen.getByRole("button", { name: /not synced/, pressed: true })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /not synced/, pressed: true }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(listExpenses("t1")[0].splitAmong).toEqual([a.traveler.id]);
  });

  // Regression: removed on one phone while the other logged a dinner naming
  // them offline, they came back as a stranger nobody could fix.
  it("names a removed traveler an expense still uses, and can add them back", () => {
    const a = addTraveler("t1", "Ana");
    const c = addTraveler("t1", "Cy");
    addTraveler("t1", "Ben");
    if (!a.ok || !c.ok) throw new Error();
    expect(removeTraveler("t1", c.traveler.id, 0)).toEqual({ ok: true });
    // The other phone's dinner arrives.
    saveExpense("t1", {
      day: "2027-03-12", amountCents: 4000, category: "food", note: "Dinner",
      paidBy: a.traveler.id, splitAmong: [a.traveler.id, c.traveler.id],
    });
    render(<Harness />);
    expect(screen.getByLabelText("Who owes whom").textContent).toBe("Cy (removed) pays Ana $20.00");
    fireEvent.click(screen.getByRole("button", { name: "Add Cy back" }));
    expect(listTravelers("t1").map((t) => t.id)).toContain(c.traveler.id);
    expect(screen.getByLabelText("Who owes whom").textContent).toBe("Cy pays Ana $20.00");
  });
});
