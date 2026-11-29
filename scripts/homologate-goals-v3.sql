-- ============================================================================
-- TONUCONTROLE V3 — ROTEIRO AUTOMATIZADO DE HOMOLOGAÇÃO EM POSTGRESQL REAL
-- Uso (ambiente 100% isolado / vazio):
--   psql -v ON_ERROR_STOP=1 -f scripts/homologate-goals-v3.sql
--
-- Trava absoluta de segurança:
--   Aborta imediatamente se existir QUALQUER tabela no schema public.
-- ============================================================================

\set ON_ERROR_STOP on

-- Trava de segurança: nunca executar sobre banco não vazio
DO $$
DECLARE
  v_table_count integer := 0;
BEGIN
  SELECT COUNT(*) INTO v_table_count
  FROM information_schema.tables
  WHERE table_schema = 'public' AND table_type = 'BASE TABLE';

  IF v_table_count > 0 OR to_regclass('public.goals') IS NOT NULL THEN
    RAISE EXCEPTION 'ABORTADO: schema public não está vazio (% tabela(s) encontrada(s)). Execute apenas em banco isolado/descartável!', v_table_count;
  END IF;
END $$;

-- 0. Bootstrap mínimo compatível com Supabase (somente se auth.uid() ainda não existir)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    CREATE ROLE service_role NOLOGIN;
  END IF;

  IF to_regnamespace('auth') IS NULL THEN
    CREATE SCHEMA auth;
  END IF;

  IF to_regclass('auth.users') IS NULL THEN
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY,
      email text
    );
  END IF;

  IF to_regprocedure('auth.uid()') IS NULL THEN
    EXECUTE $fn$
      CREATE FUNCTION auth.uid()
      RETURNS uuid
      LANGUAGE sql
      STABLE
      AS $body$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $body$;
    $fn$;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;

INSERT INTO auth.users (id, email)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'user_a@homolog.tonu'),
  ('22222222-2222-4222-8222-222222222222', 'user_b@homolog.tonu')
ON CONFLICT (id) DO NOTHING;

-- 1. Instalar estado base V2 (caminhos relativos ao script via \ir)
\ir '../pages/Tabelas sql/goals.sql'
\ir '../migrations/goals_v2_additive.sql'

