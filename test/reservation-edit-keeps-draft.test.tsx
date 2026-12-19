// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { listReservations, saveReservation } from "@/lib/reservations";

// Bug: Edit loads a reservation into the same form a new one is written in,
// and threw away whatever was half written there, a pasted email included.
// Now that's put aside while the edit lasts, and put back when it ends.
//
// Bug: Edit on another reservation, while one was being edited, threw away
// the changes made to it. Now it asks first, if there are any.

// Signed in, so the form offers to read a pasted confirmation email.
vi.mock("@/lib/contexts/auth-context", () => ({
  useOptionalAuth: () => ({ user: { id: "me" } }),
}));

import { ReservationsBlock } from "@/components/ReservationsBlock";

const REGION = "dominicanrepublic-lasterrenas";

function Block() {
  const [reservations, setReservations] = useState(() => listReservations("t1"));
  return (
    <ReservationsBlock
      tripId="t1"
      regionId={REGION}
      reservations={reservations}
      onChanged={() => setReservations(listReservations("t1"))}
    />
  );
}

/** A stay at Casa Linda, and a flight out. */
function booked() {
  saveReservation("t1", {
    kind: "stay",
    regionId: REGION,
    provider: "Casa Linda",
    reference: "HCL-1",
    start: "2027-03-12",
    end: "2027-03-15",
    amountCents: 31200,
  });
  saveReservation("t1", {
    kind: "flight",
    regionId: REGION,
    provider: "Arajet",
    reference: "DM 123",
    start: "2027-03-15",
  });
}

const input = (label: string) => screen.queryByLabelText(label) as HTMLInputElement | null;
const type = (label: string, value: string) =>
  fireEvent.change(input(label)!, { target: { value } });
/** What the form holds; null for a field it isn't showing. */
const form = () => ({
  kind: input("Reservation type")?.value ?? null,
  provider: input("Booked with")?.value ?? null,
  reference: input("Confirmation or flight number")?.value ?? null,
  start: (input("Check in") ?? input("Date"))?.value ?? null,
  end: input("Check out")?.value ?? null,
  amount: input("Amount paid in USD")?.value ?? null,
});
/** Edit on the reservation booked with `provider`, as saved. */
const edit = (provider: string) =>
  fireEvent.click(within(screen.getByText(provider).closest("li")!).getByText("Edit"));
