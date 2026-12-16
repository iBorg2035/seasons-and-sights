// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { getSlimRegion } from "@/data/regions-slim";
import { createTrip } from "@/lib/saved-trips";
import { MONTH_NAMES } from "@/lib/season";
import { CalendarView } from "@/components/CalendarView";
import { StopDetail } from "@/components/StopDetail";

// Bug: the trip calendar read the month once, when it opened, and a trip's
// stop read it only when something else re-rendered it. A tab left open into
// a new month kept showing the old one as "now", while the other pages moved
// on at midnight.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/lib/contexts/auth-context", () => ({ useAuth: () => ({ user: null }) }));

const MONTHS: readonly string[] = MONTH_NAMES;
const kyoto = getSlimRegion("japan-kyoto")!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date(2026, 9, 31, 23, 59, 30)); // 30 seconds before November
  // The stop's panels load their data: keep them loading, so nothing updates
  // after a test ends.
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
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

describe("a trip page left open into a new month", () => {
  it("the calendar moves its current month on at midnight", async () => {
    createTrip("Andes", { start: 10, stops: [["peru-cusco", 2]] });
    render(<CalendarView />);
    // The month header picks out the current month.
    const current = () =>
      [...document.querySelectorAll(".text-teal-700")]
        .map((el) => el.textContent ?? "")
        .filter((label) => MONTHS.includes(label));
    expect(current()).toEqual(["Oct"]);

    await passMidnight();
    expect(current()).toEqual(["Nov"]);
  });

  it("a stop moves its season strip and booking dates on at midnight", async () => {
    render(<StopDetail region={kyoto} />);
    const ringedMonth = () =>
      screen
        .getByRole("heading", { name: "When to go" })
        .parentElement!.querySelector(".ring-2")
        ?.getAttribute("title")
        ?.split(":")[0];
    expect(ringedMonth()).toBe("Oct");
    expect(screen.getByText("Dates set for October:")).toBeTruthy();

    await passMidnight();
    expect(ringedMonth()).toBe("Nov");
    expect(screen.getByText("Dates set for November:")).toBeTruthy();
  });
});
