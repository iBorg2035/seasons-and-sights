import { TripDaysView } from "@/components/TripDaysView";

export const metadata = {
  title: "Day by day",
  description: "What you're doing each day of this trip, with your bookings alongside.",
};

export default async function TripDaysPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // key: remount per trip, so one trip's open forms never carry over.
  return <TripDaysView key={id} tripId={id} />;
}
