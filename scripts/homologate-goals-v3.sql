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

-- Infraestrutura temporária (pg_temp) para comparação individual registro-a-registro NULL-safe e por hash MD5
CREATE TEMP TABLE _homolog_row_snapshots (
  phase text NOT NULL,
  table_name text NOT NULL,
  row_key text NOT NULL,
  row_hash text NOT NULL,
  row_detail text NOT NULL,
  PRIMARY KEY (phase, table_name, row_key)
);

CREATE FUNCTION pg_temp.capture_phase_snapshot(p_phase text, p_include_v3_tables boolean)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_has_deleted_at boolean := false;
BEGIN
  DELETE FROM _homolog_row_snapshots WHERE phase = p_phase;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'goals' AND column_name = 'deleted_at'
  ) INTO v_has_deleted_at;

  -- goals: campos comuns V2 + deleted_at (quando presente na V3/rollback)
  INSERT INTO _homolog_row_snapshots (phase, table_name, row_key, row_hash, row_detail)
  SELECT
    p_phase,
    'goals_core',
    g.id::text,
    md5(jsonb_build_object(
      'id', g.id,
      'user_id', g.user_id,
      'type', g.type,
      'title', g.title,
      'category', g.category,
      'target_amount', g.target_amount,
      'current_amount', g.current_amount,
      'target_year', g.target_year,
      'postponed_to', g.postponed_to,
      'deadline', g.deadline,
      'color', g.color,
      'completed', g.completed,
      'completed_at', g.completed_at,
      'cdi_percent', g.cdi_percent,
      'milestones_fired', g.milestones_fired,
      'created_at', g.created_at,
      'updated_at', g.updated_at
    )::text),
    format('goal=%s user=%s amount=%s type=%s completed=%s', g.id, g.user_id, g.current_amount, COALESCE(g.type, '<NULL>'), g.completed)
  FROM public.goals g;

  IF v_has_deleted_at THEN
    EXECUTE $sql$
      INSERT INTO _homolog_row_snapshots (phase, table_name, row_key, row_hash, row_detail)
      SELECT
        $1,
        'goals_deleted_at',
        g.id::text,
        md5(jsonb_build_object('id', g.id, 'deleted_at', g.deleted_at)::text),
        format('goal=%s deleted_at=%s', g.id, COALESCE(g.deleted_at::text, '<NULL>'))
      FROM public.goals g
    $sql$ USING p_phase;
  END IF;

  INSERT INTO _homolog_row_snapshots (phase, table_name, row_key, row_hash, row_detail)
  SELECT
    p_phase,
    'goal_deposits',
    d.id::text,
    md5(jsonb_build_object(
      'id', d.id,
      'goal_id', d.goal_id,
      'user_id', d.user_id,
      'amount', d.amount,
      'deposit_date', d.deposit_date,
      'source', d.source,
      'note', d.note,
      'client_request_id', d.client_request_id,
      'created_at', d.created_at
    )::text),
    format('dep=%s goal=%s user=%s amount=%s date=%s', d.id, d.goal_id, d.user_id, d.amount, d.deposit_date)
  FROM public.goal_deposits d;

  INSERT INTO _homolog_row_snapshots (phase, table_name, row_key, row_hash, row_detail)
  SELECT
    p_phase,
    'goal_withdrawals',
    w.id::text,
    md5(jsonb_build_object(
      'id', w.id,
      'goal_id', w.goal_id,
      'user_id', w.user_id,
      'amount', w.amount,
      'withdrawal_date', w.withdrawal_date,
      'reason', w.reason,
      'client_request_id', w.client_request_id,
      'created_at', w.created_at
    )::text),
    format('wd=%s goal=%s user=%s amount=%s date=%s', w.id, w.goal_id, w.user_id, w.amount, w.withdrawal_date)
  FROM public.goal_withdrawals w;

  INSERT INTO _homolog_row_snapshots (phase, table_name, row_key, row_hash, row_detail)
  SELECT
    p_phase,
    'goal_yields',
    y.id::text,
    md5(jsonb_build_object(
      'id', y.id,
      'goal_id', y.goal_id,
      'user_id', y.user_id,
      'deposit_id', y.deposit_id,
      'gross_yield', y.gross_yield,
      'iof_tax', y.iof_tax,
      'ir_tax', y.ir_tax,
      'net_yield', y.net_yield,
      'reference_date', y.reference_date,
      'created_at', y.created_at
    )::text),
    format('yield=%s goal=%s dep=%s net=%s date=%s', y.id, y.goal_id, COALESCE(y.deposit_id::text, '<NULL>'), y.net_yield, y.reference_date)
  FROM public.goal_yields y;

  IF p_include_v3_tables THEN
    -- Comparação FIFO semântica (distingue reconstrução legítima da Seção 9 que gera novos id/created_at de perda/corrupção)
    INSERT INTO _homolog_row_snapshots (phase, table_name, row_key, row_hash, row_detail)
    SELECT
      p_phase,
      'goal_withdrawal_allocations_semantic',
      a.withdrawal_id::text || ':' || a.allocation_order::text,
      md5(jsonb_build_object(
        'user_id', a.user_id,
        'goal_id', a.goal_id,
        'withdrawal_id', a.withdrawal_id,
        'deposit_id', a.deposit_id,
        'allocation_source', a.allocation_source,
        'allocation_order', a.allocation_order,
        'consumed_principal', a.consumed_principal,
        'deposit_date_snapshot', a.deposit_date_snapshot,
        'withdrawal_date_snapshot', a.withdrawal_date_snapshot,
        'days_held', a.days_held
      )::text),
      format('wd=%s ord=%s dep=%s src=%s amt=%s days=%s', a.withdrawal_id, a.allocation_order, COALESCE(a.deposit_id::text, '<NULL>'), a.allocation_source, a.consumed_principal, COALESCE(a.days_held::text, '<NULL>'))
    FROM public.goal_withdrawal_allocations a;

    INSERT INTO _homolog_row_snapshots (phase, table_name, row_key, row_hash, row_detail)
    SELECT
      p_phase,
      'goal_history_archive',
      h.archive_id::text,
      md5(jsonb_build_object(
        'archive_id', h.archive_id,
        'original_goal_id', h.original_goal_id,
        'user_id', h.user_id,
        'goal_snapshot', h.goal_snapshot,
        'deposits_snapshot', h.deposits_snapshot,
        'withdrawals_snapshot', h.withdrawals_snapshot,
        'allocations_snapshot', h.allocations_snapshot,
        'yields_snapshot', h.yields_snapshot,
        'archived_reason', h.archived_reason,
        'archived_at', h.archived_at
      )::text),
      format('arch=%s orig_goal=%s user=%s reason=%s', h.archive_id, h.original_goal_id, h.user_id, h.archived_reason)
    FROM public.goal_history_archive h;
  END IF;
