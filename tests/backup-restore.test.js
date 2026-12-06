// ==========================================================================
// TONUCONTROLE - BACKUP & RESTAURAÇÃO (INTEGRIDADE, CATEGORIAS, RESERVA, DEDUP)
// Simula exportação e restauração completa Desktop (js/financial-tools.js)
// e Mobile (pages/mobile/settings.html) contra um mock stateful do Supabase
// com validação de FK de categorias e trigger Goal V3.
// ==========================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');

function createStorageMock(initial = {}) {
    const store = new Map(Object.entries(initial));
    return {
        getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
        setItem: (k, v) => { store.set(String(k), String(v)); },
        removeItem: (k) => { store.delete(String(k)); },
        clear: () => { store.clear(); },
        _dump: () => Object.fromEntries(store.entries())
    };
}

function createStatefulSupabaseMock({ user, initialDb = {} }) {
    let seq = 1;
    const nextUuid = (prefix = 'uuid') => `${prefix}-${String(seq++).padStart(4, '0')}-${crypto.randomUUID().slice(0, 8)}`;

    const db = {
        profiles: JSON.parse(JSON.stringify(initialDb.profiles || [])),
        categories: JSON.parse(JSON.stringify(initialDb.categories || [])),
        transactions: JSON.parse(JSON.stringify(initialDb.transactions || [])),
        goals: JSON.parse(JSON.stringify(initialDb.goals || [])),
        investments: JSON.parse(JSON.stringify(initialDb.investments || [])),
        dividends: JSON.parse(JSON.stringify(initialDb.dividends || [])),
        corporate_events: JSON.parse(JSON.stringify(initialDb.corporate_events || [])),
        monthly_budgets: JSON.parse(JSON.stringify(initialDb.monthly_budgets || [])),
        goal_movements: []
    };

    const stats = {
        inserts: {},
        updates: {},
        rpcs: []
    };
    const authUpdates = [];

    const bump = (map, table, n = 1) => {
        map[table] = (map[table] || 0) + n;
    };

    function validateForeignKeysAndTriggers(table, row, existingRow = null) {
        if ((table === 'transactions' || table === 'monthly_budgets') && row.category_id != null && row.category_id !== '') {
            const exists = db.categories.some(c => String(c.id) === String(row.category_id) && String(c.user_id) === String(row.user_id));
            if (!exists) {
                return { message: `violates foreign key constraint "${table}_category_id_fkey" (orphan category_id=${row.category_id})`, code: '23503' };
            }
        }
        // Simula trigger V3 de goals (migrations/goals_v3_hardening.sql)
        if (table === 'goals') {
            const gType = row.type || existingRow?.type || 'financial';
            if (!existingRow && gType === 'financial' && Number(row.current_amount || 0) !== 0) {
                return { message: 'Metas financeiras devem iniciar com saldo 0 e receber aportes via register_goal_deposit.', code: 'P0001' };
            }
            if (existingRow && gType === 'financial' && row.current_amount !== undefined && Number(row.current_amount) !== Number(existingRow.current_amount || 0)) {
                return { message: 'Alteração direta de current_amount bloqueada pelo trigger V3.', code: 'P0001' };
            }
        }
        return null;
    }

    function from(table) {
        const state = {
            op: null,
            payload: null,
            filters: [],
            wantSingle: false,
            wantMaybeSingle: false,
            wantSelectAfterWrite: false
        };

        const applyFilters = (rows) => rows.filter((r) => state.filters.every(([k, v]) => String(r[k]) === String(v)));

        const execute = async () => {
            const rows = db[table];
            if (!rows) return { data: null, error: { message: `Unknown table ${table}`, code: '42P01' } };

            if (state.op === 'select') {
                const matched = applyFilters(rows).map((r) => JSON.parse(JSON.stringify(r)));
                if (state.wantSingle) {
                    return matched.length === 1
                        ? { data: matched[0], error: null }
                        : { data: null, error: { message: 'Expected single row', code: 'PGRST116' } };
                }
                if (state.wantMaybeSingle) {
                    return { data: matched[0] || null, error: null };
                }
                return { data: matched, error: null };
            }

            if (state.op === 'insert') {
                const items = Array.isArray(state.payload) ? state.payload : [state.payload];
                const inserted = [];
                for (const item of items) {
                    const copy = JSON.parse(JSON.stringify(item));
                    if (!copy.id) {
                        copy.id = nextUuid(table.slice(0, 3));
                    }
                    const err = validateForeignKeysAndTriggers(table, copy, null);
                    if (err) return { data: null, error: err };
                    rows.push(copy);
                    inserted.push(JSON.parse(JSON.stringify(copy)));
                }
                bump(stats.inserts, table, inserted.length);
                if (state.wantSelectAfterWrite) {
                    return state.wantSingle
                        ? { data: inserted[0] || null, error: null }
                        : { data: inserted, error: null };
                }
                return { data: inserted, error: null };
            }

            if (state.op === 'update') {
                const matched = applyFilters(rows);
                const updated = [];
                for (const row of matched) {
                    const candidate = { ...row, ...JSON.parse(JSON.stringify(state.payload)) };
                    const err = validateForeignKeysAndTriggers(table, candidate, row);
                    if (err) return { data: null, error: err };
                    Object.assign(row, candidate);
                    updated.push(JSON.parse(JSON.stringify(row)));
                }
                bump(stats.updates, table, updated.length);
                if (state.wantSelectAfterWrite) {
                    return state.wantSingle
                        ? { data: updated[0] || null, error: null }
                        : { data: updated, error: null };
                }
                return { data: updated, error: null };
            }

            return { data: null, error: null };
        };

        const builder = {
            select() {
                if (state.op === 'insert' || state.op === 'update') {
                    state.wantSelectAfterWrite = true;
                } else {
                    state.op = 'select';
                }
                return builder;
            },
            insert(payload) {
                state.op = 'insert';
                state.payload = payload;
                return builder;
            },
            update(payload) {
                state.op = 'update';
                state.payload = payload;
                return builder;
            },
            eq(col, val) {
                state.filters.push([col, val]);
                return builder;
            },
            single() {
                state.wantSingle = true;
                return execute();
            },
            maybeSingle() {
                state.wantMaybeSingle = true;
                return execute();
            },
            then(resolve, reject) {
                return execute().then(resolve, reject);
            }
        };
        return builder;
    }

    const client = {
        from,
        auth: {
            async getUser() {
                return { data: { user }, error: null };
            },
            async updateUser(payload) {
                authUpdates.push(payload);
                if (payload?.data) {
                    user.user_metadata = { ...(user.user_metadata || {}), ...payload.data };
                }
                return { data: { user }, error: null };
            }
        },
        async rpc(fnName, params) {
            stats.rpcs.push({ fnName, params });
            if (fnName === 'register_goal_deposit') {
                const goal = db.goals.find((g) => String(g.id) === String(params.p_goal_id));
                if (!goal) return { data: null, error: { message: 'Goal not found' } };
                const amt = Number(params.p_amount || 0);
                goal.current_amount = Math.round(((Number(goal.current_amount || 0) + amt) * 100)) / 100;
                if (Number(goal.target_amount || 0) > 0 && goal.current_amount >= Number(goal.target_amount)) {
                    goal.completed = true;
                }
                db.goal_movements.push({ ...params });
                return { data: goal, error: null };
            }
            return { data: null, error: { message: `Unknown RPC ${fnName}` } };
        }
    };

    return { client, db, stats, authUpdates };
}

