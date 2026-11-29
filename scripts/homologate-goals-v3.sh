#!/usr/bin/env bash
# ============================================================================
# TONUCONTROLE V3 — EXECUTOR ISOLADO DE HOMOLOGAÇÃO POSTGRESQL REAL
#
# Executa em ambiente descartável/isolado:
#   1) Roteiro completo V2 -> V3 -> Rollback -> Reaplicação (homologate-goals-v3.sql)
#   2) 4 cenários reais de concorrência/falha em sessões PostgreSQL independentes
#      com barreira determinística FOR UPDATE:
#      A. Dois resgates simultâneos na mesma meta
#      B. Remoção simultânea de aporte e resgate na mesma meta
#      C. Duas operações simultâneas com o mesmo UUID de idempotência
#      D. Repetição de operação após falha/ROLLBACK de conexão
#
# Uso seguro:
#   Modo A (recomendado, 100% isolado via Docker):
#     bash scripts/homologate-goals-v3.sh
#   Modo B (banco externo explicitamente vazio/descartável):
#     HOMOLOG_CONFIRM_ISOLATED=yes HOMOLOG_DATABASE_URL="postgres://..." bash scripts/homologate-goals-v3.sh
# ============================================================================

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

CONTAINER_NAME=""
TMP_DIR="$(mktemp -d)"

