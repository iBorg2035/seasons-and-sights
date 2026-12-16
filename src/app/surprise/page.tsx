import { SurpriseView } from "@/components/SurpriseView";
import { monthOf } from "@/lib/season";

export const metadata = {
  title: "Surprise me",
  description:
    "Tell us when you're free and we'll pick a destination that's in its best season right then.",
};

// Regenerate in the background ~daily. The browser corrects "now" to the
// visitor's own month (useNowMonth), so this only limits how long the
// server's HTML, which crawlers and the first paint see, can show the wrong
// month.
export const revalidate = 86400;

export default function SurprisePage() {
  return (
    <div>
      <section className="mb-6">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">
          Surprise me
        </h1>
        <p className="mt-3 max-w-2xl text-slate-600">
          Got the dates but not the destination? Pick a month and we&apos;ll
          point you somewhere that&apos;s firmly in its dry or shoulder season —
          hit shuffle until something sparks.
        </p>
      </section>

      <SurpriseView serverMonth={monthOf()} />
    </div>
  );
}
