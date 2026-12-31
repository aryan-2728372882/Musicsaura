// scripts/app.js — MusicsAura 3.0 Core App Controller
import {
  auth, db, isAdmin, onAuthStateChanged,
  collection, getDocs, query, orderBy, limit, onSnapshot, deleteDoc, doc, updateDoc
} from "./firebase-config.js";
import { player, formatTime, prewarmAllOfflineTracks, isTV, isTVDevice, normalizeUrl, evictOfflineBlobCache } from "./player.js";
import {
  saveTrackToStorage,
  deleteTrackFromStorage,
  requestPersistentStorage,
  syncOfflineMetadataWithIndexedDB
} from "./storage-db.js";

// Smart TV & Ultra-Speed Mode Initialization
const savedTvPref = localStorage.getItem("musicsaura_tv_mode");
const isTvActive = savedTvPref === "on" || (savedTvPref !== "off" && isTV);
if (isTvActive) {
  document.body.classList.add("tv-mode");
}

/* ── DOM ELEMENTS ── */
const grid                 = document.getElementById("grid");
const searchGrid           = document.getElementById("search-grid");
const searchInp            = document.getElementById("search");
const searchClearBtn       = document.getElementById("search-clear-btn");
const mobileSearchInp      = document.getElementById("mobile-search");
const mobileSearchClearBtn = document.getElementById("mobile-search-clear-btn");
const profileBtn           = document.getElementById("profile-btn");
const navAvatar            = document.getElementById("nav-avatar");
const genrePills           = document.querySelectorAll(".genre-pill");
const offlineModeBanner      = document.getElementById("offline-mode-banner");
const offlineModeCount       = document.getElementById("offline-mode-count");

// Hero Banner Elements
const heroBanner           = document.getElementById("hero-banner");
const heroTitle            = document.getElementById("hero-title");
const heroDesc             = document.getElementById("hero-desc");
const heroImg              = document.getElementById("hero-img");
const heroPlayBtn          = document.getElementById("hero-play-btn");
const heroFxBtn            = document.getElementById("hero-fx-btn");

// Audio FX & Studio Modal
const audioFxModal         = document.getElementById("audio-fx-modal");
const audioFxBtn           = document.getElementById("audio-fx-btn");
const playerFxBtn          = document.getElementById("player-fx-btn");
const fsFxBtn              = document.getElementById("fs-fx-btn");
const closeFxBtn           = document.getElementById("close-fx-btn");
const crossfadeSlider      = document.getElementById("crossfade-slider");
const crossfadeVal         = document.getElementById("crossfade-val");
const speedVal             = document.getElementById("speed-val");

// Queue Drawer Elements
const queueDrawer          = document.getElementById("queue-drawer");
const queueBackdrop        = document.getElementById("queue-backdrop");
const queueBtn             = document.getElementById("queue-btn");
const closeQueueBtn        = document.getElementById("close-queue-btn");
const queueListEl          = document.getElementById("queue-list");
const queueCountEl         = document.getElementById("queue-count");

// Sleep Timer Elements
const sleepTimerBtn        = document.getElementById("sleep-timer-btn");
const sleepModal           = document.getElementById("sleep-modal");
const closeSleepBtn        = document.getElementById("close-sleep-btn");

// Fullscreen Mobile Player Sheet Elements
const fsSheet              = document.getElementById("fullscreen-player");
const fsCloseBtn           = document.getElementById("fs-close-btn");
const fsQueueBtn           = document.getElementById("fs-queue-btn");
const fsArtwork            = document.getElementById("fs-artwork");
const fsGlow               = document.getElementById("fs-glow");
const fsTitle              = document.getElementById("fs-title");
const fsArtist             = document.getElementById("fs-artist");
const fsFavBtn             = document.getElementById("fs-fav-btn");
const fsSeek               = document.getElementById("fs-seek");
const fsCurrentTime        = document.getElementById("fs-current-time");
const fsDurationTime       = document.getElementById("fs-duration-time");
const fsPlayPause          = document.getElementById("fs-play-pause");
const fsPlayIcon           = fsPlayPause ? fsPlayPause.querySelector(".material-icons") : null;
const fsPrev               = document.getElementById("fs-prev");
const fsNext               = document.getElementById("fs-next");
const fsShuffle            = document.getElementById("fs-shuffle");
const fsRepeat             = document.getElementById("fs-repeat");
const fsSleepBtn           = document.getElementById("fs-sleep-btn");

const playerMobileTrigger  = document.getElementById("player-mobile-trigger");
const expandPlayerBtn      = document.getElementById("expand-player-btn");
const playerHeartBtn       = document.getElementById("player-heart-btn");
const playerOfflineBtn     = document.getElementById("player-offline-btn");
const fsOfflineBtn         = document.getElementById("fs-offline-btn");
const fsOfflineText        = document.getElementById("fs-offline-text");

/* ── STATE & CONSTANTS ── */
const GENRE_FILES = {
  hindi:    "jsons/hindi.json",
  punjabi:  "jsons/punjabi.json",
  vibe:     "jsons/vibe.json",
  haryanvi: "jsons/haryanvi.json",
  rap:      "jsons/rap.json",
  bhojpuri: "jsons/bhojpuri.json"
};
const GENRE_TITLES = {
  hindi:    "Hindi Hits",
  punjabi:  "Punjabi Vibes",
  vibe:     "Vibe / Dance",
  haryanvi: "Haryanvi Swag",
  rap:      "Desi Rap",
  bhojpuri: "Bhojpuri Hits",
  favorites:"Favorites",
  queue:    "Playing Queue"
};
const DEFAULT_GENRE        = "hindi";
const FAVORITES_KEY        = "musicsaura_favorites";
const OFFLINE_STORAGE_KEY  = "musicsaura_offline_songs";
const OFFLINE_CACHE_NAME   = "musicsaura-pwa-storage-v2";
const LOCAL_UPLOADS_KEY    = "musicsaura_local_uploads";

let allSongs = [];
const rawJsonSongs = {};
const songsByGenre = {};
let activeGenre = DEFAULT_GENRE;
let searchTimer = null;
let firestoreSongs = [];

export function isOfflineFilterActive() {
  return !navigator.onLine;
}

