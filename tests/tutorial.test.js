// ==========================================================================
// TONUCONTROLE - TESTES DO TUTORIAL INTERATIVO POR TELA (12 TELAS)
// Valida:
//   1. Cobertura completa das 12 telas (6 Desktop + 6 Mobile)
//   2. Presença de tutorial.css, tutorial.js e seletores-alvo reais em cada HTML
//   3. Fluxo completo de navegação passo a passo, persistência, Hub e ESC
//   4. Ausência de handlers inline proibidos pela CSP e inclusão no sw.js
// ==========================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function extractSelectorsTokenPresence(html, selector) {
    const s = String(selector || '').trim();
    if (!s) return false;

    // Suporta seletores compostos (ex: ".topbar-actions .btn-primary") verificando cada parte básica
    const parts = s.split(/\s+/).filter(Boolean);
    return parts.every((part) => {
        if (part.startsWith('#')) {
            const id = part.slice(1);
            return new RegExp(`id=["']${id}["']`).test(html);
        }
        if (part.startsWith('.')) {
            const classes = part.slice(1).split('.').filter(Boolean);
            return classes.every((cls) => new RegExp(`class=["'][^"']*\\b${cls}\\b`).test(html));
        }
        const attrMatch = part.match(/\[([a-zA-Z0-9_-]+)=["']([^"']+)["']\]/);
        if (attrMatch) {
            return new RegExp(`${attrMatch[1]}=["']${attrMatch[2]}["']`).test(html);
        }
        return true;
    });
}

