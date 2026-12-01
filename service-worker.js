// service-worker.js — MusicsAura 3.0 Offline-First PWA Engine (100% Airplane Mode Immune)
const APP_SHELL_CACHE = "musicsaura-shell-v112";
const OFFLINE_PWA_STORAGE = "musicsaura-pwa-storage-v2";

const PRECACHE_ASSETS = [
  "/",
  "/index.html",
  "/upload.html",
  "/auth.html",
  "/user-dashboard.html",
  "/admin-dashboard.html",
  "/styles/styles.css",
  "/assets/fonts/material-icons.ttf",
  "/scripts/app.js",
  "/scripts/player.js",
  "/scripts/storage-db.js",
  "/scripts/firebase-config.js",
  "/scripts/firebase/firebase-app.js",
  "/scripts/firebase/firebase-auth.js",
  "/scripts/firebase/firebase-firestore.js",
  "/scripts/sw-manager.js",
  "/manifest.json",
  "/assets/logo.png",
  "/assets/favicon.ico",
  "/jsons/hindi.json",
  "/jsons/punjabi.json",
  "/jsons/haryanvi.json",
  "/jsons/rap.json",
  "/jsons/bhojpuri.json",
  "/jsons/vibe.json"
];

function isValidAssetResponse(pathname, res) {
  if (!res || !res.ok) return false;
  const ct = (res.headers.get("Content-Type") || "").toLowerCase();
  if (pathname.endsWith(".css")) return ct.includes("css");
  if (pathname.endsWith(".js")) return ct.includes("javascript") || ct.includes("ecmascript");
  if (pathname.endsWith(".json")) return ct.includes("json");
  if (pathname === "/" || pathname.endsWith(".html")) return ct.includes("html");
  if (pathname.endsWith(".ttf") || pathname.endsWith(".woff2")) return !ct.includes("html");
  return true;
}

async function copyAssetFromPreviousShellCache(targetCache, assetPath) {
  try {
    const names = await caches.keys();
    for (const name of names) {
      if (name === APP_SHELL_CACHE || name === OFFLINE_PWA_STORAGE) continue;
      const oldCache = await caches.open(name);
      const match =
        (await oldCache.match(assetPath, { ignoreSearch: true })) ||
        (await oldCache.match(new URL(assetPath, self.location.origin).href, { ignoreSearch: true }));
      if (match && isValidAssetResponse(assetPath, match)) {
        await targetCache.put(assetPath, match.clone());
        await targetCache.put(new URL(assetPath, self.location.origin).href, match);
        return true;
      }
    }
  } catch {}
  return false;
}

// ─── INSTALL: PRE-CACHE APP SHELL WITH VALIDATION & CACHE RESCUE ──
self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(APP_SHELL_CACHE).then(async (cache) => {
      await Promise.allSettled(
        PRECACHE_ASSETS.map(async (asset) => {
          const fullUrl = new URL(asset, self.location.origin).href;
          try {
            const res = await fetch(new Request(asset, { cache: "reload" }));
            if (isValidAssetResponse(asset, res)) {
              await cache.put(asset, res.clone());
              await cache.put(fullUrl, res);
              return;
            }
          } catch {}
          // Rescue from previous shell cache if offline or network glitched during SW update
          await copyAssetFromPreviousShellCache(cache, asset);
        })
      );
    })
  );
});

// ─── ACTIVATE: PURGE OBSOLETE SHELL CACHES & CLAIM CLIENTS ────────
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.map((name) => {
          if (name !== APP_SHELL_CACHE && name !== OFFLINE_PWA_STORAGE) {
            return caches.delete(name);
          }
        })
      );
      await self.clients.claim();
    })()
  );
});

async function matchShellAsset(cache, candidates) {
  for (const key of candidates) {
    if (!key) continue;
    const hit = await cache.match(key, { ignoreSearch: true });
    if (hit) return hit;
  }
  // Cross-cache fallback if an upgrade happened mid-flight
  try {
    const names = await caches.keys();
    for (const name of names) {
      if (name === APP_SHELL_CACHE || name === OFFLINE_PWA_STORAGE) continue;
      const old = await caches.open(name);
      for (const key of candidates) {
        if (!key) continue;
        const hit = await old.match(key, { ignoreSearch: true });
        if (hit) return hit;
      }
    }
  } catch {}
  return null;
}

