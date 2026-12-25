import localFont from "next/font/local";

/**
 * The site's two fonts, kept in the project. next/font/google downloads them on
 * every build, and when Google's answer was one it couldn't read, the build
 * failed: CI three times in a day, and a Vercel preview.
 *
 * These are Google's own files, split by alphabet as it serves them. The main
 * one of each is here, so that it loads early. fonts.css has the rest, and the
 * fallbacks.
 */
export const fraunces = localFont({
  src: [
    { path: "./fonts/fraunces-latin.woff2", weight: "400", style: "normal" },
    { path: "./fonts/fraunces-latin.woff2", weight: "600", style: "normal" },
    { path: "./fonts/fraunces-latin-italic.woff2", weight: "400", style: "italic" },
    { path: "./fonts/fraunces-latin-italic.woff2", weight: "600", style: "italic" },
  ],
  declarations: [
    { prop: "font-family", value: "Fraunces" },
    {
      prop: "unicode-range",
      value:
        "U+00??, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
  adjustFontFallback: false,
  fallback: ["Fraunces Fallback"],
  variable: "--font-display",
});

export const inter = localFont({
  src: "./fonts/inter-latin.woff2",
  weight: "100 900",
  style: "normal",
  declarations: [
    { prop: "font-family", value: "Inter" },
    {
      prop: "unicode-range",
      value:
        "U+00??, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
  adjustFontFallback: false,
  fallback: ["Inter Fallback"],
  variable: "--font-body",
});
