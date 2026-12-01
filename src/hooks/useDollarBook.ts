import { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import type { CountLine, DaySheet, Lot, Opening, Service } from "@/lib/dollar-book";

// The dollar book has its own four tables (see
// supabase/migrations/20261128100000_dollar_book.sql). They are not in the
// generated Database type, so this hook talks to them through an untyped view
// of the same client and maps rows by hand.
//
// It never reads or writes `income` or `expenses`.
const db = supabase as unknown as SupabaseClient;

export interface BookLot extends Lot {
  id: string;
  note: string | null;
}

export interface BookService extends Service {
  active: boolean;
  sortOrder: number;
}

export interface BookData {
  opening: Opening | null;
  lots: BookLot[];
  services: BookService[];
  sheets: DaySheet[];
}

export interface BookActions {
  saveOpening: (o: Opening) => Promise<void>;
  addLot: (lot: { date: string; usd: number; rate: number; note?: string | null }) => Promise<void>;
  deleteLot: (id: string) => Promise<void>;
  saveService: (s: { id?: string; name: string; usdCost: number; etbPrice: number; active?: boolean }) => Promise<void>;
  saveSheet: (sheet: DaySheet) => Promise<void>;
  deleteSheet: (date: string) => Promise<void>;
}

export interface BookStore {
  /**
   * live     — reading and saving in the database
   * practice — the tables do not exist yet; numbers live in memory only
   * loading / error — nothing to show yet
   */
  mode: "loading" | "live" | "practice" | "error";
  error: string | null;
  data: BookData;
  actions: BookActions;
}

const EMPTY: BookData = { opening: null, lots: [], services: [], sheets: [] };

export function localToday(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Round, obviously made-up numbers for trying the page before it is switched on. */
function practiceData(): BookData {
  return {
    opening: { date: localToday(), usd: 1000, etb: 30000, uncollected: 0, usdRate: 182 },
    lots: [],
    services: [
      { id: "practice-wafid", name: "Wafid", usdCost: 10, etbPrice: 1950, active: true, sortOrder: 1 },
      { id: "practice-enjaz", name: "Enjaz", usdCost: 10.5, etbPrice: 2100, active: true, sortOrder: 2 },
    ],
    sheets: [],
  };
}

type PgError = { code?: string; message?: string };

/** PostgREST / Postgres way of saying "that table is not there". */
function isMissingTable(err: PgError): boolean {
  return err.code === "PGRST205" || err.code === "42P01";
}

const num = (v: unknown): number | null => (v == null ? null : Number(v));

// Read a whole table, 1,000 rows at a time, so a long history is never cut short.
async function fetchAll(table: string, orderBy: string[]): Promise<Record<string, unknown>[]> {
  const PAGE = 1000;
  const rows: Record<string, unknown>[] = [];
  for (let from = 0; ; from += PAGE) {
    let q = db.from(table).select("*");
    for (const col of orderBy) q = q.order(col, { ascending: true });
    const { data, error } = await q.range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...((data ?? []) as Record<string, unknown>[]));
    if (!data || data.length < PAGE) return rows;
  }
}

async function fetchBook(): Promise<BookData | "missing"> {
  try {
    const [opening, lots, services, days] = await Promise.all([
      fetchAll("dollar_book_opening", ["id"]),
      fetchAll("dollar_book_lots", ["bought_on", "created_at"]),
      fetchAll("dollar_book_services", ["sort_order", "name"]),
      fetchAll("dollar_book_days", ["day"]),
    ]);
    const o = opening[0];
    return {
      opening: o
        ? {
            date: String(o.start_date),
            usd: Number(o.opening_usd),
            etb: Number(o.opening_etb),
            uncollected: Number(o.opening_uncollected_etb),
            usdRate: num(o.opening_usd_rate),
          }
        : null,
      lots: lots.map((l) => ({
        id: String(l.id),
        date: String(l.bought_on),
        usd: Number(l.usd),
        rate: Number(l.rate),
        note: (l.note as string | null) ?? null,
      })),
      services: services.map((s) => ({
        id: String(s.id),
        name: String(s.name),
        usdCost: Number(s.usd_cost),
        etbPrice: Number(s.etb_price),
        active: Boolean(s.active),
        sortOrder: Number(s.sort_order),
      })),
      sheets: days.map((d) => ({
        date: String(d.day),
        closingUsd: num(d.closing_usd),
        closingEtb: num(d.closing_etb),
        closingUncollected: num(d.closing_uncollected_etb),
        otherIn: Number(d.other_in_etb ?? 0),
        otherOut: Number(d.other_out_etb ?? 0),
        note: (d.other_note as string | null) ?? null,
        counts: (Array.isArray(d.counts) ? d.counts : []).map(
          (c: Record<string, unknown>): CountLine => ({
            serviceId: String(c.service_id),
            name: String(c.name),
            count: Number(c.count),
            usdCost: Number(c.usd_cost),
            etbPrice: Number(c.etb_price),
            // Older rows have no "lost"; none means zero.
            ...(Number(c.lost) > 0 ? { lost: Number(c.lost) } : {}),
          }),
        ),
      })),
    };
  } catch (err) {
    if (isMissingTable(err as PgError)) return "missing";
    throw err;
  }
}

async function run(q: PromiseLike<{ error: PgError | null }>) {
  const { error } = await q;
  if (error) throw new Error(error.message ?? "Could not save");
}

const QUERY_KEY = ["dollar_book"];

export function useDollarBook(): BookStore {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: QUERY_KEY, queryFn: fetchBook, retry: 1 });
  const [practice, setPractice] = useState<BookData>(practiceData);

  const missing = query.data === "missing";
  const mode: BookStore["mode"] = query.isLoading
    ? "loading"
    : query.isError
      ? "error"
      : missing
        ? "practice"
        : "live";

  const refresh = useCallback(() => qc.invalidateQueries({ queryKey: QUERY_KEY }), [qc]);

  const live: BookActions = useMemo(
    () => ({
      saveOpening: async (o) => {
        await run(
          db.from("dollar_book_opening").upsert(
            {
              id: true,
              start_date: o.date,
              opening_usd: o.usd,
              opening_etb: o.etb,
              opening_uncollected_etb: o.uncollected,
              opening_usd_rate: o.usdRate ?? null,
            },
            { onConflict: "id" },
          ),
        );
        await refresh();
      },
      addLot: async (lot) => {
        await run(
          db.from("dollar_book_lots").insert({
            bought_on: lot.date,
            usd: lot.usd,
            rate: lot.rate,
            note: lot.note ?? null,
          }),
        );
        await refresh();
      },
      deleteLot: async (id) => {
        await run(db.from("dollar_book_lots").delete().eq("id", id));
        await refresh();
      },
      saveService: async (s) => {
        const fields = { name: s.name, usd_cost: s.usdCost, etb_price: s.etbPrice, active: s.active ?? true };
        await run(
          s.id
            ? db.from("dollar_book_services").update(fields).eq("id", s.id)
            : db.from("dollar_book_services").insert(fields),
        );
        await refresh();
      },
      saveSheet: async (sheet) => {
        await run(
          db.from("dollar_book_days").upsert(
            {
              day: sheet.date,
              closing_usd: sheet.closingUsd,
              closing_etb: sheet.closingEtb,
              closing_uncollected_etb: sheet.closingUncollected,
              other_in_etb: sheet.otherIn ?? 0,
              other_out_etb: sheet.otherOut ?? 0,
              other_note: sheet.note || null,
              counts: (sheet.counts ?? []).map((c) => ({
                service_id: c.serviceId,
                name: c.name,
                count: c.count,
                usd_cost: c.usdCost,
                etb_price: c.etbPrice,
                lost: c.lost ?? 0,
              })),
            },
            { onConflict: "day" },
          ),
        );
        await refresh();
      },
      deleteSheet: async (date) => {
        await run(db.from("dollar_book_days").delete().eq("day", date));
        await refresh();
      },
    }),
    [refresh],
  );

  // Same actions, kept in memory only.
  const local: BookActions = useMemo(
    () => ({
      saveOpening: async (o) => setPractice((d) => ({ ...d, opening: o })),
      addLot: async (lot) =>
        setPractice((d) => ({
          ...d,
          lots: [...d.lots, { id: `practice-lot-${d.lots.length + 1}-${lot.date}`, note: null, ...lot }],
        })),
      deleteLot: async (id) => setPractice((d) => ({ ...d, lots: d.lots.filter((l) => l.id !== id) })),
      saveService: async (s) =>
        setPractice((d) => {
          const next: BookService = {
            id: s.id ?? `practice-service-${d.services.length + 1}`,
            name: s.name,
            usdCost: s.usdCost,
            etbPrice: s.etbPrice,
            active: s.active ?? true,
            sortOrder: d.services.find((x) => x.id === s.id)?.sortOrder ?? d.services.length + 1,
          };
          return {
            ...d,
            services: s.id ? d.services.map((x) => (x.id === s.id ? next : x)) : [...d.services, next],
          };
        }),
      saveSheet: async (sheet) =>
        setPractice((d) => ({ ...d, sheets: [...d.sheets.filter((s) => s.date !== sheet.date), sheet] })),
      deleteSheet: async (date) =>
        setPractice((d) => ({ ...d, sheets: d.sheets.filter((s) => s.date !== date) })),
    }),
    [],
  );

  const data = mode === "practice" ? practice : mode === "live" ? (query.data as BookData) : EMPTY;

  return {
    mode,
    error: query.isError ? ((query.error as PgError)?.message ?? "Could not load the dollar book") : null,
    data,
    actions: mode === "practice" ? local : live,
  };
}