export function getSongGenre(song) {
  if (!song) return "hindi";
  let g = (song.genre || "").toLowerCase().trim();
  if (g && g !== "offline" && g !== "favorites") {
    if (GENRE_FILES[g]) return g;
    if (g.includes("punjabi")) return "punjabi";
    if (g.includes("haryanvi")) return "haryanvi";
    if (g.includes("rap") || g.includes("hip")) return "rap";
    if (g.includes("bhojpuri")) return "bhojpuri";
    if (g.includes("hindi") || g.includes("bollywood")) return "hindi";
  }

  // Match against raw catalogues
  const cleanLink = (song.link || "").split("?")[0].toLowerCase().trim();
  const cleanTitle = (song.title || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();

  for (const [genreKey, list] of Object.entries(rawJsonSongs)) {
    if (Array.isArray(list)) {
      const match = list.find((s) => {
        const sLink = (s.link || "").split("?")[0].toLowerCase().trim();
        const sTitle = (s.title || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();
        return (cleanLink && sLink === cleanLink) || (cleanTitle && sTitle && sTitle === cleanTitle);
      });
      if (match) return genreKey;
    }
  }

  return "hindi";
}

/* ── IN-APP OFFLINE STORAGE (PWA SANDBOX) ── */
export function getOfflineSongs() {
  try {
    return JSON.parse(localStorage.getItem(OFFLINE_STORAGE_KEY) || "[]");
  } catch {
    return [];
  }
}

const nativeOfflineBridge = (typeof window !== "undefined" && window.MusicsAuraNative && typeof window.MusicsAuraNative.downloadTrack === "function")
  ? window.MusicsAuraNative
  : null;
const nativeDownloadSongs = new Map();

export function isSongOffline(song) {
  if (!song) return false;
  const id = song.id || song.link;
  if (nativeOfflineBridge && id) {
    try {
      return !!nativeOfflineBridge.isTrackDownloaded(id);
    } catch {}
  }
  const list = getOfflineSongs();
  const rawTarget = song.link ? song.link.split("?")[0] : "";
  return list.some((s) => {
    return (s.id || s.link) === id || (rawTarget && s.link && s.link.split("?")[0] === rawTarget);
  });
}

if (typeof window !== "undefined" && nativeOfflineBridge) {
  window.__onNativeDownloadState = (trackId, status, errMsg) => {
    const song = nativeDownloadSongs.get(trackId) || getOfflineSongs().find((s) => (s.id || s.link) === trackId);
    if (status === "downloading") {
      if (song) updateOfflineIcons(song, "downloading");
      return;
    }

    activeDownloads.delete(trackId);
    activeDownloadTimestamps.delete(trackId);
    nativeDownloadSongs.delete(trackId);

    if (status === "done") {
      if (song) {
        const freshList = getOfflineSongs();
        const existingIdx = freshList.findIndex((s) => (s.id || s.link) === trackId);
        if (existingIdx >= 0) {
          freshList[existingIdx] = song;
        } else {
          freshList.unshift(song);
        }
        localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(freshList));
        updateOfflineIcons(song, "downloaded");
        if (isOfflineFilterActive()) renderGenre(activeGenre);
        player.showToast(`Saved "${song.title}" in secure offline vault!`);
      }
      updateDownloadBadge();
    } else {
      if (song) {
        updateOfflineIcons(song, "not-downloaded");
        player.showToast(`Failed to download "${song.title}": ${errMsg || "network error"}`, 4000);
      }
    }
    processDownloadQueue();
  };
}

function updateDownloadBadge() {
  updateOfflineBanner();
}

function updateOfflineBanner() {
  const offlineSongs = getOfflineSongs();
  const count = offlineSongs.length;

  if (offlineModeBanner) {
    if (!navigator.onLine) {
      offlineModeBanner.style.display = "flex";
      if (offlineModeCount) {
        offlineModeCount.textContent = `${count} track${count === 1 ? "" : "s"} saved`;
      }
    } else {
      offlineModeBanner.style.display = "none";
    }
  }
}

/* ── ROBUST CONCURRENT-SAFE DOWNLOAD QUEUE MANAGER ── */
const downloadQueue = [];
const activeDownloads = new Set();
const activeDownloadControllers = new Map();
const queuedSongIds = new Set();
const activeDownloadTimestamps = new Map();
const MAX_CONCURRENT_DOWNLOADS = 2; // Optimal concurrency for mobile CDNs and avoids socket exhaustion

function safeCssEscape(val) {
  const s = String(val || "");
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(s);
  return s.replace(/["\\\]\[]/g, "\\$&");
}

function sanitizeMediaUrl(url, fallback = "assets/logo.png") {
  const raw = String(url || "").trim();
  if (!raw) return fallback;
  if (raw.startsWith("assets/") || raw.startsWith("/assets/") || raw.startsWith("blob:") || raw.startsWith("data:image/")) {
    return raw;
  }
  try {
    const parsed = new URL(raw, location.origin);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.href;
  } catch {}
  return fallback;
}

// Request permanent persistence and restore offline metadata from IndexedDB immediately on startup
requestPersistentStorage();
syncOfflineMetadataWithIndexedDB(OFFLINE_STORAGE_KEY).then((restored) => {
  if (restored && restored.length > 0) {
    updateDownloadBadge();
  }
});

// Downloaded tracks are stored permanently in IndexedDB and never purged on remote network glitches


export async function toggleOfflineStorage(song) {
  if (!song || !song.link) return;
  const songId = song.id || song.link;

  // 1. If song is already downloaded, remove it
  if (isSongOffline(song)) {
    try {
      if (nativeOfflineBridge) {
        try { nativeOfflineBridge.removeDownloadedTrack(songId); } catch {}
      }
      await deleteTrackFromStorage(song);
      evictOfflineBlobCache(song);
      const currentList = getOfflineSongs().filter((s) => (s.id || s.link) !== songId);
      localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(currentList));

      player.showToast(`Removed "${song.title}" from Downloads`);
      updateOfflineIcons(song, "not-downloaded");
      updateDownloadBadge();
      if (isOfflineFilterActive()) renderGenre(activeGenre);
    } catch {}
    return;
  }

  // 2. If already downloading or queued, check if stalled
  if (activeDownloads.has(songId) || queuedSongIds.has(songId)) {
    const startedAt = activeDownloadTimestamps.get(songId) || 0;
    // Auto-recover if download has been stuck for more than 45 seconds
    if (startedAt > 0 && Date.now() - startedAt > 45000) {
      const oldController = activeDownloadControllers.get(songId);
      if (oldController) {
        try { oldController.abort(); } catch {}
        activeDownloadControllers.delete(songId);
      }
      activeDownloads.delete(songId);
      queuedSongIds.delete(songId);
      activeDownloadTimestamps.delete(songId);
      player.showToast(`🔄 Resetting stalled download for "${song.title}"...`);
    } else {
      player.showToast(`⏳ "${song.title}" is already in the download queue.`);
      return;
    }
  }

  // 3. Request storage persistence on user gesture
  requestPersistentStorage();

  // 4. Enqueue the song
  queuedSongIds.add(songId);
  downloadQueue.push(song);
  updateOfflineIcons(song, "queued");

  const totalActive = downloadQueue.length + activeDownloads.size;
  player.showToast(`📥 Queued "${song.title}" (${totalActive} in queue)`);

  // 5. Trigger queue processing
  processDownloadQueue();
}

async function processDownloadQueue() {
  if (activeDownloads.size >= MAX_CONCURRENT_DOWNLOADS || downloadQueue.length === 0) {
    return;
  }

  const song = downloadQueue.shift();
  if (!song) return;
  const songId = song.id || song.link;
  const workerToken = Symbol(songId);
  queuedSongIds.delete(songId);
  activeDownloads.add(songId);
  activeDownloadTimestamps.set(songId, Date.now());
  const normalizedLink = normalizeUrl(song.link);

  updateOfflineIcons(song, "downloading");

  // Native Android APK: stream & AES-256-CTR encrypt straight into private app storage
  if (nativeOfflineBridge) {
    nativeDownloadSongs.set(songId, song);
    try {
      nativeOfflineBridge.downloadTrack(songId, normalizedLink);
    } catch {
      nativeDownloadSongs.delete(songId);
      activeDownloads.delete(songId);
      activeDownloadTimestamps.delete(songId);
      updateOfflineIcons(song, "not-downloaded");
      player.showToast(`Could not start download for "${song.title}".`, 3500);
      processDownloadQueue();
    }
    if (activeDownloads.size < MAX_CONCURRENT_DOWNLOADS && downloadQueue.length > 0) {
      processDownloadQueue();
    }
    return;
  }

  (async () => {
    const runController = new AbortController();
    runController._token = workerToken;
    activeDownloadControllers.set(songId, runController);
    try {
      let blob = null;
      let attempts = 0;
      const maxAttempts = 3;

      while (!blob && attempts < maxAttempts && !runController.signal.aborted) {
        attempts++;
        try {
          const timeoutId = setTimeout(() => runController.abort(), 45000);
          const downloadUrl = normalizedLink.includes("?")
            ? `${normalizedLink}&_dl=${Date.now()}`
            : `${normalizedLink}?_dl=${Date.now()}`;

          const res = await fetch(downloadUrl, {
            signal: runController.signal,
            mode: "cors",
            cache: "no-store"
          });
          clearTimeout(timeoutId);

          const ct = (res.headers.get("Content-Type") || "").toLowerCase();
          if (res.ok && !ct.includes("text/html")) {
            const b = await res.blob();
            if (b && b.size > 10240) {
              blob = b;
              break;
            }
          }
        } catch {
          if (runController.signal.aborted) break;
          if (attempts < maxAttempts) {
            await new Promise((r) => setTimeout(r, 1000 * attempts));
          }
        }
      }

      if (runController.signal.aborted) return;

      if (!blob) {
        updateOfflineIcons(song, "not-downloaded");
        player.showToast(`❌ Failed to download "${song.title}". Please check connection.`, 4000);
        return;
      }

      const savedOk = await saveTrackToStorage(song, blob);
      if (!savedOk) {
        updateOfflineIcons(song, "not-downloaded");
        player.showToast(`❌ Storage full or blocked: could not save "${song.title}".`, 4000);
        return;
      }

      if (song.thumbnail && !song.thumbnail.startsWith("assets/")) {
        try {
          const tRes = await fetch(song.thumbnail, { mode: "cors" });
          if (tRes && tRes.ok) {
            const cache = await caches.open(OFFLINE_CACHE_NAME);
            await cache.put(song.thumbnail, tRes);
          }
        } catch {}
      }

      const freshList = getOfflineSongs();
      const existingIdx = freshList.findIndex((s) => (s.id || s.link) === songId);
      if (existingIdx >= 0) {
        freshList[existingIdx] = song;
      } else {
        freshList.unshift(song);
      }
      localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(freshList));

      updateOfflineIcons(song, "downloaded");
      updateDownloadBadge();
      if (isOfflineFilterActive()) renderGenre(activeGenre);

      const remaining = downloadQueue.length + activeDownloads.size - 1;
      if (remaining > 0) {
        player.showToast(`⚡ Saved "${song.title}" (${remaining} remaining)`);
      } else {
        player.showToast(`🎉 Saved "${song.title}"! Ready for offline listening.`);
      }
    } catch (saveErr) {
      updateOfflineIcons(song, "not-downloaded");
      player.showToast(`❌ Could not save "${song.title}": ${saveErr.message}`, 3500);
    } finally {
      if (activeDownloadControllers.get(songId)?._token === workerToken) {
        activeDownloadControllers.delete(songId);
        activeDownloads.delete(songId);
        activeDownloadTimestamps.delete(songId);
      }
      processDownloadQueue();
    }
  })();

  // Also spawn parallel worker if under MAX_CONCURRENT_DOWNLOADS
  if (activeDownloads.size < MAX_CONCURRENT_DOWNLOADS && downloadQueue.length > 0) {
    processDownloadQueue();
  }
}

function updateOfflineIcons(song, state) {
  const songId = song?.id || song?.link;
  if (!songId) return;

  const isOff = state === "downloaded" || state === true;
  const isDownloading = state === "downloading";
  const isQueued = state === "queued";

  let iconName = "offline_bolt";
  let titleText = "Save in App Storage for Offline Listening";
  let sheetText = "Save Offline";

  if (isOff) {
    iconName = "offline_pin";
    titleText = "Downloaded in App Storage";
    sheetText = "Downloaded 📥";
  } else if (isDownloading) {
    iconName = "sync";
    titleText = "Downloading audio...";
    sheetText = "Downloading...";
  } else if (isQueued) {
    iconName = "hourglass_top";
    titleText = "Queued for download...";
    sheetText = "Queued...";
  }

  // Grid cards
  document.querySelectorAll(`.song-card[data-id="${safeCssEscape(songId)}"] .card-offline-btn`).forEach((btn) => {
    btn.classList.toggle("active", isOff || isDownloading || isQueued);
    btn.classList.toggle("is-downloading", isDownloading || isQueued);
    btn.title = titleText;
    const icon = btn.querySelector(".material-icons");
    if (icon) icon.textContent = iconName;
  });

  const activeSong = player.getState().currentSong;
  const activeId = activeSong ? (activeSong.id || activeSong.link) : null;
  if (activeId !== songId) return;

  // Footer player offline button
  if (playerOfflineBtn) {
    playerOfflineBtn.classList.toggle("active", isOff || isDownloading || isQueued);
    playerOfflineBtn.classList.toggle("is-downloading", isDownloading || isQueued);
    playerOfflineBtn.title = titleText;
    const icon = playerOfflineBtn.querySelector(".material-icons");
    if (icon) icon.textContent = iconName;
  }

  // Fullscreen mobile player offline button
  if (fsOfflineBtn) {
    fsOfflineBtn.classList.toggle("active", isOff || isDownloading || isQueued);
    fsOfflineBtn.classList.toggle("is-downloading", isDownloading || isQueued);
    fsOfflineBtn.title = titleText;
    const icon = fsOfflineBtn.querySelector(".material-icons");
    if (icon) icon.textContent = iconName;
    if (fsOfflineText) fsOfflineText.textContent = sheetText;
  }
}

/* ── FAVORITES SYSTEM ── */
export function getFavorites() {
  try {
    return JSON.parse(localStorage.getItem(FAVORITES_KEY) || "[]");
  } catch {
    return [];
  }
}

export function isFavorite(song) {
  if (!song) return false;
  const favs = getFavorites();
  const id = song.id || song.link;
  return favs.some((f) => (f.id || f.link) === id);
}

export function toggleFavorite(song) {
  if (!song) return false;
  let favs = getFavorites();
  const id = song.id || song.link;
  const existsIndex = favs.findIndex((f) => (f.id || f.link) === id);

  if (existsIndex >= 0) {
    favs.splice(existsIndex, 1);
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favs));
    player.showToast(`Removed from favorites`);
    updateHeartIcons(song, false);
    if (activeGenre === "favorites") renderGenre("favorites");
    return false;
  } else {
    favs.unshift(song);
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favs));
    player.showToast(`Added to favorites ❤️`);
    updateHeartIcons(song, true);
    if (activeGenre === "favorites") renderGenre("favorites");
    return true;
  }
}

function updateHeartIcons(song, isFav) {
  const songId = song.id || song.link;

  // Grid cards
  document.querySelectorAll(`.song-card[data-id="${safeCssEscape(songId)}"] .card-fav-btn:not(.card-offline-btn)`).forEach((btn) => {
    btn.classList.toggle("active", isFav);
    const icon = btn.querySelector(".material-icons");
    if (icon) icon.textContent = isFav ? "favorite" : "favorite_border";
  });

  const activeSong = player.getState().currentSong;
  const activeId = activeSong ? (activeSong.id || activeSong.link) : null;
  if (activeId !== songId) return;

  // Footer player heart
  if (playerHeartBtn) {
    playerHeartBtn.classList.toggle("active", isFav);
    const icon = playerHeartBtn.querySelector(".material-icons");
    if (icon) icon.textContent = isFav ? "favorite" : "favorite_border";
  }

  // Fullscreen sheet heart
  if (fsFavBtn) {
    fsFavBtn.classList.toggle("active", isFav);
    const icon = fsFavBtn.querySelector(".material-icons");
    if (icon) icon.textContent = isFav ? "favorite" : "favorite_border";
  }
}

