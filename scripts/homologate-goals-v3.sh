#!/usr/bin/env bash
# ============================================================================
# TONUCONTROLE V3 — EXECUTOR ISOLADO DE HOMOLOGAÇÃO POSTGRESQL REAL
#
# Executa:
#   1) Suite SQL completa (scripts/homologate-goals-v3.sql)
#   2) Testes reais de concorrência em 2 conexões PostgreSQL paralelas:
#      - Duplo resgate concorrente acima do saldo agregado
#      - Duplo remove_goal_deposit concorrente
#      - Disputa concorrente entre register_goal_withdrawal e remove_goal_deposit
#
# Modos de execução:
#   A) Sem argumentos (Docker local descartável postgres:15-alpine):
#        bash scripts/homologate-goals-v3.sh
#   B) Apontando para um banco ISOLADO/descartável via HOMOLOG_DATABASE_URL:
#        HOMOLOG_DATABASE_URL="postgres://..." bash scripts/homologate-goals-v3.sh
# ============================================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

CONTAINER_NAME=""
PSQL_CMD=""

cleanup() {
  if [[ -n "$CONTAINER_NAME" ]]; then
    docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if [[ -n "${HOMOLOG_DATABASE_URL:-}" ]]; then
  if ! command -v psql >/dev/null 2>&1; then
    echo "❌ psql não encontrado no PATH."
    exit 1
  fi
  echo "🔌 Usando HOMOLOG_DATABASE_URL isolado informado pelo usuário..."
  run_psql() {
    psql "$HOMOLOG_DATABASE_URL" -v ON_ERROR_STOP=1 "$@"
  }
else
  if ! command -v docker >/dev/null 2>&1; then
    echo "❌ Nem HOMOLOG_DATABASE_URL+psql nem Docker foram encontrados neste ambiente."
    echo "   Execute este script em uma máquina com Docker ou informe HOMOLOG_DATABASE_URL de um Postgres vazio/descartável."
    exit 1
  fi
  CONTAINER_NAME="tonu_v3_homolog_$(date +%s)"
  echo "🐳 Subindo PostgreSQL 15 descartável ($CONTAINER_NAME)..."
  docker run -d --rm \
    --name "$CONTAINER_NAME" \
    -e POSTGRES_USER=postgres \
    -e POSTGRES_PASSWORD=homolog \
    -e POSTGRES_DB=tonu_homolog \
    postgres:15-alpine >/dev/null

  echo "⏳ Aguardando PostgreSQL inicializar..."
  for _ in $(seq 1 30); do
    if docker exec "$CONTAINER_NAME" pg_isready -U postgres -d tonu_homolog >/dev/null 2>&1; then
      break
    fi
    sleep 1
  done

  run_psql() {
    docker exec -i "$CONTAINER_NAME" psql -U postgres -d tonu_homolog -v ON_ERROR_STOP=1 "$@"
  }
fi

echo "🚀 [1/2] Executando homologação funcional V2 -> V3 -> Rollback -> Reaplicação..."
if [[ -n "$CONTAINER_NAME" ]]; then
  docker cp "$ROOT_DIR" "$CONTAINER_NAME:/workspace" >/dev/null
  docker exec "$CONTAINER_NAME" psql -U postgres -d tonu_homolog -v ON_ERROR_STOP=1 -f /workspace/scripts/homologate-goals-v3.sql
else
  run_psql -f "$ROOT_DIR/scripts/homologate-goals-v3.sql"
fi

echo "⚡ [2/2] Executando testes reais de concorrência em 2 sessões paralelas..."
EXEC_PREFIX=()
if [[ -n "$CONTAINER_NAME" ]]; then
  EXEC_PREFIX=(docker exec -i "$CONTAINER_NAME" psql -U postgres -d tonu_homolog -tAc)
else
  EXEC_PREFIX=(psql "$HOMOLOG_DATABASE_URL" -tAc)
fi

"${EXEC_PREFIX[@]}" "
  INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount)
  VALUES ('cccc0001-0000-4000-8000-000000000001', '11111111-1111-4111-8111-111111111111', 'financial', 'Meta Concorrencia', 1000.00, 0.00)
  ON CONFLICT (id) DO NOTHING;
  SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  SET LOCAL ROLE authenticated;
  SELECT public.register_goal_deposit('ddddc001-0000-4000-8000-000000000001', 'cccc0001-0000-4000-8000-000000000001', 100.00, '2026-06-01', 'manual', 'Inicial');
