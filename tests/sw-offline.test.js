// ==========================================================================
// TONUCONTROLE - SERVICE WORKER OFFLINE & REGRESSÃO (.from('bills') / Versões)
// Testa sw.js em ambiente simulado de Service Worker garantindo que requests
// offline com query strings (?v=...) respondam a partir do pré-cache sem query.
// ==========================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

function createSwEnv({ scope = 'https://app.tonu.local/' } = {}) {
    const listeners = new Map();
    const cacheBuckets = new Map();
    let offlineMode = false;

    function normalizeKey(input, ignoreSearch = false) {
        const rawUrl = typeof input === 'string' ? input : (input && input.url ? input.url : String(input));
        const u = new URL(rawUrl, scope);
        return ignoreSearch ? `${u.origin}${u.pathname}` : u.href;
    }

    function makeMockResponse(body, { status = 200, contentType = 'text/plain', type = 'basic' } = {}) {
        const headers = new Map([['content-type', contentType]]);
        return {
            status,
            type,
            ok: status >= 200 && status < 300,
            headers: {
                get: (k) => headers.get(String(k).toLowerCase()) || null
            },
            body,
            clone() {
                return makeMockResponse(body, { status, contentType, type });
            },
            async text() {
                return body;
            }
        };
    }

    function openBucket(name) {
        if (!cacheBuckets.has(name)) cacheBuckets.set(name, new Map());
        const store = cacheBuckets.get(name);
        return {
            async addAll(urls) {
                for (const u of urls) {
                    const res = await fetchFn(u);
                    if (!res || !res.ok) throw new Error(`addAll failed for ${u}`);
                    store.set(normalizeKey(u, false), res);
                }
            },
            async put(req, res) {
                store.set(normalizeKey(req, false), res);
            },
            async match(req, opts = {}) {
                const ignoreSearch = !!(opts && opts.ignoreSearch);
                const exact = normalizeKey(req, false);
                if (store.has(exact)) return store.get(exact);
                if (!ignoreSearch) return undefined;
                const stripped = normalizeKey(req, true);
                for (const [k, v] of store.entries()) {
                    if (normalizeKey(k, true) === stripped) return v;
                }
                return undefined;
            }
        };
    }

    const caches = {
        async open(name) {
            return openBucket(name);
        },
        async keys() {
            return Array.from(cacheBuckets.keys());
        },
        async delete(name) {
            return cacheBuckets.delete(name);
        },
        async match(req, opts = {}) {
            for (const name of cacheBuckets.keys()) {
                const hit = await openBucket(name).match(req, opts);
                if (hit) return hit;
            }
            return undefined;
        }
    };

    async function fetchFn(input) {
        if (offlineMode) {
            throw new TypeError('Failed to fetch (offline)');
        }
        const rawUrl = typeof input === 'string' ? input : input.url;
        const u = new URL(rawUrl, scope);
        const p = u.pathname;
        if (p.endsWith('.js')) return makeMockResponse(`/* cached js: ${p} */`, { contentType: 'application/javascript' });
        if (p.endsWith('.css')) return makeMockResponse(`/* cached css: ${p} */`, { contentType: 'text/css' });
        if (p.endsWith('.html') || p === '/') return makeMockResponse(`<html>cached ${p}</html>`, { contentType: 'text/html' });
        if (p.endsWith('.png') || p.endsWith('.svg') || p.endsWith('.jpg')) return makeMockResponse('IMG_BYTES', { contentType: 'image/png' });
        return makeMockResponse('{}', { contentType: 'application/json' });
    }

    const selfObj = {
        location: new URL(scope),
        registration: { scope },
        clients: {
            claim: async () => {},
            matchAll: async () => []
        },
        skipWaiting: async () => {},
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
        }
    };

    const ctx = vm.createContext({
        self: selfObj,
        caches,
        fetch: fetchFn,
        URL,
        Promise,
        Map,
        Set,
        Array,
        Object,
        String,
        Number,
        Boolean,
        Date,
        Error,
        RegExp,
        console: { log: () => {}, warn: () => {}, error: () => {} }
    });

    const swCode = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
    vm.runInContext(swCode, ctx, { filename: 'sw.js' });

    async function triggerInstall() {
        const waits = [];
        for (const fn of (listeners.get('install') || [])) {
            fn({ waitUntil: (p) => waits.push(p) });
        }
        await Promise.all(waits);
    }

    async function dispatchFetch({ url, method = 'GET', destination = '', accept = '*/*' }) {
        let capturedPromise = null;
        const headerMap = new Map([['accept', accept]]);
        const req = {
            url: new URL(url, scope).href,
            method,
            destination,
            headers: { get: (k) => headerMap.get(String(k).toLowerCase()) || null }
        };
        const event = {
            request: req,
            respondWith(p) {
                capturedPromise = Promise.resolve(p);
            }
        };
        for (const fn of (listeners.get('fetch') || [])) {
            fn(event);
        }
        return capturedPromise ? await capturedPromise : null;
    }

    return {
        setOffline(val) { offlineMode = !!val; },
        triggerInstall,
        dispatchFetch,
        caches,
        cacheBuckets
    };
}

