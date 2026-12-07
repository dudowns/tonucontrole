-- ==========================================================================
-- TONUCONTROLE - SUÍTE DE TESTES E VERIFICAÇÃO DE RLS (ROW LEVEL SECURITY)
-- Cobertura integral: tabelas core, segurança/stats, Caixa Reserva (profiles),
-- metas V2/V3 e notificações push.
-- ==========================================================================

-- 1. VERIFICAÇÃO DE STATUS DE RLS NAS TABELAS (TODAS DEVEM TER rowsecurity = true)
SELECT
    schemaname,
    tablename,
    rowsecurity AS rls_enabled
FROM pg_tables
WHERE schemaname = 'public'
  AND tablename IN (
      'profiles',
      'user_stats',
      'portfolio_snapshots',
      'monthly_budgets',
      'goal_deposits',
      'goal_withdrawals',
      'goal_withdrawal_allocations',
      'goal_history_archive',
      'goal_yields',
      'notification_log',
      'push_subscriptions',
      'transactions',
      'dividends',
      'investments',
      'corporate_events',
      'goals',
      'categories'
  )
ORDER BY tablename;

-- 2. VERIFICAÇÃO DE POLÍTICAS EXISTENTES (SELECT, INSERT, UPDATE, DELETE)
SELECT
    schemaname,
    tablename,
    policyname,
    permissive,
    roles,
    cmd,
    qual AS using_expression,
    with_check AS with_check_expression
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN (
      'profiles',
      'user_stats',
      'portfolio_snapshots',
      'monthly_budgets',
      'goal_deposits',
      'goal_withdrawals',
      'goal_withdrawal_allocations',
      'goal_history_archive',
      'goal_yields',
      'notification_log',
      'push_subscriptions',
      'transactions',
      'dividends',
      'investments',
      'corporate_events',
      'goals',
      'categories'
  )
ORDER BY tablename, cmd, policyname;

-- 3. VERIFICAÇÃO ESPECÍFICA DO CAIXA RESERVA (profiles.reserve_data + UPDATE WITH CHECK)
SELECT
    c.table_schema,
    c.table_name,
    c.column_name,
    c.data_type,
    p.policyname AS update_policy_name,
    p.qual AS update_using_expression,
    p.with_check AS update_with_check_expression
FROM information_schema.columns c
LEFT JOIN pg_policies p
  ON p.schemaname = c.table_schema
 AND p.tablename = c.table_name
 AND p.cmd = 'UPDATE'
WHERE c.table_schema = 'public'
  AND c.table_name = 'profiles'
  AND c.column_name = 'reserve_data';

-- ==========================================================================
-- 4. VERIFICAÇÃO ESTRUTURAL E TESTE DE ISOLAMENTO PRÁTICO (MULTI-TENANT + ANON)
-- ==========================================================================
DO $$
DECLARE
    v_user_a_id uuid := '11111111-1111-4111-8111-111111111111'::uuid;
    v_user_b_id uuid := '22222222-2222-4222-8222-222222222222'::uuid;
    v_leak_count integer;
    v_affected integer;
    v_rls_enabled boolean;
    v_anon_grants integer;
    v_reserve_col_exists boolean;
    v_profiles_with_check text;
    v_profile_pol record;
    v_profile_update_count integer := 0;
    v_blocked boolean;
    v_tbl text;
    v_failures text[] := ARRAY[]::text[];
    v_all_tables text[] := ARRAY[
        'profiles',
        'user_stats',
        'portfolio_snapshots',
        'monthly_budgets',
        'goal_deposits',
        'goal_withdrawals',
        'goal_withdrawal_allocations',
        'goal_history_archive',
        'goal_yields',
        'notification_log',
        'push_subscriptions',
        'transactions',
        'dividends',
        'investments',
        'corporate_events',
        'goals',
        'categories'
    ];
    v_user_id_tables text[] := ARRAY[
        'user_stats',
        'portfolio_snapshots',
        'monthly_budgets',
        'goal_deposits',
        'goal_withdrawals',
        'goal_withdrawal_allocations',
        'goal_history_archive',
        'goal_yields',
        'notification_log',
        'push_subscriptions',
        'transactions',
        'dividends',
        'investments',
        'corporate_events',
        'goals',
        'categories'
    ];