function createTutorialTestEnv({ pathname = '/pages/dashboard.html', search = '', seenKeys = [] } = {}) {
    const storageMap = new Map();
    seenKeys.forEach((k) => storageMap.set(`tonu_tutorial_seen_${k}`, 'true'));
    const docListeners = new Map();
    const winListeners = new Map();

    function makeClassList(initial = []) {
        const set = new Set(initial);
        return {
            add: (...cls) => cls.forEach((c) => c && set.add(c)),
            remove: (...cls) => cls.forEach((c) => set.delete(c)),
            contains: (c) => set.has(c),
            toString: () => Array.from(set).join(' ')
        };
    }

    function makeEl(tagName = 'div', id = '', classes = []) {
        const attrs = new Map();
        const children = [];
        const listeners = new Map();
        let _innerHTML = '';
        let _textContent = '';

        const el = {
            tagName: tagName.toUpperCase(),
            nodeType: 1,
            id,
            classList: makeClassList(classes),
            style: {},
            children,
            parentNode: null,
            parentElement: null,
            get className() {
                return el.classList.toString();
            },
            set className(val) {
                const tokens = String(val || '').split(/\s+/).filter(Boolean);
                el.classList = makeClassList(tokens);
            },
            get innerHTML() {
                return _innerHTML;
            },
            set innerHTML(val) {
                _innerHTML = String(val || '');
                // Parse básico de botões internos por id para card.querySelector('#id')
                const idMatches = _innerHTML.match(/id="([^"]+)"/g) || [];
                idMatches.forEach((m) => {
                    const foundId = m.slice(4, -1);
                    if (!el._virtualById[foundId]) {
                        const childBtn = makeEl(foundId.includes('Btn') ? 'button' : 'div', foundId);
                        el._virtualById[foundId] = childBtn;
                        children.push(childBtn);
                    }
                });
            },
            get textContent() {
                return _textContent;
            },
            set textContent(val) {
                _textContent = String(val || '');
            },
            _virtualById: {},
            setAttribute(k, v) {
                if (k === 'id') el.id = String(v);
                attrs.set(k, String(v));
            },
            getAttribute(k) {
                if (k === 'id') return el.id || null;
                return attrs.has(k) ? attrs.get(k) : null;
            },
            hasAttribute(k) {
                return attrs.has(k);
            },
            addEventListener(type, fn) {
                if (!listeners.has(type)) listeners.set(type, []);
                listeners.get(type).push(fn);
            },
            dispatchEvent(evt) {
                const list = listeners.get(evt.type) || [];
                list.forEach((fn) => fn(evt));
            },
            click() {
                el.dispatchEvent({ type: 'click', target: el, preventDefault() {} });
            },
            appendChild(child) {
                child.parentNode = el;
                child.parentElement = el;
                children.push(child);
                return child;
            },
            insertBefore(child, ref) {
                child.parentNode = el;
                child.parentElement = el;
                const idx = children.indexOf(ref);
                if (idx >= 0) children.splice(idx, 0, child);
                else children.push(child);
                return child;
            },
            removeChild(child) {
                const idx = children.indexOf(child);
                if (idx >= 0) children.splice(idx, 1);
                child.parentNode = null;
                child.parentElement = null;
                return child;
            },
            focus() {
                documentObj.activeElement = el;
            },
            scrollIntoView() {},
            getBoundingClientRect() {
                return { top: 120, left: 80, right: 380, bottom: 200, width: 300, height: 80 };
            },
            querySelector(sel) {
                return findInSubtree(el, sel);
            },
            querySelectorAll(sel) {
                const out = [];
                collectInSubtree(el, sel, out);
                return out;
            }
        };
        return el;
    }

    function matchesSimple(node, sel) {
        const s = sel.trim();
        if (s.startsWith('#')) return node.id === s.slice(1);
        if (s.startsWith('.')) {
            return s.slice(1).split('.').every((c) => node.classList.contains(c));
        }
        if (s.startsWith('[') && s.endsWith(']')) {
            const attr = s.slice(1, -1);
            return node.hasAttribute(attr);
        }
        return false;
    }

    function findInSubtree(root, selector) {
        const options = selector.split(',').map((s) => s.trim()).filter(Boolean);
        for (const opt of options) {
            if (root._virtualById && opt.startsWith('#') && root._virtualById[opt.slice(1)]) {
                return root._virtualById[opt.slice(1)];
            }
            const stack = [...(root.children || [])];
            while (stack.length > 0) {
                const cur = stack.shift();
                if (matchesSimple(cur, opt)) return cur;
                if (cur._virtualById && opt.startsWith('#') && cur._virtualById[opt.slice(1)]) {
                    return cur._virtualById[opt.slice(1)];
                }
                if (cur.children && cur.children.length) {
                    stack.unshift(...cur.children);
                }
            }
        }
        return null;
    }

    function collectInSubtree(root, selector, out) {
        const options = selector.split(',').map((s) => s.trim()).filter(Boolean);
        const stack = [...(root.children || [])];
        while (stack.length > 0) {
            const cur = stack.shift();
            if (options.some((opt) => matchesSimple(cur, opt))) out.push(cur);
            if (cur.children && cur.children.length) stack.push(...cur.children);
        }
    }

    const body = makeEl('body');
    const topbarActions = makeEl('div', '', ['topbar-actions']);
    const toggleBalanceBtn = makeEl('button', 'toggleBalanceBtn', ['balance-toggle-btn']);
    const notifBellBtn = makeEl('button', 'notifBellBtn', ['notif-bell-btn']);
    topbarActions.appendChild(toggleBalanceBtn);
    topbarActions.appendChild(notifBellBtn);
    body.appendChild(topbarActions);

    const periodBar = makeEl('div', '', ['global-period-bar']);
    const cardStatBalance = makeEl('div', 'cardStatBalance', ['hero-balance-card']);
    const settingsHubBtn = makeEl('button', 'openTutorialHubBtn', ['settings-row']);
    settingsHubBtn.setAttribute('data-tutorial-open-hub', '');
    body.appendChild(periodBar);
    body.appendChild(cardStatBalance);
    body.appendChild(settingsHubBtn);

    const documentObj = {
        readyState: 'complete',
        body,
        activeElement: body,
        createElement(tag) { return makeEl(tag); },
        getElementById(id) { return findInSubtree(body, '#' + id); },
        querySelector(sel) { return findInSubtree(body, sel); },
        querySelectorAll(sel) {
            const out = [];
            collectInSubtree(body, sel, out);
            return out;
        },
        addEventListener(type, fn) {
            if (!docListeners.has(type)) docListeners.set(type, []);
            docListeners.get(type).push(fn);
        },
        dispatchEvent(evt) {
            (docListeners.get(evt.type) || []).forEach((fn) => fn(evt));
        }
    };

    const windowObj = {
        innerWidth: 1280,
        innerHeight: 800,
        location: {
            pathname,
            search,
            hash: '',
            href: `https://app.tonu.local${pathname}${search}`
        },
        history: {
            replaceState(_s, _t, url) {
                windowObj.location.href = url;
                const qIdx = url.indexOf('?');
                windowObj.location.pathname = qIdx >= 0 ? url.slice(0, qIdx) : url;
                windowObj.location.search = qIdx >= 0 ? url.slice(qIdx) : '';
            }
        },
        localStorage: {
            getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
            setItem: (k, v) => storageMap.set(k, String(v)),
            removeItem: (k) => storageMap.delete(k)
        },
        getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
        requestAnimationFrame: (cb) => cb(),
        addEventListener(type, fn) {
            if (!winListeners.has(type)) winListeners.set(type, []);
            winListeners.get(type).push(fn);
        }
    };

    const ctx = vm.createContext({
        window: windowObj,
        globalThis: windowObj,
        document: documentObj,
        URLSearchParams,
        setTimeout: (fn) => { fn(); return 1; },
        clearTimeout: () => {},
        Number,
        String,
        Array,
        Object,
        Math,
        console: { log: () => {}, warn: () => {}, error: () => {} }
    });

    const code = fs.readFileSync(path.join(ROOT, 'js/tutorial.js'), 'utf8');
    vm.runInContext(code, ctx, { filename: 'js/tutorial.js' });

    return {
        api: windowObj.TonuTutorial,
        document: documentObj,
        window: windowObj,
        storageMap,
        body
    };
}

