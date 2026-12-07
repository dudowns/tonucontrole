// ==========================================================================
// TONUCONTROLE - AUTH, EDGE FUNCTIONS & SQL RLS SECURITY TESTS (BLOCO 1A)
// ==========================================================================

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const SERVER_MODULE = require('../server');

function makeHs256Jwt(payloadObj, secret) {
    const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' }), 'utf8').toString('base64url');
    const p = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
    return `${h}.${p}.${sig}`;
}

function makeAlgNoneJwt(payloadObj) {
    const h = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' }), 'utf8').toString('base64url');
    const p = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    return `${h}.${p}.`;
}

function postJson(port, routePath, bodyObj, headers = {}) {
    return new Promise((resolve, reject) => {
        const bodyStr = JSON.stringify(bodyObj || {});
        const req = http.request({
            hostname: '127.0.0.1',
            port,
            path: routePath,
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(bodyStr),
                ...headers
            }
        }, (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => resolve({ statusCode: res.statusCode, body: data }));
        });
        req.on('error', reject);
        req.setTimeout(3000, () => {
            req.destroy();
            reject(new Error('Request timeout'));
        });
        req.write(bodyStr);
        req.end();
    });
}

async function runAuthEdgeSecurityTests() {
    const results = [];
    const envKeys = [
        'NODE_ENV', 'APP_ENV', 'TONU_ENV', 'ENVIRONMENT',
        'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY',
        'SUPABASE_JWT_SECRET', 'GEMINI_API_KEY'
    ];
    const backup = {};
    for (const k of envKeys) {
        backup[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
    }

    const testRef = 'tonutestsec01';
    const testUrl = `https://${testRef}.supabase.co`;
    const jwtSecret = 'test-hs256-jwt-secret-must-stay-private-32chars';
    const testAnonKey = makeHs256Jwt({ iss: 'supabase', ref: testRef, role: 'anon', iat: 1786400929, exp: 2101976929 }, jwtSecret);
    const testServiceKey = makeHs256Jwt({ iss: 'supabase', ref: testRef, role: 'service_role', iat: 1786400929, exp: 2101976929 }, jwtSecret);

    process.env.NODE_ENV = 'test';
    delete process.env.APP_ENV;
    delete process.env.TONU_ENV;
    delete process.env.ENVIRONMENT;
    process.env.SUPABASE_URL = testUrl;
    process.env.SUPABASE_ANON_KEY = testAnonKey;
    process.env.SUPABASE_SERVICE_ROLE_KEY = testServiceKey;
    process.env.SUPABASE_JWT_SECRET = jwtSecret;
    process.env.GEMINI_API_KEY = '';

    const server = await new Promise((resolve, reject) => {
        const srv = SERVER_MODULE.app.listen(0, '127.0.0.1', () => resolve(srv));
        srv.on('error', reject);
    });
    const port = server.address().port;

    const test = async (name, fn) => {
        try {
            await fn();
            results.push({ name, passed: true });
        } catch (err) {
            results.push({ name, passed: false, error: err && err.message ? err.message : String(err) });
        }
    };

    try {
        // 1. Rejeição de JWT forjado / alg:none / expirado em /api/classify e /api/insights
        await test('Auth/Server: /api/classify e /api/insights rejeitam alg:none, assinatura inválida e token expirado (401)', async () => {
            const futureExp = Math.floor(Date.now() / 1000) + 3600;
            const pastExp = Math.floor(Date.now() / 1000) - 60;
            const algNone = makeAlgNoneJwt({ sub: 'attacker-uid', exp: futureExp });
            const wrongSecretToken = makeHs256Jwt({ sub: 'attacker-uid', exp: futureExp }, 'wrong-secret');
            const expiredToken = makeHs256Jwt({ sub: 'user-1', exp: pastExp }, jwtSecret);

            for (const route of ['/api/classify', '/api/insights']) {
                for (const badToken of [algNone, wrongSecretToken, expiredToken, 'not.a.jwt']) {
                    const res = await postJson(port, route, { description: 'Supermercado' }, {
                        Authorization: `Bearer ${badToken}`
                    });
                    assert.strictEqual(res.statusCode, 401, `${route} deve retornar 401 para token inválido`);
                }
            }
        });

        // 2. Aceitação de HS256 válido + verificação via Supabase Auth mockado quando JWT_SECRET não está definido
        await test('Auth/Server: verifyBearerUser valida HMAC-SHA256 e /auth/v1/user sem aceitar tokens falsos', async () => {
            const futureExp = Math.floor(Date.now() / 1000) + 3600;
            const validJwt = makeHs256Jwt({ sub: 'user-verified-123', exp: futureExp }, jwtSecret);

            const resClassify = await postJson(port, '/api/classify', { description: 'Mercado Teste' }, {
                Authorization: `Bearer ${validJwt}`
            });
            assert.strictEqual(resClassify.statusCode, 200);

            // Sem SUPABASE_JWT_SECRET: valida via fetch(/auth/v1/user) e rejeita se Auth responder 401
            const fakeToken = makeHs256Jwt({ sub: 'victim-uid', exp: futureExp }, 'attacker-secret');
            const rejected = await SERVER_MODULE.verifyBearerUser(`Bearer ${fakeToken}`, {
                jwtSecret: '',
                fetchFn: async () => ({ ok: false, status: 401 })
            });
            assert.strictEqual(rejected, null);

            const accepted = await SERVER_MODULE.verifyBearerUser(`Bearer ${validJwt}`, {
                jwtSecret: '',
                fetchFn: async (url) => {
                    assert.ok(url.endsWith('/auth/v1/user'));
                    return { ok: true, json: async () => ({ id: 'user-verified-123' }) };
                }
            });
            assert.strictEqual(accepted.userId, 'user-verified-123');
        });

        // 3. fetchUserFinancialSummary nunca usa SUPABASE_SERVICE_ROLE_KEY para bypass de RLS
        await test('Auth/Server: fetchUserFinancialSummary usa estritamente JWT do usuário (nunca service_role)', async () => {
            const seenAuthHeaders = [];
            const origFetch = global.fetch;
            global.fetch = async (url, init) => {
                seenAuthHeaders.push({ url, headers: init.headers });
                return { ok: true, json: async () => [] };
            };
            try {
                await assert.rejects(
                    () => SERVER_MODULE.fetchUserFinancialSummary('user-1', ''),
                    (err) => err && err.code === 'SUPABASE_USER_JWT_MISSING'
                );

                await SERVER_MODULE.fetchUserFinancialSummary('user-1', 'user-access-jwt-abc');
                assert.strictEqual(seenAuthHeaders.length, 3);
                for (const call of seenAuthHeaders) {
                    assert.strictEqual(call.headers.apikey, testAnonKey);
                    assert.strictEqual(call.headers.Authorization, 'Bearer user-access-jwt-abc');
                    assert.notStrictEqual(call.headers.apikey, testServiceKey);
                    assert.notStrictEqual(call.headers.Authorization, `Bearer ${testServiceKey}`);
                }
            } finally {
                global.fetch = origFetch;
            }
        });

        // 4. Edge Functions: sem CORS curinga '*' e com autenticação obrigatória
        await test('Edge Functions: CORS restrito e autenticação obrigatória em send-push, sync-quotes, get-cdi e insights', () => {
            for (const fnName of ['send-push', 'sync-quotes', 'get-cdi', 'insights']) {
                const code = fs.readFileSync(path.join(ROOT_DIR, 'supabase', 'functions', fnName, 'index.ts'), 'utf8');
                assert.strictEqual(
                    /['"]Access-Control-Allow-Origin['"]\s*:\s*['"]\*['"]/.test(code),
                    false,
                    `${fnName} não pode usar Access-Control-Allow-Origin: '*'`
                );
                assert.ok(code.includes('isAllowedOrigin'), `${fnName} deve validar Origin via allowlist`);
            }

            const sendPushCode = fs.readFileSync(path.join(ROOT_DIR, 'supabase', 'functions', 'send-push', 'index.ts'), 'utf8');
            assert.ok(sendPushCode.includes('verifySupabaseUser'), 'send-push deve verificar JWT via /auth/v1/user');
            assert.ok(sendPushCode.includes('CRON_SECRET'), 'send-push deve exigir CRON_SECRET ou service_role no cron');

            const syncQuotesCode = fs.readFileSync(path.join(ROOT_DIR, 'supabase', 'functions', 'sync-quotes', 'index.ts'), 'utf8');
            assert.ok(syncQuotesCode.includes('verifySupabaseUser'), 'sync-quotes deve autenticar chamador');
            assert.ok(syncQuotesCode.includes('CRON_SECRET'), 'sync-quotes deve suportar CRON_SECRET para execução agendada');
        });

        // 5. SQL RLS & Grants: cobertura obrigatória sem permissões para anon
        await test('SQL/RLS: user_stats, portfolio_snapshots, profiles, monthly_budgets, push_subscriptions e notification_log protegidos', () => {
            const mustHaveRls = [
                path.join(ROOT_DIR, 'pages', 'Tabelas sql', 'user_stats.sql'),
                path.join(ROOT_DIR, 'pages', 'Tabelas sql', 'portfolio_snapshots.sql'),
                path.join(ROOT_DIR, 'pages', 'Tabelas sql', 'profiles.sql'),
                path.join(ROOT_DIR, 'pages', 'Tabelas sql', 'monthly_budgets.sql'),
                path.join(ROOT_DIR, 'migrations', 'push_subscriptions.sql'),
                path.join(ROOT_DIR, 'migrations', 'notification_log.sql'),
                path.join(ROOT_DIR, 'migrations', 'security_rls_hardening.sql')
            ];
            for (const f of mustHaveRls) {
                const sql = fs.readFileSync(f, 'utf8').toLowerCase();
                assert.ok(sql.includes('enable row level security'), `${path.basename(f)} deve habilitar RLS`);
                assert.strictEqual(/grant\s+[^;]*\bto\s+[^;]*\banon\b/i.test(sql), false, `${path.basename(f)} não deve conceder GRANT a anon`);
            }

            const snapshotsSql = fs.readFileSync(path.join(ROOT_DIR, 'pages', 'Tabelas sql', 'portfolio_snapshots.sql'), 'utf8').toLowerCase();
            assert.ok(snapshotsSql.includes('with check'), 'portfolio_snapshots UPDATE policy deve ter WITH CHECK');
            assert.ok(snapshotsSql.includes('for delete'), 'portfolio_snapshots deve possuir DELETE policy');

            const notifLogSql = fs.readFileSync(path.join(ROOT_DIR, 'migrations', 'notification_log.sql'), 'utf8').toLowerCase();
            assert.ok(notifLogSql.includes('to authenticated'), 'notification_log deve conceder permissões a authenticated');

            const hardeningSql = fs.readFileSync(path.join(ROOT_DIR, 'migrations', 'security_rls_hardening.sql'), 'utf8').toLowerCase();
            const expectedTables = [
                'profiles', 'user_stats', 'portfolio_snapshots', 'monthly_budgets',
                'push_subscriptions', 'notification_log',
                'transactions', 'dividends', 'investments', 'corporate_events', 'categories',
                'goals', 'goal_deposits', 'goal_withdrawals', 'goal_withdrawal_allocations',
                'goal_history_archive', 'goal_yields'
            ];
            for (const tbl of expectedTables) {
                assert.ok(hardeningSql.includes(tbl), `security_rls_hardening.sql deve cobrir ${tbl}`);
            }
            assert.ok(hardeningSql.includes('revoke all'), 'security_rls_hardening.sql deve revogar privilégios de anon/PUBLIC');
            assert.ok(hardeningSql.includes('from anon, public'), 'security_rls_hardening.sql deve revogar anon e PUBLIC');

            const rlsVerifSql = fs.readFileSync(path.join(ROOT_DIR, 'tests', 'rls-verification.sql'), 'utf8').toLowerCase();
            for (const tbl of expectedTables) {
                assert.ok(rlsVerifSql.includes(`'${tbl}'`), `rls-verification.sql deve auditar ${tbl}`);
            }
            assert.ok(rlsVerifSql.includes('set local role authenticated'), 'rls-verification.sql deve simular papel authenticated');
            assert.ok(rlsVerifSql.includes('set local role anon'), 'rls-verification.sql deve simular papel anon');
        });
    } finally {
        await new Promise((resolve) => server.close(() => resolve()));
        for (const k of envKeys) {
            if (backup[k] === undefined) delete process.env[k];
            else process.env[k] = backup[k];
        }
    }

    return results;
}

module.exports = { runAuthEdgeSecurityTests };

if (require.main === module) {
    runAuthEdgeSecurityTests().then((results) => {
        let failed = 0;
        for (const r of results) {
            if (r.passed) console.log(`   ✅ PASS: ${r.name}`);
            else {
                failed++;
                console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
            }
        }
        process.exit(failed > 0 ? 1 : 0);
    });
}