/* ── NORMALIZATION ── */
function normalizeSong(song, genre = "hindi", source = "json") {
  if (!song || !song.title) return null;

  let kw = song.keywords || [];
  if (typeof kw === "string") kw = kw.split(/[,;]/).map((x) => x.trim());
  else if (Array.isArray(kw)) kw = kw.flatMap((k) => (typeof k === "string" ? k.split(/[,;]/).map((x) => x.trim()) : []));
  else kw = [];

  const titleWords  = song.title ? song.title.split(/\s+/) : [];
  const artistWords = song.artist ? song.artist.split(/[,&/]+|\s+/) : [];
  const keywords = Array.from(new Set([...kw, ...titleWords, ...artistWords].map((w) => w.toLowerCase().trim()).filter(Boolean)));

  const cleanGenre = (song.genre || genre || "hindi").toLowerCase().trim();

  return {
    ...song,
    id: song.id || song.link,
    title: song.title || "Untitled",
    artist: song.artist || "MusicsAura",
    thumbnail: song.thumbnail || "assets/logo.png",
    genre: cleanGenre,
    keywords,
    source,
    _search: `${song.title || ""} ${song.artist || ""} ${cleanGenre} ${keywords.join(" ")}`.toLowerCase()
  };
}

/* ── LOCAL BACKUP BUFFER LOADER ── */
function getLocalUploads() {
  try {
    const list = JSON.parse(localStorage.getItem(LOCAL_UPLOADS_KEY) || "[]");
    return list.filter((s) => s && s.link && !isDeletedSong(s));
  } catch {
    return [];
  }
}

const DELETED_SONGS_LINKS_KEY  = "musicsaura_deleted_song_links";
const DELETED_SONGS_TITLES_KEY = "musicsaura_deleted_song_titles";
const DELETED_SONGS_IDS_KEY    = "musicsaura_deleted_song_ids";

let deletedSongLinks     = new Set();
let deletedSongNormLinks = new Set();
let deletedSongTitles    = new Set();
let deletedSongIds       = new Set();

