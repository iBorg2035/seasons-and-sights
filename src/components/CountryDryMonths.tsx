"use client";

import { MONTH_NAMES } from "@/lib/season";
import { useNowMonth } from "@/lib/use-today";

/**
 * How many of a country's destinations are in their dry season each month,
 * with the visitor's current month outlined. A client component so that
 * month is the visitor's, not the server's (see useNowMonth).
 */
export function CountryDryMonths({
  counts,
  total,
  serverMonth,
}: {
  /** Dry destinations per month, January first. */
  counts: readonly number[];
  total: number;
  /** The month the server rendered as "now". */
  serverMonth: number;
}) {
  const now = useNowMonth(serverMonth);
  return (
    <ol className="grid grid-cols-6 gap-1.5 sm:grid-cols-12">
      {counts.map((count, i) => (
        <li
          key={MONTH_NAMES[i]}
          aria-label={`${MONTH_NAMES[i]}: ${count} of ${total} dry`}
          aria-current={i + 1 === now ? "date" : undefined}
          className={`rounded-lg border px-1 py-2 text-center ${
            i + 1 === now
              ? "border-teal-500 ring-1 ring-teal-500"
              : "border-slate-200"
          }`}
          style={{
            backgroundColor: `rgba(245, 158, 11, ${(
              (count / total) *
              0.45
            ).toFixed(2)})`,
          }}
        >
          <div className="text-xs font-medium text-slate-600">
            {MONTH_NAMES[i]}
          </div>
          <div className="text-sm font-semibold text-slate-900">{count}</div>
        </li>
      ))}
    </ol>
  );
}
