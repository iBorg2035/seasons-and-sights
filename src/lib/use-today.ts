import { useMemo, useSyncExternalStore } from "react";
import { formatDay, monthOf, parseDay } from "@/lib/season";

// Tells React to re-read the date, so every component showing "today" or "now"
// moves on even with no other reason to re-render. React only re-renders a
// component if what it reads (the day, for useNowMonth the month, for useNow
// the minute) changed.
//
// It's told:
// - at midnight (a second past, so it's surely the new day), and at least once
//   a minute: timers don't run while the computer sleeps, so after a night
//   with the lid closed a midnight timer alone could fire hours late;
// - when the tab is shown, the window is focused, or the page comes back from
//   the back/forward cache;
// - when the visitor clicks or presses a key, before the page handles it, so
//   what they do (like locking in a trip's dates "from today") acts on
//   today's real date, never one the page hasn't moved on from yet.
//
// One timer and one set of listeners for the whole page, not one per
// component: when they fire, every component hears in the same task, and
// React redraws them together. (React also reads the date whenever it renders
// a component, so one that re-renders for another reason in the second after
// midnight can show the new day a moment before the rest.)
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

function notify() {
  for (const listener of [...listeners]) listener();
}

function rearm() {
  const now = new Date();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const wait = Math.min(midnight.getTime() - now.getTime() + 1000, 60_000);
  timer = setTimeout(() => {
    rearm();
    notify();
  }, wait);
}

const WINDOW_EVENTS = ["focus", "pageshow"] as const;
// Capture, so a click or key press is seen before anything on the page acts on it.
const DOCUMENT_EVENTS = ["visibilitychange", "pointerdown", "keydown"] as const;

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  if (listeners.size === 1) {
    rearm();
    for (const type of WINDOW_EVENTS) window.addEventListener(type, notify);
    for (const type of DOCUMENT_EVENTS) document.addEventListener(type, notify, true);
  }
  return () => {
    listeners.delete(onChange);
    if (listeners.size === 0) {
      clearTimeout(timer);
      timer = undefined;
      for (const type of WINDOW_EVENTS) window.removeEventListener(type, notify);
      for (const type of DOCUMENT_EVENTS) document.removeEventListener(type, notify, true);
    }
  };
}
const browserDay = () => formatDay(new Date());
const serverDay = () => null;
const browserMonth = () => monthOf(new Date());
const browserMinute = () => Math.floor(Date.now() / 60_000);
const serverMinute = () => null;

/**
 * Today in the visitor's own time zone, or null while the page is rendered on
 * the server and while the browser hydrates it.
 *
 * The server can't know the visitor's date: it runs on UTC, and a destination
 * page is regenerated only once a day. Dates worked out from "today" on the
 * server (the suggested stay) differed from the browser's, so React threw a
 * hydration error (#418) and redrew the page. Render a placeholder while this
 * is null: the server and the hydrating browser agree on it, and the browser
 * fills in its own date straight after. After a client-side navigation the
 * date is there from the first render.
 */
export function useToday(): Date | null {
  const day = useSyncExternalStore(subscribe, browserDay, serverDay);
  return useMemo(() => (day ? parseDay(day) : null), [day]);
}

/**
 * The visitor's own month, or `serverMonth` (the month the server rendered
 * as "now") while the page is server-rendered and hydrated, so both agree.
 * The server runs on UTC and regenerates a page at most once a day, so on the
 * first day of a month its page can still say last month; the browser
 * corrects it straight after hydrating.
 *
 * It reads the month rather than the day, so it only re-renders when the month
 * changes: not after hydrating in the server's month (which would draw every
 * destination card on the home page twice), and not at a midnight inside the
 * month.
 */
export function useNowMonth(serverMonth: number): number {
  return useSyncExternalStore(subscribe, browserMonth, () => serverMonth);
}

/**
 * The time now (Date.now()), or null while the page is rendered on the server
 * and while the browser hydrates it. The component is redrawn at least once a
 * minute (see above), so a label like "edited 5m ago" moves on by itself, at
 * most a minute late: Date.now() alone moves on only when something else
 * redraws the component.
 */
export function useNow(): number | null {
  // The minute only says when to redraw. The time itself is read fresh, not
  // rounded down to the minute, which could put a label a minute behind.
  const minute = useSyncExternalStore(subscribe, browserMinute, serverMinute);
  return minute === null ? null : Date.now();
}
