import { CompareView } from "@/components/CompareView";
import { monthOf } from "@/lib/season";

export const metadata = {
  title: "Compare destinations",
  description:
    "Put two or three destinations side by side — season, crowds, best time, and budget — for any month.",
};

// Regenerate in the background ~daily. The browser corrects "now" to the
// visitor's own month (useNowMonth), so this only limits how long the
// server's HTML, which crawlers and the first paint see, can show the wrong
// month.
export const revalidate = 86400;

export default function ComparePage() {
  return (
    <div>
      <section className="mb-6">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">
          Compare destinations
        </h1>
        <p className="mt-3 max-w-2xl text-slate-600">
          Torn between a few places? Line them up side by side — season, crowds,
          best time to go, and rough daily budget — for whatever month you have
          in mind.
        </p>
      </section>

      <CompareView serverMonth={monthOf()} />
    </div>
  );
}
