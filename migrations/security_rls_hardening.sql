-- ==========================================================================
-- TONUCONTROLE - MIGRACAO ADITIVA DE HARDENING RLS E GRANTS (BLOCO 1A)
-- Idempotente: segura para reexecutar em ambientes de homologação e produção.
-- ==========================================================================

-- 1. user_stats
ALTER TABLE IF EXISTS public.user_stats ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    v_pol record;
BEGIN
    IF to_regclass('public.user_stats') IS NOT NULL THEN
        FOR v_pol IN
            SELECT policyname
            FROM pg_policies
            WHERE schemaname = 'public' AND tablename = 'user_stats'
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.user_stats', v_pol.policyname);
        END LOOP;

        CREATE POLICY "Users can view own user_stats"
            ON public.user_stats FOR SELECT TO authenticated
            USING (auth.uid() = user_id);

        CREATE POLICY "Users can insert own user_stats"
            ON public.user_stats FOR INSERT TO authenticated
            WITH CHECK (auth.uid() = user_id);

        CREATE POLICY "Users can update own user_stats"
            ON public.user_stats FOR UPDATE TO authenticated
            USING (auth.uid() = user_id)
            WITH CHECK (auth.uid() = user_id);

        CREATE POLICY "Users can delete own user_stats"
            ON public.user_stats FOR DELETE TO authenticated
            USING (auth.uid() = user_id);

        REVOKE ALL ON TABLE public.user_stats FROM anon, PUBLIC;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_stats TO authenticated;
        GRANT ALL ON TABLE public.user_stats TO postgres, service_role;
    END IF;
END $$;

-- 2. portfolio_snapshots (RLS completo TO authenticated + REVOKE anon)
ALTER TABLE IF EXISTS public.portfolio_snapshots ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    v_pol record;
BEGIN
    IF to_regclass('public.portfolio_snapshots') IS NOT NULL THEN
        FOR v_pol IN
            SELECT policyname
            FROM pg_policies
            WHERE schemaname = 'public' AND tablename = 'portfolio_snapshots'
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.portfolio_snapshots', v_pol.policyname);
        END LOOP;

        CREATE POLICY "Users can view own portfolio_snapshots"
            ON public.portfolio_snapshots FOR SELECT TO authenticated
            USING (auth.uid() = user_id);

        CREATE POLICY "Users can insert own portfolio_snapshots"
            ON public.portfolio_snapshots FOR INSERT TO authenticated
            WITH CHECK (auth.uid() = user_id);

        CREATE POLICY "Users can update own portfolio_snapshots"
            ON public.portfolio_snapshots FOR UPDATE TO authenticated
            USING (auth.uid() = user_id)
            WITH CHECK (auth.uid() = user_id);

        CREATE POLICY "Users can delete own portfolio_snapshots"
            ON public.portfolio_snapshots FOR DELETE TO authenticated
            USING (auth.uid() = user_id);

        REVOKE ALL ON TABLE public.portfolio_snapshots FROM anon, PUBLIC;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.portfolio_snapshots TO authenticated;
        GRANT ALL ON TABLE public.portfolio_snapshots TO postgres, service_role;
    END IF;
END $$;

-- 3. profiles (remove policies legadas como "Users can update own profile." sem WITH CHECK)
ALTER TABLE IF EXISTS public.profiles ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    v_pol record;
BEGIN
    IF to_regclass('public.profiles') IS NOT NULL THEN
        FOR v_pol IN
            SELECT policyname
            FROM pg_policies
            WHERE schemaname = 'public' AND tablename = 'profiles'
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.profiles', v_pol.policyname);
        END LOOP;

        CREATE POLICY "Users can view own profile"
            ON public.profiles FOR SELECT TO authenticated
            USING (auth.uid() = id);

        CREATE POLICY "Users can insert own profile"
            ON public.profiles FOR INSERT TO authenticated
            WITH CHECK (auth.uid() = id);

        CREATE POLICY "Users can update own profile"
            ON public.profiles FOR UPDATE TO authenticated
            USING (auth.uid() = id)
            WITH CHECK (auth.uid() = id);

        CREATE POLICY "Users can delete own profile"
            ON public.profiles FOR DELETE TO authenticated
            USING (auth.uid() = id);

        REVOKE ALL ON TABLE public.profiles FROM anon, PUBLIC;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.profiles TO authenticated;
        GRANT ALL ON TABLE public.profiles TO postgres, service_role;
    END IF;
END $$;

-- 4. monthly_budgets
ALTER TABLE IF EXISTS public.monthly_budgets ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    v_pol record;
BEGIN
    IF to_regclass('public.monthly_budgets') IS NOT NULL THEN
        FOR v_pol IN
            SELECT policyname
            FROM pg_policies
            WHERE schemaname = 'public' AND tablename = 'monthly_budgets'
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.monthly_budgets', v_pol.policyname);
        END LOOP;

        CREATE POLICY "Users can view own monthly_budgets"
            ON public.monthly_budgets FOR SELECT TO authenticated
            USING (auth.uid() = user_id);

        CREATE POLICY "Users can insert own monthly_budgets"
            ON public.monthly_budgets FOR INSERT TO authenticated
            WITH CHECK (auth.uid() = user_id);

        CREATE POLICY "Users can update own monthly_budgets"
            ON public.monthly_budgets FOR UPDATE TO authenticated
            USING (auth.uid() = user_id)
            WITH CHECK (auth.uid() = user_id);

        CREATE POLICY "Users can delete own monthly_budgets"
            ON public.monthly_budgets FOR DELETE TO authenticated
            USING (auth.uid() = user_id);

        REVOKE ALL ON TABLE public.monthly_budgets FROM anon, PUBLIC;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.monthly_budgets TO authenticated;
        GRANT ALL ON TABLE public.monthly_budgets TO postgres, service_role;
    END IF;
