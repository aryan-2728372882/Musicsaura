// scripts/storage-db.js — MusicsAura 3.0 Resilient Offline Storage (IndexedDB + Persistent Cache)
// Protects downloaded tracks from automatic browser eviction (persists indefinitely)

const DB_NAME = "MusicsAuraDB";
const DB_VERSION = 1;
const STORE_NAME = "offline_tracks";
const CACHE_NAME = "musicsaura-pwa-storage-v2";

let dbPromise = null;

function normalizeStorageUrl(url) {
  if (!url) return "";
  let clean = String(url).trim();
  if (clean.startsWith("http://")) clean = "https://" + clean.slice(7);
  clean = clean.replace(/\.webm(?=[\?&#]|$)/gi, "").replace(/%2Ewebm(?=[\?&#]|$)/gi, "");
  try {
    let decoded;
    try { decoded = decodeURI(clean); } catch { decoded = clean; }
    const u = new URL(encodeURI(decoded));
    const host = u.hostname.toLowerCase();
    if (host.includes("dropbox.com")) {
      if (host === "www.dropbox.com") u.hostname = "dl.dropboxusercontent.com";
      u.searchParams.set("raw", "1");
      u.searchParams.delete("dl");
      return u.toString();
    }
    if (host.includes("file.garden") || host.includes("supabase.co")) {
      u.searchParams.delete("download");
      u.searchParams.delete("dl");
      return u.toString();
    }
    return u.toString();
  } catch {
    return clean;
  }
}

// ─── 1. REQUEST PERSISTENT STORAGE ────────────────────────────────
export async function requestPersistentStorage() {
  if (navigator.storage && navigator.storage.persist) {
    try {
      const isPersisted = await navigator.storage.persisted();
      if (!isPersisted) {
        return await navigator.storage.persist();
      }
      return isPersisted;
    } catch {}
  }
  return false;
}

// ─── 2. INDEXEDDB CONNECTION ──────────────────────────────────────
export function getDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve) => {
    if (!("indexedDB" in window)) {
      dbPromise = null;
      return resolve(null);
    }

    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      dbPromise = null;
      return resolve(null);
    }

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("link", "link", { unique: false });
        store.createIndex("savedAt", "savedAt", { unique: false });
      }
    };

    request.onsuccess = (event) => {
      const db = event.target.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      resolve(null);
    };

    request.onblocked = () => {
      dbPromise = null;
      resolve(null);
    };
  });

  return dbPromise;
}

// ─── 3. LIST ALL PERSISTED TRACKS FROM INDEXEDDB ─────────────────
export async function getAllPersistedTracks() {
  try {
    const db = await getDB();
    if (!db) return [];
    return await new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  } catch {
    return [];
  }
}

// ─── 4. SAVE TRACK TO DUAL-LAYER STORAGE (IndexedDB + Cache API) ───
export async function saveTrackToStorage(song, blob) {
  if (!song || !song.link || !blob) return false;

  const id = song.id || song.link;
  const normalizedLink = normalizeStorageUrl(song.link);
  const baseLink = song.link.split("?")[0];
  const baseNormalized = normalizedLink.split("?")[0];
  const contentType = blob.type && blob.type.startsWith("audio/") ? blob.type : "audio/mpeg";

  requestPersistentStorage();

  let idbOk = false;
  let cacheOk = false;

  // Layer 1: IndexedDB
  try {
    const db = await getDB();
    if (db) {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const record = {
          id,
          title: song.title || "Unknown Track",
          artist: song.artist || "MusicsAura",
          link: song.link,
          normalizedLink,
          baseLink,
          thumbnail: song.thumbnail || "",
          genre: song.genre || "offline",
          blob,
          size: blob.size,
          savedAt: Date.now()
        };
        store.put(record);
        tx.oncomplete = () => resolve();
        tx.onerror = (e) => reject(e?.target?.error || new Error("IndexedDB write failed"));
        tx.onabort = (e) => reject(e?.target?.error || new Error("IndexedDB transaction aborted"));
      });
      idbOk = true;
    }
  } catch {}

  // Layer 2: Cache API
  try {
    if ("caches" in window) {
      const cache = await caches.open(CACHE_NAME);
      const audioResponse = new Response(blob, {
        headers: {
          "Content-Type": contentType,
          "Content-Length": blob.size.toString(),
          "Access-Control-Allow-Origin": "*",
          "Accept-Ranges": "bytes",
          "X-Offline-Saved": "1"
        }
      });
      const keys = Array.from(new Set([song.link, baseLink, normalizedLink, baseNormalized].filter(Boolean)));
      for (const k of keys) {
        await cache.put(k, audioResponse.clone());
      }
      cacheOk = true;
    }
  } catch {}

  return idbOk || cacheOk;
}

