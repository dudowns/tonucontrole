create table public.monthly_budgets (
  id uuid not null default gen_random_uuid (),
  user_id uuid not null,
  category_id uuid null,
  month integer not null,
  year integer not null,
  budget_limit numeric(10, 2) not null,
  created_at timestamp with time zone null default now(),
  constraint monthly_budgets_pkey primary key (id),
  constraint monthly_budgets_category_id_fkey foreign KEY (category_id) references categories (id) on delete CASCADE,
  constraint monthly_budgets_user_id_fkey foreign KEY (user_id) references auth.users (id)
) TABLESPACE pg_default;

ALTER TABLE public.monthly_budgets ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own monthly_budgets" ON public.monthly_budgets;
CREATE POLICY "Users can view own monthly_budgets"
    ON public.monthly_budgets FOR SELECT TO authenticated
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own monthly_budgets" ON public.monthly_budgets;
CREATE POLICY "Users can insert own monthly_budgets"
    ON public.monthly_budgets FOR INSERT TO authenticated
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own monthly_budgets" ON public.monthly_budgets;
CREATE POLICY "Users can update own monthly_budgets"
    ON public.monthly_budgets FOR UPDATE TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own monthly_budgets" ON public.monthly_budgets;
CREATE POLICY "Users can delete own monthly_budgets"
    ON public.monthly_budgets FOR DELETE TO authenticated
    USING (auth.uid() = user_id);

REVOKE ALL ON TABLE public.monthly_budgets FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.monthly_budgets TO authenticated;