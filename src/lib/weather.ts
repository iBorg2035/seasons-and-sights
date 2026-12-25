export interface DailyForecast {
  date: string;
  tempMax: number;
  tempMin: number;
  precipitation: number;
  weatherCode: number;
}

export interface WeatherSnapshot {
  current: {
    temperature: number;
    precipitation: number;
    weatherCode: number;
  };
  daily: DailyForecast[];
  /** Today's sunrise/sunset (ISO local, e.g. "2026-06-16T05:12"), if available. */
  sunrise: string | null;
  sunset: string | null;
  /** IANA zone, e.g. "Asia/Bangkok" — from Open-Meteo's timezone=auto. Null if the upstream response omitted it. */
  timezone: string | null;
  /** When this was measured (ISO, UTC). Null if the upstream response omitted it. */
  measuredAt: string | null;
  /** The place's own time, ahead of UTC. Null if the upstream response omitted it. */
  utcOffsetSeconds: number | null;
}

interface OpenMeteoResponse {
  timezone?: string;
  utc_offset_seconds?: number;
  current?: {
    /** When it was measured, in the place's own time: "2026-06-16T05:15". */
    time?: string;
    temperature_2m: number;
    precipitation: number;
    weather_code: number;
  };
  daily?: {
    time: string[];
    temperature_2m_max: number[];
    temperature_2m_min: number[];
    precipitation_sum: number[];
    weather_code: number[];
    sunrise?: string[];
    sunset?: string[];
  };
}

const MINUTE = 60_000;
/** Older than this isn't "right now", so it's fetched again. */
const FRESH = 60 * MINUTE;
/** With the service down, better than nothing up to here. The card says how old. */
const USABLE = 24 * 60 * MINUTE;
/** Past this, a request has stalled rather than being slow. */
const TIMEOUT = 8_000;
/** The same, when there's a usable copy to show instead of waiting. */
const SHORT_TIMEOUT = 2_000;

function measuredAt({ current, utc_offset_seconds: offset }: OpenMeteoResponse) {
  if (!current?.time || offset === undefined) return null;
  return new Date(Date.parse(`${current.time}Z`) - offset * 1000).toISOString();
}

/** How long ago that was, in ms. Infinity if it isn't known. */
const ageOf = (measured: string | null | undefined) =>
  measured ? Date.now() - Date.parse(measured) : Infinity;

/** How much longer a forecast can be called "right now", in ms; 0 if it can't. */
export function freshFor(weather: WeatherSnapshot): number {
  return Math.max(0, FRESH - ageOf(weather.measuredAt));
}

async function askForecast(
  url: URL,
  keep: RequestInit,
  timeout = TIMEOUT
): Promise<OpenMeteoResponse> {
  const res = await fetch(url, { ...keep, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) {
    throw new Error(`Open-Meteo responded ${res.status}`);
  }
  return res.json();
}

/** `from` says when, if it's too old to call "right now". */
export type DatedWeather = WeatherSnapshot & { from: string | null };

/**
 * An old forecast says when it's from, and leaves out the days that are over.
 * It's old if this device has no signal and saved it earlier, or the weather
 * service is down. Two hours, so that a device whose clock is a little off
 * doesn't call a new one old.
 *
 * Uses the place's offset, not its time zone's name: a browser that doesn't know
 * the name throws, which would take the page down.
 */
export function datedIfOld(weather: WeatherSnapshot): DatedWeather {
  const { measuredAt, utcOffsetSeconds: offset, daily } = weather;
  if (!measuredAt || offset == null || ageOf(measuredAt) < 2 * 60 * 60 * 1000) {
    return { ...weather, from: null };
  }
  const there = (time: number) => new Date(time + offset * 1000);
  const today = there(Date.now()).toISOString().slice(0, 10);
  return {
    ...weather,
    daily: daily.filter((d) => d.date >= today),
    from: there(Date.parse(measuredAt)).toLocaleString("en-US", {
      timeZone: "UTC",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }),
  };
}

/** Fetch current conditions + a short daily forecast from Open-Meteo (no key). */
export async function fetchWeather(
  lat: number,
  lng: number
): Promise<WeatherSnapshot> {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(lat));
  url.searchParams.set("longitude", String(lng));
  url.searchParams.set(
    "current",
    "temperature_2m,precipitation,weather_code"
  );
  url.searchParams.set(
    "daily",
    "temperature_2m_max,temperature_2m_min,precipitation_sum,weather_code,sunrise,sunset"
  );
  url.searchParams.set("forecast_days", "5");
  url.searchParams.set("timezone", "auto");

  // Next keeps this for half an hour. But once a copy expires, Next hands it out
  // one more time while it fetches the next, so the first person to open a place
  // in a week was shown last week's weather. Hence the check on its age.
  let data = await askForecast(url, { next: { revalidate: 30 * 60 } });
  const age = ageOf(measuredAt(data));
  if (age > FRESH) {
    const usable = age <= USABLE;
    try {
      data = await askForecast(url, { cache: "no-store" }, usable ? SHORT_TIMEOUT : TIMEOUT);
    } catch (err) {
      if (!usable) throw err;
    }
  }

  const daily: DailyForecast[] = (data.daily?.time ?? []).map((date, i) => ({
    date,
    tempMax: data.daily!.temperature_2m_max[i],
    tempMin: data.daily!.temperature_2m_min[i],
    precipitation: data.daily!.precipitation_sum[i],
    weatherCode: data.daily!.weather_code[i],
  }));

  return {
    current: {
      temperature: data.current?.temperature_2m ?? NaN,
      precipitation: data.current?.precipitation ?? 0,
      weatherCode: data.current?.weather_code ?? 0,
    },
    daily,
    sunrise: data.daily?.sunrise?.[0] ?? null,
    sunset: data.daily?.sunset?.[0] ?? null,
    timezone: data.timezone ?? null,
    measuredAt: measuredAt(data),
    utcOffsetSeconds: data.utc_offset_seconds ?? null,
  };
}

