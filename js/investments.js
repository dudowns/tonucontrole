// ============================================
// INVESTIMENTOS - TonuControle
// VERSÃO COMPLETA FINAL - CORRIGIDA
// ============================================

console.log('📈 Investments.js carregado');

// Aliases de helpers globais (definidos em js/core.js)
var formatCurrency = window.formatCurrency;
var formatDate = window.formatDate;
var toggleTheme = window.toggleTheme;
var colorTo15PercentAlpha = window.colorTo15PercentAlpha;
var getToday = window.getToday;
var sanitizeString = window.sanitizeString;

// ============================================
// ANIMAÇÃO DE CARREGAMENTO
// ============================================
function showLoadingAnimation() {
    const mainContent = document.getElementById('mainContent');
    if (mainContent) {
        mainContent.style.opacity = '0';
        mainContent.style.transform = 'translateY(12px)';
        mainContent.style.transition = 'all 0.4s ease';
        setTimeout(() => {
            mainContent.style.opacity = '1';
            mainContent.style.transform = 'translateY(0)';
        }, 150);
    }
}

// ============================================
// BRAPI CONFIG
// ============================================
var BRAPI_TOKEN = (typeof window !== 'undefined' && window.BRAPI_TOKEN)
    || (window.__TONU_CONFIG__ && window.__TONU_CONFIG__.brapiToken)
    || (window.APP_CONFIG && window.APP_CONFIG.BRAPI_TOKEN)
    || '';
if (typeof window !== 'undefined') window.BRAPI_TOKEN = BRAPI_TOKEN;

// ============================================
// ESTADO
// ============================================
let currentUser = null;
let allTransactions = [];
let allDividends = [];
let allCorporateEvents = [];
let positions = [];
let quotes = new Map();
let selectedClass = 'Todos';
let selectedPeriod = '12m';
let selectedEvolutionClass = 'all';
let selectedPieClass = 'all';
let patrimonyChart = null;
let selectedPatrimonyBarIndex = null;
let hoveredPatrimonyBarIndex = null;
let pieChart = null;
let dividendsChart = null;
let dividendsPieChart = null;
let isUsingRealQuotes = false;
let currentTab = 'carteira';
let editingTransactionId = null;
let portfolioSearchQuery = '';
let desktopBindingsInitialized = false;
let desktopRefreshSeq = 0;

var INVEST_QUOTES_CACHE_TTL_MS = 10 * 60 * 1000;
var INVEST_HIST_CACHE_TTL_MS = 60 * 60 * 1000;

// ============================================
// FUNÇÕES AUXILIARES
// ============================================
// Lista de Units/Ações brasileiras que terminam em 11 (mas são AÇÕES, não FIIs)
var KNOWN_STOCK_UNITS = (typeof window !== 'undefined' && window.KNOWN_STOCK_UNITS) || (typeof globalThis !== 'undefined' && globalThis.KNOWN_STOCK_UNITS) || new Set([
    'TAEE11', 'SANB11', 'SAPR11', 'KLBN11', 'ALUP11', 'BPAC11', 'ENGI11', 'CPLE11',
    'SULA11', 'TIET11', 'BIDI11', 'RPMG11', 'MODL11', 'IGTI11', 'VVAR11', 'STBP11',
    'AESB11', 'ELET11', 'PPLA11', 'ALLD11', 'ENEV11', 'BMEB11', 'BMGB11', 'BRAP11',
    'CAMB11', 'CURY11', 'EMAE11', 'LCAM11', 'MOVI11', 'ODPV11', 'PARD11', 'RANI11',
    'RAPT11', 'SIMH11', 'TRIS11', 'TUPY11', 'VAMO11', 'VBBR11', 'VULC11', 'WHRL11'
]);

// Lista de ETFs brasileiros negociados na B3 terminados em 11
var KNOWN_ETFS = (typeof window !== 'undefined' && window.KNOWN_ETFS) || (typeof globalThis !== 'undefined' && globalThis.KNOWN_ETFS) || new Set([
    'BOVA11', 'SMAL11', 'IVVB11', 'HASH11', 'XINA11', 'GOLD11', 'NASD11', 'SPXI11',
    'WRLD11', 'DIVO11', 'MATB11', 'FIND11', 'BRAX11', 'PIBB11', 'ECOO11', 'ISUS11',
    'GENB11', 'ACWI11', 'BBSD11', 'TECB11', 'DNAI11', 'MILL11', 'SHOT11', 'REVE11',
    'BBOV11', 'USTK11', 'HTEK11', 'BDEF11', 'BDIV11', 'NSDV11', 'QETH11', 'QBTC11',
    'CRPT11', 'DEFI11', 'WEB311', 'META11', 'NFTS11', 'BLOK11', 'ETHE11', 'BITH11'
]);

function canonicalizePortfolioTicker(ticker) {
    if (!ticker) return '';
    const raw = String(ticker).toUpperCase().trim();
    if (!raw) return '';
    const withoutSa = raw.replace(/\.SA$/, '');
    const fracMatch = withoutSa.match(/^([A-Z]{4}\d{1,2})F$/);
    if (fracMatch) return fracMatch[1];
    return withoutSa;
}

function normalizeQuoteLookupTicker(ticker) {
    return canonicalizePortfolioTicker(ticker);
}

function isValidQuoteQueryTicker(ticker) {
    if (!ticker) return false;
    const raw = String(ticker).toUpperCase().trim();
    const lookup = normalizeQuoteLookupTicker(raw);
    if (!lookup || lookup.length < 3) return false;
    if (isTesouroTicker(raw) || isTesouroTicker(lookup)) return false;
    return /^[A-Z0-9.\-]{3,}$/.test(raw);
}

function getQuoteForTicker(ticker) {
    if (!ticker) return undefined;
    const raw = String(ticker).toUpperCase().trim();
    const lookup = normalizeQuoteLookupTicker(raw);
    const noSa = raw.replace(/\.SA$/, '');
    return quotes.get(raw)
        || (lookup ? quotes.get(lookup) : undefined)
        || (noSa ? quotes.get(noSa) : undefined)
        || (lookup ? quotes.get(`${lookup}.SA`) : undefined);
}

function setQuoteEntry(rawTicker, quoteData) {
    const raw = String(rawTicker || '').toUpperCase().trim();
    if (!raw) return;
    const noSa = raw.replace(/\.SA$/, '');
    const lookup = normalizeQuoteLookupTicker(raw);
    quotes.set(raw, quoteData);
    if (noSa) quotes.set(noSa, quoteData);
    if (lookup) {
        quotes.set(lookup, quoteData);
        quotes.set(`${lookup}.SA`, quoteData);
    }
}

function getHistoricalMapForTicker(ticker) {
    if (!ticker) return undefined;
    const raw = String(ticker).toUpperCase().trim();
    const lookup = normalizeQuoteLookupTicker(raw);
    const noSa = raw.replace(/\.SA$/, '');
    return historicalMonthlyQuotes.get(lookup)
        || historicalMonthlyQuotes.get(raw)
        || historicalMonthlyQuotes.get(noSa)
        || (lookup ? historicalMonthlyQuotes.get(`${lookup}.SA`) : undefined);
}

function inferClass(ticker) {
    if (!ticker) return 'Ações';
    const raw = String(ticker).toUpperCase().trim();
    const tk = canonicalizePortfolioTicker(raw);

    // 1. TAESA e Units de Ações terminadas em 11 (ex: TAEE11, SANB11, SAPR11, KLBN11, ALUP11)
    if (tk.startsWith('TAEE') || KNOWN_STOCK_UNITS.has(tk) || KNOWN_STOCK_UNITS.has(raw)) {
        return 'Ações';
    }

    // 2. ETFs
    if (KNOWN_ETFS.has(tk) || KNOWN_ETFS.has(raw) || /^(IVVB|BOVA|SMAL|DIVO|HASH|GOLD|XINA|EURP|NASD|QQQ|SPXI|WRLD)/.test(tk)) {
        return 'ETFs';
    }

    // 3. Tesouro Direto
    if (/^(TESOURO|LFT|LTN|NTNB|NTNF|IPCA|PREFIXADO|SELIC)/.test(tk)) {
        return 'Tesouro';
    }

    // 4. BDRs
    if (tk.endsWith('34') || tk.endsWith('35')) {
        return 'BDRs';
    }

    // 5. Ações padrão B3 (ON, PN com finais 2, 3, 4, 5, 6 ou fracionário F)
    if (/^[A-Z]{4}[23456]$/.test(tk)) {
        return 'Ações';
    }

    // 6. FIIs (fundos imobiliários terminados em 11 ou 11B ou prefixos conhecidos)
    if (/^(KN|HGLG|MXRF|GGRC|RZTR|XPLG|VISC|BTLG|CPTS|IRDM|BCFF|MALL|HFOF|XPML|KNSC|RECR|HGRE|TRXF|TGAR|VILG|RECT|RBRF|RBRP|MCCI|PVBI|VRTA|ALZR|LVBI|JSRE|PATL|DEVA|RBVA|HCTR|VINO|URPR|SNFF|BARI|HSAF|KORE|MCHF|VGIP|VGIR|RBRY|KNIP|KNRI|KNCR)/.test(tk) || tk.endsWith('11') || tk.endsWith('11B')) {
        return 'FIIs';
    }

    // Tickers com 3 ou 4 letras
    if (/^[A-Z]{3,4}$/.test(tk) && !/^(FII|ETF|TESOURO)/.test(tk)) {
        return 'Ações';
    }

    return 'Ações';
}

function normalizeClass(cls) {
    if (!cls) return 'Ações';
    const upper = cls.toUpperCase().trim();
    if (upper === 'FII' || upper === 'FIIS') return 'FIIs';
    if (upper === 'ETF' || upper === 'ETFS') return 'ETFs';
    if (upper === 'TESOURO' || upper === 'TESOURO DIRETO') return 'Tesouro';
    if (upper === 'BDR' || upper === 'BDRS') return 'BDRs';
    if (upper === 'AÇÃO' || upper === 'ACOES' || upper === 'AÇÕES' || upper === 'ACAO') return 'Ações';
    if (['Ações', 'FIIs', 'ETFs', 'Tesouro', 'BDRs'].includes(cls)) return cls;
    return 'Ações';
}

function parseBrazilianNumber(value) {
    if (value === null || value === undefined || value === '') return 0;
    if (typeof value === 'number') return isNaN(value) ? 0 : value;

    let str = String(value).trim();
    str = str.replace(/[R$€\s]/gi, '');

    if (str.includes('.') && str.includes(',')) {
        str = str.replace(/\./g, '').replace(',', '.');
    } else if (str.includes(',')) {
        str = str.replace(',', '.');
    } else if (str.includes('.')) {
        const parts = str.split('.');
        if (parts.length > 2) {
            str = parts.join('');
        } else if (parts[1] && parts[1].length === 2) {
            // 1 ponto com 2 casas: decimal (mantém como está)
        } else if (parts[1] && parts[1].length === 3) {
            const beforeDigits = parts[0].length;
            if (beforeDigits === 1) {
                // Decimal (ex: "1.250" -> 1.25)
            } else {
                // Milhar (ex: "10.500" -> 10500)
                str = parts[0] + parts[1];
            }
        }
    }

    const parsed = parseFloat(str);
    return isNaN(parsed) ? 0 : parsed;
}

function parseNumberInput(value) {
    return parseBrazilianNumber(value);
}

function parsePriceInput(value) {
    return parseBrazilianNumber(value);
}

// ============================================
// MODAL CONTROLS
// ============================================
function openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    document.querySelectorAll('.modal-overlay.active').forEach(m => {
        m.classList.remove('active');
        m.classList.add('hidden');
    });
    modal.classList.remove('hidden');
    modal.classList.add('active');
    document.body.classList.add('no-scroll');
}

function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (!modal) return;
    modal.classList.remove('active');
    modal.classList.add('hidden');
    const anyOpen = document.querySelectorAll('.modal-overlay.active').length === 0;
    if (anyOpen) {
        document.body.classList.remove('no-scroll');
    }
}

function closeAllModals() {
    document.querySelectorAll('.modal-overlay.active').forEach(m => {
        m.classList.remove('active');
        m.classList.add('hidden');
    });
    document.body.classList.remove('no-scroll');
}

document.addEventListener('click', (e) => {
    if (e.target.classList.contains('modal-overlay')) {
        closeModal(e.target.id);
    }
    if (selectedPatrimonyBarIndex !== null) {
        const wrap = document.getElementById('patrimonyChart')?.closest('.chart-wrap');
        if (wrap && !wrap.contains(e.target)) {
            selectedPatrimonyBarIndex = null;
            if (patrimonyChart) patrimonyChart.update('none');
            const tooltipEl = wrap.querySelector('.custom-chart-tooltip');
            if (tooltipEl) {
                tooltipEl.style.opacity = '0';
                tooltipEl.classList.remove('pinned');
            }
        }
    }
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
        closeAllModals();
    }
});

// ============================================
// RELATÓRIO DE IMPOSTO DE RENDA (IR)
// ============================================
window.openIRReportModal = function() {
    if (window.TonuIRReport && typeof window.TonuIRReport.showIRReportModal === 'function') {
        window.TonuIRReport.showIRReportModal(allTransactions, allDividends, allCorporateEvents);
    } else {
        if (typeof showToast === 'function') showToast('Carregando relatório de IR...', 'info');
        else console.info('Carregando relatório de IR...');
    }
};

// ============================================
// OPERAÇÃO MODAL
// ============================================
function openOperationModal() {
    editingTransactionId = null;
    const form = document.getElementById('operationForm');
    if (form) form.reset();
    const dateInput = document.getElementById('opDate');
    if (dateInput) dateInput.value = getToday();
    const totalEl = document.getElementById('opTotalValue');
    if (totalEl) totalEl.value = '';
    const hint = document.getElementById('tickerHint');
    if (hint) {
        hint.textContent = 'Digite o código do ativo.';
        hint.className = 'help-text';
    }
    const typeSelect = document.getElementById('opType');
    if (typeSelect) typeSelect.value = 'Compra';
    const title = document.getElementById('operationModalTitle');
    if (title) title.textContent = '📊 Nova Operação';
    const saveBtn = document.getElementById('saveOperationBtn');
    if (saveBtn) {
        saveBtn.textContent = '💾 Salvar operação';
    }
    const modalHeader = document.querySelector('#operationModal .modal-header');
    if (modalHeader) {
        modalHeader.style.borderLeftColor = '';
    }
    openModal('operationModal');
}

function closeOperationModal() {
    closeModal('operationModal');
}

// ============================================
// PROVENTO MODAL
// ============================================
function populateUserHeldTickers() {
    const datalist = document.getElementById('userHeldTickersList');
    if (!datalist) return;
    datalist.innerHTML = '';

    if (Array.isArray(positions) && positions.length > 0) {
        positions.forEach(pos => {
            const ticker = (pos.ticker || '').toUpperCase().trim();
            if (!ticker) return;
            const opt = document.createElement('option');
            opt.value = ticker;
            opt.label = `${pos.quantity || 0} cotas/ações em custódia`;
            datalist.appendChild(opt);
        });
    }
}

function onDividendTickerInput(e) {
    const ticker = (e.target.value || '').toUpperCase().trim();
    const hint = document.getElementById('divTickerHint');
    const typeSelect = document.getElementById('divType');
    const qtyInput = document.getElementById('divQuantity');

    if (!ticker) {
        if (hint) hint.textContent = 'Digite o ticker do ativo ou selecione da sua carteira';
        return;
    }

    const pos = Array.isArray(positions) ? positions.find(p => (p.ticker || '').toUpperCase() === ticker) : null;

    if (pos) {
        if (hint) {
            hint.innerHTML = `<span class="invest-hint-success"><i class="fas fa-check-circle"></i> Na sua carteira: <strong>${pos.quantity} cotas/ações</strong></span>`;
        }
        if (qtyInput && (!qtyInput.value || qtyInput.dataset.autoFilled === 'true')) {
            qtyInput.value = pos.quantity;
            qtyInput.dataset.autoFilled = 'true';
            calcDividendTotal();
        }
    } else {
        if (hint) hint.textContent = 'Ativo fora da carteira atual (será registrado normalmente)';
    }

    if (typeSelect && (!typeSelect.dataset.userChanged || typeSelect.dataset.userChanged === 'false')) {
        const cls = typeof inferClass === 'function' ? inferClass(ticker) : '';
        if (cls === 'FIIs' || cls === 'FII') {
            typeSelect.value = 'Rendimento';
        } else {
            typeSelect.value = 'Dividendo';
        }
    }
}
window.onDividendTickerInput = onDividendTickerInput;
window.populateUserHeldTickers = populateUserHeldTickers;

function openDividendModal(id = null) {
    const form = document.getElementById('dividendForm');
    if (form) form.reset();
    const titleEl = document.getElementById('dividendModalTitle');
    const submitBtn = form?.querySelector('button[type="submit"]');
    populateUserHeldTickers();

    const hint = document.getElementById('divTickerHint');
    if (hint) hint.textContent = 'Digite o ticker do ativo ou selecione da sua carteira';

    if (id) {
        const item = allDividends.find(d => String(d.id) === String(id));
        if (item) {
            if (titleEl) titleEl.textContent = 'Editar Provento';
            if (submitBtn) submitBtn.innerHTML = '<i class="fas fa-save"></i> Atualizar Provento';
            if (form) form.dataset.editId = id;
            if (document.getElementById('divTicker')) document.getElementById('divTicker').value = item.ticker || '';
            if (document.getElementById('divType')) document.getElementById('divType').value = item.type || 'Dividendo';
            if (document.getElementById('divQuantity')) {
                const qEl = document.getElementById('divQuantity');
                qEl.value = getDividendQuantity(item) || '';
                delete qEl.dataset.autoFilled;
            }
            if (document.getElementById('divUnitValue')) {
                const uVal = getDividendUnitValue(item) || 0;
                document.getElementById('divUnitValue').value = uVal.toFixed(2).replace('.', ',');
            }
            const dataCom = extractDataCom(item);
            if (document.getElementById('divDateCom')) {
                document.getElementById('divDateCom').value = dataCom || '';
            }
            if (document.getElementById('divDate')) {
                document.getElementById('divDate').value = getDividendISODate(item) || item.date || '';
            }
            if (document.getElementById('divTotalValue')) {
                document.getElementById('divTotalValue').value = formatCurrency(getDividendTotalValue(item));
            }
            if (document.getElementById('divNote')) {
                const cleanNote = (item.note || '').replace(/\[?DataCom:\s*[^\]\s;]+\]?\s*/i, '').trim();
                document.getElementById('divNote').value = cleanNote;
            }
            openModal('dividendModal');
            return;
        }
    }

    if (titleEl) titleEl.textContent = 'Registrar Provento';
    if (submitBtn) submitBtn.innerHTML = '<i class="fas fa-save"></i> Salvar Provento';
    if (form) delete form.dataset.editId;
    const dateInput = document.getElementById('divDate');
    if (dateInput) dateInput.value = getToday();
    const dateComInput = document.getElementById('divDateCom');
    if (dateComInput) dateComInput.value = '';
    const totalEl = document.getElementById('divTotalValue');
    if (totalEl) totalEl.value = '';
    const qInput = document.getElementById('divQuantity');
    if (qInput) delete qInput.dataset.autoFilled;
    openModal('dividendModal');
}

function closeDividendModal() {
    const form = document.getElementById('dividendForm');
    if (form) delete form.dataset.editId;
    closeModal('dividendModal');
}

// ============================================
// TICKER AUTO-CLASS
// ============================================
function onTickerInput(e) {
    const ticker = e.target.value.toUpperCase().trim();
    const hint = document.getElementById('tickerHint');
    if (!hint) return;
    if (ticker.length < 2) {
        hint.textContent = 'Digite o código do ativo.';
        hint.className = 'help-text';
        return;
    }
    const suggested = inferClass(ticker);
    const classSelect = document.getElementById('opClass');
    if (suggested && classSelect) {
        classSelect.value = suggested;
        hint.textContent = `🔍 Classe sugerida: ${suggested}`;
        hint.className = 'help-text success';
    } else {
        hint.textContent = 'Digite um ticker válido.';
        hint.className = 'help-text error';
    }
}

// ============================================
// ATUALIZAR VALOR TOTAL
// ============================================
function updateTotalValue() {
    const qty = parseNumberInput(document.getElementById('opQuantity')?.value);
    const price = parsePriceInput(document.getElementById('opUnitPrice')?.value);
    const total = qty * price;
    const totalEl = document.getElementById('opTotalValue');
    if (totalEl) {
        totalEl.value = total > 0 ? total.toFixed(2).replace('.', ',') : '';
    }
}

function calcDividendTotal() {
    const qty = parseNumberInput(document.getElementById('divQuantity')?.value);
    const unit = parsePriceInput(document.getElementById('divUnitValue')?.value);
    const total = qty * unit;
    const totalEl = document.getElementById('divTotalValue');
    if (totalEl) {
        totalEl.value = total > 0 ? total.toFixed(2).replace('.', ',') : '0,00';
    }
}

// ============================================
// INICIALIZAÇÃO
// ============================================
document.addEventListener('DOMContentLoaded', async () => {
    showLoadingAnimation();

    try {
        let user = null;
        if (window.getAuthenticatedUser) user = await window.getAuthenticatedUser();
        if (!user && window.supabaseOffline) user = await window.supabaseOffline.isAuthenticated();
        if (!user && supabaseClient && supabaseClient.auth) {
            try {
                const { data: sessData } = await supabaseClient.auth.getSession();
                user = sessData?.session?.user;
                if (!user) {
                    const { data: userData } = await supabaseClient.auth.getUser();
                    user = userData?.user;
                }
            } catch (_) {}
        }
        if (!user) {
            try {
                const s = sessionStorage.getItem('tonu_user');
                if (s) { const p = JSON.parse(s); user = p.user || p; }
            } catch (_) {}
        }
        if (!user) {
            try {
                const off = localStorage.getItem('tonu_offline_session');
                if (off) { const p = JSON.parse(off); user = p.user || p; }
            } catch (_) {}
        }
        if (!user) {
            window.location.href = '../index.html';
            return;
        }
        currentUser = user;
        console.log('✅ Usuário autenticado:', currentUser.email);

        // Limpeza de qualquer dado ou flag de demonstração residual
        localStorage.removeItem('tonu_is_demo_active');
        localStorage.removeItem('tonucontrole_is_demo_dividends');
        localStorage.removeItem('tonucontrole_dividends_demo');
        localStorage.removeItem('tonu_dividends_demo');
        localStorage.removeItem('tonu_demo_transactions');
    } catch (e) {
        console.error('❌ Erro na autenticação:', e);
        window.location.href = '../index.html';
        return;
    }

    // ITEM 7: Visibilidade de Eventos Corporativos (Escondido por padrão)
    function applyCorporateEventsVisibility() {
        const isEnabled = localStorage.getItem('tonu_pref_corporate_events') === 'true';
        const pcHeaderBtn = document.getElementById('btnCorpEventHeader');
        const pcTabBtn = document.getElementById('tabBtnEventosPC');
        const mobileTabBtn = document.getElementById('tabBtnEventos');
        if (pcHeaderBtn) pcHeaderBtn.style.display = isEnabled ? 'inline-flex' : 'none';
        if (pcTabBtn) pcTabBtn.style.display = isEnabled ? 'inline-flex' : 'none';
        if (mobileTabBtn) mobileTabBtn.style.display = isEnabled ? 'inline-flex' : 'none';
    }
    applyCorporateEventsVisibility();
    window.applyCorporateEventsVisibility = applyCorporateEventsVisibility;
    initInvestmentsDesktopBindings();

    const opDate = document.getElementById('opDate');
    const divDate = document.getElementById('divDate');
    if (opDate) opDate.value = getToday();
    if (divDate) divDate.value = getToday();

    const opQuantity = document.getElementById('opQuantity');
    const opUnitPrice = document.getElementById('opUnitPrice');
    const opTicker = document.getElementById('opTicker');

    if (opQuantity) opQuantity.addEventListener('input', updateTotalValue);
    if (opUnitPrice) opUnitPrice.addEventListener('input', updateTotalValue);
    if (opTicker) opTicker.addEventListener('input', onTickerInput);

    const divQuantity = document.getElementById('divQuantity');
    const divUnitValue = document.getElementById('divUnitValue');
    if (divQuantity) divQuantity.addEventListener('input', calcDividendTotal);
    if (divUnitValue) divUnitValue.addEventListener('input', calcDividendTotal);

    document.querySelectorAll('.tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = btn.dataset.tab;
            if (tab) switchTab(tab);
        });
    });

    document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const cls = btn.dataset.class;
            if (cls) filterByClass(cls);
        });
    });

    document.querySelectorAll('.period-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const period = btn.dataset.period;
            if (period) {
                selectedPeriod = period;
                renderChart();
            }
        });
    });

    await refreshDashboard();
    await loadDividends();

    // Restaura aba ativa caso presente na URL ou sessão
    const hashTab = (window.location.hash || '').replace('#', '').trim();
    if (['carteira', 'lancamentos', 'proventos', 'eventos'].includes(hashTab)) {
        switchTab(hashTab);
    }
});

// ============================================
// SWITCH TAB
// ============================================
async function switchTab(tab) {
    currentTab = tab;
    try {
        if (window.location.hash !== `#${tab}`) {
            history.replaceState(null, '', `#${tab}`);
        }
    } catch (e) {}

    document.querySelectorAll('.tab-btn').forEach(btn => {
        const isActive = btn.dataset.tab === tab;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', String(isActive));
    });
    document.querySelectorAll('.tab-content').forEach(content => {
        content.classList.toggle('active', content.id === `tab-${tab}`);
    });
    if (tab === 'proventos') {
        if (!allDividends || allDividends.length === 0) {
            await loadDividends();
        } else {
            populateProventosFilterDropdowns();
            updateProventosSummary();
            renderDividendsChart();
            renderDividendsPieChart();
            renderProventosHistoryTable();
            renderProventosListTable();
        }
    }
    if (tab === 'lancamentos') {
        renderTransactions();
    }
    if (tab === 'carteira') {
        renderChart();
        renderPieChart();
        const portfolioContainer = document.querySelector('.portfolio-container');
        if (portfolioContainer) {
            portfolioContainer.style.opacity = '0';
            portfolioContainer.style.transform = 'translateY(12px)';
            portfolioContainer.style.transition = 'all 0.4s ease';
            setTimeout(() => {
                portfolioContainer.style.opacity = '1';
                portfolioContainer.style.transform = 'translateY(0)';
            }, 150);
        }
    }
    if (tab === 'eventos') {
        renderCorporateEvents();
    }
}

// ============================================
// FILTRO POR CLASSE
// ============================================
function filterByClass(cls) {
    selectedClass = cls;
    document.querySelectorAll('.filter-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.class === cls);
    });
    renderTable();
}

// ============================================
// CARREGAR DADOS
// ============================================
async function refreshDashboard() {
    const refreshSeq = ++desktopRefreshSeq;
    const chartLoading = document.getElementById('chartLoading');
    if (chartLoading) chartLoading.classList.remove('hidden');

    try {
        await Promise.allSettled([
            loadTransactions(),
            loadCorporateEvents()
        ]);
        if (refreshSeq !== desktopRefreshSeq) return;

        buildPositions();
        await Promise.allSettled([
            fetchQuotes(undefined, { skipRender: true }),
            fetchHistoricalMonthlyQuotes({ skipRender: true })
        ]);
        if (refreshSeq !== desktopRefreshSeq) return;

        decoratePositions();
        updateSummary();
        updateClassCounts();
        renderTable();
        renderTransactions();
        renderCorporateEvents();
        updateQuoteStatus();
        renderChart();
        renderPieChart();

    } catch (error) {
        console.error('❌ Erro ao carregar investimentos:', error);
        showToast('Erro ao carregar dados', 'error');
    } finally {
        if (refreshSeq === desktopRefreshSeq && chartLoading) {
            chartLoading.classList.add('hidden');
        }
    }
}

async function loadTransactions() {
    try {
        let loaded = [];
        let fetchedFromDb = false;

        if (!currentUser || !currentUser.id) {
            try {
                if (window.getAuthenticatedUser) {
                    currentUser = await window.getAuthenticatedUser();
                }
                if (!currentUser && window.supabaseClient?.auth?.getUser) {
                    const { data } = await window.supabaseClient.auth.getUser();
                    currentUser = data?.user || null;
                }
                if (!currentUser && typeof sessionStorage !== 'undefined') {
                    const raw = sessionStorage.getItem('tonu_user');
                    if (raw) currentUser = JSON.parse(raw).user || JSON.parse(raw);
                }
            } catch (_) {}
        }

        if (currentUser && currentUser.id && typeof supabaseClient !== 'undefined') {
            try {
                let { data, error } = await supabaseClient
                    .from('investments')
                    .select('*')
                    .eq('user_id', currentUser.id)
                    .order('date', { ascending: true });

                if (!error && data && data.length > 0) {
                    loaded = data;
                    fetchedFromDb = true;
                } else if (currentUser && currentUser.id) {
                    const fallback = await supabaseClient
                        .from('investments')
                        .select('*')
                        .eq('user_id', currentUser.id)
                        .order('date', { ascending: true });
                    if (!fallback.error && fallback.data && fallback.data.length > 0) {
                        loaded = fallback.data;
                        fetchedFromDb = true;
                    }
                }
            } catch (dbErr) {
                console.warn('⚠️ Falha ao buscar transações de investimento do Supabase:', dbErr);
            }
        }

        if (fetchedFromDb && loaded.length > 0) {
            allTransactions = loaded.map(inv => {
                const tk = (inv.ticker || '').toUpperCase().trim();
                const correctCls = typeof resolveAssetClass === 'function' ? resolveAssetClass(tk, inv.asset_class) : (KNOWN_STOCK_UNITS.has(tk) ? 'Ações' : inv.asset_class);
                if (correctCls && correctCls !== inv.asset_class) {
                    inv.asset_class = correctCls;
                    if (window.supabaseClient && inv.id && !String(inv.id).startsWith('offline_')) {
                        window.supabaseClient.from('investments').update({ asset_class: correctCls }).eq('id', inv.id).eq('user_id', currentUser.id).catch(() => {});
                    }
                }
                return inv;
            });
            if (window.tonuSync && currentUser?.id) {
                window.tonuSync.setCachedInvestments(currentUser.id, allTransactions);
            }
            localStorage.removeItem('tonu_is_demo_active');
            updateGlobalDemoUI(false);
            console.log('📊 Transações reais carregadas do backend:', allTransactions.length);
            return;
        }

        // Tenta fallback para o cache canônico IndexedDB antes de considerar demo
        if (!fetchedFromDb && window.tonuSync && currentUser?.id) {
            const cached = await window.tonuSync.getCachedInvestments(currentUser.id);
            if (cached && cached.length > 0) {
                allTransactions = cached.map(inv => {
                    const tk = (inv.ticker || '').toUpperCase().trim();
                    const correctCls = typeof resolveAssetClass === 'function' ? resolveAssetClass(tk, inv.asset_class) : (KNOWN_STOCK_UNITS.has(tk) ? 'Ações' : inv.asset_class);
                    if (correctCls && correctCls !== inv.asset_class) {
                        inv.asset_class = correctCls;
                    }
                    return inv;
                });
                localStorage.removeItem('tonu_is_demo_active');
                updateGlobalDemoUI(false);
                console.log('📊 Transações reais carregadas do IndexedDB offline:', allTransactions.length);
                return;
            }
        }

        const isDemo = localStorage.getItem('tonu_is_demo_active') === 'true';
        if (isDemo) {
            allTransactions = generateDemoTransactions();
            applyDemoQuotes();
            updateGlobalDemoUI(true);
            console.log('📊 Transações de demonstração ativas:', allTransactions.length);
        } else {
            allTransactions = [];
            updateGlobalDemoUI(false);
            console.log('📊 Nenhuma transação registrada. Pronto para novos lançamentos.');
        }

    } catch (error) {
        console.error('❌ Erro ao carregar transações:', error);
        const isDemo = localStorage.getItem('tonu_is_demo_active') === 'true';
        if (isDemo) {
            allTransactions = generateDemoTransactions();
            applyDemoQuotes();
            updateGlobalDemoUI(true);
        } else {
            allTransactions = [];
            updateGlobalDemoUI(false);
        }
    }
}

