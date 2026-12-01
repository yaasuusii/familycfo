import { describe, it, expect } from "vitest";
import {
  computeBook,
  countLines,
  dayLosses,
  lossesBetween,
  monthTotals,
  parseAmount,
  periodTotals,
  serviceProfit,
  weekStart,
  weekTotals,
  type DaySheet,
  type Opening,
  type Service,
} from "@/lib/dollar-book";

// Yas's own numbers: Wafid costs 10 USD and is charged 1,950 birr; Enjaz costs
// 10.50 USD and is charged 2,100 birr. Dollars bought at 182 birr each.
const WAFID: Service = { id: "wafid", name: "Wafid", usdCost: 10, etbPrice: 1950 };
const ENJAZ: Service = { id: "enjaz", name: "Enjaz", usdCost: 10.5, etbPrice: 2100 };
const SERVICES = [WAFID, ENJAZ];

// Monday 2 Nov 2026 is day one in every test.
const OPENING: Opening = { date: "2026-11-02", usd: 1000, etb: 30000, uncollected: 0, usdRate: 182 };

function sheet(date: string, usd: number | null, etb: number | null, owed: number | null, extra: Partial<DaySheet> = {}): DaySheet {
  return { date, closingUsd: usd, closingEtb: etb, closingUncollected: owed, ...extra };
}

describe("the worked example — 20 Wafid bookings, 3 not yet paid", () => {
  // Open 1,000 USD / 30,000 ETB / 0 owed. 17 clients paid 1,950 = 33,150 in,
  // 3 owe 5,850. Close 800 USD / 63,150 ETB / 5,850 owed.
  const example = sheet("2026-11-02", 800, 63150, 5850);

  it("cost 36,400, earned 39,000, profit 2,600", () => {
    const [day] = computeBook({ opening: OPENING, lots: [], sheets: [example] }).days;
    expect(day.status).toBe("ok");
    expect(day.openingUsd).toBe(1000);
    expect(day.openingEtb).toBe(30000);
    expect(day.openingUncollected).toBe(0);
    expect(day.usdUsed).toBe(200);
    expect(day.costEtb).toBe(36400); // 200 × 182
    expect(day.earnedEtb).toBe(39000); // 33,150 collected + 5,850 owed
    expect(day.profitEtb).toBe(2600);
    expect(day.costParts).toEqual([{ usd: 200, rate: 182 }]);
  });

  it("gives the same answer when the opening dollars are an earlier bulk purchase", () => {
    // 12,000 USD bought at 182 a week before; 1,000 of them are left on day one.
    const book = computeBook({
      opening: { ...OPENING, usdRate: null },
      lots: [{ date: "2026-10-26", usd: 12000, rate: 182 }],
      sheets: [example],
    });
    expect(book.days[0].profitEtb).toBe(2600);
    expect(book.stock).toEqual([{ usd: 800, rate: 182 }]);
  });

  it("with counts given, expected matches actual: nothing short", () => {
    const counts = countLines(SERVICES, { wafid: 20 });
    const [day] = computeBook({ opening: OPENING, lots: [], sheets: [{ ...example, counts }] }).days;
    expect(day.expected).toEqual({ etb: 39000, usd: 200, diffEtb: 0, diffUsd: 0, lostUsd: 0 });
  });

  it("with counts given, missing birr shows as short", () => {
    const counts = countLines(SERVICES, { wafid: 20 });
    // 200 birr less in hand than the 20 bookings should have brought.
    const [day] = computeBook({
      opening: OPENING,
      lots: [],
      sheets: [sheet("2026-11-02", 800, 62950, 5850, { counts })],
    }).days;
    expect(day.earnedEtb).toBe(38800);
    expect(day.expected?.diffEtb).toBe(-200);
    expect(day.expected?.diffUsd).toBe(0);
  });

  it("mixed services: 10 Wafid + 4 Enjaz", () => {
    const counts = countLines(SERVICES, { wafid: 10, enjaz: 4 });
    // USD: 100 + 42 = 142 → close 858. Birr: 19,500 + 8,400 = 27,900, all paid.
    const [day] = computeBook({
      opening: OPENING,
      lots: [],
      sheets: [sheet("2026-11-02", 858, 57900, 0, { counts })],
    }).days;
    expect(day.usdUsed).toBe(142);
    expect(day.costEtb).toBe(25844); // 142 × 182
    expect(day.earnedEtb).toBe(27900);
    expect(day.profitEtb).toBe(2056); // 10 × 130 + 4 × 189
    expect(day.expected).toEqual({ etb: 27900, usd: 142, diffEtb: 0, diffUsd: 0, lostUsd: 0 });
  });
});

