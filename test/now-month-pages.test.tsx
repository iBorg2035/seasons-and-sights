// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { act, useLayoutEffect, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot, type Root } from "react-dom/client";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { REGIONS_SLIM, getSlimRegion } from "@/data/regions-slim";
import { MONTH_NAMES, climateForMonth, monthOf, seasonFitScore } from "@/lib/season";
import { useNowMonth, useToday } from "@/lib/use-today";
import { ExploreGrid } from "@/components/ExploreGrid";
import { WhenToGoView } from "@/components/WhenToGoView";
import { WhereCanIGoView } from "@/components/WhereCanIGoView";
import { SurpriseView } from "@/components/SurpriseView";
import { CompareView } from "@/components/CompareView";
import { FestivalsView } from "@/components/FestivalsView";
import { CountryDryMonths } from "@/components/CountryDryMonths";
import { CountryDestinations } from "@/components/CountryDestinations";
import { RegionCard, cardRegion } from "@/components/RegionCard";

// Bug: these pages took "now" from the server. The home page, /when-to-go and
// /where-can-i-go were built once per deploy, so they kept the deploy's month,
// and the home page and /when-to-go hit a hydration error once the visitor's
// month was a different one. /surprise, /compare, /festivals and the country
// pages are regenerated daily, so on the first day of a month they could
// still show the previous one, and the country pages' strip and cards were
// never corrected in the browser.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
// Leaflet can't run here, and the map isn't what's under test.
vi.mock("@/components/WorldMap", () => ({ WorldMap: () => null }));

// Rendered by the server on October 31; opened by the visitor on November 1.
// Cusco is in shoulder season in October and wet season in November.
const SERVER_NOW = new Date(2026, 9, 31, 20, 0);
const VISITOR_NOW = new Date(2026, 10, 1, 9, 0);
const SERVER_MONTH = 10;
const cusco = getSlimRegion("peru-cusco")!;
const MONTHS: readonly string[] = MONTH_NAMES;

let hydrated: Root | undefined;

