// service-worker.js — MusicsAura 3.0 Offline-First PWA Engine
const APP_SHELL_CACHE = "musicsaura-shell-v125";
const OFFLINE_PWA_STORAGE = "musicsaura-pwa-storage-v2";
const ALLOWED_GENRES = ["hindi", "punjabi", "vibe", "haryanvi", "rap", "bhojpuri"];

// Only precache core listener shell; secondary pages (admin/upload/auth/user) cache lazily on visit
const PRECACHE_ASSETS = [
  "/",
  "/index.html",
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

const IMMUTABLE_PATHS = [
  "/assets/",
  "/scripts/firebase/"
];

function isImmutableAsset(pathname) {
  return IMMUTABLE_PATHS.some((p) => pathname.startsWith(p));
}

function isCacheFresh(res, maxAgeMs) {
  try {
    const dateHdr = res.headers.get("Date");
    if (!dateHdr) return false;
    const age = Date.now() - Date.parse(dateHdr);
    return Number.isFinite(age) && age >= 0 && age < maxAgeMs;
  } catch {
    return false;
  }
}

function isValidAssetResponse(pathname, res) {
  if (!res || res.status !== 200) return false;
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

// ─── INSTALL: PRE-CACHE APP SHELL (REUSE IMMUTABLE ASSETS, ZERO WASTED BANDWIDTH) ──
self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(APP_SHELL_CACHE).then(async (cache) => {
      await Promise.allSettled(
        PRECACHE_ASSETS.map(async (asset) => {
          const fullUrl = new URL(asset, self.location.origin).href;
          // Reuse immutable fonts/icons/Firebase vendor SDKs from previous shell cache (saves ~980 KB per SW bump!)
          if (isImmutableAsset(asset)) {
            const reused = await copyAssetFromPreviousShellCache(cache, asset);
            if (reused) return;
          }
          try {
            const res = await fetch(new Request(asset, { cache: "default" }));
            if (isValidAssetResponse(asset, res)) {
              await cache.put(asset, res.clone());
              await cache.put(fullUrl, res);
              return;
            }
          } catch {}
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

// ─── HELPER: ZERO-OOM BLOB RANGE SLICING (RFC 9110) ──────────────
async function handleAudioRangeRequest(cachedResponse, rangeHeader) {
  try {
    const blob = await cachedResponse.blob();
    const total = blob.size;
    const match = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader || "").trim());
    if (!match || total === 0 || (match[1] === "" && match[2] === "")) {
      return new Response(null, {
        status: 416,
        statusText: "Range Not Satisfiable",
        headers: { "Content-Range": `bytes */${total}` }
      });
    }

    let start;
    let end;
    if (match[1] === "") {
      const suffix = parseInt(match[2], 10);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${total}` } });
      }
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = parseInt(match[1], 10);
      end = match[2] !== "" ? parseInt(match[2], 10) : total - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
        return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${total}` } });
      }
      end = Math.min(end, total - 1);
    }

    const chunk = blob.slice(start, end + 1);
    const headers = new Headers(cachedResponse.headers);
    headers.delete("Content-Encoding");
    headers.set("Content-Range", `bytes ${start}-${end}/${total}`);
    headers.set("Accept-Ranges", "bytes");
    headers.set("Content-Length", chunk.size.toString());
    if (!headers.get("Content-Type")) {
      headers.set("Content-Type", blob.type || "audio/mpeg");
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

async function matchOfflineAudio(request, url) {
  const offlineCache = await caches.open(OFFLINE_PWA_STORAGE);
  const rawUrl = url.href.split("?")[0];
  return (
    (await offlineCache.match(request, { ignoreSearch: true })) ||
    (await offlineCache.match(rawUrl, { ignoreSearch: true })) ||
    (await offlineCache.match(url.pathname, { ignoreSearch: true }))
  );
}

// ─── FETCH: ROUTED BY TYPE (NO MIME CORRUPTION & TOTAL OFFLINE) ───
self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  const lowerPath = url.pathname.toLowerCase();
  const isFileGardenHost = url.hostname === "file.garden" || url.hostname.endsWith(".file.garden");

  // 1. AUDIO STREAM & DOWNLOADS (Explicitly exclude images on file.garden)
  const isAudioExt =
    lowerPath.endsWith(".mp3") ||
    lowerPath.endsWith(".wav") ||
    lowerPath.endsWith(".ogg") ||
    lowerPath.endsWith(".m4a") ||
    lowerPath.endsWith(".aac") ||
    lowerPath.endsWith(".flac") ||
    lowerPath.endsWith(".webm");
  const isAudio =
    request.destination !== "image" &&
    (request.destination === "audio" || isAudioExt || isFileGardenHost);

  if (isAudio) {
    if (url.searchParams.has("_dl")) {
      return;
    }

    // Online Fast-Path: Let Chrome's native C++ HTTP stack stream Range requests with 0ms SW proxy overhead
    if (navigator.onLine) {
      return;
    }

    event.respondWith(
      (async () => {
        try {
          const cached = await matchOfflineAudio(request, url);
          if (cached) {
            const range = request.headers.get("range");
            if (range) {
              return await handleAudioRangeRequest(cached.clone(), range);
            }
            const headers = new Headers(cached.headers);
            headers.set("Access-Control-Allow-Origin", "*");
            headers.set("Accept-Ranges", "bytes");
            headers.delete("Content-Encoding");
            headers.delete("Content-Length");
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

  // 2a. LOCAL MATERIAL ICONS FONT
  const isLocalFont = lowerPath.includes("material-icons") && lowerPath.endsWith(".ttf");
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
          headers.delete("Content-Encoding");
          headers.delete("Content-Length");
          headers.set("Access-Control-Allow-Origin", "*");
          return new Response(cachedFont.clone().body, { status: 200, headers });
        }

        try {
          const net = await fetch(request);
          if (net && net.status === 200) {
            event.waitUntil(cache.put(request, net.clone()));
            return net;
          }
        } catch {}

        return new Response("", { status: 404 });
      })()
    );
    return;
  }

  // 2b. GOOGLE FONTS CSS & WOFF2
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
            if (netRes && netRes.status === 200) {
              event.waitUntil(cache.put(request, netRes.clone()));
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

  // 2c. CROSS-ORIGIN IMAGES (Serve saved artwork offline or on lie-fi fetch failure)
  if (url.origin !== self.location.origin) {
    if (request.destination === "image") {
      event.respondWith(
        (async () => {
          if (!navigator.onLine) {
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
          }

          try {
            return await fetch(request);
          } catch {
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
          }
        })()
      );
    }
    return;
  }

  // 3. NAVIGATION REQUESTS (Never hijack secondary pages like admin/user/auth/upload with index.html)
  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_SHELL_CACHE);
        const isHome = url.pathname === "/" || url.pathname === "/index.html";
        const exactKeys = isHome
          ? [request, "/index.html", "/"]
          : [request, url.pathname];

        const cached = await matchShellAsset(cache, exactKeys);

        if (cached) {
          if (navigator.onLine && !isCacheFresh(cached, 5 * 60 * 1000)) {
            event.waitUntil(
              fetch(request)
                .then((res) => {
                  if (isValidAssetResponse(url.pathname, res)) {
                    return Promise.all([
                      cache.put(request, res.clone()),
                      cache.put(url.pathname, res)
                    ]);
                  }
                })
                .catch(() => {})
            );
          }
          return cached.clone();
        }

        try {
          const networkRes = await fetch(request);
          if (isValidAssetResponse(url.pathname, networkRes)) {
            event.waitUntil(
              Promise.all([
                cache.put(request, networkRes.clone()),
                cache.put(url.pathname, networkRes.clone())
              ])
            );
            return networkRes;
          }
          return networkRes;
        } catch {}

        // Offline fallback only when network actually failed
        const offlineHome = await matchShellAsset(cache, ["/index.html", "/"]);
        if (offlineHome) return offlineHome.clone();

        return new Response("MusicsAura is running offline", {
          status: 200,
          headers: { "Content-Type": "text/html; charset=utf-8" }
        });
      })()
    );
    return;
  }

  // 4. STYLESHEET REQUESTS (Never overwrite /styles/styles.css with unrelated CSS files)
  const isCSS = request.destination === "style" || lowerPath.endsWith(".css");
  if (isCSS) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_SHELL_CACHE);
        const cached = await matchShellAsset(cache, [
          request,
          url.pathname,
          url.href.split("?")[0]
        ]);

        if (cached && isValidAssetResponse(url.pathname, cached)) {
          if (navigator.onLine && !isCacheFresh(cached, 60 * 60 * 1000)) {
            event.waitUntil(
              fetch(request)
                .then((res) => {
                  if (isValidAssetResponse(url.pathname, res)) {
                    return Promise.all([
                      cache.put(request, res.clone()),
                      cache.put(url.pathname, res)
                    ]);
                  }
                })
                .catch(() => {})
            );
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
            event.waitUntil(
              Promise.all([
                cache.put(request, networkRes.clone()),
                cache.put(url.pathname, networkRes.clone())
              ])
            );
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

  // 5. JAVASCRIPT MODULES & SCRIPTS
  const isScript = request.destination === "script" || lowerPath.endsWith(".js");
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
          if (navigator.onLine && !isCacheFresh(cached, 60 * 60 * 1000)) {
            event.waitUntil(
              fetch(request)
                .then((res) => {
                  if (isValidAssetResponse(url.pathname, res)) {
                    return Promise.all([
                      cache.put(request, res.clone()),
                      cache.put(url.pathname, res)
                    ]);
                  }
                })
                .catch(() => {})
            );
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
            event.waitUntil(
              Promise.all([
                cache.put(request, networkRes.clone()),
                cache.put(url.pathname, networkRes.clone())
              ])
            );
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

  // 6. ALL OTHER SAME-ORIGIN STATIC ASSETS (Images, Manifest, JSONs)
  event.respondWith(
    (async () => {
      const cache = await caches.open(APP_SHELL_CACHE);
      const cached = await matchShellAsset(cache, [
        request,
        url.pathname,
        url.href.split("?")[0]
      ]);

      if (cached) {
        const maxAge = isImmutableAsset(url.pathname) ? 30 * 24 * 60 * 60 * 1000 : 60 * 60 * 1000;
        if (navigator.onLine && !isCacheFresh(cached, maxAge)) {
          event.waitUntil(
            fetch(request)
              .then((res) => {
                if (isValidAssetResponse(url.pathname, res)) return cache.put(request, res);
              })
              .catch(() => {})
          );
        }
        return cached.clone();
      }

      try {
        const networkRes = await fetch(request);
        if (isValidAssetResponse(url.pathname, networkRes)) {
          event.waitUntil(cache.put(request, networkRes.clone()));
          return networkRes;
        }
      } catch {}

      return new Response("", { status: 404, statusText: "Offline Not Found" });
    })()
  );
});

// ─── MESSAGE: IMMEDIATE ACTIVATION ON UPDATE & ALLOWLISTED PURGE ───
self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (event.data?.type === "PURGE_JSON_CACHE") {
    const genre = String(event.data?.genre || "").toLowerCase().trim();
    caches.open(APP_SHELL_CACHE).then((cache) => {
      if (genre && ALLOWED_GENRES.includes(genre)) {
        cache.delete(`/jsons/${genre}.json`, { ignoreSearch: true });
        cache.delete(`jsons/${genre}.json`, { ignoreSearch: true });
      } else if (!genre) {
        ALLOWED_GENRES.forEach((g) => {
          cache.delete(`/jsons/${g}.json`, { ignoreSearch: true });
          cache.delete(`jsons/${g}.json`, { ignoreSearch: true });
        });
      }
    }).catch(() => {});
  }
});