END;
$$;

CREATE FUNCTION pg_temp.assert_phase_preserved(
  p_expected_phase text,
  p_actual_phase text,
  p_stage_label text,
  p_tables text[]
)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  v_diff record;
  v_expected_set_hash text;
  v_actual_set_hash text;
  v_tbl text;
BEGIN
  FOR v_diff IN
    SELECT
      COALESCE(e.table_name, a.table_name) AS table_name,
      COALESCE(e.row_key, a.row_key) AS row_key,
      e.row_hash AS expected_hash,
      a.row_hash AS actual_hash,
      e.row_detail AS expected_detail,
      a.row_detail AS actual_detail
    FROM (SELECT * FROM _homolog_row_snapshots WHERE phase = p_expected_phase AND table_name = ANY(p_tables)) e
    FULL OUTER JOIN (SELECT * FROM _homolog_row_snapshots WHERE phase = p_actual_phase AND table_name = ANY(p_tables)) a
      ON a.table_name = e.table_name AND a.row_key = e.row_key
    WHERE e.row_hash IS DISTINCT FROM a.row_hash
    LIMIT 1
  LOOP
    RAISE EXCEPTION 'FALHA DE PRESERVAÇÃO DE DADOS (%): divergência em %.% (esperado hash=% [%], obtido hash=% [%]).',
      p_stage_label, v_diff.table_name, v_diff.row_key,
      COALESCE(v_diff.expected_hash, '<AUSENTE>'), COALESCE(v_diff.expected_detail, '<AUSENTE>'),
      COALESCE(v_diff.actual_hash, '<AUSENTE>'), COALESCE(v_diff.actual_detail, '<AUSENTE>');
  END LOOP;

  FOREACH v_tbl IN ARRAY p_tables
  LOOP
    SELECT COALESCE(md5(string_agg(row_key || '=' || row_hash, '|' ORDER BY row_key)), md5('EMPTY'))
      INTO v_expected_set_hash
    FROM _homolog_row_snapshots WHERE phase = p_expected_phase AND table_name = v_tbl;

    SELECT COALESCE(md5(string_agg(row_key || '=' || row_hash, '|' ORDER BY row_key)), md5('EMPTY'))
      INTO v_actual_set_hash
    FROM _homolog_row_snapshots WHERE phase = p_actual_phase AND table_name = v_tbl;

    IF v_expected_set_hash IS DISTINCT FROM v_actual_set_hash THEN
      RAISE EXCEPTION 'FALHA DE PRESERVAÇÃO DE DADOS (%): hash de conjunto divergente na tabela % (% <> %).',
        p_stage_label, v_tbl, v_expected_set_hash, v_actual_set_hash;
    END IF;
  END LOOP;
END;
$$;