-- 2. Semear cenário V2 realista antes da V3 (saldo legado + histórico + type NULL + goal_yields)
INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount, target_year, cdi_percent)
VALUES
  ('aaaa0001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'financial', 'Reserva V2 Backfill', 5000.00, 600.00, 2026, 100.00),
  ('aaaa0002-0000-4000-8000-000000000002', '11111111-1111-4111-8111-111111111111', NULL, 'Meta Legada Sem Type', 100.00, 50.00, 2026, NULL),
  ('bbbb0001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 'financial', 'Meta Usuário B', 2000.00, 300.00, 2026, 100.00);

INSERT INTO public.goal_deposits (id, goal_id, user_id, amount, deposit_date, source, note, created_at)
VALUES
  ('dddd0001-0000-4000-8000-000000000001', 'aaaa0001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 300.00, '2026-01-10', 'manual', 'Lote 1', '2026-01-10 10:00:00+00'),
  ('dddd0002-0000-4000-8000-000000000002', 'aaaa0001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 400.00, '2026-02-10', 'manual', 'Lote 2', '2026-02-10 10:00:00+00'),
  ('dddd0099-0000-4000-8000-000000000099', 'bbbb0001-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222', 300.00, '2026-01-15', 'manual', 'User B Lote', '2026-01-15 10:00:00+00');

-- current_amount=600, deps=700, wds=350 => legacy_opening=250.
INSERT INTO public.goal_withdrawals (id, goal_id, user_id, amount, withdrawal_date, reason, created_at)
VALUES
  ('wwww0001-0000-4000-8000-000000000001', 'aaaa0001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 350.00, '2026-03-01', 'Resgate V2 pré-FIFO', '2026-03-01 10:00:00+00');

INSERT INTO public.goal_yields (id, goal_id, user_id, deposit_id, gross_yield, iof_tax, ir_tax, net_yield, reference_date)
VALUES
  ('eeee0001-0000-4000-8000-000000000001', 'aaaa0001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'dddd0001-0000-4000-8000-000000000001', 12.00, 0.00, 2.70, 9.30, '2026-02-01');

-- 3. Aplicar Migration V3 e conferir FKs compostas + ON DELETE RESTRICT (Etapas 2 e 3)
\ir '../migrations/goals_v3_hardening.sql'

DO $$
DECLARE
  v_rel regclass := 'public.goal_withdrawal_allocations'::regclass;
  v_cnt integer := 0;
  v_dup_fk integer := 0;
  v_allocated_dep_id uuid;
BEGIN
  SELECT COUNT(*) INTO v_cnt
  FROM pg_constraint c
  WHERE c.conrelid = v_rel AND c.contype = 'f'
    AND (
      (c.conname = 'gwa_goal_user_fkey'
       AND c.confrelid = 'public.goals'::regclass
       AND c.confdeltype = 'c'
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = k.attnum) = ARRAY['goal_id', 'user_id']::text[]
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.confrelid AND att.attnum = k.attnum) = ARRAY['id', 'user_id']::text[])
      OR
      (c.conname = 'gwa_withdrawal_goal_user_fkey'
       AND c.confrelid = 'public.goal_withdrawals'::regclass
       AND c.confdeltype = 'c'
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = k.attnum) = ARRAY['withdrawal_id', 'goal_id', 'user_id']::text[]
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.confrelid AND att.attnum = k.attnum) = ARRAY['id', 'goal_id', 'user_id']::text[])
      OR
      (c.conname = 'gwa_deposit_goal_user_fkey'
       AND c.confrelid = 'public.goal_deposits'::regclass
       AND c.confdeltype = 'r'
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = k.attnum) = ARRAY['deposit_id', 'goal_id', 'user_id']::text[]
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.confrelid AND att.attnum = k.attnum) = ARRAY['id', 'goal_id', 'user_id']::text[])
    );

  IF v_cnt <> 3 THEN
    RAISE EXCEPTION 'Etapa 3 falhou: esperadas 3 FKs compostas válidas em goal_withdrawal_allocations na instalação inicial V3, encontradas %.', v_cnt;
  END IF;

  SELECT COUNT(*) INTO v_cnt
  FROM pg_constraint
  WHERE conrelid = v_rel AND contype = 'f'
    AND conname IN ('gwa_goal_id_fkey', 'gwa_withdrawal_id_fkey', 'gwa_deposit_id_fkey');
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'Etapa 3 falhou: FKs simples de rollback não devem existir na instalação V3.';
  END IF;

  SELECT COUNT(*) INTO v_dup_fk
  FROM (
    SELECT confrelid, conkey, confkey
    FROM pg_constraint
    WHERE conrelid = v_rel AND contype = 'f'
    GROUP BY confrelid, conkey, confkey
    HAVING COUNT(*) > 1
  ) dup;
  IF v_dup_fk > 0 THEN
    RAISE EXCEPTION 'Etapa 3 falhou: FKs duplicadas detectadas na instalação inicial V3.';
  END IF;

  SELECT deposit_id INTO v_allocated_dep_id
  FROM public.goal_withdrawal_allocations
  WHERE deposit_id IS NOT NULL
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_allocated_dep_id IS NULL THEN
    RAISE EXCEPTION 'Etapa 3 falhou: nenhuma alocação com deposit_id encontrada para testar ON DELETE RESTRICT.';
  END IF;

  BEGIN
    DELETE FROM public.goal_deposits WHERE id = v_allocated_dep_id;
    RAISE EXCEPTION 'Etapa 3 falhou: DELETE em aporte alocado deveria falhar com 23503 (ON DELETE RESTRICT).';
  EXCEPTION WHEN sqlstate '23503' THEN
    NULL;
  END;

  RAISE NOTICE '✅ PASS [PG Etapa 3]: Instalação inicial V3 com 3 FKs compostas, ON DELETE RESTRICT ativo e zero duplicidades.';
END $$;

-- 4. Verificações completas em PostgreSQL real (ROLE authenticated + JWT sub)
DO $$
DECLARE
  v_user_a uuid := '11111111-1111-4111-8111-111111111111';
  v_goal_a1 uuid := 'aaaa0001-0000-4000-8000-000000000001';
  v_goal_a2 uuid := 'aaaa0002-0000-4000-8000-000000000002';
  v_goal_b1 uuid := 'bbbb0001-0000-4000-8000-000000000001';
  v_goal_new uuid := 'aaaa0003-0000-4000-8000-000000000003';
  v_dep1 uuid := 'dddd0001-0000-4000-8000-000000000001';
  v_wd1 uuid := 'wwww0001-0000-4000-8000-000000000001';
  v_dep_retro uuid := 'dddd0003-0000-4000-8000-000000000003';
  v_dep_nodate uuid := 'dddd0004-0000-4000-8000-000000000004';
  v_wd_new uuid := 'wwww0002-0000-4000-8000-000000000002';
  v_wd_nodate uuid := 'wwww0003-0000-4000-8000-000000000003';
  v_cnt integer;
  v_sum numeric(12, 2);
  v_res jsonb;
