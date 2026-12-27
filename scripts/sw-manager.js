// scripts/sw-manager.js — MusicsAura 3.0 Service Worker Lifecycle Manager
(() => {
  if (window.__MUSICSAURA_SW_MANAGER__) return;
  window.__MUSICSAURA_SW_MANAGER__ = true;

  const isLocalhost =
    location.hostname === "localhost" ||
    location.hostname === "127.0.0.1" ||
    location.hostname === "[::1]";
  const isSecureContext = location.protocol === "https:" || isLocalhost;

  if (!("serviceWorker" in navigator) || !isSecureContext) return;

  const SW_URL = "/service-worker.js?build=116";
  const bootTime = Date.now();
  const hadControllerAtBoot = !!navigator.serviceWorker.controller;
  let refreshing = false;

  // Reload ONLY when an existing service worker is replaced during initial boot while idle
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (refreshing || !hadControllerAtBoot) return;
    const isPlayingNow = window._musicsaura_audio && !window._musicsaura_audio.paused;
    if (!isPlayingNow && Date.now() - bootTime < 8000) {
      refreshing = true;
      location.reload();
    }
  });

  window.addEventListener("load", async () => {
    try {
      const reg = await navigator.serviceWorker.register(SW_URL);
      reg.addEventListener("updatefound", () => {
        const newWorker = reg.installing;
        if (newWorker) {
          newWorker.addEventListener("statechange", () => {
            if (newWorker.state === "installed" && navigator.serviceWorker.controller) {
              newWorker.postMessage({ type: "SKIP_WAITING" });
            }
          });
        }
      });
      if (reg.waiting) {
        reg.waiting.postMessage({ type: "SKIP_WAITING" });
      }

      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(() => {});
      }
    } catch {}
  });
})();
