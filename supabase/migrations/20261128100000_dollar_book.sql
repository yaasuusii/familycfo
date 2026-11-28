-- Dollar book: daily dollar/birr cash flow of the booking business.
--
-- Kept apart from the family money on purpose: nothing here reads or writes
-- public.income or public.expenses, and no family total looks at these tables.
--
-- Four tables:
--   dollar_book_opening   balances on the morning of the first day (one row)
--   dollar_book_lots      bulk dollar purchases (date, USD, birr per USD)
--   dollar_book_services  what is sold (USD cost, birr price) — Wafid, Enjaz
--   dollar_book_days      one sheet per day: three closing numbers, other
--                         money in/out, optional counts per service
--
-- Profit is never stored. The app works it out from these rows
-- (src/lib/dollar-book.ts), so correcting an old day corrects every later day.
--
-- Access follows the rest of the app: one household, no per-user rows. Anyone
-- with a household role (public.is_household) can read and write; signed-in
-- strangers without a role, and anonymous visitors, get nothing.

-- 1. Opening balances -------------------------------------------------------
-- Single row: the boolean primary key can only ever be true.
CREATE TABLE IF NOT EXISTS public.dollar_book_opening (
  id                       boolean PRIMARY KEY DEFAULT true CHECK (id),
  start_date               date NOT NULL,
  opening_usd              numeric(14,2) NOT NULL CHECK (opening_usd >= 0),
  opening_etb              numeric(14,2) NOT NULL,
  opening_uncollected_etb  numeric(14,2) NOT NULL DEFAULT 0 CHECK (opening_uncollected_etb >= 0),
  -- Birr per USD the opening dollars were bought at. NULL when those dollars
  -- are recorded as lots dated before start_date instead.
  opening_usd_rate         numeric(12,4) CHECK (opening_usd_rate > 0),
  updated_by               uuid DEFAULT auth.uid(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

-- 2. Dollar purchases -------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.dollar_book_lots (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bought_on   date NOT NULL,
  usd         numeric(14,2) NOT NULL CHECK (usd > 0),
  rate        numeric(12,4) NOT NULL CHECK (rate > 0),
  note        text,
  created_by  uuid DEFAULT auth.uid(),
  created_at  timestamptz NOT NULL DEFAULT now()
);
-- Lots are always read oldest first.
CREATE INDEX IF NOT EXISTS dollar_book_lots_bought_on_idx
  ON public.dollar_book_lots (bought_on, created_at);

-- 3. Services ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.dollar_book_services (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL UNIQUE CHECK (btrim(name) <> ''),
  usd_cost    numeric(12,2) NOT NULL CHECK (usd_cost >= 0),
  etb_price   numeric(14,2) NOT NULL CHECK (etb_price >= 0),
  sort_order  integer NOT NULL DEFAULT 0,
  -- Services are switched off, never deleted, so old day counts keep their name.
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.dollar_book_services (name, usd_cost, etb_price, sort_order) VALUES
  ('Wafid', 10.00, 1950.00, 1),
  ('Enjaz', 10.50, 2100.00, 2)
ON CONFLICT (name) DO NOTHING;

-- 4. Day sheets -------------------------------------------------------------
-- One row per day, keyed by the date. A closing number not typed yet is NULL:
-- the app shows no profit for that day rather than assume a value.
CREATE TABLE IF NOT EXISTS public.dollar_book_days (
  day                      date PRIMARY KEY,
  closing_usd              numeric(14,2) CHECK (closing_usd >= 0),
  closing_etb              numeric(14,2),
  closing_uncollected_etb  numeric(14,2) CHECK (closing_uncollected_etb >= 0),
  other_in_etb             numeric(14,2) NOT NULL DEFAULT 0 CHECK (other_in_etb >= 0),
  other_out_etb            numeric(14,2) NOT NULL DEFAULT 0 CHECK (other_out_etb >= 0),
  other_note               text,
  -- [{ "service_id", "name", "count", "usd_cost", "etb_price" }] — the prices
  -- are copied in so a later price change does not rewrite old days.
  counts                   jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(counts) = 'array'),
  updated_by               uuid DEFAULT auth.uid(),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

-- 5. Keep updated_at / updated_by honest -------------------------------------
-- Trigger functions cannot be called through the API. SECURITY INVOKER (the
-- default) with an empty search_path.
CREATE OR REPLACE FUNCTION public.dollar_book_touch()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  NEW.updated_by := auth.uid();
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.dollar_book_touch() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS dollar_book_opening_touch ON public.dollar_book_opening;
CREATE TRIGGER dollar_book_opening_touch
  BEFORE UPDATE ON public.dollar_book_opening
  FOR EACH ROW EXECUTE FUNCTION public.dollar_book_touch();

DROP TRIGGER IF EXISTS dollar_book_days_touch ON public.dollar_book_days;
CREATE TRIGGER dollar_book_days_touch
  BEFORE UPDATE ON public.dollar_book_days
  FOR EACH ROW EXECUTE FUNCTION public.dollar_book_touch();

-- 6. Table privileges --------------------------------------------------------
-- Only what the app needs, only for signed-in users. Row-level security below
-- then narrows "signed in" to "in the household".
REVOKE ALL ON public.dollar_book_opening, public.dollar_book_lots,
              public.dollar_book_services, public.dollar_book_days
  FROM PUBLIC, anon;

GRANT SELECT, INSERT, UPDATE         ON public.dollar_book_opening  TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.dollar_book_lots     TO authenticated;
GRANT SELECT, INSERT, UPDATE         ON public.dollar_book_services TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.dollar_book_days     TO authenticated;

-- 7. Row-level security ------------------------------------------------------
-- (select …) around the check lets Postgres evaluate it once per statement
-- instead of once per row.
ALTER TABLE public.dollar_book_opening  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dollar_book_lots     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dollar_book_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dollar_book_days     ENABLE ROW LEVEL SECURITY;

-- OPENING: read, create, change. No delete.
DROP POLICY IF EXISTS "household view dollar book opening" ON public.dollar_book_opening;
CREATE POLICY "household view dollar book opening"
  ON public.dollar_book_opening FOR SELECT TO authenticated
  USING ((SELECT public.is_household((SELECT auth.uid()))));
DROP POLICY IF EXISTS "household insert dollar book opening" ON public.dollar_book_opening;
CREATE POLICY "household insert dollar book opening"
  ON public.dollar_book_opening FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_household((SELECT auth.uid()))));
DROP POLICY IF EXISTS "household update dollar book opening" ON public.dollar_book_opening;
CREATE POLICY "household update dollar book opening"
  ON public.dollar_book_opening FOR UPDATE TO authenticated
  USING ((SELECT public.is_household((SELECT auth.uid()))))
  WITH CHECK ((SELECT public.is_household((SELECT auth.uid()))));

-- LOTS: read, create, change, delete (a mistyped purchase must be removable).
DROP POLICY IF EXISTS "household view dollar book lots" ON public.dollar_book_lots;
CREATE POLICY "household view dollar book lots"
  ON public.dollar_book_lots FOR SELECT TO authenticated
  USING ((SELECT public.is_household((SELECT auth.uid()))));
DROP POLICY IF EXISTS "household insert dollar book lots" ON public.dollar_book_lots;
CREATE POLICY "household insert dollar book lots"
  ON public.dollar_book_lots FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_household((SELECT auth.uid()))));