function normalizeUrlKey(url) {
  if (!url) return "";
  try {
    return decodeURIComponent(url.split("?")[0].toLowerCase().trim())
      .replace(/^https?:\/\//i, "")
      .replace(/\.(mp3|webm|m4a|wav|ogg|aac|flac)$/i, "")
      .replace(/[^a-z0-9]/g, "");
  } catch {
    return (url || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();
  }
}

function normalizeTitleKey(str) {
  return (str || "")
    .toLowerCase()
    .replace(/\.(mp3|webm|m4a|wav|ogg|aac|flac)$/i, "")
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

function isDeletedSong(song) {
  if (!song) return true;
  const rawLink = (song.link || "").split("?")[0].toLowerCase().trim();
  if (rawLink && deletedSongLinks.has(rawLink)) return true;

  const normLink = normalizeUrlKey(song.link);
  if (normLink && deletedSongNormLinks.has(normLink)) return true;

  const normTitle = normalizeTitleKey(song.title);
  if (normTitle && deletedSongTitles.has(normTitle)) return true;

  const id = song.id ? String(song.id).trim() : "";
  if (id && deletedSongIds.has(id)) return true;

  return false;
}

function loadLocalDeletedSongs() {
  try {
    const rawLinks = JSON.parse(localStorage.getItem(DELETED_SONGS_LINKS_KEY) || "[]");
    rawLinks.forEach((l) => {
      if (l) {
        deletedSongLinks.add(l.split("?")[0].toLowerCase().trim());
        deletedSongNormLinks.add(normalizeUrlKey(l));
      }
    });

    const rawTitles = JSON.parse(localStorage.getItem(DELETED_SONGS_TITLES_KEY) || "[]");
    rawTitles.forEach((t) => {
      if (t) deletedSongTitles.add(normalizeTitleKey(t));
    });

    const rawIds = JSON.parse(localStorage.getItem(DELETED_SONGS_IDS_KEY) || "[]");
    rawIds.forEach((id) => {
      if (id) deletedSongIds.add(String(id).trim());
    });
  } catch {}
}

function persistDeletedSongsToStorage() {
  try {
    localStorage.setItem(DELETED_SONGS_LINKS_KEY, JSON.stringify(Array.from(deletedSongLinks)));
    localStorage.setItem(DELETED_SONGS_TITLES_KEY, JSON.stringify(Array.from(deletedSongTitles)));
    localStorage.setItem(DELETED_SONGS_IDS_KEY, JSON.stringify(Array.from(deletedSongIds)));
  } catch {}
}

function scrubAllLocalCachesForDeletedSongs() {
  const genres = ["hindi", "punjabi", "vibe", "haryanvi", "rap", "bhojpuri"];
  genres.forEach((g) => {
    try {
      const cacheKey = `musicsaura_json_cache_${g}`;
      const cached = localStorage.getItem(cacheKey);
      if (cached) {
        const list = JSON.parse(cached);
        if (Array.isArray(list)) {
          const filtered = list.filter((s) => s && !isDeletedSong(s));
          if (filtered.length !== list.length) {
            localStorage.setItem(cacheKey, JSON.stringify(filtered));
          }
        }
      }
    } catch {}
  });

  try {
    const rawUploads = localStorage.getItem(LOCAL_UPLOADS_KEY);
    if (rawUploads) {
      const list = JSON.parse(rawUploads);
      if (Array.isArray(list)) {
        const filtered = list.filter((s) => s && !isDeletedSong(s));
        localStorage.setItem(LOCAL_UPLOADS_KEY, JSON.stringify(filtered));
      }
    }
  } catch {}

  try {
    const rawFavs = localStorage.getItem(FAVORITES_KEY);
    if (rawFavs) {
      const list = JSON.parse(rawFavs);
      if (Array.isArray(list)) {
        const filtered = list.filter((s) => s && !isDeletedSong(s));
        localStorage.setItem(FAVORITES_KEY, JSON.stringify(filtered));
      }
    }
  } catch {}

  try {
    const rawOff = localStorage.getItem(OFFLINE_STORAGE_KEY);
    if (rawOff) {
      const list = JSON.parse(rawOff);
      if (Array.isArray(list)) {
        const filtered = list.filter((s) => s && !isDeletedSong(s));
        localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(filtered));
      }
    }
  } catch {}
}

async function loadDeletedSongLinks() {
  try {
    const snapshot = await getDocs(collection(db, "deleted_songs"));
    let addedCount = 0;
    snapshot.forEach((entry) => {
      const data = entry.data();
      const rawLink = (data?.link || "").split("?")[0].toLowerCase().trim();
      const normLink = normalizeUrlKey(data?.link);
      const normTitle = normalizeTitleKey(data?.title);
      const songId = data?.songId || entry.id;

      if (rawLink && !deletedSongLinks.has(rawLink)) {
        deletedSongLinks.add(rawLink);
        addedCount++;
      }
      if (normLink && !deletedSongNormLinks.has(normLink)) {
        deletedSongNormLinks.add(normLink);
        addedCount++;
      }
      if (normTitle && !deletedSongTitles.has(normTitle)) {
        deletedSongTitles.add(normTitle);
        addedCount++;
      }
      if (songId && !deletedSongIds.has(songId)) {
        deletedSongIds.add(String(songId).trim());
        addedCount++;
      }
    });

    if (addedCount > 0) {
      persistDeletedSongsToStorage();
      scrubAllLocalCachesForDeletedSongs();
      rebuildAllCatalogues();
      renderGenre(activeGenre);
    }
  } catch {}
}

function handleSongDeletedNotification(payload) {
  if (!payload) return;
  const rawLink = (payload.link || "").split("?")[0].toLowerCase().trim();
  const normLink = normalizeUrlKey(payload.link);
  const normTitle = normalizeTitleKey(payload.title);
  const songId = payload.id ? String(payload.id).trim() : "";

  if (rawLink) deletedSongLinks.add(rawLink);
  if (normLink) deletedSongNormLinks.add(normLink);
  if (normTitle) deletedSongTitles.add(normTitle);
  if (songId) deletedSongIds.add(songId);

  persistDeletedSongsToStorage();
  scrubAllLocalCachesForDeletedSongs();
  rebuildAllCatalogues();
  renderGenre(activeGenre);
}

if (typeof BroadcastChannel !== "undefined") {
  try {
    const channel = new BroadcastChannel("musicsaura_sync");
    channel.onmessage = (evt) => {
      if (evt?.data?.type === "SONG_DELETED") {
        handleSongDeletedNotification(evt.data.payload);
      }
    };
  } catch {}
}

window.addEventListener("storage", (e) => {
  if (e.key === "musicsaura_last_deleted_event" && e.newValue) {
    try {
      const data = JSON.parse(e.newValue);
      handleSongDeletedNotification(data);
    } catch {}
  }
});

window.addEventListener("musicsaura:song-deleted", (e) => {
  if (e.detail) {
    handleSongDeletedNotification(e.detail);
  }
});

async function removeMissingJsonSongsFromFirestore() {
  const loadedGenres = Object.keys(GENRE_FILES).every((genre) => Array.isArray(rawJsonSongs[genre]));
  if (!loadedGenres) {
    return;
  }

  const jsonLinks = new Set(
    Object.values(rawJsonSongs)
      .flat()
      .map((song) => (song?.link || "").split("?")[0].toLowerCase().trim())
      .filter(Boolean)
  );

  try {
    const snapshot = await getDocs(collection(db, "songs"));
    const removals = [];
    snapshot.forEach((entry) => {
      const data = entry.data();
      const link = (data?.link || "").split("?")[0].toLowerCase().trim();
      if (isDeletedSong(data) || (data?.catalogManaged === true && link && !jsonLinks.has(link))) {
        removals.push(deleteDoc(doc(db, "songs", entry.id)));
      } else if (link && jsonLinks.has(link) && data?.catalogManaged !== true) {
        removals.push(updateDoc(doc(db, "songs", entry.id), { catalogManaged: true }));
      }
    });
    if (removals.length) {
      await Promise.all(removals);
    }
  } catch {}
}

function getSongTimestamp(song) {
  if (!song) return 0;
  const c = song.createdAt;
  if (!c) {
    if (typeof song.id === "string" && song.id.startsWith("local_")) {
      const ts = parseInt(song.id.split("_")[1], 10);
      if (!isNaN(ts)) return ts;
    }
    return song._timestamp || 0;
  }
  if (typeof c.toMillis === "function") return c.toMillis();
  if (typeof c.toDate === "function") return c.toDate().getTime();
  if (typeof c === "number") return c;
  if (typeof c.seconds === "number") return c.seconds * 1000 + (c.nanoseconds ? c.nanoseconds / 1000000 : 0);
  if (c instanceof Date) return c.getTime();
  if (typeof c === "string") {
    const parsed = Date.parse(c);
    if (!isNaN(parsed)) return parsed;
  }
  return song._timestamp || 0;
}

/* ── REBUILD ALL CATALOGUES & GLOBAL SEARCH INDEX ── */
function rebuildAllCatalogues() {
  // Purge any legacy placeholder uploads from local storage
  try {
    const local = JSON.parse(localStorage.getItem(LOCAL_UPLOADS_KEY) || "[]");
    const cleaned = local.filter((s) => s && s.link && s.thumbnail && !s.thumbnail.includes("logo.png") && s.artist !== "Various Artists");
    if (cleaned.length !== local.length) {
      localStorage.setItem(LOCAL_UPLOADS_KEY, JSON.stringify(cleaned));
    }
  } catch {}

  const localUploads = getLocalUploads()
    .map((s) => normalizeSong(s, s?.genre, "local"))
    .filter((s) => s && s.link && !isDeletedSong(s));

  // Merge Firestore songs and local uploads
  const allCustom = [...firestoreSongs, ...localUploads]
    .filter((s) => s && s.link && !isDeletedSong(s));

  // Remove duplicate custom songs by link and keep the latest
  const uniqueMap = new Map();
  allCustom.forEach((s) => {
    if (s && s.link) {
      const cleanLink = s.link.split("?")[0].toLowerCase();
      if (!uniqueMap.has(cleanLink)) {
        uniqueMap.set(cleanLink, s);
      } else {
        const existing = uniqueMap.get(cleanLink);
        if (getSongTimestamp(s) > getSongTimestamp(existing)) {
          uniqueMap.set(cleanLink, s);
        }
      }
    }
  });

  // STRICTLY SORT ALL UPLOADS: Newest releases / uploads ALWAYS on top!
  const uniqueCustom = Array.from(uniqueMap.values()).sort((a, b) => {
    return getSongTimestamp(b) - getSongTimestamp(a);
  });

  // Build each genre preserving raw JSON catalog top order + newest community uploads
  Object.keys(GENRE_FILES).forEach((genre) => {
    const raw = (rawJsonSongs[genre] || []).filter((s) => s && s.link && !isDeletedSong(s));
    const rawLinks = new Set(raw.map((s) => s.link.split("?")[0].toLowerCase().trim()));
    const rawTitles = new Set(raw.map((s) => (s.title || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim()).filter(Boolean));

    const genreUploads = uniqueCustom.filter((s) => s && (s.genre || "").toLowerCase() === genre.toLowerCase());
    const brandNewCommunityUploads = genreUploads.filter((s) => {
      const cleanLink = s.link.split("?")[0].toLowerCase().trim();
      const cleanTitle = (s.title || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();
      return !rawLinks.has(cleanLink) && (!cleanTitle || !rawTitles.has(cleanTitle));
    });

    songsByGenre[genre] = [...brandNewCommunityUploads, ...raw];
  });

  // Guarantee every downloaded song is merged into its specific genre section
  const offlineCatalogSongs = getOfflineSongs();
  offlineCatalogSongs.forEach((offSong) => {
    if (!offSong || !offSong.link || isDeletedSong(offSong)) return;
    const g = getSongGenre(offSong);
    if (!songsByGenre[g]) songsByGenre[g] = [];
    const cleanLink = offSong.link.split("?")[0].toLowerCase().trim();
    const cleanTitle = (offSong.title || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();
    const exists = songsByGenre[g].some((s) => {
      const sLink = (s.link || "").split("?")[0].toLowerCase().trim();
      const sTitle = (s.title || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();
      return (cleanLink && sLink === cleanLink) || (cleanTitle && sTitle && sTitle === cleanTitle);
    });
    if (!exists) {
      songsByGenre[g].push(normalizeSong(offSong, g, "offline_store"));
    }
  });

  // Rebuild global search index containing ALL songs (strictly unique)
  allSongs = [];
  const globalSeenLinks = new Set();
  const globalSeenTitles = new Set();

  // 1. Add all songs from all JSONs (guaranteeing official order)
  Object.values(songsByGenre).forEach((list) => {
    list.forEach((s) => {
      if (!s || !s.link || isDeletedSong(s)) return;
      const cleanLink = s.link.split("?")[0].toLowerCase().trim();
      const cleanTitle = (s.title || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();
      if (!globalSeenLinks.has(cleanLink) && (!cleanTitle || !globalSeenTitles.has(cleanTitle))) {
        globalSeenLinks.add(cleanLink);
        if (cleanTitle) globalSeenTitles.add(cleanTitle);
        allSongs.push(s);
      }
    });
  });

  // Re-render the active view with latest songs
  if (searchGrid && !searchGrid.hidden && (searchInp?.value || mobileSearchInp?.value)) {
    searchSongs(searchInp?.value || mobileSearchInp?.value);
  } else {
    renderGenre(activeGenre);
  }
}

/* ── LOAD RAW JSON FILES (0MS SYNCHRONOUS HYDRATION & ASYNC BACKGROUND REVALIDATION) ── */
function hydrateGenreFromCache(genre) {
  try {
    const cached = localStorage.getItem(`musicsaura_json_cache_${genre}`);
    if (cached) {
      const data = JSON.parse(cached);
      if (Array.isArray(data) && data.length > 0) {
        rawJsonSongs[genre] = data
          .map((s, i) => normalizeSong(s, genre, `json_${genre}_${i}`))
          .filter((s) => s && s.link && !isDeletedSong(s));
        return rawJsonSongs[genre].length > 0;
      }
    }
  } catch {}
  return false;
}

async function fetchAndRevalidateCatalogue(genre) {
  const file = GENRE_FILES[genre];
  if (!file) return [];
  try {
    const controller = new AbortController();
    const cacheKey = `musicsaura_json_cache_${genre}`;
    const cacheTimeKey = `musicsaura_json_cache_time_${genre}`;
    const lastFetched = parseInt(localStorage.getItem(cacheTimeKey) || "0", 10);
    // Skip re-fetching JSON catalogue from Vercel if refreshed within 6 hours (slashes bandwidth)
    if (rawJsonSongs[genre] && rawJsonSongs[genre].length > 0 && Date.now() - lastFetched < 6 * 60 * 60 * 1000) {
      return rawJsonSongs[genre];
    }

    const timeout = setTimeout(() => controller.abort(), 1800);
    const res = await fetch(file, { signal: controller.signal });
    clearTimeout(timeout);
    if (res && res.ok) {
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        const cleanData = data.filter((s) => s && !isDeletedSong(s));
        const oldCached = localStorage.getItem(cacheKey);
        const newStr = JSON.stringify(cleanData);
        try {
          localStorage.setItem(cacheTimeKey, Date.now().toString());
        } catch {}
        if (oldCached !== newStr) {
          try {
            localStorage.setItem(cacheKey, newStr);
          } catch {}
          rawJsonSongs[genre] = cleanData
            .map((s, i) => normalizeSong(s, genre, `json_${genre}_${i}`))
            .filter((s) => s && s.link && !isDeletedSong(s));
          rebuildAllCatalogues();
        }
      }
    }
  } catch {}
  return rawJsonSongs[genre] || [];
}

async function loadRawJson(genre) {
  hydrateGenreFromCache(genre);
  if (!rawJsonSongs[genre] || !rawJsonSongs[genre].length) {
    return await fetchAndRevalidateCatalogue(genre);
  }
  fetchAndRevalidateCatalogue(genre).catch(() => {});
  return rawJsonSongs[genre];
}

/* ── ULTRA LOW-QUOTA FIRESTORE SYNCHRONIZATION WITH 30-MIN CACHE ── */
const FIRESTORE_CACHE_KEY      = "musicsaura_firestore_songs_cache";
const FIRESTORE_CACHE_TIME_KEY = "musicsaura_firestore_cache_time";
const CACHE_VALIDITY_MS        = 30 * 60 * 1000; // 30 minutes cache validity (0 reads for 30 mins)

function loadCachedFirestoreSongs() {
  try {
    const raw = localStorage.getItem(FIRESTORE_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        firestoreSongs = parsed.filter((s) => s && s.link && !isDeletedSong(s));
        rebuildAllCatalogues();
      }
    }
  } catch {}
}

function saveCachedFirestoreSongs(songs) {
  try {
    localStorage.setItem(FIRESTORE_CACHE_KEY, JSON.stringify(songs.slice(0, 300)));
    localStorage.setItem(FIRESTORE_CACHE_TIME_KEY, Date.now().toString());
  } catch {}
}

async function subscribeToFirestoreSongs() {
  // 0. Load cached songs immediately
  loadCachedFirestoreSongs();

  // Check cache freshness: Skip network query completely if refreshed within 3 hours (0 reads!)
  const lastTime = parseInt(localStorage.getItem(FIRESTORE_CACHE_TIME_KEY) || "0", 10);
  const isFresh = Date.now() - lastTime < 3 * 60 * 60 * 1000;
  if (isFresh && firestoreSongs.length > 0) {
    return;
  }

  try {
    // 1. Fetch only recent 15 community uploads to minimize Firestore reads
    const songsQuery = query(collection(db, "songs"), orderBy("createdAt", "desc"), limit(15));
    const snap = await getDocs(songsQuery);

    const newSongs = [];
    snap.forEach((docSnap) => {
      const data = docSnap.data();
      if (data && data.link && !isDeletedSong(data)) {
        const norm = normalizeSong({ id: docSnap.id, ...data }, data.genre, "firestore");
        if (norm && norm.link) {
          newSongs.push(norm);
        }
      }
    });

    if (newSongs.length > 0) {
      firestoreSongs = newSongs;
      saveCachedFirestoreSongs(firestoreSongs);
      rebuildAllCatalogues();
      renderGenre(activeGenre);
    }
  } catch {}
}

/* ── HTML ESCAPER ── */
function escapeHtml(s) {
  return (s || "").toString().replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

/* ── SONG CARD CREATOR ── */
function createCard(song, index) {
  const el = document.createElement("div");
  el.className = "song-card";
  el.dataset.id = song.id || song.link;
  el.dataset.index = String(index);
  el.tabIndex = 0;
  el.setAttribute("role", "button");
  el.setAttribute("aria-label", `${song.title || "Song"} by ${song.artist || "MusicsAura"}`);

  const isFav = isFavorite(song);
  const songId = song.id || song.link;
  const isOff = isSongOffline(song);
  const isDownloading = activeDownloads.has(songId);
  const isQueued = queuedSongIds.has(songId);

  let offIcon = "offline_bolt";
  let offClass = "";
  let offTitle = "Save in App Storage for Offline Listening";

  if (isOff) {
    offIcon = "offline_pin";
    offClass = "active";
    offTitle = "Downloaded in App Storage";
  } else if (isDownloading) {
    offIcon = "sync";
    offClass = "active is-downloading";
    offTitle = "Downloading audio...";
  } else if (isQueued) {
    offIcon = "hourglass_top";
    offClass = "active is-downloading";
    offTitle = "Queued for download...";
  }

  const playerState = player.getState();
  const isPlayingThis = playerState.currentSong && (playerState.currentSong.id || playerState.currentSong.link) === (song.id || song.link);

  if (isPlayingThis) el.classList.add("is-playing");

  const thumbUrl = song.thumbnail || "assets/logo.png";

  el.innerHTML = `
    <div class="card-img-wrap">
      <img
        src="${escapeHtml(thumbUrl)}"
        alt="${escapeHtml(song.title)}"
        loading="lazy"
        decoding="async"
        onerror="this.onerror=null;this.src='assets/logo.png';"
      >
      <div class="card-play-overlay">
        <span class="material-icons play-icon">${isPlayingThis && playerState.isPlaying ? "pause" : "play_arrow"}</span>
      </div>
      <button class="card-fav-btn ${isFav ? "active" : ""}" aria-label="Favorite" title="${isFav ? "Remove Favorite" : "Favorite"}">
        <span class="material-icons">${isFav ? "favorite" : "favorite_border"}</span>
      </button>
      <button class="card-fav-btn card-queue-btn" style="top:auto;bottom:8px;left:8px;background:rgba(12,12,22,0.85);color:var(--violet-light)" aria-label="Add to Queue" title="Add to Queue">
        <span class="material-icons" style="font-size:1.15rem">queue_music</span>
      </button>
      <button class="card-fav-btn card-offline-btn ${offClass}" style="top:auto;bottom:8px;right:8px;background:rgba(12,12,22,0.85);color:${(isOff || isDownloading || isQueued) ? "var(--cyan)" : "var(--text-muted)"}" aria-label="Offline Storage" title="${offTitle}">
        <span class="material-icons" style="font-size:1.1rem">${offIcon}</span>
      </button>
    </div>
    <div class="card-info">
      <div class="card-title" title="${escapeHtml(song.title)}">${escapeHtml(song.title)}</div>
      <div class="card-artist" title="${escapeHtml(song.artist || "MusicsAura")}">${escapeHtml(song.artist || "MusicsAura")}</div>
    </div>
  `;

  // Favorite button click
  const favBtn = el.querySelector(".card-fav-btn:not(.card-offline-btn):not(.card-queue-btn)");
  if (favBtn) {
    favBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleFavorite(song);
    });
  }

  // Add to Queue button click
  const queueBtn = el.querySelector(".card-queue-btn");
  if (queueBtn) {
    queueBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      player.addToQueue(song);
      player.showToast(`➕ Added "${song.title}" to Queue!`, 2000);
      if (activeGenre === "queue") {
        renderGenre("queue");
      }
      updateQueueDrawer();
    });
  }

  // Offline Storage button click
  const offlineBtn = el.querySelector(".card-offline-btn");
  if (offlineBtn) {
    offlineBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleOfflineStorage(song);
    });
  }

  // Instant Hover / Touch Stream Pre-warmer for 0ms start latency
  el.addEventListener("pointerenter", () => {
    if (song.link) player.prefetchAudioStream(song.link);
  }, { passive: true, once: true });

  el.addEventListener("pointerdown", () => {
    if (song.link) player.prefetchAudioStream(song.link);
  }, { passive: true, once: true });

  return el;
}

