-- ============================================================================
-- TONUCONTROLE — ROLLBACK COMPLETO E AUTOSSUFICIENTE DA MIGRAÇÃO V3 (METAS)
-- ATENÇÃO: NÃO EXECUTAR SEM NECESSIDADE COMPROVADA.
--
-- Este rollback restaura o estado funcional compatível com a V2 em uma única
-- transação atômica, garantindo convivência segura com clientes V2 e V3:
--   1. Remove objetos exclusivos da V3 (triggers V3, helper FIFO), preservando
--      uma ponte segura para archive_goal caso clientes V3/PWA em cache sigam ativos.
--   2. Reinstala integralmente as 4 RPCs da V2 (autossuficientes, sem depender de
--      _rebuild_goal_fifo_allocations, mantendo proteção deleted_at IS NULL).
--   3. Substitui FKs compostas por FKs simples válidas com ON DELETE CASCADE em
--      gwa_deposit_id_fkey (evita erro 23503 ao excluir aportes/metas na V2).
--   4. Restaura políticas RLS com escopo estrito TO authenticated (sem {public}),
--      mantendo deleted_at IS NULL para não ressuscitar metas arquivadas.
--   5. Restaura goals_type_check e DEFAULT 'financial', mantendo idx_goals_user_active,
--      goal_withdrawal_allocations, goal_history_archive e deleted_at intactos.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. REMOVER FUNÇÕES E TRIGGERS EXCLUSIVOS DA V3 (EXCETO PONTE archive_goal)
-- ============================================================================
DROP TRIGGER IF EXISTS trg_enforce_goal_write_integrity ON public.goals;
DROP FUNCTION IF EXISTS public.enforce_goal_write_integrity();
DROP TRIGGER IF EXISTS trg_archive_goal_before_delete ON public.goals;
DROP FUNCTION IF EXISTS public.archive_goal_before_delete();
DROP TRIGGER IF EXISTS trg_validate_goal_withdrawal_allocation ON public.goal_withdrawal_allocations;
DROP FUNCTION IF EXISTS public.validate_goal_withdrawal_allocation();
DROP FUNCTION IF EXISTS public._rebuild_goal_fifo_allocations(uuid, uuid);

-- ============================================================================
-- 2. SUBSTITUIR FKs COMPOSTAS POR FKs SIMPLES VÁLIDAS (ON DELETE CASCADE)
--    Alterar gwa_deposit_id_fkey de ON DELETE RESTRICT para ON DELETE CASCADE
--    impede erro 23503 caso o modo V2 exclua aportes ou metas fisicamente.
-- ============================================================================
DO $$
BEGIN
  IF to_regclass('public.goal_withdrawal_allocations') IS NOT NULL THEN
    ALTER TABLE public.goal_withdrawal_allocations
      DROP CONSTRAINT IF EXISTS gwa_deposit_goal_user_fkey,
      DROP CONSTRAINT IF EXISTS gwa_withdrawal_goal_user_fkey,
      DROP CONSTRAINT IF EXISTS gwa_goal_user_fkey,
      DROP CONSTRAINT IF EXISTS gwa_deposit_id_fkey,
      DROP CONSTRAINT IF EXISTS gwa_withdrawal_id_fkey,
      DROP CONSTRAINT IF EXISTS gwa_goal_id_fkey;

    ALTER TABLE public.goal_withdrawal_allocations
      ADD CONSTRAINT gwa_goal_id_fkey
      FOREIGN KEY (goal_id) REFERENCES public.goals(id) ON DELETE CASCADE;

    ALTER TABLE public.goal_withdrawal_allocations
      ADD CONSTRAINT gwa_withdrawal_id_fkey
      FOREIGN KEY (withdrawal_id) REFERENCES public.goal_withdrawals(id) ON DELETE CASCADE;

    ALTER TABLE public.goal_withdrawal_allocations
      ADD CONSTRAINT gwa_deposit_id_fkey
      FOREIGN KEY (deposit_id) REFERENCES public.goal_deposits(id) ON DELETE CASCADE;
  END IF;
END $$;

ALTER TABLE public.goal_deposits
  DROP CONSTRAINT IF EXISTS goal_deposits_goal_user_fkey,
  DROP CONSTRAINT IF EXISTS goal_deposits_id_goal_user_unique;

ALTER TABLE public.goal_withdrawals
  DROP CONSTRAINT IF EXISTS goal_withdrawals_goal_user_fkey,
  DROP CONSTRAINT IF EXISTS goal_withdrawals_id_goal_user_unique;