describe("days follow one another", () => {
  it("a day opens with the previous day's closing", () => {
    const { days } = computeBook({
      opening: OPENING,
      lots: [],
      sheets: [
        sheet("2026-11-03", 700, 76800, 11700), // given out of order on purpose
        sheet("2026-11-02", 800, 63150, 5850),
      ],
    });
    expect(days.map((d) => d.date)).toEqual(["2026-11-02", "2026-11-03"]);
    expect(days[1].openingUsd).toBe(800);
    expect(days[1].openingEtb).toBe(63150);
    expect(days[1].openingUncollected).toBe(5850);
    // 10 more Wafid: 7 paid (13,650), 3 more owed (5,850).
    expect(days[1].usdUsed).toBe(100);
    expect(days[1].earnedEtb).toBe(19500);
    expect(days[1].profitEtb).toBe(1300);
  });

  it("an old debt being paid moves birr from 'owed' to 'in hand' and earns nothing", () => {
    const { days } = computeBook({
      opening: OPENING,
      lots: [],
      sheets: [
        sheet("2026-11-02", 800, 63150, 5850),
        sheet("2026-11-03", 800, 69000, 0), // the 3 clients paid; no bookings
      ],
    });
    expect(days[1].usdUsed).toBe(0);
    expect(days[1].earnedEtb).toBe(0);
    expect(days[1].costEtb).toBe(0);
    expect(days[1].profitEtb).toBe(0);
  });
});

describe("dollar lots — oldest dollars first", () => {
  it("a day that crosses from one lot to the next is priced at both rates", () => {
    // 100 USD left at 182, then a new lot of 5,000 at 190 bought the day before.
    const book = computeBook({
      opening: { date: "2026-11-02", usd: 100, etb: 1000000, uncollected: 0, usdRate: 182 },
      lots: [{ date: "2026-11-02", usd: 5000, rate: 190 }],
      sheets: [
        sheet("2026-11-02", 5100, 50000, 0), // only the purchase: 950,000 birr out
        sheet("2026-11-03", 4800, 108500, 0), // 30 Wafid, all paid: 58,500 in
      ],
    });
    const day = book.days[1];
    expect(day.usdUsed).toBe(300);
    expect(day.costParts).toEqual([
      { usd: 100, rate: 182 },
      { usd: 200, rate: 190 },
    ]);
    expect(day.costEtb).toBe(56200); // 100 × 182 + 200 × 190
    expect(day.earnedEtb).toBe(58500);
    expect(day.profitEtb).toBe(2300); // 10 × 130 + 20 × 50
    expect(book.stock).toEqual([{ usd: 4800, rate: 190 }]);
    expect(book.currentRate).toBe(190);
  });

  it("buying dollars: birr goes down, dollars go up, profit unaffected", () => {
    // Same 20 Wafid as the worked example, plus 10,000 USD bought at 185 that day.
    const [day] = computeBook({
      opening: { ...OPENING, etb: 2000000 },
      lots: [{ date: "2026-11-02", usd: 10000, rate: 185 }],
      sheets: [sheet("2026-11-02", 10800, 2000000 - 1850000 + 33150, 5850)],
    }).days;
    expect(day.usdBought).toBe(10000);
    expect(day.etbPaidForUsd).toBe(1850000);
    expect(day.usdUsed).toBe(200);
    expect(day.costEtb).toBe(36400); // still the old 182 dollars
    expect(day.earnedEtb).toBe(39000);
    expect(day.profitEtb).toBe(2600);
  });

  it("a purchase on a day with no sheet is counted in the next sheet", () => {
    const { days } = computeBook({
      opening: { ...OPENING, etb: 2000000 },
      lots: [{ date: "2026-11-03", usd: 10000, rate: 185 }],
      sheets: [sheet("2026-11-04", 10800, 2000000 - 1850000 + 33150, 5850)],
    });
    expect(days[0].coversFrom).toBe("2026-11-02");
    expect(days[0].profitEtb).toBe(2600);
  });

  it("more USD used than the lots hold is a problem, not a guessed price", () => {
    // 1,000 USD in hand but only 600 of them have a recorded purchase.
    const book = computeBook({
      opening: { ...OPENING, usdRate: null },
      lots: [{ date: "2026-10-26", usd: 600, rate: 182 }],
      sheets: [sheet("2026-11-02", 200, 186000, 0)], // 80 Wafid = 800 USD
    });
    const day = book.days[0];
    expect(day.status).toBe("problem");
    expect(day.usdUsed).toBe(800);
    expect(day.problems).toEqual([{ kind: "usd_not_covered", usd: 400 }]);
    expect(day.costEtb).toBeNull();
    expect(day.profitEtb).toBeNull();
    expect(day.earnedEtb).toBe(156000); // what came in is still known
  });

  it("no rate at all for the opening dollars is the same problem", () => {
    const [day] = computeBook({
      opening: { ...OPENING, usdRate: null },
      lots: [],
      sheets: [sheet("2026-11-02", 800, 63150, 5850)],
    }).days;
    expect(day.problems).toEqual([{ kind: "usd_not_covered", usd: 200 }]);
    expect(day.profitEtb).toBeNull();
  });

  it("dollars going up with no purchase recorded is a problem", () => {
    const { days } = computeBook({
      opening: OPENING,
      lots: [],
      sheets: [
        sheet("2026-11-02", 6000, 30000, 0), // +5,000 USD from nowhere
        sheet("2026-11-03", 4000, 420000, 0), // then 2,000 used: only 1,000 can be priced
      ],
    });
    expect(days[0].problems).toEqual([{ kind: "usd_went_up", usd: 5000 }]);
    expect(days[0].profitEtb).toBeNull();
    expect(days[1].problems).toEqual([{ kind: "usd_not_covered", usd: 1000 }]);
    expect(days[1].profitEtb).toBeNull();
  });
});

