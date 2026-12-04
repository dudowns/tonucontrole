-- ============================================================================
-- TONUCONTROLE — MIGRAÇÃO ADITIVA: CAIXA RESERVA NO PERFIL DO USUÁRIO
-- Permite sincronizar o Caixa Reserva entre Desktop e Mobile mantendo RLS.
-- ============================================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS reserve_data jsonb NULL DEFAULT '{"balance":0,"updatedAt":null,"history":[]}'::jsonb;