// ============================================
// SALVAR OPERAÇÃO
// ============================================
async function saveOperation(e) {
    if (e) e.preventDefault();

    const btn = e.target.querySelector('button[type="submit"]');
    const originalText = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Salvando...';

    try {
        const ticker = document.getElementById('opTicker')?.value.toUpperCase().trim() || '';
        const type = document.getElementById('opType')?.value || '';
        const quantityStr = document.getElementById('opQuantity')?.value || '0';
        const unitPriceStr = document.getElementById('opUnitPrice')?.value || '0';
        const date = document.getElementById('opDate')?.value || '';
        let assetClass = document.getElementById('opClass')?.value || 'Ações';
        const note = document.getElementById('opNote')?.value || '';

        const quantity = parseNumberInput(quantityStr);
        const unitPrice = parsePriceInput(unitPriceStr);
        const totalValue = quantity * unitPrice;

        if (!ticker) {
            showToast('❌ Digite o ticker do ativo', 'error');
            btn.disabled = false;
            btn.innerHTML = originalText;
            return;
        }

        if (!type) {
            showToast('❌ Selecione o tipo de operação', 'error');
            btn.disabled = false;
            btn.innerHTML = originalText;
            return;
        }

        if (!quantity || quantity <= 0) {
            showToast('❌ Digite uma quantidade válida', 'error');
            btn.disabled = false;
            btn.innerHTML = originalText;
            return;
        }

        if (!unitPrice || unitPrice <= 0) {
            showToast('❌ Digite um preço unitário válido', 'error');
            btn.disabled = false;
            btn.innerHTML = originalText;
            return;
        }

        if (!date) {
            showToast('❌ Selecione a data da operação', 'error');
            btn.disabled = false;
            btn.innerHTML = originalText;
            return;
        }

        const cleanTk = ticker.toUpperCase().trim();
        if (typeof resolveAssetClass === 'function') {
            assetClass = resolveAssetClass(cleanTk, assetClass);
        } else if (KNOWN_STOCK_UNITS.has(cleanTk)) {
            assetClass = 'Ações';
        } else if (!assetClass || assetClass === '') {
            assetClass = inferClass(cleanTk) || 'Ações';
        }

        const validClasses = ['Ações', 'FIIs', 'ETFs', 'Tesouro', 'BDRs'];
        if (!validClasses.includes(assetClass)) {
            assetClass = 'Ações';
        }

        const data = {
            user_id: currentUser.id,
            ticker: ticker,
            type: type,
            quantity: quantity,
            unit_price: unitPrice,
            total_value: totalValue,
            date: date,
            asset_class: assetClass,
            note: note || null
        };

        let isOnline = navigator.onLine && window.supabaseClient && currentUser?.id;
        if (isOnline) {
            try {
                if (editingTransactionId) {
                    const { error } = await supabaseClient
                        .from('investments')
                        .update(data)
                        .eq('id', editingTransactionId)
                        .eq('user_id', currentUser.id);

                    if (error) throw error;
                    showToast(`✅ Operação atualizada com sucesso!`, 'success');
                } else {
                    const { error } = await supabaseClient
                        .from('investments')
                        .insert([data]);

                    if (error) throw error;
                    showToast(`✅ ${type} de ${ticker} registrada com sucesso!`, 'success');
                }
            } catch (netErr) {
                console.warn('⚠️ Falha online ao salvar operação, enfileirando offline:', netErr);
                isOnline = false;
            }
        }

        if (!isOnline) {
            if (editingTransactionId) {
                allTransactions = allTransactions.map(t => String(t.id) === String(editingTransactionId) ? { ...t, ...data } : t);
                if (window.tonuSync) {
                    await window.tonuSync.enqueue('UPDATE_INVESTMENT', { id: editingTransactionId, ...data });
                    await window.tonuSync.setCachedInvestments(currentUser.id, allTransactions);
                }
            } else {
                const offlineId = 'offline_inv_' + Date.now();
                const newOp = { id: offlineId, ...data, created_at: new Date().toISOString() };
                allTransactions.push(newOp);
                if (window.tonuSync) {
                    await window.tonuSync.enqueue('INSERT_INVESTMENT', data);
                    await window.tonuSync.setCachedInvestments(currentUser.id, allTransactions);
                }
            }
            showToast(`📦 ${type} de ${ticker} salva offline! Será sincronizada quando a conexão retornar.`, 'info');
        }

        closeOperationModal();
        await refreshDashboard();

    } catch (error) {
        console.error('❌ Erro ao salvar operação:', error);
        showToast('❌ Erro ao salvar operação', 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = originalText;
    }
}

// ============================================
// SALVAR PROVENTO
// ============================================
async function saveDividend(e) {
    if (e) e.preventDefault();

    const form = document.getElementById('dividendForm') || (e?.target?.tagName === 'FORM' ? e.target : e?.target?.closest('form'));
    const btn = (form ? form.querySelector('button[type="submit"]') : null) || e?.target?.querySelector?.('button[type="submit"]') || document.querySelector('#dividendForm button[type="submit"]');
    const originalText = btn ? btn.innerHTML : '<i class="fas fa-check"></i> Salvar Provento';
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<span class="spinner"></span> Salvando...';
    }

    try {
        const ticker = document.getElementById('divTicker')?.value.toUpperCase().trim() || '';
        const quantityStr = document.getElementById('divQuantity')?.value || '0';
        const unitValueStr = document.getElementById('divUnitValue')?.value || '0';
        const date = document.getElementById('divDate')?.value || '';
        const type = document.getElementById('divType')?.value || 'Dividendo';
        const note = document.getElementById('divNote')?.value || '';
        const dateCom = document.getElementById('divDateCom')?.value || '';

        const quantity = parseNumberInput(quantityStr);
        const unitValue = parsePriceInput(unitValueStr);

        if (!ticker) {
            showToast('❌ Digite o ticker do ativo', 'error');
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = originalText;
            }
            return;
        }

        if (!quantity || quantity <= 0) {
            showToast('❌ Digite uma quantidade válida', 'error');
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = originalText;
            }
            return;
        }

        if (!unitValue || unitValue <= 0) {
            showToast('❌ Digite um valor por unidade válido', 'error');
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = originalText;
            }
            return;
        }

        if (!date) {
            showToast('❌ Selecione a data do recebimento', 'error');
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = originalText;
            }
            return;
        }

        // Validação de consistência matemática: total_value = quantity * unit_value com margem de 0.01
        const expectedTotal = parseFloat((quantity * unitValue).toFixed(2));
        let totalValInput = parsePriceInput(document.getElementById('divTotalValue')?.value || '0');
        if (totalValInput <= 0) {
            totalValInput = expectedTotal;
        }

        if (Math.abs(totalValInput - expectedTotal) > 0.01) {
            const totFmt = typeof formatCurrency === 'function' ? formatCurrency(totalValInput) : totalValInput.toFixed(2);
            const expFmt = typeof formatCurrency === 'function' ? formatCurrency(expectedTotal) : expectedTotal.toFixed(2);
            showToast(`❌ Inconsistência de valores: Total (${totFmt}) não confere com Quantidade × Unitário (${expFmt})`, 'error');
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = originalText;
            }
            return;
        }

        const totalValue = expectedTotal;
        // Cálculo de valor líquido (JCP retém IR na fonte configurado em window.TONU_JCP_TAX_RATE; Dividendos e Rendimentos são isentos)
        const isJCP = type && String(type).toUpperCase().includes('JCP');
        const jcpTax = (typeof window !== 'undefined' && window.TONU_JCP_TAX_RATE !== undefined) ? window.TONU_JCP_TAX_RATE : (typeof globalThis !== 'undefined' ? globalThis.TONU_JCP_TAX_RATE : 0);
        const netValue = isJCP ? parseFloat((totalValue * (1 - jcpTax)).toFixed(2)) : totalValue;

        let finalNote = note ? note.trim() : '';
        if (dateCom) {
            finalNote = `[DataCom: ${dateCom}] ` + finalNote;
        }

        const editId = form ? form.dataset.editId : null;
        const newId = editId || ('div-' + Date.now());
        const data = {
            id: newId,
            user_id: currentUser ? currentUser.id : 'demo-user',
            ticker: ticker,
            quantity: quantity,
            unit_value: unitValue,
            total_value: totalValue,
            net_value: netValue,
            date: date,
            date_com: dateCom || null,
            type: type,
            note: finalNote.trim() || null
        };

        if (editId && currentUser && currentUser.id && typeof supabaseClient !== 'undefined' && !String(editId).startsWith('demo-') && !String(editId).startsWith('div-')) {
            try {
                const updatePayload = {
                    ticker: ticker,
                    quantity: quantity,
                    unit_value: unitValue,
                    total_value: totalValue,
                    net_value: netValue,
                    date: date,
                    date_com: dateCom || null,
                    type: type,
                    note: finalNote.trim() || null
                };

                let res = await supabaseClient
                    .from('dividends')
                    .update(updatePayload)
                    .eq('id', editId)
                    .eq('user_id', currentUser.id);

                if (res.error && res.error.code === 'PGRST204') {
                    delete updatePayload.net_value;
                    delete updatePayload.date_com;
                    await supabaseClient
                        .from('dividends')
                        .update(updatePayload)
                        .eq('id', editId)
                        .eq('user_id', currentUser.id);
                }
            } catch (err) {
                console.warn('⚠️ Supabase update warning:', err);
            }
        } else if (!editId && currentUser && currentUser.id && typeof supabaseClient !== 'undefined') {
            try {
                const insertPayload = {
                    user_id: currentUser.id,
                    ticker: ticker,
                    quantity: quantity,
                    unit_value: unitValue,
                    total_value: totalValue,
                    net_value: netValue,
                    date: date,
                    date_com: dateCom || null,
                    type: type,
                    note: finalNote.trim() || null
                };

                let { data: dbData, error } = await supabaseClient
                    .from('dividends')
                    .insert([insertPayload])
                    .select();

                if (error && error.code === 'PGRST204') {
                    delete insertPayload.net_value;
                    delete insertPayload.date_com;
                    const retry = await supabaseClient
                        .from('dividends')
                        .insert([insertPayload])
                        .select();
                    dbData = retry.data;
                }

                if (dbData && dbData[0]) {
                    data.id = dbData[0].id;
                }
            } catch (dbErr) {
                console.warn('⚠️ Supabase insert catch, fallback local:', dbErr);
            }
        }

        // Salva e atualiza o cache canônico IndexedDB
        allDividends = [data, ...allDividends.filter(d => String(d.id) !== String(data.id))];
        if (typeof window !== 'undefined') window.allDividends = allDividends;
        if (window.tonuSync && currentUser?.id) {
            if (!navigator.onLine) {
                await window.tonuSync.enqueue(editId ? 'UPDATE_DIVIDEND' : 'INSERT_DIVIDEND', data);
            }
            await window.tonuSync.setCachedDividends(currentUser.id, allDividends);
        }

        showToast(editId ? `✅ Provento de ${ticker} atualizado!` : `✅ Provento de ${ticker} registrado com sucesso!`, 'success');
        if (form) delete form.dataset.editId;
        closeDividendModal();
        await loadDividends();
        updateSummary();
        if (typeof window.checkNotifications === 'function') {
            window.checkNotifications();
        }

        if (typeof window.sendRealtimePush === 'function') {
            const valFormatted = typeof formatCurrency === 'function' ? formatCurrency(netValue || totalValue) : `R$ ${netValue || totalValue}`;
            window.sendRealtimePush({
                title: '💰 Provento Registrado!',
                body: `${ticker}: ${type} no valor de ${valFormatted}`,
                url: 'pages/investments.html',
                tag: `dividend-realtime-${Date.now()}`
            });
        }

    } catch (error) {
        console.error('❌ Erro ao salvar provento:', error);
        showToast('❌ Erro ao salvar provento', 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalText;
        }
    }
}

// ============================================
// EXCLUIR TRANSAÇÃO
// ============================================
async function deleteTransaction(id) {
    const confirmedTx = await window.TonuConfirm({
        title: 'Excluir transação?',
        message: 'Tem certeza que deseja excluir esta transação?',
        confirmText: 'Excluir',
        danger: true
    });
    if (!confirmedTx) return;

    try {
        let isOnline = navigator.onLine && window.supabaseClient && currentUser?.id;
        if (isOnline) {
            try {
                const { error } = await supabaseClient
                    .from('investments')
                    .delete()
                    .eq('id', id)
                    .eq('user_id', currentUser.id);

                if (error) throw error;
                showToast('✅ Transação excluída com sucesso!', 'success');
            } catch (netErr) {
                console.warn('⚠️ Falha online ao excluir transação, enfileirando offline:', netErr);
                isOnline = false;
            }
        }

        if (!isOnline) {
            allTransactions = allTransactions.filter(t => String(t.id) !== String(id));
            if (window.tonuSync && currentUser?.id) {
                await window.tonuSync.enqueue('DELETE_INVESTMENT', { id });
                await window.tonuSync.setCachedInvestments(currentUser.id, allTransactions);
            }
            showToast('📦 Transação excluída offline! Sincronizará quando a conexão retornar.', 'info');
        }

        await refreshDashboard();

    } catch (error) {
        console.error('❌ Erro ao excluir transação:', error);
        showToast('❌ Erro ao excluir transação', 'error');
    }
}

// ============================================
// EXCLUIR PROVENTO
// ============================================
async function deleteDividend(id) {
    const confirmedDiv = await window.TonuConfirm({
        title: 'Excluir provento?',
        message: 'Tem certeza que deseja excluir este provento?',
        confirmText: 'Excluir',
        danger: true
    });
    if (!confirmedDiv) return;

    try {
        let isOnline = navigator.onLine && window.supabaseClient && currentUser && currentUser.id && !String(id).startsWith('demo-') && !String(id).startsWith('div-');
        if (isOnline) {
            try {
                await supabaseClient
                    .from('dividends')
                    .delete()
                    .eq('id', id)
                    .eq('user_id', currentUser.id);
            } catch (err) {
                console.warn('⚠️ Supabase delete warning:', err);
                isOnline = false;
            }
        }

        allDividends = allDividends.filter(d => String(d.id) !== String(id));
        if (typeof window !== 'undefined') window.allDividends = allDividends;
        try {
            const uid = currentUser ? currentUser.id : 'demo';
            [`tonucontrole_dividends_${uid}`, `tonu_dividends_${uid}`].forEach(k => {
                const raw = localStorage.getItem(k);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) {
                        localStorage.setItem(k, JSON.stringify(parsed.filter(d => String(d.id) !== String(id))));
                    }
                }
            });
        } catch (e) {}
        if (window.tonuSync && currentUser?.id) {
            if (!isOnline) {
                await window.tonuSync.enqueue('DELETE_DIVIDEND', { id });
            }
            await window.tonuSync.setCachedDividends(currentUser.id, allDividends);
        }

        showToast('✅ Provento excluído com sucesso!', 'success');
        await loadDividends();
        updateSummary();

    } catch (error) {
        console.error('❌ Erro ao excluir provento:', error);
        showToast('❌ Erro ao excluir provento', 'error');
    }
}

// ============================================
// EDITAR TRANSAÇÃO
// ============================================
async function editTransaction(id) {
    try {
        let data = null;
        if (typeof supabaseClient !== 'undefined' && supabaseClient?.from && currentUser?.id) {
            try {
                const res = await supabaseClient
                    .from('investments')
                    .select('*')
                    .eq('id', id)
                    .eq('user_id', currentUser.id)
                    .single();
                if (!res.error && res.data) {
                    data = res.data;
                }
            } catch (_) {}
        }
        if (!data && Array.isArray(allTransactions)) {
            data = allTransactions.find(t => String(t.id) === String(id)) || null;
        }
        if (!data) throw new Error('Transação não encontrada');

        editingTransactionId = id;

        document.getElementById('opTicker').value = data.ticker;
        document.getElementById('opType').value = data.type;
        document.getElementById('opQuantity').value = data.quantity;
        document.getElementById('opUnitPrice').value = data.unit_price;
        document.getElementById('opDate').value = data.date;
        const cleanTk = (data.ticker || '').toUpperCase().trim();
        const resolvedCls = typeof resolveAssetClass === 'function' ? resolveAssetClass(cleanTk, data.asset_class) : (KNOWN_STOCK_UNITS.has(cleanTk) ? 'Ações' : (data.asset_class || inferClass(cleanTk) || 'Ações'));
        document.getElementById('opClass').value = resolvedCls;
        document.getElementById('opNote').value = data.note || '';

        updateTotalValue();

        const title = document.getElementById('operationModalTitle');
        if (title) title.textContent = '✏️ Editar Operação';

        const saveBtn = document.getElementById('saveOperationBtn');
        if (saveBtn) saveBtn.textContent = '💾 Atualizar';

        const modalHeader = document.querySelector('#operationModal .modal-header');
        if (modalHeader) {
            modalHeader.style.borderLeftColor = '#4338CA';
            modalHeader.style.borderLeftWidth = '4px';
        }

        openModal('operationModal');

    } catch (error) {
        console.error('❌ Erro ao carregar transação para edição:', error);
        showToast('❌ Erro ao carregar transação', 'error');
    }
}

// ============================================
// BUILD POSITIONS
// ============================================
function buildPositions() {
    const grouped = new Map();

    // 1. Prepara transações de compra/venda (ignora datas inválidas consistentemente com buildChartData)
    const normalizedTx = [...(allTransactions || [])]
        .filter(tx => tx && tx.ticker && parseTxDate(tx.date))
        .map(tx => ({
            ...tx,
            isCorporateEvent: false,
            parsedDate: parseTxDate(tx.date),
            sortPriority: (tx.type || '').toLowerCase().includes('compra') || (tx.type || '').toLowerCase().includes('buy') ? 1 : 2
        }));

    // 2. Prepara eventos corporativos (Desdobramento, Agrupamento, Bonificação, Amortização)
    const normalizedEvents = (allCorporateEvents || [])
        .filter(ev => ev && ev.ticker && parseTxDate(ev.event_date || ev.date))
        .map(ev => ({
            ...ev,
            isCorporateEvent: true,
            parsedDate: parseTxDate(ev.event_date || ev.date),
            sortPriority: 0 // Eventos na Data Ex têm precedência no início do pregão
        }));

    // 3. Mescla e ordena rigorosamente por cronologia
    const timeline = [...normalizedTx, ...normalizedEvents].sort((a, b) => {
        const da = a.parsedDate.getTime();
        const db = b.parsedDate.getTime();
        if (da !== db) return da - db;
        if (a.sortPriority !== b.sortPriority) return a.sortPriority - b.sortPriority;
        return (a.created_at || '').localeCompare(b.created_at || '');
    });

    for (const item of timeline) {
        const rawTicker = item.ticker?.toUpperCase().trim() || '';
        const ticker = canonicalizePortfolioTicker(rawTicker);
        if (!ticker) continue;

        let rawCls = item.asset_class;
        if (ticker.startsWith('TAEE') || KNOWN_STOCK_UNITS.has(ticker) || KNOWN_STOCK_UNITS.has(rawTicker)) {
            rawCls = 'Ações';
        } else if (KNOWN_ETFS.has(ticker) || KNOWN_ETFS.has(rawTicker)) {
            rawCls = 'ETFs';
        }
        const cls = normalizeClass(rawCls || inferClass(ticker) || 'Ações');

        if (!grouped.has(ticker)) {
            grouped.set(ticker, {
                ticker: ticker,
                assetClass: cls,
                quantity: 0,
                costBasis: 0,
                averageCost: 0,
                realizedGain: 0,
                transactions: [],
                corporateEvents: []
            });
        }

        const pos = grouped.get(ticker);

        // SE FOR EVENTO CORPORATIVO
        if (item.isCorporateEvent) {
            pos.corporateEvents.push(item);
            const evType = (item.event_type || item.type || '').trim();

            if (evType === 'Desdobramento' || evType === 'Agrupamento' || evType === 'Split' || evType === 'Inplit') {
                const ratioFrom = parseBrazilianNumber(item.ratio_from) || 1;
                const ratioTo = parseBrazilianNumber(item.ratio_to) || 1;
                if (ratioFrom > 0 && ratioTo > 0 && pos.quantity > 0) {
                    const factor = ratioTo / ratioFrom;
                    pos.quantity = pos.quantity * factor;
                    pos.averageCost = pos.quantity > 0 ? pos.costBasis / pos.quantity : 0;
                }
            } else if (evType === 'Bonificação' || evType === 'Subscrição') {
                const sharesReceived = parseBrazilianNumber(item.bonus_shares !== undefined && item.bonus_shares !== null && item.bonus_shares !== '' ? item.bonus_shares : item.shares_received);
                const unitCost = parseBrazilianNumber(item.bonus_unit_cost !== undefined && item.bonus_unit_cost !== null && item.bonus_unit_cost !== '' ? item.bonus_unit_cost : item.unit_value);
                if (sharesReceived > 0) {
                    pos.quantity += sharesReceived;
                    pos.costBasis += (sharesReceived * unitCost);
                    pos.averageCost = pos.quantity > 0 ? pos.costBasis / pos.quantity : 0;
                }
            } else if (evType === 'Amortização') {
                const amortPerShare = parseBrazilianNumber(item.amortization_per_share !== undefined && item.amortization_per_share !== null && item.amortization_per_share !== '' ? item.amortization_per_share : item.unit_value);
                if (amortPerShare > 0 && pos.quantity > 0) {
                    const totalAmort = amortPerShare * pos.quantity;
                    pos.costBasis = Math.max(0, pos.costBasis - totalAmort);
                    pos.averageCost = pos.quantity > 0 ? pos.costBasis / pos.quantity : 0;
                }
            }
            continue;
        }

        // SE FOR TRANSAÇÃO NORMAL (COMPRA / VENDA)
        const qty = parseBrazilianNumber(item.quantity);
        let unit = parseBrazilianNumber(item.unit_price !== undefined ? item.unit_price : item.price);
        let total = parseBrazilianNumber(item.total_value !== undefined && item.total_value !== null && item.total_value !== '' ? item.total_value : item.amount);

        // Auto-reparação de dados inconsistentes
        if (total <= 0 && qty > 0 && unit > 0) {
            total = qty * unit;
        } else if (unit <= 0 && qty > 0 && total > 0) {
            unit = total / qty;
        }

        const typeLower = (item.type || '').toLowerCase();
        const isBuy = typeLower.includes('compra') || typeLower.includes('buy');

        item.asset_class = cls;
        pos.transactions.push(item);

        if (isBuy) {
            pos.costBasis += total;
            pos.quantity += qty;
            pos.averageCost = pos.quantity > 0 ? pos.costBasis / pos.quantity : 0;
        } else {
            const sellQty = Math.min(qty, pos.quantity);
            const avgCost = pos.averageCost || 0;
            pos.realizedGain += (unit - avgCost) * sellQty;
            pos.costBasis -= avgCost * sellQty;
            pos.quantity -= sellQty;
            if (pos.quantity <= 0.0000001) {
                pos.quantity = 0;
                pos.costBasis = 0;
                pos.averageCost = 0;
            } else {
                pos.costBasis = Math.max(0, pos.costBasis);
                pos.averageCost = pos.quantity > 0 ? pos.costBasis / pos.quantity : 0;
            }
        }
    }

    positions = [...grouped.values()]
        .filter(p => p.quantity > 0.0000001)
        .map(p => ({
            ...p,
            costBasis: Math.max(0, Math.round(p.costBasis * 100) / 100),
            averageCost: Math.round(p.averageCost * 100) / 100
        }));

    console.log('📊 Posições calculadas:', positions.length);
}

// ============================================
// AUXILIARES DE RENDA FIXA & RENDIMENTOS
// ============================================
function isTesouroTicker(ticker) {
    if (!ticker) return false;
    const tk = String(ticker).toUpperCase().trim();
    return /^(TESOURO|LFT|LTN|NTNB|NTNF|IPCA|PREFIXADO|SELIC|CDB|LCI|LCA|LC|RDB)/.test(tk);
}

function getMonthsBetween(d1, d2) {
    let months = (d2.getFullYear() - d1.getFullYear()) * 12 + (d2.getMonth() - d1.getMonth());
    return Math.max(0, months);
}

// ============================================
// BUSCAR COTAÇÕES (BRAPI) COM CACHE COM TTL E FALLBACK OFFLINE
// ============================================
async function fetchQuotes(customPositions, options = {}) {
    const now = Date.now();
    const staleCacheMap = new Map();
    let freshCacheTimestamp = 0;

    // Purge de entradas expiradas já presentes em memória, preservando para eventual fallback offline
    for (const [k, v] of quotes.entries()) {
        if (!v || !Number.isFinite(Number(v.price)) || Number(v.price) <= 0) {
            quotes.delete(k);
            continue;
        }
        const entryTs = Number(v.cachedAt) || 0;
        const isExpiredInMem = v.stale === true || entryTs <= 0 || (now - entryTs) >= INVEST_QUOTES_CACHE_TTL_MS;
        if (isExpiredInMem) {
            staleCacheMap.set(k, v);
            quotes.delete(k);
        }
    }

    // Carrega cache local respeitando TTL (expirado vai apenas para staleCacheMap de fallback offline)
    try {
        const rawCache = localStorage.getItem('tonu_quotes_cache');
        if (rawCache) {
            const parsed = JSON.parse(rawCache);
            const cacheTs = Number(parsed?.timestamp) || 0;
            const isCacheFresh = cacheTs > 0 && (now - cacheTs) >= 0 && (now - cacheTs) < INVEST_QUOTES_CACHE_TTL_MS;

            if (parsed && parsed.quotes && typeof parsed.quotes === 'object') {
                for (const [k, v] of Object.entries(parsed.quotes)) {
                    if (!v || !Number.isFinite(Number(v.price)) || Number(v.price) <= 0) continue;
                    const entryTs = Number(v.cachedAt) || cacheTs;
                    const entryFresh = isCacheFresh && entryTs > 0 && (now - entryTs) >= 0 && (now - entryTs) < INVEST_QUOTES_CACHE_TTL_MS;
                    if (entryFresh) {
                        if (!quotes.has(k)) {
                            quotes.set(k, {
                                ...v,
                                cachedAt: entryTs,
                                stale: false,
                                source: v.source || 'Cache'
                            });
                        }
                        if (!freshCacheTimestamp) freshCacheTimestamp = cacheTs;
                    } else {
                        staleCacheMap.set(k, {
                            ...v,
                            cachedAt: entryTs,
                            stale: true,
                            source: v.source || 'Cache'
                        });
                    }
                }
            }
        }
    } catch (cacheErr) {
        console.warn('⚠️ Erro ao carregar cache de cotações:', cacheErr);
    }

    const posList = (customPositions && Array.isArray(customPositions) && customPositions.length > 0)
        ? customPositions
        : (positions && positions.length > 0 ? positions : (typeof activePositions !== 'undefined' ? activePositions : []));

    const tickers = posList.map(p => p.ticker);
    if (!tickers.length) {
        console.log('📊 Nenhum ativo para buscar cotações');
        return quotes;
    }

    const validLookupTickers = tickers
        .filter(t => isValidQuoteQueryTicker(t))
        .map(t => normalizeQuoteLookupTicker(t))
        .filter(Boolean);

    if (validLookupTickers.length === 0) {
        console.log('ℹ️ Apenas ativos de renda fixa ou tickers especiais, usando valorização inteligente');
        if (!options.skipRender && typeof updateQuoteStatus === 'function') updateQuoteStatus();
        return quotes;
    }

    const unique = [...new Set(validLookupTickers)];
    const isFreshQuoteAvailable = (tk) => {
        const q = getQuoteForTicker(tk);
        if (!q || !Number.isFinite(Number(q.price)) || Number(q.price) <= 0 || q.simulated || q.stale) return false;
        const ts = Number(q.cachedAt) || 0;
        return ts > 0 && (Date.now() - ts) < INVEST_QUOTES_CACHE_TTL_MS;
    };

    const staleOrMissingBeforeFetch = unique.filter(t => !isFreshQuoteAvailable(t));
    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    let fetchedFreshFromNetwork = false;

    const activeToken = (typeof window !== 'undefined' && (window.__TONU_CONFIG__?.brapiToken || window.APP_CONFIG?.BRAPI_TOKEN)) || BRAPI_TOKEN || '';

    try {
        if (isOnline && staleOrMissingBeforeFetch.length > 0) {
            console.log('📊 Buscando cotações atualizadas para:', staleOrMissingBeforeFetch.join(', '));

            // 1. Prioridade: Buscar cotações diretamente na tabela asset_quotes do Supabase
            const client = (typeof window !== 'undefined' && window.supabaseClient) || (typeof supabaseClient !== 'undefined' ? supabaseClient : null);
            if (client) {
                try {
                    const { data: dbQuotes, error: dbErr } = await client
                        .from('asset_quotes')
                        .select('ticker, price, change, change_value, previous_close, updated_at')
                        .in('ticker', staleOrMissingBeforeFetch);

                    if (!dbErr && Array.isArray(dbQuotes) && dbQuotes.length > 0) {
                        console.log(`✅ ${dbQuotes.length} cotações carregadas diretamente do Supabase (asset_quotes)`);
                        const fetchNow = Date.now();
                        for (const q of dbQuotes) {
                            const rawTk = q.ticker?.toUpperCase().trim();
                            if (!rawTk || !Number.isFinite(Number(q.price)) || Number(q.price) <= 0) continue;

                            const quoteData = {
                                price: Number(q.price),
                                changePct: Number(q.change || 0),
                                previousClose: Number(q.previous_close || q.price || 0),
                                marketTime: q.updated_at || new Date().toISOString(),
                                cachedAt: fetchNow,
                                stale: false,
                                simulated: false,
                                source: 'Supabase'
                            };

                            setQuoteEntry(rawTk, quoteData);
                            isUsingRealQuotes = true;
                            fetchedFreshFromNetwork = true;
                        }
                    }
                } catch (dbEx) {
                    console.warn('⚠️ Consulta a asset_quotes no Supabase:', dbEx);
                }
            }

            const remainingTickers = staleOrMissingBeforeFetch.filter(t => !isFreshQuoteAvailable(t));
            let allResults = [];
            let hasError = false;

            if (remainingTickers.length > 0) {
                const batchSize = 10;
                for (let i = 0; i < remainingTickers.length; i += batchSize) {
                    const batch = remainingTickers.slice(i, i + batchSize);
                    const tickersParam = batch.map(t => encodeURIComponent(t.trim())).join(',');
                    const url = `https://brapi.dev/api/quote/${tickersParam}`;
                    const finalUrl = activeToken ? `${url}?token=${encodeURIComponent(activeToken)}` : url;

                    console.log(`📡 Buscando lote ${i / batchSize + 1}:`, batch.join(','));
                    try {
                        const response = await fetch(finalUrl, {
                            headers: {
                                'Accept': 'application/json',
                                'User-Agent': 'TonuControle/1.0'
                            },
                            cache: 'no-store'
                        });

                        if (!response.ok) {
                            console.warn(`⚠️ Erro na BRAPI (lote ${i / batchSize + 1}): ${response.status}`);
                            hasError = true;
                            continue;
                        }

                        const data = await response.json();
                        if (data.results && Array.isArray(data.results)) {
                            allResults = allResults.concat(data.results);
                        }
                    } catch (batchErr) {
                        console.warn(`⚠️ Falha de rede na BRAPI (lote ${i / batchSize + 1}):`, batchErr.message);
                        hasError = true;
                    }
                }

                if (hasError || allResults.length === 0) {
                    const stillMissing = remainingTickers.filter(t => !allResults.some(r => normalizeQuoteLookupTicker(r.symbol) === t));
                    if (stillMissing.length > 0) {
                        console.log('🔄 Buscando tickers restantes individualmente...');
                        for (const ticker of stillMissing) {
                            try {
                                const url = `https://brapi.dev/api/quote/${encodeURIComponent(ticker)}`;
                                const finalUrl = activeToken ? `${url}?token=${encodeURIComponent(activeToken)}` : url;

                                const response = await fetch(finalUrl, {
                                    headers: { 'Accept': 'application/json' },
                                    cache: 'no-store'
                                });

                                if (response.ok) {
                                    const data = await response.json();
                                    if (data.results && data.results.length > 0) {
                                        allResults = allResults.concat(data.results);
                                    }
                                }
                            } catch (e) {
                                console.warn(`⚠️ Não foi possível buscar ${ticker}`);
                            }
                        }
                    }
                }

                if (allResults.length > 0) {
                    isUsingRealQuotes = true;
                    const fetchNow = Date.now();
                    let foundCount = 0;

                    for (const q of allResults) {
                        const rawTk = q.symbol?.toUpperCase().trim();
                        if (!rawTk || !Number.isFinite(Number(q.regularMarketPrice)) || Number(q.regularMarketPrice) <= 0) continue;

                        const quoteData = {
                            price: Number(q.regularMarketPrice),
                            changePct: Number(q.regularMarketChangePercent || 0),
                            previousClose: Number(q.regularMarketPreviousClose || 0),
                            marketTime: q.regularMarketTime || new Date().toISOString(),
                            cachedAt: fetchNow,
                            stale: false,
                            simulated: false,
                            source: 'BRAPI'
                        };

                        setQuoteEntry(rawTk, quoteData);
                        foundCount++;
                        fetchedFreshFromNetwork = true;
                        console.log(`✅ Cotação real de ${normalizeQuoteLookupTicker(rawTk)}: R$ ${q.regularMarketPrice}`);
                    }

                    console.log(`✅ ${foundCount} cotações reais carregadas`);
                }
            }

            if (fetchedFreshFromNetwork) {
                try {
                    const cacheObj = {};
                    for (const [k, v] of quotes.entries()) {
                        if (v && !v.stale) cacheObj[k] = v;
                    }
                    localStorage.setItem('tonu_quotes_cache', JSON.stringify({
                        timestamp: Date.now(),
                        quotes: cacheObj
                    }));
                } catch (saveErr) {
                    console.warn('⚠️ Erro ao salvar cache de cotações:', saveErr);
                }
            }
        }
    } catch (error) {
        console.error('❌ Erro ao buscar cotações:', error.message);
    }

    // Fallback offline / erro de rede: restaura última cotação em cache para tickers não atualizados, mantendo identificação de cache offline
    for (const tk of unique) {
        if (!getQuoteForTicker(tk)) {
            const fallback = staleCacheMap.get(tk) || staleCacheMap.get(`${tk}.SA`) || staleCacheMap.get(`${tk}F`);
            if (fallback && Number.isFinite(Number(fallback.price)) && Number(fallback.price) > 0) {
                setQuoteEntry(tk, {
                    ...fallback,
                    stale: true,
                    simulated: false,
                    source: fallback.source || 'Cache (Offline)'
                });
                isUsingRealQuotes = true;
            }
        }
    }

    const missingTickers = unique.filter(t => !getQuoteForTicker(t));
    if (missingTickers.length > 0) {
        console.warn(`⚠️ Tickers sem cotação disponível: ${missingTickers.join(', ')}`);
    }

    if (!options.skipRender) {
        updateQuoteStatus();
        try {
            decoratePositions();
            renderChart();
            renderPieChart();
        } catch (_) {}
    }

    return quotes;
}

