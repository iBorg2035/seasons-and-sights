// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { act, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { createTrip } from "@/lib/saved-trips";
import TripsPage from "@/app/trips/page";
import { CalendarView } from "@/components/CalendarView";

// Bug: /trips and /calendar said there were no trips ("Start your first
// trip", "No trips to show on the calendar yet") until they had read the
// saved trips. The server can't see them, so that went out in every page's
// HTML, and it showed for a moment on the way in from another page too: it
// flashed up for everyone who has trips.

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  usePathname: () => "/trips",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/contexts/auth-context", () => ({
  useAuth: () => ({ user: null }),
  useOptionalAuth: () => ({ user: null }),
}));

let root: Root | undefined;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = undefined;
  document.body.innerHTML = "";
  localStorage.clear();
});

/**
 * Notes every piece of text that goes on to the page from now on, including
 * text replaced straight away: what's taken off, and text as it was before
 * it changed. `stop` returns it all.
 */
function watch(container: HTMLElement) {
  const shown: string[] = [container.textContent ?? ""];
  const note = (records: MutationRecord[]) => {
    for (const record of records) {
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        shown.push(node.textContent ?? "");
      }
      if (record.oldValue !== null) shown.push(record.oldValue);
    }
  };
  const observer = new MutationObserver(note);
  observer.observe(container, {
    childList: true,
    subtree: true,
    characterData: true,
    characterDataOldValue: true,
  });
  return {
    stop() {
      note(observer.takeRecords());
      observer.disconnect();
      return shown.join("\n");
    },
  };
}

/** Renders `ui` as the server does, then hydrates it in the browser. */
async function serveThenHydrate(ui: ReactElement) {
  const html = renderToString(ui);
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  const watching = watch(container);
  const recoverable: unknown[] = [];
  await act(async () => {
    root = hydrateRoot(container, ui, {
      onRecoverableError: (error) => recoverable.push(error),
    });
  });
  return { html, container, shown: watching.stop(), recoverable };
}

/**
 * Renders `ui` in the browser alone, as when the visitor comes from another
 * page of the site: no server HTML, and today's date known from the start.
 */
async function openFromAnotherPage(ui: ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  const watching = watch(container);
  await act(async () => {
    root = createRoot(container);
    root.render(ui);
  });
  return { container, shown: watching.stop() };
}

describe.each([
  ["/trips", () => <TripsPage />, "Start your first trip"],
  ["/calendar", () => <CalendarView />, "No trips to show on the calendar yet."],
])("%s before it has read the saved trips", (_, page, noTrips) => {
  it("doesn't say there are none, on the server or while it hydrates", async () => {
    createTrip("Andes", { start: 10, stops: [["peru-cusco", 1]] });
    const { html, container, shown, recoverable } = await serveThenHydrate(page());

    expect(html).toContain("Loading your trips");
    expect(html).not.toContain(noTrips);
    expect(shown).not.toContain(noTrips);
    expect(container.textContent).toContain("Andes");
    expect(container.textContent).not.toContain("Loading your trips");
    expect(recoverable).toEqual([]);
  });

  it("doesn't say there are none on the way in from another page", async () => {
    createTrip("Andes", { start: 10, stops: [["peru-cusco", 1]] });
    const { container, shown } = await openFromAnotherPage(page());

    expect(shown).not.toContain(noTrips);
    expect(container.textContent).toContain("Andes");
  });

  it("says there are none once it has read that there are none", async () => {
    const { container, recoverable } = await serveThenHydrate(page());

    expect(container.textContent).toContain(noTrips);
    expect(container.textContent).not.toContain("Loading your trips");
    expect(recoverable).toEqual([]);
  });
});