/* ── ULTRA-FAST CHUNKED RENDERER (INSTANT <15MS INITIAL PAINT ON TV & MOBILE) ── */
const CHUNK_SIZE = 30;

function renderSongList(container, songs, emptyMsg = "No tracks available.") {
  const cleanSongs = (songs || []).filter((s) => s && s.title && s.link);
  container._songs = cleanSongs;

  if (container._chunkTimer) {
    if (container._chunkIsIdle && typeof cancelIdleCallback === "function") {
      cancelIdleCallback(container._chunkTimer);
    } else {
      clearTimeout(container._chunkTimer);
    }
    container._chunkTimer = null;
    container._chunkIsIdle = false;
  }

  if (!cleanSongs.length) {
    const p = document.createElement("div");
    p.className = "state-msg empty-msg";
    p.innerHTML = `<span class="material-icons" style="font-size:2.5rem;display:block;margin-bottom:0.5rem;opacity:0.6">library_music</span>${escapeHtml(emptyMsg)}`;
    container.replaceChildren(p);
    return;
  }

  // 1. Render first batch immediately (<15ms paint!)
  const firstBatch = cleanSongs.slice(0, CHUNK_SIZE);
  const frag = document.createDocumentFragment();
  firstBatch.forEach((song, i) => frag.appendChild(createCard(song, i)));
  container.replaceChildren(frag);

  // 2. Incrementally stream remaining chunks during idle frames without freezing the UI thread
  if (cleanSongs.length > CHUNK_SIZE) {
    let currentOffset = CHUNK_SIZE;
    const appendNextChunk = () => {
      if (container._songs !== cleanSongs || currentOffset >= cleanSongs.length) {
        container._chunkTimer = null;
        return;
      }
      const nextBatch = cleanSongs.slice(currentOffset, currentOffset + CHUNK_SIZE);
      const subFrag = document.createDocumentFragment();
      nextBatch.forEach((song, idx) => {
        subFrag.appendChild(createCard(song, currentOffset + idx));
      });
      container.appendChild(subFrag);
      currentOffset += CHUNK_SIZE;

      if (currentOffset < cleanSongs.length) {
        if (typeof requestIdleCallback === "function") {
          container._chunkIsIdle = true;
          container._chunkTimer = requestIdleCallback(appendNextChunk, { timeout: 120 });
        } else {
          container._chunkIsIdle = false;
          container._chunkTimer = setTimeout(appendNextChunk, 20);
        }
      } else {
        container._chunkTimer = null;
        container._chunkIsIdle = false;
      }
    };

    if (typeof requestIdleCallback === "function") {
      container._chunkIsIdle = true;
      container._chunkTimer = requestIdleCallback(appendNextChunk, { timeout: 120 });
    } else {
      container._chunkIsIdle = false;
      container._chunkTimer = setTimeout(appendNextChunk, 20);
    }
  }
}

/* ── HERO BANNER UPDATE ── */
function updateHeroBanner(songs) {
  if (!songs || !songs.length) {
    if (heroTitle) heroTitle.textContent = isOfflineFilterActive() ? "Offline Library" : "Immersive Soundscapes";
    if (heroDesc) heroDesc.textContent = isOfflineFilterActive()
      ? "Save tracks by tapping the download icon on any song while online."
      : "Experience seamless crossfade, studio equalizer, and gapless high-fidelity streaming.";
    if (heroImg) heroImg.src = "assets/logo.png";
    if (heroPlayBtn) {
      heroPlayBtn.onclick = () => {
        const off = getOfflineSongs();
        if (off.length > 0) {
          player.setPlaylist(off, 0);
          player.playSong(off[0], off, 0, true);
        } else {
          player.showToast("No downloaded songs available offline yet.", 3000);
        }
      };
    }
    return;
  }
  const topSong = songs[0];
  if (heroTitle) heroTitle.textContent = topSong.title || "Immersive Soundscapes";
  if (heroDesc) heroDesc.textContent = `Trending in ${topSong.genre?.toUpperCase() || "HINDI"} — Featuring ${topSong.artist || "Top Artists"}`;
  if (heroImg) heroImg.src = topSong.thumbnail || "assets/logo.png";

  if (heroPlayBtn) {
    heroPlayBtn.onclick = () => {
      player.setPlaylist(songs, 0);
      player.playSong(topSong, songs, 0, true);
    };
  }
}

/* ── GENRE SWITCHER ── */
function selectGenre(genre) {
  activeGenre = genre;

  genrePills.forEach((pill) => {
    pill.classList.toggle("active", pill.dataset.genre === genre);
  });

  grid.hidden = false;
  grid.style.display = "";
  searchGrid.hidden = true;
  searchGrid.style.display = "none";
  if (heroBanner) heroBanner.style.display = "";
  if (searchInp) searchInp.value = "";
  if (mobileSearchInp) mobileSearchInp.value = "";
  if (searchClearBtn) searchClearBtn.style.display = "none";
  if (mobileSearchClearBtn) mobileSearchClearBtn.style.display = "none";

  renderGenre(genre);
}

export function getSongsForSection(genre) {
  if (genre === "queue") {
    const { playlist = [], currentIndex = 0, currentSong = null, userQueue = [] } = player.getState();
    const upcoming = playlist.length > 0 ? playlist.slice(currentIndex + (currentSong ? 1 : 0)) : [];
    let queueSongs = currentSong ? [currentSong, ...userQueue, ...upcoming] : [...userQueue, ...upcoming];
    if (queueSongs.length === 0 && playlist.length > 0) {
      queueSongs = [...playlist];
    }
    if (isOfflineFilterActive()) {
      queueSongs = queueSongs.filter(isSongOffline);
    }
    return queueSongs;
  }

  if (genre === "favorites") {
    let favs = getFavorites().map((s) => normalizeSong(s, s.genre || "favorites", "fav"));
    if (isOfflineFilterActive()) {
      favs = favs.filter(isSongOffline);
    }
    return favs;
  }

  let songs = [...(songsByGenre[genre] || [])];

  // Guarantee all downloaded songs belonging to this genre are included
  const offlineSongs = getOfflineSongs();
  const offlineForGenre = offlineSongs.filter((s) => getSongGenre(s) === genre);
  if (offlineForGenre.length > 0) {
    const existingLinks = new Set(songs.map((s) => (s.link || "").split("?")[0].toLowerCase().trim()));
    offlineForGenre.forEach((offSong) => {
      const cleanLink = (offSong.link || "").split("?")[0].toLowerCase().trim();
      if (!existingLinks.has(cleanLink)) {
        songs.push(normalizeSong(offSong, genre, "offline_store"));
        existingLinks.add(cleanLink);
      }
    });
  }

  if (isOfflineFilterActive()) {
    return songs.filter(isSongOffline);
  }
  return songs;
}

function renderGenre(genre) {
  if (!genre) genre = DEFAULT_GENRE;

  if (genre === "queue") {
    const queueSongs = getSongsForSection("queue");
    if (isOfflineFilterActive()) {
      renderSongList(
        grid,
        queueSongs,
        "No downloaded songs in Queue yet. Downloaded songs in queue will appear here even without internet!"
      );
    } else {
      renderSongList(
        grid,
        queueSongs,
        "Queue is empty! Tap the queue icon on any song thumbnail to add tracks straight to your queue."
      );
    }
    updateHeroBanner(queueSongs);
    updateOfflineBanner();
    return;
  }

  if (genre === "favorites") {
    const favs = getSongsForSection("favorites");
    if (isOfflineFilterActive()) {
      renderSongList(
        grid,
        favs,
        "No downloaded songs in Favorites yet. Tap the heart and download icons while online to listen offline!"
      );
    } else {
      renderSongList(
        grid,
        favs,
        "No favorite songs yet! Tap the heart icon on any song to add it here."
      );
    }
    updateHeroBanner(favs);
    updateOfflineBanner();
    return;
  }

  const songs = getSongsForSection(genre);

  if (isOfflineFilterActive()) {
    // OFFLINE / DOWNLOADED FILTER: Show ONLY downloaded songs in this specific section!
    const offlineSongs = getOfflineSongs();
    const totalOffline = offlineSongs.length;
    const genreTitle = GENRE_TITLES[genre] || `${genre.toUpperCase()}`;

    let emptyMsg = `No downloaded songs in ${genreTitle} yet.`;
    if (totalOffline > 0) {
      emptyMsg += ` 🎧 You have ${totalOffline} downloaded track(s) in other categories!`;
    } else {
      emptyMsg += ` Tap the ⚡ icon on any song while online to download it for offline play.`;
    }

    renderSongList(grid, songs, emptyMsg);
    updateHeroBanner(songs);
  } else {
    // ONLINE: Show ALL songs in this genre section!
    const emptyMsg = `No songs available in ${GENRE_TITLES[genre] || genre}.`;
    renderSongList(grid, songs, emptyMsg);
    updateHeroBanner(songs);
  }

  updateOfflineBanner();
}

/* ── SEARCH ENGINE ── */
function getAllSearchableSongs() {
  if (isOfflineFilterActive()) {
    return getOfflineSongs().map((s) => normalizeSong(s, getSongGenre(s), "offline"));
  }

  if (allSongs && allSongs.length > 0) return allSongs;
  const list = [];
  const seen = new Set();

  getOfflineSongs().forEach((s) => {
    if (s && s.link && !seen.has(s.link)) {
      seen.add(s.link);
      const norm = normalizeSong(s, getSongGenre(s), "offline");
      if (norm) list.push(norm);
    }
  });

  Object.values(songsByGenre).forEach((genreList) => {
    (genreList || []).forEach((s) => {
      if (s && s.link && !seen.has(s.link)) {
        seen.add(s.link);
        list.push(s);
      }
    });
  });

  return list;
}