// ─── 5. RETRIEVE TRACK AUDIO BLOB ─────────────────────────────────
export async function getTrackBlobFromStorage(idOrLink, song = null) {
  if (!idOrLink && !song) return null;

  let targetId = "";
  let targetLink = "";
  let targetTitle = "";

  if (typeof idOrLink === "object" && idOrLink !== null) {
    targetId = idOrLink.id || "";
    targetLink = idOrLink.link || "";
    targetTitle = idOrLink.title || "";
  } else if (typeof idOrLink === "string") {
    targetId = idOrLink;
    targetLink = idOrLink;
  }

  if (song && typeof song === "object") {
    if (song.id) targetId = targetId || song.id;
    if (song.link) targetLink = targetLink || song.link;
    if (song.title) targetTitle = targetTitle || song.title;
  }

  const normalizedLink = normalizeStorageUrl(targetLink);
  const rawLink = targetLink ? targetLink.split("?")[0] : "";
  const rawNorm = normalizedLink ? normalizedLink.split("?")[0] : "";
  const rawId = targetId ? String(targetId).split("?")[0] : "";

  // Layer 1: IndexedDB
  try {
    const db = await getDB();
    if (db) {
      const keysToTry = Array.from(new Set([targetId, targetLink, rawLink, normalizedLink, rawNorm, rawId].filter(Boolean)));
      for (const k of keysToTry) {
        const track = await new Promise((resolve) => {
          try {
            const tx = db.transaction(STORE_NAME, "readonly");
            const store = tx.objectStore(STORE_NAME);
            const req = store.get(k);
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
          } catch {
            resolve(null);
          }
        });

        if (track && track.blob && track.blob.size > 10240) {
          return track.blob;
        }
      }

      for (const l of keysToTry) {
        const track = await new Promise((resolve) => {
          try {
            const tx = db.transaction(STORE_NAME, "readonly");
            const store = tx.objectStore(STORE_NAME);
            if (store.indexNames.contains("link")) {
              const index = store.index("link");
              const req = index.get(l);
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => resolve(null);
            } else {
              resolve(null);
            }
          } catch {
            resolve(null);
          }
        });

        if (track && track.blob && track.blob.size > 10240) {
          return track.blob;
        }
      }

      // Cursor scan avoids holding every blob in memory simultaneously
      const cursorMatch = await new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, "readonly");
          const store = tx.objectStore(STORE_NAME);
          const req = store.openCursor();
          req.onsuccess = (ev) => {
            const cursor = ev.target.result;
            if (!cursor) return resolve(null);
            const t = cursor.value;
            if (t && t.blob && t.blob.size > 10240) {
              const tId = t.id || "";
              const tLink = t.link || "";
              const tNorm = t.normalizedLink || normalizeStorageUrl(tLink);
              const tBase = t.baseLink || (tLink ? tLink.split("?")[0] : "");
              const tTitle = (t.title || "").toLowerCase().trim();
              const matches =
                (targetId && (tId === targetId || tId === rawId)) ||
                (targetLink && (tLink === targetLink || tBase === rawLink || tNorm === normalizedLink)) ||
                (rawLink && (tBase === rawLink || tLink.split("?")[0] === rawLink)) ||
                (targetTitle && tTitle && tTitle === targetTitle.toLowerCase().trim());
              if (matches) return resolve(t.blob);
            }
            cursor.continue();
          };
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
      if (cursorMatch) return cursorMatch;
    }
  } catch {}

  // Layer 2: Cache API
  try {
    if ("caches" in window) {
      const cache = await caches.open(CACHE_NAME);
      const urlsToTry = Array.from(new Set([targetLink, normalizedLink, rawLink, rawNorm, targetId, rawId].filter(Boolean)));
      for (const u of urlsToTry) {
        const cachedRes =
          (await cache.match(u, { ignoreSearch: true })) ||
          (await cache.match(u));

        if (cachedRes && (cachedRes.ok || cachedRes.status === 200)) {
          const blob = await cachedRes.blob();
          if (blob && blob.size > 10240) {
            rehydrateIndexedDB(song || { id: targetId || targetLink, link: targetLink || targetId, title: targetTitle }, blob);
            return blob;
          }
        }
      }
    }
  } catch {}

  return null;
}

