// ============================================
// TONUCONTROLE - SECURITY & SERVER TESTS
// ============================================

const http = require('http');
const { app } = require('../server');

function makeSyntheticJwt(headerObj, payloadObj, sig = 'IsolatedTestSignatureSegment123456') {
    const h = Buffer.from(JSON.stringify(headerObj), 'utf8').toString('base64url');
    const p = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    return `${h}.${p}.${sig}`;
}

function makeRequest(port, path) {
    return new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}${path}`, (res) => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                resolve({
                    statusCode: res.statusCode,
                    headers: res.headers,
                    body: data
                });
            });
        });

        req.on('error', (err) => reject(err));
        req.setTimeout(3000, () => {
            req.destroy();
            reject(new Error('Request timeout'));
        });
    });
}

async function runSecurityTests() {
    const results = [];

    const envKeys = [
        'NODE_ENV',
        'APP_ENV',
        'TONU_ENV',
        'ENVIRONMENT',
        'SUPABASE_URL',
        'SUPABASE_ANON_KEY',
        'SUPABASE_SERVICE_ROLE_KEY',
        'GEMINI_API_KEY',
        'BRAPI_TOKEN'
    ];
    const envBackup = {};
    for (const k of envKeys) {
        envBackup[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
    }

    const syntheticRef = 'tonutestisolated01';
    const syntheticUrl = `https://${syntheticRef}.supabase.co`;
    const syntheticAnonKey = makeSyntheticJwt(
        { alg: 'HS256', typ: 'JWT' },
        { iss: 'supabase', ref: syntheticRef, role: 'anon', iat: 1786400929, exp: 2101976929 }
    );
    const syntheticServiceRoleKey = makeSyntheticJwt(
        { alg: 'HS256', typ: 'JWT' },
        { iss: 'supabase', ref: syntheticRef, role: 'service_role', iat: 1786400929, exp: 2101976929 }
    );
    const syntheticGeminiKey = 'AIzaSyIsolatedTestSecretKeyDoNotExpose';

    process.env.NODE_ENV = 'test';
    delete process.env.APP_ENV;
    delete process.env.TONU_ENV;
    delete process.env.ENVIRONMENT;
    process.env.SUPABASE_URL = syntheticUrl;
    process.env.SUPABASE_ANON_KEY = syntheticAnonKey;
    process.env.SUPABASE_SERVICE_ROLE_KEY = syntheticServiceRoleKey;
    process.env.GEMINI_API_KEY = syntheticGeminiKey;
    process.env.BRAPI_TOKEN = '';

    const server = await new Promise((resolve, reject) => {
        const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
        srv.on('error', reject);
    });

    const port = server.address().port;

    try {
        // Teste 1: Bloqueio de .env
        try {
            const res = await makeRequest(port, '/.env.example');
            if (res.statusCode === 403) {
                results.push({ name: 'Segurança: Bloqueio de arquivos .env (Retorna 403)', passed: true });
            } else {
                results.push({ name: 'Segurança: Bloqueio de arquivos .env', passed: false, error: `Retornou status ${res.statusCode}` });
            }
        } catch (e) {
            results.push({ name: 'Segurança: Bloqueio de arquivos .env', passed: false, error: e.message });
        }

        // Teste 2: Bloqueio de package.json e server.js
        try {
            const resPkg = await makeRequest(port, '/package.json');
            const resServer = await makeRequest(port, '/server.js');
            if (resPkg.statusCode === 403 && resServer.statusCode === 403) {
                results.push({ name: 'Segurança: Bloqueio de arquivos de sistema package.json e server.js (Retorna 403)', passed: true });
            } else {
                results.push({ name: 'Segurança: Bloqueio de arquivos de sistema', passed: false, error: `package.json=${resPkg.statusCode}, server.js=${resServer.statusCode}` });
            }
        } catch (e) {
            results.push({ name: 'Segurança: Bloqueio de arquivos de sistema', passed: false, error: e.message });
        }

        // Teste 3: Prevenção contra Path Traversal
        try {
            const res = await makeRequest(port, '/pages/../server.js');
            if (res.statusCode === 403 || res.statusCode === 400 || res.statusCode === 404) {
                results.push({ name: 'Segurança: Proteção contra Path Traversal /pages/../server.js', passed: true });
            } else {
                results.push({ name: 'Segurança: Proteção contra Path Traversal', passed: false, error: `Retornou status ${res.statusCode}` });
            }
        } catch (e) {
            results.push({ name: 'Segurança: Proteção contra Path Traversal', passed: false, error: e.message });
        }

        // Teste 4: Headers de Proteção do Helmet & Rate Limiter
        try {
            const res = await makeRequest(port, '/');
            const hasNosniff = res.headers['x-content-type-options'] === 'nosniff';
            const hasRateLimit = !!res.headers['ratelimit-limit'] || !!res.headers['ratelimit-policy'];
            if (hasNosniff && hasRateLimit) {
                results.push({ name: 'Segurança: Cabeçalhos Helmet (X-Content-Type-Options) e Rate Limiting ativos', passed: true });
            } else {
                results.push({ name: 'Segurança: Cabeçalhos de Proteção', passed: false, error: `nosniff=${hasNosniff}, ratelimit=${hasRateLimit}` });
            }
        } catch (e) {
            results.push({ name: 'Segurança: Cabeçalhos de Proteção', passed: false, error: e.message });
        }

        // Teste 5: Páginas públicas legítimas continuam acessíveis
        try {
            const resDash = await makeRequest(port, '/pages/dashboard');
            const resHealth = await makeRequest(port, '/api/health');
            if (resDash.statusCode === 200 && resHealth.statusCode === 200) {
                results.push({ name: 'Servidor: Páginas públicas e rotas de API legítimas funcionando normalmente', passed: true });
            } else {
                results.push({ name: 'Servidor: Páginas públicas', passed: false, error: `dashboard=${resDash.statusCode}, health=${resHealth.statusCode}` });
            }
        } catch (e) {
            results.push({ name: 'Servidor: Páginas públicas', passed: false, error: e.message });
        }

        // Teste 6: Configuração de ambiente segura (/api/config) com credenciais isoladas de teste
        try {
            const resConfig = await makeRequest(port, '/api/config');
            if (resConfig.statusCode === 200) {
                const body = JSON.parse(resConfig.body);
                const hasUrl = body.supabaseUrl === syntheticUrl;
                const hasKey = body.supabaseAnonKey === syntheticAnonKey;
                const noGemini = body.geminiApiKey === undefined && body.GEMINI_API_KEY === undefined && !resConfig.body.includes(syntheticGeminiKey);
                const noServiceRole = body.supabaseServiceRoleKey === undefined && body.SUPABASE_SERVICE_ROLE_KEY === undefined && !resConfig.body.includes(syntheticServiceRoleKey);
                const hasShortCache = resConfig.headers['cache-control'] && resConfig.headers['cache-control'].includes('max-age=60');

                if (hasUrl && hasKey && noGemini && noServiceRole && hasShortCache) {
                    results.push({ name: 'Servidor: Endpoint /api/config fornece apenas chaves públicas sem vazar segredos', passed: true });
                } else {
                    results.push({ name: 'Servidor: Endpoint /api/config', passed: false, error: `url=${hasUrl}, key=${hasKey}, noGemini=${noGemini}, noServiceRole=${noServiceRole}, cache=${hasShortCache}` });
                }
            } else {
                results.push({ name: 'Servidor: Endpoint /api/config', passed: false, error: `Retornou status ${resConfig.statusCode}: ${resConfig.body}` });
            }
        } catch (e) {
            results.push({ name: 'Servidor: Endpoint /api/config', passed: false, error: e.message });
        }

        // Teste 7: CSP estrita com Nonce único e endpoint de report
        try {
            const resRoot = await makeRequest(port, '/');
            const csp = resRoot.headers['content-security-policy'] || '';
            const hasNonceInCsp = /script-src[^;]*'nonce-[A-Za-z0-9+/=_-]+'/.test(csp);
            const hasNonceInHtml = /<script\s+nonce="[A-Za-z0-9+/=_-]+"/.test(resRoot.body);

            if (hasNonceInCsp && hasNonceInHtml) {
                results.push({ name: 'Segurança: CSP estrita com nonce criptográfico gerado e injetado nas tags', passed: true });
            } else {
                results.push({ name: 'Segurança: CSP estrita com nonce criptográfico', passed: false, error: `hasNonceInCsp=${hasNonceInCsp}, hasNonceInHtml=${hasNonceInHtml}` });
            }
        } catch (e) {
            results.push({ name: 'Segurança: CSP estrita com nonce criptográfico', passed: false, error: e.message });
        }
    } finally {
        await new Promise((resolve) => server.close(() => resolve()));
        for (const k of envKeys) {
            if (envBackup[k] === undefined) delete process.env[k];
            else process.env[k] = envBackup[k];
        }
    }

    return results;
}

module.exports = { runSecurityTests };