DO $$
BEGIN
  IF to_regclass('public.goal_yields') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.goal_yields DROP CONSTRAINT IF EXISTS goal_yields_goal_user_fkey';
  END IF;
END $$;

ALTER TABLE public.goals
  DROP CONSTRAINT IF EXISTS goals_id_user_id_unique;

-- ============================================================================
-- 3. RESTAURAR CONSTRAINT DE TIPO E DEFAULT DA V2 (MANTENDO idx_goals_user_active)
-- ============================================================================
ALTER TABLE public.goals
  DROP CONSTRAINT IF EXISTS goals_type_check;
ALTER TABLE public.goals
  ADD CONSTRAINT goals_type_check
  CHECK (type IS NULL OR type IN ('financial', 'habit', 'project', 'dividends', 'wealth', 'net_worth')) NOT VALID;

ALTER TABLE public.goals
  ALTER COLUMN type SET DEFAULT 'financial';

-- ============================================================================
-- 4. RESTAURAR POLÍTICAS RLS (TO authenticated) E PRIVILÉGIOS V2 SEM {public}
--    Mantém deleted_at IS NULL em public.goals para impedir ressurreição de
--    metas arquivadas durante ou após a janela V3.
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

REVOKE ALL ON TABLE public.goals FROM anon, PUBLIC;
REVOKE ALL ON TABLE public.goal_deposits FROM anon, PUBLIC;
REVOKE ALL ON TABLE public.goal_withdrawals FROM anon, PUBLIC;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.goals TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.goal_deposits TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.goal_withdrawals TO authenticated;

-- Políticas V2 em public.goals (TO authenticated + filtro deleted_at IS NULL)
CREATE POLICY goals_v2_select_own
  ON public.goals FOR SELECT TO authenticated
  USING (auth.uid() = user_id AND deleted_at IS NULL);
CREATE POLICY goals_v2_insert_own
  ON public.goals FOR INSERT TO authenticated
  WITH CHECK (auth.uid() = user_id AND deleted_at IS NULL);
CREATE POLICY goals_v2_update_own
  ON public.goals FOR UPDATE TO authenticated
  USING (auth.uid() = user_id AND deleted_at IS NULL)
  WITH CHECK (auth.uid() = user_id AND deleted_at IS NULL);
CREATE POLICY goals_v2_delete_own
  ON public.goals FOR DELETE TO authenticated
  USING (auth.uid() = user_id AND deleted_at IS NULL);

-- Políticas V2 em public.goal_deposits (TO authenticated)
CREATE POLICY goal_deposits_v2_select_own
  ON public.goal_deposits FOR SELECT TO authenticated
  USING (auth.uid() = user_id);
CREATE POLICY goal_deposits_v2_insert_own
  ON public.goal_deposits FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM public.goals g WHERE g.id = goal_id AND g.user_id = auth.uid() AND g.deleted_at IS NULL)
  );
CREATE POLICY goal_deposits_v2_update_own
  ON public.goal_deposits FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY goal_deposits_v2_delete_own
  ON public.goal_deposits FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- Políticas V2 em public.goal_withdrawals (TO authenticated)
CREATE POLICY goal_withdrawals_v2_select_own
  ON public.goal_withdrawals FOR SELECT TO authenticated
  USING (auth.uid() = user_id);
CREATE POLICY goal_withdrawals_v2_insert_own
  ON public.goal_withdrawals FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM public.goals g WHERE g.id = goal_id AND g.user_id = auth.uid() AND g.deleted_at IS NULL)
  );
CREATE POLICY goal_withdrawals_v2_update_own
  ON public.goal_withdrawals FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
CREATE POLICY goal_withdrawals_v2_delete_own
  ON public.goal_withdrawals FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- Políticas V2 em public.goal_yields (TO authenticated)
DO $$
BEGIN
  IF to_regclass('public.goal_yields') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.goal_yields ENABLE ROW LEVEL SECURITY';
    EXECUTE 'REVOKE ALL ON TABLE public.goal_yields FROM anon, PUBLIC';
    EXECUTE 'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.goal_yields TO authenticated';
    EXECUTE 'CREATE POLICY goal_yields_v2_select_own ON public.goal_yields FOR SELECT TO authenticated USING (auth.uid() = user_id)';
    EXECUTE 'CREATE POLICY goal_yields_v2_insert_own ON public.goal_yields FOR INSERT TO authenticated WITH CHECK (auth.uid() = user_id AND EXISTS (SELECT 1 FROM public.goals g WHERE g.id = goal_id AND g.user_id = auth.uid() AND g.deleted_at IS NULL))';
    EXECUTE 'CREATE POLICY goal_yields_v2_update_own ON public.goal_yields FOR UPDATE TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id)';
    EXECUTE 'CREATE POLICY goal_yields_v2_delete_own ON public.goal_yields FOR DELETE TO authenticated USING (auth.uid() = user_id)';
  END IF;
