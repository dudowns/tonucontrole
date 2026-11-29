// ============================================================================
// TONUCONTROLE - TESTE ISOLADO: ASSERÇÕES NEGATIVAS DO ROTEIRO SQL DE HOMOLOGAÇÃO
// Comprova em relação a scripts/homologate-goals-v3.sql:
//   1. Uma operação realmente bloqueada (SQLSTATE + mensagem esperados) passa.
//   2. Uma operação indevidamente permitida faz o teste falhar (nunca engolida).
//   3. Uma exceção inesperada (SQLSTATE distinto ou P0001 com mensagem diversa)
//      NÃO é interpretada como sucesso.
//   4. Auditoria estática de todos os blocos BEGIN...EXCEPTION em
//      scripts/homologate-goals-v3.sql (zero WHEN OTHERS, execução separada).
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const HOMOLOG_SQL_PATH = path.join(ROOT, 'scripts', 'homologate-goals-v3.sql');

// Mapeamento PostgreSQL de nomes simbólicos para SQLSTATE
const PG_ERRNAME_TO_SQLSTATE = {
    insufficient_privilege: '42501',
    unique_violation: '23505',
    check_violation: '23514',
    foreign_key_violation: '23503',
    raise_exception: 'P0001'
};

/**
 * Extrai blocos no padrão:
 *   v_blocked := false; [v_err_msg := NULL;]
 *   BEGIN <op> EXCEPTION WHEN <cond> THEN <handler> END;
 *   IF NOT v_blocked THEN RAISE EXCEPTION '<msg>'; END IF;
 */
function extractNegativeAssertionBlocks(sqlText) {
    const blocks = [];
    const re = /v_blocked\s*:=\s*false;\s*(?:v_err_msg\s*:=\s*NULL;\s*)?BEGIN([\s\S]*?)EXCEPTION\s+WHEN\s+([^\n]+?)\s+THEN([\s\S]*?)END;\s*IF\s+NOT\s+v_blocked\s+THEN\s*RAISE\s+EXCEPTION\s+'([^']+)'/g;
    let match;
    while ((match = re.exec(sqlText)) !== null) {
        const [, body, whenClause, handler, failMsg] = match;
        blocks.push({
            index: blocks.length + 1,
            body: body.trim(),
            whenClause: whenClause.trim(),
            handler: handler.trim(),
            failMsg
        });
    }
    return blocks;
}

/**
 * Interpreta exatamente a cláusula EXCEPTION + IF NOT v_blocked de um bloco PL/pgSQL
 * extraído do roteiro SQL para testar os 3 comportamentos em runtime.
 */
function executeExtractedPlpgsqlBlock(block, opSimulator) {
    let expectedSqlstate = null;
    const sqlstateMatch = block.whenClause.match(/^sqlstate\s+'([0-9A-Z]{5})'$/i);
    if (sqlstateMatch) {
        expectedSqlstate = sqlstateMatch[1].toUpperCase();
    } else if (PG_ERRNAME_TO_SQLSTATE[block.whenClause.toLowerCase()]) {
        expectedSqlstate = PG_ERRNAME_TO_SQLSTATE[block.whenClause.toLowerCase()];
    } else {
        throw new Error(`Cláusula EXCEPTION não suportada: WHEN ${block.whenClause}`);
    }

    const likeMatch = block.handler.match(/IF\s+v_err_msg\s+NOT\s+LIKE\s+'([^']+)'\s+THEN\s*RAISE\s+EXCEPTION\s+'([^']+)'/i);
    let expectedLikeRegex = null;
    if (likeMatch) {
        const pattern = likeMatch[1]
            .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            .replace(/%/g, '.*')
            .replace(/_/g, '.');
        expectedLikeRegex = new RegExp(`^${pattern}$`, 'i');
    }

    // Semântica fiel de PL/pgSQL:
    //   1. Executa opSimulator() dentro do sub-bloco BEGIN ... EXCEPTION ... END;
    //   2. Somente captura se sqlstate === expectedSqlstate (WHEN OTHERS jamais existe).
    //   3. Se o handler verificar GET STACKED DIAGNOSTICS / v_err_msg NOT LIKE ...,
    //      um RAISE EXCEPTION dentro do handler propaga para fora do bloco (não se auto-captura).
    //   4. Fora do sub-bloco: IF NOT v_blocked THEN RAISE EXCEPTION failMsg.
    let v_blocked = false;

    try {
        opSimulator();
    } catch (err) {
        const actualSqlstate = (err && err.sqlstate ? String(err.sqlstate) : 'P0001').toUpperCase();
        if (actualSqlstate !== expectedSqlstate) {
            // Exceção inesperada NÃO é capturada pelo handler
            throw err;
        }
        if (expectedLikeRegex) {
            const actualMsg = err && err.message ? String(err.message) : '';
            if (!expectedLikeRegex.test(actualMsg)) {
                const unexpectedMsgErr = new Error(likeMatch[2].replace('%', actualMsg));
                unexpectedMsgErr.sqlstate = 'P0001';
                throw unexpectedMsgErr;
            }
        }
        v_blocked = true;
    }

    if (!v_blocked) {
        const notBlockedErr = new Error(block.failMsg);
        notBlockedErr.sqlstate = 'P0001';
        throw notBlockedErr;
    }

    return { passed: true, blocked: v_blocked };
}

