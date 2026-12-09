// ============================================
// TONUCONTROLE - NOTIFICATIONS & ALERTS MANAGER (PREMIUM)
// ============================================

(function () {
    'use strict';

    let notifications = [];
    let isDropdownOpen = false;
    let activeFilter = 'all'; // 'all' | 'unread'
    let isNotificationLogAvailable = true;
    let _lastToggleEvent = null;
    let _lastToggleTimestamp = 0;

    // Armazenamento de notificações dispensadas pelo usuário
    const DISMISSED_STORAGE_KEY = 'tonu_dismissed_notifications';
    const READ_STORAGE_KEY = 'tonu_read_notifications';

    function getDismissedIds() {
        try {
            const raw = localStorage.getItem(DISMISSED_STORAGE_KEY);
            return raw ? JSON.parse(raw) : {};
        } catch {
            return {};
        }
    }

    function saveDismissedId(id) {
        try {
            const map = getDismissedIds();
            map[id] = Date.now();
            localStorage.setItem(DISMISSED_STORAGE_KEY, JSON.stringify(map));
        } catch {}
    }

    function getReadIds() {
        try {
            const raw = localStorage.getItem(READ_STORAGE_KEY);
            return raw ? JSON.parse(raw) : {};
        } catch {
            return {};
        }
    }

    function markAsRead(id) {
        try {
            const map = getReadIds();
            map[id] = Date.now();
            localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(map));
            updateNotificationBadge();
            renderNotificationList();
        } catch {}
    }

    function markAsReadSilently(id) {
        try {
            const map = getReadIds();
            map[id] = Date.now();
            localStorage.setItem(READ_STORAGE_KEY, JSON.stringify(map));
        } catch {}
    }

    // Helper: format currency safely
    function formatCurrency(val) {
        if (typeof window.formatCurrency === 'function' && window.formatCurrency !== formatCurrency) {
            try { return window.formatCurrency(val); } catch {}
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
        const n = Number(val) || 0;
        const cfg = typeof window.getCurrencyConfig === 'function' ? window.getCurrencyConfig() : { code: 'BRL', locale: 'pt-BR', symbol: 'R$' };
        try {
            return new Intl.NumberFormat(cfg.locale, { style: 'currency', currency: cfg.code, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n).replace(/\u00A0/g, ' ');
        } catch {
            const isNegative = n < 0;
            const parts = Math.abs(n).toFixed(2).split('.');
            const intPart = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, cfg.code === 'BRL' ? '.' : ',');
            const res = cfg.symbol + (cfg.code === 'BRL' ? ' ' : '') + intPart + (cfg.code === 'BRL' ? ',' : '.') + parts[1];
            return isNegative ? '-' + res : res;
        }
    }

    // Helper: format date safely
    function formatDate(val) {
        if (!val) return '';
        if (typeof window.formatDate === 'function' && window.formatDate !== formatDate) {
            try { return window.formatDate(val); } catch {}
        }
        try {
            const s = String(val).split('T')[0];
            const parts = s.split('-');
            if (parts.length === 3) {
                return `${parts[2]}/${parts[1]}/${parts[0]}`;
            }
            const d = new Date(val);
            return isNaN(d.getTime()) ? String(val) : d.toLocaleDateString('pt-BR');
        } catch {
            return String(val);
        }
    }

    function getLocalISODate(d = new Date()) {
        const year = d.getFullYear();
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }

    function getDividendISODate(d) {
        if (!d) return '';
        const raw = d.date || d.payment_date || d.date_payment;
        if (!raw) return '';
        let s = String(raw).trim();
        if (s.includes('T')) s = s.split('T')[0];
        if (/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(s)) {
            const parts = s.split('/');
            const day = parts[0].padStart(2, '0');
            const month = parts[1].padStart(2, '0');
            const year = parts[2];
            return `${year}-${month}-${day}`;
        }
        return s;
    }

    // Web Audio API Synthesizer Chime
    function playChime() {
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;
            const ctx = new AudioCtx();
            if (ctx.state === 'suspended') {
                ctx.resume();
            }

            const now = ctx.currentTime;
            // Dual-tone chime agradável (587.33Hz D5 -> 880Hz A5)
            const osc1 = ctx.createOscillator();
            const osc2 = ctx.createOscillator();
            const gain = ctx.createGain();

            osc1.type = 'sine';
            osc1.frequency.setValueAtTime(587.33, now);
            osc1.frequency.exponentialRampToValueAtTime(880, now + 0.15);

            osc2.type = 'triangle';
            osc2.frequency.setValueAtTime(880, now + 0.1);

            gain.gain.setValueAtTime(0.18, now);
            gain.gain.exponentialRampToValueAtTime(0.001, now + 0.45);

            osc1.connect(gain);
            osc2.connect(gain);
            gain.connect(ctx.destination);

            osc1.start(now);
            osc2.start(now + 0.08);
            osc1.stop(now + 0.5);
            osc2.stop(now + 0.5);
        } catch (e) {
            console.warn('Áudio não suportado ou bloqueado pelo navegador:', e);
        }
    }

    // Helper: create or get backdrop
    function getNotificationBackdrop() {
        let backdrop = document.getElementById('notifBackdrop');
        if (!backdrop) {
            backdrop = document.createElement('div');
            backdrop.id = 'notifBackdrop';
            backdrop.className = 'notif-backdrop';
            backdrop.style.position = 'fixed';
            backdrop.style.inset = '0';
            backdrop.style.zIndex = '99990';
            backdrop.style.display = 'none';
            backdrop.addEventListener('click', () => {
                closeNotificationDropdown();
            });
            document.body.appendChild(backdrop);
        }
        return backdrop;
    }

    // Helper: create or get dropdown container
    function getNotificationDropdown() {
        let dropdown = document.getElementById('notifDropdownMenu');
        if (!dropdown) {
            dropdown = document.createElement('div');
            dropdown.id = 'notifDropdownMenu';
            dropdown.className = 'notif-dropdown';
            dropdown.style.display = 'none';
            dropdown.style.zIndex = '999999';
            dropdown.innerHTML = `
                <div class="notif-header">
                    <div class="notif-header-title">
                        <i class="fas fa-bell"></i>
                        <span>Central de Notificações</span>
                    </div>
                    <div class="notif-header-actions">
                        <button class="notif-header-btn" id="notifClearAllBtn" type="button" title="Limpar e dispensar notificações">
                            <i class="fas fa-check-double"></i> Limpar todas
                        </button>
                        <button class="notif-header-btn close-btn" id="notifCloseBtn" type="button" title="Fechar" aria-label="Fechar modal">
                            <i class="fas fa-times" aria-hidden="true"></i>
                        </button>
                    </div>
                </div>
                <div class="notif-sub-tabs">
                    <button type="button" class="notif-sub-tab active" id="notifTabAll">
                        Todas (<span id="notifCountAll">0</span>)
                    </button>
                    <button type="button" class="notif-sub-tab" id="notifTabUnread">
                        Não lidas (<span id="notifCountUnread">0</span>)
                    </button>
                </div>
                <div class="notif-body" id="notifListContainer">
                    <div class="notif-empty">
                        <i class="fas fa-bell-slash notif-empty-icon"></i>
                        <p>Nenhuma notificação no momento.</p>
                        <small>Você está em dia com seus pagamentos e metas!</small>
                    </div>
                </div>
                <div class="notif-footer">
                    <a href="bills.html"><i class="fas fa-calendar-alt"></i> Ver contas</a>
                    <a href="settings.html" id="notifSettingsLink"><i class="fas fa-cog"></i> Configurar</a>
                </div>
            `;
            document.body.appendChild(dropdown);
            dropdown.querySelector('#notifClearAllBtn')?.addEventListener('click', () => {
                if (typeof window.clearAllNotifications === 'function') window.clearAllNotifications();
            });
            dropdown.querySelector('#notifCloseBtn')?.addEventListener('click', () => {
                if (typeof window.closeNotificationDropdown === 'function') window.closeNotificationDropdown();
            });
            dropdown.querySelector('#notifTabAll')?.addEventListener('click', () => {
                if (typeof window.setNotificationFilter === 'function') window.setNotificationFilter('all');
            });
            dropdown.querySelector('#notifTabUnread')?.addEventListener('click', () => {
                if (typeof window.setNotificationFilter === 'function') window.setNotificationFilter('unread');
            });
            dropdown.querySelector('#notifSettingsLink')?.addEventListener('click', () => {
                try { localStorage.setItem('tonu_settings_active_tab', 'notifications'); } catch (e) {}
            });
            updateNotificationBadge();
        }
        return dropdown;
    }

    // Open Dropdown
    function openNotificationDropdown(triggerEl) {
        const dropdown = getNotificationDropdown();
        const backdrop = getNotificationBackdrop();

        const bellBtn = triggerEl || document.getElementById('notifBellBtn') || document.querySelector('.notif-bell-btn');

        let topPx = 60;
        if (bellBtn && typeof bellBtn.getBoundingClientRect === 'function') {
            bellBtn.classList.add('active');
            const rect = bellBtn.getBoundingClientRect();
            topPx = Math.max(10, Math.round(rect.bottom + 8));
            dropdown.style.position = 'fixed';
            dropdown.style.top = topPx + 'px';

            if (window.innerWidth <= 540) {
                dropdown.style.left = '10px';
                dropdown.style.right = '10px';
                dropdown.style.width = 'auto';
                dropdown.style.maxWidth = 'calc(100vw - 20px)';
            } else {
                const maxRightPos = Math.max(12, window.innerWidth - 396);
                const rightPos = Math.min(Math.max(12, Math.round(window.innerWidth - rect.right)), maxRightPos);
                dropdown.style.right = rightPos + 'px';
                dropdown.style.left = 'auto';
                dropdown.style.width = '';
                dropdown.style.maxWidth = '';
            }
        } else {
            dropdown.style.position = 'fixed';
            dropdown.style.top = '60px';
            if (window.innerWidth <= 540) {
                dropdown.style.left = '10px';
                dropdown.style.right = '10px';
                dropdown.style.width = 'auto';
                dropdown.style.maxWidth = 'calc(100vw - 20px)';
            } else {
                dropdown.style.right = '20px';
                dropdown.style.left = 'auto';
                dropdown.style.width = '';
                dropdown.style.maxWidth = '';
            }
        }
        dropdown.style.maxHeight = Math.max(240, window.innerHeight - topPx - 16) + 'px';

        dropdown.classList.remove('hidden');
        dropdown.classList.add('show');
        dropdown.style.display = 'flex';
        dropdown.style.opacity = '1';
        dropdown.style.visibility = 'visible';
        dropdown.style.pointerEvents = 'auto';
        dropdown.style.transform = 'translateY(0) scale(1)';

        backdrop.classList.add('show');
        backdrop.style.display = 'block';

        isDropdownOpen = true;

        try { clearAppBadgeNative(); } catch (_) {}
        try { updateNotificationBadge(); } catch (_) {}
        try { renderNotificationList(); } catch (_) {}
        try { checkNotificationsThrottled(); } catch (_) {}
    }

    // Close Dropdown
    function closeNotificationDropdown() {
        const dropdown = document.getElementById('notifDropdownMenu');
        const backdrop = document.getElementById('notifBackdrop');

        const bellButtons = document.querySelectorAll('#notifBellBtn, .notif-bell-btn');
        bellButtons.forEach(btn => btn.classList.remove('active'));

        if (dropdown) {
            dropdown.classList.remove('show');
            dropdown.classList.add('hidden');
            dropdown.style.display = 'none';
            dropdown.style.opacity = '0';
            dropdown.style.visibility = 'hidden';
            dropdown.style.pointerEvents = 'none';
            dropdown.style.transform = 'translateY(-8px) scale(0.98)';
        }

        if (backdrop) {
            backdrop.classList.remove('show');
            backdrop.style.display = 'none';
        }

        isDropdownOpen = false;
    }

    // Toggle Dropdown
    function toggleNotificationDropdown(event) {
        if (event) {
            if (event === _lastToggleEvent) return;
            if (typeof event.timeStamp === 'number' && event.timeStamp > 0 && Math.abs(event.timeStamp - _lastToggleTimestamp) < 60 && _lastToggleEvent && event.type === _lastToggleEvent.type) {
                return;
            }
            _lastToggleEvent = event;
            _lastToggleTimestamp = typeof event.timeStamp === 'number' ? event.timeStamp : Date.now();
            if (typeof event.stopPropagation === 'function') {
                event.stopPropagation();
            }
            if (typeof event.preventDefault === 'function') {
                event.preventDefault();
            }
        }

        const trigger = (event && event.currentTarget) || (event && event.target && event.target.closest && event.target.closest('#notifBellBtn, .notif-bell-btn')) || null;

        if (isDropdownOpen) {
            closeNotificationDropdown();
        } else {
            openNotificationDropdown(trigger);
        }
    }

    // Filter selector
    function setNotificationFilter(filter) {
        activeFilter = filter;
        const btnAll = document.getElementById('notifTabAll');
        const btnUnread = document.getElementById('notifTabUnread');
        if (btnAll && btnUnread) {
            if (filter === 'all') {
                btnAll.classList.add('active');
                btnUnread.classList.remove('active');
            } else {
                btnAll.classList.remove('active');
                btnUnread.classList.add('active');
            }
        }
        renderNotificationList();
    }

    // ============================================
    // PWA APP BADGING API (Window & Service Worker Sync)
    // ============================================
    function clearAppBadgeNative() {
        if ('clearAppBadge' in navigator) {
            navigator.clearAppBadge().catch((e) => console.warn('[Badge] Falha ao limpar app badge:', e));
        }
        if (navigator.serviceWorker) {
            if (navigator.serviceWorker.controller) {
                navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_APP_BADGE' });
            } else if (navigator.serviceWorker.ready) {
                navigator.serviceWorker.ready.then(reg => {
                    if (reg && reg.active) reg.active.postMessage({ type: 'CLEAR_APP_BADGE' });
                }).catch(() => {});
            }
        }
    }

    function setAppBadgeNative(count) {
        const num = Math.min(Math.max(0, Number(count) || 0), 99);
        if (num <= 0) {
            clearAppBadgeNative();
            return;
        }
        if ('setAppBadge' in navigator) {
            navigator.setAppBadge(num).catch((e) => console.warn('[Badge] Falha ao definir app badge:', e));
        }
        if (navigator.serviceWorker) {
            if (navigator.serviceWorker.controller) {
                navigator.serviceWorker.controller.postMessage({ type: 'SET_APP_BADGE', count: num });
            } else if (navigator.serviceWorker.ready) {
                navigator.serviceWorker.ready.then(reg => {
                    if (reg && reg.active) reg.active.postMessage({ type: 'SET_APP_BADGE', count: num });
                }).catch(() => {});
            }
        }
    }

    // Helper: verifica se notificação é elegível para o badge numérico (foco em HOJE e urgentes)
    function isNotificationValidForBadge(n, readIds) {
        if (!n) return false;
        if (readIds[n.id] || n.isRead) return false;

        // Apenas notificações para o dia de HOJE ou pendências urgentes contam no badge
        if (n.isToday || n.type === 'danger' || n.type === 'warning' || n.type === 'success') {
            return true;
        }

        if (n.createdAt) {
            const createdTime = new Date(n.createdAt).getTime();
            if (!isNaN(createdTime)) {
                const ageMs = Date.now() - createdTime;
                return ageMs <= 24 * 60 * 60 * 1000;
            }
        }
        return false;
    }

    // Update Topbar Badge & Dropdown Counters
    function updateNotificationBadge() {
        const readIds = getReadIds();
        const totalCount = Array.isArray(notifications) ? notifications.length : 0;
        
        // Apenas notificações geradas nas últimas 24h ou não lidas na sessão atual contam no badge
        const validBadgeNotifs = Array.isArray(notifications)
            ? notifications.filter(n => isNotificationValidForBadge(n, readIds))
            : [];
        const rawBadgeCount = validBadgeNotifs.length;
        const displayBadgeText = rawBadgeCount > 99 ? '99+' : String(rawBadgeCount);
        const cappedBadgeNum = Math.min(rawBadgeCount, 99);

        // 1. Atualizar contadores das abas no menu dropdown ("Todas (X)" e "Não lidas (Y)")
        const cntAllEl = document.getElementById('notifCountAll');
        const cntUnreadEl = document.getElementById('notifCountUnread');
        if (cntAllEl) cntAllEl.textContent = totalCount > 99 ? '99+' : String(totalCount);
        if (cntUnreadEl) cntUnreadEl.textContent = displayBadgeText;

        // 2. Atualizar badges de notificação na barra superior / páginas
        const badges = document.querySelectorAll('#notifBadgeCount, .notif-badge');
        badges.forEach(badge => {
            if (rawBadgeCount > 0) {
                badge.textContent = displayBadgeText;
                badge.classList.remove('hidden');
                badge.style.display = 'flex';
                badge.classList.add('has-unread');
            } else {
                badge.textContent = '0';
                badge.classList.add('hidden');
                badge.style.display = 'none';
                badge.classList.remove('has-unread');
            }
        });

        // 3. Atualizar marcadores nas abas de Configurações (Desktop e Mobile)
        const settingsBadges = document.querySelectorAll('#settingsNotifTabBadge, #mobileSettingsNotifBadge');
        settingsBadges.forEach(b => {
            if (rawBadgeCount > 0) {
                b.textContent = displayBadgeText;
                b.classList.remove('hidden');
                b.style.display = 'inline-flex';
            } else {
                b.textContent = '0';
                b.classList.add('hidden');
                b.style.display = 'none';
            }
        });

        // 4. Atualizar badge contador no card de Histórico de Notificações
        const historyCountBadge = document.getElementById('notifHistoryCountBadge');
        if (historyCountBadge) {
            historyCountBadge.textContent = rawBadgeCount > 0 ? `${displayBadgeText} recente(s)` : `${totalCount} total`;
        }

        // 5. Atualizar botões de sino (destaque/animação quando há não lidas, urgentes ou atualização)
        const bellButtons = document.querySelectorAll('#notifBellBtn, .notif-bell-btn');
        const hasUrgent = validBadgeNotifs.some(n => n.type === 'danger' || n.isUpdateHighlight);
        const hasAppUpdate = Array.isArray(notifications) && notifications.some(n => n.isUpdateHighlight && !readIds[n.id]);
        bellButtons.forEach(btn => {
            if (rawBadgeCount > 0) {
                btn.classList.add('has-unread');
            } else {
                btn.classList.remove('has-unread');
                if (!isDropdownOpen) {
                    btn.classList.remove('active');
                }
            }
            if (hasUrgent) {
                btn.classList.add('has-urgent');
            } else {
                btn.classList.remove('has-urgent');
            }
            if (hasAppUpdate) {
                btn.classList.add('has-app-update');
            } else {
                btn.classList.remove('has-app-update');
            }
        });

        // 6. Sincronizar App Badge nativo (PWA Desktop / Mobile)
        // Se o app estiver aberto e visível pelo usuário, o badge do ícone do SO permanece limpo.
        if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
            clearAppBadgeNative();
        } else if (cappedBadgeNum > 0) {
            setAppBadgeNative(cappedBadgeNum);
        } else {
            clearAppBadgeNative();
        }
    }

    const PWA_UPDATE_NOTIF_ID = 'pwa_update_natal_available';

    function resolveUpdateAssetPath(relPath) {
        const p = window.location.pathname || '';
        const prefix = p.includes('/pages/mobile/') ? '../../' : (p.includes('/pages/') ? '../' : './');
        return prefix + String(relPath || '').replace(/^\.\//, '').replace(/^\/+/, '');
    }

    function buildPwaUpdateNotification(detail) {
        const state = detail || window.__tonuSwUpdateState || {};
        const thumbUrl = state.iconUrl || state.logoUrl || resolveUpdateAssetPath('icons/icon-natal-192x192.png?v=3.3.3');
        return {
            id: PWA_UPDATE_NOTIF_ID,
            type: 'update',
            isUpdateHighlight: true,
            isToday: true,
            pinned: true,
            priority: 0,
            createdAt: new Date().toISOString(),
            tag: 'ATUALIZAÇÃO DE NATAL',
            icon: 'fa-gift',
            thumbUrl: thumbUrl,
            title: state.title || '🎄 Atualização de Natal do App disponível!',
            message: state.message || 'Novo visual natalino de dezembro com touca de Noel e melhorias prontas. Toque para atualizar agora!',
            action: 'applyPwaUpdate',
            link: '#',
            actionBtnText: 'Atualizar agora'
        };
    }

    function upsertPwaUpdateNotification(detail, options = {}) {
        const dismissed = getDismissedIds();
        if (dismissed[PWA_UPDATE_NOTIF_ID] && !options.force) {
            return null;
        }
        const updateItem = buildPwaUpdateNotification(detail);
        notifications = notifications.filter(n => n.id !== PWA_UPDATE_NOTIF_ID);
        notifications.unshift(updateItem);
        updateNotificationBadge();
        renderNotificationList();

        if (options.triggerAlerts) {
            showPremiumNotificationBanner(updateItem);
            const pushFlagKey = 'tonu_pwa_push_notified_' + (detail?.version || '3.3.3');
            let alreadyPushed = false;
            try { alreadyPushed = sessionStorage.getItem(pushFlagKey) === '1'; } catch (_) {}
            if (!alreadyPushed) {
                try { sessionStorage.setItem(pushFlagKey, '1'); } catch (_) {}
                if (typeof showNativeWebNotification === 'function') {
                    showNativeWebNotification('🎄 Atualização de Natal no TonuControle!', {
                        body: 'Você tem uma atualização do app chegando! Toque para aplicar o visual de Natal.',
                        icon: resolveUpdateAssetPath('icons/icon-natal-192x192.png?v=3.3.3'),
                        tag: 'tonu-app-update-natal-333',
                        data: { url: './pages/dashboard.html?pwa_update=1', type: 'app_update', checkUpdate: true }
                    });
                }
            }
        }
        return updateItem;
    }

    // Dismiss a single notification permanently
    function dismissNotification(id) {
        saveDismissedId(id);
        notifications = notifications.filter(n => n.id !== id);
        if (notifications.length === 0) {
            clearAppBadgeNative();
        }
        updateNotificationBadge();
        renderNotificationList();

        if (window.showToast) {
            window.showToast('Notificação dispensada', 'info');
        }
    }

    function isSafeUrl(rawUrl) {
        if (!rawUrl || typeof rawUrl !== 'string') return false;
        const trimmed = rawUrl.trim();
        if (/^(javascript|data|vbscript):/i.test(trimmed)) return false;
        if (/[<>"'\s]/.test(trimmed)) return false;
        return /^([a-zA-Z0-9_./#]|https?:\/\/)/i.test(trimmed);
    }

    // Handle Click on Individual Notification
    function handleNotificationClick(id) {
        const notif = notifications.find(n => n.id === id);
        markAsRead(id);
        closeNotificationDropdown();

        if (notif) {
            if (notif.logId && window.supabaseClient) {
                window.supabaseClient
                    .from('notification_log')
                    .update({ read_at: new Date().toISOString() })
                    .eq('id', notif.logId)
                    .then(() => {
                        if (typeof window.loadNotificationHistory === 'function') {
                            window.loadNotificationHistory();
                        }
                    })
                    .catch(() => {});
            }

            if (notif.action === 'applyPwaUpdate') {
                if (window.TonuPWAUpdater && typeof window.TonuPWAUpdater.applyUpdate === 'function') {
                    window.TonuPWAUpdater.applyUpdate();
                } else {
                    window.location.reload();
                }
                return;
            }
            if (notif.action === 'openBudgetModal') {
                window.location.href = 'settings.html';
                try { localStorage.setItem('tonu_settings_active_tab', 'budgets'); } catch {}
                return;
            }
            if (notif.id && notif.id.startsWith('dividend_')) {
                if (typeof window.switchTab === 'function') {
                    window.switchTab('proventos');
                    return;
                }
            }
            if (notif.link && notif.link !== '#') {
                const safeLink = isSafeUrl(notif.link) ? notif.link.trim() : '#';
                if (safeLink !== '#') {
                    window.location.href = safeLink;
                }
            }
        }
    }

    function sanitizeFaIconClass(rawClass, fallback = 'fa-exclamation-triangle') {
        const cleaned = String(rawClass || '').trim().replace(/^fa[srldb]?\s+/i, '');
        return /^fa-[a-z0-9-]+$/i.test(cleaned) ? cleaned : fallback;
    }

    function resolveLogIconClass(item) {
        if (!item) return 'fa-exclamation-triangle';
        const isAppUpdateLog = item.type === 'app_update' || item.type === 'app-update';
        if (isAppUpdateLog) return 'fa-gift';

        const rawIcon = String(item.icon || '').trim();
        const isImageIcon = rawIcon.startsWith('/') || rawIcon.startsWith('http') || rawIcon.startsWith('icons/');
        if (rawIcon && !isImageIcon) {
            const validFa = sanitizeFaIconClass(rawIcon, '');
            if (validFa) return validFa;
        }

        if (item.type === 'danger') return 'fa-exclamation-circle';
        if (item.type === 'bills') return 'fa-file-invoice-dollar';
        if (item.type === 'dividends_credited') return 'fa-money-bill-wave';
        if (item.type === 'dividends_upcoming') return 'fa-chart-line';
        if (item.type === 'goals') return 'fa-bullseye';
        if (item.type === 'budgets') return 'fa-chart-pie';
        return 'fa-exclamation-triangle';
    }

    // Render Notification Items inside Dropdown
    function renderNotificationList() {
        // Garantir sincronização dos contadores de abas ("Todas", "Não lidas") e badges
        updateNotificationBadge();

        const container = document.getElementById('notifListContainer');
        if (!container) return;

        const readIds = getReadIds();
        let itemsToShow = notifications;
        if (activeFilter === 'unread') {
            itemsToShow = notifications.filter(n => !readIds[n.id]);
        }

        if (!itemsToShow || itemsToShow.length === 0) {
            container.innerHTML = `
                <div class="notif-empty">
                    <i class="fas fa-check-circle notif-empty-icon"></i>
                    <p>${activeFilter === 'unread' ? 'Nenhuma pendência por hoje!' : 'Tudo em dia por hoje!'}</p>
                    <small>Nenhuma conta vencendo ou provento pendente.</small>
                </div>
            `;
            const emptyBox = container.querySelector('.notif-empty');
            const emptyIcon = container.querySelector('.notif-empty-icon');
            const emptyTitle = container.querySelector('.notif-empty p');
            const emptySub = container.querySelector('.notif-empty small');
            if (emptyBox) Object.assign(emptyBox.style, { textAlign: 'center', padding: '36px 16px' });
            if (emptyIcon) Object.assign(emptyIcon.style, { color: '#00B894', fontSize: '40px', marginBottom: '12px', display: 'inline-block' });
            if (emptyTitle) Object.assign(emptyTitle.style, { fontSize: '14px', fontWeight: '700', color: 'var(--color-text, #2d3436)', margin: '0 0 6px' });
            if (emptySub) Object.assign(emptySub.style, { color: 'var(--color-text-muted, #64748b)', fontSize: '12px', display: 'block', lineHeight: '1.4' });
            return;
        }

        container.innerHTML = itemsToShow.map(n => {
            const isRead = !!readIds[n.id];
            const isUpdate = !!n.isUpdateHighlight || n.type === 'update';
            const badgeClass = isUpdate ? 'notif-item--update-highlight' : (n.type === 'danger' ? 'overdue' : (n.type === 'warning' ? 'due-today' : (n.type === 'success' ? 'paid-today' : 'due-soon')));
            const iconBg = isUpdate ? '#DC2626' : (n.type === 'danger' ? '#FF7675' : (n.type === 'warning' ? '#FDCB6E' : (n.type === 'success' ? '#00B894' : '#4338CA')));
            const tagLabel = n.tag || (isUpdate ? 'ATUALIZAÇÃO' : (n.type === 'danger' ? 'Atrasada' : (n.type === 'warning' ? 'Atenção' : (n.type === 'success' ? 'Recebido' : 'Aviso'))));
            const safeItemTitle = typeof sanitizeString === 'function' ? sanitizeString(n.title || '') : (n.title || '');
            const safeItemMessage = typeof sanitizeString === 'function' ? sanitizeString(n.message || '') : (n.message || '');
            const safeActionText = n.actionBtnText ? (typeof sanitizeString === 'function' ? sanitizeString(n.actionBtnText) : n.actionBtnText) : '';
            const safeId = typeof sanitizeString === 'function' ? sanitizeString(n.id || '') : (n.id || '');
            const safeThumb = n.thumbUrl && isSafeUrl(n.thumbUrl) ? n.thumbUrl.trim() : '';
            const safeIcon = sanitizeFaIconClass(n.icon, isUpdate ? 'fa-gift' : 'fa-exclamation-triangle');

            return `
                <div class="notif-item ${badgeClass} ${isRead ? 'read' : 'unread'}" data-notif-id="${safeId}">
                    <div class="notif-icon-box ${isUpdate ? 'notif-icon-box--update' : ''}" data-icon-bg="${iconBg}" data-fallback-icon="${safeIcon}">
                        ${safeThumb
                            ? `<img class="notif-update-thumb" src="${safeThumb.replace(/"/g, '&quot;')}" alt="Atualização">`
                            : `<i class="fas ${safeIcon}" aria-hidden="true"></i>`}
                    </div>
                    <div class="notif-item-content">
                        <div class="notif-item-header-row">
                            <span class="notif-tag notif-tag-${isUpdate ? 'update' : n.type}">${tagLabel}</span>
                            <div class="notif-item-actions">
                                <button type="button" class="notif-dismiss-btn" data-dismiss-id="${safeId}" title="Dispensar notificação" aria-label="Dispensar notificação">
                                    <i class="fas fa-times" aria-hidden="true"></i>
                                </button>
                            </div>
                        </div>
                        <div class="notif-item-title">
                            <span>${safeItemTitle}</span>
                        </div>
                        <div class="notif-item-desc">
                            <span>${safeItemMessage}</span>
                        </div>
                        ${safeActionText ? `
                            <div class="notif-item-footer-action">
                                <span class="notif-action-pill ${isUpdate ? 'notif-action-pill--update' : ''}">${safeActionText} <i class="fas fa-arrow-right"></i></span>
                            </div>
                        ` : ''}
                    </div>
                </div>
            `;
        }).join('');

        container.querySelectorAll('.notif-icon-box[data-icon-bg]').forEach(box => {
            if (!box.classList.contains('notif-icon-box--update')) {
                box.style.backgroundColor = box.dataset.iconBg;
            }
            const img = box.querySelector('img.notif-update-thumb');
            if (img) {
                img.addEventListener('error', () => {
                    const fallbackIcon = sanitizeFaIconClass(box.dataset.fallbackIcon, 'fa-exclamation-triangle');
                    box.classList.remove('notif-icon-box--update');
                    if (box.dataset.iconBg) box.style.backgroundColor = box.dataset.iconBg;
                    box.innerHTML = `<i class="fas ${fallbackIcon}" aria-hidden="true"></i>`;
                }, { once: true });
            }
        });

        container.querySelectorAll('.notif-item').forEach(item => {
            item.addEventListener('click', (e) => {
                if (e.target.closest('.notif-dismiss-btn')) return;
                const id = item.dataset.notifId;
                if (id) window.handleNotificationClick(id);
            });
        });
        container.querySelectorAll('.notif-dismiss-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = btn.dataset.dismissId;
                if (id) window.dismissNotification(id);
            });
        });
    }

    // ============================================
    // TOAST / BANNER FLUTUANTE PREMIUM (POP-IN)
    // ============================================
    function showPremiumNotificationBanner(notif) {
        if (!notif) return;

        // Verifica se já existe um banner ativo
        let banner = document.getElementById('tonuFloatingAlertBanner');
        if (!banner) {
            banner = document.createElement('div');
            banner.id = 'tonuFloatingAlertBanner';
            banner.className = 'floating-alert-banner';
            document.body.appendChild(banner);
        }

        const isUpdate = !!notif.isUpdateHighlight || notif.type === 'update';
        const isDanger = notif.type === 'danger';
        const isWarning = notif.type === 'warning';
        const isSuccess = notif.type === 'success';
        const color = isUpdate ? '#DC2626' : (isDanger ? '#FF7675' : (isWarning ? '#FDCB6E' : (isSuccess ? '#00B894' : '#4338CA')));

        const safeTitle = typeof sanitizeString === 'function' ? sanitizeString(notif.title || '') : (notif.title || '');
        const safeMessage = typeof sanitizeString === 'function' ? sanitizeString(notif.message || '') : (notif.message || '');

        const rawLink = notif.link || '';
        const safeLink = isSafeUrl(rawLink) ? rawLink.trim() : '#';
        const hasValidLink = safeLink !== '#';
        const isUpdateAction = notif.action === 'applyPwaUpdate';
        const safeThumb = notif.thumbUrl && isSafeUrl(notif.thumbUrl) ? notif.thumbUrl.trim() : '';
        const safeBannerIcon = sanitizeFaIconClass(notif.icon, isUpdate ? 'fa-gift' : 'fa-bell');

        banner.innerHTML = `
            <div class="floating-alert-inner ${isUpdate ? 'update-highlight' : (notif.type || 'info')}">
                <div class="floating-alert-icon">
                    ${safeThumb
                        ? `<img class="floating-alert-thumb" src="${safeThumb.replace(/"/g, '&quot;')}" alt="TonuControle">`
                        : `<i class="fas ${safeBannerIcon}" aria-hidden="true"></i>`}
                </div>
                <div class="floating-alert-body">
                    <strong>${safeTitle}</strong>
                    <p>${safeMessage}</p>
                </div>
                <div class="floating-alert-actions">
                    ${isUpdateAction ? `
                        <button type="button" class="btn btn-sm floating-alert-btn-update" data-notif-update="1">
                            Atualizar
                        </button>
                    ` : (hasValidLink ? `
                        <button type="button" class="btn btn-sm btn-primary" data-notif-link="${safeLink.replace(/"/g, '&quot;')}">
                            Ver
                        </button>
                    ` : '')}
                    <button class="floating-alert-close" type="button" title="Fechar" aria-label="Fechar modal">
                        <i class="fas fa-times" aria-hidden="true"></i>
                    </button>
                </div>
            </div>
        `;
        const iconBox = banner.querySelector('.floating-alert-icon');
        if (iconBox && !isUpdate) iconBox.style.background = color;

        const updateBtn = banner.querySelector('[data-notif-update]');
        if (updateBtn) {
            updateBtn.addEventListener('click', () => {
                if (window.TonuPWAUpdater && typeof window.TonuPWAUpdater.applyUpdate === 'function') {
                    window.TonuPWAUpdater.applyUpdate();
                } else {
                    window.location.reload();
                }
            });
        }

        const btn = banner.querySelector('[data-notif-link]');
        if (btn) {
            btn.addEventListener('click', () => { 
                if (safeLink !== '#') window.location.href = safeLink; 
            });
        }

        const closeBtn = banner.querySelector('.floating-alert-close');
        if (closeBtn) {
            closeBtn.addEventListener('click', function () {
                banner.classList.remove('show');
            });
        }

        banner.classList.add('show');

        // Auto dispensar após 7 segundos (ou 12s se for destaque de atualização)
        clearTimeout(banner._timeout);
        banner._timeout = setTimeout(() => {
            banner.classList.remove('show');
        }, isUpdate ? 12000 : 7000);
    }

    // Check system notifications (due bills, budget overruns, goals, dividends)
    async function checkNotifications() {
        notifications = [];
        const today = new Date();
        const todayStr = getLocalISODate(today);
        const dismissed = getDismissedIds();

        try {
            // 1. Check offline/online bills
            let bills = [];
            let user = null;

            try {
                if (window.supabaseOffline) {
                    user = await window.supabaseOffline.isAuthenticated();
                }
                if (!user && window.supabaseClient?.auth?.getUser) {
                    user = (await window.supabaseClient.auth.getUser())?.data?.user;
                }
                if (!user && window.currentUser) {
                    user = window.currentUser;
                }
            } catch {}

            const userId = user?.id || 'offline_user';

            if (user && window.supabaseClient) {
                try {
                    const { data } = await window.supabaseClient
                        .from('transactions')
                        .select('*')
                        .eq('user_id', user.id)
                        .eq('type', 'expense')
                        .eq('is_bill', true)
                        .eq('paid', false);
                    if (data && data.length > 0) bills = data;
                } catch (e) {
                    console.warn('Fallback para bills locais:', e);
                }
            }

            if (bills.length === 0) {
                const localBills = localStorage.getItem('tonu_bills_' + userId) || localStorage.getItem('tonu_bills_offline_user');
                if (localBills) {
                    try { bills = JSON.parse(localBills).filter(b => !b.paid); } catch {}
                }
            }

            // Also check transactions marked as bills in local storage
            if (bills.length === 0) {
                const localTx = localStorage.getItem('tonu_transactions_' + userId) || localStorage.getItem('tonu_transactions_offline_user');
                if (localTx) {
                    try {
                        const parsed = JSON.parse(localTx);
                        bills = parsed.filter(t => (t.is_bill || t.isBill) && !t.paid && (t.type === 'expense' || t.amount < 0));
                    } catch {}
                }
            }

            // Evaluate bills
            let overdueCount = 0;
            let dueSoonCount = 0;
            let firstUrgentNotif = null;

            bills.forEach(bill => {
                const billDate = bill.date || bill.due_date;
                const billTitle = bill.description || bill.name || 'Conta a Pagar';
                if (billDate) {
                    const billId = bill.id || String(billDate) + '_' + String(bill.amount);
                    const billAmount = Math.abs(Number(bill.amount) || 0);
                    const dueObj = (typeof window.parseLocalDate === 'function') ? window.parseLocalDate(billDate) : new Date(billDate + 'T12:00:00');
                    const dueTime = dueObj.getTime();

                    if (billDate < todayStr) {
                        const overdueDays = Math.max(1, Math.round((today.getTime() - dueTime) / (1000 * 60 * 60 * 24)));
                        // Ignorar contas muito antigas (>30 dias) para manter o feed focado no dia a dia
                        if (overdueDays <= 30) {
                            overdueCount++;
                            const notifId = 'bill_overdue_' + billId;
                            if (!dismissed[notifId]) {
                                const item = {
                                    id: notifId,
                                    type: 'danger',
                                    tag: 'Atrasada',
                                    icon: 'fa-exclamation-circle',
                                    title: `⚠️ Conta em atraso: ${billTitle}`,
                                    message: `⚠️ Conta ${billTitle} atrasada há ${overdueDays} dia${overdueDays > 1 ? 's' : ''} (${formatCurrency(billAmount)})`,
                                    link: 'bills.html',
                                    actionBtnText: 'Pagar Conta',
                                    priority: 1,
                                    isToday: overdueDays <= 3
                                };
                                notifications.push(item);
                                if (!firstUrgentNotif) firstUrgentNotif = item;
                            }
                        }
                    } else if (billDate === todayStr) {
                        dueSoonCount++;
                        const notifId = 'bill_due_today_' + billId;
                        if (!dismissed[notifId]) {
                            const item = {
                                id: notifId,
                                type: 'warning',
                                tag: 'Vence Hoje',
                                icon: 'fa-clock',
                                title: `⏰ Vence Hoje: ${billTitle}`,
                                message: `⏰ Conta ${billTitle} vence hoje (${formatCurrency(billAmount)})`,
                                link: 'bills.html',
                                actionBtnText: 'Pagar Conta',
                                priority: 2,
                                isToday: true
                            };
                            notifications.push(item);
                            if (!firstUrgentNotif) firstUrgentNotif = item;
                        }
                    } else {
                        const diffDays = Math.round((dueTime - today.getTime()) / (1000 * 60 * 60 * 24));
                        if (diffDays >= 1 && diffDays <= 3) {
                            dueSoonCount++;
                            const notifId = 'bill_due_soon_' + billId;
                            if (!dismissed[notifId]) {
                                const item = {
                                    id: notifId,
                                    type: 'info',
                                    tag: diffDays === 1 ? 'Vence Amanhã' : `Vence em ${diffDays}d`,
                                    icon: 'fa-calendar-alt',
                                    title: `📅 Vence em breve: ${billTitle}`,
                                    message: `📅 ${billTitle} vence em ${diffDays === 1 ? 'amanhã' : diffDays + ' dias'} (${formatCurrency(billAmount)})`,
                                    link: 'bills.html',
                                    actionBtnText: 'Ver Detalhes',
                                    priority: 4,
                                    isToday: false
                                };
                                notifications.push(item);
                            }
                        }
                    }
                }
            });

            // Update warning banner on dashboard if present (Apenas para contas atrasadas)
            const banner = document.getElementById('dueBillsWarningBanner');
            if (banner) {
                if (overdueCount > 0) {
                    banner.style.display = 'flex';
                    const titleEl = document.getElementById('dueBannerTitle');
                    const descEl = document.getElementById('dueBannerDesc');
                    if (titleEl) titleEl.textContent = `⚠️ Atenção: Você tem ${overdueCount} conta(s) em atraso!`;
                    if (descEl) descEl.textContent = 'Acesse a lista e efetue o pagamento para regularizar suas finanças.';
                } else if (dueSoonCount > 0) {
                    banner.style.display = 'flex';
                    const titleEl = document.getElementById('dueBannerTitle');
                    const descEl = document.getElementById('dueBannerDesc');
                    if (titleEl) titleEl.textContent = `⏰ Lembrete: Você tem ${dueSoonCount} conta(s) a vencer nos próximos dias.`;
                    if (descEl) descEl.textContent = 'Evite juros organizando seus pagamentos com antecedência.';
                } else {
                    banner.style.display = 'none';
                }
            }

            // 2. Check Category Budget Limits & Overruns (notificações para o sininho)
            if (window.TonuBudget && user) {
                try {
                    let txs = [];
                    let cats = [];

                    if (window.supabaseClient) {
                        try {
                            const [tRes, cRes] = await Promise.all([
                                window.supabaseClient.from('transactions').select('*').eq('user_id', user.id),
                                window.supabaseClient.from('categories').select('*').eq('user_id', user.id)
                            ]);
                            txs = tRes.data || [];
                            cats = cRes.data || [];
                        } catch (e) {
                            console.warn('Fallback para cache local ao verificar limites:', e);
                        }
                    }

                    if (txs.length === 0) {
                        try {
                            const localTx = localStorage.getItem('tonu_transactions_' + user.id);
                            if (localTx) txs = JSON.parse(localTx);
                        } catch (e) {}
                    }

                    if (cats.length === 0) {
                        try {
                            const localCats = localStorage.getItem('tonu_categories_' + user.id);
                            if (localCats) cats = JSON.parse(localCats);
                        } catch (e) {}
                    }

                    const budgetProgress = window.TonuBudget.calculateCategoryProgress(user.id, txs, cats);
                    const exceededList = budgetProgress.filter(p => p.isExceeded);
                    const warningList = budgetProgress.filter(p => p.isWarning);

                    exceededList.forEach(p => {
                        const notifId = 'budget_exceeded_' + p.categoryId;
                        if (!dismissed[notifId]) {
                            notifications.push({
                                id: notifId,
                                type: 'danger',
                                tag: 'Limite Estourado',
                                icon: 'fa-exclamation-triangle',
                                title: `🚨 Limite Ultrapassado: ${p.name}`,
                                message: `Você gastou ${formatCurrency(p.spent)} do teto de ${formatCurrency(p.limit)} (${p.percentage.toFixed(0)}%). Excedeu em ${formatCurrency(p.spent - p.limit)}!`,
                                action: 'openBudgetModal',
                                link: 'settings.html',
                                actionBtnText: 'Ajustar Limite'
                            });
                        }
                    });

                    warningList.forEach(p => {
                        const notifId = 'budget_warning_' + p.categoryId;
                        if (!dismissed[notifId]) {
                            notifications.push({
                                id: notifId,
                                type: 'warning',
                                tag: 'Alerta de Teto',
                                icon: 'fa-chart-pie',
                                title: `⚠️ Perto do Limite: ${p.name}`,
                                message: `Você já consumiu ${p.percentage.toFixed(0)}% do teto (${formatCurrency(p.spent)} de ${formatCurrency(p.limit)}). Restam ${formatCurrency(p.remaining)}.`,
                                action: 'openBudgetModal',
                                link: 'settings.html',
                                actionBtnText: 'Ver Limites'
                            });
                        }
                    });

                } catch (bErr) {
                    console.warn('⚠️ Erro ao avaliar limites de orçamento:', bErr);
                }
            }

            // 3. Fila de Sincronização offline: gerenciada exclusivamente pelo indicador visual de sync (bolinha)
            // Se a fila estiver vazia (0 pendências), assegura a limpeza do App Badge nativo
            if (window.tonuSync) {
                try {
                    const queueCount = (typeof window.tonuSync.getPendingCount === 'function')
                        ? await window.tonuSync.getPendingCount()
                        : ((await window.tonuSync.getQueue?.())?.length || 0);
                    if (queueCount === 0) {
                        clearAppBadgeNative();
                    }
                } catch (_) {}
            }

            // 4. Check Dividends / Proventos (Recebidos hoje ou a receber em breve)
            const notifSettings = window.billNotificationManager ? window.billNotificationManager.settings : {};
            const remindDividends = notifSettings.remindDividends !== false;

            if (remindDividends) {
                let divList = [];

                if (user && window.supabaseClient) {
                    try {
                        const { data: dbDivs } = await window.supabaseClient
                            .from('dividends')
                            .select('*')
                            .eq('user_id', user.id);
                        if (dbDivs && dbDivs.length > 0) {
                            divList = dbDivs;
                        }
                    } catch (e) {
                        console.warn('Fallback para proventos locais ao checar notificações:', e);
                    }
                }

                if (divList.length === 0) {
                    const localDivs = localStorage.getItem('tonucontrole_dividends_' + userId) ||
                                      localStorage.getItem('tonu_dividends_' + userId) ||
                                      localStorage.getItem('tonu_dividends');
                    if (localDivs) {
                        try {
                            const parsed = JSON.parse(localDivs);
                            if (Array.isArray(parsed)) divList = parsed;
                        } catch {}
                    }
                }

                // Se houver allDividends no escopo global (ex: tela de investimentos)
                if (divList.length === 0 && Array.isArray(window.allDividends) && window.allDividends.length > 0) {
                    divList = window.allDividends;
                }

                const pushedDividendsKey = 'tonu_pushed_dividends_' + todayStr;
                let pushedToday = {};
                try {
                    pushedToday = JSON.parse(localStorage.getItem(pushedDividendsKey) || '{}');
                } catch {}

                divList.forEach(div => {
                    const payIso = getDividendISODate(div);
                    if (!payIso) return;

                    const ticker = (div.ticker || 'ATIVO').toUpperCase();
                    const typeLabel = div.type || 'Provento';
                    const divKey = div.id || `${ticker}_${payIso}_${div.total_value}`;

                    // Calcular valor líquido se for JCP ou net_value
                    let totalVal = 0;
                    const jcpTax = (typeof window !== 'undefined' && window.TONU_JCP_TAX_RATE !== undefined) ? window.TONU_JCP_TAX_RATE : (typeof globalThis !== 'undefined' ? globalThis.TONU_JCP_TAX_RATE : 0);
                    if (div.net_value !== undefined && div.net_value !== null && Number(div.net_value) > 0) {
                        totalVal = Number(div.net_value);
                    } else if (div.total_value !== undefined && div.total_value !== null && Number(div.total_value) > 0) {
                        const raw = Number(div.total_value);
                        const isJCP = typeLabel.toUpperCase().includes('JCP');
                        totalVal = isJCP ? raw * (1 - jcpTax) : raw;
                    } else if (div.quantity && div.unit_value) {
                        const calc = Number(div.quantity) * Number(div.unit_value);
                        const isJCP = typeLabel.toUpperCase().includes('JCP');
                        totalVal = isJCP ? calc * (1 - jcpTax) : calc;
                    }

                    // A) Provento Creditado HOJE
                    if (payIso === todayStr) {
                        const notifId = 'dividend_paid_' + divKey;
                        if (!dismissed[notifId]) {
                            const item = {
                                id: notifId,
                                type: 'success',
                                tag: 'Creditado Hoje',
                                icon: 'fa-money-bill-wave',
                                title: `💰 Provento Creditado: ${ticker}`,
                                message: `💰 Provento de ${ticker} creditado hoje (${formatCurrency(totalVal)})`,
                                link: 'investments.html#proventos',
                                actionBtnText: 'Ver Proventos',
                                priority: 3,
                                isToday: true
                            };
                            notifications.unshift(item);

                            // Alerta visual / sonoro / push se ainda não disparado hoje
                            if (!pushedToday[divKey]) {
                                pushedToday[divKey] = Date.now();
                                try {
                                    localStorage.setItem(pushedDividendsKey, JSON.stringify(pushedToday));
                                } catch {}

                                if (window.billNotificationManager?.settings?.sound) {
                                    window.billNotificationManager.playChime();
                                }
                                showPremiumNotificationBanner(item);

                                showNativeWebNotification(`💰 Provento Creditado: ${ticker}`, {
                                    body: `Você recebeu ${formatCurrency(totalVal)} de ${ticker} (${typeLabel}) hoje!`,
                                    icon: '/icons/icon-192x192.png?v=3.2.1',
                                    tag: 'dividend-paid-' + divKey
                                });
                            }
                        }
                    } else {
                        // B) Provento a Receber nos próximos 3 dias (1 a 3 dias)
                        const dueObj = (typeof window.parseLocalDate === 'function') ? window.parseLocalDate(payIso) : new Date(payIso + 'T12:00:00');
                        const nowObj = (typeof window.parseLocalDate === 'function') ? window.parseLocalDate(todayStr) : new Date(todayStr + 'T12:00:00');
                        const dueTime = dueObj.getTime();
                        const nowTime = nowObj.getTime();
                        const diffDays = Math.round((dueTime - nowTime) / (1000 * 60 * 60 * 24));

                        if (diffDays >= 1 && diffDays <= 3) {
                            const notifId = 'dividend_upcoming_' + divKey;
                            if (!dismissed[notifId]) {
                                const item = {
                                    id: notifId,
                                    type: 'info',
                                    tag: diffDays === 1 ? 'Cai Amanhã' : `Cai em ${diffDays}d`,
                                    icon: 'fa-chart-line',
                                    title: `📈 Provento a receber: ${ticker}`,
                                    message: `📈 ${ticker} cai em ${diffDays === 1 ? 'amanhã' : diffDays + ' dias'} (${formatCurrency(totalVal)})`,
                                    link: 'investments.html#proventos',
                                    actionBtnText: 'Ver Proventos',
                                    priority: 4,
                                    isToday: false
                                };
                                notifications.push(item);
                            }
                        }
                    }
                });
            }

            // 5. Metas: Quase lá! (>= 90% e < 100%)
            try {
                let goalsList = [];
                if (user && window.supabaseClient) {
                    try {
                        const { data: dbGoals } = await window.supabaseClient
                            .from('goals')
                            .select('*')
                            .eq('user_id', user.id);
                        if (dbGoals && dbGoals.length > 0) goalsList = dbGoals;
                    } catch (e) {
                        console.warn('Fallback para metas locais:', e);
                    }
                }
                if (goalsList.length === 0) {
                    const localGoals = localStorage.getItem('tonu_goals_' + userId) ||
                                       localStorage.getItem('tonu_goals_offline_user') ||
                                       localStorage.getItem('tonu_goals');
                    if (localGoals) {
                        try {
                            const parsed = JSON.parse(localGoals);
                            if (Array.isArray(parsed)) goalsList = parsed;
                        } catch {}
                    }
                }
                if (goalsList.length === 0 && Array.isArray(window.allGoals) && window.allGoals.length > 0) {
                    goalsList = window.allGoals;
                }

                goalsList.forEach(g => {
                    if (!g || g.completed) return;
                    const tgt = Number(g.target_amount) || 0;
                    const cur = Number(g.current_amount) || 0;
                    if (tgt > 0 && cur < tgt) {
                        const pct = cur / tgt;
                        if (pct >= 0.90 && pct < 1.0) {
                            const remaining = tgt - cur;
                            const goalTitle = g.title || g.name || 'Meta';
                            const notifId = 'goal_near_' + (g.id || goalTitle);
                            if (!dismissed[notifId]) {
                                notifications.push({
                                    id: notifId,
                                    type: 'info',
                                    tag: 'Quase lá!',
                                    icon: 'fa-bullseye',
                                    title: `🎯 Quase lá! Meta: ${goalTitle}`,
                                    message: `🎯 Quase lá! Faltam ${formatCurrency(remaining)} para atingir a meta ${goalTitle}.`,
                                    link: 'goals.html',
                                    actionBtnText: 'Ver Metas',
                                    priority: 4,
                                    isToday: true
                                });
                            }
                        }
                    }
                });
            } catch (goalErr) {
                console.warn('Erro ao checar metas:', goalErr);
            }

            // 6. Integração com histórico do Supabase (notification_log) - Estritamente últimos 3 dias
            if (user && window.supabaseClient && isNotificationLogAvailable) {
                try {
                    const threeDaysAgoIso = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
                    const { data: logData, error: logErr } = await window.supabaseClient
                        .from('notification_log')
                        .select('*')
                        .eq('user_id', user.id)
                        .gte('created_at', threeDaysAgoIso)
                        .is('dismissed_at', null)
                        .order('created_at', { ascending: false })
                        .limit(30);

                    if (logErr) {
                        if (logErr.status === 403 || logErr.code === '42501' || logErr.code === '42P01' || logErr.status === 404) {
                            isNotificationLogAvailable = false;
                        }
                        throw logErr;
                    }

                    if (logData && logData.length > 0) {
                        const threeDaysAgoMs = Date.now() - 3 * 24 * 60 * 60 * 1000;
                        logData.forEach(item => {
                            const notifId = 'log_' + item.id;
                            if (dismissed[notifId]) return;

                            // Ignorar estritamente se mais antigo que 3 dias
                            if (item.created_at) {
                                const t = new Date(item.created_at).getTime();
                                if (!isNaN(t) && t < threeDaysAgoMs) return;
                            }

                            if (item.read_at) {
                                markAsReadSilently(notifId);
                            }
                            const isAppUpdateLog = item.type === 'app_update' || item.type === 'app-update';
                            const rawIcon = String(item.icon || '');
                            const isImageIcon = rawIcon.startsWith('/') || rawIcon.startsWith('http') || rawIcon.startsWith('icons/');
                            const resolvedThumb = isAppUpdateLog
                                ? (isImageIcon ? resolveUpdateAssetPath(rawIcon) : resolveUpdateAssetPath('icons/icon-natal-192x192.png?v=3.3.3'))
                                : '';
                            notifications.push({
                                id: notifId,
                                logId: item.id,
                                type: isAppUpdateLog ? 'update' : (item.type === 'danger' ? 'danger' : (item.type === 'bills' ? 'warning' : 'info')),
                                isUpdateHighlight: isAppUpdateLog,
                                tag: isAppUpdateLog ? 'ATUALIZAÇÃO' : (item.type === 'bills' ? 'Conta' : (item.type === 'dividends_credited' ? 'Provento' : (item.type === 'goals' ? 'Meta' : 'Alerta'))),
                                icon: resolveLogIconClass(item),
                                thumbUrl: resolvedThumb,
                                title: item.title,
                                message: item.body,
                                link: item.url || '#',
                                action: isAppUpdateLog ? 'applyPwaUpdate' : undefined,
                                actionBtnText: isAppUpdateLog ? 'Atualizar agora' : 'Visualizar',
                                isFromLog: true,
                                createdAt: item.created_at,
                                isRead: !!item.read_at,
                                priority: isAppUpdateLog ? 0 : (item.type === 'danger' ? 1 : (item.type === 'bills' ? 2 : 4))
                            });
                        });
                    }
                } catch (logErr) {
                    if (logErr && (logErr.status === 403 || logErr.code === '42501' || logErr.code === '42P01' || logErr.status === 404)) {
                        isNotificationLogAvailable = false;
                    }
                    console.warn('[Notifications] notification_log não disponível ou restrito (403/404):', logErr?.message || logErr);
                }
            }

            // Se houver atualização de PWA pendente (Service Worker em waiting), destacar no topo
            if (window.__tonuSwUpdateState && window.__tonuSwUpdateState.available && !dismissed[PWA_UPDATE_NOTIF_ID]) {
                notifications = notifications.filter(n => n.id !== PWA_UPDATE_NOTIF_ID);
                notifications.unshift(buildPwaUpdateNotification(window.__tonuSwUpdateState));
            }

            // Ordenação: Atualização do App (0) -> Urgentes (1) -> Hoje (2) -> Proventos Hoje (3) -> Próximos dias/Metas (4)
            notifications.sort((a, b) => {
                const pA = typeof a.priority === 'number' ? a.priority : (a.type === 'danger' ? 1 : (a.type === 'warning' ? 2 : (a.type === 'success' ? 3 : 4)));
                const pB = typeof b.priority === 'number' ? b.priority : (b.type === 'danger' ? 1 : (b.type === 'warning' ? 2 : (b.type === 'success' ? 3 : 4)));
                if (pA !== pB) return pA - pB;
                const tA = a.createdAt ? new Date(a.createdAt).getTime() : 0;
                const tB = b.createdAt ? new Date(b.createdAt).getTime() : 0;
                return tB - tA;
            });

        } catch (err) {
            console.warn('⚠️ Erro ao checar notificações:', err);
        }

        updateNotificationBadge();
        renderNotificationList();
    }

    // Dismiss / Clear all notifications permanently
    function clearAllNotifications() {
        notifications.forEach(n => {
            saveDismissedId(n.id);
        });
        notifications = [];
        clearAppBadgeNative();
        updateNotificationBadge();
        renderNotificationList();

        const banner = document.getElementById('dueBillsWarningBanner');
        if (banner) banner.style.display = 'none';

        if (window.supabaseClient) {
            window.supabaseClient.auth.getSession().then(s => {
                const uid = s?.data?.session?.user?.id || window.currentUser?.id;
                if (uid) {
                    window.supabaseClient
                        .from('notification_log')
                        .update({ dismissed_at: new Date().toISOString() })
                        .eq('user_id', uid)
                        .is('dismissed_at', null)
                        .then(() => {
                            if (typeof window.loadNotificationHistory === 'function') {
                                window.loadNotificationHistory();
                            }
                        })
                        .catch(() => {});
                }
            }).catch(() => {});
        }

        if (window.showToast) {
            window.showToast('Todas as notificações foram limpas e arquivadas!', 'success');
        }
    }

    // ============================================
    // HISTÓRICO DE NOTIFICAÇÕES (NOTIFICATION LOG)
    // ============================================
    function formatRelativeTime(dateIso) {
        if (!dateIso) return '';
        const now = Date.now();
        const diffMs = now - new Date(dateIso).getTime();
        const diffSec = Math.floor(diffMs / 1000);
        const diffMin = Math.floor(diffSec / 60);
        const diffHours = Math.floor(diffMin / 60);
        const diffDays = Math.floor(diffHours / 24);

        if (diffSec < 60) return 'há poucos instantes';
        if (diffMin < 60) return `há ${diffMin} minuto${diffMin > 1 ? 's' : ''}`;
        if (diffHours < 24) return `há ${diffHours} hora${diffHours > 1 ? 's' : ''}`;
        if (diffDays === 1) return 'ontem';
        if (diffDays < 30) return `há ${diffDays} dias`;
        return new Date(dateIso).toLocaleDateString('pt-BR');
    }

    async function loadNotificationHistory() {
        const containers = [
            document.getElementById('notifHistoryListContainer'),
            document.getElementById('mobileNotifHistoryListContainer')
        ].filter(Boolean);

        if (containers.length === 0) return;

        let user = window.currentUser;
        if (!user && window.supabaseClient?.auth) {
            try {
                const s = await window.supabaseClient.auth.getSession();
                user = s?.data?.session?.user;
            } catch (_) {}
        }

        if (!user || !window.supabaseClient || !isNotificationLogAvailable) {
            containers.forEach(c => {
                c.innerHTML = '';
                const wrap = document.createElement('div');
                Object.assign(wrap.style, {
                    textAlign: 'center',
                    padding: '20px',
                    color: 'var(--color-text-muted, #64748b)'
                });
                const p = document.createElement('p');
                Object.assign(p.style, { fontSize: '13px', margin: '0' });
                p.textContent = !isNotificationLogAvailable
                    ? 'Histórico em nuvem indisponível ou tabela não provisionada.'
                    : 'Faça login para visualizar o histórico de notificações.';
                wrap.appendChild(p);
                c.appendChild(wrap);
            });
            return;
        }

        try {
            const { data, error } = await window.supabaseClient
                .from('notification_log')
                .select('*')
                .eq('user_id', user.id)
                .order('created_at', { ascending: false })
                .limit(50);

            if (error) throw error;

            const historyUnread = data ? data.filter(d => !d.read_at).length : 0;
            const historyTotal = data ? data.length : 0;
            const historyBadge = document.getElementById('notifHistoryCountBadge');
            if (historyBadge) {
                historyBadge.textContent = historyUnread > 0 ? `${historyUnread} não lida(s)` : `${historyTotal} total`;
            }

            if (!data || data.length === 0) {
                containers.forEach(c => {
                    c.innerHTML = `
                        <div class="notif-hist-empty">
                            <i class="fas fa-inbox notif-hist-empty-icon"></i>
                            <p class="notif-hist-empty-text">Nenhum registro de notificação encontrado.</p>
                        </div>
                    `;
                    const box = c.querySelector('.notif-hist-empty');
                    const ic = c.querySelector('.notif-hist-empty-icon');
                    const p = c.querySelector('.notif-hist-empty-text');
                    if (box) Object.assign(box.style, { textAlign: 'center', padding: '24px', color: 'var(--color-text-muted, #64748b)' });
                    if (ic) Object.assign(ic.style, { fontSize: '24px', opacity: '0.5', marginBottom: '8px', display: 'block' });
                    if (p) Object.assign(p.style, { fontSize: '13px', margin: '0' });
                });
                return;
            }

            const html = data.map(item => {
                const isUnread = !item.read_at;
                const relativeTime = formatRelativeTime(item.created_at);
                const safeTitle = typeof sanitizeString === 'function' ? sanitizeString(item.title) : item.title;
                const safeBody = typeof sanitizeString === 'function' ? sanitizeString(item.body) : item.body;
                const safeId = typeof sanitizeString === 'function' ? sanitizeString(String(item.id || '')) : String(item.id || '');
                const safeUrl = typeof sanitizeString === 'function' ? sanitizeString(String(item.url || '')) : String(item.url || '');
                const isAppUpdateLog = item.type === 'app_update' || item.type === 'app-update';
                const icon = resolveLogIconClass(item);
                const iconColor = isAppUpdateLog ? '#DC2626' : (item.type === 'danger' ? '#FF7675' : (item.type === 'bills' ? '#E17055' : (item.type === 'dividends_credited' ? '#00B894' : '#4338CA')));

                return `
                    <div class="notif-history-item" data-history-id="${safeId}" data-history-url="${safeUrl}" data-unread="${isUnread ? '1' : '0'}" data-icon-color="${iconColor}">
                        <div class="notif-hist-icon-box">
                            <i class="fas ${icon} notif-hist-icon" aria-hidden="true"></i>
                        </div>
                        <div class="notif-hist-body">
                            <div class="notif-hist-top">
                                <strong class="notif-hist-title">${safeTitle}</strong>
                                <div class="notif-hist-meta">
                                    <span class="notif-hist-time">${relativeTime}</span>
                                    ${isUnread ? '<span class="notif-hist-dot" title="Não lida"></span>' : ''}
                                </div>
                            </div>
                            <div class="notif-hist-desc">${safeBody}</div>
                        </div>
                    </div>
                `;
            }).join('');

            containers.forEach(c => {
                c.innerHTML = html;
                c.querySelectorAll('.notif-history-item').forEach(el => {
                    const isUnread = el.dataset.unread === '1';
                    const iconColor = el.dataset.iconColor || '#4338CA';
                    Object.assign(el.style, {
                        display: 'flex', alignItems: 'flex-start', gap: '12px', padding: '10px 12px',
                        borderBottom: '1px solid var(--color-border-light, #f1f2f6)', cursor: 'pointer',
                        background: isUnread ? 'rgba(67, 56, 202, 0.06)' : 'transparent',
                        borderRadius: '8px', transition: 'background 0.15s ease', marginBottom: '4px'
                    });
                    const iconBox = el.querySelector('.notif-hist-icon-box');
                    if (iconBox) {
                        Object.assign(iconBox.style, {
                            width: '32px', height: '32px', borderRadius: '8px', background: `${iconColor}22`,
                            color: iconColor, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: '0'
                        });
                    }
                    const ic = el.querySelector('.notif-hist-icon');
                    if (ic) ic.style.fontSize = '13px';
                    const body = el.querySelector('.notif-hist-body');
                    if (body) Object.assign(body.style, { flex: '1', minWidth: '0' });
                    const top = el.querySelector('.notif-hist-top');
                    if (top) Object.assign(top.style, { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' });
                    const titleEl = el.querySelector('.notif-hist-title');
                    if (titleEl) Object.assign(titleEl.style, { fontSize: '13px', color: 'var(--color-text, #2d3436)', fontWeight: isUnread ? '700' : '600' });
                    const meta = el.querySelector('.notif-hist-meta');
                    if (meta) Object.assign(meta.style, { display: 'flex', alignItems: 'center', gap: '6px' });
                    const timeEl = el.querySelector('.notif-hist-time');
                    if (timeEl) Object.assign(timeEl.style, { fontSize: '11px', color: 'var(--color-text-muted, #64748b)', whiteSpace: 'nowrap' });
                    const dot = el.querySelector('.notif-hist-dot');
                    if (dot) Object.assign(dot.style, { width: '7px', height: '7px', background: '#0984e3', borderRadius: '50%', display: 'inline-block' });
                    const descEl = el.querySelector('.notif-hist-desc');
                    if (descEl) Object.assign(descEl.style, { fontSize: '12px', color: 'var(--color-text-light, #636e72)', marginTop: '2px' });

                    el.addEventListener('click', () => {
                        if (typeof window.markHistoryItemRead === 'function') {
                            window.markHistoryItemRead(el.dataset.historyId || '', el.dataset.historyUrl || '');
                        }
                    });
                });
            });
        } catch (err) {
            if (err && (err.status === 403 || err.code === '42501' || err.code === '42P01' || err.status === 404)) {
                isNotificationLogAvailable = false;
            }
            console.warn('[Notifications] Erro ao carregar notification_log:', err?.message || err);
            containers.forEach(c => {
                c.innerHTML = `
                    <div class="notif-hist-error">
                        <p class="notif-hist-error-text">Não foi possível carregar o histórico de notificações.</p>
                    </div>
                `;
                const errBox = c.querySelector('.notif-hist-error');
                const errP = c.querySelector('.notif-hist-error-text');
                if (errBox) Object.assign(errBox.style, { textAlign: 'center', padding: '20px', color: 'var(--color-danger, #ff7675)' });
                if (errP) Object.assign(errP.style, { fontSize: '12px', margin: '0' });
            });
        }
    }

    async function markHistoryItemRead(id, url) {
        if (!window.supabaseClient || !id) return;
        try {
            await window.supabaseClient
                .from('notification_log')
                .update({ read_at: new Date().toISOString() })
                .eq('id', id);
            await loadNotificationHistory();
            if (url && url !== '#' && isSafeUrl(url)) {
                window.location.href = url;
            }
        } catch (e) {
            console.warn('[Notifications] Erro ao marcar histórico como lido:', e);
        }
    }

    async function markAllHistoryRead() {
        if (!window.supabaseClient) return;
        let user = window.currentUser;
        if (!user && window.supabaseClient?.auth) {
            try {
                const s = await window.supabaseClient.auth.getSession();
                user = s?.data?.session?.user;
            } catch (_) {}
        }
        if (!user) return;

        try {
            const { error } = await window.supabaseClient
                .from('notification_log')
                .update({ read_at: new Date().toISOString() })
                .eq('user_id', user.id)
                .is('read_at', null);

            if (error) throw error;
            notifications.forEach(n => {
                markAsReadSilently(n.id);
            });
            clearAppBadgeNative();
            updateNotificationBadge();
            renderNotificationList();
            await loadNotificationHistory();
            if (window.showToast) {
                window.showToast('Todas as notificações foram marcadas como lidas! ✅', 'success');
            }
        } catch (e) {
            console.warn('[Notifications] Erro ao marcar todas como lidas:', e);
            if (window.showToast) {
                window.showToast('Erro ao atualizar histórico.', 'error');
            }
        }
    }

    async function clearNotificationHistory() {
        if (!window.supabaseClient) return;
        let user = window.currentUser;
        if (!user && window.supabaseClient?.auth) {
            try {
                const s = await window.supabaseClient.auth.getSession();
                user = s?.data?.session?.user;
            } catch (_) {}
        }
        if (!user) return;

        try {
            const { error } = await window.supabaseClient
                .from('notification_log')
                .delete()
                .eq('user_id', user.id);

            if (error) throw error;
            clearAppBadgeNative();
            await loadNotificationHistory();
            if (window.showToast) {
                window.showToast('Histórico de notificações limpo com sucesso! 🗑️', 'info');
            }
        } catch (e) {
            console.warn('[Notifications] Erro ao limpar histórico:', e);
            if (window.showToast) {
                window.showToast('Erro ao limpar histórico.', 'error');
            }
        }
    }

    // ============================================
    // BILL NOTIFICATION MANAGER
    // ============================================
    const billNotificationManager = {
        settings: {
            enabled: true,
            remindDaysBefore: [0, 1, 2, 3],
            remindOverdue: true,
            remindDividends: true,
            sound: true,
            vibrate: true,
            pushPrefs: {
                bills: true,
                dividends_credited: true,
                dividends_upcoming: true,
                goals: true,
                budgets: true
            }
        },

        loadSettings() {
            try {
                const saved = localStorage.getItem('tonu_notif_settings');
                if (saved) {
                    const parsed = JSON.parse(saved);
                    this.settings = Object.assign(this.settings, parsed);
                }
            } catch (e) {
                console.warn('Erro ao carregar tonu_notif_settings:', e);
            }
            return this.settings;
        },

        getPushPreferences() {
            return Object.assign({
                bills: true,
                dividends_credited: true,
                dividends_upcoming: true,
                goals: true,
                budgets: true,
                remind_days_before: this.settings.remindDaysBefore || [0, 1, 2, 3],
                remind_overdue: this.settings.remindOverdue !== false,
                sound: this.settings.sound !== false
            }, this.settings.pushPrefs || {});
        },

        async savePushPreferences(prefs) {
            const updated = Object.assign(this.getPushPreferences(), prefs);
            this.settings.pushPrefs = updated;
            this.saveSettings({ pushPrefs: updated });

            // 1. Obter usuário autenticado por múltiplas fontes
            let user = window.currentUser || (typeof currentUser !== 'undefined' ? currentUser : null);

            if (!user && window.supabaseClient?.auth) {
                try {
                    const sessionRes = await window.supabaseClient.auth.getSession();
                    user = sessionRes?.data?.session?.user;
                    if (!user) {
                        const userRes = await window.supabaseClient.auth.getUser();
                        user = userRes?.data?.user;
                    }
                } catch (e) {
                    console.warn('[Push] Erro ao obter usuário da sessão auth:', e);
                }
            }

            if (!user && window.supabaseOffline) {
                try {
                    user = await window.supabaseOffline.isAuthenticated();
                } catch (_) {}
            }

            if (!user) {
                try {
                    const s = sessionStorage.getItem('tonu_user') || localStorage.getItem('tonu_offline_session');
                    if (s) {
                        const p = JSON.parse(s);
                        user = p.user || p;
                    }
                } catch (_) {}
            }

            const userId = user?.id;
            console.log('[Push] Sincronizando push preferences para userId:', userId, updated);

            let syncSuccess = false;
            let syncError = null;

            if (userId && window.supabaseClient) {
                const nowIso = new Date().toISOString();

                // Tentativa 1: Update direto via Supabase Client
                try {
                    const { data, error } = await window.supabaseClient
                        .from('push_subscriptions')
                        .update({ 
                            preferences: updated,
                            updated_at: nowIso
                        })
                        .eq('user_id', userId)
                        .select();

                    if (!error && data && data.length > 0) {
                        console.log('✅ [Push] Preferências salvas no Supabase via client:', data);
                        syncSuccess = true;
                    } else if (error) {
                        console.warn('⚠️ [Push] Falha no update direto via client:', error);
                        syncError = error;
                    } else {
                        console.warn('⚠️ [Push] Update direto retornou 0 linhas atualizadas (possível restrição RLS ou sub inexistente):', data);
                    }
                } catch (err) {
                    console.warn('⚠️ [Push] Exceção no update direto:', err);
                    syncError = err;
                }

                // Tentativa 2: Fallback via Edge Function send-push (ignora restrições RLS através da service_role)
                if (!syncSuccess) {
                    const activeCreds = window.TonuSupabaseConfig && typeof window.TonuSupabaseConfig.getActiveCredentials === 'function'
                        ? window.TonuSupabaseConfig.getActiveCredentials()
                        : null;

                    if (!activeCreds || !activeCreds.supabaseUrl || !activeCreds.supabaseAnonKey) {
                        console.warn('⚠️ [Push] Credenciais centrais do Supabase indisponíveis ou bloqueadas; envio para send-push cancelado.');
                    } else {
                        try {
                            const supabaseUrl = activeCreds.supabaseUrl.replace(/\/+$/, '');
                            const supabaseKey = activeCreds.supabaseAnonKey;

                            const resp = await fetch(`${supabaseUrl}/functions/v1/send-push`, {
                                method: 'POST',
                                headers: {
                                    'Content-Type': 'application/json',
                                    'apikey': supabaseKey,
                                    'Authorization': `Bearer ${supabaseKey}`
                                },
                                body: JSON.stringify({
                                    mode: 'save-preferences',
                                    user_id: userId,
                                    preferences: updated
                                })
                            });

                            if (resp.ok) {
                                const resData = await resp.json();
                                if (resData.ok) {
                                    console.log('✅ [Push] Preferências salvas no Supabase via Edge Function:', resData);
                                    syncSuccess = true;
                                    syncError = null;
                                }
                            } else {
                                const errTxt = await resp.text();
                                console.warn('⚠️ [Push] Edge Function fallback falhou:', errTxt);
                            }
                        } catch (efErr) {
                            console.warn('⚠️ [Push] Erro de rede no Edge Function fallback:', efErr);
                        }
                    }
                }
            } else {
                console.warn('[Push] Não foi possível obter o ID do usuário para sincronização no Supabase.');
            }

            return { success: syncSuccess, error: syncError, updated };
        },

        saveSettings(newSettings) {
            this.settings = Object.assign(this.settings, newSettings);
            try {
                localStorage.setItem('tonu_notif_settings', JSON.stringify(this.settings));
            } catch (e) {}
            if (typeof window.renderNotificationSettingsUI === 'function') {
                window.renderNotificationSettingsUI();
            }
            return this.settings;
        },

        getPermissionState() {
            if (!('Notification' in window)) return 'unsupported';
            return Notification.permission;
        },

        async requestPermission() {
            if (!('Notification' in window)) {
                if (window.showToast) window.showToast('Seu navegador não suporta a API de Notificações Web.', 'warning');
                return false;
            }
            try {
                const permission = await Notification.requestPermission();
                const granted = permission === 'granted';
                this.saveSettings({ enabled: granted });
                if (granted) {
                    if (window.showToast) window.showToast('🔔 Permissão de notificações concedida com sucesso!', 'success');
                } else {
                    if (window.showToast) window.showToast('Permissão de notificações recusada ou bloqueada.', 'warning');
                }
                return granted;
            } catch (err) {
                console.warn('Erro ao solicitar permissão de notificação:', err);
                return false;
            }
        },

        playChime() {
            if (this.settings.sound) {
                playChime();
            }
        },

        async testNotification() {
            this.playChime();
            const testId = 'test_' + Date.now();
            const testItem = {
                id: testId,
                type: 'info',
                tag: 'Teste Premium',
                icon: 'fa-bell',
                title: 'Notificação Premium TonuControle',
                message: 'Seus alertas inteligentes e lembretes de contas estão configurados e ativos!',
                link: '#',
                actionBtnText: 'Tudo Certo'
            };

            notifications.unshift(testItem);
            updateNotificationBadge();
            renderNotificationList();

            // Exibir Banner Flutuante Premium in-app
            showPremiumNotificationBanner(testItem);

            // Push Notification Web (compatível com Desktop, Android Chrome e iOS Safari PWA)
            await showNativeWebNotification('TonuControle - Teste de Alerta', {
                body: 'Seus alertas e lembretes de contas estão ativos e funcionando perfeitamente!',
                icon: '/icons/icon-192x192.png?v=3.2.1',
                tag: 'tonu-test-' + Date.now()
            });

            if (window.showToast) {
                window.showToast('🔔 Notificação premium disparada com sucesso!', 'success');
            }
        },

        async checkDueBills(force) {
            await checkNotificationsThrottled(!!force);
            if (this.settings.sound && notifications.length > 0) {
                this.playChime();
            }
        }
    };

    billNotificationManager.loadSettings();

    // Close on click outside (fallback in case backdrop isn't clicked)
    document.addEventListener('click', (e) => {
        if (isDropdownOpen) {
            const dropdown = document.getElementById('notifDropdownMenu');
            const bellBtn = e.target && e.target.closest ? e.target.closest('#notifBellBtn, .notif-bell-btn') : null;
            if (dropdown && !dropdown.contains(e.target) && !bellBtn) {
                closeNotificationDropdown();
            }
        }
    });

    // Attach click events directly to all bell buttons in the document
    function attachBellListeners() {
        const bellButtons = document.querySelectorAll('#notifBellBtn, .notif-bell-btn');
        bellButtons.forEach(btn => {
            btn.dataset.notifBound = 'true';
            btn.onclick = function (e) {
                toggleNotificationDropdown(e);
            };
        });
    }

    // ============================================
    // PUSH EM TEMPO REAL (REALTIME PUSH)
    // ============================================
    async function sendRealtimePush(payload) {
        if (!navigator.onLine) return;
        try {
            if (!window.supabaseClient?.auth) return;
            const { data: { session } } = await window.supabaseClient.auth.getSession();
            if (!session) return;

            const activeCreds = window.TonuSupabaseConfig && typeof window.TonuSupabaseConfig.getActiveCredentials === 'function'
                ? window.TonuSupabaseConfig.getActiveCredentials()
                : null;
            if (!activeCreds || !activeCreds.supabaseUrl || !activeCreds.supabaseAnonKey) {
                console.warn('⚠️ [Realtime Push] Credenciais centrais do Supabase indisponíveis ou bloqueadas; envio cancelado.');
                return;
            }

            const supabaseUrl = activeCreds.supabaseUrl.replace(/\/+$/, '');
            const supabaseKey = activeCreds.supabaseAnonKey;

            await fetch(`${supabaseUrl}/functions/v1/send-push`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'apikey': supabaseKey,
                    'Authorization': 'Bearer ' + session.access_token
                },
                body: JSON.stringify({
                    user_id: session.user.id,
                    title: payload.title,
                    body: payload.body,
                    url: payload.url || 'pages/dashboard.html',
                    tag: payload.tag || 'realtime-' + Date.now()
                })
            });
        } catch (e) {
            console.warn('[Realtime Push] Falha:', e);
        }
    }

    async function testBadgeManually(count) {
        const val = Number(count) || 3;

        // No iOS e no navegador, a Badging API exige permissão de notificações concedida
        if ('Notification' in window && Notification.permission !== 'granted') {
            try {
                const perm = await Notification.requestPermission();
                if (perm !== 'granted') {
                    if (window.showToast) {
                        window.showToast('⚠️ No iPhone e PC, é necessário permitir notificações para o selo aparecer no ícone.', 'warning');
                    }
                    return;
                }
            } catch (e) {
                console.warn('[Badge] Falha ao solicitar permissão:', e);
            }
        }

        setAppBadgeNative(val);
        const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
        let msg = `Badge (${val}) ativado no ícone!`;
        if (isStandalone) {
            msg += ' Saia para a tela inicial do celular ou olhe a barra de tarefas do PC.';
        } else {
            msg += ' (Abra pelo ícone do app instalado para visualizar).';
        }
        if (window.showToast) {
            window.showToast(msg, 'success');
        } else {
            console.log(msg);
        }
    }

    function clearBadgeManually() {
        clearAppBadgeNative();
        if (window.showToast) {
            window.showToast('Badge removido do ícone!', 'info');
        }
    }

    let _lastNotifCheck = 0;
    let _checkingNotifs = false;
    const NOTIF_CHECK_MIN_INTERVAL = 30 * 1000;

    async function checkNotificationsThrottled(force = false) {
        const now = Date.now();
        if (_checkingNotifs) return;
        if (!force && (now - _lastNotifCheck) < NOTIF_CHECK_MIN_INTERVAL) return;
        _checkingNotifs = true;
        _lastNotifCheck = now;
        try {
            return await checkNotifications();
        } finally {
            _checkingNotifs = false;
        }
    }

    // Exports to Global Scope
    window.toggleNotificationDropdown = toggleNotificationDropdown;
    window.openNotificationDropdown = openNotificationDropdown;
    window.closeNotificationDropdown = closeNotificationDropdown;
    window.checkNotifications = checkNotificationsThrottled;
    window.updateNotificationBadge = updateNotificationBadge;
    window.clearAllNotifications = clearAllNotifications;
    window.dismissNotification = dismissNotification;
    window.setNotificationFilter = setNotificationFilter;
    window.handleNotificationClick = handleNotificationClick;
    window.billNotificationManager = billNotificationManager;
    window.showPremiumNotificationBanner = showPremiumNotificationBanner;
    window.playNotificationChime = playChime;
    window.loadNotificationHistory = loadNotificationHistory;
    window.markHistoryItemRead = markHistoryItemRead;
    window.markAllHistoryRead = markAllHistoryRead;
    window.clearNotificationHistory = clearNotificationHistory;
    window.sendRealtimePush = sendRealtimePush;
    window.clearAppBadgeNative = clearAppBadgeNative;
    window.setAppBadgeNative = setAppBadgeNative;
    window.testBadgeManually = testBadgeManually;
    window.clearBadgeManually = clearBadgeManually;

    // Initialization
    function initNotificationDropdownSystem() {
        // Limpar badge nativo ao abrir o app (inicialização DOMContentLoaded)
        clearAppBadgeNative();

        getNotificationDropdown();
        getNotificationBackdrop();
        attachBellListeners();
        if (window.__tonuSwUpdateState && window.__tonuSwUpdateState.available) {
            upsertPwaUpdateNotification(window.__tonuSwUpdateState, { triggerAlerts: true });
        }
        setTimeout(() => checkNotificationsThrottled(true), 300);
        setTimeout(loadNotificationHistory, 500);
        if (typeof window.renderNotificationSettingsUI === 'function') {
            window.renderNotificationSettingsUI();
        }
    }

    if (typeof window !== 'undefined') {
        window.addEventListener('pwa-update-available', (ev) => {
            upsertPwaUpdateNotification(ev && ev.detail, { triggerAlerts: true, force: true });
        });
    }

    if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
        navigator.serviceWorker.addEventListener('message', (event) => {
            if (event.data && event.data.type === 'PWA_PUSH_UPDATE_ANNOUNCEMENT') {
                const payload = event.data.payload || {};
                upsertPwaUpdateNotification({
                    version: '3.3.3',
                    title: payload.title || '🎄 Atualização de Natal do App disponível!',
                    message: payload.body || 'Tem novidade de Natal chegando no TonuControle. Toque para atualizar agora!',
                    iconUrl: payload.icon || resolveUpdateAssetPath('icons/icon-natal-192x192.png?v=3.3.3')
                }, { triggerAlerts: true, force: true });
            }
        });
    }

    // Limpar badge nativo ao abrir o app (DOMContentLoaded, visibilitychange, focus ou esvaziamento da fila de sync)
    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                clearAppBadgeNative();
            }
        });
        window.addEventListener('focus', () => {
            clearAppBadgeNative();
        });
        window.addEventListener('tonu:sync-queue-empty', () => {
            clearAppBadgeNative();
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initNotificationDropdownSystem);
    } else {
        initNotificationDropdownSystem();
    }

    // ============================================
    // PUSH SUBSCRIPTION REGISTRATION
    // ============================================
    const VAPID_PUBLIC_KEY = 'BNMcSCK8PEa7D2Ib8XRi1FbP60_UfsPrTYtjBpo0xN5wYilPxg7BCZrUvkr39Y9997cLTcGKXmoZuFOVTYhPRIE';

    function urlBase64ToUint8Array(base64String) {
        const padding = '='.repeat((4 - base64String.length % 4) % 4);
        const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
        const rawData = atob(base64);
        const outputArray = new Uint8Array(rawData.length);
        for (let i = 0; i < rawData.length; ++i) {
            outputArray[i] = rawData.charCodeAt(i);
        }
        // Retorna ArrayBuffer puro fatiado para compatibilidade estrita com iOS WebKit
        return outputArray.buffer.slice(0);
    }

    async function showNativeWebNotification(title, options = {}) {
        if (!('Notification' in window) || Notification.permission !== 'granted') return false;
        if (window.billNotificationManager && window.billNotificationManager.settings?.enabled === false) return false;

        const notifOptions = {
            body: options.body || '',
            icon: options.icon || '/icons/icon-192x192.png?v=3.2.1',
            badge: '/icons/icon-96x96.png?v=3.2.1',
            tag: options.tag || 'tonu-local-' + Date.now(),
            renotify: true,
            data: options.data || { url: './' }
        };

        if ('serviceWorker' in navigator) {
            try {
                const reg = await navigator.serviceWorker.ready;
                if (reg && typeof reg.showNotification === 'function') {
                    await reg.showNotification(title, notifOptions);
                    return true;
                }
            } catch (swErr) {
                console.warn('[Push] Falha em reg.showNotification, tentando fallback:', swErr);
            }
        }

        try {
            new Notification(title, notifOptions);
            return true;
        } catch (e) {
            console.warn('[Push] new Notification indisponível neste dispositivo:', e);
            return false;
        }
    }

    async function registerPushSubscription() {
        // Verificar suporte
        if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
            console.warn('[Push] Não suportado neste navegador/dispositivo');
            if (typeof window.showToast === 'function') {
                window.showToast('Push notifications não são suportadas neste dispositivo.', 'warning');
            }
            return { success: false, reason: 'unsupported' };
        }

        // iOS exige que seja PWA instalado (standalone)
        const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
        const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
        if (isIOS && !isStandalone) {
            console.warn('[Push] iOS: instale o PWA na Tela de Início primeiro');
            if (typeof window.showToast === 'function') {
                window.showToast('No iPhone, instale o PWA na Tela de Início para ativar Push.', 'warning');
            }
            return { success: false, reason: 'ios-not-standalone' };
        }

        // Pedir permissão (precisa ser após gesture do usuário)
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
            console.warn('[Push] Permissão negada');
            if (typeof window.showToast === 'function') {
                window.showToast('Permissão de notificações foi negada.', 'warning');
            }
            return { success: false, reason: 'permission-denied' };
        }

        try {
            const registration = await navigator.serviceWorker.ready;

            // Remove assinatura anterior potencialmente expirada/inválida (410) antes de gerar nova
            const existingSub = await registration.pushManager.getSubscription();
            const oldEndpoint = existingSub?.endpoint || '';
            if (existingSub) {
                try {
                    await existingSub.unsubscribe();
                } catch (unsubErr) {
                    console.warn('[Push] Aviso ao renovar assinatura antiga:', unsubErr);
                }
            }

            const subscription = await registration.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
            });

            // Enviar para o Supabase
            let user = window.currentUser || null;
            if (!user && window.supabaseClient?.auth) {
                const userRes = await window.supabaseClient.auth.getUser();
                user = userRes?.data?.user || null;
            }
            if (!user) {
                if (typeof window.showToast === 'function') {
                    window.showToast('Faça login para salvar suas notificações push.', 'warning');
                }
                return { success: false, reason: 'not-authenticated' };
            }

            if (oldEndpoint && oldEndpoint !== subscription.endpoint) {
                try {
                    await window.supabaseClient
                        .from('push_subscriptions')
                        .delete()
                        .eq('user_id', user.id)
                        .eq('endpoint', oldEndpoint);
                } catch (_) {}
            }

            const pushPrefs = billNotificationManager.getPushPreferences();
            const subJson = subscription.toJSON();
            const { error } = await window.supabaseClient
                .from('push_subscriptions')
                .upsert({
                    user_id: user.id,
                    endpoint: subJson.endpoint,
                    keys: subJson.keys,
                    user_agent: navigator.userAgent,
                    preferences: pushPrefs,
                    updated_at: new Date().toISOString()
                }, { onConflict: 'user_id,endpoint' });

            if (error) throw error;

            console.log('[Push] Subscription registrada com sucesso');
            if (typeof window.showToast === 'function') {
                window.showToast('🔔 Notificações Push nativas ativadas com sucesso!', 'success');
            }
            return { success: true, subscription };
        } catch (err) {
            console.error('[Push] Erro ao registrar subscription:', err);
            if (typeof window.showToast === 'function') {
                window.showToast('Erro ao ativar push: ' + (err.message || 'Falha na chave VAPID'), 'error');
            }
            return { success: false, reason: 'error', error: err.message };
        }
    }

    // ============================================
    // AUTO-RESTAURAÇÃO SILENCIOSA DE SUBSCRIPTION (iOS / Safari / PWA)
    // ============================================
    async function ensurePushSubscriptionSilent() {
        if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
            return;
        }

        // Só executa se a permissão já foi concedida previamente
        if (Notification.permission !== 'granted') {
            return;
        }

        const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
        const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
        if (isIOS && !isStandalone) {
            return;
        }

        try {
            const registration = await navigator.serviceWorker.ready;
            let subscription = await registration.pushManager.getSubscription();

            if (subscription) {
                console.log('[Push] Subscription existe? Sim');
            } else {
                console.log('[Push] Subscription existe? Não');
                try {
                    subscription = await registration.pushManager.subscribe({
                        userVisibleOnly: true,
                        applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
                    });
                    console.log(`[Push] Re-inscrição feita com sucesso: ${subscription.endpoint}`);
                } catch (subErr) {
                    console.warn(`[Push] Falha na re-inscrição: ${subErr?.message || subErr}`);
                    return;
                }
            }

            // Envia / atualiza silenciosamente no Supabase (upsert)
            if (subscription && window.supabaseClient) {
                let user = window.currentUser;
                if (!user && window.supabaseClient.auth) {
                    const sessionRes = await window.supabaseClient.auth.getSession();
                    user = sessionRes?.data?.session?.user;
                }

                if (user && user.id) {
                    const pushPrefs = billNotificationManager.getPushPreferences();
                    const subJson = subscription.toJSON();
                    const { error: upsertErr } = await window.supabaseClient
                        .from('push_subscriptions')
                        .upsert({
                            user_id: user.id,
                            endpoint: subJson.endpoint,
                            keys: subJson.keys,
                            user_agent: navigator.userAgent,
                            preferences: pushPrefs,
                            updated_at: new Date().toISOString()
                        }, { onConflict: 'user_id,endpoint' });
                    if (upsertErr) {
                        console.warn('[Push] Falha ao sincronizar subscription no Supabase:', upsertErr.message || upsertErr);
                    }
                }
            }
        } catch (err) {
            console.debug('[Push] Falha na verificação de subscription:', err?.message || err);
        }
    }

    async function unregisterPushSubscription() {
        if (!('serviceWorker' in navigator)) return;
        try {
            const registration = await navigator.serviceWorker.ready;
            const subscription = await registration.pushManager.getSubscription();
            if (subscription) {
                await subscription.unsubscribe();
                await window.supabaseClient
                    .from('push_subscriptions')
                    .delete()
                    .eq('endpoint', subscription.endpoint);
            }
            console.log('[Push] Subscription removida');
            if (typeof window.showToast === 'function') {
                window.showToast('Notificações Push desativadas.', 'info');
            }
        } catch (err) {
            console.error('[Push] Erro ao remover subscription:', err);
        }
    }

    // Expor globalmente
    window.registerPushSubscription = registerPushSubscription;
    window.unregisterPushSubscription = unregisterPushSubscription;
    window.ensurePushSubscriptionSilent = ensurePushSubscriptionSilent;
    window.showNativeWebNotification = showNativeWebNotification;
    window.getPushPreferences = () => billNotificationManager.getPushPreferences();
    window.savePushPreferences = (prefs) => billNotificationManager.savePushPreferences(prefs);

    function schedulePushSubscriptionSync() {
        setTimeout(ensurePushSubscriptionSilent, 1200);
        if (window.supabaseClient?.auth?.onAuthStateChange) {
            try {
                window.supabaseClient.auth.onAuthStateChange((event) => {
                    if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
                        setTimeout(ensurePushSubscriptionSilent, 300);
                    }
                });
            } catch (_) {}
        }
    }

    // Executa ao abrir o app (DOMContentLoaded) e quando a sessão autenticar
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', schedulePushSubscriptionSync);
    } else {
        schedulePushSubscriptionSync();
    }

    console.log('🔔 Notifications.js Premium carregado com sucesso!');
})();
