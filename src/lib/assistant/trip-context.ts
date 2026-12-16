import type { BookedRange } from "@/lib/saved-trips";
import type { TripContextPayload } from "@/lib/assistant/types";

/** "YYYY-MM-DD" that is also a real calendar day (no 2027-02-30). */
function isDayStamp(v: unknown): v is string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const [y, m, d] = v.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
}

function parseRange(raw: unknown): BookedRange | null {
  if (!raw || typeof raw !== "object") return null;
  const { start, end } = raw as Record<string, unknown>;
  if (!isDayStamp(start) || !isDayStamp(end) || end < start) return null;
  return { start, end };
}

/**
 * The open trip, as the browser described it, checked before the model sees
 * it. Anything malformed is dropped rather than rejected: the chat still works
 * without a trip, and a bad date is better ignored than believed.
 *
 * Mode and dates travel too. Without them the co-pilot only knew the start
 * month and the stops, so a trip locked in for July was judged on whatever the
 * current month's weather was.
 */
export function parseTripContext(raw: unknown): TripContextPayload | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  if (!Array.isArray(t.stops)) return null;
  // One pass, so each stop keeps its own dates. Filtering the stops first and
  // reading dates by the new position would hand every stop after a dropped
  // one the dates of the stop before it.
  const rawDates = Array.isArray(t.bookedDates) ? (t.bookedDates as unknown[]) : null;
  const stops: [string, number][] = [];
  const dates: (BookedRange | null)[] = [];
  t.stops.forEach((s, i) => {
    if (!Array.isArray(s) || s.length < 2) return;
    const id = String(s[0] ?? "");
    const duration = Number(s[1]);
    if (!id || !Number.isFinite(duration)) return;
    stops.push([id, duration]);
    dates.push(rawDates ? parseRange(rawDates[i]) : null);
  });

  const context: TripContextPayload = {
    id: typeof t.id === "string" ? t.id : undefined,
    name: typeof t.name === "string" ? t.name : undefined,
    start: Number.isFinite(Number(t.start)) ? Number(t.start) : 0,
    stops,
    interests: Array.isArray(t.interests)
      ? (t.interests.filter((i) => typeof i === "string") as TripContextPayload["interests"])
      : undefined,
  };

  if (t.mode === "booked" || t.mode === "planning") context.mode = t.mode;
  // Index-aligned with the stops, as in storage: one slot per stop, null
  // where that stop has no dates yet.
  if (dates.some((d) => d != null)) context.bookedDates = dates;
  return context;
}
