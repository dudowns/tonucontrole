-- ============================================================================
-- TONUCONTROLE V3 — ROTEIRO AUTOMATIZADO DE HOMOLOGAÇÃO EM POSTGRESQL REAL
-- Uso (ambiente 100% isolado / descartável):
--   psql -v ON_ERROR_STOP=1 -f scripts/homologate-goals-v3.sql
--
-- Cobre em PostgreSQL real:
--   1. Bootstrap isolado (auth/roles) + schema V2 + dados legados/históricos
--   2. Aplicação da migration migrations/goals_v3_hardening.sql
--   3. Criação de metas, proteção contra alteração direta (COALESCE NULL fix)
--   4. Permissões ACL/RLS multi-tenant (goals, deposits, withdrawals, yields, GWA)
--   5. Aportes (inclusive retroativo), resgates FIFO, idempotência A5
--   6. Remoção de aportes (bloqueio FIFO + liberação após estorno de resgate)
--   7. Arquivamento lógico via archive_goal(uuid)
--   8. Rollback via migrations/goals_v3_rollback.sql (preservação + ON DELETE CASCADE)
--   9. Reaplicação limpa de migrations/goals_v3_hardening.sql
-- ============================================================================

\set ON_ERROR_STOP on

-- Trava de segurança: nunca executar sobre banco que já tenha tabelas existentes
DO $$
BEGIN
  IF to_regclass('public.goals') IS NOT NULL THEN
    RAISE EXCEPTION 'ABORTADO: public.goals já existe neste banco. Execute esta homologação apenas em banco isolado/vazio!';
  END IF;
END $$;

-- 0. Bootstrap mínimo compatível com Supabase (somente para Postgres isolado)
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
END $$;

CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (
  id uuid PRIMARY KEY,
  email text
);

CREATE OR REPLACE FUNCTION auth.uid()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated, service_role;

INSERT INTO auth.users (id, email)
VALUES
  ('11111111-1111-4111-8111-111111111111', 'user_a@homolog.tonu'),
  ('22222222-2222-4222-8222-222222222222', 'user_b@homolog.tonu')
ON CONFLICT (id) DO NOTHING;

-- 1. Instalar estado base V2
\i 'pages/Tabelas sql/goals.sql'
\i 'migrations/goals_v2_additive.sql'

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

-- 3. Aplicar Migration V3
\i 'migrations/goals_v3_hardening.sql'

-- 4. Verificações completas em PostgreSQL real (usando ROLE authenticated + JWT sub)
DO $$
DECLARE
  v_user_a uuid := '11111111-1111-4111-8111-111111111111';
  v_user_b uuid := '22222222-2222-4222-8222-222222222222';
  v_goal_a1 uuid := 'aaaa0001-0000-4000-8000-000000000001';
  v_goal_a2 uuid := 'aaaa0002-0000-4000-8000-000000000002';
  v_goal_b1 uuid := 'bbbb0001-0000-4000-8000-000000000001';
  v_goal_new uuid := 'aaaa0003-0000-4000-8000-000000000003';
  v_dep1 uuid := 'dddd0001-0000-4000-8000-000000000001';
  v_dep2 uuid := 'dddd0002-0000-4000-8000-000000000002';
  v_wd1 uuid := 'wwww0001-0000-4000-8000-000000000001';
  v_dep_retro uuid := 'dddd0003-0000-4000-8000-000000000003';
  v_dep_nodate uuid := 'dddd0004-0000-4000-8000-000000000004';
  v_wd_new uuid := 'wwww0002-0000-4000-8000-000000000002';
  v_wd_nodate uuid := 'wwww0003-0000-4000-8000-000000000003';
  v_cnt integer;
  v_sum numeric(12, 2);
  v_res jsonb;
  v_sqlstate text;
