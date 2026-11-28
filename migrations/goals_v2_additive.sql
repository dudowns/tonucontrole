-- ============================================================================
-- TONUCONTROLE — MIGRAÇÃO SQL ADITIVA E SEGURA: MÓULO METAS (V2)
-- Objetivo:
--   1. Evoluir public.goals sem classificar indevidamente metas antigas
--      (regras específicas primeiro; casos ambíguos permanecem type IS NULL).
--   2. Preservar public.goal_deposits estritamente positiva (amount > 0) e
--      100% compatível com o Mobile Aurora, adicionando idempotência explícita.
--   3. Criar public.goal_withdrawals para trilha auditável de resgates.
--   4. Criar RPCs transacionais (ACID) com lock FOR UPDATE e idempotência.
--
-- IMPORTANTE:
--   - Script 100% aditivo e idempotente. NÃO remove tabelas, colunas ou dados.
--   - NÃO executar em produção sem revisão e aprovação explícita.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. EVOLUÇÃO ADITIVA DE public.goals (SEM DEFAULT FORÇADO NAS LINHAS ANTIGAS)
-- ============================================================================
ALTER TABLE public.goals
  ADD COLUMN IF NOT EXISTS type text NULL,
  ADD COLUMN IF NOT EXISTS category text NULL,
  ADD COLUMN IF NOT EXISTS target_year integer NULL,
  ADD COLUMN IF NOT EXISTS completed_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS postponed_to integer NULL,
  ADD COLUMN IF NOT EXISTS cdi_percent numeric(5, 2) NULL,
  ADD COLUMN IF NOT EXISTS milestones_fired jsonb NULL;

-- Backfill conservador: atua SOMENTE onde type IS NULL.
-- Prioridade: regras mais específicas e sem conflito primeiro;
-- qualquer registro ambíguo permanece com type IS NULL para revisão segura.

-- 1A. Proventos inequívocos (título explícito E sem aportes/resgates manuais)
UPDATE public.goals g
SET type = 'dividends'
WHERE g.type IS NULL
  AND g.title ~* '\y(dividendo|dividendos|provento|proventos|renda passiva)\y'
  AND NOT EXISTS (SELECT 1 FROM public.goal_deposits d WHERE d.goal_id = g.id)
  AND (
    to_regclass('public.goal_withdrawals') IS NULL
    OR NOT EXISTS (SELECT 1 FROM public.goal_withdrawals w WHERE w.goal_id = g.id)
  );

-- 1B. Patrimônio/Custódia inequívoco (título explícito E sem aportes/resgates manuais)
UPDATE public.goals g
SET type = 'wealth'
WHERE g.type IS NULL
  AND g.title ~* '\y(patrim[oô]nio|net worth|cust[oó]dia)\y'
  AND NOT EXISTS (SELECT 1 FROM public.goal_deposits d WHERE d.goal_id = g.id)
  AND (
    to_regclass('public.goal_withdrawals') IS NULL
    OR NOT EXISTS (SELECT 1 FROM public.goal_withdrawals w WHERE w.goal_id = g.id)
  );

-- 1C. Hábitos / Projetos binários SOMENTE quando corroborados pelo título E sem depósitos
-- OBS: metas com target_amount = 1 sem palavras-chave explícitas NÃO são classificadas
-- automaticamente como 'habit', pois podem ser metas financeiras de R$ 1,00 -> ficam NULL.
UPDATE public.goals g
SET type = CASE
    WHEN g.title ~* '\y(h[aá]bito|h[aá]bitos|checklist|rotina|di[aá]rio)\y' THEN 'habit'
    ELSE 'project'
  END
WHERE g.type IS NULL
  AND g.target_amount = 1
  AND g.current_amount IN (0, 1)
  AND g.title ~* '\y(h[aá]bito|h[aá]bitos|checklist|rotina|di[aá]rio|projeto|projetos|tarefa)\y'
  AND NOT EXISTS (SELECT 1 FROM public.goal_deposits d WHERE d.goal_id = g.id);

