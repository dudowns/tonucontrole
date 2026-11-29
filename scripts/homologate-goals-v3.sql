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
  v_missing_cols text;
  v_unmapped_cols text;
BEGIN
  DELETE FROM _homolog_row_snapshots WHERE phase = p_phase;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'goals' AND column_name = 'deleted_at'
  ) INTO v_has_deleted_at;

  IF p_include_v3_tables AND NOT v_has_deleted_at THEN
    RAISE EXCEPTION 'FALHA DE COBERTURA DO SNAPSHOT (%): coluna esperada public.goals.deleted_at ausente na fase V3.', p_phase;
  END IF;

  -- Verifica dinamicamente em information_schema.columns nos DOIS sentidos:
  --   1) colunas esperadas ausentes no catálogo real;
  --   2) colunas reais existentes no catálogo fora do mapa esperado.
  WITH expected_cols(table_name, column_name) AS (
    VALUES
      -- public.goals (17 colunas V2 + deleted_at pós-V3)
      ('goals', 'id'), ('goals', 'user_id'), ('goals', 'type'), ('goals', 'title'),
      ('goals', 'category'), ('goals', 'target_amount'), ('goals', 'current_amount'),
      ('goals', 'target_year'), ('goals', 'postponed_to'), ('goals', 'deadline'),
      ('goals', 'color'), ('goals', 'completed'), ('goals', 'completed_at'),
      ('goals', 'cdi_percent'), ('goals', 'milestones_fired'), ('goals', 'created_at'),
      ('goals', 'updated_at'),
      -- public.goal_deposits (9 colunas)
      ('goal_deposits', 'id'), ('goal_deposits', 'goal_id'), ('goal_deposits', 'user_id'),
      ('goal_deposits', 'amount'), ('goal_deposits', 'deposit_date'), ('goal_deposits', 'source'),
      ('goal_deposits', 'note'), ('goal_deposits', 'client_request_id'), ('goal_deposits', 'created_at'),
      -- public.goal_withdrawals (8 colunas)
      ('goal_withdrawals', 'id'), ('goal_withdrawals', 'goal_id'), ('goal_withdrawals', 'user_id'),
      ('goal_withdrawals', 'amount'), ('goal_withdrawals', 'withdrawal_date'), ('goal_withdrawals', 'reason'),
      ('goal_withdrawals', 'client_request_id'), ('goal_withdrawals', 'created_at'),
      -- public.goal_yields (10 colunas)
      ('goal_yields', 'id'), ('goal_yields', 'goal_id'), ('goal_yields', 'user_id'),
      ('goal_yields', 'deposit_id'), ('goal_yields', 'gross_yield'), ('goal_yields', 'iof_tax'),
      ('goal_yields', 'ir_tax'), ('goal_yields', 'net_yield'), ('goal_yields', 'reference_date'),
      ('goal_yields', 'created_at')
    UNION ALL
    SELECT v.table_name, v.column_name
    FROM (
      VALUES
        ('goals', 'deleted_at'),
        -- public.goal_withdrawal_allocations (12 colunas V3)
        ('goal_withdrawal_allocations', 'id'), ('goal_withdrawal_allocations', 'user_id'),
        ('goal_withdrawal_allocations', 'goal_id'), ('goal_withdrawal_allocations', 'withdrawal_id'),
        ('goal_withdrawal_allocations', 'deposit_id'), ('goal_withdrawal_allocations', 'allocation_source'),
        ('goal_withdrawal_allocations', 'allocation_order'), ('goal_withdrawal_allocations', 'consumed_principal'),
        ('goal_withdrawal_allocations', 'deposit_date_snapshot'), ('goal_withdrawal_allocations', 'withdrawal_date_snapshot'),
        ('goal_withdrawal_allocations', 'days_held'), ('goal_withdrawal_allocations', 'created_at'),
        -- public.goal_history_archive (10 colunas V3)
        ('goal_history_archive', 'archive_id'), ('goal_history_archive', 'original_goal_id'),
        ('goal_history_archive', 'user_id'), ('goal_history_archive', 'goal_snapshot'),
        ('goal_history_archive', 'deposits_snapshot'), ('goal_history_archive', 'withdrawals_snapshot'),
        ('goal_history_archive', 'allocations_snapshot'), ('goal_history_archive', 'yields_snapshot'),
        ('goal_history_archive', 'archived_reason'), ('goal_history_archive', 'archived_at')
    ) AS v(table_name, column_name)
    WHERE p_include_v3_tables
  ),
  actual_cols AS (
    SELECT c.table_name::text AS table_name, c.column_name::text AS column_name, c.ordinal_position
    FROM information_schema.columns c
    WHERE c.table_schema = 'public'
      AND c.table_name IN (
        'goals', 'goal_deposits', 'goal_withdrawals', 'goal_yields',
        'goal_withdrawal_allocations', 'goal_history_archive'
      )
      AND (p_include_v3_tables OR c.table_name NOT IN ('goal_withdrawal_allocations', 'goal_history_archive'))
      AND (p_include_v3_tables OR NOT (c.table_name = 'goals' AND c.column_name = 'deleted_at'))
  )
  SELECT
    string_agg(e.table_name || '.' || e.column_name, ', ' ORDER BY e.table_name, e.column_name)
      FILTER (WHERE a.column_name IS NULL),
    string_agg(a.table_name || '.' || a.column_name, ', ' ORDER BY a.table_name, a.ordinal_position)
      FILTER (WHERE e.column_name IS NULL)
  INTO v_missing_cols, v_unmapped_cols
  FROM expected_cols e
  FULL OUTER JOIN actual_cols a
    ON a.table_name = e.table_name AND a.column_name = e.column_name;

  IF v_missing_cols IS NOT NULL OR v_unmapped_cols IS NOT NULL THEN
    RAISE EXCEPTION 'FALHA DE COBERTURA DO SNAPSHOT (%): ausente(s)=[%], nao_mapeada(s)=[%].',
      p_phase, COALESCE(v_missing_cols, 'nenhuma'), COALESCE(v_unmapped_cols, 'nenhuma');
  END IF;

  -- Hash integral via to_jsonb() cobre 100% das colunas reais da linha na tabela
  INSERT INTO _homolog_row_snapshots (phase, table_name, row_key, row_hash, row_detail)
  SELECT
    p_phase,
    'goals_core',
    g.id::text,
    md5((to_jsonb(g) - 'deleted_at')::text),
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
    md5(to_jsonb(d)::text),
    format('dep=%s goal=%s user=%s amount=%s date=%s', d.id, d.goal_id, d.user_id, d.amount, d.deposit_date)
  FROM public.goal_deposits d;

  INSERT INTO _homolog_row_snapshots (phase, table_name, row_key, row_hash, row_detail)
  SELECT
    p_phase,
    'goal_withdrawals',
    w.id::text,
    md5(to_jsonb(w)::text),
    format('wd=%s goal=%s user=%s amount=%s date=%s', w.id, w.goal_id, w.user_id, w.amount, w.withdrawal_date)
  FROM public.goal_withdrawals w;

  INSERT INTO _homolog_row_snapshots (phase, table_name, row_key, row_hash, row_detail)
  SELECT
    p_phase,
    'goal_yields',
    y.id::text,
    md5(to_jsonb(y)::text),
    format('yield=%s goal=%s dep=%s net=%s date=%s', y.id, y.goal_id, COALESCE(y.deposit_id::text, '<NULL>'), y.net_yield, y.reference_date)
  FROM public.goal_yields y;

  IF p_include_v3_tables THEN
    -- EXECUTE evita qualquer dependência estática de tabelas V3 antes da migration V3
    -- 1) Snapshot integral (0 campos excluídos) para transições sem rebuild FIFO (ex.: V3 -> Rollback)
    EXECUTE $sql$
      INSERT INTO _homolog_row_snapshots (phase, table_name, row_key, row_hash, row_detail)
      SELECT
        $1,
        'goal_withdrawal_allocations_exact',
        a.id::text,
        md5(to_jsonb(a)::text),
        format('id=%s wd=%s ord=%s dep=%s src=%s amt=%s', a.id, a.withdrawal_id, a.allocation_order, COALESCE(a.deposit_id::text, '<NULL>'), a.allocation_source, a.consumed_principal)
      FROM public.goal_withdrawal_allocations a
    $sql$ USING p_phase;

    -- 2) Snapshot semântico FIFO (exclui somente id/created_at regenerados no rebuild da Seção 9)
    EXECUTE $sql$
      INSERT INTO _homolog_row_snapshots (phase, table_name, row_key, row_hash, row_detail)
      SELECT
        $1,
        'goal_withdrawal_allocations_semantic',
        a.withdrawal_id::text || ':' || a.allocation_order::text,
        md5((to_jsonb(a) - 'id' - 'created_at')::text),
        format('wd=%s ord=%s dep=%s src=%s amt=%s days=%s', a.withdrawal_id, a.allocation_order, COALESCE(a.deposit_id::text, '<NULL>'), a.allocation_source, a.consumed_principal, COALESCE(a.days_held::text, '<NULL>'))
      FROM public.goal_withdrawal_allocations a
    $sql$ USING p_phase;

    EXECUTE $sql$
      INSERT INTO _homolog_row_snapshots (phase, table_name, row_key, row_hash, row_detail)
      SELECT
        $1,
        'goal_history_archive',
        h.archive_id::text,
        md5(to_jsonb(h)::text),
        format('arch=%s orig_goal=%s user=%s reason=%s', h.archive_id, h.original_goal_id, h.user_id, h.archived_reason)
      FROM public.goal_history_archive h
    $sql$ USING p_phase;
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
  v_blocked boolean := false;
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

  v_blocked := false;
  BEGIN
    DELETE FROM public.goal_deposits WHERE id = v_allocated_dep_id;
  EXCEPTION WHEN sqlstate '23503' THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Etapa 3 falhou: DELETE em aporte alocado deveria falhar com 23503 (ON DELETE RESTRICT).';
  END IF;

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
  v_blocked boolean := false;
  v_err_msg text;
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
  v_blocked := false;
  BEGIN
    INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount)
    VALUES (gen_random_uuid(), v_user_a, NULL, 'Sem Tipo', 100, 0);
  EXCEPTION WHEN sqlstate '23514' THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado INSERT com type NULL';
  END IF;

  v_blocked := false;
  BEGIN
    INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount)
    VALUES (gen_random_uuid(), v_user_a, 'financial', 'Saldo Negativo', 1000, -10);
  EXCEPTION WHEN sqlstate '23514' THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado current_amount negativo';
  END IF;

  v_blocked := false;
  BEGIN
    INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount)
    VALUES (gen_random_uuid(), v_user_a, 'financial', 'Saldo Fraudulento', 1000, 500);
  EXCEPTION WHEN sqlstate '42501' THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'FALHA CRÍTICA: INSERT financial com current_amount > 0 não foi bloqueado quando GUC está NULL!';
  END IF;

  v_blocked := false;
  BEGIN
    UPDATE public.goals SET current_amount = 999999 WHERE id = v_goal_a1 AND user_id = v_user_a;
  EXCEPTION WHEN sqlstate '42501' THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'FALHA CRÍTICA: UPDATE direto de current_amount não foi bloqueado quando GUC está NULL!';
  END IF;

  INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount, target_year)
  VALUES (v_goal_new, v_user_a, 'financial', 'Meta Homologação', 1000.00, 0.00, 2026);

  UPDATE public.goals SET title = 'Meta Legada Renomeada' WHERE id = v_goal_a2;
  SELECT COUNT(*) INTO v_cnt FROM public.goals WHERE id = v_goal_a2 AND type IS NULL AND title = 'Meta Legada Renomeada';
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'Meta legada type IS NULL deveria permitir UPDATE mantendo type IS NULL';
  END IF;
  RAISE NOTICE '✅ PASS [PG]: Proteção COALESCE(current_setting), bloqueio de negativo e legado type IS NULL validados.';

  -- 4.3 Permissões: escrita direta bloqueada em tabelas financeiras/yields, sem DELETE físico, helper FIFO privado
  v_blocked := false;
  BEGIN
    INSERT INTO public.goal_deposits (id, goal_id, user_id, amount, deposit_date)
    VALUES (gen_random_uuid(), v_goal_new, v_user_a, 100, current_date);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado INSERT direto em goal_deposits';
  END IF;

  v_blocked := false;
  BEGIN
    INSERT INTO public.goal_withdrawals (id, goal_id, user_id, amount, withdrawal_date)
    VALUES (gen_random_uuid(), v_goal_a1, v_user_a, 10, current_date);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado INSERT direto em goal_withdrawals';
  END IF;

  v_blocked := false;
  BEGIN
    INSERT INTO public.goal_yields (id, goal_id, user_id, gross_yield, net_yield, reference_date)
    VALUES (gen_random_uuid(), v_goal_a1, v_user_a, 10, 8, current_date);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado INSERT direto em goal_yields';
  END IF;

  v_blocked := false;
  BEGIN
    DELETE FROM public.goals WHERE id = v_goal_new;
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado DELETE físico direto em public.goals';
  END IF;

  v_blocked := false;
  BEGIN
    PERFORM public._rebuild_goal_fifo_allocations(v_goal_a1, v_user_a);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado execução direta de _rebuild_goal_fifo_allocations pelo cliente';
  END IF;

  -- 4.3B Operações legítimas do Usuário B + cenário cross-tenant completo (leitura/escrita/exclusão)
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', true);
  SET LOCAL ROLE authenticated;

  INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount, target_year)
  VALUES ('bbbb0002-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222', 'financial', 'Meta Própria B', 1000.00, 0.00, 2026);
  UPDATE public.goals SET title = 'Meta Própria B Atualizada' WHERE id = 'bbbb0002-0000-4000-8000-000000000002';
  PERFORM public.register_goal_deposit('dddd0098-0000-4000-8000-000000000098', 'bbbb0002-0000-4000-8000-000000000002', 250.00, '2026-04-01', 'manual', 'Aporte B');
  PERFORM public.register_goal_withdrawal('wwww0098-0000-4000-8000-000000000098', 'bbbb0002-0000-4000-8000-000000000002', 100.00, '2026-04-05', 'Resgate B');
  SELECT COUNT(*) INTO v_cnt FROM public.goal_withdrawal_allocations WHERE goal_id = 'bbbb0002-0000-4000-8000-000000000002';
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'Usuário B deveria enxergar sua própria alocação FIFO';
  END IF;

  INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount, target_year)
  VALUES ('bbbb0003-0000-4000-8000-000000000003', '22222222-2222-4222-8222-222222222222', 'financial', 'Meta Arquivada B', 300.00, 0.00, 2026);
  PERFORM public.register_goal_deposit('dddd0097-0000-4000-8000-000000000097', 'bbbb0003-0000-4000-8000-000000000003', 50.00, '2026-04-02', 'manual', 'Snap B');
  PERFORM public.archive_goal('bbbb0003-0000-4000-8000-000000000003');
  SELECT COUNT(*) INTO v_cnt FROM public.goal_history_archive WHERE original_goal_id = 'bbbb0003-0000-4000-8000-000000000003';
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'Usuário B deveria ler seu próprio registro em goal_history_archive';
  END IF;

  -- Volta para Usuário A (authenticated) para validar isolamento cross-tenant total
  RESET ROLE;
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  SET LOCAL ROLE authenticated;

  -- Leitura cross-tenant bloqueada nas 6 tabelas
  SELECT
    (SELECT COUNT(*) FROM public.goals WHERE id IN (v_goal_b1, 'bbbb0002-0000-4000-8000-000000000002', 'bbbb0003-0000-4000-8000-000000000003'))
    + (SELECT COUNT(*) FROM public.goal_deposits WHERE goal_id IN (v_goal_b1, 'bbbb0002-0000-4000-8000-000000000002', 'bbbb0003-0000-4000-8000-000000000003'))
    + (SELECT COUNT(*) FROM public.goal_withdrawals WHERE goal_id IN (v_goal_b1, 'bbbb0002-0000-4000-8000-000000000002'))
    + (SELECT COUNT(*) FROM public.goal_yields WHERE user_id = '22222222-2222-4222-8222-222222222222')
    + (SELECT COUNT(*) FROM public.goal_withdrawal_allocations WHERE goal_id = 'bbbb0002-0000-4000-8000-000000000002')
    + (SELECT COUNT(*) FROM public.goal_history_archive WHERE original_goal_id = 'bbbb0003-0000-4000-8000-000000000003')
  INTO v_cnt;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'RLS falhou: User A conseguiu ler % registro(s) de User B', v_cnt;
  END IF;

  -- Escrita/modificação cross-tenant bloqueada (RLS WITH CHECK = 42501, UPDATE = 0 linhas, RPCs = P0001)
  v_blocked := false;
  BEGIN
    INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount)
    VALUES (gen_random_uuid(), '22222222-2222-4222-8222-222222222222', 'financial', 'Forjada User B', 100, 0);
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'RLS falhou: User A inseriu meta com user_id de User B';
  END IF;

  UPDATE public.goals SET title = 'Adulterado A->B' WHERE id = v_goal_b1;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'RLS falhou: User A alterou % linha(s) da meta de User B via UPDATE', v_cnt;
  END IF;

  v_blocked := false;
  BEGIN
    UPDATE public.goal_deposits SET amount = 1.00 WHERE id = 'dddd0099-0000-4000-8000-000000000099';
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado UPDATE direto em goal_deposits de User B';
  END IF;

  v_blocked := false;
  v_err_msg := NULL;
  BEGIN
    PERFORM public.register_goal_deposit(gen_random_uuid(), v_goal_b1, 50.00, '2026-05-01', 'manual', NULL);
  EXCEPTION WHEN sqlstate 'P0001' THEN
    GET STACKED DIAGNOSTICS v_err_msg = MESSAGE_TEXT;
    IF v_err_msg NOT LIKE '%Meta não encontrada, arquivada ou sem permissão de acesso%' THEN
      RAISE EXCEPTION 'Bloqueio cross-tenant (aporte) retornou mensagem inesperada: %', v_err_msg;
    END IF;
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado aporte de User A na meta de User B';
  END IF;

  v_blocked := false;
  v_err_msg := NULL;
  BEGIN
    PERFORM public.register_goal_withdrawal(gen_random_uuid(), v_goal_b1, 10.00, '2026-05-01', 'Cross-tenant');
  EXCEPTION WHEN sqlstate 'P0001' THEN
    GET STACKED DIAGNOSTICS v_err_msg = MESSAGE_TEXT;
    IF v_err_msg NOT LIKE '%Meta não encontrada, arquivada ou sem permissão de acesso%' THEN
      RAISE EXCEPTION 'Bloqueio cross-tenant (resgate) retornou mensagem inesperada: %', v_err_msg;
    END IF;
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado resgate de User A na meta de User B';
  END IF;

  v_blocked := false;
  v_err_msg := NULL;
  BEGIN
    PERFORM public.archive_goal(v_goal_b1);
  EXCEPTION WHEN sqlstate 'P0001' THEN
    GET STACKED DIAGNOSTICS v_err_msg = MESSAGE_TEXT;
    IF v_err_msg NOT LIKE '%Meta não encontrada ou sem permissão de acesso%' THEN
      RAISE EXCEPTION 'Bloqueio cross-tenant (archive_goal) retornou mensagem inesperada: %', v_err_msg;
    END IF;
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado arquivamento de User A na meta de User B';
  END IF;

  -- Exclusão cross-tenant bloqueada (SQL direto 42501 + RPCs P0001)
  v_blocked := false;
  BEGIN
    DELETE FROM public.goal_deposits WHERE id = 'dddd0099-0000-4000-8000-000000000099';
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado DELETE direto em goal_deposits de User B';
  END IF;

  v_blocked := false;
  BEGIN
    DELETE FROM public.goal_withdrawals WHERE id = 'wwww0098-0000-4000-8000-000000000098';
  EXCEPTION WHEN insufficient_privilege THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado DELETE direto em goal_withdrawals de User B';
  END IF;

  v_blocked := false;
  v_err_msg := NULL;
  BEGIN
    PERFORM public.remove_goal_deposit('dddd0099-0000-4000-8000-000000000099');
  EXCEPTION WHEN sqlstate 'P0001' THEN
    GET STACKED DIAGNOSTICS v_err_msg = MESSAGE_TEXT;
    IF v_err_msg NOT LIKE '%Sem permissão para excluir aporte de outro usuário%' THEN
      RAISE EXCEPTION 'Bloqueio cross-tenant (remove_goal_deposit) retornou mensagem inesperada: %', v_err_msg;
    END IF;
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado remove_goal_deposit de User A em aporte de User B';
  END IF;

  v_blocked := false;
  v_err_msg := NULL;
  BEGIN
    PERFORM public.remove_goal_withdrawal('wwww0098-0000-4000-8000-000000000098');
  EXCEPTION WHEN sqlstate 'P0001' THEN
    GET STACKED DIAGNOSTICS v_err_msg = MESSAGE_TEXT;
    IF v_err_msg NOT LIKE '%Sem permissão para excluir resgate de outro usuário%' THEN
      RAISE EXCEPTION 'Bloqueio cross-tenant (remove_goal_withdrawal) retornou mensagem inesperada: %', v_err_msg;
    END IF;
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter bloqueado remove_goal_withdrawal de User A em resgate de User B';
  END IF;
  RAISE NOTICE '✅ PASS [PG]: ACLs, bloqueio de DELETE físico, escrita em goal_yields e isolamento cross-tenant (leitura/edição/exclusão) validados.';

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

  v_blocked := false;
  BEGIN
    PERFORM public.register_goal_deposit(v_dep_retro, v_goal_a1, 150.00, '2026-01-05', 'manual', NULL);
  EXCEPTION WHEN sqlstate '23505' THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Deveria ter lançado 23505 no conflito de idempotência';
  END IF;
  RAISE NOTICE '✅ PASS [PG]: Aportes, reconstrução FIFO retroativa e idempotência A5 validados.';

  -- 4.5 Resgates (parcial + total), bloqueio de saldo insuficiente e idempotência de resgate
  v_blocked := false;
  v_err_msg := NULL;
  BEGIN
    PERFORM public.register_goal_withdrawal(gen_random_uuid(), v_goal_new, 999.00, '2026-05-01', 'Excede');
  EXCEPTION WHEN sqlstate 'P0001' THEN
    GET STACKED DIAGNOSTICS v_err_msg = MESSAGE_TEXT;
    IF v_err_msg NOT LIKE 'Saldo insuficiente na meta%' THEN
      RAISE EXCEPTION 'Resgate acima do saldo retornou mensagem inesperada: %', v_err_msg;
    END IF;
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Resgate acima do saldo deveria falhar';
  END IF;

  v_res := public.register_goal_withdrawal(v_wd_new, v_goal_new, 120.00, '2026-05-10', 'Uso parcial');
  IF (v_res->'goal'->>'current_amount')::numeric <> 80.00 THEN
    RAISE EXCEPTION 'Saldo após resgate parcial esperado 80.00, obtido %', v_res->'goal'->>'current_amount';
  END IF;

  v_res := public.register_goal_withdrawal(v_wd_nodate, v_goal_new, 80.00);
  IF (v_res->'goal'->>'current_amount')::numeric <> 0.00 THEN
    RAISE EXCEPTION 'Saldo após resgate total esperado 0.00, obtido %', v_res->'goal'->>'current_amount';
  END IF;
  SELECT COALESCE(SUM(consumed_principal), 0) INTO v_sum
  FROM public.goal_withdrawal_allocations WHERE deposit_id = v_dep_nodate;
  IF v_sum <> 200.00 THEN
    RAISE EXCEPTION 'Resgate total deveria consumir 100%% do lote (200.00), obtido %', v_sum;
  END IF;

  v_res := public.register_goal_withdrawal(v_wd_nodate, v_goal_new, 80.00);
  IF COALESCE((v_res->>'already_processed')::boolean, false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Retry idempotente de resgate deveria retornar already_processed=true';
  END IF;
  RAISE NOTICE '✅ PASS [PG]: Resgates FIFO (parcial e total) e bloqueio de saldo insuficiente validados.';

  -- 4.6 Remoção de aporte e resgate
  v_blocked := false;
  v_err_msg := NULL;
  BEGIN
    PERFORM public.remove_goal_deposit(v_dep_nodate);
  EXCEPTION WHEN sqlstate 'P0001' THEN
    GET STACKED DIAGNOSTICS v_err_msg = MESSAGE_TEXT;
    IF v_err_msg NOT LIKE '%já consumido(s) por resgates FIFO%' THEN
      RAISE EXCEPTION 'remove_goal_deposit retornou mensagem inesperada: %', v_err_msg;
    END IF;
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'remove_goal_deposit deveria bloquear lote já consumido pelo FIFO';
  END IF;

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

  SELECT COUNT(*) INTO v_cnt
  FROM public.goal_history_archive
  WHERE original_goal_id = v_goal_new AND archived_reason = 'user_archived'
    AND (goal_snapshot->>'id')::uuid = v_goal_new;
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'Snapshot de v_goal_new deveria estar preservado em goal_history_archive';
  END IF;

  v_blocked := false;
  v_err_msg := NULL;
  BEGIN
    PERFORM public.register_goal_deposit(gen_random_uuid(), v_goal_new, 50.00, '2026-06-01', 'manual', NULL);
  EXCEPTION WHEN sqlstate 'P0001' THEN
    GET STACKED DIAGNOSTICS v_err_msg = MESSAGE_TEXT;
    IF v_err_msg NOT LIKE '%Meta não encontrada, arquivada ou sem permissão de acesso%' THEN
      RAISE EXCEPTION 'Aporte em meta arquivada retornou mensagem inesperada: %', v_err_msg;
    END IF;
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Meta arquivada não pode aceitar novos aportes';
  END IF;
  RAISE NOTICE '✅ PASS [PG]: Arquivamento lógico e snapshot em goal_history_archive validados.';

  RESET ROLE;

  -- 4.8 Invariantes financeiras e de FIFO globais (zero saldos negativos e zero alocações órfãs)
  SELECT COUNT(*) INTO v_cnt
  FROM (
    SELECT g.id FROM public.goals g WHERE COALESCE(g.current_amount, 0) < 0
    UNION ALL
    SELECT a.id FROM public.goal_withdrawal_allocations a
    LEFT JOIN public.goals g ON g.id = a.goal_id AND g.user_id = a.user_id
    LEFT JOIN public.goal_withdrawals w ON w.id = a.withdrawal_id AND w.goal_id = a.goal_id AND w.user_id = a.user_id
    LEFT JOIN public.goal_deposits d ON d.id = a.deposit_id AND d.goal_id = a.goal_id AND d.user_id = a.user_id
    WHERE g.id IS NULL OR w.id IS NULL OR (a.deposit_id IS NOT NULL AND d.id IS NULL)
    UNION ALL
    SELECT w.id FROM public.goal_withdrawals w
    LEFT JOIN public.goal_withdrawal_allocations a ON a.withdrawal_id = w.id
    GROUP BY w.id, w.amount
    HAVING round(COALESCE(SUM(a.consumed_principal), 0), 2) <> round(w.amount, 2)
    UNION ALL
    SELECT d.id FROM public.goal_deposits d
    JOIN public.goal_withdrawal_allocations a ON a.deposit_id = d.id
    GROUP BY d.id, d.amount
    HAVING round(COALESCE(SUM(a.consumed_principal), 0), 2) > round(d.amount, 2)
  ) inv;
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'Invariante financeira/FIFO violada após Etapa 4 (% ocorrência(s))', v_cnt;
  END IF;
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
    ARRAY['goals_core', 'goals_deleted_at', 'goal_deposits', 'goal_withdrawals', 'goal_yields', 'goal_withdrawal_allocations_exact', 'goal_withdrawal_allocations_semantic', 'goal_history_archive']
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
  v_blocked boolean := false;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  SET LOCAL ROLE authenticated;

  v_blocked := false;
  BEGIN
    UPDATE public.goals SET current_amount = 77777 WHERE id = 'aaaa0004-0000-4000-8000-000000000004';
  EXCEPTION WHEN sqlstate '42501' THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'Trigger V3 deveria voltar a bloquear após reaplicação';
  END IF;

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

  v_blocked := false;
  BEGIN
    DELETE FROM public.goal_deposits WHERE id = v_allocated_dep_id;
  EXCEPTION WHEN sqlstate '23503' THEN
    v_blocked := true;
  END;
  IF NOT v_blocked THEN
    RAISE EXCEPTION 'FALHA DE REAPLICAÇÃO (Etapa 7): DELETE em aporte alocado deveria falhar com 23503 (ON DELETE RESTRICT).';
  END IF;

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
  v_dup_index_defs integer := 0;
  v_dup_triggers integer := 0;
  v_dup_policies integer := 0;
  v_public_policies integer := 0;
  v_orphan_allocs integer := 0;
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
      'public.goal_yields'::regclass,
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
      'public.goal_yields'::regclass,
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
      'public.goal_yields'::regclass,
      'public.goal_withdrawal_allocations'::regclass,
      'public.goal_history_archive'::regclass
    )
      AND contype IN ('p', 'u')
    GROUP BY conrelid, contype, conkey
    HAVING COUNT(*) > 1
  ) dup_uniques;

  SELECT COUNT(*) INTO v_dup_index_defs
  FROM (
    SELECT
      i.indrelid,
      i.indkey::text,
      i.indisunique,
      COALESCE(pg_get_expr(i.indpred, i.indrelid), '') AS pred,
      COALESCE(pg_get_expr(i.indexprs, i.indrelid), '') AS exprs
    FROM pg_index i
    WHERE i.indrelid IN (
      'public.goals'::regclass,
      'public.goal_deposits'::regclass,
      'public.goal_withdrawals'::regclass,
      'public.goal_yields'::regclass,
      'public.goal_withdrawal_allocations'::regclass,
      'public.goal_history_archive'::regclass
    )
    GROUP BY i.indrelid, i.indkey::text, i.indisunique, pred, exprs
    HAVING COUNT(*) > 1
  ) dup_idxs;

  SELECT COUNT(*) INTO v_dup_triggers
  FROM (
    SELECT tgrelid, tgfoid, tgtype
    FROM pg_trigger
    WHERE tgrelid IN (
      'public.goals'::regclass,
      'public.goal_deposits'::regclass,
      'public.goal_withdrawals'::regclass,
      'public.goal_yields'::regclass,
      'public.goal_withdrawal_allocations'::regclass,
      'public.goal_history_archive'::regclass
    )
      AND NOT tgisinternal
    GROUP BY tgrelid, tgfoid, tgtype
    HAVING COUNT(*) > 1
  ) dup_trgs;

  SELECT COUNT(*) INTO v_dup_policies
  FROM (
    SELECT tablename, cmd, roles
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN ('goals', 'goal_deposits', 'goal_withdrawals', 'goal_yields', 'goal_withdrawal_allocations', 'goal_history_archive')
    GROUP BY tablename, cmd, roles
    HAVING COUNT(*) > 1
  ) dup_pols;

  SELECT COUNT(*) INTO v_public_policies
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN ('goals', 'goal_deposits', 'goal_withdrawals', 'goal_yields', 'goal_withdrawal_allocations', 'goal_history_archive')
    AND 'public' = ANY(roles);

  SELECT COUNT(*) INTO v_orphan_allocs
  FROM public.goal_withdrawal_allocations a
  LEFT JOIN public.goals g ON g.id = a.goal_id AND g.user_id = a.user_id
  LEFT JOIN public.goal_withdrawals w ON w.id = a.withdrawal_id AND w.goal_id = a.goal_id AND w.user_id = a.user_id
  LEFT JOIN public.goal_deposits d ON d.id = a.deposit_id AND d.goal_id = a.goal_id AND d.user_id = a.user_id
  WHERE g.id IS NULL OR w.id IS NULL OR (a.deposit_id IS NOT NULL AND d.id IS NULL);

  IF (v_dup_constraints + v_dup_fk_defs + v_dup_unique_defs + v_dup_index_defs + v_dup_triggers + v_dup_policies + v_public_policies + v_orphan_allocs) > 0 THEN
    RAISE EXCEPTION 'FALHA DE IDEMPOTÊNCIA (Etapa 9): duplicidades ou desvios detectados (names=%, fks=%, uniques=%, indexes=%, triggers=%, policies=%, public_pols=%, orphans=%).',
      v_dup_constraints, v_dup_fk_defs, v_dup_unique_defs, v_dup_index_defs, v_dup_triggers, v_dup_policies, v_public_policies, v_orphan_allocs;
  END IF;

  PERFORM pg_temp.capture_phase_snapshot('post_second_v3', true);
  PERFORM pg_temp.assert_phase_preserved(
    'pre_reapply',
    'post_second_v3',
    '2ª execução V3 (idempotência)',
    ARRAY['goals_core', 'goals_deleted_at', 'goal_deposits', 'goal_withdrawals', 'goal_yields', 'goal_withdrawal_allocations_semantic', 'goal_history_archive']
  );

  RAISE NOTICE '✅ PASS [PG Etapas 8 e 9]: 2ª execução consecutiva da V3 100%% idempotente, sem constraints/índices/triggers/políticas duplicadas e com preservação total linha-a-linha dos dados!';
END $$;

DROP TABLE IF EXISTS _homolog_row_snapshots;