async function rehydrateIndexedDB(songOrId, blob) {
  try {
    const db = await getDB();
    if (!db) return;
    const isObj = typeof songOrId === "object" && songOrId !== null;
    const id = isObj ? (songOrId.id || songOrId.link) : songOrId;
    const link = isObj ? (songOrId.link || songOrId.id) : songOrId;
    const tx = db.transaction(STORE_NAME, "readwrite");
    tx.objectStore(STORE_NAME).put({
      id,
      title: (isObj && songOrId.title) || "Unknown Track",
      artist: (isObj && songOrId.artist) || "MusicsAura",
      link,
      normalizedLink: normalizeStorageUrl(link),
      baseLink: link ? link.split("?")[0] : id,
      thumbnail: (isObj && songOrId.thumbnail) || "",
      genre: (isObj && songOrId.genre) || "offline",
      blob,
      size: blob.size,
      savedAt: Date.now()
    });
  } catch {}
}

// ─── 6. DELETE TRACK FROM STORAGE ─────────────────────────────────
export async function deleteTrackFromStorage(idOrLinkOrSong) {
  if (!idOrLinkOrSong) return;

  const isObj = typeof idOrLinkOrSong === "object" && idOrLinkOrSong !== null;
  const idStr = isObj ? (idOrLinkOrSong.id || "") : String(idOrLinkOrSong);
  const linkStr = isObj ? (idOrLinkOrSong.link || "") : (String(idOrLinkOrSong).startsWith("http") ? String(idOrLinkOrSong) : "");
  const normLink = linkStr ? normalizeStorageUrl(linkStr) : "";
  const rawLink = linkStr ? linkStr.split("?")[0] : "";
  const rawNorm = normLink ? normLink.split("?")[0] : "";
  const rawId = idStr ? idStr.split("?")[0] : "";
  const keys = Array.from(new Set([idStr, rawId, linkStr, rawLink, normLink, rawNorm].filter(Boolean)));

  // Delete from IndexedDB (await transaction completion)
  try {
    const db = await getDB();
    if (db) {
      await new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, "readwrite");
          const store = tx.objectStore(STORE_NAME);
          for (const k of keys) {
            store.delete(k);
          }
          if (linkStr && store.indexNames.contains("link")) {
            const idx = store.index("link");
            const req = idx.getAllKeys(linkStr);
            req.onsuccess = () => {
              (req.result || []).forEach((foundKey) => store.delete(foundKey));
            };
          }
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch {
          resolve();
        }
      });
    }
  } catch {}

  // Delete from Cache API
  try {
    if ("caches" in window) {
      const cache = await caches.open(CACHE_NAME);
      for (const k of keys) {
        if (k.startsWith("http://") || k.startsWith("https://") || k.startsWith("/")) {
          await cache.delete(k, { ignoreSearch: true });
        }
      }
    }
  } catch {}
}

// ─── 7. RESTORE / SYNC METADATA FOR PWA SURVIVAL ─────────────────
export async function syncOfflineMetadataWithIndexedDB(OFFLINE_STORAGE_KEY) {
  try {
    const db = await getDB();
    if (!db) return [];

    // Use cursor to read metadata without keeping all blobs retained in memory
    const persistedMeta = await new Promise((resolve) => {
      const out = [];
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).openCursor();
        req.onsuccess = (ev) => {
          const cursor = ev.target.result;
          if (!cursor) return resolve(out);
          const t = cursor.value;
          if (t && (t.id || t.link)) {
            out.push({
              id: t.id || t.link,
              title: t.title || "Unknown Track",
              artist: t.artist || "MusicsAura",
              link: t.link,
              thumbnail: t.thumbnail || "",
              genre: t.genre || "offline"
            });
          }
          cursor.continue();
        };
        req.onerror = () => resolve(out);
      } catch {
        resolve(out);
      }
    });

    let localList = [];
    try {
      localList = JSON.parse(localStorage.getItem(OFFLINE_STORAGE_KEY) || "[]");
    } catch {}

    const persistedIds = new Set(persistedMeta.map((t) => t.id));
    const persistedLinks = new Set(persistedMeta.map((t) => (t.link || "").split("?")[0]).filter(Boolean));
    const mergedMap = new Map();

    for (const s of localList) {
      if (!s) continue;
      const sid = s.id || s.link;
      const slink = (s.link || "").split("?")[0];
      if (persistedIds.has(sid) || (slink && persistedLinks.has(slink))) {
        mergedMap.set(sid, s);
      }
    }

    for (const t of persistedMeta) {
      if (!mergedMap.has(t.id)) {
        mergedMap.set(t.id, t);
      }
    }

    const merged = Array.from(mergedMap.values());
    if (localList.length !== merged.length) {
      localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(merged));
    }
    return merged;
  } catch {
    return [];
  }
}