// ─── HELPER: SLICE RANGE FOR ANDROID/IOS PARTIAL AUDIO PLAYBACK ──
async function handleAudioRangeRequest(cachedResponse, rangeHeader) {
  try {
    const arrayBuffer = await cachedResponse.arrayBuffer();
    const total = arrayBuffer.byteLength;
    const parts = rangeHeader.replace(/bytes=/, "").split("-");
    const start = parseInt(parts[0], 10) || 0;
    const end = parts[1] ? parseInt(parts[1], 10) : total - 1;

    if (start >= total || end >= total) {
      return new Response(null, {
        status: 416,
        statusText: "Range Not Satisfiable",
        headers: { "Content-Range": `bytes */${total}` }
      });
    }

    const chunk = arrayBuffer.slice(start, end + 1);
    const headers = new Headers(cachedResponse.headers);
    headers.set("Content-Range", `bytes ${start}-${end}/${total}`);
    headers.set("Accept-Ranges", "bytes");
    headers.set("Content-Length", chunk.byteLength.toString());
    if (!headers.get("Content-Type")) {
      headers.set("Content-Type", "audio/mpeg");
    }
    headers.set("Access-Control-Allow-Origin", "*");

    return new Response(chunk, {
      status: 206,
      statusText: "Partial Content",
      headers
    });
  } catch {
    return cachedResponse;
  }
}

