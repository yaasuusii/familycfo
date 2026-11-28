import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { UNCATEGORIZED, refFromNotes, toInsert, type PlannedRow } from "@/lib/sms-import";

/** Imported spend still waiting for a category — the signed-in user's own rows. */
export function useInbox() {
  const { user } = useAuth();
  return useQuery({
    // Under the "expenses" key so every existing invalidation refreshes it too.
    queryKey: ["expenses", "inbox", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("expenses")
        .select("*")
        .eq("category", UNCATEGORIZED)
        .eq("user_id", user!.id)
        .order("date", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

/**
 * Which of these bank references are already saved? Asked by reference rather
 * than by loading every note, so it stays correct as the tables grow.
 */
export async function fetchExistingRefs(refs: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  const unique = [...new Set(refs.filter((r) => /^[A-Za-z0-9]+$/.test(r)))];
  for (let i = 0; i < unique.length; i += 50) {
    const chunk = unique.slice(i, i + 50);
    // Bank of Abyssinia slips (…?trx=REF) are not covered by the receipt_ref
    // column, so those are matched on the note text as well.
    const filter = [`receipt_ref.in.(${chunk.join(",")})`, ...chunk.map((r) => `notes.ilike.*${r}*`)].join(",");
    for (const table of ["expenses", "income"] as const) {
      const { data, error } = await supabase.from(table).select("receipt_ref, notes").or(filter);
      if (error) throw error;
      for (const row of data ?? []) {
        const ref = row.receipt_ref ?? refFromNotes(row.notes);
        if (ref) found.add(ref);
      }
    }
  }
  return found;
}

export type ImportOutcome = { added: number; duplicates: number; failed: string[] };

/** Insert one at a time so a row the database rejects never sinks the rest. */
export async function importRows(rows: PlannedRow[], userId: string): Promise<ImportOutcome> {
  const outcome: ImportOutcome = { added: 0, duplicates: 0, failed: [] };
  for (const row of rows) {
    if (row.status !== "new") continue;
    const payload = toInsert(row, userId);
    const { error } =
      row.table === "expenses"
        ? await supabase.from("expenses").insert(payload as never)
        : await supabase.from("income").insert(payload as never);
    if (!error) outcome.added++;
    else if (error.code === "23505") outcome.duplicates++; // unique receipt reference — already saved
    else outcome.failed.push(`${row.date} ${row.amount}: ${error.message}`);
  }
  return outcome;
}