// ============================================
// COTAÇÕES HISTÓRICAS MENSAIS (INVESTIDOR 10 STYLE)
// ============================================
let historicalMonthlyQuotes = new Map();
let historicalMonthlyQuotesLoadedAt = 0;
try {
    const rawHist = localStorage.getItem('tonu_historical_quotes');
    if (rawHist) {
        const parsed = JSON.parse(rawHist);
        if (parsed && typeof parsed === 'object') {
            if (parsed.quotes && typeof parsed.quotes === 'object') {
                historicalMonthlyQuotesLoadedAt = Number(parsed.timestamp) || 0;
                for (const [k, v] of Object.entries(parsed.quotes)) {
                    historicalMonthlyQuotes.set(k, v);
                }
            } else {
                for (const [k, v] of Object.entries(parsed)) {
                    historicalMonthlyQuotes.set(k, v);
                }
            }
        }
    }
} catch (histCacheErr) {
    console.warn('⚠️ Erro ao carregar cache de histórico:', histCacheErr);
}

async function fetchHistoricalMonthlyQuotes(options = {}) {
    const allTickers = [
        ...(positions || []).map(p => p.ticker),
        ...(allTransactions || []).map(t => t.ticker)
    ]
    .filter(t => isValidQuoteQueryTicker(t))
    .map(t => normalizeQuoteLookupTicker(t))
    .filter(Boolean);

    const uniqueTickers = [...new Set(allTickers)];
    if (uniqueTickers.length === 0) return;

    const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
    const isHistFresh = historicalMonthlyQuotesLoadedAt > 0
        && (Date.now() - historicalMonthlyQuotesLoadedAt) < INVEST_HIST_CACHE_TTL_MS
        && uniqueTickers.every(tk => Boolean(getHistoricalMapForTicker(tk)));

    if (!isOnline || isHistFresh) {
        return;
    }

    try {
        console.log('📈 Buscando histórico mensal para:', uniqueTickers.join(', '));
        const baseApi = (typeof window.getBaseUrl === 'function' ? window.getBaseUrl() : '').replace(/\/+$/, '');
        const endpoint = (baseApi ? baseApi : '') + `/api/historical-quotes?tickers=${encodeURIComponent(uniqueTickers.join(','))}`;
        const res = await fetch(endpoint);
        if (!res.ok) return;

        const data = await res.json();
        if (data && data.quotes) {
            let loadedCount = 0;
            for (const [tk, monthMap] of Object.entries(data.quotes)) {
                const clean = normalizeQuoteLookupTicker(tk);
                if (!clean || !monthMap || typeof monthMap !== 'object') continue;
                historicalMonthlyQuotes.set(clean, monthMap);
                historicalMonthlyQuotes.set(`${clean}.SA`, monthMap);
                loadedCount++;
            }
            historicalMonthlyQuotesLoadedAt = Date.now();

            try {
                const cacheObj = {};
                for (const [k, v] of historicalMonthlyQuotes.entries()) {
                    cacheObj[k] = v;
                }
                localStorage.setItem('tonu_historical_quotes', JSON.stringify({
                    timestamp: historicalMonthlyQuotesLoadedAt,
                    quotes: cacheObj
                }));
            } catch (e) {
                console.warn('⚠️ Falha ao salvar histórico no localStorage:', e);
            }

            console.log(`✅ ${loadedCount} ativos com histórico mensal carregados`);

            if (!options.skipRender) {
                renderChart();
            }
        }
    } catch (e) {
        console.warn('⚠️ Não foi possível carregar histórico mensal:', e);
    }
}

function findClosestHistoricalPrice(histMap, targetMonthKey) {
    if (!histMap || !targetMonthKey) return null;
    const directPrice = Number(histMap[targetMonthKey]);
    if (Number.isFinite(directPrice) && directPrice > 0) {
        return directPrice;
    }

    const months = Object.keys(histMap)
        .filter(m => {
            const val = Number(histMap[m]);
            return /^\d{4}-\d{2}$/.test(m) && Number.isFinite(val) && val > 0;
        })
        .sort();
    if (months.length === 0) return null;

    // Procura APENAS o mês mais recente anterior ou igual ao mês alvo (NUNCA mês futuro)
    const pastMonths = months.filter(m => m <= targetMonthKey);
    if (pastMonths.length > 0) {
        const closestPast = pastMonths[pastMonths.length - 1];
        const closestVal = Number(histMap[closestPast]);
        return (Number.isFinite(closestVal) && closestVal > 0) ? closestVal : null;
    }

    // Sem cotação histórica disponível até o mês alvo: nunca usar cotação futura
    return null;
}

// ============================================
// DECORATE POSITIONS - COM PREÇO REAL
// ============================================
function decoratePositions(customPositions) {
    const isCustom = Array.isArray(customPositions);
    const targetPositions = isCustom ? customPositions : positions;
    const totalValue = targetPositions.reduce((s, p) => s + posValue(p), 0);

    const decorated = targetPositions.map(p => {
        const quote = getQuoteForTicker(p.ticker);
        const hasQuote = quote !== undefined && Number.isFinite(Number(quote.price)) && Number(quote.price) > 0;
        const price = hasQuote ? Number(quote.price) : (p.averageCost || 0);
        const changePct = hasQuote ? (Number(quote.changePct) || 0) : 0;
        const simulated = !hasQuote;
        const source = hasQuote ? (quote.source || 'BRAPI') : 'Preço Médio';

        const currentValue = Math.round((p.quantity * price) * 100) / 100;
        const gain = Math.round((currentValue - p.costBasis) * 100) / 100;
        const gainPct = p.costBasis > 0 ? Math.round(((gain / p.costBasis) * 100) * 100) / 100 : 0;
        const portfolioPct = totalValue > 0 ? Math.round(((currentValue / totalValue) * 100) * 100) / 100 : 0;

        return {
            ...p,
            quote: {
                price: price,
                changePct: changePct,
                previousClose: hasQuote ? (Number(quote.previousClose) || price) : price,
                simulated: simulated,
                stale: Boolean(quote?.stale),
                source: source
            },
            currentPrice: price,
            currentValue: currentValue,
            gain: gain,
            gainPct: gainPct,
            portfolioPct: portfolioPct
        };
    });

    if (!isCustom) {
        positions = decorated;
    }
    return decorated;
}

// ============================================
// POS VALUE - PREÇO DE MERCADO OU CUSTO MÉDIO
// ============================================
function posValue(p) {
    const q = getQuoteForTicker(p.ticker);
    if (q && Number.isFinite(Number(q.price)) && Number(q.price) > 0) {
        return p.quantity * Number(q.price);
    }
    return p.quantity * (p.averageCost || 0);
}

function updateQuoteStatus() {
    const statusEl = document.getElementById('quoteStatus') || document.querySelector('.quote-status');
    if (!statusEl) return;

    const dotEl = statusEl.querySelector('.status-dot');
    const textEl = document.getElementById('quoteStatusText') || statusEl.querySelector('#quoteStatusText');

    if (positions.length === 0) {
        if (dotEl) dotEl.className = 'status-dot';
        if (textEl) {
            textEl.textContent = 'Sem ativos';
            textEl.style.color = '#b2bec3';
        }
        return;
    }

    let realCount = 0;
    let totalCount = 0;
    for (const p of positions) {
        if (isTesouroTicker(p.ticker)) continue;
        totalCount++;
        const quote = getQuoteForTicker(p.ticker);
        if (quote && !quote.simulated && Number.isFinite(Number(quote.price)) && Number(quote.price) > 0) {
            realCount++;
        }
    }

    if (realCount === totalCount && totalCount > 0) {
        if (dotEl) dotEl.className = 'status-dot';
        if (textEl) {
            textEl.textContent = `✅ ${realCount}/${totalCount} cotações em tempo real • ${new Date().toLocaleTimeString()}`;
            textEl.style.color = '#00B894';
        }
    } else if (realCount > 0) {
        if (dotEl) dotEl.className = 'status-dot warning';
        if (textEl) {
            textEl.textContent = `⚠️ ${realCount}/${totalCount} cotações em tempo real • ${totalCount - realCount} com preço médio`;
            textEl.style.color = '#F39C12';
        }
    } else {
        if (dotEl) dotEl.className = 'status-dot warning';
        if (textEl) {
            textEl.textContent = `⚠️ Usando preço médio (sem cotações em tempo real)`;
            textEl.style.color = '#F39C12';
        }
    }
}

// ============================================
// PROVENTOS STATE & HELPERS (MODELO INVESTIDOR 10)
// ============================================
let proventosPeriodicity = 'monthly';
let proventosChartPeriod = '12M';
let proventosChartClass = 'ALL';
let proventosChartTicker = 'ALL';
let last12MTickersData = [];

function getAssetClassForTicker(ticker) {
    if (!ticker) return 'Ações';
    const raw = ticker.toUpperCase().trim();
    const clean = canonicalizePortfolioTicker(raw);

    // 1. TAESA e Units de Ações conhecidas terminadas em 11 (como TAEE11, SANB11, KLBN11, SAPR11)
    if (clean.startsWith('TAEE') || KNOWN_STOCK_UNITS.has(clean) || KNOWN_STOCK_UNITS.has(raw)) {
        return 'Ações';
    }

    // 2. ETFs conhecidos
    if (KNOWN_ETFS.has(clean) || KNOWN_ETFS.has(raw)) {
        return 'ETFs';
    }

    // 3. Procura na carteira de posições
    if (typeof positions !== 'undefined' && Array.isArray(positions)) {
        const pos = positions.find(p => p.ticker && p.ticker.toUpperCase() === clean);
        if (pos) {
            const cls = pos.assetClass || pos.class;
            if (cls) return normalizeClass(cls);
        }
    }

    // 4. Procura no histórico de transações
    if (typeof allTransactions !== 'undefined' && Array.isArray(allTransactions)) {
        const tx = allTransactions.find(o => o.ticker && o.ticker.toUpperCase() === clean);
        if (tx) {
            const cls = tx.asset_class || tx.assetClass || tx.class;
            if (cls) return normalizeClass(cls);
        }
    }

    // 5. Dedução padrão
    if (clean.startsWith('TESOURO') || clean.includes('NTN') || clean.includes('LFT') || clean.includes('LTN')) return 'Tesouro';
    if (clean.endsWith('34') || clean.endsWith('35')) return 'BDRs';
    if (clean.endsWith('11') || clean.endsWith('11B')) return 'FIIs';
    return 'Ações';
}

function getIconForClass(cls) {
    switch (cls) {
        case 'FIIs': return 'fas fa-building';
        case 'ETFs': return 'fas fa-layer-group';
        case 'Tesouro': return 'fas fa-landmark';
        case 'BDRs': return 'fas fa-globe';
        case 'Ações':
        default:
            return 'fas fa-chart-line';
    }
}

function extractDataCom(input) {
    if (!input) return null;
    if (typeof input === 'object') {
        if (input.date_com) return input.date_com;
        if (input.data_com) return input.data_com;
        if (input.dataCom) return input.dataCom;
        input = input.note;
    }
    if (!input || typeof input !== 'string') return null;
    const match = input.match(/\[?DataCom:\s*([^\]\s;,]+)\]?/i);
    return match ? match[1].trim() : null;
}

function formatPtBrDate(dateStr) {
    if (!dateStr) return '-';
    let s = String(dateStr).split('T')[0].trim();
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(s)) return s;
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        const parts = s.split('-');
        return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    try {
        const dt = new Date(s + 'T12:00:00');
        if (!isNaN(dt.getTime())) {
            const day = String(dt.getDate()).padStart(2, '0');
            const month = String(dt.getMonth() + 1).padStart(2, '0');
            return `${day}/${month}/${dt.getFullYear()}`;
        }
    } catch (e) {}
    return s;
}

// ============================================
// AUXILIARES ROBUSTOS PARA PROVENTOS
// ============================================
function getDividendISODate(d) {
    if (!d || !d.date) return '';
    let s = String(d.date).trim();
    if (s.includes('T')) s = s.split('T')[0];
    if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) {
        const parts = s.split('/');
        const day = parts[0].padStart(2, '0');
        const month = parts[1].padStart(2, '0');
        const year = parts[2];
        return `${year}-${month}-${day}`;
    }
    if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(s)) {
        const parts = s.split('-');
        const year = parts[0];
        const month = parts[1].padStart(2, '0');
        const day = parts[2].padStart(2, '0');
        return `${year}-${month}-${day}`;
    }
    const dt = new Date(s);
    if (!isNaN(dt.getTime())) {
        const yr = dt.getFullYear();
        const mo = String(dt.getMonth() + 1).padStart(2, '0');
        const day = String(dt.getDate()).padStart(2, '0');
        return `${yr}-${mo}-${day}`;
    }
    return s;
}

function getDividendYearMonth(d) {
    const iso = getDividendISODate(d);
    if (!iso || iso.length < 7) return { year: null, month: null, yearMonth: null };
    const parts = iso.split('-');
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1; // 0-indexed (0=Jan, 11=Dez)
    if (isNaN(year) || isNaN(month) || month < 0 || month > 11) {
        return { year: null, month: null, yearMonth: null };
    }
    return {
        year: year,
        month: month,
        yearMonth: `${parts[0]}-${parts[1]}`
    };
}

function getDividendTotalValue(d) {
    if (!d) return 0;
    if (d.total_value !== undefined && d.total_value !== null && d.total_value !== '') {
        const val = parseBrazilianNumber(d.total_value);
        if (!isNaN(val) && val > 0) return val;
    }
    const qty = parseBrazilianNumber(d.quantity);
    const unit = parseBrazilianNumber(d.unit_value);
    const calc = qty * unit;
    return (!isNaN(calc) && calc > 0) ? calc : 0;
}

function getDividendUnitValue(d) {
    if (!d) return 0;
    if (d.unit_value !== undefined && d.unit_value !== null && d.unit_value !== '') {
        const val = parseBrazilianNumber(d.unit_value);
        if (!isNaN(val) && val > 0) return val;
    }
    const total = getDividendTotalValue(d);
    const qty = parseBrazilianNumber(d.quantity);
    if (qty > 0 && total > 0) return total / qty;
    return 0;
}

function getDividendQuantity(d) {
    if (!d) return 0;
    const qty = parseBrazilianNumber(d.quantity);
    if (!isNaN(qty) && qty > 0) return qty;
    const total = getDividendTotalValue(d);
    const unit = getDividendUnitValue(d);
    if (unit > 0 && total > 0) return Math.round(total / unit);
    return 0;
}

function populateProventosFilterDropdowns() {
    const tickers = [...new Set(allDividends.map(d => (d.ticker || '').toUpperCase().trim()).filter(Boolean))].sort();

    const tickerSelects = [
        document.getElementById('provChartTickerSelect'),
        document.getElementById('provHistoryTickerSelect'),
        document.getElementById('provListTickerSelect')
    ];

    tickerSelects.forEach(select => {
        if (!select) return;
        const currentVal = select.value || 'ALL';
        select.innerHTML = `<option value="ALL">Ativos</option>` +
            tickers.map(t => `<option value="${t}">${t}</option>`).join('');
        if (tickers.includes(currentVal) || currentVal === 'ALL') {
            select.value = currentVal;
        }
    });

    const yearSelect = document.getElementById('provListYearSelect');
    if (yearSelect) {
        const currentYear = new Date().getFullYear();
        const yearsSet = new Set(allDividends.map(d => {
            const ym = getDividendYearMonth(d);
            return ym.year;
        }).filter(Boolean));
        yearsSet.add(currentYear);
        const years = Array.from(yearsSet).sort((a, b) => b - a);

        const currentVal = yearSelect.value;
        yearSelect.innerHTML = `<option value="ALL">Todos os anos</option>` +
            years.map(y => `<option value="${y}">${y}</option>`).join('');

        if (!yearSelect.dataset.userInteracted) {
            yearSelect.value = years.includes(currentYear) ? String(currentYear) : 'ALL';
        } else if (years.map(String).includes(String(currentVal)) || currentVal === 'ALL') {
            yearSelect.value = currentVal;
        }

        if (!yearSelect.dataset.listenerAttached) {
            yearSelect.addEventListener('change', () => {
                yearSelect.dataset.userInteracted = 'true';
            });
            yearSelect.dataset.listenerAttached = 'true';
        }
    }
}

// ============================================
// SISTEMA DE DEMONSTRAÇÃO COMPLETA (CARTEIRA + PROVENTOS)
// ============================================
function updateGlobalDemoUI(isDemo) {
    const banner = document.getElementById('demoModeBanner');
    const toggleBtn = document.getElementById('btnToggleDemoMode');
    const btnText = document.getElementById('demoBtnText');

    if (banner) {
        banner.style.display = isDemo ? 'flex' : 'none';
    }

    if (toggleBtn) {
        toggleBtn.classList.toggle('active', isDemo);
    }

    if (btnText) {
        btnText.textContent = isDemo ? 'Demonstração Ativa' : 'Demonstração';
    }

    updateDemoUIState(isDemo);
}

function updateDemoUIState(isDemo) {
    const btnClear = document.getElementById('btnClearDemoProventos');
    const badgeText = document.getElementById('badgeProventosStatusText');
    const btnDemo = document.getElementById('btnDemoProventos');

    if (btnClear) {
        btnClear.style.display = isDemo ? 'inline-flex' : 'none';
    }
    if (badgeText) {
        badgeText.textContent = isDemo ? 'Demonstração Ativa' : 'Painel de Proventos';
        badgeText.style.color = isDemo ? '#0984E3' : 'inherit';
    }
    if (btnDemo) {
        btnDemo.innerHTML = isDemo
            ? '<i class="fas fa-redo"></i> Recarregar Demo'
            : '<i class="fas fa-magic"></i> Carregar Demonstração';
    }
}

function generateDemoTransactions() {
    const now = new Date();
    const curYear = now.getFullYear();
    const curMonth = now.getMonth(); // 0-indexed

    function makeDate(monthsAgo, day = 10) {
        const d = new Date(curYear, curMonth - monthsAgo, day, 12, 0, 0);
        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        return `${yyyy}-${mm}-${dd}`;
    }

    return [
        // Tesouro Direto Selic
        {
            id: 'demo-tx-1',
            ticker: 'Tesouro Selic 2029',
            asset_class: 'Tesouro',
            type: 'Compra',
            quantity: 1,
            unit_price: 14500.00,
            total_value: 14500.00,
            date: makeDate(13, 5),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(13, 5)
        },
        // MXRF11 (FII de papel)
        {
            id: 'demo-tx-2',
            ticker: 'MXRF11',
            asset_class: 'FIIs',
            type: 'Compra',
            quantity: 300,
            unit_price: 10.10,
            total_value: 3030.00,
            date: makeDate(13, 12),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(13, 12)
        },
        {
            id: 'demo-tx-3',
            ticker: 'MXRF11',
            asset_class: 'FIIs',
            type: 'Compra',
            quantity: 200,
            unit_price: 10.25,
            total_value: 2050.00,
            date: makeDate(7, 15),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(7, 15)
        },
        // ITUB4 (Ações Itaú)
        {
            id: 'demo-tx-4',
            ticker: 'ITUB4',
            asset_class: 'Ações',
            type: 'Compra',
            quantity: 150,
            unit_price: 28.90,
            total_value: 4335.00,
            date: makeDate(12, 8),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(12, 8)
        },
        {
            id: 'demo-tx-5',
            ticker: 'ITUB4',
            asset_class: 'Ações',
            type: 'Compra',
            quantity: 150,
            unit_price: 31.00,
            total_value: 4650.00,
            date: makeDate(8, 14),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(8, 14)
        },
        {
            id: 'demo-tx-6',
            ticker: 'ITUB4',
            asset_class: 'Ações',
            type: 'Compra',
            quantity: 100,
            unit_price: 33.20,
            total_value: 3320.00,
            date: makeDate(4, 18),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(4, 18)
        },
        // PETR4 (Ações Petrobras)
        {
            id: 'demo-tx-7',
            ticker: 'PETR4',
            asset_class: 'Ações',
            type: 'Compra',
            quantity: 100,
            unit_price: 31.50,
            total_value: 3150.00,
            date: makeDate(11, 11),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(11, 11)
        },
        {
            id: 'demo-tx-8',
            ticker: 'PETR4',
            asset_class: 'Ações',
            type: 'Compra',
            quantity: 100,
            unit_price: 34.00,
            total_value: 3400.00,
            date: makeDate(7, 20),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(7, 20)
        },
        {
            id: 'demo-tx-9',
            ticker: 'PETR4',
            asset_class: 'Ações',
            type: 'Compra',
            quantity: 100,
            unit_price: 36.20,
            total_value: 3620.00,
            date: makeDate(3, 16),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(3, 16)
        },
        // HGLG11 (FII Logístico)
        {
            id: 'demo-tx-10',
            ticker: 'HGLG11',
            asset_class: 'FIIs',
            type: 'Compra',
            quantity: 40,
            unit_price: 157.00,
            total_value: 6280.00,
            date: makeDate(11, 22),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(11, 22)
        },
        {
            id: 'demo-tx-11',
            ticker: 'HGLG11',
            asset_class: 'FIIs',
            type: 'Compra',
            quantity: 20,
            unit_price: 160.00,
            total_value: 3200.00,
            date: makeDate(5, 10),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(5, 10)
        },
        // VALE3 (Ações Vale)
        {
            id: 'demo-tx-12',
            ticker: 'VALE3',
            asset_class: 'Ações',
            type: 'Compra',
            quantity: 80,
            unit_price: 64.00,
            total_value: 5120.00,
            date: makeDate(10, 7),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(10, 7)
        },
        {
            id: 'demo-tx-13',
            ticker: 'VALE3',
            asset_class: 'Ações',
            type: 'Compra',
            quantity: 50,
            unit_price: 60.50,
            total_value: 3025.00,
            date: makeDate(6, 25),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(6, 25)
        },
        // IVVB11 (ETF S&P 500)
        {
            id: 'demo-tx-14',
            ticker: 'IVVB11',
            asset_class: 'ETFs',
            type: 'Compra',
            quantity: 20,
            unit_price: 275.00,
            total_value: 5500.00,
            date: makeDate(10, 19),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(10, 19)
        },
        {
            id: 'demo-tx-15',
            ticker: 'IVVB11',
            asset_class: 'ETFs',
            type: 'Compra',
            quantity: 15,
            unit_price: 305.00,
            total_value: 4575.00,
            date: makeDate(5, 12),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(5, 12)
        },
        // XPML11 (FII Shopping)
        {
            id: 'demo-tx-16',
            ticker: 'XPML11',
            asset_class: 'FIIs',
            type: 'Compra',
            quantity: 50,
            unit_price: 102.00,
            total_value: 5100.00,
            date: makeDate(9, 14),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(9, 14)
        },
        {
            id: 'demo-tx-17',
            ticker: 'XPML11',
            asset_class: 'FIIs',
            type: 'Compra',
            quantity: 30,
            unit_price: 106.00,
            total_value: 3180.00,
            date: makeDate(4, 28),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(4, 28)
        },
        // WEGE3 (Ações WEG)
        {
            id: 'demo-tx-18',
            ticker: 'WEGE3',
            asset_class: 'Ações',
            type: 'Compra',
            quantity: 120,
            unit_price: 42.00,
            total_value: 5040.00,
            date: makeDate(9, 26),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(9, 26)
        },
        {
            id: 'demo-tx-19',
            ticker: 'WEGE3',
            asset_class: 'Ações',
            type: 'Compra',
            quantity: 80,
            unit_price: 46.50,
            total_value: 3720.00,
            date: makeDate(4, 20),
            user_id: currentUser ? currentUser.id : 'demo',
            created_at: makeDate(4, 20)
        }
    ];
}

function applyDemoQuotes() {
    const demoQuoteMap = {
        'PETR4': { price: 38.65, changePct: 1.18, previousClose: 38.20, simulated: false, source: 'Demo' },
        'VALE3': { price: 59.40, changePct: -0.42, previousClose: 59.65, simulated: false, source: 'Demo' },
        'ITUB4': { price: 35.95, changePct: 0.85, previousClose: 35.65, simulated: false, source: 'Demo' },
        'WEGE3': { price: 53.45, changePct: 1.45, previousClose: 52.68, simulated: false, source: 'Demo' },
        'MXRF11': { price: 10.45, changePct: 0.10, previousClose: 10.44, simulated: false, source: 'Demo' },
        'HGLG11': { price: 164.80, changePct: 0.25, previousClose: 164.39, simulated: false, source: 'Demo' },
        'XPML11': { price: 112.50, changePct: 0.40, previousClose: 112.05, simulated: false, source: 'Demo' },
        'IVVB11': { price: 334.00, changePct: 0.60, previousClose: 332.01, simulated: false, source: 'Demo' },
        'TESOURO SELIC 2029': { price: 16240.00, changePct: 0.04, previousClose: 16233.50, simulated: false, source: 'Demo' }
    };

    for (const [tk, q] of Object.entries(demoQuoteMap)) {
        quotes.set(tk, q);
        quotes.set(`${tk}.SA`, q);
    }

    // Preenche histórico mensal para alimentar o gráfico de evolução dos últimos 14 meses
    const now = new Date();
    const curYear = now.getFullYear();
    const curMonth = now.getMonth();

    const tickers = ['PETR4', 'VALE3', 'ITUB4', 'WEGE3', 'MXRF11', 'HGLG11', 'XPML11', 'IVVB11'];
    const priceCurves = {
        'PETR4': [30.2, 30.8, 31.5, 32.2, 33.1, 33.9, 34.5, 35.2, 36.0, 36.4, 37.1, 37.8, 38.2, 38.65],
        'VALE3': [66.0, 65.2, 64.0, 63.5, 62.4, 61.5, 60.5, 60.0, 59.5, 58.8, 58.2, 58.9, 59.1, 59.4],
        'ITUB4': [28.0, 28.5, 29.0, 29.8, 30.5, 31.2, 31.9, 32.5, 33.2, 33.9, 34.5, 35.1, 35.6, 35.95],
        'WEGE3': [40.0, 41.2, 42.0, 43.1, 44.5, 45.8, 47.0, 48.2, 49.5, 50.8, 51.5, 52.2, 53.0, 53.45],
        'MXRF11': [10.12, 10.15, 10.18, 10.20, 10.22, 10.25, 10.28, 10.30, 10.33, 10.36, 10.39, 10.42, 10.44, 10.45],
        'HGLG11': [157.0, 157.5, 158.0, 158.8, 159.5, 160.2, 161.0, 161.8, 162.5, 163.2, 164.0, 164.4, 164.6, 164.8],
        'XPML11': [102.0, 102.8, 103.5, 104.2, 105.0, 106.0, 107.2, 108.5, 109.8, 110.5, 111.2, 111.8, 112.2, 112.5],
        'IVVB11': [275.0, 280.0, 286.0, 292.0, 298.0, 305.0, 310.0, 316.0, 322.0, 326.0, 329.0, 331.0, 332.5, 334.0]
    };

    for (const tk of tickers) {
        const histMap = {};
        const curve = priceCurves[tk];
        for (let i = 0; i < 14; i++) {
            const d = new Date(curYear, curMonth - (13 - i), 1);
            const y = d.getFullYear();
            const m = String(d.getMonth() + 1).padStart(2, '0');
            histMap[`${y}-${m}`] = curve[i];
        }
        historicalMonthlyQuotes.set(tk, histMap);
        historicalMonthlyQuotes.set(`${tk}.SA`, histMap);
    }
}

