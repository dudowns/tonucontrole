// ==========================================================================
// TONUCONTROLE - CURRENCY & GLOBAL PRIVACY MODE TESTS
// Verifica formatação BRL/USD/EUR (sem conversão FX), applyCurrencyToDOM,
// setActiveCurrency, propagação de eventos, applyGlobalPrivacyState,
// TonuMobileUI.applyPrivacyState, maskSensitiveChartValue e regras CSS.
// ==========================================================================

const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

function createMockElement(tagName, opts = {}) {
    const classSet = new Set(opts.classes || []);
    const attrs = new Map(Object.entries(opts.attrs || {}));
    const el = {
        tagName: String(tagName || 'DIV').toUpperCase(),
        id: opts.id || '',
        textContent: opts.textContent || '',
        innerHTML: opts.innerHTML || '',
        placeholder: attrs.get('placeholder') || '',
        title: attrs.get('title') || '',
        checked: !!opts.checked,
        value: opts.value || '',
        dataset: { ...(opts.dataset || {}) },
        style: {},
        children: [],
        className: Array.from(classSet).join(' '),
        classList: {
            add: (...names) => names.forEach(n => { if (n) classSet.add(n); }),
            remove: (...names) => names.forEach(n => classSet.delete(n)),
            toggle: (n, force) => {
                if (typeof force === 'boolean') {
                    if (force) classSet.add(n);
                    else classSet.delete(n);
                    return force;
                }
                if (classSet.has(n)) { classSet.delete(n); return false; }
                classSet.add(n);
                return true;
            },
            contains: (n) => classSet.has(n),
            toArray: () => Array.from(classSet)
        },
        getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
        setAttribute: (k, v) => {
            attrs.set(k, String(v));
            if (k === 'placeholder') el.placeholder = String(v);
            if (k === 'title') el.title = String(v);
        },
        hasAttribute: (k) => attrs.has(k),
        removeAttribute: (k) => attrs.delete(k),
        addEventListener: () => {},
        removeEventListener: () => {},
        appendChild: (c) => { el.children.push(c); return c; },
        insertBefore: (c) => { el.children.unshift(c); return c; },
        querySelector: () => null,
        querySelectorAll: () => []
    };
    return el;
}

function createBrowserEnv() {
    const store = new Map();
    const listeners = new Map();
    const elementsById = new Map();
    const allElements = [];

    const docEl = createMockElement('HTML');
    const bodyEl = createMockElement('BODY');

    function registerElement(el) {
        if (el.id) elementsById.set(el.id, el);
        allElements.push(el);
        return el;
    }

    function matchesSelector(el, sel) {
        sel = sel.trim();
        if (!sel) return false;
        if (sel.startsWith('#')) return el.id === sel.slice(1);
        if (sel === '[data-currency-symbol]') return el.hasAttribute('data-currency-symbol');
        if (sel === '[data-currency-label]') return el.hasAttribute('data-currency-label');
        if (sel === '[data-currency-template]') return el.hasAttribute('data-currency-template');
        if (sel === '[data-currency-zero]') return el.hasAttribute('data-currency-zero');
        if (sel === '[data-sensitive]') return el.hasAttribute('data-sensitive');
        if (sel === '[data-privacy-icon]') return el.hasAttribute('data-privacy-icon');
        if (sel === '[data-privacy-toggle]') return el.hasAttribute('data-privacy-toggle');
        if (sel === '.eye-toggle-btn') return el.classList.contains('eye-toggle-btn');
        if (sel === '.eye-toggle-btn i') return el.tagName === 'I' && el.classList.contains('eye-child');
        return false;
    }

    const documentMock = {
        readyState: 'complete',
        documentElement: docEl,
        body: bodyEl,
        createElement: (tag) => createMockElement(tag),
        createElementNS: (_ns, tag) => createMockElement(tag),
        getElementById: (id) => elementsById.get(id) || null,
        querySelector: (selector) => {
            const parts = String(selector).split(',');
            for (const p of parts) {
                const found = allElements.find(el => matchesSelector(el, p));
                if (found) return found;
            }
            return null;
        },
        querySelectorAll: (selector) => {
            const parts = String(selector).split(',');
            const matched = new Set();
            allElements.forEach(el => {
                if (parts.some(p => matchesSelector(el, p))) {
                    matched.add(el);
                }
            });
            return Array.from(matched);
        },
        addEventListener: (ev, fn) => {
            if (!listeners.has(ev)) listeners.set(ev, []);
            listeners.get(ev).push(fn);
        },
        removeEventListener: () => {}
    };

    const windowMock = {
        location: { pathname: '/pages/dashboard.html', href: '' },
        innerWidth: 1280,
        scrollY: 0,
        localStorage: {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => { store.set(k, String(v)); },
            removeItem: (k) => { store.delete(k); }
        },
        addEventListener: (ev, fn) => {
            if (!listeners.has(ev)) listeners.set(ev, []);
            listeners.get(ev).push(fn);
        },
        removeEventListener: () => {},
        dispatchEvent: (ev) => {
            const fns = listeners.get(ev.type) || [];
            fns.forEach(fn => fn(ev));
            return true;
        },
        CustomEvent: function CustomEvent(type, init = {}) {
            this.type = type;
            this.detail = init.detail;
        },
        matchMedia: () => ({ matches: false })
    };

    const context = {
        window: windowMock,
        document: documentMock,
        localStorage: windowMock.localStorage,
        CustomEvent: windowMock.CustomEvent,
        navigator: { onLine: true },
        console: { log: () => {}, warn: () => {}, error: console.error },
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        Intl,
        Math,
        Date,
        Number,
        String,
        Array,
        Object,
        RegExp,
        Boolean,
        JSON,
        Promise,
        Set,
        Map
    };
    windowMock.window = windowMock;
    windowMock.document = documentMock;

    return { context, windowMock, documentMock, store, registerElement, docEl, bodyEl, listeners };
}