// ─── FETCH: ROUTED BY TYPE (NO MIME CORRUPTION & TOTAL OFFLINE) ───
self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // 1. AUDIO STREAM & DOWNLOADS (File Garden & In-App Downloaded Songs)
  const isAudio =
    request.destination === "audio" ||
    url.pathname.endsWith(".mp3") ||
    url.pathname.endsWith(".wav") ||
    url.pathname.endsWith(".ogg") ||
    url.hostname.includes("file.garden");

  if (isAudio) {
    if (url.searchParams.has("_dl")) {
      return;
    }

    // Online Direct Streaming: Bypass SW for native CDN Range streaming
    if (navigator.onLine) {
      return;
    }

    // Offline Mode: Serve from offline PWA storage
    event.respondWith(
      (async () => {
        try {
          const offlineCache = await caches.open(OFFLINE_PWA_STORAGE);
          const rawUrl = url.href.split("?")[0];
          const cached =
            (await offlineCache.match(request, { ignoreSearch: true })) ||
            (await offlineCache.match(rawUrl, { ignoreSearch: true })) ||
            (await offlineCache.match(url.pathname, { ignoreSearch: true }));

          if (cached) {
            const range = request.headers.get("range");
            if (range) {
              return await handleAudioRangeRequest(cached.clone(), range);
            }

            const headers = new Headers(cached.headers);
            headers.set("Access-Control-Allow-Origin", "*");
            headers.set("Accept-Ranges", "bytes");
            if (!headers.get("Content-Type")) {
              headers.set("Content-Type", "audio/mpeg");
            }

            return new Response(cached.clone().body, {
              status: cached.status || 200,
              statusText: cached.statusText || "OK",
              headers
            });
          }
        } catch {}

        return new Response(null, {
          status: 404,
          statusText: "Not Found in Offline Cache"
        });
      })()
    );
    return;
  }

  // 2a. LOCAL MATERIAL ICONS FONT (Guaranteed 0ms Offline Delivery)
  const isLocalFont = url.pathname.includes("material-icons") && url.pathname.endsWith(".ttf");
  const isRemoteMaterialFont =
    url.hostname === "fonts.gstatic.com" &&
    (url.href.toLowerCase().includes("material") || url.href.toLowerCase().includes("fluhrq6"));

  if (isLocalFont || isRemoteMaterialFont) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_SHELL_CACHE);
        const cachedFont = await matchShellAsset(cache, [
          "/assets/fonts/material-icons.ttf",
          new URL("/assets/fonts/material-icons.ttf", self.location.origin).href
        ]);

        if (cachedFont) {
          const mime = (cachedFont.headers.get("Content-Type") || "").toLowerCase();
          if (mime.includes("font") || mime.includes("ttf")) {
            return cachedFont.clone();
          }
          const headers = new Headers(cachedFont.headers);
          headers.set("Content-Type", "font/ttf");
          headers.set("Access-Control-Allow-Origin", "*");
          return new Response(cachedFont.clone().body, { status: 200, headers });
        }

        try {
          const net = await fetch(request);
          if (net && net.ok) {
            cache.put(request, net.clone());
            return net;
          }
        } catch {}

        return new Response("", { status: 404 });
      })()
    );
    return;
  }

  // 2b. GOOGLE FONTS CSS & WOFF2 (Instant Offline Fallback - Zero 10s Timeout or MIME Corruption)
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_SHELL_CACHE);
        const cached = await cache.match(request);
        if (cached) return cached.clone();

        if (navigator.onLine) {
          try {
            const controller = new AbortController();
            const tid = setTimeout(() => controller.abort(), 1200);
            const netRes = await fetch(request, { signal: controller.signal });
            clearTimeout(tid);
            if (netRes && netRes.ok) {
              cache.put(request, netRes.clone());
              return netRes;
            }
          } catch {}
        }

        if (url.hostname === "fonts.googleapis.com") {
          return new Response("/* Offline Google Fonts Fallback */", {
            status: 200,
            headers: { "Content-Type": "text/css; charset=utf-8" }
          });
        }

        return new Response("", { status: 204 });
      })()
    );
    return;
  }

  // 2c. CROSS-ORIGIN IMAGES WHEN OFFLINE (Serve saved song artwork or local logo fallback)
  if (url.origin !== self.location.origin) {
    if (request.destination === "image" && !navigator.onLine) {
      event.respondWith(
        (async () => {
          try {
            const offlineCache = await caches.open(OFFLINE_PWA_STORAGE);
            const savedThumb =
              (await offlineCache.match(request, { ignoreSearch: true })) ||
              (await offlineCache.match(url.href));
            if (savedThumb) return savedThumb.clone();
          } catch {}

          const shellCache = await caches.open(APP_SHELL_CACHE);
          const fallbackLogo = await matchShellAsset(shellCache, [
            "/assets/logo.png",
            new URL("/assets/logo.png", self.location.origin).href
          ]);
          return fallbackLogo ? fallbackLogo.clone() : new Response("", { status: 404 });
        })()
      );
    }
    return;
  }

  // 3. NAVIGATION REQUESTS (Instant Offline App Launch across all pages)
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_SHELL_CACHE);
        const cached = await matchShellAsset(cache, [
          request,
          url.pathname,
          url.pathname === "/" ? "/index.html" : null,
          "/index.html",
          "/"
        ]);

        if (cached) {
          if (navigator.onLine) {
            fetch(request)
              .then((res) => {
                if (isValidAssetResponse(url.pathname, res)) cache.put(request, res);
              })
              .catch(() => {});
          }
          return cached.clone();
        }

        try {
          const networkRes = await fetch(request);
          if (isValidAssetResponse(url.pathname, networkRes)) {
            cache.put(request, networkRes.clone());
            return networkRes;
          }
        } catch {}

        return new Response("MusicsAura is running offline", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" }
        });
      })()
    );
    return;
  }

  // 4. STYLESHEET REQUESTS (Instant Cache-First Delivery with Strict CSS Validation)
  const isCSS = request.destination === "style" || url.pathname.endsWith(".css");
  if (isCSS) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_SHELL_CACHE);
        const cached = await matchShellAsset(cache, [
          request,
          url.pathname,
          "/styles/styles.css",
          new URL("/styles/styles.css", self.location.origin).href
        ]);

        if (cached && isValidAssetResponse("/styles/styles.css", cached)) {
          if (navigator.onLine) {
            fetch(request)
              .then((res) => {
                if (isValidAssetResponse(url.pathname, res)) {
                  cache.put(request, res.clone());
                  cache.put("/styles/styles.css", res);
                }
              })
              .catch(() => {});
          }
          const mime = (cached.headers.get("Content-Type") || "").toLowerCase();
          if (mime.includes("text/css")) {
            return cached.clone();
          }
          const headers = new Headers(cached.headers);
          headers.set("Content-Type", "text/css; charset=utf-8");
          headers.delete("Content-Encoding");
          headers.delete("Content-Length");
          return new Response(cached.clone().body, {
            status: cached.status || 200,
            statusText: cached.statusText || "OK",
            headers
          });
        }

        try {
          const networkRes = await fetch(request);
          if (isValidAssetResponse(url.pathname, networkRes)) {
            cache.put(request, networkRes.clone());
            cache.put("/styles/styles.css", networkRes.clone());
            return networkRes;
          }
        } catch {}

        return new Response("/* Offline CSS placeholder */", {
          status: 200,
          headers: { "Content-Type": "text/css; charset=utf-8" }
        });
      })()
    );
    return;
  }

  // 5. JAVASCRIPT MODULES & SCRIPTS (Instant Cache-First Delivery)
  const isScript = request.destination === "script" || url.pathname.endsWith(".js");
  if (isScript) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_SHELL_CACHE);
        const cached = await matchShellAsset(cache, [
          request,
          url.pathname,
          url.href.split("?")[0]
        ]);

        if (cached && isValidAssetResponse(url.pathname, cached)) {
          if (navigator.onLine) {
            fetch(request)
              .then((res) => {
                if (isValidAssetResponse(url.pathname, res)) {
                  cache.put(request, res.clone());
                  cache.put(url.pathname, res);
                }
              })
              .catch(() => {});
          }
          const mime = (cached.headers.get("Content-Type") || "").toLowerCase();
          if (mime.includes("javascript")) {
            return cached.clone();
          }
          const headers = new Headers(cached.headers);
          headers.set("Content-Type", "application/javascript; charset=utf-8");
          headers.delete("Content-Encoding");
          headers.delete("Content-Length");
          return new Response(cached.clone().body, {
            status: cached.status || 200,
            statusText: cached.statusText || "OK",
            headers
          });
        }

        try {
          const networkRes = await fetch(request);
          if (isValidAssetResponse(url.pathname, networkRes)) {
            cache.put(request, networkRes.clone());
            cache.put(url.pathname, networkRes.clone());
            return networkRes;
          }
        } catch {}

        return new Response("/* offline fallback */", {
          status: 200,
          headers: { "Content-Type": "application/javascript; charset=utf-8" }
        });
      })()
    );
    return;
  }

  // 6. ALL OTHER SAME-ORIGIN STATIC ASSETS (Images, Manifest, JSONs - Instant Cache-First)
  event.respondWith(
    (async () => {
      const cache = await caches.open(APP_SHELL_CACHE);
      const cached = await matchShellAsset(cache, [
        request,
        url.pathname,
        url.href.split("?")[0]
      ]);

      if (cached) {
        if (navigator.onLine) {
          fetch(request)
            .then((res) => {
              if (isValidAssetResponse(url.pathname, res)) cache.put(request, res);
            })
            .catch(() => {});
        }
        return cached.clone();
      }

      try {
        const networkRes = await fetch(request);
        if (isValidAssetResponse(url.pathname, networkRes)) {
          cache.put(request, networkRes.clone());
          return networkRes;
        }
      } catch {}

      return new Response("", { status: 404, statusText: "Offline Not Found" });
    })()
  );
});

// ─── MESSAGE: IMMEDIATE ACTIVATION ON UPDATE & CACHE PURGE ─────────
self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (event.data?.type === "PURGE_JSON_CACHE") {
    const genre = (event.data?.genre || "").toLowerCase();
    caches.open(APP_SHELL_CACHE).then((cache) => {
      if (genre) {
        cache.delete(`/jsons/${genre}.json`);
        cache.delete(`jsons/${genre}.json`);
      } else {
        ["hindi", "punjabi", "vibe", "haryanvi", "rap", "bhojpuri"].forEach((g) => {
          cache.delete(`/jsons/${g}.json`);
          cache.delete(`jsons/${g}.json`);
        });
      }
    }).catch(() => {});
  }
});
