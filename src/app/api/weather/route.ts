import { NextResponse } from "next/server";
import { fetchWeather, freshFor } from "@/lib/weather";

/**
 * Lets Vercel answer without running this for up to half an hour, but not past
 * the point where the forecast is too old to call "right now". One already past
 * it, shown because the service is down, is kept for a minute: long enough not
 * to ask a struggling service on every visit. No stale-while-revalidate, which
 * would show one visitor the expired forecast.
 */
function keep(seconds: number): HeadersInit {
  return { "cache-control": `public, s-maxage=${Math.min(1800, Math.max(60, Math.floor(seconds)))}` };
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