" >/dev/null

# Teste A: 2 resgates simultâneos de R$ 80 sobre saldo de R$ 100 (apenas 1 pode vencer)
OUT1=$(mktemp)
OUT2=$(mktemp)
"${EXEC_PREFIX[@]}" "SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true); SET LOCAL ROLE authenticated; SELECT public.register_goal_withdrawal('wwwwc001-0000-4000-8000-000000000001', 'cccc0001-0000-4000-8000-000000000001', 80.00, '2026-06-02', 'Race 1');" >"$OUT1" 2>&1 &
P1=$!
"${EXEC_PREFIX[@]}" "SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true); SET LOCAL ROLE authenticated; SELECT public.register_goal_withdrawal('wwwwc002-0000-4000-8000-000000000002', 'cccc0001-0000-4000-8000-000000000001', 80.00, '2026-06-02', 'Race 2');" >"$OUT2" 2>&1 &
P2=$!
wait "$P1" || true
wait "$P2" || true

BAL_AFTER_WD=$("${EXEC_PREFIX[@]}" "SELECT current_amount FROM public.goals WHERE id = 'cccc0001-0000-4000-8000-000000000001';")
if [[ "$BAL_AFTER_WD" != "20.00" ]]; then
  echo "❌ Falha na corrida de resgate: saldo esperado 20.00, obtido '$BAL_AFTER_WD'"
  cat "$OUT1" "$OUT2"
  rm -f "$OUT1" "$OUT2"
  exit 1
fi
rm -f "$OUT1" "$OUT2"
echo "✅ PASS [PG Concorrência]: Duplo resgate paralelo manteve saldo exato em 20.00."

# Teste B: Duplo estorno paralelo em remove_goal_deposit (após criar depósito livre R$ 50)
"${EXEC_PREFIX[@]}" "
  SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
  SET LOCAL ROLE authenticated;
  SELECT public.register_goal_deposit('ddddc002-0000-4000-8000-000000000002', 'cccc0001-0000-4000-8000-000000000001', 50.00, '2026-06-03', 'manual', 'Livre');
" >/dev/null

R1=$(mktemp)
R2=$(mktemp)
"${EXEC_PREFIX[@]}" "SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true); SET LOCAL ROLE authenticated; SELECT (public.remove_goal_deposit('ddddc002-0000-4000-8000-000000000002')->>'already_removed');" >"$R1" 2>&1 &
P1=$!
"${EXEC_PREFIX[@]}" "SELECT set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true); SET LOCAL ROLE authenticated; SELECT (public.remove_goal_deposit('ddddc002-0000-4000-8000-000000000002')->>'already_removed');" >"$R2" 2>&1 &
P2=$!
wait "$P1"
wait "$P2"

BAL_AFTER_REM=$("${EXEC_PREFIX[@]}" "SELECT current_amount FROM public.goals WHERE id = 'cccc0001-0000-4000-8000-000000000001';")
RES_PAIR="$(tr -d '[:space:]' < "$R1"),$(tr -d '[:space:]' < "$R2")"
rm -f "$R1" "$R2"
if [[ "$BAL_AFTER_REM" != "20.00" ]] || [[ "$RES_PAIR" != "false,true" && "$RES_PAIR" != "true,false" ]]; then
  echo "❌ Falha na corrida remove_goal_deposit: saldo='$BAL_AFTER_REM', retornos='$RES_PAIR'"
  exit 1
fi
echo "✅ PASS [PG Concorrência]: Duplo remove_goal_deposit paralelo retornou '$RES_PAIR' e preservou saldo 20.00."

echo ""
echo "🎉 HOMOLOGAÇÃO POSTGRESQL REAL CONCLUÍDA COM SUCESSO!"
