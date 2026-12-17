// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { SharedTripView } from "@/components/SharedTripView";

// Bug: the shared-trip page read the date only when something re-rendered
// it, so a trip with no start month, which is drawn from the current month,
// stayed on the old month in a page left open past midnight.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/lib/supabase/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/client")>()),
  isSupabaseConfigured: true,
}));
vi.mock("@/lib/supabase/trips", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/trips")>()),
  fetchSharedTrip: vi.fn(async () => ({
    name: "Someday",
    start: 0,
    stops: [["peru-cusco", 1]] as [string, number][],
  })),
}));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(new Date(2026, 9, 31, 23, 59, 30)); // 30 seconds before November
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.clear();
});

describe("a shared trip left open into a new month", () => {
  it("moves a trip with no start month on to the new month at midnight", async () => {
    render(<SharedTripView token="abc" />);
    await act(async () => {});
    expect(screen.getByText(/Oct 1, 2026 → Oct 31, 2026/)).toBeTruthy();

    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText(/Nov 1, 2026 → Nov 30, 2026/)).toBeTruthy();
    expect(screen.queryByText(/Oct 1, 2026/)).toBeNull();
  });
});