END $$;

-- Preserva acesso somente-leitura TO authenticated nas tabelas históricas V3
DO $$
BEGIN
  IF to_regclass('public.goal_withdrawal_allocations') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.goal_withdrawal_allocations ENABLE ROW LEVEL SECURITY';
    EXECUTE 'REVOKE ALL ON TABLE public.goal_withdrawal_allocations FROM anon, PUBLIC, authenticated';
    EXECUTE 'GRANT SELECT ON TABLE public.goal_withdrawal_allocations TO authenticated';
    EXECUTE 'CREATE POLICY gwa_rollback_select_own ON public.goal_withdrawal_allocations FOR SELECT TO authenticated USING (auth.uid() = user_id)';
  END IF;

  IF to_regclass('public.goal_history_archive') IS NOT NULL THEN
    EXECUTE 'ALTER TABLE public.goal_history_archive ENABLE ROW LEVEL SECURITY';
    EXECUTE 'REVOKE ALL ON TABLE public.goal_history_archive FROM anon, PUBLIC, authenticated';
    EXECUTE 'GRANT SELECT ON TABLE public.goal_history_archive TO authenticated';
    EXECUTE 'CREATE POLICY gha_rollback_select_own ON public.goal_history_archive FOR SELECT TO authenticated USING (auth.uid() = user_id)';
  END IF;
END $$;

-- ============================================================================
-- 5. REINSTALAR AS 4 RPCs AUTOSSUFICIENTES DA V2 + PONTE DE COMPATIBILIDADE
--    archive_goal (impede quebra de frontends V3 ou PWAs em cache)
-- ============================================================================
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
SECURITY INVOKER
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
  WHERE id = p_movement_id OR (user_id = v_user_id AND client_request_id = p_movement_id)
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
    RETURN jsonb_build_object('already_processed', true, 'goal', to_jsonb(v_goal), 'deposit', to_jsonb(v_existing));
  END IF;

  INSERT INTO public.goal_deposits (id, goal_id, user_id, amount, deposit_date, source, note, client_request_id)
  VALUES (p_movement_id, p_goal_id, v_user_id, v_dep_amount, v_dep_date, COALESCE(NULLIF(trim(p_source), ''), 'manual'), p_note, p_movement_id)
  RETURNING * INTO v_existing;

  v_new_amount := round(COALESCE(v_goal.current_amount, 0) + v_dep_amount, 2);
  v_is_completed := (COALESCE(v_goal.target_amount, 0) > 0 AND v_new_amount >= v_goal.target_amount);
  v_completed_at := CASE WHEN v_is_completed THEN COALESCE(v_goal.completed_at, now()) ELSE NULL END;

  UPDATE public.goals
  SET current_amount = v_new_amount, completed = v_is_completed, completed_at = v_completed_at, updated_at = now()
  WHERE id = p_goal_id AND user_id = v_user_id
  RETURNING * INTO v_goal;

  RETURN jsonb_build_object('already_processed', false, 'goal', to_jsonb(v_goal), 'deposit', to_jsonb(v_existing));
END;
$$;

