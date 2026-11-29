#!/usr/bin/env bash
# ============================================================================
# TONUCONTROLE V3 — EXECUTOR ISOLADO DE HOMOLOGAÇÃO POSTGRESQL REAL
#
# Modo padrão recomendado:
#   Container Docker descartável (postgres:15-alpine) 100% isolado:
#     bash scripts/homologate-goals-v3.sh
#
# Modo alternativo (PostgreSQL local estritamente loopback e descartável):
#   HOMOLOG_CONFIRM_ISOLATED=yes \
#   HOMOLOG_LOCAL_DB_NAME="tonu_homolog" \
#   HOMOLOG_DATABASE_URL="postgres://user:pass@localhost:5432/tonu_homolog" \
#   bash scripts/homologate-goals-v3.sh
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

if [[ -n "${HOMOLOG_ALLOW_REMOTE_HOST:-}" ]]; then
  echo "❌ Bloqueado: HOMOLOG_ALLOW_REMOTE_HOST não é permitido. Conexões remotas são estritamente proibidas na homologação."
  exit 1
fi

validate_local_homolog_url() {
  local raw_url="$1"
  node -e '
    const raw = process.argv[1] || "";
    const lower = raw.toLowerCase();
    const forbidden = ["supabase", "pooler", "rds.amazonaws", "neon.tech", "render.com", "railway", "cloudsql", "production", ".prod."];
    if (forbidden.some((tok) => lower.includes(tok))) {
      console.error("FORBIDDEN_KEYWORD");
      process.exit(2);
    }
    let u;
    try {
      u = new URL(raw);
    } catch {
      console.error("INVALID_URI");
      process.exit(2);
    }
    if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") {
      console.error("INVALID_PROTOCOL:" + u.protocol);
      process.exit(2);
    }
    const host = (u.hostname || "").toLowerCase();
    const allowedHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
    if (!allowedHosts.has(host)) {
      console.error("NON_LOOPBACK_HOST:" + host);
      process.exit(2);
    }
    if (u.port) {
      const p = Number(u.port);
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        console.error("INVALID_PORT:" + u.port);
        process.exit(2);
      }
    }
    const dbName = decodeURIComponent((u.pathname || "").replace(/^\/+/, ""));
    const deniedDbs = new Set(["", "postgres", "template0", "template1", "prod", "production", "main", "app", "tonucontrole", "defaultdb"]);
    if (deniedDbs.has(dbName.toLowerCase()) || !/^(tonu_homolog|homolog_[a-z0-9_]+|[a-z0-9_]+_homolog(_[a-z0-9_]+)?)$/i.test(dbName)) {
      console.error("INVALID_DB_NAME:" + dbName);
      process.exit(2);
    }
    const safePort = u.port || "5432";
    process.stdout.write(`${host}\t${safePort}\t${dbName}`);
  ' "$raw_url"
}

