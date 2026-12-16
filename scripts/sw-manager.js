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

  const SW_URL = "/service-worker.js?build=113";
  const bootTime = Date.now();
  let refreshing = false;

  // Automatically pick up critical updates when idle/at boot (within first 8s or while paused)
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (refreshing) return;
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
      await reg.update().catch(() => {});

      // Request permanent storage persistence to prevent auto-eviction of downloaded songs
      if (navigator.storage && navigator.storage.persist) {
        navigator.storage.persist().catch(() => {});
      }
    } catch (err) {
      // Silent error handling
    }
  });
})();