describe("other money in / out", () => {
  it("money put in from outside is not earnings", () => {
    // Worked example + 10,000 birr the owner added to the account.
    const [day] = computeBook({
      opening: OPENING,
      lots: [],
      sheets: [sheet("2026-11-02", 800, 73150, 5850, { otherIn: 10000 })],
    }).days;
    expect(day.earnedEtb).toBe(39000);
    expect(day.profitEtb).toBe(2600);
  });

  it("money taken out is added back", () => {
    // Worked example, but 5,000 birr was withdrawn and 150 paid in bank fees.
    const [day] = computeBook({
      opening: OPENING,
      lots: [],
      sheets: [sheet("2026-11-02", 800, 58000, 5850, { otherOut: 5150 })],
    }).days;
    expect(day.earnedEtb).toBe(39000);
    expect(day.profitEtb).toBe(2600);
  });
});

describe("blank closing numbers are never assumed", () => {
  it("a sheet with a blank closing has no result", () => {
    const [day] = computeBook({
      opening: OPENING,
      lots: [],
      sheets: [sheet("2026-11-02", 800, null, 5850)],
    }).days;
    expect(day.status).toBe("incomplete");
    expect(day.openingUsd).toBe(1000);
    expect(day.usdUsed).toBeNull();
    expect(day.costEtb).toBeNull();
    expect(day.earnedEtb).toBeNull();
    expect(day.profitEtb).toBeNull();
  });

  it("the next full sheet opens from the last full one and covers the gap", () => {
    const { days } = computeBook({
      opening: OPENING,
      lots: [],
      sheets: [
        sheet("2026-11-02", null, null, null, { otherIn: 10000, counts: countLines(SERVICES, { wafid: 12 }) }),
        sheet("2026-11-03", 800, 73150, 5850, { counts: countLines(SERVICES, { wafid: 8 }) }),
      ],
    });
    expect(days[0].status).toBe("incomplete");
    expect(days[1].coversFrom).toBe("2026-11-02");
    expect(days[1].openingUsd).toBe(1000);
    expect(days[1].otherIn).toBe(10000);
    expect(days[1].earnedEtb).toBe(39000);
    expect(days[1].profitEtb).toBe(2600);
    expect(days[1].expected).toEqual({ etb: 39000, usd: 200, diffEtb: 0, diffUsd: 0, lostUsd: 0 });
  });

  it("a sheet dated before the start date is flagged, not calculated", () => {
    const [day] = computeBook({
      opening: OPENING,
      lots: [],
      sheets: [sheet("2026-11-01", 800, 63150, 5850)],
    }).days;
    expect(day.problems).toEqual([{ kind: "before_start" }]);
    expect(day.profitEtb).toBeNull();
  });

  it("parseAmount: blank and junk are null, commas are fine", () => {
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("   ")).toBeNull();
    expect(parseAmount("abc")).toBeNull();
    expect(parseAmount(".")).toBeNull();
    expect(parseAmount("12abc")).toBeNull();
    expect(parseAmount("0")).toBe(0);
    expect(parseAmount("63,150")).toBe(63150);
    expect(parseAmount("10.5")).toBe(10.5);
  });
});

