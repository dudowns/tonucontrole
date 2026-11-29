// ==========================================================================
// TONUCONTROLE - TESTES DE REGRESSÃO: REAPLICAÇÃO V3 + SEGURANÇA DO EXECUTOR
// Valida de forma isolada (sem alterar testes anteriores):
//   1. Instalação inicial V3
//   2. Rollback V3 -> V2
//   3. Reaplicação V3 pós-rollback (restauração das FKs compostas e RESTRICT)
//   4. Segunda execução consecutiva da migration V3 (idempotência)
//   5. Abortamento seguro diante de FK canônica divergente, FK desconhecida ou órfãos
//   6. Preservação integral dos dados (comparação linha-a-linha / hash)
//   7. Bloqueio de conexões remotas / bypass e validação rigorosa de concorrência no .sh
// ==========================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function loadFile(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

// Simulador fiel da lógica endurecida da Seção 3 / Rollback
function createPgCatalogModel() {
    const state = {
        tables: {
            goals: [
                { id: 'aaaa0001', user_id: 'u1', type: 'financial', current_amount: 700.00 }
            ],
            goal_deposits: [
                { id: 'dddd0003', goal_id: 'aaaa0001', user_id: 'u1', amount: 100.00 },
                { id: 'dddd0001', goal_id: 'aaaa0001', user_id: 'u1', amount: 300.00 },
                { id: 'dddd0002', goal_id: 'aaaa0001', user_id: 'u1', amount: 400.00 }
            ],
            goal_withdrawals: [
                { id: 'wwww0001', goal_id: 'aaaa0001', user_id: 'u1', amount: 350.00 }
            ],
            goal_withdrawal_allocations: null,
            goal_history_archive: [
                { archive_id: 'arch0001', original_goal_id: 'aaaa0003', user_id: 'u1' }
            ]
        },
        pg_constraint: []
    };

    function addConstraint(def) {
        if (state.pg_constraint.some((c) => c.conrelid === def.conrelid && c.conname === def.conname)) {
            throw new Error(`constraint "${def.conname}" for relation "${def.conrelid}" already exists`);
        }
        state.pg_constraint.push({ convalidated: true, ...def });
    }

    function dropConstraint(conrelid, conname) {
        const idx = state.pg_constraint.findIndex((c) => c.conrelid === conrelid && c.conname === conname);
        if (idx === -1) throw new Error(`constraint "${conname}" of relation "${conrelid}" does not exist`);
        state.pg_constraint.splice(idx, 1);
    }

    function dropConstraintIfExists(conrelid, conname) {
        const idx = state.pg_constraint.findIndex((c) => c.conrelid === conrelid && c.conname === conname);
        if (idx !== -1) state.pg_constraint.splice(idx, 1);
    }

    function sameCols(a, b) {
        return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
    }

    function applyV3Section3() {
        const rel = 'public.goal_withdrawal_allocations';
        const isFirstCreate = state.tables.goal_withdrawal_allocations === null;

        if (isFirstCreate) {
            state.tables.goal_withdrawal_allocations = [
                { id: 'gwa1', user_id: 'u1', goal_id: 'aaaa0001', withdrawal_id: 'wwww0001', deposit_id: null, allocation_source: 'legacy_untracked', consumed_principal: 250.00 },
                { id: 'gwa2', user_id: 'u1', goal_id: 'aaaa0001', withdrawal_id: 'wwww0001', deposit_id: 'dddd0003', allocation_source: 'deposit', consumed_principal: 100.00 }
            ];
            addConstraint({ conrelid: rel, conname: 'goal_withdrawal_allocations_pkey', contype: 'p', conkey: ['id'] });
            addConstraint({ conrelid: rel, conname: 'goal_withdrawal_allocations_user_id_fkey', contype: 'f', confrelid: 'auth.users', conkey: ['user_id'], confkey: ['id'], confdeltype: 'c' });
            addConstraint({ conrelid: rel, conname: 'gwa_goal_user_fkey', contype: 'f', confrelid: 'public.goals', conkey: ['goal_id', 'user_id'], confkey: ['id', 'user_id'], confdeltype: 'c' });
            addConstraint({ conrelid: rel, conname: 'gwa_withdrawal_goal_user_fkey', contype: 'f', confrelid: 'public.goal_withdrawals', conkey: ['withdrawal_id', 'goal_id', 'user_id'], confkey: ['id', 'goal_id', 'user_id'], confdeltype: 'c' });
            addConstraint({ conrelid: rel, conname: 'gwa_deposit_goal_user_fkey', contype: 'f', confrelid: 'public.goal_deposits', conkey: ['deposit_id', 'goal_id', 'user_id'], confkey: ['id', 'goal_id', 'user_id'], confdeltype: 'r' });
            addConstraint({ conrelid: rel, conname: 'gwa_source_consistency_check', contype: 'c', conkey: ['allocation_source'] });
        }

        let hasGoalUser = false;
        let hasWdGoalUser = false;
        let hasDepGoalUser = false;
        const rollbackDropList = [];

        const existingFks = state.pg_constraint.filter((c) => c.conrelid === rel && c.contype === 'f').slice();
        for (const fk of existingFks) {
            if (fk.confrelid === 'auth.users' && sameCols(fk.conkey, ['user_id']) && sameCols(fk.confkey, ['id'])) {
                continue;
            }

            if (fk.conname === 'gwa_goal_user_fkey') {
                if (fk.confrelid === 'public.goals' && sameCols(fk.conkey, ['goal_id', 'user_id']) && sameCols(fk.confkey, ['id', 'user_id']) && fk.confdeltype === 'c' && fk.convalidated) {
                    hasGoalUser = true;
                } else {
                    throw new Error(`Constraint ${fk.conname} possui definição inesperada. Abortado sem remoção.`);
                }
            } else if (fk.conname === 'gwa_withdrawal_goal_user_fkey') {
                if (fk.confrelid === 'public.goal_withdrawals' && sameCols(fk.conkey, ['withdrawal_id', 'goal_id', 'user_id']) && sameCols(fk.confkey, ['id', 'goal_id', 'user_id']) && fk.confdeltype === 'c' && fk.convalidated) {
                    hasWdGoalUser = true;
                } else {
                    throw new Error(`Constraint ${fk.conname} possui definição inesperada. Abortado sem remoção.`);
                }
            } else if (fk.conname === 'gwa_deposit_goal_user_fkey') {
                if (fk.confrelid === 'public.goal_deposits' && sameCols(fk.conkey, ['deposit_id', 'goal_id', 'user_id']) && sameCols(fk.confkey, ['id', 'goal_id', 'user_id']) && fk.confdeltype === 'r' && fk.convalidated) {
                    hasDepGoalUser = true;
                } else {
                    throw new Error(`Constraint ${fk.conname} possui definição inesperada. Abortado sem remoção.`);
                }
            } else if (fk.conname === 'gwa_goal_id_fkey') {
                if (fk.confrelid === 'public.goals' && sameCols(fk.conkey, ['goal_id']) && sameCols(fk.confkey, ['id']) && fk.confdeltype === 'c') {
                    rollbackDropList.push(fk.conname);
                } else {
                    throw new Error(`FK simples ${fk.conname} diverge da definição do rollback.`);
                }
            } else if (fk.conname === 'gwa_withdrawal_id_fkey') {
                if (fk.confrelid === 'public.goal_withdrawals' && sameCols(fk.conkey, ['withdrawal_id']) && sameCols(fk.confkey, ['id']) && fk.confdeltype === 'c') {
                    rollbackDropList.push(fk.conname);
                } else {
                    throw new Error(`FK simples ${fk.conname} diverge da definição do rollback.`);
                }
            } else if (fk.conname === 'gwa_deposit_id_fkey') {
                if (fk.confrelid === 'public.goal_deposits' && sameCols(fk.conkey, ['deposit_id']) && sameCols(fk.confkey, ['id']) && fk.confdeltype === 'c') {
                    rollbackDropList.push(fk.conname);
                } else {
                    throw new Error(`FK simples ${fk.conname} diverge da definição do rollback.`);
                }
            } else if (['public.goals', 'public.goal_withdrawals', 'public.goal_deposits'].includes(fk.confrelid)) {
                throw new Error(`FK inesperada/não reconhecida ${fk.conname} encontrada em goal_withdrawal_allocations.`);
            }
        }

        // Checagem de órfãos antes de restaurar FKs compostas
        for (const a of state.tables.goal_withdrawal_allocations) {
            const gOk = state.tables.goals.some((g) => g.id === a.goal_id && g.user_id === a.user_id);
            const wOk = state.tables.goal_withdrawals.some((w) => w.id === a.withdrawal_id && w.goal_id === a.goal_id && w.user_id === a.user_id);
            const dOk = a.deposit_id === null || state.tables.goal_deposits.some((d) => d.id === a.deposit_id && d.goal_id === a.goal_id && d.user_id === a.user_id);
            if (!gOk || !wOk || !dOk) {
                throw new Error('Registro órfão ou divergência de (goal_id, user_id) em goal_withdrawal_allocations.');
            }
        }

        if (!hasGoalUser) {
            addConstraint({ conrelid: rel, conname: 'gwa_goal_user_fkey', contype: 'f', confrelid: 'public.goals', conkey: ['goal_id', 'user_id'], confkey: ['id', 'user_id'], confdeltype: 'c' });
        }
        if (!hasWdGoalUser) {
            addConstraint({ conrelid: rel, conname: 'gwa_withdrawal_goal_user_fkey', contype: 'f', confrelid: 'public.goal_withdrawals', conkey: ['withdrawal_id', 'goal_id', 'user_id'], confkey: ['id', 'goal_id', 'user_id'], confdeltype: 'c' });
        }
        if (!hasDepGoalUser) {
            addConstraint({ conrelid: rel, conname: 'gwa_deposit_goal_user_fkey', contype: 'f', confrelid: 'public.goal_deposits', conkey: ['deposit_id', 'goal_id', 'user_id'], confkey: ['id', 'goal_id', 'user_id'], confdeltype: 'r' });
        }

        for (const dropName of rollbackDropList) {
            dropConstraint(rel, dropName);
        }

        const seenNames = new Set();
        const seenDefs = new Set();
        for (const c of state.pg_constraint.filter((x) => x.conrelid === rel)) {
            if (seenNames.has(c.conname)) throw new Error(`Constraint duplicada por nome: ${c.conname}`);
            seenNames.add(c.conname);
            if (c.contype === 'f') {
                const sig = `${c.confrelid}|${c.conkey.join(',')}|${c.confkey.join(',')}`;
                if (seenDefs.has(sig)) throw new Error(`FK duplicada por definição: ${sig}`);
                seenDefs.add(sig);
            }
        }
    }

    function applyRollbackSection2() {
        const rel = 'public.goal_withdrawal_allocations';
        ['gwa_deposit_goal_user_fkey', 'gwa_withdrawal_goal_user_fkey', 'gwa_goal_user_fkey', 'gwa_deposit_id_fkey', 'gwa_withdrawal_id_fkey', 'gwa_goal_id_fkey']
            .forEach((name) => dropConstraintIfExists(rel, name));

        addConstraint({ conrelid: rel, conname: 'gwa_goal_id_fkey', contype: 'f', confrelid: 'public.goals', conkey: ['goal_id'], confkey: ['id'], confdeltype: 'c' });
        addConstraint({ conrelid: rel, conname: 'gwa_withdrawal_id_fkey', contype: 'f', confrelid: 'public.goal_withdrawals', conkey: ['withdrawal_id'], confkey: ['id'], confdeltype: 'c' });
        addConstraint({ conrelid: rel, conname: 'gwa_deposit_id_fkey', contype: 'f', confrelid: 'public.goal_deposits', conkey: ['deposit_id'], confkey: ['id'], confdeltype: 'c' });
    }

    function deleteDepositRespectingFk(depositId) {
        const rel = 'public.goal_withdrawal_allocations';
        const depFks = state.pg_constraint.filter((c) => c.conrelid === rel && c.contype === 'f' && c.confrelid === 'public.goal_deposits');
        const refs = state.tables.goal_withdrawal_allocations.filter((a) => a.deposit_id === depositId);
        if (refs.length > 0 && depFks.some((fk) => fk.confdeltype === 'r')) {
            const err = new Error('update or delete on table "goal_deposits" violates foreign key constraint "gwa_deposit_goal_user_fkey"');
            err.code = '23503';
            throw err;
        }
        state.tables.goal_deposits = state.tables.goal_deposits.filter((d) => d.id !== depositId);
    }

    return {
        state,
        applyV3Section3,
        applyRollbackSection2,
        deleteDepositRespectingFk,
        dataSnapshot: () => JSON.stringify(state.tables)
    };
}