const casaLinda = {
  kind: "stay",
  provider: "Casa Linda",
  reference: "HCL-1",
  start: "2027-03-12",
  end: "2027-03-15",
  amount: "312.00",
};

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("editing a reservation", () => {
  it.each(["Save changes", "Cancel"])(
    "puts back a reservation half written when the edit ends (%s)",
    (finish) => {
      booked();
      render(<Block />);
      fireEvent.click(screen.getByText("+ Add a reservation"));
      type("Reservation type", "tour");
      type("Booked with", "Whale Tours");
      type("Confirmation or flight number", "WT-7");
      type("Date", "2027-03-13");
      type("Amount paid in USD", "60");
      const tour = form();

      edit("Casa Linda");
      expect(form()).toEqual(casaLinda);
      type("Confirmation or flight number", "HCL-2");
      fireEvent.click(screen.getByText(finish));

      expect(form()).toEqual(tour);
      expect(listReservations("t1").find((r) => r.provider === "Casa Linda")?.reference).toBe(
        finish === "Save changes" ? "HCL-2" : "HCL-1"
      );
    }
  );

  it("puts it back when the reservation being edited is deleted", () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    booked();
    render(<Block />);
    fireEvent.click(screen.getByText("+ Add a reservation"));
    type("Booked with", "Hotel Mar");
    type("Check in", "2027-03-15");
    type("Check out", "2027-03-18");
    const stay = form();

    edit("Casa Linda");
    fireEvent.click(within(screen.getByText("Casa Linda").closest("li")!).getByText("Delete"));
    expect(form()).toEqual(stay);
    expect(listReservations("t1").map((r) => r.provider)).toEqual(["Arajet"]);

    // Saved, it's gone from the form like any new reservation.
    fireEvent.click(screen.getByText("Save reservation"));
    expect(listReservations("t1").map((r) => r.provider).sort()).toEqual(["Arajet", "Hotel Mar"]);
    expect(input("Booked with")).toBeNull();
    fireEvent.click(screen.getByText("+ Add a reservation"));
    expect(form()).toMatchObject({ kind: "stay", provider: "", reference: "", amount: "" });
  });

  it("puts back a pasted email not yet read", () => {
    booked();
    render(<Block />);
    fireEvent.click(screen.getByText("+ Add a reservation"));
    fireEvent.click(screen.getByText(/Fill in from a confirmation email/));
    type("Confirmation email text", "Your booking at Hotel Mar: ref HM-9");

    edit("Casa Linda");
    expect(input("Confirmation email text")).toBeNull();
    fireEvent.click(screen.getByText("Cancel"));
    expect(input("Confirmation email text")?.value).toBe("Your booking at Hotel Mar: ref HM-9");
  });

  it("puts back what an email filled in, with what it said about the price", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              found: true,
              kind: "stay",
              provider: "Hotel Mar",
              reference: "HM-9",
              start: "2027-03-12",
              end: "2027-03-14",
              printedTotal: "312.00",
            })
          )
      )
    );
    booked();
    render(<Block />);
    fireEvent.click(screen.getByText("+ Add a reservation"));
    fireEvent.click(screen.getByText(/Fill in from a confirmation email/));
    type("Confirmation email text", "Your booking at Hotel Mar: ref HM-9, total 312.00");
    await act(async () => {
      fireEvent.click(screen.getByText("Read it"));
    });
    expect(form()).toMatchObject({ provider: "Hotel Mar", reference: "HM-9" });
    const note = screen.getByText(/The email says 312\.00/).textContent;
    const status = screen.getByRole("status").textContent;

    edit("Casa Linda");
    expect(screen.queryByText(/The email says 312\.00/)).toBeNull();
    fireEvent.click(screen.getByText("Cancel"));
    expect(form()).toMatchObject({ provider: "Hotel Mar", reference: "HM-9" });
    expect(screen.getByText(/The email says 312\.00/).textContent).toBe(note);
    expect(screen.getByRole("status").textContent).toBe(status);
  });

  // Review finding: an email still being read when Edit was clicked came back
  // as if nothing had happened, though its reading had been dropped.
  it("says an email still being read when Edit was clicked wasn't read", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    booked();
    render(<Block />);
    fireEvent.click(screen.getByText("+ Add a reservation"));
    fireEvent.click(screen.getByText(/Fill in from a confirmation email/));
    type("Confirmation email text", "Your booking at Hotel Mar: ref HM-9");
    await act(async () => {
      fireEvent.click(screen.getByText("Read it"));
    });
    expect(screen.getByText("Reading…")).toBeTruthy();

    edit("Casa Linda");
    fireEvent.click(screen.getByText("Cancel"));
    expect(input("Confirmation email text")?.value).toBe("Your booking at Hotel Mar: ref HM-9");
    expect(screen.getByRole("status").textContent).toBe(
      "That was still being read when you clicked Edit. Press Read it again."
    );
    expect((screen.getByText("Read it") as HTMLButtonElement).disabled).toBe(false);
  });

  it("closes the form after an edit when no reservation was being added", () => {
    booked();
    render(<Block />);
    edit("Casa Linda");
    fireEvent.click(screen.getByText("Cancel"));
    expect(input("Booked with")).toBeNull();
    expect(screen.getByText("+ Add a reservation")).toBeTruthy();
  });

  describe("then another", () => {
    it("asks before dropping the changes made to the first, and keeps them if told no", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      booked();
      render(<Block />);
      edit("Casa Linda");
      type("Amount paid in USD", "330");

      edit("Arajet");
      expect(confirm).toHaveBeenCalledWith(
        "Discard your unsaved changes to the reservation you're editing?"
      );
      expect(form()).toEqual({ ...casaLinda, amount: "330" });

      confirm.mockReturnValue(true);
      edit("Arajet");
      expect(form()).toMatchObject({ kind: "flight", provider: "Arajet", reference: "DM 123" });
      fireEvent.click(screen.getByText("Cancel"));
      expect(listReservations("t1").find((r) => r.provider === "Casa Linda")?.amountCents).toBe(
        31200
      );
    });

    it.each([
      ["type", () => type("Reservation type", "other")],
      ["name", () => type("Booked with", "Casa Linda Suites")],
      ["confirmation", () => type("Confirmation or flight number", "HCL-2")],
      ["check-in", () => type("Check in", "2027-03-11")],
      ["check-out", () => type("Check out", "2027-03-16")],
    ])("counts a changed %s as a change", (_, change) => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      booked();
      render(<Block />);
      edit("Casa Linda");
      change();
      edit("Arajet");
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(form().reference).not.toBe("DM 123");
    });

    it("switches without asking when nothing was changed, or a change was undone", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      booked();
      render(<Block />);
      edit("Casa Linda");
      edit("Arajet");
      expect(form()).toMatchObject({ provider: "Arajet" });
      type("Booked with", "Arajet Air");
      type("Booked with", "Arajet");
      edit("Casa Linda");
      expect(form()).toEqual(casaLinda);
      expect(confirm).not.toHaveBeenCalled();
    });

    it("keeps the changes when Edit is clicked again on the same reservation", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
      booked();
      render(<Block />);
      edit("Casa Linda");
      type("Amount paid in USD", "330");
      edit("Casa Linda");
      expect(form()).toEqual({ ...casaLinda, amount: "330" });
      expect(confirm).not.toHaveBeenCalled();
    });
  });
});
