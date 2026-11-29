-- ============================================================================
-- TONUCONTROLE — MIGRAÇÃO SQL V3 (REVISADA): HARDENING, INTEGRIDADE E FIFO
-- ATENÇÃO: NÃO EXECUTAR SEM AUDITORIA PRÉVIA E APROVAÇÃO EXPLÍCITA.
--
-- Pré-requisitos:
--   - Ter executado e auditado as consultas SELECT de diagnóstico (Fase C).
--   - Integrar js/goals.js e js/sync.js às RPCs na mesma janela de implantação.
--
-- Correções incorporadas nesta revisão:
--   1. RPCs públicas (register_goal_deposit, register_goal_withdrawal,
--      remove_goal_deposit, remove_goal_withdrawal, archive_goal) como
--      SECURITY DEFINER com validação rigorosa de auth.uid() e posse,
--      invocando _rebuild_goal_fifo_allocations sem expô-la ao cliente.
--   2. Escrita direta bloqueada em goal_deposits, goal_withdrawals,
--      goal_withdrawal_allocations e goal_history_archive (SELECT-only para
--      authenticated) + trigger guard bloqueando alteração direta de
--      current_amount em metas financeiras (Desktop e Mobile Aurora unificados).
--   3. Sem GREATEST(0, v_legacy_opening): saldo legado negativo aborta a
--      operação e a pré-validação antes de qualquer alteração.
--   4. Pré-validação financeira e estrutural abrangente (órfãos, divergência
--      de user_id, saldo negativo, opening negativo, valores <= 0, datas
--      nulas e alocações pré-existentes inconsistentes).
--   5. Compatibilidade com metas legadas type IS NULL sem auto-classificação,
--      bloqueando apenas novos INSERTs sem type e remoção de type existente.
--   6. Locks determinísticos (goals FOR UPDATE antes de deposits/withdrawals)
--      e backfill transacional automático do FIFO histórico na seção 9.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 0. PRÉ-CONDIÇÕES ESTRUTURAIS E DIAGNÓSTICO FINANCEIRO (INCLUINDO goal_yields)
-- ============================================================================
DO $$
DECLARE
  v_cross_user_count integer := 0;
  v_orphan_count integer := 0;
  v_yield_cross integer := 0;
  v_yield_orphan integer := 0;
  v_yield_rows integer := 0;
  v_bad_yields integer := 0;
  v_neg_balance_count integer := 0;
  v_incomplete_goals_count integer := 0;
  v_nonfin_mov_count integer := 0;
  v_bad_dep_count integer := 0;
  v_bad_wd_count integer := 0;
  v_dup_dep_req integer := 0;
  v_dup_wd_req integer := 0;
  v_legacy_dup_dep_groups integer := 0;
  v_neg_opening_count integer := 0;
  v_uncovered_wd_count integer := 0;
  v_bad_alloc_count integer := 0;
  v_unallocated_wd_count integer := 0;
  v_has_deleted_at boolean := false;
  v_archived_post_mov_count integer := 0;
  v_archived_no_snapshot_count integer := 0;
