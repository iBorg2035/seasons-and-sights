"use client";

import { useRef, useState } from "react";
import {
  KIND_META,
  RESERVATION_KINDS,
  removeReservation,
  saveReservation,
  stayRangeFor,
  type Reservation,
  type ReservationKind,
} from "@/lib/reservations";
import { formatCents, parseAmountToCents } from "@/lib/expenses";
import type { BookedRange } from "@/lib/saved-trips";
import { extractBooking, fillFromBooking } from "@/lib/booking-import";
import { MAX_BOOKING_TEXT } from "@/lib/booking-check";
import { useOptionalAuth } from "@/lib/contexts/auth-context";

function fmtDay(day?: string): string {
  if (!day) return "—";
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

/** The fields Edit loads a reservation into. */
interface ReservationFields {
  kind: ReservationKind;
  provider: string;
  reference: string;
  start: string;
  end: string;
  amount: string;
}

function fieldsFor(r: Reservation): ReservationFields {
  return {
    kind: r.kind,
    provider: r.provider ?? "",
    reference: r.reference ?? "",
    start: r.start ?? "",
    end: r.end ?? "",
    amount: r.amountCents != null ? (r.amountCents / 100).toFixed(2) : "",
  };
}

/** A new reservation's form, put aside while an existing one is edited in it. */
interface NewReservationForm extends ReservationFields {
  open: boolean;
  pasteOpen: boolean;
  pasteText: string;
  importMsg: string | null;
  priceNote: string | null;
}

/**
 * What you booked for this stop. Typed in, or filled from a pasted
 * confirmation email — nothing comes back from Booking.com — so the form
 * stays deliberately forgiving: a confirmation number on its own is a valid
 * reservation. An import only fills the form; saving is still the traveler's.
 */
export function ReservationsBlock({
  tripId,
  regionId,
  reservations,
  onChanged,
  onUseDates,
  title = "Your booking",
  canAdd = true,
}: {
  tripId: string;
  regionId: string;
  reservations: Reservation[];
  onChanged: (id: string) => void;
  /** Offered when a stay's dates could fill this stop's arrive/leave pickers. */
  onUseDates?: (range: BookedRange) => void;
  /** The card's heading. */
  title?: string;
  /** Off for a stop that's no longer on the trip: its bookings can be edited
   *  or deleted, but new ones belong on a stop you're actually visiting. */
  canAdd?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [kind, setKind] = useState<ReservationKind>("stay");
  const [provider, setProvider] = useState("");
  const [reference, setReference] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [amount, setAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  // Importing from a pasted confirmation email (signed in only: it's read by
  // the same gated model route as receipts).
  const auth = useOptionalAuth();
  const canImport = !!auth?.user;
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const [priceNote, setPriceNote] = useState<string | null>(null);
  // Which import is the live one. A reading arriving after the form moved on
  // (cancelled, or switched to editing another reservation) belongs to a form
  // that's gone and must not be poured into the one that's open now.
  const importSeq = useRef(0);
  // The new reservation's form as it was when Edit was clicked, put back when
  // the edit ends: Edit loads the reservation into the same fields, and used
  // to wipe one half written there, pasted email and all.
  const newEntry = useRef<NewReservationForm | null>(null);
  // The reservation as Edit opened it, to tell whether it's been changed since.
  const opened = useRef<ReservationFields | null>(null);
  function dropImport() {
    importSeq.current++;
    setImporting(false);
    setImportMsg(null);
    setPriceNote(null);
  }

  function reset() {
    // After an edit, the new reservation as it was before it, if one was
    // being written; otherwise a clean form, closed.
    const before = editingId ? newEntry.current : null;
    dropImport();
    setEditingId(null);
    setKind(before?.kind ?? "stay");
    setProvider(before?.provider ?? "");
    setReference(before?.reference ?? "");
    setStart(before?.start ?? "");
    setEnd(before?.end ?? "");
    setAmount(before?.amount ?? "");
    setError(null);
    setOpen(before?.open ?? false);
    setPasteOpen(before?.pasteOpen ?? false);
    setPasteText(before?.pasteText ?? "");
    setImportMsg(before?.importMsg ?? null);
    setPriceNote(before?.priceNote ?? null);
  }

  async function importFromPaste() {
    const seq = ++importSeq.current;
    setImporting(true);
    setImportMsg(null);
    try {
      const result = await extractBooking(pasteText);
      if (seq !== importSeq.current) return;
      if ("error" in result) {
        setImportMsg(result.error);
        return;
      }
      if (!result.found) {
        setImportMsg("Couldn't find a booking in that — fill it in by hand.");
        return;
      }
      const fill = fillFromBooking(result, tripId);
      // A name or code the email didn't give keeps whatever was typed. But
      // dates and price come as a set: a check-out or an amount left over
      // from before would describe some other booking, so once the email
      // gives a date (or a price), the rest of that set is replaced too —
      // blank where the email had nothing usable.
      const nextKind = fill.kind ?? kind;
      if (fill.kind) setKind(fill.kind);
      if (fill.provider) setProvider(fill.provider);
      if (fill.reference) setReference(fill.reference);
      if (fill.start) {
        setStart(fill.start);
        setEnd(nextKind === "stay" ? (fill.end ?? "") : "");
      } else if (fill.end && nextKind === "stay") {
        setEnd(fill.end);
      }
      if (fill.hasPrice) setAmount(fill.amountUsd ?? "");
      setPriceNote(fill.priceNote ?? null);
      setPasteOpen(false);
      setPasteText("");
      setImportMsg("Filled in from the email — check it, then save.");
    } finally {
      if (seq === importSeq.current) setImporting(false);
    }
  }

  function submit() {
    // Blank is fine — an amount you don't know yet shouldn't block saving the
    // confirmation number. Only a non-empty, unparseable amount is an error.
    let amountCents: number | undefined;
    if (amount.trim()) {
      const parsed = parseAmountToCents(amount);
      if (parsed == null) {
        setError("Enter an amount in USD, like 420.00 — or leave it blank.");
        return;
      }
      amountCents = parsed;
    }

    const saved = saveReservation(tripId, {
      id: editingId ?? undefined,
      kind,
      regionId,
      provider,
      reference,
      start: start || undefined,
      // The check-out field shows only for a stay; switching kind hides it
      // but keeps what was typed, which mustn't be saved unseen.
      end: (kind === "stay" && end) || undefined,
      amountCents,
    });
    if (!saved) {
      setError(
        start && end && end < start
          ? "Those dates end before they start."
          : "Couldn't save that reservation."
      );
      return;
    }
    const id = saved.id;
    reset();
    onChanged(id);
  }

  /** Whether the reservation being edited has been changed since Edit. */
  function editChanged(): boolean {
    const was = opened.current;
    return (
      was !== null &&
      (kind !== was.kind ||
        provider !== was.provider ||
        reference !== was.reference ||
        start !== was.start ||
        end !== was.end ||
        amount !== was.amount)
    );
  }

  function startEdit(r: Reservation) {
    // Open already: loading it again would throw away what's been changed.
    if (r.id === editingId) return;
    // Switching from another reservation's edit drops its changes, so only
    // if you say so. Unchanged, it just switches.
    if (
      editingId !== null &&
      editChanged() &&
      !window.confirm("Discard your unsaved changes to the reservation you're editing?")
    ) {
      return;
    }
    if (editingId === null) {
      newEntry.current = {
        open,
        kind,
        provider,
        reference,
        start,
        end,
        amount,
        pasteOpen,
        pasteText,
        // The reading is dropped below, so it comes back saying it wasn't
        // read rather than looking as if it had been.
        importMsg: importing
          ? "That was still being read when you clicked Edit. Press Read it again."
          : importMsg,
        priceNote,
      };
    }
    const fields = fieldsFor(r);
    opened.current = fields;
    dropImport();
    setPasteOpen(false);
    setPasteText("");
    setEditingId(r.id);
    setKind(fields.kind);
    setProvider(fields.provider);
    setReference(fields.reference);
    setStart(fields.start);
    setEnd(fields.end);
    setAmount(fields.amount);
    setError(null);
    setOpen(true);
  }

  function remove(r: Reservation) {
    if (!window.confirm("Delete this reservation?")) return;
    if (!removeReservation(tripId, r.id)) {
      setError("Couldn't delete that reservation.");
      return;
    }
    if (editingId === r.id) reset();
    onChanged(r.id);
  }

  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold text-slate-900">{title}</h3>
        {!open && canAdd && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 transition hover:bg-slate-50"
          >
            + Add a reservation
          </button>
        )}
      </div>

      {reservations.length === 0 && !open && (
        <p className="mt-2 text-sm text-slate-500">
          Booked something? Save the confirmation here so it&apos;s with the
          trip — and offline when you arrive.
        </p>
      )}

      {reservations.length > 0 && (
        <ul className="mt-3 space-y-2">
          {reservations.map((r) => {
            const range = stayRangeFor(r);
            return (
              <li
                key={r.id}
                className={`rounded-xl border px-3 py-2 text-sm ${
                  editingId === r.id
                    ? "border-amber-300 bg-amber-50"
                    : "border-slate-200"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span aria-hidden>{KIND_META[r.kind].icon}</span>
                  <span className="font-medium text-slate-800">
                    {r.provider || KIND_META[r.kind].label}
                  </span>
                  {r.reference && (
                    <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-700">
                      {r.reference}
                    </code>
                  )}
                  {r.amountCents != null && (
                    <span className="text-slate-600">
                      {formatCents(r.amountCents)}
                    </span>
                  )}
                  <span className="ml-auto flex gap-3">
                    <button
                      type="button"
                      onClick={() => startEdit(r)}
                      className="text-xs font-medium text-teal-700 hover:underline"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => remove(r)}
                      className="text-xs font-medium text-rose-600 hover:underline"
                    >
                      Delete
                    </button>
                  </span>
                </div>
                {(r.start || r.end) && (
                  <p className="mt-1 text-xs text-slate-500">
                    {fmtDay(r.start)} → {fmtDay(r.end)}
                    {/* Only for a stay with both ends: a flight can't say how
                        long you're somewhere. */}
                    {range && onUseDates && (
                      <>
                        {" · "}
                        <button
                          type="button"
                          onClick={() => onUseDates(range)}
                          className="font-medium text-teal-700 hover:underline"
                        >
                          Use these as the stop&apos;s dates
                        </button>
                      </>
                    )}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {open && (
        <div className="mt-3 space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
          {canImport && !editingId && (
            <div>
              {!pasteOpen ? (
                <button
                  type="button"
                  onClick={() => setPasteOpen(true)}
                  className="text-xs font-medium text-teal-700 hover:underline"
                >
                  📋 Fill in from a confirmation email
                </button>
              ) : (
                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-slate-600">
                    <span className="block">Paste the confirmation email</span>
                    <textarea
                      value={pasteText}
                      onChange={(e) => setPasteText(e.target.value)}
                      maxLength={MAX_BOOKING_TEXT}
                      rows={5}
                      aria-label="Confirmation email text"
                      placeholder="Open the email, select all, copy, and paste it here."
                      className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
                    />
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={importFromPaste}
                      disabled={importing || pasteText.trim().length === 0}
                      className="rounded-lg bg-teal-700 px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-teal-800 disabled:opacity-50"
                    >
                      {importing ? "Reading…" : "Read it"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        dropImport();
                        setPasteOpen(false);
                        setPasteText("");
                      }}
                      className="text-xs font-medium text-slate-600 hover:underline"
                    >
                      Never mind
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    The text is sent to our AI provider once to read it, and
                    isn&apos;t stored. Only what you save is kept.
                  </p>
                </div>
              )}
              {importMsg && (
                <p role="status" className="mt-1 text-xs text-slate-600">
                  {importMsg}
                </p>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs font-medium text-slate-600">
              <span className="block">Type</span>
              <select
                value={kind}
                onChange={(e) => setKind(e.target.value as ReservationKind)}
                aria-label="Reservation type"
                className="mt-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
              >
                {RESERVATION_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KIND_META[k].icon} {KIND_META[k].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="min-w-[9rem] flex-1 text-xs font-medium text-slate-600">
              <span className="block">Booked with</span>
              <input
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                placeholder="Hotel or airline"
                aria-label="Booked with"
                className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
              />
            </label>
            <label className="min-w-[8rem] flex-1 text-xs font-medium text-slate-600">
              <span className="block">Confirmation</span>
              <input
                value={reference}
                onChange={(e) => setReference(e.target.value)}
                placeholder="Ref or flight no."
                aria-label="Confirmation or flight number"
                className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
              />
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="text-xs font-medium text-slate-600">
              <span className="block">{kind === "stay" ? "Check in" : "Date"}</span>
              <input
                type="date"
                value={start}
                onChange={(e) => setStart(e.target.value)}
                aria-label={kind === "stay" ? "Check in" : "Date"}
                className="mt-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
              />
            </label>
            {kind === "stay" && (
              <label className="text-xs font-medium text-slate-600">
                <span className="block">Check out</span>
                <input
                  type="date"
                  value={end}
                  min={start || undefined}
                  onChange={(e) => setEnd(e.target.value)}
                  aria-label="Check out"
                  className="mt-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
                />
              </label>
            )}
            <label className="text-xs font-medium text-slate-600">
              <span className="block">Paid (USD)</span>
              <input
                inputMode="decimal"
                value={amount}
                onChange={(e) => {
                  setAmount(e.target.value);
                  // The note described the imported figure, not this one.
                  setPriceNote(null);
                }}
                placeholder="optional"
                aria-label="Amount paid in USD"
                className="mt-1 w-28 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
              />
            </label>
            <button
              type="button"
              onClick={submit}
              className="rounded-lg bg-sky-800 px-4 py-2 text-sm font-semibold text-white transition hover:bg-sky-900"
            >
              {editingId ? "Save changes" : "Save reservation"}
            </button>
            <button
              type="button"
              onClick={reset}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-100"
            >
              Cancel
            </button>
          </div>
          {priceNote && (
            <p className="text-xs text-amber-800">{priceNote}</p>
          )}
          {error && (
            <p role="alert" className="text-sm text-rose-700">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