if [[ -n "${HOMOLOG_DATABASE_URL:-}" ]]; then
  if [[ "${HOMOLOG_CONFIRM_ISOLATED:-}" != "yes" ]] || [[ -z "${HOMOLOG_LOCAL_DB_NAME:-}" ]]; then
    echo "❌ Segurança: para PostgreSQL local externo, defina HOMOLOG_CONFIRM_ISOLATED=yes e HOMOLOG_LOCAL_DB_NAME=<nome_do_banco_homolog>."
    echo "   Recomendado: execute sem HOMOLOG_DATABASE_URL para usar container Docker postgres:15-alpine descartável."
    exit 1
  fi

  PARSED_META="$(validate_local_homolog_url "$HOMOLOG_DATABASE_URL")" || {
    echo "❌ Bloqueado: HOMOLOG_DATABASE_URL rejeitada pelas travas de protocolo/host loopback/porta/banco de homologação (nenhuma credencial exibida)."
    exit 1
  }
  IFS=$'\t' read -r SAFE_HOST SAFE_PORT SAFE_DB <<< "$PARSED_META"

  if [[ "$HOMOLOG_LOCAL_DB_NAME" != "$SAFE_DB" ]]; then
    echo "❌ Bloqueado: HOMOLOG_LOCAL_DB_NAME não corresponde ao banco de destino ($SAFE_DB)."
    exit 1
  fi

  if ! command -v psql >/dev/null 2>&1; then
    echo "❌ psql não encontrado no PATH."
    exit 1
  fi

  echo "🔌 Verificando isolamento estrito do alvo local postgres://${SAFE_HOST}:${SAFE_PORT}/${SAFE_DB}..."
  ISOLATION_CHECK="$(psql -X "$HOMOLOG_DATABASE_URL" -v ON_ERROR_STOP=1 -tAc "
    SELECT
      current_database() || '|' ||
      CASE
        WHEN inet_server_addr() IS NULL THEN 'socket'
        WHEN inet_server_addr() <<= inet '127.0.0.0/8' OR inet_server_addr() <<= inet '::1/128' THEN 'loopback'
        ELSE 'remote:' || host(inet_server_addr())
      END || '|' ||
      (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public') || '|' ||
      (SELECT COUNT(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public') || '|' ||
      (SELECT COUNT(*) FROM pg_roles WHERE rolname IN ('supabase_admin', 'supabase_auth_admin', 'supabase_storage_admin')) || '|' ||
      COALESCE((SELECT CASE WHEN to_regclass('auth.users') IS NULL THEN 0 ELSE (SELECT COUNT(*) FROM auth.users) END), 0);
  " | tr -d '[:space:]')"

  IFS='|' read -r DB_ACTUAL ADDR_CLASS PUB_OBJS PUB_FUNCS SUPA_ROLES AUTH_USERS_CNT <<< "$ISOLATION_CHECK"
  if [[ "$DB_ACTUAL" != "$SAFE_DB" ]] \
     || [[ "$ADDR_CLASS" != "socket" && "$ADDR_CLASS" != "loopback" ]] \
     || [[ "$PUB_OBJS" != "0" ]] \
     || [[ "$PUB_FUNCS" != "0" ]] \
     || [[ "$SUPA_ROLES" != "0" ]] \
     || [[ "$AUTH_USERS_CNT" != "0" ]]; then
    echo "❌ Abortado: banco destino não comprovadamente isolado/descartável (db=$DB_ACTUAL addr=$ADDR_CLASS pub_objs=$PUB_OBJS pub_funcs=$PUB_FUNCS supa_roles=$SUPA_ROLES auth_users=$AUTH_USERS_CNT)."
    exit 1
  fi

  run_psql_file() {
    psql -X "$HOMOLOG_DATABASE_URL" -v ON_ERROR_STOP=1 -f "$1"
  }
  run_psql_cmd() {
    printf '%s\n' "$1" | psql -X "$HOMOLOG_DATABASE_URL" -v ON_ERROR_STOP=1 -qtA
  }
else
  if ! command -v docker >/dev/null 2>&1; then
    echo "❌ Nem Docker (padrão recomendado) nem PostgreSQL local loopback validado foram encontrados neste ambiente."
    echo "   Execute em uma máquina com Docker para rodar postgres:15-alpine descartável."
    exit 1
  fi

  CONTAINER_NAME="tonu_v3_homolog_$$_$(date +%s)"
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

  # Copia apenas os 5 arquivos SQL necessários (jamais .env, credenciais ou node_modules)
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
    printf '%s\n' "$1" | docker exec -i -w /workspace "$CONTAINER_NAME" psql -X -U postgres -d tonu_homolog -v ON_ERROR_STOP=1 -qtA
  }
fi

echo "🚀 [1/2] Executando homologação funcional V2 -> V3 -> Rollback -> Reaplicação -> Idempotência..."
if [[ -n "${HOMOLOG_DATABASE_URL:-}" ]]; then
  run_psql_file "$ROOT_DIR/scripts/homologate-goals-v3.sql"
else
  run_psql_file "scripts/homologate-goals-v3.sql"
fi

echo "⚡ [2/2] Executando testes reais de concorrência MVCC em sessões PostgreSQL independentes..."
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

start_lock_barrier() {
  local goal_id="$1"
  local race_tag="$2"
  local err_file="$3"
  run_psql_cmd "
    BEGIN;
    SELECT 1 FROM public.goals WHERE id = '$goal_id' FOR UPDATE;
    DO \$sync\$
    DECLARE
      i integer;
    BEGIN
      FOR i IN 1..80 LOOP
        EXIT WHEN (
          SELECT COUNT(*)
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND (query LIKE '%${race_tag}%' OR query = '<insufficient privilege>')
        ) >= 2;
        PERFORM pg_sleep(0.05);
      END LOOP;
    END \$sync\$;
    COMMIT;
  " >/dev/null 2>"$err_file" &
  BARRIER_PID=$!

  local armed=0
  for _ in $(seq 1 50); do
    local lock_cnt
    lock_cnt="$(run_psql_cmd "
      SELECT COUNT(*)
      FROM pg_locks l
      JOIN pg_stat_activity a ON a.pid = l.pid
      WHERE l.relation = 'public.goals'::regclass
        AND l.mode = 'RowShareLock'
        AND a.datname = current_database()
        AND a.pid <> pg_backend_pid()
        AND a.state = 'active';
    " 2>/dev/null || echo "0")"
    if [[ "${lock_cnt:-0}" -ge 1 ]]; then
      armed=1
      break
    fi
    sleep 0.05
  done
  if [[ "$armed" != "1" ]]; then
    echo "❌ Falha ao armar barreira de lock FOR UPDATE ($race_tag)."
    cat "$err_file" || true
    exit 1
  fi
}

# ----------------------------------------------------------------------------
# Cenário A: Dois resgates simultâneos de R$ 80 sobre R$ 100 com barreira FOR UPDATE
# Resultado obrigatório: 1 sessão sai com RC=0, 1 sessão sai com RC!=0 por saldo
# insuficiente (sem deadlock/outros erros), saldo final = 20.00, 1 resgate, 80.00 alocado.
# ----------------------------------------------------------------------------
start_lock_barrier "$GOAL_C" "RACE_A" "$TMP_DIR/barrier_a.err"
run_psql_cmd "/*RACE_A*/ BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.register_goal_withdrawal('wwwwc001-0000-4000-8000-000000000001', '$GOAL_C', 80.00, '2026-06-02', 'Race 1')->>'already_processed'); COMMIT;" >"$TMP_DIR/wd1.out" 2>"$TMP_DIR/wd1.err" &
P1=$!
run_psql_cmd "/*RACE_A*/ BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.register_goal_withdrawal('wwwwc002-0000-4000-8000-000000000002', '$GOAL_C', 80.00, '2026-06-02', 'Race 2')->>'already_processed'); COMMIT;" >"$TMP_DIR/wd2.out" 2>"$TMP_DIR/wd2.err" &
P2=$!

BARRIER_RC=0; wait "$BARRIER_PID" || BARRIER_RC=$?
RC1=0; wait "$P1" || RC1=$?
RC2=0; wait "$P2" || RC2=$?

if [[ "$BARRIER_RC" -ne 0 ]]; then
  echo "❌ Falha Cenário A: erro na sessão de barreira (RC=$BARRIER_RC)"
  cat "$TMP_DIR/barrier_a.err"
  exit 1
fi

if grep -qi "deadlock detected" "$TMP_DIR/wd1.err" "$TMP_DIR/wd2.err"; then
  echo "❌ Falha Cenário A: deadlock detectado"
  cat "$TMP_DIR/wd1.err" "$TMP_DIR/wd2.err"
  exit 1
fi

if [[ "$RC1" -eq 0 && "$RC2" -ne 0 ]]; then
  WIN_OUT="$(tr -d '[:space:]' < "$TMP_DIR/wd1.out")"
  LOSE_ERR_FILE="$TMP_DIR/wd2.err"
elif [[ "$RC2" -eq 0 && "$RC1" -ne 0 ]]; then
  WIN_OUT="$(tr -d '[:space:]' < "$TMP_DIR/wd2.out")"
  LOSE_ERR_FILE="$TMP_DIR/wd1.err"
else
  echo "❌ Falha Cenário A: esperado exatamente 1 sucesso e 1 falha de negócio (RC1=$RC1, RC2=$RC2)"
  cat "$TMP_DIR/wd1.err" "$TMP_DIR/wd2.err"
  exit 1
fi

if [[ "$WIN_OUT" != "false" ]] || ! grep -qi "Saldo insuficiente na meta" "$LOSE_ERR_FILE"; then
  echo "❌ Falha Cenário A: saída vencedora ('$WIN_OUT') ou erro da sessão perdedora inesperado:"
  cat "$LOSE_ERR_FILE"
  exit 1
fi

STATE_A="$(run_psql_cmd "
  SELECT
    (SELECT current_amount FROM public.goals WHERE id = '$GOAL_C') || '|' ||
    (SELECT COUNT(*) FROM public.goal_withdrawals WHERE goal_id = '$GOAL_C') || '|' ||
    (SELECT COALESCE(SUM(consumed_principal), 0)::numeric(12,2) FROM public.goal_withdrawal_allocations WHERE goal_id = '$GOAL_C') || '|' ||
    (SELECT id FROM public.goal_withdrawals WHERE goal_id = '$GOAL_C' LIMIT 1);
" | tr -d '[:space:]')"
IFS='|' read -r BAL_A WD_CNT_A ALLOC_SUM_A WIN_WD_ID <<< "$STATE_A"

if [[ "$BAL_A" != "20.00" || "$WD_CNT_A" != "1" || "$ALLOC_SUM_A" != "80.00" || -z "$WIN_WD_ID" ]]; then
  echo "❌ Falha Cenário A: estado pós-concorrência inválido (bal=$BAL_A wd_cnt=$WD_CNT_A alloc_sum=$ALLOC_SUM_A)"
  exit 1
fi
echo "✅ PASS [PG Concorrência A]: 1 sucesso + 1 rejeição por saldo insuficiente (RC1=$RC1 RC2=$RC2, saldo=$BAL_A, win=$WIN_WD_ID)."

# ----------------------------------------------------------------------------
# Cenário B: Remoção simultânea de aporte (consumido) e do resgate vencedor ($WIN_WD_ID)
# Serializações válidas possíveis:
#   - Resgate removido primeiro -> aporte fica livre e também é removido: RC1=0, RC2=0, saldo=0.00, 0 deps, 0 wds, 0 allocs
#   - Aporte tentado primeiro -> bloqueado por FIFO (RC1!=0 com msg FIFO) e resgate removido (RC2=0): saldo=100.00, 1 dep, 0 wds, 0 allocs
# Qualquer outro erro ou estado inconsistente aborta com exit 1.
# ----------------------------------------------------------------------------
start_lock_barrier "$GOAL_C" "RACE_B" "$TMP_DIR/barrier_b.err"
run_psql_cmd "/*RACE_B*/ BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.remove_goal_deposit('ddddc001-0000-4000-8000-000000000001')->>'already_removed'); COMMIT;" >"$TMP_DIR/rem_dep.out" 2>"$TMP_DIR/rem_dep.err" &
P1=$!
run_psql_cmd "/*RACE_B*/ BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.remove_goal_withdrawal('$WIN_WD_ID')->>'already_removed'); COMMIT;" >"$TMP_DIR/rem_wd.out" 2>"$TMP_DIR/rem_wd.err" &
P2=$!

BARRIER_RC=0; wait "$BARRIER_PID" || BARRIER_RC=$?
RC1=0; wait "$P1" || RC1=$?
RC2=0; wait "$P2" || RC2=$?

if [[ "$BARRIER_RC" -ne 0 ]]; then
  echo "❌ Falha Cenário B: erro na sessão de barreira (RC=$BARRIER_RC)"
  cat "$TMP_DIR/barrier_b.err"
  exit 1
fi

if grep -qi "deadlock detected" "$TMP_DIR/rem_dep.err" "$TMP_DIR/rem_wd.err"; then
  echo "❌ Falha Cenário B: deadlock detectado entre remove_goal_deposit e remove_goal_withdrawal"
  cat "$TMP_DIR/rem_dep.err" "$TMP_DIR/rem_wd.err"
  exit 1
fi

WD_OUT="$(tr -d '[:space:]' < "$TMP_DIR/rem_wd.out")"
if [[ "$RC2" -ne 0 || "$WD_OUT" != "false" ]]; then
  echo "❌ Falha Cenário B: remove_goal_withdrawal falhou inesperadamente (RC2=$RC2, out='$WD_OUT')"
  cat "$TMP_DIR/rem_wd.err"
  exit 1
fi

STATE_B="$(run_psql_cmd "
  SELECT
    (SELECT current_amount FROM public.goals WHERE id = '$GOAL_C') || '|' ||
    (SELECT COUNT(*) FROM public.goal_deposits WHERE goal_id = '$GOAL_C') || '|' ||
    (SELECT COUNT(*) FROM public.goal_withdrawals WHERE goal_id = '$GOAL_C') || '|' ||
    (SELECT COUNT(*) FROM public.goal_withdrawal_allocations WHERE goal_id = '$GOAL_C');
" | tr -d '[:space:]')"
IFS='|' read -r BAL_B DEP_CNT_B WD_CNT_B ALLOC_CNT_B <<< "$STATE_B"

if [[ "$RC1" -eq 0 ]]; then
  DEP_OUT="$(tr -d '[:space:]' < "$TMP_DIR/rem_dep.out")"
  if [[ "$DEP_OUT" != "false" || "$BAL_B" != "0.00" || "$DEP_CNT_B" != "0" || "$WD_CNT_B" != "0" || "$ALLOC_CNT_B" != "0" ]]; then
    echo "❌ Falha Cenário B (ordem resgate->aporte): estado inesperado (out=$DEP_OUT bal=$BAL_B deps=$DEP_CNT_B wds=$WD_CNT_B allocs=$ALLOC_CNT_B)"
    exit 1
  fi
else
  if ! grep -qi "consumido.*resgates FIFO" "$TMP_DIR/rem_dep.err" \
     || [[ "$BAL_B" != "100.00" || "$DEP_CNT_B" != "1" || "$WD_CNT_B" != "0" || "$ALLOC_CNT_B" != "0" ]]; then
    echo "❌ Falha Cenário B (ordem aporte->resgate): erro inesperado ou estado inconsistente (RC1=$RC1 bal=$BAL_B deps=$DEP_CNT_B wds=$WD_CNT_B allocs=$ALLOC_CNT_B)"
    cat "$TMP_DIR/rem_dep.err"
    exit 1
  fi
fi
echo "✅ PASS [PG Concorrência B]: Remoção simultânea validada sem deadlock nem allocations órfãs (RC1=$RC1 RC2=$RC2 saldo=$BAL_B deps=$DEP_CNT_B wds=$WD_CNT_B allocs=$ALLOC_CNT_B)."

# ----------------------------------------------------------------------------
# Cenário C: Duas sessões simultâneas com o MESMO p_movement_id (UUID de idempotência)
# Resultado obrigatório: ambas RC=0, par (false,true) ou (true,false), exatamente +1 depósito e +75.00
# ----------------------------------------------------------------------------
SAME_UUID="ddddc009-0000-4000-8000-000000000009"
BASE_STATE_C="$(run_psql_cmd "SELECT current_amount || '|' || (SELECT COUNT(*) FROM public.goal_deposits WHERE goal_id = '$GOAL_C') FROM public.goals WHERE id = '$GOAL_C';" | tr -d '[:space:]')"
IFS='|' read -r BASE_BAL BASE_DEP_CNT <<< "$BASE_STATE_C"

start_lock_barrier "$GOAL_C" "RACE_C" "$TMP_DIR/barrier_c.err"
run_psql_cmd "/*RACE_C*/ BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.register_goal_deposit('$SAME_UUID', '$GOAL_C', 75.00, '2026-06-05', 'manual', 'Idem Race')->>'already_processed'); COMMIT;" >"$TMP_DIR/id1.out" 2>"$TMP_DIR/id1.err" &
P1=$!
run_psql_cmd "/*RACE_C*/ BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.register_goal_deposit('$SAME_UUID', '$GOAL_C', 75.00, '2026-06-05', 'manual', 'Idem Race')->>'already_processed'); COMMIT;" >"$TMP_DIR/id2.out" 2>"$TMP_DIR/id2.err" &
P2=$!

BARRIER_RC=0; wait "$BARRIER_PID" || BARRIER_RC=$?
RC1=0; wait "$P1" || RC1=$?
RC2=0; wait "$P2" || RC2=$?

if [[ "$BARRIER_RC" -ne 0 || "$RC1" -ne 0 || "$RC2" -ne 0 ]]; then
  echo "❌ Falha Cenário C: erro em barreira ou sessão paralela (BARRIER=$BARRIER_RC RC1=$RC1 RC2=$RC2)"
  cat "$TMP_DIR/barrier_c.err" "$TMP_DIR/id1.err" "$TMP_DIR/id2.err"
  exit 1
fi

ID_PAIR="$(tr -d '[:space:]' < "$TMP_DIR/id1.out"),$(tr -d '[:space:]' < "$TMP_DIR/id2.out")"
EXPECTED_C="$(awk "BEGIN { printf \"%.2f\", $BASE_BAL + 75.00 }")"
EXPECTED_DEP_C=$((BASE_DEP_CNT + 1))
STATE_C="$(run_psql_cmd "SELECT current_amount || '|' || (SELECT COUNT(*) FROM public.goal_deposits WHERE goal_id = '$GOAL_C') || '|' || (SELECT COUNT(*) FROM public.goal_deposits WHERE id = '$SAME_UUID') FROM public.goals WHERE id = '$GOAL_C';" | tr -d '[:space:]')"
IFS='|' read -r BAL_C DEP_CNT_C SAME_CNT_C <<< "$STATE_C"

if [[ "$BAL_C" != "$EXPECTED_C" || "$DEP_CNT_C" != "$EXPECTED_DEP_C" || "$SAME_CNT_C" != "1" ]] || [[ "$ID_PAIR" != "false,true" && "$ID_PAIR" != "true,false" ]]; then
  echo "❌ Falha Cenário C: esperado saldo=$EXPECTED_C deps=$EXPECTED_DEP_C same_cnt=1 par=false/true; obtido saldo=$BAL_C deps=$DEP_CNT_C same_cnt=$SAME_CNT_C par=$ID_PAIR"
  exit 1
fi
echo "✅ PASS [PG Concorrência C]: Mesmo p_movement_id simultâneo creditou apenas uma vez ($ID_PAIR, saldo=$BAL_C, deps=$DEP_CNT_C)."

# ----------------------------------------------------------------------------
# Cenário D: Retry após ROLLBACK (transação abortada não pode deixar efeito nem consumir chave idempotente)
# ----------------------------------------------------------------------------
RETRY_UUID="ddddc010-0000-4000-8000-000000000010"
run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT public.register_goal_deposit('$RETRY_UUID', '$GOAL_C', 25.00, '2026-06-06', 'manual', 'Abortada'); ROLLBACK;" >/dev/null

POST_ROLLBACK_CHECK="$(run_psql_cmd "SELECT current_amount || '|' || (SELECT COUNT(*) FROM public.goal_deposits WHERE id = '$RETRY_UUID') FROM public.goals WHERE id = '$GOAL_C';" | tr -d '[:space:]')"
if [[ "$POST_ROLLBACK_CHECK" != "${BAL_C}|0" ]]; then
  echo "❌ Falha Cenário D: ROLLBACK deixou efeitos residuais ($POST_ROLLBACK_CHECK)"
  exit 1
fi

AFTER_ABORT="$(run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.register_goal_deposit('$RETRY_UUID', '$GOAL_C', 25.00, '2026-06-06', 'manual', 'Retry Pós-Queda')->>'already_processed'); COMMIT;" | tr -d '[:space:]')"
EXPECTED_D="$(awk "BEGIN { printf \"%.2f\", $BAL_C + 25.00 }")"
STATE_D1="$(run_psql_cmd "SELECT current_amount || '|' || (SELECT COUNT(*) FROM public.goal_deposits WHERE id = '$RETRY_UUID') FROM public.goals WHERE id = '$GOAL_C';" | tr -d '[:space:]')"

if [[ "$AFTER_ABORT" != "false" || "$STATE_D1" != "${EXPECTED_D}|1" ]]; then
  echo "❌ Falha Cenário D (retry pós-ROLLBACK): abort=$AFTER_ABORT estado=$STATE_D1 (esperado false / ${EXPECTED_D}|1)"
  exit 1
fi
echo "✅ PASS [PG Concorrência D]: Retry após ROLLBACK executou normalmente (already_processed=$AFTER_ABORT, saldo=$EXPECTED_D)."

# ----------------------------------------------------------------------------
# Cenário E: Retry após COMMIT (aporte e resgate idempotentes não podem duplicar registros nem alterar saldo)
# ----------------------------------------------------------------------------
AFTER_COMMIT_DEP="$(run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.register_goal_deposit('$RETRY_UUID', '$GOAL_C', 25.00, '2026-06-06', 'manual', 'Retry Pós-Commit')->>'already_processed'); COMMIT;" | tr -d '[:space:]')"
STATE_E_DEP="$(run_psql_cmd "SELECT current_amount || '|' || (SELECT COUNT(*) FROM public.goal_deposits WHERE id = '$RETRY_UUID') FROM public.goals WHERE id = '$GOAL_C';" | tr -d '[:space:]')"

