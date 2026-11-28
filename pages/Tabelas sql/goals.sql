-- ============================================================================
-- TONUCONTROLE — SCHEMA CANÔNICO DE REFERÊNCIA: MÓDULO METAS (V2)
-- Para bancos já existentes, aplicar a migração aditiva segura:
--   migrations/goals_v2_additive.sql
-- ============================================================================

create table public.goals (
  id uuid not null default gen_random_uuid (),
  user_id uuid not null,
  type text null default 'financial'::text,
  title text not null,
  category text null default 'other'::text,
  target_amount numeric(12, 2) not null default 0,
  current_amount numeric(12, 2) not null default 0,
  target_year integer null,
  postponed_to integer null,
  deadline date null,
  color text null default '#6C5CE7'::text,
  completed boolean null default false,
  completed_at timestamp with time zone null,
  cdi_percent numeric(5, 2) null default 100.00,
  milestones_fired jsonb null default '[]'::jsonb,
  created_at timestamp with time zone null default now(),
  updated_at timestamp with time zone null default now(),
  constraint goals_pkey primary key (id),
  constraint goals_user_id_fkey foreign KEY (user_id) references auth.users (id) on delete CASCADE,
  constraint goals_type_check check (type is null or type in ('financial', 'habit', 'project', 'dividends', 'wealth', 'net_worth'))
) TABLESPACE pg_default;

create index IF not exists goals_user_id_idx on public.goals using btree (user_id) TABLESPACE pg_default;
create index IF not exists goals_completed_idx on public.goals using btree (completed) TABLESPACE pg_default;
create index IF not exists idx_goals_user_type on public.goals using btree (user_id, type) TABLESPACE pg_default;
create index IF not exists idx_goals_user_target_year on public.goals using btree (user_id, target_year) TABLESPACE pg_default;

alter table public.goals enable row level security;
drop policy if exists "Usuários podem visualizar suas próprias metas" on public.goals;
create policy "Usuários podem visualizar suas próprias metas" on public.goals
  for select using (auth.uid() = user_id);
drop policy if exists "Usuários podem inserir suas próprias metas" on public.goals;
create policy "Usuários podem inserir suas próprias metas" on public.goals
  for insert with check (auth.uid() = user_id);
drop policy if exists "Usuários podem atualizar suas próprias metas" on public.goals;
create policy "Usuários podem atualizar suas próprias metas" on public.goals
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "Usuários podem excluir suas próprias metas" on public.goals;
create policy "Usuários podem excluir suas próprias metas" on public.goals
  for delete using (auth.uid() = user_id);

