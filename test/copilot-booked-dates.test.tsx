// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { parseTripContext } from "@/lib/assistant/trip-context";
import { buildSystemPrompt } from "@/lib/assistant/system";
import { assessTripFromContext } from "@/lib/assistant/tools-data";
import type { TripContextPayload } from "@/lib/assistant/types";

/**
 * Regression: the co-pilot was only told a trip's start month and stops. A
 * trip locked in for July — whose start month is usually still unset, because
 * the dates replaced it — was described to the model as "Start month:
 * flexible / unset", and assessTrip planned it from the current month. So it
 * was judged on December's weather.
 */

let chatProps: { tripContext?: TripContextPayload | null } = {};
vi.mock("@/components/AssistantChat", () => ({
  AssistantChat: (props: typeof chatProps) => {
    chatProps = props;
    return null;
  },
}));
const { TripCopilot } = await import("@/components/TripCopilot");

afterEach(() => {
  cleanup();
  chatProps = {};
});

const julyTrip: TripContextPayload = {
  id: "july",
  name: "Japan in July",
  start: 0,
  stops: [
    ["japan-tokyo", 12 / 30],
    ["japan-kyoto", 1],
  ],
  mode: "booked",
  bookedDates: [
    { start: "2027-07-03", end: "2027-07-15" },
    null,
  ],
};

describe("the co-pilot's view of a locked-in trip", () => {
  it("receives the mode and dates from the trip page", () => {
    render(<TripCopilot trip={{ ...julyTrip, id: "july", name: "Japan in July" }} />);
    expect(chatProps.tripContext?.mode).toBe("booked");
    expect(chatProps.tripContext?.bookedDates).toEqual(julyTrip.bookedDates);
  });

  it("keeps them through the server's checks", () => {
    expect(parseTripContext(JSON.parse(JSON.stringify(julyTrip)))).toMatchObject({
      mode: "booked",
      bookedDates: [{ start: "2027-07-03", end: "2027-07-15" }, null],
    });
  });

  it("is told each stop's dates instead of an unset start month", () => {
    const prompt = buildSystemPrompt(julyTrip);
    expect(prompt).toContain("japan-tokyo (2027-07-03 to 2027-07-15)");
    expect(prompt).toContain("japan-kyoto (dates not set yet)");
    expect(prompt).not.toContain("Start month: flexible");
  });

  it("assesses the trip in the months it is actually booked for", () => {
    const result = assessTripFromContext(julyTrip);
    expect(result.datesLockedIn).toBe(true);
    expect(result.flexibleStart).toBe(false);
    expect(result.startMonthName).toBe("Jul");
    expect(result.route[0]).toMatchObject({
      id: "japan-tokyo",
      dates: { arrive: "2027-07-03", depart: "2027-07-15" },
      months: ["Jul"],
    });
    expect(result.route[1]).toMatchObject({ id: "japan-kyoto", dates: null });
  });

  it("still plans a trip that isn't locked in from its start month", () => {
    const planning = { ...julyTrip, mode: "planning" as const, start: 3 };
    const result = assessTripFromContext(planning);
    expect(result.datesLockedIn).toBe(false);
    expect(result.startMonthName).toBe("Mar");
    expect(result.route[0]).not.toHaveProperty("dates");
    expect(buildSystemPrompt(planning)).toContain("Start month: Mar");
  });
});

describe("what the server accepts as trip dates", () => {
  const base = { start: 0, stops: [["japan-tokyo", 1], ["japan-kyoto", 1]] };

  it("drops dates that aren't real calendar days, or run backwards", () => {
    const parsed = parseTripContext({
      ...base,
      mode: "booked",
      bookedDates: [
        { start: "2027-02-30", end: "2027-03-02" },
        { start: "2027-07-20", end: "2027-07-10" },
      ],
    });
    expect(parsed?.mode).toBe("booked");
    expect(parsed?.bookedDates).toBeUndefined();
  });

  it("lines dates up with the stops, ignoring extras", () => {
    const parsed = parseTripContext({
      ...base,
      bookedDates: [null, { start: "2027-07-01", end: "2027-07-08" }, { start: "2027-08-01", end: "2027-08-08" }],
    });
    expect(parsed?.bookedDates).toEqual([null, { start: "2027-07-01", end: "2027-07-08" }]);
  });

  // Review finding: stops were filtered first and dates read by the new
  // position, so after a dropped stop every later one wore its neighbour's
  // dates — and was judged on that month's weather.
  it("keeps each stop's own dates when a malformed stop is dropped", () => {
    const parsed = parseTripContext({
      start: 0,
      mode: "booked",
      stops: [["japan-tokyo", 1], ["", 1], ["japan-kyoto", 1]],
      bookedDates: [
        { start: "2027-07-01", end: "2027-07-08" },
        { start: "2027-07-08", end: "2027-07-15" },
        { start: "2027-07-15", end: "2027-07-22" },
      ],
    });
    expect(parsed?.stops).toEqual([["japan-tokyo", 1], ["japan-kyoto", 1]]);
    expect(parsed?.bookedDates).toEqual([
      { start: "2027-07-01", end: "2027-07-08" },
      { start: "2027-07-15", end: "2027-07-22" },
    ]);
  });

  it("ignores a mode it doesn't know", () => {
    expect(parseTripContext({ ...base, mode: "sideways" })?.mode).toBeUndefined();
  });
});
