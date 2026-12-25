// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NearbySection } from "@/components/NearbySection";
import { nearbyCacheKey } from "@/lib/nearby-cache";
import { REGIONS_SLIM } from "@/data/regions-slim";
import type { SavedTripLite } from "@/lib/saved-trips";

/**
 * Regression: Nearby searched as the trip page loaded, and again whenever a
 * change to the trip moved the stop it searches around. Every one of those is
 * a billed Google Places call, for a section most visits never scroll to.
 * Only something the traveler does to ask for results may search.
 */

const HOUR = 60 * 60 * 1000;
const today = new Date(2026, 8, 10);
const trip = (...stops: string[]): SavedTripLite => ({
  id: "t",
  name: "t",
  start: 9,
  stops: stops.map((id) => [id, 1]),
});
const place = (name: string) => ({
  id: name,
  name,
  rating: 4.6,
  reviewCount: 120,
  lat: 0,
  lng: 0,
  address: null,
  openNow: true,
  mapsUrl: null,
  priceLevel: null,
  distanceKm: 0.4,
});

/** Results already on this device for a stop, found `age` ago. Null: it found nothing. */
function save(regionId: string, name: string | null, age: number) {
  const { lat, lng } = REGIONS_SLIM.find((r) => r.id === regionId)!;
  localStorage.setItem(
    nearbyCacheKey(lat, lng, "coffee", 1500),
    JSON.stringify({ places: name ? [place(name)] : [], ts: Date.now() - age, center: { lat, lng }, radiusM: 1500 })
  );
}

/** What each search asked for. */
let searches: URLSearchParams[];
/** Lets a search that shouldn't happen, happen. */
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const tap = async (name: RegExp | string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
};

beforeEach(() => {
  localStorage.clear();
  searches = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      searches.push(new URL(url, "https://app.test").searchParams);
      return {
        ok: true,
        status: 200,
        json: async () => ({ configured: true, places: [place(`Found ${searches.length}`)] }),
      } as unknown as Response;
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("without being asked, Nearby never searches", () => {
  it("not when the trip opens", async () => {
    render(<NearbySection today={today} trip={trip("vietnam-hoian")} />);
    await settle();
    expect(searches).toHaveLength(0);

    await tap(/^Search for coffee near Hoi An/);
    expect(searches).toHaveLength(1);
    expect(screen.getByText("Found 1")).toBeTruthy();
  });

  it("not when the trip's stops change, even after a search", async () => {
    const view = render(<NearbySection today={today} trip={trip("vietnam-hoian")} />);
    await tap(/^Search for/);
    expect(searches).toHaveLength(1);

    view.rerender(<NearbySection today={today} trip={trip("thailand-bangkok")} />);
    await settle();
    expect(searches).toHaveLength(1);
    expect(screen.queryByText("Found 1")).toBeNull();
    expect(screen.getByRole("button", { name: /^Search for coffee near Bangkok/ })).toBeTruthy();

    // Back at the first stop: its results are still there, at no cost.
    view.rerender(<NearbySection today={today} trip={trip("vietnam-hoian")} />);
    await settle();
    expect(screen.getByText("Found 1")).toBeTruthy();
    expect(searches).toHaveLength(1);
  });

  // Undoing a change to the trip isn't asking again.
  it("not when the stops change back to one whose search failed", async () => {
    const failing = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });
    vi.stubGlobal("fetch", failing);
    const view = render(<NearbySection today={today} trip={trip("vietnam-hoian")} />);
    await tap(/^Search for/);
    expect(failing).toHaveBeenCalledTimes(1);
    view.rerender(<NearbySection today={today} trip={trip("thailand-bangkok")} />);
    await settle();
    view.rerender(<NearbySection today={today} trip={trip("vietnam-hoian")} />);
    await settle();
    expect(failing).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: /^Search for coffee near Hoi An/ })).toBeTruthy();
  });

  it("not when it found nothing a while ago: it offers to look again", async () => {
    save("vietnam-hoian", null, 21 * 24 * HOUR);
    render(<NearbySection today={today} trip={trip("vietnam-hoian")} />);
    await settle();
    expect(searches).toHaveLength(0);
    expect(screen.queryByText(/No coffee found/)).toBeNull();
    await tap(/^Search for coffee/);
    expect(searches).toHaveLength(1);
  });

  it("not when what's saved is old: it shows that, and says how old", async () => {
    save("vietnam-hoian", "Last week's cafe", 72 * HOUR);
    render(<NearbySection today={today} trip={trip("vietnam-hoian")} />);
    await settle();
    expect(searches).toHaveLength(0);
    expect(screen.getByText("Last week's cafe")).toBeTruthy();
    expect(screen.getByText(/last results saved for this spot \(3d ago\)/)).toBeTruthy();
    expect(screen.queryByText(/Offline/)).toBeNull();

    await tap("Refresh");
    expect(searches).toHaveLength(1);
    expect(screen.queryByText(/last results saved/)).toBeNull();
  });
});

describe("asking for results searches straight away", () => {
  it("by picking a category, including the one already picked", async () => {
    render(<NearbySection today={today} trip={trip("vietnam-hoian")} />);
    await tap(/^☕ Coffee$|^Coffee$/);
    await tap(/Food$/);
    expect(searches.map((s) => s.get("category"))).toEqual(["coffee", "food"]);

    // Results from today aren't paid for twice.
    await tap(/^☕ Coffee$|^Coffee$/);
    expect(searches).toHaveLength(2);
    expect(screen.getByText("Found 1")).toBeTruthy();
  });

  it("by picking a distance", async () => {
    render(<NearbySection today={today} trip={trip("vietnam-hoian")} />);
    await tap("Wider");
    expect(searches.map((s) => s.get("radius"))).toEqual(["5000"]);
  });

  it("by using the device's location", async () => {
    vi.stubGlobal("navigator", {
      ...navigator,
      geolocation: {
        getCurrentPosition: (ok: PositionCallback) =>
          ok({ coords: { latitude: 13.75, longitude: 100.5, accuracy: 20 } } as GeolocationPosition),
      },
    });
    render(<NearbySection today={today} trip={trip("vietnam-hoian")} />);
    await settle();
    expect(searches).toHaveLength(0);
    await tap(/Use my location/);
    expect(searches.map((s) => [s.get("lat"), s.get("lng")])).toEqual([["13.75", "100.5"]]);
  });
});
