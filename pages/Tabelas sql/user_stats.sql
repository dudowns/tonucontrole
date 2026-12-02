create table public.user_stats (
  user_id uuid not null,
  patrimony numeric(12, 2) null default 0,
  updated_at timestamp with time zone null default now(),
  constraint user_stats_pkey primary key (user_id),
  constraint user_stats_user_id_fkey foreign KEY (user_id) references auth.users (id) on delete CASCADE
) TABLESPACE pg_default;

ALTER TABLE public.user_stats ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view own user_stats" ON public.user_stats;
CREATE POLICY "Users can view own user_stats"
    ON public.user_stats FOR SELECT TO authenticated
    USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own user_stats" ON public.user_stats;
CREATE POLICY "Users can insert own user_stats"
    ON public.user_stats FOR INSERT TO authenticated
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own user_stats" ON public.user_stats;
CREATE POLICY "Users can update own user_stats"
    ON public.user_stats FOR UPDATE TO authenticated
    USING (auth.uid() = user_id)
    WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own user_stats" ON public.user_stats;
CREATE POLICY "Users can delete own user_stats"
    ON public.user_stats FOR DELETE TO authenticated
    USING (auth.uid() = user_id);

REVOKE ALL ON TABLE public.user_stats FROM anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_stats TO authenticated;