import Link from "next/link";
import type { Region } from "@/types";
import { SeasonBadge } from "@/components/SeasonBadge";
import { SeasonStrip } from "@/components/SeasonStrip";
import { DestinationImage } from "@/components/DestinationImage";
import { AddToTripButton } from "@/components/AddToTripButton";
import { bestMonths, climateForMonth, type ClimateRegion } from "@/lib/season";

/** What a card shows of a destination. */
export type CardRegion = Pick<Region, "id" | "name" | "country" | "continent" | "photo"> &
  ClimateRegion;

/**
 * Just the fields a card shows, for a server page to hand to a client
 * component: whatever it passes is sent to the browser.
 */
export function cardRegion({ id, name, country, continent, photo, months }: Region): CardRegion {
  return { id, name, country, continent, photo, months };
}

export function RegionCard({
  region,
  month,
  nowMonth,
}: {
  region: CardRegion;
  /** 1-based month the badge/strip should reflect. Defaults to `nowMonth`. */
  month?: number;
  /**
   * The visitor's current month, from useNowMonth in the client component
   * rendering the card. The card doesn't read the clock itself: on a static or
   * regenerated page that would be the server's month, not the visitor's.
   */
  nowMonth: number;
}) {
  const activeMonth = month ?? nowMonth;
  const isNow = activeMonth === nowMonth;
  const { season } = climateForMonth(region, activeMonth);

  return (
    // The link is on the name, stretched over the whole card (its after:, z-10),
    // with the Add-to-trip button above it (z-20). The card itself can't be the
    // link: a button inside one is invalid HTML, and a screen reader read the
    // card out as one long link with the button lost in it.
    <div className="group relative flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-md has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-teal-600">
      <div className="relative">
        <DestinationImage
          src={region.photo}
          alt={`${region.name}, ${region.country}`}
          className="h-36 w-full"
          sizes="(max-width: 640px) 100vw, (max-width: 1024px) 50vw, 33vw"
        />
        {/* On the card's own colour: the badge is see-through in dark mode, and
            its text was lost on a bright photo. */}
        <div className="absolute right-2 top-2 flex rounded-full bg-white">
          <SeasonBadge season={season} suffix={isNow ? "now" : undefined} />
        </div>
      </div>

      <div className="flex flex-col gap-3 p-5">
        <div>
          <h3 className="font-semibold text-slate-900 group-hover:text-teal-700">
            <Link href={`/regions/${region.id}`} className="after:absolute after:inset-0 after:z-10">
              {region.name}
            </Link>
          </h3>
          <p className="text-sm text-slate-500">
            {region.country} · {region.continent}
          </p>
        </div>

        <SeasonStrip
          region={region}
          highlightMonth={activeMonth}
          showLegend={false}
        />

        <p className="mt-1 text-xs text-slate-500">
          <span className="font-medium text-slate-700">Best time:</span>{" "}
          {bestMonths(region)}
        </p>
      </div>

      {/* Shown on the photo but read after the name, so it's clear which
          destination it adds. */}
      <AddToTripButton
        regionId={region.id}
        className="absolute left-2 top-2 z-20 rounded-full bg-white/90 px-2.5 py-1 text-xs font-semibold text-slate-700 shadow-sm backdrop-blur transition hover:bg-white dark:bg-black/75 dark:hover:bg-black/90"
      />
    </div>
  );
}
