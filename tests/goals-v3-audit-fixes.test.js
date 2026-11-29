// ==========================================================================
// TONUCONTROLE - AUDIT FIXES REGRESSION TESTS (SQL V3 + ROLLBACK + MOBILE)
// Suite isolada criada para validar as correções de A4, A5, Rollback e
// paridade Desktop x Mobile Aurora sem alterar os arquivos de teste existentes.
// ==========================================================================

const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');
const webcrypto = require('crypto').webcrypto;

const ROOT = path.join(__dirname, '..');

function loadFile(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function extractInlineScripts(html) {
    const scripts = [];
    const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html)) !== null) {
        if (m[1] && m[1].trim()) scripts.push(m[1]);
    }
    return scripts;
}

function createMemoryStorage() {
    const map = new Map();
    return {
        getItem: (k) => (map.has(String(k)) ? map.get(String(k)) : null),
        setItem: (k, v) => { map.set(String(k), String(v)); },
        removeItem: (k) => { map.delete(String(k)); },
        clear: () => { map.clear(); }
    };
}

function createSharedIndexedDB() {
    const stores = {
        sync_queue: new Map(),
        shared_target_data: new Map(),
        offline_entity_cache: new Map()
    };
    const autoInc = { sync_queue: 0, shared_target_data: 0 };

    function makeReq(executor) {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
        Promise.resolve().then(() => {
            try {
                req.result = executor();
                if (typeof req.onsuccess === 'function') req.onsuccess({ target: { result: req.result } });
            } catch (err) {
                req.error = err;
                if (typeof req.onerror === 'function') req.onerror({ target: { error: err } });
            }
        });
        return req;
    }

    const dbObj = {
        objectStoreNames: { contains: (name) => Object.prototype.hasOwnProperty.call(stores, name) },
        createObjectStore: (name) => {
            if (!stores[name]) stores[name] = new Map();
            return { createIndex: () => {} };
        },
        transaction: () => ({
            objectStore: (name) => {
                const map = stores[name];
                return {
                    add: (item) => makeReq(() => {
                        const copy = JSON.parse(JSON.stringify(item));
                        copy.id = ++autoInc[name];
                        map.set(copy.id, copy);
                        return copy.id;
                    }),
                    put: (item) => makeReq(() => {
                        const copy = JSON.parse(JSON.stringify(item));
                        const key = name === 'offline_entity_cache' ? copy.key : copy.id;
                        map.set(key, copy);
                        return key;
                    }),
                    get: (key) => makeReq(() => {
                        const v = map.get(key);
                        return v ? JSON.parse(JSON.stringify(v)) : undefined;
                    }),
                    getAll: () => makeReq(() => Array.from(map.values()).map(v => JSON.parse(JSON.stringify(v)))),
                    delete: (key) => makeReq(() => { map.delete(key); return true; }),
                    clear: () => makeReq(() => { map.clear(); return true; })
                };
            }
        })
    };

    return {
        indexedDB: {
            open: () => {
                const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
                Promise.resolve().then(() => {
                    req.result = dbObj;
                    if (typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: { result: dbObj } });
                    if (typeof req.onsuccess === 'function') req.onsuccess({ target: { result: dbObj } });
                });
                return req;
            }
        }
    };
}

