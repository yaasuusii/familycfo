import { useEffect, useMemo, useState } from "react";
import { format, parseISO } from "date-fns";
import { AlertTriangle, ChevronDown, Info, Loader2, Minus, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Money, Panel, Reveal, SectionHeader } from "@/components/finance";
import { cn } from "@/lib/utils";
import {
  addDays,
  computeBook,
  countLines,
  dayLosses,
  lossesBetween,
  monthEnd,
  monthStart,
  monthTotals,
  parseAmount,
  periodTotals,
  round2,
  serviceProfit,
  weekStart,
  weekTotals,
  type CountLine,
  type DayLoss,
  type DayResult,
  type LossTotals,
  type DaySheet,
  type Opening,
  type Problem,
  type Totals,
} from "@/lib/dollar-book";
import {
  localToday,
  useDollarBook,
  type BookActions,
  type BookData,
  type BookService,
} from "@/hooks/useDollarBook";

// Dollar book — the booking business's daily dollar/birr cash flow.
// Its own page and its own tables: nothing here enters the family totals.

const GOOD = "hsl(var(--success))";
const BAD = "hsl(var(--destructive))";

const day = (d: string) => format(parseISO(d), "EEE d MMM");
const dayLong = (d: string) => format(parseISO(d), "EEE d MMM yyyy");
const plain = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const etb = (n: number) => `ETB ${plain(n)}`;
const usd = (n: number) => `USD ${plain(n)}`;

const bookings = (n: number) => `${plain(n)} ${n === 1 ? "booking" : "bookings"}`;

/** "USD 20 · about ETB 3,640", or dollars only when no rate is known. */
function lossCost(l: { usd: number; etb: number | null; etbIncomplete?: boolean }): string {
  if (l.etb == null || l.etbIncomplete) return usd(l.usd);
  return `${usd(l.usd)} · about ${etb(l.etb)}`;
}

/** Text was typed but is not a usable number. Blank is fine (it just stays blank). */
function isBad(text: string, allowNegative = false): boolean {
  if (text.trim() === "") return false;
  const n = parseAmount(text);
  return n == null || (!allowNegative && n < 0);
}

/** Typed text → number, or null when blank / unusable. Never a guessed value. */
function read(text: string, allowNegative = false): number | null {
  return isBad(text, allowNegative) ? null : parseAmount(text);
}

async function attempt(work: () => Promise<void>, done: string) {
  try {
    await work();
    toast.success(done);
    return true;
  } catch (err) {
    toast.error((err as Error).message || "Could not save");
    return false;
  }
}

