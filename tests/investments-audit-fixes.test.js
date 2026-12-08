// ==========================================================================
// TONUCONTROLE - TESTES DOS REPAROS DO MÓDULO DE INVESTIMENTOS (A–F)
// Executa o código real de js/investments.js (Desktop) e
// pages/mobile/investments.html (Mobile) via Node vm, validando:
//   A) Cache TTL e fallback offline
//   B) Sincronização de renderização e concorrência
//   C) Bloqueio de cotações futuras
//   D) Ativos vendidos no histórico & ausência de cotação
//   E) Números PT-BR e datas inválidas
//   F) Canonicalização PETR4/PETR4F/.SA/NTNF/BRK-B, venda > custódia,
//      preço médio, patrimônio atual e paridade Desktop vs Mobile
// ==========================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

function extractMobileInvestmentsScript() {
    const html = fs.readFileSync(path.join(ROOT, 'pages/mobile/investments.html'), 'utf8');
    const marker = 'var formatCurrency = window.formatCurrency;';
    const markerIdx = html.indexOf(marker);
    assert.ok(markerIdx !== -1, 'Script principal inline não encontrado em pages/mobile/investments.html');
    const scriptOpenIdx = html.lastIndexOf('<script>', markerIdx);
    const scriptCloseIdx = html.indexOf('</script>', markerIdx);
    assert.ok(scriptOpenIdx !== -1 && scriptCloseIdx !== -1, 'Tags <script> inválidas em pages/mobile/investments.html');
    return html.slice(scriptOpenIdx + '<script>'.length, scriptCloseIdx);
}

function createStorageMock(initialEntries = {}) {
    const store = new Map(Object.entries(initialEntries));
    return {
        getItem(k) {
            return store.has(k) ? store.get(k) : null;
        },
        setItem(k, v) {
            store.set(String(k), String(v));
        },
        removeItem(k) {
            store.delete(k);
        },
        clear() {
            store.clear();
        },
        _raw: store
    };
}

function createElementMock(id = '') {
    const classes = new Set();
    return {
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        style: {},
        dataset: {},
        options: [],
        disabled: false,
        tagName: 'DIV',
        parentNode: null,
        classList: {
            add: (...c) => c.forEach(x => classes.add(x)),
            remove: (...c) => c.forEach(x => classes.delete(x)),
            toggle: (x, force) => {
                if (force === undefined) {
                    if (classes.has(x)) classes.delete(x);
                    else classes.add(x);
                } else if (force) {
                    classes.add(x);
                } else {
                    classes.delete(x);
                }
            },
            contains: (x) => classes.has(x)
        },
        setAttribute: () => {},
        getAttribute: () => null,
        addEventListener: () => {},
        removeEventListener: () => {},
        querySelector: () => null,
        querySelectorAll: () => [],
        appendChild: () => {},
        closest: () => null,
        getContext: () => ({
            save() {},
            restore() {},
            beginPath() {},
            moveTo() {},
            lineTo() {},
            stroke() {},
            fillRect() {},
            createLinearGradient() { return { addColorStop() {} }; }
        })
    };
}

function createSupabaseMock(handlers = {}) {
    return {
        auth: {
            getSession: async () => ({ data: { session: { user: { id: 'user-1', email: 'test@tonu.app' } } } }),
            getUser: async () => ({ data: { user: { id: 'user-1', email: 'test@tonu.app' } } })
        },
        from(table) {
            const filters = { table, inFilters: {}, eqFilters: {} };
            const builder = {
                select() { return builder; },
                eq(col, val) { filters.eqFilters[col] = val; return builder; },
                in(col, vals) { filters.inFilters[col] = vals; return builder; },
                gte() { return builder; },
                lte() { return builder; },
                order() { return builder; },
                maybeSingle() { return Promise.resolve({ data: null, error: null }); },
                single() { return Promise.resolve({ data: null, error: null }); },
                update() { return builder; },
                insert() { return builder; },
                upsert() { return Promise.resolve({ data: null, error: null }); },
                delete() { return builder; },
                then(resolve, reject) {
                    const fn = handlers[table];
                    const res = fn ? fn(filters) : Promise.resolve({ data: [], error: null });
                    return Promise.resolve(res).then(resolve, reject);
                }
            };
            return builder;
        }
    };
}