BEGIN
  IF to_regclass('public.goals') IS NULL
     OR to_regclass('public.goal_deposits') IS NULL
     OR to_regclass('public.goal_withdrawals') IS NULL THEN
    RAISE EXCEPTION 'Pré-condição falhou: tabelas base (goals, goal_deposits, goal_withdrawals) não encontradas.';
  END IF;

  IF to_regclass('public.goal_yields') IS NOT NULL THEN
    EXECUTE 'SELECT COUNT(*) FROM public.goal_yields y JOIN public.goals g ON g.id = y.goal_id WHERE y.user_id <> g.user_id'
      INTO v_yield_cross;
    EXECUTE 'SELECT COUNT(*) FROM public.goal_yields y LEFT JOIN public.goals g ON g.id = y.goal_id WHERE g.id IS NULL'
      INTO v_yield_orphan;
    EXECUTE 'SELECT COUNT(*) FROM public.goal_yields'
      INTO v_yield_rows;
    EXECUTE 'SELECT COUNT(*) FROM public.goal_yields WHERE COALESCE(gross_yield, 0) < 0 OR COALESCE(net_yield, 0) < 0'
      INTO v_bad_yields;
    IF v_bad_yields > 0 THEN
      RAISE EXCEPTION 'Existem % registros em public.goal_yields com gross_yield ou net_yield negativo. Saneie antes de aplicar V3.', v_bad_yields;
    END IF;
    IF v_yield_rows > 0 THEN
      RAISE NOTICE 'Diagnóstico V3: existem % registro(s) em public.goal_yields. Desktop e Mobile não somam goal_yields em current_amount; confirme que nenhum script externo capitalizou esses valores em goals.current_amount antes do backfill FIFO.', v_yield_rows;
    END IF;
  END IF;

  SELECT
    (SELECT COUNT(*) FROM public.goal_deposits d JOIN public.goals g ON g.id = d.goal_id WHERE d.user_id <> g.user_id)
    + (SELECT COUNT(*) FROM public.goal_withdrawals w JOIN public.goals g ON g.id = w.goal_id WHERE w.user_id <> g.user_id)
    + v_yield_cross
  INTO v_cross_user_count;

  IF v_cross_user_count > 0 THEN
    RAISE EXCEPTION 'Existem % registros filhos (deposits/withdrawals/yields) com user_id divergente da meta pai. Corrija antes de aplicar V3.', v_cross_user_count;
  END IF;

  SELECT
    (SELECT COUNT(*) FROM public.goal_deposits d LEFT JOIN public.goals g ON g.id = d.goal_id WHERE g.id IS NULL)
    + (SELECT COUNT(*) FROM public.goal_withdrawals w LEFT JOIN public.goals g ON g.id = w.goal_id WHERE g.id IS NULL)
    + v_yield_orphan
  INTO v_orphan_count;

  IF v_orphan_count > 0 THEN
    RAISE EXCEPTION 'Existem % registros órfãos (deposits/withdrawals/yields) sem meta pai em public.goals. Corrija antes de aplicar V3.', v_orphan_count;
  END IF;

  SELECT COUNT(*) INTO v_neg_balance_count
  FROM public.goals
  WHERE COALESCE(current_amount, 0) < 0;

  IF v_neg_balance_count > 0 THEN
    RAISE EXCEPTION 'Existem % metas com current_amount negativo em public.goals. Corrija antes de aplicar V3.', v_neg_balance_count;
  END IF;

  SELECT COUNT(*) INTO v_incomplete_goals_count
  FROM public.goals
  WHERE user_id IS NULL
     OR title IS NULL
     OR btrim(title) = ''
     OR COALESCE(target_amount, 0) < 0
     OR COALESCE(cdi_percent, 0) < 0;

  IF v_incomplete_goals_count > 0 THEN
    RAISE EXCEPTION 'Existem % metas com registros incompletos ou inválidos (user_id/title vazio ou target_amount/cdi_percent negativo). Corrija antes de aplicar V3.', v_incomplete_goals_count;
  END IF;

  SELECT COUNT(*) INTO v_nonfin_mov_count
  FROM public.goals g
  WHERE g.type IS DISTINCT FROM 'financial'
    AND (
      EXISTS (SELECT 1 FROM public.goal_deposits d WHERE d.goal_id = g.id)
      OR EXISTS (SELECT 1 FROM public.goal_withdrawals w WHERE w.goal_id = g.id)
    );

  IF v_nonfin_mov_count > 0 THEN
    RAISE EXCEPTION 'Existem % metas com type diferente de financial (ex.: NULL ou projeto) que já possuem aportes/resgates. Classifique manualmente após auditoria antes de aplicar V3.', v_nonfin_mov_count;
  END IF;

  SELECT COUNT(*) INTO v_bad_dep_count
  FROM public.goal_deposits
  WHERE user_id IS NULL OR goal_id IS NULL OR amount IS NULL OR amount <= 0 OR deposit_date IS NULL;

  IF v_bad_dep_count > 0 THEN
    RAISE EXCEPTION 'Existem % aportes inválidos ou incompletos (amount <= 0 ou campos obrigatórios NULL) em public.goal_deposits. Corrija antes de aplicar V3.', v_bad_dep_count;
  END IF;

  SELECT COUNT(*) INTO v_bad_wd_count
  FROM public.goal_withdrawals
  WHERE user_id IS NULL OR goal_id IS NULL OR amount IS NULL OR amount <= 0 OR withdrawal_date IS NULL;

  IF v_bad_wd_count > 0 THEN
    RAISE EXCEPTION 'Existem % resgates inválidos ou incompletos (amount <= 0 ou campos obrigatórios NULL) em public.goal_withdrawals. Corrija antes de aplicar V3.', v_bad_wd_count;
  END IF;

  SELECT COUNT(*) INTO v_dup_dep_req
  FROM (
    SELECT user_id, client_request_id
    FROM public.goal_deposits
    WHERE client_request_id IS NOT NULL
    GROUP BY user_id, client_request_id
    HAVING COUNT(*) > 1
  ) d;

  SELECT COUNT(*) INTO v_dup_wd_req
  FROM (
    SELECT user_id, client_request_id
    FROM public.goal_withdrawals
    WHERE client_request_id IS NOT NULL
    GROUP BY user_id, client_request_id
    HAVING COUNT(*) > 1
  ) w;

  IF (v_dup_dep_req + v_dup_wd_req) > 0 THEN
    RAISE EXCEPTION 'Existem chaves idempotentes duplicadas (% em aportes, % em resgates). Corrija antes de aplicar V3.', v_dup_dep_req, v_dup_wd_req;
  END IF;

  SELECT COUNT(*) INTO v_legacy_dup_dep_groups
  FROM (
    SELECT goal_id, user_id, amount, deposit_date, COALESCE(source, 'manual')
    FROM public.goal_deposits
    WHERE client_request_id IS NULL
    GROUP BY goal_id, user_id, amount, deposit_date, COALESCE(source, 'manual')
    HAVING COUNT(*) > 1
  ) dup_leg;

  IF v_legacy_dup_dep_groups > 0 THEN
    RAISE NOTICE 'Diagnóstico V3: % grupo(s) de aportes legados sem client_request_id compartilham (meta, valor, data, origem). Verifique se são aportes recorrentes legítimos ou duplicidades.', v_legacy_dup_dep_groups;
  END IF;

  SELECT COUNT(*) INTO v_neg_opening_count
  FROM public.goals g
  LEFT JOIN (
    SELECT goal_id, user_id, COALESCE(SUM(amount), 0) AS total_dep
    FROM public.goal_deposits
    GROUP BY goal_id, user_id
  ) d ON d.goal_id = g.id AND d.user_id = g.user_id
  LEFT JOIN (
    SELECT goal_id, user_id, COALESCE(SUM(amount), 0) AS total_wd
    FROM public.goal_withdrawals
    GROUP BY goal_id, user_id
  ) w ON w.goal_id = g.id AND w.user_id = g.user_id
  WHERE (g.type = 'financial' OR COALESCE(d.total_dep, 0) > 0 OR COALESCE(w.total_wd, 0) > 0)
    AND round(COALESCE(g.current_amount, 0) - (COALESCE(d.total_dep, 0) - COALESCE(w.total_wd, 0)), 2) < 0;

  IF v_neg_opening_count > 0 THEN
    RAISE EXCEPTION 'Existem % metas com saldo líquido das movimentações maior que current_amount (v_legacy_opening < 0). Audite e saneie antes de aplicar V3.', v_neg_opening_count;
  END IF;

  -- Simulação cronológica FIFO prévia (prefix-sum): bloqueia resgates sem cobertura antes de qualquer DDL
  WITH goal_opening AS (
    SELECT
      g.id AS goal_id,
      g.user_id,
      round(
        COALESCE(g.current_amount, 0)
        - (
          COALESCE((SELECT SUM(d.amount) FROM public.goal_deposits d WHERE d.goal_id = g.id AND d.user_id = g.user_id), 0)
          - COALESCE((SELECT SUM(w.amount) FROM public.goal_withdrawals w WHERE w.goal_id = g.id AND w.user_id = g.user_id), 0)
        ),
        2
      ) AS legacy_opening
    FROM public.goals g
    WHERE EXISTS (
      SELECT 1 FROM public.goal_withdrawals w0 WHERE w0.goal_id = g.id AND w0.user_id = g.user_id
    )
  ),
  wd_timeline AS (
    SELECT
      w.id,
      w.goal_id,
      w.user_id,
      go.legacy_opening,
      SUM(w.amount) OVER (
        PARTITION BY w.goal_id, w.user_id
        ORDER BY w.withdrawal_date ASC, w.created_at ASC, w.id ASC
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
      ) AS cum_withdrawals,
      COALESCE((
        SELECT SUM(d.amount)
        FROM public.goal_deposits d
        WHERE d.goal_id = w.goal_id
          AND d.user_id = w.user_id
          AND d.deposit_date <= w.withdrawal_date
      ), 0) AS cum_deposits_on_date
    FROM public.goal_withdrawals w
    JOIN goal_opening go ON go.goal_id = w.goal_id AND go.user_id = w.user_id
  )
  SELECT COUNT(*) INTO v_uncovered_wd_count
  FROM wd_timeline
  WHERE round(cum_withdrawals, 2) > round(legacy_opening + cum_deposits_on_date, 2);

  IF v_uncovered_wd_count > 0 THEN
    RAISE EXCEPTION 'Existem % resgate(s) histórico(s) sem cobertura FIFO suficiente até a respectiva data de resgate. Saneie as datas/saldos antes de aplicar V3.', v_uncovered_wd_count;
  END IF;

  IF to_regclass('public.goal_withdrawal_allocations') IS NOT NULL THEN
    EXECUTE $q$
      SELECT COUNT(*) FROM (
        SELECT a.id
        FROM public.goal_withdrawal_allocations a
        LEFT JOIN public.goals g ON g.id = a.goal_id
        LEFT JOIN public.goal_withdrawals w ON w.id = a.withdrawal_id
        LEFT JOIN public.goal_deposits d ON d.id = a.deposit_id
        WHERE a.consumed_principal IS NULL
           OR a.consumed_principal <= 0
           OR a.allocation_order IS NULL
           OR a.allocation_order <= 0
           OR a.allocation_source NOT IN ('deposit', 'legacy_untracked')
           OR (a.allocation_source = 'deposit' AND (a.deposit_id IS NULL OR a.deposit_date_snapshot IS NULL OR a.days_held IS NULL OR a.days_held < 0 OR a.deposit_date_snapshot > a.withdrawal_date_snapshot))
           OR (a.allocation_source = 'legacy_untracked' AND (a.deposit_id IS NOT NULL OR a.deposit_date_snapshot IS NOT NULL OR a.days_held IS NOT NULL))
           OR g.id IS NULL OR g.user_id <> a.user_id
           OR w.id IS NULL OR w.goal_id <> a.goal_id OR w.user_id <> a.user_id
           OR (a.deposit_id IS NOT NULL AND (d.id IS NULL OR d.goal_id <> a.goal_id OR d.user_id <> a.user_id))
        UNION ALL
        SELECT d.id
        FROM public.goal_deposits d
        JOIN public.goal_withdrawal_allocations a ON a.deposit_id = d.id
        GROUP BY d.id, d.amount
        HAVING round(COALESCE(SUM(a.consumed_principal), 0), 2) > round(d.amount, 2)
        UNION ALL
        SELECT w.id
        FROM public.goal_withdrawals w
        JOIN public.goal_withdrawal_allocations a ON a.withdrawal_id = w.id
        GROUP BY w.id, w.amount
        HAVING round(COALESCE(SUM(a.consumed_principal), 0), 2) <> round(w.amount, 2)
      ) bad_allocs
    $q$ INTO v_bad_alloc_count;

    IF v_bad_alloc_count > 0 THEN
      RAISE EXCEPTION 'Existem % inconsistência(s) em alocações FIFO pré-existentes em public.goal_withdrawal_allocations.', v_bad_alloc_count;
    END IF;

    EXECUTE 'SELECT COUNT(*) FROM public.goal_withdrawals w WHERE NOT EXISTS (SELECT 1 FROM public.goal_withdrawal_allocations a WHERE a.withdrawal_id = w.id)'
      INTO v_unallocated_wd_count;
  ELSE
    SELECT COUNT(*) INTO v_unallocated_wd_count FROM public.goal_withdrawals;
  END IF;

  IF v_unallocated_wd_count > 0 THEN
    RAISE NOTICE 'Diagnóstico V3: % resgate(s) histórico(s) sem alocação FIFO serão reconstruídos na Seção 9 dentro desta transação.', v_unallocated_wd_count;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'goals' AND column_name = 'deleted_at'
  ) INTO v_has_deleted_at;

  IF v_has_deleted_at THEN
    EXECUTE $q$
      SELECT COUNT(*)
      FROM public.goals g
      WHERE g.deleted_at IS NOT NULL
        AND (
          EXISTS (SELECT 1 FROM public.goal_deposits d WHERE d.goal_id = g.id AND d.created_at > g.deleted_at)
          OR EXISTS (SELECT 1 FROM public.goal_withdrawals w WHERE w.goal_id = g.id AND w.created_at > g.deleted_at)
        )
    $q$ INTO v_archived_post_mov_count;

    IF v_archived_post_mov_count > 0 THEN
      RAISE EXCEPTION 'Existem % meta(s) arquivada(s) com movimentações registradas após deleted_at. Saneie antes de aplicar V3.', v_archived_post_mov_count;
    END IF;

    IF to_regclass('public.goal_history_archive') IS NOT NULL THEN
      EXECUTE $q$
        SELECT COUNT(*)
        FROM public.goals g
        WHERE g.deleted_at IS NOT NULL
          AND COALESCE(g.current_amount, 0) > 0
          AND NOT EXISTS (
            SELECT 1 FROM public.goal_history_archive a
            WHERE a.original_goal_id = g.id AND a.user_id = g.user_id
          )
      $q$ INTO v_archived_no_snapshot_count;

      IF v_archived_no_snapshot_count > 0 THEN
        RAISE NOTICE 'Diagnóstico V3: % meta(s) arquivada(s) com saldo positivo ainda não possuem snapshot em goal_history_archive.', v_archived_no_snapshot_count;
      END IF;
    END IF;
  END IF;
END $$;

-- ============================================================================
-- 1. SOFT DELETE EM public.goals E REMOÇÃO DO DEFAULT SILENCIOSO DE type
-- ============================================================================
ALTER TABLE public.goals
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz NULL;

CREATE INDEX IF NOT EXISTS idx_goals_user_active
  ON public.goals (user_id, created_at DESC)
  WHERE deleted_at IS NULL;

-- Clientes devem informar `type` explicitamente (Desktop e Mobile Aurora já enviam).
ALTER TABLE public.goals
  ALTER COLUMN type DROP DEFAULT;

