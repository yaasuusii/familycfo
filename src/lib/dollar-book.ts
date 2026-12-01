// Dollar book — daily dollar/birr cash flow of the booking business.
//
// Pure calculation, no database and no React. The business buys dollars in
// bulk at a rate (birr per USD), spends them on bookings, and collects birr
// from clients. Each day three closing numbers are typed in: dollars left,
// birr in hand, and birr clients still owe. From those:
//
//   usd_used   = opening_usd + usd_bought - closing_usd
//   cost_etb   = usd_used priced from the purchase lots, oldest dollars first
//   earned_etb = (closing_etb - opening_etb)
//              + (closing_uncollected - opening_uncollected)
//              + etb_paid_for_dollars - other_money_in + other_money_out
//   profit_etb = earned_etb - cost_etb
//
// A lost booking is one the business paid dollars for that no client pays
// for: booked with the wrong city or location, or failed after payment. Its
// dollars are already inside usd_used, so it is already inside the profit;
// counting losses only says how many there were and what they cost.
//
// Nothing here touches the family income/expense totals.

/** A date as "YYYY-MM-DD". */
export type ISODate = string;

/** One bulk dollar purchase. */
export interface Lot {
  id?: string;
  date: ISODate;
  usd: number;
  /** Birr paid per USD. */
  rate: number;
}

export interface Service {
  id: string;
  name: string;
  usdCost: number;
  etbPrice: number;
}

/** A count for one service on one day, with the prices it was counted at. */
export interface CountLine {
  serviceId: string;
  name: string;
  count: number;
  usdCost: number;
  etbPrice: number;
  /** Bookings paid for in dollars that no client pays for. Left out when none. */
  lost?: number;
}

/** What was typed for one day. A closing number left blank is null. */
export interface DaySheet {
  date: ISODate;
  closingUsd: number | null;
  closingEtb: number | null;
  closingUncollected: number | null;
  /** Birr that came in but is not from bookings (e.g. owner topped up). */
  otherIn?: number | null;
  /** Birr that went out but is not for dollars (e.g. bank fee, withdrawal). */
  otherOut?: number | null;
  note?: string | null;
  counts?: CountLine[] | null;
}

/** Balances on the morning of the first day. */
export interface Opening {
  date: ISODate;
  usd: number;
  etb: number;
  uncollected: number;
  /**
   * Rate the opening dollars were bought at. Leave out if those dollars are
   * recorded as purchase lots dated before `date` instead.
   */
  usdRate?: number | null;
}

export type Problem =
  /** More dollars were used than the recorded purchases can price. */
  | { kind: "usd_not_covered"; usd: number }
  /** Dollars went up with no purchase recorded for it. */
  | { kind: "usd_went_up"; usd: number }
  /** The sheet is dated before the start date. */
  | { kind: "before_start" };

export interface Expected {
  etb: number;
  usd: number;
  /** earned − expected birr. Negative = short, positive = over. */
  diffEtb: number;
  /** used − expected dollars. Positive = more dollars used than the counts explain. */
  diffUsd: number;
  /** Part of `usd` that went on lost bookings. */
  lostUsd: number;
}

export interface DayResult {
  date: ISODate;
  /** ok = fully calculated; incomplete = a closing number is blank; problem = see `problems`. */
  status: "ok" | "incomplete" | "problem";
  /** First date this result covers. Earlier than `date` when days were skipped. */
  coversFrom: ISODate;
  openingUsd: number | null;
  openingEtb: number | null;
  openingUncollected: number | null;
  closingUsd: number | null;
  closingEtb: number | null;
  closingUncollected: number | null;
  usdBought: number;
  etbPaidForUsd: number;
  otherIn: number;
  otherOut: number;
  usdUsed: number | null;
  costEtb: number | null;
  earnedEtb: number | null;
  profitEtb: number | null;
  /** Which dollars the cost was priced from, oldest first. */
  costParts: { usd: number; rate: number }[];
  expected: Expected | null;
  problems: Problem[];
}

export interface Book {
  days: DayResult[];
  /** Dollars still in hand after the last calculated day, oldest first. rate null = unknown. */
  stock: { usd: number; rate: number | null }[];
  /** Rate of the dollars that will be used next, if known. */
  currentRate: number | null;
}

export interface Totals {
  from: ISODate;
  to: ISODate;
  /** Days fully calculated and included in the sums. */
  days: number;
  /** Days left out of the sums because of a problem or a blank closing. */
  daysLeftOut: number;
  usdUsed: number;
  costEtb: number;
  earnedEtb: number;
  profitEtb: number;
}

// ---------------------------------------------------------------------------
// Small helpers

const EPS = 0.005;

