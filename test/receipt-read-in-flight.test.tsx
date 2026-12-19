// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { ExpenseSection } from "@/components/ExpenseSection";
import { ReceiptScanButton } from "@/components/ReceiptScanButton";
import { listExpenses, saveExpense } from "@/lib/expenses";
import type { ReceiptExtraction, ReceiptFailure } from "@/lib/receipt";

// Bug: a receipt read takes a few seconds, and its result went to the form
// as it was when the photo was taken. Edit clicked meanwhile, it went into
// the row being edited, over its amount, without a "use this?"; an amount
// typed meanwhile, it went over that. Now it goes to the form as it is.

const read: {
  finish: (result: ReceiptExtraction | ReceiptFailure) => void;
} = { finish: () => {} };
vi.mock("@/lib/receipt", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/receipt")>();
  return {
    ...actual,
    compressForUpload: async (file: Blob) => file,
    extractReceipt: () =>
      new Promise<ReceiptExtraction | ReceiptFailure>((resolve) => {
        read.finish = resolve;
      }),
  };
});
vi.mock("@/lib/use-receipt-queue", () => ({
  useReceiptQueue: () => ({
    waiting: [],
    ready: [],
    failed: [],
    discard: vi.fn(),
    hold: vi.fn(async () => true),
    retry: vi.fn(),
    refresh: vi.fn(),
  }),
}));

const market: ReceiptExtraction = {
  found: true,
  merchant: "Night market",
  amount: "450",
  currency: "THB",
  category: "food",
  day: null,
};

/** Take a photo of a receipt: its read is then under way. */
async function takePhoto() {
  const input = screen.getByLabelText("Scan a receipt photo");
  await act(async () => {
    fireEvent.change(input, {
      target: { files: [new File(["x"], "receipt.jpg", { type: "image/jpeg" })] },
    });
  });
  expect(screen.getByRole("button", { name: "Reading receipt…" })).toBeTruthy();
}
const finishRead = (result: ReceiptExtraction = market) => act(async () => read.finish(result));

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("navigator", { onLine: true });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a receipt read that finishes after the photo's taken", () => {
  it("goes to the handler of the moment, not the one when the photo was taken", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const props = { tripId: "t1", onError: vi.fn() };
    const { rerender } = render(<ReceiptScanButton {...props} onExtracted={first} />);
    await takePhoto();
    rerender(<ReceiptScanButton {...props} onExtracted={second} />);

    await finishRead();
    expect(second).toHaveBeenCalledWith(market);
    expect(first).not.toHaveBeenCalled();
  });

  describe("in the expense form", () => {
    function Expenses() {
      const [expenses, setExpenses] = useState(() => listExpenses("t1"));
      return (
        <ExpenseSection
          tripId="t1"
          expenses={expenses}
          defaultDay="2027-03-12"
          onChanged={() => setExpenses(listExpenses("t1"))}
        />
      );
    }
    const field = (id: string) => document.getElementById(id) as HTMLInputElement;

    it("waits on \"use this?\" in a row whose Edit was clicked meanwhile", async () => {
      saveExpense("t1", { day: "2027-03-10", amountCents: 500, category: "food", note: "Coffee" });
      render(<Expenses />);
      await takePhoto();
      fireEvent.click(screen.getByRole("button", { name: /^Edit \$5\.00/ }));

      await finishRead();
      expect(field("expense-amount").value).toBe("5.00");
      expect(field("expense-note").value).toBe("Coffee");
      expect(screen.getByText(/use this\?/).textContent).toMatch(/Night market/);
    });

    it("waits on \"use this?\" over an amount typed meanwhile", async () => {
      render(<Expenses />);
      await takePhoto();
      fireEvent.change(field("expense-amount"), { target: { value: "30" } });

      await finishRead();
      expect(field("expense-amount").value).toBe("30");
      expect(screen.getByText(/use this\?/).textContent).toMatch(/Night market/);
    });
  });
});
