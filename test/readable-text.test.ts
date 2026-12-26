import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CROWD_META, SEASON_META } from "@/lib/season";

/**
 * Regression: thousands of pieces of text were too faint to read comfortably.
 * The season strip's letters were white on bright amber, sky and emerald, about
 * 2:1, as were the Save and Add to trip buttons, and dark mode's fainter greys
 * were 3:1 to 4:1. The guideline (WCAG AA) is 4.5:1 for text this size.
 */
const ENOUGH = 4.5;
type Rgb = [number, number, number];

const css = readFileSync("src/app/globals.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const palette = readFileSync("node_modules/tailwindcss/theme.css", "utf8");

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as Rgb;

/** A Tailwind colour ("amber-500") as sRGB, from the oklch() it's defined in. */
function tailwind(name: string): Rgb {
  const m = palette.match(new RegExp(String.raw`--color-${name}: oklch\(([\d.]+)% ([\d.]+) ([\d.]+)\)`));
  if (!m) throw new Error(`no such colour: ${name}`);
  const [l, c, h] = [Number(m[1]) / 100, Number(m[2]), (Number(m[3]) * Math.PI) / 180];
  const [a, b] = [c * Math.cos(h), c * Math.sin(h)];
  const [L, M, S] = [
    l + 0.3963377774 * a + 0.2158037573 * b,
    l - 0.1055613458 * a - 0.0638541728 * b,
    l - 0.0894841775 * a - 1.291485548 * b,
  ].map((v) => v ** 3);
  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ].map((v) => {
    const on = Math.min(1, Math.max(0, v));
    return on <= 0.0031308 ? 12.92 * on : 1.055 * on ** (1 / 2.4) - 0.055;
  }) as Rgb;
}

function contrast(one: Rgb, two: Rgb): number {
  const [light, dark] = [one, two]
    .map((c) => {
      const [r, g, b] = c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    })
    .sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

/** The value a globals.css rule gives this exact selector. */
function rule(selector: string, property: string): string {
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    // The first rule's selector comes after the file's @import lines.
    const names = selectors.slice(selectors.lastIndexOf(";") + 1).split(",");
    if (!names.some((s) => s.trim() === selector)) continue;
    const value = body.match(new RegExp(String.raw`(?:^|[;\s])${property}:\s*([^;]+)`));
    if (value) return value[1].trim();
  }
  throw new Error(`no ${property} for ${selector}`);
}

/** A surface's colour in dark mode, see-through ones laid on a card. */
function darkSurface(cls: string): Rgb {
  const value = rule(`.dark .${cls}`, "background-color");
  if (value.startsWith("#")) return hex(value);
  const [r, g, b, alpha] = value.match(/[\d.]+/g)!.map(Number);
  const card = hex(rule(".dark .bg-white", "background-color"));
  return [r, g, b].map((v, i) => (v / 255) * alpha + card[i] * (1 - alpha)) as Rgb;
}

const WHITE: Rgb = [1, 1, 1];
const BLACK: Rgb = [0, 0, 0];
const HUES = ["amber", "sky", "emerald", "rose", "violet", "teal"];

describe("grey text", () => {
  it.each(["slate-400", "slate-500", "slate-600", "stone-400", "stone-500", "stone-600"])(
    "%s is readable on every dark surface",
    (grey) => {
      const text = hex(rule(`.dark .text-${grey}`, "color"));
      expect(contrast(text, hex(rule(".dark", "--background")))).toBeGreaterThanOrEqual(ENOUGH);
      for (const cls of ["bg-white", "bg-slate-50", "bg-slate-100", ...HUES.map((h) => `bg-${h}-100`)]) {
        expect(contrast(text, darkSurface(cls)), cls).toBeGreaterThanOrEqual(ENOUGH);
      }
    }
  );

  it.each(["slate-400", "slate-500"])("%s is readable on every light surface", (grey) => {
    const text = hex(rule(`:root:not(.dark) .text-${grey}`, "color"));
    expect(contrast(text, hex(rule(":root", "--background")))).toBeGreaterThanOrEqual(ENOUGH);
    for (const name of ["slate-100", ...HUES.map((h) => `${h}-100`)]) {
      expect(contrast(text, tailwind(name)), name).toBeGreaterThanOrEqual(ENOUGH);
    }
  });

  it("is readable in the footer, which sits on the page itself", () => {
    const layout = readFileSync("src/app/layout.tsx", "utf8");
    const footer = layout.slice(layout.indexOf("<footer"), layout.indexOf("</footer>"));
    const page = hex(rule(":root", "--background"));
    const greys = [...footer.matchAll(/(?<![:\w-])text-(stone-\d+)/g)].map((m) => m[1]);
    expect(greys.length).toBeGreaterThan(0);
    for (const grey of greys) expect(contrast(tailwind(grey), page), grey).toBeGreaterThanOrEqual(ENOUGH);
  });
});

describe("text on a bright fill", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".tsx") ? [join(dir, e.name)] : []
    );
  const sources = files("src").map((file) => ({ file, text: readFileSync(file, "utf8") }));
  /** Every list of classes that sets white text: a string, or a template up to its next ${…}. */
  const white = sources.flatMap(({ file, text }) =>
    text
      .split(/["'`]|\$\{|\}/)
      .filter((classes) => /(?<![:\w-])text-white\b/.test(classes))
      .map((classes) => ({ file, classes }))
  );

  it("is dark on the season and crowd colours", () => {
    for (const { dot } of [...Object.values(SEASON_META), ...Object.values(CROWD_META)]) {
      expect(contrast(BLACK, tailwind(dot.replace("bg-", ""))), dot).toBeGreaterThanOrEqual(ENOUGH);
    }
    const onDot = sources.filter(({ text }) => /text-white[^"'`]*\$\{[^}]*\.dot\}/.test(text));
    expect(onDot.map(({ file }) => file)).toEqual([]);
  });

  it("is only white where the fill is dark enough", () => {
    // So this can't pass by finding nothing.
    expect(white.length).toBeGreaterThan(10);
    const tooPale = white.flatMap(({ file, classes }) =>
      [...classes.matchAll(/(?<![:\w-])bg-([a-z]+-\d+)(?![\w/-])/g)]
        .filter((m) => contrast(WHITE, tailwind(m[1])) < ENOUGH)
        .map((m) => `${m[0]} (${file})`)
    );
    expect(tooPale).toEqual([]);
  });

  it("is readable on the main buttons in dark mode, hovered or not", () => {
    for (const selector of [".dark .bg-sky-800", ".dark .bg-sky-800:hover", ".dark .hover\\:bg-sky-900:hover"]) {
      expect(contrast(WHITE, hex(rule(selector, "background-color"))), selector).toBeGreaterThanOrEqual(ENOUGH);
    }
  });
});