/** Round to 2 decimals without binary-float noise. */
export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/** Read a typed number. Blank or unreadable → null (never a guessed zero). */
export function parseAmount(text: string | null | undefined): number | null {
  if (text == null) return null;
  const cleaned = text.replace(/[,\s]/g, "");
  if (cleaned === "" || !/^-?\d*\.?\d*$/.test(cleaned) || !/\d/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function toUTC(date: ISODate): Date {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function fromUTC(d: Date): ISODate {
  return d.toISOString().slice(0, 10);
}

export function addDays(date: ISODate, days: number): ISODate {
  const d = toUTC(date);
  d.setUTCDate(d.getUTCDate() + days);
  return fromUTC(d);
}

/** Monday of the week `date` falls in. */
export function weekStart(date: ISODate): ISODate {
  const dow = toUTC(date).getUTCDay(); // 0 = Sunday
  return addDays(date, -((dow + 6) % 7));
}

export function monthStart(date: ISODate): ISODate {
  return `${date.slice(0, 7)}-01`;
}

export function monthEnd(date: ISODate): ISODate {
  const d = toUTC(monthStart(date));
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return fromUTC(d);
}

/**
 * Turn typed counts into count lines, snapshotting each service's prices.
 * `lost` is how many of that service were paid for with nothing coming back;
 * a service with losses but no paid bookings still gets a line.
 */
export function countLines(
  services: Service[],
  counts: Record<string, number | null | undefined>,
  lost: Record<string, number | null | undefined> = {},
): CountLine[] {
  const lines: CountLine[] = [];
  for (const s of services) {
    const count = Math.max(counts[s.id] ?? 0, 0);
    const gone = Math.max(lost[s.id] ?? 0, 0);
    if (!(count > 0) && !(gone > 0)) continue;
    const line: CountLine = { serviceId: s.id, name: s.name, count, usdCost: s.usdCost, etbPrice: s.etbPrice };
    if (gone > 0) line.lost = gone;
    lines.push(line);
  }
  return lines;
}

/** Birr profit on one unit of a service when dollars cost `rate` birr each. */
export function serviceProfit(service: Service, rate: number): number {
  return round2(service.etbPrice - service.usdCost * rate);
}

// ---------------------------------------------------------------------------
// The book

interface Layer {
  usd: number;
  rate: number | null;
}

/** Take `usd` from the front of the queue (oldest dollars first). */
function consume(queue: Layer[], usd: number) {
  let left = usd;
  let cost = 0;
  let notCovered = 0;
  const parts: { usd: number; rate: number }[] = [];
  while (left > EPS && queue.length > 0) {
    const layer = queue[0];
    const take = Math.min(layer.usd, left);
    if (layer.rate == null) {
      notCovered += take;
    } else {
      cost += take * layer.rate;
      const last = parts[parts.length - 1];
      if (last && last.rate === layer.rate) last.usd = round2(last.usd + take);
      else parts.push({ usd: round2(take), rate: layer.rate });
    }
    layer.usd = round2(layer.usd - take);
    left = round2(left - take);
    if (layer.usd <= EPS) queue.shift();
  }
  if (left > EPS) notCovered += left;
  return { cost: round2(cost), notCovered: round2(notCovered), parts };
}

/**
 * Work out every day from the opening balances, the dollar purchases and the
 * day sheets.
 *
 * - A day opens with the previous calculated day's closing.
 * - A sheet with a blank closing number gets no result; the next full sheet
 *   opens from the last full one and covers the gap (its other in/out and
 *   counts are carried along).
 * - Purchases dated before the start date are dollars already in hand on day
 *   one; purchases from the start date on take birr out and add dollars.
 */
export function computeBook(input: {
  opening: Opening;
  lots: Lot[];
  sheets: DaySheet[];
}): Book {
  const { opening } = input;
  const lots = [...input.lots].sort((a, b) => a.date.localeCompare(b.date));
  const sheets = [...input.sheets].sort((a, b) => a.date.localeCompare(b.date));

  // Dollars in hand on the first morning, oldest first.
  const queue: Layer[] = lots
    .filter((l) => l.date < opening.date)
    .map((l) => ({ usd: l.usd, rate: l.rate }));
  if (opening.usdRate != null && opening.usd > 0) {
    queue.push({ usd: opening.usd, rate: opening.usdRate });
  }
  const held = round2(queue.reduce((s, l) => s + l.usd, 0));
  if (held > opening.usd + EPS) {
    // The older dollars were already spent before the start date.
    consume(queue, round2(held - opening.usd));
  } else if (held < opening.usd - EPS) {
    // Some opening dollars have no recorded purchase: their rate is unknown.
    queue.unshift({ usd: round2(opening.usd - held), rate: null });
  }

  const laterLots = lots.filter((l) => l.date >= opening.date);
  let lotIdx = 0;

  let periodStart = opening.date;
  let prev = { usd: opening.usd, etb: opening.etb, uncollected: opening.uncollected };
  // Carried from sheets with a blank closing until the next full sheet.
  let carry = { otherIn: 0, otherOut: 0, counts: [] as CountLine[] };
  // Purchases since the last full sheet.
  let bought = { usd: 0, etb: 0 };

  const days: DayResult[] = [];

  for (const sheet of sheets) {
    const otherIn = sheet.otherIn ?? 0;
    const otherOut = sheet.otherOut ?? 0;

    if (sheet.date < opening.date) {
      days.push({
        date: sheet.date, status: "problem", coversFrom: sheet.date,
        openingUsd: null, openingEtb: null, openingUncollected: null,
        closingUsd: sheet.closingUsd, closingEtb: sheet.closingEtb,
        closingUncollected: sheet.closingUncollected,
        usdBought: 0, etbPaidForUsd: 0, otherIn, otherOut,
        usdUsed: null, costEtb: null, earnedEtb: null, profitEtb: null,
        costParts: [], expected: null, problems: [{ kind: "before_start" }],
      });
      continue;
    }

    // Purchases up to and including this day join the stock.
    while (lotIdx < laterLots.length && laterLots[lotIdx].date <= sheet.date) {
      const lot = laterLots[lotIdx++];
      queue.push({ usd: lot.usd, rate: lot.rate });
      bought.usd = round2(bought.usd + lot.usd);
      bought.etb = round2(bought.etb + lot.usd * lot.rate);
    }

    const base = {
      date: sheet.date,
      coversFrom: periodStart,
      openingUsd: prev.usd,
      openingEtb: prev.etb,
      openingUncollected: prev.uncollected,
      closingUsd: sheet.closingUsd,
      closingEtb: sheet.closingEtb,
      closingUncollected: sheet.closingUncollected,
      usdBought: bought.usd,
      etbPaidForUsd: bought.etb,
    };

    const { closingUsd, closingEtb, closingUncollected } = sheet;
    if (closingUsd == null || closingEtb == null || closingUncollected == null) {
      days.push({
        ...base, status: "incomplete", otherIn, otherOut,
        usdUsed: null, costEtb: null, earnedEtb: null, profitEtb: null,
        costParts: [], expected: null, problems: [],
      });
      carry = {
        otherIn: round2(carry.otherIn + otherIn),
        otherOut: round2(carry.otherOut + otherOut),
        counts: [...carry.counts, ...(sheet.counts ?? [])],
      };
      continue;
    }

    const totalIn = round2(carry.otherIn + otherIn);
    const totalOut = round2(carry.otherOut + otherOut);
    const lines = [...carry.counts, ...(sheet.counts ?? [])].filter((l) => l.count > 0 || (l.lost ?? 0) > 0);

    const usdUsed = round2(prev.usd + bought.usd - closingUsd);
    const earnedEtb = round2(
      (closingEtb - prev.etb) +
        (closingUncollected - prev.uncollected) +
        bought.etb - totalIn + totalOut,
    );

    const problems: Problem[] = [];
    let costEtb: number | null = null;
    let costParts: { usd: number; rate: number }[] = [];
    if (usdUsed < -EPS) {
      problems.push({ kind: "usd_went_up", usd: round2(-usdUsed) });
    } else {
      const used = consume(queue, Math.max(usdUsed, 0));
      costParts = used.parts;
      if (used.notCovered > EPS) problems.push({ kind: "usd_not_covered", usd: used.notCovered });
      else costEtb = used.cost;
    }

    let expected: Expected | null = null;
    // Only check against a count when paid bookings were counted; losses
    // alone say nothing about how much birr should have come in.
    if (lines.some((l) => l.count > 0)) {
      const etb = round2(lines.reduce((s, l) => s + l.count * l.etbPrice, 0));
      // A lost booking brings no birr but its dollars were still spent.
      const lostUsd = round2(lines.reduce((s, l) => s + (l.lost ?? 0) * l.usdCost, 0));
      const usd = round2(lines.reduce((s, l) => s + l.count * l.usdCost, 0) + lostUsd);
      expected = { etb, usd, diffEtb: round2(earnedEtb - etb), diffUsd: round2(usdUsed - usd), lostUsd };
    }

    days.push({
      ...base,
      status: problems.length > 0 ? "problem" : "ok",
      otherIn: totalIn,
      otherOut: totalOut,
      usdUsed,
      costEtb,
      earnedEtb,
      profitEtb: costEtb == null ? null : round2(earnedEtb - costEtb),
      costParts,
      expected,
      problems,
    });

    prev = { usd: closingUsd, etb: closingEtb, uncollected: closingUncollected };
    periodStart = addDays(sheet.date, 1);
    carry = { otherIn: 0, otherOut: 0, counts: [] };
    bought = { usd: 0, etb: 0 };
  }

  // Purchases after the last sheet are in hand too.
  while (lotIdx < laterLots.length) {
    const lot = laterLots[lotIdx++];
    queue.push({ usd: lot.usd, rate: lot.rate });
  }

  const stock = queue.filter((l) => l.usd > EPS).map((l) => ({ usd: l.usd, rate: l.rate }));
  return { days, stock, currentRate: stock[0]?.rate ?? null };
}

/** Sum the calculated days between two dates (both included). */
export function totalsBetween(days: DayResult[], from: ISODate, to: ISODate): Totals {
  const t: Totals = { from, to, days: 0, daysLeftOut: 0, usdUsed: 0, costEtb: 0, earnedEtb: 0, profitEtb: 0 };
  for (const d of days) {
    if (d.date < from || d.date > to) continue;
    if (d.status !== "ok" || d.profitEtb == null) {
      t.daysLeftOut += 1;
      continue;
    }
    t.days += 1;
    t.usdUsed = round2(t.usdUsed + (d.usdUsed ?? 0));
    t.costEtb = round2(t.costEtb + (d.costEtb ?? 0));
    t.earnedEtb = round2(t.earnedEtb + (d.earnedEtb ?? 0));
    t.profitEtb = round2(t.profitEtb + d.profitEtb);
  }
  return t;
}

export function weekTotals(days: DayResult[], date: ISODate): Totals {
  const from = weekStart(date);
  return totalsBetween(days, from, addDays(from, 6));
}

export function monthTotals(days: DayResult[], date: ISODate): Totals {
  return totalsBetween(days, monthStart(date), monthEnd(date));
}

/** Totals for every week or month that has at least one sheet, newest first. */
export function periodTotals(days: DayResult[], period: "week" | "month"): Totals[] {
  const starts = new Set(days.map((d) => (period === "week" ? weekStart(d.date) : monthStart(d.date))));
  return [...starts]
    .sort((a, b) => b.localeCompare(a))
    .map((s) => (period === "week" ? weekTotals(days, s) : monthTotals(days, s)));
}

// ---------------------------------------------------------------------------
// Lost bookings

/** Lost bookings typed for one day. */
export interface DayLoss {
  date: ISODate;
  /** How many bookings were lost. */
  count: number;
  /** Dollars spent on them. */
  usd: number;
  /** Their cost in birr; null when no dollar rate is known for that day. */
  etb: number | null;
}

export interface LossTotals {
  count: number;
  usd: number;
  /** Birr cost of the losses whose rate is known. */
  etb: number;
  /** True when some losses could not be priced, so `etb` is too low. */
  etbIncomplete: boolean;
}

/**
 * Lost bookings per day, straight from what was typed — so a day whose closing
 * numbers are still blank is counted as soon as its losses are saved.
 *
 * Birr cost uses the rate of the dollars actually used that day; for a day not
 * calculated yet it uses the rate of the dollars that will be used next.
 */
export function dayLosses(sheets: DaySheet[], book: Book): DayLoss[] {
  const losses: DayLoss[] = [];
  for (const sheet of sheets) {
    const lines = (sheet.counts ?? []).filter((l) => (l.lost ?? 0) > 0);
    if (lines.length === 0) continue;
    const count = lines.reduce((s, l) => s + (l.lost ?? 0), 0);
    const usd = round2(lines.reduce((s, l) => s + (l.lost ?? 0) * l.usdCost, 0));
    const day = book.days.find(
      (d) => d.coversFrom <= sheet.date && sheet.date <= d.date && d.costEtb != null && (d.usdUsed ?? 0) > EPS,
    );
    const rate = day ? (day.costEtb as number) / (day.usdUsed as number) : book.currentRate;
    losses.push({ date: sheet.date, count, usd, etb: rate == null ? null : round2(usd * rate) });
  }
  return losses.sort((a, b) => a.date.localeCompare(b.date));
}

/** Sum the losses between two dates (both included). */
export function lossesBetween(losses: DayLoss[], from: ISODate, to: ISODate): LossTotals {
  const t: LossTotals = { count: 0, usd: 0, etb: 0, etbIncomplete: false };
  for (const l of losses) {
    if (l.date < from || l.date > to) continue;
    t.count += l.count;
    t.usd = round2(t.usd + l.usd);
    if (l.etb == null) t.etbIncomplete = true;
    else t.etb = round2(t.etb + l.etb);
  }
  return t;
}