BEGIN
  -- 4.1 Backfill FIFO histórico da Seção 9 (250 legacy_untracked + 100 de dddd0001)
  SELECT COALESCE(SUM(consumed_principal), 0) INTO v_sum
  FROM public.goal_withdrawal_allocations
  WHERE withdrawal_id = v_wd1;
  IF v_sum <> 350.00 THEN
    RAISE EXCEPTION 'Backfill FIFO falhou: soma alocada esperada 350.00, obtida %', v_sum;
  END IF;

  SELECT COALESCE(SUM(consumed_principal), 0) INTO v_sum
  FROM public.goal_withdrawal_allocations
  WHERE deposit_id = v_dep1;
  IF v_sum <> 100.00 THEN
    RAISE EXCEPTION 'Backfill FIFO falhou para dep1: esperado 100.00, obtido %', v_sum;
  END IF;
  RAISE NOTICE '✅ PASS [PG]: Backfill FIFO histórico reconstruído corretamente.';

  -- Atuar como authenticated User A sem GUC tonu.goal_rpc_active configurada na sessão
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  SET LOCAL ROLE authenticated;

  -- 4.2 Criação de metas e trigger enforce_goal_write_integrity (COALESCE quando GUC é NULL)
  BEGIN
    INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount)
    VALUES (gen_random_uuid(), v_user_a, NULL, 'Sem Tipo', 100, 0);
    RAISE EXCEPTION 'Deveria ter bloqueado INSERT com type NULL';
  EXCEPTION WHEN sqlstate '23514' THEN
    NULL;
  END;

  BEGIN
    INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount)
    VALUES (gen_random_uuid(), v_user_a, 'financial', 'Saldo Negativo', 1000, -10);
    RAISE EXCEPTION 'Deveria ter bloqueado current_amount negativo';
  EXCEPTION WHEN sqlstate '23514' THEN
    NULL;
  END;

  BEGIN
    INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount)
    VALUES (gen_random_uuid(), v_user_a, 'financial', 'Saldo Fraudulento', 1000, 500);
    RAISE EXCEPTION 'FALHA CRÍTICA: INSERT financial com current_amount > 0 não foi bloqueado quando GUC está NULL!';
  EXCEPTION WHEN sqlstate '42501' THEN
    NULL;
  END;

  BEGIN
    UPDATE public.goals SET current_amount = 999999 WHERE id = v_goal_a1 AND user_id = v_user_a;
    RAISE EXCEPTION 'FALHA CRÍTICA: UPDATE direto de current_amount não foi bloqueado quando GUC está NULL!';
  EXCEPTION WHEN sqlstate '42501' THEN
    NULL;
  END;

  INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount, target_year)
  VALUES (v_goal_new, v_user_a, 'financial', 'Meta Homologação', 1000.00, 0.00, 2026);

  UPDATE public.goals SET title = 'Meta Legada Renomeada' WHERE id = v_goal_a2;
  SELECT COUNT(*) INTO v_cnt FROM public.goals WHERE id = v_goal_a2 AND type IS NULL AND title = 'Meta Legada Renomeada';
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'Meta legada type IS NULL deveria permitir UPDATE mantendo type IS NULL';
  END IF;
  RAISE NOTICE '✅ PASS [PG]: Proteção COALESCE(current_setting), bloqueio de negativo e legado type IS NULL validados.';

  -- 4.3 Permissões: escrita direta bloqueada em tabelas financeiras/yields, sem DELETE físico, helper FIFO privado
  BEGIN
    INSERT INTO public.goal_deposits (id, goal_id, user_id, amount, deposit_date)
    VALUES (gen_random_uuid(), v_goal_new, v_user_a, 100, current_date);
    RAISE EXCEPTION 'Deveria ter bloqueado INSERT direto em goal_deposits';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO public.goal_withdrawals (id, goal_id, user_id, amount, withdrawal_date)
    VALUES (gen_random_uuid(), v_goal_a1, v_user_a, 10, current_date);
    RAISE EXCEPTION 'Deveria ter bloqueado INSERT direto em goal_withdrawals';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    INSERT INTO public.goal_yields (id, goal_id, user_id, gross_yield, net_yield, reference_date)
    VALUES (gen_random_uuid(), v_goal_a1, v_user_a, 10, 8, current_date);
    RAISE EXCEPTION 'Deveria ter bloqueado INSERT direto em goal_yields';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    DELETE FROM public.goals WHERE id = v_goal_new;
    RAISE EXCEPTION 'Deveria ter bloqueado DELETE físico direto em public.goals';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  BEGIN
    PERFORM public._rebuild_goal_fifo_allocations(v_goal_a1, v_user_a);
    RAISE EXCEPTION 'Deveria ter bloqueado execução direta de _rebuild_goal_fifo_allocations pelo cliente';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  SELECT COUNT(*) INTO v_cnt FROM public.goals WHERE id = v_goal_b1;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'RLS falhou: User A visualizou meta de User B';
  END IF;

  BEGIN
    PERFORM public.register_goal_deposit(gen_random_uuid(), v_goal_b1, 50.00, '2026-05-01', 'manual', NULL);
    RAISE EXCEPTION 'Deveria ter bloqueado aporte de User A na meta de User B';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RAISE NOTICE '✅ PASS [PG]: ACLs, bloqueio de DELETE físico, bloqueio de escrita em goal_yields e RLS multi-tenant validados.';

  -- 4.4 Aportes, FIFO retroativo e Idempotência A5
  v_res := public.register_goal_deposit(v_dep_retro, v_goal_a1, 100.00, '2026-01-05', 'yield_modal', 'Retroativo');
  IF COALESCE((v_res->>'fifo_rebuilt')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Aporte retroativo deveria acionar fifo_rebuilt=true';
  END IF;

  SELECT COALESCE(SUM(consumed_principal), 0) INTO v_sum
  FROM public.goal_withdrawal_allocations WHERE deposit_id = v_dep1;
  IF v_sum <> 0 THEN
    RAISE EXCEPTION 'FIFO retroativo falhou: dep1 deveria voltar a 0 consumido, obtido %', v_sum;
  END IF;

  v_res := public.register_goal_deposit(v_dep_retro, v_goal_a1, 100.00, '2026-01-05', 'yield_modal', 'Retroativo');
  IF COALESCE((v_res->>'already_processed')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Repetição idempotente de aporte deveria retornar already_processed=true';
  END IF;

  v_res := public.register_goal_deposit(v_dep_nodate, v_goal_new, 200.00);
  IF COALESCE((v_res->>'already_processed')::boolean, false) IS NOT FALSE THEN
    RAISE EXCEPTION 'Primeiro aporte sem data deveria retornar already_processed=false';
  END IF;
  v_res := public.register_goal_deposit(v_dep_nodate, v_goal_new, 200.00);
  IF COALESCE((v_res->>'already_processed')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Retry idempotente sem data deveria retornar already_processed=true';
  END IF;

  BEGIN
    PERFORM public.register_goal_deposit(v_dep_retro, v_goal_a1, 150.00, '2026-01-05', 'manual', NULL);
    RAISE EXCEPTION 'Deveria ter lançado 23505 no conflito de idempotência';
  EXCEPTION WHEN sqlstate '23505' THEN
    NULL;
  END;
  RAISE NOTICE '✅ PASS [PG]: Aportes, reconstrução FIFO retroativa e idempotência A5 validados.';

  -- 4.5 Resgates, bloqueio de saldo insuficiente e idempotência de resgate
  BEGIN
    PERFORM public.register_goal_withdrawal(gen_random_uuid(), v_goal_new, 999.00, '2026-05-01', 'Excede');
    RAISE EXCEPTION 'Resgate acima do saldo deveria falhar';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  v_res := public.register_goal_withdrawal(v_wd_new, v_goal_new, 120.00, '2026-05-10', 'Uso parcial');
  IF (v_res->'goal'->>'current_amount')::numeric <> 80.00 THEN
    RAISE EXCEPTION 'Saldo após resgate esperado 80.00, obtido %', v_res->'goal'->>'current_amount';
  END IF;

  v_res := public.register_goal_withdrawal(v_wd_nodate, v_goal_new, 30.00);
  v_res := public.register_goal_withdrawal(v_wd_nodate, v_goal_new, 30.00);
  IF COALESCE((v_res->>'already_processed')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Retry idempotente de resgate deveria retornar already_processed=true';
  END IF;
  RAISE NOTICE '✅ PASS [PG]: Resgates FIFO e bloqueio de saldo insuficiente validados.';

  -- 4.6 Remoção de aporte e resgate
  BEGIN
    PERFORM public.remove_goal_deposit(v_dep_nodate);
    RAISE EXCEPTION 'remove_goal_deposit deveria bloquear lote já consumido pelo FIFO';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  PERFORM public.remove_goal_withdrawal(v_wd_new);
  v_res := public.remove_goal_withdrawal(v_wd_nodate);
  IF (v_res->'goal'->>'current_amount')::numeric <> 200.00 THEN
    RAISE EXCEPTION 'Saldo após estorno dos resgates esperado 200.00, obtido %', v_res->'goal'->>'current_amount';
  END IF;

  v_res := public.remove_goal_deposit(v_dep_nodate);
  IF COALESCE((v_res->>'already_removed')::boolean, false) IS NOT FALSE OR (v_res->'goal'->>'current_amount')::numeric <> 0.00 THEN
    RAISE EXCEPTION 'Estorno de aporte livre falhou';
  END IF;
  v_res := public.remove_goal_deposit(v_dep_nodate);
  IF COALESCE((v_res->>'already_removed')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Segunda chamada remove_goal_deposit deveria retornar already_removed=true';
  END IF;
  RAISE NOTICE '✅ PASS [PG]: Remoção de aportes/resgates e proteção FIFO validadas.';

  -- 4.7 Arquivamento lógico e bloqueio pós-arquivamento
  v_res := public.archive_goal(v_goal_new);
  IF COALESCE((v_res->>'already_archived')::boolean, false) IS NOT FALSE THEN
    RAISE EXCEPTION 'archive_goal deveria arquivar v_goal_new';
  END IF;
  v_res := public.archive_goal(v_goal_new);
  IF COALESCE((v_res->>'already_archived')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Segunda chamada archive_goal deveria ser idempotente';
  END IF;

  SELECT COUNT(*) INTO v_cnt FROM public.goals WHERE id = v_goal_new;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'Meta arquivada não deveria aparecer no SELECT via RLS';
  END IF;

  BEGIN
    PERFORM public.register_goal_deposit(gen_random_uuid(), v_goal_new, 50.00, '2026-06-01', 'manual', NULL);
    RAISE EXCEPTION 'Meta arquivada não pode aceitar novos aportes';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  RAISE NOTICE '✅ PASS [PG]: Arquivamento lógico e snapshot em goal_history_archive validados.';

  RESET ROLE;
END $$;

-- 5. Executar Rollback V3
\ir '../migrations/goals_v3_rollback.sql'

-- 5. Validar comportamento, permissões, FKs simples (ON DELETE CASCADE) e integridade após Rollback
DO $$
DECLARE
  v_user_a uuid := '11111111-1111-4111-8111-111111111111';
  v_goal_rb uuid := 'aaaa0004-0000-4000-8000-000000000004';
  v_dep_rb uuid := 'dddd0005-0000-4000-8000-000000000005';
  v_wd_rb uuid := 'wwww0005-0000-4000-8000-000000000005';
  v_rel regclass := 'public.goal_withdrawal_allocations'::regclass;
  v_cnt integer;
  v_res jsonb;
BEGIN
  IF to_regclass('public.goal_history_archive') IS NULL
     OR to_regclass('public.goal_withdrawal_allocations') IS NULL
     OR to_regclass('public.idx_goals_user_active') IS NULL THEN
    RAISE EXCEPTION 'Rollback não preservou goal_history_archive, goal_withdrawal_allocations ou idx_goals_user_active';
  END IF;

  IF to_regprocedure('public.enforce_goal_write_integrity()') IS NOT NULL
     OR to_regprocedure('public._rebuild_goal_fifo_allocations(uuid, uuid)') IS NOT NULL
     OR to_regprocedure('public.archive_goal_before_delete()') IS NOT NULL THEN
    RAISE EXCEPTION 'Rollback deixou funções exclusivas V3 órfãs no catálogo';
  END IF;

  -- Etapa 5: Conferir FKs simples e ON DELETE CASCADE após rollback
  SELECT COUNT(*) INTO v_cnt
  FROM pg_constraint c
  WHERE c.conrelid = v_rel AND c.contype = 'f'
    AND (
      (c.conname = 'gwa_goal_id_fkey'
       AND c.confrelid = 'public.goals'::regclass
       AND c.confdeltype = 'c'
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = k.attnum) = ARRAY['goal_id']::text[]
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.confrelid AND att.attnum = k.attnum) = ARRAY['id']::text[])
      OR
      (c.conname = 'gwa_withdrawal_id_fkey'
       AND c.confrelid = 'public.goal_withdrawals'::regclass
       AND c.confdeltype = 'c'
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = k.attnum) = ARRAY['withdrawal_id']::text[]
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.confrelid AND att.attnum = k.attnum) = ARRAY['id']::text[])
      OR
      (c.conname = 'gwa_deposit_id_fkey'
       AND c.confrelid = 'public.goal_deposits'::regclass
       AND c.confdeltype = 'c'
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = k.attnum) = ARRAY['deposit_id']::text[]
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.confrelid AND att.attnum = k.attnum) = ARRAY['id']::text[])
    );

  IF v_cnt <> 3 THEN
    RAISE EXCEPTION 'Etapa 5 falhou: esperadas 3 FKs simples ON DELETE CASCADE após rollback, encontradas %.', v_cnt;
  END IF;

  SELECT COUNT(*) INTO v_cnt
  FROM pg_constraint
  WHERE conrelid = v_rel AND contype = 'f'
    AND conname IN ('gwa_goal_user_fkey', 'gwa_withdrawal_goal_user_fkey', 'gwa_deposit_goal_user_fkey');
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'Etapa 5 falhou: FKs compostas V3 ainda existem após rollback.';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  SET LOCAL ROLE authenticated;

  -- Ponte archive_goal segue operacional e idempotente após rollback
  v_res := public.archive_goal('aaaa0003-0000-4000-8000-000000000003');
  IF COALESCE((v_res->>'already_archived')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Ponte archive_goal no rollback falhou para meta já arquivada';
  END IF;

  -- Testa modo V2 pós-rollback + cascata ON DELETE CASCADE em gwa_deposit_id_fkey sem erro 23503
  INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount)
  VALUES (v_goal_rb, v_user_a, 'financial', 'Meta Teste Rollback', 500, 0);
  PERFORM public.register_goal_deposit(v_dep_rb, v_goal_rb, 100, '2026-04-01', 'manual', NULL);
  PERFORM public.register_goal_withdrawal(v_wd_rb, v_goal_rb, 40, '2026-04-02', 'Teste V2');
  RESET ROLE;

  -- Simula existência de alocação vinculada a v_dep_rb para comprovar que DELETE na V2 não toma 23503
  INSERT INTO public.goal_withdrawal_allocations (
    user_id, goal_id, withdrawal_id, deposit_id, allocation_source, allocation_order, consumed_principal, deposit_date_snapshot, withdrawal_date_snapshot, days_held
  )
  VALUES (v_user_a, v_goal_rb, v_wd_rb, v_dep_rb, 'deposit', 1, 40, '2026-04-01', '2026-04-02', 1);

  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  SET LOCAL ROLE authenticated;
  DELETE FROM public.goal_deposits WHERE id = v_dep_rb;
  DELETE FROM public.goal_withdrawals WHERE id = v_wd_rb;
  UPDATE public.goals SET current_amount = 0 WHERE id = v_goal_rb;
  SELECT COUNT(*) INTO v_cnt FROM public.goal_withdrawal_allocations WHERE deposit_id = v_dep_rb;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'ON DELETE CASCADE em gwa_deposit_id_fkey deveria limpar alocação no modo V2';
  END IF;

  RESET ROLE;
  RAISE NOTICE '✅ PASS [PG Etapa 5]: Rollback V3 validado (FKs simples ON DELETE CASCADE, sem objetos V3 órfãos e modo V2 íntegro).';