-- ============================================================================
-- 2. CHAVES ÚNICAS E FKs COMPOSTAS PARA INTEGRIDADE MULTI-TENANT NO SCHEMA
-- ============================================================================
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.goals'::regclass AND conname = 'goals_id_user_id_unique'
  ) THEN
    ALTER TABLE public.goals
      ADD CONSTRAINT goals_id_user_id_unique UNIQUE (id, user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.goal_deposits'::regclass AND conname = 'goal_deposits_id_goal_user_unique'
  ) THEN
    ALTER TABLE public.goal_deposits
      ADD CONSTRAINT goal_deposits_id_goal_user_unique UNIQUE (id, goal_id, user_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.goal_withdrawals'::regclass AND conname = 'goal_withdrawals_id_goal_user_unique'
  ) THEN
    ALTER TABLE public.goal_withdrawals
      ADD CONSTRAINT goal_withdrawals_id_goal_user_unique UNIQUE (id, goal_id, user_id);
  END IF;
END $$;

ALTER TABLE public.goal_deposits
  DROP CONSTRAINT IF EXISTS goal_deposits_goal_user_fkey;
ALTER TABLE public.goal_deposits
  ADD CONSTRAINT goal_deposits_goal_user_fkey
  FOREIGN KEY (goal_id, user_id)
  REFERENCES public.goals(id, user_id)
  ON DELETE CASCADE;

ALTER TABLE public.goal_withdrawals
  DROP CONSTRAINT IF EXISTS goal_withdrawals_goal_user_fkey;
ALTER TABLE public.goal_withdrawals
  ADD CONSTRAINT goal_withdrawals_goal_user_fkey
  FOREIGN KEY (goal_id, user_id)
  REFERENCES public.goals(id, user_id)
  ON DELETE CASCADE;

DO $$
BEGIN
  IF to_regclass('public.goal_yields') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.goal_yields DROP CONSTRAINT IF EXISTS goal_yields_goal_user_fkey';
    EXECUTE 'ALTER TABLE public.goal_yields ADD CONSTRAINT goal_yields_goal_user_fkey FOREIGN KEY (goal_id, user_id) REFERENCES public.goals(id, user_id) ON DELETE CASCADE';
  END IF;
END $$;

-- ============================================================================
-- 3. TABELA DE ALOCAÇÃO FIFO/PEPS: public.goal_withdrawal_allocations
--    Persiste exclusivamente fatos de principal consumido por lote e prazo em dias.
--    Não cria campos zerados simulando rendimento/IOF/IR realizados.
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.goal_withdrawal_allocations (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  goal_id uuid NOT NULL,
  withdrawal_id uuid NOT NULL,
  deposit_id uuid NULL,
  allocation_source text NOT NULL DEFAULT 'deposit',
  allocation_order integer NOT NULL CHECK (allocation_order > 0),
  consumed_principal numeric(12, 2) NOT NULL CHECK (consumed_principal > 0),
  deposit_date_snapshot date NULL,
  withdrawal_date_snapshot date NOT NULL,
  days_held integer NULL CHECK (days_held IS NULL OR days_held >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT goal_withdrawal_allocations_pkey PRIMARY KEY (id),
  CONSTRAINT gwa_goal_user_fkey
    FOREIGN KEY (goal_id, user_id)
    REFERENCES public.goals(id, user_id)
    ON DELETE CASCADE,
  CONSTRAINT gwa_withdrawal_goal_user_fkey
    FOREIGN KEY (withdrawal_id, goal_id, user_id)
    REFERENCES public.goal_withdrawals(id, goal_id, user_id)
    ON DELETE CASCADE,
  CONSTRAINT gwa_deposit_goal_user_fkey
    FOREIGN KEY (deposit_id, goal_id, user_id)
    REFERENCES public.goal_deposits(id, goal_id, user_id)
    ON DELETE RESTRICT,
  CONSTRAINT gwa_source_consistency_check
    CHECK (
      (allocation_source = 'deposit' AND deposit_id IS NOT NULL AND deposit_date_snapshot IS NOT NULL AND days_held IS NOT NULL)
      OR (allocation_source = 'legacy_untracked' AND deposit_id IS NULL AND deposit_date_snapshot IS NULL AND days_held IS NULL)
    )
);

-- Reconciliação idempotente de FKs na reaplicação pós-rollback:
--   - Inspeciona pg_constraint (tabela local, colunas locais/remotas, tabela referenciada, confdeltype e convalidated)
--   - Aborta imediatamente se qualquer FK canônica ou com nome de rollback tiver definição inesperada (sem DROP cego)
--   - Falha com segurança se existirem registros órfãos antes de restaurar FKs compostas
--   - Garante as 3 FKs compostas (Meta CASCADE, Resgate CASCADE, Aporte RESTRICT)
--   - Remove somente as 3 FKs simples comprovadamente criadas pelo rollback
--   - Valida ausência de constraints duplicadas por nome ou definição e preserva todos os dados
DO $$
DECLARE
  v_rel regclass := 'public.goal_withdrawal_allocations'::regclass;
  v_fk record;
  v_has_goal_user boolean := false;
  v_has_wd_goal_user boolean := false;
  v_has_dep_goal_user boolean := false;
  v_rollback_drop_list text[] := ARRAY[]::text[];
  v_orphan_count integer := 0;
  v_dup_name_count integer := 0;
  v_dup_def_count integer := 0;
  v_canonical_count integer := 0;
  v_drop_name text;
BEGIN
  FOR v_fk IN
    SELECT
      c.conname,
      c.confrelid,
      c.confdeltype,
      c.convalidated,
      (
        SELECT array_agg(att.attname::text ORDER BY k.ord)
        FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute att
          ON att.attrelid = c.conrelid AND att.attnum = k.attnum
      ) AS local_cols,
      (
        SELECT array_agg(att.attname::text ORDER BY k.ord)
        FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_attribute att
          ON att.attrelid = c.confrelid AND att.attnum = k.attnum
      ) AS ref_cols
    FROM pg_constraint c
    WHERE c.conrelid = v_rel
      AND c.contype = 'f'
  LOOP
    -- Preserva vínculo user_id -> auth.users(id)
    IF v_fk.confrelid = 'auth.users'::regclass
       AND v_fk.local_cols = ARRAY['user_id']::text[]
       AND v_fk.ref_cols = ARRAY['id']::text[] THEN
      CONTINUE;
    END IF;

    -- 1) FKs canônicas compostas da V3: só aceita definição exata; definição divergente aborta sem DROP
    IF v_fk.conname = 'gwa_goal_user_fkey' THEN
      IF v_fk.confrelid = 'public.goals'::regclass
         AND v_fk.local_cols = ARRAY['goal_id', 'user_id']::text[]
         AND v_fk.ref_cols = ARRAY['id', 'user_id']::text[]
         AND v_fk.confdeltype = 'c'
         AND v_fk.convalidated THEN
        v_has_goal_user := true;
      ELSE
        RAISE EXCEPTION 'Constraint % existente em goal_withdrawal_allocations possui definição inesperada (confrelid=%, local_cols=%, ref_cols=%, confdeltype=%, validated=%). Abortado sem remoção.',
          v_fk.conname, v_fk.confrelid, v_fk.local_cols, v_fk.ref_cols, v_fk.confdeltype, v_fk.convalidated;
      END IF;

    ELSIF v_fk.conname = 'gwa_withdrawal_goal_user_fkey' THEN
      IF v_fk.confrelid = 'public.goal_withdrawals'::regclass
         AND v_fk.local_cols = ARRAY['withdrawal_id', 'goal_id', 'user_id']::text[]
         AND v_fk.ref_cols = ARRAY['id', 'goal_id', 'user_id']::text[]
         AND v_fk.confdeltype = 'c'
         AND v_fk.convalidated THEN
        v_has_wd_goal_user := true;
      ELSE
        RAISE EXCEPTION 'Constraint % existente em goal_withdrawal_allocations possui definição inesperada (confrelid=%, local_cols=%, ref_cols=%, confdeltype=%, validated=%). Abortado sem remoção.',
          v_fk.conname, v_fk.confrelid, v_fk.local_cols, v_fk.ref_cols, v_fk.confdeltype, v_fk.convalidated;
      END IF;

    ELSIF v_fk.conname = 'gwa_deposit_goal_user_fkey' THEN
      IF v_fk.confrelid = 'public.goal_deposits'::regclass
         AND v_fk.local_cols = ARRAY['deposit_id', 'goal_id', 'user_id']::text[]
         AND v_fk.ref_cols = ARRAY['id', 'goal_id', 'user_id']::text[]
         AND v_fk.confdeltype = 'r'
         AND v_fk.convalidated THEN
        v_has_dep_goal_user := true;
      ELSE
        RAISE EXCEPTION 'Constraint % existente em goal_withdrawal_allocations possui definição inesperada (confrelid=%, local_cols=%, ref_cols=%, confdeltype=%, validated=%). Abortado sem remoção.',
          v_fk.conname, v_fk.confrelid, v_fk.local_cols, v_fk.ref_cols, v_fk.confdeltype, v_fk.convalidated;
      END IF;

    -- 2) FKs simples criadas exclusivamente pelo rollback: verifica definição real antes de marcar para remoção
    ELSIF v_fk.conname = 'gwa_goal_id_fkey' THEN
      IF v_fk.confrelid = 'public.goals'::regclass
         AND v_fk.local_cols = ARRAY['goal_id']::text[]
         AND v_fk.ref_cols = ARRAY['id']::text[]
         AND v_fk.confdeltype = 'c' THEN
        v_rollback_drop_list := array_append(v_rollback_drop_list, v_fk.conname);
      ELSE
        RAISE EXCEPTION 'FK simples % em goal_withdrawal_allocations diverge da definição do rollback (confrelid=%, local_cols=%, ref_cols=%, confdeltype=%). Abortado sem remoção.',
          v_fk.conname, v_fk.confrelid, v_fk.local_cols, v_fk.ref_cols, v_fk.confdeltype;
      END IF;

    ELSIF v_fk.conname = 'gwa_withdrawal_id_fkey' THEN
      IF v_fk.confrelid = 'public.goal_withdrawals'::regclass
         AND v_fk.local_cols = ARRAY['withdrawal_id']::text[]
         AND v_fk.ref_cols = ARRAY['id']::text[]
         AND v_fk.confdeltype = 'c' THEN
        v_rollback_drop_list := array_append(v_rollback_drop_list, v_fk.conname);
      ELSE
        RAISE EXCEPTION 'FK simples % em goal_withdrawal_allocations diverge da definição do rollback (confrelid=%, local_cols=%, ref_cols=%, confdeltype=%). Abortado sem remoção.',
          v_fk.conname, v_fk.confrelid, v_fk.local_cols, v_fk.ref_cols, v_fk.confdeltype;
      END IF;

    ELSIF v_fk.conname = 'gwa_deposit_id_fkey' THEN
      IF v_fk.confrelid = 'public.goal_deposits'::regclass
         AND v_fk.local_cols = ARRAY['deposit_id']::text[]
         AND v_fk.ref_cols = ARRAY['id']::text[]
         AND v_fk.confdeltype = 'c' THEN
        v_rollback_drop_list := array_append(v_rollback_drop_list, v_fk.conname);
      ELSE
        RAISE EXCEPTION 'FK simples % em goal_withdrawal_allocations diverge da definição do rollback (confrelid=%, local_cols=%, ref_cols=%, confdeltype=%). Abortado sem remoção.',
          v_fk.conname, v_fk.confrelid, v_fk.local_cols, v_fk.ref_cols, v_fk.confdeltype;
      END IF;

    -- 3) Qualquer outra FK sobre goals/goal_withdrawals/goal_deposits (ex.: duplicata com outro nome) aborta com segurança
    ELSIF v_fk.confrelid IN (
      'public.goals'::regclass,
      'public.goal_withdrawals'::regclass,
      'public.goal_deposits'::regclass
    ) THEN
      RAISE EXCEPTION 'FK inesperada/não reconhecida % encontrada em goal_withdrawal_allocations (confrelid=%, local_cols=%, ref_cols=%, confdeltype=%). Abortado para não duplicar ou remover constraint desconhecida.',
        v_fk.conname, v_fk.confrelid, v_fk.local_cols, v_fk.ref_cols, v_fk.confdeltype;
    END IF;
  END LOOP;

  -- Verifica ausência de registros órfãos antes de criar qualquer FK composta
  SELECT COUNT(*) INTO v_orphan_count
  FROM public.goal_withdrawal_allocations a
  LEFT JOIN public.goals g
    ON g.id = a.goal_id AND g.user_id = a.user_id
  LEFT JOIN public.goal_withdrawals w
    ON w.id = a.withdrawal_id AND w.goal_id = a.goal_id AND w.user_id = a.user_id
  LEFT JOIN public.goal_deposits d
    ON d.id = a.deposit_id AND d.goal_id = a.goal_id AND d.user_id = a.user_id
  WHERE g.id IS NULL
     OR w.id IS NULL
     OR (a.deposit_id IS NOT NULL AND d.id IS NULL);

  IF v_orphan_count > 0 THEN
    RAISE EXCEPTION 'Existem % registro(s) órfão(s) ou com divergência de (goal_id, user_id) em public.goal_withdrawal_allocations. Saneie antes de restaurar FKs compostas.',
      v_orphan_count;
  END IF;

  -- Restaura apenas as FKs compostas ausentes ANTES de remover as FKs simples do rollback
  IF NOT v_has_goal_user THEN
    ALTER TABLE public.goal_withdrawal_allocations
      ADD CONSTRAINT gwa_goal_user_fkey
      FOREIGN KEY (goal_id, user_id)
      REFERENCES public.goals(id, user_id)
      ON DELETE CASCADE;
  END IF;

  IF NOT v_has_wd_goal_user THEN
    ALTER TABLE public.goal_withdrawal_allocations
      ADD CONSTRAINT gwa_withdrawal_goal_user_fkey
      FOREIGN KEY (withdrawal_id, goal_id, user_id)
      REFERENCES public.goal_withdrawals(id, goal_id, user_id)
      ON DELETE CASCADE;
  END IF;

  IF NOT v_has_dep_goal_user THEN
    ALTER TABLE public.goal_withdrawal_allocations
      ADD CONSTRAINT gwa_deposit_goal_user_fkey
      FOREIGN KEY (deposit_id, goal_id, user_id)
      REFERENCES public.goal_deposits(id, goal_id, user_id)
      ON DELETE RESTRICT;
  END IF;

  -- Remove exclusivamente as FKs simples do rollback já validadas em pg_constraint
  FOREACH v_drop_name IN ARRAY v_rollback_drop_list
  LOOP
    EXECUTE format('ALTER TABLE public.goal_withdrawal_allocations DROP CONSTRAINT %I', v_drop_name);
  END LOOP;

  -- Confirma presença exata das 3 FKs compostas validadas e ausência de duplicatas por nome ou definição
  SELECT COUNT(*) INTO v_canonical_count
  FROM pg_constraint c
  WHERE c.conrelid = v_rel AND c.contype = 'f' AND c.convalidated
    AND (
      (c.conname = 'gwa_goal_user_fkey' AND c.confrelid = 'public.goals'::regclass AND c.confdeltype = 'c')
      OR (c.conname = 'gwa_withdrawal_goal_user_fkey' AND c.confrelid = 'public.goal_withdrawals'::regclass AND c.confdeltype = 'c')
      OR (c.conname = 'gwa_deposit_goal_user_fkey' AND c.confrelid = 'public.goal_deposits'::regclass AND c.confdeltype = 'r')
    );

  IF v_canonical_count <> 3 THEN
    RAISE EXCEPTION 'Reconciliação pós-rollback incompleta: esperadas 3 FKs compostas validadas em goal_withdrawal_allocations, encontradas %.',
      v_canonical_count;
  END IF;

  SELECT COUNT(*) INTO v_dup_name_count
  FROM (
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = v_rel
    GROUP BY conname
    HAVING COUNT(*) > 1
  ) dn;

  SELECT COUNT(*) INTO v_dup_def_count
  FROM (
    SELECT confrelid, conkey, confkey
    FROM pg_constraint
    WHERE conrelid = v_rel AND contype = 'f'
    GROUP BY confrelid, conkey, confkey
    HAVING COUNT(*) > 1
  ) df;

  IF (v_dup_name_count + v_dup_def_count) > 0 THEN
    RAISE EXCEPTION 'Constraints duplicadas detectadas em public.goal_withdrawal_allocations (nomes=%, definicoes=%).',
      v_dup_name_count, v_dup_def_count;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_gwa_withdrawal ON public.goal_withdrawal_allocations (withdrawal_id, allocation_order);
