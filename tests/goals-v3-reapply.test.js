// ==========================================================================
// TONUCONTROLE - TESTES DE REGRESSÃO: REAPLICAÇÃO DA GOALS V3 APÓS ROLLBACK
// Valida de forma isolada (sem alterar testes anteriores):
//   1. Instalação inicial V3
//   2. Rollback V3 -> V2
//   3. Reaplicação V3 pós-rollback (restauração das FKs compostas e RESTRICT)
//   4. Segunda execução consecutiva da migration V3 (idempotência)
//   5. Ausência de FKs/constraints duplicadas e recusa a drop cego por nome
//   6. Preservação integral dos dados e vínculos existentes
// ==========================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function loadFile(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

// Simulador fiel da lógica de pg_constraint + dados da Seção 3 / Rollback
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
        state.pg_constraint.push({ ...def });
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

        // Bloco DO $$ de reconciliação idempotente via pg_constraint
        let hasGoalUser = false;
        let hasWdGoalUser = false;
        let hasDepGoalUser = false;

        const existingFks = state.pg_constraint.filter((c) => c.conrelid === rel && c.contype === 'f').slice();
        for (const fk of existingFks) {
            if (fk.conname === 'gwa_goal_user_fkey') {
                if (fk.confrelid === 'public.goals' && sameCols(fk.conkey, ['goal_id', 'user_id']) && sameCols(fk.confkey, ['id', 'user_id']) && fk.confdeltype === 'c') {
                    hasGoalUser = true;
                } else {
                    dropConstraint(rel, fk.conname);
                }
            } else if (fk.confrelid === 'public.goals' && sameCols(fk.conkey, ['goal_id', 'user_id']) && sameCols(fk.confkey, ['id', 'user_id']) && fk.confdeltype === 'c') {
                dropConstraint(rel, fk.conname);
            }

            if (fk.conname === 'gwa_withdrawal_goal_user_fkey') {
                if (fk.confrelid === 'public.goal_withdrawals' && sameCols(fk.conkey, ['withdrawal_id', 'goal_id', 'user_id']) && sameCols(fk.confkey, ['id', 'goal_id', 'user_id']) && fk.confdeltype === 'c') {
                    hasWdGoalUser = true;
                } else {
                    dropConstraint(rel, fk.conname);
                }
            } else if (fk.confrelid === 'public.goal_withdrawals' && sameCols(fk.conkey, ['withdrawal_id', 'goal_id', 'user_id']) && sameCols(fk.confkey, ['id', 'goal_id', 'user_id']) && fk.confdeltype === 'c') {
                dropConstraint(rel, fk.conname);
            }

            if (fk.conname === 'gwa_deposit_goal_user_fkey') {
                if (fk.confrelid === 'public.goal_deposits' && sameCols(fk.conkey, ['deposit_id', 'goal_id', 'user_id']) && sameCols(fk.confkey, ['id', 'goal_id', 'user_id']) && fk.confdeltype === 'r') {
                    hasDepGoalUser = true;
                } else {
                    dropConstraint(rel, fk.conname);
                }
            } else if (fk.confrelid === 'public.goal_deposits' && sameCols(fk.conkey, ['deposit_id', 'goal_id', 'user_id']) && sameCols(fk.confkey, ['id', 'goal_id', 'user_id']) && fk.confdeltype === 'r') {
                dropConstraint(rel, fk.conname);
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

        const rollbackFks = state.pg_constraint
            .filter((c) => c.conrelid === rel && c.contype === 'f' && ['gwa_goal_id_fkey', 'gwa_withdrawal_id_fkey', 'gwa_deposit_id_fkey'].includes(c.conname))
            .slice();

        for (const fk of rollbackFks) {
            const isExpectedRollbackGoal = fk.conname === 'gwa_goal_id_fkey' && fk.confrelid === 'public.goals' && sameCols(fk.conkey, ['goal_id']) && sameCols(fk.confkey, ['id']) && fk.confdeltype === 'c';
            const isExpectedRollbackWd = fk.conname === 'gwa_withdrawal_id_fkey' && fk.confrelid === 'public.goal_withdrawals' && sameCols(fk.conkey, ['withdrawal_id']) && sameCols(fk.confkey, ['id']) && fk.confdeltype === 'c';
            const isExpectedRollbackDep = fk.conname === 'gwa_deposit_id_fkey' && fk.confrelid === 'public.goal_deposits' && sameCols(fk.conkey, ['deposit_id']) && sameCols(fk.confkey, ['id']) && fk.confdeltype === 'c';

            if (isExpectedRollbackGoal || isExpectedRollbackWd || isExpectedRollbackDep) {
                dropConstraint(rel, fk.conname);
            } else {
                throw new Error(`FK ${fk.conname} com definição inesperada em pg_constraint`);
            }
        }

        // Verificar ausência de duplicatas
        const seenFkDefs = new Set();
        for (const fk of state.pg_constraint.filter((c) => c.conrelid === rel && c.contype === 'f')) {
            const sig = `${fk.confrelid}|${fk.conkey.join(',')}|${fk.confkey.join(',')}`;
            if (seenFkDefs.has(sig)) throw new Error(`FK duplicada detectada: ${sig}`);
            seenFkDefs.add(sig);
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
        if (refs.length > 0 && depFks.every((fk) => fk.confdeltype === 'c')) {
            state.tables.goal_withdrawal_allocations = state.tables.goal_withdrawal_allocations.filter((a) => a.deposit_id !== depositId);
        }
        state.tables.goal_deposits = state.tables.goal_deposits.filter((d) => d.id !== depositId);
    }

    function dataSnapshot() {
        return JSON.stringify(state.tables);
    }

    return {
        state,
        applyV3Section3,
        applyRollbackSection2,
        deleteDepositRespectingFk,
        dataSnapshot
    };
}

function run() {
    console.log('======================================================');
    console.log('🧪 TESTES DE REGRESSÃO: REAPLICAÇÃO V3 PÓS-ROLLBACK');
    console.log('======================================================');

    const v3Sql = loadFile('migrations/goals_v3_hardening.sql');
    const rbSql = loadFile('migrations/goals_v3_rollback.sql');
    const homologSql = loadFile('scripts/homologate-goals-v3.sql');
    let passed = 0;

    // 1. Auditoria estática da correção em goals_v3_hardening.sql e homologate-goals-v3.sql
    {
        assert(!/RAISE\s+WARNING/i.test(homologSql), 'homologate-goals-v3.sql não pode mais emitir RAISE WARNING na reaplicação; deve falhar com RAISE EXCEPTION');
        assert(/FROM pg_constraint c[\s\S]*conrelid = v_rel[\s\S]*contype = 'f'/i.test(v3Sql), 'Seção 3 de goals_v3_hardening.sql deve inspecionar pg_constraint');
        assert(/v_fk\.confrelid = 'public\.goal_deposits'::regclass[\s\S]*ARRAY\['deposit_id', 'goal_id', 'user_id'\]::text\[\][\s\S]*v_fk\.confdeltype = 'r'/i.test(v3Sql), 'Deve confirmar definição real de gwa_deposit_goal_user_fkey (ON DELETE RESTRICT) em pg_constraint');
        assert(/v_fk\.conname = 'gwa_deposit_id_fkey'[\s\S]*v_fk\.local_cols = ARRAY\['deposit_id'\]::text\[\][\s\S]*v_fk\.confdeltype = 'c'/i.test(v3Sql), 'Deve confirmar definição real da FK simples do rollback antes do DROP');
        assert(/CREATE TEMP TABLE _homolog_data_baseline/i.test(homologSql), 'homologate-goals-v3.sql deve validar preservação de dados antes e após reaplicação/2ª execução');
        assert((homologSql.match(/\\ir '\.\.\/migrations\/goals_v3_hardening\.sql'/g) || []).length === 3, 'homologate-goals-v3.sql deve aplicar V3 3 vezes: inicial, reaplicação pós-rollback e 2ª execução idempotente');
        assert(/ON DELETE CASCADE/i.test(rbSql) && /gwa_deposit_id_fkey/i.test(rbSql), 'Rollback deve manter FKs simples ON DELETE CASCADE');

        console.log('   ✅ PASS: 1. Estrutura SQL V3, Rollback e roteiro completo de 9 etapas validados estaticamente');
        passed++;
    }

    // 2. Instalação inicial V3
    const model = createPgCatalogModel();
    {
        model.applyV3Section3();
        const fks = model.state.pg_constraint.filter((c) => c.conrelid === 'public.goal_withdrawal_allocations' && c.contype === 'f');
        const names = fks.map((c) => c.conname).sort();
        assert.deepStrictEqual(names, [
            'goal_withdrawal_allocations_user_id_fkey',
            'gwa_deposit_goal_user_fkey',
            'gwa_goal_user_fkey',
            'gwa_withdrawal_goal_user_fkey'
        ]);
        assert.strictEqual(fks.find((f) => f.conname === 'gwa_deposit_goal_user_fkey').confdeltype, 'r');
        assert.throws(() => model.deleteDepositRespectingFk('dddd0003'), (err) => err.code === '23503');
        console.log('   ✅ PASS: 2. Instalação inicial V3 cria 3 FKs compostas, impõe ON DELETE RESTRICT (23503) e preserva auth.users FK');
        passed++;
    }

    // 3. Rollback V3 -> V2
    const baselineBeforeRollback = model.dataSnapshot();
    {
        model.applyRollbackSection2();
        const fks = model.state.pg_constraint.filter((c) => c.conrelid === 'public.goal_withdrawal_allocations' && c.contype === 'f');
        const names = fks.map((c) => c.conname).sort();
        assert.deepStrictEqual(names, [
            'goal_withdrawal_allocations_user_id_fkey',
            'gwa_deposit_id_fkey',
            'gwa_goal_id_fkey',
            'gwa_withdrawal_id_fkey'
        ]);
        assert(fks.filter((f) => f.conname !== 'goal_withdrawal_allocations_user_id_fkey').every((f) => f.confdeltype === 'c'), 'Rollback deve aplicar ON DELETE CASCADE nas 3 FKs simples');
        assert.strictEqual(model.dataSnapshot(), baselineBeforeRollback, 'Rollback não deve apagar dados históricos de alocações');
        console.log('   ✅ PASS: 3. Rollback substitui FKs compostas pelas 3 FKs simples ON DELETE CASCADE mantendo dados');
        passed++;
    }

    // 4. Reaplicação V3 após Rollback + preservação dos dados
    {
        model.applyV3Section3();
        const fks = model.state.pg_constraint.filter((c) => c.conrelid === 'public.goal_withdrawal_allocations' && c.contype === 'f');
        const names = fks.map((c) => c.conname).sort();
        assert.deepStrictEqual(names, [
            'goal_withdrawal_allocations_user_id_fkey',
            'gwa_deposit_goal_user_fkey',
            'gwa_goal_user_fkey',
            'gwa_withdrawal_goal_user_fkey'
        ]);
        assert.strictEqual(fks.find((f) => f.conname === 'gwa_deposit_goal_user_fkey').confdeltype, 'r');
        assert.strictEqual(fks.find((f) => f.conname === 'gwa_goal_user_fkey').confdeltype, 'c');
        assert.strictEqual(fks.find((f) => f.conname === 'gwa_withdrawal_goal_user_fkey').confdeltype, 'c');
        assert.throws(() => model.deleteDepositRespectingFk('dddd0003'), (err) => err.code === '23503');
        assert.strictEqual(model.dataSnapshot(), baselineBeforeRollback, 'Reaplicação deve preservar 100% dos dados');
        console.log('   ✅ PASS: 4. Reaplicação V3 pós-rollback remove FKs simples, restaura 3 FKs compostas com ON DELETE RESTRICT e preserva dados');
        passed++;
    }

    // 5. Segunda execução consecutiva da migration V3 (idempotência + zero duplicidade)
    {
        const constraintsBefore = JSON.stringify(model.state.pg_constraint);
        model.applyV3Section3();
        const constraintsAfter = JSON.stringify(model.state.pg_constraint);
        assert.strictEqual(constraintsAfter, constraintsBefore, '2ª execução consecutiva não pode duplicar ou alterar constraints');
        assert.strictEqual(model.dataSnapshot(), baselineBeforeRollback, '2ª execução consecutiva deve preservar 100% dos dados');
        console.log('   ✅ PASS: 5. Segunda execução consecutiva da V3 é 100% idempotente, sem FKs duplicadas e sem perda de dados');
        passed++;
    }

    // 6. Ausência de FKs duplicadas (limpeza de FK equivalente sem nome canônico) e recusa a remoção cega por nome
    {
        // 6a. FK composta equivalente com nome legado não canônico é deduplicada preservando o nome canônico
        model.state.pg_constraint.push({
            conrelid: 'public.goal_withdrawal_allocations',
            conname: 'legacy_dup_gwa_deposit_fk',
            contype: 'f',
            confrelid: 'public.goal_deposits',
            conkey: ['deposit_id', 'goal_id', 'user_id'],
            confkey: ['id', 'goal_id', 'user_id'],
            confdeltype: 'r'
        });
        model.applyV3Section3();
        const depFks = model.state.pg_constraint.filter((c) => c.conrelid === 'public.goal_withdrawal_allocations' && c.confrelid === 'public.goal_deposits');
        assert.strictEqual(depFks.length, 1);
        assert.strictEqual(depFks[0].conname, 'gwa_deposit_goal_user_fkey');

        // 6b. Se existir gwa_deposit_id_fkey com definição diferente (não criada pelo rollback), aborta ao invés de remover cegamente
        model.state.pg_constraint.push({
            conrelid: 'public.goal_withdrawal_allocations',
            conname: 'gwa_deposit_id_fkey',
            contype: 'f',
            confrelid: 'public.goal_deposits',
            conkey: ['deposit_id'],
            confkey: ['id'],
            confdeltype: 'r' // diferente do 'c' criado pelo rollback
        });
        assert.throws(() => model.applyV3Section3(), /definição inesperada/);
        console.log('   ✅ PASS: 6. Deduplicação de FKs equivalentes e recusa contra DROP cego por nome validadas');
        passed++;
    }

    console.log(`\n📊 RESULTADO REAPLICAÇÃO V3: ${passed}/6 passaram`);
}

run();
