// ==========================================================================
// TONUCONTROLE - FINANCIAL TOOLS & INTELLIGENCE SUITE
// Módulos unificados: Orçamentos, Fluxo de Caixa, Relatórios,
// Gerenciador de Categorias, Importador Bancário (OFX/CSV) e Backup JSON.
// ==========================================================================

(function () {
    'use strict';

    function formatMoney(val) {
        if (typeof window.formatCurrency === 'function') {
            return window.formatCurrency(val);
        }
        if (val === null || val === undefined || val === '') val = 0;
        if (typeof val === 'string') {
            if (typeof window.parseCurrencyInput === 'function') {
                val = window.parseCurrencyInput(val);
            } else {
                const cleaned = val.replace(/(?:BRL|USD|EUR|US\$|R\$|[€$\s])/gi, '');
                const lc = cleaned.lastIndexOf(','), ld = cleaned.lastIndexOf('.');
                if (lc !== -1 && ld !== -1) {
                    val = lc > ld ? cleaned.replace(/\./g, '').replace(',', '.') : cleaned.replace(/,/g, '');
                } else if (lc !== -1) {
                    val = cleaned.replace(',', '.');
                } else {
                    val = cleaned;
                }
                val = parseFloat(val);
            }
        }
        const num = Number(val) || 0;
        const cfg = typeof window.getCurrencyConfig === 'function' ? window.getCurrencyConfig() : { code: 'BRL', locale: 'pt-BR', symbol: 'R$' };
        try {
            return new Intl.NumberFormat(cfg.locale, { style: 'currency', currency: cfg.code, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(num).replace(/\u00A0/g, ' ');
        } catch {
            const isNegative = num < 0;
            const parts = Math.abs(num).toFixed(2).split('.');
            const intPart = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, cfg.code === 'BRL' ? '.' : ',');
            const res = cfg.symbol + (cfg.code === 'BRL' ? ' ' : '') + intPart + (cfg.code === 'BRL' ? ',' : '.') + parts[1];
            return isNegative ? '-' + res : res;
        }
    }

    // ==========================================================================
    // 1. ORÇAMENTOS E LIMITES POR CATEGORIA (TonuBudget)
    // ==========================================================================
    class TonuBudgetManager {
        constructor() {
            this.storagePrefix = 'tonu_budget_limits_';
            this.nameMapPrefix = 'tonu_budget_namemap_';
            this.thresholdPrefix = 'tonu_budget_threshold_';
        }

        getBudgets(userId) {
            try {
                const raw = localStorage.getItem(this.storagePrefix + userId);
                return raw ? JSON.parse(raw) : {};
            } catch (e) {
                return {};
            }
        }

        getNameMap(userId) {
            try {
                const raw = localStorage.getItem(this.nameMapPrefix + userId);
                return raw ? JSON.parse(raw) : {};
            } catch (e) {
                return {};
            }
        }

        getWarningThreshold(userId) {
            try {
                const raw = localStorage.getItem(this.thresholdPrefix + userId);
                const val = parseFloat(raw);
                return (!isNaN(val) && val >= 50 && val <= 95) ? val : 80;
            } catch (e) {
                return 80;
            }
        }

        setWarningThreshold(userId, threshold) {
            const val = parseFloat(threshold) || 80;
            localStorage.setItem(this.thresholdPrefix + userId, String(val));
        }

        getLimitForCategory(userId, categoryId, categoryName = null) {
            const budgets = this.getBudgets(userId);
            if (categoryId && budgets[categoryId] !== undefined) {
                return Number(budgets[categoryId]) || 0;
            }
            if (categoryName) {
                const cleanName = categoryName.trim().toLowerCase();
                const nameMap = this.getNameMap(userId);
                if (nameMap[cleanName] && budgets[nameMap[cleanName]] !== undefined) {
                    return Number(budgets[nameMap[cleanName]]) || 0;
                }
                if (budgets[cleanName] !== undefined) {
                    return Number(budgets[cleanName]) || 0;
                }
                // Check case-insensitive match on keys
                for (const k in budgets) {
                    if (k.toLowerCase() === cleanName) {
                        return Number(budgets[k]) || 0;
                    }
                }
            }
            return 0;
        }

        setCategoryBudget(userId, categoryId, limitAmount, categoryName = null) {
            const budgets = this.getBudgets(userId);
            const nameMap = this.getNameMap(userId);
            const limit = parseFloat(limitAmount) || 0;

            const key = categoryId || (categoryName ? categoryName.trim() : null);
            if (!key) return;

            if (limit > 0) {
                budgets[key] = limit;
                if (categoryName) {
                    const cleanName = categoryName.trim().toLowerCase();
                    nameMap[cleanName] = key;
                    budgets[cleanName] = limit;
                }
            } else {
                delete budgets[key];
                if (categoryName) {
                    const cleanName = categoryName.trim().toLowerCase();
                    delete nameMap[cleanName];
                    delete budgets[cleanName];
                }
            }

            localStorage.setItem(this.storagePrefix + userId, JSON.stringify(budgets));
            localStorage.setItem(this.nameMapPrefix + userId, JSON.stringify(nameMap));

            try {
                window.dispatchEvent(new CustomEvent('tonu:budget-updated', { detail: { categoryId, categoryName, limit } }));
            } catch (e) {}

            if (typeof window.checkNotifications === 'function') {
                window.checkNotifications();
            }
        }

        calculateCategoryProgress(userId, transactions, categories, targetMonth = null) {
            const now = new Date();
            const monthPrefix = targetMonth || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
            const threshold = this.getWarningThreshold(userId);
            const results = [];

            // Gather base expense categories
            const categoryPool = [...(categories || []).filter(c => c.type === 'expense')];

            // Also check transactions in the current month for any custom categories not in categories list
            const seenCategoryKeys = new Set(categoryPool.map(c => (c.name || '').trim().toLowerCase()));
            (transactions || []).forEach(t => {
                if (t.type === 'expense' && t.category) {
                    const clean = t.category.trim().toLowerCase();
                    if (!seenCategoryKeys.has(clean)) {
                        seenCategoryKeys.add(clean);
                        categoryPool.push({
                            id: t.category_id || ('cat_' + clean),
                            name: t.category.trim(),
                            icon: 'fa-tag',
                            color: '#4338CA',
                            type: 'expense'
                        });
                    }
                }
            });

            // Also check if user has set limits for any categories not yet in the pool
            const budgets = this.getBudgets(userId);
            for (const bKey in budgets) {
                const cleanKey = bKey.trim().toLowerCase();
                if (!seenCategoryKeys.has(cleanKey) && !categoryPool.some(c => c.id === bKey)) {
                    seenCategoryKeys.add(cleanKey);
                    categoryPool.push({
                        id: bKey,
                        name: bKey,
                        icon: 'fa-bullseye',
                        color: '#f39c12',
                        type: 'expense'
                    });
                }
            }

            categoryPool.forEach(cat => {
                const limit = this.getLimitForCategory(userId, cat.id, cat.name);
                const cleanName = (cat.name || '').trim().toLowerCase();

                const spent = (transactions || [])
                    .filter(t => {
                        if (t.type !== 'expense') return false;
                        if (!t.date || !t.date.startsWith(monthPrefix)) return false;
                        const tCat = (t.category || '').trim().toLowerCase();
                        return (cat.id && t.category_id && String(t.category_id) === String(cat.id)) ||
                               (cleanName && tCat === cleanName);
                    })
                    .reduce((sum, t) => sum + Number(t.amount || 0), 0);

                const percentage = limit > 0 ? (spent / limit) * 100 : 0;
                const isExceeded = limit > 0 && spent > limit;
                const isWarning = limit > 0 && percentage >= threshold && spent <= limit;

                results.push({
                    categoryId: cat.id,
                    name: cat.name,
                    icon: cat.icon || 'fa-tag',
                    color: cat.color || '#4338CA',
                    limit: limit,
                    spent: spent,
                    remaining: Math.max(0, limit - spent),
                    exceededBy: Math.max(0, spent - limit),
                    percentage: percentage,
                    isExceeded: isExceeded,
                    isWarning: isWarning,
                    threshold: threshold
                });
            });

            // Sort: Exceeded first, then warnings, then highest spent
            results.sort((a, b) => {
                if (a.isExceeded && !b.isExceeded) return -1;
                if (!a.isExceeded && b.isExceeded) return 1;
                if (a.isWarning && !b.isWarning) return -1;
                if (!a.isWarning && b.isWarning) return 1;
                if (a.limit > 0 && b.limit === 0) return -1;
                if (a.limit === 0 && b.limit > 0) return 1;
                return b.spent - a.spent;
            });

            return results;
        }

        checkLimitAfterTransaction(userId, transaction, allTransactions, categories) {
            if (!transaction || transaction.type !== 'expense') return;

            const now = new Date();
            const currentMonthPrefix = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
            const txDate = transaction.date || currentMonthPrefix;
            if (!txDate.startsWith(currentMonthPrefix)) return; // Only notify if current month

            const catName = transaction.category || 'Outros';
            const catId = transaction.category_id || null;
            const limit = this.getLimitForCategory(userId, catId, catName);

            if (limit <= 0) return; // No limit set for this category

            const threshold = this.getWarningThreshold(userId);
            const cleanName = catName.trim().toLowerCase();

            // Calculate total spent in this category for current month
            const txList = allTransactions || [];
            const spent = txList
                .filter(t => {
                    if (t.type !== 'expense') return false;
                    if (!t.date || !t.date.startsWith(currentMonthPrefix)) return false;
                    const tCat = (t.category || '').trim().toLowerCase();
                    return (catId && t.category_id && String(t.category_id) === String(catId)) ||
                           (cleanName && tCat === cleanName);
                })
                .reduce((sum, t) => sum + Number(t.amount || 0), 0);

            const percentage = (spent / limit) * 100;

            if (spent > limit) {
                const diff = spent - limit;
                if (typeof window.showToast === 'function') {
                    window.showToast(`🚨 Limite Estourado: Você gastou ${formatMoney(spent)} em ${catName}! Limite de ${formatMoney(limit)} ultrapassado em ${formatMoney(diff)}.`, 'error');
                }
            } else if (percentage >= threshold) {
                const remaining = limit - spent;
                if (typeof window.showToast === 'function') {
                    window.showToast(`⚠️ Atenção: Você atingiu ${percentage.toFixed(0)}% do limite de ${catName}! Gastou ${formatMoney(spent)} de ${formatMoney(limit)}. Restam ${formatMoney(remaining)}.`, 'warning');
                }
            }

            if (typeof window.checkNotifications === 'function') {
                setTimeout(window.checkNotifications, 100);
            }
        }

        async openBudgetModal() {
            try {
                let user = null;
                if (window.supabaseOffline) {
                    user = await window.supabaseOffline.isAuthenticated();
                }
                if (!user && window.supabaseClient?.auth?.getUser) {
                    const res = await window.supabaseClient.auth.getUser();
                    user = res?.data?.user;
                }

                if (!user) {
                    try {
                        const raw = localStorage.getItem('tonu_user');
                        if (raw) user = JSON.parse(raw);
                    } catch (e) {}
                }

                if (!user) {
                    if (window.showToast) window.showToast('Faça login para gerenciar limites.', 'warning');
                    return;
                }

                let txList = [];
                let catList = [];

                if (window.supabaseClient) {
                    try {
                        const [txRes, catRes] = await Promise.all([
                            window.supabaseClient.from('transactions').select('*').eq('user_id', user.id),
                            window.supabaseClient.from('categories').select('*').eq('user_id', user.id)
                        ]);
                        txList = txRes.data || [];
                        catList = catRes.data || [];
                    } catch (e) {
                        console.warn('Fallback para cache local:', e);
                    }
                }

                if (txList.length === 0) {
                    try {
                        const local = localStorage.getItem('tonu_transactions_' + user.id);
                        if (local) txList = JSON.parse(local);
                    } catch (e) {}
                }

                if (catList.length === 0) {
                    try {
                        const local = localStorage.getItem('tonu_categories_' + user.id);
                        if (local) catList = JSON.parse(local);
                    } catch (e) {}
                }

                this.showBudgetModal(user.id, catList, txList);
            } catch (e) {
                console.error('❌ Erro ao abrir modal de orçamentos:', e);
                if (window.showToast) window.showToast('Erro ao abrir gerenciador de limites.', 'error');
            }
        }

        showBudgetModal(userId, categories, transactions, onSaveCallback) {
            let modal = document.getElementById('tonuBudgetModal');
            if (modal) modal.remove();

            const progressList = this.calculateCategoryProgress(userId, transactions, categories);
            const currentThreshold = this.getWarningThreshold(userId);

            const activeBudgets = progressList.filter(p => p.limit > 0);
            const totalBudget = activeBudgets.reduce((sum, p) => sum + p.limit, 0);
            const totalSpent = progressList.reduce((sum, p) => sum + p.spent, 0);
            const totalSpentInBudgeted = activeBudgets.reduce((sum, p) => sum + p.spent, 0);

            const exceededCount = progressList.filter(p => p.isExceeded).length;
            const warningCount = progressList.filter(p => p.isWarning).length;

            const modalHtml = `
            <div id="tonuBudgetModal" class="tonu-ui-overlay">
                <div class="tonu-ui-modal tonu-ui-modal--lg" role="dialog" aria-modal="true" aria-labelledby="tonuBudgetModalTitle">
                    
                    <!-- HEADER -->
                    <div class="tonu-ui-modal-header">
                        <div class="tonu-ui-modal-title-wrap">
                            <div class="tonu-ui-modal-badge-icon">
                                <i class="fas fa-bullseye"></i>
                            </div>
                            <div>
                                <h3 id="tonuBudgetModalTitle" class="tonu-ui-modal-title">
                                    Limites & Tetos por Categoria
                                </h3>
                                <p class="tonu-ui-modal-sub">
                                    Estipule limites mensais e receba notificações automáticas se chegar perto ou ultrapassar.
                                </p>
                            </div>
                        </div>
                        <button type="button" class="tonu-ui-modal-close" data-budget-action="close" title="Fechar" aria-label="Fechar">&times;</button>
                    </div>

                    <!-- STATS BAR -->
                    <div class="tonu-ft-stats-bar">
                        <div class="tonu-ui-stat-card">
                            <span class="tonu-ui-stat-label">Teto Total Definido</span>
                            <strong class="tonu-ui-stat-value">${formatMoney(totalBudget)}</strong>
                        </div>
                        <div class="tonu-ui-stat-card">
                            <span class="tonu-ui-stat-label">Gasto Total no Mês</span>
                            <strong class="tonu-ui-stat-value ${totalSpentInBudgeted > totalBudget && totalBudget > 0 ? 'tonu-text-danger' : 'tonu-text-success'}">
                                ${formatMoney(totalSpent)}
                            </strong>
                        </div>
                        <div class="tonu-ui-stat-card">
                            <span class="tonu-ui-stat-label">Status de Alertas</span>
                            <div class="tonu-ft-status-row">
                                ${exceededCount > 0 ? `<span class="tonu-pill-status tonu-pill-status--danger">🚨 ${exceededCount} estourado(s)</span>` : ''}
                                ${warningCount > 0 ? `<span class="tonu-pill-status tonu-pill-status--warning">⚠️ ${warningCount} perto</span>` : ''}
                                ${exceededCount === 0 && warningCount === 0 ? `<span class="tonu-pill-status tonu-pill-status--success">✅ Tudo no limite</span>` : ''}
                            </div>
                        </div>
                    </div>

                    <!-- CONTROLS & FILTER BAR -->
                    <div class="tonu-ft-toolbar">
                        <div class="tonu-ft-toolbar-left">
                            <div class="tonu-ft-search-wrap">
                                <i class="fas fa-search"></i>
                                <input type="text" id="budgetSearchInput" class="tonu-ft-search-input" placeholder="Buscar categoria...">
                            </div>
                            <div class="tonu-ft-filter-group">
                                <button type="button" class="btn-budget-filter active" id="btnFilterAll" data-budget-filter="all">Todas (${progressList.length})</button>
                                <button type="button" class="btn-budget-filter" id="btnFilterActive" data-budget-filter="active">Com Limite (${activeBudgets.length})</button>
                                <button type="button" class="btn-budget-filter" id="btnFilterAlerts" data-budget-filter="alerts">Alertas (${exceededCount + warningCount})</button>
                            </div>
                        </div>

                        <div class="tonu-ft-toolbar-right">
                            <label for="budgetThresholdSelect" class="tonu-ft-threshold-label">Alertar a:</label>
                            <select id="budgetThresholdSelect" class="tonu-ft-threshold-select">
                                <option value="70" ${currentThreshold === 70 ? 'selected' : ''}>70% do teto</option>
                                <option value="80" ${currentThreshold === 80 ? 'selected' : ''}>80% do teto (Padrão)</option>
                                <option value="85" ${currentThreshold === 85 ? 'selected' : ''}>85% do teto</option>
                                <option value="90" ${currentThreshold === 90 ? 'selected' : ''}>90% do teto</option>
                            </select>

                            <button type="button" class="tonu-ft-new-cat-btn" data-budget-action="new-category">
                                <i class="fas fa-plus"></i> Nova Categoria
                            </button>
                        </div>
                    </div>

                    <!-- CATEGORIES LIST -->
                    <div id="budgetCategoryListContainer" class="tonu-ft-list-scroll">
                        ${this.renderCategoryRows(userId, progressList)}
                    </div>

                    <!-- FOOTER -->
                    <div class="tonu-ui-modal-footer">
                        <span class="tonu-ft-footer-hint">
                            <i class="fas fa-info-circle"></i> Deixe em branco ou 0 para desativar o limite.
                        </span>
                        <div class="tonu-ui-modal-footer-actions">
                            <button type="button" class="btn btn-outline btn-sm" data-budget-action="close">Fechar</button>
                            <button type="button" class="btn btn-primary btn-sm" data-budget-action="save">
                                <i class="fas fa-save"></i> Salvar Limites
                            </button>
                        </div>
                    </div>
                </div>
            </div>
            `;

            document.body.insertAdjacentHTML('beforeend', modalHtml);
            this.currentSaveCallback = onSaveCallback;
            this.currentProgressList = progressList;
            this.currentFilter = 'all';

            const modalEl = document.getElementById('tonuBudgetModal');
            if (modalEl) {
                modalEl.querySelectorAll('.tonu-budget-cat-icon[data-cat-color]').forEach(el => {
                    el.style.backgroundColor = el.getAttribute('data-cat-color') || '#4338CA';
                });
                modalEl.querySelectorAll('.tonu-budget-progress-fill[data-pct]').forEach(el => {
                    const pct = parseFloat(el.getAttribute('data-pct')) || 0;
                    el.style.width = `${pct}%`;
                });

                const searchInput = modalEl.querySelector('#budgetSearchInput');
                if (searchInput) {
                    searchInput.addEventListener('input', () => this.filterList());
                }

                const thresholdSelect = modalEl.querySelector('#budgetThresholdSelect');
                if (thresholdSelect) {
                    thresholdSelect.addEventListener('change', (e) => {
                        this.updateThreshold(userId, e.target.value);
                    });
                }

                modalEl.addEventListener('click', (e) => {
                    if (e.target === modalEl) {
                        modalEl.remove();
                        return;
                    }
                    const filterBtn = e.target.closest('[data-budget-filter]');
                    if (filterBtn) {
                        this.setFilter(filterBtn.getAttribute('data-budget-filter'));
                        return;
                    }
                    const presetBtn = e.target.closest('[data-preset-target]');
                    if (presetBtn) {
                        const targetId = presetBtn.getAttribute('data-preset-target');
                        const val = presetBtn.getAttribute('data-preset-val');
                        const targetInput = document.getElementById(targetId);
                        if (targetInput && val !== null) targetInput.value = val;
                        return;
                    }
                    const actionBtn = e.target.closest('[data-budget-action]');
                    if (!actionBtn) return;
                    const action = actionBtn.getAttribute('data-budget-action');
                    if (action === 'close') {
                        modalEl.remove();
                    } else if (action === 'new-category') {
                        this.openNewCategoryModal(userId);
                    } else if (action === 'save') {
                        const cats = (this.currentProgressList || []).map(p => ({ id: p.categoryId, name: p.name }));
                        this.saveBudgetsFromModal(userId, cats);
                    }
                });
            }
        }

        renderCategoryRows(userId, progressList) {
            if (!progressList || progressList.length === 0) {
                return '<div class="tonu-ft-empty-state">Nenhuma categoria encontrada. Clique em "+ Nova Categoria" acima para criar uma!</div>';
            }

            return progressList.map(prog => {
                const stateClass = prog.isExceeded ? 'is-exceeded' : (prog.isWarning ? 'is-warning' : '');
                const fillStateClass = prog.isExceeded ? 'exceeded' : (prog.isWarning ? 'warning' : 'normal');
                const badgeHtml = prog.isExceeded
                    ? `<span class="tonu-pill-status tonu-pill-status--danger">🚨 LIMITE ESTOURADO (+${formatMoney(prog.exceededBy)})</span>`
                    : (prog.isWarning
                        ? `<span class="tonu-pill-status tonu-pill-status--warning">⚠️ ${prog.percentage.toFixed(0)}% CONSUMIDO (Perto)</span>`
                        : (prog.limit > 0 ? `<span class="tonu-pill-status tonu-pill-status--success">✅ Dentro do Limite</span>` : ''));

                const pctWidth = Math.min(Math.max(prog.percentage, 0), 100);

                return `
                <div class="budget-cat-row ${stateClass}" data-cat-id="${prog.categoryId}" data-cat-name="${prog.name.toLowerCase()}" data-has-limit="${prog.limit > 0}" data-is-alert="${prog.isExceeded || prog.isWarning}">
                    <div class="tonu-budget-row-top">
                        
                        <!-- LEFT INFO -->
                        <div class="tonu-budget-cat-info">
                            <div class="tonu-budget-cat-icon" data-cat-color="${prog.color || '#4338CA'}">
                                <i class="fas ${prog.icon || 'fa-tag'}"></i>
                            </div>
                            <div>
                                <div class="tonu-budget-cat-head">
                                    <strong class="tonu-budget-cat-name">${prog.name}</strong>
                                    ${badgeHtml}
                                </div>
                                <div class="tonu-budget-cat-meta">
                                    Gasto no mês: <strong>${formatMoney(prog.spent)}</strong>
                                    ${prog.limit > 0 ? ` • Restante: <span class="${prog.isExceeded ? 'tonu-text-danger' : 'tonu-text-success'} tonu-font-semibold">${prog.isExceeded ? formatMoney(0) : formatMoney(prog.remaining)}</span>` : ''}
                                </div>
                            </div>
                        </div>

                        <!-- RIGHT INPUT -->
                        <div class="tonu-budget-controls">
                            <span class="tonu-budget-limit-label">Limite Mensal:</span>
                            <div class="tonu-budget-input-wrap">
                                <span class="tonu-budget-input-prefix" data-currency-symbol>${typeof window.getCurrencySymbol === 'function' ? window.getCurrencySymbol() : 'R$'}</span>
                                <input type="number" step="10" min="0" id="budget_input_${prog.categoryId}" class="tonu-budget-input" value="${prog.limit || ''}" placeholder="Sem limite">
                            </div>
                            <!-- PRESETS -->
                            <div class="tonu-budget-presets">
                                <button type="button" class="tonu-budget-preset-btn" title="Definir ${formatMoney(100)}" data-preset-target="budget_input_${prog.categoryId}" data-preset-val="100">100</button>
                                <button type="button" class="tonu-budget-preset-btn" title="Definir ${formatMoney(250)}" data-preset-target="budget_input_${prog.categoryId}" data-preset-val="250">250</button>
                                <button type="button" class="tonu-budget-preset-btn" title="Definir ${formatMoney(500)}" data-preset-target="budget_input_${prog.categoryId}" data-preset-val="500">500</button>
                            </div>
                        </div>
                    </div>

                    <!-- PROGRESS BAR -->
                    ${prog.limit > 0 ? `
                    <div class="tonu-budget-progress-wrap">
                        <div class="tonu-budget-progress-track">
                            <div class="tonu-budget-progress-fill ${fillStateClass}" data-pct="${pctWidth}"></div>
                        </div>
                        <div class="tonu-budget-progress-meta">
                            <span>${prog.percentage.toFixed(0)}% do limite consumido</span>
                            <span>${prog.isExceeded ? `<strong class="tonu-text-danger">Estourou o teto em ${formatMoney(prog.exceededBy)}</strong>` : `Teto: ${formatMoney(prog.limit)}`}</span>
                        </div>
                    </div>
                    ` : `
                    <div class="tonu-budget-unconfigured">
                        Nenhum teto configurado para esta categoria. Defina um valor ao lado para receber alertas.
                    </div>
                    `}
                </div>
                `;
            }).join('');
        }

        filterList() {
            const query = (document.getElementById('budgetSearchInput')?.value || '').trim().toLowerCase();
            const filter = this.currentFilter || 'all';
            const rows = document.querySelectorAll('.budget-cat-row');

            rows.forEach(row => {
                const name = row.getAttribute('data-cat-name') || '';
                const hasLimit = row.getAttribute('data-has-limit') === 'true';
                const isAlert = row.getAttribute('data-is-alert') === 'true';

                const matchesSearch = !query || name.includes(query);
                let matchesFilter = true;

                if (filter === 'active') matchesFilter = hasLimit;
                else if (filter === 'alerts') matchesFilter = isAlert;

                row.classList.toggle('hidden', !(matchesSearch && matchesFilter));
            });
        }

        setFilter(filterType) {
            this.currentFilter = filterType;
            document.querySelectorAll('.btn-budget-filter').forEach(b => {
                b.classList.toggle('active', b.getAttribute('data-budget-filter') === filterType);
            });

            this.filterList();
        }

        updateThreshold(userId, newThreshold) {
            this.setWarningThreshold(userId, newThreshold);
            if (window.showToast) {
                window.showToast(`Notificações serão disparadas ao atingir ${newThreshold}% do limite.`, 'info');
            }
            if (typeof window.checkNotifications === 'function') {
                window.checkNotifications();
            }
        }

        openNewCategoryModal(userId) {
            if (window.TonuCategoryManager) {
                window.TonuCategoryManager.showEditModal(null, userId);
            } else {
                const name = prompt('Nome da nova categoria:');
                if (name && name.trim()) {
                    const sym = typeof window.getCurrencySymbol === 'function' ? window.getCurrencySymbol() : 'R$';
                    const limit = prompt(`Limite mensal em ${sym} para "${name.trim()}" (opcional):`, '100');
                    const num = parseFloat(limit) || 0;
                    this.setCategoryBudget(userId, null, num, name.trim());
                    if (window.showToast) window.showToast(`Categoria "${name.trim()}" configurada com limite de ${formatMoney(num)}!`, 'success');
                    this.openBudgetModal();
                }
            }
        }

        saveBudgetsFromModal(userId, categories) {
            categories.forEach(cat => {
                const input = document.getElementById(`budget_input_${cat.id}`);
                if (input) {
                    const val = parseFloat(input.value) || 0;
                    this.setCategoryBudget(userId, cat.id, val, cat.name);
                }
            });

            if (window.showToast) {
                window.showToast('Limites de gastos atualizados com sucesso! 🎯', 'success');
            }

            const modal = document.getElementById('tonuBudgetModal');
            if (modal) modal.remove();

            if (typeof window.checkNotifications === 'function') {
                window.checkNotifications();
            }

            if (this.currentSaveCallback) {
                this.currentSaveCallback();
            }
        }
    }

    // ==========================================================================
    // 2. PROJEÇÃO DE FLUXO DE CAIXA (TonuCashFlow)
    // ==========================================================================
    class TonuCashFlowManager {
        calculateProjection(currentBalance, transactions, bills, daysAhead = 30) {
            const today = new Date();
            const dailyPoints = [];
            let runningBalance = currentBalance;

            for (let i = 0; i <= daysAhead; i++) {
                const targetDate = new Date(today);
                targetDate.setDate(today.getDate() + i);
                const dateStr = targetDate.toISOString().split('T')[0];

                const dayBills = bills.filter(b => b.due_date === dateStr && !b.paid);
                let dayIncome = 0;
                let dayExpense = 0;

                dayBills.forEach(b => {
                    if (b.type === 'income') dayIncome += Number(b.amount || 0);
                    else dayExpense += Number(b.amount || 0);
                });

                if (i > 0) {
                    runningBalance = runningBalance + dayIncome - dayExpense;
                }

                dailyPoints.push({
                    date: dateStr,
                    dayLabel: `${targetDate.getDate()}/${targetDate.getMonth() + 1}`,
                    balance: runningBalance,
                    dayIncome,
                    dayExpense,
                    isNegative: runningBalance < 0
                });
            }

            const minBalancePoint = dailyPoints.reduce((min, p) => p.balance < min.balance ? p : min, dailyPoints[0]);
            const finalBalance = dailyPoints[dailyPoints.length - 1].balance;

            return {
                dailyPoints,
                currentBalance,
                finalBalance,
                minBalance: minBalancePoint.balance,
                minBalanceDate: minBalancePoint.date,
                hasNegativeRisk: dailyPoints.some(p => p.balance < 0)
            };
        }

        showCashFlowModal(currentBalance, transactions, bills) {
            let modal = document.getElementById('tonuCashFlowModal');
            if (modal) modal.remove();

            const projection = this.calculateProjection(currentBalance, transactions, bills, 30);

            const modalHtml = `
            <div id="tonuCashFlowModal" class="tonu-ui-overlay">
                <div class="tonu-ui-modal tonu-ui-modal--lg" role="dialog" aria-modal="true" aria-labelledby="tonuCashFlowTitle">
                    
                    <div class="tonu-ui-modal-header">
                        <div class="tonu-ui-modal-title-wrap">
                            <div class="tonu-ui-modal-badge-icon tonu-ui-modal-badge-icon--info">
                                <i class="fas fa-chart-line"></i>
                            </div>
                            <div>
                                <h3 id="tonuCashFlowTitle" class="tonu-ui-modal-title">
                                    Projeção de Fluxo de Caixa (30 Dias)
                                </h3>
                                <p class="tonu-ui-modal-sub">Simulação de saldo futuro considerando contas a vencer e receitas previstas.</p>
                            </div>
                        </div>
                        <button type="button" class="tonu-ui-modal-close" data-cf-close aria-label="Fechar">&times;</button>
                    </div>

                    <div class="tonu-ft-stats-bar tonu-ui-grid-3">
                        <div class="tonu-ui-stat-card">
                            <span class="tonu-ui-stat-label">Saldo Atual</span>
                            <div class="tonu-ui-stat-value">${formatMoney(projection.currentBalance)}</div>
                        </div>
                        <div class="tonu-ui-stat-card">
                            <span class="tonu-ui-stat-label">Saldo em 30 Dias</span>
                            <div class="tonu-ui-stat-value ${projection.finalBalance >= 0 ? 'tonu-text-success' : 'tonu-text-danger'}">
                                ${formatMoney(projection.finalBalance)}
                            </div>
                        </div>
                        <div class="tonu-ui-stat-card">
                            <span class="tonu-ui-stat-label">Menor Saldo Previsto</span>
                            <div class="tonu-ui-stat-value ${projection.minBalance >= 0 ? 'tonu-text-primary' : 'tonu-text-warning'}">
                                ${formatMoney(projection.minBalance)}
                            </div>
                        </div>
                    </div>

                    ${projection.hasNegativeRisk ? `
                    <div class="tonu-cf-alert-box">
                        <strong>⚠️ Alerta de Saldo Negativo:</strong> Suas contas programadas ultrapassam o saldo em alguns dias. Considere antecipar receitas ou renegociar vencimentos.
                    </div>
                    ` : ''}

                    <div class="tonu-ft-list-scroll">
                        <h4 class="tonu-cf-section-title">Evolução Prevista Dia a Dia</h4>
                        <div class="tonu-ui-stack tonu-ui-stack--sm">
                            ${projection.dailyPoints.filter((p, i) => i === 0 || p.dayIncome > 0 || p.dayExpense > 0 || i === projection.dailyPoints.length - 1).map(p => `
                                <div class="tonu-cf-day-row">
                                    <span class="tonu-cf-day-date">${p.dayLabel}</span>
                                    <div class="tonu-cf-day-deltas">
                                        ${p.dayIncome > 0 ? `<span class="tonu-text-success">+ ${formatMoney(p.dayIncome)}</span>` : ''}
                                        ${p.dayExpense > 0 ? `<span class="tonu-text-danger">- ${formatMoney(p.dayExpense)}</span>` : ''}
                                    </div>
                                    <span class="tonu-cf-day-bal ${p.balance >= 0 ? '' : 'tonu-text-danger'}">
                                        Saldo: ${formatMoney(p.balance)}
                                    </span>
                                </div>
                            `).join('')}
                        </div>
                    </div>

                    <div class="tonu-ui-modal-footer tonu-ui-modal-footer--end">
                        <button type="button" class="btn btn-outline btn-sm" data-cf-close>Fechar</button>
                    </div>
                </div>
            </div>
            `;

            document.body.insertAdjacentHTML('beforeend', modalHtml);
            const modalEl = document.getElementById('tonuCashFlowModal');
            if (modalEl) {
                modalEl.addEventListener('click', (e) => {
                    if (e.target === modalEl || e.target.closest('[data-cf-close]')) {
                        modalEl.remove();
                    }
                });
            }
        }
    }

    // ==========================================================================
    // 3. RESUMO SEMANAL E RELATÓRIOS (TonuWeeklyReport)
    // ==========================================================================
    class TonuWeeklyReportManager {
        async generateWeeklyData() {
            if (!window.supabaseClient) throw new Error('Cliente Supabase indisponível.');

            const { data: { user } } = await supabaseClient.auth.getUser();
            if (!user) throw new Error('Usuário não autenticado.');

            const now = new Date();
            const todayStr = now.toISOString().split('T')[0];

            const sevenDaysAgo = new Date(now);
            sevenDaysAgo.setDate(now.getDate() - 6);
            sevenDaysAgo.setHours(0, 0, 0, 0);
            const sevenDaysAgoStr = sevenDaysAgo.toISOString().split('T')[0];

            const fourteenDaysAgo = new Date(now);
            fourteenDaysAgo.setDate(now.getDate() - 13);
            fourteenDaysAgo.setHours(0, 0, 0, 0);
            const fourteenDaysAgoStr = fourteenDaysAgo.toISOString().split('T')[0];

            const { data: transactions, error } = await supabaseClient
                .from('transactions')
                .select('*')
                .eq('user_id', user.id)
                .gte('date', fourteenDaysAgoStr)
                .lte('date', todayStr)
                .order('date', { ascending: false });

            if (error) throw error;

            const { data: categories } = await supabaseClient
                .from('categories')
                .select('*')
                .eq('user_id', user.id);

            const catMap = {};
            (categories || []).forEach(c => { catMap[c.id] = c; });

            const in7Days = new Date(now);
            in7Days.setDate(now.getDate() + 7);
            const in7DaysStr = in7Days.toISOString().split('T')[0];

            const { data: upcomingBills } = await supabaseClient
                .from('transactions')
                .select('*')
                .eq('user_id', user.id)
                .eq('is_bill', true)
                .eq('paid', false)
                .gte('due_date', todayStr)
                .lte('due_date', in7DaysStr)
                .order('due_date', { ascending: true });

            let currentWeekExpenses = 0;
            let currentWeekIncome = 0;
            let previousWeekExpenses = 0;
            let previousWeekIncome = 0;

            const categoryTotals = {};
            const dailyExpenses = {};

            for (let i = 0; i < 7; i++) {
                const d = new Date(sevenDaysAgo);
                d.setDate(sevenDaysAgo.getDate() + i);
                const key = d.toISOString().split('T')[0];
                dailyExpenses[key] = 0;
            }

            (transactions || []).forEach(t => {
                const tDate = t.date;
                const amt = parseFloat(t.amount) || 0;

                if (tDate >= sevenDaysAgoStr) {
                    if (t.type === 'expense') {
                        currentWeekExpenses += amt;
                        dailyExpenses[tDate] = (dailyExpenses[tDate] || 0) + amt;

                        const cat = catMap[t.category_id] ? catMap[t.category_id].name : (t.category || 'Outros');
                        categoryTotals[cat] = (categoryTotals[cat] || 0) + amt;
                    } else if (t.type === 'income') {
                        currentWeekIncome += amt;
                    }
                } else if (tDate >= fourteenDaysAgoStr) {
                    if (t.type === 'expense') {
                        previousWeekExpenses += amt;
                    } else if (t.type === 'income') {
                        previousWeekIncome += amt;
                    }
                }
            });

            let expenseDiffPercent = 0;
            if (previousWeekExpenses > 0) {
                expenseDiffPercent = ((currentWeekExpenses - previousWeekExpenses) / previousWeekExpenses) * 100;
            }

            const topCategories = Object.entries(categoryTotals)
                .sort((a, b) => b[1] - a[1])
                .slice(0, 4)
                .map(([name, total]) => ({
                    name,
                    total,
                    percent: currentWeekExpenses > 0 ? (total / currentWeekExpenses) * 100 : 0
                }));

            return {
                userEmail: user.email,
                userName: user.user_metadata?.full_name || user.email.split('@')[0],
                startDate: sevenDaysAgoStr,
                endDate: todayStr,
                currentWeekExpenses,
                currentWeekIncome,
                netBalance: currentWeekIncome - currentWeekExpenses,
                previousWeekExpenses,
                expenseDiffPercent,
                topCategories,
                dailyExpenses,
                upcomingBills: upcomingBills || []
            };
        }

        async showWeeklySummaryModal() {
            try {
                if (typeof showToast === 'function') showToast('📊 Calculando resumo semanal...', 'info');
                const data = await this.generateWeeklyData();
                this.renderModal(data);
            } catch (e) {
                console.error('❌ Erro ao gerar resumo semanal:', e);
                if (typeof showToast === 'function') showToast('Erro ao carregar resumo semanal.', 'error');
            }
        }

        renderModal(data) {
            let existingModal = document.getElementById('weeklySummaryModal');
            if (existingModal) existingModal.remove();

            const fmt = (val) => formatMoney(val || 0);
            const isEconomy = data.expenseDiffPercent <= 0;
            const diffIcon = isEconomy ? 'fa-arrow-down' : 'fa-arrow-up';
            const diffText = Math.abs(data.expenseDiffPercent).toFixed(1) + '% em relação à semana anterior';

            let topCatsHtml = '';
            data.topCategories.forEach(cat => {
                topCatsHtml += `
                    <div class="tonu-weekly-cat-row">
                        <div class="tonu-weekly-cat-head">
                            <span>${cat.name}</span>
                            <span>${fmt(cat.total)} (${cat.percent.toFixed(0)}%)</span>
                        </div>
                        <div class="tonu-weekly-bar-track">
                            <div class="tonu-weekly-bar-fill" data-pct="${Math.min(Math.max(cat.percent, 0), 100)}"></div>
                        </div>
                    </div>
                `;
            });

            if (!topCatsHtml) {
                topCatsHtml = '<p class="tonu-weekly-empty-text tonu-text-muted">Nenhum gasto registrado nesta semana.</p>';
            }

            let billsHtml = '';
            if (data.upcomingBills.length > 0) {
                data.upcomingBills.forEach(b => {
                    const dateFormatted = b.due_date ? b.due_date.split('-').reverse().join('/') : '';
                    billsHtml += `
                        <div class="tonu-weekly-bill-item">
                            <div>
                                <strong>${b.description || b.name}</strong>
                                <span class="tonu-weekly-bill-due">Vence em ${dateFormatted}</span>
                            </div>
                            <span class="tonu-weekly-bill-amount">${fmt(b.amount)}</span>
                        </div>
                    `;
                });
            } else {
                billsHtml = '<p class="tonu-weekly-empty-text tonu-text-success"><i class="fas fa-check-circle"></i> Nenhuma conta pendente para os próximos 7 dias!</p>';
            }

            const modalHtml = `
            <div id="weeklySummaryModal" class="tonu-ui-overlay">
                <div class="tonu-ui-modal" role="dialog" aria-modal="true" aria-labelledby="weeklySummaryTitle">
                    <div class="tonu-ui-modal-header tonu-ui-modal-header--accent">
                        <div class="tonu-ui-modal-title-wrap">
                            <div class="tonu-ui-modal-badge-icon">
                                <i class="fas fa-envelope-open-text"></i>
                            </div>
                            <div>
                                <h3 id="weeklySummaryTitle" class="tonu-ui-modal-title">Resumo Semanal de Gastos</h3>
                                <p class="tonu-ui-modal-sub">Relatório consolidado dos últimos 7 dias</p>
                            </div>
                        </div>
                        <button type="button" class="tonu-ui-modal-close" data-weekly-action="close" aria-label="Fechar">&times;</button>
                    </div>

                    <div class="tonu-ui-modal-body tonu-ui-stack">
                        <div class="tonu-ui-grid-2">
                            <div class="tonu-weekly-stat-card tonu-weekly-stat-card--expense">
                                <span class="tonu-weekly-stat-label tonu-text-danger">Total de Despesas</span>
                                <div class="tonu-weekly-stat-val tonu-text-danger">${fmt(data.currentWeekExpenses)}</div>
                                <div class="tonu-weekly-stat-sub tonu-text-danger">
                                    <i class="fas ${diffIcon}"></i> ${diffText}
                                </div>
                            </div>
                            <div class="tonu-weekly-stat-card tonu-weekly-stat-card--income">
                                <span class="tonu-weekly-stat-label tonu-text-success">Total de Receitas</span>
                                <div class="tonu-weekly-stat-val tonu-text-success">${fmt(data.currentWeekIncome)}</div>
                                <div class="tonu-weekly-stat-sub tonu-text-success">
                                    Saldo: <strong>${fmt(data.netBalance)}</strong>
                                </div>
                            </div>
                        </div>

                        <div class="tonu-weekly-box">
                            <h4 class="tonu-weekly-box-title"><i class="fas fa-chart-pie tonu-text-indigo"></i> Maiores Gastos por Categoria</h4>
                            ${topCatsHtml}
                        </div>

                        <div class="tonu-weekly-box">
                            <h4 class="tonu-weekly-box-title"><i class="fas fa-calendar-check tonu-text-warning"></i> Contas a Vencer nos Próximos 7 Dias</h4>
                            ${billsHtml}
                        </div>
                    </div>

                    <div class="tonu-ui-modal-footer tonu-ui-modal-footer--end">
                        <button type="button" class="btn btn-outline btn-sm" data-weekly-action="copy">
                            <i class="fas fa-copy"></i> Copiar Texto
                        </button>
                        <button type="button" class="btn btn-primary btn-sm" data-weekly-action="email">
                            <i class="fas fa-paper-plane"></i> Enviar por E-mail
                        </button>
                    </div>
                </div>
            </div>
            `;

            document.body.insertAdjacentHTML('beforeend', modalHtml);
            const modalEl = document.getElementById('weeklySummaryModal');
            if (modalEl) {
                modalEl.querySelectorAll('.tonu-weekly-bar-fill[data-pct]').forEach(el => {
                    const pct = parseFloat(el.getAttribute('data-pct')) || 0;
                    el.style.width = `${pct}%`;
                });
                modalEl.addEventListener('click', (e) => {
                    if (e.target === modalEl) {
                        modalEl.remove();
                        return;
                    }
                    const btn = e.target.closest('[data-weekly-action]');
                    if (!btn) return;
                    const action = btn.getAttribute('data-weekly-action');
                    if (action === 'close') modalEl.remove();
                    else if (action === 'copy') this.copyWeeklySummary();
                    else if (action === 'email') this.sendWeeklyEmail();
                });
            }
        }

        formatTextSummary(data) {
            const fmt = (v) => formatMoney(v);
            let text = `📊 *RESUMO SEMANAL TONUCONTROLE*\n`;
            text += `📅 Período: ${data.startDate.split('-').reverse().join('/')} a ${data.endDate.split('-').reverse().join('/')}\n\n`;
            text += `💸 Despesas da semana: ${fmt(data.currentWeekExpenses)}\n`;
            text += `💰 Receitas da semana: ${fmt(data.currentWeekIncome)}\n`;
            text += `⚖️ Saldo líquido: ${fmt(data.netBalance)}\n\n`;

            if (data.topCategories.length > 0) {
                text += `🏆 *Maiores Categorias:*\n`;
                data.topCategories.forEach(c => {
                    text += `• ${c.name}: ${fmt(c.total)} (${c.percent.toFixed(0)}%)\n`;
                });
                text += `\n`;
            }

            if (data.upcomingBills.length > 0) {
                text += `🔔 *Contas a vencer nos próximos 7 dias:*\n`;
                data.upcomingBills.forEach(b => {
                    const dt = b.due_date ? b.due_date.split('-').reverse().join('/') : '';
                    text += `• ${b.description || b.name} - ${fmt(b.amount)} (Vence: ${dt})\n`;
                });
            } else {
                text += `✅ Nenhuma conta a vencer nos próximos 7 dias!\n`;
            }

            text += `\nGerado automaticamente pelo TonuControle.`;
            return text;
        }

        async copyWeeklySummary() {
            try {
                const data = await this.generateWeeklyData();
                const text = this.formatTextSummary(data);
                await navigator.clipboard.writeText(text);
                if (typeof showToast === 'function') showToast('Resumo copiado para a área de transferência! 📋', 'success');
            } catch (err) {
                if (typeof showToast === 'function') showToast('Erro ao copiar resumo.', 'error');
            }
        }

        async sendWeeklyEmail() {
            try {
                const data = await this.generateWeeklyData();
                const subject = encodeURIComponent(`📊 Resumo Semanal TonuControle (${data.startDate.split('-').reverse().join('/')} a ${data.endDate.split('-').reverse().join('/')})`);
                const body = encodeURIComponent(this.formatTextSummary(data));

                window.location.href = `mailto:${data.userEmail}?subject=${subject}&body=${body}`;
                if (typeof showToast === 'function') showToast('Abrindo aplicativo de e-mail... 📧', 'info');
            } catch (err) {
                if (typeof showToast === 'function') showToast('Erro ao preparar e-mail.', 'error');
            }
        }
    }

    // ==========================================================================
    // 4. GERENCIADOR DE CATEGORIAS (TonuCategoryManager)
    // ==========================================================================
    class TonuCategoryManager {
        constructor() {
            this.iconList = [
                'fa-utensils', 'fa-shopping-cart', 'fa-home', 'fa-car', 'fa-heartbeat',
                'fa-gamepad', 'fa-book', 'fa-credit-card', 'fa-money-bill-wave', 'fa-tag',
                'fa-plane', 'fa-coffee', 'fa-film', 'fa-music', 'fa-dumbbell',
                'fa-gift', 'fa-graduation-cap', 'fa-laptop', 'fa-paw', 'fa-shield-alt'
            ];

            this.colorList = [
                '#FF7675', '#FDCB6E', '#10B981', '#0984E3', '#4338CA',
                '#E17055', '#E84393', '#00CEC9', '#2D3436', '#636E72'
            ];
        }

        static ensureModalStyles() {
            if (document.getElementById('tonu-ft-modals-style')) return;
            const style = document.createElement('style');
            style.id = 'tonu-ft-modals-style';
            const nonceEl = document.querySelector('script[nonce], style[nonce]');
            const cspNonce = nonceEl ? (nonceEl.nonce || nonceEl.getAttribute('nonce') || '') : '';
            if (cspNonce) style.nonce = cspNonce;
            style.textContent = `
                .tonu-ft-overlay { position:fixed; inset:0; background:rgba(15,23,42,0.65); z-index:999999; display:flex; align-items:center; justify-content:center; padding:12px; backdrop-filter:blur(8px); font-family:'Inter',sans-serif; }
                .tonu-ft-overlay-sub { background:rgba(15,23,42,0.7); z-index:9999999; }
                .tonu-ft-overlay-import { background:rgba(15,23,42,0.8); padding:16px; backdrop-filter:blur(6px); }
                .tonu-ft-card { background:#ffffff; border-radius:16px; max-width:480px; width:100%; max-height:calc(100vh - 24px); display:flex; flex-direction:column; box-shadow:0 20px 45px -10px rgba(0,0,0,0.25); border:1px solid #e2e8f0; overflow:hidden; }
                .tonu-ft-card-sub { background:#ffffff; border-radius:16px; max-width:420px; width:100%; padding:16px 18px; box-shadow:0 20px 45px -10px rgba(0,0,0,0.3); border:1px solid #e2e8f0; }
                .tonu-ft-card-import { background:#ffffff; border-radius:20px; max-width:680px; width:100%; max-height:90vh; display:flex; flex-direction:column; box-shadow:0 25px 50px -12px rgba(0,0,0,0.3); border:1px solid #e2e8f0; overflow:hidden; }
                .tonu-ft-header { padding:12px 18px; border-bottom:1px solid #e2e8f0; display:flex; justify-content:space-between; align-items:center; }
                .tonu-ft-header-import { padding:20px 24px; border-bottom:1px solid #e2e8f0; display:flex; justify-content:space-between; align-items:center; }
                .tonu-ft-title { font-size:15px; font-weight:700; color:#0f172a; margin:0 0 2px 0; }
                .tonu-ft-title-sub { font-size:15px; font-weight:700; color:#0f172a; margin:0 0 12px 0; }
                .tonu-ft-title-import { font-size:18px; font-weight:800; color:#0f172a; margin:0 0 4px 0; }
                .tonu-ft-title-icon { color:#4338CA; margin-right:6px; }
                .tonu-ft-title-icon-import { color:#4338CA; margin-right:8px; }
                .tonu-ft-subtitle { font-size:11px; color:#64748b; margin:0; }
                .tonu-ft-subtitle-import { font-size:12px; color:#64748b; margin:0; }
                .tonu-ft-close-btn { background:#f8fafc; border:1px solid #e2e8f0; width:28px; height:28px; border-radius:8px; font-size:14px; cursor:pointer; color:#64748b; display:flex; align-items:center; justify-content:center; }
                .tonu-ft-close-import { background:none; border:none; font-size:22px; cursor:pointer; color:#94a3b8; }
                .tonu-ft-toolbar { padding:10px 18px; background:#f8fafc; border-bottom:1px solid #e2e8f0; display:flex; justify-content:space-between; align-items:center; }
                .tonu-ft-summary-import { padding:12px 24px; background:#f8fafc; border-bottom:1px solid #e2e8f0; display:flex; gap:16px; font-size:13px; }
                .tonu-ft-in-badge { color:#00b894; font-weight:600; }
                .tonu-ft-out-badge { color:#ff7675; font-weight:600; }
                .tonu-ft-count { font-size:11.5px; color:#64748b; font-weight:600; }
                .tonu-ft-new-btn { min-height:30px; height:30px; font-size:11.5px; padding:4px 12px; border-radius:8px; }
                .tonu-ft-cat-list { flex:1; overflow-y:auto; padding:12px 18px; max-height:380px; display:flex; flex-direction:column; gap:6px; }
                .tonu-ft-cat-row { display:flex; justify-content:space-between; align-items:center; padding:8px 12px; background:#ffffff; border:1px solid #e2e8f0; border-radius:10px; }
                .tonu-ft-cat-left { display:flex; align-items:center; gap:10px; }
                .tonu-ft-cat-icon-box { width:30px; height:30px; border-radius:8px; color:#ffffff; display:flex; align-items:center; justify-content:center; font-size:13px; }
                .tonu-ft-cat-name-row { display:flex; align-items:center; gap:6px; }
                .tonu-ft-cat-name { font-size:12px; color:#0f172a; }
                .tonu-ft-cat-type { font-size:10px; color:#64748b; }
                .tonu-ft-cat-actions { display:flex; gap:4px; }
                .tonu-ft-cat-action-btn { width:28px; height:28px; font-size:11px; }
                .tonu-ft-footer { padding:10px 18px; border-top:1px solid #e2e8f0; display:flex; justify-content:flex-end; align-items:center; background:#f8fafc; }
                .tonu-ft-footer-btn { min-height:34px; height:34px; font-size:12.5px; padding:6px 14px; border-radius:8px; }
                .tonu-ft-form-stack { display:flex; flex-direction:column; gap:9px; }
                .tonu-ft-field-label { font-size:11.5px; font-weight:600; color:#64748b; display:block; margin-bottom:3px; }
                .tonu-ft-field-label-sp { font-size:11.5px; font-weight:600; color:#64748b; display:block; margin-bottom:4px; }
                .tonu-ft-input { width:100%; padding:6px 10px; border-radius:8px; border:1.5px solid #cbd5e1; font-size:12.5px; height:34px; box-sizing:border-box; }
                .tonu-ft-color-grid { display:flex; gap:6px; flex-wrap:wrap; }
                .cat-color-choice { width:24px; height:24px; border-radius:50%; cursor:pointer; display:inline-block; }
                .cat-color-choice.selected { outline:2.5px solid #0f172a; }
                .tonu-ft-icon-grid { display:flex; gap:6px; flex-wrap:wrap; max-height:85px; overflow-y:auto; padding:2px; }
                .cat-icon-choice { width:30px; height:30px; border-radius:6px; border:1px solid #cbd5e1; background:#ffffff; color:#0f172a; cursor:pointer; display:flex; align-items:center; justify-content:center; font-size:12px; }
                .cat-icon-choice.selected { border-color:#4338CA; background:#EEF2FF; }
                .tonu-ft-sub-footer { display:flex; justify-content:flex-end; gap:8px; margin-top:14px; padding-top:10px; border-top:1px solid #e2e8f0; }
                .tonu-ft-import-body { flex:1; overflow-y:auto; padding:16px 24px; max-height:400px; }
                .tonu-ft-import-select-row { display:flex; justify-content:space-between; margin-bottom:12px; font-size:12px; }
                .tonu-ft-import-select-label { display:flex; align-items:center; gap:6px; cursor:pointer; }
                .tonu-ft-import-list { display:flex; flex-direction:column; gap:8px; }
                .tonu-ft-import-item { display:flex; align-items:center; gap:12px; padding:10px 14px; background:#ffffff; border:1px solid #e2e8f0; border-radius:12px; }
                .tonu-ft-import-item-info { flex:1; }
                .tonu-ft-import-item-desc { font-weight:600; font-size:13px; color:#0f172a; }
                .tonu-ft-import-item-date { font-size:11px; color:#64748b; }
                .tonu-ft-import-item-amt { font-weight:700; font-size:14px; }
                .tonu-ft-import-footer { padding:16px 24px; border-top:1px solid #e2e8f0; display:flex; justify-content:flex-end; gap:12px; background:#f8fafc; }

                body.dark-theme #tonuCategoriesModal .tonu-ft-card,
                [data-theme="dark"] #tonuCategoriesModal .tonu-ft-card,
                body.dark-theme #categoryEditSubModal .tonu-ft-card-sub,
                [data-theme="dark"] #categoryEditSubModal .tonu-ft-card-sub,
                body.dark-theme #tonuCategoryEditModal .tonu-ft-card-sub,
                [data-theme="dark"] #tonuCategoryEditModal .tonu-ft-card-sub,
                body.dark-theme #importPreviewModal .tonu-ft-card-import,
                [data-theme="dark"] #importPreviewModal .tonu-ft-card-import,
                body.dark-theme .tonu-ft-card,
                body.dark-theme .tonu-ft-card-sub,
                body.dark-theme .tonu-ft-card-import {
                    background:#131C31;
                    border-color:#223254;
                    color:#F1F5F9;
                }
                body.dark-theme .tonu-ft-header,
                [data-theme="dark"] .tonu-ft-header,
                body.dark-theme .tonu-ft-header-import,
                [data-theme="dark"] .tonu-ft-header-import,
                body.dark-theme .tonu-ft-sub-footer,
                [data-theme="dark"] .tonu-ft-sub-footer {
                    border-color:#223254;
                }
                body.dark-theme .tonu-ft-title,
                [data-theme="dark"] .tonu-ft-title,
                body.dark-theme .tonu-ft-title-sub,
                [data-theme="dark"] .tonu-ft-title-sub,
                body.dark-theme .tonu-ft-title-import,
                [data-theme="dark"] .tonu-ft-title-import,
                body.dark-theme .tonu-ft-cat-name,
                [data-theme="dark"] .tonu-ft-cat-name,
                body.dark-theme .tonu-ft-import-item-desc,
                [data-theme="dark"] .tonu-ft-import-item-desc,
                body.dark-theme .tonu-ft-import-select-label,
                [data-theme="dark"] .tonu-ft-import-select-label {
                    color:#F1F5F9;
                }
                body.dark-theme .tonu-ft-title-icon,
                [data-theme="dark"] .tonu-ft-title-icon,
                body.dark-theme .tonu-ft-title-icon-import,
                [data-theme="dark"] .tonu-ft-title-icon-import {
                    color:#60A5FA;
                }
                body.dark-theme .tonu-ft-subtitle,
                [data-theme="dark"] .tonu-ft-subtitle,
                body.dark-theme .tonu-ft-subtitle-import,
                [data-theme="dark"] .tonu-ft-subtitle-import,
                body.dark-theme .tonu-ft-count,
                [data-theme="dark"] .tonu-ft-count,
                body.dark-theme .tonu-ft-cat-type,
                [data-theme="dark"] .tonu-ft-cat-type,
                body.dark-theme .tonu-ft-field-label,
                [data-theme="dark"] .tonu-ft-field-label,
                body.dark-theme .tonu-ft-field-label-sp,
                [data-theme="dark"] .tonu-ft-field-label-sp,
                body.dark-theme .tonu-ft-import-item-date,
                [data-theme="dark"] .tonu-ft-import-item-date {
                    color:#94A3B8;
                }
                body.dark-theme .tonu-ft-close-btn,
                [data-theme="dark"] .tonu-ft-close-btn,
                body.dark-theme .tonu-ft-toolbar,
                [data-theme="dark"] .tonu-ft-toolbar,
                body.dark-theme .tonu-ft-summary-import,
                [data-theme="dark"] .tonu-ft-summary-import,
                body.dark-theme .tonu-ft-footer,
                [data-theme="dark"] .tonu-ft-footer,
                body.dark-theme .tonu-ft-import-footer,
                [data-theme="dark"] .tonu-ft-import-footer {
                    background:#0F172A;
                    border-color:#223254;
                }
                body.dark-theme .tonu-ft-close-btn,
                [data-theme="dark"] .tonu-ft-close-btn,
                body.dark-theme .tonu-ft-close-import,
                [data-theme="dark"] .tonu-ft-close-import {
                    color:#CBD5E1;
                }
                body.dark-theme .tonu-ft-cat-row,
                [data-theme="dark"] .tonu-ft-cat-row,
                body.dark-theme .tonu-ft-import-item,
                [data-theme="dark"] .tonu-ft-import-item {
                    background:#1A2744;
                    border-color:#223254;
                }
                body.dark-theme .tonu-ft-input,
                [data-theme="dark"] .tonu-ft-input {
                    background:#0B1120;
                    border-color:#223254;
                    color:#F1F5F9;
                }
                body.dark-theme .tonu-ft-input::placeholder,
                [data-theme="dark"] .tonu-ft-input::placeholder {
                    color:#64748B;
                }
                body.dark-theme .cat-color-choice.selected,
                [data-theme="dark"] .cat-color-choice.selected {
                    outline:2.5px solid #F8FAFC;
                }
                body.dark-theme .cat-icon-choice,
                [data-theme="dark"] .cat-icon-choice {
                    background:#1A2744;
                    border-color:#223254;
                    color:#F1F5F9;
                }
                body.dark-theme .cat-icon-choice.selected,
                [data-theme="dark"] .cat-icon-choice.selected {
                    border-color:#60A5FA;
                    background:rgba(59,130,246,0.22);
                    color:#93C5FD;
                }
                body.dark-theme .tonu-ft-cat-action-btn.btn-ghost,
                [data-theme="dark"] .tonu-ft-cat-action-btn.btn-ghost {
                    color:#CBD5E1;
                }
                body.dark-theme .tonu-ft-cat-action-btn.btn-ghost:hover,
                [data-theme="dark"] .tonu-ft-cat-action-btn.btn-ghost:hover {
                    background:#223254;
                    color:#FFFFFF;
                }
                body.dark-theme .tonu-ft-footer-btn,
                [data-theme="dark"] .tonu-ft-footer-btn,
                body.dark-theme .tonu-ft-import-footer .btn-outline,
                [data-theme="dark"] .tonu-ft-import-footer .btn-outline {
                    background:#1A2744;
                    border:1px solid #334155;
                    color:#E2E8F0;
                }
                body.dark-theme .tonu-ft-footer-btn:hover,
                [data-theme="dark"] .tonu-ft-footer-btn:hover,
                body.dark-theme .tonu-ft-import-footer .btn-outline:hover,
                [data-theme="dark"] .tonu-ft-import-footer .btn-outline:hover {
                    background:#223254;
                    color:#FFFFFF;
                }
            `;
            document.head.appendChild(style);
        }

        async showManagerModal(onUpdatedCallback) {
            TonuCategoryManager.ensureModalStyles();
            let modal = document.getElementById('tonuCategoriesModal');
            if (modal) modal.remove();

            const { data: { user } } = await window.supabaseClient.auth.getUser();
            if (!user) return;

            const { data: categories } = await window.supabaseClient
                .from('categories')
                .select('*')
                .eq('user_id', user.id)
                .order('name');

            const cats = categories || [];
            const esc = (s) => (typeof window.sanitizeString === 'function' ? window.sanitizeString(String(s || '')) : String(s || '').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));

            const modalHtml = `
            <div id="tonuCategoriesModal" class="tonu-ft-overlay">
                <div class="tonu-ft-card">
                    <div class="tonu-ft-header">
                        <div>
                            <h3 class="tonu-ft-title">
                                <i class="fas fa-tags tonu-ft-title-icon"></i> Gerenciar Categorias
                            </h3>
                            <p class="tonu-ft-subtitle">Crie ou personalize suas categorias com cores e ícones exclusivos.</p>
                        </div>
                        <button type="button" data-cat-action="close" class="tonu-ft-close-btn" aria-label="Fechar">&times;</button>
                    </div>

                    <div class="tonu-ft-toolbar">
                        <span class="tonu-ft-count">${cats.length} categorias cadastradas</span>
                        <button type="button" class="btn btn-primary btn-sm tonu-ft-new-btn" data-cat-action="new">
                            <i class="fas fa-plus"></i> Nova Categoria
                        </button>
                    </div>

                    <div class="tonu-ft-cat-list">
                        ${cats.map(c => {
                            return `
                            <div class="tonu-ft-cat-row">
                                <div class="tonu-ft-cat-left">
                                    <div class="tonu-ft-cat-icon-box" data-bg="${esc(c.color || '#4338CA')}">
                                        <i class="fas ${esc(c.icon || 'fa-tag')}"></i>
                                    </div>
                                    <div>
                                        <div class="tonu-ft-cat-name-row">
                                            <strong class="tonu-ft-cat-name">${esc(c.name)}</strong>
                                        </div>
                                        <div class="tonu-ft-cat-type">
                                            ${c.type === 'income' ? '🟢 Receita' : '🔴 Despesa'}
                                        </div>
                                    </div>
                                </div>
                                <div class="tonu-ft-cat-actions">
                                    <button type="button" class="btn btn-ghost btn-icon-sm tonu-ft-cat-action-btn" data-cat-action="edit" data-cat-id="${esc(c.id)}" title="Editar">
                                        <i class="fas fa-edit"></i>
                                    </button>
                                    <button type="button" class="btn btn-danger btn-icon-sm tonu-ft-cat-action-btn" data-cat-action="delete" data-cat-id="${esc(c.id)}" title="Excluir">
                                        <i class="fas fa-trash"></i>
                                    </button>
                                </div>
                            </div>
                            `;
                        }).join('')}
                    </div>

                    <div class="tonu-ft-footer">
                        <button type="button" class="btn btn-secondary tonu-ft-footer-btn" data-cat-action="close">Fechar</button>
                    </div>
                </div>
            </div>
            `;

            document.body.insertAdjacentHTML('beforeend', modalHtml);
            this.currentUpdateCallback = onUpdatedCallback;

            const modalEl = document.getElementById('tonuCategoriesModal');
            if (modalEl) {
                modalEl.querySelectorAll('.tonu-ft-cat-icon-box[data-bg]').forEach(box => {
                    box.style.backgroundColor = box.dataset.bg || '#4338CA';
                });
                const catMap = new Map(cats.map(c => [String(c.id), c]));
                modalEl.addEventListener('click', (e) => {
                    if (e.target === modalEl) {
                        modalEl.remove();
                        return;
                    }
                    const btn = e.target.closest('[data-cat-action]');
                    if (!btn) return;
                    const action = btn.dataset.catAction;
                    if (action === 'close') {
                        modalEl.remove();
                    } else if (action === 'new') {
                        TonuCategoryManager.showEditModal(null, user.id);
                    } else if (action === 'edit') {
                        const c = catMap.get(String(btn.dataset.catId));
                        if (c) {
                            TonuCategoryManager.showEditModal(c.id, user.id, c.name || '', c.type || 'expense', c.icon || 'fa-tag', c.color || '#4338CA');
                        }
                    } else if (action === 'delete') {
                        const cid = btn.dataset.catId;
                        if (cid) TonuCategoryManager.deleteCategory(cid, user.id);
                    }
                });
            }
        }

        static showEditModal(id, userId, name = '', type = 'expense', icon = 'fa-tag', color = '#4338CA') {
            TonuCategoryManager.ensureModalStyles();
            let editModal = document.getElementById('categoryEditSubModal');
            if (editModal) editModal.remove();

            const isEdit = !!id;
            const instance = window.TonuCategoryManagerInstance;
            const esc = (s) => (typeof window.sanitizeString === 'function' ? window.sanitizeString(String(s || '')) : String(s || '').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));

            const modalHtml = `
            <div id="categoryEditSubModal" class="tonu-ft-overlay tonu-ft-overlay-sub">
                <div class="tonu-ft-card-sub">
                    <h3 class="tonu-ft-title-sub">
                        ${isEdit ? 'Editar Categoria' : 'Nova Categoria'}
                    </h3>

                    <div class="tonu-ft-form-stack">
                        <div>
                            <label class="tonu-ft-field-label" for="catEditName">Nome da Categoria</label>
                            <input type="text" id="catEditName" class="tonu-ft-input" value="${esc(name)}" placeholder="Ex: Delivery, Mercado, Lazer...">
                        </div>

                        <div>
                            <label class="tonu-ft-field-label" for="catEditType">Tipo</label>
                            <select id="catEditType" class="tonu-ft-input">
                                <option value="expense" ${type === 'expense' ? 'selected' : ''}>🔴 Despesa</option>
                                <option value="income" ${type === 'income' ? 'selected' : ''}>🟢 Receita</option>
                            </select>
                        </div>

                        <div>
                            <label class="tonu-ft-field-label-sp">Escolha a Cor</label>
                            <div class="tonu-ft-color-grid">
                                ${instance.colorList.map(c => `
                                    <span data-color="${esc(c)}" class="cat-color-choice ${c === color ? 'selected' : ''}"></span>
                                `).join('')}
                            </div>
                            <input type="hidden" id="catEditSelectedColor" value="${esc(color)}">
                        </div>

                        <div>
                            <label class="tonu-ft-field-label-sp">Escolha o Ícone</label>
                            <div class="tonu-ft-icon-grid">
                                ${instance.iconList.map(ic => `
                                    <button type="button" data-icon="${esc(ic)}" class="cat-icon-choice ${ic === icon ? 'selected' : ''}">
                                        <i class="fas ${esc(ic)}"></i>
                                    </button>
                                `).join('')}
                            </div>
                            <input type="hidden" id="catEditSelectedIcon" value="${esc(icon)}">
                        </div>
                    </div>

                    <div class="tonu-ft-sub-footer">
                        <button type="button" class="btn btn-secondary tonu-ft-footer-btn" data-subcat-action="cancel">Cancelar</button>
                        <button type="button" class="btn btn-primary tonu-ft-footer-btn" data-subcat-action="save">
                            <i class="fas fa-save"></i> Salvar
                        </button>
                    </div>
                </div>
            </div>
            `;

            document.body.insertAdjacentHTML('beforeend', modalHtml);
            const subModal = document.getElementById('categoryEditSubModal');
            if (subModal) {
                subModal.querySelectorAll('.cat-color-choice[data-color]').forEach(el => {
                    el.style.backgroundColor = el.dataset.color;
                });
                subModal.addEventListener('click', (e) => {
                    if (e.target === subModal) {
                        subModal.remove();
                        return;
                    }
                    const colorEl = e.target.closest('.cat-color-choice[data-color]');
                    if (colorEl) {
                        subModal.querySelectorAll('.cat-color-choice').forEach(el => el.classList.remove('selected'));
                        colorEl.classList.add('selected');
                        const hiddenColor = document.getElementById('catEditSelectedColor');
                        if (hiddenColor) hiddenColor.value = colorEl.dataset.color;
                        return;
                    }
                    const iconEl = e.target.closest('.cat-icon-choice[data-icon]');
                    if (iconEl) {
                        subModal.querySelectorAll('.cat-icon-choice').forEach(el => el.classList.remove('selected'));
                        iconEl.classList.add('selected');
                        const hiddenIcon = document.getElementById('catEditSelectedIcon');
                        if (hiddenIcon) hiddenIcon.value = iconEl.dataset.icon;
                        return;
                    }
                    const actionBtn = e.target.closest('[data-subcat-action]');
                    if (!actionBtn) return;
                    if (actionBtn.dataset.subcatAction === 'cancel') {
                        subModal.remove();
                    } else if (actionBtn.dataset.subcatAction === 'save') {
                        TonuCategoryManager.saveCategory(id || '', userId);
                    }
                });
            }
        }

        static async saveCategory(id, userId) {
            const name = document.getElementById('catEditName')?.value?.trim();
            const type = document.getElementById('catEditType')?.value || 'expense';
            const color = document.getElementById('catEditSelectedColor')?.value || '#4338CA';
            const icon = document.getElementById('catEditSelectedIcon')?.value || 'fa-tag';
            const budgetLimitInput = document.getElementById('catEditBudgetLimit');
            const limitVal = budgetLimitInput ? (parseFloat(budgetLimitInput.value) || 0) : 0;

            if (!name) {
                if (window.showToast) window.showToast('Digite um nome para a categoria.', 'warning');
                return;
            }

            try {
                let savedId = id;
                if (id) {
                    await window.supabaseClient
                        .from('categories')
                        .update({ name, type, color, icon })
                        .eq('id', id)
                        .eq('user_id', userId);
                } else {
                    const insertRes = await window.supabaseClient
                        .from('categories')
                        .insert([{ user_id: userId, name, type, color, icon }])
                        .select();
                    if (insertRes?.data && insertRes.data[0]) {
                        savedId = insertRes.data[0].id;
                    }
                }

                // Save or update budget limit if configured in this modal
                if (budgetLimitInput && window.TonuBudget) {
                    window.TonuBudget.setCategoryBudget(userId, savedId || name, limitVal, name);
                }

                if (window.showToast) {
                    window.showToast(`Categoria ${id ? 'atualizada' : 'criada'} com sucesso! 🎉`, 'success');
                }

                document.getElementById('categoryEditSubModal')?.remove();
                if (window.TonuCategoryManagerInstance) {
                    window.TonuCategoryManagerInstance.showManagerModal(window.TonuCategoryManagerInstance.currentUpdateCallback);
                }

                if (window.TonuCategoryManagerInstance?.currentUpdateCallback) {
                    window.TonuCategoryManagerInstance.currentUpdateCallback();
                }
            } catch (e) {
                console.error('❌ Erro ao salvar categoria:', e);
                if (window.showToast) window.showToast('Erro ao salvar categoria.', 'error');
            }
        }

        static async deleteCategory(id, userId) {
            if (!confirm('Excluir esta categoria?')) return;

            try {
                await window.supabaseClient
                    .from('categories')
                    .delete()
                    .eq('id', id)
                    .eq('user_id', userId);

                if (window.showToast) window.showToast('Categoria excluída! 🗑️', 'success');
                window.TonuCategoryManagerInstance.showManagerModal(window.TonuCategoryManagerInstance.currentUpdateCallback);

                if (window.TonuCategoryManagerInstance.currentUpdateCallback) {
                    window.TonuCategoryManagerInstance.currentUpdateCallback();
                }
            } catch (e) {
                console.error('❌ Erro ao deletar categoria:', e);
            }
        }
    }

    // ==========================================================================
    // 5. IMPORTADOR BANCÁRIO (TonuBankImporter)
    // ==========================================================================
    class TonuBankImporter {
        constructor() {
            this.parsedTransactions = [];
        }

        selectAndImportFile(onSuccessCallback) {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.csv, .ofx, .txt';
            input.style.display = 'none';

            input.onchange = async (e) => {
                const file = e.target.files[0];
                if (!file) return;

                const fileName = file.name.toLowerCase();
                const text = await file.text();

                if (fileName.endsWith('.ofx')) {
                    this.parseOFX(text);
                } else {
                    this.parseCSV(text);
                }

                if (this.parsedTransactions.length === 0) {
                    if (window.showToast) window.showToast('Nenhuma transação válida encontrada no arquivo.', 'warning');
                    return;
                }

                this.showImportPreviewModal(file.name, onSuccessCallback);
            };

            document.body.appendChild(input);
            input.click();
            setTimeout(() => input.remove(), 1000);
        }

        parseOFX(ofxText) {
            this.parsedTransactions = [];
            const regex = /<STMTTRN>([\s\S]*?)<\/STMTTRN>/gi;
            let match;

            while ((match = regex.exec(ofxText)) !== null) {
                const block = match[1];
                const dateMatch = /<DTPOSTED>(\d{4})(\d{2})(\d{2})/i.exec(block);
                const amountMatch = /<TRNAMT>([\d\.\-]+)/i.exec(block);
                const memoMatch = /<MEMO>(.*)/i.exec(block);
                const nameMatch = /<NAME>(.*)/i.exec(block);

                if (dateMatch && amountMatch) {
                    const date = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`;
                    const rawAmount = parseFloat(amountMatch[1].replace(',', '.'));
                    const description = (nameMatch ? nameMatch[1].trim() : (memoMatch ? memoMatch[1].trim() : 'Transação Importada'));

                    const isIncome = rawAmount > 0;
                    const amount = Math.abs(rawAmount);

                    this.parsedTransactions.push({
                        date: date,
                        description: this.cleanDescription(description),
                        amount: amount,
                        type: isIncome ? 'income' : 'expense',
                        selected: true
                    });
                }
            }
        }

        parseCSV(csvText) {
            this.parsedTransactions = [];
            const lines = csvText.split(/\r?\n/).filter(line => line.trim().length > 0);
            if (lines.length < 2) return;

            const firstLine = lines[0];
            const delimiter = firstLine.includes(';') ? ';' : ',';
            const headers = lines[0].split(delimiter).map(h => h.trim().toLowerCase().replace(/["']/g, ''));

            let dateIdx = headers.findIndex(h => h.includes('data') || h.includes('date'));
            let descIdx = headers.findIndex(h => h.includes('desc') || h.includes('título') || h.includes('historico') || h.includes('memo') || h.includes('estabelecimento'));
            let amountIdx = headers.findIndex(h => h.includes('valor') || h.includes('amount') || h.includes('val'));

            if (dateIdx === -1) dateIdx = 0;
            if (descIdx === -1) descIdx = 1;
            if (amountIdx === -1) amountIdx = 2;

            for (let i = 1; i < lines.length; i++) {
                const row = this.parseCSVLine(lines[i], delimiter);
                if (row.length <= Math.max(dateIdx, descIdx, amountIdx)) continue;

                let rawDate = row[dateIdx]?.trim().replace(/["']/g, '');
                let description = row[descIdx]?.trim().replace(/["']/g, '') || 'Lançamento Importado';
                let rawAmountStr = row[amountIdx]?.trim().replace(/["']|(?:BRL|USD|EUR|US\$|R\$|[€$\s])/gi, '');

                if (!rawDate || !rawAmountStr) continue;

                let formattedDate = rawDate;
                if (/^\d{2}\/\d{2}\/\d{4}$/.test(rawDate)) {
                    const parts = rawDate.split('/');
                    formattedDate = `${parts[2]}-${parts[1]}-${parts[0]}`;
                } else if (/^\d{4}-\d{2}-\d{2}/.test(rawDate)) {
                    formattedDate = rawDate.substring(0, 10);
                }

                let numAmount;
                if (rawAmountStr.includes(',') && rawAmountStr.includes('.')) {
                    rawAmountStr = rawAmountStr.replace(/\./g, '').replace(',', '.');
                } else if (rawAmountStr.includes(',')) {
                    rawAmountStr = rawAmountStr.replace(',', '.');
                }

                numAmount = parseFloat(rawAmountStr);
                if (isNaN(numAmount)) continue;

                const isIncome = numAmount > 0;
                const amount = Math.abs(numAmount);

                this.parsedTransactions.push({
                    date: formattedDate,
                    description: this.cleanDescription(description),
                    amount: amount,
                    type: isIncome ? 'income' : 'expense',
                    selected: true
                });
            }
        }

        parseCSVLine(text, delimiter) {
            const pattern = new RegExp(
                `(\\s*"((?:[^"]|"")*)"\\s*|\\s*([^"${delimiter}]*)\\s*)(${delimiter}|$)`,
                'g'
            );
            const matches = [];
            let match;
            while ((match = pattern.exec(text)) !== null) {
                let value = match[2] !== undefined ? match[2].replace(/""/g, '"') : match[3];
                matches.push(value);
                if (match[4] === '') break;
            }
            return matches;
        }

        cleanDescription(desc) {
            if (!desc) return 'Transação';
            return desc.replace(/[\n\r\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
        }

        showImportPreviewModal(fileName, onSuccessCallback) {
            TonuCategoryManager.ensureModalStyles();
            let modal = document.getElementById('importPreviewModal');
            if (modal) modal.remove();

            const total = this.parsedTransactions.length;
            const totalExpense = this.parsedTransactions.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0);
            const totalIncome = this.parsedTransactions.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0);
            const esc = (s) => (typeof window.sanitizeString === 'function' ? window.sanitizeString(String(s || '')) : String(s || '').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'));

            const modalHtml = `
            <div id="importPreviewModal" class="tonu-ft-overlay tonu-ft-overlay-import">
                <div class="tonu-ft-card-import">
                    <div class="tonu-ft-header-import">
                        <div>
                            <h3 class="tonu-ft-title-import">
                                <i class="fas fa-file-import tonu-ft-title-icon-import"></i> Importar Extrato Bancário
                            </h3>
                            <p class="tonu-ft-subtitle-import">Arquivo: <strong>${esc(fileName)}</strong> (${total} transações identificadas)</p>
                        </div>
                        <button type="button" data-import-action="close" class="tonu-ft-close-import" aria-label="Fechar">&times;</button>
                    </div>

                    <div class="tonu-ft-summary-import">
                        <span class="tonu-ft-in-badge"><i class="fas fa-arrow-down"></i> Entradas: ${formatMoney(totalIncome)}</span>
                        <span class="tonu-ft-out-badge"><i class="fas fa-arrow-up"></i> Saídas: ${formatMoney(totalExpense)}</span>
                    </div>

                    <div class="tonu-ft-import-body">
                        <div class="tonu-ft-import-select-row">
                            <label class="tonu-ft-import-select-label">
                                <input type="checkbox" id="selectAllImports" checked>
                                <strong>Selecionar todas</strong>
                            </label>
                        </div>
                        <div id="importListContainer" class="tonu-ft-import-list">
                            ${this.parsedTransactions.map((t, idx) => `
                                <div class="tonu-ft-import-item">
                                    <input type="checkbox" data-idx="${idx}" ${t.selected ? 'checked' : ''}>
                                    <div class="tonu-ft-import-item-info">
                                        <div class="tonu-ft-import-item-desc">${esc(t.description)}</div>
                                        <div class="tonu-ft-import-item-date">${esc(t.date)}</div>
                                    </div>
                                    <div class="tonu-ft-import-item-amt" data-amt-type="${t.type === 'income' ? 'income' : 'expense'}">
                                        ${t.type === 'income' ? '+' : '-'} ${formatMoney(t.amount)}
                                    </div>
                                </div>
                            `).join('')}
                        </div>
                    </div>

                    <div class="tonu-ft-import-footer">
                        <button type="button" class="btn btn-outline btn-sm" data-import-action="close">Cancelar</button>
                        <button type="button" class="btn btn-primary btn-sm" id="btnConfirmImport" data-import-action="confirm">
                            <i class="fas fa-check"></i> Confirmar e Salvar Transações
                        </button>
                    </div>
                </div>
            </div>
            `;

            document.body.insertAdjacentHTML('beforeend', modalHtml);
            this.currentSuccessCallback = onSuccessCallback;

            const importModal = document.getElementById('importPreviewModal');
            if (importModal) {
                importModal.querySelectorAll('.tonu-ft-import-item-amt').forEach(el => {
                    el.style.color = el.dataset.amtType === 'income' ? '#00b894' : '#ff7675';
                });
                importModal.querySelector('#selectAllImports')?.addEventListener('change', (e) => {
                    TonuBankImporter.toggleSelectAll(Boolean(e.target.checked));
                });
                importModal.querySelector('#importListContainer')?.addEventListener('change', (e) => {
                    const cb = e.target.closest('input[type="checkbox"][data-idx]');
                    if (cb) {
                        TonuBankImporter.toggleItem(parseInt(cb.dataset.idx, 10), Boolean(cb.checked));
                    }
                });
                importModal.addEventListener('click', (e) => {
                    if (e.target === importModal) {
                        importModal.remove();
                        return;
                    }
                    const btn = e.target.closest('[data-import-action]');
                    if (!btn) return;
                    if (btn.dataset.importAction === 'close') {
                        importModal.remove();
                    } else if (btn.dataset.importAction === 'confirm') {
                        TonuBankImporter.executeImport();
                    }
                });
            }
        }

        static toggleSelectAll(checked) {
            const checkboxes = document.querySelectorAll('#importListContainer input[type="checkbox"]');
            checkboxes.forEach(cb => {
                cb.checked = checked;
                const idx = parseInt(cb.getAttribute('data-idx'), 10);
                if (window.TonuBankImporterInstance.parsedTransactions[idx]) {
                    window.TonuBankImporterInstance.parsedTransactions[idx].selected = checked;
                }
            });
        }

        static toggleItem(idx, checked) {
            if (window.TonuBankImporterInstance.parsedTransactions[idx]) {
                window.TonuBankImporterInstance.parsedTransactions[idx].selected = checked;
            }
        }

        static async executeImport() {
            const instance = window.TonuBankImporterInstance;
            const toImport = instance.parsedTransactions.filter(t => t.selected);

            if (toImport.length === 0) {
                if (window.showToast) window.showToast('Nenhuma transação selecionada para importação.', 'warning');
                return;
            }

            const btn = document.getElementById('btnConfirmImport');
            if (btn) {
                btn.disabled = true;
                btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Importando...';
            }

            try {
                const { data: { user } } = await window.supabaseClient.auth.getUser();
                if (!user) throw new Error('Usuário não autenticado.');

                let defaultCatId = null;
                const { data: cats } = await window.supabaseClient
                    .from('categories')
                    .select('id')
                    .eq('user_id', user.id)
                    .limit(1);

                if (cats && cats.length > 0) {
                    defaultCatId = cats[0].id;
                }

                const records = toImport.map(t => ({
                    user_id: user.id,
                    description: t.description,
                    amount: t.amount,
                    type: t.type,
                    date: t.date,
                    paid: true,
                    category_id: defaultCatId
                }));

                const { error } = await window.supabaseClient
                    .from('transactions')
                    .insert(records);

                if (error) throw error;

                if (window.showToast) {
                    window.showToast(`🎉 ${toImport.length} transações importadas com sucesso!`, 'success');
                }

                const modal = document.getElementById('importPreviewModal');
                if (modal) modal.remove();

                if (instance.currentSuccessCallback) {
                    instance.currentSuccessCallback();
                } else if (window.loadTransactions) {
                    window.loadTransactions();
                }

            } catch (err) {
                console.error('❌ Erro na importação:', err);
                if (window.showToast) window.showToast('Erro ao salvar transações importadas.', 'error');
                if (btn) {
                    btn.disabled = false;
                    btn.innerHTML = '<i class="fas fa-check"></i> Tentar Novamente';
                }
            }
        }
    }

    // ==========================================================================
    // 6. BACKUP INTEGRAL JSON (TonuBackup)
    // ==========================================================================
    class TonuBackupManager {
        _normalizeReserveData(raw) {
            if (!raw || typeof raw !== 'object') return null;
            const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
            const bal = round2(Math.max(0, Number(raw.balance) || 0));
            const hist = Array.isArray(raw.history) ? raw.history.slice(0, 120).map((h, i) => ({
                id: String(h?.id || ('res-' + i + '-' + Date.now())),
                type: (h?.type === 'deposit' || h?.type === 'withdraw' || h?.type === 'adjust') ? h.type : 'adjust',
                amount: round2(Math.max(0, Number(h?.amount) || 0)),
                previousBalance: round2(Math.max(0, Number(h?.previousBalance) || 0)),
                newBalance: round2(Math.max(0, Number(h?.newBalance) || 0)),
                monthKey: String(h?.monthKey || (h?.date ? String(h.date).slice(0, 7) : '')).slice(0, 7),
                date: String(h?.date || new Date().toISOString().slice(0, 10)).slice(0, 10),
                note: String(h?.note || '').trim().slice(0, 120),
                createdAt: String(h?.createdAt || new Date().toISOString())
            })) : [];
            return {
                balance: bal,
                updatedAt: raw.updatedAt ? String(raw.updatedAt) : new Date().toISOString(),
                history: hist
            };
        }

        _resolveReserveForExport(user, profileData) {
            const profileRes = this._normalizeReserveData(profileData?.reserve_data);
            const localRes = (window.TonuReserve && typeof window.TonuReserve.getState === 'function')
                ? this._normalizeReserveData(window.TonuReserve.getState(user.id))
                : (() => {
                    try {
                        const raw = localStorage.getItem('tonu_reserve_cash_' + user.id);
                        return raw ? this._normalizeReserveData(JSON.parse(raw)) : null;
                    } catch (_) {
                        return null;
                    }
                })();
            const authRes = this._normalizeReserveData(user?.user_metadata?.tonu_reserve_data);
            const candidates = [profileRes, localRes, authRes].filter(Boolean);
            if (candidates.length === 0) return null;
            candidates.sort((a, b) => {
                const ta = Date.parse(a.updatedAt || '') || 0;
                const tb = Date.parse(b.updatedAt || '') || 0;
                if (tb !== ta) return tb - ta;
                return (b.balance || 0) - (a.balance || 0);
            });
            return candidates[0];
        }

        async exportFullJsonBackup() {
            try {
                if (window.showToast) window.showToast('Gerando backup completo dos dados...', 'info');

                const { data: { user } } = await window.supabaseClient.auth.getUser();
                if (!user) throw new Error('Usuário não autenticado');

                const safeQuery = async (table, col = 'user_id', single = false) => {
                    try {
                        const q = window.supabaseClient.from(table).select('*').eq(col, user.id);
                        const res = single ? await q.maybeSingle() : await q;
                        if (res && res.error) return null;
                        return res ? res.data : null;
                    } catch (_) {
                        return null;
                    }
                };

                const [
                    profileRes,
                    categoriesRes,
                    transactionsRes,
                    goalsRes,
                    investmentsRes,
                    dividends,
                    corporateEvents,
                    monthlyBudgets
                ] = await Promise.all([
                    window.supabaseClient.from('profiles').select('*').eq('id', user.id).maybeSingle(),
                    window.supabaseClient.from('categories').select('*').eq('user_id', user.id),
                    window.supabaseClient.from('transactions').select('*').eq('user_id', user.id),
                    window.supabaseClient.from('goals').select('*').eq('user_id', user.id),
                    window.supabaseClient.from('investments').select('*').eq('user_id', user.id),
                    safeQuery('dividends'),
                    safeQuery('corporate_events'),
                    safeQuery('monthly_budgets')
                ]);

                if (transactionsRes.error) throw transactionsRes.error;
                if (goalsRes.error) throw goalsRes.error;

                const allTransactions = transactionsRes.data || [];
                const regularTransactions = allTransactions.filter(t => !t || !t.is_bill);
                const bills = allTransactions.filter(t => t && t.is_bill === true);

                let parsedBudgets = {};
                let parsedBudgetNameMap = {};
                let parsedBudgetThreshold = 80;
                try {
                    parsedBudgets = JSON.parse(localStorage.getItem('tonu_budget_limits_' + user.id) || '{}');
                } catch (_) {
                    parsedBudgets = {};
                }
                try {
                    parsedBudgetNameMap = JSON.parse(localStorage.getItem('tonu_budget_namemap_' + user.id) || '{}');
                } catch (_) {
                    parsedBudgetNameMap = {};
                }
                try {
                    const thr = parseFloat(localStorage.getItem('tonu_budget_threshold_' + user.id));
                    if (!isNaN(thr)) parsedBudgetThreshold = thr;
                } catch (_) {}

                const resolvedReserve = this._resolveReserveForExport(user, profileRes?.data || null);
                const exportedProfile = profileRes?.data
                    ? { ...profileRes.data, ...(resolvedReserve ? { reserve_data: resolvedReserve } : {}) }
                    : (resolvedReserve ? { id: user.id, reserve_data: resolvedReserve } : null);

                const backupData = {
                    version: '2.2.0',
                    appName: 'TonuControle',
                    exportedAt: new Date().toISOString(),
                    user: {
                        id: user.id,
                        email: user.email
                    },
                    profile: exportedProfile,
                    reserve_data: resolvedReserve,
                    budgets: parsedBudgets,
                    budget_namemap: parsedBudgetNameMap,
                    budget_threshold: parsedBudgetThreshold,
                    categories: categoriesRes?.data || [],
                    transactions: regularTransactions,
                    bills: bills,
                    goals: goalsRes?.data || [],
                    investments: investmentsRes?.data || [],
                    dividends: dividends || [],
                    corporate_events: corporateEvents || [],
                    monthly_budgets: monthlyBudgets || []
                };

                const jsonStr = JSON.stringify(backupData, null, 2);
                const blob = new Blob([jsonStr], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                const dateStr = new Date().toISOString().split('T')[0];
                a.href = url;
                a.download = `tonucontrole-backup-${dateStr}.json`;
                document.body.appendChild(a);
                a.click();
                setTimeout(() => {
                    a.remove();
                    URL.revokeObjectURL(url);
                }, 1000);

                if (window.showToast) {
                    window.showToast('Backup JSON exportado com sucesso! 📦', 'success');
                }
            } catch (err) {
                console.error('❌ Erro ao exportar backup:', err);
                if (window.showToast) window.showToast('Erro ao exportar backup.', 'error');
            }
        }

        exportFullBackup() {
            return this.exportFullJsonBackup();
        }

        selectAndRestoreBackup(onSuccessCallback) {
            return this.importFullJsonBackup(onSuccessCallback);
        }

        async restoreFromJson(data, onSuccessCallback) {
            try {
                if (!data || data.appName !== 'TonuControle') {
                    throw new Error('Arquivo de backup inválido. O arquivo deve ser gerado pelo TonuControle.');
                }

                const countTx = (data.transactions || []).length;
                const countBills = (data.bills || []).length;
                const countGoals = (data.goals || []).length;
                const countInv = (data.investments || []).length;
                const reservePayload = this._normalizeReserveData(data.reserve_data || data.profile?.reserve_data);

                const confirmMsg =
                    `Deseja restaurar este backup?\n\n` +
                    `• ${countTx} Transações\n` +
                    `• ${countBills} Contas\n` +
                    `• ${countGoals} Metas` +
                    (countInv > 0 ? `\n• ${countInv} Investimentos` : '') +
                    (reservePayload ? `\n• Caixa Reserva: ${formatMoney(reservePayload.balance)}` : '') +
                    `\n\nData do backup: ${data.exportedAt ? new Date(data.exportedAt).toLocaleDateString() : 'N/A'}`;

                const confirmed = typeof window.TonuConfirm === 'function'
                    ? await window.TonuConfirm({
                        title: 'Restaurar backup',
                        message: confirmMsg,
                        confirmText: 'Restaurar'
                    })
                    : false;

                if (!confirmed) return false;

                if (window.showToast) window.showToast('Restaurando dados...', 'info');

                let userId = null;
                if (window.supabaseClient && window.supabaseClient.auth) {
                    try {
                        const { data: authData } = await window.supabaseClient.auth.getUser();
                        userId = authData?.user?.id;
                    } catch {}
                }
                if (!userId && window.currentUser) {
                    userId = window.currentUser.id;
                }

                const restoreWarnings = [];
                const normText = (v) => String(v || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
                const normDate = (v) => String(v || '').trim().slice(0, 10);
                const normCents = (v) => Math.round((Number(v) || 0) * 100);
                const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

                const categoryIdMap = new Map();
                const catById = new Map();
                const catByKey = new Map();

                if (window.supabaseClient && userId) {
                    const safeFetchUserRows = async (table) => {
                        try {
                            const { data: rows, error } = await window.supabaseClient
                                .from(table)
                                .select('*')
                                .eq('user_id', userId);
                            return (!error && Array.isArray(rows)) ? rows : [];
                        } catch (_) {
                            return [];
                        }
                    };

                    // 1. Categorias: reutiliza/atualiza existentes e mapeia IDs antigos -> novos UUIDs
                    const existingCats = await safeFetchUserRows('categories');
                    existingCats.forEach((c) => {
                        if (!c || !c.id) return;
                        catById.set(String(c.id), c);
                        const k = `${normText(c.name)}|${c.type || 'expense'}`;
                        if (!catByKey.has(k)) catByKey.set(k, c);
                    });

                    if (Array.isArray(data.categories) && data.categories.length > 0) {
                        for (const oldCat of data.categories) {
                            if (!oldCat || !oldCat.name) continue;
                            const oldId = oldCat.id ? String(oldCat.id) : null;
                            const catKey = `${normText(oldCat.name)}|${oldCat.type || 'expense'}`;
                            const { id: _cid, user_id: _cuid, created_at: _ccreated, ...catFields } = oldCat;
                            const existing = (oldId && catById.get(oldId)) || catByKey.get(catKey) || null;

                            if (existing) {
                                const { error: updErr } = await window.supabaseClient
                                    .from('categories')
                                    .update(catFields)
                                    .eq('id', existing.id)
                                    .eq('user_id', userId);
                                if (updErr) restoreWarnings.push(`Categoria "${oldCat.name}": ${updErr.message}`);
                                if (oldId) categoryIdMap.set(oldId, existing.id);
                            } else {
                                const { data: insertedCat, error: insErr } = await window.supabaseClient
                                    .from('categories')
                                    .insert({ ...catFields, user_id: userId })
                                    .select('*')
                                    .single();
                                if (insErr) {
                                    restoreWarnings.push(`Categoria "${oldCat.name}": ${insErr.message}`);
                                } else if (insertedCat?.id) {
                                    if (oldId) categoryIdMap.set(oldId, insertedCat.id);
                                    catById.set(String(insertedCat.id), insertedCat);
                                    catByKey.set(catKey, insertedCat);
                                }
                            }
                        }
                    }

                    // 2. Transações e Contas: reescreve category_id e faz update se já existir (sem duplicar)
                    const txCombined = [];
                    if (Array.isArray(data.transactions) && data.transactions.length > 0) {
                        data.transactions.forEach((t) => txCombined.push({ ...t }));
                    }
                    if (Array.isArray(data.bills) && data.bills.length > 0) {
                        data.bills.forEach((b) => txCombined.push({ ...b, is_bill: true }));
                    }

                    if (txCombined.length > 0) {
                        const existingTxs = await safeFetchUserRows('transactions');
                        const txById = new Map();
                        const txByKey = new Map();
                        const makeTxKey = (item) => [
                            item.type || 'expense',
                            normCents(item.amount),
                            normDate(item.date),
                            normDate(item.due_date),
                            normText(item.description),
                            item.is_bill ? '1' : '0',
                            Number(item.current_installment || 0),
                            Number(item.installments || 0)
                        ].join('|');

                        existingTxs.forEach((t) => {
                            if (!t) return;
                            if (t.id) txById.set(String(t.id), t);
                            const k = makeTxKey(t);
                            if (!txByKey.has(k)) txByKey.set(k, t);
                        });

                        const txsToInsert = [];
                        for (const rawTx of txCombined) {
                            if (!rawTx) continue;
                            const oldId = rawTx.id ? String(rawTx.id) : null;
                            const { id: _tid, user_id: _tuid, categories: joinedCat, ...txFields } = rawTx;

                            if (txFields.category_id !== undefined && txFields.category_id !== null && txFields.category_id !== '') {
                                const oldCatId = String(txFields.category_id);
                                if (categoryIdMap.has(oldCatId)) {
                                    txFields.category_id = categoryIdMap.get(oldCatId);
                                } else if (!catById.has(oldCatId)) {
                                    const fallbackName = joinedCat?.name || txFields.category || '';
                                    const matchedCat = fallbackName
                                        ? catByKey.get(`${normText(fallbackName)}|${txFields.type || 'expense'}`)
                                        : null;
                                    txFields.category_id = matchedCat ? matchedCat.id : null;
                                }
                            }

                            const txKey = makeTxKey(txFields);
                            const existing = (oldId && txById.get(oldId)) || txByKey.get(txKey) || null;

                            if (existing) {
                                const { created_at: _tcreated, ...updateFields } = txFields;
                                const { error: updErr } = await window.supabaseClient
                                    .from('transactions')
                                    .update({ ...updateFields, user_id: userId })
                                    .eq('id', existing.id)
                                    .eq('user_id', userId);
                                if (updErr) restoreWarnings.push(`Transação "${txFields.description || existing.id}": ${updErr.message}`);
                            } else {
                                const insertRow = { ...txFields, user_id: userId };
                                txsToInsert.push(insertRow);
                                txByKey.set(txKey, insertRow);
                            }
                        }

                        if (txsToInsert.length > 0) {
                            const { error } = await window.supabaseClient.from('transactions').insert(txsToInsert);
                            if (error) throw new Error('Falha ao restaurar transações/contas: ' + error.message);
                        }
                    }

                    // 3. Investimentos: update se já existir, insert se novo
                    if (Array.isArray(data.investments) && data.investments.length > 0) {
                        const existingInvs = await safeFetchUserRows('investments');
                        const invById = new Map();
                        const invByKey = new Map();
                        const makeInvKey = (inv) => [
                            normText(inv.ticker),
                            normText(inv.type),
                            normText(inv.operation),
                            normDate(inv.date),
                            Number(inv.quantity || 0),
                            normCents(inv.price)
                        ].join('|');

                        existingInvs.forEach((inv) => {
                            if (!inv) return;
                            if (inv.id) invById.set(String(inv.id), inv);
                            const k = makeInvKey(inv);
                            if (!invByKey.has(k)) invByKey.set(k, inv);
                        });

                        const invToInsert = [];
                        for (const rawInv of data.investments) {
                            if (!rawInv) continue;
                            const oldId = rawInv.id ? String(rawInv.id) : null;
                            const { id: _iid, user_id: _iuid, ...invFields } = rawInv;
                            const invKey = makeInvKey(invFields);
                            const existing = (oldId && invById.get(oldId)) || invByKey.get(invKey) || null;

                            if (existing) {
                                const { created_at: _icreated, ...updateFields } = invFields;
                                const { error: updErr } = await window.supabaseClient
                                    .from('investments')
                                    .update({ ...updateFields, user_id: userId })
                                    .eq('id', existing.id)
                                    .eq('user_id', userId);
                                if (updErr) restoreWarnings.push(`Investimento "${invFields.ticker || ''}": ${updErr.message}`);
                            } else {
                                const insertRow = { ...invFields, user_id: userId };
                                invToInsert.push(insertRow);
                                invByKey.set(invKey, insertRow);
                            }
                        }

                        if (invToInsert.length > 0) {
                            const { error } = await window.supabaseClient.from('investments').insert(invToInsert);
                            if (error) restoreWarnings.push('Investimentos: ' + error.message);
                        }
                    }

                    // 4. Proventos: update se já existir, insert se novo
                    if (Array.isArray(data.dividends) && data.dividends.length > 0) {
                        const existingDivs = await safeFetchUserRows('dividends');
                        const divById = new Map();
                        const divByKey = new Map();
                        const makeDivKey = (d) => [
                            normText(d.ticker),
                            normText(d.type),
                            normDate(d.payment_date || d.date),
                            normCents(d.total_value ?? d.net_value)
                        ].join('|');

                        existingDivs.forEach((d) => {
                            if (!d) return;
                            if (d.id) divById.set(String(d.id), d);
                            const k = makeDivKey(d);
                            if (!divByKey.has(k)) divByKey.set(k, d);
                        });

                        const divToInsert = [];
                        for (const rawDiv of data.dividends) {
                            if (!rawDiv) continue;
                            const oldId = rawDiv.id ? String(rawDiv.id) : null;
                            const { id: _did, user_id: _duid, ...divFields } = rawDiv;
                            const divKey = makeDivKey(divFields);
                            const existing = (oldId && divById.get(oldId)) || divByKey.get(divKey) || null;

                            if (existing) {
                                const { created_at: _dcreated, ...updateFields } = divFields;
                                const { error: updErr } = await window.supabaseClient
                                    .from('dividends')
                                    .update({ ...updateFields, user_id: userId })
                                    .eq('id', existing.id)
                                    .eq('user_id', userId);
                                if (updErr) restoreWarnings.push(`Provento "${divFields.ticker || ''}": ${updErr.message}`);
                            } else {
                                const insertRow = { ...divFields, user_id: userId };
                                divToInsert.push(insertRow);
                                divByKey.set(divKey, insertRow);
                            }
                        }

                        if (divToInsert.length > 0) {
                            const { error } = await window.supabaseClient.from('dividends').insert(divToInsert);
                            if (error) restoreWarnings.push('Proventos: ' + error.message);
                        }
                    }

                    // 5. Eventos corporativos: update se já existir, insert se novo
                    if (Array.isArray(data.corporate_events) && data.corporate_events.length > 0) {
                        const existingEvs = await safeFetchUserRows('corporate_events');
                        const evById = new Map();
                        const evByKey = new Map();
                        const makeEvKey = (ev) => [
                            normText(ev.ticker),
                            normText(ev.event_type || ev.type),
                            normDate(ev.event_date || ev.date)
                        ].join('|');

                        existingEvs.forEach((ev) => {
                            if (!ev) return;
                            if (ev.id) evById.set(String(ev.id), ev);
                            const k = makeEvKey(ev);
                            if (!evByKey.has(k)) evByKey.set(k, ev);
                        });

                        const evToInsert = [];
                        for (const rawEv of data.corporate_events) {
                            if (!rawEv) continue;
                            const oldId = rawEv.id ? String(rawEv.id) : null;
                            const { id: _eid, user_id: _euid, ...evFields } = rawEv;
                            const evKey = makeEvKey(evFields);
                            const existing = (oldId && evById.get(oldId)) || evByKey.get(evKey) || null;

                            if (existing) {
                                const { created_at: _ecreated, ...updateFields } = evFields;
                                const { error: updErr } = await window.supabaseClient
                                    .from('corporate_events')
                                    .update({ ...updateFields, user_id: userId })
                                    .eq('id', existing.id)
                                    .eq('user_id', userId);
                                if (updErr) restoreWarnings.push(`Evento "${evFields.ticker || ''}": ${updErr.message}`);
                            } else {
                                const insertRow = { ...evFields, user_id: userId };
                                evToInsert.push(insertRow);
                                evByKey.set(evKey, insertRow);
                            }
                        }

                        if (evToInsert.length > 0) {
                            const { error } = await window.supabaseClient.from('corporate_events').insert(evToInsert);
                            if (error) restoreWarnings.push('Eventos corporativos: ' + error.message);
                        }
                    }

                    // 6. Orçamentos mensais: remapeia category_id e faz update se já existir
                    if (Array.isArray(data.monthly_budgets) && data.monthly_budgets.length > 0) {
                        const existingMbs = await safeFetchUserRows('monthly_budgets');
                        const mbById = new Map();
                        const mbByKey = new Map();
                        const makeMbKey = (mb) => `${String(mb.month || mb.month_key || '')}|${String(mb.category_id || '')}`;

                        existingMbs.forEach((mb) => {
                            if (!mb) return;
                            if (mb.id) mbById.set(String(mb.id), mb);
                            const k = makeMbKey(mb);
                            if (!mbByKey.has(k)) mbByKey.set(k, mb);
                        });

                        const mbToInsert = [];
                        for (const rawMb of data.monthly_budgets) {
                            if (!rawMb) continue;
                            const oldId = rawMb.id ? String(rawMb.id) : null;
                            const { id: _mid, user_id: _muid, ...mbFields } = rawMb;
                            if (mbFields.category_id !== undefined && mbFields.category_id !== null && mbFields.category_id !== '') {
                                const oldMbCatId = String(mbFields.category_id);
                                if (categoryIdMap.has(oldMbCatId)) {
                                    mbFields.category_id = categoryIdMap.get(oldMbCatId);
                                } else if (!catById.has(oldMbCatId)) {
                                    mbFields.category_id = null;
                                }
                            }
                            const mbKey = makeMbKey(mbFields);
                            const existing = (oldId && mbById.get(oldId)) || mbByKey.get(mbKey) || null;

                            if (existing) {
                                const { created_at: _mcreated, ...updateFields } = mbFields;
                                const { error: updErr } = await window.supabaseClient
                                    .from('monthly_budgets')
                                    .update({ ...updateFields, user_id: userId })
                                    .eq('id', existing.id)
                                    .eq('user_id', userId);
                                if (updErr) restoreWarnings.push(`Orçamento mensal: ${updErr.message}`);
                            } else {
                                const insertRow = { ...mbFields, user_id: userId };
                                mbToInsert.push(insertRow);
                                mbByKey.set(mbKey, insertRow);
                            }
                        }

                        if (mbToInsert.length > 0) {
                            const { error } = await window.supabaseClient.from('monthly_budgets').insert(mbToInsert);
                            if (error) restoreWarnings.push('Orçamentos mensais: ' + error.message);
                        }
                    }

                    // 7. Metas: update se já existir (sem violar trigger V3 de current_amount), insert se nova
                    if (Array.isArray(data.goals) && data.goals.length > 0) {
                        const existingGoals = await safeFetchUserRows('goals');
                        const goalById = new Map();
                        const goalByKey = new Map();
                        const makeGoalKey = (g) => `${normText(g.title || g.name)}|${g.type || 'financial'}|${g.target_year || ''}`;

                        existingGoals.forEach((g) => {
                            if (!g) return;
                            if (g.id) goalById.set(String(g.id), g);
                            const k = makeGoalKey(g);
                            if (!goalByKey.has(k)) goalByKey.set(k, g);
                        });

                        for (const g of data.goals) {
                            if (!g) continue;
                            const oldId = g.id ? String(g.id) : null;
                            const { id: _gid, user_id: _guid, ...rest } = g;
                            const goalType = rest.type || 'financial';
                            const initialAmt = round2(Math.max(0, Number(rest.current_amount || 0)));
                            const gKey = makeGoalKey({ ...rest, type: goalType });
                            const existingGoal = (oldId && goalById.get(oldId)) || goalByKey.get(gKey) || null;

                            if (existingGoal) {
                                if (goalType === 'financial') {
                                    const { current_amount: _ca, completed: _comp, created_at: _gcreated, ...safeMetaUpdates } = rest;
                                    const { error: updErr } = await window.supabaseClient
                                        .from('goals')
                                        .update({ ...safeMetaUpdates, type: 'financial', user_id: userId })
                                        .eq('id', existingGoal.id)
                                        .eq('user_id', userId);
                                    if (updErr) {
                                        restoreWarnings.push(`Meta "${rest.title || ''}": ${updErr.message}`);
                                        continue;
                                    }
                                    const currentExistingAmt = round2(Math.max(0, Number(existingGoal.current_amount || 0)));
                                    const deltaAmt = round2(initialAmt - currentExistingAmt);
                                    if (deltaAmt > 0) {
                                        const movementId = (typeof crypto !== 'undefined' && crypto.randomUUID)
                                            ? crypto.randomUUID()
                                            : 'restore-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
                                        const { error: rpcErr } = await window.supabaseClient.rpc('register_goal_deposit', {
                                            p_movement_id: movementId,
                                            p_goal_id: existingGoal.id,
                                            p_amount: deltaAmt,
                                            p_deposit_date: new Date().toISOString().split('T')[0],
                                            p_source: 'manual',
                                            p_note: 'Restauração de backup'
                                        });
                                        if (rpcErr) {
                                            restoreWarnings.push(`Saldo da meta "${rest.title || ''}": ${rpcErr.message}`);
                                        }
                                    }
                                } else {
                                    const { created_at: _gcreated, ...nonFinUpdates } = rest;
                                    const { error: updErr } = await window.supabaseClient
                                        .from('goals')
                                        .update({ ...nonFinUpdates, type: goalType, user_id: userId })
                                        .eq('id', existingGoal.id)
                                        .eq('user_id', userId);
                                    if (updErr) restoreWarnings.push(`Meta "${rest.title || ''}": ${updErr.message}`);
                                }
                            } else if (goalType === 'financial' && initialAmt > 0) {
                                const payload = {
                                    ...rest,
                                    type: 'financial',
                                    user_id: userId,
                                    current_amount: 0,
                                    completed: false
                                };
                                const { data: insertedGoal, error: insErr } = await window.supabaseClient
                                    .from('goals')
                                    .insert(payload)
                                    .select('*')
                                    .single();
                                if (insErr) {
                                    restoreWarnings.push(`Meta "${rest.title || ''}": ${insErr.message}`);
                                    continue;
                                }
                                if (insertedGoal?.id) {
                                    goalById.set(String(insertedGoal.id), insertedGoal);
                                    goalByKey.set(gKey, insertedGoal);
                                    const movementId = (typeof crypto !== 'undefined' && crypto.randomUUID)
                                        ? crypto.randomUUID()
                                        : 'restore-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
                                    const { error: rpcErr } = await window.supabaseClient.rpc('register_goal_deposit', {
                                        p_movement_id: movementId,
                                        p_goal_id: insertedGoal.id,
                                        p_amount: initialAmt,
                                        p_deposit_date: new Date().toISOString().split('T')[0],
                                        p_source: 'manual',
                                        p_note: 'Restauração de backup'
                                    });
                                    if (rpcErr) {
                                        const { error: updErr } = await window.supabaseClient
                                            .from('goals')
                                            .update({ current_amount: initialAmt, completed: !!rest.completed })
                                            .eq('id', insertedGoal.id);
                                        if (updErr) restoreWarnings.push(`Saldo da meta "${rest.title || ''}": ${updErr.message}`);
                                    } else {
                                        insertedGoal.current_amount = initialAmt;
                                    }
                                }
                            } else {
                                const { data: insertedGoal, error: insErr } = await window.supabaseClient
                                    .from('goals')
                                    .insert({ ...rest, type: goalType, user_id: userId })
                                    .select('*')
                                    .single();
                                if (insErr) {
                                    restoreWarnings.push(`Meta "${rest.title || ''}": ${insErr.message}`);
                                } else if (insertedGoal?.id) {
                                    goalById.set(String(insertedGoal.id), insertedGoal);
                                    goalByKey.set(gKey, insertedGoal);
                                }
                            }
                        }
                    }

                    // 8. Caixa Reserva (profiles.reserve_data + Auth metadata + cache local)
                    if (reservePayload) {
                        try {
                            localStorage.setItem('tonu_reserve_cash_' + userId, JSON.stringify(reservePayload));
                        } catch (_) {}

                        try {
                            const { data: profUpd, error: profErr } = await window.supabaseClient
                                .from('profiles')
                                .update({ reserve_data: reservePayload })
                                .eq('id', userId)
                                .select('id');

                            if (profErr) {
                                const msg = String(profErr.message || '');
                                const code = String(profErr.code || '');
                                if (code !== '42703' && code !== 'PGRST204' && !msg.includes('reserve_data')) {
                                    restoreWarnings.push('Caixa Reserva (perfil): ' + profErr.message);
                                }
                            } else if (!Array.isArray(profUpd) || profUpd.length === 0) {
                                const fallbackName = data.profile?.full_name || 'Usuário';
                                const { error: profInsErr } = await window.supabaseClient
                                    .from('profiles')
                                    .insert([{
                                        id: userId,
                                        full_name: fallbackName,
                                        currency: data.profile?.currency || 'BRL',
                                        reserve_data: reservePayload
                                    }]);
                                if (profInsErr) restoreWarnings.push('Caixa Reserva (novo perfil): ' + profInsErr.message);
                            }
                        } catch (resDbErr) {
                            restoreWarnings.push('Caixa Reserva: ' + (resDbErr?.message || String(resDbErr)));
                        }

                        if (window.supabaseClient.auth && typeof window.supabaseClient.auth.updateUser === 'function') {
                            try {
                                await window.supabaseClient.auth.updateUser({
                                    data: {
                                        tonu_reserve_data: {
                                            balance: reservePayload.balance,
                                            updatedAt: reservePayload.updatedAt,
                                            history: (reservePayload.history || []).slice(0, 20)
                                        }
                                    }
                                });
                            } catch (_) {}
                        }

                        if (window.TonuReserve && typeof window.TonuReserve.saveState === 'function') {
                            try {
                                window.TonuReserve.saveState(reservePayload, userId, { skipCloud: true });
                            } catch (_) {}
                        }
                    }
                }

                // 9. Limites de orçamento locais (remapeia chaves de categorias antigas -> novas)
                if (data.budgets && typeof data.budgets === 'object' && userId) {
                    const remappedBudgets = {};
                    Object.entries(data.budgets).forEach(([k, v]) => {
                        const nextKey = categoryIdMap.has(String(k)) ? categoryIdMap.get(String(k)) : k;
                        remappedBudgets[nextKey] = v;
                    });
                    localStorage.setItem('tonu_budget_limits_' + userId, JSON.stringify(remappedBudgets));
                }
                if (data.budget_namemap && typeof data.budget_namemap === 'object' && userId) {
                    const remappedMap = {};
                    Object.entries(data.budget_namemap).forEach(([nameKey, catIdVal]) => {
                        remappedMap[nameKey] = categoryIdMap.has(String(catIdVal)) ? categoryIdMap.get(String(catIdVal)) : catIdVal;
                    });
                    localStorage.setItem('tonu_budget_namemap_' + userId, JSON.stringify(remappedMap));
                }
                if (data.budget_threshold !== undefined && userId) {
                    localStorage.setItem('tonu_budget_threshold_' + userId, String(data.budget_threshold));
                }

                if (window.showToast) {
                    if (restoreWarnings.length > 0) {
                        window.showToast(`Backup restaurado com ${restoreWarnings.length} aviso(s).`, 'warning');
                        console.warn('Avisos na restauração:', restoreWarnings);
                    } else {
                        window.showToast('Backup restaurado com sucesso! 🎉', 'success');
                    }
                }

                setTimeout(() => {
                    if (onSuccessCallback) onSuccessCallback();
                    else window.location.reload();
                }, 1000);
                return true;

            } catch (err) {
                console.error('❌ Erro na importação do backup:', err);
                if (window.showToast) window.showToast('Falha ao restaurar backup: ' + err.message, 'error');
                return false;
            }
        }

        importFullJsonBackup(onSuccessCallback) {
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.json, application/json';
            input.style.display = 'none';

            input.onchange = async (e) => {
                const file = e.target.files[0];
                if (!file) return;

                try {
                    const text = await file.text();
                    const data = JSON.parse(text);
                    await this.restoreFromJson(data, onSuccessCallback);
                } catch (err) {
                    console.error('❌ Erro na leitura do arquivo:', err);
                    if (window.showToast) window.showToast('Arquivo inválido: ' + err.message, 'error');
                }
            };

            document.body.appendChild(input);
            input.click();
            setTimeout(() => input.remove(), 1000);
        }
    }

    // ==========================================================================
    // 7. GESTÃO DE PARCELAMENTO & RECORRÊNCIA (TonuInstallmentManager)
    // Suporta: Único, Parcelado (com contagem de quantas parcelas faltam),
    // Mensal e Semestral
    // ==========================================================================
    class TonuInstallmentManager {
        constructor() {}

        // Adiciona N meses a uma data YYYY-MM-DD com tratamento seguro de fim de mês
        addMonthsToDate(dateStr, monthsToAdd) {
            if (!dateStr) return new Date().toISOString().split('T')[0];
            const parts = String(dateStr).split('T')[0].split('-');
            const year = parseInt(parts[0], 10);
            const month = parseInt(parts[1], 10) - 1; // 0 a 11
            const day = parseInt(parts[2], 10);

            const targetDate = new Date(year, month + monthsToAdd, 1);
            const targetYear = targetDate.getFullYear();
            const targetMonth = targetDate.getMonth();
            const maxDays = new Date(targetYear, targetMonth + 1, 0).getDate();
            const finalDay = Math.min(day, maxDays);

            const yStr = String(targetYear);
            const mStr = String(targetMonth + 1).padStart(2, '0');
            const dStr = String(finalDay).padStart(2, '0');
            return `${yStr}-${mStr}-${dStr}`;
        }

        // Analisa um item (transação ou conta) e retorna metadados completos de parcelamento e recorrência
        getInstallmentInfo(item) {
            if (!item) {
                return { type: 'single', isInstallment: false, isRecurring: false, label: 'Único' };
            }

            // 0. Caso especial: Transação de Antecipação de Parcelas
            const isAnticipation = !!(item.is_anticipation || (item.description && String(item.description).toLowerCase().startsWith('antecipação:')));
            if (isAnticipation) {
                const descStr = String(item.description || '') + ' ' + String(item.notes || '');
                // Extrai o conteúdo entre parênteses da descrição (ex: "Antecipação: Teste (8, 9, 10)")
                const parenMatch = (item.description || '').match(/\(([^)]+)\)/);
                const numsStr = parenMatch ? parenMatch[1].trim() : '';

                // Obtém o total de parcelas da série (ex: 50)
                let total = parseInt(item.installments || item.installment_total, 10) || null;
                if (!total) {
                    const totalMatch = descStr.match(/(?:de|\/)\s*(\d+)/i);
                    if (totalMatch) total = parseInt(totalMatch[1], 10);
                }

                const numParts = numsStr ? numsStr.split(',').map(s => s.trim()).filter(Boolean) : [];
                const isPlural = numParts.length > 1 || numsStr.includes('-') || numsStr.includes(',');
                const antWord = isPlural ? 'Antecipadas' : 'Antecipada';

                // Formatação: "8, 9, 10 / 50 (Antecipadas)" ou "10 / 50 (Antecipada)"
                let labelText = '';
                if (numsStr && total) {
                    labelText = `${numsStr} / ${total} (${antWord})`;
                } else if (numsStr) {
                    labelText = isPlural ? `Parcelas ${numsStr} (${antWord})` : `Parcela ${numsStr} (${antWord})`;
                } else if (total) {
                    labelText = `Antecipada / ${total}`;
                } else {
                    labelText = 'Antecipada';
                }

                const badgeHtml = `
                    <div class="installment-badge-wrap" title="Antecipação de Parcelas: ${numsStr}${total ? ' de ' + total : ''}">
                        <span class="badge-installment badge-installment-anticipation">
                            <i class="fas fa-layer-group"></i> ${labelText}
                        </span>
                    </div>
                `;

                return {
                    type: 'anticipation',
                    isInstallment: true,
                    isRecurring: false,
                    isAnticipation: true,
                    total: total,
                    installmentsText: numsStr,
                    label: labelText,
                    badgeHtml: badgeHtml
                };
            }

            let recurrenceType = item.recurrence_type || null;
            let installments = parseInt(item.installments || item.installment_total, 10);
            let current = parseInt(item.current_installment || item.installment_number || item.installment_current, 10);

            // Fallback por detecção na descrição (ex: "(3/10)" ou "3 de 10")
            const desc = (item.description || '') + ' ' + (item.notes || '');
            const match = desc.match(/\b(\d+)\s*(?:\/|de)\s*(\d+)\b/i);
            if (match && (!installments || installments <= 1)) {
                current = parseInt(match[1], 10);
                installments = parseInt(match[2], 10);
                if (!recurrenceType && installments > 1) {
                    recurrenceType = 'installments';
                }
            }

            // Tratamento de tipos recorrentes (Mensal / Semestral)
            if (recurrenceType === 'monthly' || (item.is_recurring && recurrenceType !== 'semiannual')) {
                return {
                    type: 'monthly',
                    isInstallment: false,
                    isRecurring: true,
                    label: 'Mensal',
                    icon: 'fa-rotate',
                    badgeHtml: `<span class="badge-recurrence badge-monthly" title="Conta / Pagamento Mensal Recorrente"><i class="fas fa-rotate"></i> Mensal</span>`
                };
            }

            if (recurrenceType === 'semiannual') {
                return {
                    type: 'semiannual',
                    isInstallment: false,
                    isRecurring: true,
                    label: 'Semestral',
                    icon: 'fa-calendar-days',
                    badgeHtml: `<span class="badge-recurrence badge-semiannual" title="Conta / Pagamento Semestral Recorrente"><i class="fas fa-calendar-days"></i> Semestral</span>`
                };
            }

            // Parcelamento
            const isInstallment = recurrenceType === 'installments' || (installments && installments > 1);
            if (isInstallment) {
                const total = Math.max(2, installments || 2);
                const curr = Math.max(1, Math.min(total, current || 1));
                const remaining = Math.max(0, total - curr);
                const isPaid = !!item.paid;
                const unitAmount = parseFloat(item.amount) || 0;
                const remainingAmount = remaining * unitAmount;
                const progressPct = Math.round((curr / total) * 100);

                let remainingText = '';
                if (remaining === 0) {
                    remainingText = isPaid ? 'Quitada 🎉' : 'Última parcela!';
                } else if (remaining === 1) {
                    remainingText = 'Falta 1 parcela';
                } else {
                    remainingText = `Faltam ${remaining} parcelas`;
                }

                let badgeHtml = `
                    <div class="installment-badge-wrap" title="Parcela ${curr} de ${total} • ${remainingText}">
                        <span class="badge-installment">
                            <i class="fas fa-layer-group"></i> ${curr}/${total}
                            <span class="installment-dot">•</span>
                            <strong class="installment-remaining-badge">${remainingText}</strong>
                        </span>
                        ${remaining > 0 ? `<span class="installment-restam-val" title="Total restante a pagar">(Restam ${formatMoney(remainingAmount)})</span>` : ''}
                    </div>
                `;

                return {
                    type: 'installments',
                    isInstallment: true,
                    isRecurring: false,
                    total: total,
                    current: curr,
                    remaining: remaining,
                    remainingText: remainingText,
                    remainingAmount: remainingAmount,
                    progressPct: progressPct,
                    isFinished: remaining === 0 && isPaid,
                    label: `Parcela ${curr}/${total}`,
                    badgeHtml: badgeHtml
                };
            }

            // Pagamento Único
            return {
                type: 'single',
                isInstallment: false,
                isRecurring: false,
                label: 'Único',
                badgeHtml: `<span class="badge-single" title="Pagamento Único (À vista)"><i class="fas fa-bolt"></i> Único</span>`
            };
        }

        // Vincula lógica ao formulário (tanto de bills quanto de transactions)
        bindFormControls(prefix) {
            const selectType = document.getElementById(prefix + 'RecurrenceType');
            const fieldsWrap = document.getElementById(prefix + 'InstallmentFields');
            const inputTotal = document.getElementById(prefix + 'InstallmentTotal');
            const inputCurrent = document.getElementById(prefix + 'InstallmentCurrent');
            const inputAmount = document.getElementById(prefix + 'Amount');
            const remainingText = document.getElementById(prefix + 'InstallmentRemainingText');
            const totalRemainingText = document.getElementById(prefix + 'InstallmentTotalRemainingText');

            if (!selectType || !fieldsWrap) return;

            const updatePreview = () => {
                const type = selectType.value;
                if (type !== 'installments') {
                    fieldsWrap.style.display = 'none';
                    return;
                }
                fieldsWrap.style.display = 'block';

                const total = Math.max(2, parseInt(inputTotal?.value, 10) || 2);
                let curr = Math.max(1, parseInt(inputCurrent?.value, 10) || 1);
                if (curr > total) {
                    curr = total;
                    if (inputCurrent) inputCurrent.value = curr;
                }

                const rawAmount = parseFloat(inputAmount?.value) || 0;
                const modeRadio = document.querySelector(`input[name="${prefix}AmountMode"]:checked`);
                const mode = modeRadio ? modeRadio.value : 'per_installment';

                let unitAmount = rawAmount;
                let totalPurchase = rawAmount * total;
                if (mode === 'total') {
                    unitAmount = total > 0 ? (rawAmount / total) : 0;
                    totalPurchase = rawAmount;
                }

                const remaining = Math.max(0, total - curr);
                const remainingMoney = remaining * unitAmount;

                if (remainingText) {
                    if (remaining === 0) {
                        remainingText.innerHTML = `<strong>Última parcela (${curr} de ${total})</strong>`;
                    } else if (remaining === 1) {
                        remainingText.innerHTML = `<strong>Falta 1 parcela</strong> após esta (${curr} de ${total})`;
                    } else {
                        remainingText.innerHTML = `<strong>Faltam ${remaining} parcelas</strong> após esta (${curr} de ${total})`;
                    }
                }

                if (totalRemainingText) {
                    totalRemainingText.textContent = `Restam ${formatMoney(remainingMoney)} a pagar • Compra total: ${formatMoney(totalPurchase)} (${total}x de ${formatMoney(unitAmount)})`;
                }
            };

            selectType.addEventListener('change', updatePreview);
            if (inputTotal) inputTotal.addEventListener('input', updatePreview);
            if (inputCurrent) inputCurrent.addEventListener('input', updatePreview);
            if (inputAmount) inputAmount.addEventListener('input', updatePreview);

            const radios = document.querySelectorAll(`input[name="${prefix}AmountMode"]`);
            radios.forEach(r => r.addEventListener('change', updatePreview));

            updatePreview();
        }
    }

    // ==========================================================================
    // 7. MOTOR INTELIGENTE DE DESDUPLICAÇÃO DE TRANSAÇÕES E CONTAS
    // ==========================================================================
    class TonuDeduplicationManager {
        constructor() {
            this.cleaningInProgress = false;
        }

        normalizeDate(dateVal) {
            if (!dateVal) return '';
            const str = String(dateVal).trim();
            const isoMatch = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
            if (isoMatch) {
                return `${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`;
            }
            const brMatch = str.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
            if (brMatch) {
                return `${brMatch[3]}-${brMatch[2].padStart(2, '0')}-${brMatch[1].padStart(2, '0')}`;
            }
            try {
                const d = new Date(dateVal);
                if (!isNaN(d.getTime())) {
                    const y = d.getFullYear();
                    const m = String(d.getMonth() + 1).padStart(2, '0');
                    const day = String(d.getDate()).padStart(2, '0');
                    return `${y}-${m}-${day}`;
                }
            } catch (e) {}
            return str.substring(0, 10);
        }

        normalizeDescription(desc) {
            if (!desc) return '';
            let d = String(desc).toLowerCase();
            // Remove tags HTML
            d = d.replace(/<[^>]*>/g, ' ');
            // Remove menções a (pago), [pago], - pago, pago no início ou fim
            d = d.replace(/\s*[\(\[]\s*pago\s*[\)\]]\s*/gi, ' ');
            d = d.replace(/^pago\s*[:\-]?\s*/gi, '');
            d = d.replace(/\s*-\s*pago\s*$/gi, '');
            d = d.replace(/\s+pago\s*$/gi, '');
            // Remove indicações de parcela no final: (1/10), [1/10], 1/10
            d = d.replace(/\s*[\(\[]\s*\d+\s*\/\s*\d+\s*[\)\]]\s*$/gi, '');
            d = d.replace(/\s+\d+\s*\/\s*\d+\s*$/gi, '');
            // Remove caracteres estranhos repetidos
            d = d.replace(/[^a-zA-Z0-9áàâãéèêíïóôõöúçñÁÀÂÃÉÈÊÍÏÓÔÕÖÚÇÑ\s\-\.\,]/g, ' ');
            // Remove espaços extras
            d = d.replace(/\s+/g, ' ').trim();
            return d;
        }

        cleanDisplayDescription(desc) {
            if (!desc) return 'Sem descrição';
            let d = String(desc);
            d = d.replace(/\s*[\(\[]\s*pago\s*[\)\]]\s*/gi, ' ');
            d = d.replace(/\s*-\s*pago\s*$/gi, '');
            d = d.replace(/\s+pago\s*$/gi, '');
            return d.replace(/\s+/g, ' ').trim() || 'Sem descrição';
        }

        areDuplicates(t1, t2) {
            if (!t1 || !t2) return false;
            // Antecipações são lançamentos únicos e nunca devem ser tratadas como duplicatas
            if (t1.is_anticipation || t2.is_anticipation) return false;
            const desc1Raw = String(t1.description || '').toLowerCase();
            const desc2Raw = String(t2.description || '').toLowerCase();
            if (desc1Raw.startsWith('antecipação:') || desc2Raw.startsWith('antecipação:')) return false;

            // 1. Mesmo ID
            if (t1.id && t2.id && String(t1.id) === String(t2.id)) return true;

            // Tipo deve bater (income vs expense)
            const type1 = t1.type || 'expense';
            const type2 = t2.type || 'expense';
            if (type1 !== type2) return false;

            // Valor deve ser idêntico (centavos)
            const amt1 = Math.round(Math.abs(Number(t1.amount || 0)) * 100);
            const amt2 = Math.round(Math.abs(Number(t2.amount || 0)) * 100);
            if (amt1 !== amt2 || amt1 === 0) return false;

            // Descrição normalizada deve bater
            const desc1 = this.normalizeDescription(t1.description);
            const desc2 = this.normalizeDescription(t2.description);
            if (!desc1 || !desc2) return false;
            if (desc1 !== desc2) return false;

            // Datas e Período
            const d1 = this.normalizeDate(t1.date);
            const d2 = this.normalizeDate(t2.date);
            const ym1 = d1 ? d1.substring(0, 7) : '';
            const ym2 = d2 ? d2.substring(0, 7) : '';

            // Se estão em meses diferentes, não são duplicatas
            if (ym1 && ym2 && ym1 !== ym2) return false;

            // Se têm a mesma data exata (mesmo dia), são duplicatas
            if (d1 && d2 && d1 === d2) return true;

            // Se um é conta (is_bill: true) e o outro é transação (is_bill: false ou nulo) no mesmo mês:
            // é exatamente o caso de uma conta e seu lançamento duplicado
            const isBill1 = !!(t1.is_bill === true || t1.is_bill === 'true' || t1.is_bill === 1);
            const isBill2 = !!(t2.is_bill === true || t2.is_bill === 'true' || t2.is_bill === 1);
            if (isBill1 !== isBill2) return true;

            // Se um deles tem "(pago)" ou "pago" na descrição original:
            const raw1 = String(t1.description || '').toLowerCase();
            const raw2 = String(t2.description || '').toLowerCase();
            if (raw1.includes('pago') || raw2.includes('pago')) return true;

            // Se ambos são parcelados ou um deles é parcelado e o outro tem o mesmo nome no mesmo mês
            const hasInst1 = (t1.installments && t1.installments > 1) || /\(\d+\/\d+\)/.test(raw1);
            const hasInst2 = (t2.installments && t2.installments > 1) || /\(\d+\/\d+\)/.test(raw2);
            if (hasInst1 || hasInst2) {
                if (t1.current_installment && t2.current_installment) {
                    return t1.current_installment === t2.current_installment;
                }
                return true;
            }

            // Se estão no mesmo mês e a diferença em dias é pequena (<= 7 dias, ex: vencimento vs pagamento)
            if (d1 && d2) {
                const time1 = new Date(d1).getTime();
                const time2 = new Date(d2).getTime();
                if (!isNaN(time1) && !isNaN(time2)) {
                    const diffDays = Math.abs(time1 - time2) / (1000 * 60 * 60 * 24);
                    if (diffDays <= 7) return true;
                }
            }

            return false;
        }

        scoreTransaction(t) {
            let score = 0;
            const desc = String(t.description || '');
            const rawDesc = desc.toLowerCase();

            // O usuário prefere o lançamento parcelado original com "(X/Y)"
            const isInstallment = (t.installments && t.installments > 1) || /\(\d+\/\d+\)/.test(desc);
            if (isInstallment) score += 30;

            // Transação normal tem preferência sobre conta (is_bill) em telas de transações/dashboard
            const isBill = !!(t.is_bill === true || t.is_bill === 'true' || t.is_bill === 1);
            if (!isBill) score += 20;

            // Descrição limpa sem "(pago)"
            if (!rawDesc.includes('(pago)') && !rawDesc.endsWith('pago')) score += 10;

            // Categoria associada
            if (t.category_id || (t.categories && typeof t.categories === 'object')) score += 5;

            // Status pago ativo
            if (t.paid === true || t.paid === 'true' || t.paid === 1) score += 3;

            // Possui notas ou tags
            if (t.notes) score += 2;
            if (t.tags) score += 2;

            return score;
        }

        deduplicate(transactions, options = {}) {
            if (!Array.isArray(transactions) || transactions.length <= 1) {
                return { cleanList: transactions || [], removedDuplicates: [] };
            }

            const groups = [];

            // Agrupa itens duplicados
            for (const item of transactions) {
                if (!item) continue;
                let foundGroup = false;
                for (const group of groups) {
                    if (this.areDuplicates(group[0], item)) {
                        group.push(item);
                        foundGroup = true;
                        break;
                    }
                }
                if (!foundGroup) {
                    groups.push([item]);
                }
            }

            const cleanList = [];
            const removedDuplicates = [];

            for (const group of groups) {
                if (group.length === 1) {
                    cleanList.push(group[0]);
                    continue;
                }

                // Ordena pelo maior score para escolher o canônico
                group.sort((a, b) => this.scoreTransaction(b) - this.scoreTransaction(a));

                const canonical = { ...group[0] };
                const duplicates = group.slice(1);

                // Se alguma duplicata estava marcada como paga, garante que o canônico fica como pago
                const anyPaid = group.some(t => t.paid === true || t.paid === 'true' || t.paid === 1);
                if (anyPaid) {
                    canonical.paid = true;
                    const paidItem = group.find(t => t.paid_date);
                    if (paidItem && !canonical.paid_date) {
                        canonical.paid_date = paidItem.paid_date;
                    }
                }

                cleanList.push(canonical);
                duplicates.forEach(d => removedDuplicates.push(d));
            }

            // Se solicitado e houver duplicatas que são cópias descartáveis, faz a limpeza no Supabase
            if (options.autoCleanRemote && removedDuplicates.length > 0 && window.supabaseClient && options.userId) {
                this.cleanupRemoteDuplicates(removedDuplicates, options.userId);
            }

            return { cleanList, removedDuplicates };
        }

        async cleanupRemoteDuplicates(removedDuplicates, userId) {
            if (this.cleaningInProgress) return;
            this.cleaningInProgress = true;
            try {
                const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
                // Exclui do Supabase apenas duplicatas que NÃO são contas originais de bills.html
                const idsToDelete = removedDuplicates
                    .filter(d => !d.is_bill && d.id && uuidRegex.test(String(d.id)))
                    .map(d => String(d.id));

                if (idsToDelete.length > 0 && window.supabaseClient) {
                    const { error } = await window.supabaseClient
                        .from('transactions')
                        .delete()
                        .in('id', idsToDelete)
                        .eq('user_id', userId);

                    if (!error) {
                        console.log(`🧹 ${idsToDelete.length} transações duplicadas removidas permanentemente do Supabase.`);
                    }
                }
            } catch (err) {
                console.warn('⚠️ Erro ao limpar transações duplicadas remotas:', err);
            } finally {
                this.cleaningInProgress = false;
            }
        }
    }

    // ==========================================================================
    // INSTANCIAÇÃO GLOBAL
    // ==========================================================================
    window.TonuBudget = new TonuBudgetManager();
    window.TonuCashFlow = new TonuCashFlowManager();
    window.TonuWeeklyReport = new TonuWeeklyReportManager();
    window.TonuCategoryManagerInstance = new TonuCategoryManager();
    window.TonuCategoryManager = TonuCategoryManager;
    window.TonuBankImporterInstance = new TonuBankImporter();
    window.TonuBankImporter = TonuBankImporter;
    window.TonuBackupInstance = new TonuBackupManager();
    window.TonuBackup = window.TonuBackupInstance;
    window.TonuInstallments = new TonuInstallmentManager();
    window.TonuDeduplicate = new TonuDeduplicationManager();

    console.log('⚡ TonuControle Financial Intelligence Suite unificada com sucesso!');
})();