function createDesktopEnv(options = {}) {
    const localStorage = createStorageMock(options.initialStorage || {});
    const sessionStorage = createStorageMock();
    const elements = new Map();
    const chartRenders = [];
    const fetchCalls = [];
    const navigatorMock = {
        userAgent: 'NodeTest',
        onLine: options.onLine !== undefined ? options.onLine : true,
        vibrate: () => {}
    };

    const getEl = (id) => {
        if (!elements.has(id)) {
            const el = createElementMock(id);
            elements.set(id, el);
        }
        return elements.get(id);
    };

    class ChartMock {
        constructor(ctxArg, config) {
            this.ctx = ctxArg;
            this.config = config;
            this.data = config?.data || {};
            this.options = config?.options || {};
            this.scales = {};
            this.chartArea = { left: 0, right: 300, top: 0, bottom: 200 };
            chartRenders.push({
                type: config?.type,
                labels: config?.data?.labels ? [...config.data.labels] : [],
                datasets: (config?.data?.datasets || []).map(ds => ({
                    label: ds.label,
                    data: Array.isArray(ds.data) ? [...ds.data] : []
                }))
            });
        }
        destroy() {}
        update() {}
        resize() {}
        getDatasetMeta() { return { data: [] }; }
    }

    const fetchMock = async (url, init) => {
        fetchCalls.push(String(url));
        if (options.onFetch) {
            return options.onFetch(String(url), init);
        }
        return { ok: false, status: 404, json: async () => ({}) };
    };

    const supabaseClient = createSupabaseMock(options.supabaseHandlers || {});

    const ctx = vm.createContext({
        window: null,
        self: null,
        globalThis: null,
        location: { hostname: 'localhost', pathname: '/pages/investments.html', origin: 'http://localhost', search: '', hash: '' },
        matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => {},
        document: {
            readyState: 'loading',
            addEventListener: () => {},
            removeEventListener: () => {},
            getElementById: (id) => getEl(id),
            querySelector: (sel) => {
                if (sel === '.quote-status') return getEl('quoteStatus');
                return createElementMock(sel);
            },
            querySelectorAll: () => [],
            createElement: (tag) => createElementMock(tag),
            body: createElementMock('body'),
            head: createElementMock('head'),
            documentElement: createElementMock('html')
        },
        navigator: navigatorMock,
        localStorage,
        sessionStorage,
        console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        fetch: fetchMock,
        supabaseClient,
        Chart: ChartMock,
        CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
        requestAnimationFrame: (fn) => setTimeout(fn, 0),
        cancelAnimationFrame: clearTimeout,
        showToast: () => {},
        TonuConfirm: async () => true,
        Intl, Math, Date, JSON, Promise, Set, Map, Array, Object, Number, String, Boolean, Error, URLSearchParams
    });

    ctx.window = ctx;
    ctx.self = ctx;
    ctx.globalThis = ctx;
    ctx.window.supabaseClient = supabaseClient;
    ctx.window.getBaseUrl = () => 'http://localhost';

    const coreCode = fs.readFileSync(path.join(ROOT, 'js/core.js'), 'utf8');
    const investCode = fs.readFileSync(path.join(ROOT, 'js/investments.js'), 'utf8');
    vm.runInContext(coreCode, ctx, { filename: 'js/core.js' });
    vm.runInContext(investCode, ctx, { filename: 'js/investments.js' });

    vm.runInContext(`
        window.animateValue = function(el, val, fmt) {
            if (el) el.textContent = typeof fmt === 'function' ? fmt(val) : String(val);
        };
        globalThis.__desktopTest = {
            setUser(u) { currentUser = u; },
            setTransactions(txs) { allTransactions = txs || []; },
            getTransactions() { return allTransactions; },
            setCorporateEvents(evs) { allCorporateEvents = evs || []; },
            setDividends(divs) { allDividends = divs || []; },
            setSelectedPeriod(p) { selectedPeriod = p; },
            setSelectedEvolutionClass(c) { selectedEvolutionClass = c; },
            getPositions() { return positions; },
            getQuotes() { return quotes; },
            getHistoricalMap() { return historicalMonthlyQuotes; },
            setHistoricalLoadedAt(ts) { historicalMonthlyQuotesLoadedAt = ts; }
        };
    `, ctx);

    return {
        ctx,
        test: ctx.__desktopTest,
        localStorage,
        navigatorMock,
        chartRenders,
        fetchCalls,
        getEl
    };
}

function createMobileEnv(options = {}) {
    const localStorage = createStorageMock(options.initialStorage || {});
    const sessionStorage = createStorageMock();
    const elements = new Map();
    const chartRenders = [];
    const fetchCalls = [];
    const navigatorMock = {
        userAgent: 'NodeTest',
        onLine: options.onLine !== undefined ? options.onLine : true,
        vibrate: () => {}
    };

    const getEl = (id) => {
        if (!elements.has(id)) {
            const el = createElementMock(id);
            elements.set(id, el);
        }
        return elements.get(id);
    };

    class ChartMock {
        constructor(ctxArg, config) {
            this.ctx = ctxArg;
            this.config = config;
            this.data = config?.data || {};
            this.options = config?.options || {};
            this.scales = {};
            this.chartArea = { left: 0, right: 300, top: 0, bottom: 200 };
            chartRenders.push({
                type: config?.type,
                labels: config?.data?.labels ? [...config.data.labels] : [],
                datasets: (config?.data?.datasets || []).map(ds => ({
                    label: ds.label,
                    data: Array.isArray(ds.data) ? [...ds.data] : []
                }))
            });
        }
        destroy() {}
        update() {}
        resize() {}
        getDatasetMeta() { return { data: [] }; }
    }

    const fetchMock = async (url, init) => {
        fetchCalls.push(String(url));
        if (options.onFetch) {
            return options.onFetch(String(url), init);
        }
        return { ok: false, status: 404, json: async () => ({}) };
    };

    const supabaseClient = createSupabaseMock(options.supabaseHandlers || {});

    const ctx = vm.createContext({
        window: null,
        self: null,
        globalThis: null,
        location: { hostname: 'localhost', pathname: '/pages/mobile/investments.html', origin: 'http://localhost', search: '', hash: '' },
        matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => {},
        document: {
            readyState: 'loading',
            addEventListener: () => {},
            removeEventListener: () => {},
            getElementById: (id) => getEl(id),
            querySelector: (sel) => createElementMock(sel),
            querySelectorAll: () => [],
            createElement: (tag) => createElementMock(tag),
            body: createElementMock('body'),
            head: createElementMock('head'),
            documentElement: createElementMock('html')
        },
        navigator: navigatorMock,
        localStorage,
        sessionStorage,
        console: { log: () => {}, warn: () => {}, error: () => {}, info: () => {} },
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        fetch: fetchMock,
        supabaseClient,
        Chart: ChartMock,
        CustomEvent: class { constructor(type, opts) { this.type = type; this.detail = opts?.detail; } },
        requestAnimationFrame: (fn) => setTimeout(fn, 0),
        cancelAnimationFrame: clearTimeout,
        showToast: () => {},
        TonuConfirm: async () => true,
        Intl, Math, Date, JSON, Promise, Set, Map, Array, Object, Number, String, Boolean, Error, URLSearchParams
    });

    ctx.window = ctx;
    ctx.self = ctx;
    ctx.globalThis = ctx;
    ctx.window.supabaseClient = supabaseClient;
    ctx.window.getBaseUrl = () => 'http://localhost';

    const coreCode = fs.readFileSync(path.join(ROOT, 'js/core.js'), 'utf8');
    const mobileScript = extractMobileInvestmentsScript();
    vm.runInContext(coreCode, ctx, { filename: 'js/core.js' });
    vm.runInContext(mobileScript, ctx, { filename: 'pages/mobile/investments.html#script' });

    vm.runInContext(`
        globalThis.__mobileTest = {
            setUser(u) { currentUser = u; },
            setInvestments(txs) { allRawInvestments = txs || []; },
            getInvestments() { return allRawInvestments; },
            setCorporateEvents(evs) { allRawCorporateEvents = evs || []; },
            setDividends(divs) { allRawDividends = divs || []; },
            setChartMode(m) { currentMobileInvestChartMode = m; },
            getPositions() { return activePositions; },
            getQuotes() { return quotes; },
            getHistoricalMap() { return historicalMonthlyQuotes; },
            setHistoricalLoadedAt(ts) { historicalMonthlyQuotesLoadedAt = ts; }
        };
    `, ctx);

    return {
        ctx,
        test: ctx.__mobileTest,
        localStorage,
        navigatorMock,
        chartRenders,
        fetchCalls,
        getEl
    };
}

