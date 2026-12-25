// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NearbySection } from "@/components/NearbySection";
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

// Review finding: a superseded answer was saved unconditionally, so after two
// refreshes in a row the older list replaced the newer one, stamped as fresh.
describe("two refreshes in a row", () => {
  it("never let the older answer replace the newer one, on screen or saved", async () => {
    const net = slowNetwork();
    vi.stubGlobal("fetch", net.fetch);
    render(<NearbySection today={new Date()} trip={trip} />);
    search();
    await waitFor(() => expect(net.calls).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /Refresh/ }));
    await waitFor(() => expect(net.calls).toHaveLength(2));
    expect(net.calls[1].url).toBe(net.calls[0].url);

    await act(async () => net.calls[1].answer("New Coffee"));
    await screen.findByText("New Coffee");
    await act(async () => net.calls[0].answer("Old Coffee"));

    expect(screen.queryByText("Old Coffee")).toBeNull();
    const coffeeKey = Object.keys(localStorage).find((k) => k.includes(",coffee,"))!;
    expect(readNearbyCache(coffeeKey)?.places.map((p) => p.name)).toEqual(["New Coffee"]);
  });
});