-- 1D. Metas com aportes em goal_deposits E sem sinais conflitantes de não-financeiro -> 'financial'
-- Se houver título de proventos/patrimônio/hábito + depósito simultâneo, permanece NULL para revisão.
UPDATE public.goals g
SET type = 'financial'
WHERE g.type IS NULL
  AND EXISTS (SELECT 1 FROM public.goal_deposits d WHERE d.goal_id = g.id)
  AND g.title !~* '\y(dividendo|dividendos|provento|proventos|renda passiva|patrim[oô]nio|net worth|cust[oó]dia|h[aá]bito|h[aá]bitos|checklist|projeto|projetos)\y';

-- 1E. Metas com alvo monetário > 1 e sem palavras-chave não financeiras -> 'financial'
-- Casos com target_amount <= 1 ou ambíguos permanecem intencionalmente como type IS NULL.
UPDATE public.goals g
SET type = 'financial'
WHERE g.type IS NULL
  AND g.target_amount > 1
  AND g.title !~* '\y(dividendo|dividendos|provento|proventos|renda passiva|patrim[oô]nio|net worth|cust[oó]dia|h[aá]bito|h[aá]bitos|checklist|projeto|projetos)\y';

-- Backfill auxiliar seguro apenas onde NULL (cdi_percent somente em metas financeiras)
UPDATE public.goals
SET cdi_percent = 100.00
WHERE cdi_percent IS NULL
  AND type = 'financial';

UPDATE public.goals
SET milestones_fired = '[]'::jsonb
WHERE milestones_fired IS NULL;

UPDATE public.goals
SET completed_at = COALESCE(updated_at, created_at, now())
WHERE completed = true
  AND completed_at IS NULL;

UPDATE public.goals
SET target_year = EXTRACT(YEAR FROM deadline)::integer
WHERE target_year IS NULL
  AND deadline IS NOT NULL
  AND title !~* '(longo prazo|reserva de emerg[eê]ncia|aposentadoria)';

UPDATE public.goals
SET category = CASE
    WHEN title ~* '(reserva|emerg[eê]ncia|seguran[cç]a)' THEN 'emergency'
    WHEN title ~* '(viagem|f[eé]rias|praia|euro|d[oó]lar|passagem)' THEN 'travel'
    WHEN title ~* '(carro|moto|ve[ií]culo|cnh|auto)' THEN 'vehicle'
    WHEN title ~* '(port[aã]o|casa|ap[eê]|apartamento|im[oó]vel|reforma|obra)' THEN 'home'
    WHEN title ~* '(curso|faculdade|p[oó]s|estudo|livro|mba)' THEN 'education'
    WHEN title ~* '(invest|a[cç][aã]o|fii|aposentadoria|renda passiva|patrim[oô]nio|dividendo)' THEN 'investment'
    WHEN title ~* '(celular|iphone|macbook|notebook|compra|tv)' THEN 'purchase'
    ELSE 'other'
END
WHERE category IS NULL;

-- Somente APÓS o backfill, define os defaults para NOVAS inserções
-- (em PostgreSQL, SET DEFAULT não altera linhas existentes que ficaram NULL).
ALTER TABLE public.goals
  ALTER COLUMN type SET DEFAULT 'financial',
  ALTER COLUMN category SET DEFAULT 'other',
  ALTER COLUMN cdi_percent SET DEFAULT 100.00,
  ALTER COLUMN milestones_fired SET DEFAULT '[]'::jsonb;

-- Constraint de domínio permitindo NULL para registros legados em revisão
ALTER TABLE public.goals
  DROP CONSTRAINT IF EXISTS goals_type_check;
ALTER TABLE public.goals
  ADD CONSTRAINT goals_type_check
  CHECK (type IS NULL OR type IN ('financial', 'habit', 'project', 'dividends', 'wealth', 'net_worth')) NOT VALID;

CREATE INDEX IF NOT EXISTS idx_goals_user_type ON public.goals (user_id, type);
CREATE INDEX IF NOT EXISTS idx_goals_user_target_year ON public.goals (user_id, target_year);

-- ============================================================================
-- 2. EVOLUÇÃO ADITIVA DE public.goal_deposits (COMPATÍVEL COM MOBILE AURORA)
-- ============================================================================
ALTER TABLE public.goal_deposits
  ADD COLUMN IF NOT EXISTS note text NULL,
  ADD COLUMN IF NOT EXISTS source text NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS client_request_id uuid NULL;

