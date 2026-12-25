import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regression: the fonts were downloaded from Google on every build, and when
 * its answer was one next/font couldn't read, the build failed. They're in the
 * project now (src/app/fonts.ts).
 */
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
    f.isDirectory()
      ? sources(join(dir, f.name))
      : /\.(tsx?|css)$/.test(f.name)
        ? [join(dir, f.name)]
        : []
  );
const read = (path: string) => readFileSync(path, "utf8");

describe("the site's fonts", () => {
  it("aren't fetched from Google by a build or a page", () => {
    const asking = sources("src").filter((path) =>
      /from "next\/font\/google"|fonts\.(googleapis|gstatic)\.com/.test(read(path))
    );
    expect(asking).toEqual([]);
  });

  // The main file of each font has no Vietnamese or Polish, say. Without the
  // others, one word is drawn in two fonts and nothing reports it.
  it.each([
    ["Inter", "Đà Nẵng, Hội An, Łódź, Ōsaka, Αθήνα, София"],
    ["Fraunces", "Đà Nẵng, Hội An, Łódź, Ōsaka"],
  ])("%s covers the place names it has letters for", (family, names) => {
    const rules = [
      ...read("src/app/fonts.css").split("@font-face").slice(1),
      ...read("src/app/fonts.ts").split("localFont({").slice(1),
    ].filter((rule) => rule.includes(`"${family}"`));
    const ranges = rules.flatMap((rule) =>
      [...rule.matchAll(/U\+([0-9A-F?]+)(?:-([0-9A-F]+))?/g)].map(([, from, to]) => [
        parseInt(from.replaceAll("?", "0"), 16),
        parseInt(to ?? from.replaceAll("?", "F"), 16),
      ])
    );
    const missing = [...names].filter((letter) => {
      const code = letter.codePointAt(0)!;
      return !ranges.some(([from, to]) => from <= code && code <= to);
    });
    expect(missing).toEqual([]);
  });
});