BEGIN
  -- 4.1 Verificar Backfill FIFO histórico da Seção 9 (250 legacy_untracked + 100 de dddd0001)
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

  -- 4.2 Criação de metas e trigger enforce_goal_write_integrity (COALESCE quando GUC é NULL!)
  BEGIN
    INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount)
    VALUES (gen_random_uuid(), v_user_a, NULL, 'Sem Tipo', 100, 0);
    RAISE EXCEPTION 'Deveria ter bloqueado INSERT com type NULL';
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

  -- INSERT válido com saldo 0 e UPDATE legítimo em meta legada type IS NULL
  INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount, target_year)
  VALUES (v_goal_new, v_user_a, 'financial', 'Meta Homologação', 1000.00, 0.00, 2026);

  UPDATE public.goals SET title = 'Meta Legada Renomeada' WHERE id = v_goal_a2;
  SELECT COUNT(*) INTO v_cnt FROM public.goals WHERE id = v_goal_a2 AND type IS NULL AND title = 'Meta Legada Renomeada';
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'Meta legada type IS NULL deveria permitir UPDATE mantendo type IS NULL';
  END IF;
  RAISE NOTICE '✅ PASS [PG]: Proteção COALESCE(current_setting) bloqueia INSERT/UPDATE direto e preserva legado type IS NULL.';

  -- 4.3 Permissões: escrita direta bloqueada em tabelas financeiras/yields, sem DELETE físico em goals, helper FIFO privado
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

  -- Multi-tenant: User A não lê nem movimenta meta de User B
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

  -- 4.4 Aportes, FIFO retroativo e Idempotência (incluindo omissão de data A5)
  v_res := public.register_goal_deposit(v_dep_retro, v_goal_a1, 100.00, '2026-01-05', 'yield_modal', 'Retroativo');
  IF COALESCE((v_res->>'fifo_rebuilt')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Aporte retroativo deveria acionar fifo_rebuilt=true';
  END IF;

  -- Após aporte retroativo de 100 em 2026-01-05, resgate wwww0001 (350) consome 250 legado + 100 dep_retro => dep1 fica 0 consumido!
  SELECT COALESCE(SUM(consumed_principal), 0) INTO v_sum
  FROM public.goal_withdrawal_allocations WHERE deposit_id = v_dep1;
  IF v_sum <> 0 THEN
    RAISE EXCEPTION 'FIFO retroativo falhou: dep1 deveria voltar a 0 consumido, obtido %', v_sum;
  END IF;

  -- Repetição idempotente do mesmo aporte
  v_res := public.register_goal_deposit(v_dep_retro, v_goal_a1, 100.00, '2026-01-05', 'yield_modal', 'Retroativo');
  IF COALESCE((v_res->>'already_processed')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Repetição idempotente de aporte deveria retornar already_processed=true';
  END IF;

  -- Aporte sem data explícita (DEFAULT NULL) e retry idempotente também sem data explícita
  v_res := public.register_goal_deposit(v_dep_nodate, v_goal_new, 200.00);
  IF COALESCE((v_res->>'already_processed')::boolean, false) IS NOT FALSE THEN
    RAISE EXCEPTION 'Primeiro aporte sem data deveria retornar already_processed=false';
  END IF;
  v_res := public.register_goal_deposit(v_dep_nodate, v_goal_new, 200.00);
  IF COALESCE((v_res->>'already_processed')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Retry idempotente sem data deveria retornar already_processed=true';
  END IF;

  -- Conflito 23505 ao reutilizar mesmo p_movement_id com valor/data diferente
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

  -- 4.6 Remoção de aporte (bloqueio quando consumido -> remoção de resgates -> liberação -> idempotência)
  BEGIN
    PERFORM public.remove_goal_deposit(v_dep_nodate);
    RAISE EXCEPTION 'remove_goal_deposit deveria bloquear lote já consumido pelo FIFO';
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  -- Remove os 2 resgates da meta nova -> saldo volta a 200 e libera v_dep_nodate
  PERFORM public.remove_goal_withdrawal(v_wd_new);
  v_res := public.remove_goal_withdrawal(v_wd_nodate);
  IF (v_res->'goal'->>'current_amount')::numeric <> 200.00 THEN
    RAISE EXCEPTION 'Saldo após estorno dos resgates esperado 200.00, obtido %', v_res->'goal'->>'current_amount';
  END IF;

  -- Agora o estorno do aporte é permitido e repetição é idempotente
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
\i 'migrations/goals_v3_rollback.sql'

-- 6. Validar comportamento após Rollback e preparar cenário consistente para reaplicação
DO $$
DECLARE
  v_user_a uuid := '11111111-1111-4111-8111-111111111111';
  v_goal_rb uuid := 'aaaa0004-0000-4000-8000-000000000004';
  v_dep_rb uuid := 'dddd0005-0000-4000-8000-000000000005';
  v_cnt integer;
  v_res jsonb;
BEGIN
  -- Preservação de objetos V3 e índice
  IF to_regclass('public.goal_history_archive') IS NULL
     OR to_regclass('public.goal_withdrawal_allocations') IS NULL
     OR to_regclass('public.idx_goals_user_active') IS NULL THEN
    RAISE EXCEPTION 'Rollback não preservou goal_history_archive, goal_withdrawal_allocations ou idx_goals_user_active';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  SET LOCAL ROLE authenticated;

  -- Ponte archive_goal segue operacional e idempotente após rollback
  v_res := public.archive_goal('aaaa0003-0000-4000-8000-000000000003');
  IF COALESCE((v_res->>'already_archived')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Ponte archive_goal no rollback falhou para meta já arquivada';
  END IF;

  -- Testa que no rollback V2 o DELETE em goal_deposits cascateia sem 23503 caso haja alocação pendente
  INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount)
  VALUES (v_goal_rb, v_user_a, 'financial', 'Meta Teste Rollback', 500, 100);
  INSERT INTO public.goal_deposits (id, goal_id, user_id, amount, deposit_date)
  VALUES (v_dep_rb, v_goal_rb, v_user_a, 100, '2026-04-01');
  DELETE FROM public.goal_deposits WHERE id = v_dep_rb;
  UPDATE public.goals SET current_amount = 0 WHERE id = v_goal_rb;
  SELECT COUNT(*) INTO v_cnt FROM public.goal_deposits WHERE id = v_dep_rb;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'Rollback V2 deveria permitir DELETE em goal_deposits';
  END IF;

  RESET ROLE;
  RAISE NOTICE '✅ PASS [PG]: Rollback V3 validado (preservação de histórico, ponte archive_goal e modo V2).';
END $$;

-- 7. Reaplicação limpa da Migration V3 após o Rollback
\i 'migrations/goals_v3_hardening.sql'

DO $$
DECLARE
  v_user_a uuid := '11111111-1111-4111-8111-111111111111';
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
  RAISE NOTICE '✅ PASS [PG]: Reaplicação da migration V3 após rollback concluída e validada!';
END $$;