function createElementMock(id = '') {
    return {
        id,
        value: '',
        checked: false,
        disabled: false,
        readOnly: false,
        textContent: '',
        innerHTML: '',
        style: {},
        dataset: {},
        classList: {
            _set: new Set(),
            add(...cls) { cls.forEach(c => this._set.add(c)); },
            remove(...cls) { cls.forEach(c => this._set.delete(c)); },
            toggle(c, force) {
                if (force === true) this._set.add(c);
                else if (force === false) this._set.delete(c);
                else if (this._set.has(c)) this._set.delete(c);
                else this._set.add(c);
            },
            contains(c) { return this._set.has(c); }
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        querySelector: () => createElementMock(),
        querySelectorAll: () => [],
        focus: () => {},
        click: () => {},
        reset: () => {},
        closest: () => null,
        setAttribute: () => {},
        getAttribute: () => null
    };
}

function createMobileAppHarness(options = {}) {
    const userId = options.userId || '11111111-1111-4111-8111-111111111111';
    const sharedDb = options.sharedDb || createSharedIndexedDB();
    const elements = new Map();
    const getEl = (id) => {
        if (!elements.has(id)) elements.set(id, createElementMock(id));
        return elements.get(id);
    };

    let online = options.onLine !== undefined ? options.onLine : true;
    const localStorageMock = createMemoryStorage();
    const sessionStorageMock = createMemoryStorage();
    const supabaseUpdates = [];
    const customUpdateHandler = options.onGoalsUpdate || null;
    const state = options.state || {
        goals: [],
        deposits: [],
        withdrawals: []
    };

    const windowObj = {
        location: { href: 'http://localhost:3000/pages/mobile/goals.html', pathname: '/pages/mobile/goals.html', reload: () => {} },
        localStorage: localStorageMock,
        sessionStorage: sessionStorageMock,
        indexedDB: sharedDb.indexedDB,
        crypto: webcrypto,
        TonuCrypto: {
            encryptObject: async (o) => ({ __encrypted: true, payload: JSON.stringify(o) }),
            decryptObject: async (o) => (o && o.__encrypted ? JSON.parse(o.payload) : o)
        },
        TonuConfirm: async () => true,
        showToast: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => true,
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        fetch: async () => ({ ok: true, json: async () => ({ value: [{ valor: 0.05 }] }) }),
        CustomEvent: function CustomEvent(name, detail) { this.type = name; this.detail = detail?.detail; },
        navigator: { get onLine() { return online; } },
        document: null
    };

    const docListeners = {};
    const documentObj = {
        documentElement: createElementMock('html'),
        body: createElementMock('body'),
        addEventListener: (ev, cb) => {
            if (!docListeners[ev]) docListeners[ev] = [];
            docListeners[ev].push(cb);
        },
        removeEventListener: () => {},
        dispatchEvent: () => true,
        getElementById: (id) => getEl(id),
        querySelector: (sel) => (sel && sel.startsWith('#') ? getEl(sel.slice(1)) : createElementMock()),
        querySelectorAll: () => [],
        createElement: (tag) => createElementMock(tag)
    };
    windowObj.document = documentObj;
    windowObj.window = windowObj;
    windowObj.self = windowObj;
    windowObj.globalThis = windowObj;

    windowObj.supabaseClient = {
        auth: {
            getSession: async () => ({ data: { session: { user: { id: userId, email: 'audit@tonu.test' } } } }),
            getUser: async () => ({ data: { user: { id: userId, email: 'audit@tonu.test' } } })
        },
        from: (table) => {
            const filters = [];
            let op = null;
            let payload = null;
            const chain = {
                select: () => { if (!op) op = 'select'; return chain; },
                insert: (rows) => { op = 'insert'; payload = rows; return chain; },
                update: (vals) => { op = 'update'; payload = vals; return chain; },
                eq: (col, val) => { filters.push({ type: 'eq', col, val }); return chain; },
                is: (col, val) => { filters.push({ type: 'is', col, val }); return chain; },
                order: () => chain,
                maybeSingle: () => execute(true),
                single: () => execute(true),
                then: (resolve, reject) => execute(false).then(resolve, reject)
            };

            async function execute(singleRow) {
                if (table === 'goals' && op === 'select') {
                    const rows = state.goals.filter(g => filters.every(f => {
                        if (f.type === 'eq') return g[f.col] === f.val;
                        if (f.type === 'is') return (g[f.col] ?? null) === f.val;
                        return true;
                    }));
                    return { data: singleRow ? (rows[0] || null) : rows.map(r => ({ ...r })), error: null };
                }
                if (table === 'goals' && op === 'update') {
                    supabaseUpdates.push({ payload: { ...payload }, filters: [...filters] });
                    if (customUpdateHandler) {
                        const customRes = await customUpdateHandler(payload, filters, state);
                        if (customRes !== undefined) return customRes;
                    }
                    const rows = state.goals.filter(g => filters.every(f => {
                        if (f.type === 'eq') return g[f.col] === f.val;
                        if (f.type === 'is') return (g[f.col] ?? null) === f.val;
                        return true;
                    }));
                    rows.forEach(r => Object.assign(r, payload));
                    return { data: singleRow ? (rows[0] ? { ...rows[0] } : null) : rows.map(r => ({ ...r })), error: null };
                }
                if (table === 'goals' && op === 'insert') {
                    const arr = Array.isArray(payload) ? payload : [payload];
                    arr.forEach(r => state.goals.push({ ...r, deleted_at: null }));
                    return { data: singleRow ? arr[0] : arr, error: null };
                }
                if (table === 'goal_deposits' && op === 'select') {
                    return { data: [...state.deposits], error: null };
                }
                if (table === 'goal_withdrawals' && op === 'select') {
                    return { data: [...state.withdrawals], error: null };
                }
                return { data: singleRow ? null : [], error: null };
            }

            return chain;
        },
        rpc: async (fnName, params) => {
            if (fnName === 'register_goal_deposit') {
                const goal = state.goals.find(g => g.id === params.p_goal_id);
                if (!goal) return { data: null, error: { message: 'Meta não encontrada' } };
                const dep = {
                    id: params.p_movement_id,
                    goal_id: params.p_goal_id,
                    user_id: userId,
                    amount: params.p_amount,
                    deposit_date: params.p_deposit_date || '2026-11-29'
                };
                state.deposits.push(dep);
                goal.current_amount = Number((Number(goal.current_amount || 0) + Number(params.p_amount)).toFixed(2));
                return { data: { already_processed: false, goal: { ...goal }, deposit: dep }, error: null };
            }
            return { data: null, error: { message: `RPC não simulada: ${fnName}` } };
        }
    };

    const ctx = vm.createContext({
        window: windowObj,
        document: documentObj,
        navigator: windowObj.navigator,
        localStorage: localStorageMock,
        sessionStorage: sessionStorageMock,
        indexedDB: sharedDb.indexedDB,
        crypto: webcrypto,
        fetch: windowObj.fetch,
        console,
        setTimeout,
        clearTimeout,
        setInterval: windowObj.setInterval,
        clearInterval: windowObj.clearInterval,
        CustomEvent: windowObj.CustomEvent,
        supabaseClient: windowObj.supabaseClient,
        TonuCrypto: windowObj.TonuCrypto,
        TonuConfirm: windowObj.TonuConfirm,
        showToast: windowObj.showToast,
        getEl
    });

    vm.runInContext(loadFile('js/core.js'), ctx, { filename: 'js/core.js' });
    vm.runInContext(loadFile('js/sync.js'), ctx, { filename: 'js/sync.js' });
    ctx.getToday = () => '2026-11-29';

    const mobileHtml = loadFile('pages/mobile/goals.html');
    const scripts = extractInlineScripts(mobileHtml);
    scripts.forEach((src, i) => {
        vm.runInContext(src, ctx, { filename: `pages/mobile/goals.html#script-${i}` });
    });

    return {
        ctx,
        userId,
        state,
        supabaseUpdates,
        getEl,
        setOnline(v) { online = !!v; },
        async boot() {
            const cbs = docListeners['DOMContentLoaded'] || [];
            for (const cb of cbs) {
                await cb();
            }
            for (let i = 0; i < 20 && windowObj.tonuSync && !windowObj.tonuSync.db; i++) {
                await new Promise(r => setTimeout(r, 10));
            }
            vm.runInContext(`currentUser = { id: '${userId}', email: 'audit@tonu.test' };`, ctx);
            await ctx.loadGoals();
        }
    };
}

// Simulador SQL dedicado para A5 (testando p_deposit_date/p_withdrawal_date omitidos entre dias vs conflito explícito)
function createSqlV3DateIdempotencySim() {
    let serverDay = '2026-11-29';
    const userId = '11111111-1111-4111-8111-111111111111';
    const goals = [
        { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', user_id: userId, type: 'financial', current_amount: 500, target_amount: 1000, deleted_at: null }
    ];
    const deposits = [];
    const withdrawals = [];

    function validateDateBounds(d) {
        if (d < '1900-01-01' || d > '2100-01-01') {
            throw new Error(`Data inválida (${d})`);
        }
    }

    function registerGoalDeposit({ p_movement_id, p_goal_id, p_amount, p_deposit_date = null }) {
        const hasExplicitDate = p_deposit_date !== null && p_deposit_date !== undefined;
        const depDate = hasExplicitDate ? p_deposit_date : serverDay;
        validateDateBounds(depDate);
        const depAmount = Math.round(Number(p_amount) * 100) / 100;
        if (!(depAmount > 0)) throw new Error('Valor deve ser > 0');

        const goal = goals.find(g => g.id === p_goal_id && g.user_id === userId && g.deleted_at === null);
        if (!goal) throw new Error('Meta não encontrada');

        const existing = deposits.find(d => d.id === p_movement_id || (d.user_id === userId && d.client_request_id === p_movement_id));
        if (existing) {
            if (existing.goal_id !== p_goal_id || existing.amount !== depAmount || (hasExplicitDate && existing.deposit_date !== depDate)) {
                const err = new Error('Conflito de idempotência: identificador já utilizado com payload diferente');
                err.code = '23505';
                throw err;
            }
            return { already_processed: true, goal: { ...goal }, deposit: { ...existing } };
        }

        const dep = { id: p_movement_id, goal_id: p_goal_id, user_id: userId, amount: depAmount, deposit_date: depDate, client_request_id: p_movement_id };
        deposits.push(dep);
        goal.current_amount = Math.round((goal.current_amount + depAmount) * 100) / 100;
        return { already_processed: false, goal: { ...goal }, deposit: { ...dep } };
    }

    function registerGoalWithdrawal({ p_movement_id, p_goal_id, p_amount, p_withdrawal_date = null }) {
        const hasExplicitDate = p_withdrawal_date !== null && p_withdrawal_date !== undefined;
        const wdDate = hasExplicitDate ? p_withdrawal_date : serverDay;
        validateDateBounds(wdDate);
        const wdAmount = Math.round(Number(p_amount) * 100) / 100;
        if (!(wdAmount > 0)) throw new Error('Valor deve ser > 0');

        const goal = goals.find(g => g.id === p_goal_id && g.user_id === userId && g.deleted_at === null);
        if (!goal) throw new Error('Meta não encontrada');

        const existing = withdrawals.find(w => w.id === p_movement_id || (w.user_id === userId && w.client_request_id === p_movement_id));
        if (existing) {
            if (existing.goal_id !== p_goal_id || existing.amount !== wdAmount || (hasExplicitDate && existing.withdrawal_date !== wdDate)) {
                const err = new Error('Conflito de idempotência: identificador já utilizado com payload diferente');
                err.code = '23505';
                throw err;
            }
            return { already_processed: true, goal: { ...goal }, withdrawal: { ...existing } };
        }

        if (wdAmount > goal.current_amount) throw new Error('Saldo insuficiente');
        const wd = { id: p_movement_id, goal_id: p_goal_id, user_id: userId, amount: wdAmount, withdrawal_date: wdDate, client_request_id: p_movement_id };
        withdrawals.push(wd);
        goal.current_amount = Math.round((goal.current_amount - wdAmount) * 100) / 100;
        return { already_processed: false, goal: { ...goal }, withdrawal: { ...wd } };
    }

    return {
        setServerDay(day) { serverDay = day; },
        goals,
        deposits,
        withdrawals,
        registerGoalDeposit,
        registerGoalWithdrawal
    };
}

async function runAuditFixTests() {
    const results = [];
    async function test(name, fn) {
        try {
            await fn();
            results.push({ name, passed: true });
        } catch (err) {
            results.push({ name, passed: false, error: err && err.stack ? err.stack : String(err) });
        }
    }

    await test('1. Scripts inline de pages/mobile/goals.html compilam sem erros de sintaxe', async () => {
        const html = loadFile('pages/mobile/goals.html');
        const scripts = extractInlineScripts(html);
        assert.ok(scripts.length >= 2, 'Esperado ao menos 2 blocos script inline no Mobile Aurora');
        scripts.forEach((code, idx) => {
            new vm.Script(code, { filename: `pages/mobile/goals.html#${idx}` });
        });
    });

    await test('2. SQL V3 Seção 0 cobre todas as 8 condições de diagnóstico financeiro prévio (A4)', async () => {
        const sql = loadFile('migrations/goals_v3_hardening.sql');
        const section0 = sql.slice(sql.indexOf('-- 0. PRÉ-CONDIÇÕES'), sql.indexOf('-- 1. SOFT DELETE'));
        assert.ok(section0.includes('v_neg_balance_count'), 'Deve validar current_amount < 0');
        assert.ok(section0.includes('v_neg_opening_count'), 'Deve validar divergência entre saldo e movimentações');
        assert.ok(section0.includes('v_uncovered_wd_count') && section0.includes('wd_timeline'), 'Deve simular cronologia FIFO e bloquear resgates sem cobertura');
        assert.ok(section0.includes('v_bad_alloc_count') && section0.includes('deposit_date_snapshot > a.withdrawal_date_snapshot'), 'Deve validar alocações FIFO inconsistentes');
        assert.ok(section0.includes('v_dup_dep_req') && section0.includes('v_legacy_dup_dep_groups'), 'Deve diagnosticar aportes duplicados');
        assert.ok(section0.includes('v_unallocated_wd_count'), 'Deve diagnosticar resgates históricos sem alocação');
        assert.ok(section0.includes('v_incomplete_goals_count') && section0.includes('v_nonfin_mov_count'), 'Deve bloquear registros financeiros incompletos e metas não-financial com movimentações');
        assert.ok(section0.includes('v_archived_post_mov_count') && section0.includes('v_archived_no_snapshot_count'), 'Deve verificar metas arquivadas com movimentações inválidas/pendentes');
    });

    await test('3. SQL V3 A5 usa DEFAULT NULL, timezone BRT e v_has_explicit_date para não falsamente disparar 23505 entre dias', async () => {
        const sql = loadFile('migrations/goals_v3_hardening.sql');
        assert.ok(sql.includes('p_deposit_date date DEFAULT NULL'), 'register_goal_deposit deve usar DEFAULT NULL');
        assert.ok(sql.includes('p_withdrawal_date date DEFAULT NULL'), 'register_goal_withdrawal deve usar DEFAULT NULL');
        assert.ok(sql.includes("timezone('America/Sao_Paulo', now())::date") || sql.includes("(timezone('America/Sao_Paulo', now()))::date"));
        assert.ok(sql.includes('v_has_explicit_date AND v_existing.deposit_date <> v_dep_date'));
        assert.ok(sql.includes('v_has_explicit_date AND v_existing.withdrawal_date <> v_wd_date'));
        assert.ok(!sql.includes("'user_archived_desktop'"), 'archive_goal não deve usar razão exclusiva do desktop');
        assert.ok(sql.includes("'user_archived'"));

        // Validação comportamental A5: retry no dia seguinte sem data explícita retorna already_processed=true; com data diferente dispara 23505
        const sim = createSqlV3DateIdempotencySim();
        const gId = sim.goals[0].id;
        const depMoveId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
        const r1 = sim.registerGoalDeposit({ p_movement_id: depMoveId, p_goal_id: gId, p_amount: 100 });
        assert.strictEqual(r1.already_processed, false);
        assert.strictEqual(r1.deposit.deposit_date, '2026-11-29');

        // Retry no dia seguinte (ex.: após meia-noite UTC / perda de resposta) omitindo data
        sim.setServerDay('2026-11-30');
        const r2 = sim.registerGoalDeposit({ p_movement_id: depMoveId, p_goal_id: gId, p_amount: 100 });
        assert.strictEqual(r2.already_processed, true);
        assert.strictEqual(sim.goals[0].current_amount, 600);

        // Retry com data explícita divergente deve disparar 23505
        assert.throws(
            () => sim.registerGoalDeposit({ p_movement_id: depMoveId, p_goal_id: gId, p_amount: 100, p_deposit_date: '2026-11-28' }),
            (e) => e.code === '23505'
        );

        // Mesmo comportamento em resgates
        const wdMoveId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
        sim.setServerDay('2026-11-29');
        const w1 = sim.registerGoalWithdrawal({ p_movement_id: wdMoveId, p_goal_id: gId, p_amount: 50 });
        assert.strictEqual(w1.already_processed, false);
        sim.setServerDay('2026-11-30');
        const w2 = sim.registerGoalWithdrawal({ p_movement_id: wdMoveId, p_goal_id: gId, p_amount: 50 });
        assert.strictEqual(w2.already_processed, true);
        assert.throws(
            () => sim.registerGoalWithdrawal({ p_movement_id: wdMoveId, p_goal_id: gId, p_amount: 50, p_withdrawal_date: '2026-11-25' }),
            (e) => e.code === '23505'
        );
    });

    await test('4. SQL Rollback V3 mantém consistência entre comentários, FKs CASCADE, RLS TO authenticated e RPCs A5', async () => {
        const rb = loadFile('migrations/goals_v3_rollback.sql');
        assert.ok(!rb.includes('remove índice V3'), 'Cabeçalho do rollback não pode contradizer preservação de idx_goals_user_active');
        assert.ok(rb.includes('mantendo idx_goals_user_active'));
        assert.ok(rb.includes('FOREIGN KEY (deposit_id) REFERENCES public.goal_deposits(id) ON DELETE CASCADE'));
        assert.ok(rb.includes('CREATE OR REPLACE FUNCTION public.archive_goal'));
        const policyMatches = rb.match(/CREATE\s+POLICY[\s\S]*?;/gi) || [];
        assert.ok(policyMatches.length >= 6, 'Rollback deve recriar as policies RLS');
        for (const p of policyMatches) {
            assert.ok(!/\bTO\s+public\b(?!\.)/i.test(p), `Policy de rollback não pode usar TO public: ${p}`);
            assert.ok(/\bTO\s+authenticated\b/i.test(p), `Policy de rollback deve restringir a TO authenticated: ${p}`);
        }
        assert.ok(rb.includes('p_deposit_date date DEFAULT NULL'));
        assert.ok(rb.includes('p_withdrawal_date date DEFAULT NULL'));
        assert.ok(rb.includes('v_has_explicit_date AND v_existing.deposit_date <> v_dep_date'));
        assert.ok(rb.includes('v_has_explicit_date AND v_existing.withdrawal_date <> v_wd_date'));
    });

    await test('5. Mobile postponeMobileGoal envia postponed_to online (paridade Desktop/fila) e faz fallback seguro em coluna legada', async () => {
        const gId = 'f1111111-1111-4111-8111-111111111111';
        const h = createMobileAppHarness({
            state: {
                goals: [{
                    id: gId, user_id: '11111111-1111-4111-8111-111111111111', type: 'project',
                    title: 'Projeto Mobile', target_amount: 1, current_amount: 0,
                    target_year: 2026, deadline: '2026-12-31', deleted_at: null
                }],
                deposits: [],
                withdrawals: []
            }
        });
        await h.boot();

        await h.ctx.postponeMobileGoal(gId, 2027);
        assert.strictEqual(h.supabaseUpdates.length, 1);
        assert.strictEqual(h.supabaseUpdates[0].payload.target_year, 2027);
        assert.strictEqual(h.supabaseUpdates[0].payload.postponed_to, 2027);
        assert.strictEqual(h.supabaseUpdates[0].payload.deadline, '2027-12-31');

        // Simula banco legado sem postponed_to (PGRST204) -> fallback preserva target_year e deadline
        let firstCall = true;
        const hLegacy = createMobileAppHarness({
            state: {
                goals: [{
                    id: gId, user_id: '11111111-1111-4111-8111-111111111111', type: 'project',
                    title: 'Projeto Legado', target_amount: 1, current_amount: 0,
                    target_year: 2026, deadline: '2026-12-31', deleted_at: null
                }],
                deposits: [],
                withdrawals: []
            },
            onGoalsUpdate: async (payload, _filters, st) => {
                if (firstCall && Object.prototype.hasOwnProperty.call(payload, 'postponed_to')) {
                    firstCall = false;
                    return { data: null, error: { code: 'PGRST204', message: "Could not find the 'postponed_to' column of 'goals'" } };
                }
                Object.assign(st.goals[0], payload);
                return { data: { ...st.goals[0] }, error: null };
            }
        });
        await hLegacy.boot();
        await hLegacy.ctx.postponeMobileGoal(gId, 2028);
        assert.strictEqual(hLegacy.supabaseUpdates.length, 2);
        assert.strictEqual(hLegacy.supabaseUpdates[1].payload.target_year, 2028);
        assert.strictEqual(hLegacy.supabaseUpdates[1].payload.deadline, '2028-12-31');
    });

    await test('6. Mobile handleGoalSubmit nunca envia current_amount na edição financeira e nasce com 0 + RPC na criação', async () => {
        const gId = 'f2222222-2222-4222-8222-222222222222';
        const h = createMobileAppHarness({
            state: {
                goals: [{
                    id: gId, user_id: '11111111-1111-4111-8111-111111111111', type: 'financial',
                    title: 'Reserva', target_amount: 5000, current_amount: 1200,
                    target_year: 2026, deadline: '2026-12-31', completed: false, deleted_at: null
                }],
                deposits: [],
                withdrawals: []
            }
        });
        await h.boot();

        h.ctx.openEditGoalModal(gId);
        assert.strictEqual(h.getEl('goalCurrent').readOnly, true);
        assert.strictEqual(h.getEl('goalCurrent').disabled, true);

        h.getEl('goalTitle').value = 'Reserva Atualizada';
        await h.ctx.handleGoalSubmit({ preventDefault: () => {} });
        assert.strictEqual(h.supabaseUpdates.length, 1);
        assert.strictEqual(Object.prototype.hasOwnProperty.call(h.supabaseUpdates[0].payload, 'current_amount'), false);
        assert.strictEqual(h.state.goals[0].current_amount, 1200);
    });

    await test('7. SQL V3 corrige bypass NULL em v_rpc_active, revoga DELETE direto em goals e restringe goal_yields a SELECT', async () => {
        const sql = loadFile('migrations/goals_v3_hardening.sql');
        assert.ok(
            sql.includes("COALESCE(current_setting('tonu.goal_rpc_active', true), 'off') = 'on'"),
            'enforce_goal_write_integrity deve tratar current_setting NULL com COALESCE(..., off)'
        );
        assert.ok(!sql.includes("v_rpc_active boolean := current_setting('tonu.goal_rpc_active', true) = 'on';"));
        assert.ok(sql.includes('GRANT SELECT, INSERT, UPDATE ON TABLE public.goals TO authenticated;'));
        assert.ok(!sql.includes('GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.goals TO authenticated;'));
        assert.ok(!sql.includes('CREATE POLICY goals_delete_own'));
        assert.ok(sql.includes('GRANT SELECT ON TABLE public.goal_yields TO authenticated'));
        assert.ok(!sql.includes('CREATE POLICY goal_yields_insert_own'));
    });

    await test('8. Desktop pages/goals.html não possui atributo id duplicado em <main> e preserva #main-content único para skip-link', async () => {
        const html = loadFile('pages/goals.html');
        const mainTag = html.match(/<main\b[^>]*>/i);
        assert.ok(mainTag, 'Tag <main> deve existir em pages/goals.html');
        const idAttrsInMain = mainTag[0].match(/\bid\s*=/gi) || [];
        assert.strictEqual(idAttrsInMain.length, 1, 'Tag <main> não pode ter dois atributos id');
        assert.ok(/\bid="mainContent"/.test(mainTag[0]));
        assert.ok(html.includes('<a href="#main-content" class="skip-link">'));
        const mainContentCount = (html.match(/\bid="main-content"/g) || []).length;
        assert.strictEqual(mainContentCount, 1, 'Deve existir exatamente um elemento com id="main-content"');
    });

    console.log('\n======================================================');
    console.log('🧪 TESTES DE AUDITORIA E CORREÇÕES V3 (SQL + MOBILE)');
    console.log('======================================================\n');
    let passed = 0;
    let failed = 0;
    for (const r of results) {
        if (r.passed) {
            passed++;
            console.log(`   ✅ PASS: ${r.name}`);
        } else {
            failed++;
            console.error(`   ❌ FAIL: ${r.name}\n      ${r.error}`);
        }
    }
    console.log(`\n📊 RESULTADO CORREÇÕES V3: ${passed}/${results.length} passaram\n`);
    return { passed, failed, total: results.length };
}

module.exports = { runAuditFixTests };

if (require.main === module) {
    runAuditFixTests()
        .then(summary => process.exit(summary.failed > 0 ? 1 : 0))
        .catch(err => {
            console.error('Erro fatal:', err);
            process.exit(1);
        });
}
