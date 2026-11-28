/**
 * Turn parsed bank SMS into rows ready for the income / expenses tables.
 *
 * Decides, for each message: is it already saved (same bank reference), which
 * category it belongs to (from the household's own rules), and whether it is
 * just money moving between the family's own accounts. Pure — callers fetch the
 * existing references and rules, then insert the rows this returns.
 */
import type { ParsedSms, SmsBank } from "./sms-parse.ts";

/** Category given to imported spend nothing could classify — the review inbox. */
export const UNCATEGORIZED = "Uncategorized";

export type CategoryRule = { keyword: string; category: string; match_type: string | null };

export type PlannedRow = {
  /** Stable identity within a batch (bank ref, or a fingerprint when there is none). */
  key: string;
  table: "expenses" | "income";
  status: "new" | "duplicate";
  date: string;
  amount: number;
  payment_method: SmsBank;
  /** Expenses only. */
  category: string;
  /** Income only. */
  source: string;
  is_self_transfer: boolean;
  notes: string;
  /** How the category was decided — null means it needs a human. */
  matchedBy: "recipient" | "keyword" | "kind" | "transfer" | null;
  tx: ParsedSms;
};

/** Split a stored note back into its name part and its receipt link. */
export function splitNote(notes: string | null | undefined): { text: string; url: string | null } {
  if (!notes) return { text: "", url: null };
  const url = notes.match(/https?:\/\/\S+/)?.[0] ?? null;
  const text = (url ? notes.replace(url, "") : notes).replace(/\s*·\s*$/, "").replace(/^\s*·\s*/, "").trim();
  return { text, url };
}

/** Bank reference embedded in a stored note (same patterns the database indexes). */
export function refFromNotes(notes: string | null | undefined): string | null {
  if (!notes) return null;
  const m =
    notes.match(/receipt\/([A-Za-z0-9]+)/) ||
    notes.match(/[?&]id=([A-Za-z0-9]+)/) ||
    notes.match(/[?&]trx=([A-Za-z0-9]+)/) ||
    notes.match(/\bref ([A-Z0-9]{8,})/);
  return m ? m[1] : null;
}

/** Note format: "<who> · <receipt link>". The link keeps the dedup reference. */
export function buildNote(tx: ParsedSms): string {
  const tail = tx.receiptUrl ?? (tx.receiptRef ? `ref ${tx.receiptRef}` : null);
  return [tx.counterparty, tail].filter(Boolean).join(" · ");
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function matchCategory(
  rules: CategoryRule[],
  tx: ParsedSms,
): { category: string; matchedBy: PlannedRow["matchedBy"] } {
  const name = (tx.counterparty ?? "").toLowerCase();
  if (name) {
    for (const r of rules) {
      if (r.match_type === "recipient" && r.keyword.toLowerCase() === name) {
        return { category: r.category, matchedBy: "recipient" };
      }
    }
    // Longest keyword first so "home paper" wins over "home".
    const keywords = rules
      .filter((r) => r.match_type === "keyword" || !r.match_type)
      .sort((a, b) => b.keyword.length - a.keyword.length);
    for (const r of keywords) {
      const kw = r.keyword.toLowerCase().trim();
      // Whole-word match, so "meat" does not fire on a name like "Meatu".
      if (kw && new RegExp("(^|[^a-z])" + escapeRe(kw) + "([^a-z]|$)").test(name)) {
        return { category: r.category, matchedBy: "keyword" };
      }
    }
  }
  if (tx.kind === "airtime") return { category: "Phone & Internet", matchedBy: "kind" };
  if (tx.kind === "wallet_to_bank") return { category: "Transfer", matchedBy: "kind" };
  return { category: UNCATEGORIZED, matchedBy: null };
}

const dayDiff = (a: string, b: string) =>
  Math.abs(new Date(a + "T00:00:00Z").getTime() - new Date(b + "T00:00:00Z").getTime()) / 86400000;

export function planImport(
  txs: ParsedSms[],
  opts: { existingRefs?: Set<string>; rules?: CategoryRule[]; fallbackDate: string },
): PlannedRow[] {
  const existing = opts.existingRefs ?? new Set<string>();
  const rules = opts.rules ?? [];
  const seen = new Set<string>();
  const rows: PlannedRow[] = [];

  for (const tx of txs) {
    const date = tx.date ?? opts.fallbackDate;
    const key = tx.receiptRef ?? `${tx.bank}|${date}|${tx.direction}|${tx.amount}|${tx.counterparty ?? ""}`;
    const duplicate = seen.has(key) || (tx.receiptRef != null && existing.has(tx.receiptRef));
    seen.add(key);

    const isExpense = tx.direction === "out";
    const cat = isExpense ? matchCategory(rules, tx) : { category: "", matchedBy: null };
    rows.push({
      key,
      table: isExpense ? "expenses" : "income",
      status: duplicate ? "duplicate" : "new",
      date,
      amount: tx.amount,
      payment_method: tx.bank,
      category: cat.category,
      source: isExpense ? "" : "Other",
      // A top-up arriving from a bank with no person's name is the family's own money.
      is_self_transfer: tx.kind === "bank_to_wallet",
      notes: buildNote(tx),
      matchedBy: cat.matchedBy,
      tx,
    });
  }

  // Pair the two halves of a move between own accounts: the bank's debit SMS
  // and Telebirr's "received from <bank>" SMS (or the reverse direction).
  const paired = new Set<PlannedRow>();
  const pair = (walletSide: PlannedRow, wantTable: "expenses" | "income") => {
    const other = rows.find(
      (r) =>
        !paired.has(r) &&
        r !== walletSide &&
        r.table === wantTable &&
        r.payment_method !== "127" &&
        r.amount === walletSide.amount &&
        dayDiff(r.date, walletSide.date) <= 1,
    );
    if (!other) return;
    paired.add(other).add(walletSide);
    for (const r of [other, walletSide]) {
      r.is_self_transfer = true;
      if (r.table === "expenses") {
        r.category = "Transfer";
        r.matchedBy = "transfer";
      }
    }
  };
  for (const r of rows) {
    if (r.tx.kind === "bank_to_wallet") pair(r, "expenses");
    else if (r.tx.kind === "wallet_to_bank") pair(r, "income");
  }

  return rows;
}

/** Shape a planned row for insertion. */
export function toInsert(row: PlannedRow, userId: string): Record<string, unknown> {
  const base = {
    user_id: userId,
    date: row.date,
    amount: row.amount,
    payment_method: row.payment_method,
    notes: row.notes || null,
    is_self_transfer: row.is_self_transfer,
    is_auto_generated: true,
  };
  return row.table === "expenses"
    ? { ...base, category: row.category || UNCATEGORIZED }
    : { ...base, source: row.source || "Other" };
}