function run() {
    console.log('======================================================');
    console.log('🧪 TESTES DE REGRESSÃO: REAPLICAÇÃO V3 + EXECUTOR');
    console.log('======================================================');

    const v3Sql = loadFile('migrations/goals_v3_hardening.sql');
    const rbSql = loadFile('migrations/goals_v3_rollback.sql');
    const homologSql = loadFile('scripts/homologate-goals-v3.sql');
    const homologSh = loadFile('scripts/homologate-goals-v3.sh');
    let passed = 0;

    // 1. Auditoria estática SQL V3, Rollback e roteiro de 9 etapas com comparação linha-a-linha
    {
        assert(!/RAISE\s+WARNING/i.test(homologSql), 'homologate-goals-v3.sql não pode emitir RAISE WARNING; deve abortar com RAISE EXCEPTION');
        assert(/FROM pg_constraint c[\s\S]*conrelid = v_rel[\s\S]*contype = 'f'/i.test(v3Sql), 'Seção 3 de goals_v3_hardening.sql deve inspecionar pg_constraint');
        assert(/IF v_fk\.conname = 'gwa_deposit_goal_user_fkey'[\s\S]*ELSE[\s\S]*RAISE EXCEPTION 'Constraint % existente em goal_withdrawal_allocations possui definição inesperada/i.test(v3Sql), 'FK canônica com definição divergente deve abortar sem DROP silencioso');
        assert(/ELSIF v_fk\.confrelid IN \([\s\S]*'public\.goals'::regclass[\s\S]*RAISE EXCEPTION 'FK inesperada\/não reconhecida/i.test(v3Sql), 'FK desconhecida sobre tabelas financeiras deve abortar sem DROP silencioso');
        assert(/CREATE TEMP TABLE _homolog_row_snapshots/i.test(homologSql), 'homologate-goals-v3.sql deve comparar registros individualmente via _homolog_row_snapshots');
        assert(/pg_temp\.assert_phase_preserved\([\s\S]*'v2_base'[\s\S]*'v3_initial'/i.test(homologSql), 'Deve comparar registros V2 -> V3 inicial');
        assert(/pg_temp\.assert_phase_preserved\([\s\S]*'pre_rollback'[\s\S]*'after_rollback'/i.test(homologSql), 'Deve comparar registros V3 -> Rollback');
        assert(/pg_temp\.assert_phase_preserved\([\s\S]*'pre_reapply'[\s\S]*'post_reapply'/i.test(homologSql), 'Deve comparar registros Rollback -> Reaplicação V3');
        assert(/pg_temp\.assert_phase_preserved\([\s\S]*'pre_reapply'[\s\S]*'post_second_v3'/i.test(homologSql), 'Deve comparar registros na 2ª execução V3');
        assert((homologSql.match(/\\ir '\.\.\/migrations\/goals_v3_hardening\.sql'/g) || []).length === 3, 'homologate-goals-v3.sql deve aplicar V3 3 vezes');
        assert(/ON DELETE CASCADE/i.test(rbSql) && /gwa_deposit_id_fkey/i.test(rbSql), 'Rollback deve manter FKs simples ON DELETE CASCADE');

        console.log('   ✅ PASS: 1. SQL V3, Rollback e comparação linha-a-linha em 9 etapas validados');
        passed++;
    }

    // 2. Segurança das conexões e rigor de concorrência no executor Bash
    {
        assert(!/HOMOLOG_ALLOW_REMOTE_HOST.*!=.*"yes"/i.test(homologSh), 'Não pode haver bypass de host remoto via HOMOLOG_ALLOW_REMOTE_HOST');
        assert(/if \[\[ -n "\$\{HOMOLOG_ALLOW_REMOTE_HOST:-\}" \]\]/i.test(homologSh), 'Deve bloquear explicitamente uso de HOMOLOG_ALLOW_REMOTE_HOST');
        assert(!/wait "\$P1" \|\| true|wait "\$P2" \|\| true/.test(homologSh), 'Não pode ignorar erros indiscriminadamente com wait || true');
        assert(/RC1=0; wait "\$P1" \|\| RC1=\$\?/.test(homologSh) && /RC2=0; wait "\$P2" \|\| RC2=\$\?/.test(homologSh), 'Deve capturar explicitamente os códigos de saída RC1 e RC2 de ambas as sessões');
        assert(/BARRIER_RC=0; wait "\$BARRIER_PID" \|\| BARRIER_RC=\$\?/.test(homologSh), 'Deve capturar e validar o código de saída da sessão de barreira');
        assert(!/psql[^\n]*-tAc\s+"\$1"/.test(homologSh), 'run_psql_cmd não pode usar -tAc com blocos multi-comando (COMMIT apagaria saída de SELECT)');
        assert(/printf '%s\\n' "\$1"\s*\|\s*(?:docker exec -i[^\n]*\s+)?psql[^\n]*-qtA/.test(homologSh), 'run_psql_cmd deve usar stdin com -qtA para preservar saída de SELECT antes de COMMIT');
        assert(/start_lock_barrier\(\)/.test(homologSh) && /pg_stat_activity/.test(homologSh) && /pg_locks/.test(homologSh), 'Concorrência deve sincronizar sessões com barreira real em pg_locks/pg_stat_activity');
        assert(/Cenário A:/.test(homologSh) && /Cenário B:/.test(homologSh) && /Cenário C:/.test(homologSh) && /Cenário D:/.test(homologSh) && /Cenário E:/.test(homologSh), 'Executor deve cobrir os cenários A, B, C, D e E');
        assert(/read -r [^\n]*WIN_WD_ID/.test(homologSh) && /remove_goal_withdrawal\('\$WIN_WD_ID'\)/.test(homologSh), 'Cenário B deve remover o resgate realmente vencedor do Cenário A');
        assert(/trap cleanup EXIT INT TERM/.test(homologSh) && !/docker cp[^\n]*(\.env|node_modules)/i.test(homologSh), 'Executor deve limpar recursos no trap e nunca copiar .env ou node_modules');

        // Executa o script Bash contra casos bloqueados reais (sem Docker/Postgres) para validar trava de segurança
        const bypassRun = spawnSync('bash', ['scripts/homologate-goals-v3.sh'], {
            cwd: ROOT,
            env: { ...process.env, HOMOLOG_ALLOW_REMOTE_HOST: 'yes' },
            encoding: 'utf8'
        });
        assert.notStrictEqual(bypassRun.status, 0);
        assert(/HOMOLOG_ALLOW_REMOTE_HOST não é permitido/i.test(bypassRun.stdout + bypassRun.stderr));

        const remoteUrlRun = spawnSync('bash', ['scripts/homologate-goals-v3.sh'], {
            cwd: ROOT,
            env: {
                ...process.env,
                HOMOLOG_CONFIRM_ISOLATED: 'yes',
                HOMOLOG_LOCAL_DB_NAME: 'tonu_homolog',
                HOMOLOG_DATABASE_URL: 'postgres://postgres:SecretPass999@db.example-prod-host.com:5432/tonu_homolog'
            },
            encoding: 'utf8'
        });
        assert.notStrictEqual(remoteUrlRun.status, 0);
        assert(!(remoteUrlRun.stdout + remoteUrlRun.stderr).includes('SecretPass999'), 'Credencial jamais pode aparecer em logs');
        assert(/rejeitada pelas travas/i.test(remoteUrlRun.stdout + remoteUrlRun.stderr));

        const prodDbNameRun = spawnSync('bash', ['scripts/homologate-goals-v3.sh'], {
            cwd: ROOT,
            env: {
                ...process.env,
                HOMOLOG_CONFIRM_ISOLATED: 'yes',
                HOMOLOG_LOCAL_DB_NAME: 'postgres',
                HOMOLOG_DATABASE_URL: 'postgres://postgres:SecretPass999@localhost:5432/postgres'
            },
            encoding: 'utf8'
        });
        assert.notStrictEqual(prodDbNameRun.status, 0);
        assert(!(prodDbNameRun.stdout + prodDbNameRun.stderr).includes('SecretPass999'));

        console.log('   ✅ PASS: 2. Travas estritas de URL/host/banco, ausência de credenciais nos logs e captura de RC1/RC2 validados');
        passed++;
    }

    // 3. Instalação inicial V3
    const model = createPgCatalogModel();
    {
        model.applyV3Section3();
        const fks = model.state.pg_constraint.filter((c) => c.conrelid === 'public.goal_withdrawal_allocations' && c.contype === 'f');
        assert.deepStrictEqual(fks.map((c) => c.conname).sort(), [
            'goal_withdrawal_allocations_user_id_fkey',
            'gwa_deposit_goal_user_fkey',
            'gwa_goal_user_fkey',
            'gwa_withdrawal_goal_user_fkey'
        ]);
        assert.strictEqual(fks.find((f) => f.conname === 'gwa_deposit_goal_user_fkey').confdeltype, 'r');
        assert.throws(() => model.deleteDepositRespectingFk('dddd0003'), (err) => err.code === '23503');
        console.log('   ✅ PASS: 3. Instalação inicial V3 cria 3 FKs compostas e bloqueia exclusão de aporte alocado (23503)');
        passed++;
    }

    // 4. Rollback V3 -> V2
    const baselineBeforeRollback = model.dataSnapshot();
    {
        model.applyRollbackSection2();
        const fks = model.state.pg_constraint.filter((c) => c.conrelid === 'public.goal_withdrawal_allocations' && c.contype === 'f');
        assert.deepStrictEqual(fks.map((c) => c.conname).sort(), [
            'goal_withdrawal_allocations_user_id_fkey',
            'gwa_deposit_id_fkey',
            'gwa_goal_id_fkey',
            'gwa_withdrawal_id_fkey'
        ]);
        assert.strictEqual(model.dataSnapshot(), baselineBeforeRollback);
        console.log('   ✅ PASS: 4. Rollback substitui FKs compostas pelas 3 FKs simples ON DELETE CASCADE mantendo dados');
        passed++;
    }

    // 5. Reaplicação V3 pós-rollback + 2ª execução consecutiva idempotente
    {
        model.applyV3Section3();
        const fksAfterReapply = model.state.pg_constraint.filter((c) => c.conrelid === 'public.goal_withdrawal_allocations' && c.contype === 'f');
        assert.deepStrictEqual(fksAfterReapply.map((c) => c.conname).sort(), [
            'goal_withdrawal_allocations_user_id_fkey',
            'gwa_deposit_goal_user_fkey',
            'gwa_goal_user_fkey',
            'gwa_withdrawal_goal_user_fkey'
        ]);
        assert.strictEqual(fksAfterReapply.find((f) => f.conname === 'gwa_deposit_goal_user_fkey').confdeltype, 'r');
        assert.throws(() => model.deleteDepositRespectingFk('dddd0003'), (err) => err.code === '23503');
        assert.strictEqual(model.dataSnapshot(), baselineBeforeRollback);

        const beforeSecond = JSON.stringify(model.state.pg_constraint);
        model.applyV3Section3();
        assert.strictEqual(JSON.stringify(model.state.pg_constraint), beforeSecond);
        assert.strictEqual(model.dataSnapshot(), baselineBeforeRollback);
        console.log('   ✅ PASS: 5. Reaplicação V3 restaura FKs compostas/RESTRICT e 2ª execução consecutiva é 100% idempotente');
        passed++;
    }

    // 6. Abortamento seguro: FK canônica divergente, FK não reconhecida, FK rollback divergente e órfãos (sem DROP silencioso)
    {
        // 6a. FK canônica com definição divergente (ex.: gwa_deposit_goal_user_fkey com 'c' em vez de 'r') aborta SEM remover a constraint
        const modelDiv = createPgCatalogModel();
        modelDiv.applyV3Section3();
        const depFk = modelDiv.state.pg_constraint.find((c) => c.conname === 'gwa_deposit_goal_user_fkey');
        depFk.confdeltype = 'c';
        assert.throws(() => modelDiv.applyV3Section3(), /definição inesperada/);
        assert(modelDiv.state.pg_constraint.some((c) => c.conname === 'gwa_deposit_goal_user_fkey'), 'Não pode remover FK canônica divergente silenciosamente');

        // 6b. FK não reconhecida apontando para goal_deposits aborta SEM remover
        const modelUnk = createPgCatalogModel();
        modelUnk.applyV3Section3();
        modelUnk.state.pg_constraint.push({
            conrelid: 'public.goal_withdrawal_allocations',
            conname: 'custom_extra_gwa_dep_fk',
            contype: 'f',
            confrelid: 'public.goal_deposits',
            conkey: ['deposit_id', 'goal_id', 'user_id'],
            confkey: ['id', 'goal_id', 'user_id'],
            confdeltype: 'r',
            convalidated: true
        });
        assert.throws(() => modelUnk.applyV3Section3(), /FK inesperada/);
        assert(modelUnk.state.pg_constraint.some((c) => c.conname === 'custom_extra_gwa_dep_fk'), 'Não pode remover FK desconhecida silenciosamente');

        // 6c. Registro órfão em goal_withdrawal_allocations aborta com segurança sem apagar dados
        const modelOrphan = createPgCatalogModel();
        modelOrphan.applyV3Section3();
        modelOrphan.applyRollbackSection2();
        modelOrphan.state.tables.goal_withdrawal_allocations.push({
            id: 'gwa_orphan', user_id: 'u2_mismatch', goal_id: 'aaaa0001', withdrawal_id: 'wwww0001', deposit_id: null, allocation_source: 'legacy_untracked', consumed_principal: 10
        });
        const countBefore = modelOrphan.state.tables.goal_withdrawal_allocations.length;
        assert.throws(() => modelOrphan.applyV3Section3(), /órfão|divergência/);
        assert.strictEqual(modelOrphan.state.tables.goal_withdrawal_allocations.length, countBefore, 'Não pode remover registros órfãos silenciosamente');

        console.log('   ✅ PASS: 6. Abortamento seguro diante de FK canônica divergente, FK desconhecida e registros órfãos validado');
        passed++;
    }

    console.log(`\n📊 RESULTADO REAPLICAÇÃO V3: ${passed}/6 passaram`);
}

run();