function monthsAgoIso(monthsAgo, day = 10) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth() - monthsAgo, day, 12, 0, 0);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

function monthKeyAgo(monthsAgo) {
    const now = new Date();
    const d = new Date(now.getFullYear(), now.getMonth() - monthsAgo, 1, 12, 0, 0);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

async function runInvestmentsAuditFixTests() {
    const results = [];

    async function test(name, fn) {
        try {
            await fn();
            results.push({ name, passed: true });
        } catch (err) {
            results.push({ name, passed: false, error: err && err.message ? err.message : String(err) });
        }
    }

    // 1. Cache expirado dispara atualização real (Desktop e Mobile)
    await test('A1. Cache expirado (>10min) não bloqueia busca de cotações e atualiza preço no Desktop e Mobile', async () => {
        const expiredTs = Date.now() - (11 * 60 * 1000);
        const expiredCache = JSON.stringify({
            timestamp: expiredTs,
            quotes: {
                PETR4: { price: 28.00, changePct: 0, previousClose: 28.00, cachedAt: expiredTs, source: 'Cache' }
            }
        });

        const desktop = createDesktopEnv({
            initialStorage: { tonu_quotes_cache: expiredCache },
            onFetch: async (url) => {
                if (url.includes('brapi.dev/api/quote/PETR4')) {
                    return {
                        ok: true,
                        json: async () => ({
                            results: [{ symbol: 'PETR4', regularMarketPrice: 38.50, regularMarketChangePercent: 1.5, regularMarketPreviousClose: 37.90 }]
                        })
                    };
                }
                return { ok: false, json: async () => ({}) };
            }
        });

        desktop.test.setTransactions([
            { ticker: 'PETR4', type: 'Compra', quantity: 100, unit_price: 25, total_value: 2500, date: monthsAgoIso(2) }
        ]);
        desktop.ctx.buildPositions();
        await desktop.ctx.fetchQuotes(undefined, { skipRender: true });
        const dPos = desktop.ctx.decoratePositions();

        assert.strictEqual(desktop.fetchCalls.some(u => u.includes('brapi.dev/api/quote/PETR4')), true, 'Desktop deve buscar BRAPI quando cache está expirado');
        assert.strictEqual(dPos[0].currentPrice, 38.50);
        assert.strictEqual(dPos[0].currentValue, 3850);
        assert.strictEqual(dPos[0].quote.stale, false);

        const mobile = createMobileEnv({
            initialStorage: { tonu_quotes_cache: expiredCache },
            onFetch: async (url) => {
                if (url.includes('brapi.dev/api/quote/PETR4')) {
                    return {
                        ok: true,
                        json: async () => ({
                            results: [{ symbol: 'PETR4', regularMarketPrice: 38.50, regularMarketChangePercent: 1.5, regularMarketPreviousClose: 37.90 }]
                        })
                    };
                }
                return { ok: false, json: async () => ({}) };
            }
        });

        mobile.test.setInvestments([
            { ticker: 'PETR4', type: 'Compra', quantity: 100, unit_price: 25, total_value: 2500, date: monthsAgoIso(2) }
        ]);
        mobile.ctx.computeRealPositions();
        await mobile.ctx.fetchQuotes(undefined, { skipRender: true });
        const mPos = mobile.ctx.decoratePositions();

        assert.strictEqual(mobile.fetchCalls.some(u => u.includes('brapi.dev/api/quote/PETR4')), true, 'Mobile deve buscar BRAPI quando cache está expirado');
        assert.strictEqual(mPos[0].currentPrice, 38.50);
        assert.strictEqual(mPos[0].currentValue, 3850);
        assert.strictEqual(mPos[0].quote.stale, false);
    });

    // 2. Fallback offline preserva última cotação armazenada sem quebrar
    await test('A2. Offline e falha de rede usam fallback do cache sem quebrar e sinalizam stale', async () => {
        const oldTs = Date.now() - (60 * 60 * 1000);
        const storedCache = JSON.stringify({
            timestamp: oldTs,
            quotes: {
                ITUB4: { price: 34.10, changePct: 0.4, previousClose: 33.96, cachedAt: oldTs, source: 'BRAPI' }
            }
        });

        const desktop = createDesktopEnv({
            onLine: false,
            initialStorage: { tonu_quotes_cache: storedCache }
        });
        desktop.test.setTransactions([
            { ticker: 'ITUB4', type: 'Compra', quantity: 100, unit_price: 28, total_value: 2800, date: monthsAgoIso(2) }
        ]);
        desktop.ctx.buildPositions();
        await desktop.ctx.fetchQuotes(undefined, { skipRender: true });
        const dPos = desktop.ctx.decoratePositions();

        assert.strictEqual(desktop.fetchCalls.length, 0, 'Offline não deve disparar fetch');
        assert.strictEqual(dPos[0].currentPrice, 34.10);
        assert.strictEqual(dPos[0].currentValue, 3410);
        assert.strictEqual(dPos[0].quote.stale, true);

        const mobile = createMobileEnv({
            onLine: true,
            initialStorage: { tonu_quotes_cache: storedCache },
            onFetch: async () => { throw new Error('Network down'); }
        });
        mobile.test.setInvestments([
            { ticker: 'ITUB4', type: 'Compra', quantity: 100, unit_price: 28, total_value: 2800, date: monthsAgoIso(2) }
        ]);
        mobile.ctx.computeRealPositions();
        await mobile.ctx.fetchQuotes(undefined, { skipRender: true });
        const mPos = mobile.ctx.decoratePositions();

        assert.strictEqual(mPos[0].currentPrice, 34.10);
        assert.strictEqual(mPos[0].currentValue, 3410);
        assert.strictEqual(mPos[0].quote.stale, true);
    });

    // 3. Sincronização: gráfico só renderiza após cotações e histórico resolverem
    await test('B. refreshDashboard (Desktop) e loadAllInvestmentData (Mobile) esperam cotações antes de renderizar o gráfico', async () => {
        let desktopQuotesResolved = false;
        let desktopHistResolved = false;
        let desktopRendersBeforeFinish = null;

        const txSample = [
            { id: '1', ticker: 'PETR4', type: 'Compra', asset_class: 'Ações', quantity: 100, unit_price: 20, total_value: 2000, date: monthsAgoIso(2) }
        ];

        const desktop = createDesktopEnv({
            supabaseHandlers: {
                investments: () => ({ data: txSample, error: null }),
                corporate_events: () => ({ data: [], error: null })
            },
            onFetch: async (url) => {
                if (url.includes('brapi.dev/api/quote/')) {
                    await new Promise(r => setTimeout(r, 20));
                    desktopRendersBeforeFinish = desktop.chartRenders.length;
                    desktopQuotesResolved = true;
                    return {
                        ok: true,
                        json: async () => ({ results: [{ symbol: 'PETR4', regularMarketPrice: 40.00, regularMarketChangePercent: 1, regularMarketPreviousClose: 39.6 }] })
                    };
                }
                if (url.includes('/api/historical-quotes')) {
                    await new Promise(r => setTimeout(r, 25));
                    desktopHistResolved = true;
                    return {
                        ok: true,
                        json: async () => ({ quotes: { PETR4: { [monthKeyAgo(2)]: 22, [monthKeyAgo(1)]: 30 } } })
                    };
                }
                return { ok: false, json: async () => ({}) };
            }
        });
        desktop.test.setUser({ id: 'user-1', email: 'test@tonu.app' });
        await desktop.ctx.refreshDashboard();

        assert.strictEqual(desktopQuotesResolved && desktopHistResolved, true);
        assert.strictEqual(desktopRendersBeforeFinish, 0, 'Desktop não deve renderizar gráfico parcial antes das cotações');
        assert.ok(desktop.chartRenders.length >= 1, 'Desktop deve renderizar gráfico após cotações');
        const desktopLastBarChart = desktop.chartRenders.find(c => c.type === 'bar');
        assert.ok(desktopLastBarChart, 'Desktop deve renderizar patrimonyChart tipo bar');
        const desktopApplied = desktopLastBarChart.datasets[0].data.slice(-1)[0];
        const desktopGain = desktopLastBarChart.datasets[1].data.slice(-1)[0];
        assert.strictEqual(desktopApplied, 2000);
        assert.strictEqual(desktopGain, 2000, 'Desktop deve renderizar Ganho real (+2000) já na única renderização sincronizada');

        // Mobile
        let mobileQuotesResolved = false;
        let mobileHistResolved = false;
        let mobileRendersBeforeFinish = null;

        const mobile = createMobileEnv({
            supabaseHandlers: {
                investments: () => ({ data: txSample, error: null }),
                dividends: () => ({ data: [], error: null }),
                corporate_events: () => ({ data: [], error: null })
            },
            onFetch: async (url) => {
                if (url.includes('brapi.dev/api/quote/')) {
                    await new Promise(r => setTimeout(r, 20));
                    mobileRendersBeforeFinish = mobile.chartRenders.length;
                    mobileQuotesResolved = true;
                    return {
                        ok: true,
                        json: async () => ({ results: [{ symbol: 'PETR4', regularMarketPrice: 40.00, regularMarketChangePercent: 1, regularMarketPreviousClose: 39.6 }] })
                    };
                }
                if (url.includes('/api/historical-quotes')) {
                    await new Promise(r => setTimeout(r, 25));
                    mobileHistResolved = true;
                    return {
                        ok: true,
                        json: async () => ({ quotes: { PETR4: { [monthKeyAgo(2)]: 22, [monthKeyAgo(1)]: 30 } } })
                    };
                }
                return { ok: false, json: async () => ({}) };
            }
        });
        mobile.test.setUser({ id: 'user-1', email: 'test@tonu.app' });
        mobile.test.setChartMode('evolution');
        await mobile.ctx.loadAllInvestmentData();

        assert.strictEqual(mobileQuotesResolved && mobileHistResolved, true);
        assert.strictEqual(mobileRendersBeforeFinish, 0, 'Mobile não deve renderizar gráfico parcial antes das cotações');
        assert.strictEqual(mobile.chartRenders.length, 1, 'Mobile deve renderizar o gráfico apenas 1 vez após carregamento completo');
        const mobileApplied = mobile.chartRenders[0].datasets[0].data.slice(-1)[0];
        const mobileGain = mobile.chartRenders[0].datasets[1].data.slice(-1)[0];
        assert.strictEqual(mobileApplied, 2000);
        assert.strictEqual(mobileGain, 2000, 'Mobile deve renderizar Ganho real (+2000) sincronizado');
    });

    // 4. Proibição de cotações futuras
    await test('C. findClosestHistoricalPrice nunca retorna cotação futura (ex: agosto para fevereiro)', () => {
        const desktop = createDesktopEnv();
        const mobile = createMobileEnv();

        const futureOnlyMap = { '2026-08': 50.00, '2026-09': 55.00 };
        assert.strictEqual(desktop.ctx.findClosestHistoricalPrice(futureOnlyMap, '2026-02'), null);
        assert.strictEqual(mobile.ctx.findClosestHistoricalPrice(futureOnlyMap, '2026-02'), null);

        const mixedMap = { '2026-01': 30.00, '2026-08': 50.00 };
        assert.strictEqual(desktop.ctx.findClosestHistoricalPrice(mixedMap, '2026-02'), 30.00);
        assert.strictEqual(mobile.ctx.findClosestHistoricalPrice(mixedMap, '2026-02'), 30.00);
        assert.strictEqual(desktop.ctx.findClosestHistoricalPrice(mixedMap, '2025-12'), null);
        assert.strictEqual(mobile.ctx.findClosestHistoricalPrice(mixedMap, '2025-12'), null);
    });

    // 5. Ativos vendidos no histórico & ausência de cotação sem vazar preço atual
    await test('D. Ativo totalmente vendido preserva histórico passado e ausência de cotação não fabrica ganho com preço atual', () => {
        const mBuy = monthsAgoIso(5, 10);
        const mSell = monthsAgoIso(2, 10);
        const keyHeldMissing = monthKeyAgo(5);
        const keyHeldQuoted = monthKeyAgo(4);
        const keyAfterSell = monthKeyAgo(1);

        const txs = [
            { ticker: 'VALE3', type: 'Compra', asset_class: 'Ações', quantity: 100, unit_price: 50, total_value: 5000, date: mBuy },
            { ticker: 'VALE3', type: 'Venda', asset_class: 'Ações', quantity: 100, unit_price: 65, total_value: 6500, date: mSell }
        ];

        const setups = [
            (() => {
                const d = createDesktopEnv();
                d.test.setSelectedPeriod('12m');
                d.test.setTransactions(txs);
                d.test.getQuotes().set('VALE3', { price: 99.00, simulated: false, source: 'BRAPI', cachedAt: Date.now() });
                d.test.getHistoricalMap().set('VALE3', { [keyHeldQuoted]: 55.00 });
                d.ctx.buildPositions();
                return { kind: 'Desktop', positions: d.test.getPositions(), chart: d.ctx.buildChartData() };
            })(),
            (() => {
                const m = createMobileEnv();
                m.test.setInvestments(txs);
                m.test.getQuotes().set('VALE3', { price: 99.00, simulated: false, source: 'BRAPI', cachedAt: Date.now() });
                m.test.getHistoricalMap().set('VALE3', { [keyHeldQuoted]: 55.00 });
                m.ctx.computeRealPositions();
                return { kind: 'Mobile', positions: m.test.getPositions(), chart: m.ctx.buildMobileEvolutionChartData() };
            })()
        ];

        for (const s of setups) {
            assert.strictEqual(s.positions.length, 0, `${s.kind}: ativo zerado não deve aparecer em posições ativas`);
            assert.strictEqual(s.chart.hasMissingHistoricalQuotes, true, `${s.kind}: deve sinalizar ausência de cotação histórica no mês sem histórico`);

            const idxHeldMissing = s.chart.monthMeta.findIndex(mm => mm.monthKey === keyHeldMissing);
            const idxHeldQuoted = s.chart.monthMeta.findIndex(mm => mm.monthKey === keyHeldQuoted);
            const idxAfterSell = s.chart.monthMeta.findIndex(mm => mm.monthKey === keyAfterSell);

            assert.ok(idxHeldMissing !== -1 && idxHeldQuoted !== -1 && idxAfterSell !== -1);
            assert.strictEqual(s.chart.invested[idxHeldMissing], 5000, `${s.kind}: histórico no mês da compra sem cotação preserva custo`);
            assert.strictEqual(s.chart.total[idxHeldMissing], 5000, `${s.kind}: mês sem cotação histórica não fabrica ganho com preço atual`);
            assert.strictEqual(s.chart.gain[idxHeldMissing], 0);
            assert.strictEqual(s.chart.monthMeta[idxHeldMissing].valuationStatus, 'missing_quote');

            assert.strictEqual(s.chart.invested[idxHeldQuoted], 5000, `${s.kind}: histórico no mês com cotação deve aparecer`);
            assert.strictEqual(s.chart.total[idxHeldQuoted], 5500, `${s.kind}: histórico no mês com cotação deve usar 55.00`);
            assert.strictEqual(s.chart.gain[idxHeldQuoted], 500);
            assert.strictEqual(s.chart.monthMeta[idxHeldQuoted].valuationStatus, 'complete');

            assert.strictEqual(s.chart.invested[idxAfterSell], 0, `${s.kind}: após venda total investido é 0`);
            assert.strictEqual(s.chart.total[idxAfterSell], 0, `${s.kind}: após venda total patrimônio é 0`);
        }

        // Sub-teste explícito: compra em mês sem histórico anterior + cotação futura apenas -> NÃO usa live price (99.00)
        const mBuyEarly = monthsAgoIso(6, 10);
        const keyEarly = monthKeyAgo(6);
        const keyFuture = monthKeyAgo(2);
        const txsEarly = [
            { ticker: 'VALE3', type: 'Compra', asset_class: 'Ações', quantity: 100, unit_price: 50, total_value: 5000, date: mBuyEarly }
        ];

        const d2 = createDesktopEnv();
        d2.test.setSelectedPeriod('12m');
        d2.test.setTransactions(txsEarly);
        d2.test.getQuotes().set('VALE3', { price: 99.00, simulated: false, source: 'BRAPI', cachedAt: Date.now() });
        d2.test.getHistoricalMap().set('VALE3', { [keyFuture]: 80.00 });
        d2.ctx.buildPositions();
        const dc2 = d2.ctx.buildChartData();
        const dIdxEarly = dc2.monthMeta.findIndex(mm => mm.monthKey === keyEarly);
        assert.strictEqual(dc2.invested[dIdxEarly], 5000);
        assert.strictEqual(dc2.total[dIdxEarly], 5000, 'Desktop não deve usar cotação atual (99) nem futura (80) em mês passado sem histórico');
        assert.strictEqual(dc2.gain[dIdxEarly], 0);
        assert.strictEqual(dc2.monthMeta[dIdxEarly].valuationStatus, 'missing_quote');

        const m2 = createMobileEnv();
        m2.test.setInvestments(txsEarly);
        m2.test.getQuotes().set('VALE3', { price: 99.00, simulated: false, source: 'BRAPI', cachedAt: Date.now() });
        m2.test.getHistoricalMap().set('VALE3', { [keyFuture]: 80.00 });
        m2.ctx.computeRealPositions();
        const mc2 = m2.ctx.buildMobileEvolutionChartData();
        const mIdxEarly = mc2.monthMeta.findIndex(mm => mm.monthKey === keyEarly);
        assert.strictEqual(mc2.invested[mIdxEarly], 5000);
        assert.strictEqual(mc2.total[mIdxEarly], 5000, 'Mobile não deve usar cotação atual (99) nem futura (80) em mês passado sem histórico');
        assert.strictEqual(mc2.gain[mIdxEarly], 0);
        assert.strictEqual(mc2.monthMeta[mIdxEarly].valuationStatus, 'missing_quote');
    });

    // 6. Números no formato brasileiro (PT-BR)
    await test('E1. parseBrazilianNumber interpreta "1.000,00", "25,90" e "10.500" corretamente no Desktop e Mobile', () => {
        const d = createDesktopEnv();
        const m = createMobileEnv();

        for (const env of [d, m]) {
            assert.strictEqual(env.ctx.parseBrazilianNumber('1.000,00'), 1000);
            assert.strictEqual(env.ctx.parseBrazilianNumber('25,90'), 25.9);
            assert.strictEqual(env.ctx.parseBrazilianNumber('10.500'), 10500);
            assert.strictEqual(env.ctx.parseBrazilianNumber('R$ 2.590,50'), 2590.5);
        }

        const ptBrTx = [
            { ticker: 'BBAS3', type: 'Compra', asset_class: 'Ações', quantity: '100', unit_price: '25,90', total_value: '2.590,00', date: monthsAgoIso(1) }
        ];
        d.test.setTransactions(ptBrTx);
        d.ctx.buildPositions();
        const dp = d.test.getPositions()[0];
        assert.strictEqual(dp.quantity, 100);
        assert.strictEqual(dp.costBasis, 2590);
        assert.strictEqual(dp.averageCost, 25.9);

        m.test.setInvestments(ptBrTx);
        m.ctx.computeRealPositions();
        const mp = m.test.getPositions()[0];
        assert.strictEqual(mp.quantity, 100);
        assert.strictEqual(mp.costBasis, 2590);
        assert.strictEqual(mp.averageCost, 25.9);

        m.getEl('opQty').value = '100';
        m.getEl('opPrice').value = '25,90';
        m.ctx.calcOpTotal();
        assert.strictEqual(m.getEl('opTotal').value, '2590.00');
    });

    // 7. Datas inválidas
    await test('E2. Datas inválidas (ex: "data-invalida", "2026-02-31") são rejeitadas em vez de irem para o mês atual', () => {
        const d = createDesktopEnv();
        const m = createMobileEnv();

        for (const env of [d, m]) {
            assert.strictEqual(env.ctx.parseTxDate('data-invalida'), null);
            assert.strictEqual(env.ctx.parseTxDate('2026-02-31'), null);
            assert.strictEqual(env.ctx.parseTxDate(''), null);
            assert.strictEqual(env.ctx.parseTxDate(null), null);
            const brParsed = env.ctx.parseTxDate('15/03/2026');
            assert.ok(brParsed instanceof Date && brParsed.getFullYear() === 2026 && brParsed.getMonth() === 2 && brParsed.getDate() === 15);
        }

        const badTxs = [
            { ticker: 'WEGE3', type: 'Compra', quantity: 50, unit_price: 40, total_value: 2000, date: '2026-02-31' },
            { ticker: 'WEGE3', type: 'Compra', quantity: 50, unit_price: 40, total_value: 2000, date: 'data-invalida' }
        ];
        d.test.setTransactions(badTxs);
        d.ctx.buildPositions();
        assert.strictEqual(d.test.getPositions().length, 0);
        assert.deepStrictEqual(Array.from(d.ctx.buildChartData().invested), [0]);

        m.test.setInvestments(badTxs);
        m.ctx.computeRealPositions();
        assert.strictEqual(m.test.getPositions().length, 0);
        assert.deepStrictEqual(Array.from(m.ctx.buildMobileEvolutionChartData().invested), []);
    });

    // 8. Padronização PETR4 / PETR4F / .SA / NTNF / BRK-B
    await test('F1. PETR4 + PETR4F + PETR4.SA consolidam com PM exato sem afetar NTNF ou BRK-B', () => {
        const d = createDesktopEnv();
        const m = createMobileEnv();

        const fracTxs = [
            { ticker: 'PETR4', type: 'Compra', asset_class: 'Ações', quantity: 50, unit_price: 30, total_value: 1500, date: monthsAgoIso(3, 5) },
            { ticker: 'PETR4F', type: 'Compra', asset_class: 'Ações', quantity: 10, unit_price: 36, total_value: 360, date: monthsAgoIso(3, 10) },
            { ticker: 'PETR4.SA', type: 'Venda', asset_class: 'Ações', quantity: 15, unit_price: 40, total_value: 600, date: monthsAgoIso(2, 10) }
        ];

        for (const env of [d, m]) {
            assert.strictEqual(env.ctx.canonicalizePortfolioTicker('PETR4F'), 'PETR4');
            assert.strictEqual(env.ctx.canonicalizePortfolioTicker('PETR4.SA'), 'PETR4');
            assert.strictEqual(env.ctx.canonicalizePortfolioTicker('NTNF'), 'NTNF');
            assert.strictEqual(env.ctx.canonicalizePortfolioTicker('ETF'), 'ETF');
            assert.strictEqual(env.ctx.canonicalizePortfolioTicker('BASF'), 'BASF');
            assert.strictEqual(env.ctx.canonicalizePortfolioTicker('BRK-B'), 'BRK-B');
            assert.strictEqual(env.ctx.isValidQuoteQueryTicker('BRK-B'), true);
            assert.strictEqual(env.ctx.isValidQuoteQueryTicker('PETR4.SA'), true);
            assert.strictEqual(env.ctx.isValidQuoteQueryTicker('NTNF2035'), false);
        }

        d.test.setTransactions(fracTxs);
        d.ctx.buildPositions();
        const dPetr = d.test.getPositions().find(p => p.ticker === 'PETR4');
        assert.ok(dPetr && d.test.getPositions().length === 1);
        assert.strictEqual(dPetr.quantity, 45);
        assert.strictEqual(dPetr.averageCost, 31);
        assert.strictEqual(dPetr.costBasis, 1395);

        m.test.setInvestments(fracTxs);
        m.ctx.computeRealPositions();
        const mPetr = m.test.getPositions().find(p => p.ticker === 'PETR4');
        assert.ok(mPetr && m.test.getPositions().length === 1);
        assert.strictEqual(mPetr.quantity, 45);
        assert.strictEqual(mPetr.averageCost, 31);
        assert.strictEqual(mPetr.costBasis, 1395);
    });

    // 9. Venda maior que custódia
    await test('F2. Venda superior à custódia é limitada à quantidade em custódia sem custo ou quantidade negativa', () => {
        const oversellTxs = [
            { ticker: 'ITUB4', type: 'Compra', quantity: 100, unit_price: 30, total_value: 3000, date: monthsAgoIso(2, 5) },
            { ticker: 'ITUB4', type: 'Venda', quantity: 150, unit_price: 35, total_value: 5250, date: monthsAgoIso(1, 5) }
        ];

        const d = createDesktopEnv();
        d.test.setTransactions(oversellTxs);
        d.ctx.buildPositions();
        assert.strictEqual(d.test.getPositions().length, 0);
        const dChart = d.ctx.buildChartData();
        assert.strictEqual(dChart.invested[dChart.invested.length - 1], 0);
        assert.strictEqual(dChart.total[dChart.total.length - 1], 0);

        const m = createMobileEnv();
        m.test.setInvestments(oversellTxs);
        m.ctx.computeRealPositions();
        assert.strictEqual(m.test.getPositions().length, 0);
        const mChart = m.ctx.buildMobileEvolutionChartData();
        assert.strictEqual(mChart.invested[mChart.invested.length - 1], 0);
        assert.strictEqual(mChart.total[mChart.total.length - 1], 0);
    });

    // 10. Preço médio com múltiplas compras, vendas parciais, split e reabertura
    await test('F3. Preço médio ponderado preserva exatidão após compras, vendas parciais, desdobramento e reabertura', () => {
        const txs = [
            { ticker: 'WEGE3', type: 'Compra', quantity: 100, unit_price: 20, total_value: 2000, date: monthsAgoIso(5, 5) },
            { ticker: 'WEGE3', type: 'Compra', quantity: 100, unit_price: 30, total_value: 3000, date: monthsAgoIso(4, 5) }, // PM = 25, Q = 200
            { ticker: 'WEGE3', type: 'Venda', quantity: 50, unit_price: 40, total_value: 2000, date: monthsAgoIso(3, 5) },   // PM = 25, Q = 150, C = 3750
            { ticker: 'WEGE3', type: 'Venda', quantity: 300, unit_price: 15, total_value: 4500, date: monthsAgoIso(1, 10) }, // Zera após split
            { ticker: 'WEGE3', type: 'Compra', quantity: 40, unit_price: 18, total_value: 720, date: monthsAgoIso(0, 2) }     // Reabre PM = 18, Q = 40
        ];
        const events = [
            { ticker: 'WEGE3', event_type: 'Desdobramento', ratio_from: 1, ratio_to: 2, event_date: monthsAgoIso(2, 10) }     // PM = 12.50, Q = 300
        ];

        const d = createDesktopEnv();
        d.test.setTransactions(txs);
        d.test.setCorporateEvents(events);
        d.ctx.buildPositions();
        const dp = d.test.getPositions()[0];
        assert.strictEqual(dp.quantity, 40);
        assert.strictEqual(dp.averageCost, 18);
        assert.strictEqual(dp.costBasis, 720);

        const m = createMobileEnv();
        m.test.setInvestments(txs);
        m.test.setCorporateEvents(events);
        m.ctx.computeRealPositions();
        const mp = m.test.getPositions()[0];
        assert.strictEqual(mp.quantity, 40);
        assert.strictEqual(mp.averageCost, 18);
        assert.strictEqual(mp.costBasis, 720);
    });

    // 11. Cálculo do patrimônio atual e ganho não realizado
    await test('F4. Patrimônio atual e ganho refletem cotação real no decoratePositions e resumo', () => {
        const txs = [
            { ticker: 'MXRF11', type: 'Compra', asset_class: 'FIIs', quantity: 200, unit_price: 10, total_value: 2000, date: monthsAgoIso(2) },
            { ticker: 'HGLG11', type: 'Compra', asset_class: 'FIIs', quantity: 10, unit_price: 150, total_value: 1500, date: monthsAgoIso(2) }
        ];

        const d = createDesktopEnv();
        d.test.setTransactions(txs);
        d.test.getQuotes().set('MXRF11', { price: 10.50, previousClose: 10.40, changePct: 0.96, simulated: false, source: 'BRAPI', cachedAt: Date.now() });
        d.test.getQuotes().set('HGLG11', { price: 162.00, previousClose: 160.00, changePct: 1.25, simulated: false, source: 'BRAPI', cachedAt: Date.now() });
        d.ctx.buildPositions();
        d.ctx.decoratePositions();
        d.ctx.updateSummary();
        // Patrimônio esperado: 200*10.50 + 10*162.00 = 2100 + 1620 = 3720; investido = 3500; ganho = +220
        assert.strictEqual(d.getEl('totalPatrimony').textContent, d.ctx.formatCurrency(3720));

        const m = createMobileEnv();
        m.test.setInvestments(txs);
        m.test.getQuotes().set('MXRF11', { price: 10.50, previousClose: 10.40, changePct: 0.96, simulated: false, source: 'BRAPI', cachedAt: Date.now() });
        m.test.getQuotes().set('HGLG11', { price: 162.00, previousClose: 160.00, changePct: 1.25, simulated: false, source: 'BRAPI', cachedAt: Date.now() });
        m.ctx.computeRealPositions();
        m.ctx.decoratePositions();
        m.ctx.updateSummaryHero();
        assert.strictEqual(m.getEl('cardPatrimonioTotal').textContent, m.ctx.formatCurrency(3720));
        assert.strictEqual(m.getEl('cardTotalInvestido').textContent, m.ctx.formatCurrency(3500));
    });

    // 12. Paridade completa Desktop vs Mobile em cenário realista misto
    await test('F5. Paridade absoluta Desktop vs Mobile (custódia, patrimônio atual e série mensal 12m idênticos)', () => {
        const m5 = monthsAgoIso(5, 8);
        const m4 = monthsAgoIso(4, 12);
        const m3 = monthsAgoIso(3, 15);
        const m2 = monthsAgoIso(2, 18);
        const m1 = monthsAgoIso(1, 20);

        const complexTxs = [
            { ticker: 'PETR4', type: 'Compra', asset_class: 'Ações', quantity: '100', unit_price: '30,00', total_value: '3.000,00', date: m5 },
            { ticker: 'PETR4F', type: 'Compra', asset_class: 'Ações', quantity: '20', unit_price: '33,00', total_value: '660,00', date: m4 },
            { ticker: 'PETR4.SA', type: 'Venda', asset_class: 'Ações', quantity: '20', unit_price: '36,00', total_value: '720,00', date: m2 },
            { ticker: 'VALE3', type: 'Compra', asset_class: 'Ações', quantity: 50, unit_price: 60, total_value: 3000, date: m5 },
            { ticker: 'VALE3', type: 'Venda', asset_class: 'Ações', quantity: 50, unit_price: 64, total_value: 3200, date: m2 },
            { ticker: 'BRK-B', type: 'Compra', asset_class: 'Ações', quantity: 10, unit_price: 200, total_value: 2000, date: m3 },
            { ticker: 'TESOURO SELIC 2029', type: 'Compra', asset_class: 'Tesouro', quantity: 1, unit_price: 5000, total_value: 5000, date: m1 },
            { ticker: 'INVALID1', type: 'Compra', asset_class: 'Ações', quantity: 99, unit_price: 100, total_value: 9900, date: '2026-02-31' }
        ];
        const complexEvents = [
            { ticker: 'BRK-B', event_type: 'Desdobramento', ratio_from: 1, ratio_to: 2, event_date: m1 }
        ];

        const histData = {
            PETR4: { [monthKeyAgo(5)]: 31.0, [monthKeyAgo(4)]: 34.0, [monthKeyAgo(3)]: 35.0, [monthKeyAgo(2)]: 37.0, [monthKeyAgo(1)]: 38.0 },
            VALE3: { [monthKeyAgo(5)]: 62.0, [monthKeyAgo(3)]: 61.0 },
            // BRK-B propositalmente sem histórico no mês -3 (apenas mês -1), testando paridade de ausência de cotação
            'BRK-B': { [monthKeyAgo(1)]: 105.0 }
        };

        const d = createDesktopEnv();
        d.test.setSelectedPeriod('12m');
        d.test.setTransactions(complexTxs);
        d.test.setCorporateEvents(complexEvents);
        d.test.getQuotes().set('PETR4', { price: 39.50, previousClose: 39.00, changePct: 1.28, simulated: false, source: 'BRAPI', cachedAt: Date.now() });
        d.test.getQuotes().set('BRK-B', { price: 110.00, previousClose: 109.00, changePct: 0.92, simulated: false, source: 'BRAPI', cachedAt: Date.now() });
        for (const [tk, hm] of Object.entries(histData)) d.test.getHistoricalMap().set(tk, hm);
        d.ctx.buildPositions();
        d.ctx.decoratePositions();
        const dPos = d.test.getPositions();
        const dChart = d.ctx.buildChartData();

        const m = createMobileEnv();
        m.test.setInvestments(complexTxs);
        m.test.setCorporateEvents(complexEvents);
        m.test.getQuotes().set('PETR4', { price: 39.50, previousClose: 39.00, changePct: 1.28, simulated: false, source: 'BRAPI', cachedAt: Date.now() });
        m.test.getQuotes().set('BRK-B', { price: 110.00, previousClose: 109.00, changePct: 0.92, simulated: false, source: 'BRAPI', cachedAt: Date.now() });
        for (const [tk, hm] of Object.entries(histData)) m.test.getHistoricalMap().set(tk, hm);
        m.ctx.computeRealPositions();
        m.ctx.decoratePositions();
        const mPos = m.test.getPositions();
        const mChart = m.ctx.buildMobileEvolutionChartData();

        // Comparar posições ativas
        assert.strictEqual(dPos.length, mPos.length, 'Desktop e Mobile devem ter o mesmo número de posições ativas');
        assert.strictEqual(dPos.length, 3, 'PETR4, BRK-B, TESOURO SELIC 2029 devem estar ativos (VALE3 zerado, INVALID1 ignorado)');

        for (const dp of dPos) {
            const mp = mPos.find(x => x.ticker === dp.ticker);
            assert.ok(mp, `Mobile deve conter ticker ${dp.ticker}`);
            assert.strictEqual(dp.quantity, mp.quantity, `Quantidade divergente para ${dp.ticker}`);
            assert.ok(Math.abs(dp.costBasis - mp.costBasis) <= 0.01, `costBasis divergente para ${dp.ticker}`);
            assert.ok(Math.abs(dp.averageCost - mp.averageCost) <= 0.01, `averageCost divergente para ${dp.ticker}`);
            assert.ok(Math.abs(dp.currentValue - mp.currentValue) <= 0.01, `currentValue divergente para ${dp.ticker}`);
            assert.ok(Math.abs(dp.gain - mp.gain) <= 0.01, `gain divergente para ${dp.ticker}`);
        }

        // Comparar evolução mensal (12 meses)
        assert.strictEqual(dChart.invested.length, 12);
        assert.strictEqual(mChart.invested.length, 12);
        assert.strictEqual(dChart.hasMissingHistoricalQuotes, mChart.hasMissingHistoricalQuotes);

        for (let i = 0; i < 12; i++) {
            assert.ok(Math.abs(dChart.invested[i] - mChart.invested[i]) <= 0.01, `Aplicado divergente no mês ${i} (${dChart.monthMeta[i].monthKey}): ${dChart.invested[i]} vs ${mChart.invested[i]}`);
            assert.ok(Math.abs(dChart.total[i] - mChart.total[i]) <= 0.01, `Total divergente no mês ${i} (${dChart.monthMeta[i].monthKey}): ${dChart.total[i]} vs ${mChart.total[i]}`);
            assert.ok(Math.abs(dChart.gain[i] - mChart.gain[i]) <= 0.01, `Ganho divergente no mês ${i} (${dChart.monthMeta[i].monthKey}): ${dChart.gain[i]} vs ${mChart.gain[i]}`);
            assert.strictEqual(dChart.monthMeta[i].valuationStatus, mChart.monthMeta[i].valuationStatus, `valuationStatus divergente no mês ${i}`);
        }
    });

    return results;
}

module.exports = {
    runInvestmentsAuditFixTests
};

if (require.main === module) {
    console.log('🧪 Executando testes dos reparos do módulo de investimentos (Desktop & Mobile)...');
    runInvestmentsAuditFixTests()
        .then(results => {
            let passed = 0;
            let failed = 0;
            results.forEach(r => {
                if (r.passed) {
                    passed++;
                    console.log(`   ✅ PASS: ${r.name}`);
                } else {
                    failed++;
                    console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
                }
            });
            console.log(`\n📊 Resultado: ${passed}/${results.length} passaram`);
            process.exit(failed > 0 ? 1 : 0);
        })
        .catch(err => {
            console.error('Erro fatal nos testes:', err);
            process.exit(1);
        });
}
