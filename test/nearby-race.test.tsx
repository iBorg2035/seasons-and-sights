// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NearbySection } from "@/components/NearbySection";
import { clearLocalUserData } from "@/lib/local-user-data";
import { readNearbyCache } from "@/lib/nearby-cache";
import type { SavedTripLite } from "@/lib/saved-trips";

/**
 * Regression: switching category (or radius, or place) while a slow lookup
 * was out let the older answer land last, so "Food" listed the cafés asked for
 * a moment before. Only the latest request may write the results now.
 */

const trip: SavedTripLite = { id: "t", name: "t", start: 9, stops: [["vietnam-hoian", 1]] };

function place(name: string) {
  return {
    id: name,
    name,
    rating: 4.6,
    reviewCount: 120,
    lat: 15.88,
    lng: 108.33,
    address: null,
    openNow: true,
    mapsUrl: null,
    priceLevel: null,
    distanceKm: 0.4,
  };
}

/** A fetch whose answers arrive only when, and in the order, the test says. */
function slowNetwork() {
  const calls: { url: string; answer: (name: string) => void }[] = [];
  const fetch = vi.fn(
    (url: string) =>
      new Promise<Response>((resolve) => {
        calls.push({
          url: String(url),
          answer: (name) =>
            resolve({
              ok: true,
              status: 200,
              json: async () => ({ configured: true, places: [place(name)] }),
            } as unknown as Response),
        });
      })
  );
  return { fetch, calls };
}

/** Nothing is searched until it's asked for. */
const search = () => fireEvent.click(screen.getByRole("button", { name: /^Search for/ }));

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("switching category while a lookup is out", () => {
  it("shows the category picked last, even when the older answer arrives after it", async () => {
    const net = slowNetwork();
    vi.stubGlobal("fetch", net.fetch);
    render(<NearbySection today={new Date()} trip={trip} />);
    search();
    await waitFor(() => expect(net.calls).toHaveLength(1));
    expect(net.calls[0].url).toContain("category=coffee");

    fireEvent.click(screen.getByRole("button", { name: /Food/ }));
    await waitFor(() => expect(net.calls).toHaveLength(2));
    expect(net.calls[1].url).toContain("category=food");

    await act(async () => net.calls[1].answer("Pho Shop"));
    await screen.findByText("Pho Shop");
    await act(async () => net.calls[0].answer("Old Coffee"));

    expect(screen.queryByText("Old Coffee")).toBeNull();
    expect(screen.getByText("Pho Shop")).toBeTruthy();
  });

  it("keeps the late answer for its own category, for next time", async () => {
    const net = slowNetwork();
    vi.stubGlobal("fetch", net.fetch);
    render(<NearbySection today={new Date()} trip={trip} />);
    search();
    await waitFor(() => expect(net.calls).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /Food/ }));
    await waitFor(() => expect(net.calls).toHaveLength(2));
    await act(async () => net.calls[1].answer("Pho Shop"));
    await act(async () => net.calls[0].answer("Old Coffee"));

    const coffeeKey = Object.keys(localStorage).find(
      (k) => k.startsWith("seasons-nearby:") && k.includes(",coffee,")
    )!;
    expect(readNearbyCache(coffeeKey)?.places.map((p) => p.name)).toEqual(["Old Coffee"]);
  });
});

