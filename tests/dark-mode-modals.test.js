const fs = require('fs');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');

function read(relPath) {
    return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function run() {
    console.log('🧪 Running Dark Mode Modals & Accessibility verification...');

    // 1. Verify js/financial-tools.js injected dark-theme styles
    const ftCode = read('js/financial-tools.js');
    const requiredDarkSelectors = [
        'body.dark-theme #tonuCategoriesModal .tonu-ft-card',
        '[data-theme="dark"] #tonuCategoriesModal .tonu-ft-card',
        'body.dark-theme #categoryEditSubModal .tonu-ft-card-sub',
        'body.dark-theme #tonuCategoryEditModal .tonu-ft-card-sub',
        'body.dark-theme #importPreviewModal .tonu-ft-card-import',
        'body.dark-theme .tonu-ft-toolbar',
        'body.dark-theme .tonu-ft-cat-row',
        'body.dark-theme .tonu-ft-import-item',
        'body.dark-theme .tonu-ft-footer',
        'body.dark-theme .tonu-ft-import-footer',
        'body.dark-theme .tonu-ft-input',
        'body.dark-theme .cat-icon-choice',
        'body.dark-theme .cat-color-choice.selected',
        'body.dark-theme .tonu-ft-footer-btn'
    ];
    for (const sel of requiredDarkSelectors) {
        assert(
            ftCode.includes(sel),
            `Missing dark-theme CSS selector in js/financial-tools.js: ${sel}`
        );
    }

    // Extract ensureModalStyles template string and check dark surface + light text colors
    const styleMatch = ftCode.match(/static ensureModalStyles\(\)\s*\{[\s\S]*?style\.textContent\s*=\s*`([\s\S]*?)`;/);
    assert(styleMatch, 'Could not locate TonuCategoryManager.ensureModalStyles() template');
    const injectedCss = styleMatch[1];
    assert(injectedCss.includes('background:#131C31'), 'Dark card background #131C31 missing in financial-tools.js');
    assert(injectedCss.includes('color:#F1F5F9'), 'Dark primary text #F1F5F9 missing in financial-tools.js');
    assert(injectedCss.includes('color:#94A3B8'), 'Dark muted text #94A3B8 missing in financial-tools.js');
    assert(injectedCss.includes('background:#1A2744'), 'Dark row surface #1A2744 missing in financial-tools.js');
    assert(injectedCss.includes('background:#0B1120'), 'Dark input background #0B1120 missing in financial-tools.js');

    // 2. Verify css/mobile.css has all modal classes + dark theme overrides
    const mobileCss = read('css/mobile.css');
    const requiredMobileClasses = [
        '.mob-modal-grid-2',
        '.mob-is-hidden',
        '.mob-color-input',
        '.mob-input-upper',
        '.mob-input-readonly',
        '.mob-sheet-kicker',
        '.mob-sheet-title-reset',
        '.mob-sheet-hint',
        '.mob-div-date-hint',
        '.sheet-input-wrapper--readonly',
        '.mob-modal-context-card',
        '.mob-yield-sheet',
        '.mob-yield-deposit-item',
        '.mob-bill-form-stack',
        '.mob-installment-box',
        '.mob-installment-summary',
        '.mob-paid-toggle-box',
        '.mob-risk-alert',
        '.mob-risk-confirm-btn',
        '.mob-bio-modal-overlay',
        '.mob-bio-modal-card'
    ];
    for (const cls of requiredMobileClasses) {
        assert(mobileCss.includes(cls), `Missing modal class in css/mobile.css: ${cls}`);
    }
    assert(
        mobileCss.includes('html[data-theme="dark"] .mob-installment-summary') &&
        mobileCss.includes('html[data-theme="dark"] .mob-yield-deposit-item') &&
        mobileCss.includes('html[data-theme="dark"] .mob-bio-modal-card'),
        'Missing dark-mode overrides for mobile modal classes in css/mobile.css'
    );

    // 3. Verify mobile modal regions in the 4 HTML pages contain zero inline style="..." attributes
    const modalSliceChecks = [
        {
            file: 'pages/mobile/goals.html',
            startMarker: 'id="modalGoal"',
            endMarker: '<!-- MODAL BOTTOM-SHEET: SIMULADOR DE RENDIMENTO CDI'
        },
        {
            file: 'pages/mobile/goals.html',
            startMarker: 'async function renderMobileYieldDetails(goal)',
            endMarker: 'async function saveMobileGoalCdi()'
        },
        {
            file: 'pages/mobile/investments.html',
            startMarker: 'id="modalOperation"',
            endMarker: '<!-- BOTTOM NAV'
        },
        {
            file: 'pages/mobile/bills.html',
            startMarker: 'id="billSheet"',
            endMarker: '<!-- BOTTOM SHEET MODAL (FILTROS AVANÇADOS DE CONTAS) -->'
        },
        {
            file: 'pages/mobile/settings.html',
            startMarker: 'id="mobileBudgetSheet"',
            endMarker: '<!-- TOAST -->'
        },
        {
            file: 'pages/mobile/settings.html',
            startMarker: 'function showMobileIframeBioNotice()',
            endMarker: 'let deferredPrompt = null;'
        }
    ];

    for (const check of modalSliceChecks) {
        const html = read(check.file);
        const startIdx = html.indexOf(check.startMarker);
        const endIdx = html.indexOf(check.endMarker, startIdx);
        assert(startIdx !== -1 && endIdx !== -1 && endIdx > startIdx, `Markers not found in ${check.file}: ${check.startMarker}`);
        const slice = html.slice(startIdx, endIdx);
        const inlineMatches = slice.match(/\sstyle\s*=/g);
        assert(
            !inlineMatches,
            `Found ${inlineMatches ? inlineMatches.length : 0} leftover inline style="..." attributes in ${check.file} between ${check.startMarker} and ${check.endMarker}`
        );
    }

    // Also verify loadMobileCategoriesAndBudgets in settings.html only uses dynamic category color style
    const settingsHtml = read('pages/mobile/settings.html');
    const catBudgetFn = settingsHtml.slice(
        settingsHtml.indexOf('async function loadMobileCategoriesAndBudgets()'),
        settingsHtml.indexOf('function saveMobileCategoryBudgets()')
    );
    const catInlineStyles = [...catBudgetFn.matchAll(/style="([^"]*)"/g)].map(m => m[1]);
    assert.strictEqual(
        catInlineStyles.length,
        1,
        `Expected only 1 dynamic dot style in loadMobileCategoriesAndBudgets, got: ${JSON.stringify(catInlineStyles)}`
    );
    assert(
        catInlineStyles[0].includes('c.color'),
        `Expected dynamic category color style, got: ${catInlineStyles[0]}`
    );

    console.log('✅ All Dark Mode modal CSS rules, dark-theme contrast tokens, and zero-inline-modal checks passed!');
}

run();
