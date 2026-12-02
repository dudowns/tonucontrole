// ============================================================================
// TONUCONTROLE - SUPABASE CREDENTIAL RESOLUTION & VALIDATION TESTS
// Cobre validação conjunta (URL + JWT anon key), bloqueio de fallback
// silencioso para produção, proteção contra mistura de projetos, falha do SDK,
// rotas /api/config, getClientConfigScript() e fetchUserFinancialSummary().
// ============================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const vm = require('vm');

const ROOT_DIR = path.join(__dirname, '..');
const SUPABASE_CLIENT_PATH = path.join(ROOT_DIR, 'js', 'supabase.js');
const SERVER_MODULE = require('../server');

function makeJwt(headerObj, payloadObj, sig = 'ValidLookingSignatureSegment123456') {
    const h = Buffer.from(JSON.stringify(headerObj), 'utf8').toString('base64url');
    const p = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
    return `${h}.${p}.${sig}`;
}

function makeSupabaseKey({ ref = 'proj-alpha', role = 'anon', iss = 'supabase', alg = 'HS256', typ = 'JWT', iat = 1786400929, exp = 2101976929, sig } = {}) {
    const header = { alg };
    if (typ !== undefined) header.typ = typ;
    const payload = { iss, role };
    if (ref !== undefined) payload.ref = ref;
    if (iat !== undefined) payload.iat = iat;
    if (exp !== undefined) payload.exp = exp;
    return makeJwt(header, payload, sig);
}

function createDomHarness({
    hostname = 'localhost',
    protocol = 'http:',
    pathname = '/index.html',
    injectedConfig,
    appConfig,
    clientEnv,
    sdkCreateClientImpl,
    fetchImpl
} = {}) {
    const createdBanners = new Map();
    const appendedNodes = [];
    const sdkCalls = [];
    const loggedErrors = [];
    const loggedWarnings = [];

    function makeNode(tag) {
        return {
            tagName: String(tag || 'DIV').toUpperCase(),
            id: '',
            className: '',
            style: { cssText: '' },
            _textContent: '',
            innerHTML: '',
            children: [],
            parentNode: null,
            classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
            setAttribute: () => {},
            removeAttribute: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            querySelector: () => null,
            querySelectorAll: () => [],
            closest: () => null,
            get textContent() {
                return this._textContent;
            },
            set textContent(v) {
                this._textContent = String(v);
            },
            appendChild(child) {
                child.parentNode = this;
                this.children.push(child);
                if (child.id) createdBanners.set(child.id, child);
                appendedNodes.push(child);
                return child;
            },
            removeChild(child) {
                const idx = this.children.indexOf(child);
                if (idx !== -1) this.children.splice(idx, 1);
                if (child.id) createdBanners.delete(child.id);
                child.parentNode = null;
                return child;
            }
        };
    }

    const bodyNode = makeNode('body');
    const storageMap = new Map();
    const sessionMap = new Map();

    const defaultSdk = {
        createClient(url, key, opts) {
            sdkCalls.push({ url, key, opts });
            if (typeof sdkCreateClientImpl === 'function') {
                return sdkCreateClientImpl(url, key, opts);
            }
            return {
                _url: url,
                _key: key,
                auth: {
                    getSession: async () => ({ data: { session: null } }),
                    getUser: async () => ({ data: { user: null } }),
                    signOut: async () => ({})
                }
            };
        }
    };

    const origin = `${protocol}//${hostname}`;
    const ctxObj = {
        window: null,
        self: null,
        globalThis: null,
        location: {
            hostname,
            protocol,
            pathname,
            origin,
            search: '',
            hash: ''
        },
        navigator: { onLine: true, userAgent: 'NodeVMTest' },
        addEventListener: () => {},
        removeEventListener: () => {},
        document: {
            body: bodyNode,
            head: makeNode('head'),
            createElement: (tag) => makeNode(tag),
            getElementById: (id) => createdBanners.get(id) || null,
            querySelector: () => null,
            querySelectorAll: () => [],
            addEventListener: () => {}
        },
        localStorage: {
            getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
            setItem: (k, v) => storageMap.set(k, String(v)),
            removeItem: (k) => storageMap.delete(k)
        },
        sessionStorage: {
            getItem: (k) => (sessionMap.has(k) ? sessionMap.get(k) : null),
            setItem: (k, v) => sessionMap.set(k, String(v)),
            removeItem: (k) => sessionMap.delete(k)
        },
        console: {
            log: () => {},
            warn: (...args) => loggedWarnings.push(args),
            error: (...args) => loggedErrors.push(args)
        },
        supabase: sdkCreateClientImpl === null ? undefined : defaultSdk,
        fetch: fetchImpl || undefined,
        atob: (b64) => Buffer.from(b64, 'base64').toString('binary'),
        TextDecoder,
        Uint8Array,
        URL,
        Object,
        Array,
        String,
        Number,
        Boolean,
        Error,
        Date,
        JSON,
        Promise,
        setTimeout: () => 0,
        clearTimeout: () => {}
    };

    ctxObj.window = ctxObj;
    ctxObj.self = ctxObj;
    ctxObj.globalThis = ctxObj;

    if (injectedConfig !== undefined) {
        ctxObj.__TONU_CONFIG__ = injectedConfig;
    }
    if (appConfig !== undefined) {
        ctxObj.APP_CONFIG = appConfig;
    }
    if (clientEnv !== undefined) {
        ctxObj.__TONU_ENV__ = clientEnv;
    }
    if (sdkCreateClientImpl !== null) {
        ctxObj.supabase = defaultSdk;
    }

    const code = fs.readFileSync(SUPABASE_CLIENT_PATH, 'utf8');
    const vmContext = vm.createContext(ctxObj);
    vm.runInContext(code, vmContext, { filename: 'js/supabase.js' });

    return {
        window: vmContext,
        bodyNode,
        createdBanners,
        sdkCalls,
        loggedErrors,
        loggedWarnings
    };
}

