import { NextResponse } from "next/server";
import { fetchClimateNormals } from "@/lib/weather";

export const revalidate = 2592000; // 30 days

/**
 * Lets Vercel answer without running this at all. Averages for 2019-2023 don't
 * change, so an old copy is as good as a new one. Only for a real answer: an
 * error must be asked for again.
 */
const KEEP = "public, s-maxage=2592000, stale-while-revalidate=31536000";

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
    const normals = await fetchClimateNormals(lat, lng);
    return NextResponse.json({ normals }, { headers: { "cache-control": KEEP } });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "climate fetch failed" },
      { status: 502 }
    );
  }
}