async function runTests() {
    const results = [];
    function test(name, fn) {
        try {
            fn();
            results.push({ name, passed: true });
        } catch (err) {
            results.push({ name, passed: false, error: err.message });
        }
    }

    const coreSrc = fs.readFileSync(path.join(ROOT, 'js/core.js'), 'utf8');
    const mobileUiSrc = fs.readFileSync(path.join(ROOT, 'js/mobile/ui.js'), 'utf8');
    const sidebarCss = fs.readFileSync(path.join(ROOT, 'css/sidebar-patch.css'), 'utf8');
    const mobileCss = fs.readFileSync(path.join(ROOT, 'css/mobile.css'), 'utf8');

    test('Moeda: formatCurrency e formatCompactCurrency alternam BRL / USD / EUR sem conversão FX', () => {
        const env = createBrowserEnv();
        vm.runInNewContext(coreSrc, env.context);
        const { windowMock } = env;

        assert.strictEqual(windowMock.getActiveCurrency(), 'BRL');
        const brl = windowMock.formatCurrency(1234.56);
        assert.ok(brl.includes('R$') && brl.includes('1.234,56'), `BRL inválido: ${brl}`);
        assert.strictEqual(windowMock.formatCompactCurrency(15000), 'R$ 15 mil');

        windowMock.setActiveCurrency('USD', { source: 'test' });
        assert.strictEqual(windowMock.getActiveCurrency(), 'USD');
        assert.strictEqual(windowMock.getCurrencySymbol(), '$');
        const usd = windowMock.formatCurrency(1234.56);
        assert.ok(usd.startsWith('$') && usd.includes('1,234.56'), `USD inválido (esperava mesmo valor numérico 1234.56): ${usd}`);
        assert.strictEqual(windowMock.formatCompactCurrency(15000), '$15k');

        windowMock.setActiveCurrency('EUR', { source: 'test' });
        assert.strictEqual(windowMock.getActiveCurrency(), 'EUR');
        assert.strictEqual(windowMock.getCurrencySymbol(), '€');
        const eur = windowMock.formatCurrency(1234.56);
        assert.ok(eur.startsWith('€') && eur.includes('1,234.56'), `EUR inválido: ${eur}`);
        assert.strictEqual(windowMock.formatCompactCurrency(15000), '€15k');
    });

    test('Moeda: applyCurrencyToDOM atualiza símbolos, placeholders, labels, templates e zeros', () => {
        const env = createBrowserEnv();
        const symEl = env.registerElement(createMockElement('SPAN', { attrs: { 'data-currency-symbol': '' }, textContent: 'R$' }));
        const lblEl = env.registerElement(createMockElement('SPAN', { attrs: { 'data-currency-label': 'code-symbol' }, textContent: 'BRL (R$)' }));
        const tplEl = env.registerElement(createMockElement('LABEL', { attrs: { 'data-currency-template': 'Valor ({symbol}) *' }, textContent: 'Valor (R$) *' }));
        const zeroEl = env.registerElement(createMockElement('DIV', { attrs: { 'data-currency-zero': '' }, textContent: 'R$ 0,00' }));
        const phEl = env.registerElement(createMockElement('INPUT', { attrs: { 'data-currency-template': 'Valor ({symbol})', 'data-currency-attr': 'placeholder', placeholder: 'Valor (R$)' } }));

        vm.runInNewContext(coreSrc, env.context);

        let currencyEvents = 0;
        env.windowMock.addEventListener('tonu_currency_changed', () => { currencyEvents++; });

        env.windowMock.setActiveCurrency('USD', { source: 'settings' });
        assert.strictEqual(symEl.textContent, '$');
        assert.strictEqual(lblEl.textContent, 'USD ($)');
        assert.strictEqual(tplEl.textContent, 'Valor ($) *');
        assert.ok(zeroEl.textContent.includes('$') && zeroEl.textContent.includes('0.00'), `Zero USD inválido: ${zeroEl.textContent}`);
        assert.strictEqual(phEl.getAttribute('placeholder'), 'Valor ($)');
        assert.ok(currencyEvents >= 1, 'Evento tonu_currency_changed deveria disparar');
    });

    test('Moeda: evento storage de outra aba atualiza moeda ativa e DOM', () => {
        const env = createBrowserEnv();
        const symEl = env.registerElement(createMockElement('SPAN', { attrs: { 'data-currency-symbol': '' }, textContent: 'R$' }));
        vm.runInNewContext(coreSrc, env.context);

        let changedTo = null;
        env.windowMock.addEventListener('tonu_currency_changed', (e) => {
            changedTo = e?.detail?.currency;
        });

        env.store.set('tonu_currency', 'EUR');
        env.windowMock.dispatchEvent({ type: 'storage', key: 'tonu_currency', newValue: 'EUR' });

        assert.strictEqual(env.windowMock.getActiveCurrency(), 'EUR');
        assert.strictEqual(symEl.textContent, '€');
        assert.strictEqual(changedTo, 'EUR');
    });

    test('Olho Global (Desktop): applyGlobalPrivacyState sincroniza classes, ícones, botões e maskSensitiveChartValue', () => {
        const env = createBrowserEnv();
        const toggleBtn = env.registerElement(createMockElement('BUTTON', { id: 'toggleBalanceBtn', attrs: { 'data-privacy-toggle': '' } }));
        const toggleIcon = env.registerElement(createMockElement('I', { id: 'toggleBalanceIcon', classes: ['fas', 'fa-eye'] }));
        const cardIcon = env.registerElement(createMockElement('I', { id: 'cardBalanceIcon', classes: ['fas', 'fa-eye'] }));
        const navPrivacyIcon = env.registerElement(createMockElement('I', { attrs: { 'data-privacy-icon': '' }, classes: ['fas', 'fa-eye'] }));

        vm.runInNewContext(coreSrc, env.context);

        assert.strictEqual(env.windowMock.isPrivacyHidden(), false);
        assert.strictEqual(env.windowMock.maskSensitiveChartValue('$ 500.00'), '$ 500.00');

        env.windowMock.toggleGlobalPrivacyState();
        assert.strictEqual(env.store.get('tonu_hide_balance'), 'true');
        assert.strictEqual(env.windowMock.isPrivacyHidden(), true);
        assert.strictEqual(env.docEl.classList.contains('tonu-privacy-hidden'), true);
        assert.strictEqual(env.bodyEl.classList.contains('tonu-privacy-hidden'), true);
        assert.strictEqual(toggleBtn.getAttribute('aria-pressed'), 'true');
        assert.strictEqual(toggleIcon.classList.contains('fa-eye-slash'), true);
        assert.strictEqual(cardIcon.classList.contains('fa-eye-slash'), true);
        assert.strictEqual(navPrivacyIcon.classList.contains('fa-eye-slash'), true);
        assert.strictEqual(env.windowMock.maskSensitiveChartValue('$ 500.00'), '••••••');

        // Storage sync de outra aba desativando
        env.store.set('tonu_hide_balance', 'false');
        env.windowMock.dispatchEvent({ type: 'storage', key: 'tonu_hide_balance', newValue: 'false' });
        assert.strictEqual(env.windowMock.isPrivacyHidden(), false);
        assert.strictEqual(env.bodyEl.classList.contains('tonu-privacy-hidden'), false);
        assert.strictEqual(toggleIcon.classList.contains('fa-eye'), true);
        assert.strictEqual(env.windowMock.maskSensitiveChartValue('$ 500.00'), '$ 500.00');
    });

    test('Olho Global (Mobile): TonuMobileUI sincroniza .eye-toggle-btn, #mobileHideBalanceToggle, #hideBalanceStatus e tonu:privacyChanged', () => {
        const env = createBrowserEnv();
        const eyeBtn = env.registerElement(createMockElement('BUTTON', { classes: ['eye-toggle-btn'] }));
        const eyeChild = env.registerElement(createMockElement('I', { classes: ['fas', 'fa-eye', 'eye-child'] }));
        const mobileSwitch = env.registerElement(createMockElement('INPUT', { id: 'mobileHideBalanceToggle', checked: false }));
        const hideStatus = env.registerElement(createMockElement('SPAN', { id: 'hideBalanceStatus', textContent: 'Desativado' }));
        const sensitiveEl = env.registerElement(createMockElement('SPAN', { attrs: { 'data-sensitive': '' }, textContent: 'R$ 100,00' }));

        vm.runInNewContext(mobileUiSrc, env.context);
        let receivedDetail = null;
        env.windowMock.addEventListener('tonu:privacyChanged', (e) => { receivedDetail = e?.detail; });

        const nextState = env.windowMock.TonuMobileUI.togglePrivacyMode();
        assert.strictEqual(nextState, true);
        assert.strictEqual(env.bodyEl.classList.contains('tonu-privacy-hidden'), true);
        assert.strictEqual(eyeBtn.getAttribute('aria-pressed'), 'true');
        assert.strictEqual(eyeChild.classList.contains('fa-eye-slash'), true);
        assert.strictEqual(mobileSwitch.checked, true);
        assert.strictEqual(hideStatus.textContent, 'Ativado');
        assert.strictEqual(sensitiveEl.classList.contains('mob-masked-val'), true);
        assert.strictEqual(receivedDetail?.hidden, true);
        assert.strictEqual(env.windowMock.TonuMobileUI.maskSensitiveValue('R$ 100,00'), '••••••');
    });

    test('CSS Privacidade: regras de blur não mascaram contadores nem percentuais de retorno', () => {
        // Desktop CSS preserva contadores e rentabilidade
        assert.ok(sidebarCss.includes('.tonu-privacy-hidden [data-sensitive]:not([data-privacy-exclude])'), 'Desktop CSS precisa suportar [data-sensitive]');
        assert.ok(sidebarCss.includes(':not(#totalCount):not(#assetCount):not(#totalReturn)'), 'Desktop CSS não pode borrar #totalCount, #assetCount nem #totalReturn');
        assert.ok(sidebarCss.includes(':not(#statsCompletedCount)'), 'Desktop CSS não pode borrar #statsCompletedCount');
        assert.ok(sidebarCss.includes(':not(.metric-pct)'), 'Desktop CSS não pode borrar .metric-pct');

        // Mobile CSS preserva contadores e percentuais
        assert.ok(mobileCss.includes('.tonu-privacy-hidden [data-sensitive]:not([data-privacy-exclude])'), 'Mobile CSS precisa suportar [data-sensitive]');
        assert.ok(!mobileCss.includes('.tonu-privacy-hidden .mob-asset-rentab'), 'Mobile CSS não pode borrar .mob-asset-rentab (%)');
        assert.ok(!mobileCss.includes('.tonu-privacy-hidden .hero-progress-pct'), 'Mobile CSS não pode borrar .hero-progress-pct (%)');
    });

    test('Padrão Mobile e Desktop: páginas críticas possuem bindings de tonu_currency_changed e tonu:privacyChanged', () => {
        const filesToCheck = [
            'js/dashboard.js',
            'js/transactions.js',
            'js/bills.js',
            'js/investments.js',
            'pages/goals.html',
            'js/mobile/dashboard.js',
            'pages/mobile/transactions.html',
            'pages/mobile/bills.html',
            'pages/mobile/investments.html',
            'pages/mobile/goals.html'
        ];
        filesToCheck.forEach((rel) => {
            const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
            assert.ok(content.includes('tonu:privacyChanged'), `${rel} deve escutar tonu:privacyChanged`);
            assert.ok(content.includes('tonu_currency_changed'), `${rel} deve escutar tonu_currency_changed`);
        });
    });

    return results;
}

if (require.main === module) {
    runTests().then((results) => {
        let failed = 0;
        console.log('\n======================================================');
        console.log('🧪 TESTES DE MOEDA GLOBAL & MODO PRIVACIDADE');
        console.log('======================================================\n');
        results.forEach(r => {
            if (r.passed) {
                console.log(`   ✅ PASS: ${r.name}`);
            } else {
                failed++;
                console.error(`   ❌ FAIL: ${r.name} — ${r.error}`);
            }
        });
        console.log(`\n📊 Resultado: ${results.length - failed}/${results.length} passaram\n`);
        process.exit(failed > 0 ? 1 : 0);
    });
}

module.exports = { runCurrencyPrivacyTests: runTests };