function run() {
    console.log('======================================================');
    console.log('🧪 TESTES: ASSERÇÕES NEGATIVAS (homologate-goals-v3.sql)');
    console.log('======================================================');

    const homologSql = fs.readFileSync(HOMOLOG_SQL_PATH, 'utf8');
    let passed = 0;

    // 1. Auditoria estática: zero WHEN OTHERS e nenhum RAISE EXCEPTION dentro do TRY
    {
        assert(!/WHEN\s+OTHERS/i.test(homologSql), 'scripts/homologate-goals-v3.sql não pode conter WHEN OTHERS');

        // Garante que todos os blocos BEGIN ... EXCEPTION ... END; do arquivo foram extraídos
        const rawExceptionClauses = (homologSql.match(/\bEXCEPTION\s+WHEN\b/gi) || []).length;
        const blocks = extractNegativeAssertionBlocks(homologSql);

        assert.strictEqual(
            blocks.length,
            rawExceptionClauses,
            `Todos os ${rawExceptionClauses} blocos EXCEPTION WHEN devem usar v_blocked + IF NOT v_blocked fora do BEGIN...END (encontrados ${blocks.length})`
        );
        assert.strictEqual(blocks.length, 25, `Esperados 25 blocos de asserção negativa no roteiro SQL, encontrados ${blocks.length}`);

        for (const blk of blocks) {
            assert(
                !/RAISE\s+EXCEPTION/i.test(blk.body),
                `Bloco #${blk.index} não pode conter RAISE EXCEPTION antes de EXCEPTION (risco de auto-captura)`
            );
            if (blk.whenClause.toLowerCase() === "sqlstate 'p0001'") {
                assert(
                    /GET\s+STACKED\s+DIAGNOSTICS\s+v_err_msg\s*=\s*MESSAGE_TEXT/i.test(blk.handler) &&
                    /IF\s+v_err_msg\s+NOT\s+LIKE/i.test(blk.handler),
                    `Bloco #${blk.index} (P0001) deve inspecionar MESSAGE_TEXT via GET STACKED DIAGNOSTICS`
                );
            }
        }

        console.log(`   ✅ PASS: 1. Auditoria estática (${blocks.length}/25 blocos separados, zero WHEN OTHERS)`);
        passed++;
    }

    const blocks = extractNegativeAssertionBlocks(homologSql);
    const findBlock = (needle) => {
        const b = blocks.find((item) => item.body.includes(needle));
        assert(b, `Bloco não encontrado para: ${needle}`);
        return b;
    };

    const targetCases = [
        {
            name: 'Bloqueio cross-tenant INSERT goals com user_id de B (42501)',
            block: findBlock("'Forjada User B'"),
            expectedErr: { sqlstate: '42501', message: 'new row violates row-level security policy for table "goals"' },
            wrongP0001Msg: 'Erro genérico'
        },
        {
            name: 'Bloqueio cross-tenant aporte (User A -> User B)',
            block: findBlock('register_goal_deposit(gen_random_uuid(), v_goal_b1'),
            expectedErr: { sqlstate: 'P0001', message: 'Meta não encontrada, arquivada ou sem permissão de acesso' },
            wrongP0001Msg: 'Valor do aporte deve ser maior que zero'
        },
        {
            name: 'Bloqueio cross-tenant resgate (User A -> User B)',
            block: findBlock('register_goal_withdrawal(gen_random_uuid(), v_goal_b1'),
            expectedErr: { sqlstate: 'P0001', message: 'Meta não encontrada, arquivada ou sem permissão de acesso' },
            wrongP0001Msg: 'Valor do resgate deve ser maior que zero'
        },
        {
            name: 'Bloqueio cross-tenant archive_goal (User A -> User B)',
            block: findBlock('archive_goal(v_goal_b1)'),
            expectedErr: { sqlstate: 'P0001', message: 'Meta não encontrada ou sem permissão de acesso' },
            wrongP0001Msg: 'Usuário não autenticado'
        },
        {
            name: 'Bloqueio cross-tenant remove_goal_deposit (User A -> User B)',
            block: findBlock("remove_goal_deposit('dddd0099-0000-4000-8000-000000000099')"),
            expectedErr: { sqlstate: 'P0001', message: 'Sem permissão para excluir aporte de outro usuário' },
            wrongP0001Msg: 'Identificador do aporte é obrigatório'
        },
        {
            name: 'Bloqueio cross-tenant remove_goal_withdrawal (User A -> User B)',
            block: findBlock("remove_goal_withdrawal('wwww0098-0000-4000-8000-000000000098')"),
            expectedErr: { sqlstate: 'P0001', message: 'Sem permissão para excluir resgate de outro usuário' },
            wrongP0001Msg: 'Identificador do resgate é obrigatório'
        },
        {
            name: 'Bloqueio de resgate acima do saldo',
            block: findBlock('register_goal_withdrawal(gen_random_uuid(), v_goal_new, 999.00'),
            expectedErr: { sqlstate: 'P0001', message: 'Saldo insuficiente na meta (disponível: 200.00, solicitado: 999.00)' },
            wrongP0001Msg: 'Usuário não autenticado'
        },
        {
            name: 'Bloqueio de remoção de aporte consumido pelo FIFO',
            block: findBlock('remove_goal_deposit(v_dep_nodate)'),
            expectedErr: { sqlstate: 'P0001', message: 'Aporte possui R$ 200.00 já consumido(s) por resgates FIFO. Estorne os resgates dependentes antes de removê-lo.' },
            wrongP0001Msg: 'Sem permissão para excluir aporte de outro usuário'
        },
        {
            name: 'Bloqueio de aporte em meta arquivada',
            block: findBlock('register_goal_deposit(gen_random_uuid(), v_goal_new, 50.00'),
            expectedErr: { sqlstate: 'P0001', message: 'Meta não encontrada, arquivada ou sem permissão de acesso' },
            wrongP0001Msg: 'Data do aporte inválida'
        },
        {
            name: 'Bloqueio ON DELETE RESTRICT em aporte alocado (23503)',
            block: findBlock('DELETE FROM public.goal_deposits WHERE id = v_allocated_dep_id'),
            expectedErr: { sqlstate: '23503', message: 'update or delete on table "goal_deposits" violates foreign key constraint' },
            wrongP0001Msg: 'Erro genérico não-23503'
        }
    ];

    // 2. Uma operação realmente bloqueada PASSA
    {
        for (const tc of targetCases) {
            const res = executeExtractedPlpgsqlBlock(tc.block, () => {
                const err = new Error(tc.expectedErr.message);
                err.sqlstate = tc.expectedErr.sqlstate;
                throw err;
            });
            assert.strictEqual(res.passed, true, `${tc.name} deveria passar quando bloqueada corretamente`);
        }
        console.log('   ✅ PASS: 2. Operações realmente bloqueadas passam em todos os cenários');
        passed++;
    }

    // 3. Uma operação indevidamente permitida FAZ O TESTE FALHAR (sem auto-captura!)
    {
        for (const tc of targetCases) {
            assert.throws(
                () => executeExtractedPlpgsqlBlock(tc.block, () => {
                    // Simula bug: função executou normalmente sem bloquear!
                    return { already_processed: false };
                }),
                (err) => err.message === tc.block.failMsg,
                `${tc.name} deveria falhar com "${tc.block.failMsg}" quando indevidamente permitida`
            );
        }
        console.log('   ✅ PASS: 3. Operações indevidamente permitidas fazem o teste falhar explicitamente');
        passed++;
    }

    // 4. Uma exceção inesperada (SQLSTATE distinto ou P0001 com mensagem errada) NÃO é interpretada como sucesso
    {
        for (const tc of targetCases) {
            // 4a. SQLSTATE inesperado (ex.: coluna inexistente 42703 / função inexistente 42883 / erro de sintaxe 42601)
            assert.throws(
                () => executeExtractedPlpgsqlBlock(tc.block, () => {
                    const err = new Error('column "xyz" does not exist');
                    err.sqlstate = '42703';
                    throw err;
                }),
                (err) => err.sqlstate === '42703',
                `${tc.name} não pode tratar SQLSTATE inesperado (42703) como sucesso`
            );

            // 4b. Para blocos P0001, P0001 com mensagem divergente também deve falhar
            if (tc.expectedErr.sqlstate === 'P0001') {
                assert.throws(
                    () => executeExtractedPlpgsqlBlock(tc.block, () => {
                        const err = new Error(tc.wrongP0001Msg);
                        err.sqlstate = 'P0001';
                        throw err;
                    }),
                    (err) => /mensagem inesperada/i.test(err.message),
                    `${tc.name} não pode tratar P0001 com mensagem divergente como sucesso`
                );
            }
        }
        console.log('   ✅ PASS: 4. Exceções inesperadas (SQLSTATE ou mensagem divergente) falham e não são tratadas como sucesso');
        passed++;
    }

    // 5. Cobertura integral das colunas V2 + V3 no snapshot e independência pré-migration em capture_phase_snapshot
    {
        const expectedSchemaColumns = {
            goals: [
                'id', 'user_id', 'type', 'title', 'category', 'target_amount', 'current_amount',
                'target_year', 'postponed_to', 'deadline', 'color', 'completed', 'completed_at',
                'cdi_percent', 'milestones_fired', 'created_at', 'updated_at', 'deleted_at'
            ],
            goal_deposits: [
                'id', 'goal_id', 'user_id', 'amount', 'deposit_date', 'source', 'note',
                'client_request_id', 'created_at'
            ],
            goal_withdrawals: [
                'id', 'goal_id', 'user_id', 'amount', 'withdrawal_date', 'reason',
                'client_request_id', 'created_at'
            ],
            goal_yields: [
                'id', 'goal_id', 'user_id', 'deposit_id', 'gross_yield', 'iof_tax',
                'ir_tax', 'net_yield', 'reference_date', 'created_at'
            ],
            goal_withdrawal_allocations: [
                'id', 'user_id', 'goal_id', 'withdrawal_id', 'deposit_id', 'allocation_source',
                'allocation_order', 'consumed_principal', 'deposit_date_snapshot',
                'withdrawal_date_snapshot', 'days_held', 'created_at'
            ],
            goal_history_archive: [
                'archive_id', 'original_goal_id', 'user_id', 'goal_snapshot', 'deposits_snapshot',
                'withdrawals_snapshot', 'allocations_snapshot', 'yields_snapshot',
                'archived_reason', 'archived_at'
            ]
        };

        const captureMatch = homologSql.match(/CREATE FUNCTION pg_temp\.capture_phase_snapshot[\s\S]*?\$\$;/);
        assert(captureMatch, 'Função pg_temp.capture_phase_snapshot não encontrada');
        const captureFn = captureMatch[0];

        assert(/FROM information_schema\.columns/i.test(captureFn) && /FULL OUTER JOIN actual_cols/i.test(captureFn) && /FALHA DE COBERTURA DO SNAPSHOT/i.test(captureFn), 'Snapshot deve validar dinamicamente ausentes e não mapeadas em information_schema.columns');
        assert(/v_missing_cols IS NOT NULL OR v_unmapped_cols IS NOT NULL/i.test(captureFn), 'Snapshot deve abortar tanto para coluna ausente quanto para não mapeada');
        assert(/md5\(\(to_jsonb\(g\) - 'deleted_at'\)::text\)/i.test(captureFn), 'goals_core deve usar to_jsonb(g) - deleted_at');
        assert(/goals_deleted_at/i.test(captureFn) && /'deleted_at', g\.deleted_at/i.test(captureFn), 'goals_deleted_at deve preservar deleted_at independentemente');
        assert(/md5\(to_jsonb\(d\)::text\)/i.test(captureFn), 'goal_deposits deve usar to_jsonb(d)');
        assert(/md5\(to_jsonb\(w\)::text\)/i.test(captureFn), 'goal_withdrawals deve usar to_jsonb(w)');
        assert(/md5\(to_jsonb\(y\)::text\)/i.test(captureFn), 'goal_yields deve usar to_jsonb(y)');
        assert(/goal_withdrawal_allocations_exact[\s\S]*md5\(to_jsonb\(a\)::text\)/i.test(captureFn), 'goal_withdrawal_allocations_exact deve usar to_jsonb(a) integral');
        assert(/EXECUTE \$sql\$[\s\S]*FROM public\.goal_withdrawal_allocations a[\s\S]*\$sql\$ USING p_phase/i.test(captureFn), 'goal_withdrawal_allocations deve estar isolada em EXECUTE no snapshot');
        assert(/EXECUTE \$sql\$[\s\S]*FROM public\.goal_history_archive h[\s\S]*\$sql\$ USING p_phase/i.test(captureFn), 'goal_history_archive deve estar isolada em EXECUTE no snapshot');
        assert(/'goal_withdrawal_allocations_exact'/.test(homologSql), 'Rollback deve validar preservação exata (0 exclusões) em goal_withdrawal_allocations_exact');
        assert(/v_dup_index_defs[\s\S]*v_dup_triggers[\s\S]*v_dup_policies[\s\S]*v_public_policies/i.test(homologSql), 'Etapa 9 deve confirmar zero índices, triggers e políticas duplicadas ou {public}');

        for (const [tbl, cols] of Object.entries(expectedSchemaColumns)) {
            for (const col of cols) {
                assert(captureFn.includes(`('${tbl}', '${col}')`), `Coluna real ${tbl}.${col} ausente na verificação de information_schema.columns de capture_phase_snapshot`);
            }
        }

        // Confirma também contra os DDL reais do repositório (goals.sql + goals_v2_additive.sql + goals_v3_hardening.sql)
        const baseSql = fs.readFileSync(path.join(ROOT, 'pages', 'Tabelas sql', 'goals.sql'), 'utf8');
        const v2Sql = fs.readFileSync(path.join(ROOT, 'migrations', 'goals_v2_additive.sql'), 'utf8');
        const v3Sql = fs.readFileSync(path.join(ROOT, 'migrations', 'goals_v3_hardening.sql'), 'utf8');

        for (const col of expectedSchemaColumns.goals.filter((c) => c !== 'deleted_at')) {
            assert(baseSql.includes(col) || v2Sql.includes(col), `Coluna V2 goals.${col} não encontrada no schema base/V2`);
        }
        assert(/ADD COLUMN IF NOT EXISTS deleted_at/i.test(v3Sql), 'Coluna V3 goals.deleted_at deve existir na V3');

        console.log('   ✅ PASS: 5. Cobertura integral das colunas V2/V3 (information_schema.columns + to_jsonb) e execução segura pré-V3 validadas');
        passed++;
    }

    console.log(`\n📊 RESULTADO ASSERÇÕES NEGATIVAS SQL: ${passed}/5 passaram`);
}

run();
