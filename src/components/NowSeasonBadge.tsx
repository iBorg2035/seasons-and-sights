"use client";

import type { Season } from "@/types";
import { SeasonBadge } from "@/components/SeasonBadge";
import { useNowMonth } from "@/lib/use-today";

/**
 * A destination's season in the visitor's current month, marked "now". The
 * page is rendered on the server, which can still be in last month (see
 * useNowMonth), so the browser picks the visitor's own month once it can.
 * Takes the twelve seasons, January first, rather than the whole region, to
 * keep what's sent to the browser small.
 */
export function NowSeasonBadge({
  seasons,
  serverMonth,
}: {
  seasons: readonly Season[];
  serverMonth: number;
}) {
  const month = useNowMonth(serverMonth);
  return <SeasonBadge season={seasons[month - 1]} suffix="now" />;
}
