// Dark mode works by remapping the light Tailwind classes components use
// (bg-white, text-slate-700, …) in src/app/globals.css. A light background
// without a remap stays light, behind text the remaps have lightened: the
// list of read receipts above the expense form was a pale grey box with
// pale grey text, because bg-sky-50/60 is a class of its own and only
// bg-sky-50 was remapped. Loading placeholders and progress tracks
// (bg-slate-100) flashed near-white on the black page the same way, and the
// white badges over the trip and region cards' pictures held pale text.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/app/globals.css", "utf8");

/** The classes globals.css gives a dark-mode rule, unescaped. */
const remapped = new Set(
  [...css.matchAll(/\.dark \.((?:[\w-]|\\.)+)/g)].map((m) => m[1].replace(/\\(.)/g, "$1"))
);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sources(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

// Pale backgrounds: white, and the 50–200 shades, with or without an opacity
// suffix. Not ones behind a variant (hover:, dark:), which a colon excludes.
const PALE =
  /(?<![\w:/-])(bg-white|bg-(?:slate|stone|gray|zinc|neutral|sky|blue|indigo|cyan|amber|yellow|orange|red|emerald|green|lime|rose|pink|violet|purple|teal|fuchsia)-(?:50|100|200))(\/\d+)?(?![\w/-])/g;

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

/** Pale backgrounds that nothing darkens in dark mode, where each is used. */
function undarkened(): { used: Set<string>; missing: string[] } {
  const used = new Set<string>();
  const missing: string[] = [];
  for (const file of sources("src")) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(PALE)) {
      const cls = m[1] + (m[2] ?? "");
      used.add(cls);
      if (remapped.has(cls)) continue;
      // Darkened on the element itself.
      if (/(?<![\w:-])dark:bg-/.test(enclosing(text, m.index))) continue;
      if (`${file} ${cls}` in ALLOWED) continue;
      missing.push(`${cls} (${file})`);
    }
  }
  return { used, missing };
}

describe("dark mode", () => {
  it("darkens every pale background the components use, opacity suffix or not", () => {
    const { used, missing } = undarkened();
    // So this can't pass by finding nothing.
    expect(used.has("bg-sky-50/60")).toBe(true);
    expect(used.has("bg-slate-100")).toBe(true);
    expect(used.has("bg-white/85")).toBe(true);
    expect(missing).toEqual([]);
  });

  it("finds a class's own element, so another's dark: background doesn't count", () => {
    const text = `<a className="bg-white/90 p-1" /><b className="dark:bg-black/60" />`;
    expect(enclosing(text, text.indexOf("bg-white/90"))).toBe("bg-white/90 p-1");
    const tpl = "className={`flex bg-white/80 dark:bg-zinc-950/60 ${className}`}";
    expect(enclosing(tpl, tpl.indexOf("bg-white/80"))).toContain("dark:bg-zinc-950/60");
  });

  it("lightens the red of error messages", () => {
    expect(remapped.has("text-rose-700")).toBe(true);
  });
});
