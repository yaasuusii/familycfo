import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { useCategories, useCategoryRules } from "@/hooks/useFinanceData";
import { useInbox, fetchExistingRefs, importRows } from "@/hooks/useSmsInbox";
import { parseSmsBlob } from "@/lib/sms-parse";
import { planImport, splitNote, UNCATEGORIZED, type PlannedRow } from "@/lib/sms-import";
import { formatETB } from "@/lib/format";
import { Money, Panel, SectionHeader } from "@/components/finance";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { ArrowDownLeft, ArrowLeftRight, ArrowUpRight, CheckCircle2, ClipboardPaste, Loader2 } from "lucide-react";

const INCOME_SOURCES = ["Salary", "Business", "Loan Taken", "Reimbursement", "Other"];
const ACCOUNT_LABEL: Record<string, string> = { "127": "Telebirr", CBE: "CBE", BOA: "BOA", Cash: "Cash" };
const today = () => new Date().toISOString().slice(0, 10);

export default function Inbox() {
  const { data: inbox = [], isLoading } = useInbox();
  const [tab, setTab] = useState("review");

  return (
    <div className="space-y-6">
      <div>
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">Family CFO</p>
        <h2 className="font-display text-3xl font-semibold tracking-tight">Inbox</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Bank messages come in here. Anything the app can't place waits for one tap from you.
        </p>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="review">To review{inbox.length > 0 ? ` (${inbox.length})` : ""}</TabsTrigger>
          <TabsTrigger value="paste">Paste messages</TabsTrigger>
        </TabsList>
        <TabsContent value="review" className="mt-4">
          <ReviewList items={inbox} loading={isLoading} onPaste={() => setTab("paste")} />
        </TabsContent>
        <TabsContent value="paste" className="mt-4">
          <PasteImport onDone={(needsReview) => needsReview && setTab("review")} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/* ── Review: one tap per payment, and the app remembers ── */

type InboxItem = NonNullable<ReturnType<typeof useInbox>["data"]>[number];

function ReviewList({ items, loading, onPaste }: { items: InboxItem[]; loading: boolean; onPaste: () => void }) {
  const queryClient = useQueryClient();
  const { data: categories = [] } = useCategories();
  const [remember, setRemember] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ["expenses"] });
    queryClient.invalidateQueries({ queryKey: ["category_rules"] });
  };

  const setCategory = async (item: InboxItem, category: string) => {
    if (busy) return;
    setBusy(item.id);
    try {
      const who = splitNote(item.notes).text;
      const learn = who !== "" && (remember[item.id] ?? true);
      // Everything from the same payee still waiting goes with it.
      const sameWho = learn ? items.filter((i) => splitNote(i.notes).text.toLowerCase() === who.toLowerCase()) : [item];
      const { error } = await supabase.from("expenses").update({ category }).in("id", sameWho.map((i) => i.id));
      if (error) { toast.error(error.message); return; }

      let remembered = false;
      if (learn) {
        const { error: ruleErr } = await supabase
          .from("category_rules")
          .upsert({ keyword: who.toLowerCase(), category, match_type: "recipient" }, { onConflict: "keyword" });
        remembered = !ruleErr;
      }
      const extra = sameWho.length - 1;
      toast.success(
        [
          `${who || formatETB(Number(item.amount))} → ${category}`,
          extra > 0 ? `${extra} more moved with it` : null,
          learn ? (remembered ? "remembered for next time" : "saved, but could not remember it yet") : null,
        ].filter(Boolean).join(" · "),
      );
      refresh();
    } finally {
      setBusy(null);
    }
  };

  const markTransfer = async (item: InboxItem) => {
    if (busy) return;
    setBusy(item.id);
    try {
      const { error } = await supabase
        .from("expenses").update({ category: "Transfer", is_self_transfer: true }).eq("id", item.id);
      if (error) { toast.error(error.message); return; }
      toast.success("Marked as a move between your own accounts — not counted as spending");
      refresh();
    } finally {
      setBusy(null);
    }
  };

  if (loading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-20 rounded-2xl" />)}
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <Panel className="flex flex-col items-center gap-3 py-12 text-center">
        <CheckCircle2 className="h-9 w-9 text-success" />
        <div>
          <p className="font-display text-lg font-semibold text-foreground">Nothing to review</p>
          <p className="text-sm text-muted-foreground">Every imported payment has a category.</p>
        </div>
        <Button variant="outline" onClick={onPaste}><ClipboardPaste className="mr-2 h-4 w-4" />Paste messages</Button>
      </Panel>
    );
  }

  const total = items.reduce((s, i) => s + Number(i.amount), 0);

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        {items.length} {items.length === 1 ? "payment" : "payments"} · {formatETB(total)} not yet in any category
      </p>
      {items.map((item) => {
        const { text: who, url } = splitNote(item.notes);
        return (
          <Panel key={item.id} className="space-y-3 p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">
                  {who || `${ACCOUNT_LABEL[item.payment_method] ?? item.payment_method} payment — no name in the message`}
                </p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                  <span>{item.date}</span>
                  <span>· {ACCOUNT_LABEL[item.payment_method] ?? item.payment_method}</span>
                  {url && (
                    <a href={url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
                      View receipt
                    </a>
                  )}
                </p>
              </div>
              <Money amount={Number(item.amount)} className="shrink-0 text-base font-semibold text-foreground" />
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Select value="" onValueChange={(v) => setCategory(item, v)} disabled={busy === item.id}>
                <SelectTrigger className="h-10 w-full sm:w-52" aria-label="Choose category">
                  <SelectValue placeholder="Choose category…" />
                </SelectTrigger>
                <SelectContent>
                  {categories.map((c) => <SelectItem key={c.id} value={c.name}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
              {who && (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <Checkbox
                    checked={remember[item.id] ?? true}
                    onCheckedChange={(v) => setRemember((r) => ({ ...r, [item.id]: v === true }))}
                  />
                  Always use it for {who}
                </label>
              )}
              <Button variant="ghost" size="sm" className="ml-auto" onClick={() => markTransfer(item)} disabled={busy === item.id}>
                <ArrowLeftRight className="mr-1.5 h-3.5 w-3.5" />My own transfer
              </Button>
            </div>
          </Panel>
        );
      })}
    </div>
  );
}

/* ── Paste: many messages at once, preview, then save ── */

type Skipped = { reason: string; raw: string };

function PasteImport({ onDone }: { onDone: (needsReview: boolean) => void }) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { data: categories = [] } = useCategories();
  const { data: rules = [] } = useCategoryRules();
  const [text, setText] = useState("");
  const [rows, setRows] = useState<PlannedRow[] | null>(null);
  const [skipped, setSkipped] = useState<Skipped[]>([]);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);

  const fresh = useMemo(() => (rows ?? []).filter((r) => r.status === "new"), [rows]);
  const dupes = (rows ?? []).length - fresh.length;

  const read = async () => {
    if (!text.trim() || reading) return;
    setReading(true);
    try {
      const results = parseSmsBlob(text);
      const txs = results.flatMap((r) => (r.ok ? [r.tx] : []));
      const refs = txs.flatMap((t) => (t.receiptRef ? [t.receiptRef] : []));
      const existingRefs = await fetchExistingRefs(refs);
      setRows(planImport(txs, { existingRefs, rules, fallbackDate: today() }));
      setSkipped(results.flatMap((r) => (r.ok ? [] : [{ reason: r.reason, raw: r.raw }])));
      if (txs.length === 0) toast.error("No bank transactions found in that text");
    } catch (err) {
      toast.error(`Could not check for duplicates: ${(err as Error).message}`);
    } finally {
      setReading(false);
    }
  };

  const patch = (key: string, change: Partial<PlannedRow>) =>
    setRows((rs) => (rs ?? []).map((r) => (r.key === key && r.status === "new" ? { ...r, ...change } : r)));

  const save = async () => {
    if (!user || saving || fresh.length === 0) return;
    setSaving(true);
    try {
      const outcome = await importRows(fresh, user.id);
      const needsReview = fresh.some((r) => r.table === "expenses" && r.category === UNCATEGORIZED);
      const parts = [
        `${outcome.added} saved`,
        outcome.duplicates > 0 ? `${outcome.duplicates} were already there` : null,
        outcome.failed.length > 0 ? `${outcome.failed.length} failed` : null,
      ].filter(Boolean).join(" · ");
      if (outcome.failed.length > 0) toast.error(`${parts} — ${outcome.failed[0]}`);
      else toast.success(parts);
      queryClient.invalidateQueries({ queryKey: ["expenses"] });
      queryClient.invalidateQueries({ queryKey: ["income"] });
      if (outcome.failed.length === 0) {
        setText("");
        setRows(null);
        setSkipped([]);
        onDone(needsReview);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <Panel className="space-y-3">
        <SectionHeader title="Paste bank messages" caption="Telebirr (127), CBE and BOA — as many as you like, in any order" />
        <Textarea
          value={text}
          onChange={(e) => { setText(e.target.value); setRows(null); setSkipped([]); }}
          placeholder={"Dear Yasin\nYou have transferred ETB 500.00 to …"}
          className="min-h-40 font-mono text-xs"
          aria-label="Bank messages"
        />
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">Messages already saved are skipped — pasting twice is safe.</p>
          <Button onClick={read} disabled={!text.trim() || reading}>
            {reading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Read messages
          </Button>
        </div>
      </Panel>

      {rows && rows.length > 0 && (
        <Panel className="space-y-3">
          <SectionHeader
            title={`${fresh.length} new`}
            caption={[
              dupes > 0 ? `${dupes} already saved` : null,
              skipped.length > 0 ? `${skipped.length} not transactions` : null,
            ].filter(Boolean).join(" · ") || "Check them, then save"}
            action={
              <Button onClick={save} disabled={saving || fresh.length === 0}>
                {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                Save {fresh.length}
              </Button>
            }
          />
          <div className="divide-y">
            {rows.map((r) => (
              <PreviewRow key={r.key + r.status} row={r} categories={categories.map((c) => c.name)} onChange={(c) => patch(r.key, c)} />
            ))}
          </div>
        </Panel>
      )}

      {skipped.length > 0 && (
        <details className="card-soft p-4 text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            {skipped.length} {skipped.length === 1 ? "message" : "messages"} left out
          </summary>
          <ul className="mt-3 space-y-2">
            {skipped.map((s, i) => (
              <li key={i} className="text-xs">
                <span className="font-medium text-foreground">{s.reason}</span>
                <span className="block truncate text-muted-foreground">{s.raw}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function PreviewRow({
  row, categories, onChange,
}: {
  row: PlannedRow; categories: string[]; onChange: (change: Partial<PlannedRow>) => void;
}) {
  const isDupe = row.status === "duplicate";
  const isExpense = row.table === "expenses";
  const Icon = row.is_self_transfer ? ArrowLeftRight : isExpense ? ArrowUpRight : ArrowDownLeft;
  const dateGuessed = row.tx.date == null;

  return (
    <div className={`space-y-2 py-3 ${isDupe ? "opacity-50" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-2.5">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted">
            <Icon className={`h-4 w-4 ${row.is_self_transfer ? "text-muted-foreground" : isExpense ? "text-destructive" : "text-success"}`} />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-foreground">
              {row.tx.counterparty ?? "No name in the message"}
            </p>
            <p className="text-xs text-muted-foreground">
              {row.date} · {ACCOUNT_LABEL[row.payment_method]} · {isExpense ? "money out" : "money in"}
              {row.tx.fee > 0 ? ` · fee ${formatETB(row.tx.fee)}` : ""}
            </p>
          </div>
        </div>
        <div className="shrink-0 text-right">
          <Money amount={row.amount} className="text-sm font-semibold text-foreground" />
          {isDupe && <p className="text-[11px] text-muted-foreground">already saved</p>}
        </div>
      </div>

      {!isDupe && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pl-[2.625rem]">
          {isExpense ? (
            <Select value={row.category} onValueChange={(v) => onChange({ category: v })}>
              <SelectTrigger className="h-9 w-44" aria-label="Category"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={UNCATEGORIZED}>Decide later</SelectItem>
                {categories.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
                {row.category !== UNCATEGORIZED && !categories.includes(row.category) && (
                  <SelectItem value={row.category}>{row.category}</SelectItem>
                )}
              </SelectContent>
            </Select>
          ) : (
            <Select value={row.source} onValueChange={(v) => onChange({ source: v })}>
              <SelectTrigger className="h-9 w-44" aria-label="Income source"><SelectValue /></SelectTrigger>
              <SelectContent>
                {INCOME_SOURCES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
            <Switch checked={row.is_self_transfer} onCheckedChange={(v) => onChange({ is_self_transfer: v })} />
            Between my own accounts
          </label>
          {dateGuessed && (
            <label className="flex items-center gap-2 text-xs text-warning">
              No date in message
              <Input type="date" value={row.date} onChange={(e) => onChange({ date: e.target.value })} className="h-9 w-40 text-foreground" />
            </label>
          )}
        </div>
      )}
    </div>
  );
}