function createSandboxBase({ user, supabaseClient, localStorage }) {
    const exportedBlobs = [];
    const reserveSavedCalls = [];
    let reserveState = null;

    const noop = () => {};
    const makeEl = (tag = 'div') => ({
        tagName: String(tag).toUpperCase(),
        style: {},
        className: '',
        textContent: '',
        innerHTML: '',
        value: '',
        href: '',
        download: '',
        dataset: {},
        classList: { add: noop, remove: noop, toggle: noop, contains: () => false, replace: noop },
        addEventListener: noop,
        removeEventListener: noop,
        setAttribute: noop,
        getAttribute: () => null,
        appendChild: noop,
        removeChild: noop,
        remove: noop,
        click: noop,
        querySelector: () => null,
        querySelectorAll: () => []
    });

    class MockBlob {
        constructor(parts, opts) {
            this.parts = parts;
            this.type = opts?.type || '';
            this.textContent = parts.map((p) => String(p)).join('');
            exportedBlobs.push(this.textContent);
        }
    }

    const ctx = vm.createContext({
        window: null,
        self: null,
        globalThis: null,
        currentUser: user,
        supabaseClient,
        localStorage,
        sessionStorage: createStorageMock(),
        Blob: MockBlob,
        URL: {
            createObjectURL: () => 'blob:mock-url',
            revokeObjectURL: noop
        },
        document: {
            readyState: 'complete',
            body: makeEl('body'),
            head: makeEl('head'),
            documentElement: makeEl('html'),
            addEventListener: noop,
            removeEventListener: noop,
            getElementById: () => makeEl('div'),
            querySelector: () => makeEl('div'),
            querySelectorAll: () => [],
            createElement: (tag) => makeEl(tag)
        },
        location: { hostname: 'localhost', pathname: '/pages/mobile/settings.html', origin: 'http://localhost', search: '', hash: '' },
        navigator: { userAgent: 'NodeTest', onLine: true, vibrate: noop },
        matchMedia: () => ({ matches: false, addEventListener: noop, removeEventListener: noop }),
        addEventListener: noop,
        removeEventListener: noop,
        dispatchEvent: noop,
        setTimeout: noop,
        clearTimeout: noop,
        setInterval: noop,
        clearInterval: noop,
        fetch: () => Promise.resolve({ ok: false, json: () => Promise.resolve({}) }),
        console: { log: noop, warn: noop, error: noop, info: noop },
        crypto: crypto.webcrypto,
        Intl,
        Math,
        Date,
        JSON,
        Promise,
        Set,
        Map,
        Array,
        Object,
        Number,
        String,
        Boolean,
        Error,
        URLSearchParams,
        formatCurrency: (v) => `R$ ${(Number(v) || 0).toFixed(2).replace('.', ',')}`,
        formatDate: (v) => String(v || ''),
        toggleTheme: noop,
        colorTo15PercentAlpha: (c) => c,
        showToast: noop,
        TonuConfirm: async () => true,
        TonuReserve: {
            getState: (uid) => {
                if (reserveState) return reserveState;
                const raw = localStorage.getItem('tonu_reserve_cash_' + uid);
                return raw ? JSON.parse(raw) : { balance: 0, updatedAt: null, history: [] };
            },
            saveState: (nextState, uid, opts) => {
                reserveState = JSON.parse(JSON.stringify(nextState));
                reserveSavedCalls.push({ nextState: reserveState, uid, opts });
                localStorage.setItem('tonu_reserve_cash_' + uid, JSON.stringify(reserveState));
                return reserveState;
            }
        }
    });

    ctx.window = ctx;
    ctx.self = ctx;
    ctx.globalThis = ctx;

    return { ctx, exportedBlobs, reserveSavedCalls };
}

