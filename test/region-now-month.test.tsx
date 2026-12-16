// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { act, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot, type Root } from "react-dom/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { getRegion } from "@/data/regions";
import { climateForMonth } from "@/lib/season";
import { RegionPlanner } from "@/components/RegionPlanner";
import { NowSeasonBadge } from "@/components/NowSeasonBadge";

// Bug: a destination page took "now" from the server, which runs on UTC and
// regenerates each page once a day. On the first day of a month the page
// could still be last month's: its season badge, the season calendar's "now"
// marker and the month the calendar opened on all stayed on the old month.

// Cusco is in shoulder season in October and wet season in November.
const cusco = getRegion("peru-cusco")!;
const seasons = Array.from({ length: 12 }, (_, i) => climateForMonth(cusco, i + 1).season);
// Rendered by the server on October 31; opened by the visitor on November 1.
const SERVER_NOW = new Date(2026, 9, 31, 20, 0);
const VISITOR_NOW = new Date(2026, 10, 1, 9, 0);
const plannerProps = {
  region: cusco,
  serverMonth: 10,
  weatherSlot: null,
  mapSlot: null,
  sightsSlot: null,
};

let hydrated: Root | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // The climate chart loads its data from /api/climate: keep it loading, so
  // nothing updates after a test ends.
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
});

afterEach(() => {
  // Testing Library only unmounts what it rendered.
  if (hydrated) act(() => hydrated!.unmount());
  hydrated = undefined;
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

/** Renders `ui` as the server did on SERVER_NOW, then hydrates it on VISITOR_NOW. */
async function serveThenHydrate(ui: ReactElement) {
  vi.setSystemTime(SERVER_NOW);
  const html = renderToString(ui);
  vi.setSystemTime(VISITOR_NOW);
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  const recoverable: unknown[] = [];
  await act(async () => {
    hydrated = hydrateRoot(container, ui, {
      onRecoverableError: (error) => recoverable.push(error),
    });
  });
  const serverDoc = new DOMParser().parseFromString(html, "text/html");
  return { serverDoc, container, recoverable };
}

// The season calendar's month columns: the selected month's button is
// pressed, and the current month has "now" under its label.
function calendar(root: ParentNode) {
  const section = [...root.querySelectorAll("h2")]
    .find((h) => h.textContent === "Season calendar")!
    .closest("section")!;
  const columns = [...section.querySelectorAll("button[aria-pressed]")].map(
    (button) => button.parentElement!
  );
  const label = (column: Element) => column.children[1].textContent;
  return {
    now: columns.filter((c) => c.lastElementChild?.textContent === "now").map(label),
    selected: columns
      .filter((c) => c.querySelector('[aria-pressed="true"]'))
      .map(label),
    panel: section.querySelector(".bg-slate-50")!.textContent!,
  };
}

describe("a destination page opened in a new month", () => {
  it("opens the season calendar on the visitor's month and marks it now", async () => {
    const { serverDoc, container, recoverable } = await serveThenHydrate(
      <RegionPlanner {...plannerProps} />
    );

    // The server's page is still October's...
    expect(calendar(serverDoc).now).toEqual(["Oct"]);
    expect(calendar(serverDoc).selected).toEqual(["Oct"]);
    // ...and the browser moves it to November without a hydration error.
    expect(recoverable).toEqual([]);
    expect(calendar(container).now).toEqual(["Nov"]);
    expect(calendar(container).selected).toEqual(["Nov"]);
    expect(calendar(container).panel).toMatch(/^November:\s*Wet season now/);
    expect(container.textContent).toContain("Dates set for November:");
  });

  it("keeps a month the visitor picked, with now still on their month", async () => {
    const { container } = await serveThenHydrate(<RegionPlanner {...plannerProps} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Jul:/ }));
    });

    expect(calendar(container).selected).toEqual(["Jul"]);
    expect(calendar(container).now).toEqual(["Nov"]);
    expect(calendar(container).panel).toMatch(/^July:\s*Dry season(?! now)/);
  });

  it("uses the visitor's month from the first render after a client-side navigation", () => {
    vi.setSystemTime(VISITOR_NOW);
    render(<RegionPlanner {...plannerProps} />);

    expect(calendar(document).now).toEqual(["Nov"]);
    expect(calendar(document).selected).toEqual(["Nov"]);
  });

  it("shows the visitor's month in the header's season badge", async () => {
    const { serverDoc, container, recoverable } = await serveThenHydrate(
      <NowSeasonBadge seasons={seasons} serverMonth={10} />
    );

    expect(serverDoc.body.textContent).toBe("Shoulder season now");
    expect(recoverable).toEqual([]);
    expect(container.textContent).toBe("Wet season now");
  });

  // Review finding: the calendar moved on at its next click, the header badge
  // never did, so an open tab could disagree about "now" after midnight.
  it("moves the header badge and the calendar on together at midnight", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(2026, 9, 31, 23, 59, 30)); // 30 seconds before November
    const badge = render(<NowSeasonBadge seasons={seasons} serverMonth={10} />);
    render(<RegionPlanner {...plannerProps} />);
    expect(badge.container.textContent).toBe("Shoulder season now");
    expect(calendar(document).now).toEqual(["Oct"]);

    // Nothing else happens on the page: midnight alone moves both on.
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(badge.container.textContent).toBe("Wet season now");
    expect(calendar(document).now).toEqual(["Nov"]);
    expect(calendar(document).selected).toEqual(["Nov"]);
  });
});