END $$;

-- 5. push_subscriptions (RLS completo TO authenticated + revoga anon)
DO $$
DECLARE
    v_pol record;
BEGIN
    IF to_regclass('public.push_subscriptions') IS NOT NULL THEN
        ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;

        FOR v_pol IN
            SELECT policyname
            FROM pg_policies
            WHERE schemaname = 'public' AND tablename = 'push_subscriptions'
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.push_subscriptions', v_pol.policyname);
        END LOOP;

        CREATE POLICY "Users can view own subscriptions"
            ON public.push_subscriptions FOR SELECT TO authenticated
            USING (auth.uid() = user_id);

        CREATE POLICY "Users can insert own subscriptions"
            ON public.push_subscriptions FOR INSERT TO authenticated
            WITH CHECK (auth.uid() = user_id);

        CREATE POLICY "Users can update own subscriptions"
            ON public.push_subscriptions FOR UPDATE TO authenticated
            USING (auth.uid() = user_id)
            WITH CHECK (auth.uid() = user_id);

        CREATE POLICY "Users can delete own subscriptions"
            ON public.push_subscriptions FOR DELETE TO authenticated
            USING (auth.uid() = user_id);

        REVOKE ALL ON TABLE public.push_subscriptions FROM anon, PUBLIC;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.push_subscriptions TO authenticated;
        GRANT ALL ON TABLE public.push_subscriptions TO postgres, service_role;
    END IF;
END $$;

-- 6. notification_log (libera authenticated apenas para SELECT/UPDATE/DELETE conforme RLS)
DO $$
DECLARE
    v_pol record;
BEGIN
    IF to_regclass('public.notification_log') IS NOT NULL THEN
        ALTER TABLE public.notification_log ENABLE ROW LEVEL SECURITY;

        FOR v_pol IN
            SELECT policyname
            FROM pg_policies
            WHERE schemaname = 'public' AND tablename = 'notification_log'
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.notification_log', v_pol.policyname);
        END LOOP;

        CREATE POLICY "Users can view own notifications"
            ON public.notification_log FOR SELECT TO authenticated
            USING (auth.uid() = user_id);

        CREATE POLICY "Users can update own notifications"
            ON public.notification_log FOR UPDATE TO authenticated
            USING (auth.uid() = user_id)
            WITH CHECK (auth.uid() = user_id);

        CREATE POLICY "Users can delete own notifications"
            ON public.notification_log FOR DELETE TO authenticated
            USING (auth.uid() = user_id);

        REVOKE ALL ON TABLE public.notification_log FROM anon, PUBLIC;
        GRANT SELECT, UPDATE, DELETE ON TABLE public.notification_log TO authenticated;
        GRANT ALL ON TABLE public.notification_log TO postgres, service_role;
    END IF;
END $$;

-- 7. Tabelas financeiras core (transactions, dividends, investments, corporate_events, categories)
--    Habilita RLS, substitui policies legadas por policies TO authenticated (com WITH CHECK)
--    e revoga integralmente os privilégios padrão de anon/PUBLIC no schema public.
ALTER TABLE IF EXISTS public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.dividends ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.investments ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.corporate_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE IF EXISTS public.categories ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
    v_core_tables text[] := ARRAY[
        'transactions',
        'dividends',
        'investments',
        'corporate_events',
        'categories'
    ];
    v_tbl text;
    v_pol record;
BEGIN
    FOREACH v_tbl IN ARRAY v_core_tables LOOP
        IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_tbl);

            FOR v_pol IN
                SELECT policyname
                FROM pg_policies
                WHERE schemaname = 'public' AND tablename = v_tbl
            LOOP
                EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_pol.policyname, v_tbl);
            END LOOP;

            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (auth.uid() = user_id)',
                'Users can view own ' || v_tbl,
                v_tbl
            );
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id)',
                'Users can insert own ' || v_tbl,
                v_tbl
            );
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)',
                'Users can update own ' || v_tbl,
                v_tbl
            );
            EXECUTE format(
                'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (auth.uid() = user_id)',
                'Users can delete own ' || v_tbl,
                v_tbl
            );

            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, PUBLIC', v_tbl);
            EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO authenticated', v_tbl);
            EXECUTE format('GRANT ALL ON TABLE public.%I TO postgres, service_role', v_tbl);
        END IF;
    END LOOP;
END $$;

-- 8. Tabelas de Metas V2/V3: garante RLS ativo e zero grants para anon/PUBLIC
--    (preserva integralmente os grants restritos de authenticated definidos pela V3).
DO $$
DECLARE
    v_goal_tables text[] := ARRAY[
        'goals',
        'goal_deposits',
        'goal_withdrawals',
        'goal_withdrawal_allocations',
        'goal_history_archive',
        'goal_yields'
    ];
    v_tbl text;
BEGIN
    FOREACH v_tbl IN ARRAY v_goal_tables LOOP
        IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_tbl);
            EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, PUBLIC', v_tbl);
        END IF;
    END LOOP;
END $$;

