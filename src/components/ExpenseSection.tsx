"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DayStamp } from "@/lib/saved-trips";
import {
  CATEGORY_META,
  EXPENSE_CATEGORIES,
  DUP_OK_ENTITY,
  NO_EXPENSE_FILTER,
  describeAmount,
  duplicateKey,
  filterExpenses,
  findDuplicate,
  findDuplicateGroups,
  formatCents,
  isFilterActive,
  loggedAt,
  parseAmountToCents,
  placesForExpenses,
  removeExpense,
  saveExpense,
  sortExpenses,
  totalCents,
  totalsByCategory,
  type Expense,
  type ExpenseCategory,
  type ExpenseFilter,
  type ExpenseSort,
} from "@/lib/expenses";
import {
  CURRENCIES,
  CURRENCY_CODES,
  parseAmountToMinor,
  toUsdCents,
  type CurrencyCode,
} from "@/lib/money";
import {
  FX_ENTITY,
  SNAPSHOT_CAPTURED_AT,
  isSnapshotStale,
  isUsableRate,
  rateFor,
  setRate,
} from "@/lib/fx";
import { loadTickSet, setTickIn } from "@/lib/ticks";
import { TRIP_RECORDS_EVENT } from "@/lib/trip-records";
import {
  listAllTravelers,
  TRAVELER_ENTITY,
  travelerLabel,
  type Traveler,
} from "@/lib/travelers";
import { isSplit } from "@/lib/settle";
import { SplitPanel } from "@/components/SplitPanel";
import { useOptionalAuth } from "@/lib/contexts/auth-context";
import { mirrorRecord } from "@/lib/supabase/trip-records";
import { ReceiptScanButton } from "@/components/ReceiptScanButton";
import type { ReceiptExtraction } from "@/lib/receipt";
import { useReceiptQueue } from "@/lib/use-receipt-queue";
import { useFollowingDay } from "@/lib/use-following-day";

/** The new-expense form, put aside while a row is edited. */
interface NewEntryForm {
  day: DayStamp;
  paidBy: string;
  splitAmong: string[];
  category: ExpenseCategory;
  amount: string;
  note: string;
  currency: CurrencyCode;
  rateInput: string;
  /** Whether the rate was typed, rather than the trip's own filled in. */
  rateTyped: boolean;
  /** Whether the currency was picked, rather than the day's taken. */
  currencyChosen: boolean;
  /** Whether an expense was under way (see `started`). */
  started: boolean;
  /** A scan waiting on "use this?" for it. */
  pendingExtraction: ReceiptExtraction | null;
}

/** What a receipt was read as, the way "use this?" puts it: "450 THB at Night market". */
function readText(result: ReceiptExtraction): string {
  const money = [result.amount, result.currency].filter(Boolean).join(" ");
  return result.merchant ? `${money} at ${result.merchant}` : money;
}

/** A trip's rate for a currency as the rate field shows it: "" if it has none. */
function tripRateText(tripId: string, currency: CurrencyCode): string {
  return String(rateFor(tripId, currency)?.unitsPerUsd ?? "");
}

/**
 * The form's fields as Edit fills them in from a row. Exactly what it says,
 * "not split" included, or saving a fixed note would quietly change who owes
 * whom. The rate only for a foreign row: a dollar one has none to show.
 */
function formForRow(
  expense: Expense
): Pick<NewEntryForm, "day" | "category" | "note" | "paidBy" | "splitAmong" | "currency" | "amount"> & {
  rateInput: string | null;
} {
  const fields = {
    day: expense.day,
    category: expense.category,
    note: expense.note ?? "",
    paidBy: isSplit(expense) ? expense.paidBy : "",
    splitAmong: isSplit(expense) ? expense.splitAmong : [],
  };
  if (expense.foreign) {
    const { amountMinor, currency, unitsPerUsd } = expense.foreign;
    const { digits } = CURRENCIES[currency];
    return {
      ...fields,
      currency,
      amount: (amountMinor / 10 ** digits).toFixed(digits),
      rateInput: String(unitsPerUsd),
    };
  }
  return {
    ...fields,
    currency: "USD",
    // Plain digits, not formatCents' "$12.50": this goes back into the field
    // the user types into.
    amount: (expense.amountCents / 100).toFixed(2),
    rateInput: null,
  };
}

function fmtShortDay(day: DayStamp): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
  });
}