export interface MonthlyNormal {
  /** 1-based month. */
  month: number;
  avgTempC: number;
  /** Average total rainfall for the month (mm). */
  avgPrecipMm: number;
}

interface ArchiveResponse {
  daily?: {
    time: string[];
    temperature_2m_mean: (number | null)[];
    precipitation_sum: (number | null)[];
  };
}

/**
 * Monthly climate normals (avg temperature + rainfall) from Open-Meteo's
 * historical archive, averaged over 2019–2023. Used to back the curated season
 * strip with real data.
 */
export async function fetchClimateNormals(
  lat: number,
  lng: number
): Promise<MonthlyNormal[]> {
  const url = new URL("https://archive-api.open-meteo.com/v1/archive");
  url.searchParams.set("latitude", String(lat));
  url.searchParams.set("longitude", String(lng));
  url.searchParams.set("start_date", "2019-01-01");
  url.searchParams.set("end_date", "2023-12-31");
  url.searchParams.set("daily", "temperature_2m_mean,precipitation_sum");
  url.searchParams.set("timezone", "auto");

  const ask = async (keep: RequestInit) => {
    const res = await fetch(url, keep);
    if (!res.ok) throw new Error(`Open-Meteo archive responded ${res.status}`);
    return monthlyNormals(await res.json());
  };
  // Historical data never changes — cache for 30 days. If what was kept turns
  // out to be incomplete, ask again rather than fail for the rest of the month.
  const normals =
    (await ask({ next: { revalidate: 60 * 60 * 24 * 30 } })) ??
    (await ask({ cache: "no-store" }));
  if (!normals) throw new Error("incomplete archive data");
  return normals;
}

/**
 * Null unless every month has both a temperature and rainfall: a month with no
 * rainfall data would read as a dry one.
 */
function monthlyNormals({ daily }: ArchiveResponse): MonthlyNormal[] | null {
  if (!daily) return null;

  const tempSum = Array(13).fill(0);
  const tempCount = Array(13).fill(0);
  const precipSum = Array(13).fill(0);
  // The years each month has rainfall for.
  const precipYears = Array.from({ length: 13 }, () => new Set<string>());

  daily.time.forEach((t, i) => {
    const month = Number(t.slice(5, 7));
    const temp = daily.temperature_2m_mean[i];
    const precip = daily.precipitation_sum[i];
    if (temp != null) {
      tempSum[month] += temp;
      tempCount[month] += 1;
    }
    if (precip != null) {
      precipSum[month] += precip;
      precipYears[month].add(t.slice(0, 4));
    }
  });

  const normals = Array.from({ length: 12 }, (_, k) => {
    const month = k + 1;
    return {
      month,
      avgTempC: tempSum[month] / tempCount[month],
      avgPrecipMm: precipSum[month] / precipYears[month].size,
    };
  });
  const complete = normals.every(
    (n) => Number.isFinite(n.avgTempC) && Number.isFinite(n.avgPrecipMm)
  );
  return complete ? normals : null;
}

/** WMO weather code → short label + emoji, enough for a compact readout. */
export function describeWeather(code: number): { label: string; icon: string } {
  if (code === 0) return { label: "Clear", icon: "☀️" };
  if (code <= 2) return { label: "Partly cloudy", icon: "🌤️" };
  if (code === 3) return { label: "Overcast", icon: "☁️" };
  if (code <= 48) return { label: "Fog", icon: "🌫️" };
  if (code <= 57) return { label: "Drizzle", icon: "🌦️" };
  if (code <= 67) return { label: "Rain", icon: "🌧️" };
  if (code <= 77) return { label: "Snow", icon: "🌨️" };
  if (code <= 82) return { label: "Showers", icon: "🌧️" };
  if (code <= 86) return { label: "Snow showers", icon: "🌨️" };
  if (code <= 99) return { label: "Thunderstorm", icon: "⛈️" };
  return { label: "—", icon: "🌡️" };
}