function NumberField({
  id,
  label,
  hint,
  value,
  onChange,
  allowNegative,
  big,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  allowNegative?: boolean;
  big?: boolean;
}) {
  const bad = isBad(value, allowNegative);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={bad}
        className={cn("tnum", big ? "h-12 text-lg" : "h-11", bad && "border-destructive")}
      />
      {bad ? (
        <p className="text-xs text-destructive">Not a number</p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

function Fold({ title, open, children }: { title: string; open?: boolean; children: React.ReactNode }) {
  return (
    <Collapsible defaultOpen={open}>
      <CollapsibleTrigger className="group flex w-full items-center justify-between rounded-lg border border-border px-3 py-2.5 text-left text-sm font-medium text-foreground">
        {title}
        <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-3 pt-3">{children}</CollapsibleContent>
    </Collapsible>
  );
}

function problemText(p: Problem, startDate: string): string {
  switch (p.kind) {
    case "usd_not_covered":
      return `${usd(p.usd)} of the dollars used have no recorded purchase, so their cost is not known. Record the purchase under Dollars and the profit will appear.`;
    case "usd_went_up":
      return `Dollars went up by ${usd(p.usd)} with no purchase recorded. Record the purchase under Dollars, or check the dollars number.`;
    case "before_start":
      return `This day is before the start date (${dayLong(startDate)}).`;
  }
}

/* ── The result of one day ── */

function LossLine({ loss, inProfit }: { loss: DayLoss | undefined; inProfit: boolean }) {
  if (!loss) return null;
  return (
    <p className="flex gap-2 text-sm" style={{ color: BAD }} data-testid="day-loss">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        Lost: {bookings(loss.count)} · {lossCost(loss)}
        {inProfit && <span className="text-muted-foreground"> — already taken out of the profit above</span>}
      </span>
    </p>
  );
}

function DayResultPanel({ result, startDate, loss }: { result: DayResult | undefined; startDate: string; loss?: DayLoss }) {
  if (!result) return null;

  if (result.status === "incomplete") {
    const missing = [
      result.closingUsd == null ? "dollars left" : null,
      result.closingEtb == null ? "birr in hand" : null,
      result.closingUncollected == null ? "birr not collected" : null,
    ].filter(Boolean);
    return (
      <div className="space-y-2 rounded-xl border border-dashed border-border p-4 text-sm text-muted-foreground" data-testid="day-result">
        <p>No profit shown yet. Still blank: {missing.join(", ")}.</p>
        <LossLine loss={loss} inProfit={false} />
      </div>
    );
  }

  const profit = result.profitEtb;
  return (
    <div className="space-y-3 rounded-xl bg-muted/50 p-4" data-testid="day-result">
      {result.coversFrom < result.date && (
        <p className="text-xs text-muted-foreground">
          Covers {day(result.coversFrom)} to {day(result.date)} — the days before had no full sheet.
        </p>
      )}

      <div className="flex items-end justify-between gap-3">
        <span className="text-sm font-medium text-muted-foreground">Profit</span>
        {profit == null ? (
          <span className="text-sm font-semibold text-destructive">Cannot be worked out yet</span>
        ) : (
          <span data-testid="profit" style={{ color: profit < 0 ? BAD : GOOD }}>
            <Money amount={profit} hideCents={Number.isInteger(profit)} className="font-display text-3xl" />
          </span>
        )}
      </div>

      <dl className="grid grid-cols-3 gap-2 text-xs">
        <div>
          <dt className="text-muted-foreground">Dollars used</dt>
          <dd className="tnum text-sm font-semibold text-foreground">{result.usdUsed == null ? "—" : usd(result.usdUsed)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Cost</dt>
          <dd className="tnum text-sm font-semibold text-foreground">{result.costEtb == null ? "—" : etb(result.costEtb)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Earned</dt>
          <dd className="tnum text-sm font-semibold text-foreground">{result.earnedEtb == null ? "—" : etb(result.earnedEtb)}</dd>
        </div>
      </dl>

      {result.costParts.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Priced at {result.costParts.map((p) => `${usd(p.usd)} × ${plain(p.rate)}`).join(" + ")}
        </p>
      )}
      {result.usdBought > 0 && (
        <p className="text-xs text-muted-foreground">
          Dollars bought: {usd(result.usdBought)} for {etb(result.etbPaidForUsd)} — not counted as a loss.
        </p>
      )}

      {result.problems.map((p, i) => (
        <p key={i} className="flex gap-2 text-sm text-destructive">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          {problemText(p, startDate)}
        </p>
      ))}

      <LossLine loss={loss} inProfit={profit != null} />

      {result.expected && (
        <div className="space-y-1 border-t border-border pt-3 text-sm" data-testid="count-check">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Check against your count</p>
          <CheckLine
            label={`Birr: should be ${etb(result.expected.etb)}`}
            diff={result.expected.diffEtb}
            unit="ETB"
            under="short"
            over="over"
          />
          <CheckLine
            label={`Dollars: should use ${usd(result.expected.usd)}${result.expected.lostUsd > 0 ? ` (${usd(result.expected.lostUsd)} of it lost)` : ""}`}
            diff={result.expected.diffUsd}
            unit="USD"
            under="less used"
            over="more used"
          />
        </div>
      )}
    </div>
  );
}

function CheckLine({ label, diff, unit, under, over }: { label: string; diff: number; unit: string; under: string; over: string }) {
  const ok = Math.abs(diff) < 0.005;
  return (
    <p className="flex items-baseline justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span className="tnum shrink-0 font-semibold" style={{ color: ok ? GOOD : BAD }}>
        {ok ? "matches" : `${unit} ${plain(Math.abs(diff))} ${diff < 0 ? under : over}`}
      </span>
    </p>
  );
}

/* ── Lost bookings: tap + when one happens ── */

function LostStepper({ id, name, value, onChange }: { id: string; name: string; value: string; onChange: (v: string) => void }) {
  const bad = isBad(value);
  const n = read(value) ?? 0;
  const step = (by: number) => {
    const next = Math.max(0, Math.round(n) + by);
    onChange(next === 0 ? "" : String(next));
  };
  return (
    <div className="flex items-center justify-between gap-3">
      <Label htmlFor={id} className="text-sm">{name} lost</Label>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="icon" className="h-11 w-11" onClick={() => step(-1)} disabled={n <= 0} aria-label={`One less lost ${name}`}>
          <Minus className="h-4 w-4" />
        </Button>
        <Input
          id={id}
          inputMode="numeric"
          autoComplete="off"
          placeholder="0"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={bad}
          className={cn("tnum h-11 w-16 text-center text-lg", bad && "border-destructive")}
        />
        <Button type="button" variant="outline" size="icon" className="h-11 w-11" onClick={() => step(1)} aria-label={`One more lost ${name}`}>
          <Plus className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}

/* ── One day's sheet ── */

type SheetForm = {
  usd: string;
  etb: string;
  owed: string;
  otherIn: string;
  otherOut: string;
  note: string;
  counts: Record<string, string>;
  lost: Record<string, string>;
};

const txt = (n: number | null | undefined) => (n == null || n === 0 ? "" : String(n));

function formFrom(sheet: DaySheet | undefined): SheetForm {
  return {
    // A saved closing of 0 is a real number and must show as 0, not blank.
    usd: sheet?.closingUsd == null ? "" : String(sheet.closingUsd),
    etb: sheet?.closingEtb == null ? "" : String(sheet.closingEtb),
    owed: sheet?.closingUncollected == null ? "" : String(sheet.closingUncollected),
    otherIn: txt(sheet?.otherIn),
    otherOut: txt(sheet?.otherOut),
    note: sheet?.note ?? "",
    counts: Object.fromEntries((sheet?.counts ?? []).filter((c) => c.count > 0).map((c) => [c.serviceId, String(c.count)])),
    lost: Object.fromEntries((sheet?.counts ?? []).filter((c) => (c.lost ?? 0) > 0).map((c) => [c.serviceId, String(c.lost)])),
  };
}

function DaySheetTab({
  data,
  opening,
  actions,
  practice,
  date,
  setDate,
}: {
  data: BookData;
  opening: Opening;
  actions: BookActions;
  practice: boolean;
  date: string;
  setDate: (d: string) => void;
}) {
  const today = localToday();
  const saved = data.sheets.find((s) => s.date === date);
  const savedKey = JSON.stringify(saved ?? null);
  const [form, setForm] = useState<SheetForm>(() => formFrom(saved));
  const [saving, setSaving] = useState(false);

  // Load the saved sheet when the date changes or the saved copy changes.
  useEffect(() => {
    setForm(formFrom(saved));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, savedKey]);

  const set = (patch: Partial<SheetForm>) => setForm((f) => ({ ...f, ...patch }));

  // Services to count: the ones in use, plus any already counted on this day.
  const countable = useMemo(() => {
    const list: { id: string; name: string }[] = data.services.filter((s) => s.active);
    for (const c of saved?.counts ?? []) {
      if (!list.some((s) => s.id === c.serviceId)) list.push({ id: c.serviceId, name: c.name });
    }
    return list;
  }, [data.services, saved]);

  const draft: DaySheet = useMemo(() => {
    const typed: Record<string, number | null> = {};
    const typedLost: Record<string, number | null> = {};
    for (const s of countable) {
      typed[s.id] = read(form.counts[s.id] ?? "");
      typedLost[s.id] = read(form.lost[s.id] ?? "");
    }
    // A count keeps the prices it was first saved with; new counts take today's prices.
    const oldLines = new Map((saved?.counts ?? []).map((c) => [c.serviceId, c]));
    const priced = countable.map((s) => {
      const old = oldLines.get(s.id);
      const now = data.services.find((x) => x.id === s.id);
      return {
        id: s.id,
        name: s.name,
        usdCost: old?.usdCost ?? now?.usdCost ?? 0,
        etbPrice: old?.etbPrice ?? now?.etbPrice ?? 0,
      };
    });
    const lines: CountLine[] = countLines(priced, typed, typedLost);
    return {
      date,
      closingUsd: read(form.usd),
      closingEtb: read(form.etb, true),
      closingUncollected: read(form.owed),
      otherIn: read(form.otherIn) ?? 0,
      otherOut: read(form.otherOut) ?? 0,
      note: form.note.trim() || null,
      counts: lines,
    };
  }, [form, date, countable, data.services, saved]);

  // The result updates as numbers are typed, before anything is saved.
  const { result, loss } = useMemo(() => {
    const sheets = [...data.sheets.filter((s) => s.date !== date), draft];
    const book = computeBook({ opening, lots: data.lots, sheets });
    return {
      result: book.days.find((d) => d.date === date),
      loss: dayLosses(sheets, book).find((l) => l.date === date),
    };
  }, [data.sheets, data.lots, opening, draft, date]);

  const anyBad =
    isBad(form.usd) || isBad(form.etb, true) || isBad(form.owed) || isBad(form.otherIn) || isBad(form.otherOut) ||
    countable.some((s) => isBad(form.counts[s.id] ?? "") || isBad(form.lost[s.id] ?? ""));
  const nothingTyped =
    draft.closingUsd == null && draft.closingEtb == null && draft.closingUncollected == null &&
    !draft.otherIn && !draft.otherOut && !draft.note && (draft.counts ?? []).length === 0;
  const beforeStart = date < opening.date;

  const save = async () => {
    setSaving(true);
    await attempt(() => actions.saveSheet(draft), practice ? "Kept for this practice session only" : `Saved ${day(date)}`);
    setSaving(false);
  };

  const remove = async () => {
    setSaving(true);
    await attempt(() => actions.deleteSheet(date), `Cleared ${day(date)}`);
    setSaving(false);
  };

  return (
    <Panel className="space-y-4 p-4">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-semibold tracking-tight text-foreground">
            {date === today ? "Today" : day(date)}
          </h3>
          <p className="text-xs text-muted-foreground">{dayLong(date)}</p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="sheet-date" className="sr-only">Day</Label>
          <Input
            id="sheet-date"
            type="date"
            value={date}
            min={opening.date}
            max={today}
            onChange={(e) => e.target.value && setDate(e.target.value)}
            className="h-10 w-40"
          />
        </div>
      </div>

      {beforeStart ? (
        <p className="text-sm text-destructive">This day is before the start date ({dayLong(opening.date)}).</p>
      ) : (
        <>
          {result?.openingUsd != null && (
            <div className="rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground" data-testid="opening">
              <span className="font-medium text-foreground">Opened with</span>{" "}
              {usd(result.openingUsd)} · {etb(result.openingEtb ?? 0)} · {etb(result.openingUncollected ?? 0)} not collected
            </div>
          )}

          <div className="space-y-3">
            <NumberField id="closing-usd" big label="Dollars left (USD)" value={form.usd} onChange={(v) => set({ usd: v })} />
            <NumberField id="closing-etb" big allowNegative label="Birr in hand (ETB)" value={form.etb} onChange={(v) => set({ etb: v })} />
            <NumberField
              id="closing-owed"
              big
              label="Birr not collected yet (ETB)"
              hint="What clients still owe in total. Type 0 if nobody owes."
              value={form.owed}
              onChange={(v) => set({ owed: v })}
            />
          </div>

          <div className="space-y-3 rounded-lg border border-border p-3" data-testid="lost-box">
            <div>
              <p className="text-sm font-medium text-foreground">Lost bookings</p>
              <p className="text-xs text-muted-foreground">
                Paid in dollars but no client pays for it — wrong city or location, or failed after payment.
              </p>
            </div>
            {countable.map((s) => (
              <LostStepper
                key={s.id}
                id={`lost-${s.id}`}
                name={s.name}
                value={form.lost[s.id] ?? ""}
                onChange={(v) => set({ lost: { ...form.lost, [s.id]: v } })}
              />
            ))}
          </div>

          <Fold key={`counts-${date}`} title="How many bookings (optional)" open={(saved?.counts ?? []).some((c) => c.count > 0)}>
            <p className="text-xs text-muted-foreground">
              Bookings clients pay for — do not include the lost ones. If you type a count, the page checks whether
              the birr and dollars match it.
            </p>
            <div className="grid grid-cols-2 gap-3">
              {countable.map((s) => (
                <NumberField
                  key={s.id}
                  id={`count-${s.id}`}
                  label={s.name}
                  value={form.counts[s.id] ?? ""}
                  onChange={(v) => set({ counts: { ...form.counts, [s.id]: v } })}
                />
              ))}
            </div>
          </Fold>

          <Fold key={`other-${date}`} title="Other money in or out (optional)" open={Boolean(saved?.otherIn || saved?.otherOut || saved?.note)}>
            <p className="text-xs text-muted-foreground">
              Birr that is not from bookings and not for buying dollars — money you added, took out, or a bank fee.
            </p>
            <div className="grid grid-cols-2 gap-3">
              <NumberField id="other-in" label="Money in (ETB)" value={form.otherIn} onChange={(v) => set({ otherIn: v })} />
              <NumberField id="other-out" label="Money out (ETB)" value={form.otherOut} onChange={(v) => set({ otherOut: v })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="other-note">Note</Label>
              <Input id="other-note" value={form.note} onChange={(e) => set({ note: e.target.value })} className="h-11" />
            </div>
          </Fold>

          <DayResultPanel result={result} startDate={opening.date} loss={loss} />

          <div className="flex items-center gap-2">
            <Button className="h-12 flex-1 text-base" onClick={save} disabled={saving || anyBad || (nothingTyped && !saved)}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {practice ? "Save (practice only)" : saved ? "Save changes" : "Save day"}
            </Button>
            {saved && (
              <Button variant="outline" className="h-12" onClick={remove} disabled={saving} aria-label={`Clear ${day(date)}`}>
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}

/* ── Totals and past days ── */

function TotalTile({ label, totals, loss }: { label: string; totals: Totals; loss: LossTotals }) {
  return (
    <Panel className="p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      {totals.days === 0 ? (
        <p className="mt-1 font-display text-2xl text-muted-foreground">—</p>
      ) : (
        <p className="mt-1" style={{ color: totals.profitEtb < 0 ? BAD : undefined }}>
          <Money amount={totals.profitEtb} hideCents className="font-display text-2xl" />
        </p>
      )}
      <p className="mt-1 text-xs text-muted-foreground">
        {totals.days === 0 ? "No finished day yet" : `profit · ${totals.days} ${totals.days === 1 ? "day" : "days"}`}
        {totals.daysLeftOut > 0 && ` · ${totals.daysLeftOut} not finished`}
      </p>
      <p className="mt-1 text-xs" style={{ color: loss.count > 0 ? BAD : undefined }}>
        {loss.count > 0 ? `${plain(loss.count)} lost · ${lossCost(loss)}` : <span className="text-muted-foreground">No lost bookings</span>}
      </p>
    </Panel>
  );
}

/** Today so far, yesterday, this week — the lost-booking count at a glance. */
function LossStrip({ losses, today }: { losses: DayLoss[]; today: string }) {
  const yesterday = addDays(today, -1);
  const cells = [
    { label: "Today", n: lossesBetween(losses, today, today).count },
    { label: "Yesterday", n: lossesBetween(losses, yesterday, yesterday).count },
    { label: "This week", n: lossesBetween(losses, weekStart(today), addDays(weekStart(today), 6)).count },
  ];
  return (
    <Panel className="p-4" >
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Lost bookings</p>
      <dl className="mt-2 grid grid-cols-3 gap-2" data-testid="loss-strip">
        {cells.map((c) => (
          <div key={c.label}>
            <dt className="text-xs text-muted-foreground">{c.label}</dt>
            <dd className="tnum font-display text-2xl" style={{ color: c.n > 0 ? BAD : undefined }}>{plain(c.n)}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

function PeriodRows({ title, rows, losses }: { title: string; rows: Totals[]; losses: DayLoss[] }) {
  if (rows.length === 0) return null;
  return (
    <Panel padded={false} className="overflow-hidden">
      <SectionHeader title={title} className="px-4 pt-4" />
      <div className="mt-2 divide-y divide-border">
        {rows.map((t) => (
          <div key={t.from} className="flex items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">
                {title === "Months" ? format(parseISO(t.from), "MMMM yyyy") : `${day(t.from)} – ${day(t.to)}`}
              </p>
              <p className="tnum text-xs text-muted-foreground">
                {t.days} {t.days === 1 ? "day" : "days"} · {usd(t.usdUsed)} used · earned {etb(t.earnedEtb)}
                {t.daysLeftOut > 0 && ` · ${t.daysLeftOut} not finished`}
                {lossesBetween(losses, t.from, t.to).count > 0 && (
                  <span style={{ color: BAD }}> · {plain(lossesBetween(losses, t.from, t.to).count)} lost</span>
                )}
              </p>
            </div>
            <Money amount={t.profitEtb} hideCents className="shrink-0 text-sm font-semibold text-foreground" />
          </div>
        ))}
      </div>
    </Panel>
  );
}

function PastDaysTab({ days, losses, onOpen }: { days: DayResult[]; losses: DayLoss[]; onOpen: (date: string) => void }) {
  const newest = [...days].reverse();
  const lostOn = new Map(losses.map((l) => [l.date, l.count]));
  return (
    <div className="space-y-4">
      <Panel padded={false} className="overflow-hidden">
        <SectionHeader title="Days" caption="Tap a day to open or correct it" className="px-4 pt-4" />
        {newest.length === 0 ? (
          <p className="px-4 py-8 text-center text-sm text-muted-foreground">No day saved yet</p>
        ) : (
          <div className="mt-2 divide-y divide-border">
            {newest.map((d) => (
              <button
                key={d.date}
                type="button"
                onClick={() => onOpen(d.date)}
                className="hover-surface flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">{day(d.date)}</p>
                  <p className="tnum truncate text-xs text-muted-foreground">
                    {d.usdUsed == null ? "Closing numbers missing" : `${usd(d.usdUsed)} used · earned ${etb(d.earnedEtb ?? 0)}`}
                    {d.expected && Math.abs(d.expected.diffEtb) >= 0.005 &&
                      ` · ${etb(Math.abs(d.expected.diffEtb))} ${d.expected.diffEtb < 0 ? "short" : "over"}`}
                    {lostOn.has(d.date) && <span style={{ color: BAD }}> · {plain(lostOn.get(d.date) ?? 0)} lost</span>}
                  </p>
                </div>
                {d.status === "ok" && d.profitEtb != null ? (
                  <Money amount={d.profitEtb} hideCents={Number.isInteger(d.profitEtb)} className="shrink-0 text-sm font-semibold text-foreground" />
                ) : (
                  <Badge variant={d.status === "problem" ? "destructive" : "secondary"} className="shrink-0">
                    {d.status === "problem" ? "Check" : "Not finished"}
                  </Badge>
                )}
              </button>
            ))}
          </div>
        )}
      </Panel>
      <PeriodRows title="Weeks" rows={periodTotals(days, "week").slice(0, 8)} losses={losses} />
      <PeriodRows title="Months" rows={periodTotals(days, "month").slice(0, 12)} losses={losses} />
    </div>
  );
}

/* ── Dollars: what is in hand, and buying more ── */

function DollarsTab({
  data,
  opening,
  stock,
  actions,
}: {
  data: BookData;
  opening: Opening;
  stock: { usd: number; rate: number | null }[];
  actions: BookActions;
}) {
  const today = localToday();
  const [date, setDate] = useState(today);
  const [amount, setAmount] = useState("");
  const [rate, setRate] = useState("");
  const [saving, setSaving] = useState(false);

  const usdN = read(amount);
  const rateN = read(rate);
  const ready = usdN != null && usdN > 0 && rateN != null && rateN > 0 && Boolean(date);
  const inHand = round2(stock.reduce((s, l) => s + l.usd, 0));

  const add = async () => {
    if (!ready) return;
    setSaving(true);
    const ok = await attempt(() => actions.addLot({ date, usd: usdN, rate: rateN }), "Purchase recorded");
    if (ok) {
      setAmount("");
      setRate("");
    }
    setSaving(false);
  };

  return (
    <div className="space-y-4">
      <Panel className="space-y-2 p-4">
        <SectionHeader title="Dollars in hand" caption="By the book: last closing plus purchases since" />
        <p className="tnum font-display text-2xl font-semibold text-foreground">{usd(inHand)}</p>
        {stock.map((l, i) => (
          <p key={i} className="tnum text-sm text-muted-foreground">
            {usd(l.usd)} {l.rate == null ? "— rate not known" : `bought at ${plain(l.rate)}`}
            {i === 0 && stock.length > 1 && " (used first)"}
          </p>
        ))}
      </Panel>

      <Panel className="space-y-3 p-4">
        <SectionHeader title="Record a dollar purchase" />
        <div className="space-y-1.5">
          <Label htmlFor="lot-date">Day bought</Label>
          <Input id="lot-date" type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} className="h-11" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <NumberField id="lot-usd" label="Dollars bought (USD)" value={amount} onChange={setAmount} />
          <NumberField id="lot-rate" label="Birr per dollar" value={rate} onChange={setRate} />
        </div>
        <p className="tnum text-sm text-muted-foreground">
          {ready ? `You paid ${etb(round2(usdN * rateN))}` : "Type the dollars and the rate to see the birr paid."}
        </p>
        {date && date >= opening.date && data.sheets.some((s) => s.date >= date && s.closingUsd != null) && (
          <p className="flex gap-2 text-xs text-destructive" data-testid="lot-warning">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            A day from {day(date)} on is already saved. After recording, open that day and make sure its closing
            numbers include these dollars and the birr paid for them.
          </p>
        )}
        {date && date < opening.date && (
          <p className="text-xs text-muted-foreground">
            This is before the start date, so it takes no birr out of any day. It only tells the page what the
            dollars you already had were bought at.
          </p>
        )}
        <Button className="h-11 w-full" onClick={add} disabled={!ready || saving}>
          {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Record purchase
        </Button>
      </Panel>

      <Panel padded={false} className="overflow-hidden">
        <SectionHeader title="Purchases" className="px-4 pt-4" />
        {data.lots.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">No purchase recorded yet</p>
        ) : (
          <div className="mt-2 divide-y divide-border">
            {[...data.lots].reverse().map((l) => (
              <div key={l.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="tnum text-sm font-medium text-foreground">{usd(l.usd)} at {plain(l.rate)}</p>
                  <p className="tnum text-xs text-muted-foreground">{dayLong(l.date)} · {etb(round2(l.usd * l.rate))}</p>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove purchase of ${usd(l.usd)}`}
                  onClick={() => {
                    if (window.confirm(`Remove the purchase of ${usd(l.usd)} at ${plain(l.rate)}?`)) {
                      attempt(() => actions.deleteLot(l.id), "Purchase removed");
                    }
                  }}
                >
                  <Trash2 className="h-4 w-4 text-muted-foreground" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}

/* ── Prices ── */

function ServiceRow({ service, rate, actions }: { service: BookService; rate: number | null; actions: BookActions }) {
  const [cost, setCost] = useState(String(service.usdCost));
  const [price, setPrice] = useState(String(service.etbPrice));
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setCost(String(service.usdCost));
    setPrice(String(service.etbPrice));
  }, [service.usdCost, service.etbPrice]);

  const costN = read(cost);
  const priceN = read(price);
  const changed = costN !== service.usdCost || priceN !== service.etbPrice;
  const ready = costN != null && priceN != null;

  const save = async (patch: Partial<BookService> = {}) => {
    if (!ready) return;
    setSaving(true);
    await attempt(
      () => actions.saveService({ id: service.id, name: service.name, usdCost: costN, etbPrice: priceN, active: service.active, ...patch }),
      `${service.name} saved`,
    );
    setSaving(false);
  };

  return (
    <div className={cn("space-y-3 px-4 py-4", !service.active && "opacity-60")}>
      <div className="flex items-center justify-between gap-3">
        <p className="font-display text-base font-semibold text-foreground">{service.name}</p>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          In use
          <Switch checked={service.active} onCheckedChange={(v) => save({ active: v })} disabled={saving || !ready} aria-label={`${service.name} in use`} />
        </label>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <NumberField id={`cost-${service.id}`} label="Costs (USD)" value={cost} onChange={setCost} />
        <NumberField id={`price-${service.id}`} label="Client pays (ETB)" value={price} onChange={setPrice} />
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="tnum text-xs text-muted-foreground">
          {rate != null && ready
            ? `Profit each at ${plain(rate)}: ${etb(serviceProfit({ ...service, usdCost: costN, etbPrice: priceN }, rate))}`
            : "Profit each: needs a dollar rate"}
        </p>
        {changed && (
          <Button size="sm" onClick={() => save()} disabled={!ready || saving}>
            {saving && <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />}Save
          </Button>
        )}
      </div>
    </div>
  );
}

function PricesTab({ data, rate, actions }: { data: BookData; rate: number | null; actions: BookActions }) {
  const [name, setName] = useState("");
  const [cost, setCost] = useState("");
  const [price, setPrice] = useState("");
  const [saving, setSaving] = useState(false);
  const costN = read(cost);
  const priceN = read(price);
  const ready = name.trim() !== "" && costN != null && priceN != null;

  const add = async () => {
    if (!ready) return;
    setSaving(true);
    const ok = await attempt(() => actions.saveService({ name: name.trim(), usdCost: costN, etbPrice: priceN }), `${name.trim()} added`);
    if (ok) {
      setName("");
      setCost("");
      setPrice("");
    }
    setSaving(false);
  };

  return (
    <div className="space-y-4">
      <Panel padded={false} className="overflow-hidden">
        <SectionHeader
          title="Services"
          caption="A new price is used from the next count on. Days already counted keep their old price."
          className="px-4 pt-4"
        />
        <div className="divide-y divide-border">
          {data.services.map((s) => (
            <ServiceRow key={s.id} service={s} rate={rate} actions={actions} />
          ))}
        </div>
      </Panel>

      <Panel className="space-y-3 p-4">
        <SectionHeader title="Add a service" />
        <div className="space-y-1.5">
          <Label htmlFor="new-service-name">Name</Label>
          <Input id="new-service-name" value={name} onChange={(e) => setName(e.target.value)} className="h-11" />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <NumberField id="new-service-cost" label="Costs (USD)" value={cost} onChange={setCost} />
          <NumberField id="new-service-price" label="Client pays (ETB)" value={price} onChange={setPrice} />
        </div>
        <Button className="h-11 w-full" variant="outline" onClick={add} disabled={!ready || saving}>
          Add service
        </Button>
      </Panel>
    </div>
  );
}

/* ── Starting balances ── */

function StartForm({ opening, actions, first }: { opening: Opening | null; actions: BookActions; first?: boolean }) {
  const [date, setDate] = useState(opening?.date ?? localToday());
  const [usdT, setUsdT] = useState(opening ? String(opening.usd) : "");
  const [etbT, setEtbT] = useState(opening ? String(opening.etb) : "");
  const [owedT, setOwedT] = useState(opening ? String(opening.uncollected) : "");
  const [rateT, setRateT] = useState(opening?.usdRate != null ? String(opening.usdRate) : "");
  const [saving, setSaving] = useState(false);

  const usdN = read(usdT);
  const etbN = read(etbT, true);
  const owedN = read(owedT);
  const rateN = read(rateT);
  const rateOk = rateT.trim() === "" || (rateN != null && rateN > 0);
  const ready = Boolean(date) && usdN != null && etbN != null && owedN != null && rateOk;

  const save = async () => {
    if (!ready) return;
    setSaving(true);
    await attempt(
      () => actions.saveOpening({ date, usd: usdN, etb: etbN, uncollected: owedN, usdRate: rateN }),
      "Starting numbers saved",
    );
    setSaving(false);
  };

  return (
    <Panel className="space-y-3 p-4">
      <SectionHeader
        title={first ? "Start here" : "Starting numbers"}
        caption={
          first
            ? "What you had on the morning of the first day. Every day after opens with the day before's closing."
            : "Changing these recalculates every day."
        }
      />
      <div className="space-y-1.5">
        <Label htmlFor="start-date">First day</Label>
        <Input id="start-date" type="date" value={date} max={localToday()} onChange={(e) => setDate(e.target.value)} className="h-11" />
      </div>
      <NumberField id="start-usd" label="Dollars that morning (USD)" value={usdT} onChange={setUsdT} />
      <NumberField
        id="start-rate"
        label="Those dollars were bought at (birr per dollar)"
        hint="Needed to know what the first dollars cost."
        value={rateT}
        onChange={setRateT}
      />
      <NumberField id="start-etb" allowNegative label="Birr that morning (ETB)" value={etbT} onChange={setEtbT} />
      <NumberField id="start-owed" label="Birr not collected that morning (ETB)" hint="Type 0 if nobody owed." value={owedT} onChange={setOwedT} />
      <Button className="h-11 w-full" onClick={save} disabled={!ready || saving}>
        {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {first ? "Start the book" : "Save starting numbers"}
      </Button>
    </Panel>
  );
}

/* ── Page ── */

export default function DollarBook() {
  const { mode, error, data, actions } = useDollarBook();
  const today = localToday();
  const [tab, setTab] = useState("day");
  const [date, setDate] = useState(today);

  const book = useMemo(
    () => (data.opening ? computeBook({ opening: data.opening, lots: data.lots, sheets: data.sheets }) : null),
    [data],
  );
  const losses = useMemo(() => (book ? dayLosses(data.sheets, book) : []), [data.sheets, book]);

  if (mode === "loading") {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (mode === "error") {
    return (
      <div className="mx-auto max-w-xl">
        <Alert variant="destructive">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>The dollar book could not be loaded</AlertTitle>
          <AlertDescription>{error} — check the connection and open the page again. Nothing was changed.</AlertDescription>
        </Alert>
      </div>
    );
  }

  const practice = mode === "practice";
  const opening = data.opening;

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <Reveal>
        <div>
          <h2 className="font-display text-2xl font-semibold tracking-tight text-foreground">Dollar book</h2>
          <p className="text-sm text-muted-foreground">Booking business only — kept out of the family totals.</p>
        </div>
      </Reveal>

      {practice && (
        <Alert className="border-amber-500/50 bg-amber-500/10">
          <Info className="h-4 w-4" />
          <AlertTitle>Not switched on yet — practice only</AlertTitle>
          <AlertDescription>
            The place where these numbers will be stored has not been added to the database yet. You can try the page
            with the made-up numbers below, but <strong>nothing you type is saved</strong> and it is gone when you
            leave the page.
          </AlertDescription>
        </Alert>
      )}

      {!opening || !book ? (
        <StartForm opening={null} actions={actions} first />
      ) : (
        <>
          <Reveal index={1}>
            <div className="grid grid-cols-2 gap-3">
              <TotalTile
                label="This week"
                totals={weekTotals(book.days, today)}
                loss={lossesBetween(losses, weekStart(today), addDays(weekStart(today), 6))}
              />
              <TotalTile
                label="This month"
                totals={monthTotals(book.days, today)}
                loss={lossesBetween(losses, monthStart(today), monthEnd(today))}
              />
            </div>
          </Reveal>

          <Reveal index={1}>
            <LossStrip losses={losses} today={today} />
          </Reveal>

          <Tabs value={tab} onValueChange={setTab}>
            <TabsList className="grid h-11 w-full grid-cols-4">
              <TabsTrigger value="day" className="h-9">Day</TabsTrigger>
              <TabsTrigger value="past" className="h-9">Past days</TabsTrigger>
              <TabsTrigger value="dollars" className="h-9">Dollars</TabsTrigger>
              <TabsTrigger value="prices" className="h-9">Prices</TabsTrigger>
            </TabsList>

            <TabsContent value="day" className="mt-4">
              <DaySheetTab data={data} opening={opening} actions={actions} practice={practice} date={date} setDate={setDate} />
            </TabsContent>

            <TabsContent value="past" className="mt-4">
              <PastDaysTab
                days={book.days}
                losses={losses}
                onOpen={(d) => {
                  setDate(d);
                  setTab("day");
                }}
              />
            </TabsContent>

            <TabsContent value="dollars" className="mt-4">
              <DollarsTab data={data} opening={opening} stock={book.stock} actions={actions} />
            </TabsContent>

            <TabsContent value="prices" className="mt-4 space-y-4">
              <PricesTab data={data} rate={book.currentRate} actions={actions} />
              <StartForm key={JSON.stringify(opening)} opening={opening} actions={actions} />
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}