function loadDesktopTools(ctx) {
    const code = fs.readFileSync(path.join(ROOT, 'js/financial-tools.js'), 'utf8');
    vm.runInContext(code, ctx, { filename: 'js/financial-tools.js' });
}

function loadMobileSettingsScript(ctx) {
    const html = fs.readFileSync(path.join(ROOT, 'pages/mobile/settings.html'), 'utf8');
    const marker = '<script src="../../js/mobile/ui.js';
    const markerIdx = html.indexOf(marker);
    assert.ok(markerIdx !== -1, 'Marcador de script inline não encontrado em pages/mobile/settings.html');
    const afterUi = html.indexOf('<script>', markerIdx);
    const endScript = html.lastIndexOf('</script>');
    assert.ok(afterUi !== -1 && endScript > afterUi, 'Bloco <script> principal de settings.html não localizado');
    const scriptBody = html.slice(afterUi + '<script>'.length, endScript);
    vm.runInContext(scriptBody, ctx, { filename: 'pages/mobile/settings.html#inline' });
}

function buildSourceSeedData(sourceUserId) {
    const reserve = {
        balance: 3450.75,
        updatedAt: '2026-12-05T18:30:00.000Z',
        history: [
            {
                id: 'res-hist-1',
                type: 'deposit',
                amount: 3450.75,
                previousBalance: 0,
                newBalance: 3450.75,
                monthKey: '2026-12',
                date: '2026-12-05',
                note: 'Reserva inicial',
                createdAt: '2026-12-05T18:30:00.000Z'
            }
        ]
    };

    const initialDb = {
        profiles: [
            { id: sourceUserId, full_name: 'Usuário Origem', currency: 'BRL', reserve_data: reserve }
        ],
        categories: [
            { id: 'old-cat-food', user_id: sourceUserId, name: 'Alimentação', type: 'expense', color: '#ef4444', icon: 'utensils' },
            { id: 'old-cat-salary', user_id: sourceUserId, name: 'Salário', type: 'income', color: '#10b981', icon: 'wallet' }
        ],
        transactions: [
            { id: 'old-tx-1', user_id: sourceUserId, type: 'expense', amount: 185.40, date: '2026-12-01', description: 'Supermercado Central', category_id: 'old-cat-food', is_bill: false },
            { id: 'old-tx-2', user_id: sourceUserId, type: 'income', amount: 5200.00, date: '2026-12-02', description: 'Salário Mensal', category_id: 'old-cat-salary', is_bill: false },
            { id: 'old-bill-1', user_id: sourceUserId, type: 'expense', amount: 240.00, date: '2026-12-05', due_date: '2026-12-10', description: 'Energia Elétrica', category_id: 'old-cat-food', is_bill: true, paid: false }
        ],
        goals: [
            { id: 'old-goal-1', user_id: sourceUserId, title: 'Fundo de Férias', type: 'financial', target_amount: 5000, current_amount: 1200, target_year: 2027, completed: false },
            { id: 'old-goal-2', user_id: sourceUserId, title: 'Ler 12 livros', type: 'personal', target_amount: 12, current_amount: 4, target_year: 2026, completed: false }
        ],
        investments: [
            { id: 'old-inv-1', user_id: sourceUserId, ticker: 'PETR4', type: 'acao', operation: 'buy', date: '2026-11-15', quantity: 100, price: 38.50 }
        ],
        dividends: [
            { id: 'old-div-1', user_id: sourceUserId, ticker: 'PETR4', type: 'dividendo', payment_date: '2026-12-01', total_value: 145.00 }
        ],
        corporate_events: [
            { id: 'old-ev-1', user_id: sourceUserId, ticker: 'ITUB4', event_type: 'bonificacao', event_date: '2026-10-10', factor: 1.1 }
        ],
        monthly_budgets: [
            { id: 'old-mb-1', user_id: sourceUserId, month: '2026-12', category_id: 'old-cat-food', limit_amount: 900 }
        ]
    };

    const initialLocalStorage = {
        ['tonu_reserve_cash_' + sourceUserId]: JSON.stringify(reserve),
        ['tonu_budget_limits_' + sourceUserId]: JSON.stringify({ 'old-cat-food': 900 }),
        ['tonu_budget_namemap_' + sourceUserId]: JSON.stringify({ 'Alimentação': 'old-cat-food' }),
        ['tonu_budget_threshold_' + sourceUserId]: '85'
    };

    return { reserve, initialDb, initialLocalStorage };
}

