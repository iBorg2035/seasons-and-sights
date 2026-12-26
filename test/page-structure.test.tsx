// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getSlimRegion } from "@/data/regions-slim";
import { createTrip, getSavedTrips } from "@/lib/saved-trips";

/**
 * Regressions for keyboards and screen readers: every destination card was a
 * link with the Add to trip button inside it, which is invalid and hid the
 * button, and a trip page had no main heading and a second <main> inside the
 * layout's own.
 */
const push = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => "/trips/x",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/contexts/auth-context", () => ({
  useAuth: () => ({ user: null }),
  useOptionalAuth: () => ({ user: null }),
}));
vi.mock("@/components/RouteMap", () => ({ RouteMap: () => null }));

const { RegionCard } = await import("@/components/RegionCard");
const { TripView } = await import("@/components/TripView");

beforeEach(() => {
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  push.mockClear();
  vi.unstubAllGlobals();
});

describe("a destination card", () => {
  const cusco = getSlimRegion("peru-cusco")!;

  it("has its link and its button side by side", () => {
    const { container } = render(<RegionCard region={cusco} nowMonth={11} />);
    expect(container.querySelector("a button, button a")).toBeNull();
    const link = screen.getByRole("link", { name: cusco.name });
    expect(link.getAttribute("href")).toBe("/regions/peru-cusco");
  });

  it("covers the card with the link, and keeps the button above it", () => {
    const { container } = render(<RegionCard region={cusco} nowMonth={11} />);
    const link = screen.getByRole("link");
    expect(link.className).toContain("after:absolute after:inset-0 after:z-10");
    // Stretched to the nearest positioned ancestor, which has to be the card.
    let box = link.parentElement!;
    while (!/(^|\s)relative(\s|$)/.test(box.className)) box = box.parentElement!;
    expect(box).toBe(container.firstElementChild);
    expect(screen.getByRole("button").className).toContain("z-20");
  });

  it("reads the name before the button that adds it", () => {
    render(<RegionCard region={cusco} nowMonth={11} />);
    const after = screen.getByRole("link").compareDocumentPosition(screen.getByRole("button"));
    expect(after & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("keeps the season badge readable on any photo", () => {
    render(<RegionCard region={cusco} nowMonth={11} />);
    const backing = screen.getByText("Wet season now").parentElement!;
    expect(backing.className.split(" ")).toEqual(expect.arrayContaining(["rounded-full", "bg-white"]));
  });

  it("adds to a trip from the button without opening the destination", () => {
    render(<RegionCard region={cusco} nowMonth={11} />);
    fireEvent.click(screen.getByRole("button", { name: "+ Add to trip" }));
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith(`/trips/${getSavedTrips()[0].id}?add=peru-cusco`);
  });
});

describe("a trip page", () => {
  const open = async () => {
    const trip = createTrip("Japan in July", { start: 7, stops: [["japan-tokyo", 1]] })!;
    const view = render(<TripView tripId={trip.id} />);
    await screen.findByRole("heading", { level: 1 });
    return view;
  };

  it("has the trip's name as its one main heading, renaming included", async () => {
    await open();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Japan in July" }));
    const name = screen.getByLabelText("Trip name");
    expect(screen.getByRole("heading", { level: 1 }).contains(name)).toBe(true);
    fireEvent.change(name, { target: { value: "Japan in August" } });
    fireEvent.keyDown(name, { key: "Enter" });
    expect(screen.getByRole("heading", { level: 1, name: "Japan in August" })).toBeTruthy();
  });

  it("leaves <main> to the layout", async () => {
    const { container } = await open();
    expect(container.querySelector("main")).toBeNull();
  });

  it("has a heading when there's no such trip", async () => {
    render(<TripView tripId="gone" />);
    expect(await screen.findByRole("heading", { level: 1, name: /couldn.t be found/ })).toBeTruthy();
  });
});
