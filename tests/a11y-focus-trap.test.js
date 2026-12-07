// ==========================================================================
// TONUCONTROLE - TESTES DE ACESSIBILIDADE (BOTÕES DE FECHAR & FOCUS TRAP)
// Valida:
//   1. Focus Trap universal (#quickAddModal, #modalGoal, #modalOperation) com
//      simulação de tecla Tab / Shift+Tab e retorno de foco ao botão acionador.
//   2. Auditoria estática de aria-label="Fechar modal" / aria-hidden="true"
//      nos HTMLs e JS do app + carregamento de js/a11y.js.
// ==========================================================================

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function createSimulatedDom() {
    class MockClassList {
        constructor(el) {
            this.el = el;
            this.set = new Set();
        }
        add(...tokens) { tokens.forEach((t) => t && this.set.add(t)); }
        remove(...tokens) { tokens.forEach((t) => this.set.delete(t)); }
        contains(t) { return this.set.has(t); }
        toggle(t, force) {
            if (force === true) { this.set.add(t); return true; }
            if (force === false) { this.set.delete(t); return false; }
            if (this.set.has(t)) { this.set.delete(t); return false; }
            this.set.add(t); return true;
        }
    }

    const docRef = {
        activeElement: null,
        readyState: 'complete',
        body: null,
        documentElement: null,
        _listeners: new Map(),
        addEventListener(type, fn) {
            if (!this._listeners.has(type)) this._listeners.set(type, []);
            this._listeners.get(type).push(fn);
        },
        dispatchEvent(evt) {
            const list = this._listeners.get(evt.type) || [];
            for (const fn of list) fn(evt);
        },
        querySelectorAll(selector) {
            return docRef.body ? docRef.body.querySelectorAll(selector) : [];
        },
        getElementById(id) {
            return docRef.body ? docRef.body.querySelector(`#${id}`) : null;
        }
    };

    class MockElement {
        constructor(tagName, { id = '', classes = [], attrs = {} } = {}) {
            this.tagName = tagName.toUpperCase();
            this.nodeType = 1;
            this.id = id;
            this.classList = new MockClassList(this);
            classes.forEach((c) => this.classList.add(c));
            this.attributes = new Map(Object.entries(attrs));
            if (id) this.attributes.set('id', id);
            this.style = {};
            this.children = [];
            this.parentElement = null;
            this.isConnected = true;
        }
        appendChild(child) {
            child.parentElement = this;
            child.isConnected = this.isConnected;
            this.children.push(child);
            return child;
        }
        getAttribute(name) {
            if (name === 'id') return this.id || null;
            return this.attributes.has(name) ? this.attributes.get(name) : null;
        }
        setAttribute(name, val) {
            if (name === 'id') this.id = String(val);
            this.attributes.set(name, String(val));
        }
        hasAttribute(name) {
            return this.attributes.has(name);
        }
        focus() {
            docRef.activeElement = this;
        }
        contains(other) {
            let cur = other;
            while (cur) {
                if (cur === this) return true;
                cur = cur.parentElement;
            }
            return false;
        }
        matchesSingleSelector(sel) {
            const s = sel.trim();
            if (!s) return false;
            if (s.startsWith('#')) return this.id === s.slice(1);
            if (s.startsWith('.')) {
                const parts = s.slice(1).split('.');
                return parts.every((c) => this.classList.contains(c));
            }
            // Handle tag + pseudos used in FOCUSABLE_SELECTOR
            if (s.includes(':not([disabled])')) {
                if (this.hasAttribute('disabled')) return false;
            }
            if (s.includes(':not([type="hidden"])')) {
                if (this.getAttribute('type') === 'hidden') return false;
            }
            if (s.includes(':not([tabindex="-1"])')) {
                if (this.getAttribute('tabindex') === '-1') return false;
            }
            const base = s.split(':')[0];
            if (base === 'a[href]') return this.tagName === 'A' && this.hasAttribute('href');
            if (base === 'area[href]') return this.tagName === 'AREA' && this.hasAttribute('href');
            if (base === 'button') return this.tagName === 'BUTTON';
            if (base === 'input') return this.tagName === 'INPUT';
            if (base === 'select') return this.tagName === 'SELECT';
            if (base === 'textarea') return this.tagName === 'TEXTAREA';
            if (base === '[tabindex]') return this.hasAttribute('tabindex');
            if (base === '[contenteditable="true"]') return this.getAttribute('contenteditable') === 'true';
            if (base === '[role="dialog"][aria-modal="true"]') {
                return this.getAttribute('role') === 'dialog' && this.getAttribute('aria-modal') === 'true';
            }
            if (base === 'i.fa-times') return this.tagName === 'I' && this.classList.contains('fa-times');
            return false;
        }
        matches(selectorList) {
            return selectorList.split(',').some((s) => this.matchesSingleSelector(s));
        }
        closest(selectorList) {
            let cur = this;
            while (cur) {
                if (cur.matches(selectorList)) return cur;
                cur = cur.parentElement;
            }
            return null;
        }
        querySelectorAll(selectorList) {
            const out = [];
            const walk = (node) => {
                for (const child of node.children) {
                    if (child.matches(selectorList)) out.push(child);
                    walk(child);
                }
            };
            walk(this);
            return out;
        }
        querySelector(selectorList) {
            return this.querySelectorAll(selectorList)[0] || null;
        }
    }

    docRef.documentElement = new MockElement('html');
    docRef.body = new MockElement('body');
    docRef.documentElement.appendChild(docRef.body);
    docRef.activeElement = docRef.body;

    function createModalFixture({ modalId, openerId, inputId, submitId }) {
        const openerBtn = new MockElement('button', { id: openerId });
        docRef.body.appendChild(openerBtn);

        const modal = new MockElement('div', { id: modalId, classes: ['mobile-modal-overlay'] });
        const sheet = new MockElement('div', { classes: ['mobile-modal-sheet'] });
        const closeBtn = new MockElement('button', { classes: ['sheet-close-btn'], attrs: { 'aria-label': 'Fechar modal' } });
        const inputEl = new MockElement('input', { id: inputId, attrs: { type: 'text' } });
        const submitBtn = new MockElement('button', { id: submitId, attrs: { type: 'submit' } });

        sheet.appendChild(closeBtn);
        sheet.appendChild(inputEl);
        sheet.appendChild(submitBtn);
        modal.appendChild(sheet);
        docRef.body.appendChild(modal);

        return { openerBtn, modal, closeBtn, inputEl, submitBtn };
    }

    return { document: docRef, MockElement, createModalFixture };
}