// React's act() calls Math.random once, the first time it waits for a task (to
// reach Node's setImmediate). Get that out of the way before any test, so the
// tests that count Math.random calls, one per /surprise roll, count only the
// page's, whatever order the tests run in.
beforeAll(async () => {
  await act(async () => {});
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  // Testing Library only unmounts what it rendered.
  if (hydrated) act(() => hydrated!.unmount());
  hydrated = undefined;
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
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

/** The month a page with month buttons shows: the pressed one. */
function pressedMonth(root: ParentNode): string | undefined {
  return [...root.querySelectorAll('button[aria-pressed="true"]')]
    .map((button) => button.textContent ?? "")
    .find((label) => MONTHS.includes(label));
}

/** The month a page with a month dropdown shows. */
function selectedMonth(root: ParentNode): string | undefined {
  const select = root.querySelector("select")!;
  return MONTHS[Number(select.value) - 1];
}

function clickMonth(root: HTMLElement, month: string) {
  fireEvent.click(within(root).getByRole("button", { name: month }));
}

function chooseMonth(root: HTMLElement, month: string) {
  fireEvent.change(root.querySelector("select")!, {
    target: { value: String(MONTHS.indexOf(month) + 1) },
  });
}

/** A destination's card, found by the link inside it. */
function cardOf(root: ParentNode, regionId: string): Element {
  return root.querySelector(`a[href="/regions/${regionId}"]`)!.closest(".group")!;
}

/** The season badge on a destination's card, e.g. "Wet season now". */
function cardBadge(root: ParentNode, regionId: string): string | undefined {
  const card = cardOf(root, regionId);
  return [...card.querySelectorAll("span")]
    .map((span) => span.textContent ?? "")
    .find((text) => /^(Dry|Shoulder|Wet) season( now)?$/.test(text));
}

/** The month a destination card's season strip outlines. */
function cardStripMonth(root: ParentNode, regionId: string): string | undefined {
  const card = cardOf(root, regionId);
  return card.querySelector(".ring-2")?.getAttribute("title")?.split(":")[0];
}

const PAGES_WITH_A_MONTH_PICKER = [
  {
    page: "the home page",
    ui: () => <ExploreGrid serverMonth={SERVER_MONTH} />,
    shown: selectedMonth,
    pick: chooseMonth,
  },
  {
    page: "/when-to-go",
    ui: () => <WhenToGoView serverMonth={SERVER_MONTH} />,
    shown: pressedMonth,
    pick: clickMonth,
  },
  {
    page: "/where-can-i-go",
    ui: () => <WhereCanIGoView serverMonth={SERVER_MONTH} />,
    shown: selectedMonth,
    pick: chooseMonth,
  },
  {
    page: "/surprise",
    ui: () => <SurpriseView serverMonth={SERVER_MONTH} />,
    shown: pressedMonth,
    pick: clickMonth,
  },
  {
    page: "/compare",
    ui: () => <CompareView serverMonth={SERVER_MONTH} />,
    shown: pressedMonth,
    pick: clickMonth,
  },
];

// The home page and /when-to-go render a card for every destination, which
// is slow under a full parallel run.
describe("a page opened in a new month", { timeout: 30_000 }, () => {
  describe.each(PAGES_WITH_A_MONTH_PICKER)("$page", ({ ui, shown, pick }) => {
    it("opens on the visitor's month, with no hydration error", async () => {
      const { serverDoc, container, recoverable } = await serveThenHydrate(ui());
      // The server's HTML keeps its own month, for crawlers and visitors
      // without JavaScript.
      expect(shown(serverDoc)).toBe("Oct");
      expect(recoverable).toEqual([]);
      expect(shown(container)).toBe("Nov");
    });

    it("keeps a month the visitor picks", async () => {
      const { container } = await serveThenHydrate(ui());
      pick(container, "Jul");
      expect(shown(container)).toBe("Jul");
    });
  });

  it("the home page: says (now) and puts the cards' now badges on the visitor's month", async () => {
    const nowOption = (root: ParentNode) =>
      [...root.querySelectorAll("option")]
        .map((option) => option.textContent)
        .find((text) => text?.endsWith("(now)"));
    const { serverDoc, container } = await serveThenHydrate(
      <ExploreGrid serverMonth={SERVER_MONTH} />
    );
    expect(nowOption(serverDoc)).toBe("October (now)");
    expect(cardBadge(serverDoc, cusco.id)).toBe("Shoulder season now");
    expect(nowOption(container)).toBe("November (now)");
    expect(cardBadge(container, cusco.id)).toBe("Wet season now");
    expect(cardStripMonth(container, cusco.id)).toBe("Nov");

    // A picked month isn't "now", and "now" stays on the visitor's month.
    chooseMonth(container, "Jul");
    expect(nowOption(container)).toBe("November (now)");
    expect(cardBadge(container, cusco.id)).toBe("Dry season");
  });

  it("/when-to-go: puts the cards' now badges on the visitor's month", async () => {
    const { serverDoc, container } = await serveThenHydrate(
      <WhenToGoView serverMonth={SERVER_MONTH} />
    );
    expect(cardBadge(serverDoc, cusco.id)).toBe("Shoulder season now");
    expect(cardBadge(container, cusco.id)).toBe("Wet season now");
  });

  it("/festivals: marks the visitor's month as this month", async () => {
    // The section tagged "this month", and the month button picked out in teal.
    const thisMonth = (root: ParentNode) => ({
      section: [...root.querySelectorAll("h2")]
        .find((h2) => h2.querySelector("span")?.textContent === "this month")
        ?.firstChild?.textContent,
      button: [...root.querySelectorAll("button")].find((button) =>
        button.classList.contains("text-teal-700")
      )?.textContent,
    });
    const { serverDoc, container, recoverable } = await serveThenHydrate(
      <FestivalsView serverMonth={SERVER_MONTH} />
    );
    expect(thisMonth(serverDoc)).toEqual({ section: "October", button: "Oct" });
    expect(recoverable).toEqual([]);
    expect(thisMonth(container)).toEqual({ section: "November", button: "Nov" });
  });

  it("a country page: outlines the visitor's month in the dry-months strip", async () => {
    const current = (root: ParentNode) =>
      root.querySelector('[aria-current="date"]')?.getAttribute("aria-label");
    const counts = [0, 0, 1, 1, 2, 2, 3, 3, 2, 2, 1, 0];
    const { serverDoc, container, recoverable } = await serveThenHydrate(
      <CountryDryMonths counts={counts} total={3} serverMonth={SERVER_MONTH} />
    );
    expect(current(serverDoc)).toBe("Oct: 2 of 3 dry");
    expect(recoverable).toEqual([]);
    expect(current(container)).toBe("Nov: 1 of 3 dry");
  });

  it("a country page: shows each destination's season in the visitor's month", async () => {
    const { serverDoc, container, recoverable } = await serveThenHydrate(
      <CountryDestinations regions={[cardRegion(cusco)]} serverMonth={SERVER_MONTH} />
    );
    expect(cardBadge(serverDoc, cusco.id)).toBe("Shoulder season now");
    expect(cardStripMonth(serverDoc, cusco.id)).toBe("Oct");
    expect(recoverable).toEqual([]);
    expect(cardBadge(container, cusco.id)).toBe("Wet season now");
    expect(cardStripMonth(container, cusco.id)).toBe("Nov");
  });

  // Review finding: the cards' regions are sent to the browser, and whole
  // regions carried the country facts and climate blurbs the cards never show.
  it("a country page: sends the browser only what its cards show", () => {
    expect(Object.keys(cardRegion(cusco)).sort()).toEqual([
      "continent",
      "country",
      "id",
      "months",
      "name",
      "photo",
    ]);
  });

  // Review question: why send each month's climate note? The card's season
  // strip shows it when you hover a month, so it has to stay.
  it("a country page: keeps the month notes its cards show on hover", () => {
    const month = MONTHS.findIndex((_, i) => climateForMonth(cusco, i + 1).note) + 1;
    expect(month).toBeGreaterThan(0);
    const { container } = render(<RegionCard region={cardRegion(cusco)} nowMonth={11} />);
    const titles = [...container.querySelectorAll("[title]")].map((el) => el.getAttribute("title"));
    expect(titles).toContain(`${MONTHS[month - 1]}: ${climateForMonth(cusco, month).note}`);
  });

  // Review finding: the pick was rolled for the server's month on hydrating,
  // then replaced by one for the visitor's a moment later.
  it("/surprise: rolls its first pick once, for the visitor's month", async () => {
    // Each roll calls Math.random once.
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    const { container } = await serveThenHydrate(<SurpriseView serverMonth={SERVER_MONTH} />);
    expect(random).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("In November, go to…");
    const pick = REGIONS_SLIM.find((r) => r.name === container.querySelector("h2")!.textContent)!;
    expect(climateForMonth(pick, 11).season).toBe("dry");
  });
});

describe("/surprise left open into a new month", () => {
  beforeEach(() => {
    // Midnight is a timer: fake it as well as the clock.
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(2026, 9, 31, 23, 59, 30)); // 30 seconds before November
  });

  /** What /surprise rolls from in a month: what's dry, of what suits it. */
  function pool(month: number) {
    const suits = REGIONS_SLIM.filter((r) => seasonFitScore(r, month) >= 60).sort(
      (a, b) => seasonFitScore(b, month) - seasonFitScore(a, month)
    );
    const dry = suits.filter((r) => climateForMonth(r, month).season === "dry");
    return dry.length ? dry : suits;
  }
  const october = pool(10);
  const november = pool(11);
  /** Makes every roll land at the October pool's `i`-th destination. */
  const rollTo = (i: number) =>
    vi.spyOn(Math, "random").mockReturnValue((i + 0.5) / october.length);
  const pickName = (container: HTMLElement) => container.querySelector("h2")!.textContent;
  async function passMidnight() {
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
  }

  // Review finding: with no month picked, the pick changed at midnight on the
  // 1st, under someone reading it.
  it("keeps its pick at midnight if it still suits the new month", async () => {
    const i = october.findIndex((r) => november.includes(r));
    expect(i).toBeGreaterThanOrEqual(0);
    const random = rollTo(i);
    const { container } = render(<SurpriseView serverMonth={10} />);
    expect(container.textContent).toContain("In October, go to…");
    expect(pickName(container)).toBe(october[i].name);

    await passMidnight();
    expect(container.textContent).toContain("In November, go to…");
    expect(pickName(container)).toBe(october[i].name);
    expect(random).toHaveBeenCalledTimes(1);
  });

  it("rolls again at midnight if the pick doesn't suit the new month", async () => {
    const j = october.findIndex((r) => !november.includes(r));
    expect(j).toBeGreaterThanOrEqual(0);
    const random = rollTo(j);
    const { container } = render(<SurpriseView serverMonth={10} />);
    expect(pickName(container)).toBe(october[j].name);

    await passMidnight();
    expect(container.textContent).toContain("In November, go to…");
    expect(random).toHaveBeenCalledTimes(2);
    expect(november.map((r) => r.name)).toContain(pickName(container));
  });

  it("still rolls again when the visitor shuffles", async () => {
    const i = october.findIndex((r) => november.includes(r));
    const random = rollTo(i);
    const { container, getByRole } = render(<SurpriseView serverMonth={10} />);
    await passMidnight();
    expect(random).toHaveBeenCalledTimes(1);

    fireEvent.click(getByRole("button", { name: /surprise me/i }));
    expect(random).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("In November, go to…");
  });
});

describe("useToday", () => {
  // Review finding: after a night asleep, a page could show yesterday for
  // hours: timers don't run while the computer sleeps, and the tab being shown
  // again was the only other cue to look at the date.
  it.each([
    ["the window is focused", () => window.dispatchEvent(new Event("focus"))],
    ["the page comes back from the back/forward cache", () => window.dispatchEvent(new Event("pageshow"))],
    ["the tab is shown", () => document.dispatchEvent(new Event("visibilitychange"))],
    ["the visitor clicks", () => fireEvent.pointerDown(document.body)],
    ["the visitor presses a key", () => fireEvent.keyDown(document.body)],
  ])("re-reads the date when %s", (_, cue) => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(2026, 9, 31, 22, 0));
    function Today() {
      const today = useToday();
      return <span>{today ? `${monthOf(today)}/${today.getDate()}` : "?"}</span>;
    }
    const { container } = render(<Today />);
    expect(container.textContent).toBe("10/31");

    // Asleep overnight: the clock moves on, no timer runs.
    vi.setSystemTime(new Date(2026, 10, 1, 7, 0));
    expect(container.textContent).toBe("10/31");
    act(() => cue());
    expect(container.textContent).toBe("11/1");
  });
});

