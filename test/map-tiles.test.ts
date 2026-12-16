import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Carto stopped serving its raster basemaps without a key on 25 September
 * 2026. Every tile became an "API KEY REQUIRED" placeholder, so every map on
 * the live site went blank — with no error anywhere, because the placeholder
 * is a perfectly good image. These pin that the key actually reaches the URL.
 *
 * map.ts reads its env at module load (Next inlines NEXT_PUBLIC_* at build
 * time), so each case loads a fresh copy.
 */
async function loadMap(env: Record<string, string>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return import("@/lib/map");
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("map tiles", () => {
  it("send the Carto key with both the light and the dark basemap", async () => {
    const { tileUrlFor, TILE_URL } = await loadMap({
      NEXT_PUBLIC_CARTO_BASEMAPS_KEY: "ck_test123",
      NEXT_PUBLIC_MAP_TILE_URL: "",
    });
    expect(tileUrlFor(false)).toBe(
      "https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png?key=ck_test123"
    );
    expect(tileUrlFor(true)).toBe(
      "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=ck_test123"
    );
    expect(TILE_URL).toBe(tileUrlFor(true));
  });

  it("ignore whitespace pasted around the key", async () => {
    const { tileUrlFor } = await loadMap({
      NEXT_PUBLIC_CARTO_BASEMAPS_KEY: "  ck_test123\n",
      NEXT_PUBLIC_MAP_TILE_URL: "",
    });
    expect(tileUrlFor(true)).toMatch(/\?key=ck_test123$/);
  });

  it("leave a full override URL exactly as given", async () => {
    const override = "https://tiles.example.test/{z}/{x}/{y}.png?token=abc";
    const { tileUrlFor } = await loadMap({
      NEXT_PUBLIC_CARTO_BASEMAPS_KEY: "ck_test123",
      NEXT_PUBLIC_MAP_TILE_URL: override,
    });
    expect(tileUrlFor(false)).toBe(override);
    expect(tileUrlFor(true)).toBe(override);
  });

  it("send no empty key parameter when none is configured", async () => {
    const { tileUrlFor } = await loadMap({
      NEXT_PUBLIC_CARTO_BASEMAPS_KEY: "",
      NEXT_PUBLIC_MAP_TILE_URL: "",
    });
    expect(tileUrlFor(true)).not.toContain("?key=");
  });
});