export function ExpenseSection({
  tripId,
  expenses,
  defaultDay,
  defaultIsToday = false,
  onChanged,
  currencyForDay,
  placeFor,
}: {
  tripId: string;
  expenses: Expense[];
  defaultDay: DayStamp;
  /**
   * Whether defaultDay is today. Only then does the form's day move on with
   * it: at midnight during a trip, a new entry is for the new day, but the
   * form never jumps anywhere else, such as back to the trip's first day at
   * the midnight it ends.
   */
  defaultIsToday?: boolean;
  /** Called with the changed row's id so the caller can mirror just that row. */
  onChanged: (id: string) => void;
  /**
   * Which currency you were most likely handing over on a given day. The
   * caller resolves it from the itinerary; this component deliberately knows
   * nothing about regions, which keeps the destination dataset out of its
   * bundle.
   */
  currencyForDay?: (day: DayStamp) => CurrencyCode | undefined;
  /**
   * Which destination the trip was in on a day, or null if none/undated —
   * same resolver the journal uses. Optional: without it the list simply
   * offers no place filter, which is the right behaviour for an undated trip.
   */
  placeFor?: (day: DayStamp) => { name: string } | null;
}) {
  const user = useOptionalAuth()?.user;
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<CurrencyCode>("USD");
  const [rateInput, setRateInput] = useState("");
  const [category, setCategory] = useState<ExpenseCategory>("food");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  // A scan result waiting on confirmation, because it arrived while the
  // amount field already had something in it that it must not overwrite.
  const [pendingExtraction, setPendingExtraction] = useState<ReceiptExtraction | null>(null);
  // A draft held back because it looks like something already logged. Scanning
  // the same receipt twice is easy; two identical rows are hard to untangle.
  const [duplicateOf, setDuplicateOf] = useState<Expense | null>(null);
  // The row being edited, if any — the whole row rather than just its id,
  // because deciding whether an edit changed the money means comparing against
  // what was stored.
  const [editing, setEditing] = useState<Expense | null>(null);
  const editingId = editing?.id ?? null;
  // Whether a new expense is under way: any of its fields changed, a currency
  // or rate as much as an amount, or a receipt scanned into it. Cleared when
  // the form resets.
  const [started, setStarted] = useState(false);
  // Not while a row is being edited or an expense is under way: it keeps the
  // day it was started on, and the form catches up after (see
  // useFollowingDay).
  const [day, setDay] = useFollowingDay(
    defaultDay,
    defaultIsToday && editing === null && !started
  );

  // Look-alike groups this trip has already been told are genuinely separate.
  // Two coffees at the same price on one day is an ordinary Tuesday, and a
  // warning that cannot be answered is just a permanent smudge on the screen.
  const [keptApart, setKeptApart] = useState<Set<string>>(new Set());
  useEffect(() => {
    const reload = () => setKeptApart(loadTickSet(DUP_OK_ENTITY, tripId));
    reload();
    // Marks pulled from the cloud, or wiped by sign-out, land while mounted.
    window.addEventListener(TRIP_RECORDS_EVENT, reload);
    return () => window.removeEventListener(TRIP_RECORDS_EVENT, reload);
  }, [tripId]);

  // Who's on the trip, for splitting — removed people too, because an
  // expense can still name them. Re-read on record changes: a traveler added
  // on another device arrives through the same sync as everything else.
  const [everyone, setEveryone] = useState<Traveler[]>([]);
  useEffect(() => {
    const reload = () => setEveryone(listAllTravelers(tripId));
    reload();
    window.addEventListener(TRIP_RECORDS_EVENT, reload);
    return () => window.removeEventListener(TRIP_RECORDS_EVENT, reload);
  }, [tripId]);
  const travelers = useMemo(() => everyone.filter((t) => !t.removedAt), [everyone]);
  function travelerChanged(id: string) {
    setEveryone(listAllTravelers(tripId));
    if (user) void mirrorRecord(user.id, tripId, TRAVELER_ENTITY, id);
  }
  // "" is "not split". The payer carries over to the next expense (the same
  // person often pays again); who shared it goes back to everyone.
  const [paidBy, setPaidBy] = useState("");
  const [splitAmong, setSplitAmong] = useState<string[]>([]);
  // The new-expense form as it was when a row's Edit was clicked, put aside
  // while the edit loads that row into the same fields, and put back after.
  // Finishing an edit mustn't leave the next coffee split because the last
  // dinner was, or the form on the edited row's day, and mustn't lose an
  // expense half entered: Edit used to wipe it.
  const newEntry = useRef<NewEntryForm | null>(null);
  const travelerIds = useMemo(() => travelers.map((t) => t.id), [travelers]);
  const showSplit = travelers.length >= 2 || (editing != null && isSplit(editing));
  // Keep the new-expense form in step with the list. Not during an edit: the
  // row must save exactly as it says, including people this device hasn't
  // received yet — and this runs on every sync write, not just on removals.
  useEffect(() => {
    if (editing) return;
    if (!travelerIds.includes(paidBy) || travelerIds.length < 2) {
      setPaidBy("");
      setSplitAmong([]);
      return;
    }
    setSplitAmong((prev) => prev.filter((id) => travelerIds.includes(id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [travelerIds]);

  // People the row being edited names who aren't on this device's list —
  // shown, so they can be seen and taken off, rather than silently kept or
  // silently dropped.
  const extraIds = useMemo(() => {
    const named = editing && isSplit(editing) ? [editing.paidBy, ...editing.splitAmong] : [];
    return [...new Set([...named, paidBy, ...splitAmong])].filter(
      (id) => id && !travelerIds.includes(id)
    );
  }, [editing, paidBy, splitAmong, travelerIds]);

  function splitSummary(payer: string, among: string[]): string {
    const name = (id: string) => travelerLabel(id, everyone);
    if (among.length === 1 && among[0] !== payer) return `${name(payer)} paid for ${name(among[0])}`;
    if (among.length === 1) return `${name(payer)}'s own`;
    return `${name(payer)} paid, split ${among.length} ways`;
  }

  function choosePayer(id: string) {
    setPaidBy(id);
    if (id && splitAmong.length === 0) setSplitAmong(travelerIds);
  }
  function toggleSharer(id: string) {
    setStarted(true);
    setSplitAmong((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      return [...travelerIds, ...extraIds].filter((x) => x === id || prev.includes(x));
    });
  }

  function keepApart(key: string) {
    setTickIn(DUP_OK_ENTITY, tripId, key, true);
    setKeptApart((prev) => new Set(prev).add(key));
    if (user) void mirrorRecord(user.id, tripId, DUP_OK_ENTITY, key);
  }

  // How the list is being read. Deliberately not persisted: a filter is a
  // question you're asking right now, and coming back next week to a list that
  // silently hides most of your spending would read as lost data. Being
  // component state also keeps it out of localStorage, where a per-trip key is
  // one forgotten trip id away from leaking between trips.
  const [filter, setFilter] = useState<ExpenseFilter>(NO_EXPENSE_FILTER);
  const [sort, setSort] = useState<ExpenseSort>("day");
  // The page remounts per trip today, so this is belt-and-braces — but a
  // filter surviving a trip switch would hide the new trip's rows for reasons
  // invisible on screen.
  useEffect(() => {
    setFilter(NO_EXPENSE_FILTER);
    setSort("day");
  }, [tripId]);

  function toggleCategory(c: ExpenseCategory) {
    setFilter((f) => ({
      ...f,
      categories: f.categories.includes(c)
        ? f.categories.filter((x) => x !== c)
        : [...f.categories, c],
    }));
  }

  // Receipts held on this device because there was no signal when they were
  // taken. Drains itself; this only reads the result.
  const dayCurrency = currencyForDay?.(day);
  const queue = useReceiptQueue(tripId, { hintCurrency: dayCurrency });

  /**
   * Keep a read receipt with nowhere to wait, "use this?" having room for
   * one, in the list above, with any read later. Failing that, say what it
   * read, so it can still be typed in.
   */
  function holdInList(result: ReceiptExtraction) {
    void queue.hold(result).then((kept) => {
      if (kept) return;
      const read = readText(result);
      setError(
        read
          ? `Couldn't keep the receipt read as ${read} to review later: enter it by hand.`
          : "Couldn't keep a receipt to review later: scan it again, or enter it by hand."
      );
    });
  }

  // Whether the currency was picked, by hand or from a receipt, rather than
  // the day's taken; and whether the rate in the field was typed, rather than
  // the trip's filled in. An expense put back after an edit keeps a typed
  // rate, and otherwise takes the trip's current one, which may have changed
  // meanwhile.
  const currencyChosen = useRef(false);
  const rateTyped = useRef(false);

  // Follow the itinerary while the form is idle: pick a day, and the currency
  // is the one you were spending that day. Left alone once you're editing a
  // row or have started on the money (an amount, a currency or a rate of
  // your own), so it never changes under you mid-entry: not on a day picked
  // after them, nor when an expense put back after an edit takes its day back.
  useEffect(() => {
    if (editing || amount !== "" || currencyChosen.current || rateTyped.current) return;
    setCurrency(dayCurrency ?? "USD");
    // amount is deliberately not a dependency: this reacts to the day, and
    // re-running it on every keystroke is exactly what "left alone" excludes.
    // The day's currency, not currencyForDay: the journal works that out
    // afresh at midnight, and re-running then would put back the itinerary's
    // currency, and its rate, over ones chosen for an expense under way.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [day, dayCurrency, editing]);

  // Set when the form switches currency along with a rate of its own. By
  // startEdit, switching to a row's currency: that must keep the rate the row
  // was stored at, not swap in the trip's current one — otherwise a note-only
  // edit on a row logged before the trip's rate was corrected would silently
  // re-convert it. And by resetForm, switching back when an edit ends.
  const keepRate = useRef(false);

  // Show the rate this trip would use, so it can be corrected before it's used.
  useEffect(() => {
    if (keepRate.current) {
      keepRate.current = false;
      return;
    }
    rateTyped.current = false;
    if (currency === "USD") return;
    setRateInput(tripRateText(tripId, currency));
  }, [tripId, currency]);

  const rateSource = currency === "USD" ? undefined : rateFor(tripId, currency)?.source;
  const parsedRate = Number(rateInput);
  const showStaleWarning =
    rateSource === "suggested" && isSnapshotStale() && isUsableRate(parsedRate);

  /** Live "≈ $9.84" under the field, or null when there's nothing to show. */
  const preview = (() => {
    if (currency === "USD" || !amount.trim()) return null;
    const minor = parseAmountToMinor(amount, currency);
    if (minor == null || !isUsableRate(parsedRate)) return null;
    const cents = toUsdCents(minor, currency, parsedRate);
    return cents == null ? null : formatCents(cents);
  })();

  function resetForm() {
    // After an edit, the form as it was before it; after a new expense, the
    // same payer again, shared by everyone. Either way the payer only if
    // still listed, and who shared it only people still listed.
    const before = editing ? newEntry.current : null;
    const wanted = before ? before.paidBy : paidBy;
    const payer = travelerIds.length >= 2 && travelerIds.includes(wanted) ? wanted : "";
    let sharers = travelerIds;
    if (before?.started) {
      const kept = before.splitAmong.filter((id) => travelerIds.includes(id));
      // Everyone again only if all it named have left, not if it named nobody.
      if (kept.length > 0 || before.splitAmong.length === 0) sharers = kept;
    }
    setEditing(null);
    setStarted(before?.started ?? false);
    setPaidBy(payer);
    setSplitAmong(payer ? sharers : []);
    setDuplicateOf(null);
    setAmount(before?.amount ?? "");
    setNote(before?.note ?? "");
    setError(null);
    if (before) {
      setDay(before.day);
      setCategory(before.category);
      // The currency an expense under way had; else the day's, as for any
      // empty form. And never the edited row's rate, which can be one the
      // trip has since corrected: the next expense saved at it would make it
      // the trip's rate again.
      const code = before.started ? before.currency : currencyForDay?.(before.day) ?? "USD";
      if (code !== currency) keepRate.current = true;
      setCurrency(code);
      setRateInput(
        before.started && before.rateTyped ? before.rateInput : tripRateText(tripId, code)
      );
      // A scan put aside with it comes back, unless one scanned during the
      // edit is still waiting: there's room for one, and the one on screen
      // stays, so the other waits in the list above.
      if (before.pendingExtraction) {
        if (pendingExtraction) holdInList(before.pendingExtraction);
        else setPendingExtraction(before.pendingExtraction);
      }
    }
    rateTyped.current = before?.started === true && before.rateTyped;
    currencyChosen.current = before?.started === true && before.currencyChosen;
  }

  /**
   * Fill the form from a scan. Currency resolves the same way it does for a
   * fresh entry — the extracted currency wins, the itinerary is the
   * fallback — and the rate-prefill effect above (keyed on currency) picks up
   * the corresponding rate on its own; nothing extra needed here for that.
   *
   * Never calls submit(). The scan fills the same fields a human would type
   * into; nothing is saved until Add is pressed, so a misread is caught by
   * looking at it, not by a computer's confidence score.
   */
  function applyExtraction(result: ReceiptExtraction) {
    const resolved = result.currency ?? currencyForDay?.(result.day ?? day) ?? "USD";
    setCurrency(resolved);
    if (result.currency) currencyChosen.current = true;
    if (result.amount) setAmount(result.amount);
    if (result.day) setDay(result.day);
    if (result.category) setCategory(result.category);
    // Only into a blank note — a merchant name must not overwrite something
    // already typed, same rule as the amount field below.
    if (result.merchant && note.trim() === "") setNote(result.merchant);
    setPendingExtraction(null);
    setError(null);
    setStarted(true);
  }

  function handleExtracted(result: ReceiptExtraction) {
    // One is waiting on "use this?" already, which has room for one: this
    // one waits in the list above, rather than taking its place, or being
    // put in the form over it if the amount's been cleared meanwhile.
    if (pendingExtraction) {
      holdInList(result);
      return;
    }
    // A non-empty amount means someone was already mid-entry when this
    // arrived. Silently replacing what they typed would be worse than the
    // scan never having run, so it waits on an explicit "use this?" instead.
    if (amount.trim() !== "") {
      setPendingExtraction(result);
      return;
    }
    applyExtraction(result);
  }

  function submit(force = false) {
    // A cleared date field; saveExpense would refuse it, and its failure
    // message blames browser storage.
    if (!day) {
      setError("Pick a day for this expense.");
      return;
    }
    // Splitting is checked first: a currency conversion below can save a
    // trip rate, which shouldn't happen for a form that's then refused.
    // Only what's on screen is saved: a payer left picked behind hidden
    // controls must not split an expense nobody saw being split.
    const splitting = showSplit && paidBy !== "";
    if (splitting && splitAmong.length === 0) {
      setError("Pick who shared this expense, or set it to not split.");
      return;
    }
    const money =
      currency === "USD" ? buildUsdDraft() : buildForeignDraft();
    if (money === null) return;
    const draft = splitting ? { ...money, paidBy, splitAmong } : money;

    if (!force) {
      const dup = findDuplicate(expenses, { ...draft, id: editingId ?? undefined });
      if (dup) {
        setDuplicateOf(dup);
        return;
      }
    }
    setDuplicateOf(null);

    const saved = saveExpense(tripId, { ...draft, id: editingId ?? undefined });
    if (!saved) {
      setError("Couldn't save that expense. Check that browser storage is enabled.");
      return;
    }
    // A row you just typed must not vanish into a filter you set two minutes
    // ago — with the form blanking itself at the same moment, that reads as
    // the entry having been lost. Showing more than was asked for is the
    // recoverable mistake here, and the cleared controls say what happened.
    if (filterExpenses([saved], filter, placeOf).length === 0) {
      setFilter(NO_EXPENSE_FILTER);
    }
    resetForm();
    onChanged(saved.id);
  }

  function buildUsdDraft() {
    const amountCents = parseAmountToCents(amount);
    if (amountCents == null) {
      setError("Enter an amount in USD, like 12.50.");
      return null;
    }
    return { day, amountCents, category, note };
  }

  function buildForeignDraft() {
    const amountMinor = parseAmountToMinor(amount, currency);
    if (amountMinor == null) {
      setError(`Enter an amount in ${currency}, like ${CURRENCIES[currency].digits === 0 ? "250000" : "12.50"}.`);
      return null;
    }
    if (!isUsableRate(parsedRate)) {
      setError(`Enter how many ${currency} buy one US dollar.`);
      return null;
    }

    /**
     * An edit that leaves the money alone must leave the stored figures
     * alone. Re-converting a row because its note was fixed would let
     * rounding drift each time, and would silently restate what a past day
     * cost. Anything that does change the money — amount, currency, or a
     * corrected rate — is a correction, so it reconverts.
     */
    const untouched =
      editing?.foreign != null &&
      editing.foreign.currency === currency &&
      editing.foreign.amountMinor === amountMinor &&
      editing.foreign.unitsPerUsd === parsedRate;

    const amountCents = untouched
      ? editing!.amountCents
      : toUsdCents(amountMinor, currency, parsedRate);
    if (amountCents == null) {
      setError("That amount doesn't convert to a usable figure.");
      return null;
    }

    // Remember the rate for the rest of the trip, and push it like any other
    // record so the other device doesn't ask again. Not on an untouched edit:
    // that rate is the row's historical one, and writing it back would undo a
    // later correction to the trip's rate.
    if (!untouched && rateFor(tripId, currency)?.unitsPerUsd !== parsedRate) {
      if (setRate(tripId, currency, parsedRate) && user) {
        void mirrorRecord(user.id, tripId, FX_ENTITY, currency);
      }
    }

    return {
      day,
      amountCents,
      category,
      note,
      foreign: { amountMinor, currency, unitsPerUsd: parsedRate },
    };
  }

  /** Whether the row being edited has been changed in the form since Edit. */
  function editChanged(row: Expense): boolean {
    const was = formForRow(row);
    return (
      day !== was.day ||
      category !== was.category ||
      note !== was.note ||
      amount !== was.amount ||
      currency !== was.currency ||
      (was.rateInput !== null && rateInput !== was.rateInput) ||
      paidBy !== was.paidBy ||
      splitAmong.length !== was.splitAmong.length ||
      splitAmong.some((id) => !was.splitAmong.includes(id))
    );
  }

  function startEdit(expense: Expense) {
    // Open already: loading it again would throw away what's been changed.
    if (expense.id === editingId) return;
    // Switching from another row's edit drops its changes, so only if you
    // say so. Unchanged, it just switches.
    if (
      editing &&
      editChanged(editing) &&
      !window.confirm(`Discard your unsaved changes to the ${describeAmount(editing)} expense?`)
    ) {
      return;
    }
    if (!editing) {
      newEntry.current = {
        day,
        paidBy,
        splitAmong,
        category,
        amount,
        note,
        currency,
        rateInput,
        rateTyped: rateTyped.current,
        currencyChosen: currencyChosen.current,
        started,
        pendingExtraction,
      };
      // Used now, it would go into the row being edited.
      setPendingExtraction(null);
    } else if (pendingExtraction) {
      // Nor is one still waiting from the row being left for the next row:
      // it goes with the new expense, as when an edit ends, or into the list
      // above if one's waiting there already.
      if (newEntry.current && !newEntry.current.pendingExtraction) {
        newEntry.current = { ...newEntry.current, pendingExtraction };
      } else {
        holdInList(pendingExtraction);
      }
      setPendingExtraction(null);
    }
    // A warning that the new expense looks like one already logged is about
    // the new expense too: it comes up again when that's added.
    setDuplicateOf(null);
    setEditing(expense);
    const row = formForRow(expense);
    setPaidBy(row.paidBy);
    setSplitAmong(row.splitAmong);
    setDay(row.day);
    setCategory(row.category);
    setNote(row.note);
    setError(null);
    setAmount(row.amount);
    if (row.rateInput !== null) {
      // Only when the currency actually changes — otherwise the rate effect
      // doesn't run, and a leftover flag would swallow the next manual change.
      if (row.currency !== currency) keepRate.current = true;
      setRateInput(row.rateInput);
    }
    setCurrency(row.currency);
  }

  function handleRemove(expense: Expense) {
    // One tap used to delete it for good, unlike a journal entry or a
    // reservation — and the delete syncs to every device.
    if (!window.confirm(`Delete the ${describeAmount(expense)} expense? This can't be undone.`)) {
      return;
    }
    if (!removeExpense(tripId, expense.id)) {
      setError("Couldn't delete that expense.");
      return;
    }
    if (editingId === expense.id) resetForm();
    onChanged(expense.id);
  }

  /**
   * Whether another row would look exactly like this one in the list. Only
   * then is the logged time worth showing — on a unique row it's noise, and
   * on a duplicate it's the only thing telling them apart.
   */
  const hasTwin = (e: Expense) =>
    expenses.some((o) => o.id !== e.id && findDuplicate([o], e) !== undefined);

  const placeOf = useCallback(
    (day: DayStamp) => placeFor?.(day)?.name ?? null,
    [placeFor]
  );

  /**
   * Everything the filter says except the category chips. The tiles are both
   * the category control and a readout, so they show totals for the slice
   * you've narrowed to — "food in Hanoi" — while clicking one can't change
   * its own number, which would make the tiles jump as you click them.
   */
  const scoped = useMemo(
    () => filterExpenses(expenses, { ...filter, categories: [] }, placeOf),
    [expenses, filter, placeOf]
  );

  /** The rows actually rendered: scoped, then by category, then ordered. */
  const visible = useMemo(
    () =>
      sortExpenses(
        filterExpenses(scoped, {
          ...NO_EXPENSE_FILTER,
          categories: filter.categories,
        }),
        sort
      ),
    [scoped, filter.categories, sort]
  );

  // Offered from the whole trip, not from `scoped` — a place dropdown that
  // drops its own options once you pick one can't be changed back.
  const places = useMemo(
    () => (placeFor ? placesForExpenses(expenses, placeOf) : []),
    [placeFor, expenses, placeOf]
  );

  const filtering = isFilterActive(filter);
  // Below a handful of rows there is nothing to find, so the controls would be
  // pure chrome — but they must not vanish while still hiding rows, or while
  // still reordering them: deleting down to four rows with "largest first" set
  // would otherwise leave no way back to day order.
  const showFilters = expenses.length >= 5 || filtering || sort !== "day";

  // Trip totals, not filtered ones: the heading answers "what has this trip
  // cost", which a filter doesn't change. The filtered subtotal is shown with
  // the filter controls instead.
  const total = totalCents(expenses);
  const byCategory = totalsByCategory(scoped);

  // Read off the visible rows, not the whole trip: "Remove this one" deletes
  // a specific row, and offering that for rows the filter is hiding — under a
  // banner sitting above an empty list — is a delete aimed at something the
  // user can't see. Unfiltered, `visible` is every row, so the warning behaves
  // exactly as it did before.
  // Dismissed groups drop out here rather than inside findDuplicateGroups,
  // which keeps that function a statement about the data and not about what's
  // been read.
  const duplicateGroups = findDuplicateGroups(visible).filter(
    (g) => !keptApart.has(duplicateKey(g[0]))
  );

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold text-slate-900">Expenses</h2>
        <p className="text-sm text-slate-600">
          <span className="font-semibold text-slate-900">{formatCents(total)}</span>{" "}
          logged
        </p>
      </div>

      {(queue.waiting.length > 0 ||
        queue.ready.length > 0 ||
        queue.failed.length > 0) && (
        <div className="space-y-2 rounded-2xl border border-sky-200 bg-sky-50/60 p-4">
          {queue.waiting.length > 0 && (
            <p className="text-sm text-slate-700" role="status">
              📷 {queue.waiting.length} receipt
              {queue.waiting.length === 1 ? "" : "s"} waiting for signal —
              held on this device only.
            </p>
          )}

          {queue.ready.map((row) => (
            <div key={row.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-slate-800">
                Read {row.result?.amount} {row.result?.currency ?? ""}
                {row.result?.merchant ? ` at ${row.result.merchant}` : ""}
              </span>
              <button
                type="button"
                onClick={() => {
                  // There's one confirmation slot. Filling it again would drop
                  // the scan already waiting there, whose queue row is gone —
                  // so this row stays queued until that one is dealt with.
                  if (pendingExtraction) {
                    setError("Use or dismiss the scan above before reviewing another.");
                    return;
                  }
                  if (row.result) handleExtracted(row.result);
                  void queue.discard(row.id);
                }}
                className="rounded-lg bg-sky-800 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-900"
              >
                Review
              </button>
              <button
                type="button"
                onClick={() => void queue.discard(row.id)}
                className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Discard
              </button>
            </div>
          ))}

          {queue.failed.map((row) => (
            <div key={row.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-rose-700">
                Couldn&apos;t read a receipt: {row.error}
              </span>
              {/* Retry only when the photo is still here to send. */}
              {row.blob && (
                <button
                  type="button"
                  onClick={() => void queue.retry(row.id)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                onClick={() => void queue.discard(row.id)}
                className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                Discard
              </button>
            </div>
          ))}
        </div>
      )}

      <div
        className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
        onChangeCapture={() => setStarted(true)}
      >
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-500" htmlFor="expense-day">
              Day
            </label>
            <input
              id="expense-day"
              type="date"
              value={day}
              onChange={(e) => setDay(e.target.value)}
              className="mt-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500" htmlFor="expense-amount">
              Amount
            </label>
            <div className="mt-1 flex items-center gap-1.5">
              <input
                id="expense-amount"
                type="text"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") submit();
                }}
                placeholder={CURRENCIES[currency].digits === 0 ? "250000" : "12.50"}
                className="w-28 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800 outline-none focus:border-teal-500"
              />
              <select
                aria-label="Currency"
                value={currency}
                onChange={(e) => {
                  setCurrency(e.target.value as CurrencyCode);
                  currencyChosen.current = true;
                }}
                className="rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
              >
                {CURRENCY_CODES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            {preview && (
              <p className="mt-1 text-xs text-slate-500" role="status" aria-live="polite">
                ≈ {preview}
              </p>
            )}
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-500" htmlFor="expense-category">
              Category
            </label>
            <select
              id="expense-category"
              value={category}
              onChange={(e) => setCategory(e.target.value as ExpenseCategory)}
              className="mt-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
            >
              {EXPENSE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_META[c].icon} {CATEGORY_META[c].label}
                </option>
              ))}
            </select>
          </div>
          <div className="min-w-[8rem] flex-1">
            <label className="block text-xs font-medium text-slate-500" htmlFor="expense-note">
              Note (optional)
            </label>
            <input
              id="expense-note"
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submit();
              }}
              placeholder="Dinner at the market"
              className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800 outline-none focus:border-teal-500"
            />
          </div>
          <button
            type="button"
            onClick={() => submit()}
            className="rounded-lg bg-sky-800 px-4 py-2 text-sm font-semibold text-white transition hover:bg-sky-900"
          >
            {editingId ? "Save changes" : "Add"}
          </button>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-100"
            >
              Cancel
            </button>
          )}
          <ReceiptScanButton
            currencyHint={currencyForDay?.(day)}
            tripId={tripId}
            onExtracted={handleExtracted}
            onError={setError}
            onQueued={queue.refresh}
          />
        </div>

        {pendingExtraction && (
          <div
            role="status"
            className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-700"
          >
            <span>
              Read {pendingExtraction.amount} {pendingExtraction.currency ?? ""}
              {pendingExtraction.merchant ? ` at ${pendingExtraction.merchant}` : ""}
              {" "}— use this?
            </span>
            <button
              type="button"
              onClick={() => applyExtraction(pendingExtraction)}
              className="rounded-lg bg-sky-800 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-900"
            >
              Use it
            </button>
            <button
              type="button"
              onClick={() => setPendingExtraction(null)}
              className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              Dismiss
            </button>
          </div>
        )}

        {currency !== "USD" && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            <label
              className="text-xs font-medium text-slate-500"
              htmlFor="expense-rate"
            >
              1 USD =
            </label>
            <input
              id="expense-rate"
              type="text"
              inputMode="decimal"
              value={rateInput}
              onChange={(e) => {
                setRateInput(e.target.value);
                rateTyped.current = true;
              }}
              className="w-28 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800 outline-none focus:border-teal-500"
            />
            <span className="text-xs text-slate-500">
              {CURRENCIES[currency].name} ({currency})
            </span>
            {showStaleWarning && (
              // Never blocks. A stale rate you can see beats an accurate one
              // you can't, and the traveller is the one holding the receipt.
              <span className="text-xs text-amber-700">
                suggested, from {SNAPSHOT_CAPTURED_AT} — worth checking
              </span>
            )}
          </div>
        )}

        {showSplit && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            <label className="text-xs font-medium text-slate-500" htmlFor="expense-paid-by">
              Paid by
            </label>
            <select
              id="expense-paid-by"
              value={paidBy}
              onChange={(e) => choosePayer(e.target.value)}
              className="rounded-lg border border-slate-300 px-2 py-1 text-sm text-slate-800"
            >
              <option value="">Not split</option>
              {travelers.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
              {extraIds.map((id) => (
                <option key={id} value={id}>
                  {travelerLabel(id, everyone)}
                </option>
              ))}
            </select>
            {paidBy && (
              <>
                <span className="text-xs font-medium text-slate-500">split between</span>
                {[...travelerIds, ...extraIds].map((id) => {
                  const on = splitAmong.includes(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleSharer(id)}
                      className={`rounded-full border px-2.5 py-0.5 text-xs transition ${
                        on
                          ? "border-teal-500 bg-teal-50 font-semibold text-teal-800"
                          : "border-slate-200 text-slate-500 hover:border-slate-300"
                      }`}
                    >
                      {travelerLabel(id, everyone)}
                    </button>
                  );
                })}
              </>
            )}
          </div>
        )}

        {duplicateOf && (
          <div
            role="alert"
            className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
          >
            <span>
              You already logged {describeAmount(duplicateOf)} for{" "}
              {CATEGORY_META[duplicateOf.category].label.toLowerCase()} on{" "}
              {fmtShortDay(duplicateOf.day)} at {loggedAt(duplicateOf)}
              {duplicateOf.note ? ` (${duplicateOf.note})` : ""}. Scanned it twice?
            </span>
            <button
              type="button"
              onClick={() => submit(true)}
              className="rounded-lg bg-sky-800 px-2.5 py-1 text-xs font-semibold text-white hover:bg-sky-900"
            >
              Add anyway
            </button>
            <button
              type="button"
              onClick={() => setDuplicateOf(null)}
              className="rounded-lg border border-amber-400 px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100"
            >
              Cancel
            </button>
          </div>
        )}

        {error && (
          <p role="alert" className="mt-2 text-sm text-rose-700">
            {error}
          </p>
        )}
      </div>

      <SplitPanel
        tripId={tripId}
        everyone={everyone}
        expenses={expenses}
        onTravelerChanged={travelerChanged}
      />

      {expenses.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
          No expenses logged yet. Totals are in USD.
        </p>
      ) : (
        <>
          {/* The breakdown doubles as the category filter — the numbers were
              already here, and the thing you want after reading "Lodging
              $840" is the rows behind it. */}
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            {EXPENSE_CATEGORIES.map((c) => {
              const on = filter.categories.includes(c);
              return (
                <li key={c}>
                  <button
                    type="button"
                    onClick={() => toggleCategory(c)}
                    aria-pressed={on}
                    aria-label={`${CATEGORY_META[c].label}, ${formatCents(
                      byCategory[c]
                    )} — ${on ? "stop filtering by this" : "show only these"}`}
                    className={`w-full rounded-xl border px-3 py-2 text-center transition ${
                      on
                        ? "border-teal-600 bg-teal-50 ring-1 ring-teal-600"
                        : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
                    }`}
                  >
                    <div className="text-lg" aria-hidden>
                      {CATEGORY_META[c].icon}
                    </div>
                    <div className="text-xs text-slate-500">
                      {CATEGORY_META[c].label}
                    </div>
                    <div className="text-sm font-semibold text-slate-900">
                      {formatCents(byCategory[c])}
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>

          {showFilters && (
            <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-end gap-3">
                <div className="min-w-[9rem] flex-1">
                  <label
                    className="block text-xs font-medium text-slate-500"
                    htmlFor="expense-search"
                  >
                    Search notes
                  </label>
                  <input
                    id="expense-search"
                    type="search"
                    value={filter.query}
                    onChange={(e) =>
                      setFilter((f) => ({ ...f, query: e.target.value }))
                    }
                    placeholder="market, hotel, taxi…"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800 outline-none focus:border-teal-500"
                  />
                </div>

                {/* One-stop trips get no dropdown: the only option would be
                    the whole list. Once a place is chosen the control stays
                    even if the trip collapses to one place under it —
                    otherwise the filter is still on with nothing to turn it
                    off but a blanket clear. */}
                {(places.length > 1 || filter.place !== null) && (
                  <div>
                    <label
                      className="block text-xs font-medium text-slate-500"
                      htmlFor="expense-place"
                    >
                      Destination
                    </label>
                    <select
                      id="expense-place"
                      value={filter.place ?? ""}
                      onChange={(e) =>
                        setFilter((f) => ({
                          ...f,
                          place: e.target.value || null,
                        }))
                      }
                      className="mt-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
                    >
                      <option value="">Anywhere</option>
                      {places.map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label
                    className="block text-xs font-medium text-slate-500"
                    htmlFor="expense-from"
                  >
                    From
                  </label>
                  <input
                    id="expense-from"
                    type="date"
                    value={filter.from}
                    onChange={(e) =>
                      setFilter((f) => ({ ...f, from: e.target.value }))
                    }
                    className="mt-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
                  />
                </div>
                <div>
                  <label
                    className="block text-xs font-medium text-slate-500"
                    htmlFor="expense-to"
                  >
                    To
                  </label>
                  <input
                    id="expense-to"
                    type="date"
                    value={filter.to}
                    onChange={(e) =>
                      setFilter((f) => ({ ...f, to: e.target.value }))
                    }
                    className="mt-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
                  />
                </div>

                <div>
                  <label
                    className="block text-xs font-medium text-slate-500"
                    htmlFor="expense-sort"
                  >
                    Sort
                  </label>
                  <select
                    id="expense-sort"
                    value={sort}
                    onChange={(e) => setSort(e.target.value as ExpenseSort)}
                    className="mt-1 rounded-lg border border-slate-300 px-2 py-1.5 text-sm text-slate-800"
                  >
                    <option value="day">Newest first</option>
                    <option value="amount">Largest first</option>
                  </select>
                </div>
              </div>

              {/* Always mounted, empty until it has something to say: a live
                  region inserted at the same moment as its text is not
                  announced, which would silence exactly the announcement that
                  matters — that rows are now hidden. */}
              <div
                className={`flex flex-wrap items-center gap-3 text-sm ${
                  filtering ? "mt-3 border-t border-slate-100 pt-3" : ""
                }`}
              >
                <p className="text-slate-600" role="status" aria-live="polite">
                  {filtering && (
                    <>
                      Showing{" "}
                      <span className="font-semibold text-slate-900">
                        {visible.length}
                      </span>{" "}
                      of {expenses.length} ·{" "}
                      <span className="font-semibold text-slate-900">
                        {formatCents(totalCents(visible))}
                      </span>
                    </>
                  )}
                </p>
                {filtering && (
                  <button
                    type="button"
                    onClick={() => setFilter(NO_EXPENSE_FILTER)}
                    className="rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            </div>
          )}

          {duplicateGroups.map((group) => {
            const key = duplicateKey(group[0]);
            const [first] = group;
            return (
              <div
                key={key}
                role="status"
                className="rounded-2xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
              >
                <p className="font-medium">
                  {group.length} entries on {fmtShortDay(first.day)} look like the
                  same {CATEGORY_META[first.category].label.toLowerCase()} —{" "}
                  {describeAmount(first)} each.
                </p>
                <ul className="mt-2 space-y-1">
                  {group.map((e) => (
                    <li key={e.id} className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate text-xs">
                        {e.note || "no note"}{" "}
                        <span className="text-amber-700">· logged {loggedAt(e)}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => handleRemove(e)}
                        aria-label={`Remove the ${describeAmount(e)} expense logged at ${loggedAt(e)}`}
                        className="flex-none rounded-lg border border-amber-400 px-2 py-0.5 text-xs font-medium hover:bg-amber-100"
                      >
                        Remove this one
                      </button>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  onClick={() => keepApart(key)}
                  className="mt-2 text-xs font-medium underline hover:no-underline"
                >
                  They&apos;re different — keep both
                </button>
              </div>
            );
          })}

          {visible.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">
              No expenses match these filters.{" "}
              <button
                type="button"
                onClick={() => setFilter(NO_EXPENSE_FILTER)}
                className="font-medium text-teal-700 underline hover:no-underline"
              >
                Clear them
              </button>{" "}
              to see all {expenses.length}.
            </p>
          ) : (
          <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            {visible.map((e) => (
              <li
                key={e.id}
                className={`flex items-center gap-3 px-4 py-2.5 ${
                  editingId === e.id ? "bg-amber-50" : ""
                }`}
              >
                <span aria-hidden>{CATEGORY_META[e.category].icon}</span>
                <span className="w-16 flex-none text-xs text-slate-500">
                  {fmtShortDay(e.day)}
                </span>
                <span className="min-w-0 flex-1 truncate text-sm text-slate-700">
                  {e.note || CATEGORY_META[e.category].label}
                  {hasTwin(e) && (
                    <span className="ml-1.5 text-xs text-slate-400">
                      logged {loggedAt(e)}
                    </span>
                  )}
                  {isSplit(e) && (
                    <span className="ml-1.5 text-xs text-slate-400">
                      · {splitSummary(e.paidBy, e.splitAmong)}
                    </span>
                  )}
                </span>
                <span className="flex-none text-sm font-medium text-slate-900">
                  {describeAmount(e)}
                </span>
                <button
                  type="button"
                  onClick={() => startEdit(e)}
                  aria-label={`Edit ${describeAmount(e)} expense${hasTwin(e) ? `, logged ${loggedAt(e)}` : ""}`}
                  className="flex-none text-xs font-medium text-teal-700 hover:underline"
                >
                  Edit
                </button>
                <button
                  type="button"
                  onClick={() => handleRemove(e)}
                  aria-label={`Delete ${describeAmount(e)} expense${hasTwin(e) ? `, logged ${loggedAt(e)}` : ""}`}
                  className="flex-none text-xs font-medium text-rose-600 hover:underline"
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
          )}
        </>
      )}
    </section>
  );
}
