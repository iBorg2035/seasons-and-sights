// Dark mode works by remapping the light Tailwind classes components use
// (bg-white, text-slate-700, …) in src/app/globals.css. A light background
// without a remap stays light, behind text the remaps have lightened: the
// list of read receipts above the expense form was a pale grey box with
// pale grey text, because bg-sky-50/60 is a class of its own and only
// bg-sky-50 was remapped. Loading placeholders and progress tracks
// (bg-slate-100) flashed near-white on the black page the same way, and the
// white badges over the trip and region cards' pictures held pale text.
// Hover backgrounds are classes of their own too: hovering a row flashed it
// near-white (hover:bg-slate-50), and Delete and Sign out light pink
// (hover:bg-rose-50). Dark text colours (rose-600, amber-900, …) were left
// dark on the near-black page, and hover text colours never showed, the
// unlayered remaps beating Tailwind's layered hover: utilities.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/app/globals.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Every class named in a selector starting .dark, unescaped. */
const remapped = new Set(
  [...css.matchAll(/([^{}]+)\{/g)]
    .flatMap((m) => m[1].split(","))
    .map((sel) => sel.trim())
    .filter((sel) => sel.startsWith(".dark "))
    .flatMap((sel) => [...sel.matchAll(/\.((?:[\w-]|\\.)+)/g)].map((c) => c[1].replace(/\\(.)/g, "$1")))
);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

const HUES =
  "slate|stone|gray|zinc|neutral|sky|blue|indigo|cyan|amber|yellow|orange|red|emerald|green|lime|rose|pink|violet|purple|teal|fuchsia";
// Any variants in front (hover:, disabled:, group-hover:), then the class.
const VARIANTS = String.raw`((?:[a-z-]+:)*)`;
// Pale backgrounds: white, and the 50–200 shades, with or without an opacity
// suffix.
const PALE = new RegExp(
  String.raw`(?<![\w:/-])${VARIANTS}(bg-white|bg-(?:${HUES})-(?:50|100|200))(\/\d+)?(?![\w/-])`,
  "g"
);
// Text too dark to read on near-black: the 600 shades and darker.
const DARK_TEXT = new RegExp(
  String.raw`(?<![\w:/-])${VARIANTS}(text-(?:${HUES})-(?:600|700|800|900|950))(?![\w/-])`,
  "g"
);

/** The string a class sits in: one element's classes. */
function enclosing(text: string, at: number): string {
  let start = at;
  while (start > 0 && !"\"'`".includes(text[start - 1])) start--;
  const quote = text[start - 1];
  const end = text.indexOf(quote, at);
  return text.slice(start, end === -1 ? undefined : end);
}

// Meant to stay pale in dark mode, or given a dark background elsewhere.
const ALLOWED: Record<string, string> = {
  // The white dot that marks festivals on a coloured calendar bar.
  "src/components/CalendarView.tsx bg-white/90": "a marker with no text, on a coloured bar",
  // Handed to AssistantChat, whose own dark:bg-zinc-950/60 is on the same element.
  "src/components/TripCopilot.tsx bg-white/90": "AssistantChat's dark: background wins",
};

/**
 * Classes matching `pattern` that nothing changes in dark mode, where each
 * is used. A class counts as changed by a .dark rule in globals.css, or by a
 * dark: class with the same variants on its element (dark:hover:bg- for
 * hover:bg-).
 */
function unchanged(pattern: RegExp, kind: "bg-" | "text-") {
  const used = new Set<string>();
  const missing: string[] = [];
  for (const file of sources("src")) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(pattern)) {
      const variants = m[1];
      if (variants.split(":").includes("dark")) continue;
      const cls = variants + m[2] + (m[3] ?? "");
      used.add(cls);
      if (remapped.has(cls)) continue;
      const own = new RegExp(String.raw`(?<![\w:-])dark:${variants}${kind}`);
      if (own.test(enclosing(text, m.index))) continue;
      if (`${file} ${cls}` in ALLOWED) continue;
      missing.push(`${cls} (${file})`);
    }
  }
  return { used, missing };
}

describe("dark mode", () => {
  it("darkens every pale background the components use, opacity suffix or not", () => {
    const { used, missing } = unchanged(PALE, "bg-");
    // So this can't pass by finding nothing.
    for (const cls of ["bg-sky-50/60", "bg-slate-100", "bg-white/85", "hover:bg-rose-50"]) {
      expect(used).toContain(cls);
    }
    expect(missing).toEqual([]);
  });

  it("lightens every dark text colour, including on hover", () => {
    const { used, missing } = unchanged(DARK_TEXT, "text-");
    for (const cls of ["text-rose-600", "text-amber-900", "hover:text-teal-700", "group-hover:text-teal-700"]) {
      expect(used).toContain(cls);
    }
    expect(missing).toEqual([]);
  });

  it("reads a class from every part of a .dark selector", () => {
    expect(remapped).toContain("hover:bg-slate-50");
    expect(remapped).toContain("group-hover:text-teal-700");
    expect(remapped).toContain("disabled:bg-slate-200");
  });

  it("finds a class's own element, so another's dark: background doesn't count", () => {
    const text = `<a className="bg-white/90 p-1" /><b className="dark:bg-black/60" />`;
    expect(enclosing(text, text.indexOf("bg-white/90"))).toBe("bg-white/90 p-1");
    const tpl = "className={`flex bg-white/80 dark:bg-zinc-950/60 ${className}`}";
    expect(enclosing(tpl, tpl.indexOf("bg-white/80"))).toContain("dark:bg-zinc-950/60");
  });
});
