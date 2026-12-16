"use client";

import { RegionCard, type CardRegion } from "@/components/RegionCard";
import { useNowMonth } from "@/lib/use-today";

/**
 * A country page's destination cards, each showing its season in the
 * visitor's current month. A client component so that month is the
 * visitor's, not the server's (see useNowMonth). Its regions are sent to the
 * browser, so give it only what the cards show (see cardRegion).
 */
export function CountryDestinations({
  regions,
  serverMonth,
}: {
  regions: readonly CardRegion[];
  /** The month the server rendered as "now". */
  serverMonth: number;
}) {
  const nowMonth = useNowMonth(serverMonth);
  return (
    <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
      {regions.map((region) => (
        <RegionCard key={region.id} region={region} nowMonth={nowMonth} />
      ))}
    </div>
  );
}