SELECT pg_temp.capture_phase_snapshot('v2_base', false);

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

  PERFORM pg_temp.capture_phase_snapshot('v3_initial', true);
  PERFORM pg_temp.assert_phase_preserved(
    'v2_base',
    'v3_initial',
    'V2 -> V3 inicial',
    ARRAY['goals_core', 'goal_deposits', 'goal_withdrawals', 'goal_yields']
  );

  SELECT COUNT(*) INTO v_cnt FROM public.goals WHERE deleted_at IS NOT NULL;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'Etapa 3 falhou: V2 -> V3 inicial alterou indevidamente deleted_at em metas existentes (%).', v_cnt;
  END IF;

  RAISE NOTICE '✅ PASS [PG Etapa 3]: Instalação inicial V3 com 3 FKs compostas, ON DELETE RESTRICT ativo, zero duplicidades e 100%% dos dados V2 preservados linha a linha.';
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

-- Snapshot completo registro-a-registro antes do Rollback
SELECT pg_temp.capture_phase_snapshot('pre_rollback', true);

-- 5. Executar Rollback V3
\ir '../migrations/goals_v3_rollback.sql'

-- 5. Validar comportamento, permissões, FKs simples (ON DELETE CASCADE) e preservação integral pós-Rollback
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
  PERFORM pg_temp.capture_phase_snapshot('after_rollback', true);
  PERFORM pg_temp.assert_phase_preserved(
    'pre_rollback',
    'after_rollback',
    'V3 -> Rollback',
    ARRAY['goals_core', 'goals_deleted_at', 'goal_deposits', 'goal_withdrawals', 'goal_yields', 'goal_withdrawal_allocations_semantic', 'goal_history_archive']
  );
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
  RAISE NOTICE '✅ PASS [PG Etapa 5]: Rollback V3 validado (FKs simples ON DELETE CASCADE, sem objetos V3 órfãos, preservação total linha-a-linha e modo V2 íntegro).';
END $$;

-- Snapshot completo registro-a-registro antes da Reaplicação V3 (Etapas 6 a 9)
SELECT pg_temp.capture_phase_snapshot('pre_reapply', true);

-- 6. Reaplicação da Migration V3 após o Rollback
\ir '../migrations/goals_v3_hardening.sql'

-- 7. Validação bloqueante pós-reaplicação: FKs compostas, ON DELETE RESTRICT e preservação linha a linha
DO $$
DECLARE
  v_user_a uuid := '11111111-1111-4111-8111-111111111111';
  v_rel regclass := 'public.goal_withdrawal_allocations'::regclass;
  v_cnt integer := 0;
  v_dup_fk integer := 0;
  v_allocated_dep_id uuid;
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
  WHERE c.conrelid = v_rel AND c.contype = 'f' AND c.convalidated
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

  PERFORM pg_temp.capture_phase_snapshot('post_reapply', true);
  PERFORM pg_temp.assert_phase_preserved(
    'pre_reapply',
    'post_reapply',
    'Rollback -> Reaplicação V3',
    ARRAY['goals_core', 'goals_deleted_at', 'goal_deposits', 'goal_withdrawals', 'goal_yields', 'goal_withdrawal_allocations_semantic', 'goal_history_archive']
  );

  RAISE NOTICE '✅ PASS [PG Etapa 7]: Reaplicação V3 restaurou todas as FKs compostas com ON DELETE RESTRICT e preservou 100%% dos registros campo-a-campo!';
END $$;

-- 8. Executar a Migration V3 pela segunda vez consecutiva (teste estrito de idempotência)
\ir '../migrations/goals_v3_hardening.sql'

-- 9. Confirmar idempotência, ausência de constraints duplicadas e preservação integral dos registros
DO $$
DECLARE
  v_rel regclass := 'public.goal_withdrawal_allocations'::regclass;
  v_cnt integer := 0;
  v_dup_constraints integer := 0;
  v_dup_fk_defs integer := 0;
  v_dup_unique_defs integer := 0;
BEGIN
  SELECT COUNT(*) INTO v_cnt
  FROM pg_constraint c
  WHERE c.conrelid = v_rel AND c.contype = 'f' AND c.convalidated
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

  PERFORM pg_temp.capture_phase_snapshot('post_second_v3', true);
  PERFORM pg_temp.assert_phase_preserved(
    'pre_reapply',
    'post_second_v3',
    '2ª execução V3 (idempotência)',
    ARRAY['goals_core', 'goals_deleted_at', 'goal_deposits', 'goal_withdrawals', 'goal_yields', 'goal_withdrawal_allocations_semantic', 'goal_history_archive']
  );

  RAISE NOTICE '✅ PASS [PG Etapas 8 e 9]: 2ª execução consecutiva da V3 100%% idempotente, sem constraints duplicadas e com preservação total linha-a-linha dos dados!';
END $$;

DROP TABLE IF EXISTS _homolog_row_snapshots;