async function runSwOfflineTests() {
    const results = [];

    async function test(name, fn) {
        try {
            await fn();
            results.push({ name, passed: true });
        } catch (err) {
            results.push({ name, passed: false, error: err.message });
        }
    }

    await test('SW Offline: Script pedido com ?v=3.2.13 responde do pré-cache sem query string', async () => {
        const sw = createSwEnv();
        await sw.triggerInstall();
        sw.setOffline(true);

        const res = await sw.dispatchFetch({
            url: '/js/notifications.js?v=3.2.13',
            destination: 'script'
        });
        assert.ok(res && res.status === 200, 'Resposta offline deve existir com status 200');
        const body = await res.text();
        assert.ok(body.includes('/js/notifications.js'), 'Deve retornar conteúdo em cache de notifications.js');
    });

    await test('SW Offline: CSS pedido com ?v=3.2.38 responde do pré-cache sem query string', async () => {
        const sw = createSwEnv();
        await sw.triggerInstall();
        sw.setOffline(true);

        const res = await sw.dispatchFetch({
            url: '/css/notifications.css?v=3.2.38',
            destination: 'style'
        });
        assert.ok(res && res.status === 200, 'CSS offline com query string deve responder 200 do cache');
        const body = await res.text();
        assert.ok(body.includes('/css/notifications.css'), 'Deve retornar conteúdo em cache de notifications.css');
    });

    await test('SW Offline: Documento HTML e ícone (Cache-First) com query string respondem offline', async () => {
        const sw = createSwEnv();
        await sw.triggerInstall();
        sw.setOffline(true);

        const docRes = await sw.dispatchFetch({
            url: '/pages/mobile/goals.html?tab=financial',
            destination: 'document',
            accept: 'text/html'
        });
        assert.ok(docRes && docRes.status === 200, 'Página mobile com query string deve abrir offline');
        const docBody = await docRes.text();
        assert.ok(docBody.includes('/pages/mobile/goals.html'), 'Deve servir /pages/mobile/goals.html do cache');

        const iconRes = await sw.dispatchFetch({
            url: '/icons/icon-192x192.png?v=3.2.2',
            destination: 'image'
        });
        assert.ok(iconRes && iconRes.status === 200, 'Ícone com query string deve ser servido offline via Cache-First');
    });

    await test('Regressão: Zero referências restantes à tabela obsoleta .from("bills")', async () => {
        const filesToScan = [];
        const walk = (dir) => {
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) walk(full);
                else if (/\.(js|html)$/i.test(entry.name)) filesToScan.push(full);
            }
        };
        walk(path.join(ROOT, 'js'));
        walk(path.join(ROOT, 'pages'));
        filesToScan.push(path.join(ROOT, 'server.js'));

        const hits = [];
        for (const f of filesToScan) {
            const txt = fs.readFileSync(f, 'utf8');
            if (/\.from\(\s*['"]bills['"]\s*\)/.test(txt)) {
                hits.push(path.relative(ROOT, f));
            }
        }
        assert.deepStrictEqual(hits, [], `Ainda existem chamadas .from('bills'): ${hits.join(', ')}`);
    });

    await test('Regressão: Todas as páginas padronizadas com notifications.js?v=3.2.13 e notifications.css?v=3.2.38', async () => {
        const pages = [
            'pages/dashboard.html',
            'pages/transactions.html',
            'pages/bills.html',
            'pages/goals.html',
            'pages/investments.html',
            'pages/settings.html',
            'pages/mobile/dashboard.html',
            'pages/mobile/transactions.html',
            'pages/mobile/bills.html',
            'pages/mobile/goals.html',
            'pages/mobile/investments.html',
            'pages/mobile/settings.html'
        ];
        for (const rel of pages) {
            const html = fs.readFileSync(path.join(ROOT, rel), 'utf8');
            assert.ok(html.includes('notifications.css?v=3.2.38'), `${rel} deve carregar notifications.css?v=3.2.38`);
            assert.ok(html.includes('notifications.js?v=3.2.13'), `${rel} deve carregar notifications.js?v=3.2.13`);
        }
    });

    return results;
}

if (require.main === module) {
    runSwOfflineTests().then((results) => {
        let failed = 0;
        console.log('\n🧪 Testes de Regressão Service Worker Offline & Prioridade 2:');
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

module.exports = { runSwOfflineTests };
