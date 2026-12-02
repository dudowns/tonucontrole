-- ==========================================================================
-- TONUCONTROLE - MIGRACAO ADITIVA DE HARDENING RLS E GRANTS (BLOCO 1A)
-- Idempotente: segura para reexecutar em ambientes de homologação e produção.
-- ==========================================================================

-- 1. user_stats
ALTER TABLE IF EXISTS public.user_stats ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF to_regclass('public.user_stats') IS NOT NULL THEN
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
    END IF;
END $$;

-- 2. portfolio_snapshots (WITH CHECK no UPDATE + DELETE)
ALTER TABLE IF EXISTS public.portfolio_snapshots ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF to_regclass('public.portfolio_snapshots') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Usuários podem atualizar seus próprios snapshots" ON public.portfolio_snapshots;
        CREATE POLICY "Usuários podem atualizar seus próprios snapshots"
            ON public.portfolio_snapshots FOR UPDATE
            USING (auth.uid() = user_id)
            WITH CHECK (auth.uid() = user_id);

        DROP POLICY IF EXISTS "Usuários podem excluir seus próprios snapshots" ON public.portfolio_snapshots;
        CREATE POLICY "Usuários podem excluir seus próprios snapshots"
            ON public.portfolio_snapshots FOR DELETE
            USING (auth.uid() = user_id);
    END IF;
END $$;

-- 3. profiles
ALTER TABLE IF EXISTS public.profiles ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF to_regclass('public.profiles') IS NOT NULL THEN
        DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;
        CREATE POLICY "Users can view own profile"
            ON public.profiles FOR SELECT TO authenticated
            USING (auth.uid() = id);

        DROP POLICY IF EXISTS "Users can insert own profile" ON public.profiles;
        CREATE POLICY "Users can insert own profile"
            ON public.profiles FOR INSERT TO authenticated
            WITH CHECK (auth.uid() = id);

        DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
        CREATE POLICY "Users can update own profile"
            ON public.profiles FOR UPDATE TO authenticated
            USING (auth.uid() = id)
            WITH CHECK (auth.uid() = id);

        DROP POLICY IF EXISTS "Users can delete own profile" ON public.profiles;
        CREATE POLICY "Users can delete own profile"
            ON public.profiles FOR DELETE TO authenticated
            USING (auth.uid() = id);

        REVOKE ALL ON TABLE public.profiles FROM anon;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.profiles TO authenticated;
    END IF;
END $$;

-- 4. monthly_budgets
ALTER TABLE IF EXISTS public.monthly_budgets ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF to_regclass('public.monthly_budgets') IS NOT NULL THEN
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
    END IF;
END $$;

-- 5. push_subscriptions (revoga anon)
DO $$
BEGIN
    IF to_regclass('public.push_subscriptions') IS NOT NULL THEN
        REVOKE ALL ON TABLE public.push_subscriptions FROM anon;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_subscriptions TO authenticated;
        GRANT ALL ON TABLE public.push_subscriptions TO postgres, service_role;
    END IF;
END $$;

-- 6. notification_log (libera authenticated para leitura/lido/exclusao conforme RLS)
DO $$
BEGIN
    IF to_regclass('public.notification_log') IS NOT NULL THEN
        ALTER TABLE public.notification_log ENABLE ROW LEVEL SECURITY;
        REVOKE ALL ON TABLE public.notification_log FROM anon;
        GRANT SELECT, UPDATE, DELETE ON TABLE public.notification_log TO authenticated;
        GRANT ALL ON TABLE public.notification_log TO postgres, service_role;
    END IF;
END $$;