DROP POLICY IF EXISTS "household update dollar book lots" ON public.dollar_book_lots;
CREATE POLICY "household update dollar book lots"
  ON public.dollar_book_lots FOR UPDATE TO authenticated
  USING ((SELECT public.is_household((SELECT auth.uid()))))
  WITH CHECK ((SELECT public.is_household((SELECT auth.uid()))));
DROP POLICY IF EXISTS "household delete dollar book lots" ON public.dollar_book_lots;
CREATE POLICY "household delete dollar book lots"
  ON public.dollar_book_lots FOR DELETE TO authenticated
  USING ((SELECT public.is_household((SELECT auth.uid()))));

-- SERVICES: read, create, change. No delete (switch off with active = false).
DROP POLICY IF EXISTS "household view dollar book services" ON public.dollar_book_services;
CREATE POLICY "household view dollar book services"
  ON public.dollar_book_services FOR SELECT TO authenticated
  USING ((SELECT public.is_household((SELECT auth.uid()))));
DROP POLICY IF EXISTS "household insert dollar book services" ON public.dollar_book_services;
CREATE POLICY "household insert dollar book services"
  ON public.dollar_book_services FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_household((SELECT auth.uid()))));
DROP POLICY IF EXISTS "household update dollar book services" ON public.dollar_book_services;
CREATE POLICY "household update dollar book services"
  ON public.dollar_book_services FOR UPDATE TO authenticated
  USING ((SELECT public.is_household((SELECT auth.uid()))))
  WITH CHECK ((SELECT public.is_household((SELECT auth.uid()))));

-- DAYS: read, create, change, delete (a sheet saved on the wrong date).
DROP POLICY IF EXISTS "household view dollar book days" ON public.dollar_book_days;
CREATE POLICY "household view dollar book days"
  ON public.dollar_book_days FOR SELECT TO authenticated
  USING ((SELECT public.is_household((SELECT auth.uid()))));
DROP POLICY IF EXISTS "household insert dollar book days" ON public.dollar_book_days;
CREATE POLICY "household insert dollar book days"
  ON public.dollar_book_days FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.is_household((SELECT auth.uid()))));
DROP POLICY IF EXISTS "household update dollar book days" ON public.dollar_book_days;
CREATE POLICY "household update dollar book days"
  ON public.dollar_book_days FOR UPDATE TO authenticated
  USING ((SELECT public.is_household((SELECT auth.uid()))))
  WITH CHECK ((SELECT public.is_household((SELECT auth.uid()))));
DROP POLICY IF EXISTS "household delete dollar book days" ON public.dollar_book_days;
CREATE POLICY "household delete dollar book days"
  ON public.dollar_book_days FOR DELETE TO authenticated
  USING ((SELECT public.is_household((SELECT auth.uid()))));