describe("week and month totals", () => {
  // Three good days across two weeks and two months, plus one unfinished day.
  const { days } = computeBook({
    opening: { date: "2026-11-27", usd: 1000, etb: 30000, uncollected: 0, usdRate: 182 },
    lots: [],
    sheets: [
      sheet("2026-11-27", 800, 69000, 0), // Fri: 20 Wafid, profit 2,600
      sheet("2026-11-28", 700, 88500, 0), // Sat: 10 Wafid, profit 1,300
      sheet("2026-11-30", 600, 108000, 0), // Mon: 10 Wafid, profit 1,300
      sheet("2026-12-01", 500, null, 0), // Tue: birr not typed yet
    ],
  });

  it("weeks start on Monday", () => {
    expect(weekStart("2026-11-28")).toBe("2026-11-23");
    expect(weekStart("2026-11-30")).toBe("2026-11-30");
    expect(weekStart("2026-11-29")).toBe("2026-11-23"); // Sunday belongs to the week before
  });

  it("week total", () => {
    const w = weekTotals(days, "2026-11-28");
    expect(w).toMatchObject({ from: "2026-11-23", to: "2026-11-29", days: 2, daysLeftOut: 0 });
    expect(w).toMatchObject({ usdUsed: 300, costEtb: 54600, earnedEtb: 58500, profitEtb: 3900 });
  });

  it("month total", () => {
    const m = monthTotals(days, "2026-11-15");
    expect(m).toMatchObject({ from: "2026-11-01", to: "2026-11-30", days: 3, daysLeftOut: 0 });
    expect(m).toMatchObject({ usdUsed: 400, costEtb: 72800, earnedEtb: 78000, profitEtb: 5200 });
  });

  it("an unfinished day is left out of the sums and counted as left out", () => {
    const w = weekTotals(days, "2026-12-01");
    expect(w).toMatchObject({ days: 1, daysLeftOut: 1, profitEtb: 1300 });
  });

  it("lists every week and month, newest first", () => {
    expect(periodTotals(days, "week").map((t) => t.from)).toEqual(["2026-11-30", "2026-11-23"]);
    expect(periodTotals(days, "month").map((t) => [t.from, t.profitEtb])).toEqual([
      ["2026-12-01", 0],
      ["2026-11-01", 5200],
    ]);
  });
});

describe("services", () => {
  it("profit per booking at 182: Wafid 130, Enjaz 189", () => {
    expect(serviceProfit(WAFID, 182)).toBe(130);
    expect(serviceProfit(ENJAZ, 182)).toBe(189);
  });

  it("count lines skip blanks and zeros and keep the price they were counted at", () => {
    expect(countLines(SERVICES, { wafid: 3, enjaz: 0 })).toEqual([
      { serviceId: "wafid", name: "Wafid", count: 3, usdCost: 10, etbPrice: 1950 },
    ]);
    expect(countLines(SERVICES, {})).toEqual([]);
  });
});

