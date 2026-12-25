// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { WeatherNow } from "@/components/WeatherNow";

/**
 * Regression: with no signal, or the weather service down, the card shows a
 * forecast saved earlier. It called one from days ago "Weather right now", over
 * a row of days that had already passed.
 */
const NOW = Date.parse("2026-12-25T21:50:00Z"); // 4:50 PM in Cusco
const days = (from: number) =>
  Array.from({ length: 5 }, (_, i) => ({
    date: `2026-12-${from + i}`,
    tempMax: 18,
    tempMin: 7,
    precipitation: 0,
    weatherCode: 1,
  }));
async function show(measuredAt: string | null | undefined, from: number) {
  const body = {
    current: { temperature: 15, precipitation: 0, weatherCode: 1 },
    daily: days(from),
    sunrise: null,
    sunset: null,
    timezone: "America/Lima",
    measuredAt,
  };
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify(body)));
  render(<WeatherNow lat={-13.532} lng={-71.9675} />);
  await screen.findByText("15°C");
  return screen.getAllByTitle(/mm rain/).map((day) => day.title.split(" · ")[0]);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("calls a new forecast the weather right now", async () => {
  expect(await show("2026-12-25T21:15:00.000Z", 25)).toHaveLength(5);
  expect(screen.getByText("Weather right now")).toBeTruthy();
  expect(screen.queryByText(/anything newer/)).toBeNull();
});

it("says when an old one is from, and leaves out the days that are over", async () => {
  // Late on the 22nd in Cusco, already the 23rd in UTC.
  expect(await show("2026-12-23T02:15:00.000Z", 22)).toEqual(["Dec 25", "Dec 26"]);
  expect(screen.queryByText("Weather right now")).toBeNull();
  expect(screen.getByText("Last known weather")).toBeTruthy();
  expect(screen.getByText(/^From Dec 22, 9:15\sPM there/)).toBeTruthy();
});

it("shows one saved before forecasts said when they were measured", async () => {
  expect(await show(undefined, 25)).toHaveLength(5);
  expect(screen.getByText("Weather right now")).toBeTruthy();
});
