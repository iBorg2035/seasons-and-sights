/**
 * Who owes whom, from expenses that say who paid and who shared them.
 *
 * All in integer USD cents, the figure every total in the app is already
 * kept in. An expense split three ways rarely divides evenly, so the odd
 * cents go to the first people in the split, one each — every split adds
 * back up to exactly what was paid, so the balances always sum to zero and
 * no cent is created or lost by rounding.
 */

export interface Splittable {
  amountCents: number;
  paidBy?: string;
  splitAmong?: string[];
}

/** Each person's share of one expense, in split order. */
export function shares(amountCents: number, among: string[]): Map<string, number> {
  const out = new Map<string, number>();
  if (among.length === 0) return out;
  const base = Math.floor(amountCents / among.length);
  const extra = amountCents - base * among.length;
  among.forEach((id, i) => out.set(id, base + (i < extra ? 1 : 0)));
  return out;
}

/** Whether an expense takes part in splitting at all. */
export function isSplit(e: Splittable): e is Splittable & { paidBy: string; splitAmong: string[] } {
  return typeof e.paidBy === "string" && Array.isArray(e.splitAmong) && e.splitAmong.length > 0;
}

/**
 * Net position per person: positive is owed money, negative owes it.
 * Unsplit expenses (everything logged before splitting existed) don't count.
 */
export function balances(expenses: Splittable[]): Map<string, number> {
  const net = new Map<string, number>();
  const add = (id: string, cents: number) => net.set(id, (net.get(id) ?? 0) + cents);
  for (const e of expenses) {
    if (!isSplit(e)) continue;
    add(e.paidBy, e.amountCents);
    for (const [id, share] of shares(e.amountCents, e.splitAmong)) add(id, -share);
  }
  return net;
}

export interface Transfer {
  from: string;
  to: string;
  cents: number;
}

/**
 * A short list of payments that settles everyone: the biggest debtor pays the
 * biggest creditor, repeatedly. At most n−1 payments for n people, and ties
 * are broken by id so the same expenses always give the same answer — a
 * list that reshuffles on every visit reads as a different amount owed.
 */
export function settleUp(net: Map<string, number>): Transfer[] {
  const byAmount = (a: [string, number], b: [string, number]) =>
    b[1] - a[1] || a[0].localeCompare(b[0]);
  const creditors = [...net].filter(([, c]) => c > 0).sort(byAmount);
  const debtors = [...net]
    .filter(([, c]) => c < 0)
    .map(([id, c]) => [id, -c] as [string, number])
    .sort(byAmount);

  const out: Transfer[] = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(debtors[i][1], creditors[j][1]);
    out.push({ from: debtors[i][0], to: creditors[j][0], cents: pay });
    debtors[i][1] -= pay;
    creditors[j][1] -= pay;
    if (debtors[i][1] === 0) i++;
    if (creditors[j][1] === 0) j++;
  }
  return out;
}

/** How many saved expenses mention a person, as payer or sharer. */
export function usesOf(id: string, expenses: Splittable[]): number {
  return expenses.filter(
    (e) => isSplit(e) && (e.paidBy === id || e.splitAmong.includes(id))
  ).length;
}