describe("lost bookings — paid in dollars, no client money", () => {
  // 20 Wafid sold, 2 more booked wrong and lost: 220 USD used, birr for 20 only.
  // Open 1,000 / 30,000 / 0. Close 780 USD / 69,000 ETB / 0 owed.
  const counts = countLines(SERVICES, { wafid: 20 }, { wafid: 2 });
  const lossy = sheet("2026-11-02", 780, 69000, 0, { counts });

  it("a count line carries its losses, and losses alone still make a line", () => {
    expect(counts).toEqual([{ serviceId: "wafid", name: "Wafid", count: 20, usdCost: 10, etbPrice: 1950, lost: 2 }]);
    expect(countLines(SERVICES, {}, { enjaz: 1 })).toEqual([
      { serviceId: "enjaz", name: "Enjaz", count: 0, usdCost: 10.5, etbPrice: 2100, lost: 1 },
    ]);
    expect(countLines(SERVICES, { wafid: 3 }, { wafid: 0 })).toEqual([
      { serviceId: "wafid", name: "Wafid", count: 3, usdCost: 10, etbPrice: 1950 },
    ]);
  });

  it("the lost dollars are expected to be used, the lost birr is not expected to come in", () => {
    const [day] = computeBook({ opening: OPENING, lots: [], sheets: [lossy] }).days;
    expect(day.usdUsed).toBe(220);
    expect(day.earnedEtb).toBe(39000);
    expect(day.expected).toEqual({ etb: 39000, usd: 220, diffEtb: 0, diffUsd: 0, lostUsd: 20 });
    // The loss is already inside the profit: 39,000 − 220 × 182 = −1,040.
    expect(day.profitEtb).toBe(-1040);
  });

  it("without the loss typed, the same day shows 20 USD unexplained", () => {
    const plain = sheet("2026-11-02", 780, 69000, 0, { counts: countLines(SERVICES, { wafid: 20 }) });
    const [day] = computeBook({ opening: OPENING, lots: [], sheets: [plain] }).days;
    expect(day.expected?.diffUsd).toBe(20);
  });

  it("losses with no paid bookings counted give nothing to check against", () => {
    const only = sheet("2026-11-02", 980, 30000, 0, { counts: countLines(SERVICES, {}, { wafid: 2 }) });
    const [day] = computeBook({ opening: OPENING, lots: [], sheets: [only] }).days;
    expect(day.expected).toBeNull();
    expect(day.profitEtb).toBe(-3640);
  });

  it("prices a day's losses at the rate of the dollars used that day", () => {
    const sheets = [lossy];
    const book = computeBook({ opening: OPENING, lots: [], sheets });
    expect(dayLosses(sheets, book)).toEqual([{ date: "2026-11-02", count: 2, usd: 20, etb: 3640 }]);
  });

  it("counts today's losses before the closing numbers are typed", () => {
    // Today so far: 2 lost, nothing else known. Yesterday: none.
    const sheets = [
      sheet("2026-11-02", 800, 63150, 5850),
      sheet("2026-11-03", null, null, null, { counts: countLines(SERVICES, {}, { wafid: 1, enjaz: 1 }) }),
    ];
    const book = computeBook({ opening: OPENING, lots: [], sheets });
    const losses = dayLosses(sheets, book);
    // No result for the 3rd yet, so the next dollars' rate (182) prices it.
    expect(losses).toEqual([{ date: "2026-11-03", count: 2, usd: 20.5, etb: 3731 }]);
    expect(lossesBetween(losses, "2026-11-03", "2026-11-03").count).toBe(2);
    expect(lossesBetween(losses, "2026-11-02", "2026-11-02").count).toBe(0);
  });

  it("a carried-over day's losses are not counted twice", () => {
    const sheets = [
      sheet("2026-11-02", null, null, null, { counts: countLines(SERVICES, { wafid: 10 }, { wafid: 1 }) }),
      sheet("2026-11-03", 780, 69000, 0, { counts: countLines(SERVICES, { wafid: 10 }, { wafid: 1 }) }),
    ];
    const book = computeBook({ opening: OPENING, lots: [], sheets });
    expect(book.days[1].expected).toEqual({ etb: 39000, usd: 220, diffEtb: 0, diffUsd: 0, lostUsd: 20 });
    const total = lossesBetween(dayLosses(sheets, book), "2026-11-02", "2026-11-08");
    expect(total).toEqual({ count: 2, usd: 20, etb: 3640, etbIncomplete: false });
  });

  it("says so when a loss cannot be priced, instead of guessing a rate", () => {
    const opening: Opening = { ...OPENING, usdRate: null };
    const sheets = [sheet("2026-11-02", null, null, null, { counts: countLines(SERVICES, {}, { wafid: 1 }) })];
    const book = computeBook({ opening, lots: [], sheets });
    const losses = dayLosses(sheets, book);
    expect(losses).toEqual([{ date: "2026-11-02", count: 1, usd: 10, etb: null }]);
    expect(lossesBetween(losses, "2026-11-01", "2026-11-30")).toEqual({ count: 1, usd: 10, etb: 0, etbIncomplete: true });
  });
});