function assertConsistencyAfterRestore({ db, localStorage, reserveSavedCalls, authUpdates, targetUserId, expectedReserve }) {
    // 1. Caixa Reserva restaurado em profiles, localStorage, Auth metadata e TonuReserve
    assert.strictEqual(db.profiles.length, 1, 'Deve existir exatamente 1 profile para o usuário');
    assert.ok(db.profiles[0].reserve_data, 'profiles.reserve_data deve estar preenchido após restauração');
    assert.strictEqual(db.profiles[0].reserve_data.balance, expectedReserve.balance, 'Saldo do Caixa Reserva no Supabase deve bater');
    assert.strictEqual(db.profiles[0].reserve_data.history.length, 1, 'Histórico do Caixa Reserva deve ser preservado');

    const localReserve = JSON.parse(localStorage.getItem('tonu_reserve_cash_' + targetUserId) || 'null');
    assert.ok(localReserve && localReserve.balance === expectedReserve.balance, 'localStorage do Caixa Reserva deve bater');
    assert.ok(reserveSavedCalls.length >= 1, 'TonuReserve.saveState deve ter sido acionado');
    assert.ok(authUpdates.length >= 1 && authUpdates[0].data.tonu_reserve_data.balance === expectedReserve.balance, 'auth.updateUser deve receber tonu_reserve_data');

    // 2. Categorias recebem novos UUIDs (não os IDs antigos de outro usuário) e transações/bills/orçamentos apontam para os novos UUIDs
    const foodCat = db.categories.find((c) => c.name === 'Alimentação');
    const salaryCat = db.categories.find((c) => c.name === 'Salário');
    assert.ok(foodCat && foodCat.id !== 'old-cat-food', 'Categoria Alimentação deve receber novo UUID');
    assert.ok(salaryCat && salaryCat.id !== 'old-cat-salary', 'Categoria Salário deve receber novo UUID');

    const txFood = db.transactions.find((t) => t.description === 'Supermercado Central');
    const txSalary = db.transactions.find((t) => t.description === 'Salário Mensal');
    const billEnergy = db.transactions.find((t) => t.description === 'Energia Elétrica' && t.is_bill === true);
    assert.strictEqual(txFood.category_id, foodCat.id, 'Transação deve apontar para o novo UUID de Alimentação');
    assert.strictEqual(txSalary.category_id, salaryCat.id, 'Transação deve apontar para o novo UUID de Salário');
    assert.strictEqual(billEnergy.category_id, foodCat.id, 'Conta a pagar (bill) deve apontar para o novo UUID de Alimentação');

    const mb = db.monthly_budgets[0];
    assert.strictEqual(mb.category_id, foodCat.id, 'Orçamento mensal deve apontar para o novo UUID de Alimentação');

    const restoredLimits = JSON.parse(localStorage.getItem('tonu_budget_limits_' + targetUserId) || '{}');
    assert.strictEqual(restoredLimits[foodCat.id], 900, 'Limite de orçamento local deve remapear old-cat-food -> novo UUID');
    assert.strictEqual(restoredLimits['old-cat-food'], undefined, 'Chave antiga de orçamento não deve sobrar órfã');

    const restoredNameMap = JSON.parse(localStorage.getItem('tonu_budget_namemap_' + targetUserId) || '{}');
    assert.strictEqual(restoredNameMap['Alimentação'], foodCat.id, 'budget_namemap deve remapear para o novo UUID');
    assert.strictEqual(localStorage.getItem('tonu_budget_threshold_' + targetUserId), '85', 'budget_threshold deve ser restaurado');

    // 3. Metas: financeira restaurada via RPC sem violar trigger V3
    const finGoal = db.goals.find((g) => g.title === 'Fundo de Férias');
    const perGoal = db.goals.find((g) => g.title === 'Ler 12 livros');
    assert.strictEqual(finGoal.current_amount, 1200, 'Meta financeira deve ter saldo exato de 1200 via RPC');
    assert.strictEqual(perGoal.current_amount, 4, 'Meta pessoal deve manter progresso 4');
}

