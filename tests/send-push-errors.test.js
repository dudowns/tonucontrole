// ==========================================================================
// TONUCONTROLE - TESTES DE ERRO NA EDGE FUNCTION send-push
// Valida que TODAS as chamadas supabase.from(...) verificam { error },
// registram via console.error e retornam HTTP 500 com a mensagem de erro.
// ==========================================================================

const assert = require('assert');
const fs = require('fs');
const moduleApi = require('node:module');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const SEND_PUSH_PATH = path.join(ROOT, 'supabase', 'functions', 'send-push', 'index.ts');

function createQueryChain(resolverFn) {
    const state = {
        op: 'select',
        filters: {}
    };
    const chain = {
        select() { return chain; },
        insert(payload) { state.op = 'insert'; state.payload = payload; return chain; },
        update(payload) { state.op = 'update'; state.payload = payload; return chain; },
        delete() { state.op = 'delete'; return chain; },
        eq(col, val) { state.filters[col] = val; return chain; },
        lt(col, val) { state.filters[`lt:${col}`] = val; return chain; },
        gte(col, val) { state.filters[`gte:${col}`] = val; return chain; },
        lte(col, val) { state.filters[`lte:${col}`] = val; return chain; },
        then(onFulfilled, onRejected) {
            return Promise.resolve(resolverFn(state)).then(onFulfilled, onRejected);
        }
    };
    return chain;
}

function loadSendPushHandler({ resolver, webpushImpl } = {}) {
    const rawTs = fs.readFileSync(SEND_PUSH_PATH, 'utf8');
    // Remove imports ESM de Deno/esm.sh mantendo o restante integral do arquivo TS
    const tsWithoutImports = rawTs
        .replace(/^import\s+[^\n]+esm\.sh[^\n]*\n/gm, '')
        .replace(/^export\s+async\s+function\s+handleSendPushRequest/m, 'async function handleSendPushRequest');

    const jsCode = moduleApi.stripTypeScriptTypes(tsWithoutImports);

    const errorLogs = [];
    let servedHandler = null;

    const MockResponse = class {
        constructor(body, init = {}) {
            this._body = typeof body === 'string' ? body : JSON.stringify(body);
            this.status = init.status || 200;
            this.headers = new Map(Object.entries(init.headers || {}));
        }
        async json() {
            return JSON.parse(this._body);
        }
        async text() {
            return this._body;
        }
    };

    const envMap = {
        TONU_SUPABASE_URL: 'https://test-project.supabase.co',
        SUPABASE_ANON_KEY: 'anon-key-test',
        TONU_SERVICE_KEY: 'service-role-key-test',
        CRON_SECRET: 'cron-secret-test',
        VAPID_PUBLIC_KEY: 'vapid-pub-test',
        VAPID_PRIVATE_KEY: 'vapid-priv-test',
        VAPID_EMAIL: 'mailto:test@tonucontrole.app'
    };

    const mockSupabaseClient = {
        from(table) {
            return createQueryChain((state) => resolver(table, state));
        }
    };

    const webpush = webpushImpl || {
        setVapidDetails() {},
        async sendNotification() { return { statusCode: 201 }; }
    };

    const sandbox = {
        Deno: {
            env: { get: (k) => envMap[k] },
            serve: (fn) => { servedHandler = fn; }
        },
        createClient: () => mockSupabaseClient,
        webpush,
        Response: MockResponse,
        URL,
        AbortSignal,
        fetch: async () => ({ ok: true, json: async () => ({ id: 'user-jwt-1' }) }),
        console: {
            log: () => {},
            warn: () => {},
            error: (...args) => errorLogs.push(args)
        },
        Promise, Map, Set, Array, Object, String, Number, Boolean, Date, Error, Math, JSON
    };

    vm.runInNewContext(jsCode, sandbox, { filename: 'send-push/index.ts' });
    return { handler: servedHandler, errorLogs };
}

