import { useMemo, useSyncExternalStore } from "react";
import { formatDay, monthOf, parseDay } from "@/lib/season";

// Tells React to re-read the date at the visitor's next midnight, and when the
// tab comes back into view (timers in background tabs can run late), so every
// component showing "today" or "now" moves on together, even with no other
// reason to re-render. React only re-renders a component if what it reads
// (the day, or for useNowMonth the month) actually changed.
function subscribe(onChange: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const untilMidnight = () => {
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    timer = setTimeout(() => {
      onChange();
      untilMidnight();
    }, midnight.getTime() - now.getTime() + 1000);
  };
  untilMidnight();
  document.addEventListener("visibilitychange", onChange);
  return () => {
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onChange);
  };
}
const browserDay = () => formatDay(new Date());
const serverDay = () => null;
const browserMonth = () => monthOf(new Date());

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