CREATE INDEX IF NOT EXISTS idx_gwa_deposit ON public.goal_withdrawal_allocations (deposit_id) WHERE deposit_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_gwa_goal_user ON public.goal_withdrawal_allocations (goal_id, user_id);

-- Trigger estrutural: impede que alocações ultrapassem o valor do lote de aporte ou do resgate
CREATE OR REPLACE FUNCTION public.validate_goal_withdrawal_allocation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deposit_amount numeric(12, 2);
  v_deposit_allocated numeric(12, 2);
  v_withdrawal_amount numeric(12, 2);
  v_withdrawal_allocated numeric(12, 2);
BEGIN
  SELECT amount INTO v_withdrawal_amount
  FROM public.goal_withdrawals
  WHERE id = NEW.withdrawal_id AND goal_id = NEW.goal_id AND user_id = NEW.user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Resgate associado (%) não encontrado para esta meta e usuário.', NEW.withdrawal_id;
  END IF;

  SELECT COALESCE(SUM(consumed_principal), 0) INTO v_withdrawal_allocated
  FROM public.goal_withdrawal_allocations
  WHERE withdrawal_id = NEW.withdrawal_id AND id <> NEW.id;

  IF round(v_withdrawal_allocated + NEW.consumed_principal, 2) > v_withdrawal_amount THEN
    RAISE EXCEPTION 'Alocação FIFO excede o valor do resgate (% + % > %).',
      v_withdrawal_allocated, NEW.consumed_principal, v_withdrawal_amount;
  END IF;

  IF NEW.deposit_id IS NOT NULL THEN
    SELECT amount INTO v_deposit_amount
    FROM public.goal_deposits
    WHERE id = NEW.deposit_id AND goal_id = NEW.goal_id AND user_id = NEW.user_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Aporte associado (%) não encontrado para esta meta e usuário.', NEW.deposit_id;
    END IF;

    SELECT COALESCE(SUM(consumed_principal), 0) INTO v_deposit_allocated
    FROM public.goal_withdrawal_allocations
    WHERE deposit_id = NEW.deposit_id AND id <> NEW.id;

    IF round(v_deposit_allocated + NEW.consumed_principal, 2) > v_deposit_amount THEN
      RAISE EXCEPTION 'Consumo FIFO excede o saldo disponível do lote de aporte (% + % > %).',
        v_deposit_allocated, NEW.consumed_principal, v_deposit_amount;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_goal_withdrawal_allocation ON public.goal_withdrawal_allocations;