function generateDemoDividends() {
    const list = [];
    let idCounter = 1;

    function addDiv(ticker, type, qty, unit, yr, mo, day, note = '') {
        const monthStr = String(mo + 1).padStart(2, '0');
        const dayStr = String(day).padStart(2, '0');
        const dateStr = `${yr}-${monthStr}-${dayStr}`;
        const total = parseFloat((qty * unit).toFixed(2));
        list.push({
            id: 'demo-' + (idCounter++),
            ticker: ticker,
            type: type,
            quantity: qty,
            unit_value: unit,
            total_value: total,
            date: dateStr,
            note: note,
            is_demo: true
        });
    }

    // === ANO 2026 ===
    // Exatamente como nos prints do usuário:
    // KNCR11 - 2 cotas @ 1,15 = R$ 2,30 (DataCom: 31/08/2026, Pagamento: 14/09/2026) -> A Receber
    addDiv('KNCR11', 'Dividendos', 2, 1.15, 2026, 8, 14, '[DataCom: 2026-08-31]');
    // GGRC11 - 15 cotas @ 0,10 = R$ 1,50 (DataCom: 01/09/2026, Pagamento: 09/09/2026) -> Pago
    addDiv('GGRC11', 'Dividendos', 15, 0.10, 2026, 8, 9, '[DataCom: 2026-09-01]');
    // RZTR11 - 1 cota @ 0,85 = R$ 0,85 (DataCom: 31/08/2026, Pagamento: 08/09/2026) -> Pago
    addDiv('RZTR11', 'Dividendos', 1, 0.85, 2026, 8, 8, '[DataCom: 2026-08-31]');

    // Agosto 2026: Total 4,23
    addDiv('HGLG11', 'Rendimento', 3, 1.10, 2026, 7, 14, '[DataCom: 2026-07-31]'); // 3.30
    addDiv('MXRF11', 'Rendimento', 5, 0.09, 2026, 7, 15, '[DataCom: 2026-07-31]'); // 0.45
    addDiv('XPML11', 'Rendimento', 1, 0.48, 2026, 7, 20, '[DataCom: 2026-07-31]'); // 0.48

    // Julho 2026: Total 0,90
    addDiv('MXRF11', 'Rendimento', 10, 0.09, 2026, 6, 15, '[DataCom: 2026-06-30]'); // 0.90

    // Maio 2026: Total 7,54
    addDiv('PETR4', 'Dividendo', 2, 1.75, 2026, 4, 20, '[DataCom: 2026-04-25]'); // 3.50
    addDiv('HGLG11', 'Rendimento', 3, 1.10, 2026, 4, 14, '[DataCom: 2026-04-30]'); // 3.30
    addDiv('ITUB4', 'JCP', 37, 0.02, 2026, 4, 2, '[DataCom: 2026-03-31]'); // 0.74

    // Abril 2026: Total 3,74
    addDiv('VALE3', 'Dividendo', 1, 3.74, 2026, 3, 15, '[DataCom: 2026-03-20]'); // 3.74

    // Março 2026: Total 2,84
    addDiv('BBAS3', 'JCP', 2, 1.42, 2026, 2, 27, '[DataCom: 2026-02-21]'); // 2.84

    // === ANO 2025 === (Total 54,89 | Média 4,57 exatamente como no print do usuário)
    addDiv('MXRF11', 'Rendimento', 15, 0.09, 2025, 0, 15, '[DataCom: 2024-12-30]'); // 1.35
    addDiv('ITUB4', 'JCP', 18, 0.02, 2025, 1, 3, '[DataCom: 2024-12-30]'); // 0.36
    addDiv('PETR4', 'Dividendo', 3, 2.00, 2025, 2, 20, '[DataCom: 2025-02-28]'); // 6.00
    addDiv('ITUB4', 'JCP', 18, 0.02, 2025, 3, 2, '[DataCom: 2025-02-28]'); // 0.36
    addDiv('HGLG11', 'Rendimento', 3, 1.10, 2025, 4, 15, '[DataCom: 2025-04-30]'); // 3.30 + 0.02
    addDiv('ITUB4', 'JCP', 1, 0.02, 2025, 4, 5, '[DataCom: 2025-03-31]');
    addDiv('VALE3', 'Dividendo', 1, 2.51, 2025, 6, 18, '[DataCom: 2025-06-30]'); // 2.51
    addDiv('BBAS3', 'JCP', 5, 2.10, 2025, 8, 26, '[DataCom: 2025-08-15]'); // 10.50
    addDiv('PETR4', 'Dividendo', 8, 2.12375, 2025, 10, 20, '[DataCom: 2025-10-31]'); // 16.99
    addDiv('VALE3', 'JCP', 5, 2.70, 2025, 11, 19, '[DataCom: 2025-11-28]'); // 13.50

    // === ANO 2024 === (Total 62,30)
    addDiv('MXRF11', 'Rendimento', 32, 0.10, 2024, 1, 15, '[DataCom: 2024-01-31]'); // 3.20
    addDiv('HGLG11', 'Rendimento', 5, 1.10, 2024, 2, 14, '[DataCom: 2024-02-29]'); // 5.50
    addDiv('XPML11', 'Rendimento', 6, 0.80, 2024, 4, 20, '[DataCom: 2024-04-30]'); // 4.80
    addDiv('ITUB4', 'JCP', 200, 0.031, 2024, 6, 1, '[DataCom: 2024-05-31]'); // 6.20
    addDiv('BBAS3', 'JCP', 4, 2.10, 2024, 7, 28, '[DataCom: 2024-07-31]'); // 8.40
    addDiv('PETR4', 'Dividendo', 4, 2.80, 2024, 9, 21, '[DataCom: 2024-09-30]'); // 11.20
    addDiv('VALE3', 'Dividendo', 5, 4.60, 2024, 11, 20, '[DataCom: 2024-11-29]'); // 23.00

    // === ANO 2023 === (Total 51,40)
    addDiv('MXRF11', 'Rendimento', 41, 0.10, 2023, 2, 15, '[DataCom: 2023-02-28]'); // 4.10
    addDiv('HGLG11', 'Rendimento', 6, 1.20, 2023, 5, 14, '[DataCom: 2023-05-31]'); // 7.20
    addDiv('PETR4', 'Dividendo', 4, 3.075, 2023, 7, 18, '[DataCom: 2023-07-31]'); // 12.30
    addDiv('BBAS3', 'JCP', 5, 2.36, 2023, 10, 28, '[DataCom: 2023-10-31]'); // 11.80
    addDiv('VALE3', 'Dividendo', 4, 4.00, 2023, 11, 20, '[DataCom: 2023-11-30]'); // 16.00

    // === ANO 2022 === (Total 34,44)
    addDiv('MXRF11', 'Rendimento', 54, 0.10074, 2022, 5, 15, '[DataCom: 2022-05-31]'); // 5.44
    addDiv('PETR4', 'Dividendo', 4, 2.50, 2022, 7, 20, '[DataCom: 2022-07-29]'); // 10.00
    addDiv('VALE3', 'Dividendo', 5, 3.80, 2022, 11, 20, '[DataCom: 2022-11-30]'); // 19.00

    return list.sort((a, b) => (b.date > a.date ? 1 : -1));
}

async function loadAllDemoData(showUserToast = true) {
    try {
        localStorage.setItem('tonu_is_demo_active', 'true');
        localStorage.removeItem('tonu_demo_dismissed');

        allTransactions = generateDemoTransactions();
        applyDemoQuotes();

        allDividends = generateDemoDividends();
        const storageKey = `tonucontrole_dividends_${currentUser ? currentUser.id : 'demo'}`;
        try {
            localStorage.setItem(storageKey, JSON.stringify(allDividends));
            localStorage.setItem('tonucontrole_is_demo_dividends', 'true');
        } catch (e) {}

        updateGlobalDemoUI(true);

        buildPositions();
        decoratePositions();
        updateSummary();
        updateClassCounts();
        renderTable();
        renderTransactions();
        updateQuoteStatus();
        renderChart();
        renderPieChart();

        populateProventosFilterDropdowns();
        updateProventosSummary();
        renderDividendsChart();
        renderDividendsPieChart();
        renderProventosHistoryTable();
        renderProventosListTable();

        if (showUserToast) {
            showToast('✨ Demonstração completa carregada com sucesso!', 'success');
        }
    } catch (e) {
        console.error('❌ Erro ao carregar demonstração completa:', e);
        showToast('Erro ao carregar dados de demonstração', 'error');
    }
}

async function clearAllDemoData() {
    try {
        localStorage.removeItem('tonu_is_demo_active');
        localStorage.setItem('tonu_demo_dismissed', 'true');
        localStorage.removeItem('tonucontrole_is_demo_dividends');
        const storageKey = `tonucontrole_dividends_${currentUser ? currentUser.id : 'demo'}`;
        try { localStorage.removeItem(storageKey); } catch (e) {}

        updateGlobalDemoUI(false);

        allTransactions = [];
        allDividends = [];
        positions = [];

        await refreshDashboard();
        await loadDividends();

        showToast('🧹 Demonstração desativada. Carteira zerada.', 'info');
    } catch (e) {
        console.error('❌ Erro ao limpar demonstração:', e);
    }
}

function toggleGlobalDemoMode() {
    const isDemo = localStorage.getItem('tonu_is_demo_active') === 'true';
    if (isDemo) {
        clearAllDemoData();
    } else {
        loadAllDemoData(true);
    }
}

async function loadDemoDividends() {
    return loadAllDemoData(true);
}

async function clearDemoDividends() {
    return clearAllDemoData();
}

// Expondo globalmente para chamadas inline do HTML
window.loadAllDemoData = loadAllDemoData;
window.clearAllDemoData = clearAllDemoData;
window.toggleGlobalDemoMode = toggleGlobalDemoMode;
window.loadDemoDividends = loadDemoDividends;
window.clearDemoDividends = clearDemoDividends;

// ============================================
// LOAD DIVIDENDS
// ============================================
async function loadDividends() {
    try {
        const dBody = document.getElementById('dividendsBody');
        if (dBody) {
            if (dBody.tagName === 'TBODY' && typeof renderTableSkeleton === 'function') {
                renderTableSkeleton(dBody, 4, 11);
            } else {
                dBody.innerHTML = '<div class="invest-statement-groups"><div class="invest-day-items">' +
                    '<div class="skeleton-shimmer invest-prov-skeleton"></div>' +
                    '<div class="skeleton-shimmer invest-prov-skeleton"></div>' +
                    '<div class="skeleton-shimmer invest-prov-skeleton"></div>' +
                    '</div></div>';
            }
        }

        if (!currentUser || !currentUser.id) {
            try {
                if (typeof supabaseClient !== 'undefined' && supabaseClient?.auth) {
                    const { data: { user } } = await supabaseClient.auth.getUser();
                    if (user) currentUser = user;
                }
            } catch (e) {}
        }

        let loaded = [];
        let fetchedFromDb = false;

        if (typeof supabaseClient !== 'undefined') {
            try {
                let query = supabaseClient.from('dividends').select('*').order('date', { ascending: false });
                if (currentUser && currentUser.id) {
                    query = query.eq('user_id', currentUser.id);
                }
                const { data, error } = await query;

                if (!error && data && data.length > 0) {
                    loaded = data;
                    fetchedFromDb = true;
                } else if (currentUser && currentUser.id) {
                    const { data: fallbackData, error: fbErr } = await supabaseClient
                        .from('dividends')
                        .select('*')
                        .eq('user_id', currentUser.id)
                        .order('date', { ascending: false });
                    if (!fbErr && fallbackData && fallbackData.length > 0) {
                        loaded = fallbackData;
                        fetchedFromDb = true;
                    }
                }
            } catch (err) {
                console.warn('⚠️ Consulta Supabase falhou, usando fallback local:', err);
            }
        }

        const storageKey = `tonucontrole_dividends_${currentUser ? currentUser.id : 'demo'}`;
        const isDemo = localStorage.getItem('tonu_is_demo_active') === 'true' || localStorage.getItem('tonucontrole_is_demo_dividends') === 'true';
        const seenKeys = new Set(loaded.map(d => `${d.ticker}_${d.date}_${d.total_value}`));

        // Se não veio do banco, consulta o cache canônico IndexedDB (tonuSync)
        if (!fetchedFromDb && window.tonuSync && currentUser?.id) {
            try {
                const idbCached = await window.tonuSync.getCachedDividends(currentUser.id);
                if (Array.isArray(idbCached) && idbCached.length > 0) {
                    idbCached.forEach(p => {
                        const uk = `${p.ticker}_${p.date}_${p.total_value}`;
                        const isDemoItem = p.is_demo || String(p.id || '').startsWith('demo-');
                        if (!seenKeys.has(uk) && (!isDemoItem || isDemo)) {
                            loaded.push(p);
                            seenKeys.add(uk);
                        }
                    });
                }
            } catch (e) {}
        }

        // Sempre busca e mescla com proventos salvos localmente
        try {
            const keysToCheck = [
                storageKey,
                `tonu_dividends_${currentUser ? currentUser.id : 'demo'}`
            ];
            if (isDemo) {
                keysToCheck.push('tonucontrole_dividends_demo', 'tonu_dividends');
            }

            // Pré-carrega valores do localStorage de uma única vez para evitar bloqueio da thread principal
            const preloaded = {};
            keysToCheck.forEach(k => { preloaded[k] = localStorage.getItem(k); });
            const parsedCaches = [];
            keysToCheck.forEach(k => {
                const cached = preloaded[k];
                if (cached) {
                    try {
                        const parsed = JSON.parse(cached);
                        if (Array.isArray(parsed)) parsedCaches.push(parsed);
                    } catch (e) {}
                }
            });

            parsedCaches.forEach(items => {
                items.forEach(p => {
                    const uk = `${p.ticker}_${p.date}_${p.total_value}`;
                    const isDemoItem = p.is_demo || String(p.id || '').startsWith('demo-');
                    if (!seenKeys.has(uk) && (!isDemoItem || isDemo)) {
                        loaded.push(p);
                        seenKeys.add(uk);
                    }
                });
            });
        } catch (e) {}

        // Remove quaisquer proventos de demonstração se não estiver explicitamente em modo demo
        if (!isDemo) {
            loaded = loaded.filter(d => !d.is_demo && !String(d.id || '').startsWith('demo-'));
            try {
                localStorage.removeItem('tonucontrole_is_demo_dividends');
                localStorage.removeItem('tonu_is_demo_active');
            } catch (e) {}
        }

        if (fetchedFromDb && loaded.length > 0 && window.tonuSync && currentUser?.id) {
            try {
                await window.tonuSync.setCachedDividends(currentUser.id, loaded);
            } catch (e) {}
        }

        allDividends = loaded;
        if (typeof window !== 'undefined') window.allDividends = allDividends;
        updateDemoUIState(isDemo);

        console.log('📊 Proventos prontos para visualização:', allDividends.length);

        populateProventosFilterDropdowns();
        updateProventosSummary();
        renderDividendsChart();
        renderDividendsPieChart();
        renderProventosHistoryTable();
        renderProventosListTable();
        updateSummary();
        if (typeof window.checkNotifications === 'function') {
            window.checkNotifications();
        }

    } catch (error) {
        console.error('❌ Erro ao carregar proventos:', error);
        allDividends = [];
        if (typeof window !== 'undefined') window.allDividends = allDividends;
    }
}

// ============================================
// UPDATE PROVENTOS SUMMARY
// ============================================
function updateProventosSummary() {
    const anim = typeof window.animateValue === 'function' ? window.animateValue : null;
    const totalAll = allDividends.reduce((sum, d) => sum + getDividendTotalValue(d), 0);
    const totalAllEl = document.getElementById('provTotalAll');
    if (totalAllEl) {
        if (anim) anim(totalAllEl, totalAll, formatCurrency);
        else totalAllEl.textContent = formatCurrency(totalAll);
    }

    // Old elements for backwards compatibility
    const oldTotalEl = document.getElementById('divTotalAmount');
    if (oldTotalEl) {
        if (anim) anim(oldTotalEl, totalAll, formatCurrency);
        else oldTotalEl.textContent = formatCurrency(totalAll);
    }
    const totalDividendsEl = document.getElementById('totalDividends');
    if (totalDividendsEl) {
        if (anim) anim(totalDividendsEl, totalAll, formatCurrency);
        else totalDividendsEl.textContent = formatCurrency(totalAll);
    }
    const dividendsCountEl = document.getElementById('dividendsCount');
    if (dividendsCountEl) dividendsCountEl.textContent = `${allDividends.length} provento${allDividends.length !== 1 ? 's' : ''}`;

    // Last 12 months: from 11 months ago to current month
    const now = new Date();
    const cutoffDate = new Date(now.getFullYear(), now.getMonth() - 11, 1);
    const cutoffStr = `${cutoffDate.getFullYear()}-${String(cutoffDate.getMonth() + 1).padStart(2, '0')}-01`;

    const last12MDivs = allDividends.filter(d => {
        const iso = getDividendISODate(d);
        return iso && iso >= cutoffStr;
    });
    const total12M = last12MDivs.reduce((sum, d) => sum + getDividendTotalValue(d), 0);
    const total12MEl = document.getElementById('provTotal12M');
    if (total12MEl) {
        if (anim) anim(total12MEl, total12M, formatCurrency);
        else total12MEl.textContent = formatCurrency(total12M);
    }

    const monthlyAvg = total12M / 12;
    const monthlyAvgEl = document.getElementById('provMonthlyAvg');
    if (monthlyAvgEl) {
        if (anim) anim(monthlyAvgEl, monthlyAvg, formatCurrency);
        else monthlyAvgEl.textContent = formatCurrency(monthlyAvg);
    }

    // Monthly Goal
    const goal = parseFloat(localStorage.getItem('tonu_dividend_monthly_goal') || '500');
    const goalTargetEl = document.getElementById('provGoalTarget');
    if (goalTargetEl) goalTargetEl.textContent = `/ ${formatCurrency(goal)}`;

    const goalPct = goal > 0 ? (monthlyAvg / goal) * 100 : 0;
    const goalPctEl = document.getElementById('provGoalPct');
    if (goalPctEl) {
        if (anim) anim(goalPctEl, goalPct, v => `${v.toFixed(2).replace('.', ',')}%`);
        else goalPctEl.textContent = `${goalPct.toFixed(2).replace('.', ',')}%`;
    }

    const progressBar = document.getElementById('provGoalProgressBar');
    if (progressBar) progressBar.style.width = `${Math.min(Math.max(goalPct, 0), 100)}%`;

    // Recebidos vs A Receber summary chips
    const todayISO = new Date().toISOString().substring(0, 10);
    let paidTotal = 0;
    let paidCount = 0;
    let pendingTotal = 0;
    let pendingCount = 0;
    allDividends.forEach(d => {
        const val = getDividendTotalValue(d);
        const iso = getDividendISODate(d);
        if (iso && iso > todayISO) {
            pendingTotal += val;
            pendingCount++;
        } else {
            paidTotal += val;
            paidCount++;
        }
    });

    const paidPill = document.getElementById('provPaidSummaryPill');
    if (paidPill) {
        paidPill.innerHTML = `<i class="fas fa-check-circle" aria-hidden="true"></i> Recebidos: ${formatCurrency(paidTotal)}${paidCount > 0 ? ` (${paidCount})` : ''}`;
    }
    const pendingPill = document.getElementById('provPendingSummaryPill');
    if (pendingPill) {
        pendingPill.innerHTML = `<i class="far fa-clock" aria-hidden="true"></i> A receber: ${formatCurrency(pendingTotal)}${pendingCount > 0 ? ` (${pendingCount})` : ''}`;
    }
}

function updateDividendsSummary() {
    updateProventosSummary();
}

// ============================================
// CONTROLS & HISTÓRICO MENSAL
// ============================================
function setProventosPeriodicity(period) {
    proventosPeriodicity = period;
    const btnMonthly = document.getElementById('segBtnMonthly');
    const btnYearly = document.getElementById('segBtnYearly');
    if (btnMonthly && btnYearly) {
        btnMonthly.classList.toggle('active', period === 'monthly');
        btnYearly.classList.toggle('active', period === 'yearly');
    }
    renderDividendsChart();
}

function onProventosChartFilterChange() {
    proventosChartPeriod = document.getElementById('provChartPeriodSelect')?.value || '12M';
    proventosChartClass = document.getElementById('provChartClassSelect')?.value || 'ALL';
    proventosChartTicker = document.getElementById('provChartTickerSelect')?.value || 'ALL';
    renderDividendsChart();
}

let matrixSortField = 'year';
let matrixSortAsc = false;

function toggleMatrixSort(field) {
    if (matrixSortField === field) {
        matrixSortAsc = !matrixSortAsc;
    } else {
        matrixSortField = field;
        matrixSortAsc = false;
    }
    renderProventosHistoryTable();
}
window.toggleMatrixSort = toggleMatrixSort;

let provListSortField = 'date';
let provListSortAsc = false;

function toggleProvListSort(field) {
    if (provListSortField === field) {
        provListSortAsc = !provListSortAsc;
    } else {
        provListSortField = field;
        provListSortAsc = (field === 'ticker' || field === 'class' || field === 'type' || field === 'status') ? true : false;
    }
    renderProventosListTable();
}
window.toggleProvListSort = toggleProvListSort;

function onProvListSortSelectChange(val) {
    if (!val || typeof val !== 'string') return;
    const parts = val.split('_');
    const field = parts[0] || 'date';
    const dir = parts[1] || 'desc';
    provListSortField = field;
    provListSortAsc = (dir === 'asc');
    renderProventosListTable();
}
window.onProvListSortSelectChange = onProvListSortSelectChange;

function renderProventosHistoryTable() {
    const body = document.getElementById('provMatrixBody');
    if (!body) return;

    const statusFilter = document.getElementById('provHistoryStatusSelect')?.value || 'recebidos';
    const classFilter = document.getElementById('provHistoryClassSelect')?.value || 'ALL';
    const tickerFilter = document.getElementById('provHistoryTickerSelect')?.value || 'ALL';

    const todayISO = new Date().toISOString().substring(0, 10);

    const filtered = allDividends.filter(d => {
        const ticker = (d.ticker || '').toUpperCase().trim();
        if (tickerFilter !== 'ALL' && ticker !== tickerFilter) return false;
        if (classFilter !== 'ALL') {
            const cls = getAssetClassForTicker(ticker);
            if (cls !== classFilter) return false;
        }
        const iso = getDividendISODate(d);
        if (statusFilter === 'recebidos' && iso > todayISO) return false;
        if (statusFilter === 'a_receber' && iso <= todayISO) return false;
        return true;
    });

    // Atualiza ícones de ordenação na tabela matriz
    const updateSortIcon = (id, field, asc) => {
        const icon = document.getElementById(id);
        if (!icon) return;
        if (matrixSortField === field) {
            icon.className = asc ? 'fas fa-sort-up' : 'fas fa-sort-down';
            icon.style.color = '#0984E3';
        } else {
            icon.className = 'fas fa-sort';
            icon.style.color = '';
        }
    };
    updateSortIcon('sortIconMatrixYear', 'year', matrixSortAsc);
    updateSortIcon('sortIconMatrixMedia', 'media', matrixSortAsc);
    updateSortIcon('sortIconMatrixTotal', 'total', matrixSortAsc);

    if (filtered.length === 0) {
        body.innerHTML = `
            <tr>
                <td colspan="15" class="matrix-empty-cell">
                    <div class="matrix-empty-wrap">
                        <i class="fas fa-calendar-alt" aria-hidden="true"></i>
                        <span class="matrix-empty-title">Nenhum histórico disponível</span>
                        <span class="matrix-empty-desc">Cadastre seus proventos para acompanhar a matriz mensal por ano e ativo.</span>
                        <button type="button" class="btn btn-primary btn-sm" data-action="open-dividend">
                            <i class="fas fa-plus" aria-hidden="true"></i> Novo Provento
                        </button>
                    </div>
                </td>
            </tr>
        `;
        const totalPill = document.getElementById('provHistoryTotalPill');
        if (totalPill) totalPill.textContent = `Total ${typeof formatCurrency === 'function' ? formatCurrency(0) : 'R$ 0,00'}`;
        return;
    }

    // Build matrix: year -> 12 months array
    const matrix = {};
    filtered.forEach(d => {
        const ym = getDividendYearMonth(d);
        if (ym.year === null || ym.month === null || ym.month < 0 || ym.month > 11) return;
        if (!matrix[ym.year]) {
            matrix[ym.year] = new Array(12).fill(0);
        }
        matrix[ym.year][ym.month] += getDividendTotalValue(d);
    });

    const now = new Date();
    const curYear = now.getFullYear();
    const curMonth = now.getMonth(); // 0-indexed

    let yearRows = Object.keys(matrix).map(y => {
        const year = Number(y);
        const months = matrix[year];
        const yearTotal = months.reduce((sum, val) => sum + (Number(val) || 0), 0);
        
        let divisor = 12;
        if (year === curYear) {
            divisor = Math.max(1, curMonth + 1);
        }
        const yearAvg = yearTotal / divisor;

        return {
            year,
            months,
            yearTotal,
            yearAvg
        };
    });

    let grandTotal = yearRows.reduce((acc, r) => acc + r.yearTotal, 0);

    // Ordenação
    yearRows.sort((a, b) => {
        let diff = 0;
        if (matrixSortField === 'media') {
            diff = a.yearAvg - b.yearAvg;
        } else if (matrixSortField === 'total') {
            diff = a.yearTotal - b.yearTotal;
        } else {
            diff = a.year - b.year;
        }
        return matrixSortAsc ? diff : -diff;
    });

    const rowsHtml = yearRows.map(r => {
        const monthsHtml = r.months.map(val => {
            const num = Number(val) || 0;
            const displayVal = num > 0 ? formatNumber(num, 2) : '0,00';
            const cellClass = num > 0 ? 'matrix-active-cell' : '';
            return `<td class="${cellClass}">${displayVal}</td>`;
        }).join('');

        return `
            <tr>
                <td><strong>${r.year}</strong></td>
                ${monthsHtml}
                <td class="col-media"><strong>${formatNumber(r.yearAvg, 2)}</strong></td>
                <td class="col-total"><strong>${formatNumber(r.yearTotal, 2)}</strong></td>
            </tr>
        `;
    }).join('');

    body.innerHTML = rowsHtml;

    const totalPill = document.getElementById('provHistoryTotalPill');
    if (totalPill) totalPill.textContent = `Total ${formatCurrency(grandTotal)}`;
}

// ============================================
// AGRUPAMENTO POR DATA (LANÇAMENTOS & PROVENTOS)
// ============================================
function normalizeInvestDateKey(raw) {
    if (!raw) return 'sem-data';
    let s = String(raw).trim();
    if (s.includes('T')) s = s.split('T')[0];
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) {
        const p = s.split('/');
        return `${p[2]}-${p[1].padStart(2, '0')}-${p[0].padStart(2, '0')}`;
    }
    const dt = new Date(s);
    if (!isNaN(dt.getTime())) {
        return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    }
    return 'sem-data';
}

function getInvestDateGroupLabel(isoKey) {
    if (!isoKey || isoKey === 'sem-data' || !/^\d{4}-\d{2}-\d{2}$/.test(isoKey)) {
        return 'Sem data definida';
    }
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
    const yesterdayKey = `${yest.getFullYear()}-${String(yest.getMonth() + 1).padStart(2, '0')}-${String(yest.getDate()).padStart(2, '0')}`;

    if (isoKey === todayKey) return 'Hoje';
    if (isoKey === yesterdayKey) return 'Ontem';

    const parts = isoKey.split('-');
    const year = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    const months = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
    const monthName = months[month] || '';
    if (year === now.getFullYear()) {
        return `${day} de ${monthName}`;
    }
    return `${day} de ${monthName} de ${year}`;
}