function searchSongs(query) {
  const q = (query || "").trim().toLowerCase();

  if (searchClearBtn) searchClearBtn.style.display = q ? "block" : "none";
  if (mobileSearchClearBtn) mobileSearchClearBtn.style.display = q ? "block" : "none";

  if (!q) {
    searchGrid.hidden = true;
    searchGrid.style.display = "none";
    grid.hidden = false;
    grid.style.display = "";
    if (heroBanner) heroBanner.style.display = "";
    return;
  }

  const pool = getAllSearchableSongs();
  const terms = q.split(/\s+/).filter(Boolean);

  const matches = pool.filter((song) => {
    if (!song) return false;
    const title = (song.title || "").toLowerCase();
    const artist = (song.artist || "").toLowerCase();
    const genre = (song.genre || "").toLowerCase();
    const kw = Array.isArray(song.keywords) ? song.keywords.join(" ").toLowerCase() : "";
    const searchTarget = `${title} ${artist} ${genre} ${kw} ${song._search || ""}`.toLowerCase();
    return terms.every((term) => searchTarget.includes(term));
  });

  renderSongList(searchGrid, matches, `No songs found matching "${query}". Try another track title, artist, or genre.`);
  grid.hidden = true;
  grid.style.display = "none";
  searchGrid.hidden = false;
  searchGrid.style.display = "grid";
  if (heroBanner) heroBanner.style.display = "none";
}

/* ── CARD CLICK DELEGATION ── */
function setupContainerClickHandler(container) {
  if (container._bound) return;
  container._bound = true;

  container.addEventListener("click", (e) => {
    if (e.target.closest(".card-fav-btn")) return;
    const card = e.target.closest(".song-card");
    if (!card) return;

    const songs = container._songs || [];
    const idx = parseInt(card.dataset.index || "-1", 10);
    if (idx < 0 || !songs[idx]) return;

    const selectedSong = songs[idx];
    const playerState = player.getState();

    // If clicking current song, toggle play/pause
    if (playerState.currentSong && (playerState.currentSong.id || playerState.currentSong.link) === (selectedSong.id || selectedSong.link)) {
      player.togglePlay();
    } else {
      player.playSong(selectedSong, songs, idx, true);
    }
    updateQueueDrawer();
  });

  // TV Remote OK / Enter / Select Key Handler
  container.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === "Select" || e.keyCode === 13) {
      if (e.target.closest(".card-fav-btn")) return;
      const card = e.target.closest(".song-card");
      if (card) {
        e.preventDefault();
        card.click();
      }
    }
  });
}

/* ── FULLSCREEN MOBILE PLAYER SHEET ── */
function openFullscreenPlayer() {
  if (fsSheet) fsSheet.classList.add("open");
}

function closeFullscreenPlayer() {
  if (fsSheet) fsSheet.classList.remove("open");
}

if (playerMobileTrigger) {
  playerMobileTrigger.addEventListener("click", (e) => {
    if (window.innerWidth <= 768 && !e.target.closest(".player-fav-btn")) {
      openFullscreenPlayer();
    }
  });
}

if (expandPlayerBtn) expandPlayerBtn.onclick = openFullscreenPlayer;
if (fsCloseBtn) fsCloseBtn.onclick = closeFullscreenPlayer;
if (fsQueueBtn) fsQueueBtn.onclick = () => { closeFullscreenPlayer(); openQueue(); };

if (playerHeartBtn) {
  playerHeartBtn.onclick = (e) => {
    e.stopPropagation();
    const state = player.getState();
    if (state.currentSong) toggleFavorite(state.currentSong);
  };
}

if (playerOfflineBtn) {
  playerOfflineBtn.onclick = (e) => {
    e.stopPropagation();
    const state = player.getState();
    if (state.currentSong) toggleOfflineStorage(state.currentSong);
  };
}

if (fsFavBtn) {
  fsFavBtn.onclick = () => {
    const state = player.getState();
    if (state.currentSong) toggleFavorite(state.currentSong);
  };
}

if (fsOfflineBtn) {
  fsOfflineBtn.onclick = () => {
    const state = player.getState();
    if (state.currentSong) toggleOfflineStorage(state.currentSong);
  };
}

if (fsPlayPause) fsPlayPause.onclick = () => player.togglePlay();
if (fsPrev) fsPrev.onclick = () => player.prev();
if (fsNext) fsNext.onclick = () => player.next();
if (fsShuffle) fsShuffle.onclick = () => player.toggleShuffle();
if (fsRepeat) fsRepeat.onclick = () => player.cycleRepeat();
if (fsSleepBtn) fsSleepBtn.onclick = () => { closeFullscreenPlayer(); sleepModal?.classList.add("open"); };

if (fsSeek) {
  fsSeek.addEventListener("input", () => {
    const dur = player.getState().duration;
    if (dur > 0) {
      const sec = (fsSeek.value / 100) * dur;
      if (fsCurrentTime) fsCurrentTime.textContent = formatTime(sec);
    }
  });
  fsSeek.addEventListener("change", () => {
    const dur = player.getState().duration;
    if (dur > 0) {
      const sec = (fsSeek.value / 100) * dur;
      player.seek(sec);
    }
  });
}

/* ── AUDIO FX & EQUALIZER MODAL ── */
function openFxModal() {
  if (audioFxModal) audioFxModal.classList.add("open");
}

function closeFxModal() {
  if (audioFxModal) audioFxModal.classList.remove("open");
}

if (audioFxBtn) audioFxBtn.onclick = openFxModal;
if (playerFxBtn) playerFxBtn.onclick = openFxModal;
if (heroFxBtn) heroFxBtn.onclick = openFxModal;
if (fsFxBtn) fsFxBtn.onclick = () => { closeFullscreenPlayer(); openFxModal(); };
if (closeFxBtn) closeFxBtn.onclick = closeFxModal;

const clearCacheBtn = document.getElementById("clear-cache-btn");
if (clearCacheBtn) {
  clearCacheBtn.addEventListener("click", async () => {
    player.showToast("🧹 Purging audio cache & refreshing...", 2500);
    try {
      if ("caches" in window) {
        const keys = await caches.keys();
        // Preserve OFFLINE_CACHE_NAME so user-downloaded tracks stay intact
        await Promise.all(keys.filter((k) => k !== OFFLINE_CACHE_NAME).map((k) => caches.delete(k)));
      }
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        for (const reg of regs) {
          await reg.unregister();
        }
      }
      player.showToast("✅ Audio cache cleared! Reloading fresh stream...", 1500);
      setTimeout(() => {
        location.href = location.pathname + "?refresh=" + Date.now();
      }, 800);
    } catch {
      location.reload();
    }
  });
}

if (audioFxModal) {
  audioFxModal.addEventListener("click", (e) => {
    if (e.target === audioFxModal) closeFxModal();
  });
}

if (crossfadeSlider && crossfadeVal) {
  const currentCrossfade = player.getState().crossfadeSeconds;
  crossfadeSlider.value = currentCrossfade;
  crossfadeVal.textContent = currentCrossfade === -1 ? "Off" : currentCrossfade === 0 ? "0s (Gapless)" : currentCrossfade === 12 ? "12s (Default)" : (currentCrossfade === 20 ? "20s (Max)" : `${currentCrossfade}s`);

  crossfadeSlider.addEventListener("input", (e) => {
    const sec = parseInt(e.target.value, 10);
    crossfadeSlider.value = sec;
    crossfadeVal.textContent = sec === -1 ? "Off" : sec === 0 ? "0s (Gapless)" : sec === 12 ? "12s (Default)" : (sec === 20 ? "20s (Max)" : `${sec}s`);
    player.setCrossfade(sec);
  });
}

// EQ Presets & 5-Band Slider Elements
const eqActiveLabel = document.getElementById("eq-active-label");
const b60  = document.getElementById("eq-band-60");
const b250 = document.getElementById("eq-band-250");
const b1k  = document.getElementById("eq-band-1k");
const b3k  = document.getElementById("eq-band-3k");
const b10k = document.getElementById("eq-band-10k");

const v60  = document.getElementById("eq-val-60");
const v250 = document.getElementById("eq-val-250");
const v1k  = document.getElementById("eq-val-1k");
const v3k  = document.getElementById("eq-val-3k");
const v10k = document.getElementById("eq-val-10k");

function syncSlidersToPreset(preset) {
  let g60 = 0, g250 = 0, g1k = 0, g3k = 0, g10k = 0;
  if (preset === "bass")       { g60 = 11; g250 = 7; g1k = 0; g3k = 2; g10k = 3; }
  else if (preset === "vocal") { g60 = -3; g250 = -1; g1k = 8; g3k = 5; g10k = 2; }
  else if (preset === "acoustic") { g60 = 3; g250 = 4; g1k = 3; g3k = 4; g10k = 5; }
  else if (preset === "electronic") { g60 = 10; g250 = 6; g1k = -1; g3k = 4; g10k = 7; }
  else if (preset === "rock")  { g60 = 7; g250 = 5; g1k = 3; g3k = 6; g10k = 4; }

  if (b60)  b60.value  = g60;
  if (b250) b250.value = g250;
  if (b1k)  b1k.value  = g1k;
  if (b3k)  b3k.value  = g3k;
  if (b10k) b10k.value = g10k;

  if (v60)  v60.textContent  = `${g60 > 0 ? "+" : ""}${g60}dB`;
  if (v250) v250.textContent = `${g250 > 0 ? "+" : ""}${g250}dB`;
  if (v1k)  v1k.textContent  = `${g1k > 0 ? "+" : ""}${g1k}dB`;
  if (v3k)  v3k.textContent  = `${g3k > 0 ? "+" : ""}${g3k}dB`;
  if (v10k) v10k.textContent = `${g10k > 0 ? "+" : ""}${g10k}dB`;
}

document.querySelectorAll(".eq-preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".eq-preset-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const preset = btn.dataset.preset;
    if (eqActiveLabel) eqActiveLabel.textContent = btn.textContent;
    syncSlidersToPreset(preset);
    player.setEqualizerPreset(preset);
  });
});

[b60, b250, b1k, b3k, b10k].forEach((slider) => {
  if (!slider) return;
  slider.addEventListener("input", () => {
    document.querySelectorAll(".eq-preset-btn").forEach((b) => b.classList.remove("active"));
    if (eqActiveLabel) eqActiveLabel.textContent = "Custom Profile";

    const g60  = parseFloat(b60?.value || 0);
    const g250 = parseFloat(b250?.value || 0);
    const g1k  = parseFloat(b1k?.value || 0);
    const g3k  = parseFloat(b3k?.value || 0);
    const g10k = parseFloat(b10k?.value || 0);

    if (v60)  v60.textContent  = `${g60 > 0 ? "+" : ""}${g60}dB`;
    if (v250) v250.textContent = `${g250 > 0 ? "+" : ""}${g250}dB`;
    if (v1k)  v1k.textContent  = `${g1k > 0 ? "+" : ""}${g1k}dB`;
    if (v3k)  v3k.textContent  = `${g3k > 0 ? "+" : ""}${g3k}dB`;
    if (v10k) v10k.textContent = `${g10k > 0 ? "+" : ""}${g10k}dB`;

    player.setEqualizerCustom(g60, g250, g1k, g3k, g10k);
  });
});

try {
  const savedPreset = localStorage.getItem("musicsaura_eq_preset") || "flat";
  const matchingBtn = document.querySelector(`.eq-preset-btn[data-preset="${savedPreset}"]`);
  if (matchingBtn) {
    document.querySelectorAll(".eq-preset-btn").forEach((b) => b.classList.remove("active"));
    matchingBtn.classList.add("active");
    if (eqActiveLabel) eqActiveLabel.textContent = matchingBtn.textContent;
    syncSlidersToPreset(savedPreset);
  }
} catch {}

// Speed Buttons
document.querySelectorAll(".speed-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".speed-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const spd = btn.dataset.speed;
    if (speedVal) speedVal.textContent = `${spd}x`;
    player.setPlaybackSpeed(spd);
  });
});

// Speaker Boost (Up to 500% with Peak Limiter Anti-Tear Protection)
const boostSlider = document.getElementById("boost-slider");
const boostVal    = document.getElementById("boost-val");
const boostBtns   = document.querySelectorAll(".boost-btn");

