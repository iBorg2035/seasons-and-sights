import { useState } from "react";
import type { DayStamp } from "@/lib/saved-trips";

/**
 * A form's day. It starts on `defaultDay`, and moves on with it while
 * `follow` is set. The journal sets it while its default is today and the form
 * is idle, so a form left open overnight during a trip offers the new day
 * rather than yesterday, and never jumps anywhere else: back to a trip's first
 * day at the midnight it ends, say.
 *
 * It stays put once the visitor picks another day. While `follow` isn't set
 * (an entry being edited or partly typed) it stays put too, then catches up
 * when it's set again, if it's still on the default it last followed: the
 * entry keeps the day it was started on, and the next one gets the new day.
 */
export function useFollowingDay(defaultDay: DayStamp, follow: boolean) {
  const [day, setDay] = useState(defaultDay);
  // The default the form last followed. Checked while rendering, so the form
  // never shows the old day beside the new default.
  const [followed, setFollowed] = useState(defaultDay);
  if (follow && defaultDay !== followed) {
    setFollowed(defaultDay);
    if (day === followed) setDay(defaultDay);
  }
  return [day, setDay] as const;
}