// ============================================
// MEUS PROVENTOS (TABELA DE TRANSAÇÕES)
// ============================================
function renderProventosListTable() {
    const body = document.getElementById('dividendsBody');
    if (!body) return;

    const statusFilter = document.getElementById('provListStatusSelect')?.value || 'ALL';
    const yearFilter = document.getElementById('provListYearSelect')?.value || 'ALL';
    const classFilter = document.getElementById('provListClassSelect')?.value || 'ALL';
    const tickerFilter = document.getElementById('provListTickerSelect')?.value || 'ALL';

    const todayISO = new Date().toISOString().substring(0, 10);

    let filtered = allDividends.filter(d => {
        const iso = getDividendISODate(d);
        if (statusFilter === 'recebidos' && iso > todayISO) return false;
        if (statusFilter === 'a_receber' && iso <= todayISO) return false;

        const ym = getDividendYearMonth(d);
        if (yearFilter !== 'ALL') {
            if (!ym.year || String(ym.year) !== String(yearFilter)) return false;
        }
        const ticker = (d.ticker || '').toUpperCase().trim();
        if (tickerFilter !== 'ALL' && ticker !== tickerFilter) return false;
        if (classFilter !== 'ALL') {
            const cls = getAssetClassForTicker(ticker);
            if (cls !== classFilter) return false;
        }
        return true;
    });

    // Atualiza ícones de ordenação na tabela de lista
    const listSortIcons = {
        ticker: 'sortIconProvTicker',
        class: 'sortIconProvClass',
        status: 'sortIconProvStatus',
        type: 'sortIconProvType',
        dataCom: 'sortIconProvDataCom',
        date: 'sortIconProvDate',
        quantity: 'sortIconProvQty',
        unitValue: 'sortIconProvUnitVal',
        totalValue: 'sortIconProvTotalVal',
        netValue: 'sortIconProvNetVal'
    };

    Object.entries(listSortIcons).forEach(([field, iconId]) => {
        const icon = document.getElementById(iconId);
        if (!icon) return;
        if (provListSortField === field) {
            icon.className = provListSortAsc ? 'fas fa-sort-up' : 'fas fa-sort-down';
            icon.style.color = '#0984E3';
        } else {
            icon.className = 'fas fa-sort';
            icon.style.color = '';
        }
    });

    const sortSelect = document.getElementById('provListSortSelect');
    if (sortSelect) {
        const expectedVal = `${provListSortField}_${provListSortAsc ? 'asc' : 'desc'}`;
        if (Array.from(sortSelect.options).some(opt => opt.value === expectedVal)) {
            sortSelect.value = expectedVal;
        }
    }

    const sumTotal = filtered.reduce((acc, d) => acc + getDividendTotalValue(d), 0);
    const pill = document.getElementById('provListTotalPill');
    if (pill) pill.textContent = `Total ${formatCurrency(sumTotal)}`;

    if (filtered.length === 0) {
        const hasFilters = statusFilter !== 'ALL' || yearFilter !== 'ALL' || classFilter !== 'ALL' || tickerFilter !== 'ALL';
        if (allDividends.length > 0 && hasFilters) {
            body.innerHTML = `
                <div class="empty-state empty-state-compact">
                    <span class="empty-icon">🔍</span>
                    <h3>Nenhum provento com esses filtros</h3>
                    <p>Ajuste o status, ano, tipo de ativo ou ticker selecionado para visualizar seus proventos.</p>
                    <div class="empty-state-actions">
                        <button type="button" class="btn btn-outline btn-sm" data-action="clear-prov-filters">
                            <i class="fas fa-times" aria-hidden="true"></i> Limpar filtros
                        </button>
                    </div>
                </div>
            `;
        } else {
            body.innerHTML = `
                <div class="empty-state empty-state-compact">
                    <span class="empty-icon">💰</span>
                    <h3>Nenhum provento encontrado</h3>
                    <p>Registre seus proventos recebidos ou a receber para acompanhar os rendimentos da sua carteira.</p>
                    <div class="empty-state-actions">
                        <button type="button" class="btn btn-primary btn-sm" data-action="open-dividend">
                            <i class="fas fa-plus" aria-hidden="true"></i> Registrar Provento
                        </button>
                    </div>
                </div>
            `;
        }
        return;
    }

    const safeEsc = (v) => (typeof sanitizeString === 'function')
        ? sanitizeString(String(v ?? ''))
        : String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

    // Ordenação dos proventos
    filtered.sort((a, b) => {
        let cmp = 0;
        const tickerA = (a.ticker || '').toUpperCase();
        const tickerB = (b.ticker || '').toUpperCase();
        const dateA = getDividendISODate(a) || a.date || '';
        const dateB = getDividendISODate(b) || b.date || '';
        const dataComA = extractDataCom(a) || '';
        const dataComB = extractDataCom(b) || '';
        const totalA = getDividendTotalValue(a);
        const totalB = getDividendTotalValue(b);
        const isJCPA = (a.type && String(a.type).toUpperCase().includes('JCP'));
        const isJCPB = (b.type && String(b.type).toUpperCase().includes('JCP'));
        const jcpTax = (typeof window !== 'undefined' && window.TONU_JCP_TAX_RATE !== undefined) ? window.TONU_JCP_TAX_RATE : (typeof globalThis !== 'undefined' ? globalThis.TONU_JCP_TAX_RATE : 0);
        const netA = isJCPA ? totalA * (1 - jcpTax) : totalA;
        const netB = isJCPB ? totalB * (1 - jcpTax) : totalB;

        switch (provListSortField) {
            case 'ticker':
                cmp = tickerA.localeCompare(tickerB);
                break;
            case 'class':
                cmp = getAssetClassForTicker(tickerA).localeCompare(getAssetClassForTicker(tickerB));
                break;
            case 'status':
                cmp = (dateA <= todayISO ? 0 : 1) - (dateB <= todayISO ? 0 : 1);
                break;
            case 'type':
                cmp = (a.type || '').localeCompare(b.type || '');
                break;
            case 'dataCom':
                cmp = dataComA.localeCompare(dataComB);
                break;
            case 'date':
                cmp = dateA.localeCompare(dateB);
                break;
            case 'quantity':
                cmp = getDividendQuantity(a) - getDividendQuantity(b);
                break;
            case 'unitValue':
                cmp = getDividendUnitValue(a) - getDividendUnitValue(b);
                break;
            case 'totalValue':
                cmp = totalA - totalB;
                break;
            case 'netValue':
                cmp = netA - netB;
                break;
            default:
                cmp = dateA.localeCompare(dateB);
        }
        return provListSortAsc ? cmp : -cmp;
    });

    const jcpTaxRate = (typeof window !== 'undefined' && window.TONU_JCP_TAX_RATE !== undefined)
        ? window.TONU_JCP_TAX_RATE
        : (typeof globalThis !== 'undefined' ? globalThis.TONU_JCP_TAX_RATE : 0);

    const buildProventoCardHtml = (d) => {
        const safeId = safeEsc(d.id);
        const ticker = safeEsc((d.ticker || '').toUpperCase().trim());
        const cls = safeEsc(getAssetClassForTicker(ticker));
        const iconCls = getIconForClass(cls);
        const isoDate = getDividendISODate(d);
        const isPaid = isoDate <= todayISO;
        const iconColor = isPaid ? '#00B894' : '#0284C7';
        const squircleBg = isPaid ? 'rgba(0, 184, 148, 0.14)' : 'rgba(2, 132, 199, 0.14)';
        const squircleIcon = isPaid ? 'fas fa-hand-holding-usd' : 'far fa-clock';
        const statusBadge = isPaid
            ? `<span class="badge-mobile paid-prov"><i class="fas fa-check-circle" aria-hidden="true"></i> Pago</span>`
            : `<span class="badge-mobile pending-prov"><i class="far fa-clock" aria-hidden="true"></i> A Receber</span>`;

        const provTypeLabel = safeEsc(d.type || 'Dividendos');
        const dataCom = extractDataCom(d);
        const dataComDisplay = dataCom ? formatPtBrDate(dataCom) : '';
        const datePayDisplay = formatPtBrDate(isoDate || d.date);

        const totalVal = getDividendTotalValue(d);
        const unitVal = getDividendUnitValue(d);
        const qtyVal = getDividendQuantity(d);
        const isJCP = (d.type && String(d.type).toUpperCase().includes('JCP'));
        const netVal = (d.net_value !== undefined && d.net_value !== null && Number(d.net_value) > 0)
            ? Number(d.net_value)
            : (isJCP ? totalVal * (1 - jcpTaxRate) : totalVal);
        const taxBadge = isJCP
            ? `<span class="badge-mobile jcp-tax" title="JCP sujeito a retenção de IR na fonte">-${Math.round(jcpTaxRate * 100)}% IR</span>`
            : `<span class="badge-mobile isento-prov" title="Isento de Imposto de Renda">Isento IR</span>`;

        return `
            <div class="invest-row-slot">
                <div class="swipe-row-wrap" data-swipe-row data-swipe-width="136">
                    <div class="swipe-actions-tray">
                        <button type="button" class="swipe-action-btn swipe-action-edit" data-prov-edit="${safeId}" aria-label="Editar provento">
                            <i class="fas fa-pencil-alt" aria-hidden="true"></i>
                            <span>Editar</span>
                        </button>
                        <button type="button" class="swipe-action-btn swipe-action-delete" data-prov-delete="${safeId}" aria-label="Apagar provento">
                            <i class="fas fa-trash-alt" aria-hidden="true"></i>
                            <span>Apagar</span>
                        </button>
                    </div>
                    <div class="invest-item-card clean-list-card compact-tx-card" data-swipe-content data-prov-id="${safeId}" role="button" tabindex="0">
                        <div class="mobile-icon-squircle ${isPaid ? 'squircle-prov-paid' : 'squircle-prov-pending'}" title="${cls}">
                            <i class="${squircleIcon}" aria-hidden="true"></i>
                        </div>
                        <div class="clean-card-body">
                            <div class="clean-card-top">
                                <span class="clean-card-title">${ticker} <span class="invest-card-subtitle">· ${provTypeLabel}</span></span>
                                <div class="clean-card-amount-wrap">
                                    <span class="clean-card-amount ${isPaid ? 'income' : 'info'}">
                                        + ${formatCurrency(netVal)}
                                    </span>
                                    <div class="invest-desktop-actions">
                                        <button type="button" class="btn-icon-sm" data-prov-edit="${safeId}" title="Editar provento" aria-label="Editar provento ${ticker}">
                                            <i class="fas fa-pencil-alt" aria-hidden="true"></i>
                                        </button>
                                        <button type="button" class="btn-icon-sm btn-danger" data-prov-delete="${safeId}" title="Excluir provento" aria-label="Excluir provento ${ticker}">
                                            <i class="fas fa-trash-alt" aria-hidden="true"></i>
                                        </button>
                                    </div>
                                </div>
                            </div>
                            <div class="clean-card-meta-line">
                                <span class="clean-tag category"><i class="${iconCls}" aria-hidden="true"></i> ${cls}</span>
                                ${statusBadge}
                                ${taxBadge}
                                <span class="clean-tag qty-tag">${formatNumber(qtyVal, 2)} un. × ${formatCurrency(unitVal)}</span>
                                ${isJCP && Math.abs(totalVal - netVal) > 0.009 ? `<span class="clean-tag bruto-tag">Bruto: ${formatCurrency(totalVal)}</span>` : ''}
                                <span class="clean-card-meta-dates">
                                    <span><i class="far fa-calendar-alt invest-meta-date-icon" aria-hidden="true"></i>Pag: ${datePayDisplay}</span>
                                    ${dataComDisplay ? `<span><i class="far fa-bookmark invest-meta-date-icon" aria-hidden="true"></i>Com: ${dataComDisplay}</span>` : ''}
                                </span>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;
    };

    const shouldGroupByDate = (provListSortField === 'date' || provListSortField === 'dataCom');
    if (!shouldGroupByDate) {
        body.innerHTML = `<div class="invest-statement-groups"><div class="invest-day-items">${filtered.map(buildProventoCardHtml).join('')}</div></div>`;
        if (typeof window.TonuSetupSwipe === 'function') window.TonuSetupSwipe();
        return;
    }

    const groups = [];
    const groupMap = new Map();
    filtered.forEach(d => {
        const rawKey = provListSortField === 'dataCom'
            ? extractDataCom(d)
            : (getDividendISODate(d) || d.date);
        const dateKey = normalizeInvestDateKey(rawKey);
        if (!groupMap.has(dateKey)) {
            const g = { dateKey, items: [], dayNetTotal: 0 };
            groupMap.set(dateKey, g);
            groups.push(g);
        }
        const g = groupMap.get(dateKey);
        g.items.push(d);

        const totalVal = getDividendTotalValue(d);
        const isJCP = (d.type && String(d.type).toUpperCase().includes('JCP'));
        const netVal = (d.net_value !== undefined && d.net_value !== null && Number(d.net_value) > 0)
            ? Number(d.net_value)
            : (isJCP ? totalVal * (1 - jcpTaxRate) : totalVal);
        g.dayNetTotal += netVal;
    });

    const groupsHtml = groups.map(g => {
        const dateLabel = getInvestDateGroupLabel(g.dateKey);
        const countLabel = `${g.items.length} ${g.items.length === 1 ? 'provento' : 'proventos'}`;
        return `
            <section class="invest-day-group" aria-label="${dateLabel}">
                <div class="ios-section-header">
                    <span class="invest-date-group-title">
                        <i class="far fa-calendar-alt" aria-hidden="true"></i>
                        <span>${dateLabel}</span>
                        <span class="invest-date-count-badge">${countLabel}</span>
                    </span>
                    <span class="subtotal-pill positive">+ ${formatCurrency(g.dayNetTotal)}</span>
                </div>
                <div class="invest-day-items">
                    ${g.items.map(buildProventoCardHtml).join('')}
                </div>
            </section>
        `;
    }).join('');

    body.innerHTML = `<div class="invest-statement-groups">${groupsHtml}</div>`;
    if (typeof window.TonuSetupSwipe === 'function') {
        window.TonuSetupSwipe();
    }
}

function renderDividendsTable() {
    renderProventosListTable();
}

// ============================================
// MODAL META & DISTRIBUIÇÃO
// ============================================
function openMonthlyGoalModal() {
    const current = localStorage.getItem('tonu_dividend_monthly_goal') || '500';
    const input = document.getElementById('goalInputValue');
    if (input) input.value = formatCurrency(parseFloat(current)).replace(/(?:BRL|USD|EUR|US\$|R\$|[€$])/gi, '').trim();
    openModal('monthlyGoalModal');
}

function closeMonthlyGoalModal() {
    closeModal('monthlyGoalModal');
}

function saveMonthlyGoal(e) {
    if (e) e.preventDefault();
    const input = document.getElementById('goalInputValue');
    if (!input) return;
    const val = parsePriceInput(input.value);
    if (val <= 0) {
        showToast('❌ Insira um valor válido para a meta', 'error');
        return;
    }
    localStorage.setItem('tonu_dividend_monthly_goal', val.toString());
    closeMonthlyGoalModal();
    updateProventosSummary();
    showToast('✅ Meta mensal de proventos atualizada!', 'success');
}

function openAllTickersDistributionModal() {
    const container = document.getElementById('allTickersListContainer');
    if (!container) return;

    if (!last12MTickersData || last12MTickersData.length === 0) {
        container.innerHTML = '<p class="all-tickers-empty">Nenhum provento registrado nos últimos 12 meses.</p>';
    } else {
        const totalSum = last12MTickersData.reduce((a, b) => a + b[1], 0);
        const colorsCount = 8;

        container.innerHTML = last12MTickersData.map((item, idx) => {
            const pct = totalSum > 0 ? ((item[1] / totalSum) * 100).toFixed(2).replace('.', ',') : '0,00';
            const colorIdx = idx % colorsCount;
            return `
                <div class="all-tickers-row">
                    <div class="all-tickers-left">
                        <span class="all-tickers-dot dist-color-${colorIdx}"></span>
                        <strong class="all-tickers-ticker">${item[0]}</strong>
                    </div>
                    <div class="all-tickers-right">
                        <div class="all-tickers-val">${formatCurrency(item[1])}</div>
                        <div class="all-tickers-pct">${pct}%</div>
                    </div>
                </div>
            `;
        }).join('');
    }

    openModal('allTickersModal');
}

function closeAllTickersModal() {
    closeModal('allTickersModal');
}

function filterMeusProventosByChartClick(label) {
    if (!label) return;
    if (label.includes('/')) {
        const parts = label.split('/');
        const yr2 = parts[1];
        const fullYear = yr2.length === 2 ? `20${yr2}` : yr2;
        const yearSelect = document.getElementById('provListYearSelect');
        if (yearSelect) {
            yearSelect.value = fullYear;
            renderProventosListTable();
        }
    } else if (label.length === 4) {
        const yearSelect = document.getElementById('provListYearSelect');
        if (yearSelect) {
            yearSelect.value = label;
            renderProventosListTable();
        }
    }
    const cardMeus = document.getElementById('cardMeusProventos');
    if (cardMeus) {
        cardMeus.scrollIntoView({ behavior: 'smooth' });
    }
}

// ============================================
// ATUALIZAR UI
// ============================================
function updateSummary() {
    const totalCurrentValue = positions.reduce((s, p) => s + (p.currentValue || 0), 0);
    const totalInvested = positions.reduce((s, p) => s + (p.costBasis || 0), 0);
    const unrealizedGain = Math.round((totalCurrentValue - totalInvested) * 100) / 100;
    const returnPct = totalInvested > 0 ? (unrealizedGain / totalInvested) * 100 : 0;

    // Variação diária baseada no fechamento anterior
    const dayChange = positions.reduce((s, p) => {
        const prev = p.quote?.previousClose || p.quote?.price || 0;
        const curr = p.quote?.price || 0;
        return s + ((curr - prev) * p.quantity);
    }, 0);
    const previousTotal = totalCurrentValue - dayChange;
    const dayPct = previousTotal > 0 ? (dayChange / previousTotal) * 100 : 0;

    const totalDividends = allDividends.reduce((sum, d) => sum + getDividendTotalValue(d), 0);
    const dividendsCount = allDividends.length;

    salvarPatrimonio(Math.round(totalCurrentValue * 100) / 100);

    try {
        const uid = currentUser?.id || 'demo';
        localStorage.setItem('tonu_total_equity_' + uid, String(Math.round(totalCurrentValue * 100) / 100));
        localStorage.setItem('tonu_total_invested_' + uid, String(Math.round(totalInvested * 100) / 100));
        localStorage.setItem('tonu_unrealized_gain_' + uid, String(unrealizedGain));
        localStorage.setItem('tonu_return_pct_' + uid, String(Math.round(returnPct * 100) / 100));
        localStorage.setItem('tonu_total_equity_updated_at_' + uid, new Date().toISOString());
    } catch (_) {}

    const patrimonyEl = document.getElementById('totalPatrimony');
    const variationEl = document.getElementById('patrimonyVariation');
    const assetCountEl = document.getElementById('assetCount');
    const assetSubEl = document.getElementById('assetCountSub');
    const returnEl = document.getElementById('totalReturn');
    const gainEl = document.getElementById('totalGain');
    const dividendsEl = document.getElementById('totalDividends');
    const dividendsCountEl = document.getElementById('dividendsCount');

    const anim = typeof window.animateValue === 'function' ? window.animateValue : null;
    if (patrimonyEl) {
        if (anim) anim(patrimonyEl, totalCurrentValue, formatCurrency);
        else patrimonyEl.textContent = formatCurrency(totalCurrentValue);
    }

    if (variationEl) {
        const sign = dayChange >= 0 ? '+' : '';
        const dayText = Math.abs(dayChange) > 0.01 
            ? ` | Dia: ${sign}${formatCurrency(dayChange)} (${sign}${dayPct.toFixed(2)}%)`
            : '';
        variationEl.innerHTML = `Aplicado: <strong>${formatCurrency(totalInvested)}</strong>${dayText}`;
        variationEl.className = 'stat-sub';
    }

    if (assetCountEl) {
        if (anim) anim(assetCountEl, positions.length, v => String(Math.round(v)));
        else assetCountEl.textContent = positions.length;
    }
    if (assetSubEl) assetSubEl.textContent =
        `${positions.length} posiç${positions.length !== 1 ? 'ões' : 'ão'} ativa${positions.length !== 1 ? 's' : ''}`;

    if (returnEl) {
        const colorClass = returnPct >= 0 ? 'text-success' : 'text-danger';
        if (anim) anim(returnEl, returnPct, v => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`);
        else {
            const returnSign = returnPct >= 0 ? '+' : '';
            returnEl.textContent = `${returnSign}${returnPct.toFixed(2)}%`;
        }
        returnEl.className = `stat-value ${colorClass}`;
    }

    if (gainEl) {
        const gainSign = unrealizedGain >= 0 ? '+' : '';
        const colorClass = unrealizedGain >= 0 ? 'text-success' : 'text-danger';
        gainEl.textContent = `Ganho de ${gainSign}${formatCurrency(unrealizedGain)}`;
        gainEl.className = `stat-sub ${colorClass}`;
    }

    if (dividendsEl) {
        if (anim) anim(dividendsEl, totalDividends, formatCurrency);
        else dividendsEl.textContent = formatCurrency(totalDividends);
    }
    if (dividendsCountEl) dividendsCountEl.textContent = `${dividendsCount} provento${dividendsCount !== 1 ? 's' : ''}`;

    // ITEM 10: Atualizar Card de Conquistas com dados de portfolio_snapshots e proventos
    updateAchievementCard(totalCurrentValue, totalInvested);
}

async function updateAchievementCard(totalCurrentEquity, totalInvested) {
    try {
        const todayStr = (typeof getToday === 'function') ? getToday() : new Date().toLocaleDateString('sv');
        const todayDate = new Date(todayStr + 'T12:00:00');
        const d30 = new Date(todayDate);
        d30.setDate(d30.getDate() - 30);
        const date30DaysAgoStr = d30.toLocaleDateString('sv');

        const d90 = new Date(todayDate);
        d90.setDate(d90.getDate() - 90);
        const date90DaysAgoStr = d90.toLocaleDateString('sv');

        const formattedToday = typeof formatDate === 'function' ? formatDate(todayStr) : todayStr;

        const dateElPC = document.getElementById('achievementDateLabelPC');
        const valElPC = document.getElementById('achievementTotalValuePC');
        const growthElPC = document.getElementById('achievementGrowthTextPC');
        const divsElPC = document.getElementById('achievementDividendsTextPC');

        const dateElMobile = document.getElementById('achievementDateLabelMobile');
        const valElMobile = document.getElementById('achievementTotalValueMobile');
        const growthElMobile = document.getElementById('achievementGrowthTextMobile');
        const divsElMobile = document.getElementById('achievementDividendsTextMobile');

        const totalFormatted = typeof formatCurrency === 'function' ? formatCurrency(totalCurrentEquity) : `R$ ${Number(totalCurrentEquity || 0).toFixed(2)}`;

        const anim = typeof window.animateValue === 'function' ? window.animateValue : null;
        if (dateElPC) dateElPC.textContent = `Valor até ${formattedToday}`;
        if (valElPC) {
            if (anim) anim(valElPC, Number(totalCurrentEquity) || 0, formatCurrency);
            else valElPC.textContent = totalFormatted;
        }
        if (dateElMobile) dateElMobile.textContent = `Valor até ${formattedToday}`;
        if (valElMobile) {
            if (anim) anim(valElMobile, Number(totalCurrentEquity) || 0, formatCurrency);
            else valElMobile.textContent = totalFormatted;
        }

        let pastSnapshots = [];
        let proventos90Dias = 0;

        if (window.supabaseClient && currentUser?.id) {
            try {
                if (totalCurrentEquity > 0) {
                    await window.supabaseClient.from('portfolio_snapshots').upsert({
                        user_id: currentUser.id,
                        date: todayStr,
                        total_equity: Math.round(totalCurrentEquity * 100) / 100,
                        total_invested: Math.round((totalInvested || 0) * 100) / 100
                    }, { onConflict: 'user_id,date' });
                }

                const { data: snaps } = await window.supabaseClient
                    .from('portfolio_snapshots')
                    .select('*')
                    .eq('user_id', currentUser.id)
                    .order('date', { ascending: true });

                if (snaps && snaps.length > 0) {
                    pastSnapshots = snaps;
                }

                const { data: divs } = await window.supabaseClient
                    .from('dividends')
                    .select('total_value, date')
                    .eq('user_id', currentUser.id)
                    .gte('date', date90DaysAgoStr)
                    .lte('date', todayStr);

                if (divs && divs.length > 0) {
                    proventos90Dias = divs.reduce((acc, d) => acc + (parseFloat(d.total_value) || 0), 0);
                }
            } catch (err) {
                console.warn('⚠️ Aviso ao buscar dados para Card de Conquista:', err);
            }
        }

        const localDividends = (Array.isArray(allDividends) && allDividends.length > 0)
            ? allDividends
            : (Array.isArray(window.allDividends) ? window.allDividends : []);
        if (proventos90Dias === 0 && localDividends.length > 0) {
            proventos90Dias = localDividends
                .filter(d => {
                    const isoDate = (typeof getDividendISODate === 'function' ? getDividendISODate(d) : '') || (d.date ? String(d.date).slice(0, 10) : '');
                    return isoDate && isoDate >= date90DaysAgoStr && isoDate <= todayStr;
                })
                .reduce((acc, d) => acc + (getDividendTotalValue(d) || parseFloat(d.amount) || 0), 0);
        }

        let growthHtml = '';
        if (pastSnapshots.length > 0) {
            let baseSnapshot = null;
            for (let i = pastSnapshots.length - 1; i >= 0; i--) {
                if (pastSnapshots[i].date <= date30DaysAgoStr) {
                    baseSnapshot = pastSnapshots[i];
                    break;
                }
            }

            if (baseSnapshot && baseSnapshot.total_equity > 0) {
                const diff = totalCurrentEquity - baseSnapshot.total_equity;
                const pct = (diff / baseSnapshot.total_equity) * 100;
                const sign = diff >= 0 ? '+' : '';
                const diffFmt = typeof formatCurrency === 'function' ? formatCurrency(Math.abs(diff)) : `R$ ${Math.abs(diff).toFixed(2)}`;
                const word = diff >= 0 ? 'cresceu' : 'variou';
                const diffClass = diff >= 0 ? 'is-positive' : 'is-negative';
                growthHtml = `Seu patrimônio ${word} <strong class="achievement-diff-value ${diffClass}">${sign}${diffFmt} (${sign}${pct.toFixed(2)}%)</strong> nos últimos 30 dias`;
            } else {
                const firstDate = pastSnapshots[0]?.date ? (typeof formatDate === 'function' ? formatDate(pastSnapshots[0].date) : pastSnapshots[0].date) : formattedToday;
                growthHtml = `Histórico iniciado em ${firstDate} • Acompanhe a evolução diária da sua carteira`;
            }
        } else {
            growthHtml = `Histórico iniciado em ${formattedToday} • Acompanhe a evolução diária da sua carteira`;
        }

        const provFmt = typeof formatCurrency === 'function' ? formatCurrency(proventos90Dias) : `R$ ${proventos90Dias.toFixed(2)}`;
        const provHtml = `<i class="fas fa-coins achievement-prov-icon" aria-hidden="true"></i> Você recebeu <strong>${provFmt}</strong> em proventos nos últimos 90 dias`;

        if (growthElPC) growthElPC.innerHTML = growthHtml;
        if (divsElPC) divsElPC.innerHTML = provHtml;
        if (growthElMobile) growthElMobile.innerHTML = growthHtml;
        if (divsElMobile) divsElMobile.innerHTML = provHtml;
    } catch (e) {
        console.warn('Erro ao atualizar card de conquista:', e);
    }
}
window.updateAchievementCard = updateAchievementCard;

async function salvarPatrimonio(valor) {
    try {
        if (!currentUser || !currentUser.id) return;
        if (!window.supabaseClient || typeof window.supabaseClient.from !== 'function') return;

        const tableQuery = window.supabaseClient.from('user_stats');
        if (tableQuery && typeof tableQuery.upsert === 'function') {
            const { error } = await tableQuery.upsert({
                user_id: currentUser.id,
                patrimony: valor,
                updated_at: new Date().toISOString()
            }, { onConflict: 'user_id' });

            if (error) throw error;
            console.log('✅ Patrimônio salvo:', valor);
        } else if (tableQuery) {
            const { data: existing } = await tableQuery.select('id').eq('user_id', currentUser.id).maybeSingle();
            if (existing && existing.id) {
                await tableQuery.update({ patrimony: valor, updated_at: new Date().toISOString() }).eq('user_id', currentUser.id);
            } else {
                await tableQuery.insert([{ user_id: currentUser.id, patrimony: valor, updated_at: new Date().toISOString() }]);
            }
            console.log('✅ Patrimônio salvo via fallback:', valor);
        }
    } catch (error) {
        console.warn('⚠️ Não foi possível sincronizar patrimônio em user_stats:', error?.message || error);
    }
}

function updateClassCounts() {
    const counts = { Todos: positions.length, Ações: 0, FIIs: 0, ETFs: 0, Tesouro: 0 };

    for (const p of positions) {
        if (counts.hasOwnProperty(p.assetClass)) {
            counts[p.assetClass]++;
        }
    }

    const countTodos = document.getElementById('countTodos');
    const countAcoes = document.getElementById('countAções');
    const countFIIs = document.getElementById('countFIIs');
    const countETFs = document.getElementById('countETFs');
    const countTesouro = document.getElementById('countTesouro');

    if (countTodos) countTodos.textContent = counts.Todos;
    const myAssetsCount = document.getElementById('myAssetsCount');
    if (myAssetsCount) myAssetsCount.textContent = counts.Todos;
    if (countAcoes) countAcoes.textContent = counts.Ações;
    if (countFIIs) countFIIs.textContent = counts.FIIs;
    if (countETFs) countETFs.textContent = counts.ETFs;
    if (countTesouro) countTesouro.textContent = counts.Tesouro;
}

// ============================================
// RENDER CARDS POR CLASSE
// ============================================
function renderClassCards() {
    const container = document.getElementById('classCards');
    if (!container) return;

    const classes = ['Ações', 'FIIs', 'ETFs', 'Tesouro'];
    const icons = {
        'Ações': '📈',
        'FIIs': '🏢',
        'ETFs': '📊',
        'Tesouro': '🏛️'
    };

    let html = '';

    classes.forEach(cls => {
        const items = positions.filter(p => p.assetClass === cls);
        const total = items.reduce((s, p) => s + p.currentValue, 0);
        const count = items.length;
        const isActive = cls === selectedClass ? 'active' : '';

        html += `
            <div class="class-card ${isActive}" data-class="${cls}" role="button" tabindex="0">
                <div class="class-header">
                    <span class="class-name">${cls}</span>
                    <span class="class-icon">${icons[cls] || '📦'}</span>
                </div>
                <div class="class-total">${formatCurrency(total)}</div>
                <div class="class-stats">
                    <span>${count} ativo${count !== 1 ? 's' : ''}</span>
                </div>
            </div>
        `;
    });

    container.innerHTML = html;
}

// ============================================
// RENDER CARTEIRA
// ============================================
function renderTable() {
    const container = document.getElementById('assetList');
    if (!container) return;

    let filtered = positions;
    if (selectedClass !== 'Todos') {
        filtered = positions.filter(p => p.assetClass === selectedClass);
    }

    const searchInputEl = document.getElementById('portfolioSearchInput');
    const query = ((searchInputEl ? searchInputEl.value : portfolioSearchQuery) || '').trim().toUpperCase();
    portfolioSearchQuery = query;
    if (query) {
        filtered = filtered.filter(p => {
            const tk = (p.ticker || '').toUpperCase();
            const cls = (p.assetClass || '').toUpperCase();
            return tk.includes(query) || cls.includes(query);
        });
    }

    updateClassCounts();

    const total = positions.reduce((s, p) => s + p.currentValue, 0);
    const totalEl = document.getElementById('portfolioTotal');
    if (totalEl) {
        if (typeof window.animateValue === 'function') window.animateValue(totalEl, total, formatCurrency);
        else totalEl.textContent = formatCurrency(total);
    }

    renderClassCards();
    renderPieChart();

    if (filtered.length === 0) {
        if (positions.length > 0 && (query || selectedClass !== 'Todos')) {
            container.innerHTML = `
                <div class="empty-state empty-state-compact">
                    <span class="empty-icon">🔍</span>
                    <h3>Nenhum ativo encontrado</h3>
                    <p>Nenhum ativo em custódia corresponde ao filtro atual.</p>
                    <div class="empty-state-actions">
                        <button type="button" class="btn btn-outline btn-sm" data-action="clear-portfolio-search">
                            <i class="fas fa-times" aria-hidden="true"></i> Limpar busca
                        </button>
                    </div>
                </div>
            `;
        } else {
            container.innerHTML = `
                <div class="empty-state">
                    <span class="empty-icon">📊</span>
                    <h3>Sua carteira está zerada</h3>
                    <p>Registre sua primeira compra para acompanhar a rentabilidade e proventos da sua carteira.</p>
                    <div class="empty-state-actions">
                        <button type="button" class="btn btn-primary" data-action="open-operation" aria-label="Nova operação">
                            <i class="fas fa-plus" aria-hidden="true"></i> Nova operação
                        </button>
                    </div>
                </div>
            `;
        }
        return;
    }

    const sortedItems = [...filtered].sort((a, b) => b.portfolioPct - a.portfolioPct);

    let html = `
        <div class="portfolio-table-wrap">
            <table class="transactions-table portfolio-positions-table">
                <thead>
                    <tr>
                        <th>Ativo</th>
                        <th class="num-col">Qtd.</th>
                        <th class="num-col">Preço Médio</th>
                        <th class="num-col">Cotação Atual</th>
                        <th class="num-col">Valor Total</th>
                        <th class="num-col">Ganho / Rentabilidade</th>
                        <th class="num-col">% Carteira</th>
                    </tr>
                </thead>
                <tbody>
    `;

    sortedItems.forEach(p => {
        const price = p.quote?.price || p.averageCost || 0;
        const gain = p.gain || 0;
        const gainPct = p.gainPct || 0;
        const changePct = p.quote?.changePct || 0;
        const quantity = p.quantity || 0;
        const isRealQuote = p.quote && !p.quote.simulated;

        const gainClass = gain >= 0 ? 'text-success' : 'text-danger';
        const changeClass = changePct > 0 ? 'text-success' : changePct < 0 ? 'text-danger' : 'text-muted';
        const signGain = gain >= 0 ? '+' : '';
        const signChange = changePct > 0 ? '+' : '';

        const quoteBadge = isRealQuote 
            ? `<span class="quote-live-dot is-live" title="Cotação ao vivo (B3)"></span>`
            : `<span class="quote-live-dot is-avg" title="Preço Médio de Aquisição"></span>`;

        html += `
            <tr>
                <td>
                    <div class="portfolio-ticker-cell">
                        <span class="portfolio-ticker-name">${p.ticker}</span>
                        <span class="portfolio-class-pill">${p.assetClass}</span>
                    </div>
                </td>
                <td class="num-col num-qty">${quantity}</td>
                <td class="num-col num-avg">${formatCurrency(p.averageCost)}</td>
                <td class="num-col num-quote">
                    ${formatCurrency(price)}${quoteBadge}
                    ${isRealQuote && Math.abs(changePct) > 0.001 ? `<div class="portfolio-sub-pct ${changeClass}">${signChange}${changePct.toFixed(2)}%</div>` : ''}
                </td>
                <td class="num-col num-total">${formatCurrency(p.currentValue)}</td>
                <td class="num-col num-gain ${gainClass}">
                    ${signGain}${formatCurrency(gain)}
                    <div class="portfolio-sub-pct">${signGain}${gainPct.toFixed(2)}%</div>
                </td>
                <td class="num-col num-pct">${p.portfolioPct.toFixed(1)}%</td>
            </tr>
        `;
    });

    html += `
                </tbody>
            </table>
        </div>
    `;

    container.innerHTML = html;
}

// ============================================
// RENDER LANÇAMENTOS
// ============================================
function populateLancamentosFilterDropdown() {
    const tickerSelect = document.getElementById('lancTickerSelect');
    if (!tickerSelect) return;

    const currentVal = tickerSelect.value || 'ALL';
    const tickers = [...new Set(allTransactions.map(tx => (tx.ticker || '').toUpperCase().trim()).filter(Boolean))].sort();
    tickerSelect.innerHTML = '<option value="ALL">Todos os ativos</option>' +
        tickers.map(t => `<option value="${t}">${t}</option>`).join('');
    if (tickers.includes(currentVal) || currentVal === 'ALL') {
        tickerSelect.value = currentVal;
    }
}