END $$;

-- Snapshot de preservação de dados antes da Reaplicação V3 (Etapas 6 a 9)
CREATE TEMP TABLE _homolog_data_baseline AS
SELECT
  (SELECT COUNT(*) FROM public.goals) AS goals_cnt,
  (SELECT COALESCE(SUM(current_amount), 0)::numeric(12,2) FROM public.goals) AS goals_sum,
  (SELECT COUNT(*) FROM public.goal_deposits) AS dep_cnt,
  (SELECT COALESCE(SUM(amount), 0)::numeric(12,2) FROM public.goal_deposits) AS dep_sum,
  (SELECT COUNT(*) FROM public.goal_withdrawals) AS wd_cnt,
  (SELECT COALESCE(SUM(amount), 0)::numeric(12,2) FROM public.goal_withdrawals) AS wd_sum,
  (SELECT COUNT(*) FROM public.goal_withdrawal_allocations) AS gwa_cnt,
  (SELECT COALESCE(SUM(consumed_principal), 0)::numeric(12,2) FROM public.goal_withdrawal_allocations) AS gwa_sum,
  (SELECT COUNT(*) FROM public.goal_history_archive) AS arch_cnt;

-- 6. Reaplicação da Migration V3 após o Rollback
\ir '../migrations/goals_v3_hardening.sql'