CREATE TRIGGER trg_validate_goal_withdrawal_allocation
  BEFORE INSERT OR UPDATE ON public.goal_withdrawal_allocations
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_goal_withdrawal_allocation();

REVOKE ALL ON FUNCTION public.validate_goal_withdrawal_allocation() FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 4. PRESERVAÇÃO DE HISTÓRICO NA EXCLUSÃO (COMPATÍVEL COM MOBILE AURORA)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.goal_history_archive (
  archive_id uuid NOT NULL DEFAULT gen_random_uuid(),
  original_goal_id uuid NOT NULL,
  user_id uuid NOT NULL,
  goal_snapshot jsonb NOT NULL,
  deposits_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  withdrawals_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  allocations_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  yields_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  archived_reason text NOT NULL DEFAULT 'goal_archived',
  archived_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT goal_history_archive_pkey PRIMARY KEY (archive_id)
);

CREATE INDEX IF NOT EXISTS idx_goal_history_archive_user
  ON public.goal_history_archive (user_id, archived_at DESC);

CREATE OR REPLACE FUNCTION public.archive_goal_before_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_deposits jsonb := '[]'::jsonb;
  v_withdrawals jsonb := '[]'::jsonb;
  v_allocations jsonb := '[]'::jsonb;
  v_yields jsonb := '[]'::jsonb;
BEGIN
  SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY d.deposit_date, d.created_at), '[]'::jsonb)
  INTO v_deposits
  FROM public.goal_deposits d
  WHERE d.goal_id = OLD.id;

  SELECT COALESCE(jsonb_agg(to_jsonb(w) ORDER BY w.withdrawal_date, w.created_at), '[]'::jsonb)
  INTO v_withdrawals
  FROM public.goal_withdrawals w
  WHERE w.goal_id = OLD.id;

  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.created_at, a.allocation_order), '[]'::jsonb)
  INTO v_allocations
  FROM public.goal_withdrawal_allocations a
  WHERE a.goal_id = OLD.id;

  IF to_regclass('public.goal_yields') IS NOT NULL THEN
    EXECUTE 'SELECT COALESCE(jsonb_agg(to_jsonb(y) ORDER BY y.reference_date, y.created_at), ''[]''::jsonb) FROM public.goal_yields y WHERE y.goal_id = $1'
    INTO v_yields
    USING OLD.id;
  END IF;

  IF COALESCE(OLD.current_amount, 0) > 0
     OR jsonb_array_length(v_deposits) > 0
     OR jsonb_array_length(v_withdrawals) > 0
     OR jsonb_array_length(v_allocations) > 0
     OR jsonb_array_length(v_yields) > 0 THEN
    INSERT INTO public.goal_history_archive (
      original_goal_id, user_id, goal_snapshot,
      deposits_snapshot, withdrawals_snapshot, allocations_snapshot, yields_snapshot,
      archived_reason
    )
    VALUES (
      OLD.id, OLD.user_id, to_jsonb(OLD),
      v_deposits, v_withdrawals, v_allocations, v_yields,
      'physical_delete_cascade_guard'
    );
  END IF;

  -- Remove alocações antes do CASCADE para não colidir com gwa_deposit_goal_user_fkey (ON DELETE RESTRICT)
  DELETE FROM public.goal_withdrawal_allocations WHERE goal_id = OLD.id;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_archive_goal_before_delete ON public.goals;
CREATE TRIGGER trg_archive_goal_before_delete
  BEFORE DELETE ON public.goals
  FOR EACH ROW
  EXECUTE FUNCTION public.archive_goal_before_delete();

REVOKE ALL ON FUNCTION public.archive_goal_before_delete() FROM PUBLIC, anon, authenticated;

-- Trigger estrutural em public.goals:
--   - Exige type válido em novos INSERTs, preservando compatibilidade para
--     UPDATEs legítimos em metas legadas com type IS NULL (sem auto-classificá-las).
--   - Bloqueia criação de meta financial com saldo != 0 fora das RPCs.
--   - Bloqueia alteração direta de current_amount em metas financial fora das RPCs.
--   - Impede troca de type em metas que já possuem movimentações financeiras.
CREATE OR REPLACE FUNCTION public.enforce_goal_write_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rpc_active boolean := COALESCE(current_setting('tonu.goal_rpc_active', true), 'off') = 'on';
  v_has_movements boolean := false;
BEGIN
  IF COALESCE(NEW.current_amount, 0) < 0 THEN
    RAISE EXCEPTION 'Saldo da meta (current_amount) não pode ser negativo.'
      USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.type IS NULL THEN
      RAISE EXCEPTION 'Tipo da meta (type) é obrigatório para novas metas.'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.type = 'financial'
       AND round(COALESCE(NEW.current_amount, 0), 2) <> 0
       AND NOT v_rpc_active THEN
      RAISE EXCEPTION 'Novas metas financeiras devem nascer com current_amount = 0; registre o saldo inicial via register_goal_deposit.'
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE'
  IF OLD.type IS NOT NULL AND NEW.type IS NULL THEN
    RAISE EXCEPTION 'Tipo da meta (type) não pode ser removido após definido.'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.type IS DISTINCT FROM OLD.type THEN
    SELECT EXISTS (
      SELECT 1 FROM public.goal_deposits d WHERE d.goal_id = OLD.id
    ) OR EXISTS (
      SELECT 1 FROM public.goal_withdrawals w WHERE w.goal_id = OLD.id
    ) INTO v_has_movements;

    IF v_has_movements THEN
      RAISE EXCEPTION 'Não é permitido alterar o tipo de meta que já possui aportes ou resgates registrados.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF COALESCE(NEW.type, OLD.type) = 'financial'
     AND round(COALESCE(NEW.current_amount, 0), 2) IS DISTINCT FROM round(COALESCE(OLD.current_amount, 0), 2)
     AND NOT v_rpc_active THEN
    RAISE EXCEPTION 'Saldo de meta financeira só pode ser alterado pelas RPCs oficiais de aporte ou resgate.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_goal_write_integrity ON public.goals;
CREATE TRIGGER trg_enforce_goal_write_integrity
  BEFORE INSERT OR UPDATE ON public.goals
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_goal_write_integrity();

REVOKE ALL ON FUNCTION public.enforce_goal_write_integrity() FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 5. LIMPEZA DE POLÍTICAS DUPLICADAS, RLS ESTRITA (TO authenticated) E CENTRALIZAÇÃO
-- ============================================================================
DO $$
DECLARE
  v_pol record;
  v_tables text[] := ARRAY[
    'goals',
    'goal_deposits',
    'goal_withdrawals',
    'goal_yields',
    'goal_withdrawal_allocations',
    'goal_history_archive'
  ];
BEGIN
  FOR v_pol IN
    SELECT schemaname, tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename = ANY(v_tables)
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', v_pol.policyname, v_pol.schemaname, v_pol.tablename);
  END LOOP;
END $$;

ALTER TABLE public.goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goal_deposits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goal_withdrawals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goal_withdrawal_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goal_history_archive ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.goals FROM anon, PUBLIC, authenticated;
REVOKE ALL ON TABLE public.goal_deposits FROM anon, PUBLIC, authenticated;
REVOKE ALL ON TABLE public.goal_withdrawals FROM anon, PUBLIC, authenticated;
REVOKE ALL ON TABLE public.goal_withdrawal_allocations FROM anon, PUBLIC, authenticated;
REVOKE ALL ON TABLE public.goal_history_archive FROM anon, PUBLIC, authenticated;

-- Exclusão física direta via cliente removida na V3: todo arquivamento passa por archive_goal(uuid).
GRANT SELECT, INSERT, UPDATE ON TABLE public.goals TO authenticated;

-- goal_deposits, goal_withdrawals, goal_withdrawal_allocations e goal_history_archive:
-- SOMENTE LEITURA para o cliente (escrita 100% centralizada nas RPCs SECURITY DEFINER).
GRANT SELECT ON TABLE public.goal_deposits TO authenticated;
GRANT SELECT ON TABLE public.goal_withdrawals TO authenticated;
GRANT SELECT ON TABLE public.goal_withdrawal_allocations TO authenticated;
GRANT SELECT ON TABLE public.goal_history_archive TO authenticated;

-- Políticas de public.goals (TO authenticated; oculta registros com deleted_at IS NOT NULL)
CREATE POLICY goals_select_own ON public.goals
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id AND deleted_at IS NULL);

CREATE POLICY goals_insert_own ON public.goals
  FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id AND deleted_at IS NULL);

CREATE POLICY goals_update_own ON public.goals
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id AND deleted_at IS NULL)
  WITH CHECK (auth.uid() = user_id AND deleted_at IS NULL);

-- Políticas somente leitura em goal_deposits, goal_withdrawals, goal_withdrawal_allocations e goal_history_archive
CREATE POLICY goal_deposits_select_own ON public.goal_deposits
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY goal_withdrawals_select_own ON public.goal_withdrawals
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY gwa_select_own ON public.goal_withdrawal_allocations
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

CREATE POLICY goal_history_archive_select_own ON public.goal_history_archive
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

-- Políticas de public.goal_yields (RLS estrito TO authenticated; somente leitura pelo cliente na V3)
DO $$
BEGIN
  IF to_regclass('public.goal_yields') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.goal_yields ENABLE ROW LEVEL SECURITY';
    EXECUTE 'REVOKE ALL ON TABLE public.goal_yields FROM anon, PUBLIC, authenticated';
    EXECUTE 'GRANT SELECT ON TABLE public.goal_yields TO authenticated';

    EXECUTE 'CREATE POLICY goal_yields_select_own ON public.goal_yields FOR SELECT TO authenticated USING (auth.uid() = user_id)';
  END IF;