-- Garante unicidade do identificador idempotente de movimentação sem quebrar Mobile Aurora
-- (Mobile não envia client_request_id -> permanece NULL e fora do índice parcial)
CREATE UNIQUE INDEX IF NOT EXISTS uq_goal_deposits_client_request
  ON public.goal_deposits (user_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

ALTER TABLE public.goal_deposits
  DROP CONSTRAINT IF EXISTS goal_deposits_amount_positive_check;
ALTER TABLE public.goal_deposits
  ADD CONSTRAINT goal_deposits_amount_positive_check
  CHECK (amount > 0) NOT VALID;

-- ============================================================================
-- 3. NOVA TABELA ADITIVA: public.goal_withdrawals (RESGATES AUDITÁVEIS)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.goal_withdrawals (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  goal_id uuid NOT NULL REFERENCES public.goals(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  amount numeric(12, 2) NOT NULL CHECK (amount > 0),
  withdrawal_date date NOT NULL DEFAULT current_date,
  reason text NULL,
  client_request_id uuid NULL,
  created_at timestamptz NULL DEFAULT now(),
  CONSTRAINT goal_withdrawals_pkey PRIMARY KEY (id)
);

-- Caso a tabela já exista de tentativa prévia, garante a coluna de idempotência
ALTER TABLE public.goal_withdrawals
  ADD COLUMN IF NOT EXISTS client_request_id uuid NULL;

CREATE INDEX IF NOT EXISTS idx_goal_withdrawals_goal ON public.goal_withdrawals (goal_id, withdrawal_date DESC);
CREATE INDEX IF NOT EXISTS idx_goal_withdrawals_user ON public.goal_withdrawals (user_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_goal_withdrawals_client_request
  ON public.goal_withdrawals (user_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

-- ============================================================================
-- 4. RLS COMPLETA (SELECT / INSERT / UPDATE COM WITH CHECK / DELETE)
-- ============================================================================
ALTER TABLE public.goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goal_deposits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goal_withdrawals ENABLE ROW LEVEL SECURITY;

-- Reforço explícito de UPDATE com WITH CHECK em public.goals (alinhado a rls_update_with_check.sql)
DROP POLICY IF EXISTS "Usuários podem atualizar suas próprias metas" ON public.goals;
CREATE POLICY "Usuários podem atualizar suas próprias metas"
  ON public.goals FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- Políticas explícitas por comando em public.goal_deposits
DROP POLICY IF EXISTS "Usuários podem gerenciar seus próprios aportes" ON public.goal_deposits;
DROP POLICY IF EXISTS "Usuários podem visualizar seus próprios aportes" ON public.goal_deposits;
CREATE POLICY "Usuários podem visualizar seus próprios aportes"
  ON public.goal_deposits FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Usuários podem inserir seus próprios aportes" ON public.goal_deposits;
CREATE POLICY "Usuários podem inserir seus próprios aportes"
  ON public.goal_deposits FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Usuários podem atualizar seus próprios aportes" ON public.goal_deposits;
CREATE POLICY "Usuários podem atualizar seus próprios aportes"
  ON public.goal_deposits FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Usuários podem excluir seus próprios aportes" ON public.goal_deposits;
CREATE POLICY "Usuários podem excluir seus próprios aportes"
  ON public.goal_deposits FOR DELETE
  USING (auth.uid() = user_id);

-- Políticas explícitas por comando em public.goal_withdrawals
DROP POLICY IF EXISTS "Usuários podem visualizar seus próprios resgates" ON public.goal_withdrawals;
CREATE POLICY "Usuários podem visualizar seus próprios resgates"
  ON public.goal_withdrawals FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Usuários podem inserir seus próprios resgates" ON public.goal_withdrawals;
CREATE POLICY "Usuários podem inserir seus próprios resgates"
  ON public.goal_withdrawals FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Usuários podem atualizar seus próprios resgates" ON public.goal_withdrawals;
CREATE POLICY "Usuários podem atualizar seus próprios resgates"
  ON public.goal_withdrawals FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Usuários podem excluir seus próprios resgates" ON public.goal_withdrawals;
CREATE POLICY "Usuários podem excluir seus próprios resgates"
  ON public.goal_withdrawals FOR DELETE
  USING (auth.uid() = user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.goal_withdrawals TO authenticated;
GRANT ALL ON TABLE public.goal_withdrawals TO postgres, service_role;

-- ============================================================================
-- 5. RPCs TRANSACIONAIS (ACID) E IDEMPOTENTES
--    - SECURITY INVOKER + SET search_path = public, pg_temp
--    - Verificação explícita de auth.uid() e propriedade da meta
--    - Lock exclusivo FOR UPDATE na meta antes da checagem de idempotência/saldo
-- ============================================================================

-- 5A. Registrar aporte em uma única transação atômica e idempotente
CREATE OR REPLACE FUNCTION public.register_goal_deposit(
  p_movement_id uuid,
  p_goal_id uuid,
  p_amount numeric,
  p_deposit_date date DEFAULT current_date,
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
  v_existing_user uuid;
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

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Valor do aporte deve ser maior que zero';
  END IF;

  -- Lock exclusivo na linha da meta: serializa requisições simultâneas na mesma meta
  SELECT * INTO v_goal
  FROM public.goals
  WHERE id = p_goal_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meta não encontrada ou sem permissão de acesso';
  END IF;

  IF v_goal.type IS DISTINCT FROM 'financial' THEN
    RAISE EXCEPTION 'Aportes CDI exigem meta classificada como financial (tipo atual: %)', COALESCE(v_goal.type, 'NULL');
  END IF;

  -- Idempotência dentro do lock: verifica PK e client_request_id
  SELECT user_id INTO v_existing_user
  FROM public.goal_deposits
  WHERE id = p_movement_id
     OR (user_id = v_user_id AND client_request_id = p_movement_id)
  LIMIT 1;

  IF FOUND THEN
    IF v_existing_user <> v_user_id THEN
      RAISE EXCEPTION 'Conflito de identificador de movimentação';
    END IF;
    RETURN jsonb_build_object(
      'already_processed', true,
      'goal', to_jsonb(v_goal)
    );
  END IF;

  INSERT INTO public.goal_deposits (id, goal_id, user_id, amount, deposit_date, source, note, client_request_id)
  VALUES (
    p_movement_id,
    p_goal_id,
    v_user_id,
    round(p_amount, 2),
    COALESCE(p_deposit_date, current_date),
    COALESCE(NULLIF(trim(p_source), ''), 'manual'),
    p_note,
    p_movement_id
  );

  v_new_amount := round(COALESCE(v_goal.current_amount, 0) + round(p_amount, 2), 2);
  v_is_completed := (COALESCE(v_goal.target_amount, 0) > 0 AND v_new_amount >= v_goal.target_amount);
  v_completed_at := CASE
    WHEN v_is_completed THEN COALESCE(v_goal.completed_at, now())
    ELSE NULL
  END;

  UPDATE public.goals
  SET current_amount = v_new_amount,
      completed = v_is_completed,
      completed_at = v_completed_at,
      updated_at = now()
  WHERE id = p_goal_id AND user_id = v_user_id
  RETURNING * INTO v_goal;

  RETURN jsonb_build_object(
    'already_processed', false,
    'goal', to_jsonb(v_goal)
  );
END;
$$;

-- 5B. Registrar resgate em uma única transação atômica, com checagem de saldo e idempotência
CREATE OR REPLACE FUNCTION public.register_goal_withdrawal(
  p_movement_id uuid,
  p_goal_id uuid,
  p_amount numeric,
  p_withdrawal_date date DEFAULT current_date,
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
  v_existing_user uuid;
  v_current numeric(12, 2);
  v_wd_amount numeric(12, 2);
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

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Valor do resgate deve ser maior que zero';
  END IF;

  SELECT * INTO v_goal
  FROM public.goals
  WHERE id = p_goal_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meta não encontrada ou sem permissão de acesso';
  END IF;

  IF v_goal.type IS DISTINCT FROM 'financial' THEN
    RAISE EXCEPTION 'Resgates exigem meta classificada como financial (tipo atual: %)', COALESCE(v_goal.type, 'NULL');
  END IF;

  -- Idempotência dentro do lock
  SELECT user_id INTO v_existing_user
  FROM public.goal_withdrawals
  WHERE id = p_movement_id
     OR (user_id = v_user_id AND client_request_id = p_movement_id)
  LIMIT 1;

  IF FOUND THEN
    IF v_existing_user <> v_user_id THEN
      RAISE EXCEPTION 'Conflito de identificador de movimentação';
    END IF;
    RETURN jsonb_build_object(
      'already_processed', true,
      'goal', to_jsonb(v_goal)
    );
  END IF;

  v_current := COALESCE(v_goal.current_amount, 0);
  v_wd_amount := round(p_amount, 2);
  IF v_wd_amount > v_current THEN
    RAISE EXCEPTION 'Saldo insuficiente na meta (disponível: %, solicitado: %)', v_current, v_wd_amount;
  END IF;

  INSERT INTO public.goal_withdrawals (id, goal_id, user_id, amount, withdrawal_date, reason, client_request_id)
  VALUES (
    p_movement_id,
    p_goal_id,
    v_user_id,
    v_wd_amount,
    COALESCE(p_withdrawal_date, current_date),
    p_reason,
    p_movement_id
  );

  v_new_amount := GREATEST(0, round(v_current - v_wd_amount, 2));
  v_is_completed := (COALESCE(v_goal.target_amount, 0) > 0 AND v_new_amount >= v_goal.target_amount);
  v_completed_at := CASE
    WHEN v_is_completed THEN COALESCE(v_goal.completed_at, now())
    ELSE NULL
  END;

  UPDATE public.goals
  SET current_amount = v_new_amount,
      completed = v_is_completed,
      completed_at = v_completed_at,
      updated_at = now()
  WHERE id = p_goal_id AND user_id = v_user_id
  RETURNING * INTO v_goal;

  RETURN jsonb_build_object(
    'already_processed', false,
    'goal', to_jsonb(v_goal)
  );
END;
$$;

-- 5C. Remover aporte em transação atômica com lock na meta ANTES do DELETE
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

  SELECT * INTO v_dep
  FROM public.goal_deposits
  WHERE id = p_deposit_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('already_removed', true);
  END IF;

  IF v_dep.user_id <> v_user_id THEN
    RAISE EXCEPTION 'Sem permissão para excluir aporte de outro usuário';
  END IF;

  -- Lock na meta ANTES do DELETE garante serialização contra exclusões simultâneas
  SELECT * INTO v_goal
  FROM public.goals
  WHERE id = v_dep.goal_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meta associada não encontrada ou sem permissão de acesso';
  END IF;

  DELETE FROM public.goal_deposits
  WHERE id = p_deposit_id AND user_id = v_user_id
  RETURNING * INTO v_dep;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'already_removed', true,
      'goal', to_jsonb(v_goal)
    );
  END IF;

  v_new_amount := GREATEST(0, round(COALESCE(v_goal.current_amount, 0) - v_dep.amount, 2));
  v_is_completed := (COALESCE(v_goal.target_amount, 0) > 0 AND v_new_amount >= v_goal.target_amount);

  UPDATE public.goals
  SET current_amount = v_new_amount,
      completed = v_is_completed,
      completed_at = CASE WHEN v_is_completed THEN COALESCE(v_goal.completed_at, now()) ELSE NULL END,
      updated_at = now()
  WHERE id = v_goal.id AND user_id = v_user_id
  RETURNING * INTO v_goal;

  RETURN jsonb_build_object(
    'already_removed', false,
    'goal', to_jsonb(v_goal)
  );
END;
$$;

-- 5D. Remover resgate em transação atômica (estorno de resgate lançado por engano)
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

  SELECT * INTO v_wd
  FROM public.goal_withdrawals
  WHERE id = p_withdrawal_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('already_removed', true);
  END IF;

  IF v_wd.user_id <> v_user_id THEN
    RAISE EXCEPTION 'Sem permissão para excluir resgate de outro usuário';
  END IF;

  SELECT * INTO v_goal
  FROM public.goals
  WHERE id = v_wd.goal_id AND user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meta associada não encontrada ou sem permissão de acesso';
  END IF;

  DELETE FROM public.goal_withdrawals
  WHERE id = p_withdrawal_id AND user_id = v_user_id
  RETURNING * INTO v_wd;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'already_removed', true,
      'goal', to_jsonb(v_goal)
    );
  END IF;

  v_new_amount := round(COALESCE(v_goal.current_amount, 0) + v_wd.amount, 2);
  v_is_completed := (COALESCE(v_goal.target_amount, 0) > 0 AND v_new_amount >= v_goal.target_amount);

  UPDATE public.goals
  SET current_amount = v_new_amount,
      completed = v_is_completed,
      completed_at = CASE WHEN v_is_completed THEN COALESCE(v_goal.completed_at, now()) ELSE NULL END,
      updated_at = now()
  WHERE id = v_goal.id AND user_id = v_user_id
  RETURNING * INTO v_goal;

  RETURN jsonb_build_object(
    'already_removed', false,
    'goal', to_jsonb(v_goal)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_goal_deposit(uuid, uuid, numeric, date, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.register_goal_withdrawal(uuid, uuid, numeric, date, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.remove_goal_deposit(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.remove_goal_withdrawal(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.register_goal_deposit(uuid, uuid, numeric, date, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.register_goal_withdrawal(uuid, uuid, numeric, date, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_goal_deposit(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.remove_goal_withdrawal(uuid) TO authenticated;

COMMIT;

-- ============================================================================
-- 6. QUERIES DE AUDITORIA DE INTEGRIDADE (SOMENTE LEITURA PÓS-MIGRAÇÃO)
-- ============================================================================
-- A. Verificar metas que permaneceram ambíguas (type IS NULL) para revisão manual:
-- SELECT id, user_id, title, target_amount, current_amount, deadline, created_at
-- FROM public.goals WHERE type IS NULL ORDER BY created_at DESC;
--
-- B. Verificar discrepâncias históricas entre saldo da meta e movimentações:
-- SELECT
--   g.id,
--   g.title,
--   g.type,
--   g.current_amount,
--   COALESCE(d.sum_dep, 0) AS total_deposits,
--   COALESCE(w.sum_wd, 0) AS total_withdrawals,
--   g.current_amount - (COALESCE(d.sum_dep, 0) - COALESCE(w.sum_wd, 0)) AS reconciliation_delta
-- FROM public.goals g
-- LEFT JOIN (SELECT goal_id, SUM(amount) AS sum_dep FROM public.goal_deposits GROUP BY goal_id) d ON d.goal_id = g.id
-- LEFT JOIN (SELECT goal_id, SUM(amount) AS sum_wd FROM public.goal_withdrawals GROUP BY goal_id) w ON w.goal_id = g.id
-- WHERE g.type = 'financial'
--   AND abs(g.current_amount - (COALESCE(d.sum_dep, 0) - COALESCE(w.sum_wd, 0))) > 0.01;

-- ============================================================================
-- 7. PLANO DE ROLLBACK SEGURO (SOMENTE SE NECESSÁRIO REVERTER OBJETOS NOVOS)
-- ============================================================================
-- Remover RPCs, índices novos e defaults sem apagar dados históricos existentes:
-- BEGIN;
--   DROP FUNCTION IF EXISTS public.register_goal_deposit(uuid, uuid, numeric, date, text, text);
--   DROP FUNCTION IF EXISTS public.register_goal_withdrawal(uuid, uuid, numeric, date, text);
--   DROP FUNCTION IF EXISTS public.remove_goal_deposit(uuid);
--   DROP FUNCTION IF EXISTS public.remove_goal_withdrawal(uuid);
--   ALTER TABLE public.goals ALTER COLUMN type DROP DEFAULT;
--   ALTER TABLE public.goals DROP CONSTRAINT IF EXISTS goals_type_check;
--   ALTER TABLE public.goal_deposits DROP CONSTRAINT IF EXISTS goal_deposits_amount_positive_check;
--   DROP INDEX IF EXISTS public.uq_goal_deposits_client_request;
--   -- OBS: NÃO executar DROP TABLE public.goal_withdrawals caso já existam resgates
--   -- gravados após a implantação, para preservar a trilha financeira auditável.
-- COMMIT;