function renderTransactions() {
    const body = document.getElementById('transactionsBody');
    if (!body) return;

    populateLancamentosFilterDropdown();

    const searchQuery = (document.getElementById('lancSearchInput')?.value || '').trim().toUpperCase();
    const periodFilter = document.getElementById('lancPeriodSelect')?.value || 'ALL';
    const tickerFilter = document.getElementById('lancTickerSelect')?.value || 'ALL';
    const classFilter = document.getElementById('lancClassSelect')?.value || 'ALL';
    const typeFilter = document.getElementById('lancTypeSelect')?.value || 'ALL';

    const clearBtn = document.getElementById('lancClearFiltersBtn');
    const hasFilters = Boolean(searchQuery) || periodFilter !== 'ALL' || tickerFilter !== 'ALL' || classFilter !== 'ALL' || typeFilter !== 'ALL';
    if (clearBtn) {
        clearBtn.classList.toggle('hidden', !hasFilters);
    }

    let cutoffKey = '';
    if (periodFilter !== 'ALL') {
        const now = new Date();
        let cutoffDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        if (periodFilter === '30D') cutoffDate.setDate(cutoffDate.getDate() - 30);
        else if (periodFilter === '3M') cutoffDate.setMonth(cutoffDate.getMonth() - 3);
        else if (periodFilter === '6M') cutoffDate.setMonth(cutoffDate.getMonth() - 6);
        else if (periodFilter === '12M') cutoffDate.setFullYear(cutoffDate.getFullYear() - 1);
        else if (periodFilter === 'CURRENT_YEAR') cutoffDate = new Date(now.getFullYear(), 0, 1);
        cutoffKey = `${cutoffDate.getFullYear()}-${String(cutoffDate.getMonth() + 1).padStart(2, '0')}-${String(cutoffDate.getDate()).padStart(2, '0')}`;
    }

    const resolveTxClass = (tx) => {
        const cleanTicker = (tx.ticker || '').toUpperCase().trim();
        let rawClass = tx.asset_class;
        if (KNOWN_STOCK_UNITS.has(cleanTicker)) rawClass = 'Ações';
        else if (KNOWN_ETFS.has(cleanTicker)) rawClass = 'ETFs';
        return normalizeClass(rawClass || inferClass(cleanTicker) || 'Ações');
    };

    const filtered = allTransactions.filter(tx => {
        const cleanTicker = (tx.ticker || '').toUpperCase().trim();
        const assetClass = resolveTxClass(tx);
        const isBuy = (tx.type || '').toLowerCase().includes('compra') || (tx.type || '').toLowerCase().includes('buy');
        const opLabel = isBuy ? 'Compra' : 'Venda';
        const dateKey = normalizeInvestDateKey(tx.date);

        if (cutoffKey && dateKey !== 'sem-data' && dateKey < cutoffKey) return false;
        if (tickerFilter !== 'ALL' && cleanTicker !== tickerFilter) return false;
        if (classFilter !== 'ALL' && assetClass !== classFilter) return false;
        if (typeFilter !== 'ALL' && opLabel !== typeFilter) return false;
        if (searchQuery) {
            const noteUpper = (tx.note || '').toUpperCase();
            if (!cleanTicker.includes(searchQuery) && !noteUpper.includes(searchQuery) && !assetClass.toUpperCase().includes(searchQuery)) {
                return false;
            }
        }
        return true;
    });

    // Atualiza pills resumo no cabeçalho da aba Lançamentos
    let buySum = 0;
    let sellSum = 0;
    filtered.forEach(tx => {
        const val = parseBrazilianNumber(tx.total_value !== undefined && tx.total_value !== null && tx.total_value !== '' ? tx.total_value : tx.amount);
        const isBuy = (tx.type || '').toLowerCase().includes('compra') || (tx.type || '').toLowerCase().includes('buy');
        if (isBuy) buySum += val;
        else sellSum += val;
    });
    const countEl = document.getElementById('lancCountSummary');
    if (countEl) countEl.textContent = `${filtered.length} ${filtered.length === 1 ? 'operação' : 'operações'}`;
    const buyEl = document.getElementById('lancBuySummary');
    if (buyEl) buyEl.textContent = `Compras: ${formatCurrency(buySum)}`;
    const sellEl = document.getElementById('lancSellSummary');
    if (sellEl) sellEl.textContent = `Vendas: ${formatCurrency(sellSum)}`;

    if (allTransactions.length === 0) {
        body.innerHTML = `
            <div class="empty-state empty-state-compact">
                <span class="empty-icon">📭</span>
                <h3>Nenhum lançamento registrado</h3>
                <p>Registre suas operações para acompanhar seu histórico de compras e vendas.</p>
                <div class="empty-state-actions">
                    <button type="button" class="btn btn-primary btn-sm" data-action="open-operation">
                        <i class="fas fa-plus" aria-hidden="true"></i> Nova Operação
                    </button>
                </div>
            </div>
        `;
        return;
    }

    if (filtered.length === 0) {
        body.innerHTML = `
            <div class="empty-state empty-state-compact">
                <span class="empty-icon">🔍</span>
                <h3>Nenhum lançamento com esses filtros</h3>
                <p>Tente ajustar o período, ativo, classe ou busca digitada.</p>
                <div class="empty-state-actions">
                    <button type="button" class="btn btn-outline btn-sm" data-action="clear-lanc-filters">
                        <i class="fas fa-times" aria-hidden="true"></i> Limpar filtros
                    </button>
                </div>
            </div>
        `;
        return;
    }

    const safeEsc = (v) => (typeof sanitizeString === 'function')
        ? sanitizeString(String(v ?? ''))
        : String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

    const sorted = [...filtered].sort((a, b) => {
        const keyA = normalizeInvestDateKey(a.date);
        const keyB = normalizeInvestDateKey(b.date);
        if (keyA !== keyB) return keyB.localeCompare(keyA);
        return new Date(b.date || 0) - new Date(a.date || 0);
    });

    const groups = [];
    const groupMap = new Map();
    sorted.forEach(tx => {
        const dateKey = normalizeInvestDateKey(tx.date);
        if (!groupMap.has(dateKey)) {
            const g = { dateKey, items: [], netTotal: 0 };
            groupMap.set(dateKey, g);
            groups.push(g);
        }
        const g = groupMap.get(dateKey);
        g.items.push(tx);
        const val = parseBrazilianNumber(tx.total_value !== undefined && tx.total_value !== null && tx.total_value !== '' ? tx.total_value : tx.amount);
        const isBuy = (tx.type || '').toLowerCase().includes('compra') || (tx.type || '').toLowerCase().includes('buy');
        g.netTotal += isBuy ? val : -val;
    });

    const classIcons = {
        'Ações': '📈',
        'FIIs': '🏢',
        'ETFs': '📊',
        'Tesouro': '🏛️'
    };

    const groupsHtml = groups.map(g => {
        const dateLabel = getInvestDateGroupLabel(g.dateKey);
        const countLabel = `${g.items.length} ${g.items.length === 1 ? 'lançamento' : 'lançamentos'}`;
        const isPositiveDay = g.netTotal >= 0;
        const subtotalText = `${isPositiveDay ? '+ ' : '- '}${formatCurrency(Math.abs(g.netTotal))}`;

        const cardsHtml = g.items.map(tx => {
            const safeId = safeEsc(tx.id);
            const isBuy = (tx.type || '').toLowerCase().includes('compra') || (tx.type || '').toLowerCase().includes('buy');
            const badgeText = isBuy ? 'Compra' : 'Venda';
            const color = isBuy ? '#00B894' : '#EF4444';
            const squircleBg = isBuy ? 'rgba(0, 184, 148, 0.14)' : 'rgba(239, 68, 68, 0.14)';

            const cleanTicker = safeEsc((tx.ticker || '').toUpperCase().trim());
            const assetClass = safeEsc(resolveTxClass(tx));
            const classIcon = classIcons[assetClass] || '📦';
            const qtyNum = parseBrazilianNumber(tx.quantity);
            const qtyFmt = qtyNum % 1 === 0 ? qtyNum.toFixed(0) : formatNumber(qtyNum, 4);

            return `
                <div class="invest-row-slot">
                    <div class="swipe-row-wrap" data-swipe-row data-swipe-width="136">
                        <div class="swipe-actions-tray">
                            <button type="button" class="swipe-action-btn swipe-action-edit" data-tx-edit="${safeId}" aria-label="Editar lançamento">
                                <i class="fas fa-pencil-alt" aria-hidden="true"></i>
                                <span>Editar</span>
                            </button>
                            <button type="button" class="swipe-action-btn swipe-action-delete" data-tx-delete="${safeId}" aria-label="Apagar lançamento">
                                <i class="fas fa-trash-alt" aria-hidden="true"></i>
                                <span>Apagar</span>
                            </button>
                        </div>
                        <div class="invest-item-card clean-list-card compact-tx-card" data-swipe-content data-tx-id="${safeId}" role="button" tabindex="0">
                            <div class="mobile-icon-squircle ${isBuy ? 'squircle-tx-buy' : 'squircle-tx-sell'}" title="${assetClass}">
                                <i class="fas ${isBuy ? 'fa-arrow-up' : 'fa-arrow-down'}" aria-hidden="true"></i>
                            </div>
                            <div class="clean-card-body">
                                <div class="clean-card-top">
                                    <span class="clean-card-title">${cleanTicker} <span class="invest-card-subtitle">· ${badgeText}</span></span>
                                    <div class="clean-card-amount-wrap">
                                        <span class="clean-card-amount ${isBuy ? 'income' : 'expense'}">
                                            ${isBuy ? '+ ' : '- '}${formatCurrency(tx.total_value)}
                                        </span>
                                        <div class="invest-desktop-actions">
                                            <button type="button" class="btn-icon-sm" data-tx-edit="${safeId}" title="Editar lançamento" aria-label="Editar ${cleanTicker}">
                                                <i class="fas fa-pencil-alt" aria-hidden="true"></i>
                                            </button>
                                            <button type="button" class="btn-icon-sm btn-danger" data-tx-delete="${safeId}" title="Excluir lançamento" aria-label="Excluir ${cleanTicker}">
                                                <i class="fas fa-trash-alt" aria-hidden="true"></i>
                                            </button>
                                        </div>
                                    </div>
                                </div>
                                <div class="clean-card-meta-line">
                                    <span class="clean-tag category">${classIcon} ${assetClass}</span>
                                    <span class="badge-mobile ${isBuy ? 'op-buy' : 'op-sell'}">${badgeText}</span>
                                    <span class="clean-tag qty-tag">${qtyFmt} un. @ ${formatCurrency(tx.unit_price)}</span>
                                    <span class="clean-card-meta-dates">
                                        <span><i class="far fa-calendar-alt invest-meta-date-icon" aria-hidden="true"></i>${formatDate(tx.date)}</span>
                                    </span>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            `;
        }).join('');

        return `
            <section class="invest-day-group" aria-label="${dateLabel}">
                <div class="ios-section-header">
                    <span class="invest-date-group-title">
                        <i class="far fa-calendar-alt" aria-hidden="true"></i>
                        <span>${dateLabel}</span>
                        <span class="invest-date-count-badge">${countLabel}</span>
                    </span>
                    <span class="subtotal-pill ${isPositiveDay ? 'positive' : 'negative'}">${subtotalText}</span>
                </div>
                <div class="invest-day-items">
                    ${cardsHtml}
                </div>
            </section>
        `;
    }).join('');

    body.innerHTML = `<div class="invest-statement-groups">${groupsHtml}</div>`;
    if (typeof window.TonuSetupSwipe === 'function') {
        window.TonuSetupSwipe();
    }
}

// ============================================
// AUXILIAR PARA ATUALIZAR POSIÇÕES SIMULADAS
// ============================================
function applyTxToSimulatedPortfolio(simulatedPortfolio, item) {
    if (!item || !item.ticker) return;
    const ticker = canonicalizePortfolioTicker(item.ticker);
    if (!ticker) return;

    if (!simulatedPortfolio.has(ticker)) {
        simulatedPortfolio.set(ticker, { quantity: 0, costBasis: 0, averageCost: 0 });
    }
    const pos = simulatedPortfolio.get(ticker);

    // SE FOR EVENTO CORPORATIVO (Split, Inplit, Bonificação, Subscrição, Amortização)
    if (item.isCorporateEvent) {
        const evType = (item.event_type || item.type || '').trim();
        if (evType === 'Desdobramento' || evType === 'Agrupamento' || evType === 'Split' || evType === 'Inplit') {
            const ratioFrom = parseBrazilianNumber(item.ratio_from) || 1;
            const ratioTo = parseBrazilianNumber(item.ratio_to) || 1;
            if (ratioFrom > 0 && ratioTo > 0 && pos.quantity > 0) {
                pos.quantity = pos.quantity * (ratioTo / ratioFrom);
            }
        } else if (evType === 'Bonificação' || evType === 'Subscrição') {
            const sharesReceived = parseBrazilianNumber(item.bonus_shares !== undefined && item.bonus_shares !== null && item.bonus_shares !== '' ? item.bonus_shares : item.shares_received);
            const unitCost = parseBrazilianNumber(item.bonus_unit_cost !== undefined && item.bonus_unit_cost !== null && item.bonus_unit_cost !== '' ? item.bonus_unit_cost : item.unit_value);
            if (sharesReceived > 0) {
                pos.quantity += sharesReceived;
                pos.costBasis += (sharesReceived * unitCost);
            }
        } else if (evType === 'Amortização') {
            const amortPerShare = parseBrazilianNumber(item.amortization_per_share !== undefined && item.amortization_per_share !== null && item.amortization_per_share !== '' ? item.amortization_per_share : item.unit_value);
            if (amortPerShare > 0 && pos.quantity > 0) {
                const totalAmort = amortPerShare * pos.quantity;
                pos.costBasis = Math.max(0, pos.costBasis - totalAmort);
            }
        }
        pos.averageCost = pos.quantity > 0 ? pos.costBasis / pos.quantity : 0;
        return;
    }

    // TRANSAÇÃO DE COMPRA / VENDA NORMAL
    const qty = parseBrazilianNumber(item.quantity);
    let price = parseBrazilianNumber(item.unit_price !== undefined ? item.unit_price : item.price);
    let totalVal = parseBrazilianNumber(item.total_value !== undefined && item.total_value !== null && item.total_value !== '' ? item.total_value : item.amount);
    if (totalVal <= 0 && qty > 0 && price > 0) totalVal = qty * price;
    if (price <= 0 && qty > 0 && totalVal > 0) price = totalVal / qty;

    const typeLower = (item.type || '').toLowerCase();
    const isBuy = typeLower.includes('compra') || typeLower.includes('buy');

    if (isBuy) {
        pos.quantity += qty;
        pos.costBasis += totalVal;
    } else {
        const avgCost = pos.quantity > 0 ? pos.costBasis / pos.quantity : 0;
        const sellQty = Math.min(qty, pos.quantity);
        pos.quantity -= sellQty;
        pos.costBasis = Math.max(0, pos.costBasis - (avgCost * sellQty));
        if (pos.quantity <= 0.0000001) {
            simulatedPortfolio.delete(ticker);
            return;
        }
    }
    pos.averageCost = pos.quantity > 0 ? pos.costBasis / pos.quantity : 0;
}

// ============================================
// AUXILIAR PARA DATA SEGURA DE TRANSAÇÃO
// ============================================
function parseTxDate(rawDate) {
    if (!rawDate) return null;
    if (rawDate instanceof Date) return isNaN(rawDate.getTime()) ? null : rawDate;
    const str = String(rawDate).trim();
    if (!str) return null;

    const isoMatch = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/);
    if (isoMatch) {
        const year = parseInt(isoMatch[1], 10);
        const month = parseInt(isoMatch[2], 10) - 1;
        const day = parseInt(isoMatch[3], 10);
        const d = new Date(year, month, day, 12, 0, 0);
        if (d.getFullYear() !== year || d.getMonth() !== month || d.getDate() !== day) {
            return null;
        }
        return d;
    }

    const brMatch = str.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (brMatch) {
        const day = parseInt(brMatch[1], 10);
        const month = parseInt(brMatch[2], 10) - 1;
        const year = parseInt(brMatch[3], 10);
        const d = new Date(year, month, day, 12, 0, 0);
        if (d.getFullYear() !== year || d.getMonth() !== month || d.getDate() !== day) {
            return null;
        }
        return d;
    }

    // Rejeita formatos ambíguos sem estrutura de data completa
    if (!/^\d{4}-\d{2}-\d{2}/.test(str)) return null;
    const d = new Date(str);
    return isNaN(d.getTime()) ? null : d;
}

// ============================================
// BUILD CHART DATA - INTELIGENTE E PRECISO
// ============================================
function buildChartData() {
    if (!allTransactions || allTransactions.length === 0) {
        return { labels: ['Agora'], invested: [0], gain: [0], total: [0], monthMeta: [], hasMissingHistoricalQuotes: false };
    }

    // 1. Normaliza e filtra transações com data válida
    const normalizedTx = (allTransactions || [])
        .filter(tx => tx && tx.ticker && parseTxDate(tx.date))
        .map(tx => ({
            ...tx,
            isCorporateEvent: false,
            parsedDate: parseTxDate(tx.date),
            sortPriority: (tx.type || '').toLowerCase().includes('compra') || (tx.type || '').toLowerCase().includes('buy') ? 1 : 2
        }));

    // 2. Normaliza e filtra eventos corporativos com data válida
    const normalizedEvents = (allCorporateEvents || [])
        .filter(ev => ev && ev.ticker && parseTxDate(ev.event_date || ev.date))
        .map(ev => ({
            ...ev,
            isCorporateEvent: true,
            parsedDate: parseTxDate(ev.event_date || ev.date),
            sortPriority: 0 // Prioridade no início do pregão na Data Ex
        }));

    // 3. Mescla e ordena rigorosamente por cronologia
    const validTimeline = [...normalizedTx, ...normalizedEvents].sort((a, b) => {
        const da = a.parsedDate.getTime();
        const db = b.parsedDate.getTime();
        if (da !== db) return da - db;
        if (a.sortPriority !== b.sortPriority) return a.sortPriority - b.sortPriority;
        return (a.created_at || '').localeCompare(b.created_at || '');
    });

    if (validTimeline.length === 0) {
        return { labels: ['Agora'], invested: [0], gain: [0], total: [0], monthMeta: [], hasMissingHistoricalQuotes: false };
    }

    // Filtra itens e posições pela classe selecionada no topo do gráfico, se aplicável
    let activeTimeline = validTimeline;
    let activePositions = positions;
    if (selectedEvolutionClass && selectedEvolutionClass !== 'all') {
        activeTimeline = validTimeline.filter(item => {
            const cleanTicker = canonicalizePortfolioTicker(item.ticker || '');
            let rawCls = item.asset_class;
            if (cleanTicker.startsWith('TAEE') || KNOWN_STOCK_UNITS.has(cleanTicker)) {
                rawCls = 'Ações';
            } else if (KNOWN_ETFS.has(cleanTicker)) {
                rawCls = 'ETFs';
            }
            const cls = rawCls ? normalizeClass(rawCls) : inferClass(cleanTicker);
            return cls === selectedEvolutionClass;
        });
        activePositions = positions.filter(p => p.assetClass === selectedEvolutionClass);
    }

    if (activeTimeline.length === 0) {
        return { labels: ['Sem dados'], invested: [0], gain: [0], total: [0], monthMeta: [], hasMissingHistoricalQuotes: false };
    }

    const end = new Date();
    let start;

    if (selectedPeriod === 'all') {
        const firstDate = activeTimeline[0].parsedDate || new Date(end.getFullYear(), end.getMonth() - 11, 1);
        start = new Date(firstDate.getFullYear(), firstDate.getMonth(), 1);

        const diffMonths = (end.getFullYear() - start.getFullYear()) * 12 + (end.getMonth() - start.getMonth()) + 1;
        if (diffMonths < 3) {
            start = new Date(end.getFullYear(), end.getMonth() - 2, 1);
        }
    } else {
        const monthsCount = selectedPeriod === '3m' ? 3 : (selectedPeriod === '6m' ? 6 : 12);
        start = new Date(end.getFullYear(), end.getMonth() - monthsCount + 1, 1);
    }

    // Gera os meses contínuos do período
    const allMonths = [];
    const currentDate = new Date(start);

    while (currentDate <= end || (currentDate.getFullYear() === end.getFullYear() && currentDate.getMonth() === end.getMonth())) {
        const year = currentDate.getFullYear();
        const monthNum = currentDate.getMonth() + 1;
        const key = `${year}-${String(monthNum).padStart(2, '0')}`;
        allMonths.push({
            key: key,
            date: new Date(currentDate),
            transactions: []
        });
        currentDate.setMonth(currentDate.getMonth() + 1);
    }

    // Agrupa itens nos meses correspondentes O(n) e pré-acumula os anteriores
    const simulatedPortfolio = new Map();
    const txsByMonth = new Map();

    for (const item of activeTimeline) {
        const d = item.parsedDate;
        if (!d) continue;

        if (d < start) {
            applyTxToSimulatedPortfolio(simulatedPortfolio, item);
        } else {
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            if (!txsByMonth.has(key)) {
                txsByMonth.set(key, []);
            }
            txsByMonth.get(key).push(item);
        }
    }

    allMonths.forEach(m => {
        m.transactions = txsByMonth.get(m.key) || [];
    });

    const labels = [];
    const invested = [];
    const gain = [];
    const total = [];
    const monthMeta = [];
    let hasMissingHistoricalQuotes = false;

    for (let i = 0; i < allMonths.length; i++) {
        const month = allMonths[i];
        const isCurrentMonth = (i === allMonths.length - 1);

        // Aplica todas as transações realizadas neste mês (incluindo ativos que depois serão vendidos)
        for (const tx of month.transactions) {
            applyTxToSimulatedPortfolio(simulatedPortfolio, tx);
        }

        let runningInvested = 0;
        let totalSimulatedValue = 0;
        const missingQuoteTickers = [];
        let quotedAssetCount = 0;

        for (const [ticker, pos] of simulatedPortfolio) {
            if (pos.quantity > 0.0000001) {
                const investedInAsset = Math.max(0, pos.costBasis || 0);
                runningInvested += investedInAsset;

                let assetPrice = 0;

                if (isCurrentMonth) {
                    const quote = getQuoteForTicker(ticker);
                    if (quote && Number.isFinite(Number(quote.price)) && Number(quote.price) > 0) {
                        assetPrice = Number(quote.price);
                        quotedAssetCount++;
                    } else if (isTesouroTicker(ticker)) {
                        assetPrice = (pos.quantity > 0) ? (investedInAsset / pos.quantity) : 0;
                        quotedAssetCount++;
                    } else {
                        missingQuoteTickers.push(ticker);
                        assetPrice = (pos.quantity > 0) ? (investedInAsset / pos.quantity) : 0;
                    }
                } else {
                    // Nos meses anteriores: busca fechamento histórico até o mês alvo (NUNCA cotação futura ou preço atual)
                    const histMap = getHistoricalMapForTicker(ticker);
                    const monthPrice = histMap ? Number(histMap[month.key]) : null;

                    if (monthPrice && Number.isFinite(monthPrice) && monthPrice > 0) {
                        assetPrice = monthPrice;
                        quotedAssetCount++;
                    } else if (isTesouroTicker(ticker)) {
                        assetPrice = (pos.quantity > 0) ? (investedInAsset / pos.quantity) : 0;
                        quotedAssetCount++;
                    } else {
                        const closestPrice = findClosestHistoricalPrice(histMap, month.key);
                        if (closestPrice && Number.isFinite(closestPrice) && closestPrice > 0) {
                            assetPrice = closestPrice;
                            quotedAssetCount++;
                        } else {
                            // Ausência de cotação histórica identificada: preserva base aplicada sem fabricar ganho de capital
                            missingQuoteTickers.push(ticker);
                            hasMissingHistoricalQuotes = true;
                            assetPrice = (pos.quantity > 0) ? (investedInAsset / pos.quantity) : 0;
                        }
                    }
                }

                totalSimulatedValue += pos.quantity * assetPrice;
            }
        }

        // No mês atual, assegura consistência absoluta com a custódia ativa e os cards do topo (idêntico ao mobile)
        if (isCurrentMonth && activePositions && activePositions.length > 0) {
            let cardTotalInvestido = 0;
            let cardTotalPatrimonio = 0;
            const currentMissing = [];
            let currentQuoted = 0;

            activePositions.forEach(p => {
                const cost = Number(p.costBasis) || 0;
                cardTotalInvestido += cost;
                const quote = getQuoteForTicker(p.ticker);
                const hasLiveQuote = quote && Number.isFinite(Number(quote.price)) && Number(quote.price) > 0;
                if (hasLiveQuote || isTesouroTicker(p.ticker)) {
                    currentQuoted++;
                } else {
                    currentMissing.push(canonicalizePortfolioTicker(p.ticker) || p.ticker);
                }
                const livePrice = hasLiveQuote
                    ? Number(quote.price)
                    : (Number(p.currentPrice) || Number(p.averageCost) || 0);
                const val = (p.currentValue !== undefined && Number.isFinite(p.currentValue) && p.currentValue > 0)
                    ? p.currentValue
                    : ((Number(p.quantity) || 0) * livePrice);
                cardTotalPatrimonio += (val > 0 ? val : cost);
            });

            if (cardTotalInvestido > 0) {
                runningInvested = cardTotalInvestido;
                totalSimulatedValue = cardTotalPatrimonio > 0 ? cardTotalPatrimonio : cardTotalInvestido;
                missingQuoteTickers.length = 0;
                currentMissing.forEach(t => missingQuoteTickers.push(t));
                quotedAssetCount = currentQuoted;
            }
        }

        const invVal = runningInvested > 0 ? Math.round(runningInvested * 100) / 100 : 0;
        const totVal = runningInvested > 0 ? Math.round(totalSimulatedValue * 100) / 100 : 0;
        const gainVal = runningInvested > 0 ? Math.round((totVal - invVal) * 100) / 100 : 0;

        const monthLabel = `${String(month.date.getMonth() + 1).padStart(2, '0')}/${String(month.date.getFullYear()).slice(2)}`;
        labels.push(monthLabel);
        invested.push(invVal);
        gain.push(gainVal);
        total.push(totVal);
        monthMeta.push({
            monthKey: month.key,
            hasCompleteQuotes: missingQuoteTickers.length === 0,
            missingQuoteTickers: [...new Set(missingQuoteTickers)],
            valuationStatus: missingQuoteTickers.length === 0
                ? 'complete'
                : (quotedAssetCount > 0 ? 'partial_quote' : 'missing_quote')
        });
    }

    if (labels.length === 0) {
        labels.push('Agora');
        const totalCostBasis = activePositions.reduce((s, p) => s + p.costBasis, 0);
        const totalCurrentValue = activePositions.reduce((s, p) => s + p.currentValue, 0);
        const invVal = Math.round(totalCostBasis * 100) / 100;
        const totVal = Math.round(totalCurrentValue * 100) / 100;
        const gainVal = Math.round((totVal - invVal) * 100) / 100;
        invested.push(invVal);
        gain.push(gainVal);
        total.push(totVal);
    }

    return { labels, invested, gain, total, monthMeta, hasMissingHistoricalQuotes };
}