function loadA11yInDom(dom) {
    const code = fs.readFileSync(path.join(ROOT, 'js', 'a11y.js'), 'utf8');
    const win = {
        document: dom.document,
        Date,
        module: undefined
    };
    const sandbox = {
        window: win,
        globalThis: win,
        document: dom.document,
        Date,
        console,
        module: undefined
    };
    vm.runInNewContext(code, sandbox, { filename: 'js/a11y.js' });
    return win.TonuA11y;
}

function dispatchTab(dom, { shiftKey = false } = {}) {
    let prevented = false;
    const evt = {
        type: 'keydown',
        key: 'Tab',
        shiftKey,
        preventDefault() { prevented = true; }
    };
    dom.document.dispatchEvent(evt);
    return { prevented };
}

async function runA11yFocusTrapTests() {
    const results = [];

    async function test(name, fn) {
        try {
            await fn();
            results.push({ name, passed: true });
        } catch (err) {
            results.push({ name, passed: false, error: err && err.message ? err.message : String(err) });
        }
    }

    for (const spec of [
        { modalId: 'quickAddModal', openerId: 'btnOpenQuickAdd', inputId: 'quickDesc', submitId: 'quickSaveBtn' },
        { modalId: 'modalGoal', openerId: 'btnOpenGoal', inputId: 'goalTitle', submitId: 'goalSubmitBtn' },
        { modalId: 'modalOperation', openerId: 'btnOpenOp', inputId: 'opTicker', submitId: 'opSubmitBtn' }
    ]) {
        await test(`Focus Trap: #${spec.modalId} circula Tab / Shift+Tab internamente e devolve foco ao abrir/fechar`, () => {
            const dom = createSimulatedDom();
            const a11y = loadA11yInDom(dom);
            const { openerBtn, modal, closeBtn, inputEl, submitBtn } = dom.createModalFixture(spec);

            // Botão fora do modal abre o modal
            openerBtn.focus();
            assert.strictEqual(dom.document.activeElement, openerBtn);

            modal.classList.add('active');
            a11y.syncModals();

            // Foco move para o primeiro elemento focável dentro do modal (closeBtn)
            assert.strictEqual(dom.document.activeElement, closeBtn, 'Ao abrir, foco deve ir para dentro do modal');

            // Simula Tab no último elemento -> deve circular de volta para closeBtn (primeiro)
            submitBtn.focus();
            const tabForward = dispatchTab(dom, { shiftKey: false });
            assert.strictEqual(tabForward.prevented, true, 'Tab no último elemento deve chamar preventDefault()');
            assert.strictEqual(dom.document.activeElement, closeBtn, 'Tab no último elemento deve retornar ao primeiro');

            // Simula Shift+Tab no primeiro elemento -> deve circular para submitBtn (último)
            const tabBackward = dispatchTab(dom, { shiftKey: true });
            assert.strictEqual(tabBackward.prevented, true, 'Shift+Tab no primeiro elemento deve chamar preventDefault()');
            assert.strictEqual(dom.document.activeElement, submitBtn, 'Shift+Tab no primeiro elemento deve ir para o último');

            // Mesmo se foco escapar para fora do modal, próximo Tab puxa de volta para dentro
            dom.document.body.focus();
            const tabEscape = dispatchTab(dom, { shiftKey: false });
            assert.strictEqual(tabEscape.prevented, true);
            assert.strictEqual(dom.document.activeElement, closeBtn);
            assert.strictEqual(inputEl.id, spec.inputId);

            // Ao fechar o modal, o foco DEVE voltar para o botão que o abriu
            modal.classList.remove('active');
            a11y.syncModals();
            assert.strictEqual(dom.document.activeElement, openerBtn, 'Ao fechar o modal, o foco deve voltar para o botão acionador');
        });
    }

    await test('ARIA Audit: Nenhum botão fechar sem aria-label, nenhum fa-times sem aria-hidden e js/a11y.js carregado em todas as telas', () => {
        const htmlPages = [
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

        for (const rel of htmlPages) {
            const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
            assert.ok(content.includes('js/a11y.js'), `${rel} deve carregar js/a11y.js`);

            // Verifica todos os <button ...> com classe sheet-close-btn, sheet-close ou modal-close
            const closeBtnMatches = content.match(/<button\b[^>]*class="[^"]*(?:sheet-close-btn|sheet-close|modal-close)[^"]*"[^>]*>/g) || [];
            for (const tag of closeBtnMatches) {
                assert.ok(/\baria-label="/.test(tag), `${rel}: botão fechar sem aria-label -> ${tag}`);
            }

            // Verifica todos os <i class="fas fa-times...">
            const iconMatches = content.match(/<i\b[^>]*\bfa-times\b[^>]*>/g) || [];
            for (const icon of iconMatches) {
                assert.ok(/\baria-hidden="true"/.test(icon), `${rel}: ícone fa-times decorativo sem aria-hidden="true" -> ${icon}`);
            }
        }

        for (const jsRel of ['js/notifications.js', 'js/reports/ir-report.js', 'js/dashboard.js', 'js/mobile/ui.js', 'js/settings.js']) {
            const jsTxt = fs.readFileSync(path.join(ROOT, jsRel), 'utf8');
            const iconMatches = jsTxt.match(/<i\b[^>]*\bfa-times\b[^>]*>/g) || [];
            for (const icon of iconMatches) {
                assert.ok(/\baria-hidden="true"/.test(icon), `${jsRel}: ícone fa-times decorativo sem aria-hidden="true" -> ${icon}`);
            }
        }
    });

    return results;
}

module.exports = { runA11yFocusTrapTests };

if (require.main === module) {
    runA11yFocusTrapTests().then((results) => {
        let failed = 0;
        console.log('\n🧪 Testes de Acessibilidade (ARIA & Focus Trap):');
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