END $$;

-- ============================================================================
-- 6. VALIDAÇÃO DE CONSTRAINTS (PRESERVANDO LEGADO type IS NULL PARA UPDATEs)
-- ============================================================================
-- A exigência de type NOT NULL para NOVAS metas é imposta no trigger
-- enforce_goal_write_integrity (BEFORE INSERT), permitindo que UPDATEs legítimos
-- (ex.: arquivamento, reprogramação ou conclusão) funcionem em registros antigos
-- que possuam type IS NULL sem auto-classificá-los silenciosamente.
ALTER TABLE public.goals
  DROP CONSTRAINT IF EXISTS goals_type_check;
ALTER TABLE public.goals
  ADD CONSTRAINT goals_type_check
  CHECK (type IS NULL OR type IN ('financial', 'habit', 'project', 'dividends', 'wealth', 'net_worth')) NOT VALID;

DO $$
DECLARE
  v_bad_types integer;
  v_bad_deposits integer;
  v_bad_withdrawals integer;
BEGIN
  SELECT COUNT(*) INTO v_bad_types
  FROM public.goals
  WHERE type IS NOT NULL
    AND type NOT IN ('financial', 'habit', 'project', 'dividends', 'wealth', 'net_worth');

  IF v_bad_types = 0 THEN
    ALTER TABLE public.goals VALIDATE CONSTRAINT goals_type_check;
  ELSE
    RAISE EXCEPTION 'Existem % metas com type inválido fora do domínio permitido. Corrija antes de aplicar V3.', v_bad_types;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.goal_deposits'::regclass AND conname = 'goal_deposits_amount_positive_check'
  ) THEN
    ALTER TABLE public.goal_deposits
      ADD CONSTRAINT goal_deposits_amount_positive_check
      CHECK (amount > 0) NOT VALID;
  END IF;

  SELECT COUNT(*) INTO v_bad_deposits
  FROM public.goal_deposits
  WHERE amount IS NULL OR amount <= 0;

  IF v_bad_deposits = 0 THEN
    ALTER TABLE public.goal_deposits VALIDATE CONSTRAINT goal_deposits_amount_positive_check;
  ELSE
    RAISE EXCEPTION 'Existem % aportes com valor inválido (<= 0). Corrija antes de aplicar V3.', v_bad_deposits;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.goal_withdrawals'::regclass AND conname = 'goal_withdrawals_amount_positive_check'
  ) THEN
    ALTER TABLE public.goal_withdrawals
      ADD CONSTRAINT goal_withdrawals_amount_positive_check
      CHECK (amount > 0) NOT VALID;
  END IF;

  SELECT COUNT(*) INTO v_bad_withdrawals
  FROM public.goal_withdrawals
  WHERE amount IS NULL OR amount <= 0;

  IF v_bad_withdrawals = 0 THEN
    ALTER TABLE public.goal_withdrawals VALIDATE CONSTRAINT goal_withdrawals_amount_positive_check;
  ELSE
    RAISE EXCEPTION 'Existem % resgates com valor inválido (<= 0). Corrija antes de aplicar V3.', v_bad_withdrawals;
  END IF;
END $$;