cleanup() {
  rm -rf "$TMP_DIR" >/dev/null 2>&1 || true
  if [[ -n "$CONTAINER_NAME" ]]; then
    docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

if [[ -n "${HOMOLOG_DATABASE_URL:-}" ]]; then
  if [[ "${HOMOLOG_CONFIRM_ISOLATED:-}" != "yes" ]]; then
    echo "❌ Segurança: ao usar HOMOLOG_DATABASE_URL, defina HOMOLOG_CONFIRM_ISOLATED=yes confirmando que o banco é isolado e vazio."
    exit 1
  fi
  if [[ "$HOMOLOG_DATABASE_URL" =~ (prod|production|supabase\.co|pooler\.supabase\.com|rds\.amazonaws\.com) ]] && [[ "${HOMOLOG_ALLOW_REMOTE_HOST:-}" != "yes" ]]; then
    echo "❌ Bloqueado: HOMOLOG_DATABASE_URL aponta para possível host remoto/produção. Use um container local ou banco de homologação dedicado."
    exit 1
  fi
  if ! command -v psql >/dev/null 2>&1; then
    echo "❌ psql não encontrado no PATH."
    exit 1
  fi

  echo "🔌 Verificando isolamento de HOMOLOG_DATABASE_URL..."
  EXISTING_TABLES="$(psql "$HOMOLOG_DATABASE_URL" -v ON_ERROR_STOP=1 -tAc "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE';" | tr -d '[:space:]')"
  if [[ "$EXISTING_TABLES" != "0" ]]; then
    echo "❌ Abortado: o schema public já contém $EXISTING_TABLES tabela(s). Banco não é vazio/isolado."
    exit 1
  fi

  run_psql_file() {
    psql -X "$HOMOLOG_DATABASE_URL" -v ON_ERROR_STOP=1 -f "$1"
  }
  run_psql_cmd() {
    psql -X "$HOMOLOG_DATABASE_URL" -v ON_ERROR_STOP=1 -tAc "$1"
  }
else
  if ! command -v docker >/dev/null 2>&1; then
    echo "❌ Nem HOMOLOG_DATABASE_URL+psql nem Docker foram encontrados neste ambiente."
    echo "   Execute em uma máquina com Docker ou informe HOMOLOG_CONFIRM_ISOLATED=yes HOMOLOG_DATABASE_URL=\"...\" de um banco vazio."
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
  READY=0
  for _ in $(seq 1 30); do
    if docker exec "$CONTAINER_NAME" pg_isready -U postgres -d tonu_homolog >/dev/null 2>&1; then
      READY=1
      break
    fi
    sleep 1
  done
  if [[ "$READY" != "1" ]]; then
    echo "❌ PostgreSQL descartável não ficou pronto no tempo esperado."
    exit 1
  fi

  # Copia apenas os arquivos SQL necessários (jamais .env, credenciais ou node_modules)
  docker exec "$CONTAINER_NAME" mkdir -p /workspace/migrations /workspace/scripts "/workspace/pages/Tabelas sql"
  docker cp "$ROOT_DIR/pages/Tabelas sql/goals.sql" "$CONTAINER_NAME:/workspace/pages/Tabelas sql/goals.sql" >/dev/null
  docker cp "$ROOT_DIR/migrations/goals_v2_additive.sql" "$CONTAINER_NAME:/workspace/migrations/goals_v2_additive.sql" >/dev/null
  docker cp "$ROOT_DIR/migrations/goals_v3_hardening.sql" "$CONTAINER_NAME:/workspace/migrations/goals_v3_hardening.sql" >/dev/null
  docker cp "$ROOT_DIR/migrations/goals_v3_rollback.sql" "$CONTAINER_NAME:/workspace/migrations/goals_v3_rollback.sql" >/dev/null
  docker cp "$ROOT_DIR/scripts/homologate-goals-v3.sql" "$CONTAINER_NAME:/workspace/scripts/homologate-goals-v3.sql" >/dev/null

  run_psql_file() {
    docker exec -w /workspace "$CONTAINER_NAME" psql -X -U postgres -d tonu_homolog -v ON_ERROR_STOP=1 -f "/workspace/$1"
  }
  run_psql_cmd() {
    docker exec -w /workspace "$CONTAINER_NAME" psql -X -U postgres -d tonu_homolog -v ON_ERROR_STOP=1 -tAc "$1"
  }
fi

echo "🚀 [1/2] Executando homologação funcional V2 -> V3 -> Rollback -> Reaplicação..."
if [[ -n "${HOMOLOG_DATABASE_URL:-}" ]]; then
  run_psql_file "$ROOT_DIR/scripts/homologate-goals-v3.sql"
else
  run_psql_file "scripts/homologate-goals-v3.sql"
fi

echo "⚡ [2/2] Executando testes reais de concorrência em sessões PostgreSQL independentes..."
GOAL_C="cccc0001-0000-4000-8000-000000000001"
USER_A="11111111-1111-4111-8111-111111111111"

run_psql_cmd "
  BEGIN;
  INSERT INTO public.goals (id, user_id, type, title, target_amount, current_amount)
  VALUES ('$GOAL_C', '$USER_A', 'financial', 'Meta Concorrencia', 1000.00, 0.00)
  ON CONFLICT (id) DO NOTHING;
  SET LOCAL \"request.jwt.claim.sub\" = '$USER_A';
  SET LOCAL ROLE authenticated;
  SELECT public.register_goal_deposit('ddddc001-0000-4000-8000-000000000001', '$GOAL_C', 100.00, '2026-06-01', 'manual', 'Inicial');
  COMMIT;
" >/dev/null

# Cenário A: Dois resgates simultâneos de R$ 80 sobre R$ 100 com barreira FOR UPDATE
run_psql_cmd "BEGIN; SELECT 1 FROM public.goals WHERE id = '$GOAL_C' FOR UPDATE; SELECT pg_sleep(0.45); COMMIT;" >/dev/null 2>&1 &
BARRIER_PID=$!
sleep 0.1
run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT public.register_goal_withdrawal('wwwwc001-0000-4000-8000-000000000001', '$GOAL_C', 80.00, '2026-06-02', 'Race 1'); COMMIT;" >"$TMP_DIR/wd1.out" 2>&1 &
P1=$!
run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT public.register_goal_withdrawal('wwwwc002-0000-4000-8000-000000000002', '$GOAL_C', 80.00, '2026-06-02', 'Race 2'); COMMIT;" >"$TMP_DIR/wd2.out" 2>&1 &
P2=$!
wait "$BARRIER_PID"
wait "$P1" || true
wait "$P2" || true

BAL_A="$(run_psql_cmd "SELECT current_amount FROM public.goals WHERE id = '$GOAL_C';" | tr -d '[:space:]')"
if [[ "$BAL_A" != "20.00" ]]; then
  echo "❌ Falha Cenário A (dois resgates simultâneos): saldo esperado 20.00, obtido '$BAL_A'"
  cat "$TMP_DIR/wd1.out" "$TMP_DIR/wd2.out"
  exit 1
fi
echo "✅ PASS [PG Concorrência A]: Dois resgates simultâneos mantiveram saldo 20.00."

# Cenário B: Remoção simultânea de aporte (consumido) e resgate na mesma meta (zero deadlock)
run_psql_cmd "BEGIN; SELECT 1 FROM public.goals WHERE id = '$GOAL_C' FOR UPDATE; SELECT pg_sleep(0.45); COMMIT;" >/dev/null 2>&1 &
BARRIER_PID=$!
sleep 0.1
run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT public.remove_goal_deposit('ddddc001-0000-4000-8000-000000000001'); COMMIT;" >"$TMP_DIR/rem_dep.out" 2>&1 &
P1=$!
run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT public.remove_goal_withdrawal('wwwwc001-0000-4000-8000-000000000001'); COMMIT;" >"$TMP_DIR/rem_wd.out" 2>&1 &
P2=$!
wait "$BARRIER_PID"
wait "$P1" || true
wait "$P2" || true

if grep -qi "deadlock detected" "$TMP_DIR/rem_dep.out" "$TMP_DIR/rem_wd.out"; then
  echo "❌ Falha Cenário B: deadlock detectado entre remove_goal_deposit e remove_goal_withdrawal"
  cat "$TMP_DIR/rem_dep.out" "$TMP_DIR/rem_wd.out"
  exit 1
fi
BAL_B="$(run_psql_cmd "SELECT current_amount FROM public.goals WHERE id = '$GOAL_C';" | tr -d '[:space:]')"
if [[ "$BAL_B" != "0.00" && "$BAL_B" != "100.00" ]]; then
  echo "❌ Falha Cenário B: saldo inconsistente '$BAL_B'"
  exit 1
fi
echo "✅ PASS [PG Concorrência B]: Remoção simultânea de aporte e resgate sem deadlock (saldo=$BAL_B)."

# Cenário C: Duas sessões simultâneas com o MESMO UUID de idempotência
SAME_UUID="ddddc009-0000-4000-8000-000000000009"
BASE_BAL="$(run_psql_cmd "SELECT current_amount FROM public.goals WHERE id = '$GOAL_C';" | tr -d '[:space:]')"
run_psql_cmd "BEGIN; SELECT 1 FROM public.goals WHERE id = '$GOAL_C' FOR UPDATE; SELECT pg_sleep(0.45); COMMIT;" >/dev/null 2>&1 &
BARRIER_PID=$!
sleep 0.1
run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.register_goal_deposit('$SAME_UUID', '$GOAL_C', 75.00, '2026-06-05', 'manual', 'Idem Race')->>'already_processed'); COMMIT;" >"$TMP_DIR/id1.out" 2>"$TMP_DIR/id1.err" &
P1=$!
run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.register_goal_deposit('$SAME_UUID', '$GOAL_C', 75.00, '2026-06-05', 'manual', 'Idem Race')->>'already_processed'); COMMIT;" >"$TMP_DIR/id2.out" 2>"$TMP_DIR/id2.err" &
P2=$!
wait "$BARRIER_PID"
wait "$P1"
wait "$P2"