describe("useNowMonth", () => {
  // Review finding: useToday and useNowMonth each kept their own midnight
  // timer, so at the start of a month one component could move on a render
  // before another on the same page.
  it("moves on at midnight in the same render as useToday, everywhere on the page", async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(2026, 9, 31, 23, 59, 30)); // 30 seconds before November
    const painted: string[] = [];
    function Day() {
      const today = useToday();
      useLayoutEffect(() => {
        painted.push(document.body.textContent ?? "");
      });
      return <span>day {today ? monthOf(today) : "?"} </span>;
    }
    function Month() {
      const month = useNowMonth(10);
      useLayoutEffect(() => {
        painted.push(document.body.textContent ?? "");
      });
      return <span>month {month}</span>;
    }
    const { container } = render(
      <>
        <Day />
        <Month />
      </>
    );
    expect(container.textContent).toBe("day 10 month 10");

    // Outside act, like the browser: each timer fires as its own task, and
    // React renders what it was told before the next one runs.
    const env = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const actEnvironment = env.IS_REACT_ACT_ENVIRONMENT;
    env.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      await vi.advanceTimersByTimeAsync(60_000);
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }
    await act(async () => {});
    expect(container.textContent).toBe("day 11 month 11");
    // When the timer fires, never one month on screen next to the other.
    expect(painted.filter((text) => text.includes("10") && text.includes("11"))).toEqual([]);
  });

  // Review finding: it re-rendered after every hydration, even in the
  // server's month, which drew every card on the home page twice.
  it("doesn't render again after hydrating in the server's month", async () => {
    let renders = 0;
    function NowMonth() {
      renders++;
      return <span>{useNowMonth(11)}</span>;
    }
    const { container, recoverable } = await serveThenHydrate(<NowMonth />);
    expect(recoverable).toEqual([]);
    expect(container.textContent).toBe("11");
    // Once on the server, once hydrating.
    expect(renders).toBe(2);
  });
});

describe("RegionCard", () => {
  it("takes now from its nowMonth prop, never the clock", () => {
    vi.setSystemTime(new Date(2026, 2, 15)); // March, to tell the two apart
    const { unmount } = render(<RegionCard region={cusco} nowMonth={11} />);
    expect(cardBadge(document, cusco.id)).toBe("Wet season now");
    expect(cardStripMonth(document, cusco.id)).toBe("Nov");
    unmount();

    render(<RegionCard region={cusco} month={10} nowMonth={11} />);
    expect(cardBadge(document, cusco.id)).toBe("Shoulder season");
  });
});