-- ============================================================================
-- TABELA: goal_deposits (Histórico imutável de aportes positivos na meta)
-- Mantida 100% compatível com o Mobile Aurora (apenas amount > 0)
-- ============================================================================
create table if not exists public.goal_deposits (
  id uuid not null default gen_random_uuid(),
  goal_id uuid not null references public.goals(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  amount numeric(12, 2) not null check (amount > 0),
  deposit_date date not null default current_date,
  source text null default 'manual'::text,
  note text null,
  client_request_id uuid null,
  created_at timestamp with time zone null default now(),
  constraint goal_deposits_pkey primary key (id)
) tablespace pg_default;

create index if not exists idx_goal_deposits_goal on public.goal_deposits (goal_id, deposit_date desc);
create index if not exists idx_goal_deposits_user on public.goal_deposits (user_id);
create unique index if not exists uq_goal_deposits_client_request
  on public.goal_deposits (user_id, client_request_id)
  where client_request_id is not null;

alter table public.goal_deposits enable row level security;
drop policy if exists "Usuários podem visualizar seus próprios aportes" on public.goal_deposits;
create policy "Usuários podem visualizar seus próprios aportes" on public.goal_deposits
  for select using (auth.uid() = user_id);
drop policy if exists "Usuários podem inserir seus próprios aportes" on public.goal_deposits;
create policy "Usuários podem inserir seus próprios aportes" on public.goal_deposits
  for insert with check (auth.uid() = user_id);
drop policy if exists "Usuários podem atualizar seus próprios aportes" on public.goal_deposits;
create policy "Usuários podem atualizar seus próprios aportes" on public.goal_deposits
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "Usuários podem excluir seus próprios aportes" on public.goal_deposits;
create policy "Usuários podem excluir seus próprios aportes" on public.goal_deposits
  for delete using (auth.uid() = user_id);

-- ============================================================================
-- TABELA: goal_withdrawals (Histórico auditável de resgates da meta)
-- ============================================================================
create table if not exists public.goal_withdrawals (
  id uuid not null default gen_random_uuid(),
  goal_id uuid not null references public.goals(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  amount numeric(12, 2) not null check (amount > 0),
  withdrawal_date date not null default current_date,
  reason text null,
  client_request_id uuid null,
  created_at timestamp with time zone null default now(),
  constraint goal_withdrawals_pkey primary key (id)
) tablespace pg_default;

create index if not exists idx_goal_withdrawals_goal on public.goal_withdrawals (goal_id, withdrawal_date desc);
create index if not exists idx_goal_withdrawals_user on public.goal_withdrawals (user_id);
create unique index if not exists uq_goal_withdrawals_client_request
  on public.goal_withdrawals (user_id, client_request_id)
  where client_request_id is not null;

alter table public.goal_withdrawals enable row level security;
drop policy if exists "Usuários podem visualizar seus próprios resgates" on public.goal_withdrawals;
create policy "Usuários podem visualizar seus próprios resgates" on public.goal_withdrawals
  for select using (auth.uid() = user_id);
drop policy if exists "Usuários podem inserir seus próprios resgates" on public.goal_withdrawals;
create policy "Usuários podem inserir seus próprios resgates" on public.goal_withdrawals
  for insert with check (auth.uid() = user_id);
drop policy if exists "Usuários podem atualizar seus próprios resgates" on public.goal_withdrawals;
create policy "Usuários podem atualizar seus próprios resgates" on public.goal_withdrawals
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "Usuários podem excluir seus próprios resgates" on public.goal_withdrawals;
create policy "Usuários podem excluir seus próprios resgates" on public.goal_withdrawals
  for delete using (auth.uid() = user_id);

-- ============================================================================
-- TABELA: goal_yields (Registro Diário/Periódico de Rendimentos por Aporte)
-- ============================================================================
create table if not exists public.goal_yields (
  id uuid not null default gen_random_uuid(),
  goal_id uuid not null references public.goals(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  deposit_id uuid null references public.goal_deposits(id) on delete set null,
  gross_yield numeric(12, 2) not null default 0,
  iof_tax numeric(12, 2) not null default 0,
  ir_tax numeric(12, 2) not null default 0,
  net_yield numeric(12, 2) not null default 0,
  reference_date date not null default current_date,
  created_at timestamp with time zone null default now(),
  constraint goal_yields_pkey primary key (id)
) tablespace pg_default;

create index if not exists idx_goal_yields_goal on public.goal_yields (goal_id, reference_date desc);
create index if not exists idx_goal_yields_user on public.goal_yields (user_id);

alter table public.goal_yields enable row level security;
drop policy if exists "Usuários podem gerenciar seus próprios rendimentos" on public.goal_yields;
create policy "Usuários podem gerenciar seus próprios rendimentos" on public.goal_yields
  for all using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ============================================================================
-- RPCs TRANSACIONAIS (ACID) E IDEMPOTENTES:
-- Ver definições completas em migrations/goals_v2_additive.sql (Seção 5):
--   - public.register_goal_deposit(uuid, uuid, numeric, date, text, text)
--   - public.register_goal_withdrawal(uuid, uuid, numeric, date, text)
--   - public.remove_goal_deposit(uuid)
--   - public.remove_goal_withdrawal(uuid)
-- ============================================================================