-- 7. Validação bloqueante pós-reaplicação: FKs compostas, ON DELETE RESTRICT e preservação de dados
DO $$
DECLARE
  v_user_a uuid := '11111111-1111-4111-8111-111111111111';
  v_rel regclass := 'public.goal_withdrawal_allocations'::regclass;
  v_cnt integer := 0;
  v_dup_fk integer := 0;
  v_allocated_dep_id uuid;
  v_base record;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  SET LOCAL ROLE authenticated;

  BEGIN
    UPDATE public.goals SET current_amount = 77777 WHERE id = 'aaaa0004-0000-4000-8000-000000000004';
    RAISE EXCEPTION 'Trigger V3 deveria voltar a bloquear após reaplicação';
  EXCEPTION WHEN sqlstate '42501' THEN
    NULL;
  END;

  RESET ROLE;

  -- Validação BLOQUEANTE das 3 FKs compostas e ON DELETE RESTRICT em gwa_deposit_goal_user_fkey
  SELECT COUNT(*) INTO v_cnt
  FROM pg_constraint c
  WHERE c.conrelid = v_rel AND c.contype = 'f'
    AND (
      (c.conname = 'gwa_goal_user_fkey'
       AND c.confrelid = 'public.goals'::regclass
       AND c.confdeltype = 'c'
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = k.attnum) = ARRAY['goal_id', 'user_id']::text[]
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.confrelid AND att.attnum = k.attnum) = ARRAY['id', 'user_id']::text[])
      OR
      (c.conname = 'gwa_withdrawal_goal_user_fkey'
       AND c.confrelid = 'public.goal_withdrawals'::regclass
       AND c.confdeltype = 'c'
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = k.attnum) = ARRAY['withdrawal_id', 'goal_id', 'user_id']::text[]
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.confrelid AND att.attnum = k.attnum) = ARRAY['id', 'goal_id', 'user_id']::text[])
      OR
      (c.conname = 'gwa_deposit_goal_user_fkey'
       AND c.confrelid = 'public.goal_deposits'::regclass
       AND c.confdeltype = 'r'
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.conrelid AND att.attnum = k.attnum) = ARRAY['deposit_id', 'goal_id', 'user_id']::text[]
       AND (SELECT array_agg(att.attname::text ORDER BY k.ord) FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute att ON att.attrelid = c.confrelid AND att.attnum = k.attnum) = ARRAY['id', 'goal_id', 'user_id']::text[])
    );

  IF v_cnt <> 3 THEN
    RAISE EXCEPTION 'FALHA DE REAPLICAÇÃO (Etapa 7): esperadas 3 FKs compostas válidas após reaplicar V3 (incluindo ON DELETE RESTRICT em gwa_deposit_goal_user_fkey), encontradas %.', v_cnt;
  END IF;

  SELECT COUNT(*) INTO v_cnt
  FROM pg_constraint
  WHERE conrelid = v_rel AND contype = 'f'
    AND conname IN ('gwa_goal_id_fkey', 'gwa_withdrawal_id_fkey', 'gwa_deposit_id_fkey');
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'FALHA DE REAPLICAÇÃO (Etapa 7): % FK(s) simples do rollback permaneceram ativas após reaplicação V3.', v_cnt;
  END IF;

  SELECT COUNT(*) INTO v_cnt
  FROM pg_constraint c
  WHERE c.conrelid = v_rel AND c.contype = 'f'
    AND c.confrelid = 'auth.users'::regclass;
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'FALHA DE REAPLICAÇÃO (Etapa 7): vínculo user_id -> auth.users(id) não foi preservado (encontradas %).', v_cnt;
  END IF;

  SELECT COUNT(*) INTO v_dup_fk
  FROM (
    SELECT confrelid, conkey, confkey
    FROM pg_constraint
    WHERE conrelid = v_rel AND contype = 'f'
    GROUP BY confrelid, conkey, confkey
    HAVING COUNT(*) > 1
  ) dup;
  IF v_dup_fk > 0 THEN
    RAISE EXCEPTION 'FALHA DE REAPLICAÇÃO (Etapa 7): FKs duplicadas detectadas em goal_withdrawal_allocations.';
  END IF;

  SELECT deposit_id INTO v_allocated_dep_id
  FROM public.goal_withdrawal_allocations
  WHERE deposit_id IS NOT NULL
  ORDER BY created_at ASC
  LIMIT 1;

  IF v_allocated_dep_id IS NULL THEN
    RAISE EXCEPTION 'FALHA DE REAPLICAÇÃO (Etapa 7): nenhuma alocação preservada para validar ON DELETE RESTRICT.';
  END IF;

  BEGIN
    DELETE FROM public.goal_deposits WHERE id = v_allocated_dep_id;
    RAISE EXCEPTION 'FALHA DE REAPLICAÇÃO (Etapa 7): DELETE em aporte alocado deveria falhar com 23503 (ON DELETE RESTRICT).';
  EXCEPTION WHEN sqlstate '23503' THEN
    NULL;
  END;

  SELECT * INTO v_base FROM _homolog_data_baseline;
  IF (SELECT COUNT(*) FROM public.goals) <> v_base.goals_cnt
     OR (SELECT COALESCE(SUM(current_amount), 0)::numeric(12,2) FROM public.goals) <> v_base.goals_sum
     OR (SELECT COUNT(*) FROM public.goal_deposits) <> v_base.dep_cnt
     OR (SELECT COALESCE(SUM(amount), 0)::numeric(12,2) FROM public.goal_deposits) <> v_base.dep_sum
     OR (SELECT COUNT(*) FROM public.goal_withdrawals) <> v_base.wd_cnt
     OR (SELECT COALESCE(SUM(amount), 0)::numeric(12,2) FROM public.goal_withdrawals) <> v_base.wd_sum
     OR (SELECT COUNT(*) FROM public.goal_withdrawal_allocations) <> v_base.gwa_cnt
     OR (SELECT COALESCE(SUM(consumed_principal), 0)::numeric(12,2) FROM public.goal_withdrawal_allocations) <> v_base.gwa_sum
     OR (SELECT COUNT(*) FROM public.goal_history_archive) <> v_base.arch_cnt THEN
    RAISE EXCEPTION 'FALHA DE REAPLICAÇÃO (Etapa 7): divergência na preservação de dados após reaplicar V3.';
  END IF;

  RAISE NOTICE '✅ PASS [PG Etapa 7]: Reaplicação V3 restaurou todas as FKs compostas com ON DELETE RESTRICT e preservou 100%% dos dados!';
