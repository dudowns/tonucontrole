// ==========================================================================
// TONUCONTROLE - METAS V3 & OFFLINE SYNC INTEGRATION TESTS
// Executa em VM isolada carregando js/core.js, js/sync.js e js/goals.js reais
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

// ==========================================================================
// IN-MEMORY INDEXEDDB MOCK (compartilhável entre recarregamentos / VMs)
// ==========================================================================
function createSharedIndexedDB() {
    const stores = {
        sync_queue: new Map(),
        shared_target_data: new Map(),
        offline_entity_cache: new Map()
    };
    const autoInc = {
        sync_queue: 0,
        shared_target_data: 0
    };

    function makeReq(executor) {
        const req = { result: undefined, error: null, onsuccess: null, onerror: null };
        Promise.resolve().then(() => {
            try {
                const res = executor();
                req.result = res;
                if (typeof req.onsuccess === 'function') {
                    req.onsuccess({ target: { result: res } });
                }
            } catch (err) {
                req.error = err;
                if (typeof req.onerror === 'function') {
                    req.onerror({ target: { error: err } });
                }
            }
        });
        return req;
    }

    const dbObj = {
        objectStoreNames: {
            contains: (name) => Object.prototype.hasOwnProperty.call(stores, name)
        },
        createObjectStore: (name) => {
            if (!stores[name]) stores[name] = new Map();
            return { createIndex: () => {} };
        },
        transaction: (storeNames) => ({
            objectStore: (name) => {
                const map = stores[name];
                return {
                    add: (item) => makeReq(() => {
                        const copy = JSON.parse(JSON.stringify(item));
                        const key = ++autoInc[name];
                        copy.id = key;
                        map.set(key, copy);
                        return key;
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
                    delete: (key) => makeReq(() => {
                        map.delete(key);
                        return true;
                    }),
                    clear: () => makeReq(() => {
                        map.clear();
                        return true;
                    })
                };
            }
        })
    };

    const indexedDB = {
        open: () => {
            const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
            Promise.resolve().then(() => {
                req.result = dbObj;
                if (typeof req.onsuccess === 'function') {
                    req.onsuccess({ target: { result: dbObj } });
                }
            });
            return req;
        }
    };

    return {
        indexedDB,
        inspectQueueRaw: () => Array.from(stores.sync_queue.values()).map(v => JSON.parse(JSON.stringify(v))),
        inspectCacheRaw: (key) => {
            const v = stores.offline_entity_cache.get(key);
            return v ? JSON.parse(JSON.stringify(v)) : null;
        }
    };
}

// ==========================================================================
// MOCK SUPABASE + DOM + HARNESS
// ==========================================================================
function createElementMock(id = '') {
    const classSet = new Set();
    let _textContent = '';
    let _innerHTML = '';
    const el = {
        id,
        value: '',
        checked: false,
        disabled: false,
        readOnly: false,
        required: false,
        title: '',
        placeholder: '',
        get textContent() { return _textContent; },
        set textContent(v) {
            _textContent = String(v ?? '');
            _innerHTML = _textContent
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;');
        },
        get innerHTML() { return _innerHTML; },
        set innerHTML(v) {
            _innerHTML = String(v ?? '');
            _textContent = _innerHTML;
        },
        style: {},
        dataset: {},
        classList: {
            add: (...cls) => cls.forEach(c => classSet.add(c)),
            remove: (...cls) => cls.forEach(c => classSet.delete(c)),
            toggle: (c, force) => {
                if (force === undefined) {
                    if (classSet.has(c)) classSet.delete(c);
                    else classSet.add(c);
                } else if (force) classSet.add(c);
                else classSet.delete(c);
            },
            contains: (c) => classSet.has(c)
        },
        appendChild: () => {},
        removeChild: () => {},
        remove: () => {},
        focus: () => {},
        reset: () => {},
        querySelector: () => createElementMock(),
        querySelectorAll: () => [],
        addEventListener: () => {},
        removeEventListener: () => {},
        setAttribute: () => {},
        getAttribute: () => null,
        closest: () => null
    };
    return el;
}

function createHarness(options = {}) {
    const sharedDb = options.sharedDb || createSharedIndexedDB();
    const userId = options.userId || '11111111-1111-4111-8111-111111111111';
    const userEmail = options.userEmail || 'teste@tonu.app';
    const navigatorState = {
        userAgent: 'NodeTest',
        onLine: options.onLine !== undefined ? options.onLine : true,
        vibrate: () => {}
    };

    const elements = new Map();
    function getEl(id) {
        if (!elements.has(id)) {
            const m = createElementMock(id);
            elements.set(id, m);
        }
        return elements.get(id);
    }
    // Pre-register known modal/stats IDs
    [
        'goalsContainer', 'modalOverlay', 'goalModal', 'goalForm', 'modalTitle', 'btnDelete',
        'editId', 'gType', 'gTitle', 'gTarget', 'gCurrent', 'gDeadline', 'gCategory',
        'gColor', 'gCdiPercent', 'gCompleted', 'gCycleSelect',
        'addValueOverlay', 'addValueModal', 'addValueForm', 'addValueGoalId', 'addValueGoalTitle',
        'addValueCurrent', 'addValueTarget', 'addValueAmount',
        'withdrawOverlay', 'withdrawModal', 'withdrawForm', 'withdrawGoalId', 'withdrawGoalTitle',
        'withdrawCurrent', 'withdrawAmount', 'withdrawReason',
        'goalYieldOverlay', 'goalYieldModal', 'yieldGoalTitle', 'yieldModalCdiPercentInput',
        'quickDepositGoalId', 'quickDepositDate', 'quickDepositAmount', 'goalDepositsTableBody',
        'statsTotalAccumulated', 'statsGlobalTarget', 'statsCompletedCount',
        'statsGlobalProgressPct', 'statsGlobalProgressBar', 'statsRemainingGlobal',
        'cycleScoreText', 'cycleScorePct', 'badgeFilterAll', 'badgeFilterProject',
        'badgeFilterFinancial', 'badgeFilterAuto', 'badgeFilterCompleted',
        'labelCurrentYear', 'yearStatusBadge', 'yearStepperWrapper', 'cycleTitle', 'cycleSubtitle',
        'cdiStatusText', 'cdiStatAportado', 'cdiStatBruto', 'cdiStatIOF', 'cdiStatIR', 'cdiStatLiquido'
    ].forEach(id => getEl(id));

    const listeners = {};
    const toasts = [];
    const localStore = options.localStore || new Map();
    const sessionStore = options.sessionStore || new Map();
    sessionStore.set('tonu_user', JSON.stringify({ user: { id: userId, email: userEmail } }));

    // Server mock state (pode ser compartilhado entre recarregamentos)
    const server = options.server || {
        goals: [],
        deposits: [],
        withdrawals: [],
        processedMovements: new Map(),
        rpcCalls: [],
        tableMutations: [],
        rpcInterceptor: null,
        tableInterceptor: null
    };

    function createQueryBuilder(table) {
        const filters = [];
        let op = 'select';
        let payload = null;
        let singleMode = null;

        const builder = {
            select: () => {
                if (op === 'select') op = 'select';
                return builder;
            },
            insert: (rows) => {
                op = 'insert';
                payload = Array.isArray(rows) ? rows : [rows];
                return builder;
            },
            update: (vals) => {
                op = 'update';
                payload = { ...vals };
                return builder;
            },
            delete: () => {
                op = 'delete';
                return builder;
            },
            eq: (col, val) => {
                filters.push({ type: 'eq', col, val });
                return builder;
            },
            is: (col, val) => {
                filters.push({ type: 'is', col, val });
                return builder;
            },
            order: () => builder,
            limit: () => builder,
            maybeSingle: () => {
                singleMode = 'maybeSingle';
                return execute();
            },
            single: () => {
                singleMode = 'single';
                return execute();
            },
            then: (resolve, reject) => execute().then(resolve, reject)
        };

        async function execute() {
            server.tableMutations.push({ table, op, payload, filters: [...filters] });
            if (typeof server.tableInterceptor === 'function') {
                const intercepted = await server.tableInterceptor({ table, op, payload, filters });
                if (intercepted !== undefined) return intercepted;
            }

            const matches = (row) => filters.every(f => {
                if (f.type === 'eq') return String(row[f.col]) === String(f.val);
                if (f.type === 'is') return f.val === null ? (row[f.col] === null || row[f.col] === undefined) : row[f.col] === f.val;
                return true;
            });

            if (table === 'goals') {
                if (op === 'select') {
                    const rows = server.goals.filter(matches).map(r => ({ ...r }));
                    return { data: singleMode ? (rows[0] || null) : rows, error: null };
                }
                if (op === 'insert') {
                    const inserted = [];
                    for (const row of payload) {
                        const existing = server.goals.find(g => String(g.id) === String(row.id));
                        if (existing) {
                            return { data: null, error: { code: '23505', status: 409, message: 'duplicate key value violates unique constraint' } };
                        }
                        const rec = { deleted_at: null, ...row };
                        server.goals.push(rec);
                        inserted.push({ ...rec });
                    }
                    return { data: singleMode ? inserted[0] : inserted, error: null };
                }
                if (op === 'update') {
                    const matched = server.goals.filter(matches);
                    matched.forEach(r => Object.assign(r, payload));
                    const out = matched.map(r => ({ ...r }));
                    return { data: singleMode ? (out[0] || null) : out, error: null };
                }
                if (op === 'delete') {
                    const before = server.goals.length;
                    server.goals = server.goals.filter(r => !matches(r));
                    return { data: [], error: null, count: before - server.goals.length };
                }
            }

            if (table === 'goal_deposits') {
                if (op === 'select') {
                    const rows = server.deposits.filter(matches).map(r => ({ ...r }));
                    return { data: singleMode ? (rows[0] || null) : rows, error: null };
                }
                if (op === 'delete') {
                    throw new Error('Proibido DELETE direto em goal_deposits no V3');
                }
            }

            if (table === 'goal_withdrawals') {
                if (op === 'select') {
                    const rows = server.withdrawals.filter(matches).map(r => ({ ...r }));
                    return { data: singleMode ? (rows[0] || null) : rows, error: null };
                }
            }

            if (table === 'transactions') {
                return { data: [], error: null };
            }

            return { data: singleMode ? null : [], error: null };
        }

        return builder;
    }

    const supabaseClient = {
        auth: {
            getSession: async () => ({ data: { session: { user: { id: userId, email: userEmail } } }, error: null }),
            getUser: async () => ({ data: { user: { id: userId, email: userEmail } }, error: null })
        },
        functions: {
            invoke: async () => ({ data: { cdi: { daily_rate: 0.04 } }, error: null })
        },
        from: (table) => createQueryBuilder(table),
        rpc: async (fnName, params) => {
            server.rpcCalls.push({ fnName, params: { ...params } });
            if (typeof server.rpcInterceptor === 'function') {
                const intercepted = await server.rpcInterceptor(fnName, params, server);
                if (intercepted !== undefined) return intercepted;
            }

            if (fnName === 'register_goal_deposit') {
                const { p_movement_id, p_goal_id, p_amount, p_deposit_date, p_source, p_note } = params;
                const prev = server.processedMovements.get(`dep:${p_movement_id}`);
                if (prev) {
                    if (prev.goalId !== p_goal_id || Math.abs(prev.amount - Number(p_amount)) > 0.001) {
                        return { data: null, error: { code: '23505', message: 'Conflito de idempotência para p_movement_id' } };
                    }
                    const g = server.goals.find(x => String(x.id) === String(p_goal_id));
                    return { data: { already_processed: true, goal: g ? { ...g } : null, deposit: prev.deposit }, error: null };
                }
                const g = server.goals.find(x => String(x.id) === String(p_goal_id) && !x.deleted_at);
                if (!g) return { data: null, error: { code: 'P0001', message: 'Meta não encontrada ou arquivada' } };
                if ((g.type || 'financial') !== 'financial') {
                    return { data: null, error: { code: 'P0001', message: 'Aportes financeiros exigem meta classificada como financial' } };
                }
                const amt = Math.round(Number(p_amount) * 100) / 100;
                if (!amt || amt <= 0) {
                    return { data: null, error: { code: 'P0001', message: 'Valor do aporte deve ser maior que zero' } };
                }
                const dep = {
                    id: p_movement_id,
                    user_id: userId,
                    goal_id: g.id,
                    amount: amt,
                    remaining_amount: amt,
                    deposit_date: p_deposit_date || '2026-11-29',
                    source: p_source || 'manual',
                    note: p_note ?? null
                };
                server.deposits.push(dep);
                g.current_amount = Math.round((Number(g.current_amount || 0) + amt) * 100) / 100;
                if (g.target_amount > 0 && g.current_amount >= g.target_amount) {
                    g.completed = true;
                }
                server.processedMovements.set(`dep:${p_movement_id}`, { goalId: g.id, amount: amt, deposit: dep });
                return { data: { already_processed: false, goal: { ...g }, deposit: { ...dep } }, error: null };
            }

            if (fnName === 'register_goal_withdrawal') {
                const { p_movement_id, p_goal_id, p_amount, p_withdrawal_date, p_reason } = params;
                const prev = server.processedMovements.get(`wd:${p_movement_id}`);
                if (prev) {
                    const g = server.goals.find(x => String(x.id) === String(p_goal_id));
                    return { data: { already_processed: true, goal: g ? { ...g } : null, withdrawal: prev.withdrawal }, error: null };
                }
                const g = server.goals.find(x => String(x.id) === String(p_goal_id) && !x.deleted_at);
                if (!g) return { data: null, error: { code: 'P0001', message: 'Meta não encontrada ou arquivada' } };
                const amt = Math.round(Number(p_amount) * 100) / 100;
                if (amt > Number(g.current_amount || 0) + 0.001) {
                    return { data: null, error: { code: 'P0001', message: 'Saldo insuficiente para realizar o resgate' } };
                }
                // Consome lotes FIFO
                let rem = amt;
                const goalDeps = server.deposits
                    .filter(d => String(d.goal_id) === String(g.id) && d.remaining_amount > 0)
                    .sort((a, b) => String(a.deposit_date).localeCompare(String(b.deposit_date)));
                for (const d of goalDeps) {
                    if (rem <= 0) break;
                    const take = Math.min(d.remaining_amount, rem);
                    d.remaining_amount = Math.round((d.remaining_amount - take) * 100) / 100;
                    rem = Math.round((rem - take) * 100) / 100;
                }
                const wd = {
                    id: p_movement_id,
                    user_id: userId,
                    goal_id: g.id,
                    amount: amt,
                    withdrawal_date: p_withdrawal_date || '2026-11-29',
                    reason: p_reason ?? null
                };
                server.withdrawals.push(wd);
                g.current_amount = Math.round((Number(g.current_amount || 0) - amt) * 100) / 100;
                if (g.target_amount > 0 && g.current_amount < g.target_amount) {
                    g.completed = false;
                }
                server.processedMovements.set(`wd:${p_movement_id}`, { goalId: g.id, amount: amt, withdrawal: wd });
                return { data: { already_processed: false, goal: { ...g }, withdrawal: { ...wd } }, error: null };
            }

            if (fnName === 'remove_goal_deposit') {
                const { p_deposit_id } = params;
                const dep = server.deposits.find(d => String(d.id) === String(p_deposit_id));
                if (!dep) {
                    return { data: { already_removed: true, goal: null }, error: null };
                }
                if (dep.remaining_amount < dep.amount) {
                    return { data: null, error: { code: 'P0001', message: 'Aporte já parcialmente ou totalmente consumido por resgates' } };
                }
                const g = server.goals.find(x => String(x.id) === String(dep.goal_id));
                server.deposits = server.deposits.filter(d => String(d.id) !== String(p_deposit_id));
                g.current_amount = Math.round((Number(g.current_amount || 0) - dep.amount) * 100) / 100;
                return { data: { already_removed: false, goal: { ...g } }, error: null };
            }

            if (fnName === 'remove_goal_withdrawal') {
                const { p_withdrawal_id } = params;
                const wd = server.withdrawals.find(w => String(w.id) === String(p_withdrawal_id));
                if (!wd) {
                    return { data: { already_removed: true, goal: null }, error: null };
                }
                const g = server.goals.find(x => String(x.id) === String(wd.goal_id));
                server.withdrawals = server.withdrawals.filter(w => String(w.id) !== String(p_withdrawal_id));
                g.current_amount = Math.round((Number(g.current_amount || 0) + wd.amount) * 100) / 100;
                return { data: { already_removed: false, goal: { ...g } }, error: null };
            }

            if (fnName === 'archive_goal') {
                const { p_goal_id } = params;
                const g = server.goals.find(x => String(x.id) === String(p_goal_id));
                if (!g) return { data: null, error: { code: 'P0001', message: 'Meta não encontrada' } };
                g.deleted_at = new Date().toISOString();
                return { data: { already_archived: false, goal: { ...g } }, error: null };
            }

            throw new Error(`RPC desconhecida: ${fnName}`);
        }
    };

    const ctxObj = {
        window: null,
        self: null,
        globalThis: null,
        location: { hostname: 'localhost', pathname: '/pages/goals.html', origin: 'http://localhost', search: '', hash: '', href: 'http://localhost/pages/goals.html' },
        navigator: navigatorState,
        document: {
            readyState: 'complete',
            body: createElementMock('body'),
            head: createElementMock('head'),
            documentElement: createElementMock('html'),
            getElementById: (id) => getEl(id),
            querySelector: () => createElementMock(),
            querySelectorAll: () => [],
            createElement: () => createElementMock(),
            addEventListener: (ev, cb) => {
                if (!listeners[`doc:${ev}`]) listeners[`doc:${ev}`] = [];
                listeners[`doc:${ev}`].push(cb);
            },
            removeEventListener: () => {}
        },
        addEventListener: (ev, cb) => {
            if (!listeners[ev]) listeners[ev] = [];
            listeners[ev].push(cb);
        },
        removeEventListener: () => {},
        dispatchEvent: (ev) => {
            const list = listeners[ev?.type] || [];
            list.forEach(cb => cb(ev));
        },
        CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
        localStorage: {
            getItem: (k) => localStore.has(k) ? localStore.get(k) : null,
            setItem: (k, v) => localStore.set(k, String(v)),
            removeItem: (k) => localStore.delete(k)
        },
        sessionStorage: {
            getItem: (k) => sessionStore.has(k) ? sessionStore.get(k) : null,
            setItem: (k, v) => sessionStore.set(k, String(v)),
            removeItem: (k) => sessionStore.delete(k)
        },
        indexedDB: sharedDb.indexedDB,
        crypto: webcrypto,
        supabaseClient,
        getAuthenticatedUser: async () => ({ id: userId, email: userEmail }),
        TonuConfirm: async () => true,
        TonuCrypto: options.cryptoMock || null,
        showToast: (msg, type) => { toasts.push({ msg, type }); },
        getComputedStyle: () => ({ position: 'relative' }),
        matchMedia: () => ({ matches: false, addEventListener: () => {} }),
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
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
        Uint8Array,
        URLSearchParams
    };

    ctxObj.window = ctxObj;
    ctxObj.self = ctxObj;
    ctxObj.globalThis = ctxObj;

    const context = vm.createContext(ctxObj);
    vm.runInContext(loadFile('js/core.js'), context, { filename: 'js/core.js' });
    vm.runInContext(loadFile('js/sync.js'), context, { filename: 'js/sync.js' });
    vm.runInContext(loadFile('js/goals.js'), context, { filename: 'js/goals.js' });

    // Overrides leves para não abrir modais/timers infinitos no Node
    context.triggerCelebration = () => {};
    context.TonuConfirm = async () => true;

    async function bootPage() {
        const cbs = listeners['doc:DOMContentLoaded'] || [];
        for (const cb of cbs) {
            await cb();
        }
        // Aguarda init do TonuSyncManager
        for (let i = 0; i < 15 && !context.tonuSync.db; i++) {
            await new Promise(r => setTimeout(r, 10));
        }
        await context.loadGoals();
    }

    return {
        context,
        eval: (code) => vm.runInContext(code, context),
        server,
        sharedDb,
        navigatorState,
        getEl,
        toasts,
        userId,
        bootPage,
        setOnline: (online) => {
            navigatorState.onLine = online;
            context.tonuSync.isOnline = online;
        }
    };
}

// ==========================================================================
// SUÍTE DE TESTES
// ==========================================================================
async function runGoalsV3SyncTests() {
    const results = [];
    async function test(name, fn) {
        try {
            await fn();
            results.push({ name, passed: true });
        } catch (err) {
            results.push({ name, passed: false, error: err.stack || err.message });
        }
    }

    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    // 1. Aportes online via quickAddAmount, submitAddValue e submitQuickDeposit + reconciliação server-truth
    await test('1. Aportes online usam register_goal_deposit com UUID e reconciliam estritamente pelo servidor', async () => {
        const h = createHarness();
        const goalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Reserva',
            target_amount: 5000, current_amount: 100, cdi_percent: 100, completed: false,
            target_year: new Date().getFullYear(), deleted_at: null
        });
        await h.bootPage();

        // Intercepta para simular que servidor retorna um saldo autoritativo diferente (ex: 615.50 por ajuste/taxa)
        const origRpc = h.context.supabaseClient.rpc;
        h.context.supabaseClient.rpc = async (fn, params) => {
            const res = await origRpc(fn, params);
            if (fn === 'register_goal_deposit' && res.data?.goal && params.p_source === 'quick_add') {
                res.data.goal.current_amount = 615.50;
            }
            return res;
        };

        await h.context.quickAddAmount(goalId, 500);
        const call1 = h.server.rpcCalls[0];
        assert.strictEqual(call1.fnName, 'register_goal_deposit');
        assert.ok(UUID_RE.test(call1.params.p_movement_id));
        assert.strictEqual(call1.params.p_source, 'quick_add');
        assert.strictEqual(call1.params.p_amount, 500);

        const gAfterQuick = h.eval('allGoals').find(g => g.id === goalId);
        assert.strictEqual(gAfterQuick.current_amount, 615.5);

        // submitAddValue
        h.getEl('addValueGoalId').value = goalId;
        h.getEl('addValueAmount').value = '250,00';
        await h.context.submitAddValue({ preventDefault: () => {}, target: createElementMock() });
        const call2 = h.server.rpcCalls[1];
        assert.strictEqual(call2.fnName, 'register_goal_deposit');
        assert.strictEqual(call2.params.p_source, 'manual');
        assert.strictEqual(call2.params.p_amount, 250);

        // submitQuickDeposit (modal CDI com data personalizada)
        h.eval(`currentYieldGoalId = '${goalId}'`);
        h.getEl('quickDepositAmount').value = '100,00';
        h.getEl('quickDepositDate').value = '2026-05-10';
        await h.context.submitQuickDeposit({ preventDefault: () => {} });
        const call3 = h.server.rpcCalls[2];
        assert.strictEqual(call3.fnName, 'register_goal_deposit');
        assert.strictEqual(call3.params.p_source, 'yield_modal');
        assert.strictEqual(call3.params.p_deposit_date, '2026-05-10');
        assert.strictEqual(call3.params.p_amount, 100);
    });

    // 2. Aportes offline + recarregamento de página + persistência IndexedDB + projeção vs saldo confirmado
    await test('2. Aporte offline persiste após reload sem inflar saldo confirmado e reconcilia ao voltar online', async () => {
        const sharedDb = createSharedIndexedDB();
        const goalId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        const sharedServer = {
            goals: [{
                id: goalId, user_id: '11111111-1111-4111-8111-111111111111', type: 'financial',
                title: 'Viagem', target_amount: 2000, current_amount: 0, completed: false,
                target_year: new Date().getFullYear(), deleted_at: null
            }],
            deposits: [], withdrawals: [], processedMovements: new Map(), rpcCalls: [], tableMutations: []
        };

        const h1 = createHarness({ sharedDb, server: sharedServer });
        await h1.bootPage();

        h1.setOnline(false);
        const res = await h1.context.quickAddAmount(goalId, 300);
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.queued, true);
        assert.ok(UUID_RE.test(res.movementId));

        const gOffline = h1.eval('allGoals').find(g => g.id === goalId);
        assert.strictEqual(gOffline.current_amount, 0, 'Saldo confirmado deve permanecer 0');
        assert.strictEqual(gOffline._confirmedAmount, 0);
        assert.strictEqual(gOffline._pendingNetDelta, 300);
        assert.strictEqual(gOffline._projectedAmount, 300);

        // Simula reload em nova instância mantendo IndexedDB e iniciando ainda offline
        const h2 = createHarness({ sharedDb, server: sharedServer, onLine: false });
        await h2.bootPage();
        const gReloaded = h2.eval('allGoals').find(g => g.id === goalId);
        assert.strictEqual(gReloaded.current_amount, 0);
        assert.strictEqual(gReloaded._projectedAmount, 300);
        assert.strictEqual(gReloaded._hasPendingOps, true);

        // Volta online e sincroniza
        h2.setOnline(true);
        const flushRes = await h2.context.tonuSync.flushQueue();
        assert.strictEqual(flushRes.successCount, 1);
        await h2.context.loadGoals();
        const gSynced = h2.eval('allGoals').find(g => g.id === goalId);
        assert.strictEqual(gSynced.current_amount, 300);
        assert.strictEqual(gSynced._hasPendingOps, false);
        assert.strictEqual(sharedServer.rpcCalls[0].params.p_movement_id, res.movementId);
    });

    // 3. Idempotência + retry após falha transitória ({ error }) + resposta perdida + conflito 23505
    await test('3. Falha transitória {error} enfileira com MESMO movementId e trata already_processed; 23505 é definitivo', async () => {
        const h = createHarness();
        const goalId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Carro',
            target_amount: 10000, current_amount: 100, completed: false,
            target_year: new Date().getFullYear(), deleted_at: null
        });
        await h.bootPage();

        // Simula erro transitório HTTP 500 retornado em { error } (sem throw)
        let failOnce = true;
        h.server.rpcInterceptor = async () => {
            if (failOnce) {
                failOnce = false;
                return { data: null, error: { status: 500, message: 'Service Unavailable' } };
            }
            return undefined;
        };

        const res = await h.context.quickAddAmount(goalId, 400);
        assert.strictEqual(res.queued, true);
        const qBefore = await h.context.tonuSync.getQueue();
        assert.strictEqual(qBefore.length, 1);
        assert.strictEqual(qBefore[0].data.movementId, res.movementId);

        // Simula resposta perdida na 1ª tentativa da fila: servidor gravou mas retornou timeout
        let lostResponse = true;
        h.server.rpcInterceptor = async (fn, params, srv) => {
            if (lostResponse && fn === 'register_goal_deposit') {
                lostResponse = false;
                // Servidor processa internamente, mas cliente recebe erro de rede
                const g = srv.goals.find(x => x.id === params.p_goal_id);
                g.current_amount += 400;
                srv.processedMovements.set(`dep:${params.p_movement_id}`, { goalId: g.id, amount: 400, deposit: { id: params.p_movement_id, amount: 400 } });
                return { data: null, error: { message: 'Failed to fetch' } };
            }
            return undefined;
        };

        const flush1 = await h.context.tonuSync.flushQueue();
        assert.strictEqual(flush1.failureCount, 1);
        const qMid = await h.context.tonuSync.getQueue();
        assert.strictEqual(qMid.length, 1);
        assert.strictEqual(qMid[0].status, 'pending');
        assert.strictEqual(qMid[0].data.movementId, res.movementId);

        // Zera backoff para testar retry imediato e verificar already_processed=true sem duplicar saldo
        qMid[0].nextRetryAt = 0;
        await h.context.tonuSync.updateQueueItem(qMid[0]);
        const flush2 = await h.context.tonuSync.flushQueue();
        assert.strictEqual(flush2.successCount, 1);
        assert.strictEqual(h.server.goals[0].current_amount, 500, 'Não pode duplicar saldo no retry');

        // Agora testa 23505 (conflito definitivo): não deve enfileirar quando chamado online
        h.server.rpcInterceptor = async () => ({ data: null, error: { code: '23505', message: 'Conflito de idempotência' } });
        const conflictRes = await h.context.registerGoalDepositFlow({ goalId, amount: 50 });
        assert.strictEqual(conflictRes.ok, false);
        assert.strictEqual((await h.context.tonuSync.getQueue()).length, 0);
    });

    // 4. Resgates (submitWithdraw): saldo insuficiente, erros FIFO definitivos, bloqueio atrás de aporte pendente
    await test('4. Resgates validam RPC, não enfileiram erro definitivo e entram atrás de aporte pendente na fila', async () => {
        const h = createHarness();
        const goalId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Casa',
            target_amount: 5000, current_amount: 200, completed: false,
            target_year: new Date().getFullYear(), deleted_at: null
        });
        await h.bootPage();

        // Erro definitivo do servidor (ex: P0001 FIFO) NÃO enfileira
        h.server.rpcInterceptor = async () => ({ data: null, error: { code: 'P0001', message: 'Saldo insuficiente no lote FIFO' } });
        h.getEl('withdrawGoalId').value = goalId;
        h.getEl('withdrawAmount').value = '150,00';
        await h.context.submitWithdraw({ preventDefault: () => {}, target: createElementMock() });
        assert.strictEqual((await h.context.tonuSync.getQueue()).length, 0);
        assert.strictEqual(h.server.goals[0].current_amount, 200);

        // Cenário offline: aporte +500 seguido de resgate -450 (depende do aporte!)
        h.server.rpcInterceptor = null;
        h.setOnline(false);
        await h.context.quickAddAmount(goalId, 500); // projected = 700
        h.getEl('withdrawGoalId').value = goalId;
        h.getEl('withdrawAmount').value = '450,00';
        await h.context.submitWithdraw({ preventDefault: () => {}, target: createElementMock() });

        const queue = await h.context.tonuSync.getQueue();
        assert.strictEqual(queue.length, 2);
        assert.strictEqual(queue[0].action, 'REGISTER_GOAL_DEPOSIT');
        assert.strictEqual(queue[1].action, 'REGISTER_GOAL_WITHDRAWAL');

        // Volta online e garante ordem estrita na execução RPC
        h.setOnline(true);
        h.server.rpcCalls.length = 0;
        const flush = await h.context.tonuSync.flushQueue();
        assert.strictEqual(flush.successCount, 2);
        assert.strictEqual(h.server.rpcCalls[0].fnName, 'register_goal_deposit');
        assert.strictEqual(h.server.rpcCalls[1].fnName, 'register_goal_withdrawal');
        assert.strictEqual(h.server.goals[0].current_amount, 250);
    });

    // 5. Estorno de aporte (deleteGoalDeposit): RPC remove_goal_deposit + bloqueio de lote consumido
    await test('5. Estorno de aporte usa remove_goal_deposit, bloqueia lote consumido e nunca usa DELETE direto', async () => {
        const h = createHarness();
        const goalId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
        const dep1Id = 'e1111111-1111-4111-8111-111111111111';
        const dep2Id = 'e2222222-2222-4222-8222-222222222222';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Fundo',
            target_amount: 1000, current_amount: 400, completed: false,
            target_year: new Date().getFullYear(), deleted_at: null
        });
        h.server.deposits.push(
            { id: dep1Id, user_id: h.userId, goal_id: goalId, amount: 300, remaining_amount: 100, deposit_date: '2026-01-01' },
            { id: dep2Id, user_id: h.userId, goal_id: goalId, amount: 300, remaining_amount: 300, deposit_date: '2026-02-01' }
        );
        await h.bootPage();

        // Tentar estornar dep1 (já parcialmente consumido) -> RPC rejeita com erro definitivo, não enfileira
        const failRes = await h.context.deleteGoalDeposit(dep1Id, 300, { goalId, skipConfirm: true });
        assert.strictEqual(failRes.ok, false);
        assert.strictEqual((await h.context.tonuSync.getQueue()).length, 0);
        assert.strictEqual(h.server.goals[0].current_amount, 400);

        // Estornar dep2 (livre) -> remove_goal_deposit
        const okRes = await h.context.deleteGoalDeposit(dep2Id, 300, { goalId, skipConfirm: true });
        assert.strictEqual(okRes.ok, true);
        assert.strictEqual(h.server.goals[0].current_amount, 100);
        assert.ok(!h.server.tableMutations.some(m => m.table === 'goal_deposits' && m.op === 'delete'));
    });

    // 6. Estorno de resgate (removeGoalWithdrawal): online + offline + fila + reconciliação
    await test('6. Estorno de resgate removeGoalWithdrawal funciona online e offline via REMOVE_GOAL_WITHDRAWAL', async () => {
        const h = createHarness();
        const goalId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
        const wd1Id = 'f1111111-1111-4111-8111-111111111111';
        const wd2Id = 'f2222222-2222-4222-8222-222222222222';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Estorno WD',
            target_amount: 1000, current_amount: 300, completed: false,
            target_year: new Date().getFullYear(), deleted_at: null
        });
        h.server.withdrawals.push(
            { id: wd1Id, user_id: h.userId, goal_id: goalId, amount: 100, withdrawal_date: '2026-03-01' },
            { id: wd2Id, user_id: h.userId, goal_id: goalId, amount: 150, withdrawal_date: '2026-03-02' }
        );
        await h.bootPage();

        // Online
        const r1 = await h.context.removeGoalWithdrawal(wd1Id, { skipConfirm: true });
        assert.strictEqual(r1.ok, true);
        assert.strictEqual(r1.queued, false);
        assert.strictEqual(h.server.goals[0].current_amount, 400);

        // Offline
        h.setOnline(false);
        const r2 = await h.context.removeGoalWithdrawal(wd2Id, { goalId, amount: 150, skipConfirm: true });
        assert.strictEqual(r2.ok, true);
        assert.strictEqual(r2.queued, true);
        const gOffline = h.eval('allGoals').find(g => g.id === goalId);
        assert.strictEqual(gOffline.current_amount, 400);
        assert.strictEqual(gOffline._projectedAmount, 550);

        h.setOnline(true);
        const flush = await h.context.tonuSync.flushQueue();
        assert.strictEqual(flush.successCount, 1);
        assert.strictEqual(h.server.goals[0].current_amount, 550);
    });

    // 7. Arquivamento (deleteGoal -> archive_goal), nunca DELETE físico, e respeito à ordem na fila
    await test('7. deleteGoal arquiva via archive_goal, respeita fila pendente e exclui do cache/UI', async () => {
        const h = createHarness();
        const goalId = '77777777-7777-4777-8777-777777777777';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Meta Arquivar',
            target_amount: 1000, current_amount: 200, completed: false,
            target_year: new Date().getFullYear(), deleted_at: null
        });
        await h.bootPage();

        // Offline: faz aporte e depois arquiva -> ARCHIVE_GOAL entra atrás na fila, meta some da UI
        h.setOnline(false);
        await h.context.quickAddAmount(goalId, 100);
        await h.context.deleteGoal(goalId);

        assert.strictEqual(h.eval('allGoals').some(g => g.id === goalId), false, 'Meta aguardando arquivo deve sumir da UI');

        // Tentar novo aporte enquanto arquivo está pendente deve ser bloqueado
        const blockedDep = await h.context.registerGoalDepositFlow({ goalId, amount: 50 });
        assert.strictEqual(blockedDep.ok, false);

        // Volta online e sincroniza em ordem: primeiro deposit, depois archive_goal
        h.setOnline(true);
        h.server.rpcCalls.length = 0;
        const flush = await h.context.tonuSync.flushQueue();
        assert.strictEqual(flush.successCount, 2);
        assert.strictEqual(h.server.rpcCalls[0].fnName, 'register_goal_deposit');
        assert.strictEqual(h.server.rpcCalls[1].fnName, 'archive_goal');
        assert.ok(h.server.goals[0].deleted_at !== null);
        assert.ok(!h.server.tableMutations.some(m => m.table === 'goals' && m.op === 'delete'), 'Desktop nunca faz DELETE físico');
    });

    // 8. Cache e loadGoals() com userId e filtragem deleted_at IS NULL
    await test('8. loadGoals passa currentUser.id ao cache e filtra metas com deleted_at != null', async () => {
        const h = createHarness();
        const activeId = '88888881-8888-4888-8888-888888888881';
        const archivedId = '88888882-8888-4888-8888-888888888882';
        h.server.goals.push(
            { id: activeId, user_id: h.userId, type: 'financial', title: 'Ativa', target_amount: 500, current_amount: 100, target_year: new Date().getFullYear(), deleted_at: null },
            { id: archivedId, user_id: h.userId, type: 'financial', title: 'Arquivada', target_amount: 500, current_amount: 500, target_year: new Date().getFullYear(), deleted_at: '2026-01-01T00:00:00Z' }
        );
        await h.bootPage();

        const visible = h.eval('allGoals');
        assert.strictEqual(visible.length, 1);
        assert.strictEqual(visible[0].id, activeId);

        const cached = await h.context.tonuSync.getCachedGoals(h.userId);
        assert.strictEqual(cached.length, 1);
        assert.strictEqual(cached[0].id, activeId);
    });

    // 9. Bloqueio por meta (head-of-line), sem descarte após 3 retries, e preservação de criptografia TonuCrypto
    await test('9. Erro definitivo na Meta A bloqueia Meta A sem bloquear Meta B; >3 retries preservados; TonuCrypto preservado', async () => {
        const cryptoMock = {
            encrypt: async (obj) => ({ __encrypted: true, payload: JSON.stringify(obj) }),
            decrypt: async (box) => (box && box.__encrypted ? JSON.parse(box.payload) : box)
        };
        const h = createHarness({ cryptoMock });
        const goalA = '99999991-9999-4999-8999-999999999991';
        const goalB = '99999992-9999-4999-8999-999999999992';
        h.server.goals.push(
            { id: goalA, user_id: h.userId, type: 'financial', title: 'Meta A', target_amount: 1000, current_amount: 100, target_year: new Date().getFullYear(), deleted_at: null },
            { id: goalB, user_id: h.userId, type: 'financial', title: 'Meta B', target_amount: 1000, current_amount: 100, target_year: new Date().getFullYear(), deleted_at: null }
        );
        await h.bootPage();

        h.setOnline(false);
        // 1º item da Meta A: resgate maior que saldo (vai dar erro definitivo no servidor)
        await h.context.tonuSync.enqueue('REGISTER_GOAL_WITHDRAWAL', {
            movementId: h.context.generateMovementUUID(), goalId: goalA, userId: h.userId, amount: 999, withdrawalDate: '2026-11-29'
        });
        // 2º item da Meta A: aporte válido que DEVE ficar bloqueado atrás do 1º item
        await h.context.tonuSync.enqueue('REGISTER_GOAL_DEPOSIT', {
            movementId: h.context.generateMovementUUID(), goalId: goalA, userId: h.userId, amount: 250, depositDate: '2026-11-29'
        });
        // Item da Meta B: aporte válido que DEVE sincronizar normalmente
        await h.context.tonuSync.enqueue('REGISTER_GOAL_DEPOSIT', {
            movementId: h.context.generateMovementUUID(), goalId: goalB, userId: h.userId, amount: 150, depositDate: '2026-11-29'
        });

        // Verifica que IndexedDB gravou criptografado
        const rawBefore = h.sharedDb.inspectQueueRaw();
        assert.strictEqual(rawBefore.every(r => r.data && r.data.__encrypted === true), true);

        h.setOnline(true);
        const res = await h.context.tonuSync.flushQueue();
        assert.strictEqual(res.successCount, 1, 'Apenas Meta B deve sincronizar');
        assert.strictEqual(res.failureCount, 1);
        assert.strictEqual(h.server.goals.find(g => g.id === goalB).current_amount, 250);
        assert.strictEqual(h.server.goals.find(g => g.id === goalA).current_amount, 100);

        const queueAfter = await h.context.tonuSync.getQueue();
        assert.strictEqual(queueAfter.length, 2);
        assert.strictEqual(queueAfter[0].status, 'failed_definitive');
        assert.strictEqual(queueAfter[1].status, 'pending');

        // Verifica que updateQueueItem preservou criptografia no IndexedDB
        const rawAfter = h.sharedDb.inspectQueueRaw();
        assert.strictEqual(rawAfter.every(r => r.data && r.data.__encrypted === true), true, 'updateQueueItem deve preservar TonuCrypto');

        // Testa >3 retries transitórios em movimentação de meta (NUNCA descarta)
        const goalC = '99999993-9999-4999-8999-999999999993';
        h.server.goals.push({ id: goalC, user_id: h.userId, type: 'financial', title: 'Meta C', target_amount: 1000, current_amount: 0, target_year: new Date().getFullYear(), deleted_at: null });
        h.setOnline(false);
        const itemC = await h.context.tonuSync.enqueue('REGISTER_GOAL_DEPOSIT', {
            movementId: h.context.generateMovementUUID(), goalId: goalC, userId: h.userId, amount: 100
        });
        h.server.rpcInterceptor = async (fn, params) => {
            if (params.p_goal_id === goalC) return { data: null, error: { status: 503, message: 'Service Unavailable' } };
            return undefined;
        };
        h.setOnline(true);
        for (let attempt = 0; attempt < 5; attempt++) {
            const q = await h.context.tonuSync.getQueue();
            const targetItem = q.find(x => x.id === itemC.id);
            targetItem.nextRetryAt = 0;
            await h.context.tonuSync.updateQueueItem(targetItem);
            await h.context.tonuSync.flushQueue();
        }
        const qFinal = await h.context.tonuSync.getQueue();
        const persistedC = qFinal.find(x => x.id === itemC.id);
        assert.ok(persistedC, 'Aporte de meta não pode ser descartado após 5 falhas transitórias');
        assert.strictEqual(persistedC.retries, 5);
        assert.strictEqual(persistedC.status, 'pending');

        // Testa discardFailedGoalItem
        await h.context.tonuSync.discardFailedGoalItem(queueAfter[0].id);
        const qAfterDiscard = await h.context.tonuSync.getQueue();
        assert.ok(!qAfterDiscard.some(x => x.id === queueAfter[0].id));
    });

    // 10. Concorrência: flushQueue mutex e bloqueio de duplo clique
    await test('10. Concorrência: flushQueue compartilha mutex único e inFlightGoalActions evita duplo clique', async () => {
        const h = createHarness();
        const goalId = '10101010-1010-4010-8010-101010101010';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Concorrência',
            target_amount: 1000, current_amount: 0, target_year: new Date().getFullYear(), deleted_at: null
        });
        await h.bootPage();

        // Duplo clique simultâneo
        h.server.rpcInterceptor = async () => {
            await new Promise(r => setTimeout(r, 25));
            return undefined;
        };
        const [p1, p2] = await Promise.all([
            h.context.quickAddAmount(goalId, 100),
            h.context.quickAddAmount(goalId, 100)
        ]);
        assert.strictEqual(p1.ok, true);
        assert.strictEqual(p2.ok, false);
        assert.strictEqual(h.server.goals[0].current_amount, 100);

        // Concorrência em flushQueue()
        h.server.rpcCalls.length = 0;
        h.setOnline(false);
        await h.context.tonuSync.enqueue('REGISTER_GOAL_DEPOSIT', {
            movementId: h.context.generateMovementUUID(), goalId, userId: h.userId, amount: 50
        });
        h.setOnline(true);
        const [f1, f2, f3] = await Promise.all([
            h.context.tonuSync.flushQueue(),
            h.context.tonuSync.flushQueue(),
            h.context.tonuSync.flushQueue()
        ]);
        assert.strictEqual(f1.successCount, 1);
        assert.strictEqual(f2.successCount, 1);
        assert.strictEqual(f3.successCount, 1);
        assert.strictEqual(h.server.rpcCalls.length, 1, 'RPC deve rodar apenas 1 vez mesmo com 3 flushQueue simultâneos');
        assert.strictEqual(h.server.goals[0].current_amount, 150);
    });

    // 11. Metas criadas offline com UUID real + aporte inicial encadeado
    await test('11. Meta financeira criada offline recebe UUID v4 real, insere com saldo 0 e encadeia aporte inicial', async () => {
        const h = createHarness();
        await h.bootPage();
        h.setOnline(false);

        h.getEl('editId').value = '';
        h.getEl('gType').value = 'financial';
        h.getEl('gTitle').value = 'Meta Offline';
        h.getEl('gTarget').value = '2.000,00';
        h.getEl('gCurrent').value = '400,00';
        h.getEl('gCycleSelect').value = String(new Date().getFullYear());
        h.getEl('gDeadline').value = `${new Date().getFullYear()}-12-31`;
        h.getEl('gCategory').value = 'emergency';
        h.getEl('gColor').value = '#4338CA';
        h.getEl('gCdiPercent').value = '100';
        h.getEl('gCompleted').checked = false;

        await h.context.saveGoal({ preventDefault: () => {}, target: createElementMock() });

        const queue = await h.context.tonuSync.getQueue();
        assert.strictEqual(queue.length, 2);
        assert.strictEqual(queue[0].action, 'INSERT_GOAL');
        assert.strictEqual(queue[1].action, 'REGISTER_GOAL_DEPOSIT');
        assert.ok(UUID_RE.test(queue[0].data.id));
        assert.strictEqual(queue[0].data.current_amount, 0, 'INSERT_GOAL deve nascer com saldo 0');
        assert.strictEqual(queue[1].data.goalId, queue[0].data.id);
        assert.strictEqual(queue[1].data.amount, 400);

        const localGoal = h.eval('allGoals').find(g => g.id === queue[0].data.id);
        assert.ok(localGoal);
        assert.strictEqual(localGoal.current_amount, 0);
        assert.strictEqual(localGoal._projectedAmount, 400);

        h.setOnline(true);
        const flush = await h.context.tonuSync.flushQueue();
        assert.strictEqual(flush.successCount, 2);
        assert.strictEqual(h.server.goals.length, 1);
        assert.strictEqual(h.server.goals[0].current_amount, 400);
    });

    // 12. Conclusão de meta financeira (register_goal_deposit) vs não financeira
    await test('12. markGoalAsCompleted deposita diferença via register_goal_deposit em metas financeiras e preserva hábitos', async () => {
        const h = createHarness();
        const finId = '12121212-1212-4121-8121-121212121211';
        const habId = '12121212-1212-4121-8121-121212121212';
        h.server.goals.push(
            { id: finId, user_id: h.userId, type: 'financial', title: 'Notebook', target_amount: 1000, current_amount: 350, completed: false, target_year: new Date().getFullYear(), deleted_at: null },
            { id: habId, user_id: h.userId, type: 'habit', title: 'Ler 12 livros', target_amount: 1, current_amount: 0, completed: false, target_year: new Date().getFullYear(), deleted_at: null }
        );
        await h.bootPage();

        const resFin = await h.context.markGoalAsCompleted(finId, { skipConfirm: true });
        assert.strictEqual(resFin.ok, true);
        assert.strictEqual(h.server.rpcCalls.length, 1);
        assert.strictEqual(h.server.rpcCalls[0].fnName, 'register_goal_deposit');
        assert.strictEqual(h.server.rpcCalls[0].params.p_amount, 650);
        assert.strictEqual(h.server.rpcCalls[0].params.p_source, 'goal_completion');
        assert.strictEqual(h.server.goals.find(g => g.id === finId).current_amount, 1000);
        assert.strictEqual(h.server.goals.find(g => g.id === finId).completed, true);

        const resHab = await h.context.markGoalAsCompleted(habId, { skipConfirm: true });
        assert.strictEqual(resHab.ok, true);
        assert.strictEqual(h.server.rpcCalls.length, 1, 'Hábito não deve chamar RPC financeira');
        assert.strictEqual(h.server.goals.find(g => g.id === habId).completed, true);
    });

    // 13. Bloqueio de edição manual de saldo em metas financeiras existentes
    await test('13. openModal trava #gCurrent e saveGoal bloqueia adulteração manual e omite current_amount no UPDATE', async () => {
        const h = createHarness();
        const goalId = '13131313-1313-4131-8131-131313131313';
        h.server.goals.push({
            id: goalId, user_id: h.userId, type: 'financial', title: 'Meta Travada',
            target_amount: 1000, current_amount: 250, completed: false,
            target_year: new Date().getFullYear(), deleted_at: null
        });
        await h.bootPage();

        h.context.openModal(goalId);
        assert.strictEqual(h.getEl('gCurrent').readOnly, true);
        assert.strictEqual(h.getEl('gCurrent').disabled, true);
        assert.strictEqual(h.getEl('gCompleted').disabled, true);

        // Tentativa de adulterar #gCurrent via script/DevTools
        h.getEl('gCurrent').value = '900,00';
        await h.context.saveGoal({ preventDefault: () => {}, target: createElementMock() });
        assert.strictEqual(h.server.goals[0].current_amount, 250);
        assert.ok(!h.server.tableMutations.some(m => m.table === 'goals' && m.op === 'update'));

        // Edição legítima apenas do título -> UPDATE enviado SEM current_amount
        h.getEl('gCurrent').value = '250,00';
        h.getEl('gTitle').value = 'Meta Renomeada';
        await h.context.saveGoal({ preventDefault: () => {}, target: createElementMock() });
        const upd = h.server.tableMutations.find(m => m.table === 'goals' && m.op === 'update');
        assert.ok(upd);
        assert.strictEqual(upd.payload.title, 'Meta Renomeada');
        assert.strictEqual(Object.prototype.hasOwnProperty.call(upd.payload, 'current_amount'), false);
    });

    // 14. postponeGoal e toggleHabitStatus sem duplicidade online + fila
    await test('14. postponeGoal e toggleHabitStatus executam uma única vez online (sem enfileirar em duplicidade)', async () => {
        const h = createHarness();
        const habId = '14141414-1414-4141-8141-141414141414';
        h.server.goals.push({
            id: habId, user_id: h.userId, type: 'habit', title: 'Correr maratona',
            target_amount: 1, current_amount: 0, completed: false,
            target_year: new Date().getFullYear(), deleted_at: null
        });
        await h.bootPage();

        await h.context.postponeGoal(habId, 2028);
        assert.strictEqual((await h.context.tonuSync.getQueue()).length, 0);
        assert.strictEqual(h.server.goals[0].target_year, 2028);

        await h.context.toggleHabitStatus(habId);
        assert.strictEqual((await h.context.tonuSync.getQueue()).length, 0);
        assert.strictEqual(h.server.goals[0].completed, true);
    });

    // 15. Compatibilidade: ações não-meta ainda respeitam 3 retries; getCachedGoals/setCachedGoals compatíveis
    await test('15. Ações não-meta mantêm limite de 3 retries e cache de metas é compatível com Dashboard', async () => {
        const h = createHarness();
        await h.bootPage();

        // Dashboard compatibility check: setCachedGoals & getCachedGoals filters deleted_at
        await h.context.tonuSync.setCachedGoals(h.userId, [
            { id: 'g1', title: 'Ativa', deleted_at: null },
            { id: 'g2', title: 'Removida', deleted_at: '2026-10-01T00:00:00Z' }
        ]);
        const cachedForDash = await h.context.tonuSync.getCachedGoals(h.userId);
        assert.strictEqual(cachedForDash.length, 1);
        assert.strictEqual(cachedForDash[0].id, 'g1');

        // Non-goal action drops after 3 failures
        h.setOnline(false);
        await h.context.tonuSync.enqueue('INSERT_TRANSACTION', { id: 'tx1', amount: 10 });
        h.context.supabaseClient.from = () => ({
            insert: async () => ({ error: { message: 'Temporary DB error' } })
        });
        h.setOnline(true);
        await h.context.tonuSync.flushQueue();
        await h.context.tonuSync.flushQueue();
        await h.context.tonuSync.flushQueue();
        const qAfter3 = await h.context.tonuSync.getQueue();
        assert.strictEqual(qAfter3.length, 0, 'Ação não-meta deve continuar sendo descartada após 3 falhas');
    });

    // Print results
    console.log('\n======================================================');
    console.log('🧪 TESTES DE INTEGRAÇÃO METAS V3 & OFFLINE SYNC');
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
    console.log(`\n📊 RESULTADO METAS V3: ${passed}/${results.length} passaram\n`);
    return { passed, failed, total: results.length };
}

module.exports = { runGoalsV3SyncTests };

if (require.main === module) {
    runGoalsV3SyncTests()
        .then(summary => process.exit(summary.failed > 0 ? 1 : 0))
        .catch(err => {
            console.error('Erro fatal:', err);
            process.exit(1);
        });
}