ID_PAIR="$(tr -d '[:space:]' < "$TMP_DIR/id1.out"),$(tr -d '[:space:]' < "$TMP_DIR/id2.out")"
EXPECTED_C="$(awk "BEGIN { printf \"%.2f\", $BASE_BAL + 75.00 }")"
BAL_C="$(run_psql_cmd "SELECT current_amount FROM public.goals WHERE id = '$GOAL_C';" | tr -d '[:space:]')"
if [[ "$BAL_C" != "$EXPECTED_C" ]] || [[ "$ID_PAIR" != "false,true" && "$ID_PAIR" != "true,false" ]]; then
  echo "❌ Falha Cenário C (mesmo UUID paralelo): esperado saldo=$EXPECTED_C e par false/true; obtido saldo=$BAL_C e par=$ID_PAIR"
  cat "$TMP_DIR/id1.err" "$TMP_DIR/id2.err"
  exit 1
fi
echo "✅ PASS [PG Concorrência C]: Mesmo UUID simultâneo creditou apenas uma vez ($ID_PAIR, saldo=$BAL_C)."

# Cenário D: Repetição após falha/ROLLBACK de conexão + retry pós-commit
RETRY_UUID="ddddc010-0000-4000-8000-000000000010"
run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT public.register_goal_deposit('$RETRY_UUID', '$GOAL_C', 25.00, '2026-06-06', 'manual', 'Abortada'); ROLLBACK;" >/dev/null
AFTER_ABORT="$(run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.register_goal_deposit('$RETRY_UUID', '$GOAL_C', 25.00, '2026-06-06', 'manual', 'Retry Pós-Queda')->>'already_processed'); COMMIT;" | tr -d '[:space:]')"
AFTER_COMMIT="$(run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.register_goal_deposit('$RETRY_UUID', '$GOAL_C', 25.00, '2026-06-06', 'manual', 'Retry Pós-Commit')->>'already_processed'); COMMIT;" | tr -d '[:space:]')"
if [[ "$AFTER_ABORT" != "false" || "$AFTER_COMMIT" != "true" ]]; then
  echo "❌ Falha Cenário D (retry pós-falha): esperado false/true, obtido $AFTER_ABORT/$AFTER_COMMIT"
  exit 1
fi
echo "✅ PASS [PG Concorrência D]: Retry após ROLLBACK e retry pós-commit consistentes ($AFTER_ABORT -> $AFTER_COMMIT)."

echo ""
echo "🎉 HOMOLOGAÇÃO POSTGRESQL REAL (FUNCIONAL + CONCORRÊNCIA MVCC) CONCLUÍDA COM SUCESSO!"