// Each search is billed, and nobody waiting on a slow one taps just once. One
// at a time per spot also means an older answer can't replace a newer one.
describe("asking again while the same search is out", () => {
  const food = () => fireEvent.click(screen.getByRole("button", { name: /Food/ }));
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

  it("waits for its answer rather than searching twice", async () => {
    const net = slowNetwork();
    vi.stubGlobal("fetch", net.fetch);
    render(<NearbySection today={new Date()} trip={trip} />);
    food();
    food();
    await settle();
    expect(net.calls).toHaveLength(1);
    await act(async () => net.calls[0].answer("Pho Shop"));
    expect(screen.getByText("Pho Shop")).toBeTruthy();
  });

  it("does so after looking at something else, too", async () => {
    const net = slowNetwork();
    vi.stubGlobal("fetch", net.fetch);
    render(<NearbySection today={new Date()} trip={trip} />);
    food();
    fireEvent.click(screen.getByRole("button", { name: /ATM/ }));
    food();
    await settle();
    expect(net.calls).toHaveLength(2);
    await act(async () => net.calls[0].answer("Pho Shop"));
    await act(async () => net.calls[1].answer("Cash Machine"));
    expect(screen.getByText("Pho Shop")).toBeTruthy();
    expect(screen.queryByText("Cash Machine")).toBeNull();
  });

  it("says a refresh is under way, and doesn't take another", async () => {
    const net = slowNetwork();
    vi.stubGlobal("fetch", net.fetch);
    render(<NearbySection today={new Date()} trip={trip} />);
    search();
    await act(async () => net.calls[0].answer("Old Coffee"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    const busy = screen.getByRole<HTMLButtonElement>("button", { name: "Searching…" });
    expect(busy.disabled).toBe(true);
    fireEvent.click(busy);
    expect(net.calls).toHaveLength(2);
    await act(async () => net.calls[1].answer("New Coffee"));
    expect(screen.getByText("New Coffee")).toBeTruthy();
    expect(screen.queryByText("Old Coffee")).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  });

  // It was paid for, so it has to be shown.
  it("shows a refresh's answer even if the category is tapped meanwhile", async () => {
    const net = slowNetwork();
    vi.stubGlobal("fetch", net.fetch);
    render(<NearbySection today={new Date()} trip={trip} />);
    search();
    await act(async () => net.calls[0].answer("Old Coffee"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    fireEvent.click(screen.getByRole("button", { name: /Coffee/ }));
    await settle();
    expect(net.calls).toHaveLength(2);
    await act(async () => net.calls[1].answer("New Coffee"));
    expect(screen.getByText("New Coffee")).toBeTruthy();
    expect(screen.queryByText("Old Coffee")).toBeNull();
  });

  it("keeps saved places on screen until the answer comes", async () => {
    const net = slowNetwork();
    vi.stubGlobal("fetch", net.fetch);
    render(<NearbySection today={new Date()} trip={trip} />);
    search();
    await act(async () => net.calls[0].answer("Saved Coffee"));
    const key = Object.keys(localStorage).find((k) => k.includes(",coffee,"))!;
    const saved = readNearbyCache(key)!;
    localStorage.setItem(key, JSON.stringify({ ...saved, ts: Date.now() - 72 * 60 * 60 * 1000 }));

    fireEvent.click(screen.getByRole("button", { name: /Coffee/ }));
    await settle();
    expect(net.calls).toHaveLength(2);
    expect(screen.getByText("Saved Coffee")).toBeTruthy();
    expect(screen.getByText(/last results saved for this spot \(3d ago\)/)).toBeTruthy();
    await act(async () => net.calls[1].answer("New Coffee"));
    expect(screen.getByText("New Coffee")).toBeTruthy();
    expect(screen.queryByText(/last results saved/)).toBeNull();
  });

  it("shows the answer when the trip's stops move away and back meanwhile", async () => {
    const net = slowNetwork();
    vi.stubGlobal("fetch", net.fetch);
    const elsewhere: SavedTripLite = { ...trip, stops: [["thailand-bangkok", 1]] };
    const view = render(<NearbySection today={new Date()} trip={trip} />);
    search();
    view.rerender(<NearbySection today={new Date()} trip={elsewhere} />);
    await settle();
    view.rerender(<NearbySection today={new Date()} trip={trip} />);
    await settle();
    expect(net.calls).toHaveLength(1);
    await act(async () => net.calls[0].answer("Hoi An Coffee"));
    expect(screen.getByText("Hoi An Coffee")).toBeTruthy();
  });

  it("gives up on a connection that has died, so it can be asked again", async () => {
    vi.useFakeTimers();
    try {
      const fetch = vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_, reject) =>
            init.signal!.addEventListener("abort", () => reject(init.signal!.reason))
          )
      );
      vi.stubGlobal("fetch", fetch);
      render(<NearbySection today={new Date()} trip={trip} />);
      search();
      await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
      expect(screen.getByText(/took too long/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
      expect(fetch).toHaveBeenCalledTimes(2);
      await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)));
    } finally {
      vi.useRealTimers();
    }
  });
});

// The saved copy says where the traveler was standing.
describe("signing out while a search is out", () => {
  it("doesn't save its answer to the device", async () => {
    const net = slowNetwork();
    vi.stubGlobal("fetch", net.fetch);
    render(<NearbySection today={new Date()} trip={trip} />);
    search();
    await act(async () => clearLocalUserData());
    await act(async () => net.calls[0].answer("Where I Was"));
    expect(Object.keys(localStorage).filter((k) => k.startsWith("seasons-nearby:"))).toEqual([]);
  });

  it("doesn't make the next person's search wait on it, and saves theirs", async () => {
    const net = slowNetwork();
    vi.stubGlobal("fetch", net.fetch);
    const before = render(<NearbySection today={new Date()} trip={trip} />);
    search();
    await act(async () => clearLocalUserData());
    before.unmount();

    render(<NearbySection today={new Date()} trip={trip} />);
    search();
    await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
    expect(net.calls).toHaveLength(2);
    await act(async () => net.calls[1].answer("Next Coffee"));
    await act(async () => net.calls[0].answer("Where I Was"));
    expect(screen.getByText("Next Coffee")).toBeTruthy();
    const key = Object.keys(localStorage).find((k) => k.startsWith("seasons-nearby:"))!;
    expect(readNearbyCache(key)?.places.map((p) => p.name)).toEqual(["Next Coffee"]);
  });
});
