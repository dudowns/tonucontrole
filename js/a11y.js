// ============================================================================
// TONUCONTROLE - ACESSIBILIDADE GLOBAL (FOCUS TRAP UNIVERSAL & ARIA)
// Implementa:
//   - Focus Trap universal em modais (#quickAddModal, #modalGoal, #modalOperation, etc.)
//   - Restauração de foco para o botão acionador ao fechar o modal
//   - Garantia defensiva de aria-label e aria-hidden="true" em botões/ícones de fechar
// ============================================================================
(function (globalScope) {
    'use strict';

    var OVERLAY_SELECTOR = [
        '#quickAddModal',
        '#modalGoal',
        '#modalOperation',
        '.mobile-modal-overlay',
        '.bottom-sheet',
        '.modal-overlay',
        '.tonu-ui-overlay',
        '.tonu-ft-overlay',
        '.celebration-overlay',
        '.mob-cmd-overlay',
        '.tonu-reserve-modal-overlay'
    ].join(', ');

    var CLOSE_BUTTON_SELECTOR = [
        '.sheet-close-btn',
        '.sheet-close',
        '.modal-close',
        '#closeQuickAddModal',
        '.tonu-ui-modal-close',
        '.tonu-ft-close-btn',
        '.tonu-ft-close-import',
        '.settings-modal-close',
        '.tonu-reserve-modal-close',
        '.floating-alert-close',
        '#notifCloseBtn',
        '.mob-cmd-close'
    ].join(', ');

    var FOCUSABLE_SELECTOR = [
        'a[href]',
        'area[href]',
        'button:not([disabled])',
        'input:not([disabled]):not([type="hidden"])',
        'select:not([disabled])',
        'textarea:not([disabled])',
        '[tabindex]:not([tabindex="-1"])',
        '[contenteditable="true"]'
    ].join(', ');

    var modalStack = [];
    var lastInteractedTrigger = null;
    var lastInteractionAt = 0;
    var observerInstance = null;
    var isInitialized = false;

    function nowMs() {
        return Date.now();
    }

    function isConnectedNode(el) {
        if (!el) return false;
        if (typeof el.isConnected === 'boolean') return el.isConnected;
        if (typeof document !== 'undefined' && document.body) {
            return el === document.body || (typeof document.body.contains === 'function' && document.body.contains(el));
        }
        return true;
    }

    function hasClass(el, cls) {
        return !!(el && el.classList && typeof el.classList.contains === 'function' && el.classList.contains(cls));
    }

    function getComputedDisplay(el) {
        if (!el) return '';
        if (el.style && el.style.display) return el.style.display;
        if (typeof globalScope.getComputedStyle === 'function') {
            try {
                return globalScope.getComputedStyle(el).display || '';
            } catch (_) {
                return '';
            }
        }
        return '';
    }

    function getComputedVisibility(el) {
        if (!el) return '';
        if (el.style && el.style.visibility) return el.style.visibility;
        if (typeof globalScope.getComputedStyle === 'function') {
            try {
                return globalScope.getComputedStyle(el).visibility || '';
            } catch (_) {
                return '';
            }
        }
        return '';
    }

    function isElementVisible(el, boundaryEl) {
        if (!el || !isConnectedNode(el)) return false;
        if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') return false;
        if (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled')) return false;

        var cur = el;
        while (cur && cur !== boundaryEl) {
            if (typeof cur.hasAttribute === 'function' && cur.hasAttribute('hidden')) return false;
            if (hasClass(cur, 'hidden')) return false;
            var disp = getComputedDisplay(cur);
            if (disp === 'none') return false;
            var vis = getComputedVisibility(cur);
            if (vis === 'hidden' || vis === 'collapse') return false;
            cur = cur.parentElement || null;
        }

        return true;
    }

    function getFocusableElements(container) {
        if (!container || typeof container.querySelectorAll !== 'function') return [];
        var candidates = container.querySelectorAll(FOCUSABLE_SELECTOR);
        var result = [];
        for (var i = 0; i < candidates.length; i++) {
            var item = candidates[i];
            if (isElementVisible(item, container)) {
                result.push(item);
            }
        }
        return result;
    }

    function isModalOpen(modalEl) {
        if (!modalEl || !isConnectedNode(modalEl)) return false;
        if (hasClass(modalEl, 'hidden')) return false;
        if (typeof modalEl.hasAttribute === 'function' && modalEl.hasAttribute('hidden')) return false;

        var disp = modalEl.style ? modalEl.style.display : '';
        if (disp === 'none') return false;

        var ariaHidden = typeof modalEl.getAttribute === 'function' ? modalEl.getAttribute('aria-hidden') : null;
        var hasOpenClass = hasClass(modalEl, 'active') || hasClass(modalEl, 'show') || hasClass(modalEl, 'open');

        if (ariaHidden === 'true' && !hasOpenClass) {
            return false;
        }

        if (hasOpenClass) return true;
        if (disp === 'flex' || disp === 'block' || disp === 'grid') return true;

        if (
            hasClass(modalEl, 'tonu-ui-overlay') ||
            hasClass(modalEl, 'tonu-ft-overlay') ||
            hasClass(modalEl, 'tonu-reserve-modal-overlay')
        ) {
            return true;
        }

        // Caso especial: overlay container cujo filho .modal foi aberto diretamente com .show / sem .hidden
        if (hasClass(modalEl, 'modal-overlay') && typeof modalEl.querySelector === 'function') {
            var innerModal = modalEl.querySelector('.modal');
            if (innerModal && !hasClass(innerModal, 'hidden') && (hasClass(innerModal, 'show') || hasClass(innerModal, 'active') || hasClass(innerModal, 'open'))) {
                return true;
            }
        }

        return false;
    }

    function collectModalElements() {
        if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return [];
        var list = document.querySelectorAll(OVERLAY_SELECTOR);
        var unique = [];
        for (var i = 0; i < list.length; i++) {
            var el = list[i];
            if (unique.indexOf(el) === -1) {
                unique.push(el);
            }
        }
        // Também suporta diálogos independentes fora dos overlays padrão
        var standaloneDialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"], .modal.show, .modal.active');
        for (var j = 0; j < standaloneDialogs.length; j++) {
            var dlg = standaloneDialogs[j];
            var parentOverlay = typeof dlg.closest === 'function' ? dlg.closest(OVERLAY_SELECTOR) : null;
            if (!parentOverlay && unique.indexOf(dlg) === -1) {
                unique.push(dlg);
            }
        }
        return unique;
    }

    function findStackIndex(modalEl) {
        for (var i = 0; i < modalStack.length; i++) {
            if (modalStack[i].modal === modalEl) return i;
        }
        return -1;
    }

    function resolveOpenerElement(modalEl) {
        if (typeof document !== 'undefined') {
            var active = document.activeElement;
            if (
                active &&
                active !== document.body &&
                active !== document.documentElement &&
                isConnectedNode(active) &&
                (!modalEl || !modalEl.contains || !modalEl.contains(active))
            ) {
                return active;
            }
        }
        if (
            lastInteractedTrigger &&
            (nowMs() - lastInteractionAt) < 2500 &&
            isConnectedNode(lastInteractedTrigger) &&
            (!modalEl || !modalEl.contains || !modalEl.contains(lastInteractedTrigger))
        ) {
            return lastInteractedTrigger;
        }
        return null;
    }

    function enhanceModalA11y(root) {
        var scope = root && typeof root.querySelectorAll === 'function'
            ? root
            : (typeof document !== 'undefined' ? document : null);
        if (!scope) return;

        var closeButtons = scope.querySelectorAll(CLOSE_BUTTON_SELECTOR);
        for (var i = 0; i < closeButtons.length; i++) {
            var btn = closeButtons[i];
            if (typeof btn.getAttribute === 'function' && !btn.getAttribute('aria-label')) {
                btn.setAttribute('aria-label', 'Fechar modal');
            }
            if (typeof btn.querySelectorAll === 'function') {
                var innerIcons = btn.querySelectorAll('i.fas, i.far, i.fa, svg');
                for (var k = 0; k < innerIcons.length; k++) {
                    if (!innerIcons[k].getAttribute('aria-hidden')) {
                        innerIcons[k].setAttribute('aria-hidden', 'true');
                    }
                }
            }
        }

        var timesIcons = scope.querySelectorAll('i.fa-times');
        for (var j = 0; j < timesIcons.length; j++) {
            if (!timesIcons[j].getAttribute('aria-hidden')) {
                timesIcons[j].setAttribute('aria-hidden', 'true');
            }
        }
    }

    function moveInitialFocusIntoModal(modalEl) {
        if (!modalEl || typeof document === 'undefined') return;

        var active = document.activeElement;
        if (active && active !== document.body && typeof modalEl.contains === 'function' && modalEl.contains(active)) {
            return;
        }

        var focusTarget = null;
        if (typeof modalEl.querySelector === 'function') {
            var autoFocusEl = modalEl.querySelector('[autofocus]');
            if (autoFocusEl && isElementVisible(autoFocusEl, modalEl) && typeof autoFocusEl.focus === 'function') {
                focusTarget = autoFocusEl;
            }
        }

        if (!focusTarget) {
            var focusables = getFocusableElements(modalEl);
            if (focusables.length > 0) {
                focusTarget = focusables[0];
            }
        }

        if (focusTarget && typeof focusTarget.focus === 'function') {
            try {
                focusTarget.focus({ preventScroll: true });
            } catch (_) {
                focusTarget.focus();
            }
        } else if (typeof modalEl.focus === 'function') {
            if (!modalEl.hasAttribute('tabindex')) {
                modalEl.setAttribute('tabindex', '-1');
            }
            try {
                modalEl.focus({ preventScroll: true });
            } catch (_) {
                modalEl.focus();
            }
        }
    }

    function trapFocus(modalEl, explicitOpener) {
        if (!modalEl) return null;

        enhanceModalA11y(modalEl);

        if (typeof modalEl.getAttribute === 'function') {
            if (!modalEl.getAttribute('role')) modalEl.setAttribute('role', 'dialog');
            if (!modalEl.getAttribute('aria-modal')) modalEl.setAttribute('aria-modal', 'true');
        }

        var existingIdx = findStackIndex(modalEl);
        if (existingIdx !== -1) {
            var existingEntry = modalStack[existingIdx];
            modalStack.splice(existingIdx, 1);
            modalStack.push(existingEntry);
            return existingEntry;
        }

        var opener = (explicitOpener && isConnectedNode(explicitOpener))
            ? explicitOpener
            : resolveOpenerElement(modalEl);

        var entry = { modal: modalEl, opener: opener };
        modalStack.push(entry);
        moveInitialFocusIntoModal(modalEl);
        return entry;
    }

    function releaseFocus(modalEl) {
        var idx = findStackIndex(modalEl);
        if (idx === -1) return false;

        var entry = modalStack[idx];
        modalStack.splice(idx, 1);

        var nextActive = modalStack.length > 0 ? modalStack[modalStack.length - 1] : null;
        if (nextActive && isModalOpen(nextActive.modal)) {
            moveInitialFocusIntoModal(nextActive.modal);
            return true;
        }

        if (entry.opener && isConnectedNode(entry.opener) && typeof entry.opener.focus === 'function') {
            try {
                entry.opener.focus({ preventScroll: true });
            } catch (_) {
                entry.opener.focus();
            }
        }
        return true;
    }

    function syncModals() {
        // 1. Fechar entradas da pilha cujos modais fecharam ou saíram do DOM
        for (var i = modalStack.length - 1; i >= 0; i--) {
            var entry = modalStack[i];
            if (!isModalOpen(entry.modal)) {
                releaseFocus(entry.modal);
            }
        }

        // 2. Registrar novos modais abertos que ainda não estão na pilha
        var candidates = collectModalElements();
        for (var j = 0; j < candidates.length; j++) {
            var candidate = candidates[j];
            if (isModalOpen(candidate) && findStackIndex(candidate) === -1) {
                trapFocus(candidate);
            }
        }
    }

    function getTopModal() {
        for (var i = modalStack.length - 1; i >= 0; i--) {
            if (isModalOpen(modalStack[i].modal)) {
                return modalStack[i].modal;
            }
        }
        return null;
    }

    function handleKeydown(e) {
        if (!e || e.key !== 'Tab') return;

        syncModals();
        var activeModal = getTopModal();
        if (!activeModal) return;

        var focusables = getFocusableElements(activeModal);
        if (focusables.length === 0) {
            if (typeof e.preventDefault === 'function') e.preventDefault();
            if (typeof activeModal.focus === 'function') activeModal.focus();
            return;
        }

        var firstEl = focusables[0];
        var lastEl = focusables[focusables.length - 1];
        var currentActive = typeof document !== 'undefined' ? document.activeElement : null;
        var insideModal = !!(currentActive && typeof activeModal.contains === 'function' && activeModal.contains(currentActive));

        if (!insideModal) {
            if (typeof e.preventDefault === 'function') e.preventDefault();
            var targetOutside = e.shiftKey ? lastEl : firstEl;
            if (typeof targetOutside.focus === 'function') targetOutside.focus();
            return;
        }

        if (e.shiftKey) {
            if (currentActive === firstEl || currentActive === activeModal) {
                if (typeof e.preventDefault === 'function') e.preventDefault();
                if (typeof lastEl.focus === 'function') lastEl.focus();
            }
        } else {
            if (currentActive === lastEl) {
                if (typeof e.preventDefault === 'function') e.preventDefault();
                if (typeof firstEl.focus === 'function') firstEl.focus();
            }
        }
    }

    function recordInteraction(e) {
        if (!e || !e.target) return;
        var trigger = typeof e.target.closest === 'function'
            ? e.target.closest('button, a, [role="button"], [tabindex], input, select, textarea')
            : e.target;
        if (!trigger) return;

        var topModal = getTopModal();
        if (topModal && typeof topModal.contains === 'function' && topModal.contains(trigger)) {
            return;
        }
        lastInteractedTrigger = trigger;
        lastInteractionAt = nowMs();
    }

    function initA11y() {
        if (isInitialized || typeof document === 'undefined') return;
        isInitialized = true;

        enhanceModalA11y(document);
        syncModals();

        document.addEventListener('pointerdown', recordInteraction, true);
        document.addEventListener('mousedown', recordInteraction, true);
        document.addEventListener('keydown', function (e) {
            if (e && (e.key === 'Enter' || e.key === ' ')) {
                recordInteraction(e);
            }
            handleKeydown(e);
        }, true);

        if (typeof MutationObserver === 'function' && document.body) {
            observerInstance = new MutationObserver(function (mutations) {
                var shouldCheck = false;
                for (var i = 0; i < mutations.length; i++) {
                    var m = mutations[i];
                    if (m.type === 'childList') {
                        for (var a = 0; a < m.addedNodes.length; a++) {
                            var node = m.addedNodes[a];
                            if (node && node.nodeType === 1) {
                                enhanceModalA11y(node);
                            }
                        }
                        shouldCheck = true;
                    } else if (m.type === 'attributes') {
                        shouldCheck = true;
                    }
                }
                if (shouldCheck) {
                    syncModals();
                }
            });

            observerInstance.observe(document.body, {
                attributes: true,
                attributeFilter: ['class', 'style', 'hidden', 'aria-hidden'],
                childList: true,
                subtree: true
            });
        }
    }

    function resetStateForTests() {
        modalStack.length = 0;
        lastInteractedTrigger = null;
        lastInteractionAt = 0;
        if (observerInstance && typeof observerInstance.disconnect === 'function') {
            observerInstance.disconnect();
            observerInstance = null;
        }
        isInitialized = false;
    }

    var api = {
        getFocusableElements: getFocusableElements,
        isModalOpen: isModalOpen,
        trapFocus: trapFocus,
        releaseFocus: releaseFocus,
        syncModals: syncModals,
        enhanceModalA11y: enhanceModalA11y,
        handleKeydown: handleKeydown,
        getTopModal: getTopModal,
        initA11y: initA11y,
        resetStateForTests: resetStateForTests
    };

    if (globalScope) {
        globalScope.TonuA11y = api;
    }

    if (typeof document !== 'undefined') {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initA11y);
        } else {
            initA11y();
        }
    }

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