CREATE OR REPLACE FUNCTION public.register_goal_withdrawal(
  p_movement_id uuid,
  p_goal_id uuid,
  p_amount numeric,
  p_withdrawal_date date DEFAULT NULL,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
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
  WHERE id = p_movement_id OR (user_id = v_user_id AND client_request_id = p_movement_id)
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
    RETURN jsonb_build_object('already_processed', true, 'goal', to_jsonb(v_goal), 'withdrawal', to_jsonb(v_existing));
  END IF;

  v_current := COALESCE(v_goal.current_amount, 0);
  IF v_wd_amount > v_current THEN
    RAISE EXCEPTION 'Saldo insuficiente na meta (disponível: %, solicitado: %)', v_current, v_wd_amount;
  END IF;

  INSERT INTO public.goal_withdrawals (id, goal_id, user_id, amount, withdrawal_date, reason, client_request_id)
  VALUES (p_movement_id, p_goal_id, v_user_id, v_wd_amount, v_wd_date, p_reason, p_movement_id)
  RETURNING * INTO v_existing;

  v_new_amount := round(v_current - v_wd_amount, 2);
  v_is_completed := (COALESCE(v_goal.target_amount, 0) > 0 AND v_new_amount >= v_goal.target_amount);
  v_completed_at := CASE WHEN v_is_completed THEN COALESCE(v_goal.completed_at, now()) ELSE NULL END;

  UPDATE public.goals
  SET current_amount = v_new_amount, completed = v_is_completed, completed_at = v_completed_at, updated_at = now()
  WHERE id = p_goal_id AND user_id = v_user_id
  RETURNING * INTO v_goal;

  RETURN jsonb_build_object('already_processed', false, 'goal', to_jsonb(v_goal), 'withdrawal', to_jsonb(v_existing));
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_goal_deposit(
  p_deposit_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_peek_goal_id uuid;
  v_peek_user_id uuid;
  v_dep public.goal_deposits%ROWTYPE;
  v_goal public.goals%ROWTYPE;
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

  SELECT * INTO v_goal
  FROM public.goals
  WHERE id = v_peek_goal_id AND user_id = v_user_id AND deleted_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meta associada não encontrada, arquivada ou sem permissão de acesso';
  END IF;

  SELECT * INTO v_dep
  FROM public.goal_deposits
  WHERE id = p_deposit_id AND user_id = v_user_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('already_removed', true, 'goal', to_jsonb(v_goal));
  END IF;

  IF v_dep.amount > COALESCE(v_goal.current_amount, 0) THEN
    RAISE EXCEPTION 'Saldo atual insuficiente para estornar o aporte';
  END IF;

  DELETE FROM public.goal_deposits WHERE id = p_deposit_id AND user_id = v_user_id RETURNING * INTO v_dep;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('already_removed', true, 'goal', to_jsonb(v_goal));
  END IF;

  v_new_amount := round(COALESCE(v_goal.current_amount, 0) - v_dep.amount, 2);
  v_is_completed := (COALESCE(v_goal.target_amount, 0) > 0 AND v_new_amount >= v_goal.target_amount);

  UPDATE public.goals
  SET current_amount = v_new_amount, completed = v_is_completed,
      completed_at = CASE WHEN v_is_completed THEN COALESCE(v_goal.completed_at, now()) ELSE NULL END,
      updated_at = now()
  WHERE id = v_goal.id AND user_id = v_user_id
  RETURNING * INTO v_goal;

  RETURN jsonb_build_object('already_removed', false, 'goal', to_jsonb(v_goal));
END;
$$;

CREATE OR REPLACE FUNCTION public.remove_goal_withdrawal(
  p_withdrawal_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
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

  DELETE FROM public.goal_withdrawals WHERE id = p_withdrawal_id AND user_id = v_user_id RETURNING * INTO v_wd;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('already_removed', true, 'goal', to_jsonb(v_goal));
  END IF;

  v_new_amount := round(COALESCE(v_goal.current_amount, 0) + v_wd.amount, 2);
  v_is_completed := (COALESCE(v_goal.target_amount, 0) > 0 AND v_new_amount >= v_goal.target_amount);

  UPDATE public.goals
  SET current_amount = v_new_amount, completed = v_is_completed,
      completed_at = CASE WHEN v_is_completed THEN COALESCE(v_goal.completed_at, now()) ELSE NULL END,
      updated_at = now()
  WHERE id = v_goal.id AND user_id = v_user_id
  RETURNING * INTO v_goal;

  RETURN jsonb_build_object('already_removed', false, 'goal', to_jsonb(v_goal));
END;
$$;

-- Ponte de compatibilidade para clientes V3/PWA ativos ou em cache:
-- Em vez de remover abruptamente archive_goal(uuid) com DROP FUNCTION (o que
-- quebraria Desktop/Mobile V3 durante janela de rollback), mantém arquivamento
-- lógico seguro via deleted_at = now() sem depender de triggers/FIFO V3.
-- Só remova manualmente com DROP FUNCTION AFTER confirmar 100% de rollback
-- do frontend e limpeza de caches de Service Worker.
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

  UPDATE public.goals
  SET deleted_at = now(),
      updated_at = now()
  WHERE id = v_goal.id AND user_id = v_user_id
  RETURNING * INTO v_goal;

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

-- OBS DE PRESERVAÇÃO DE DADOS:
-- As tabelas public.goal_withdrawal_allocations e public.goal_history_archive e a
-- coluna deleted_at não são removidas com DROP para preservar histórico caso já
-- tenha havido gravações após a implantação.

COMMIT;