function syncBoostUI(pct) {
  if (boostSlider) boostSlider.value = pct;
  if (boostVal) {
    boostVal.textContent = pct === 100 ? "100% (Normal)" : `${pct}% (${pct >= 300 ? "Max Boost 🔥" : "Amplified 🔊"})`;
  }
  boostBtns.forEach((btn) => {
    btn.classList.toggle("active", parseInt(btn.dataset.boost, 10) === pct);
  });
}

if (boostSlider) {
  const currentBoost = player.getVolumeBoost ? player.getVolumeBoost() : 100;
  syncBoostUI(currentBoost);

  boostSlider.addEventListener("input", (e) => {
    const pct = parseInt(e.target.value, 10);
    syncBoostUI(pct);
    player.setVolumeBoost(pct);
  });
}

boostBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    const pct = parseInt(btn.dataset.boost, 10);
    syncBoostUI(pct);
    player.setVolumeBoost(pct);
  });
});

// Smart TV Mode Controls
const tvModeBtns = document.querySelectorAll(".tv-mode-btn");
const tvModeVal  = document.getElementById("tv-mode-val");

function syncTvModeUI(setting) {
  tvModeBtns.forEach((b) => b.classList.toggle("active", b.dataset.tv === setting));
  if (tvModeVal) {
    if (setting === "auto") tvModeVal.textContent = isTV ? "Auto (TV Active 📺)" : "Auto (Standard)";
    else if (setting === "on") tvModeVal.textContent = "Force On 🚀";
    else tvModeVal.textContent = "Force Off";
  }
}

const currentTvSetting = localStorage.getItem("musicsaura_tv_mode") || "auto";
syncTvModeUI(currentTvSetting);

tvModeBtns.forEach((btn) => {
  btn.addEventListener("click", () => {
    const setting = btn.dataset.tv;
    localStorage.setItem("musicsaura_tv_mode", setting);
    syncTvModeUI(setting);
    const shouldBeTv = setting === "on" || (setting === "auto" && isTVDevice());
    document.body.classList.toggle("tv-mode", shouldBeTv);
    if (player.setTvMode) player.setTvMode(shouldBeTv);
    player.showToast(shouldBeTv ? "📺 TV Zero-Lag Mode active" : "Standard mode active");
  });
});

/* ── QUEUE DRAWER MANAGEMENT ── */
function updateQueueDrawer() {
  if (!queueListEl) return;
  const { playlist = [], currentIndex = 0, userQueue = [] } = player.getState();

  const totalCount = userQueue.length + playlist.length;
  if (queueCountEl) queueCountEl.textContent = `${totalCount}`;

  if (!userQueue.length && !playlist.length) {
    queueListEl.innerHTML = `<div class="empty-state">Queue is empty. Tap the queue icon on any song to add tracks!</div>`;
    return;
  }

  const frag = document.createDocumentFragment();

  // 1. PRIORITY QUEUE SECTION (Tracks explicitly added by user)
  if (userQueue.length > 0) {
    const qHeader = document.createElement("div");
    qHeader.style.cssText = "font-size:0.75rem;font-weight:700;color:var(--violet-light);padding:0.6rem 0.6rem 0.3rem;text-transform:uppercase;letter-spacing:0.5px;display:flex;align-items:center;gap:6px";
    qHeader.innerHTML = `<span class="material-icons" style="font-size:0.95rem">bolt</span> Priority Queue (Plays Next)`;
    frag.appendChild(qHeader);

    userQueue.forEach((song, qIdx) => {
      const item = document.createElement("div");
      item.className = "queue-item priority-queue-item";
      const isOff = isSongOffline(song);
      const offBadge = isOff
        ? '<span class="material-icons" style="font-size:0.85rem;color:var(--cyan);vertical-align:middle;margin-left:4px" title="Downloaded in App Storage">offline_pin</span>'
        : '';

      item.innerHTML = `
        <div class="queue-num" style="color:var(--violet-light);font-size:0.75rem;font-weight:700">Q${qIdx + 1}</div>
        <img src="${escapeHtml(song.thumbnail || "assets/logo.png")}" alt="" class="queue-thumb" onerror="this.src='assets/logo.png'">
        <div class="queue-meta">
          <div class="queue-title">${escapeHtml(song.title)} ${offBadge}</div>
          <div class="queue-artist">${escapeHtml(song.artist || "Unknown")}</div>
        </div>
        <button class="icon-btn queue-remove-btn" style="width:28px;height:28px;margin-left:auto;opacity:0.6;background:transparent;border:none;color:var(--text-muted);cursor:pointer;display:flex;align-items:center;justify-content:center" title="Remove from Priority Queue" aria-label="Remove from Priority Queue">
          <span class="material-icons" style="font-size:1.05rem">close</span>
        </button>
      `;

      item.addEventListener("click", (e) => {
        if (e.target.closest(".queue-remove-btn")) {
          e.stopPropagation();
          player.removeFromUserQueue(qIdx);
          updateQueueDrawer();
          if (activeGenre === "queue") {
            renderGenre("queue");
          }
          return;
        }
        player.removeFromUserQueue(qIdx);
        player.playSong(song, null, currentIndex, true);
        updateQueueDrawer();
      });

      frag.appendChild(item);
    });
  }

  // 2. PLAYLIST QUEUE SECTION (Default tracks from current playlist)
  if (playlist.length > 0) {
    if (userQueue.length > 0) {
      const pHeader = document.createElement("div");
      pHeader.style.cssText = "font-size:0.75rem;font-weight:700;color:var(--text-muted);padding:0.7rem 0.6rem 0.3rem;text-transform:uppercase;letter-spacing:0.5px;display:flex;align-items:center;gap:6px";
      pHeader.innerHTML = `<span class="material-icons" style="font-size:0.95rem">playlist_play</span> Playing Next from Playlist`;
      frag.appendChild(pHeader);
    }

    playlist.forEach((song, idx) => {
      const item = document.createElement("div");
      item.className = "queue-item";
      if (idx === currentIndex) item.classList.add("is-active");

      const isOff = isSongOffline(song);
      const offBadge = isOff
        ? '<span class="material-icons" style="font-size:0.85rem;color:var(--cyan);vertical-align:middle;margin-left:4px" title="Downloaded in App Storage">offline_pin</span>'
        : '';

      item.innerHTML = `
        <div class="queue-num">${idx === currentIndex ? '<span class="material-icons" style="font-size:1rem;color:var(--violet)">volume_up</span>' : idx + 1}</div>
        <img src="${escapeHtml(song.thumbnail || "assets/logo.png")}" alt="" class="queue-thumb" onerror="this.src='assets/logo.png'">
        <div class="queue-meta">
          <div class="queue-title">${escapeHtml(song.title)} ${offBadge}</div>
          <div class="queue-artist">${escapeHtml(song.artist || "Unknown")}</div>
        </div>
        <button class="icon-btn queue-remove-btn" style="width:28px;height:28px;margin-left:auto;opacity:0.6;background:transparent;border:none;color:var(--text-muted);cursor:pointer;display:flex;align-items:center;justify-content:center" title="Remove from Queue" aria-label="Remove from Queue">
          <span class="material-icons" style="font-size:1.05rem">close</span>
        </button>
      `;

      item.addEventListener("click", (e) => {
        if (e.target.closest(".queue-remove-btn")) {
          e.stopPropagation();
          player.removeFromQueue(idx);
          updateQueueDrawer();
          if (activeGenre === "queue") {
            renderGenre("queue");
          }
          return;
        }
        player.playSong(song, playlist, idx, true);
        updateQueueDrawer();
      });

      frag.appendChild(item);
    });
  }

  queueListEl.replaceChildren(frag);
}

function openQueue() {
  updateQueueDrawer();
  if (queueDrawer) queueDrawer.classList.add("open");
  if (queueBackdrop) queueBackdrop.classList.add("open");
}

function closeQueue() {
  if (queueDrawer) queueDrawer.classList.remove("open");
  if (queueBackdrop) queueBackdrop.classList.remove("open");
}

if (queueBtn) queueBtn.onclick = openQueue;
if (closeQueueBtn) closeQueueBtn.onclick = closeQueue;
if (queueBackdrop) queueBackdrop.onclick = closeQueue;

/* ── SLEEP TIMER MODAL ── */
if (sleepTimerBtn && sleepModal) {
  sleepTimerBtn.onclick = () => { sleepModal.classList.add("open"); };
}
if (closeSleepBtn && sleepModal) {
  closeSleepBtn.onclick = () => { sleepModal.classList.remove("open"); };
}
if (sleepModal) {
  sleepModal.addEventListener("click", (e) => {
    if (e.target === sleepModal) sleepModal.classList.remove("open");
    const optionBtn = e.target.closest("[data-timer-minutes]");
    if (optionBtn) {
      const mins = parseInt(optionBtn.dataset.timerMinutes, 10);
      player.setSleepTimer(mins);
      sleepModal.classList.remove("open");
    }
  });
}

/* ── GENRE PILL CLICKS ── */
genrePills.forEach((pill) => {
  pill.addEventListener("click", () => {
    if (pill.dataset.genre) {
      selectGenre(pill.dataset.genre);
    }
  });
});

// ── AUTO-ADVANCE TO NEXT SECTION WHEN ALL SONGS IN CURRENT SECTION END ──
const GENRE_CYCLE = ["hindi", "punjabi", "vibe", "haryanvi", "rap", "bhojpuri"];

player.setSectionAdvancer((fromGenre) => {
  const currentG = fromGenre || activeGenre || "hindi";
  let currIdx = GENRE_CYCLE.indexOf(currentG);
  if (currIdx < 0) currIdx = 0;

  for (let step = 1; step <= GENRE_CYCLE.length; step++) {
    const nextIdx = (currIdx + step) % GENRE_CYCLE.length;
    const nextGenre = GENRE_CYCLE[nextIdx];
    const candidateSongs = getSongsForSection(nextGenre);
    if (candidateSongs && candidateSongs.length > 0) {
      return {
        songs: candidateSongs,
        genre: nextGenre,
        index: 0
      };
    }
  }
  return null;
});

player.onSectionChange((nextGenre) => {
  selectGenre(nextGenre);
  player.showToast(`🎶 Next Section: ${GENRE_TITLES[nextGenre] || nextGenre}`, 3000);
});

// ── NETWORK CHANGE DETECTORS (ONLINE / OFFLINE) ──
window.addEventListener("online", () => {
  updateOfflineBanner();
  if (searchGrid && !searchGrid.hidden && (searchInp?.value || mobileSearchInp?.value)) {
    searchSongs(searchInp?.value || mobileSearchInp?.value);
  } else {
    renderGenre(activeGenre);
  }
});

window.addEventListener("offline", () => {
  updateOfflineBanner();
  if (searchGrid && !searchGrid.hidden && (searchInp?.value || mobileSearchInp?.value)) {
    searchSongs(searchInp?.value || mobileSearchInp?.value);
  } else {
    renderGenre(activeGenre);
  }
});

/* ── SEARCH INPUT EVENTS ── */
function bindSearchInput(inputEl, clearBtnEl) {
  if (!inputEl) return;
  inputEl.addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    const val = e.target.value;
    if (searchInp && searchInp !== inputEl) searchInp.value = val;
    if (mobileSearchInp && mobileSearchInp !== inputEl) mobileSearchInp.value = val;
    searchTimer = setTimeout(() => searchSongs(val), 100);
  });

  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      clearTimeout(searchTimer);
      searchSongs(inputEl.value);
    }
    if (e.key === "Escape") {
      clearTimeout(searchTimer);
      inputEl.value = "";
      searchSongs("");
    }
  });

  if (clearBtnEl) {
    clearBtnEl.addEventListener("click", () => {
      inputEl.value = "";
      if (searchInp) searchInp.value = "";
      if (mobileSearchInp) mobileSearchInp.value = "";
      searchSongs("");
      inputEl.focus();
    });
  }
}