if [[ "$AFTER_COMMIT_DEP" != "true" || "$STATE_E_DEP" != "${EXPECTED_D}|1" ]]; then
  echo "❌ Falha Cenário E (retry pós-COMMIT de aporte): out=$AFTER_COMMIT_DEP estado=$STATE_E_DEP"
  exit 1
fi

WD_COMMIT_UUID="wwwwc010-0000-4000-8000-000000000010"
WD_FIRST="$(run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.register_goal_withdrawal('$WD_COMMIT_UUID', '$GOAL_C', 15.00, '2026-06-07', 'Resgate Commit')->>'already_processed'); COMMIT;" | tr -d '[:space:]')"
EXPECTED_E="$(awk "BEGIN { printf \"%.2f\", $EXPECTED_D - 15.00 }")"
WD_RETRY="$(run_psql_cmd "BEGIN; SET LOCAL \"request.jwt.claim.sub\" = '$USER_A'; SET LOCAL ROLE authenticated; SELECT (public.register_goal_withdrawal('$WD_COMMIT_UUID', '$GOAL_C', 15.00, '2026-06-07', 'Retry Resgate Commit')->>'already_processed'); COMMIT;" | tr -d '[:space:]')"
STATE_E_WD="$(run_psql_cmd "SELECT current_amount || '|' || (SELECT COUNT(*) FROM public.goal_withdrawals WHERE id = '$WD_COMMIT_UUID') || '|' || (SELECT COALESCE(SUM(consumed_principal), 0)::numeric(12,2) FROM public.goal_withdrawal_allocations WHERE withdrawal_id = '$WD_COMMIT_UUID') FROM public.goals WHERE id = '$GOAL_C';" | tr -d '[:space:]')"

if [[ "$WD_FIRST" != "false" || "$WD_RETRY" != "true" || "$STATE_E_WD" != "${EXPECTED_E}|1|15.00" ]]; then
  echo "❌ Falha Cenário E (retry pós-COMMIT de resgate): first=$WD_FIRST retry=$WD_RETRY estado=$STATE_E_WD (esperado ${EXPECTED_E}|1|15.00)"
  exit 1
fi
echo "✅ PASS [PG Concorrência E]: Retry após COMMIT idempotente para aporte ($AFTER_COMMIT_DEP) e resgate ($WD_RETRY, saldo=$EXPECTED_E)."

echo ""
echo "🎉 HOMOLOGAÇÃO POSTGRESQL REAL (FUNCIONAL + PRESERVAÇÃO + CONCORRÊNCIA MVCC) CONCLUÍDA COM SUCESSO!"
