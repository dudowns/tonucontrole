// ==========================================================================
// TONUCONTROLE - DESKTOP GOALS (SEGUNDA ETAPA) REGRESSION & LAYOUT TESTS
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
                const res = executor();
                req.result = res;
                if (typeof req.onsuccess === 'function') req.onsuccess({ target: { result: res } });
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
                    if (typeof req.onsuccess === 'function') req.onsuccess({ target: { result: dbObj } });
                });
                return req;
            }
        },
        inspectQueueRaw: () => Array.from(stores.sync_queue.values()).map(v => JSON.parse(JSON.stringify(v))),
        inspectCacheRaw: (key) => {
            const v = stores.offline_entity_cache.get(key);
            return v ? JSON.parse(JSON.stringify(v)) : null;
        }
    };
}

function createElementMock(id = '', extra = {}) {
    const classSet = new Set(extra.classes || []);
    const attrs = new Map(Object.entries(extra.attrs || {}));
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
        options: [],
        get textContent() { return _textContent; },
        set textContent(v) {
            _textContent = String(v ?? '');
            _innerHTML = _textContent.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        },
        get innerHTML() { return _innerHTML; },
        set innerHTML(v) {
            _innerHTML = String(v ?? '');
            _textContent = _innerHTML;
        },
        style: {},
        dataset: { ...(extra.dataset || {}) },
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
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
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

    const typeOpts = [
        createElementMock('typeOptProject', { dataset: { goalType: 'habit' } }),
        createElementMock('typeOptFinancial', { dataset: { goalType: 'financial' } }),
        createElementMock('typeOptDividends', { dataset: { goalType: 'dividends' } }),
        createElementMock('typeOptWealth', { dataset: { goalType: 'wealth' } })
    ];

    const elements = new Map();
    typeOpts.forEach(el => elements.set(el.id, el));

    function getEl(id) {
        if (!elements.has(id)) elements.set(id, createElementMock(id));
        return elements.get(id);
    }

    const goalCompletedGroupEl = createElementMock('goalCompletedGroup', { classes: ['goal-completed-group'] });

    [
        'goalsContainer', 'modalOverlay', 'goalModal', 'goalForm', 'modalTitle', 'btnDelete',
        'editId', 'gType', 'gTitle', 'gTarget', 'gCurrent', 'gDeadline', 'gCategory',
        'gColor', 'gCdiPercent', 'gCompleted', 'gCycleSelect', 'goalAmountRow',
        'goalTargetGroup', 'goalCurrentGroup', 'lblTarget', 'lblCurrent',
        'addValueOverlay', 'addValueModal', 'addValueForm', 'addValueGoalId', 'addValueGoalTitle',
        'addValueCurrent', 'addValueTarget', 'addValueAmount',
        'withdrawOverlay', 'withdrawModal', 'withdrawForm', 'withdrawGoalId', 'withdrawGoalTitle',
        'withdrawCurrent', 'withdrawAmount', 'withdrawReason',
        'goalYieldOverlay', 'goalYieldModal', 'yieldGoalTitle', 'yieldModalCdiPercentInput',
        'quickDepositGoalId', 'quickDepositDate', 'quickDepositAmount', 'goalDepositsTableBody',
        'statsTotalAccumulated', 'statsGlobalTarget', 'statsCompletedCount',
        'statsGlobalProgressPct', 'statsGlobalProgressBar', 'statsRemainingGlobal',
        'kpiSavedSub', 'kpiTargetSub', 'cycleScoreText', 'cycleScorePct',
        'badgeFilterAll', 'badgeFilterProject', 'badgeFilterFinancial', 'badgeFilterAuto', 'badgeFilterCompleted',
        'labelCurrentYear', 'yearStatusBadge', 'yearStepperWrapper', 'btnViewYear', 'btnViewContinuous',
        'cycleTitle', 'cycleSubtitle',
        'cdiStatusText', 'cdiStatAportado', 'cdiStatBruto', 'cdiStatIOF', 'cdiStatIR', 'cdiStatLiquido',
        'goalsSearchInput', 'goalsSearchClearBtn'
    ].forEach(id => getEl(id));

    const listeners = {};
    const dispatchedEvents = [];
    const toasts = [];
    const localStore = options.localStore || new Map();
    const sessionStore = options.sessionStore || new Map();
    sessionStore.set('tonu_user', JSON.stringify({ user: { id: userId, email: userEmail } }));

    const server = options.server || {
        goals: [],
        deposits: [],
        withdrawals: [],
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
            select: () => { if (op === 'select') op = 'select'; return builder; },
            insert: (rows) => { op = 'insert'; payload = Array.isArray(rows) ? rows : [rows]; return builder; },
            update: (vals) => { op = 'update'; payload = { ...vals }; return builder; },
            delete: () => { op = 'delete'; return builder; },
            eq: (col, val) => { filters.push({ type: 'eq', col, val }); return builder; },
            is: (col, val) => { filters.push({ type: 'is', col, val }); return builder; },
            order: () => builder,
            limit: () => builder,
            maybeSingle: () => { singleMode = 'maybeSingle'; return execute(); },
            single: () => { singleMode = 'single'; return execute(); },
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
                    const inserted = payload.map((row, idx) => {
                        const rec = {
                            id: row.id || `goal-${server.goals.length + idx + 1}`,
                            created_at: new Date().toISOString(),
                            deleted_at: null,
                            ...row
                        };
                        server.goals.push(rec);
                        return { ...rec };
                    });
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
            }
            if (table === 'goal_withdrawals') {
                if (op === 'select') {
                    const rows = server.withdrawals.filter(matches).map(r => ({ ...r }));
                    return { data: singleMode ? (rows[0] || null) : rows, error: null };
                }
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
        functions: { invoke: async () => ({ data: { cdi: { daily_rate: 0.04 } }, error: null }) },
        from: (table) => createQueryBuilder(table),
        rpc: async (fnName, params) => {
            server.rpcCalls.push({ fnName, params: { ...params } });
            if (typeof server.rpcInterceptor === 'function') {
                const intercepted = await server.rpcInterceptor(fnName, params, server);
                if (intercepted !== undefined) return intercepted;
            }
            if (fnName === 'archive_goal') {
                const g = server.goals.find(x => String(x.id) === String(params.p_goal_id));
                if (!g) return { data: null, error: { code: 'P0001', message: 'Meta não encontrada' } };
                g.deleted_at = new Date().toISOString();
                return { data: { already_archived: false, goal: { ...g } }, error: null };
            }
            if (fnName === 'register_goal_deposit') {
                const g = server.goals.find(x => String(x.id) === String(params.p_goal_id) && !x.deleted_at);
                if (!g) return { data: null, error: { code: 'P0001', message: 'Meta não encontrada' } };
                const amt = Math.round(Number(params.p_amount) * 100) / 100;
                const dep = {
                    id: params.p_movement_id,
                    user_id: userId,
                    goal_id: g.id,
                    amount: amt,
                    remaining_amount: amt,
                    deposit_date: params.p_deposit_date || '2026-11-30',
                    source: params.p_source || 'manual'
                };
                server.deposits.push(dep);
                g.current_amount = Math.round((Number(g.current_amount || 0) + amt) * 100) / 100;
                return { data: { already_processed: false, goal: { ...g }, deposit: { ...dep } }, error: null };
            }
            return { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${fnName} in the schema cache` } };
        }
    };

    const bodyMock = createElementMock('body');
    const ctxObj = {
        window: null,
        self: null,
        globalThis: null,
        location: { hostname: 'localhost', pathname: '/pages/goals.html', origin: 'http://localhost', search: '', hash: '', href: 'http://localhost/pages/goals.html' },
        navigator: navigatorState,
        document: {
            readyState: 'complete',
            body: bodyMock,
            head: createElementMock('head'),
            documentElement: createElementMock('html'),
            getElementById: (id) => getEl(id),
            querySelector: (sel) => {
                if (sel === '.goal-completed-group') return goalCompletedGroupEl;
                return createElementMock();
            },
            querySelectorAll: (sel) => {
                if (sel === '.type-card-opt') return typeOpts;
                return [];
            },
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
            dispatchedEvents.push(ev);
            (listeners[ev?.type] || []).forEach(cb => cb(ev));
        },
        CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
        localStorage: {
            getItem: (k) => (localStore.has(k) ? localStore.get(k) : null),
            setItem: (k, v) => localStore.set(k, String(v)),
            removeItem: (k) => localStore.delete(k)
        },
        sessionStorage: {
            getItem: (k) => (sessionStore.has(k) ? sessionStore.get(k) : null),
            setItem: (k, v) => sessionStore.set(k, String(v)),
            removeItem: (k) => sessionStore.delete(k)
        },
        indexedDB: sharedDb.indexedDB,
        crypto: webcrypto,
        supabaseClient,
        getAuthenticatedUser: async () => ({ id: userId, email: userEmail }),
        TonuConfirm: async () => true,
        TonuCrypto: null,
        showToast: (msg, type) => { toasts.push({ msg, type }); },
        getComputedStyle: () => ({ position: 'relative' }),
        matchMedia: () => ({ matches: false, addEventListener: () => {} }),
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => {},
        console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
        setTimeout, clearTimeout, setInterval, clearInterval,
        Intl, Math, Date, JSON, Promise, Set, Map, Array, Object, Number, String, Boolean, Error, Uint8Array, URLSearchParams
    };
    ctxObj.window = ctxObj;
    ctxObj.self = ctxObj;
    ctxObj.globalThis = ctxObj;

    const context = vm.createContext(ctxObj);
    vm.runInContext(loadFile('js/core.js'), context, { filename: 'js/core.js' });
    vm.runInContext(loadFile('js/sync.js'), context, { filename: 'js/sync.js' });
    vm.runInContext(loadFile('js/goals.js'), context, { filename: 'js/goals.js' });
    context.triggerCelebration = () => {};
    context.TonuConfirm = async () => true;
    context.animateValue = null;

    async function bootPage() {
        for (const cb of (listeners['doc:DOMContentLoaded'] || [])) await cb();
        for (let i = 0; i < 15 && !context.tonuSync.db; i++) await new Promise(r => setTimeout(r, 10));
        await context.loadGoals();
    }

    return {
        context,
        eval: (code) => vm.runInContext(code, context),
        server,
        sharedDb,
        getEl,
        typeOpts,
        goalCompletedGroupEl,
        toasts,
        dispatchedEvents,
        localStore,
        navigatorState,
        bootPage
    };
}

async function runTests() {
    let passed = 0;
    const total = 10;

    // 1. parseBrazilianNumber / parseNumberInput / formatNumberInput
    {
        const h = createHarness();
        assert.strictEqual(h.context.parseBrazilianNumber('1.500'), 1500);
        assert.strictEqual(h.context.parseBrazilianNumber('1.234,56'), 1234.56);
        assert.strictEqual(h.context.parseBrazilianNumber('1000.50'), 1000.5);
        assert.strictEqual(h.context.parseBrazilianNumber('0.125'), 0.125);
        assert.strictEqual(h.context.parseBrazilianNumber(250), 250);
        assert.strictEqual(h.context.parseNumberInput('R$ 12.345,67'), 12345.67);
        assert.strictEqual(h.context.formatNumberInput(1500), '1.500,00');
        passed++;
        console.log('✓ 1. Parsing e formatação numérica BR/US sem distorção');
    }

    // 2. resolveGoalYear: metas legadas (target_year: null, deadline: null) permanecem visíveis no ciclo + Longo Prazo (target_year: null, nunca 0)
    {
        const h = createHarness();
        const yearNow = new Date().getFullYear();
        const uid = '11111111-1111-4111-8111-111111111111';
        h.server.goals.push({
            id: 'g-legacy',
            user_id: uid,
            title: 'Comprar Notebook',
            type: 'financial',
            target_amount: 5000,
            current_amount: 1000,
            target_year: null,
            deadline: null,
            created_at: `${yearNow}-02-15T10:00:00Z`
        });
        await h.bootPage();

        // Meta existente/legada com target_year: null e deadline: null NÃO deve sumir para Longo Prazo; deve permanecer no Ciclo atual
        assert.strictEqual(
            h.context.resolveGoalYear({ id: 'g-legacy', target_year: null, deadline: null, title: 'Comprar Notebook', created_at: `${yearNow}-02-15T10:00:00Z` }),
            yearNow,
            'Meta existente com target_year: null e deadline: null deve permanecer no ano de criação'
        );
        assert.strictEqual(h.getEl('badgeFilterAll').textContent, '1', 'Meta existente sem deadline deve aparecer na contagem do ciclo atual');
        assert.strictEqual(h.eval('_filterVisibleGoals()').length, 1, 'Meta existente sem deadline deve ser renderizada no ciclo atual');
        assert.strictEqual(h.context.resolveGoalYear({ id: 'g-undef', title: 'Meta Legada', created_at: '2025-04-10T00:00:00Z' }), 2025);
        assert.strictEqual(h.context.resolveGoalYear({ id: 'g-res', target_year: null, deadline: null, title: 'Reserva de Emergência', created_at: `${yearNow}-01-01` }), 'continuous');
        assert.strictEqual(h.context.resolveGoalYear({ id: 'g-apos', target_year: null, deadline: null, title: 'Aposentadoria', created_at: `${yearNow}-01-01` }), 'continuous');

        // Criação via UI no modo Longo Prazo sem deadline -> target_year: null e classificada localmente como 'continuous'
        h.context.openModal();
        h.context.selectModalGoalType('financial');
        h.getEl('gTitle').value = 'Fundo Educacional';
        h.getEl('gTarget').value = '100.000,00';
        h.getEl('gCurrent').value = '0,00';
        h.getEl('gCycleSelect').value = 'continuous';
        h.getEl('gDeadline').value = '';
        await h.context.saveGoal({ preventDefault: () => {}, target: h.getEl('goalForm') });

        const savedNoDeadline = h.server.goals.find(g => g.title === 'Fundo Educacional');
        assert(savedNoDeadline, 'Meta contínua sem deadline deve ter sido inserida');
        assert.strictEqual(savedNoDeadline.target_year, null, 'target_year contínuo deve permanecer null (nunca 0)');
        assert.strictEqual(h.context.resolveGoalYear(savedNoDeadline), 'continuous', 'Meta salva como Longo Prazo sem deadline deve resolver para continuous');

        // Criação via UI no modo Longo Prazo com deadline manual -> target_year: null (jamais 0) e continua classificada como 'continuous'
        h.context.openModal();
        h.context.selectModalGoalType('financial');
        h.getEl('gTitle').value = 'Independência Financeira';
        h.getEl('gTarget').value = '500.000,00';
        h.getEl('gCurrent').value = '0,00';
        h.getEl('gCycleSelect').value = 'continuous';
        h.getEl('gDeadline').value = '2035-12-31';
        await h.context.saveGoal({ preventDefault: () => {}, target: h.getEl('goalForm') });

        const saved = h.server.goals.find(g => g.title === 'Independência Financeira');
        assert(saved, 'Meta contínua deve ter sido inserida');
        assert.strictEqual(saved.target_year, null, 'target_year contínuo deve permanecer null (nunca 0)');
        assert.strictEqual(h.context.resolveGoalYear(saved), 'continuous', 'Meta contínua com deadline manual deve resolver para continuous');

        // Adiar meta deve limpar marcador contínuo e mover para o ano escolhido
        await h.context.postponeGoal(saved.id, 2027);
        const updated = h.server.goals.find(g => g.id === saved.id);
        assert.strictEqual(updated.target_year, 2027);
        assert.strictEqual(h.context.resolveGoalYear(updated), 2027);
        passed++;
        console.log('✓ 2. resolveGoalYear (legadas visíveis + Longo Prazo target_year: null) e postponeGoal consistentes');
    }

    // 3. deleteGoal: fallback físico em V2 quando archive_goal não existe (PGRST202 / 42883 / 404)
    {
        const h = createHarness();
        h.server.goals.push({
            id: 'goal-v2-1',
            user_id: '11111111-1111-4111-8111-111111111111',
            title: 'Meta Banco V2',
            type: 'financial',
            target_amount: 5000,
            current_amount: 0,
            target_year: 2026
        });
        h.server.rpcInterceptor = async (fnName) => {
            if (fnName === 'archive_goal') {
                return { data: null, error: { code: 'PGRST202', status: 404, message: 'Could not find the function public.archive_goal(p_goal_id) in the schema cache' } };
            }
            return undefined;
        };
        await h.bootPage();

        await h.context.deleteGoal('goal-v2-1');
        assert.strictEqual(h.server.goals.length, 0, 'Meta deve ter sido excluída via fallback físico quando archive_goal não existe');
        assert(h.server.tableMutations.some(m => m.table === 'goals' && m.op === 'delete'), 'Fallback físico deve executar DELETE em goals');
        assert.strictEqual(h.sharedDb.inspectQueueRaw().length, 0, 'Não deve enfileirar offline após fallback bem-sucedido');
        passed++;
        console.log('✓ 3. deleteGoal faz fallback físico em ambiente V2 sem archive_goal');
    }

    // 4. deleteGoal: V3 usa archive_goal e falha transitória enfileira sem DELETE direto
    {
        const h = createHarness();
        h.server.goals.push(
            { id: 'goal-v3-ok', user_id: '11111111-1111-4111-8111-111111111111', title: 'Meta V3 OK', type: 'financial', target_amount: 3000, current_amount: 0, target_year: 2026 },
            { id: 'goal-v3-net', user_id: '11111111-1111-4111-8111-111111111111', title: 'Meta V3 Rede', type: 'financial', target_amount: 3000, current_amount: 0, target_year: 2026 }
        );
        await h.bootPage();

        await h.context.deleteGoal('goal-v3-ok');
        assert(h.server.goals.find(g => g.id === 'goal-v3-ok').deleted_at, 'V3 archive_goal deve preencher deleted_at');
        assert(!h.server.tableMutations.some(m => m.table === 'goals' && m.op === 'delete'), 'V3 não deve chamar DELETE direto quando archive_goal existe');

        h.server.rpcInterceptor = async (fnName) => {
            if (fnName === 'archive_goal') return { data: null, error: { message: 'Failed to fetch' } };
            return undefined;
        };
        await h.context.deleteGoal('goal-v3-net');
        const q = h.sharedDb.inspectQueueRaw();
        assert.strictEqual(q.length, 1, 'Falha de rede na RPC V3 deve enfileirar ARCHIVE_GOAL');
        assert(!h.server.tableMutations.some(m => m.table === 'goals' && m.op === 'delete'), 'Erro de rede não deve acionar DELETE físico');
        passed++;
        console.log('✓ 4. deleteGoal preserva archive_goal V3 e fila offline em falhas transitórias');
    }

    // 5. Criação das 4 categorias (habit, financial, dividends, wealth) e trava de tipo em edição financeira
    {
        const h = createHarness();
        await h.bootPage();

        // 5a. Projeto / Hábito
        h.context.openModal();
        h.context.selectModalGoalType('habit');
        assert.strictEqual(h.getEl('gTarget').required, false, 'Habit não deve exigir gTarget');
        h.getEl('gTitle').value = 'Ler 12 livros no ano';
        h.getEl('gCycleSelect').value = '2026';
        await h.context.saveGoal({ preventDefault: () => {}, target: h.getEl('goalForm') });

        // 5b. Dinheiro Manual
        h.context.openModal();
        h.context.selectModalGoalType('financial');
        h.getEl('gTitle').value = 'Reserva de Emergência';
        h.getEl('gTarget').value = '20.000,00';
        h.getEl('gCurrent').value = '2.500,00';
        h.getEl('gCycleSelect').value = '2026';
        await h.context.saveGoal({ preventDefault: () => {}, target: h.getEl('goalForm') });

        // 5c. Proventos Mensais
        h.context.openModal();
        h.context.selectModalGoalType('dividends');
        assert.strictEqual(h.goalCompletedGroupEl.style.display, 'none', 'Dividendo não deve exibir checkbox manual de concluída');
        h.getEl('gTitle').value = 'R$ 500 de Dividendos';
        h.getEl('gTarget').value = '500,00';
        h.getEl('gCycleSelect').value = '2026';
        await h.context.saveGoal({ preventDefault: () => {}, target: h.getEl('goalForm') });

        // 5d. Patrimônio Total
        h.context.openModal();
        h.context.selectModalGoalType('wealth');
        assert.strictEqual(h.goalCompletedGroupEl.style.display, 'none', 'Patrimônio não deve exibir checkbox manual de concluída');
        h.getEl('gTitle').value = 'Patrimônio R$ 100k';
        h.getEl('gTarget').value = '100.000,00';
        h.getEl('gCycleSelect').value = 'continuous';
        await h.context.saveGoal({ preventDefault: () => {}, target: h.getEl('goalForm') });

        assert.strictEqual(h.server.goals.length, 4, 'Todas as 4 categorias devem ser salvas');
        const finGoal = h.server.goals.find(g => g.type === 'financial');
        assert.strictEqual(finGoal.current_amount, 2500, 'Saldo inicial financeiro deve ser depositado via RPC');

        // Edição da meta financeira deve travar troca de tipo na UI e bloquear mutação no saveGoal
        h.context.openModal(finGoal.id);
        const nonFinOpts = h.typeOpts.filter(o => o.dataset.goalType !== 'financial');
        assert(nonFinOpts.every(o => o.classList.contains('is-locked') && o.getAttribute('aria-disabled') === 'true'),
            'Opções não financeiras devem ficar travadas ao editar meta financeira');
        h.context.selectModalGoalType('habit');
        assert.strictEqual(h.getEl('gType').value, 'financial', 'selectModalGoalType não deve permitir troca de tipo em meta financeira existente');
        h.getEl('gType').value = 'habit';
        await h.context.saveGoal({ preventDefault: () => {}, target: h.getEl('goalForm') });
        assert.strictEqual(h.server.goals.find(g => g.id === finGoal.id).type, 'financial', 'saveGoal deve bloquear conversão de meta financeira');
        passed++;
        console.log('✓ 5. Todas as 4 categorias criadas/editadas corretamente com trava de tipo financeiro');
    }

    // 6. Estatísticas (hábitos fora dos totais em R$), atualização temporal e updateCdiGlobalCard
    {
        const h = createHarness();
        const yearNow = new Date().getFullYear();
        const uid = '11111111-1111-4111-8111-111111111111';
        h.server.goals.push(
            { id: '1', user_id: uid, title: 'Reserva', type: 'financial', target_amount: 10000, current_amount: 4000, completed: false, target_year: yearNow },
            { id: '2', user_id: uid, title: 'Hábito Cego R$', type: 'habit', target_amount: 999999, current_amount: 500000, completed: true, target_year: yearNow },
            { id: '3', user_id: uid, title: 'Aposentadoria', type: 'wealth', target_amount: 50000, current_amount: 0, completed: false, target_year: null }
        );
        await h.bootPage();

        // Habit não entra nos totais monetários (10k + 50k = 60k, acumulado = 4k)
        assert(h.getEl('statsTotalAccumulated').textContent.includes('4.000,00'), 'Acumulado deve excluir metas de hábito');
        assert(h.getEl('statsGlobalTarget').textContent.includes('60.000,00'), 'Meta global deve excluir metas de hábito');
        assert.strictEqual(h.getEl('statsCompletedCount').textContent, '1 de 3', 'Concluídas deve contar hábitos concluídos');

        // Troca temporal para Longo Prazo deve sincronizar KPIs/badges e disparar evento
        const prevEvents = h.dispatchedEvents.length;
        h.context.setTemporalMode('continuous');
        assert.strictEqual(h.getEl('badgeFilterAll').textContent, '1', 'Modo contínuo deve contar apenas a meta contínua no ciclo');
        assert(h.dispatchedEvents.slice(prevEvents).some(e => e.type === 'tonu:goals-stats-updated'),
            'setTemporalMode deve disparar tonu:goals-stats-updated');

        // Troca de ano deve atualizar badge e estatísticas do ciclo
        h.context.setTemporalMode('year');
        h.context.changeYear(1);
        assert.strictEqual(h.getEl('badgeFilterAll').textContent, '0', 'Ano futuro sem metas deve zerar badgeFilterAll');

        // Múltiplas metas de patrimônio (10k e 50k) com R$ 1.350 não devem duplicar para R$ 2.700
        h.context.updateGoalsStats([
            { id: 'w1', user_id: uid, title: 'Patrimônio 10k', type: 'wealth', target_amount: 10000, current_amount: 1350, completed: false, target_year: null },
            { id: 'w2', user_id: uid, title: 'Patrimônio 50k', type: 'wealth', target_amount: 50000, current_amount: 1350, completed: false, target_year: null }
        ]);
        assert(h.getEl('statsTotalAccumulated').textContent.includes('1.350,00'), 'Múltiplas metas de patrimônio devem contar o saldo uma única vez (R$ 1.350,00)');
        assert(h.getEl('statsGlobalTarget').textContent.includes('50.000,00'), 'Objetivo Global de marcos de patrimônio deve considerar o maior marco (R$ 50.000,00)');
        passed++;
        console.log('✓ 6. Estatísticas, deduplicação de patrimônio e sincronização temporal validados');
    }

    // 7. Busca insensível a acentos, categorias e valores formatados
    {
        const h = createHarness();
        const yearNow = new Date().getFullYear();
        const uid = '11111111-1111-4111-8111-111111111111';
        h.server.goals.push(
            { id: '1', user_id: uid, title: 'Viagem Japão', type: 'financial', category: 'travel', target_amount: 15000, current_amount: 2500, target_year: yearNow },
            { id: '2', user_id: uid, title: 'Curso Inglês', type: 'habit', category: 'education', target_amount: 0, current_amount: 0, target_year: yearNow }
        );
        await h.bootPage();

        h.context.handleGoalsSearch({ target: { value: 'japao' } });
        let visible = h.eval('_filterVisibleGoals()');
        assert.strictEqual(visible.length, 1);
        assert.strictEqual(visible[0].id, '1');

        h.context.handleGoalsSearch({ target: { value: '15.000' } });
        visible = h.eval('_filterVisibleGoals()');
        assert.strictEqual(visible.length, 1);
        assert.strictEqual(visible[0].id, '1');

        h.context.handleGoalsSearch({ target: { value: 'educacao' } });
        visible = h.eval('_filterVisibleGoals()');
        assert.strictEqual(visible.length, 1);
        assert.strictEqual(visible[0].id, '2');
        passed++;
        console.log('✓ 7. Pesquisa insensível a acentos, categoria e valor formatado validada');
    }

    // 8. Renderização dos 4 cards sem vazar 'Ciclo continuous' e sem atributos inline proibidos pela CSP
    {
        const h = createHarness();
        await h.bootPage();
        const cardsHtml = [
            h.eval(`_renderGoalCard({ id: 'a', title: 'Projeto', type: 'habit', target_year: null, temporal_mode: 'continuous', completed: false })`),
            h.eval(`_renderGoalCard({ id: 'b', title: 'Reserva de Emergência', type: 'financial', target_amount: 1000, current_amount: 200, target_year: null })`),
            h.eval(`_renderGoalCard({ id: 'c', title: 'Proventos', type: 'dividends', target_amount: 500, target_year: null })`),
            h.eval(`_renderGoalCard({ id: 'd', title: 'Patrimônio', type: 'wealth', target_amount: 100000, target_year: null })`)
        ].join('\n');

        assert(!cardsHtml.includes('Ciclo continuous') && !cardsHtml.includes('em continuous'),
            'Cards não devem exibir "continuous" cru no rótulo');
        assert(cardsHtml.includes('Longo Prazo'), 'Cards contínuos devem exibir Longo Prazo');
        assert(!/\sonclick\s*=/i.test(cardsHtml) && !/\sstyle\s*=/i.test(cardsHtml),
            'Markup dos cards não deve conter onclick ou style inline');
        passed++;
        console.log('✓ 8. Renderização dos 4 cards sem "continuous" cru e 100% compatível com CSP');
    }

    // 9. Correção de fallback de colunas ausentes (PGRST204/42703) no saveGoal e lookup string-safe
    {
        const h = createHarness();
        let insertAttempts = 0;
        h.server.tableInterceptor = async ({ table, op, payload }) => {
            if (table === 'goals' && op === 'insert') {
                insertAttempts++;
                if (insertAttempts === 1 && payload[0].cdi_percent !== undefined) {
                    return { data: null, error: { code: 'PGRST204', message: "Could not find the 'cdi_percent' column of 'goals' in the schema cache" } };
                }
            }
            return undefined;
        };
        await h.bootPage();

        h.context.openModal();
        h.context.selectModalGoalType('financial');
        h.getEl('gTitle').value = 'Meta Fallback Coluna';
        h.getEl('gTarget').value = '4.000,00';
        h.getEl('gCurrent').value = '0,00';
        h.getEl('gCdiPercent').value = '110';
        await h.context.saveGoal({ preventDefault: () => {}, target: h.getEl('goalForm') });

        assert.strictEqual(insertAttempts, 2, 'saveGoal deve remover coluna ausente e repetir insert');
        const created = h.server.goals.find(g => g.title === 'Meta Fallback Coluna');
        assert(created, 'Meta deve ser salva após remover coluna opcional inexistente');

        // Lookup com ID numérico vs string
        h.server.goals.push({ id: 999, user_id: '11111111-1111-4111-8111-111111111111', title: 'ID Numérico', type: 'financial', target_amount: 1000, current_amount: 100, target_year: 2026 });
        await h.context.loadGoals();
        h.context.openAddValue('999');
        assert.strictEqual(String(h.getEl('addValueGoalId').value), '999', 'openAddValue deve localizar meta com ID numérico passado como string');
        assert.strictEqual(h.getEl('addValueGoalTitle').textContent, 'ID Numérico', 'openAddValue deve preencher o título da meta localizada');
        passed++;
        console.log('✓ 9. Fallback de coluna opcional (PGRST204) e lookup string-safe de IDs validados');
    }

    // 10. Verificação estrutural do CSS horizontal retangular em css/goals-redesign.css
    {
        const css = loadFile('css/goals-redesign.css');
        assert(/body\.goals-page\s+#goalsContainer\.goals-grid\s*\{[^}]*grid-template-columns:\s*1fr;/s.test(css),
            'goalsContainer deve usar grid-template-columns: 1fr');
        const cardRuleMatch = css.match(/body\.goals-page\s+\.goal-card\s*\{([^}]*)\}/s);
        assert(cardRuleMatch, '.goal-card deve estar definido em goals-redesign.css');
        assert(/flex-direction:\s*row;/.test(cardRuleMatch[1]) && /border-left:\s*4px solid/.test(cardRuleMatch[1]),
            '.goal-card deve estar configurado em layout horizontal retangular com barra lateral esquerda');
        assert(/body\.goals-page\s+\.type-card-opt\.is-locked\s*\{/s.test(css),
            'Deve existir estilo visual para .type-card-opt.is-locked');
        passed++;
        console.log('✓ 10. Regras CSS de cards horizontais retangulares e opções bloqueadas validadas');
    }

    console.log(`\nResultado Desktop Segunda Etapa: ${passed}/${total} suítes aprovadas.`);
}

runTests().catch((err) => {
    console.error('FALHA NO TESTE DESKTOP SEGUNDA ETAPA:', err);
    process.exit(1);
});