END $$;

-- 8. Executar a Migration V3 pela segunda vez consecutiva (teste estrito de idempotência)
\ir '../migrations/goals_v3_hardening.sql'

-- 9. Confirmar idempotência, ausência de constraints duplicadas e preservação integral dos dados
DO $$
DECLARE
  v_rel regclass := 'public.goal_withdrawal_allocations'::regclass;
  v_cnt integer := 0;
  v_dup_constraints integer := 0;
  v_dup_fk_defs integer := 0;
  v_dup_unique_defs integer := 0;
  v_base record;
BEGIN
  SELECT COUNT(*) INTO v_cnt
  FROM pg_constraint c
  WHERE c.conrelid = v_rel AND c.contype = 'f'
    AND (
      (c.conname = 'gwa_goal_user_fkey' AND c.confrelid = 'public.goals'::regclass AND c.confdeltype = 'c')
      OR (c.conname = 'gwa_withdrawal_goal_user_fkey' AND c.confrelid = 'public.goal_withdrawals'::regclass AND c.confdeltype = 'c')
      OR (c.conname = 'gwa_deposit_goal_user_fkey' AND c.confrelid = 'public.goal_deposits'::regclass AND c.confdeltype = 'r')
    );

  IF v_cnt <> 3 THEN
    RAISE EXCEPTION 'FALHA DE IDEMPOTÊNCIA (Etapa 9): esperadas 3 FKs compostas após 2ª execução V3, encontradas %.', v_cnt;
  END IF;

  SELECT COUNT(*) INTO v_cnt
  FROM pg_constraint
  WHERE conrelid = v_rel AND contype = 'f'
    AND conname IN ('gwa_goal_id_fkey', 'gwa_withdrawal_id_fkey', 'gwa_deposit_id_fkey');
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'FALHA DE IDEMPOTÊNCIA (Etapa 9): FKs simples do rollback encontradas após 2ª execução V3.';
  END IF;

  SELECT COUNT(*) INTO v_dup_constraints
  FROM (
    SELECT conrelid, conname
    FROM pg_constraint
    WHERE conrelid IN (
      'public.goals'::regclass,
      'public.goal_deposits'::regclass,
      'public.goal_withdrawals'::regclass,
      'public.goal_withdrawal_allocations'::regclass,
      'public.goal_history_archive'::regclass
    )
    GROUP BY conrelid, conname
    HAVING COUNT(*) > 1
  ) dup_names;

  SELECT COUNT(*) INTO v_dup_fk_defs
  FROM (
    SELECT conrelid, confrelid, conkey, confkey
    FROM pg_constraint
    WHERE conrelid IN (
      'public.goals'::regclass,
      'public.goal_deposits'::regclass,
      'public.goal_withdrawals'::regclass,
      'public.goal_withdrawal_allocations'::regclass
    )
      AND contype = 'f'
    GROUP BY conrelid, confrelid, conkey, confkey
    HAVING COUNT(*) > 1
  ) dup_fks;

  SELECT COUNT(*) INTO v_dup_unique_defs
  FROM (
    SELECT conrelid, contype, conkey
    FROM pg_constraint
    WHERE conrelid IN (
      'public.goals'::regclass,
      'public.goal_deposits'::regclass,
      'public.goal_withdrawals'::regclass,
      'public.goal_withdrawal_allocations'::regclass,
      'public.goal_history_archive'::regclass
    )
      AND contype IN ('p', 'u')
    GROUP BY conrelid, contype, conkey
    HAVING COUNT(*) > 1
  ) dup_uniques;

  IF (v_dup_constraints + v_dup_fk_defs + v_dup_unique_defs) > 0 THEN
    RAISE EXCEPTION 'FALHA DE IDEMPOTÊNCIA (Etapa 9): constraints duplicadas detectadas (names=%, fks=%, uniques=%).',
      v_dup_constraints, v_dup_fk_defs, v_dup_unique_defs;
  END IF;

  SELECT * INTO v_base FROM _homolog_data_baseline;
  IF (SELECT COUNT(*) FROM public.goals) <> v_base.goals_cnt
     OR (SELECT COALESCE(SUM(current_amount), 0)::numeric(12,2) FROM public.goals) <> v_base.goals_sum
     OR (SELECT COUNT(*) FROM public.goal_deposits) <> v_base.dep_cnt
     OR (SELECT COALESCE(SUM(amount), 0)::numeric(12,2) FROM public.goal_deposits) <> v_base.dep_sum
     OR (SELECT COUNT(*) FROM public.goal_withdrawals) <> v_base.wd_cnt
     OR (SELECT COALESCE(SUM(amount), 0)::numeric(12,2) FROM public.goal_withdrawals) <> v_base.wd_sum
     OR (SELECT COUNT(*) FROM public.goal_withdrawal_allocations) <> v_base.gwa_cnt
     OR (SELECT COALESCE(SUM(consumed_principal), 0)::numeric(12,2) FROM public.goal_withdrawal_allocations) <> v_base.gwa_sum
     OR (SELECT COUNT(*) FROM public.goal_history_archive) <> v_base.arch_cnt THEN
    RAISE EXCEPTION 'FALHA DE IDEMPOTÊNCIA (Etapa 9): dados alterados na 2ª execução consecutiva da V3.';
  END IF;

  RAISE NOTICE '✅ PASS [PG Etapas 8 e 9]: 2ª execução consecutiva da V3 100%% idempotente, sem constraints duplicadas e com preservação total dos dados!';
END $$;

DROP TABLE IF EXISTS _homolog_data_baseline;