async function runBackupRestoreTests() {
    const results = [];

    async function test(name, fn) {
        try {
            await fn();
            results.push({ name, passed: true });
        } catch (err) {
            results.push({ name, passed: false, error: err.message });
        }
    }

    // ------------------------------------------------------------------
    // TESTE 1: Desktop Export -> Restore em conta limpa -> Re-restore (sem duplicar)
    // ------------------------------------------------------------------
    await test('Desktop: Exporta reserve_data, remapeia categorias e não duplica no re-restore', async () => {
        const sourceUid = 'user-src-desktop';
        const { reserve, initialDb, initialLocalStorage } = buildSourceSeedData(sourceUid);
        const srcMock = createStatefulSupabaseMock({
            user: { id: sourceUid, email: 'origem@tonu.app', user_metadata: {} },
            initialDb
        });
        const srcSandbox = createSandboxBase({
            user: { id: sourceUid, email: 'origem@tonu.app', user_metadata: {} },
            supabaseClient: srcMock.client,
            localStorage: createStorageMock(initialLocalStorage)
        });
        loadDesktopTools(srcSandbox.ctx);

        await srcSandbox.ctx.TonuBackupInstance.exportFullJsonBackup();
        assert.strictEqual(srcSandbox.exportedBlobs.length, 1, 'Export Desktop deve gerar JSON');
        const backupJson = JSON.parse(srcSandbox.exportedBlobs[0]);
        assert.strictEqual(backupJson.version, '2.2.0');
        assert.ok(backupJson.profile && backupJson.profile.reserve_data, 'Export Desktop deve incluir profile.reserve_data');
        assert.strictEqual(backupJson.reserve_data.balance, reserve.balance, 'Export Desktop deve incluir reserve_data no topo');
        assert.strictEqual(backupJson.transactions.length, 2, 'Transações regulares exportadas corretamente');
        assert.strictEqual(backupJson.bills.length, 1, 'Contas (bills) separadas corretamente');

        // Agora restaura em um usuário destino limpo
        const targetUid = 'user-dst-desktop';
        const dstUser = { id: targetUid, email: 'destino@tonu.app', user_metadata: {} };
        const dstMock = createStatefulSupabaseMock({
            user: dstUser,
            initialDb: { profiles: [{ id: targetUid, full_name: 'Destino', currency: 'BRL' }] }
        });
        const dstLs = createStorageMock();
        const dstSandbox = createSandboxBase({ user: dstUser, supabaseClient: dstMock.client, localStorage: dstLs });
        loadDesktopTools(dstSandbox.ctx);

        const ok1 = await dstSandbox.ctx.TonuBackupInstance.restoreFromJson(backupJson);
        assert.strictEqual(ok1, true, 'Primeira restauração Desktop deve retornar true');

        assertConsistencyAfterRestore({
            db: dstMock.db,
            localStorage: dstLs,
            reserveSavedCalls: dstSandbox.reserveSavedCalls,
            authUpdates: dstMock.authUpdates,
            targetUserId: targetUid,
            expectedReserve: reserve
        });

        const snapshotCounts = {
            categories: dstMock.db.categories.length,
            transactions: dstMock.db.transactions.length,
            goals: dstMock.db.goals.length,
            investments: dstMock.db.investments.length,
            dividends: dstMock.db.dividends.length,
            corporate_events: dstMock.db.corporate_events.length,
            monthly_budgets: dstMock.db.monthly_budgets.length
        };

        // Segunda restauração consecutiva do MESMO JSON em conta destino (UUIDs diferentes -> match por chave natural)
        const ok2 = await dstSandbox.ctx.TonuBackupInstance.restoreFromJson(backupJson);
        assert.strictEqual(ok2, true, 'Segunda restauração Desktop deve retornar true');

        assert.strictEqual(dstMock.db.categories.length, snapshotCounts.categories, 'Zero duplicação de categorias');
        assert.strictEqual(dstMock.db.transactions.length, snapshotCounts.transactions, 'Zero duplicação de transações/contas');
        assert.strictEqual(dstMock.db.goals.length, snapshotCounts.goals, 'Zero duplicação de metas');
        assert.strictEqual(dstMock.db.investments.length, snapshotCounts.investments, 'Zero duplicação de investimentos');
        assert.strictEqual(dstMock.db.dividends.length, snapshotCounts.dividends, 'Zero duplicação de proventos');
        assert.strictEqual(dstMock.db.corporate_events.length, snapshotCounts.corporate_events, 'Zero duplicação de eventos');
        assert.strictEqual(dstMock.db.monthly_budgets.length, snapshotCounts.monthly_budgets, 'Zero duplicação de orçamentos mensais');

        const finGoalAfter2 = dstMock.db.goals.find((g) => g.title === 'Fundo de Férias');
        assert.strictEqual(finGoalAfter2.current_amount, 1200, 'Saldo de meta financeira não pode dobrar na re-restauração');
        assert.ok((dstMock.stats.updates.transactions || 0) >= 3, 'Deve contabilizar updates em transactions/bills');

        // Terceira validação: restauração na mesma conta de origem com alteração de valor (match por ID -> UPDATE sem duplicar)
        const editedOriginBackup = JSON.parse(JSON.stringify(backupJson));
        editedOriginBackup.transactions[0].amount = 199.90;
        const ok3 = await srcSandbox.ctx.TonuBackupInstance.restoreFromJson(editedOriginBackup);
        assert.strictEqual(ok3, true, 'Restauração na mesma conta deve retornar true');
        assert.strictEqual(srcMock.db.transactions.length, 3, 'Zero duplicação na conta original ao atualizar registro por ID');
        const updatedOriginTx = srcMock.db.transactions.find((t) => t.id === 'old-tx-1');
        assert.strictEqual(updatedOriginTx.amount, 199.90, 'Registro existente atualizado via ID em vez de inserido');
    });

    // ------------------------------------------------------------------
    // TESTE 2: Mobile Export -> Restore em conta limpa -> Re-restore (sem duplicar)
    // ------------------------------------------------------------------
    await test('Mobile: Exporta profile+reserve_data, remapeia categorias e não duplica no re-restore', async () => {
        const sourceUid = 'user-src-mobile';
        const { reserve, initialDb, initialLocalStorage } = buildSourceSeedData(sourceUid);
        const srcMock = createStatefulSupabaseMock({
            user: { id: sourceUid, email: 'origem.mob@tonu.app', user_metadata: {} },
            initialDb
        });
        const srcSandbox = createSandboxBase({
            user: { id: sourceUid, email: 'origem.mob@tonu.app', user_metadata: {} },
            supabaseClient: srcMock.client,
            localStorage: createStorageMock(initialLocalStorage)
        });
        loadMobileSettingsScript(srcSandbox.ctx);

        await srcSandbox.ctx.exportDataJson();
        assert.strictEqual(srcSandbox.exportedBlobs.length, 1, 'Export Mobile deve gerar JSON');
        const backupJson = JSON.parse(srcSandbox.exportedBlobs[0]);
        assert.strictEqual(backupJson.version, '2.2.0');
        assert.ok(backupJson.profile && backupJson.profile.reserve_data, 'Export Mobile deve incluir profile.reserve_data');
        assert.strictEqual(backupJson.reserve_data.balance, reserve.balance, 'Export Mobile deve incluir reserve_data no topo');
        assert.strictEqual(backupJson.transactions.length, 2, 'Transações regulares exportadas no Mobile');
        assert.strictEqual(backupJson.bills.length, 1, 'Bills exportadas no Mobile');

        // Restaura em um usuário destino sem nem ter linha prévia em profiles
        const targetUid = 'user-dst-mobile';
        const dstUser = { id: targetUid, email: 'destino.mob@tonu.app', user_metadata: {} };
        const dstMock = createStatefulSupabaseMock({
            user: dstUser,
            initialDb: { profiles: [] } // Testa fallback insert em profiles
        });
        const dstLs = createStorageMock();
        const dstSandbox = createSandboxBase({ user: dstUser, supabaseClient: dstMock.client, localStorage: dstLs });
        loadMobileSettingsScript(dstSandbox.ctx);

        const ok1 = await dstSandbox.ctx.restoreMobileBackupJson(backupJson);
        assert.strictEqual(ok1, true, 'Primeira restauração Mobile deve retornar true');

        assertConsistencyAfterRestore({
            db: dstMock.db,
            localStorage: dstLs,
            reserveSavedCalls: dstSandbox.reserveSavedCalls,
            authUpdates: dstMock.authUpdates,
            targetUserId: targetUid,
            expectedReserve: reserve
        });

        // Segunda restauração no Mobile (simula atualização de saldo de meta 1200 -> 1500 e re-restore sem duplicar)
        const modifiedBackup = JSON.parse(JSON.stringify(backupJson));
        modifiedBackup.goals[0].current_amount = 1500;
        const ok2 = await dstSandbox.ctx.restoreMobileBackupJson(modifiedBackup);
        assert.strictEqual(ok2, true, 'Segunda restauração Mobile deve retornar true');

        assert.strictEqual(dstMock.db.categories.length, 2, 'Zero duplicação de categorias no Mobile');
        assert.strictEqual(dstMock.db.transactions.length, 3, 'Zero duplicação de transações/contas no Mobile');
        assert.strictEqual(dstMock.db.goals.length, 2, 'Zero duplicação de metas no Mobile');
        assert.strictEqual(dstMock.db.investments.length, 1, 'Zero duplicação de investimentos no Mobile');
        assert.strictEqual(dstMock.db.dividends.length, 1, 'Zero duplicação de proventos no Mobile');
        assert.strictEqual(dstMock.db.corporate_events.length, 1, 'Zero duplicação de eventos no Mobile');
        assert.strictEqual(dstMock.db.monthly_budgets.length, 1, 'Zero duplicação de orçamentos mensais no Mobile');

        const finGoal = dstMock.db.goals.find((g) => g.title === 'Fundo de Férias');
        assert.strictEqual(finGoal.current_amount, 1500, 'Delta positivo de meta (1200 -> 1500) deve aplicar apenas +300 via RPC');
    });

    // ------------------------------------------------------------------
    // TESTE 3: Interoperabilidade Desktop <-> Mobile (Export Mobile -> Restore Desktop)
    // ------------------------------------------------------------------
    await test('Cross-platform: Backup exportado no Mobile restaura perfeitamente no Desktop', async () => {
        const srcUid = 'user-cross-mob';
        const { reserve, initialDb, initialLocalStorage } = buildSourceSeedData(srcUid);
        const srcMock = createStatefulSupabaseMock({
            user: { id: srcUid, email: 'cross@tonu.app', user_metadata: {} },
            initialDb
        });
        const srcSandbox = createSandboxBase({
            user: { id: srcUid, email: 'cross@tonu.app', user_metadata: {} },
            supabaseClient: srcMock.client,
            localStorage: createStorageMock(initialLocalStorage)
        });
        loadMobileSettingsScript(srcSandbox.ctx);
        await srcSandbox.ctx.exportDataJson();
        const mobileExportJson = JSON.parse(srcSandbox.exportedBlobs[0]);

        const dstUid = 'user-cross-desk';
        const dstUser = { id: dstUid, email: 'cross.desk@tonu.app', user_metadata: {} };
        const dstMock = createStatefulSupabaseMock({
            user: dstUser,
            initialDb: { profiles: [{ id: dstUid, full_name: 'Cross', currency: 'BRL' }] }
        });
        const dstLs = createStorageMock();
        const dstSandbox = createSandboxBase({ user: dstUser, supabaseClient: dstMock.client, localStorage: dstLs });
        loadDesktopTools(dstSandbox.ctx);

        const ok = await dstSandbox.ctx.TonuBackupInstance.restoreFromJson(mobileExportJson);
        assert.strictEqual(ok, true, 'Desktop deve restaurar JSON gerado pelo Mobile');
        assertConsistencyAfterRestore({
            db: dstMock.db,
            localStorage: dstLs,
            reserveSavedCalls: dstSandbox.reserveSavedCalls,
            authUpdates: dstMock.authUpdates,
            targetUserId: dstUid,
            expectedReserve: reserve
        });
    });

    return results;
}

if (require.main === module) {
    runBackupRestoreTests().then((results) => {
        let failed = 0;
        console.log('\n🧪 Simulação de Backup & Restauração (Desktop + Mobile):');
        results.forEach((r) => {
            if (r.passed) {
                console.log(`   ✅ PASS: ${r.name}`);
            } else {
                failed++;
                console.error(`   ❌ FAIL: ${r.name} -> ${r.error}`);
            }
        });
        console.log(`\nResumo: ${results.length - failed}/${results.length} passaram.\n`);
        process.exit(failed > 0 ? 1 : 0);
    });
}

module.exports = { runBackupRestoreTests };