BEGIN
    RAISE NOTICE 'Iniciando auditoria estrutural e teste de isolamento RLS...';

    -- 4A. Validar existência, RLS ativo e ausência de privilégios para anon/PUBLIC em todas as tabelas
    FOREACH v_tbl IN ARRAY v_all_tables LOOP
        SELECT rowsecurity INTO v_rls_enabled
        FROM pg_tables
        WHERE schemaname = 'public' AND tablename = v_tbl;

        IF v_rls_enabled IS NULL THEN
            v_failures := array_append(v_failures, format('public.%s: tabela não encontrada', v_tbl));
            CONTINUE;
        END IF;

        IF v_rls_enabled IS DISTINCT FROM true THEN
            v_failures := array_append(v_failures, format('public.%s: RLS desabilitado', v_tbl));
        END IF;

        SELECT COUNT(*) INTO v_anon_grants
        FROM information_schema.role_table_grants
        WHERE table_schema = 'public'
          AND table_name = v_tbl
          AND grantee IN ('anon', 'PUBLIC');

        IF v_anon_grants > 0 THEN
            v_failures := array_append(v_failures, format('public.%s: anon/PUBLIC possui %s grant(s)', v_tbl, v_anon_grants));
        END IF;
    END LOOP;

    IF array_length(v_failures, 1) IS NOT NULL THEN
        RAISE EXCEPTION 'FALHA DE RLS/PRIVILÉGIOS (execute migrations/security_rls_hardening.sql primeiro): %',
            array_to_string(v_failures, ' | ');
    END IF;
    RAISE NOTICE 'SUCESSO [4A]: RLS habilitado e zero grants para anon/PUBLIC nas % tabelas.', array_length(v_all_tables, 1);

    -- 4B. Validar coluna profiles.reserve_data e política UPDATE WITH CHECK em profiles
    SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'profiles'
          AND column_name = 'reserve_data'
    ) INTO v_reserve_col_exists;

    IF NOT v_reserve_col_exists THEN
        RAISE EXCEPTION 'FALHA ESTRUTURAL: coluna public.profiles.reserve_data não existe!';
    END IF;

    v_profile_update_count := 0;
    v_profiles_with_check := NULL;
    FOR v_profile_pol IN
        SELECT policyname, with_check
        FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'profiles'
          AND cmd IN ('UPDATE', 'ALL')
    LOOP
        v_profile_update_count := v_profile_update_count + 1;
        IF v_profile_pol.with_check IS NULL OR position('auth.uid()' in v_profile_pol.with_check) = 0 THEN
            RAISE EXCEPTION 'FALHA DE RLS: política % de public.profiles está sem WITH CHECK válido (with_check=%).',
                v_profile_pol.policyname, COALESCE(v_profile_pol.with_check, '<NULL>');
        END IF;
        v_profiles_with_check := v_profile_pol.with_check;
    END LOOP;

    IF v_profile_update_count = 0 THEN
        RAISE EXCEPTION 'FALHA DE RLS: nenhuma política UPDATE/ALL encontrada em public.profiles!';
    END IF;
    RAISE NOTICE 'SUCESSO [4B]: public.profiles.reserve_data existente e % política(s) UPDATE protegida(s) com WITH CHECK (%).',
        v_profile_update_count, v_profiles_with_check;

    -- 4C. SIMULA CONTEXTO DO USUÁRIO A (SET LOCAL ROLE authenticated evita BYPASSRLS do postgres)
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claim.sub', v_user_a_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user_a_id::text, 'role', 'authenticated')::text, true);

    -- Tentativa de leitura do perfil e reserve_data de qualquer outro usuário (inclui Usuário B)
    SELECT COUNT(*) INTO v_leak_count
    FROM public.profiles
    WHERE id <> v_user_a_id AND (reserve_data IS NULL OR reserve_data IS NOT NULL);

    IF v_leak_count > 0 THEN
        RAISE EXCEPTION 'FALHA DE RLS: Usuário A conseguiu ler % perfil(is)/reserve_data de outro usuário!', v_leak_count;
    END IF;

    -- Tentativa de UPDATE cruzado em profiles.reserve_data de outros usuários
    UPDATE public.profiles
    SET reserve_data = '{"balance":999999,"tampered":true}'::jsonb
    WHERE id <> v_user_a_id;
    GET DIAGNOSTICS v_affected = ROW_COUNT;

    IF v_affected > 0 THEN
        RAISE EXCEPTION 'FALHA DE RLS: Usuário A conseguiu atualizar profiles.reserve_data de outro usuário (% linha(s))!', v_affected;
    END IF;

    -- Tentativa de INSERT forjando id = Usuário B em profiles (deve falhar por WITH CHECK -> 42501)
    v_blocked := false;
    BEGIN
        INSERT INTO public.profiles (id, reserve_data)
        VALUES (v_user_b_id, '{"balance":1}'::jsonb);
    EXCEPTION
        WHEN insufficient_privilege THEN
            v_blocked := true;
        WHEN foreign_key_violation THEN
            RAISE EXCEPTION 'FALHA DE RLS: política INSERT de public.profiles não bloqueou WITH CHECK antes da FK!';
    END;
    IF NOT v_blocked THEN
        RAISE EXCEPTION 'FALHA DE RLS: Usuário A conseguiu inserir registro em public.profiles com id do Usuário B!';
    END IF;

    -- Leitura cruzada (Usuário A -> qualquer outro user_id) em todas as tabelas com user_id
    FOREACH v_tbl IN ARRAY v_user_id_tables LOOP
        EXECUTE format('SELECT COUNT(*) FROM public.%I WHERE user_id <> $1', v_tbl)
        INTO v_leak_count
        USING v_user_a_id;

        IF v_leak_count > 0 THEN
            RAISE EXCEPTION 'FALHA DE RLS: Usuário A conseguiu ler % registro(s) de outro usuário na tabela public.%!', v_leak_count, v_tbl;
        END IF;
    END LOOP;
    RAISE NOTICE 'SUCESSO [4C]: Usuário A isolado de outros usuários (leitura/escrita) em todas as tabelas.';

    -- 4D. SIMULA CONTEXTO DO USUÁRIO B (isolamento contra leitura de outros usuários)
    PERFORM set_config('request.jwt.claim.sub', v_user_b_id::text, true);
    PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user_b_id::text, 'role', 'authenticated')::text, true);

    SELECT COUNT(*) INTO v_leak_count
    FROM public.profiles
    WHERE id <> v_user_b_id;

    IF v_leak_count > 0 THEN
        RAISE EXCEPTION 'FALHA DE RLS: Usuário B conseguiu ler % perfil(is) de outro usuário!', v_leak_count;
    END IF;

    FOREACH v_tbl IN ARRAY v_user_id_tables LOOP
        EXECUTE format('SELECT COUNT(*) FROM public.%I WHERE user_id <> $1', v_tbl)
        INTO v_leak_count
        USING v_user_b_id;

        IF v_leak_count > 0 THEN
            RAISE EXCEPTION 'FALHA DE RLS: Usuário B conseguiu ler % registro(s) de outro usuário na tabela public.%!', v_leak_count, v_tbl;
        END IF;
    END LOOP;
    RAISE NOTICE 'SUCESSO [4D]: Usuário B isolado de outros usuários em todas as tabelas.';

    -- 4E. SIMULA CONTEXTO ANÔNIMO (NÃO LOGADO) EM TODAS AS TABELAS COM SET LOCAL ROLE anon
    SET LOCAL ROLE anon;
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claim.role', 'anon', true);
    PERFORM set_config('request.jwt.claims', '{"role":"anon"}'::text, true);

    FOREACH v_tbl IN ARRAY v_all_tables LOOP
        BEGIN
            EXECUTE format('SELECT COUNT(*) FROM public.%I', v_tbl)
            INTO v_leak_count;
        EXCEPTION
            WHEN insufficient_privilege THEN
                v_leak_count := 0;
        END;

        IF v_leak_count > 0 THEN
            RAISE EXCEPTION 'FALHA DE RLS: usuário anônimo conseguiu ler % registro(s) em public.%!', v_leak_count, v_tbl;
        END IF;
    END LOOP;

    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.jwt.claim.role', '', true);
    PERFORM set_config('request.jwt.claims', '', true);

    RAISE NOTICE 'SUCESSO [4E]: papel anon recebe permission denied ou 0 registros em todas as % tabelas.', array_length(v_all_tables, 1);
    RAISE NOTICE 'Todos os testes de isolamento e integridade de RLS concluídos com 100%% de aprovação.';
END $$;
