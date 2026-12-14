"use client";

import { useMemo, useState } from "react";
import {
  addTraveler,
  MAX_TRAVELER_NAME,
  removeTraveler,
  restoreTraveler,
  travelerLabel,
  type Traveler,
} from "@/lib/travelers";
import { balances, isSplit, settleUp, usesOf, type Splittable } from "@/lib/settle";
import { formatCents } from "@/lib/expenses";

/**
 * Who's on the trip, and who owes whom.
 *
 * Settling is computed, never stored: it's a view of the expenses, so it
 * can't drift from them, and an edited dinner changes it immediately.
 */
export function SplitPanel({
  tripId,
  everyone,
  expenses,
  onTravelerChanged,
}: {
  tripId: string;
  /** Everyone ever on the trip, removed people included (for their names). */
  everyone: Traveler[];
  expenses: Splittable[];
  /** Called with the changed traveler's id, so the caller can mirror it. */
  onTravelerChanged: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const travelers = useMemo(() => everyone.filter((t) => !t.removedAt), [everyone]);
  // Removed, but an expense still names them — usually one logged offline on
  // another phone before the removal reached it. Their share is still owed.
  const removedButNamed = useMemo(
    () =>
      everyone
        .filter((t) => t.removedAt)
        .map((t) => ({ t, uses: usesOf(t.id, expenses) }))
        .filter((x) => x.uses > 0),
    [everyone, expenses]
  );

  const splitCount = expenses.filter(isSplit).length;
  const transfers = useMemo(() => settleUp(balances(expenses)), [expenses]);

  function add() {
    const r = addTraveler(tripId, name);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setName("");
    setError(null);
    onTravelerChanged(r.traveler.id);
  }

  function restore(t: Traveler) {
    const r = restoreTraveler(tripId, t.id);
    if (!r.ok) {
      setError(r.error);
      return;
    }
    setError(null);
    onTravelerChanged(t.id);
  }

  function remove(t: Traveler) {
    const r = removeTraveler(tripId, t.id, usesOf(t.id, expenses));
    if (!r.ok) {
      setError(`${t.name}: ${r.error}`);
      return;
    }
    setError(null);
    onTravelerChanged(t.id);
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <h3 className="font-semibold text-slate-900">Split costs</h3>
      {travelers.length < 2 && (
        <p className="mt-1 text-sm text-slate-500">
          Traveling with others? Add who&apos;s on the trip, then pick who paid
          when you log an expense — this works out who owes whom.
        </p>
      )}

      <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Travelers">
        {travelers.map((t) => (
          <li
            key={t.id}
            className="flex items-center gap-1 rounded-full border border-slate-200 bg-slate-50 py-0.5 pl-2.5 pr-1 text-sm text-slate-700"
          >
            {t.name}
            <button
              type="button"
              onClick={() => remove(t)}
              aria-label={`Remove ${t.name}`}
              className="rounded-full px-1.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
            >
              ×
            </button>
          </li>
        ))}
        <li className="flex items-center gap-1">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
            }}
            maxLength={MAX_TRAVELER_NAME}
            placeholder="Name"
            aria-label="Traveler's name"
            className="w-28 rounded-lg border border-slate-300 px-2 py-1 text-sm text-slate-800"
          />
          <button
            type="button"
            onClick={add}
            disabled={!name.trim()}
            aria-label="Add traveler"
            className="rounded-lg border border-slate-300 px-2.5 py-1 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Add
          </button>
        </li>
      </ul>
      {removedButNamed.map(({ t, uses }) => (
        <p key={t.id} className="mt-2 text-sm text-amber-900">
          {t.name} was removed, but {uses} expense{uses === 1 ? " still names" : "s still name"}{" "}
          them.{" "}
          <button
            type="button"
            onClick={() => restore(t)}
            className="font-medium underline underline-offset-2 hover:text-amber-700"
          >
            Add {t.name} back
          </button>
        </p>
      ))}
      {error && (
        <p role="alert" className="mt-1 text-sm text-rose-700">
          {error}
        </p>
      )}

      {splitCount > 0 && (
        <div className="mt-3 border-t border-slate-100 pt-3" aria-live="polite">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">
            To settle up · from {splitCount} shared expense{splitCount === 1 ? "" : "s"}
          </p>
          {transfers.length === 0 ? (
            <p className="mt-1 text-sm text-slate-700">All square — nobody owes anything.</p>
          ) : (
            <ul className="mt-1 space-y-0.5" aria-label="Who owes whom">
              {transfers.map((t) => (
                <li key={`${t.from}>${t.to}`} className="text-sm text-slate-800">
                  <span className="font-medium">{travelerLabel(t.from, everyone)}</span> pays{" "}
                  <span className="font-medium">{travelerLabel(t.to, everyone)}</span>{" "}
                  <span className="font-semibold">{formatCents(t.cents)}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-1 text-[11px] text-slate-400">
            In USD, at the rate each expense was logged at.
          </p>
        </div>
      )}
    </div>
  );
}
