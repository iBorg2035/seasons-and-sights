import { WhenToGoView } from "@/components/WhenToGoView";
import { monthOf } from "@/lib/season";

export const metadata = {
  title: "When to go",
  description:
    "Pick a month and see which destinations across Asia, the Americas, Europe, Africa, and Oceania are in dry, shoulder, or wet season.",
};

// Regenerate in the background ~daily. The browser corrects "now" to the
// visitor's own month (useNowMonth), so this only limits how long the
// server's HTML, which crawlers and the first paint see, can show the wrong
// month. Without it, that HTML kept the month of the last deploy.
export const revalidate = 86400;

export default function WhenToGoPage() {
  return (
    <div>
      <section className="mb-6">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">
          When to go
        </h1>
        <p className="mt-3 max-w-2xl text-slate-600">
          Pick a month to see where it&apos;s dry, shoulder, or wet across every
          region. Planning around a fixed date? Start here, then open a
          destination for its full season calendar and sights.
        </p>
      </section>

      <WhenToGoView serverMonth={monthOf()} />
    </div>
  );
}