// ============================================
// GRÁFICO DE EVOLUÇÃO - BARRAS EMPILHADAS (ESTILO INVESTIDOR 10)
// ============================================
function renderChart() {
    const canvas = document.getElementById('patrimonyChart');
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    const data = buildChartData();

    if (patrimonyChart) {
        patrimonyChart.destroy();
        patrimonyChart = null;
    }
    selectedPatrimonyBarIndex = null;
    hoveredPatrimonyBarIndex = null;
    canvas.onmousemove = null;
    canvas.onmouseleave = null;
    canvas.onclick = null;
    const oldTooltip = canvas.parentNode?.querySelector('.custom-chart-tooltip');
    if (oldTooltip) {
        oldTooltip.style.opacity = '0';
        oldTooltip.classList.remove('pinned');
    }

    const isDark = document.body.classList.contains('dark-theme');
    const textColor = isDark ? '#E2E8F0' : '#2D3436';
    const gridColor = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)';

    const hasData = data && data.labels && data.labels.length > 0 &&
        (data.invested.some(v => v !== 0) || data.gain.some(v => v !== 0));

    // --- CASO SEM DADOS ---
    if (!hasData) {
        patrimonyChart = new Chart(ctx, {
            type: 'bar',
            data: {
                labels: ['Sem dados'],
                datasets: [{
                    label: 'Patrimônio',
                    data: [0],
                    backgroundColor: '#96e9c1',
                    borderRadius: 6,
                    borderSkipped: false
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                resizeDelay: 50,
                plugins: { legend: { display: false } },
                scales: {
                    y: {
                        beginAtZero: true,
                        grid: { color: gridColor },
                        ticks: {
                            color: textColor,
                            font: { size: 10 },
                            callback: function (value) {
                                const fmt = formatCurrency(value);
                                return typeof window.maskSensitiveChartValue === 'function' ? window.maskSensitiveChartValue(fmt) : fmt;
                            }
                        }
                    },
                    x: {
                        grid: { display: false },
                        ticks: { color: textColor, font: { size: 10 } }
                    }
                }
            }
        });
        return;
    }

    // --- CÁLCULO DO GANHO DE CAPITAL (Patrimônio - Valor Aplicado) ---
    const gainCapital = data.total.map((total, i) => {
        const inv = data.invested[i] || 0;
        return Math.round((total - inv) * 100) / 100;
    });

    // --- CÁLCULO DO MIN/MAX DO EIXO Y PARA UMA PROPORÇÃO MELHOR ---
    // Junta todos os valores (investido e ganho) para calcular os limites
    const allValues = [...data.invested, ...gainCapital, ...data.total];
    const maxPositive = Math.max(...allValues.filter(v => v > 0), 0);
    const minNegative = Math.min(...allValues.filter(v => v < 0), 0);

    // Calcula uma folga de 10% em cada lado para o gráfico respirar
    const range = Math.max(maxPositive - minNegative, 100);
    const padding = range * 0.1;

    const suggestedMax = Math.ceil((maxPositive + padding) / 50) * 50;
    const suggestedMin = minNegative < 0 ? Math.floor((minNegative - padding) / 50) * 50 : 0;

    // Verde mais claro consistente para Ganho de Capital (sem vermelho, mesmo se negativo)
    const gainBgColors = '#96e9c1';
    const gainHoverColors = '#7ddfb3';

    // Plugin para barra fixa no eixo zero (Traço contínuo de fora a fora demarcando o zero total - Estilo Investidor 10)
    const zeroLinePlugin = {
        id: 'patrimonyZeroLinePlugin',
        afterDatasetsDraw: (chart) => {
            const yScale = chart.scales.y;
            if (!yScale) return;
            const rawY = yScale.getPixelForValue(0);
            if (rawY === undefined || isNaN(rawY)) return;
            const zeroY = Math.round(rawY);
            if (zeroY >= chart.chartArea.top - 2 && zeroY <= chart.chartArea.bottom + 2) {
                const c = chart.ctx;
                c.save();
                c.beginPath();
                c.strokeStyle = isDark ? '#94A3B8' : '#475569';
                c.lineWidth = 2.5; // Risco de fora a fora demarcando o zero total
                // Atravessa de fora a fora o gráfico (da borda esquerda x = 0 à borda direita do gráfico)
                c.moveTo(0, zeroY);
                c.lineTo(chart.width, zeroY);
                c.stroke();
                c.restore();
            }
        }
    };

    // Função utilitária para mapear com precisão cirúrgica a coluna inteira do mês sob o cursor
    function getBarIndexFromEvent(chart, event) {
        if (!chart || !chart.canvas) return null;

        const canvas = chart.canvas;
        const rect = canvas.getBoundingClientRect();
        if (!rect || rect.width <= 0 || rect.height <= 0) return null;

        // Coordenadas CSS precisas relativas ao canvas (sem distorções de DPI acumuladas)
        let mouseX, mouseY;
        if (event.offsetX !== undefined && event.offsetY !== undefined) {
            mouseX = event.offsetX;
            mouseY = event.offsetY;
        } else {
            const clientX = (event.clientX !== undefined)
                ? event.clientX
                : (event.touches && event.touches[0] ? event.touches[0].clientX : (event.native?.clientX ?? null));
            const clientY = (event.clientY !== undefined)
                ? event.clientY
                : (event.touches && event.touches[0] ? event.touches[0].clientY : (event.native?.clientY ?? null));
            if (clientX === null || clientY === null) return null;
            mouseX = clientX - rect.left;
            mouseY = clientY - rect.top;
        }

        // Limites físicos do elemento canvas
        if (mouseX < 0 || mouseX > rect.width || mouseY < 0 || mouseY > rect.height) {
            return null;
        }

        const chartArea = chart.chartArea;
        if (!chartArea) return null;

        // Guarda vertical: ignora apenas se estiver sobre a legenda superior
        if (mouseY < chartArea.top - 8) {
            return null;
        }

        const labels = chart.data?.labels || [];
        const totalBars = labels.length;
        if (totalBars === 0) return null;
        if (totalBars === 1) return 0;

        // 1. Tenta a API nativa do Chart.js com coordenadas clampadas à área de plotagem
        try {
            const clampedX = Math.max(chartArea.left, Math.min(chartArea.right - 1, mouseX));
            const clampedY = Math.max(chartArea.top, Math.min(chartArea.bottom - 1, mouseY));
            const elements = chart.getElementsAtEventForMode(
                { x: clampedX, y: clampedY },
                'index',
                { intersect: false, axis: 'x' },
                false
            );
            if (elements && elements.length > 0 && elements[0].index !== undefined && elements[0].index < totalBars) {
                return elements[0].index;
            }
        } catch (e) {
            // Segue para fallback geométrico
        }

        // 2. Mapeamento geométrico pelos centros reais das colunas
        const meta0 = chart.getDatasetMeta(0);
        const meta1 = chart.getDatasetMeta(1);
        const xScale = chart.scales?.x;

        const centers = [];
        for (let i = 0; i < totalBars; i++) {
            let cx = null;
            if (meta0?.data?.[i]?.x !== undefined && Number.isFinite(meta0.data[i].x)) {
                cx = meta0.data[i].x;
            } else if (meta1?.data?.[i]?.x !== undefined && Number.isFinite(meta1.data[i].x)) {
                cx = meta1.data[i].x;
            } else if (xScale && typeof xScale.getPixelForValue === 'function') {
                cx = xScale.getPixelForValue(i);
            }
            centers.push(cx);
        }

        // Se temos os centros das extremidades, particiona por ponto médio
        if (centers[0] !== null && centers[totalBars - 1] !== null) {
            const c0 = centers[0];
            const c1 = centers[1] ?? (c0 + 40);
            const midFirst = (c0 + c1) / 2;
            if (mouseX <= midFirst) return 0;

            const cLast = centers[totalBars - 1];
            const cPenult = centers[totalBars - 2] ?? (cLast - 40);
            const midLast = (cPenult + cLast) / 2;
            if (mouseX >= midLast) return totalBars - 1;

            for (let i = 0; i < totalBars - 1; i++) {
                const cur = centers[i];
                const nxt = centers[i + 1];
                if (cur !== null && nxt !== null) {
                    const mid = (cur + nxt) / 2;
                    if (mouseX < mid) {
                        return i;
                    }
                }
            }
        }

        // Vizinho mais próximo absoluto
        let closestIdx = 0;
        let minDistance = Infinity;
        for (let i = 0; i < totalBars; i++) {
            const cx = centers[i] ?? xScale?.getPixelForValue(i);
            if (cx === null || cx === undefined) continue;
            const dist = Math.abs(mouseX - cx);
            if (dist < minDistance) {
                minDistance = dist;
                closestIdx = i;
            }
        }
        return closestIdx;
    }

    // Plugin para realce visual da coluna/mês sob o mouse ou fixada por clique
    const patrimonyColumnHoverPlugin = {
        id: 'patrimonyColumnHoverPlugin',
        beforeDatasetsDraw: (chart) => {
            let activeIdx = -1;
            if (hoveredPatrimonyBarIndex !== null && hoveredPatrimonyBarIndex >= 0) {
                activeIdx = hoveredPatrimonyBarIndex;
            } else if (selectedPatrimonyBarIndex !== null && selectedPatrimonyBarIndex >= 0) {
                activeIdx = selectedPatrimonyBarIndex;
            }
            if (activeIdx < 0) return;

            const totalBars = chart.data?.labels?.length || 0;
            if (totalBars === 0 || activeIdx >= totalBars) return;

            const { ctx, chartArea } = chart;
            if (!chartArea) return;

            const meta0 = chart.getDatasetMeta(0);
            const meta1 = chart.getDatasetMeta(1);
            const barElem = (meta0 && meta0.data && meta0.data[activeIdx]) || (meta1 && meta1.data && meta1.data[activeIdx]);
            
            let barLeft, barWidth;
            if (barElem && Number.isFinite(barElem.x) && Number.isFinite(barElem.width) && barElem.width > 0) {
                barWidth = barElem.width;
                barLeft = barElem.x - (barWidth / 2);
            } else {
                const xScale = chart.scales?.x;
                const cx = (xScale && typeof xScale.getPixelForValue === 'function')
                    ? xScale.getPixelForValue(activeIdx)
                    : (chartArea.left + (chartArea.width / totalBars) * (activeIdx + 0.5));
                barWidth = Math.max(16, (chartArea.width / totalBars) * 0.7);
                barLeft = cx - (barWidth / 2);
            }
            const padX = 2;

            ctx.save();
            ctx.fillStyle = isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(0, 0, 0, 0.04)';
            if (typeof ctx.roundRect === 'function') {
                ctx.beginPath();
                ctx.roundRect(barLeft + padX, chartArea.top, barWidth - (padX * 2), chartArea.bottom - chartArea.top, [6, 6, 0, 0]);
                ctx.fill();
            } else {
                ctx.fillRect(barLeft + padX, chartArea.top, barWidth - (padX * 2), chartArea.bottom - chartArea.top);
            }

            if (selectedPatrimonyBarIndex === activeIdx) {
                ctx.strokeStyle = isDark ? '#60A5FA' : '#2563EB';
                ctx.lineWidth = 2;
                if (typeof ctx.roundRect === 'function') {
                    ctx.beginPath();
                    ctx.roundRect(barLeft + padX, chartArea.top, barWidth - (padX * 2), chartArea.bottom - chartArea.top, [6, 6, 0, 0]);
                    ctx.stroke();
                } else {
                    ctx.strokeRect(barLeft + padX, chartArea.top, barWidth - (padX * 2), chartArea.bottom - chartArea.top);
                }
            }
            ctx.restore();
        }
    };

    // Função para posicionar o tooltip exatamente centralizado sobre a barra ativa
    function renderCustomPatrimonyTooltip(chart, targetIndex) {
        if (!chart || !chart.canvas) return;
        const chartCanvas = chart.canvas;
        const container = chartCanvas.parentNode;
        if (!container) return;

        let tooltipEl = container.querySelector('.custom-chart-tooltip');
        if (!tooltipEl) {
            tooltipEl = document.createElement('div');
            tooltipEl.className = 'custom-chart-tooltip';
            container.appendChild(tooltipEl);
        }

        if (targetIndex === null || targetIndex === undefined || targetIndex < 0 || targetIndex >= data.labels.length) {
            tooltipEl.style.opacity = '0';
            tooltipEl.classList.remove('pinned');
            return;
        }

        const idx = targetIndex;
        const isPinned = (selectedPatrimonyBarIndex === idx);
        const label = data.labels[idx] || '';
        const inv = data.invested[idx] || 0;
        const tot = data.total[idx] || 0;
        const gn = gainCapital[idx] || 0;
        const gnPct = inv > 0 ? (Math.abs(gn / inv) * 100).toFixed(2).replace('.', ',') : '0,00';
        const gnSign = gn < -0.001 ? '-' : (gn > 0.001 ? '+' : '');
        
        let gnToneClass = 'is-neutral';
        if (gn < -0.001) {
            gnToneClass = 'is-neg';
        } else if (gn > 0.001) {
            gnToneClass = 'is-pos';
        }

        const gnIndicatorClass = gn < -0.001
            ? 'tooltip-indicator-gain-neg'
            : (gn > 0.001 ? 'tooltip-indicator-gain-pos' : 'tooltip-indicator-gain-neutral');

        tooltipEl.innerHTML = `
            <div class="tooltip-header">
                <span>${label}</span>
                ${isPinned ? '<span class="pinned-badge"><i class="fas fa-thumbtack"></i> Fixado</span>' : ''}
            </div>
            <div class="tooltip-row">
                <div class="tooltip-label">
                    <span class="tooltip-indicator tooltip-indicator-applied"></span>
                    <span>Valor aplicado</span>
                </div>
                <div class="tooltip-value" data-sensitive>${typeof window.maskSensitiveChartValue === 'function' ? window.maskSensitiveChartValue(formatCurrency(inv)) : formatCurrency(inv)}</div>
            </div>
            <div class="tooltip-row">
                <div class="tooltip-label">
                    <span class="tooltip-indicator ${gnIndicatorClass}"></span>
                    <span>Ganho de Capital</span>
                </div>
                <div class="tooltip-value tooltip-value-gain ${gnToneClass}" data-sensitive>
                    ${typeof window.maskSensitiveChartValue === 'function' && window.isPrivacyHidden?.() ? '••••••' : `${gnSign}${formatCurrency(Math.abs(gn))}`} (${gnSign}${gnPct}%)
                </div>
            </div>
            <div class="tooltip-row tooltip-row-total">
                <div class="tooltip-label">
                    <span class="tooltip-total-label">Patrimônio Total</span>
                </div>
                <div class="tooltip-value tooltip-total-value" data-sensitive>${typeof window.maskSensitiveChartValue === 'function' ? window.maskSensitiveChartValue(formatCurrency(tot)) : formatCurrency(tot)}</div>
            </div>
            <div class="tooltip-arrow"></div>
        `;

        if (isPinned) {
            tooltipEl.classList.add('pinned');
        } else {
            tooltipEl.classList.remove('pinned');
        }

        // Pega as coordenadas exatas da barra (considerando o topo da pilha empilhada)
        const meta0 = chart.getDatasetMeta(0);
        const meta1 = chart.getDatasetMeta(1);
        const bar0 = meta0?.data?.[idx];
        const bar1 = meta1?.data?.[idx];
        let barX;
        if (bar0 && Number.isFinite(bar0.x)) {
            barX = bar0.x;
        } else if (bar1 && Number.isFinite(bar1.x)) {
            barX = bar1.x;
        } else {
            barX = chart.scales?.x?.getPixelForValue(idx) ?? (chartCanvas.width / 2);
        }

        // O topo real da coluna é o ponto mais alto (menor coordenada Y)
        const y0 = (bar0 && Number.isFinite(bar0.y)) ? bar0.y : Infinity;
        const y1 = (bar1 && Number.isFinite(bar1.y)) ? bar1.y : Infinity;
        const rawBarTop = Math.min(y0, y1);
        const barTop = (Number.isFinite(rawBarTop) && rawBarTop < Infinity) ? rawBarTop : (chart.chartArea?.top ?? (chartCanvas.height / 2));

        // A base da barra
        const b0 = bar0 ? bar0.base : chartCanvas.height;
        const b1 = bar1 ? bar1.base : chartCanvas.height;
        const barBottom = Math.max(b0, b1);

        const canvasOffsetLeft = chartCanvas.offsetLeft || 0;
        const canvasOffsetTop = chartCanvas.offsetTop || 0;
        const barCenterX = Math.round(barX + canvasOffsetLeft);
        const actualBarTop = Math.round(barTop + canvasOffsetTop);
        const actualBarBottom = Math.round(barBottom + canvasOffsetTop);

        const tooltipWidth = 195;
        const tooltipHeight = tooltipEl.offsetHeight || 135;
        const containerWidth = container.clientWidth;
        const containerHeight = container.clientHeight || 370;

        // Centraliza horizontalmente acima da barra (sem vazar das bordas)
        let left = Math.round(barCenterX - (tooltipWidth / 2));
        if (left < 8) {
            left = 8;
        } else if (left + tooltipWidth > containerWidth - 8) {
            left = Math.max(8, containerWidth - tooltipWidth - 8);
        }

        // Posição vertical: posiciona acima do topo da barra (nunca sobreposta à área ativa)
        let top = Math.round(actualBarTop - tooltipHeight - 12);
        let showArrow = true;
        let arrowBelow = true;

        // Se não houver espaço acima (top < 8), posiciona abaixo da base da barra
        if (top < 8) {
            top = Math.round(actualBarBottom + 12);
            arrowBelow = false;
            if (top + tooltipHeight > containerHeight - 8) {
                top = 10;
                showArrow = false;
            }
        }

        // Posiciona a seta no centro horizontal exato da barra
        const arrowEl = tooltipEl.querySelector('.tooltip-arrow');
        if (arrowEl) {
            const arrowX = Math.round(barCenterX - left);
            const clampedArrowX = Math.max(16, Math.min(tooltipWidth - 16, arrowX));
            arrowEl.style.left = clampedArrowX + 'px';
            arrowEl.style.display = showArrow ? 'block' : 'none';
            if (arrowBelow) {
                arrowEl.style.bottom = '-6px';
                arrowEl.style.top = 'auto';
                arrowEl.style.borderTop = `6px solid ${isDark ? '#1E293B' : '#FFFFFF'}`;
                arrowEl.style.borderBottom = 'none';
            } else {
                arrowEl.style.top = '-6px';
                arrowEl.style.bottom = 'auto';
                arrowEl.style.borderBottom = `6px solid ${isDark ? '#1E293B' : '#FFFFFF'}`;
                arrowEl.style.borderTop = 'none';
            }
        }

        tooltipEl.style.pointerEvents = 'none';
        tooltipEl.style.left = left + 'px';
        tooltipEl.style.top = top + 'px';
        tooltipEl.style.opacity = '1';
    }

    // --- GRÁFICO PRINCIPAL (BARRAS EMPILHADAS) ---
    patrimonyChart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: data.labels,
            datasets: [
                {
                    label: 'Valor aplicado',
                    data: data.invested,
                    backgroundColor: '#2cb875',
                    hoverBackgroundColor: '#24a565',
                    hoverBorderColor: isDark ? '#FFFFFF' : '#0F172A',
                    hoverBorderWidth: 1.5,
                    borderRadius: 0,
                    borderSkipped: false,
                    stack: 'patrimonio',
                    barPercentage: 0.8,
                    categoryPercentage: 0.85,
                    maxBarThickness: 38
                },
                {
                    label: 'Ganho de Capital',
                    data: gainCapital,
                    backgroundColor: gainBgColors,
                    hoverBackgroundColor: gainHoverColors,
                    hoverBorderColor: isDark ? '#FFFFFF' : '#0F172A',
                    hoverBorderWidth: 1.5,
                    borderRadius: 4,
                    borderSkipped: false,
                    stack: 'patrimonio',
                    barPercentage: 0.8,
                    categoryPercentage: 0.85,
                    maxBarThickness: 38
                }
            ]
        },
        plugins: [zeroLinePlugin, patrimonyColumnHoverPlugin],
        options: {
            responsive: true,
            maintainAspectRatio: false,
            resizeDelay: 50,
            interaction: {
                mode: 'index',
                intersect: false,
                axis: 'x'
            },
            layout: {
                padding: {
                    left: 10,
                    right: 15,
                    top: 10,
                    bottom: 5
                }
            },
            plugins: {
                legend: {
                    display: true,
                    position: 'top',
                    labels: {
                        color: textColor,
                        font: { size: 11, weight: '500' },
                        usePointStyle: true,
                        pointStyle: 'rectRounded',
                        boxWidth: 10,
                        boxHeight: 10,
                        padding: 15
                    }
                },
                tooltip: {
                    enabled: false
                }
            },
            scales: {
                x: {
                    stacked: true,
                    grid: { display: false },
                    ticks: {
                        color: textColor,
                        font: { size: 10 },
                        maxRotation: 45,
                        minRotation: 45
                    }
                },
                y: {
                    stacked: true,
                    beginAtZero: false,
                    suggestedMin: suggestedMin,
                    suggestedMax: suggestedMax,
                    grid: {
                        color: function(context) {
                            if (context.tick.value === 0) {
                                return isDark ? 'rgba(255,255,255,0.6)' : 'rgba(0,0,0,0.6)';
                            }
                            return gridColor;
                        },
                        lineWidth: function(context) {
                            return context.tick.value === 0 ? 2 : 1;
                        }
                    },
                    ticks: {
                        color: textColor,
                        font: { size: 10 },
                        callback: function (value) {
                            const fmt = formatCurrency(value);
                            return typeof window.maskSensitiveChartValue === 'function' ? window.maskSensitiveChartValue(fmt) : fmt;
                        }
                    }
                }
            },
            animation: { duration: 600 }
        }
    });

    // Eventos diretos no Canvas: garantem que qualquer movimento ou clique na coluna da última barra seja detectado com exatidão
    canvas.onmousemove = (e) => {
        if (!patrimonyChart) return;
        const idx = getBarIndexFromEvent(patrimonyChart, e);
        if (idx !== null) {
            canvas.style.cursor = 'pointer';
            if (hoveredPatrimonyBarIndex !== idx) {
                hoveredPatrimonyBarIndex = idx;
                patrimonyChart.update('none');
                renderCustomPatrimonyTooltip(patrimonyChart, idx);
            }
        } else {
            canvas.style.cursor = 'default';
            if (hoveredPatrimonyBarIndex !== null) {
                hoveredPatrimonyBarIndex = null;
                patrimonyChart.update('none');
                renderCustomPatrimonyTooltip(patrimonyChart, selectedPatrimonyBarIndex);
            }
        }
    };

    canvas.onmouseleave = () => {
        canvas.style.cursor = 'default';
        if (hoveredPatrimonyBarIndex !== null) {
            hoveredPatrimonyBarIndex = null;
            if (patrimonyChart) patrimonyChart.update('none');
            renderCustomPatrimonyTooltip(patrimonyChart, selectedPatrimonyBarIndex);
        }
    };

    canvas.onclick = (e) => {
        if (!patrimonyChart) return;
        const idx = getBarIndexFromEvent(patrimonyChart, e);
        if (idx !== null) {
            if (selectedPatrimonyBarIndex === idx) {
                selectedPatrimonyBarIndex = null;
            } else {
                selectedPatrimonyBarIndex = idx;
            }
            patrimonyChart.update('none');
            renderCustomPatrimonyTooltip(patrimonyChart, selectedPatrimonyBarIndex);
        }
    };
}
// ============================================
// GRÁFICO DE PIZZA
// ============================================
function renderPieChart() {
    const canvas = document.getElementById('pieChart');
    if (!canvas || !canvas.isConnected) return;

    const ctx = canvas.getContext('2d');
    const isDark = document.body.classList.contains('dark-theme');
    const textColor = isDark ? '#E2E8F0' : '#2D3436';
    const borderColor = isDark ? '#1E293B' : '#FFFFFF';

    const classColors = {
        'FIIs': '#0984E3',
        'Ações': '#4338CA',
        'ETFs': '#10B981',
        'Tesouro': '#FDCB6E'
    };

    const palette = ['#0984E3', '#4338CA', '#10B981', '#FDCB6E', '#E17055', '#E84393', '#00CEC9', '#7C3AED'];

    const data = [];
    const labels = [];
    const backgroundColors = [];

    if (selectedPieClass && selectedPieClass !== 'all') {
        // Mostra distribuição individual dos ativos dentro da classe selecionada
        const filteredPositions = positions.filter(p => p.assetClass === selectedPieClass && p.currentValue > 0);
        filteredPositions.forEach((p, idx) => {
            data.push(p.currentValue);
            labels.push(p.ticker || 'Ativo');
            backgroundColors.push(palette[idx % palette.length]);
        });
    } else {
        // Mostra distribuição consolidada por classe (FIIs em azul, Ações em roxo, etc.)
        const classes = ['FIIs', 'Ações', 'ETFs', 'Tesouro'];
        classes.forEach(cls => {
            const total = positions
                .filter(p => p.assetClass === cls)
                .reduce((sum, p) => sum + p.currentValue, 0);
            if (total > 0) {
                data.push(total);
                labels.push(cls);
                backgroundColors.push(classColors[cls] || '#4338CA');
            }
        });
    }

    if (pieChart) {
        pieChart.destroy();
        pieChart = null;
    }

    const carteiraTab = document.getElementById('tab-carteira');
    if (carteiraTab && !carteiraTab.classList.contains('active')) {
        return;
    }

    if (data.length === 0) {
        pieChart = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: ['Sem dados'],
                datasets: [{
                    data: [1],
                    backgroundColor: [isDark ? '#334155' : '#E8ECF1'],
                    borderWidth: 0
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: { enabled: false }
                }
            }
        });
        return;
    }

    pieChart = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: labels,
            datasets: [{
                data: data,
                backgroundColor: backgroundColors,
                borderWidth: 2,
                borderColor: borderColor,
                hoverOffset: 6
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '64%',
            plugins: {
                legend: {
                    position: 'right',
                    align: 'center',
                    labels: {
                        color: textColor,
                        padding: 12,
                        usePointStyle: true,
                        pointStyle: 'rectRounded',
                        font: { size: 11, weight: '500' },
                        boxWidth: 10,
                        boxHeight: 10,
                        generateLabels: function (chart) {
                            const dataset = chart.data.datasets[0];
                            if (!dataset || !dataset.data || dataset.data.length === 0) return [];
                            const total = dataset.data.reduce((a, b) => a + b, 0);
                            return chart.data.labels.map((label, i) => {
                                const val = dataset.data[i] || 0;
                                const pct = total > 0 ? Math.round((val / total) * 100) : 0;
                                return {
                                    text: `${label}        ${pct}%`,
                                    fillStyle: dataset.backgroundColor[i],
                                    strokeStyle: dataset.backgroundColor[i],
                                    fontColor: textColor,
                                    lineWidth: 0,
                                    hidden: false,
                                    index: i
                                };
                            });
                        }
                    }
                },
                tooltip: {
                    backgroundColor: isDark ? '#1E293B' : '#FFFFFF',
                    titleColor: textColor,
                    bodyColor: textColor,
                    borderColor: isDark ? '#334155' : '#E8ECF1',
                    borderWidth: 1,
                    cornerRadius: 8,
                    padding: 10,
                    callbacks: {
                        label: function (context) {
                            const total = context.dataset.data.reduce((a, b) => a + b, 0);
                            const percentage = total > 0 ? ((context.parsed / total) * 100).toFixed(1) : 0;
                            const valTxt = typeof window.maskSensitiveChartValue === 'function' ? window.maskSensitiveChartValue(formatCurrency(context.parsed)) : formatCurrency(context.parsed);
                            return `${context.label}: ${valTxt} (${percentage}%)`;
                        }
                    }
                }
            },
            animation: {
                animateRotate: true,
                duration: 800
            }
        }
    });
}

