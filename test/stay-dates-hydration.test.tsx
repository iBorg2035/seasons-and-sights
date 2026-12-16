// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot, type Root } from "react-dom/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getRegion } from "@/data/regions";
import { RegionPlanner } from "@/components/RegionPlanner";

// Bug: the destination page's "Stay here" card counted its suggested dates
// from "today" while the page was rendered on the server. The server runs on
// UTC and regenerates each page once a day, so in the evening in the Americas
// (or with a day-old page) its today wasn't the visitor's: the HTML said
// December 30 → January 14, the browser said December 29 → January 13, and
// React threw a hydration error (#418) and redrew the page.

const cusco = getRegion("peru-cusco")!;
const props = {
  region: cusco,
  initialMonth: 12,
  weatherSlot: null,
  mapSlot: null,
  sightsSlot: null,
};
// 4:30 AM UTC on Dec 16 is still 11:30 PM on Dec 15 in New York.
const SERVER_NOW = new Date(2026, 11, 16, 4, 30);
const VISITOR_NOW = new Date(2026, 11, 15, 23, 30);
const VISITOR_STAY = "December 29, 2026 → January 13, 2027 · 2 guests";

function serverHtmlAt(now: Date): string {
  vi.setSystemTime(now);
  return renderToString(<RegionPlanner {...props} />);
}

// The card under its "Stay here" heading, and its pulsing placeholder bar.
const stayCard = (root: ParentNode) =>
  [...root.querySelectorAll("h3")].find((h) => h.textContent === "Stay here")!
    .parentElement!;
const placeholder = (root: ParentNode) => stayCard(root).querySelector(".animate-pulse");

const bookingLink = (root: ParentNode) =>
  new URL(root.querySelector<HTMLAnchorElement>('a[href*="booking.com"]')!.href);

beforeEach(() => {
  // The climate chart loads its data from /api/climate: keep it loading, so
  // nothing updates after a test ends.
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
});

// Testing Library only unmounts what it rendered, so the hydrated root is
// unmounted here: also when an assertion fails partway through.
let hydrated: Root | undefined;

afterEach(() => {
  if (hydrated) act(() => hydrated!.unmount());
  hydrated = undefined;
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("the Stay here card on a destination page", () => {
  it("hydrates without a mismatch when the server's day isn't the visitor's", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const html = serverHtmlAt(SERVER_NOW);

    vi.setSystemTime(VISITOR_NOW);
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.append(container);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const recoverable: unknown[] = [];
    await act(async () => {
      hydrated = hydrateRoot(container, <RegionPlanner {...props} />, {
        onRecoverableError: (error) => recoverable.push(error),
      });
    });

    expect(recoverable).toEqual([]);
    expect(consoleError.mock.calls.flat().join(" ")).not.toMatch(/hydrat|didn't match/i);
    // The browser's own dates, in the text and in the Booking.com search.
    expect(container.textContent).toContain(VISITOR_STAY);
    expect(bookingLink(container).searchParams.get("checkin")).toBe("2026-12-29");
    expect(bookingLink(container).searchParams.get("checkout")).toBe("2027-01-13");
    expect(placeholder(container)).toBeNull();

    // Picking another month after hydrating still moves the dates.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Jul(y)?:/ }));
    });
    expect(container.textContent).toContain("July 10, 2027 → July 25, 2027 · 2 guests");
  });

  it("leaves the dates out of the server's HTML, with a Booking.com link that still works", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const doc = new DOMParser().parseFromString(serverHtmlAt(SERVER_NOW), "text/html");

    expect(doc.body.textContent).not.toMatch(/December 30, 2026|January 14, 2027/);
    expect(doc.body.textContent).toContain("Dates set for December:");
    expect(placeholder(doc)).toBeTruthy();
    // Without dates rather than with the server's: usable before the scripts load.
    const link = bookingLink(doc);
    expect(link.searchParams.get("ss")).toBe("Cusco, Peru");
    expect(link.searchParams.has("checkin")).toBe(false);
    expect(link.searchParams.has("checkout")).toBe(false);
  });

  it("shows the dates from the first render after a client-side navigation", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(VISITOR_NOW);
    render(<RegionPlanner {...props} />);

    expect(screen.getByText(VISITOR_STAY)).toBeTruthy();
    expect(placeholder(document)).toBeNull();
  });
});