async function withEnv(tempEnv, fn) {
    const keys = new Set([...Object.keys(tempEnv), 'SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY', 'GEMINI_API_KEY', 'BRAPI_TOKEN', 'NODE_ENV', 'APP_ENV', 'TONU_ENV', 'ENVIRONMENT']);
    const backup = {};
    for (const k of keys) {
        backup[k] = Object.prototype.hasOwnProperty.call(process.env, k) ? process.env[k] : undefined;
    }
    try {
        for (const [k, v] of Object.entries(tempEnv)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
        return await fn();
    } finally {
        for (const [k, v] of Object.entries(backup)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    }
}

function requestApp(app, reqPath, headers = {}) {
    return new Promise((resolve, reject) => {
        const srv = app.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const req = http.get({
                hostname: '127.0.0.1',
                port: addr.port,
                path: reqPath,
                headers
            }, (res) => {
                let body = '';
                res.on('data', chunk => body += chunk);
                res.on('end', () => {
                    srv.close(() => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
                });
            });
            req.on('error', (err) => {
                srv.close(() => reject(err));
            });
        });
    });
}

async function runSupabaseConfigTests() {
    const results = [];

    function test(name, fn) {
        try {
            const maybePromise = fn();
            if (maybePromise && typeof maybePromise.then === 'function') {
                return maybePromise.then(
                    () => results.push({ name, passed: true }),
                    (err) => results.push({ name, passed: false, error: err.message })
                );
            }
            results.push({ name, passed: true });
        } catch (err) {
            results.push({ name, passed: false, error: err.message });
        }
        return Promise.resolve();
    }

    const PROJ_A_URL = 'https://projalpha123456.supabase.co';
    const PROJ_A_KEY = makeSupabaseKey({ ref: 'projalpha123456', role: 'anon' });
    const PROJ_B_URL = 'https://projbeta654321.supabase.co';
    const PROJ_B_KEY = makeSupabaseKey({ ref: 'projbeta654321', role: 'anon' });
    const SERVICE_ROLE_A = makeSupabaseKey({ ref: 'projalpha123456', role: 'service_role' });
    const SERVICE_ROLE_B = makeSupabaseKey({ ref: 'projbeta654321', role: 'service_role' });

    // 1. URL e chave válidas do mesmo projeto
    await test('1. URL e chave válidas do mesmo projeto são aceitas (servidor e cliente)', () => {
        const srvPair = SERVER_MODULE.validateSupabaseCredentialPair(PROJ_A_URL + '/', PROJ_A_KEY);
        assert.strictEqual(srvPair.valid, true);
        assert.strictEqual(srvPair.supabaseUrl, PROJ_A_URL);
        assert.strictEqual(srvPair.projectRef, 'projalpha123456');

        const envCfg = SERVER_MODULE.resolveServerSupabaseConfig({
            NODE_ENV: 'homolog',
            SUPABASE_URL: PROJ_A_URL,
            SUPABASE_ANON_KEY: PROJ_A_KEY
        });
        assert.strictEqual(envCfg.valid, true);
        assert.strictEqual(envCfg.supabaseUrl, PROJ_A_URL);
        assert.strictEqual(envCfg.supabaseAnonKey, PROJ_A_KEY);

        const dom = createDomHarness({
            injectedConfig: { valid: true, supabaseUrl: PROJ_A_URL, supabaseAnonKey: PROJ_A_KEY }
        });
        assert.strictEqual(dom.sdkCalls.length, 1);
        assert.strictEqual(dom.sdkCalls[0].url, PROJ_A_URL);
        assert.strictEqual(dom.sdkCalls[0].key, PROJ_A_KEY);
        assert.ok(dom.window.supabaseClient);
        assert.strictEqual(dom.window.__TONU_SUPABASE_ERROR__, null);
    });

    // 2. URL inválida
    await test('2. URL inválida (malformada, HTTP não-local, path extra, credenciais) é rejeitada', () => {
        const badUrls = [
            'not-a-url',
            'http://projalpha123456.supabase.co',
            'ftp://projalpha123456.supabase.co',
            'https://user:pass@projalpha123456.supabase.co',
            'https://projalpha123456.supabase.co/rest/v1',
            'https://projalpha123456.supabase.co?foo=bar',
            'https://localhost..evil.com'
        ];
        for (const badUrl of badUrls) {
            const pair = SERVER_MODULE.validateSupabaseCredentialPair(badUrl, PROJ_A_KEY);
            assert.strictEqual(pair.valid, false, `Deveria rejeitar URL: ${badUrl}`);

            const dom = createDomHarness({
                injectedConfig: { supabaseUrl: badUrl, supabaseAnonKey: PROJ_A_KEY }
            });
            assert.strictEqual(dom.window.supabaseClient, null);
            assert.strictEqual(dom.sdkCalls.length, 0);
            assert.ok(dom.createdBanners.has('tonu-config-error-banner'));
        }
    });

    // 3. Chave inválida (não aceita >= 20 chars nem alg=none nem JWT quebrado)
    await test('3. Chave inválida (>= 20 chars aleatórios, alg=none, role!=anon, assinatura ausente) é rejeitada', () => {
        const badKeys = [
            'chave-aleatoria-com-mais-de-vinte-caracteres-1234567890',
            'parte1.parte2',
            makeJwt({ alg: 'none', typ: 'JWT' }, { iss: 'supabase', ref: 'projalpha123456', role: 'anon' }),
            makeJwt({ alg: 'HS256', typ: 'JWT' }, { iss: 'supabase', ref: 'projalpha123456', role: 'anon' }, 'short'),
            makeSupabaseKey({ ref: 'projalpha123456', role: 'authenticated' }),
            makeSupabaseKey({ ref: undefined, role: 'anon', iss: 'supabase' }),
            'headerinvalido.payloadinvalido.assinaturacommaisdedezesseis'
        ];
        for (const badKey of badKeys) {
            const srvPair = SERVER_MODULE.validateSupabaseCredentialPair(PROJ_A_URL, badKey);
            assert.strictEqual(srvPair.valid, false, `Servidor deveria rejeitar chave inválida: ${badKey}`);

            const dom = createDomHarness({
                injectedConfig: { supabaseUrl: PROJ_A_URL, supabaseAnonKey: badKey }
            });
            assert.strictEqual(dom.window.supabaseClient, null);
            assert.strictEqual(dom.sdkCalls.length, 0);
        }
    });

    // 4. URL de projeto A com chave de projeto B
    await test('4. URL do projeto A com chave do projeto B é bloqueada por incompatibilidade de ref', () => {
        const mismatch = SERVER_MODULE.validateSupabaseCredentialPair(PROJ_A_URL, PROJ_B_KEY);
        assert.strictEqual(mismatch.valid, false);
        assert.strictEqual(mismatch.code, 'SUPABASE_PROJECT_MISMATCH');

        const dom = createDomHarness({
            injectedConfig: { supabaseUrl: PROJ_A_URL, supabaseAnonKey: PROJ_B_KEY }
        });
        assert.strictEqual(dom.window.supabaseClient, null);
        assert.strictEqual(dom.sdkCalls.length, 0);
        assert.strictEqual(dom.window.SUPABASE_URL, '');
        assert.strictEqual(dom.window.SUPABASE_ANON_KEY, '');
        assert.strictEqual(dom.window.__TONU_SUPABASE_ERROR__.code, 'SUPABASE_PROJECT_MISMATCH');
    });

    // 5. Configuração mascarada com barras
    await test('5. Configuração mascarada com barras ("////") gera erro explícito sem fallback', () => {
        const masked = '////////////////////////////////////////////////////////////////////////';
        const resSrv = SERVER_MODULE.resolveServerSupabaseConfig({
            NODE_ENV: 'production',
            SUPABASE_URL: masked,
            SUPABASE_ANON_KEY: PROJ_A_KEY
        });
        assert.strictEqual(resSrv.valid, false);
        assert.strictEqual(resSrv.code, 'SUPABASE_MASKED_CONFIG');
        assert.strictEqual(resSrv.supabaseUrl, null);

        const resSrvKeyMasked = SERVER_MODULE.resolveServerSupabaseConfig({
            NODE_ENV: 'development',
            SUPABASE_URL: PROJ_A_URL,
            SUPABASE_ANON_KEY: masked
        });
        assert.strictEqual(resSrvKeyMasked.valid, false);
        assert.strictEqual(resSrvKeyMasked.code, 'SUPABASE_MASKED_CONFIG');

        const dom = createDomHarness({
            injectedConfig: { supabaseUrl: masked, supabaseAnonKey: masked }
        });
        assert.strictEqual(dom.window.supabaseClient, null);
        assert.strictEqual(dom.sdkCalls.length, 0);
        assert.notStrictEqual(dom.window.SUPABASE_URL, SERVER_MODULE.DEFAULT_SUPABASE_URL);
        assert.ok(dom.createdBanners.get('tonu-config-error-banner').textContent.includes('mascarada'));
    });

    // 6. Homologação com configuração inválida ou ausente
    await test('6. Homologação (staging/homolog) com configuração inválida ou ausente falha explicitamente sem redirecionar para produção', async () => {
        const resMissing = SERVER_MODULE.resolveServerSupabaseConfig({ NODE_ENV: 'homolog' });
        assert.strictEqual(resMissing.valid, false);
        assert.strictEqual(resMissing.environment, 'homolog');
        assert.strictEqual(resMissing.code, 'SUPABASE_HOMOLOG_CONFIG_MISSING');
        assert.strictEqual(resMissing.supabaseUrl, null);

        const resStagingInvalid = SERVER_MODULE.resolveServerSupabaseConfig({
            APP_ENV: 'staging',
            SUPABASE_URL: 'https://invalid',
            SUPABASE_ANON_KEY: PROJ_A_KEY
        });
        assert.strictEqual(resStagingInvalid.valid, false);
        assert.strictEqual(resStagingInvalid.environment, 'homolog');
        assert.strictEqual(resStagingInvalid.supabaseUrl, null);

        const resHostHomolog = SERVER_MODULE.resolveServerSupabaseConfig(
            { NODE_ENV: 'development' },
            { hostname: 'homolog.tonucontrole.com' }
        );
        assert.strictEqual(resHostHomolog.valid, false);
        assert.strictEqual(resHostHomolog.environment, 'homolog');

        const domHomolog = createDomHarness({ hostname: 'homolog.tonucontrole.com' });
        assert.strictEqual(domHomolog.window.supabaseClient, null);
        assert.strictEqual(domHomolog.sdkCalls.length, 0);

        await withEnv({ NODE_ENV: 'homolog', SUPABASE_URL: undefined, SUPABASE_ANON_KEY: undefined }, async () => {
            const resp = await requestApp(SERVER_MODULE.app, '/api/config');
            assert.strictEqual(resp.statusCode, 500);
            const json = JSON.parse(resp.body);
            assert.strictEqual(json.valid, false);
            assert.strictEqual(json.supabaseUrl, null);
            assert.strictEqual(json.supabaseAnonKey, null);
        });
    });

    // 7. Produção com configuração válida
    await test('7. Produção corretamente identificada e validada funciona com credenciais de produção ou explícitas válidas', async () => {
        const resProdDefault = SERVER_MODULE.resolveServerSupabaseConfig({ NODE_ENV: 'production' });
        assert.strictEqual(resProdDefault.valid, true);
        assert.strictEqual(resProdDefault.environment, 'production');
        assert.strictEqual(resProdDefault.source, 'production_default');
        assert.strictEqual(resProdDefault.supabaseUrl, SERVER_MODULE.DEFAULT_SUPABASE_URL);
        assert.strictEqual(resProdDefault.supabaseAnonKey, SERVER_MODULE.DEFAULT_SUPABASE_ANON_KEY);

        const resProdExplicit = SERVER_MODULE.resolveServerSupabaseConfig({
            NODE_ENV: 'production',
            SUPABASE_URL: PROJ_A_URL,
            SUPABASE_ANON_KEY: PROJ_A_KEY
        });
        assert.strictEqual(resProdExplicit.valid, true);
        assert.strictEqual(resProdExplicit.source, 'env');
        assert.strictEqual(resProdExplicit.supabaseUrl, PROJ_A_URL);

        await withEnv({ NODE_ENV: 'production', SUPABASE_URL: undefined, SUPABASE_ANON_KEY: undefined, BRAPI_TOKEN: 'public_brapi_123' }, async () => {
            const resp = await requestApp(SERVER_MODULE.app, '/api/config');
            assert.strictEqual(resp.statusCode, 200);
            const json = JSON.parse(resp.body);
            assert.strictEqual(json.supabaseUrl, SERVER_MODULE.DEFAULT_SUPABASE_URL);
            assert.strictEqual(json.supabaseAnonKey, SERVER_MODULE.DEFAULT_SUPABASE_ANON_KEY);
            assert.strictEqual(json.brapiToken, 'public_brapi_123');
            assert.strictEqual(json.environment, 'production');

            const htmlResp = await requestApp(SERVER_MODULE.app, '/');
            assert.strictEqual(htmlResp.statusCode, 200);
            assert.ok(htmlResp.body.includes('window.__TONU_CONFIG__ = '));
            assert.ok(htmlResp.body.includes(SERVER_MODULE.DEFAULT_SUPABASE_URL));
        });
    });

    // 8. Falha na inicialização do SDK
    await test('8. Falha do SDK (createClient lança erro) preserva causa original sem conectar a outro projeto', () => {
        const originalCause = new Error('Boom SDK transport error');
        const dom = createDomHarness({
            injectedConfig: { valid: true, supabaseUrl: PROJ_A_URL, supabaseAnonKey: PROJ_A_KEY },
            sdkCreateClientImpl: () => {
                throw originalCause;
            }
        });

        assert.strictEqual(dom.sdkCalls.length, 1);
        assert.strictEqual(dom.sdkCalls[0].url, PROJ_A_URL);
        assert.strictEqual(dom.window.supabaseClient, null);
        assert.strictEqual(dom.window.SUPABASE_URL, '');
        assert.strictEqual(dom.window.SUPABASE_ANON_KEY, '');
        assert.ok(dom.window.__TONU_SUPABASE_ERROR__);
        assert.strictEqual(dom.window.__TONU_SUPABASE_ERROR__.code, 'SUPABASE_SDK_INIT_FAILED');
        assert.strictEqual(dom.window.__TONU_SUPABASE_ERROR__.cause, originalCause);
        assert.ok(dom.window.__TONU_SUPABASE_ERROR__.error.includes('Boom SDK transport error'));
        const banner = dom.createdBanners.get('tonu-config-error-banner');
        assert.ok(banner && banner.textContent.includes('Boom SDK transport error'));
    });

    // 9. Sem fallback silencioso para produção (inclusive em development/background /api/config/fetchUserFinancialSummary)
    await test('9. Sem fallback silencioso para produção em dev inválido/ausente, /api/config com erro ou fetchUserFinancialSummary', async () => {
        const devMissing = SERVER_MODULE.resolveServerSupabaseConfig({ NODE_ENV: 'development' });
        assert.strictEqual(devMissing.valid, false);
        assert.strictEqual(devMissing.supabaseUrl, null);

        const devPartial = SERVER_MODULE.resolveServerSupabaseConfig({ NODE_ENV: 'development', SUPABASE_URL: PROJ_A_URL });
        assert.strictEqual(devPartial.valid, false);
        assert.strictEqual(devPartial.code, 'SUPABASE_INCOMPLETE_CONFIG');

        // HTML com __TONU_CONFIG__ valid:false vindo do servidor bloqueia no cliente
        const domInjectedErr = createDomHarness({
            injectedConfig: { valid: false, code: 'SUPABASE_ENV_CONFIG_MISSING', error: 'Ambiente development sem config.' }
        });
        assert.strictEqual(domInjectedErr.window.supabaseClient, null);
        assert.strictEqual(domInjectedErr.sdkCalls.length, 0);

        // Background fetch('/api/config') retornando 500 invalida o cliente em vez de ignorar
        let resolveFetch;
        const fetchPromise = new Promise((r) => { resolveFetch = r; });
        const domBgFail = createDomHarness({
            injectedConfig: { valid: true, supabaseUrl: PROJ_A_URL, supabaseAnonKey: PROJ_A_KEY },
            fetchImpl: () => fetchPromise
        });
        assert.strictEqual(domBgFail.sdkCalls.length, 1);
        resolveFetch({
            ok: false,
            status: 500,
            json: async () => ({ valid: false, code: 'SERVER_CONFIG_INVALID', error: 'Falha dinâmica /api/config' })
        });
        await new Promise((r) => setTimeout(r, 15));
        assert.strictEqual(domBgFail.window.supabaseClient, null);
        assert.strictEqual(domBgFail.window.SUPABASE_URL, '');
        assert.strictEqual(domBgFail.window.__TONU_SUPABASE_ERROR__.code, 'SERVER_CONFIG_INVALID');

        // fetchUserFinancialSummary deve usar exatamente a mesma regra e falhar antes de chamar fetch
        await withEnv({ NODE_ENV: 'homolog', SUPABASE_URL: '/////', SUPABASE_ANON_KEY: PROJ_A_KEY }, async () => {
            await assert.rejects(
                () => SERVER_MODULE.fetchUserFinancialSummary('user-1', 'jwt'),
                (err) => err && err.code === 'SUPABASE_MASKED_CONFIG'
            );
        });

        await withEnv({
            NODE_ENV: 'production',
            SUPABASE_URL: PROJ_A_URL,
            SUPABASE_ANON_KEY: PROJ_A_KEY,
            SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_B
        }, async () => {
            await assert.rejects(
                () => SERVER_MODULE.fetchUserFinancialSummary('user-1', 'jwt'),
                (err) => err && err.code === 'SUPABASE_SERVICE_ROLE_MISMATCH'
            );
        });
    });

    // 10. Nenhuma exposição de SUPABASE_SERVICE_ROLE_KEY ou segredos do servidor
    await test('10. Nenhuma exposição de SUPABASE_SERVICE_ROLE_KEY, GEMINI_API_KEY ou segredos em /api/config e HTML', async () => {
        const fakeGemini = 'AIzaSySecretServerKeyDoNotExpose12345';

        // Rejeita service_role usada como SUPABASE_ANON_KEY
        const srvRoleAsAnon = SERVER_MODULE.resolveServerSupabaseConfig({
            NODE_ENV: 'production',
            SUPABASE_URL: PROJ_A_URL,
            SUPABASE_ANON_KEY: SERVICE_ROLE_A
        });
        assert.strictEqual(srvRoleAsAnon.valid, false);
        assert.strictEqual(srvRoleAsAnon.code, 'SUPABASE_FORBIDDEN_KEY_ROLE');

        const domRoleAsAnon = createDomHarness({
            injectedConfig: { supabaseUrl: PROJ_A_URL, supabaseAnonKey: SERVICE_ROLE_A }
        });
        assert.strictEqual(domRoleAsAnon.window.supabaseClient, null);
        assert.strictEqual(domRoleAsAnon.window.__TONU_SUPABASE_ERROR__.code, 'SUPABASE_FORBIDDEN_KEY_ROLE');

        await withEnv({
            NODE_ENV: 'production',
            SUPABASE_URL: PROJ_A_URL,
            SUPABASE_ANON_KEY: PROJ_A_KEY,
            SUPABASE_SERVICE_ROLE_KEY: SERVICE_ROLE_A,
            GEMINI_API_KEY: fakeGemini
        }, async () => {
            const scriptTag = SERVER_MODULE.getClientConfigScript('nonce123');
            assert.ok(!scriptTag.includes(SERVICE_ROLE_A));
            assert.ok(!scriptTag.includes(fakeGemini));
            assert.ok(!scriptTag.includes('service_role'));

            const apiResp = await requestApp(SERVER_MODULE.app, '/api/config');
            assert.strictEqual(apiResp.statusCode, 200);
            assert.ok(!apiResp.body.includes(SERVICE_ROLE_A));
            assert.ok(!apiResp.body.includes(fakeGemini));

            const htmlResp = await requestApp(SERVER_MODULE.app, '/');
            assert.strictEqual(htmlResp.statusCode, 200);
            assert.ok(!htmlResp.body.includes(SERVICE_ROLE_A));
            assert.ok(!htmlResp.body.includes(fakeGemini));
        });
    });

    // 11. Preservação de GitHub Pages, PWA estático e proteção XSS no banner
    await test('11. GitHub Pages (*.github.io) e PWA estático preservados + banner de erro seguro contra XSS', () => {
        const domGhPages = createDomHarness({
            hostname: 'dudowns.github.io',
            protocol: 'https:',
            pathname: '/tonucontrole/index.html',
            appConfig: { BRAPI_TOKEN: '', VERSION: '2.1.0' }
        });
        assert.strictEqual(domGhPages.sdkCalls.length, 1);
        assert.strictEqual(domGhPages.sdkCalls[0].url, SERVER_MODULE.DEFAULT_SUPABASE_URL);
        assert.strictEqual(domGhPages.sdkCalls[0].key, SERVER_MODULE.DEFAULT_SUPABASE_ANON_KEY);
        assert.ok(domGhPages.window.supabaseClient);

        const domPwaOffline = createDomHarness({
            hostname: '',
            protocol: 'file:',
            pathname: '/index.html',
            appConfig: { BRAPI_TOKEN: '', VERSION: '2.1.0' }
        });
        assert.strictEqual(domPwaOffline.sdkCalls.length, 1);
        assert.strictEqual(domPwaOffline.sdkCalls[0].url, SERVER_MODULE.DEFAULT_SUPABASE_URL);

        const xssPayload = '<img src=x onerror=alert(1)>';
        const domXss = createDomHarness({
            injectedConfig: { valid: false, code: 'XSS_TEST', error: xssPayload }
        });
        const banner = domXss.createdBanners.get('tonu-config-error-banner');
        assert.ok(banner);
        assert.strictEqual(banner.children.length, 0);
        assert.ok(banner.textContent.includes(xssPayload));
    });

    // 12. Diferenciação estrita de hospedagem estática (onrender/vercel/netlify não recebem fallback estático)
    await test('12. onrender.com, vercel.app, netlify.app e domínios não-estáticos não recebem fallback automático de produção', () => {
        const nonStaticHosts = [
            'tonucontrole.onrender.com',
            'tonucontrole.vercel.app',
            'tonucontrole.netlify.app',
            'homolog.github.io',
            'evil-github.io.attacker.com',
            'localhost',
            '127.0.0.1'
        ];

        for (const host of nonStaticHosts) {
            const domNoCfg = createDomHarness({
                hostname: host,
                protocol: 'https:',
                appConfig: { BRAPI_TOKEN: '', VERSION: '2.1.0' }
            });
            assert.strictEqual(domNoCfg.window.TonuSupabaseConfig.isStaticPublicHost(host, 'https:'), false, `Host não deveria ser estático: ${host}`);
            assert.strictEqual(domNoCfg.window.supabaseClient, null, `Host sem config deveria bloquear cliente: ${host}`);
            assert.strictEqual(domNoCfg.sdkCalls.length, 0, `Host sem config não deveria inicializar SDK: ${host}`);
            assert.strictEqual(domNoCfg.window.__TONU_SUPABASE_ERROR__.code, 'SUPABASE_CONFIG_MISSING');
        }

        // Em domínio de servidor (ex.: onrender.com) com __TONU_CONFIG__ inválido do servidor, bloqueia sem cair para produção
        const domServerErr = createDomHarness({
            hostname: 'tonucontrole.onrender.com',
            protocol: 'https:',
            injectedConfig: { valid: false, code: 'SUPABASE_MASKED_CONFIG', error: 'Config inválida no servidor Render' }
        });
        assert.strictEqual(domServerErr.window.supabaseClient, null);
        assert.strictEqual(domServerErr.sdkCalls.length, 0);
        assert.strictEqual(domServerErr.window.__TONU_SUPABASE_ERROR__.code, 'SUPABASE_MASKED_CONFIG');

        // Em domínio de servidor com __TONU_CONFIG__ válido, inicializa normalmente
        const domServerOk = createDomHarness({
            hostname: 'tonucontrole.onrender.com',
            protocol: 'https:',
            injectedConfig: { valid: true, supabaseUrl: PROJ_A_URL, supabaseAnonKey: PROJ_A_KEY }
        });
        assert.ok(domServerOk.window.supabaseClient);
        assert.strictEqual(domServerOk.sdkCalls[0].url, PROJ_A_URL);
    });

    // 13. js/notifications.js utiliza configuração central validada e não possui fallback próprio para produção
    await test('13. js/notifications.js não possui fallback hardcoded para produção e respeita bloqueio central', async () => {
        const notifPath = path.join(ROOT_DIR, 'js', 'notifications.js');
        const notifCode = fs.readFileSync(notifPath, 'utf8');
        assert.strictEqual(notifCode.includes('rbtxrbacdpenbslqcbbl.supabase.co'), false, 'notifications.js não deve conter URL hardcoded de produção');

        // Sem credenciais centrais válidas -> não dispara fetch para send-push
        const fetchCallsBlocked = [];
        const domBlocked = createDomHarness({
            injectedConfig: { valid: false, code: 'SUPABASE_MASKED_CONFIG', error: 'Bloqueado' },
            fetchImpl: async (url, init) => {
                fetchCallsBlocked.push({ url, init });
                return { ok: true, json: async () => ({ ok: true }) };
            }
        });
        assert.strictEqual(domBlocked.window.TonuSupabaseConfig.getActiveCredentials(), null);
        domBlocked.window.document.querySelectorAll = () => [];
        domBlocked.window.supabaseClient = {
            auth: { getSession: async () => ({ data: { session: { user: { id: 'u1' } } } }) },
            from: () => ({ update: () => ({ eq: () => ({ select: async () => ({ data: [], error: new Error('blocked') }) }) }) })
        };
        vm.runInContext(notifCode, domBlocked.window, { filename: 'js/notifications.js' });
        await domBlocked.window.billNotificationManager.savePushPreferences({ bills: false });
        const blockedPushCalls = fetchCallsBlocked.filter((c) => String(c.url).includes('send-push'));
        assert.strictEqual(blockedPushCalls.length, 0);

        // Executa notifications.js com client simulado de Projeto A válido -> usa exclusivamente PROJ_A_URL/PROJ_A_KEY
        const fetchCallsValid = [];
        const domValid = createDomHarness({
            injectedConfig: { valid: true, supabaseUrl: PROJ_A_URL, supabaseAnonKey: PROJ_A_KEY },
            fetchImpl: async (url, init) => {
                fetchCallsValid.push({ url, init });
                if (String(url).includes('/api/config')) {
                    return { ok: true, json: async () => ({ supabaseUrl: PROJ_A_URL, supabaseAnonKey: PROJ_A_KEY }) };
                }
                return { ok: true, json: async () => ({ ok: true }) };
            }
        });
        domValid.window.document.querySelectorAll = () => [];
        domValid.window.supabaseClient.auth.getSession = async () => ({
            data: { session: { access_token: 'user_jwt_proj_a', user: { id: 'user-a-1' } } }
        });
        domValid.window.supabaseClient.from = () => ({
            update: () => ({
                eq: () => ({
                    select: async () => ({ data: [], error: { message: 'RLS test' } })
                })
            })
        });
        vm.runInContext(notifCode, domValid.window, { filename: 'js/notifications.js' });

        const saveRes = await domValid.window.billNotificationManager.savePushPreferences({ bills: false });
        assert.strictEqual(saveRes.success, true);
        const validPushCalls = fetchCallsValid.filter((c) => String(c.url).includes('send-push'));
        assert.strictEqual(validPushCalls.length, 1);
        assert.strictEqual(validPushCalls[0].url, `${PROJ_A_URL}/functions/v1/send-push`);
        assert.strictEqual(validPushCalls[0].init.headers.apikey, PROJ_A_KEY);
        assert.strictEqual(validPushCalls[0].init.headers.Authorization, `Bearer ${PROJ_A_KEY}`);
    });

    // 14. Suporte a chaves modernas sb_publishable_ e bloqueio de sb_secret_ no cliente
    await test('14. Chaves sb_publishable_ são aceitas e sb_secret_ é bloqueada como chave pública', async () => {
        const pubKey = 'sb_publishable_AbCdEfGhIjKlMnOpQrStUvWxYz123456';
        const secKey = 'sb_secret_XyZaBcDeFgHiJkLmNoPqRsTuVw123456';

        const srvPub = SERVER_MODULE.resolveServerSupabaseConfig({
            NODE_ENV: 'development',
            SUPABASE_URL: PROJ_A_URL,
            SUPABASE_ANON_KEY: pubKey
        });
        assert.strictEqual(srvPub.valid, true);
        assert.strictEqual(srvPub.supabaseUrl, PROJ_A_URL);
        assert.strictEqual(srvPub.supabaseAnonKey, pubKey);

        const domPub = createDomHarness({
            injectedConfig: { valid: true, supabaseUrl: PROJ_A_URL, supabaseAnonKey: pubKey }
        });
        assert.ok(domPub.window.supabaseClient);
        assert.strictEqual(domPub.sdkCalls.length, 1);
        assert.strictEqual(domPub.sdkCalls[0].key, pubKey);

        const badPub = SERVER_MODULE.validateSupabaseCredentialPair(PROJ_A_URL, 'sb_publishable_short');
        assert.strictEqual(badPub.valid, false);
        assert.strictEqual(badPub.code, 'SUPABASE_KEY_INVALID_FORMAT');

        const secAsAnonSrv = SERVER_MODULE.validateSupabaseCredentialPair(PROJ_A_URL, secKey);
        assert.strictEqual(secAsAnonSrv.valid, false);
        assert.strictEqual(secAsAnonSrv.code, 'SUPABASE_FORBIDDEN_KEY_ROLE');

        const domSecAsAnon = createDomHarness({
            injectedConfig: { supabaseUrl: PROJ_A_URL, supabaseAnonKey: secKey }
        });
        assert.strictEqual(domSecAsAnon.window.supabaseClient, null);
        assert.strictEqual(domSecAsAnon.window.__TONU_SUPABASE_ERROR__.code, 'SUPABASE_FORBIDDEN_KEY_ROLE');
    });

    return results;
}

module.exports = { runSupabaseConfigTests };

if (require.main === module) {
    runSupabaseConfigTests().then((results) => {
        console.log('\n======================================================');
        console.log('🔐 TESTES DE RESOLUÇÃO E VALIDAÇÃO DE CREDENCIAIS SUPABASE');
        console.log('======================================================\n');
        let passed = 0;
        let failed = 0;
        results.forEach((r) => {
            if (r.passed) {
                passed++;
                console.log(`   ✅ PASS: ${r.name}`);
            } else {
                failed++;
                console.error(`   ❌ FAIL: ${r.name} - ${r.error}`);
            }
        });
        console.log(`\n📊 RESULTADO: ${passed}/${results.length} passaram\n`);
        process.exit(failed > 0 ? 1 : 0);
    }).catch((err) => {
        console.error('Erro fatal nos testes:', err);
        process.exit(1);
    });
}