function makeCronReq(bodyObj = {}) {
    const raw = JSON.stringify(bodyObj);
    const headersMap = new Map([
        ['origin', 'https://localhost:3000'],
        ['x-cron-secret', 'cron-secret-test'],
        ['content-type', 'application/json']
    ]);
    return {
        method: 'POST',
        headers: { get: (k) => headersMap.get(String(k).toLowerCase()) || null },
        text: async () => raw
    };
}

async function runSendPushErrorTests() {
    const results = [];

    async function test(name, fn) {
        try {
            await fn();
            results.push({ name, passed: true });
        } catch (err) {
            results.push({ name, passed: false, error: err && err.message ? err.message : String(err) });
        }
    }

    await test('send-push: falha em .from("transactions") (overdueBills) retorna 500 e registra console.error', async () => {
        const { handler, errorLogs } = loadSendPushHandler({
            resolver: (table) => {
                if (table === 'transactions') {
                    return { data: null, error: { message: 'DB error on overdue transactions' } };
                }
                return { data: [], error: null };
            }
        });

        const res = await handler(makeCronReq({}));
        assert.strictEqual(res.status, 500);
        const json = await res.json();
        assert.strictEqual(json.ok, false);
        assert.ok(json.error.includes('DB error on overdue transactions'));
        assert.ok(errorLogs.length >= 1, 'Deve chamar console.error quando query falha');
    });

    await test('send-push: falha em .from("dividends") e .from("goals") retorna 500 e registra console.error', async () => {
        for (const failTable of ['dividends', 'goals']) {
            const { handler, errorLogs } = loadSendPushHandler({
                resolver: (table) => {
                    if (table === failTable) {
                        return { data: null, error: { message: `Falha simulada em ${failTable}` } };
                    }
                    return { data: [], error: null };
                }
            });
            const res = await handler(makeCronReq({}));
            assert.strictEqual(res.status, 500, `${failTable} com error deve retornar 500`);
            const json = await res.json();
            assert.strictEqual(json.ok, false);
            assert.ok(json.error.includes(`Falha simulada em ${failTable}`));
            assert.ok(errorLogs.length >= 1, `${failTable} deve registrar console.error`);
        }
    });

    await test('send-push: falha em .from("monthly_budgets") dentro do Promise.all retorna 500', async () => {
        const { handler, errorLogs } = loadSendPushHandler({
            resolver: (table) => {
                if (table === 'monthly_budgets') {
                    return { data: null, error: { message: 'Erro em monthly_budgets' } };
                }
                return { data: [], error: null };
            }
        });
        const res = await handler(makeCronReq({}));
        assert.strictEqual(res.status, 500);
        const json = await res.json();
        assert.strictEqual(json.ok, false);
        assert.ok(json.error.includes('Erro em monthly_budgets'));
        assert.ok(errorLogs.length >= 1);
    });

    await test('send-push: falha no SELECT de push_subscriptions dentro de sendPushToUser retorna 500', async () => {
        const { handler, errorLogs } = loadSendPushHandler({
            resolver: (table, state) => {
                if (table === 'transactions' && state.filters['lt:date']) {
                    return {
                        data: [{ id: 'tx-1', user_id: 'u-1', description: 'Luz', amount: 150, date: '2026-01-01' }],
                        error: null
                    };
                }
                if (table === 'push_subscriptions') {
                    return { data: null, error: { message: 'Erro ao ler push_subscriptions' } };
                }
                return { data: [], error: null };
            }
        });
        const res = await handler(makeCronReq({}));
        assert.strictEqual(res.status, 500);
        const json = await res.json();
        assert.strictEqual(json.ok, false);
        assert.ok(json.error.includes('Erro ao ler push_subscriptions'));
        assert.ok(errorLogs.length >= 1);
    });

    await test('send-push: falha no INSERT de notification_log retorna 500 (não é mais engolida)', async () => {
        const { handler, errorLogs } = loadSendPushHandler({
            resolver: (table, state) => {
                if (table === 'transactions' && state.filters['lt:date']) {
                    return {
                        data: [{ id: 'tx-1', user_id: 'u-1', description: 'Internet', amount: 120, date: '2026-01-01' }],
                        error: null
                    };
                }
                if (table === 'push_subscriptions' && state.op === 'select') {
                    return {
                        data: [{ id: 'sub-1', user_id: 'u-1', endpoint: 'https://push.local/1', keys: { p256dh: 'a', auth: 'b' } }],
                        error: null
                    };
                }
                if (table === 'notification_log' && state.op === 'insert') {
                    return { data: null, error: { message: 'Erro ao inserir notification_log' } };
                }
                return { data: [], error: null };
            }
        });
        const res = await handler(makeCronReq({}));
        assert.strictEqual(res.status, 500);
        const json = await res.json();
        assert.strictEqual(json.ok, false);
        assert.ok(json.error.includes('Erro ao inserir notification_log'));
        assert.ok(errorLogs.length >= 1);
    });

    await test('send-push: falha no DELETE de push_subscriptions (410 Gone) retorna 500', async () => {
        const { handler, errorLogs } = loadSendPushHandler({
            resolver: (table, state) => {
                if (table === 'transactions' && state.filters['lt:date']) {
                    return {
                        data: [{ id: 'tx-1', user_id: 'u-1', description: 'Aluguel', amount: 1800, date: '2026-01-01' }],
                        error: null
                    };
                }
                if (table === 'push_subscriptions' && state.op === 'select') {
                    return {
                        data: [{ id: 'sub-expired', user_id: 'u-1', endpoint: 'https://push.local/expired', keys: { p256dh: 'a', auth: 'b' } }],
                        error: null
                    };
                }
                if (table === 'push_subscriptions' && state.op === 'delete') {
                    return { data: null, error: { message: 'Erro ao deletar subscription expirada' } };
                }
                return { data: [], error: null };
            },
            webpushImpl: {
                setVapidDetails() {},
                async sendNotification() {
                    const err = new Error('Gone');
                    err.statusCode = 410;
                    throw err;
                }
            }
        });
        const res = await handler(makeCronReq({}));
        assert.strictEqual(res.status, 500);
        const json = await res.json();
        assert.strictEqual(json.ok, false);
        assert.ok(json.error.includes('Erro ao deletar subscription expirada'));
        assert.ok(errorLogs.length >= 1);
    });

    await test('send-push: falha no INSERT de notification_log em broadcast-update retorna 500', async () => {
        const { handler, errorLogs } = loadSendPushHandler({
            resolver: (table, state) => {
                if (table === 'push_subscriptions' && state.op === 'select') {
                    return {
                        data: [{ id: 'sub-1', user_id: 'u-1', endpoint: 'https://push.local/1', keys: { p256dh: 'a', auth: 'b' } }],
                        error: null
                    };
                }
                if (table === 'notification_log' && state.op === 'insert') {
                    return { data: null, error: { message: 'Falha insert broadcast-update' } };
                }
                return { data: [], error: null };
            }
        });
        const res = await handler(makeCronReq({ mode: 'broadcast-update' }));
        assert.strictEqual(res.status, 500);
        const json = await res.json();
        assert.strictEqual(json.ok, false);
        assert.ok(json.error.includes('Falha insert broadcast-update'));
        assert.ok(errorLogs.length >= 1);
    });

    return results;
}

module.exports = { runSendPushErrorTests };

if (require.main === module) {
    runSendPushErrorTests().then((results) => {
        let failed = 0;
        console.log('\n🧪 Testes de Tratamento de Erros (Edge Function send-push):');
        results.forEach((r) => {
            if (r.passed) console.log(`   ✅ PASS: ${r.name}`);
            else {
                failed++;
                console.error(`   ❌ FAIL: ${r.name} -> ${r.error}`);
            }
        });
        console.log(`\nResumo: ${results.length - failed}/${results.length} passaram.\n`);
        process.exit(failed > 0 ? 1 : 0);
    });
}