-- ============================================================================
-- 7. FUNÇÃO INTERNA DE RECONSTRUÇÃO FIFO/PEPS (INACESSÍVEL DIRETAMENTE AO CLIENTE)
--    - Chamada exclusivamente pelas RPCs SECURITY DEFINER após lock FOR UPDATE.
--    - Sem GREATEST(0, ...): divergência negativa interrompe a transação com erro.
-- ============================================================================
CREATE OR REPLACE FUNCTION public._rebuild_goal_fifo_allocations(
  p_goal_id uuid,
  p_user_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_current_amount numeric(12, 2);
  v_sum_deposits numeric(12, 2);
  v_sum_withdrawals numeric(12, 2);
  v_legacy_opening numeric(12, 2);
  v_legacy_remaining numeric(12, 2);
  v_wd record;
  v_lot record;
  v_remaining numeric(12, 2);
  v_order integer;
  v_take numeric(12, 2);
BEGIN
  SELECT COALESCE(current_amount, 0) INTO v_current_amount
  FROM public.goals
  WHERE id = p_goal_id AND user_id = p_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meta não encontrada durante reconstrução FIFO.';
  END IF;

  IF v_current_amount < 0 THEN
    RAISE EXCEPTION 'Inconsistência contábil: saldo atual negativo (R$ %) na meta %.', v_current_amount, p_goal_id;
  END IF;

  SELECT COALESCE(SUM(amount), 0) INTO v_sum_deposits
  FROM public.goal_deposits
  WHERE goal_id = p_goal_id AND user_id = p_user_id;

  SELECT COALESCE(SUM(amount), 0) INTO v_sum_withdrawals
  FROM public.goal_withdrawals
  WHERE goal_id = p_goal_id AND user_id = p_user_id;

  v_legacy_opening := round(v_current_amount - (v_sum_deposits - v_sum_withdrawals), 2);
  IF v_legacy_opening < 0 THEN
    RAISE EXCEPTION 'Inconsistência contábil FIFO na meta %: o saldo líquido das movimentações (aportes R$ % - resgates R$ % = R$ %) supera o saldo atual da meta (R$ %) em R$ %. Operação bloqueada.',
      p_goal_id, v_sum_deposits, v_sum_withdrawals, (v_sum_deposits - v_sum_withdrawals), v_current_amount, abs(v_legacy_opening);
  END IF;

  v_legacy_remaining := v_legacy_opening;

  DELETE FROM public.goal_withdrawal_allocations
  WHERE goal_id = p_goal_id AND user_id = p_user_id;

  FOR v_wd IN
    SELECT id, amount, withdrawal_date
    FROM public.goal_withdrawals
    WHERE goal_id = p_goal_id AND user_id = p_user_id
    ORDER BY withdrawal_date ASC, created_at ASC, id ASC
  LOOP
    v_remaining := v_wd.amount;
    v_order := 0;

    IF v_legacy_remaining > 0 AND v_remaining > 0 THEN
      v_take := LEAST(v_remaining, v_legacy_remaining);
      IF v_take > 0 THEN
        v_order := v_order + 1;
        INSERT INTO public.goal_withdrawal_allocations (
          user_id, goal_id, withdrawal_id, deposit_id, allocation_source,
          allocation_order, consumed_principal, deposit_date_snapshot,
          withdrawal_date_snapshot, days_held
        )
        VALUES (
          p_user_id, p_goal_id, v_wd.id, NULL, 'legacy_untracked',
          v_order, v_take, NULL, v_wd.withdrawal_date, NULL
        );
        v_legacy_remaining := round(v_legacy_remaining - v_take, 2);
        v_remaining := round(v_remaining - v_take, 2);
      END IF;
    END IF;

    FOR v_lot IN
      SELECT
        d.id AS deposit_id,
        d.deposit_date,
        d.amount - COALESCE(SUM(a.consumed_principal), 0) AS available_principal
      FROM public.goal_deposits d
      LEFT JOIN public.goal_withdrawal_allocations a ON a.deposit_id = d.id
      WHERE d.goal_id = p_goal_id
        AND d.user_id = p_user_id
        AND d.deposit_date <= v_wd.withdrawal_date
      GROUP BY d.id, d.deposit_date, d.created_at, d.amount
      HAVING d.amount - COALESCE(SUM(a.consumed_principal), 0) > 0
      ORDER BY d.deposit_date ASC, d.created_at ASC, d.id ASC
    LOOP
      EXIT WHEN v_remaining <= 0;
      v_take := LEAST(v_remaining, round(v_lot.available_principal, 2));
      IF v_take > 0 THEN
        v_order := v_order + 1;
        INSERT INTO public.goal_withdrawal_allocations (
          user_id, goal_id, withdrawal_id, deposit_id, allocation_source,
          allocation_order, consumed_principal, deposit_date_snapshot,
          withdrawal_date_snapshot, days_held
        )
        VALUES (
          p_user_id, p_goal_id, v_wd.id, v_lot.deposit_id, 'deposit',
          v_order, v_take, v_lot.deposit_date,
          v_wd.withdrawal_date, (v_wd.withdrawal_date - v_lot.deposit_date)
        );
        v_remaining := round(v_remaining - v_take, 2);
      END IF;
    END LOOP;

    IF v_remaining > 0 THEN
      RAISE EXCEPTION 'Inconsistência cronológica FIFO no resgate de % (R$ %): faltam R$ % em lotes anteriores a essa data.',
        v_wd.withdrawal_date, v_wd.amount, v_remaining;
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public._rebuild_goal_fifo_allocations(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 8. RPCs PÚBLICAS (SECURITY DEFINER + VALIDAÇÃO ESTRITA DE auth.uid() E POSSE)
-- ============================================================================

-- 8A. register_goal_deposit
CREATE OR REPLACE FUNCTION public.register_goal_deposit(
  p_movement_id uuid,
  p_goal_id uuid,
  p_amount numeric,
  p_deposit_date date DEFAULT NULL,
  p_source text DEFAULT 'manual',
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_goal public.goals%ROWTYPE;
  v_existing public.goal_deposits%ROWTYPE;
  v_dep_amount numeric(12, 2);
  v_has_explicit_date boolean := (p_deposit_date IS NOT NULL);
  v_dep_date date := COALESCE(p_deposit_date, (timezone('America/Sao_Paulo', now()))::date);
  v_new_amount numeric(12, 2);
  v_is_completed boolean;
  v_completed_at timestamptz;
  v_has_later_withdrawals boolean := false;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Usuário não autenticado';
  END IF;

  IF p_movement_id IS NULL THEN
    RAISE EXCEPTION 'Identificador idempotente (p_movement_id) é obrigatório';
  END IF;

  v_dep_amount := round(COALESCE(p_amount, 0), 2);
  IF v_dep_amount <= 0 THEN
    RAISE EXCEPTION 'Valor do aporte deve ser maior que zero';
  END IF;

  IF v_dep_date < DATE '1900-01-01' OR v_dep_date > DATE '2100-01-01' THEN
    RAISE EXCEPTION 'Data do aporte inválida (%)', v_dep_date;
  END IF;

  SELECT * INTO v_goal
  FROM public.goals
  WHERE id = p_goal_id AND user_id = v_user_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meta não encontrada, arquivada ou sem permissão de acesso';
  END IF;

  IF v_goal.type IS DISTINCT FROM 'financial' THEN
    RAISE EXCEPTION 'Aportes exigem meta classificada como financial (tipo atual: %)', COALESCE(v_goal.type, 'NULL');
  END IF;

  SELECT * INTO v_existing
  FROM public.goal_deposits
  WHERE id = p_movement_id
     OR (user_id = v_user_id AND client_request_id = p_movement_id)
  LIMIT 1;

  IF FOUND THEN
    IF v_existing.user_id <> v_user_id THEN
      RAISE EXCEPTION 'Conflito de identificador de movimentação' USING ERRCODE = '23505';
    END IF;
    IF v_existing.goal_id <> p_goal_id
       OR v_existing.amount <> v_dep_amount
       OR (v_has_explicit_date AND v_existing.deposit_date <> v_dep_date) THEN
      RAISE EXCEPTION 'Conflito de idempotência: identificador já utilizado com payload diferente'
        USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object(
      'already_processed', true,
      'goal', to_jsonb(v_goal),
      'deposit', to_jsonb(v_existing)
    );
  END IF;

  INSERT INTO public.goal_deposits (
    id, goal_id, user_id, amount, deposit_date, source, note, client_request_id
  )
  VALUES (
    p_movement_id,
    p_goal_id,
    v_user_id,
    v_dep_amount,
    v_dep_date,
    COALESCE(NULLIF(trim(p_source), ''), 'manual'),
    p_note,
    p_movement_id
  )
  RETURNING * INTO v_existing;

  v_new_amount := round(COALESCE(v_goal.current_amount, 0) + v_dep_amount, 2);
  v_is_completed := (COALESCE(v_goal.target_amount, 0) > 0 AND v_new_amount >= v_goal.target_amount);
  v_completed_at := CASE
    WHEN v_is_completed THEN COALESCE(v_goal.completed_at, now())
    ELSE NULL
  END;

  PERFORM set_config('tonu.goal_rpc_active', 'on', true);

  UPDATE public.goals
  SET current_amount = v_new_amount,
      completed = v_is_completed,
      completed_at = v_completed_at,
      updated_at = now()
  WHERE id = p_goal_id AND user_id = v_user_id
  RETURNING * INTO v_goal;

  PERFORM set_config('tonu.goal_rpc_active', 'off', true);

  SELECT EXISTS (
    SELECT 1 FROM public.goal_withdrawals
    WHERE goal_id = p_goal_id AND user_id = v_user_id AND withdrawal_date >= v_dep_date
  ) INTO v_has_later_withdrawals;

  IF v_has_later_withdrawals THEN
    PERFORM public._rebuild_goal_fifo_allocations(p_goal_id, v_user_id);
  END IF;

  RETURN jsonb_build_object(
    'already_processed', false,
    'fifo_rebuilt', v_has_later_withdrawals,
    'goal', to_jsonb(v_goal),
    'deposit', to_jsonb(v_existing)
  );
END;
$$;

-- 8B. register_goal_withdrawal
CREATE OR REPLACE FUNCTION public.register_goal_withdrawal(
  p_movement_id uuid,
  p_goal_id uuid,
  p_amount numeric,
  p_withdrawal_date date DEFAULT NULL,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_goal public.goals%ROWTYPE;
  v_existing public.goal_withdrawals%ROWTYPE;
  v_current numeric(12, 2);
  v_wd_amount numeric(12, 2);
  v_has_explicit_date boolean := (p_withdrawal_date IS NOT NULL);
  v_wd_date date := COALESCE(p_withdrawal_date, (timezone('America/Sao_Paulo', now()))::date);
  v_new_amount numeric(12, 2);
  v_is_completed boolean;
  v_completed_at timestamptz;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Usuário não autenticado';
  END IF;

  IF p_movement_id IS NULL THEN
    RAISE EXCEPTION 'Identificador idempotente (p_movement_id) é obrigatório';
  END IF;

  v_wd_amount := round(COALESCE(p_amount, 0), 2);
  IF v_wd_amount <= 0 THEN
    RAISE EXCEPTION 'Valor do resgate deve ser maior que zero';
  END IF;

  IF v_wd_date < DATE '1900-01-01' OR v_wd_date > DATE '2100-01-01' THEN
    RAISE EXCEPTION 'Data do resgate inválida (%)', v_wd_date;
  END IF;

  SELECT * INTO v_goal
  FROM public.goals
  WHERE id = p_goal_id AND user_id = v_user_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meta não encontrada, arquivada ou sem permissão de acesso';
  END IF;

  IF v_goal.type IS DISTINCT FROM 'financial' THEN
    RAISE EXCEPTION 'Resgates exigem meta classificada como financial (tipo atual: %)', COALESCE(v_goal.type, 'NULL');
  END IF;

  SELECT * INTO v_existing
  FROM public.goal_withdrawals
  WHERE id = p_movement_id
     OR (user_id = v_user_id AND client_request_id = p_movement_id)
  LIMIT 1;

  IF FOUND THEN
    IF v_existing.user_id <> v_user_id THEN
      RAISE EXCEPTION 'Conflito de identificador de movimentação' USING ERRCODE = '23505';
    END IF;
    IF v_existing.goal_id <> p_goal_id
       OR v_existing.amount <> v_wd_amount
       OR (v_has_explicit_date AND v_existing.withdrawal_date <> v_wd_date) THEN
      RAISE EXCEPTION 'Conflito de idempotência: identificador já utilizado com payload diferente'
        USING ERRCODE = '23505';
    END IF;
    RETURN jsonb_build_object(
      'already_processed', true,
      'goal', to_jsonb(v_goal),
      'withdrawal', to_jsonb(v_existing)
    );
  END IF;

  v_current := COALESCE(v_goal.current_amount, 0);
  IF v_wd_amount > v_current THEN
    RAISE EXCEPTION 'Saldo insuficiente na meta (disponível: %, solicitado: %)', v_current, v_wd_amount;
  END IF;

  INSERT INTO public.goal_withdrawals (
    id, goal_id, user_id, amount, withdrawal_date, reason, client_request_id
  )
  VALUES (
    p_movement_id,
    p_goal_id,
    v_user_id,
    v_wd_amount,
    v_wd_date,
    p_reason,
    p_movement_id
  )
  RETURNING * INTO v_existing;

  v_new_amount := round(v_current - v_wd_amount, 2);
  v_is_completed := (COALESCE(v_goal.target_amount, 0) > 0 AND v_new_amount >= v_goal.target_amount);
  v_completed_at := CASE
    WHEN v_is_completed THEN COALESCE(v_goal.completed_at, now())
    ELSE NULL
  END;

  PERFORM set_config('tonu.goal_rpc_active', 'on', true);

  UPDATE public.goals
  SET current_amount = v_new_amount,
      completed = v_is_completed,
      completed_at = v_completed_at,
      updated_at = now()
  WHERE id = p_goal_id AND user_id = v_user_id
  RETURNING * INTO v_goal;

  PERFORM set_config('tonu.goal_rpc_active', 'off', true);

  PERFORM public._rebuild_goal_fifo_allocations(p_goal_id, v_user_id);

  RETURN jsonb_build_object(
    'already_processed', false,
    'goal', to_jsonb(v_goal),
    'withdrawal', to_jsonb(v_existing)
  );
END;
$$;

-- 8C. remove_goal_deposit
CREATE OR REPLACE FUNCTION public.remove_goal_deposit(
  p_deposit_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_peek_goal_id uuid;
  v_peek_user_id uuid;
  v_dep public.goal_deposits%ROWTYPE;
  v_goal public.goals%ROWTYPE;
  v_allocated numeric(12, 2);
  v_current numeric(12, 2);
  v_new_amount numeric(12, 2);
  v_is_completed boolean;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Usuário não autenticado';
  END IF;

  IF p_deposit_id IS NULL THEN
    RAISE EXCEPTION 'Identificador do aporte é obrigatório';
  END IF;

  SELECT goal_id, user_id INTO v_peek_goal_id, v_peek_user_id
  FROM public.goal_deposits
  WHERE id = p_deposit_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('already_removed', true);
  END IF;

  IF v_peek_user_id <> v_user_id THEN
    RAISE EXCEPTION 'Sem permissão para excluir aporte de outro usuário';
  END IF;

  -- Ordem determinística de locks (sempre goals -> goal_deposits) para evitar deadlocks e race conditions
  SELECT * INTO v_goal
  FROM public.goals
  WHERE id = v_peek_goal_id AND user_id = v_user_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meta associada não encontrada, arquivada ou sem permissão de acesso';
  END IF;

  -- Re-fetch com FOR UPDATE já sob lock da meta pai
  SELECT * INTO v_dep
  FROM public.goal_deposits
  WHERE id = p_deposit_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('already_removed', true, 'goal', to_jsonb(v_goal));
  END IF;

  -- Autodefesa FIFO caso existam resgates sem alocações materializadas
  IF EXISTS (
    SELECT 1 FROM public.goal_withdrawals w
    WHERE w.goal_id = v_goal.id AND w.user_id = v_user_id
  ) AND NOT EXISTS (
    SELECT 1 FROM public.goal_withdrawal_allocations a
    WHERE a.goal_id = v_goal.id AND a.user_id = v_user_id
  ) THEN
    PERFORM public._rebuild_goal_fifo_allocations(v_goal.id, v_user_id);
  END IF;

  SELECT COALESCE(SUM(consumed_principal), 0) INTO v_allocated
  FROM public.goal_withdrawal_allocations
  WHERE deposit_id = p_deposit_id AND user_id = v_user_id;

  IF v_allocated > 0 THEN
    RAISE EXCEPTION 'Aporte possui R$ % já consumido(s) por resgates FIFO. Estorne os resgates dependentes antes de removê-lo.', v_allocated;
  END IF;

  v_current := COALESCE(v_goal.current_amount, 0);
  IF v_dep.amount > v_current THEN
    RAISE EXCEPTION 'Inconsistência contábil: o saldo atual da meta (R$ %) é menor que o valor do aporte (R$ %).', v_current, v_dep.amount;
  END IF;

  DELETE FROM public.goal_deposits
  WHERE id = p_deposit_id AND user_id = v_user_id
  RETURNING * INTO v_dep;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('already_removed', true, 'goal', to_jsonb(v_goal));
  END IF;

  v_new_amount := round(v_current - v_dep.amount, 2);
  v_is_completed := (COALESCE(v_goal.target_amount, 0) > 0 AND v_new_amount >= v_goal.target_amount);

  PERFORM set_config('tonu.goal_rpc_active', 'on', true);

  UPDATE public.goals
  SET current_amount = v_new_amount,
      completed = v_is_completed,
      completed_at = CASE WHEN v_is_completed THEN COALESCE(v_goal.completed_at, now()) ELSE NULL END,
      updated_at = now()
  WHERE id = v_goal.id AND user_id = v_user_id
  RETURNING * INTO v_goal;

  PERFORM set_config('tonu.goal_rpc_active', 'off', true);

  RETURN jsonb_build_object(
    'already_removed', false,
    'goal', to_jsonb(v_goal)
  );
END;
$$;

-- 8D. remove_goal_withdrawal
CREATE OR REPLACE FUNCTION public.remove_goal_withdrawal(
  p_withdrawal_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_peek_goal_id uuid;
  v_peek_user_id uuid;
  v_wd public.goal_withdrawals%ROWTYPE;
  v_goal public.goals%ROWTYPE;
  v_new_amount numeric(12, 2);
  v_is_completed boolean;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Usuário não autenticado';
  END IF;

  IF p_withdrawal_id IS NULL THEN
    RAISE EXCEPTION 'Identificador do resgate é obrigatório';
  END IF;

  SELECT goal_id, user_id INTO v_peek_goal_id, v_peek_user_id
  FROM public.goal_withdrawals
  WHERE id = p_withdrawal_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('already_removed', true);
  END IF;

  IF v_peek_user_id <> v_user_id THEN
    RAISE EXCEPTION 'Sem permissão para excluir resgate de outro usuário';
  END IF;

  SELECT * INTO v_goal
  FROM public.goals
  WHERE id = v_peek_goal_id AND user_id = v_user_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meta associada não encontrada, arquivada ou sem permissão de acesso';
  END IF;

  SELECT * INTO v_wd
  FROM public.goal_withdrawals
  WHERE id = p_withdrawal_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('already_removed', true, 'goal', to_jsonb(v_goal));
  END IF;

  DELETE FROM public.goal_withdrawals
  WHERE id = p_withdrawal_id AND user_id = v_user_id
  RETURNING * INTO v_wd;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('already_removed', true, 'goal', to_jsonb(v_goal));
  END IF;

  v_new_amount := round(COALESCE(v_goal.current_amount, 0) + v_wd.amount, 2);
  v_is_completed := (COALESCE(v_goal.target_amount, 0) > 0 AND v_new_amount >= v_goal.target_amount);

  PERFORM set_config('tonu.goal_rpc_active', 'on', true);

  UPDATE public.goals
  SET current_amount = v_new_amount,
      completed = v_is_completed,
      completed_at = CASE WHEN v_is_completed THEN COALESCE(v_goal.completed_at, now()) ELSE NULL END,
      updated_at = now()
  WHERE id = v_goal.id AND user_id = v_user_id
  RETURNING * INTO v_goal;

  PERFORM set_config('tonu.goal_rpc_active', 'off', true);

  PERFORM public._rebuild_goal_fifo_allocations(v_goal.id, v_user_id);

  RETURN jsonb_build_object(
    'already_removed', false,
    'fifo_rebuilt', true,
    'goal', to_jsonb(v_goal)
  );
END;
$$;

-- 8E. archive_goal
CREATE OR REPLACE FUNCTION public.archive_goal(
  p_goal_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_goal public.goals%ROWTYPE;
  v_deposits jsonb := '[]'::jsonb;
  v_withdrawals jsonb := '[]'::jsonb;
  v_allocations jsonb := '[]'::jsonb;
  v_yields jsonb := '[]'::jsonb;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Usuário não autenticado';
  END IF;

  SELECT * INTO v_goal
  FROM public.goals
  WHERE id = p_goal_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meta não encontrada ou sem permissão de acesso';
  END IF;

  IF v_goal.deleted_at IS NOT NULL THEN
    RETURN jsonb_build_object('already_archived', true, 'goal', to_jsonb(v_goal));
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(d) ORDER BY d.deposit_date, d.created_at), '[]'::jsonb)
  INTO v_deposits
  FROM public.goal_deposits d WHERE d.goal_id = v_goal.id AND d.user_id = v_user_id;

  SELECT COALESCE(jsonb_agg(to_jsonb(w) ORDER BY w.withdrawal_date, w.created_at), '[]'::jsonb)
  INTO v_withdrawals
  FROM public.goal_withdrawals w WHERE w.goal_id = v_goal.id AND w.user_id = v_user_id;

  SELECT COALESCE(jsonb_agg(to_jsonb(a) ORDER BY a.created_at, a.allocation_order), '[]'::jsonb)
  INTO v_allocations
  FROM public.goal_withdrawal_allocations a WHERE a.goal_id = v_goal.id AND a.user_id = v_user_id;

  IF to_regclass('public.goal_yields') IS NOT NULL THEN
    EXECUTE 'SELECT COALESCE(jsonb_agg(to_jsonb(y) ORDER BY y.reference_date, y.created_at), ''[]''::jsonb) FROM public.goal_yields y WHERE y.goal_id = $1 AND y.user_id = $2'
    INTO v_yields
    USING v_goal.id, v_user_id;
  END IF;

  UPDATE public.goals
  SET deleted_at = now(),
      updated_at = now()
  WHERE id = v_goal.id AND user_id = v_user_id
  RETURNING * INTO v_goal;

  INSERT INTO public.goal_history_archive (
    original_goal_id, user_id, goal_snapshot,
    deposits_snapshot, withdrawals_snapshot, allocations_snapshot, yields_snapshot,
    archived_reason
  )
  VALUES (
    v_goal.id, v_user_id, to_jsonb(v_goal),
    v_deposits, v_withdrawals, v_allocations, v_yields,
    'user_archived'
  );

  RETURN jsonb_build_object('already_archived', false, 'goal', to_jsonb(v_goal));
END;
$$;

REVOKE ALL ON FUNCTION public.register_goal_deposit(uuid, uuid, numeric, date, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.register_goal_withdrawal(uuid, uuid, numeric, date, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_goal_deposit(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.remove_goal_withdrawal(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.archive_goal(uuid) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.register_goal_deposit(uuid, uuid, numeric, date, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.register_goal_withdrawal(uuid, uuid, numeric, date, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_goal_deposit(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_goal_withdrawal(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.archive_goal(uuid) TO authenticated;

-- ============================================================================
-- 9. BACKFILL TRANSACIONAL E IDEMPOTENTE DO FIFO HISTÓRICO
--    Reconstrui goal_withdrawal_allocations para todas as metas com resgates
--    pré-existentes dentro da mesma transação. Qualquer inconsistência aborta
--    integralmente a migração.
-- ============================================================================
DO $$
DECLARE
  v_rec record;
  v_rebuilt_count integer := 0;
BEGIN
  FOR v_rec IN
    SELECT g.id, g.user_id
    FROM public.goals g
    WHERE EXISTS (
      SELECT 1
      FROM public.goal_withdrawals w
      WHERE w.goal_id = g.id AND w.user_id = g.user_id
    )
    ORDER BY g.created_at ASC, g.id ASC
    FOR UPDATE OF g
  LOOP
    PERFORM public._rebuild_goal_fifo_allocations(v_rec.id, v_rec.user_id);
    v_rebuilt_count := v_rebuilt_count + 1;
  END LOOP;

  RAISE NOTICE 'Backfill FIFO concluído com sucesso para % meta(s) com resgates históricos.', v_rebuilt_count;
END $$;

COMMIT;
