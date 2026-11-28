-- Let the household teach the app its own category rules.
--
-- category_rules was read-only for the app (SELECT policy only), so a category
-- chosen in the review inbox could not be remembered for the next payment to
-- the same payee. Allow signed-in household members (admin or member role) to
-- add a rule and to change the category of an existing one. No DELETE — rules
-- are corrected by overwriting, never lost by a stray click.

DROP POLICY IF EXISTS "Household can add category rules" ON public.category_rules;
CREATE POLICY "Household can add category rules"
  ON public.category_rules FOR INSERT TO authenticated
  WITH CHECK (
    public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'member')
  );

DROP POLICY IF EXISTS "Household can update category rules" ON public.category_rules;
CREATE POLICY "Household can update category rules"
  ON public.category_rules FOR UPDATE TO authenticated
  USING (
    public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'member')
  )
  WITH CHECK (
    public.has_role(auth.uid(), 'admin') OR public.has_role(auth.uid(), 'member')
  );
