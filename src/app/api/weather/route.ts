import { NextResponse } from "next/server";
import { fetchWeather, freshFor } from "@/lib/weather";

/**
 * Lets Vercel answer without running this for up to half an hour, and never past
 * the point where the forecast is too old to call "right now". So an old one
 * shown because the service is down isn't kept at all, and there's no
 * stale-while-revalidate, which would show one visitor the expired forecast.
 */
function keep(seconds: number): HeadersInit | undefined {
  if (seconds < 1) return undefined;
  return { "cache-control": `public, s-maxage=${Math.min(1800, Math.floor(seconds))}` };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const latParam = searchParams.get("lat");
  const lngParam = searchParams.get("lng");
  const lat = Number(latParam);
  const lng = Number(lngParam);

  if (
    latParam === null ||
    lngParam === null ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return NextResponse.json(
      {
        error:
          "valid lat (-90..90) and lng (-180..180) query params are required",
      },
      { status: 400 }
    );
  }

  try {
    const weather = await fetchWeather(lat, lng);
    return NextResponse.json(weather, { headers: keep(freshFor(weather) / 1000) });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "weather fetch failed" },
      { status: 502 }
    );
  }
}
