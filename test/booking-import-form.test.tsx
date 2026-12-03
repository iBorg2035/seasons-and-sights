// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { listReservations } from "@/lib/reservations";

/**
 * The form a person uses: paste an email, press Read it, see the fields
 * filled, and nothing saved until they press Save.
 */

const auth = { user: { id: "me" } as { id: string } | null };
vi.mock("@/lib/contexts/auth-context", () => ({
  useOptionalAuth: () => auth,
}));

import { ReservationsBlock } from "@/components/ReservationsBlock";

const EMAIL = "Hotel Casa Linda. Confirmation HCL-48213. Check-in 12 March 2027, check-out 15 March 2027. Total US$ 312.00";

function reply(body: unknown, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

function renderBlock() {
  const onChanged = vi.fn();
  render(
    <ReservationsBlock tripId="t1" regionId="dominicanrepublic-lasterrenas" reservations={[]} onChanged={onChanged} />
  );
  fireEvent.click(screen.getByText("+ Add a reservation"));
  return onChanged;
}

async function pasteAndRead(text = EMAIL) {
  fireEvent.click(screen.getByText(/Fill in from a confirmation email/));
  fireEvent.change(screen.getByLabelText("Confirmation email text"), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByText("Read it"));
  });
}

beforeEach(() => {
  localStorage.clear();
  auth.user = { id: "me" };
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("filling a reservation from a pasted email", () => {
  it("fills the form and saves nothing until Save is pressed", async () => {
    const fetchMock = reply({
      found: true,
      kind: "stay",
      provider: "Hotel Casa Linda",
      reference: "HCL-48213",
      start: "2027-03-12",
      end: "2027-03-15",
      amount: "312.00",
      currency: "USD",
    });
    vi.stubGlobal("fetch", fetchMock);
    const onChanged = renderBlock();
    await pasteAndRead();

    expect(JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string)).toEqual({ text: EMAIL });
    expect((screen.getByLabelText("Booked with") as HTMLInputElement).value).toBe("Hotel Casa Linda");
    expect((screen.getByLabelText("Confirmation or flight number") as HTMLInputElement).value).toBe("HCL-48213");
    expect((screen.getByLabelText("Check in") as HTMLInputElement).value).toBe("2027-03-12");
    expect((screen.getByLabelText("Check out") as HTMLInputElement).value).toBe("2027-03-15");
    expect((screen.getByLabelText("Amount paid in USD") as HTMLInputElement).value).toBe("312.00");
    expect(screen.getByRole("status").textContent).toMatch(/check it, then save/);
    expect(listReservations("t1")).toEqual([]);

    fireEvent.click(screen.getByText("Save reservation"));
    expect(onChanged).toHaveBeenCalled();
    expect(listReservations("t1")).toMatchObject([
      { kind: "stay", provider: "Hotel Casa Linda", reference: "HCL-48213", amountCents: 31200 },
    ]);
  });

  it("keeps what was already typed when the email doesn't mention it", async () => {
    vi.stubGlobal("fetch", reply({ found: true, kind: "stay", reference: "HCL-48213" }));
    renderBlock();
    fireEvent.change(screen.getByLabelText("Amount paid in USD"), { target: { value: "300" } });
    await pasteAndRead();
    expect((screen.getByLabelText("Amount paid in USD") as HTMLInputElement).value).toBe("300");
    expect((screen.getByLabelText("Confirmation or flight number") as HTMLInputElement).value).toBe("HCL-48213");
  });

  it("says so when there's no booking in the text", async () => {
    vi.stubGlobal("fetch", reply({ found: false }));
    renderBlock();
    await pasteAndRead("Your weekly newsletter: ten beaches to visit this spring");
    expect(screen.getByRole("status").textContent).toMatch(/Couldn't find a booking/);
    expect((screen.getByLabelText("Booked with") as HTMLInputElement).value).toBe("");
  });

  it("shows the server's reason when it refuses", async () => {
    vi.stubGlobal("fetch", reply({ error: "Booking import is in limited testing." }, 403));
    renderBlock();
    await pasteAndRead();
    expect(screen.getByRole("status").textContent).toBe("Booking import is in limited testing.");
  });

  it("is offered only when signed in, since the reader needs an account", () => {
    auth.user = null;
    renderBlock();
    expect(screen.queryByText(/Fill in from a confirmation email/)).toBeNull();
  });
});
