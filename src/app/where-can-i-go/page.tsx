import { WhereCanIGoView } from "@/components/WhereCanIGoView";
import { monthOf } from "@/lib/season";

export const metadata = {
  title: "Where can I go?",
  description:
    "Tell us when you're free and your budget — we'll rank every destination by season fit so you find the best place to travel.",
};

// Regenerate in the background ~daily. The browser corrects "now" to the
// visitor's own month (useNowMonth), so this only limits how long the
// server's HTML, which crawlers and the first paint see, can show the wrong
// month. Without it, that HTML kept the month of the last deploy.
export const revalidate = 86400;

export default function WhereCanIGoPage() {
  return (
    <div>
      <section className="mb-6">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900">
          Where can I go?
        </h1>
        <p className="mt-3 max-w-2xl text-slate-600">
          Pick a month and a daily budget — we&apos;ll rank every destination by
          how good the season is, so you find the best place to travel when
          you&apos;re actually free.
        </p>
      </section>

      <WhereCanIGoView serverMonth={monthOf()} />
    </div>
  );
}
