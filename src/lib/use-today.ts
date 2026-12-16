import { useMemo, useSyncExternalStore } from "react";
import { formatDay, monthOf, parseDay } from "@/lib/season";

// The date is read on every render, so there's nothing to subscribe to. A page
// left open past midnight picks up the new day on its next render.
const subscribe = () => () => {};
const browserDay = () => formatDay(new Date());
const serverDay = () => null;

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
 * The server runs on UTC and regenerates a destination page once a day, so on
 * the first day of a month its page can still say last month; the browser
 * corrects it straight after hydrating.
 */
export function useNowMonth(serverMonth: number): number {
  const today = useToday();
  return today ? monthOf(today) : serverMonth;
}