// ============================================
// GRÁFICO DE PROVENTOS (MODELO INVESTIDOR 10)
// ============================================
function renderDividendsChart() {
    const canvas = document.getElementById('dividendsChart');
    if (!canvas || !canvas.isConnected) {
        return;
    }

    const ctx = canvas.getContext('2d');
    const isDark = document.body.classList.contains('dark-theme');
    const textColor = isDark ? '#E2E8F0' : '#2D3436';
    const gridColor = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)';
    const borderColor = isDark ? '#334155' : '#E8ECF1';
    const todayISO = new Date().toISOString().substring(0, 10);

    if (dividendsChart) {
        dividendsChart.destroy();
        dividendsChart = null;
    }

    const provTab = document.getElementById('tab-proventos');
    if (provTab && !provTab.classList.contains('active')) {
        return;
    }

    // Filter dividends based on selected class & ticker
    const filtered = allDividends.filter(d => {
        const ticker = (d.ticker || '').toUpperCase().trim();
        if (proventosChartTicker !== 'ALL' && ticker !== proventosChartTicker) return false;
        if (proventosChartClass !== 'ALL') {
            const cls = getAssetClassForTicker(ticker);
            if (cls !== proventosChartClass) return false;
        }
        return true;
    });

    let labels = [];
    let dataRecebidos = [];
    let dataAReceber = [];

    if (proventosPeriodicity === 'monthly') {
        const now = new Date();
        let monthKeys = [];

        if (proventosChartPeriod === 'CURRENT_YEAR') {
            const yr = now.getFullYear();
            for (let m = 1; m <= 12; m++) {
                monthKeys.push(`${yr}-${String(m).padStart(2, '0')}`);
            }
        } else if (proventosChartPeriod === 'ALL') {
            const setMonths = new Set(filtered.map(d => {
                const ym = getDividendYearMonth(d);
                return ym.yearMonth;
            }).filter(Boolean));
            if (setMonths.size === 0) {
                for (let i = 11; i >= 0; i--) {
                    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
                    monthKeys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
                }
            } else {
                monthKeys = Array.from(setMonths).sort();
            }
        } else {
            // Default: 12M (last 12 months)
            for (let i = 11; i >= 0; i--) {
                const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
                monthKeys.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
            }
        }

        labels = monthKeys.map(m => {
            const [year, month] = m.split('-');
            return `${String(month).padStart(2, '0')}/${String(year).slice(2)}`;
        });

        // Pré-indexa proventos por ano-mês em Map para evitar O(n²)
        const monthGroupMap = new Map();
        filtered.forEach(d => {
            const ym = getDividendYearMonth(d);
            if (ym && ym.yearMonth) {
                if (!monthGroupMap.has(ym.yearMonth)) {
                    monthGroupMap.set(ym.yearMonth, []);
                }
                monthGroupMap.get(ym.yearMonth).push(d);
            }
        });

        monthKeys.forEach(m => {
            let rec = 0;
            let aRec = 0;
            const items = monthGroupMap.get(m) || [];
            items.forEach(d => {
                const val = getDividendTotalValue(d);
                const iso = getDividendISODate(d);
                if (iso <= todayISO) {
                    rec += val;
                } else {
                    aRec += val;
                }
            });
            dataRecebidos.push(rec);
            dataAReceber.push(aRec);
        });

    } else {
        // Yearly periodicity
        const currentYear = new Date().getFullYear();
        const yearSet = new Set(filtered.map(d => {
            const ym = getDividendYearMonth(d);
            return ym.year;
        }).filter(Boolean));
        yearSet.add(currentYear);
        const sortedYears = Array.from(yearSet).sort((a, b) => a - b);

        labels = sortedYears.map(String);

        // Pré-indexa proventos por ano em Map para evitar O(n²)
        const yearGroupMap = new Map();
        filtered.forEach(d => {
            const ym = getDividendYearMonth(d);
            if (ym && ym.year) {
                if (!yearGroupMap.has(ym.year)) {
                    yearGroupMap.set(ym.year, []);
                }
                yearGroupMap.get(ym.year).push(d);
            }
        });

        sortedYears.forEach(yr => {
            let rec = 0;
            let aRec = 0;
            const items = yearGroupMap.get(yr) || [];
            items.forEach(d => {
                const val = getDividendTotalValue(d);
                const iso = getDividendISODate(d);
                if (iso <= todayISO) {
                    rec += val;
                } else {
                    aRec += val;
                }
            });
            dataRecebidos.push(rec);
            dataAReceber.push(aRec);
        });
    }

    dividendsChart = new Chart(ctx, {
        type: 'bar',
        data: {
            labels: labels,
            datasets: [
                {
                    label: 'Proventos recebidos',
                    data: dataRecebidos,
                    backgroundColor: '#0984E3',
                    stack: 'provStack',
                    borderRadius: 4,
                    borderSkipped: false,
                    barPercentage: 0.6
                },
                {
                    label: 'Proventos a receber',
                    data: dataAReceber,
                    backgroundColor: '#74B9FF',
                    stack: 'provStack',
                    borderRadius: 4,
                    borderSkipped: false,
                    barPercentage: 0.6
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: {
                mode: 'index',
                intersect: false,
                axis: 'x'
            },
            onClick: (event, elements) => {
                const index = (typeof getBarIndexFromEvent === 'function' ? getBarIndexFromEvent(dividendsChart, event.native || event) : null) ?? (elements?.[0]?.index ?? null);
                if (index !== null && index !== undefined && labels[index]) {
                    const clickedLabel = labels[index];
                    filterMeusProventosByChartClick(clickedLabel);
                }
            },
            plugins: {
                legend: {
                    display: false
                },
                tooltip: {
                    backgroundColor: isDark ? '#1E293B' : '#FFFFFF',
                    titleColor: textColor,
                    bodyColor: textColor,
                    borderColor: borderColor,
                    borderWidth: 1,
                    cornerRadius: 8,
                    padding: 10,
                    callbacks: {
                        label: function (context) {
                            const valTxt = typeof window.maskSensitiveChartValue === 'function' ? window.maskSensitiveChartValue(formatCurrency(context.parsed.y)) : formatCurrency(context.parsed.y);
                            return `${context.dataset.label}: ${valTxt}`;
                        },
                        footer: function (tooltipItems) {
                            let sum = 0;
                            tooltipItems.forEach(item => {
                                sum += item.parsed.y;
                            });
                            const sumTxt = typeof window.maskSensitiveChartValue === 'function' ? window.maskSensitiveChartValue(formatCurrency(sum)) : formatCurrency(sum);
                            return `Total: ${sumTxt}`;
                        }
                    }
                }
            },
            scales: {
                y: {
                    stacked: true,
                    beginAtZero: true,
                    grid: { color: gridColor },
                    ticks: {
                        color: textColor,
                        font: { size: 10 },
                        callback: function (value) {
                            const fmt = formatCurrency(value);
                            return typeof window.maskSensitiveChartValue === 'function' ? window.maskSensitiveChartValue(fmt) : fmt;
                        }
                    }
                },
                x: {
                    stacked: true,
                    grid: { display: false },
                    ticks: {
                        color: textColor,
                        font: { size: 9 },
                        maxRotation: 0
                    }
                }
            },
            animation: {
                duration: 600
            }
        }
    });
}

// ============================================
// GRÁFICO DE PIZZA (DISTRIBUIÇÃO 12 MESES)
// ============================================
function renderDividendsPieChart() {
    const canvas = document.getElementById('dividendsPieChart');
    if (!canvas || !canvas.isConnected) {
        return;
    }

    const ctx = canvas.getContext('2d');
    const isDark = document.body.classList.contains('dark-theme');
    const textColor = isDark ? '#E2E8F0' : '#2D3436';
    const borderColor = isDark ? '#1E293B' : '#FFFFFF';

    if (dividendsPieChart) {
        dividendsPieChart.destroy();
        dividendsPieChart = null;
    }

    // Filter last 12 months
    const now = new Date();
    const cutoffDate = new Date(now.getFullYear(), now.getMonth() - 11, 1);
    const cutoffStr = `${cutoffDate.getFullYear()}-${String(cutoffDate.getMonth() + 1).padStart(2, '0')}-01`;

    let relevantDivs = allDividends.filter(d => {
        const iso = getDividendISODate(d);
        return iso && iso >= cutoffStr;
    });

    // Fallback para todos os proventos se o último ano estiver vazio
    if (relevantDivs.length === 0 && allDividends.length > 0) {
        relevantDivs = allDividends;
    }

    const byTicker = {};
    relevantDivs.forEach(d => {
        const t = (d.ticker || '').toUpperCase().trim();
        if (!t) return;
        byTicker[t] = (byTicker[t] || 0) + getDividendTotalValue(d);
    });

    const sorted = Object.entries(byTicker).sort((a, b) => b[1] - a[1]);
    last12MTickersData = sorted;

    const legendContainer = document.getElementById('provTopTickersList');
    const total12M = sorted.reduce((sum, item) => sum + item[1], 0);

    const colors = [
        '#0984E3', '#10B981', '#4338CA', '#FDCB6E',
        '#E17055', '#D63031', '#00CEC9', '#FD79A8'
    ];

    if (legendContainer) {
        if (sorted.length === 0) {
            legendContainer.innerHTML = '<span class="dist-empty-note">Sem proventos registrados</span>';
        } else {
            legendContainer.innerHTML = sorted.slice(0, 3).map((item, idx) => {
                const pct = total12M > 0 ? ((item[1] / total12M) * 100).toFixed(2).replace('.', ',') : '0,00';
                const colorIdx = idx % colors.length;
                return `
                    <div class="dist-legend-item">
                        <div class="dist-ticker-wrap">
                            <span class="dist-color-box dist-color-${colorIdx}"></span>
                            <span>${item[0]}</span>
                        </div>
                        <span class="dist-pct">${pct}%</span>
                    </div>
                `;
            }).join('');
        }
    }

    const provTab = document.getElementById('tab-proventos');
    if (provTab && !provTab.classList.contains('active')) {
        return;
    }

    if (sorted.length === 0) {
        dividendsPieChart = new Chart(ctx, {
            type: 'doughnut',
            data: {
                labels: ['Sem dados'],
                datasets: [{
                    data: [1],
                    backgroundColor: [isDark ? '#334155' : '#E8ECF1'],
                    borderWidth: 0
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                cutout: '65%',
                plugins: {
                    legend: { display: false },
                    tooltip: { enabled: false }
                }
            }
        });
        return;
    }

    const labels = sorted.map(item => item[0]);
    const data = sorted.map(item => item[1]);
    const backgroundColors = data.map((_, i) => colors[i % colors.length]);

    dividendsPieChart = new Chart(ctx, {
        type: 'doughnut',
        data: {
            labels: labels,
            datasets: [{
                data: data,
                backgroundColor: backgroundColors,
                borderWidth: 2,
                borderColor: borderColor,
                hoverOffset: 4
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '65%',
            plugins: {
                legend: {
                    display: false
                },
                tooltip: {
                    backgroundColor: isDark ? '#1E293B' : '#FFFFFF',
                    titleColor: textColor,
                    bodyColor: textColor,
                    borderColor: isDark ? '#334155' : '#E8ECF1',
                    borderWidth: 1,
                    cornerRadius: 8,
                    padding: 8,
                    callbacks: {
                        label: function (context) {
                            const val = context.parsed;
                            const pct = total12M > 0 ? ((val / total12M) * 100).toFixed(2) : 0;
                            const valTxt = typeof window.maskSensitiveChartValue === 'function' ? window.maskSensitiveChartValue(formatCurrency(val)) : formatCurrency(val);
                            return `${context.label}: ${valTxt} (${pct}%)`;
                        }
                    }
                }
            },
            animation: {
                animateRotate: true,
                duration: 600
            }
        }
    });
}

// ============================================
// FUNÇÃO GLOBAL PARA PERÍODO E FILTROS DE GRÁFICOS
// ============================================
function setPeriod(period) {
    selectedPeriod = period;
    const periodSelect = document.getElementById('evolutionPeriodSelect');
    if (periodSelect && periodSelect.value !== period) {
        periodSelect.value = period;
    }
    document.querySelectorAll('.period-filter .btn').forEach(btn => {
        btn.classList.remove('active');
        if (btn.dataset.period === period) {
            btn.classList.add('active');
        }
    });
    renderChart();
}

function onPeriodSelectChange(period) {
    setPeriod(period);
}

function onEvolutionClassChange(cls) {
    selectedEvolutionClass = cls;
    renderChart();
}

function onPieClassChange(cls) {
    selectedPieClass = cls;
    renderPieChart();
}

// ============================================
// EVENTOS CORPORATIVOS (DESDOBRAMENTOS, BONIFICAÇÕES, AGRUPAMENTOS, AMORTIZAÇÕES)
// ============================================
async function loadCorporateEvents() {
    try {
        if (!currentUser || !currentUser.id) {
            try {
                if (typeof supabaseClient !== 'undefined' && supabaseClient?.auth) {
                    const { data: { user } } = await supabaseClient.auth.getUser();
                    if (user) currentUser = user;
                }
            } catch (e) {}
        }

        let loaded = [];
        let fetchedFromDb = false;

        if (currentUser && currentUser.id && typeof supabaseClient !== 'undefined') {
            try {
                const { data, error } = await supabaseClient
                    .from('corporate_events')
                    .select('*')
                    .eq('user_id', currentUser.id)
                    .order('event_date', { ascending: true });

                if (!error && data) {
                    loaded = data;
                    fetchedFromDb = true;
                }
            } catch (dbErr) {
                console.warn('⚠️ Tabela corporate_events ainda não criada no Supabase ou offline:', dbErr);
            }
        }

        // Se offline ou demo, recupera do cache canônico IndexedDB
        if (!fetchedFromDb && window.tonuSync) {
            try {
                const cachedEvents = await window.tonuSync.getEntityCache('corporate_events_' + (currentUser?.id || 'current'));
                if (Array.isArray(cachedEvents) && cachedEvents.length > 0) {
                    loaded = cachedEvents;
                }
            } catch (e) {}
        }

        // Migração transparente de legado do localStorage para IndexedDB
        try {
            const local = localStorage.getItem('tonu_corporate_events');
            if (local) {
                const parsed = JSON.parse(local) || [];
                if (parsed.length > 0 && (!loaded || loaded.length === 0)) {
                    loaded = parsed;
                }
                if (window.tonuSync) {
                    await window.tonuSync.setEntityCache('corporate_events_' + (currentUser?.id || 'current'), loaded);
                }
                localStorage.removeItem('tonu_corporate_events');
            }
        } catch (e) {}

        allCorporateEvents = loaded || [];
        if (fetchedFromDb && window.tonuSync && currentUser?.id) {
            window.tonuSync.setEntityCache('corporate_events_' + currentUser.id, allCorporateEvents);
        }
        console.log('⚡ Eventos corporativos carregados:', allCorporateEvents.length);
    } catch (err) {
        console.error('❌ Erro ao carregar eventos corporativos:', err);
        allCorporateEvents = [];
    }
}

function openCorporateEventModal(editEvent = null) {
    const modal = document.getElementById('corporateEventModal');
    if (!modal) return;

    const form = document.getElementById('corporateEventForm');
    if (form) form.reset();

    const editIdInput = document.getElementById('corpEditId');
    const title = document.getElementById('corporateEventModalTitle');
    const btn = document.getElementById('corpSubmitBtn');

    if (editEvent) {
        if (editIdInput) editIdInput.value = editEvent.id || '';
        if (title) title.textContent = 'Editar Evento Corporativo';
        if (btn) btn.innerHTML = '<i class="fas fa-check"></i> Atualizar Evento';

        document.getElementById('corpTicker').value = editEvent.ticker || '';
        document.getElementById('corpEventType').value = editEvent.event_type || 'Desdobramento';
        document.getElementById('corpRatioFrom').value = editEvent.ratio_from || 1;
        document.getElementById('corpRatioTo').value = editEvent.ratio_to || '';
        document.getElementById('corpBonusShares').value = editEvent.bonus_shares || '';
        document.getElementById('corpBonusUnitCost').value = editEvent.bonus_unit_cost || '';
        document.getElementById('corpAmortizationPerShare').value = editEvent.amortization_per_share || '';
        document.getElementById('corpEventDate').value = editEvent.event_date ? editEvent.event_date.split('T')[0] : '';
        document.getElementById('corpNote').value = editEvent.note || '';
        onCorpEventTypeChange(editEvent.event_type || 'Desdobramento');
    } else {
        if (editIdInput) editIdInput.value = '';
        if (title) title.textContent = 'Novo Evento Corporativo';
        if (btn) btn.innerHTML = '<i class="fas fa-check"></i> Salvar Evento';
        const todayStr = new Date().toISOString().split('T')[0];
        const dateInput = document.getElementById('corpEventDate');
        if (dateInput) dateInput.value = todayStr;
        onCorpEventTypeChange('Desdobramento');
    }

    openModal('corporateEventModal');
}

function closeCorporateEventModal() {
    closeModal('corporateEventModal');
}

function onCorpEventTypeChange(type) {
    const ratioBox = document.getElementById('corpRatioContainer');
    const ratioHint = document.getElementById('corpRatioHint');
    const bonusBox = document.getElementById('corpBonusContainer');
    const amortBox = document.getElementById('corpAmortizationContainer');

    if (!ratioBox || !bonusBox || !amortBox) return;

    ratioBox.classList.add('hidden');
    if (ratioHint) ratioHint.classList.add('hidden');
    bonusBox.classList.add('hidden');
    amortBox.classList.add('hidden');

    if (type === 'Desdobramento') {
        ratioBox.classList.remove('hidden');
        if (ratioHint) {
            ratioHint.classList.remove('hidden');
            ratioHint.textContent = 'Exemplo 1 para 10: Cada 1 cota vira 10 cotas (preço médio dividido por 10).';
        }
    } else if (type === 'Agrupamento') {
        ratioBox.classList.remove('hidden');
        if (ratioHint) {
            ratioHint.classList.remove('hidden');
            ratioHint.textContent = 'Exemplo 10 para 1: Cada 10 cotas viram 1 cota (preço médio multiplicado por 10).';
        }
    } else if (type === 'Bonificação' || type === 'Subscrição') {
        bonusBox.classList.remove('hidden');
    } else if (type === 'Amortização') {
        amortBox.classList.remove('hidden');
    }
}

async function saveCorporateEvent(e) {
    if (e) e.preventDefault();
    const btn = document.getElementById('corpSubmitBtn');
    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Salvando...';
    }

    try {
        const id = document.getElementById('corpEditId')?.value?.trim();
        const ticker = document.getElementById('corpTicker')?.value?.trim().toUpperCase();
        const eventType = document.getElementById('corpEventType')?.value?.trim();
        const eventDate = document.getElementById('corpEventDate')?.value;
        const note = document.getElementById('corpNote')?.value?.trim() || null;

        if (!ticker || !eventDate) {
            showToast('Preencha o ticker e a data do evento.', 'warning');
            return;
        }

        const payload = {
            user_id: currentUser?.id || null,
            ticker: ticker,
            event_type: eventType,
            event_date: eventDate,
            note: note,
            ratio_from: 1,
            ratio_to: null,
            bonus_shares: null,
            bonus_unit_cost: 0,
            amortization_per_share: null
        };

        if (eventType === 'Desdobramento' || eventType === 'Agrupamento') {
            payload.ratio_from = parseBrazilianNumber(document.getElementById('corpRatioFrom')?.value) || 1;
            payload.ratio_to = parseBrazilianNumber(document.getElementById('corpRatioTo')?.value) || 1;
            if (payload.ratio_to <= 0) {
                showToast('Informe a proporção de cotas correta.', 'warning');
                return;
            }
        } else if (eventType === 'Bonificação' || eventType === 'Subscrição') {
            payload.bonus_shares = parseBrazilianNumber(document.getElementById('corpBonusShares')?.value);
            payload.bonus_unit_cost = parseBrazilianNumber(document.getElementById('corpBonusUnitCost')?.value);
            if (payload.bonus_shares <= 0) {
                showToast('Informe a quantidade de cotas.', 'warning');
                return;
            }
        } else if (eventType === 'Amortização') {
            payload.amortization_per_share = parseBrazilianNumber(document.getElementById('corpAmortizationPerShare')?.value);
            if (payload.amortization_per_share <= 0) {
                showToast('Informe o valor amortizado por cota.', 'warning');
                return;
            }
        }

        let savedInSupabase = false;
        if (currentUser && currentUser.id && typeof supabaseClient !== 'undefined') {
            try {
                if (id) {
                    const { error } = await supabaseClient
                        .from('corporate_events')
                        .update(payload)
                        .eq('id', id)
                        .eq('user_id', currentUser.id);
                    if (!error) savedInSupabase = true;
                } else {
                    const { error } = await supabaseClient
                        .from('corporate_events')
                        .insert([payload]);
                    if (!error) savedInSupabase = true;
                }
            } catch (err) {
                console.warn('⚠️ Erro ao salvar corporate_events no Supabase, salvando localmente:', err);
            }
        }

        // Atualiza estado local e cache canônico IndexedDB / fila
        if (id) {
            allCorporateEvents = allCorporateEvents.map(item => item.id === id ? { ...item, ...payload } : item);
        } else {
            if (!payload.id) payload.id = (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : ('corp_' + Date.now());
            payload.created_at = new Date().toISOString();
            allCorporateEvents.push(payload);
        }

        if (window.tonuSync && currentUser?.id) {
            await window.tonuSync.setEntityCache('corporate_events_' + currentUser.id, allCorporateEvents);
            if (!savedInSupabase) {
                await window.tonuSync.enqueue(id ? 'UPDATE_CORPORATE_EVENT' : 'INSERT_CORPORATE_EVENT', payload);
            }
        }

        showToast(id ? 'Evento corporativo atualizado!' : 'Evento corporativo registrado com sucesso!', 'success');
        closeCorporateEventModal();
        await refreshDashboard();

    } catch (err) {
        console.error('❌ Erro ao salvar evento corporativo:', err);
        showToast('Erro ao salvar evento: ' + err.message, 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="fas fa-check"></i> Salvar Evento';
        }
    }
}

async function deleteCorporateEvent(id) {
    const confirmedEvent = await window.TonuConfirm({
        title: 'Remover evento corporativo?',
        message: 'Deseja realmente remover este evento corporativo? O cálculo de preço médio e cotas será recalculado.',
        confirmText: 'Remover',
        danger: true
    });
    if (!confirmedEvent) return;

    try {
        let deletedFromDb = false;
        if (currentUser && currentUser.id && typeof supabaseClient !== 'undefined') {
            try {
                const { error } = await supabaseClient
                    .from('corporate_events')
                    .delete()
                    .eq('id', id)
                    .eq('user_id', currentUser.id);
                if (!error) deletedFromDb = true;
            } catch (err) {}
        }

        allCorporateEvents = allCorporateEvents.filter(item => item.id !== id);

        if (window.tonuSync && currentUser?.id) {
            await window.tonuSync.setEntityCache('corporate_events_' + currentUser.id, allCorporateEvents);
            if (!deletedFromDb) {
                await window.tonuSync.enqueue('DELETE_CORPORATE_EVENT', { id });
            }
        }

        showToast('Evento corporativo removido!', 'info');
        await refreshDashboard();
    } catch (err) {
        console.error('❌ Erro ao excluir evento corporativo:', err);
        showToast('Erro ao remover evento', 'error');
    }
}

function renderCorporateEvents() {
    const tbody = document.getElementById('corporateEventsBody');
    if (!tbody) return;

    if (!allCorporateEvents || allCorporateEvents.length === 0) {
        tbody.innerHTML = `
            <tr>
                <td colspan="8" class="corp-events-empty-td">
                    <i class="fas fa-bolt corp-events-empty-icon"></i>
                    Nenhum evento corporativo registrado.<br>
                    <small>Cadastre desdobramentos, agrupamentos ou bonificações para ajustar automaticamente seu preço médio.</small>
                </td>
            </tr>
        `;
        return;
    }

    const sorted = [...allCorporateEvents].sort((a, b) => {
        const da = new Date(a.event_date || a.date || '1970-01-01').getTime();
        const db = new Date(b.event_date || b.date || '1970-01-01').getTime();
        return db - da;
    });

    tbody.innerHTML = sorted.map(ev => {
        const evType = ev.event_type || ev.type || 'Desdobramento';
        let detail = '--';
        let cotasImpact = '--';
        let costImpact = '--';

        if (evType === 'Desdobramento' || evType === 'Agrupamento') {
            const rf = ev.ratio_from || 1;
            const rt = ev.ratio_to || 1;
            detail = `Proporção ${rf} : ${rt}`;
            cotasImpact = `${rf} cota(s) ➔ ${rt} cota(s)`;
            costImpact = `PM ajustado em ${(rf / rt).toFixed(4)}x`;
        } else if (evType === 'Bonificação') {
            detail = `+${ev.bonus_shares || 0} cotas bonificadas`;
            cotasImpact = `+${ev.bonus_shares || 0} cotas`;
            costImpact = ev.bonus_unit_cost ? `Custo: ${formatCurrency(parseFloat(ev.bonus_unit_cost))}/un` : 'Sem custo adicional';
        } else if (evType === 'Subscrição') {
            detail = `+${ev.bonus_shares || 0} cotas exercidas`;
            cotasImpact = `+${ev.bonus_shares || 0} cotas`;
            costImpact = ev.bonus_unit_cost ? `Preço: ${formatCurrency(parseFloat(ev.bonus_unit_cost))}/un` : 'Exercício';
        } else if (evType === 'Amortização') {
            const amortVal = formatCurrency(parseFloat(ev.amortization_per_share || 0));
            detail = `${amortVal} por cota`;
            cotasImpact = 'Sem alteração de cotas';
            costImpact = `- ${amortVal} no PM`;
        }

        const dateStr = ev.event_date ? new Date(ev.event_date + 'T12:00:00').toLocaleDateString('pt-BR') : '--';
        const noteStr = ev.note || '--';

        return `
            <tr>
                <td class="corp-ev-date">${dateStr}</td>
                <td><strong class="corp-ev-ticker">${ev.ticker}</strong></td>
                <td><span class="badge corp-ev-badge">${evType}</span></td>
                <td>${detail}</td>
                <td class="corp-ev-cotas">${cotasImpact}</td>
                <td class="corp-ev-cost">${costImpact}</td>
                <td class="corp-ev-note">${noteStr}</td>
                <td class="corp-ev-actions-td">
                    <div class="corp-ev-actions-wrap">
                        <button type="button" class="btn-icon" data-corp-edit="${ev.id}" title="Editar Evento">
                            <i class="fas fa-edit" aria-hidden="true"></i>
                        </button>
                        <button type="button" class="btn-icon text-danger" data-corp-delete="${ev.id}" title="Excluir Evento">
                            <i class="fas fa-trash-alt" aria-hidden="true"></i>
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }).join('');
}

// ============================================
// EXPORTA FUNÇÕES GLOBAIS
// ============================================
window.openCorporateEventModal = openCorporateEventModal;
window.closeCorporateEventModal = closeCorporateEventModal;
window.onCorpEventTypeChange = onCorpEventTypeChange;
window.saveCorporateEvent = saveCorporateEvent;
window.deleteCorporateEvent = deleteCorporateEvent;
window.loadCorporateEvents = loadCorporateEvents;
window.renderCorporateEvents = renderCorporateEvents;

window.openOperationModal = openOperationModal;
window.closeOperationModal = closeOperationModal;
window.openDividendModal = openDividendModal;
window.closeDividendModal = closeDividendModal;
window.saveOperation = saveOperation;
window.saveDividend = saveDividend;
window.deleteTransaction = deleteTransaction;
window.deleteDividend = deleteDividend;
window.editTransaction = editTransaction;
window.filterByClass = filterByClass;
window.switchTab = switchTab;
window.setPeriod = setPeriod;
window.onPeriodSelectChange = onPeriodSelectChange;
window.onEvolutionClassChange = onEvolutionClassChange;
window.onPieClassChange = onPieClassChange;
window.loadDividends = loadDividends;
window.refreshDashboard = refreshDashboard;
window.fetchQuotes = fetchQuotes;
window.decoratePositions = decoratePositions;
if (typeof quotes !== 'undefined') {
    window.quotes = quotes;
}

// Proventos (Modelo Investidor 10)
window.setProventosPeriodicity = setProventosPeriodicity;
window.onProventosChartFilterChange = onProventosChartFilterChange;
window.renderProventosHistoryTable = renderProventosHistoryTable;
window.renderProventosListTable = renderProventosListTable;
window.openMonthlyGoalModal = openMonthlyGoalModal;
window.closeMonthlyGoalModal = closeMonthlyGoalModal;
window.saveMonthlyGoal = saveMonthlyGoal;
window.openAllTickersDistributionModal = openAllTickersDistributionModal;
window.closeAllTickersModal = closeAllTickersModal;
window.filterMeusProventosByChartClick = filterMeusProventosByChartClick;
window.populateProventosFilterDropdowns = populateProventosFilterDropdowns;
window.updateProventosSummary = updateProventosSummary;
window.loadDemoDividends = loadDemoDividends;
window.clearDemoDividends = clearDemoDividends;
window.updateDemoUIState = updateDemoUIState;
window.generateDemoDividends = generateDemoDividends;

function toggleProvTableDensity() {
    const table = document.getElementById('provTransactionsTable');
    const icon = document.getElementById('iconProvDensity');
    if (!table) return;

    const isComfortable = table.classList.toggle('is-comfortable');
    if (icon) {
        icon.className = isComfortable ? 'fas fa-expand-alt' : 'fas fa-compress-alt';
    }
    try {
        localStorage.setItem('tonu_prov_density', isComfortable ? 'comfortable' : 'compact');
    } catch(e) {}

    if (window.showToast) {
        window.showToast(isComfortable ? 'Tabela ampliada (Modo Confortável)' : 'Tabela compactada (Modo Compacto)', 'info');
    }
}
window.toggleProvTableDensity = toggleProvTableDensity;

function initProvTableDensity() {
    try {
        const saved = localStorage.getItem('tonu_prov_density');
        const table = document.getElementById('provTransactionsTable');
        const icon = document.getElementById('iconProvDensity');
        if (saved === 'comfortable' && table) {
            table.classList.add('is-comfortable');
            if (icon) icon.className = 'fas fa-expand-alt';
        }
    } catch(e) {}
}
window.initProvTableDensity = initProvTableDensity;

function clearLancamentosFilters() {
    const search = document.getElementById('lancSearchInput');
    const period = document.getElementById('lancPeriodSelect');
    const ticker = document.getElementById('lancTickerSelect');
    const cls = document.getElementById('lancClassSelect');
    const type = document.getElementById('lancTypeSelect');
    if (search) search.value = '';
    if (period) period.value = 'ALL';
    if (ticker) ticker.value = 'ALL';
    if (cls) cls.value = 'ALL';
    if (type) type.value = 'ALL';
    renderTransactions();
}

function clearProventosListFilters() {
    const status = document.getElementById('provListStatusSelect');
    const year = document.getElementById('provListYearSelect');
    const cls = document.getElementById('provListClassSelect');
    const ticker = document.getElementById('provListTickerSelect');
    if (status) status.value = 'ALL';
    if (year) {
        year.value = 'ALL';
        year.dataset.userInteracted = 'true';
    }
    if (cls) cls.value = 'ALL';
    if (ticker) ticker.value = 'ALL';
    renderProventosListTable();
}

function initInvestmentsDesktopBindings() {
    if (desktopBindingsInitialized) return;
    desktopBindingsInitialized = true;

    const bindClick = (id, handler) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('click', handler);
    };
    const bindChange = (id, handler) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('change', handler);
    };

    // Sidebar & Header
    bindClick('sidebarLogoutBtn', () => {
        if (typeof window.logout === 'function') window.logout();
        else if (typeof logout === 'function') logout();
    });
    bindClick('menuToggleBtn', () => {
        if (typeof window.toggleSidebar === 'function') window.toggleSidebar();
    });
    bindClick('sidebarOverlay', () => {
        if (typeof window.closeSidebar === 'function') window.closeSidebar();
    });
    bindClick('themeToggleBtn', () => {
        if (typeof toggleTheme === 'function') toggleTheme();
        else if (typeof window.toggleTheme === 'function') window.toggleTheme();
    });
    const notifBellEl = document.getElementById('notifBellBtn');
    if (notifBellEl && !notifBellEl.dataset.notifBound && typeof notifBellEl.onclick !== 'function') {
        notifBellEl.dataset.notifBound = 'true';
        notifBellEl.addEventListener('click', (e) => {
            if (typeof window.toggleNotificationDropdown === 'function') window.toggleNotificationDropdown(e);
        });
    }
    bindClick('btnIRReportHeader', () => {
        if (typeof window.openIRReportModal === 'function') window.openIRReportModal();
    });
    bindClick('btnCorpEventHeader', () => openCorporateEventModal());
    bindClick('btnNewDividendHeader', () => openDividendModal());
    bindClick('btnNewOperationHeader', () => openOperationModal());

    // Carteira controls & search
    bindChange('evolutionPeriodSelect', (e) => onPeriodSelectChange(e.target.value));
    bindChange('evolutionClassSelect', (e) => onEvolutionClassChange(e.target.value));
    bindChange('portfolioClassSelect', (e) => onPieClassChange(e.target.value));

    const portfolioSearch = document.getElementById('portfolioSearchInput');
    if (portfolioSearch) {
        portfolioSearch.addEventListener('input', (e) => {
            portfolioSearchQuery = e.target.value || '';
            renderTable();
        });
        portfolioSearch.addEventListener('search', (e) => {
            portfolioSearchQuery = e.target.value || '';
            renderTable();
        });
    }

    const classCardsContainer = document.getElementById('classCards');
    if (classCardsContainer) {
        classCardsContainer.addEventListener('click', (e) => {
            const card = e.target.closest('.class-card[data-class]');
            if (card && card.dataset.class) filterByClass(card.dataset.class);
        });
        classCardsContainer.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                const card = e.target.closest('.class-card[data-class]');
                if (card && card.dataset.class) {
                    e.preventDefault();
                    filterByClass(card.dataset.class);
                }
            }
        });
    }

    const assetListEl = document.getElementById('assetList');
    if (assetListEl) {
        assetListEl.addEventListener('click', (e) => {
            if (e.target.closest('[data-action="open-operation"]')) {
                openOperationModal();
                return;
            }
            if (e.target.closest('[data-action="clear-portfolio-search"]')) {
                portfolioSearchQuery = '';
                const inp = document.getElementById('portfolioSearchInput');
                if (inp) inp.value = '';
                filterByClass('Todos');
            }
        });
    }

    // Lançamentos controls & delegated actions
    bindClick('btnLancNovo', () => openOperationModal());
    const lancSearch = document.getElementById('lancSearchInput');
    if (lancSearch) {
        lancSearch.addEventListener('input', () => renderTransactions());
        lancSearch.addEventListener('search', () => renderTransactions());
    }
    bindChange('lancPeriodSelect', () => renderTransactions());
    bindChange('lancTickerSelect', () => renderTransactions());
    bindChange('lancClassSelect', () => renderTransactions());
    bindChange('lancTypeSelect', () => renderTransactions());
    bindClick('lancClearFiltersBtn', clearLancamentosFilters);

    const txBody = document.getElementById('transactionsBody');
    if (txBody) {
        txBody.addEventListener('click', (e) => {
            const openOp = e.target.closest('[data-action="open-operation"]');
            if (openOp) { openOperationModal(); return; }
            const clearBtn = e.target.closest('[data-action="clear-lanc-filters"]');
            if (clearBtn) { clearLancamentosFilters(); return; }
            const editBtn = e.target.closest('[data-tx-edit]');
            if (editBtn) {
                e.stopPropagation();
                if (window.TonuCloseSwipeRows) window.TonuCloseSwipeRows();
                editTransaction(editBtn.dataset.txEdit);
                return;
            }
            const delBtn = e.target.closest('[data-tx-delete]');
            if (delBtn) {
                e.stopPropagation();
                if (window.TonuCloseSwipeRows) window.TonuCloseSwipeRows();
                deleteTransaction(delBtn.dataset.txDelete);
                return;
            }
            const card = e.target.closest('[data-tx-id]');
            if (card) editTransaction(card.dataset.txId);
        });
        txBody.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                const card = e.target.closest('[data-tx-id]');
                if (card && !e.target.closest('button')) {
                    e.preventDefault();
                    editTransaction(card.dataset.txId);
                }
            }
        });
    }

    // Proventos controls & delegated actions
    bindClick('btnProvNovoTop', () => openDividendModal());
    bindClick('btnEditProvGoal', () => openMonthlyGoalModal());
    bindClick('btnVerTodosTickers', () => openAllTickersDistributionModal());

    document.querySelectorAll('#provPeriodicityToggle [data-periodicity]').forEach(btn => {
        btn.addEventListener('click', () => setProventosPeriodicity(btn.dataset.periodicity));
    });

    bindChange('provChartPeriodSelect', () => onProventosChartFilterChange());
    bindChange('provChartClassSelect', () => onProventosChartFilterChange());
    bindChange('provChartTickerSelect', () => onProventosChartFilterChange());

    bindChange('provHistoryStatusSelect', () => renderProventosHistoryTable());
    bindChange('provHistoryClassSelect', () => renderProventosHistoryTable());
    bindChange('provHistoryTickerSelect', () => renderProventosHistoryTable());

    document.querySelectorAll('#provMatrixTable thead th[data-matrix-sort]').forEach(th => {
        th.addEventListener('click', () => toggleMatrixSort(th.dataset.matrixSort));
    });

    const provMatrixBody = document.getElementById('provMatrixBody');
    if (provMatrixBody) {
        provMatrixBody.addEventListener('click', (e) => {
            if (e.target.closest('[data-action="open-dividend"]')) {
                openDividendModal();
            }
        });
    }

    bindChange('provListStatusSelect', () => renderProventosListTable());
    bindChange('provListYearSelect', () => renderProventosListTable());
    bindChange('provListClassSelect', () => renderProventosListTable());
    bindChange('provListTickerSelect', () => renderProventosListTable());
    bindChange('provListSortSelect', (e) => onProvListSortSelectChange(e.target.value));
    bindClick('btnProvRefresh', () => loadDividends());
    bindClick('btnProvNovoList', () => openDividendModal());

    const divBody = document.getElementById('dividendsBody');
    if (divBody) {
        divBody.addEventListener('click', (e) => {
            const openDiv = e.target.closest('[data-action="open-dividend"]');
            if (openDiv) { openDividendModal(); return; }
            const clearProv = e.target.closest('[data-action="clear-prov-filters"]');
            if (clearProv) { clearProventosListFilters(); return; }
            const editBtn = e.target.closest('[data-prov-edit]');
            if (editBtn) {
                e.stopPropagation();
                if (window.TonuCloseSwipeRows) window.TonuCloseSwipeRows();
                openDividendModal(editBtn.dataset.provEdit);
                return;
            }
            const delBtn = e.target.closest('[data-prov-delete]');
            if (delBtn) {
                e.stopPropagation();
                if (window.TonuCloseSwipeRows) window.TonuCloseSwipeRows();
                deleteDividend(delBtn.dataset.provDelete);
                return;
            }
            const card = e.target.closest('[data-prov-id]');
            if (card) openDividendModal(card.dataset.provId);
        });
        divBody.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
                const card = e.target.closest('[data-prov-id]');
                if (card && !e.target.closest('button')) {
                    e.preventDefault();
                    openDividendModal(card.dataset.provId);
                }
            }
        });
    }

    // Eventos corporativos
    bindClick('btnCorpEventTabNew', () => openCorporateEventModal());
    const corpBody = document.getElementById('corporateEventsBody');
    if (corpBody) {
        corpBody.addEventListener('click', (e) => {
            const editBtn = e.target.closest('[data-corp-edit]');
            if (editBtn) {
                const ev = allCorporateEvents.find(item => String(item.id) === String(editBtn.dataset.corpEdit));
                if (ev) openCorporateEventModal(ev);
                return;
            }
            const delBtn = e.target.closest('[data-corp-delete]');
            if (delBtn) {
                deleteCorporateEvent(delBtn.dataset.corpDelete);
            }
        });
    }

    // Formulários e modais
    const opForm = document.getElementById('operationForm');
    if (opForm) opForm.addEventListener('submit', saveOperation);

    const divForm = document.getElementById('dividendForm');
    if (divForm) divForm.addEventListener('submit', saveDividend);
    const divTicker = document.getElementById('divTicker');
    if (divTicker) divTicker.addEventListener('input', onDividendTickerInput);

    const goalForm = document.getElementById('monthlyGoalForm');
    if (goalForm) goalForm.addEventListener('submit', saveMonthlyGoal);

    const corpForm = document.getElementById('corporateEventForm');
    if (corpForm) corpForm.addEventListener('submit', saveCorporateEvent);
    bindChange('corpEventType', (e) => onCorpEventTypeChange(e.target.value));

    document.addEventListener('click', (e) => {
        const closeTrigger = e.target.closest('[data-close-modal]');
        if (closeTrigger) {
            const targetId = closeTrigger.dataset.closeModal;
            if (targetId === 'dividendModal') closeDividendModal();
            else if (targetId === 'operationModal') closeOperationModal();
            else if (targetId === 'monthlyGoalModal') closeMonthlyGoalModal();
            else if (targetId === 'allTickersModal') closeAllTickersModal();
            else if (targetId === 'corporateEventModal') closeCorporateEventModal();
            else if (targetId) closeModal(targetId);
        }
    });

    window.addEventListener('themeChanged', () => {
        const carteiraTab = document.getElementById('tab-carteira');
        const provTab = document.getElementById('tab-proventos');
        if (currentTab === 'proventos' || (provTab && provTab.classList.contains('active'))) {
            renderDividendsChart();
            renderDividendsPieChart();
        } else if (currentTab === 'carteira' || (carteiraTab && carteiraTab.classList.contains('active'))) {
            renderChart();
            renderPieChart();
        }
    });

    window.addEventListener('tonu_currency_changed', () => {
        if (typeof window.applyCurrencyToDOM === 'function') window.applyCurrencyToDOM();
        if (typeof refreshDashboard === 'function') {
            refreshDashboard();
        }
    });

    window.addEventListener('tonu:privacyChanged', () => {
        if (typeof window.applyGlobalPrivacyState === 'function') window.applyGlobalPrivacyState();
        const carteiraTab = document.getElementById('tab-carteira');
        const provTab = document.getElementById('tab-proventos');
        if (currentTab === 'proventos' || (provTab && provTab.classList.contains('active'))) {
            renderDividendsChart();
            renderDividendsPieChart();
        } else if (currentTab === 'carteira' || (carteiraTab && carteiraTab.classList.contains('active'))) {
            renderChart();
            renderPieChart();
        }
    });
}
window.initInvestmentsDesktopBindings = initInvestmentsDesktopBindings;

if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initProvTableDensity);
    } else {
        initProvTableDensity();
    }
}

console.log('✅ Investments.js carregado com sistema de demonstração e anti-expansão!');