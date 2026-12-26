// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { createTrip } from "@/lib/saved-trips";
import { useObservedHeight } from "@/lib/use-observed-height";

/**
 * Regressions from the full-site bug check:
 *
 * 1. Both the site header and the trip's own bar were `sticky top-0`, and the
 *    header (z-[1000]) won. Scroll a trip and its first row — Unsaved, Save,
 *    Discard, Share, ⋯ — slid underneath it; a click aimed at Save landed on
 *    the header's Calendar link instead.
 * 2. On a 390px phone the trip bar's actions sat in one unwrappable row: the
 *    trip name shrank to nothing and ⋯ (Duplicate, Delete) was off-screen.
 *    The home page's region filter did the same, at 610px wide.
 *
 * jsdom has no layout, so heights are stubbed: what's under test is that the
 * bar is pinned at the header's measured height, and that nothing is laid
 * out in a row that can't wrap.
 */

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => "/trips/x",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/contexts/auth-context", () => ({
  useAuth: () => ({ user: null }),
  useOptionalAuth: () => ({ user: null }),
}));
vi.mock("@/components/RouteMap", () => ({ RouteMap: () => null }));
vi.mock("@/components/WorldMap", () => ({ WorldMap: () => null }));

const { TripView } = await import("@/components/TripView");
const { ExploreGrid } = await import("@/components/ExploreGrid");

const HEIGHTS = { header: 57, bar: 92 };

function rect(height: number): DOMRect {
  return { height, width: 0, top: 0, left: 0, right: 0, bottom: height, x: 0, y: 0, toJSON: () => ({}) };
}

/** Lets a test change a height and tell the observers, as a re-wrap would. */
const observers = new Set<() => void>();
class FakeResizeObserver {
  private cb: () => void;
  constructor(cb: () => void) {
    this.cb = cb;
  }
  observe() {
    observers.add(this.cb);
  }
  disconnect() {
    observers.delete(this.cb);
  }
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("fetch", () => Promise.reject(new Error("no network in test")));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-site-header")) return rect(HEIGHTS.header);
    if (this.hasAttribute("data-trip-bar")) return rect(HEIGHTS.bar);
    return rect(0);
  });
  const header = document.createElement("header");
  header.setAttribute("data-site-header", "");
  document.body.prepend(header);
});

afterEach(() => {
  cleanup();
  document.querySelector("[data-site-header]")?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  observers.clear();
  localStorage.clear();
  HEIGHTS.header = 57;
  HEIGHTS.bar = 92;
});

async function renderTrip() {
  const trip = createTrip("Long weekend in Kyoto", { stops: [["japan-kyoto", 1]] })!;
  const view = render(<TripView tripId={trip.id} />);
  await screen.findByRole("button", { name: "More actions" });
  return { trip, ...view };
}

describe("the trip's sticky bar", () => {
  it("is pinned below the site header, at the header's height", async () => {
    const { container } = await renderTrip();
    const bar = container.querySelector<HTMLElement>("[data-trip-bar]")!;
    await waitFor(() => expect(bar.style.top).toBe("57px"));
  });

  it("follows the header when it wraps to another height", async () => {
    const { container } = await renderTrip();
    const bar = container.querySelector<HTMLElement>("[data-trip-bar]")!;
    await waitFor(() => expect(bar.style.top).toBe("57px"));
    HEIGHTS.header = 104;
    act(() => observers.forEach((cb) => cb()));
    expect(bar.style.top).toBe("104px");
  });

  it("lands section links just below both bars", async () => {
    const { container } = await renderTrip();
    const root = container.firstElementChild as HTMLElement;
    await waitFor(() =>
      expect(root.style.getPropertyValue("--trip-sticky-offset")).toBe(`${57 + 92 + 8}px`)
    );
    const route = container.querySelector("#route")!;
    expect(route.className).toContain("scroll-mt-[var(--trip-sticky-offset,8rem)]");
  });
});

describe("the trip's bar on a phone", () => {
  it("can wrap its actions onto their own line instead of off the screen", async () => {
    const { container } = await renderTrip();
    const name = screen.getByRole("button", { name: "Long weekend in Kyoto" });
    const row = name.closest("h1")!.parentElement!;
    expect(row.className).toMatch(/\bflex-wrap\b/);
    const actions = screen.getByRole("button", { name: "More actions" }).closest("div.relative")!
      .parentElement!;
    expect(actions.className).toMatch(/\bflex-wrap\b/);
    expect(actions.className).toMatch(/\bw-full\b/);
    expect(container.querySelector("[data-trip-bar]")).toBeTruthy();
  });

  it("keeps rename and discard reachable from ⋯ when their buttons are hidden", async () => {
    await renderTrip();
    const rename = screen.getByRole("button", { name: "Rename" });
    expect(rename.className.split(" ")).toEqual(expect.arrayContaining(["hidden", "sm:inline-block"]));
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    const item = screen.getByRole("button", { name: "Rename trip" });
    expect(item.className).toMatch(/\bsm:hidden\b/);
    fireEvent.click(item);
    expect(screen.getByRole("textbox", { name: "Trip name" })).toBeTruthy();
  });
});

describe("the home page's region filter", () => {
  it("wraps inside its box instead of widening the page", () => {
    render(<ExploreGrid serverMonth={1} />);
    const all = screen.getByRole("button", { name: "All" });
    const group = all.parentElement!;
    expect(group.className).toMatch(/\bflex-wrap\b/);
    expect(group.className).toMatch(/\bmax-w-full\b/);
  });
});

describe("useObservedHeight", () => {
  it("reports 0 until there is something to measure, then the height", () => {
    const el = document.createElement("div");
    el.setAttribute("data-site-header", "");
    let target: HTMLElement | null = null;
    const { result, rerender } = renderHook(({ dep }) => useObservedHeight(() => target, [dep]), {
      initialProps: { dep: 0 },
    });
    expect(result.current).toBe(0);
    target = el;
    rerender({ dep: 1 });
    expect(result.current).toBe(57);
  });
});