bindSearchInput(searchInp, searchClearBtn);
bindSearchInput(mobileSearchInp, mobileSearchClearBtn);

/* ── KEYBOARD & TV REMOTE SHORTCUTS ── */
document.addEventListener("keydown", (e) => {
  const target = document.activeElement;
  const tag = target?.tagName?.toLowerCase();
  if (["input", "textarea", "select"].includes(tag)) {
    return;
  }

  // TV Remote Media Keys
  if (e.key === "MediaPlayPause" || e.code === "MediaPlayPause") {
    e.preventDefault();
    player.togglePlay();
    return;
  }
  if (e.key === "MediaPlay") {
    e.preventDefault();
    player.play();
    return;
  }
  if (e.key === "MediaPause") {
    e.preventDefault();
    player.pause();
    return;
  }
  if (e.key === "MediaTrackNext") {
    e.preventDefault();
    player.next();
    return;
  }
  if (e.key === "MediaTrackPrevious") {
    e.preventDefault();
    player.prev();
    return;
  }

  // Space for play/pause
  if (e.code === "Space" && !target?.closest("button, .song-card")) {
    e.preventDefault();
    player.togglePlay();
    return;
  }

  // Do NOT hijack ArrowRight/ArrowLeft if user is navigating the song grid or genre pills on TV!
  const isNavigatingGrid = target?.closest(".song-grid, .genre-scroll-strip, .modal-box");
  if (!isNavigatingGrid) {
    if (e.code === "ArrowRight") {
      e.preventDefault();
      player.next();
    } else if (e.code === "ArrowLeft") {
      e.preventDefault();
      player.prev();
    }
  }

  if (e.key.toLowerCase() === "m" && !isNavigatingGrid) {
    player.toggleMute();
  } else if (e.key.toLowerCase() === "s" && !isNavigatingGrid) {
    player.toggleShuffle();
  } else if (e.key.toLowerCase() === "r" && !isNavigatingGrid) {
    player.cycleRepeat();
  } else if (e.key.toLowerCase() === "f" && !isNavigatingGrid) {
    e.preventDefault();
    if (window.innerWidth >= 768) searchInp?.focus();
    else mobileSearchInp?.focus();
  }
});

/* ── PLAYER STATE SUBSCRIBER ── */
player.subscribe((state) => {
  // Update card playing overlays
  document.querySelectorAll(".song-card").forEach((card) => {
    const cardId = card.dataset.id;
    const isCurrent = state.currentSong && (state.currentSong.id || state.currentSong.link) === cardId;
    card.classList.toggle("is-playing", !!isCurrent);
    const playIcon = card.querySelector(".play-icon");
    if (playIcon) {
      playIcon.textContent = isCurrent && state.isPlaying ? "pause" : "play_arrow";
    }
  });

  // Sync Fullscreen Sheet state
  if (state.currentSong) {
    if (fsTitle) fsTitle.textContent = state.currentSong.title || "Untitled";
    if (fsArtist) fsArtist.textContent = state.currentSong.artist || "MusicsAura";
    const safeThumb = sanitizeMediaUrl(state.currentSong.thumbnail);
    if (fsArtwork) fsArtwork.src = safeThumb;
    if (fsGlow) fsGlow.style.backgroundImage = `url("${safeThumb.replace(/["\\)]/g, "")}")`;

    const isFav = isFavorite(state.currentSong);
    updateHeartIcons(state.currentSong, isFav);

    const isOff = isSongOffline(state.currentSong);
    const songId = state.currentSong.id || state.currentSong.link;
    const offState = isOff ? "downloaded" : (activeDownloads.has(songId) ? "downloading" : (queuedSongIds.has(songId) ? "queued" : "not-downloaded"));
    updateOfflineIcons(state.currentSong, offState);
  }

  if (fsPlayIcon) {
    if (state.isBuffering && state.isPlaying) {
      fsPlayIcon.textContent = "refresh";
      fsPlayIcon.parentElement?.classList.add("is-buffering");
    } else {
      fsPlayIcon.textContent = state.isPlaying ? "pause" : "play_arrow";
      fsPlayIcon.parentElement?.classList.remove("is-buffering");
    }
  }
  if (fsShuffle) fsShuffle.classList.toggle("active", state.isShuffle);
  if (fsRepeat) {
    fsRepeat.classList.toggle("active", state.repeatMode !== "off");
    const icon = fsRepeat.querySelector(".material-icons");
    if (icon) icon.textContent = state.repeatMode === "one" ? "repeat_one" : "repeat";
  }

  if (fsCurrentTime) fsCurrentTime.textContent = formatTime(state.currentTime);
  if (fsDurationTime) fsDurationTime.textContent = formatTime(state.duration);
  if (fsSeek && state.duration > 0) {
    fsSeek.value = (state.currentTime / state.duration) * 100;
  }

  // Update queue active indicator if drawer is open
  if (queueDrawer?.classList.contains("open")) {
    updateQueueDrawer();
  }
});

/* ── AUTH & USER PROFILE ── */
function generateNavAvatar(nameOrEmail, size = 56) {
  const text = (nameOrEmail || "Listener").trim();
  const clean = text.replace(/@.*$/, "").trim();
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  let initials = "U";
  if (parts.length >= 2) {
    initials = (parts[0][0] + parts[1][0]).toUpperCase();
  } else if (parts.length === 1 && parts[0].length > 0) {
    initials = parts[0].slice(0, Math.min(2, parts[0].length)).toUpperCase();
  }

  const palettes = [
    ["#8a5cf6", "#6366f1"],
    ["#ec4899", "#8b5cf6"],
    ["#3b82f6", "#06b6d4"],
    ["#10b981", "#3b82f6"],
    ["#f59e0b", "#ef4444"],
    ["#8b5cf6", "#d946ef"],
    ["#06b6d4", "#3b82f6"]
  ];
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = text.charCodeAt(i) + ((hash << 5) - hash);
  const [col1, col2] = palettes[Math.abs(hash) % palettes.length];
  const fontSize = Math.round(size * 0.42);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">` +
    `<defs><linearGradient id="gn" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${col1}"/><stop offset="100%" stop-color="${col2}"/></linearGradient></defs>` +
    `<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="url(#gn)"/>` +
    `<text x="50%" y="50%" font-size="${fontSize}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif" font-weight="700" fill="#ffffff" text-anchor="middle" dominant-baseline="central">${initials}</text>` +
    `</svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

onAuthStateChanged(auth, (user) => {
  const uploadBtn = document.getElementById("header-upload-btn") || document.querySelector(".header-upload-btn");

  if (!user) {
    if (uploadBtn) uploadBtn.style.display = "none";
    if (navAvatar) {
      navAvatar.referrerPolicy = "no-referrer";
      navAvatar.src = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='56' height='56'%3E%3Ccircle cx='28' cy='28' r='28' fill='%238a5cf6'/%3E%3Ctext x='50%25' y='50%25' font-size='26' fill='white' text-anchor='middle' dy='.35em'%3E👤%3C/text%3E%3C/svg%3E`;
    }
    if (profileBtn) {
      profileBtn.onclick = () => { location.href = "auth.html"; };
    }
    return;
  }

  const displayName = user.displayName || user.providerData?.find(p => p.displayName)?.displayName || "";
  const email = user.email || user.providerData?.find(p => p.email)?.email || "";
  const fallback = generateNavAvatar(displayName || email, 56);
  const photo = user.photoURL || user.providerData?.find(p => p.photoURL)?.photoURL || user.providerData?.[0]?.photoURL || null;

  // Restrict Creator Studio Upload link exclusively to Owner (prabhakaraaryan2007@gmail.com)
  const isOwner = isAdmin(email);
  if (uploadBtn) {
    uploadBtn.style.display = isOwner ? "inline-flex" : "none";
  }

  if (navAvatar) {
    navAvatar.referrerPolicy = "no-referrer";
    navAvatar.onerror = () => {
      navAvatar.onerror = null;
      navAvatar.src = fallback;
    };
    navAvatar.src = photo || fallback;
  }
  if (profileBtn) {
    profileBtn.onclick = () => {
      location.href = isAdmin(user.email) ? "admin-dashboard.html" : "user-dashboard.html";
    };
  }
});

/* ── INITIALIZATION (INSTANT <20MS RENDERING ONLINE/OFFLINE) ── */
(async () => {
  try {
    setupContainerClickHandler(grid);
    setupContainerClickHandler(searchGrid);
    updateDownloadBadge();

    // 0. Load deleted songs blacklist from localStorage in 0ms & scrub cached catalogues
    loadLocalDeletedSongs();
    scrubAllLocalCachesForDeletedSongs();

    // 1. Instant 0ms Synchronous Cache Hydration across all 6 catalogues
    const allGenres = ["hindi", "punjabi", "haryanvi", "rap", "bhojpuri", "vibe"];
    const missingGenres = [];
    allGenres.forEach((g) => {
      const ok = hydrateGenreFromCache(g);
      if (!ok) missingGenres.push(g);
    });

    // 2. Load cached community uploads in 0ms
    loadCachedFirestoreSongs();

    // 3. Build initial catalogue & render IMMEDIATELY (under 15ms!)
    rebuildAllCatalogues();

    const requestedGenre = (() => {
      try {
        const g = (new URL(location.href).searchParams.get("genre") || "").toLowerCase().trim();
        return (g && (GENRE_FILES[g] || g === "favorites" || g === "queue")) ? g : null;
      } catch {
        return null;
      }
    })();

    const offList = getOfflineSongs();
    if (!navigator.onLine && offList.length > 0) {
      const counts = {};
      offList.forEach((s) => {
        const g = getSongGenre(s);
        counts[g] = (counts[g] || 0) + 1;
      });
      const bestGenre = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
      const targetGenre = requestedGenre || ((bestGenre && (GENRE_FILES[bestGenre] || bestGenre === "favorites")) ? bestGenre : DEFAULT_GENRE);
      selectGenre(targetGenre);
      renderGenre(targetGenre);
      player.showToast("✈️ Offline Mode: Showing downloaded songs in their sections", 3500);
    } else if (requestedGenre) {
      selectGenre(requestedGenre);
      renderGenre(requestedGenre);
    } else {
      renderGenre(DEFAULT_GENRE);
    }

    // 4. If any genre wasn't in cache (e.g. first app open), fetch immediately in background
    if (missingGenres.length > 0) {
      Promise.allSettled(missingGenres.map((g) => fetchAndRevalidateCatalogue(g))).then(() => {
        rebuildAllCatalogues();
        if (activeGenre && missingGenres.includes(activeGenre)) {
          renderGenre(activeGenre);
        }
      });
    }

    // 5. In background: Asynchronously revalidate all genres & Firestore community uploads
    if (navigator.onLine) {
      setTimeout(() => {
        allGenres.forEach((g) => {
          if (!missingGenres.includes(g)) {
            fetchAndRevalidateCatalogue(g).catch(() => {});
          }
        });
        loadDeletedSongLinks().catch(() => {});
        subscribeToFirestoreSongs().catch(() => {});
      }, 400);
    }

  } catch {
    renderGenre(DEFAULT_GENRE);
  }
})();
