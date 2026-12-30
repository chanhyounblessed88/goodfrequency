(function () {
  'use strict';

  if (window.AndroidNativeBridge) {
    return;
  }

  var bar = document.getElementById('pwa-bar');
  var statusText = document.getElementById('pwa-status-text');
  var installBtn = document.getElementById('pwa-install-btn');
  var deferredPrompt = null;

  var protocol = window.location.protocol;
  var hostname = window.location.hostname;
  var isLocalhost = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1';
  var isSecurePwaOrigin = protocol === 'https:' || (protocol === 'http:' && isLocalhost);

  function showStatus(message, isWarning) {
    if (!bar || !statusText) {
      return;
    }
    statusText.textContent = message;
    statusText.classList.toggle('is-warning', Boolean(isWarning));
    bar.hidden = false;
  }

  function hideInstallButton() {
    if (installBtn) {
      installBtn.hidden = true;
    }
  }

  function showInstallButton() {
    if (installBtn) {
      installBtn.hidden = false;
    }
    if (bar) {
      bar.hidden = false;
    }
  }

  function injectManifestLink() {
    if (document.querySelector('link[rel="manifest"]')) {
      return;
    }
    var link = document.createElement('link');
    link.rel = 'manifest';
    link.href = './manifest.webmanifest';
    document.head.appendChild(link);
  }

  function isStandaloneMode() {
    return (
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true
    );
  }

  if (!isSecurePwaOrigin) {
    if (protocol === 'http:') {
      showStatus(
        '내부 HTTP 주소(' + hostname + ')에서는 Chrome 오프라인 캐시가 차단됩니다. HTTPS 주소 또는 기기 내 localhost/127.0.0.1로 열어 설치하세요.',
        true
      );
    }
    return;
  }

  injectManifestLink();

  if (installBtn) {
    installBtn.addEventListener('click', function () {
      if (!deferredPrompt) {
        return;
      }
      var promptEvent = deferredPrompt;
      deferredPrompt = null;
      hideInstallButton();
      promptEvent.prompt();
      promptEvent.userChoice.catch(function () {
        // Ignore user dismissal errors
      });
    });
  }

  window.addEventListener('beforeinstallprompt', function (event) {
    event.preventDefault();
    deferredPrompt = event;
    showInstallButton();
  });

  window.addEventListener('appinstalled', function () {
    deferredPrompt = null;
    hideInstallButton();
    showStatus('앱 설치 완료 · 오프라인 실행 가능', false);
  });

  if (!('serviceWorker' in navigator)) {
    return;
  }

  var hadController = Boolean(navigator.serviceWorker.controller);
  var reloadingForUpdate = false;
  navigator.serviceWorker.addEventListener('controllerchange', function () {
    if (hadController && !reloadingForUpdate) {
      reloadingForUpdate = true;
      window.location.reload();
    }
  });

  navigator.serviceWorker.register('./sw.js', { scope: './' }).then(function (registration) {
    if (registration && typeof registration.update === 'function') {
      registration.update().catch(function () {
        // Offline / update check skipped
      });
    }
    if (registration.active || isStandaloneMode()) {
      showStatus('오프라인 앱 준비됨 · 서버 없이 실행 가능', false);
    }
    return navigator.serviceWorker.ready;
  }).then(function () {
    showStatus('오프라인 앱 준비됨 · 서버 없이 실행 가능', false);
  }).catch(function () {
    // Keep silent if Service Worker registration is unavailable
  });
})();
