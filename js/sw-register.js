// ============================================
// SERVICE WORKER, PWA IN-APP UPDATER & SEASONAL LOGO
// ============================================

(function () {
  'use strict';

  const NATAL_ASSET_VERSION = '3.3.3';
  const SESSION_DISMISS_KEY = 'tonu_pwa_update_banner_dismissed_v333';

  let activeRegistration = null;
  let waitingWorker = null;
  let notifiedWorker = null;
  let isReloadingForUpdate = false;

  function getRelativePrefix() {
    const p = window.location.pathname || '';
    if (p.includes('/pages/mobile/')) return '../../';
    if (p.includes('/pages/')) return '../';
    return './';
  }

  function resolveAssetUrl(relPath) {
    const clean = String(relPath || '').replace(/^\.\//, '').replace(/^\/+/, '');
    return getRelativePrefix() + clean;
  }

  function isDecemberChristmasSeason() {
    try {
      const params = new URLSearchParams(window.location.search || '');
      if (params.get('natal') === '0') return false;
      if (params.get('natal') === '1') return true;
      const override = localStorage.getItem('tonu_natal_theme');
      if (override === '0') return false;
      if (override === '1') return true;
    } catch (_) {}
    return new Date().getMonth() === 11;
  }

  function applySeasonalChristmasLogo() {
    if (!isDecemberChristmasSeason()) return;
    document.documentElement.classList.add('tonu-natal-season');

    const festiveSrc = resolveAssetUrl('icons/logo-natal.png?v=' + NATAL_ASSET_VERSION);
    const selectors = [
      '.brand-icon img',
      '.app-icon img',
      '#logoAnimado',
      '#loginLogo',
      '.onboarding-logo',
      '.tonu-pl-logo-core img',
      'img[src*="icons/logo.png"]'
    ];

    document.querySelectorAll(selectors.join(', ')).forEach((img) => {
      if (!img || img.dataset.natalApplied === '1') return;
      const currentSrc = img.getAttribute('src') || '';
      if (!currentSrc.includes('logo.png')) return;

      img.dataset.defaultLogoSrc = currentSrc;
      img.dataset.natalApplied = '1';
      img.classList.add('tonu-natal-logo');

      img.addEventListener('error', function fallbackOnErr() {
        img.removeEventListener('error', fallbackOnErr);
        if (img.dataset.defaultLogoSrc) {
          img.src = img.dataset.defaultLogoSrc;
        }
      });

      img.src = festiveSrc;
    });
  }

  // Remove qualquer resíduo de botão de instalação interno do app
  function removeInternalInstallButtons() {
    const existingBtn = document.getElementById('pwaInstallBtn');
    if (existingBtn && existingBtn.parentNode) {
      existingBtn.parentNode.removeChild(existingBtn);
    }
  }

  function renderUpdateBanner(detail) {
    if (!document.body) return;
    if (sessionStorage.getItem(SESSION_DISMISS_KEY) === '1' && !(detail && detail.forceBanner)) {
      return;
    }

    let banner = document.getElementById('tonuPwaUpdateBanner');
    if (banner) {
      banner.classList.remove('is-hidden');
      return;
    }

    banner = document.createElement('div');
    banner.id = 'tonuPwaUpdateBanner';
    banner.className = 'tonu-pwa-update-banner';
    banner.setAttribute('role', 'status');
    banner.setAttribute('aria-live', 'polite');

    const inner = document.createElement('div');
    inner.className = 'tonu-pwa-update-banner__inner';

    const media = document.createElement('div');
    media.className = 'tonu-pwa-update-banner__media';

    const logoImg = document.createElement('img');
    logoImg.className = 'tonu-pwa-update-banner__logo';
    logoImg.src = (detail && detail.logoUrl) || resolveAssetUrl('icons/logo-natal.png?v=' + NATAL_ASSET_VERSION);
    logoImg.alt = 'TonuControle Natal';
    logoImg.addEventListener('error', function () {
      logoImg.src = resolveAssetUrl('icons/logo.png');
    });
    media.appendChild(logoImg);

    const copy = document.createElement('div');
    copy.className = 'tonu-pwa-update-banner__copy';

    const badgeRow = document.createElement('div');
    badgeRow.className = 'tonu-pwa-update-banner__kicker-row';

    const kicker = document.createElement('span');
    kicker.className = 'tonu-pwa-update-banner__badge';
    kicker.textContent = 'NOVIDADE DE NATAL';
    badgeRow.appendChild(kicker);

    const title = document.createElement('strong');
    title.className = 'tonu-pwa-update-banner__title';
    title.textContent = '🎄 Atualização de Natal disponível!';

    const subtitle = document.createElement('span');
    subtitle.className = 'tonu-pwa-update-banner__subtitle';
    subtitle.textContent = 'Visual especial de dezembro com touca de Noel e melhorias prontas para aplicar.';

    copy.appendChild(badgeRow);
    copy.appendChild(title);
    copy.appendChild(subtitle);

    const actions = document.createElement('div');
    actions.className = 'tonu-pwa-update-banner__actions';

    const updateBtn = document.createElement('button');
    updateBtn.type = 'button';
    updateBtn.id = 'tonuPwaUpdateNowBtn';
    updateBtn.className = 'tonu-pwa-update-banner__btn-update';
    updateBtn.textContent = 'Atualizar agora';
    updateBtn.addEventListener('click', () => {
      applyUpdate();
    });

    const laterBtn = document.createElement('button');
    laterBtn.type = 'button';
    laterBtn.id = 'tonuPwaUpdateLaterBtn';
    laterBtn.className = 'tonu-pwa-update-banner__btn-later';
    laterBtn.textContent = 'Depois';
    laterBtn.addEventListener('click', () => {
      dismissUpdateBanner();
    });

    actions.appendChild(updateBtn);
    actions.appendChild(laterBtn);

    inner.appendChild(media);
    inner.appendChild(copy);
    inner.appendChild(actions);
    banner.appendChild(inner);

    document.body.appendChild(banner);
    requestAnimationFrame(() => {
      banner.classList.add('is-visible');
    });
  }

  function dismissUpdateBanner() {
    try {
      sessionStorage.setItem(SESSION_DISMISS_KEY, '1');
    } catch (_) {}
    const banner = document.getElementById('tonuPwaUpdateBanner');
    if (banner) {
      banner.classList.remove('is-visible');
      banner.classList.add('is-hidden');
    }
  }

  function notifyUpdateAvailable(registration, worker, options = {}) {
    if (!worker && registration && registration.waiting) {
      worker = registration.waiting;
    }
    if (!options.force && worker && notifiedWorker === worker) {
      return;
    }
    activeRegistration = registration || activeRegistration;
    if (worker) {
      waitingWorker = worker;
      notifiedWorker = worker;
    }

    const detail = {
      available: true,
      version: NATAL_ASSET_VERSION,
      title: '🎄 Atualização de Natal disponível!',
      message: 'Novo visual natalino e melhorias do aplicativo prontos para instalar.',
      logoUrl: resolveAssetUrl('icons/logo-natal.png?v=' + NATAL_ASSET_VERSION),
      iconUrl: resolveAssetUrl('icons/icon-natal-192x192.png?v=' + NATAL_ASSET_VERSION),
      registration: activeRegistration,
      worker: waitingWorker,
      forceBanner: !!options.force
    };

    window.__tonuSwUpdateState = detail;

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => renderUpdateBanner(detail), { once: true });
    } else {
      renderUpdateBanner(detail);
    }

    window.dispatchEvent(new CustomEvent('pwa-update-available', { detail }));
  }

  function applyUpdate() {
    const updateBtn = document.getElementById('tonuPwaUpdateNowBtn');
    if (updateBtn) {
      updateBtn.disabled = true;
      updateBtn.textContent = 'Atualizando...';
    }

    const targetWorker = waitingWorker || (activeRegistration && activeRegistration.waiting);
    if (targetWorker) {
      targetWorker.postMessage('SKIP_WAITING');
      // Fallback de segurança caso controllerchange atrase em WebViews específicas
      setTimeout(() => {
        if (!isReloadingForUpdate) {
          isReloadingForUpdate = true;
          window.location.reload();
        }
      }, 2500);
      return true;
    }

    // Caso o usuário dispare a atualização após anúncio push antes de concluir waiting
    if (activeRegistration && typeof activeRegistration.update === 'function') {
      activeRegistration.update().finally(() => {
        setTimeout(() => {
          window.location.reload();
        }, 800);
      });
      return true;
    }

    window.location.reload();
    return false;
  }

  async function checkForUpdate() {
    if (!activeRegistration && 'serviceWorker' in navigator) {
      try {
        activeRegistration = await navigator.serviceWorker.getRegistration();
      } catch (_) {}
    }
    if (!activeRegistration) return false;
    try {
      await activeRegistration.update();
      if (activeRegistration.waiting && navigator.serviceWorker.controller) {
        notifyUpdateAvailable(activeRegistration, activeRegistration.waiting, { force: true });
        return true;
      }
    } catch (err) {
      console.warn('[PWA Updater] Falha ao verificar atualização:', err);
    }
    return false;
  }

  function simulateUpdate() {
    try {
      sessionStorage.removeItem(SESSION_DISMISS_KEY);
    } catch (_) {}
    notifyUpdateAvailable(activeRegistration, waitingWorker, { force: true });
    return true;
  }

  // Exposição global controlada
  window.TonuPWAUpdater = {
    applyUpdate,
    checkForUpdate,
    simulateUpdate,
    dismissBanner: dismissUpdateBanner,
    isUpdateAvailable: () => !!(window.__tonuSwUpdateState && window.__tonuSwUpdateState.available),
    getUpdateState: () => window.__tonuSwUpdateState || null,
    applySeasonalChristmasLogo
  };

  let previewUpdateScheduled = false;
  function maybeRunPreviewUpdateTest() {
    if (previewUpdateScheduled) return;
    try {
      const params = new URLSearchParams(window.location.search || '');
      if (params.get('test_update') === '1') {
        previewUpdateScheduled = true;
        setTimeout(() => simulateUpdate(), 500);
      }
    } catch (_) {}
  }

  // Limpa resíduos antigos e aplica logo natalina em dezembro
  window.addEventListener('DOMContentLoaded', () => {
    removeInternalInstallButtons();
    applySeasonalChristmasLogo();
    maybeRunPreviewUpdateTest();
  });
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    removeInternalInstallButtons();
    applySeasonalChristmasLogo();
    maybeRunPreviewUpdateTest();
  }

  // Monitora evento nativo do Google Chrome / Edge
  window.addEventListener('beforeinstallprompt', () => {
    console.log('📲 PWA pronto para instalação nativa pelo navegador');
    removeInternalInstallButtons();
  });

  // Evento disparado quando o app é instalado
  window.addEventListener('appinstalled', () => {
    console.log('🎉 TonuControle instalado com sucesso via navegador!');
    removeInternalInstallButtons();
    if (typeof window.showToast === 'function') {
      window.showToast('🎉 TonuControle instalado com sucesso no seu dispositivo!', 'success');
    }
  });

  // Registro e monitoramento de atualização do Service Worker
  if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (isReloadingForUpdate) return;
      isReloadingForUpdate = true;
      window.location.reload();
    });

    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data && event.data.type === 'PWA_PUSH_UPDATE_ANNOUNCEMENT') {
        try { sessionStorage.removeItem(SESSION_DISMISS_KEY); } catch (_) {}
        checkForUpdate().then((hasWaiting) => {
          if (!hasWaiting) {
            notifyUpdateAvailable(activeRegistration, waitingWorker, { force: true });
          }
        });
      }
    });

    window.addEventListener('load', () => {
      let swPath = './sw.js';
      if (window.location.pathname.includes('/pages/mobile/')) {
        swPath = '../../sw.js';
      } else if (window.location.pathname.includes('/pages/')) {
        swPath = '../sw.js';
      }

      const swScope = swPath.replace('sw.js', '') || './';
      navigator.serviceWorker.register(swPath, { scope: swScope }).then((registration) => {
        activeRegistration = registration;
        console.log('👷 ServiceWorker registrado com escopo:', registration.scope);

        // Verifica atualizações ao iniciar
        registration.update().catch(() => {});

        // Se já existe um SW esperando (atualização baixada em segundo plano)
        if (registration.waiting && navigator.serviceWorker.controller) {
          notifyUpdateAvailable(registration, registration.waiting);
        }

        // Detecta nova versão baixada agora
        registration.addEventListener('updatefound', () => {
          const newWorker = registration.installing;
          if (!newWorker) return;

          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              notifyUpdateAvailable(registration, newWorker);
            }
          });
        });

        // Caso o usuário tenha clicado em um Push de atualização
        if (window.location.search.includes('pwa_update=1')) {
          setTimeout(() => checkForUpdate(), 400);
        }

        // Limpeza do app badge ao abrir
        if ('clearAppBadge' in navigator) {
          navigator.clearAppBadge().catch(() => {});
        }
        if (registration.active) {
          registration.active.postMessage({ type: 'CLEAR_APP_BADGE' });
        }
      }).catch((err) => {
        console.warn('⚠️ Falha ao registrar ServiceWorker:', err);
      });
    });

    function forceClearPwaBadge() {
      if ('clearAppBadge' in navigator) {
        navigator.clearAppBadge().catch(() => {});
      }
      if (navigator.serviceWorker && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({ type: 'CLEAR_APP_BADGE' });
      }
    }

    window.addEventListener('DOMContentLoaded', forceClearPwaBadge);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        forceClearPwaBadge();
        if (activeRegistration && navigator.onLine) {
          activeRegistration.update().catch(() => {});
        }
      }
    });
  }
})();