async function runTutorialTests() {
    const results = [];

    async function test(name, fn) {
        try {
            await fn();
            results.push({ name, passed: true });
        } catch (err) {
            results.push({ name, passed: false, error: err.message });
        }
    }

    await test('Catálogo cobre todas as 12 telas (6 Desktop + 6 Mobile) com passos válidos', async () => {
        const { api } = createTutorialTestEnv({ seenKeys: ['desktop:dashboard'] });
        const catalog = api.getCatalog();
        const expectedScreens = ['dashboard', 'transactions', 'bills', 'goals', 'investments', 'settings'];

        ['desktop', 'mobile'].forEach((platform) => {
            expectedScreens.forEach((screen) => {
                const key = `${platform}:${screen}`;
                const spec = catalog[key];
                assert.ok(spec, `Falta definição para ${key}`);
                assert.ok(Array.isArray(spec.steps) && spec.steps.length >= 5, `${key} deve ter pelo menos 5 passos`);
                spec.steps.forEach((step, idx) => {
                    assert.ok(step.title && step.description, `${key} passo ${idx + 1} precisa de título e descrição`);
                    assert.ok(Array.isArray(step.target) && step.target.length > 0, `${key} passo ${idx + 1} precisa de seletores-alvo`);
                });
            });
        });
    });

    await test('Todas as 12 páginas HTML carregam tutorial.css/js e contêm todos os alvos mapeados', async () => {
        const { api } = createTutorialTestEnv({ seenKeys: ['desktop:dashboard'] });
        const catalog = api.getCatalog();
        const pageMap = {
            'desktop:dashboard': 'pages/dashboard.html',
            'desktop:transactions': 'pages/transactions.html',
            'desktop:bills': 'pages/bills.html',
            'desktop:goals': 'pages/goals.html',
            'desktop:investments': 'pages/investments.html',
            'desktop:settings': 'pages/settings.html',
            'mobile:dashboard': 'pages/mobile/dashboard.html',
            'mobile:transactions': 'pages/mobile/transactions.html',
            'mobile:bills': 'pages/mobile/bills.html',
            'mobile:goals': 'pages/mobile/goals.html',
            'mobile:investments': 'pages/mobile/investments.html',
            'mobile:settings': 'pages/mobile/settings.html'
        };

        for (const [key, relPath] of Object.entries(pageMap)) {
            const html = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
            assert.ok(html.includes('tutorial.css?v=1.0.0'), `${relPath} deve carregar tutorial.css?v=1.0.0`);
            assert.ok(html.includes('tutorial.js?v=1.0.0'), `${relPath} deve carregar tutorial.js?v=1.0.0`);
            if (relPath.endsWith('settings.html')) {
                assert.ok(html.includes('data-tutorial-open-hub'), `${relPath} deve possuir botão de acesso ao tutorial em Configurações`);
            }

            const spec = catalog[key];
            spec.steps.forEach((step, idx) => {
                const anyMatch = step.target.some((sel) => extractSelectorsTokenPresence(html, sel));
                assert.ok(anyMatch, `${relPath} (${key} passo ${idx + 1}) não encontrou nenhum alvo de ${JSON.stringify(step.target)}`);
            });
        }
    });

    await test('Primeiro acesso é automático e obrigatório (sem botão ?), concluindo ao final', async () => {
        const { api, document, storageMap } = createTutorialTestEnv({ pathname: '/pages/dashboard.html' });

        // Botão ? não deve mais existir no topo
        assert.strictEqual(document.getElementById('tutorialHelpBtn'), null, 'Botão ? (#tutorialHelpBtn) deve ser removido da topbar');

        // Deve abrir sozinho sem clicar em nenhum botão
        assert.strictEqual(api.getState().isOpen, true, 'Primeiro acesso deve abrir automaticamente');
        assert.strictEqual(api.getState().mandatory, true, 'Primeiro acesso deve estar em modo obrigatório');
        assert.strictEqual(api.getState().screenKey, 'desktop:dashboard');
        assert.strictEqual(api.getState().stepIndex, 0);
        assert.ok(
            document.getElementById('tonuTutorialKicker').textContent.includes('Primeiro acesso'),
            'Kicker deve indicar Primeiro acesso'
        );

        // Tentativas de fechar com Escape ou close() não devem pular o primeiro acesso obrigatório
        document.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
        assert.strictEqual(api.getState().isOpen, true, 'ESC não deve cancelar primeiro acesso obrigatório');
        assert.strictEqual(api.close(), false, 'close() sem conclusão não deve fechar primeiro acesso obrigatório');

        api.next();
        assert.strictEqual(api.getState().stepIndex, 1);
        api.prev();
        assert.strictEqual(api.getState().stepIndex, 0);

        // Avança até concluir todos os passos
        for (let i = 0; i < 6; i++) {
            api.next();
        }
        assert.strictEqual(api.getState().isOpen, false);
        assert.strictEqual(api.getState().mandatory, false);
        assert.strictEqual(storageMap.get('tonu_tutorial_seen_desktop:dashboard'), 'true');
        assert.strictEqual(document.getElementById('tutorialHelpBtn'), null);
    });

    await test('Acessos seguintes não abrem sozinhos e o tutorial fica disponível apenas via Configurações', async () => {
        const { api, document, window } = createTutorialTestEnv({
            pathname: '/pages/mobile/settings.html',
            seenKeys: ['mobile:settings', 'desktop:bills']
        });

        assert.strictEqual(document.getElementById('tutorialHelpBtn'), null, 'Botão ? (#tutorialHelpBtn) não deve existir na topbar mobile');
        assert.strictEqual(api.getState().isOpen, false, 'Tela já concluída não deve reabrir automaticamente');
        assert.strictEqual(api.detectContext().key, 'mobile:settings');

        const settingsHubBtn = document.querySelector('[data-tutorial-open-hub]');
        assert.ok(settingsHubBtn, 'Botão [data-tutorial-open-hub] deve existir em Configurações');
        settingsHubBtn.click();
        assert.strictEqual(api.getState().hubOpen, true, 'Clique em Configurações deve abrir a Central de Tutoriais');

        const cards = document.querySelectorAll('.tonu-tutorial-screen-card');
        assert.strictEqual(cards.length, 6, 'Hub deve listar todas as 6 telas do contexto Mobile');

        document.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
        assert.strictEqual(api.getState().hubOpen, false, 'Tecla Escape deve fechar a Central de Tutoriais');

        // Simula abertura via ?tutorial=1 em tela já vista (vindo da Central em Configurações)
        const envAuto = createTutorialTestEnv({
            pathname: '/pages/bills.html',
            search: '?tutorial=1',
            seenKeys: ['desktop:bills']
        });
        assert.strictEqual(envAuto.api.getState().isOpen, true);
        assert.strictEqual(envAuto.api.getState().mandatory, false);
        assert.strictEqual(envAuto.api.getState().screenKey, 'desktop:bills');
        assert.strictEqual(envAuto.window.location.search, '', 'Parâmetro ?tutorial=1 deve ser limpo da URL após iniciar');

        envAuto.document.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
        assert.strictEqual(envAuto.api.getState().isOpen, false, 'ESC deve fechar tutorial aberto manualmente');
    });

    await test('Segurança CSP e Service Worker: sem handlers inline e tutorial cacheado no sw.js', async () => {
        const jsSource = fs.readFileSync(path.join(ROOT, 'js/tutorial.js'), 'utf8');
        assert.ok(!/\son[a-z]+\s*=/i.test(jsSource), 'js/tutorial.js não pode conter handlers inline (onclick, etc.)');

        const swSource = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
        assert.ok(swSource.includes("'./css/tutorial.css'"), 'sw.js deve pré-cachear ./css/tutorial.css');
        assert.ok(swSource.includes("'./js/tutorial.js'"), 'sw.js deve pré-cachear ./js/tutorial.js');
    });

    return results;
}

if (require.main === module) {
    runTutorialTests().then((results) => {
        let failed = 0;
        console.log('\n🎓 Testes do Tutorial Interativo por Tela:');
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

module.exports = { runTutorialTests };
