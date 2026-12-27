// scripts/upload.js — MusicsAura 3.0 Creator Studio & Batch Auto-Publisher
// Duplicate Prevention Engine + Multi-MP3 Auto-Publisher (1 to 40+ Files)

import {
  auth,
  db,
  isAdmin,
  onAuthStateChanged,
  collection, addDoc, getDocs, query, where, orderBy, limit, serverTimestamp,
  doc, deleteDoc, updateDoc, writeBatch
} from "./firebase-config.js";
import { commitSongsToGitHub, deleteSongFromGitHub } from "./github-sync.js";

// Folder Base URLs for File Garden
const FILE_GARDEN_FOLDERS = {
  hindi:    "https://file.garden/aRgAQiYidD0tulQV/Hindi/",
  punjabi:  "https://file.garden/aRgAQiYidD0tulQV/Punjabi/",
  vibe:     "https://file.garden/apMS6Fbun9GoGp1g/Vibe/",
  haryanvi: "https://file.garden/aRgAQiYidD0tulQV/Haryanvi/",
  rap:      "https://file.garden/apMS6Fbun9GoGp1g/Rap/",
  bhojpuri: "https://file.garden/apMS6Fbun9GoGp1g/Bhojpuri/"
};

const GENRE_JSON_FILES = {
  hindi:    "jsons/hindi.json",
  punjabi:  "jsons/punjabi.json",
  vibe:     "jsons/vibe.json",
  haryanvi: "jsons/haryanvi.json",
  rap:      "jsons/rap.json",
  bhojpuri: "jsons/bhojpuri.json"
};

// DOM Elements
const uploadForm            = document.getElementById("creator-upload-form");
const audioUrlInput         = document.getElementById("creator-audio-url");
const quickAudioPicker      = document.getElementById("quick-audio-picker");
const btnSelectAudioFile    = document.getElementById("btn-select-audio-file");
const selectedFileLabel     = document.getElementById("selected-file-label");
const dynamicFolderLink     = document.getElementById("dynamic-folder-link");

const coverUrlInput         = document.getElementById("creator-cover-url");
const coverPreviewImg       = document.getElementById("creator-cover-preview");
const autoFetchTag          = document.getElementById("auto-fetch-tag");
const manualFetchBtn        = document.getElementById("btn-manual-fetch");

const titleInput            = document.getElementById("creator-title");
const artistInput           = document.getElementById("creator-artist");
const genreSelect           = document.getElementById("creator-genre");
const uploaderNameInput     = document.getElementById("creator-uploader-name");
const submitBtn             = document.getElementById("btn-creator-submit");
const uploadAlert           = document.getElementById("upload-alert");

// Batch Multi-Track Queue DOM Elements
const batchQueueContainer   = document.getElementById("batch-queue-container");
const batchQueueTitle       = document.getElementById("batch-queue-title");
const batchQueueSubtitle    = document.getElementById("batch-queue-subtitle");
const batchSetAllGenre      = document.getElementById("batch-set-all-genre");
const btnClearBatch         = document.getElementById("btn-clear-batch");
const batchProgressWrap     = document.getElementById("batch-progress-wrap");
const batchProgressText     = document.getElementById("batch-progress-text");
const batchProgressPct      = document.getElementById("batch-progress-pct");
const batchProgressFill     = document.getElementById("batch-progress-fill");
const batchTrackList        = document.getElementById("batch-track-list");
const batchReadyCount       = document.getElementById("batch-ready-count");
const batchDupCount         = document.getElementById("batch-dup-count");
const btnPublishBatch       = document.getElementById("btn-publish-batch");
const btnPublishBatchText   = document.getElementById("btn-publish-batch-text");

// Bulk Importer elements
const toggleBulkBtn         = document.getElementById("toggle-bulk-btn");
const bulkWrap              = document.getElementById("bulk-importer-wrap");
const bulkUrlsInput         = document.getElementById("bulk-urls");
const bulkGenreSelect       = document.getElementById("bulk-genre");
const submitBulkBtn         = document.getElementById("btn-submit-bulk");
const exportJsonBtn         = document.getElementById("btn-export-json");

const masterSongsList       = document.getElementById("master-songs-list") || document.getElementById("contrib-list");
const masterSongCount       = document.getElementById("master-song-count") || document.getElementById("contrib-count");
const librarySearchInp      = document.getElementById("library-search-input");
const btnClearSearch        = document.getElementById("btn-clear-library-search");
const btnRefreshLibrary     = document.getElementById("btn-refresh-library");
const btnLoadMoreMaster     = document.getElementById("btn-load-more-master");
const contribList           = masterSongsList;
const contribCount          = masterSongCount;

let autoFetchDebounce       = null;
let batchTracks             = []; // Array of { file, title, artist, artwork, genre, streamUrl, isDuplicate, dupReason }

// ─── DUPLICATE DETECTION REGISTRY ──────────────────────────────────
const existingLinks         = new Set();
const existingTitles        = new Set();
const existingSongsRegistry = [];
const deletedLinks          = new Set();
const deletedTitles         = new Set();
const activeCatalogLinks    = new Set();
const activeCatalogTitles   = new Set();

async function clearDeletedMarkers(title, link) {
  const linkKey = normalizeUrlKey(link);
  const titleKey = normalizeKey(title);
  if (linkKey) deletedLinks.delete(linkKey);
  if (titleKey) deletedTitles.delete(titleKey);
  try {
    const snapshot = await getDocs(collection(db, "deleted_songs"));
    await Promise.all(snapshot.docs
      .filter((entry) => {
        const data = entry.data();
        return (data.link && normalizeUrlKey(data.link) === linkKey) ||
          (data.title && normalizeKey(data.title) === titleKey);
      })
      .map((entry) => deleteDoc(doc(db, "deleted_songs", entry.id))));
  } catch {}
}

function normalizeKey(str) {
  return (str || "")
    .toLowerCase()
    .replace(/\.(mp3|webm|m4a|wav|ogg)$/i, "")
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

function normalizeUrlKey(url) {
  if (!url) return "";
  try {
    const clean = decodeURIComponent(url.split("?")[0].toLowerCase().trim())
      .replace(/\.(mp3|webm|m4a|wav|ogg)$/i, "")
      .replace(/[^a-z0-9]/g, "");
    return clean;
  } catch {
    return (url || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();
  }
}

export function purgeDeletedSongEverywhere(song) {
  if (!song) return;
  const songId = song.id ? String(song.id).trim() : "";
  const rawLink = (song.link || "").split("?")[0].toLowerCase().trim();
  const normLink = normalizeUrlKey(song.link);
  const normTitle = normalizeKey(song.title);

  // 1. Update localStorage deleted blacklist
  try {
    const rawLinks = JSON.parse(localStorage.getItem("musicsaura_deleted_song_links") || "[]");
    const linkSet = new Set(rawLinks.map((l) => (l || "").split("?")[0].toLowerCase().trim()).filter(Boolean));
    if (rawLink) linkSet.add(rawLink);
    if (song.link) linkSet.add(song.link.trim());
    localStorage.setItem("musicsaura_deleted_song_links", JSON.stringify(Array.from(linkSet)));

    const rawTitles = JSON.parse(localStorage.getItem("musicsaura_deleted_song_titles") || "[]");
    const titleSet = new Set(rawTitles.map((t) => normalizeKey(t)).filter(Boolean));
    if (normTitle) titleSet.add(normTitle);
    localStorage.setItem("musicsaura_deleted_song_titles", JSON.stringify(Array.from(titleSet)));

    const rawIds = JSON.parse(localStorage.getItem("musicsaura_deleted_song_ids") || "[]");
    const idSet = new Set(rawIds.map((id) => String(id).trim()).filter(Boolean));
    if (songId) idSet.add(songId);
    localStorage.setItem("musicsaura_deleted_song_ids", JSON.stringify(Array.from(idSet)));
  } catch {}

  const isMatchingSong = (s) => {
    if (!s) return false;
    const sId = s.id ? String(s.id).trim() : "";
    if (songId && sId && (sId === songId || sId === rawLink)) return true;
    const sLink = (s.link || "").split("?")[0].toLowerCase().trim();
    if (rawLink && sLink && sLink === rawLink) return true;
    const sNormLink = normalizeUrlKey(s.link);
    if (normLink && sNormLink && sNormLink === normLink) return true;
    const sNormTitle = normalizeKey(s.title);
    if (normTitle && sNormTitle && sNormTitle === normTitle) return true;
    return false;
  };

  // 2. Scrub all 6 genre JSON caches in localStorage
  const genres = ["hindi", "punjabi", "vibe", "haryanvi", "rap", "bhojpuri"];
  genres.forEach((genre) => {
    try {
      const cacheKey = `musicsaura_json_cache_${genre}`;
      const cached = localStorage.getItem(cacheKey);
      if (cached) {
        const list = JSON.parse(cached);
        if (Array.isArray(list)) {
          const filtered = list.filter((s) => !isMatchingSong(s));
          if (filtered.length !== list.length) {
            localStorage.setItem(cacheKey, JSON.stringify(filtered));
          }
        }
      }
    } catch {}
  });

  // 3. Scrub local uploads
  try {
    const rawUploads = localStorage.getItem("musicsaura_local_uploads");
    if (rawUploads) {
      const list = JSON.parse(rawUploads);
      if (Array.isArray(list)) {
        const filtered = list.filter((s) => !isMatchingSong(s));
        localStorage.setItem("musicsaura_local_uploads", JSON.stringify(filtered));
      }
    }
  } catch {}

  // 4. Scrub Firestore cache
  try {
    localStorage.removeItem("musicsaura_firestore_songs_cache");
    localStorage.removeItem("musicsaura_firestore_cache_time");
  } catch {}

  // 5. Scrub favorites
  try {
    const rawFavs = localStorage.getItem("musicsaura_favorites");
    if (rawFavs) {
      const list = JSON.parse(rawFavs);
      if (Array.isArray(list)) {
        const filtered = list.filter((s) => !isMatchingSong(s));
        localStorage.setItem("musicsaura_favorites", JSON.stringify(filtered));
      }
    }
  } catch {}

  // 6. Scrub offline downloads
  try {
    const rawOff = localStorage.getItem("musicsaura_offline_songs");
    if (rawOff) {
      const list = JSON.parse(rawOff);
      if (Array.isArray(list)) {
        const filtered = list.filter((s) => !isMatchingSong(s));
        localStorage.setItem("musicsaura_offline_songs", JSON.stringify(filtered));
      }
    }
  } catch {}

  // 7. Invalidate Service Worker cache for the song's genre JSON
  if (typeof caches !== "undefined") {
    caches.keys().then((names) => {
      names.forEach((name) => {
        caches.open(name).then((cache) => {
          if (song.genre) {
            const g = song.genre.toLowerCase();
            cache.delete(`/jsons/${g}.json`);
            cache.delete(`jsons/${g}.json`);
          }
        }).catch(() => {});
      });
    }).catch(() => {});
  }

  // 8. Cross-tab & PWA Broadcast
  try {
    const payload = {
      id: songId,
      link: song.link || "",
      title: song.title || "",
      genre: song.genre || "",
      ts: Date.now()
    };
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel("musicsaura_sync");
      channel.postMessage({ type: "SONG_DELETED", payload });
      channel.close();
    }
    localStorage.setItem("musicsaura_last_deleted_event", JSON.stringify(payload));
    window.dispatchEvent(new CustomEvent("musicsaura:song-deleted", { detail: payload }));
  } catch {}
}

async function loadExistingRegistry() {
  try {
    // A deleted song may be uploaded again as a replacement.
    try {
      const deletedSnap = await getDocs(collection(db, "deleted_songs"));
      deletedSnap.forEach((docSnap) => {
        const deleted = docSnap.data();
        if (deleted?.link) deletedLinks.add(normalizeUrlKey(deleted.link));
        if (deleted?.title) deletedTitles.add(normalizeKey(deleted.title));
      });
    } catch {}

    // 1. Load static JSON catalogues
    await Promise.all(
      Object.entries(GENRE_JSON_FILES).map(async ([genre, path]) => {
        try {
          const res = await fetch(`${path}?v=${Date.now()}`);
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data)) {
              existingSongsRegistry.push(...data);
              data.forEach((s) => {
                if (s.link && !deletedLinks.has(normalizeUrlKey(s.link))) existingLinks.add(normalizeUrlKey(s.link));
                if (s.title && !deletedTitles.has(normalizeKey(s.title))) existingTitles.add(normalizeKey(s.title));
                if (s.link) activeCatalogLinks.add(normalizeUrlKey(s.link));
                if (s.title) activeCatalogTitles.add(normalizeKey(s.title));
              });
            }
          }
        } catch {}
      })
    );

    // 2. Load recent Firestore published songs (only top 15 to minimize read quota)
    try {
      const snap = await getDocs(query(collection(db, "songs"), orderBy("createdAt", "desc"), limit(15)));
      snap.forEach((docSnap) => {
        const s = docSnap.data();
        const linkKey = normalizeUrlKey(s.link);
        const titleKey = normalizeKey(s.title);
        const isCurrentCatalogSong = activeCatalogLinks.has(linkKey) || activeCatalogTitles.has(titleKey);
        if (s.link && !deletedLinks.has(linkKey) && isCurrentCatalogSong) existingLinks.add(linkKey);
        if (s.title && !deletedTitles.has(titleKey) && isCurrentCatalogSong) existingTitles.add(titleKey);
      });
    } catch {}

    // 3. Load local uploads buffer
    try {
      const local = JSON.parse(localStorage.getItem("musicsaura_local_uploads") || "[]");
      local.forEach((s) => {
        const linkKey = normalizeUrlKey(s.link);
        const titleKey = normalizeKey(s.title);
        const isCurrentCatalogSong = activeCatalogLinks.has(linkKey) || activeCatalogTitles.has(titleKey);
        if (s.link && !deletedLinks.has(linkKey) && isCurrentCatalogSong) existingLinks.add(linkKey);
        if (s.title && !deletedTitles.has(titleKey) && isCurrentCatalogSong) existingTitles.add(titleKey);
      });
    } catch {}

  } catch (err) {
  }
}

function checkIsDuplicate(title, link) {
  const linkKey = normalizeUrlKey(link);
  if (linkKey && existingLinks.has(linkKey)) {
    return { isDuplicate: true, reason: "Same audio link already exists in library" };
  }

  const titleKey = normalizeKey(title);
  if (titleKey && existingTitles.has(titleKey)) {
    return { isDuplicate: true, reason: "Track with matching title already exists" };
  }

  return { isDuplicate: false, reason: "" };
}

function registerNewSong(title, link) {
  if (link) existingLinks.add(normalizeUrlKey(link));
  if (title) existingTitles.add(normalizeKey(title));
}

// ─── SMART TITLE EXTRACTOR ─────────────────────────────────────────
function cleanFilenameToTitle(urlOrFilename) {
  try {
    const clean = urlOrFilename.split("?")[0];
    const rawName = clean.substring(clean.lastIndexOf("/") + 1);
    const decoded = decodeURIComponent(rawName)
      .replace(/\.[^/.]+$/, "")            // remove extension (.mp3)
      .replace(/^\d+[\s._-]+/, "")         // remove track numbers like "01 - "
      .replace(/[\[\(].*?[\]\)]/g, "")     // remove brackets like (320kbps)
      .replace(/[_]/g, " ")                // replace underscores
      .replace(/\s+/g, " ")                // normalize spaces
      .trim();
    return decoded || "Untitled Track";
  } catch {
    return "Untitled Track";
  }
}

function detectGenreFromUrl(url) {
  if (!url) return null;
  const lower = url.toLowerCase();
  if (lower.includes("/vibe/") || lower.includes("vibe") || lower.includes("/dance/") || lower.includes("dance")) return "vibe";
  if (lower.includes("/rap/") || lower.includes("rap")) return "rap";
  if (lower.includes("/bhojpuri/") || lower.includes("bhojpuri")) return "bhojpuri";
  if (lower.includes("/haryanvi/") || lower.includes("haryanvi")) return "haryanvi";
  if (lower.includes("/punjabi/") || lower.includes("punjabi")) return "punjabi";
  if (lower.includes("/hindi/") || lower.includes("hindi")) return "hindi";
  return null;
}

// ─── ITUNES METADATA & HD ARTWORK FETCHER ──────────────────────────
async function fetchOnlineMetadata(queryText) {
  if (!queryText || queryText.trim().length < 2) return null;
  const cleanTerm = queryText.trim();

  try {
    const res = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(cleanTerm)}&entity=song&limit=1`);
    if (!res.ok) return null;
    const data = await res.json();
    if (data.results && data.results.length > 0) {
      const match = data.results[0];
      const hdArtwork = match.artworkUrl100
        ? match.artworkUrl100.replace("100x100bb", "600x600bb")
        : "";
      return {
        title: match.trackName || cleanTerm,
        artist: match.artistName || "Various Artists",
        artwork: hdArtwork,
        genre: match.primaryGenreName || ""
      };
    }
  } catch (err) {
  }
  return null;
}

function showAlert(msg, isError = false) {
  if (!uploadAlert) return;
  uploadAlert.textContent = msg;
  uploadAlert.className = `alert-box ${isError ? "alert-error" : "alert-success"} visible`;
  setTimeout(() => {
    uploadAlert.classList.remove("visible");
  }, 6000);
}

function updateFolderLink(genre) {
  const g = (genre || "hindi").toLowerCase();
  const folderUrl = FILE_GARDEN_FOLDERS[g] || FILE_GARDEN_FOLDERS.hindi;
  if (dynamicFolderLink) {
    dynamicFolderLink.href = folderUrl;
    const name = g.charAt(0).toUpperCase() + g.slice(1);
    dynamicFolderLink.innerHTML = `<span class="material-icons" style="font-size:0.95rem">open_in_new</span> Open ${name} File Garden Folder`;
  }
}

// ─── MULTI-FILE SELECTION & BATCH PROCESSOR ────────────────────────
if (btnSelectAudioFile && quickAudioPicker) {
  btnSelectAudioFile.addEventListener("click", () => quickAudioPicker.click());

  quickAudioPicker.addEventListener("change", async () => {
    const files = Array.from(quickAudioPicker.files || []);
    if (!files.length) return;

    if (files.length === 1) {
      // Single file workflow
      handleSingleAudioSelection(files[0]);
      if (batchQueueContainer) batchQueueContainer.style.display = "none";
    } else {
      // Multi-file batch workflow (2 to 40+ files)
      handleBatchAudioSelection(files);
    }
  });
}

function handleSingleAudioSelection(file) {
  if (selectedFileLabel) {
    selectedFileLabel.innerHTML = `✅ <strong style="color:var(--cyan)">${escapeHtml(file.name)}</strong> (${(file.size / (1024 * 1024)).toFixed(1)} MB)`;
  }

  const cleanTitle = cleanFilenameToTitle(file.name);
  titleInput.value = cleanTitle;

  const currentGenre = (genreSelect ? genreSelect.value : "hindi").toLowerCase();
  const baseFolder = FILE_GARDEN_FOLDERS[currentGenre] || FILE_GARDEN_FOLDERS.hindi;
  const encodedName = encodeURIComponent(file.name);
  const streamUrl = `${baseFolder}${encodedName}`;

  audioUrlInput.value = streamUrl;

  // Duplicate Check
  const dup = checkIsDuplicate(cleanTitle, streamUrl);
  if (dup.isDuplicate) {
    showAlert(`⚠️ Warning: "${cleanTitle}" appears to already exist in MusicsAura (${dup.reason})`, true);
  }

  triggerAutoFetch(cleanTitle);
}

async function triggerAutoFetch(title) {
  if (!title) return;
  if (autoFetchTag) autoFetchTag.style.display = "inline";

  const meta = await fetchOnlineMetadata(title);
  if (autoFetchTag) autoFetchTag.style.display = "none";

  if (meta) {
    if (meta.artist && (!artistInput.value || artistInput.value === "Various Artists")) {
      artistInput.value = meta.artist;
    }
    if (meta.artwork) {
      coverUrlInput.value = meta.artwork;
      if (coverPreviewImg) coverPreviewImg.src = meta.artwork;
    }
  }
}

// ─── BATCH QUEUE PROCESSING (UP TO 40+ FILES) ─────────────────────
async function handleBatchAudioSelection(files) {
  if (selectedFileLabel) {
    selectedFileLabel.innerHTML = `📦 <strong style="color:var(--cyan)">${files.length} MP3 files selected</strong> for batch upload`;
  }

  if (batchQueueContainer) batchQueueContainer.style.display = "block";
  if (batchQueueTitle) batchQueueTitle.textContent = `Batch Queue (${files.length} Tracks Selected)`;
  if (batchProgressWrap) batchProgressWrap.style.display = "block";

  const defaultGenre = (genreSelect ? genreSelect.value : "hindi").toLowerCase();

  // Initialize batch structure
  batchTracks = files.map((file, idx) => {
    const title = cleanFilenameToTitle(file.name);
    const genre = defaultGenre;
    const baseFolder = FILE_GARDEN_FOLDERS[genre] || FILE_GARDEN_FOLDERS.hindi;
    const streamUrl = `${baseFolder}${encodeURIComponent(file.name)}`;
    const dup = checkIsDuplicate(title, streamUrl);

    return {
      id: "batch_" + idx + "_" + Date.now(),
      file,
      title,
      artist: "Various Artists",
      artwork: "assets/logo.png",
      genre,
      streamUrl,
      isDuplicate: dup.isDuplicate,
      dupReason: dup.reason,
      status: "pending" // 'pending' | 'fetching' | 'ready' | 'uploaded' | 'error'
    };
  });

  renderBatchTrackList();

  // Concurrent Auto-Fetch Worker (5 Parallel Workers for speed)
  const CONCURRENCY = 5;
  let completed = 0;

  async function worker(track) {
    track.status = "fetching";
    renderBatchTrackItemStatus(track);

    try {
      const meta = await fetchOnlineMetadata(track.title);
      if (meta) {
        if (meta.artist) track.artist = meta.artist;
        if (meta.artwork) track.artwork = meta.artwork;
      }
    } catch {}

    track.status = track.isDuplicate ? "duplicate" : "ready";
    completed++;

    const pct = Math.round((completed / batchTracks.length) * 100);
    if (batchProgressPct) batchProgressPct.textContent = `${pct}%`;
    if (batchProgressFill) batchProgressFill.style.width = `${pct}%`;
    if (batchProgressText) batchProgressText.textContent = `✨ Auto-fetched metadata & artwork: ${completed} of ${batchTracks.length} tracks`;

    renderBatchTrackItemStatus(track);
  }

  // Run pool
  const queue = [...batchTracks];
  const activeWorkers = [];

  for (let i = 0; i < CONCURRENCY && queue.length > 0; i++) {
    activeWorkers.push(
      (async function runNext() {
        while (queue.length > 0) {
          const track = queue.shift();
          await worker(track);
        }
      })()
    );
  }

  await Promise.all(activeWorkers);

  if (batchProgressText) batchProgressText.textContent = `✨ Metadata auto-fetch complete! Ready to publish.`;
  setTimeout(() => {
    if (batchProgressWrap) batchProgressWrap.style.display = "none";
  }, 1800);

  updateBatchSummaryCounts();
}

function renderBatchTrackList() {
  if (!batchTrackList) return;
  batchTrackList.innerHTML = "";

  batchTracks.forEach((track, index) => {
    const item = document.createElement("div");
    item.className = "batch-track-item";
    item.id = `track-item-${track.id}`;
    item.style.cssText = `
      display: flex; gap: 12px; align-items: center; background: var(--surface-card);
      border: 1px solid ${track.isDuplicate ? "rgba(244,63,94,0.4)" : "var(--border)"};
      border-radius: var(--radius-md); padding: 0.75rem; flex-wrap: wrap;
    `;

    item.innerHTML = `
      <div style="width:52px;height:52px;border-radius:var(--radius-sm);overflow:hidden;background:var(--surface-raised);flex-shrink:0;border:1px solid var(--border-strong)">
        <img id="img-${track.id}" src="${track.artwork}" alt="" style="width:100%;height:100%;object-fit:cover" onerror="this.src='assets/logo.png'">
      </div>

      <div style="flex:1;min-width:180px;display:flex;flex-direction:column;gap:4px">
        <input type="text" class="form-input track-title-inp" value="${escapeHtml(track.title)}" style="padding:0.4rem 0.6rem;font-size:0.86rem;font-weight:600" title="Song Title">
        <input type="text" class="form-input track-artist-inp" value="${escapeHtml(track.artist)}" style="padding:0.35rem 0.6rem;font-size:0.8rem;color:var(--text-secondary)" title="Artist">
      </div>

      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <select class="form-select track-genre-sel" style="padding:0.4rem 0.6rem;font-size:0.8rem;min-width:95px">
          <option value="hindi" ${track.genre === "hindi" ? "selected" : ""}>Hindi</option>
          <option value="punjabi" ${track.genre === "punjabi" ? "selected" : ""}>Punjabi</option>
          <option value="vibe" ${track.genre === "vibe" ? "selected" : ""}>Vibe / Dance</option>
          <option value="haryanvi" ${track.genre === "haryanvi" ? "selected" : ""}>Haryanvi</option>
          <option value="rap" ${track.genre === "rap" ? "selected" : ""}>Rap</option>
          <option value="bhojpuri" ${track.genre === "bhojpuri" ? "selected" : ""}>Bhojpuri</option>
        </select>

        <span id="badge-${track.id}" class="genre-tag" style="${track.isDuplicate ? "background:rgba(244,63,94,0.15);color:var(--rose);border-color:rgba(244,63,94,0.3)" : "background:rgba(16,185,129,0.15);color:var(--emerald);border-color:rgba(16,185,129,0.3)"}">
          ${track.isDuplicate ? "⚠️ Duplicate" : "✅ Ready"}
        </span>

        <button type="button" class="action-btn btn-remove-track" title="Remove from batch" style="color:var(--text-muted)">
          <span class="material-icons" style="font-size:1.1rem">close</span>
        </button>
      </div>
    `;

    // Title edit listener
    const titleInp = item.querySelector(".track-title-inp");
    titleInp.addEventListener("input", (e) => {
      track.title = e.target.value.trim();
      const dup = checkIsDuplicate(track.title, track.streamUrl);
      track.isDuplicate = dup.isDuplicate;
      track.dupReason = dup.reason;
      renderBatchTrackItemStatus(track);
      updateBatchSummaryCounts();
    });

    // Artist edit listener
    const artistInp = item.querySelector(".track-artist-inp");
    artistInp.addEventListener("input", (e) => {
      track.artist = e.target.value.trim();
    });

    // Genre change listener
    const genreSel = item.querySelector(".track-genre-sel");
    genreSel.addEventListener("change", (e) => {
      track.genre = e.target.value;
      const baseFolder = FILE_GARDEN_FOLDERS[track.genre] || FILE_GARDEN_FOLDERS.hindi;
      track.streamUrl = `${baseFolder}${encodeURIComponent(track.file.name)}`;
      const dup = checkIsDuplicate(track.title, track.streamUrl);
      track.isDuplicate = dup.isDuplicate;
      track.dupReason = dup.reason;
      renderBatchTrackItemStatus(track);
      updateBatchSummaryCounts();
    });

    // Remove from batch
    const removeBtn = item.querySelector(".btn-remove-track");
    removeBtn.addEventListener("click", () => {
      batchTracks = batchTracks.filter((t) => t.id !== track.id);
      renderBatchTrackList();
      updateBatchSummaryCounts();
      if (!batchTracks.length && batchQueueContainer) {
        batchQueueContainer.style.display = "none";
      }
    });

    batchTrackList.appendChild(item);
  });

  updateBatchSummaryCounts();
}

function renderBatchTrackItemStatus(track) {
  const item = document.getElementById(`track-item-${track.id}`);
  if (!item) return;

  const img = document.getElementById(`img-${track.id}`);
  if (img && track.artwork) img.src = track.artwork;

  const artistInp = item.querySelector(".track-artist-inp");
  if (artistInp && track.artist) artistInp.value = track.artist;

  const badge = document.getElementById(`badge-${track.id}`);
  if (badge) {
    if (track.status === "fetching") {
      badge.style.cssText = "background:rgba(34,211,238,0.15);color:var(--cyan);border-color:rgba(34,211,238,0.3)";
      badge.innerHTML = `<span class="material-icons" style="font-size:0.85rem;vertical-align:middle;animation:spin 1s linear infinite">refresh</span> Fetching...`;
    } else if (track.isDuplicate) {
      badge.style.cssText = "background:rgba(244,63,94,0.15);color:var(--rose);border-color:rgba(244,63,94,0.3)";
      badge.textContent = "⚠️ Duplicate";
      item.style.borderColor = "rgba(244,63,94,0.4)";
    } else if (track.status === "uploaded") {
      badge.style.cssText = "background:rgba(138,92,246,0.2);color:var(--violet-light);border-color:rgba(138,92,246,0.4)";
      badge.textContent = "🎉 Published";
      item.style.borderColor = "rgba(138,92,246,0.3)";
    } else {
      badge.style.cssText = "background:rgba(16,185,129,0.15);color:var(--emerald);border-color:rgba(16,185,129,0.3)";
      badge.textContent = "✅ Ready";
      item.style.borderColor = "var(--border)";
    }
  }
}

function updateBatchSummaryCounts() {
  const duplicates = batchTracks.filter((t) => t.isDuplicate);
  const ready = batchTracks.filter((t) => !t.isDuplicate && t.status !== "uploaded");

  if (batchReadyCount) batchReadyCount.textContent = ready.length;
  if (batchDupCount) batchDupCount.textContent = duplicates.length;

  if (btnPublishBatchText) {
    btnPublishBatchText.textContent = ready.length > 0
      ? `Publish ${ready.length} Non-Duplicate Tracks`
      : `No New Tracks to Publish (${duplicates.length} Duplicates)`;
  }
  if (btnPublishBatch) {
    btnPublishBatch.disabled = ready.length === 0;
  }
}

// ─── SET ALL GENRE FOR BATCH ───────────────────────────────────────
if (batchSetAllGenre) {
  batchSetAllGenre.addEventListener("change", () => {
    const g = batchSetAllGenre.value;
    if (!g) return;

    batchTracks.forEach((track) => {
      track.genre = g;
      const baseFolder = FILE_GARDEN_FOLDERS[g] || FILE_GARDEN_FOLDERS.hindi;
      track.streamUrl = `${baseFolder}${encodeURIComponent(track.file.name)}`;
      const dup = checkIsDuplicate(track.title, track.streamUrl);
      track.isDuplicate = dup.isDuplicate;
      track.dupReason = dup.reason;
    });

    renderBatchTrackList();
  });
}

if (btnClearBatch) {
  btnClearBatch.addEventListener("click", () => {
    batchTracks = [];
    if (batchTrackList) batchTrackList.innerHTML = "";
    if (batchQueueContainer) batchQueueContainer.style.display = "none";
    if (selectedFileLabel) selectedFileLabel.textContent = "No files chosen yet";
  });
}

// ─── PUBLISH BATCH TRACKS TO FIRESTORE ─────────────────────────────
if (btnPublishBatch) {
  btnPublishBatch.addEventListener("click", async () => {
    const publishable = batchTracks.filter((t) => !t.isDuplicate && t.status !== "uploaded");
    if (!publishable.length) {
      showAlert("No non-duplicate tracks to publish", true);
      return;
    }

    btnPublishBatch.disabled = true;
    if (batchProgressWrap) batchProgressWrap.style.display = "block";

    let publishedCount = 0;
    const uploaderName = (uploaderNameInput ? uploaderNameInput.value.trim() : "") || "Community Member";
    const localSavedSongs = [];

    // Process in atomic batches of 100
    const BATCH_SIZE = 100;
    for (let b = 0; b < publishable.length; b += BATCH_SIZE) {
      const chunk = publishable.slice(b, b + BATCH_SIZE);
      const batch = writeBatch(db);

      chunk.forEach((track, idx) => {
        const i = b + idx;
        const pct = Math.round(((i + 1) / publishable.length) * 100);
        if (batchProgressPct) batchProgressPct.textContent = `${pct}%`;
        if (batchProgressFill) batchProgressFill.style.width = `${pct}%`;
        if (batchProgressText) batchProgressText.textContent = `🚀 Publishing "${track.title}" (${i + 1}/${publishable.length})...`;

        const keywords = Array.from(
          new Set([
            ...track.title.toLowerCase().split(/\s+/),
            ...track.artist.toLowerCase().split(/[,&/ ]+/),
            track.genre.toLowerCase(),
            uploaderName.toLowerCase()
          ].filter(Boolean))
        );

        const songData = {
          title: track.title,
          artist: track.artist || "Various Artists",
          genre: track.genre.toLowerCase(),
          link: track.streamUrl,
          thumbnail: track.artwork || "assets/logo.png",
          keywords,
          catalogManaged: true,
          uploadedBy: uploaderName,
          createdAt: serverTimestamp(),
          plays: 0
        };

        const docRef = doc(collection(db, "songs"));
        batch.set(docRef, songData);

        localSavedSongs.push({
          id: docRef.id,
          ...songData,
          _timestamp: Date.now()
        });

        registerNewSong(track.title, track.streamUrl);
        track.status = "uploaded";
        renderBatchTrackItemStatus(track);
      });

      try {
        await batch.commit();
        publishedCount += chunk.length;
      } catch (err) {}
    }

    // Save to local storage buffer & invalidate cache so index.html immediately displays all songs
    try {
      const existingLocal = JSON.parse(localStorage.getItem("musicsaura_local_uploads") || "[]");
      const combined = [...localSavedSongs, ...existingLocal];
      localStorage.setItem("musicsaura_local_uploads", JSON.stringify(combined.slice(0, 150)));
      localStorage.removeItem("musicsaura_firestore_cache_time"); // force instant refresh on main page
    } catch {}

    // AUTOMATIC GITHUB REPOSITORY SYNC: Group by genre and auto-commit to jsons/{genre}.json
    try {
      const byGenre = {};
      publishable.forEach((t) => {
        const g = (t.genre || "hindi").toLowerCase();
        if (!byGenre[g]) byGenre[g] = [];
        byGenre[g].push({
          title: t.title,
          artist: t.artist || "Various Artists",
          link: t.streamUrl,
          thumbnail: t.artwork || "assets/logo.png",
          genre: t.genre
        });
      });

      for (const [g, tracks] of Object.entries(byGenre)) {
        try {
          await commitSongsToGitHub(g, tracks);
        } catch {}
      }
    } catch {}

    showAlert(`🎉 Batch complete! Successfully published ${publishedCount} tracks to MusicsAura and synced to GitHub!`);
    loadCommunityUploads();
    updateBatchSummaryCounts();

    setTimeout(() => {
      if (batchProgressWrap) batchProgressWrap.style.display = "none";
    }, 2000);
  });
}

// ─── URL INPUT LISTENERS FOR SINGLE FORM ───────────────────────────
if (audioUrlInput) {
  audioUrlInput.addEventListener("input", () => {
    const url = audioUrlInput.value.trim();
    if (!url) return;

    const cleanTitle = cleanFilenameToTitle(url);
    if (cleanTitle) {
      titleInput.value = cleanTitle;
    }

    const detectedGenre = detectGenreFromUrl(url);
    if (detectedGenre && genreSelect && genreSelect.value !== detectedGenre) {
      genreSelect.value = detectedGenre;
      updateFolderLink(detectedGenre);
    }

    const dup = checkIsDuplicate(cleanTitle, url);
    if (dup.isDuplicate) {
      showAlert(`⚠️ Notice: "${cleanTitle}" already exists in library (${dup.reason})`, true);
    }

    clearTimeout(autoFetchDebounce);
    autoFetchDebounce = setTimeout(() => {
      triggerAutoFetch(cleanTitle);
    }, 350);
  });
}

if (genreSelect) {
  genreSelect.addEventListener("change", () => {
    const chosenGenre = genreSelect.value;
    updateFolderLink(chosenGenre);

    if (audioUrlInput && audioUrlInput.value) {
      const currentUrl = audioUrlInput.value.trim();
      const filename = currentUrl.substring(currentUrl.lastIndexOf("/") + 1);
      if (filename && (currentUrl.includes("file.garden") || !currentUrl.startsWith("http"))) {
        const baseFolder = FILE_GARDEN_FOLDERS[chosenGenre] || FILE_GARDEN_FOLDERS.hindi;
        audioUrlInput.value = `${baseFolder}${filename}`;
      }
    }
  });
}

if (manualFetchBtn) {
  manualFetchBtn.addEventListener("click", () => {
    const title = titleInput.value.trim() || cleanFilenameToTitle(audioUrlInput.value.trim());
    if (title) triggerAutoFetch(title);
  });
}

if (coverUrlInput && coverPreviewImg) {
  coverUrlInput.addEventListener("input", () => {
    const url = coverUrlInput.value.trim();
    coverPreviewImg.src = url || "assets/logo.png";
  });
}

// ─── TOGGLE BULK IMPORTER ───
if (toggleBulkBtn && bulkWrap) {
  toggleBulkBtn.addEventListener("click", () => {
    const isHidden = bulkWrap.style.display === "none";
    bulkWrap.style.display = isHidden ? "block" : "none";
    toggleBulkBtn.classList.toggle("active", isHidden);
  });
}

// ─── SINGLE FORM SUBMIT (WITH DUPLICATE BLOCKING) ──────────────────
if (uploadForm) {
  uploadForm.addEventListener("submit", async (e) => {
    e.preventDefault();

    const audioUrl     = audioUrlInput.value.trim();
    const title        = titleInput.value.trim();
    const artist       = artistInput.value.trim() || "Various Artists";
    const genre        = genreSelect.value;
    const coverUrl     = coverUrlInput ? coverUrlInput.value.trim() : "";
    const uploaderName = uploaderNameInput.value.trim() || "Community Member";

    if (!audioUrl) {
      showAlert("Please enter a File Garden or MP3 link", true);
      return;
    }
    if (!title) {
      showAlert("Please enter a track title", true);
      return;
    }

    // Strict Duplicate Blocking
    const dup = checkIsDuplicate(title, audioUrl);
    if (dup.isDuplicate) {
      showAlert(`🚫 Duplicate Blocked: "${title}" is already in the MusicsAura catalogue! (${dup.reason})`, true);
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = "Publishing track...";

    try {
      const keywords = Array.from(
        new Set([
          ...title.toLowerCase().split(/\s+/),
          ...artist.toLowerCase().split(/[,&/ ]+/),
          genre.toLowerCase(),
          uploaderName.toLowerCase()
        ].filter(Boolean))
      );

      await clearDeletedMarkers(title, audioUrl);
      await addDoc(collection(db, "songs"), {
        title,
        artist,
        genre: genre.toLowerCase(),
        link: audioUrl,
        thumbnail: coverUrl || "assets/logo.png",
        keywords,
        catalogManaged: true,
        uploadedBy: uploaderName,
        createdAt: serverTimestamp(),
        plays: 0
      });

      registerNewSong(title, audioUrl);

      // Save local backup buffer for instant 0ms appearance
      try {
        const localUpload = {
          id: "local_" + Date.now(),
          title,
          artist,
          genre: genre.toLowerCase(),
          link: audioUrl,
          thumbnail: coverUrl || "assets/logo.png",
          keywords,
          uploadedBy: uploaderName,
          createdAt: Date.now(),
          plays: 0
        };
        const existingLocal = JSON.parse(localStorage.getItem("musicsaura_local_uploads") || "[]");
        existingLocal.unshift(localUpload);
        localStorage.setItem("musicsaura_local_uploads", JSON.stringify(existingLocal.slice(0, 100)));
        localStorage.removeItem("musicsaura_firestore_cache_time");
      } catch {}

      // AUTO GITHUB COMMIT: Automatically commit track to jsons/{genre}.json on GitHub
      try {
        const ghRes = await commitSongsToGitHub(genre, [{
          title,
          artist,
          genre,
          link: audioUrl,
          thumbnail: coverUrl || "assets/logo.png"
        }]);
        if (ghRes && ghRes.success) {
          showAlert(`🎉 "${title}" published successfully and committed to GitHub repository!`);
        } else {
          showAlert(`⚠️ "${title}" saved to database, but GitHub auto-commit failed (${ghRes?.message || "Token issue"}). Click "GitHub Token" above to configure.`, true);
        }
      } catch (ghErr) {
        showAlert(`⚠️ "${title}" saved to database, but GitHub commit notice: ${ghErr.message}. Click "GitHub Token" above.`, true);
      }
      uploadForm.reset();
      if (coverPreviewImg) coverPreviewImg.src = "assets/logo.png";
      loadCommunityUploads();

    } catch (err) {
      showAlert(`Error: ${err.message || "Failed to publish track"}`, true);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Publish Song to MusicsAura";
    }
  });
}

// ─── BULK MULTI-LINK IMPORTER (WITH DUPLICATE SKIPPING) ────────────
if (submitBulkBtn && bulkUrlsInput) {
  submitBulkBtn.addEventListener("click", async () => {
    const rawText = bulkUrlsInput.value.trim();
    if (!rawText) {
      showAlert("Please paste at least one File Garden link", true);
      return;
    }

    const urls = rawText
      .split("\n")
      .map((u) => u.trim())
      .filter((u) => u.startsWith("http://") || u.startsWith("https://"));

    if (!urls.length) {
      showAlert("No valid URLs found in the box", true);
      return;
    }

    const defaultGenre = bulkGenreSelect.value;
    submitBulkBtn.disabled = true;
    submitBulkBtn.textContent = `Auto-fetching & importing ${urls.length} tracks...`;

    let successCount = 0;
    let skippedDuplicates = 0;
    const importedTracks = [];

    try {
      for (const url of urls) {
        const title = cleanFilenameToTitle(url);
        const genre = detectGenreFromUrl(url) || defaultGenre;

        // Check duplicate
        const dup = checkIsDuplicate(title, url);
        if (dup.isDuplicate) {
          skippedDuplicates++;
          continue;
        }

        let artist = "Various Artists";
        let artwork = "assets/logo.png";

        try {
          const meta = await fetchOnlineMetadata(title);
          if (meta) {
            if (meta.artist) artist = meta.artist;
            if (meta.artwork) artwork = meta.artwork;
          }
        } catch {}

        const keywords = Array.from(
          new Set([...title.toLowerCase().split(/\s+/), ...artist.toLowerCase().split(/[,&/ ]+/), genre.toLowerCase()].filter(Boolean))
        );

        const songData = {
          title,
          artist,
          genre: genre.toLowerCase(),
          link: url,
          thumbnail: artwork,
          keywords,
          catalogManaged: true,
          uploadedBy: "Community",
          createdAt: serverTimestamp(),
          plays: 0
        };

        await clearDeletedMarkers(title, url);
        await addDoc(collection(db, "songs"), songData);

        importedTracks.push(songData);
        registerNewSong(title, url);
        successCount++;
      }

      // AUTO GITHUB SYNC: Commit to jsons/{genre}.json in GitHub repository
      try {
        const byGenre = {};
        importedTracks.forEach((t) => {
          const g = (t.genre || "hindi").toLowerCase();
          if (!byGenre[g]) byGenre[g] = [];
          byGenre[g].push(t);
        });
        for (const [g, tracks] of Object.entries(byGenre)) {
          await commitSongsToGitHub(g, tracks);
        }
      } catch (e) {
      }

      showAlert(`🎉 Successfully imported ${successCount} tracks and synced to GitHub! (${skippedDuplicates} duplicates skipped).`);
      bulkUrlsInput.value = "";
      loadCommunityUploads();

    } catch (err) {
      showAlert(`Imported ${successCount} songs. Error: ${err?.message || "Import issue"}`, true);
    } finally {
      submitBulkBtn.disabled = false;
      submitBulkBtn.textContent = "Import & Auto-Fetch All Tracks";
    }
  });
}

// ─── 1-CLICK EXPORT JSON ───────────────────────────────────────────
if (exportJsonBtn) {
  exportJsonBtn.addEventListener("click", async () => {
    try {
      const q = query(collection(db, "songs"), orderBy("createdAt", "desc"));
      const snap = await getDocs(q);
      const list = [];
      snap.forEach((d) => list.push(d.data()));

      const blob = new Blob([JSON.stringify(list, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `musicsaura_catalogue_backup.json`;
      a.click();
      showAlert("💾 Downloaded updated catalogue JSON!");
    } catch (e) {
      showAlert("Export error: " + e.message, true);
    }
  });
}

// ─── MASTER MUSIC LIBRARY & SONG MANAGER ───────────────────────────
let masterAllSongs       = [];
let masterFilteredSongs  = [];
let currentFilterGenre   = "all";
let currentSearchQuery   = "";
let masterDisplayLimit   = 35;
let isLibraryLoading     = false;

function canManageSong(song) {
  return true; // Studio is owner-only gated to prabhakaraaryan2007@gmail.com
}

async function loadAllMasterSongs() {
  if (!masterSongsList || isLibraryLoading) return;
  isLibraryLoading = true;

  masterSongsList.innerHTML = `<div class="state-msg"><div class="spinner"></div>Loading all songs across the site...</div>`;

  try {
    const songMap = new Map();

    // 1. Load from all 6 static genre JSON catalogues
    await Promise.all(
      Object.entries(GENRE_JSON_FILES).map(async ([genreKey, path]) => {
        try {
          let data = null;
          try {
            const cached = localStorage.getItem(`musicsaura_json_cache_${genreKey}`);
            if (cached) data = JSON.parse(cached);
          } catch {}

          if (!data || !Array.isArray(data) || data.length === 0) {
            const res = await fetch(`${path}?v=${Date.now()}`);
            if (res.ok) data = await res.json();
          }

          if (Array.isArray(data)) {
            data.forEach((s, idx) => {
              if (!s || !s.link) return;
              const linkKey = normalizeUrlKey(s.link);
              const titleKey = normalizeKey(s.title);
              if (deletedLinks.has(linkKey) || deletedTitles.has(titleKey)) return;

              const cleanGenre = (s.genre || genreKey).toLowerCase().trim();
              const uniqueKey = linkKey || `${cleanGenre}_${titleKey}`;
              if (!songMap.has(uniqueKey)) {
                songMap.set(uniqueKey, {
                  ...s,
                  id: s.id || `json_${genreKey}_${idx}`,
                  genre: cleanGenre,
                  source: "catalog",
                  title: s.title || "Untitled",
                  artist: s.artist || "Various Artists",
                  thumbnail: s.thumbnail || "assets/logo.png"
                });
              }
            });
          }
        } catch {}
      })
    );

    // 2. Load recent Firestore community songs
    try {
      const snap = await getDocs(query(collection(db, "songs"), orderBy("createdAt", "desc"), limit(300)));
      snap.forEach((docSnap) => {
        const s = docSnap.data();
        if (!s || !s.link) return;
        const linkKey = normalizeUrlKey(s.link);
        const titleKey = normalizeKey(s.title);
        if (deletedLinks.has(linkKey) || deletedTitles.has(titleKey)) return;

        const cleanGenre = (s.genre || "hindi").toLowerCase().trim();
        const uniqueKey = linkKey || `${cleanGenre}_${titleKey}`;

        if (songMap.has(uniqueKey)) {
          const existing = songMap.get(uniqueKey);
          existing.firestoreId = docSnap.id;
          existing.id = docSnap.id;
          if (s.uploadedBy) existing.uploadedBy = s.uploadedBy;
        } else {
          songMap.set(uniqueKey, {
            ...s,
            id: docSnap.id,
            firestoreId: docSnap.id,
            genre: cleanGenre,
            source: "firestore",
            title: s.title || "Untitled",
            artist: s.artist || "Various Artists",
            thumbnail: s.thumbnail || "assets/logo.png"
          });
        }
      });
    } catch {}

    // 3. Load local uploads buffer
    try {
      const local = JSON.parse(localStorage.getItem("musicsaura_local_uploads") || "[]");
      local.forEach((s) => {
        if (!s || !s.link) return;
        const linkKey = normalizeUrlKey(s.link);
        const titleKey = normalizeKey(s.title);
        if (deletedLinks.has(linkKey) || deletedTitles.has(titleKey)) return;

        const uniqueKey = linkKey || titleKey;
        if (!songMap.has(uniqueKey)) {
          songMap.set(uniqueKey, {
            ...s,
            genre: (s.genre || "hindi").toLowerCase().trim(),
            source: "local"
          });
        }
      });
    } catch {}

    masterAllSongs = Array.from(songMap.values());
    applyLibraryFilters();

  } catch (err) {
    if (masterSongsList) {
      masterSongsList.innerHTML = `<div class="state-msg" style="color:var(--rose)">Could not load songs: ${escapeHtml(err.message)}</div>`;
    }
  } finally {
    isLibraryLoading = false;
  }
}

function applyLibraryFilters() {
  const queryTerm = (currentSearchQuery || "").toLowerCase().trim();

  masterFilteredSongs = masterAllSongs.filter((song) => {
    // 1. Genre filter
    if (currentFilterGenre !== "all") {
      if (currentFilterGenre === "community") {
        if (song.source !== "firestore" && song.source !== "local") return false;
      } else {
        if ((song.genre || "").toLowerCase() !== currentFilterGenre) return false;
      }
    }

    // 2. Search query filter
    if (queryTerm) {
      const titleMatch = (song.title || "").toLowerCase().includes(queryTerm);
      const artistMatch = (song.artist || "").toLowerCase().includes(queryTerm);
      const genreMatch = (song.genre || "").toLowerCase().includes(queryTerm);
      return titleMatch || artistMatch || genreMatch;
    }

    return true;
  });

  if (masterSongCount) {
    if (currentSearchQuery || currentFilterGenre !== "all") {
      masterSongCount.textContent = `${masterFilteredSongs.length} of ${masterAllSongs.length} songs`;
    } else {
      masterSongCount.textContent = `${masterAllSongs.length} songs available`;
    }
  }

  renderMasterSongList();
}

function renderMasterSongList() {
  if (!masterSongsList) return;
  const loadMoreWrap = document.getElementById("master-load-more-wrap");

  if (masterFilteredSongs.length === 0) {
    masterSongsList.innerHTML = `<div class="state-msg">No songs found matching "${escapeHtml(currentSearchQuery || currentFilterGenre)}".</div>`;
    if (loadMoreWrap) loadMoreWrap.style.display = "none";
    return;
  }

  const toRender = masterFilteredSongs.slice(0, masterDisplayLimit);
  const frag = document.createDocumentFragment();

  toRender.forEach((song) => {
    const item = createMasterSongElement(song);
    frag.appendChild(item);
  });

  masterSongsList.replaceChildren(frag);

  if (loadMoreWrap) {
    loadMoreWrap.style.display = masterFilteredSongs.length > masterDisplayLimit ? "block" : "none";
  }
}

function createMasterSongElement(song) {
  const songId = song.id || song.firestoreId || song.link;
  const item = document.createElement("div");
  item.className = "fav-item";
  item.dataset.id = songId;

  let thumb = song.thumbnail || "assets/logo.png";
  const genre = (song.genre || "hindi").toLowerCase();

  const genreColorMap = {
    hindi: "var(--cyan)",
    punjabi: "var(--gold)",
    vibe: "var(--violet-light)",
    haryanvi: "#10b981",
    rap: "#f43f5e",
    bhojpuri: "#f59e0b"
  };
  const genreColor = genreColorMap[genre] || "var(--cyan)";

  const isCommunity = song.source === "firestore" || song.source === "local";
  const sourceTag = isCommunity
    ? `<span style="font-size:0.68rem;padding:2px 7px;border-radius:999px;background:rgba(34,211,238,0.12);color:var(--cyan);border:1px solid rgba(34,211,238,0.25);font-weight:600">☁️ Upload</span>`
    : `<span style="font-size:0.68rem;padding:2px 7px;border-radius:999px;background:rgba(139,92,246,0.12);color:var(--violet-light);border:1px solid rgba(139,92,246,0.25);font-weight:600">📁 Catalogue</span>`;

  item.innerHTML = `
    <img src="${thumb}" alt="" class="fav-thumb" onerror="this.src='assets/logo.png'">
    <div class="fav-info">
      <div class="fav-title" title="${escapeHtml(song.title)}">${escapeHtml(song.title)}</div>
      <div class="fav-artist" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
        <span>${escapeHtml(song.artist || "Unknown")}</span>
        <span>&bull;</span>
        <span class="genre-badge" style="color:${genreColor};font-weight:700;text-transform:uppercase">${escapeHtml(genre)}</span>
        ${sourceTag}
      </div>
    </div>
    <div style="display:flex;align-items:center;gap:4px;flex-shrink:0">
      <button class="action-btn btn-edit-song" title="Edit Metadata & Artwork" style="color:var(--cyan)">
        <span class="material-icons" style="font-size:1.15rem">edit</span>
      </button>
      <button class="action-btn btn-change-genre" title="Cycle Category / Genre" style="color:var(--violet-light)">
        <span class="material-icons" style="font-size:1.15rem">swap_horiz</span>
      </button>
      <a href="${song.link}" target="_blank" rel="noopener" class="action-btn" title="Stream link">
        <span class="material-icons" style="font-size:1.15rem">open_in_new</span>
      </a>
      <button class="action-btn btn-delete-song" title="Delete Song Permanently" style="color:var(--rose)">
        <span class="material-icons" style="font-size:1.15rem">delete</span>
      </button>
    </div>
  `;

  // ── Edit Track Action ──
  const editBtn = item.querySelector(".btn-edit-song");
  if (editBtn) {
    editBtn.addEventListener("click", () => {
      openEditModal(songId, song);
    });
  }

  // ── Change Genre Action ──
  const genreBtn = item.querySelector(".btn-change-genre");
  if (genreBtn) {
    genreBtn.addEventListener("click", async () => {
      const currentG = (song.genre || "hindi").toLowerCase();
      const genreOrder = ["hindi", "punjabi", "vibe", "haryanvi", "rap", "bhojpuri"];
      const currentIdx = genreOrder.indexOf(currentG);
      const targetG = genreOrder[(currentIdx + 1) % genreOrder.length];
      if (!confirm(`Change genre of "${song.title}" from ${currentG.toUpperCase()} to ${targetG.toUpperCase()}?`)) return;

      try {
        if (songId && !songId.startsWith("json_")) {
          try {
            await updateDoc(doc(db, "songs", songId), { genre: targetG });
          } catch {}
        }
        try {
          await deleteSongFromGitHub(currentG, song.link, song.title);
          purgeDeletedSongEverywhere({ id: songId, link: song.link, title: song.title, genre: currentG });
          await commitSongsToGitHub(targetG, [{ ...song, genre: targetG }]);
        } catch {}

        song.genre = targetG;
        showAlert(`✅ Changed "${song.title}" genre to ${targetG.toUpperCase()}`);
        loadAllMasterSongs();
      } catch (err) {
        showAlert("Error updating genre: " + (err?.message || "Unknown error"), true);
      }
    });
  }

  // ── Delete Track Action ──
  const delBtn = item.querySelector(".btn-delete-song");
  if (delBtn) {
    delBtn.addEventListener("click", async () => {
      if (!confirm(`Are you sure you want to permanently delete "${song.title}" from MusicsAura?`)) return;

      try {
        // 1. Delete this specific doc from Firestore 'songs' (only valid Firestore doc IDs)
        if (songId && !songId.startsWith("json_") && !songId.startsWith("local_") && !songId.includes("/")) {
          try {
            await deleteDoc(doc(db, "songs", songId));
          } catch {}
        }

        // 2. Delete duplicate docs
        if (song.link) {
          try {
            const qSnap = await getDocs(query(collection(db, "songs"), where("link", "==", song.link)));
            const deletes = [];
            qSnap.forEach((d) => {
              if (d.id !== songId) deletes.push(deleteDoc(doc(db, "songs", d.id)));
            });
            if (deletes.length > 0) await Promise.all(deletes);
          } catch {}
        }

        // 3. Add to 'deleted_songs' blacklist so it remains removed everywhere
        try {
          await addDoc(collection(db, "deleted_songs"), {
            link: song.link || "",
            title: song.title || "Deleted Song",
            genre: song.genre || "",
            songId: songId || "",
            deletedAt: serverTimestamp()
          });
        } catch {}

        // 4. AUTO GITHUB DELETE: Remove from jsons/{genre}.json in GitHub repository
        try {
          await deleteSongFromGitHub(song.genre, song.link, song.title);
        } catch {}

        // 5. Invalidate and purge all local caches, storage, and cross-tab/PWA instances immediately
        purgeDeletedSongEverywhere({ id: songId, link: song.link, title: song.title, genre: song.genre });

        // Remove from memory immediately for instantaneous UI feedback
        masterAllSongs = masterAllSongs.filter((s) => (s.id !== songId && s.link !== song.link));
        applyLibraryFilters();

        showAlert(`🗑️ Deleted "${song.title}" from MusicsAura, Firestore & GitHub!`);
      } catch (err) {
        const isPerm = err?.code === "permission-denied" || (err?.message && err.message.toLowerCase().includes("permission"));
        if (isPerm) {
          showAlert("🔒 Firestore Permission Denied: Update your Firestore rules in Firebase Console to allow update & delete on songs and deleted_songs.", true);
        } else {
          showAlert("Could not delete track: " + (err?.message || "Unknown error"), true);
        }
      }
    });
  }

  return item;
}

// Alias for backwards compatibility
const loadCommunityUploads = loadAllMasterSongs;

// Master Search & Filter Listeners
if (librarySearchInp) {
  librarySearchInp.addEventListener("input", (e) => {
    currentSearchQuery = e.target.value;
    if (btnClearSearch) {
      btnClearSearch.style.display = currentSearchQuery ? "flex" : "none";
    }
    masterDisplayLimit = 35;
    applyLibraryFilters();
  });
}

if (btnClearSearch) {
  btnClearSearch.addEventListener("click", () => {
    if (librarySearchInp) librarySearchInp.value = "";
    currentSearchQuery = "";
    btnClearSearch.style.display = "none";
    masterDisplayLimit = 35;
    applyLibraryFilters();
  });
}

if (btnRefreshLibrary) {
  btnRefreshLibrary.addEventListener("click", () => {
    loadAllMasterSongs();
  });
}

const btnLoadMoreMasterActual = document.getElementById("btn-load-more-master") || document.getElementById("btn-load-more-community");
if (btnLoadMoreMasterActual) {
  btnLoadMoreMasterActual.addEventListener("click", () => {
    masterDisplayLimit += 35;
    renderMasterSongList();
  });
}

const libraryCategoryPills = document.querySelectorAll("#library-category-pills .genre-pill");
libraryCategoryPills.forEach((pill) => {
  pill.addEventListener("click", () => {
    libraryCategoryPills.forEach((p) => p.classList.remove("active"));
    pill.classList.add("active");
    currentFilterGenre = pill.dataset.genre || "all";
    masterDisplayLimit = 35;
    applyLibraryFilters();
  });
});

// ─── EDIT MODAL CONTROLLER ─────────────────────────────────────────
const editSongModal       = document.getElementById("edit-song-modal");
const editSongForm        = document.getElementById("edit-song-form");
const editSongId          = document.getElementById("edit-song-id");
const editCoverPreview    = document.getElementById("edit-cover-preview");
const editCoverUrl        = document.getElementById("edit-cover-url");
const btnEditAutoFetch    = document.getElementById("btn-edit-autofetch");
const editTitle           = document.getElementById("edit-title");
const editArtist          = document.getElementById("edit-artist");
const editGenre           = document.getElementById("edit-genre");
const editLink            = document.getElementById("edit-link");
const closeEditModalBtn   = document.getElementById("close-edit-modal-btn");
const btnCancelEdit       = document.getElementById("btn-cancel-edit");

let activeEditingSong     = null;

function openEditModal(songId, song) {
  if (!editSongModal) return;
  activeEditingSong = song;

  if (editSongId) editSongId.value = songId;
  if (editTitle) editTitle.value = song.title || "";
  if (editArtist) editArtist.value = song.artist || "";
  if (editGenre) editGenre.value = (song.genre || "hindi").toLowerCase();
  if (editCoverUrl) editCoverUrl.value = song.thumbnail || "";
  if (editLink) editLink.value = song.link || "";
  if (editCoverPreview) editCoverPreview.src = song.thumbnail || "assets/logo.png";

  editSongModal.classList.add("open");
}

function closeEditModal() {
  if (editSongModal) editSongModal.classList.remove("open");
  activeEditingSong = null;
}

if (closeEditModalBtn) closeEditModalBtn.addEventListener("click", closeEditModal);
if (btnCancelEdit) btnCancelEdit.addEventListener("click", closeEditModal);

if (editSongModal) {
  editSongModal.addEventListener("click", (e) => {
    if (e.target === editSongModal) closeEditModal();
  });
}

// Live preview when typing/pasting custom cover URL
if (editCoverUrl && editCoverPreview) {
  editCoverUrl.addEventListener("input", () => {
    const val = editCoverUrl.value.trim();
    editCoverPreview.src = val || "assets/logo.png";
  });
}

// 1-Click Auto-fetch artwork inside edit modal
if (btnEditAutoFetch) {
  btnEditAutoFetch.addEventListener("click", async () => {
    const queryTerm = editTitle.value.trim();
    if (!queryTerm) {
      alert("Please enter a song title first to search artwork");
      return;
    }

    btnEditAutoFetch.innerHTML = `<span class="material-icons" style="font-size:1rem;animation:spin 1s linear infinite">refresh</span>`;

    try {
      const meta = await fetchOnlineMetadata(queryTerm);
      if (meta) {
        if (meta.artwork) {
          editCoverUrl.value = meta.artwork;
          editCoverPreview.src = meta.artwork;
        }
        if (meta.artist && (!editArtist.value || editArtist.value === "Various Artists")) {
          editArtist.value = meta.artist;
        }
        showAlert("✨ Artwork auto-found from Apple Music/iTunes!");
      } else {
        alert("No artwork found online for this title. You can paste any image link directly into the box!");
      }
    } catch {
      alert("Error searching artwork. Paste any image URL directly!");
    } finally {
      btnEditAutoFetch.innerHTML = `<span class="material-icons" style="font-size:1rem">auto_awesome</span>`;
    }
  });
}

// Submit edited changes
if (editSongForm) {
  editSongForm.addEventListener("submit", async (e) => {
    e.preventDefault();

    const songId = editSongId.value;
    const title = editTitle.value.trim();
    const artist = editArtist.value.trim() || "Various Artists";
    const genre = editGenre.value.toLowerCase();
    const thumbnail = editCoverUrl.value.trim() || "assets/logo.png";
    const link = editLink ? editLink.value.trim() : (activeEditingSong?.link || "");

    if (!songId || !title || !link) {
      alert("Please provide title and audio stream link");
      return;
    }

    const saveBtn = document.getElementById("btn-save-edit");
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving...";
    }

    try {
      const keywords = Array.from(
        new Set([
          ...title.toLowerCase().split(/\s+/),
          ...artist.toLowerCase().split(/[,&/ ]+/),
          genre.toLowerCase()
        ].filter(Boolean))
      );

      // Update Firestore document if doc exists
      try {
        if (songId && !songId.startsWith("json_")) {
          await updateDoc(doc(db, "songs", songId), {
            title,
            artist,
            genre,
            link,
            thumbnail,
            keywords
          });
        }
      } catch (docErr) {
        // Document might not exist in Firestore if it was originally purely in static JSON
      }

      const oldLink = activeEditingSong?.link;
      const oldGenre = (activeEditingSong?.genre || "hindi").toLowerCase();
      const oldTitle = activeEditingSong?.title || title;

      // Update local storage buffer
      try {
        localStorage.removeItem("musicsaura_firestore_songs_cache");
        localStorage.removeItem("musicsaura_firestore_cache_time");
        const local = JSON.parse(localStorage.getItem("musicsaura_local_uploads") || "[]");
        const found = local.find((s) => s.id === songId || (oldLink && s.link === oldLink));
        if (found) {
          found.title = title;
          found.artist = artist;
          found.genre = genre;
          found.link = link;
          found.thumbnail = thumbnail;
          found.keywords = keywords;
          localStorage.setItem("musicsaura_local_uploads", JSON.stringify(local));
        }
      } catch {}

      // AUTO GITHUB REPOSITORY SYNC: Commit updated song details to jsons/{genre}.json
      try {
        if (oldLink) {
          // If genre, stream link, or title changed, remove previous entry from old genre
          if (oldGenre !== genre || oldLink !== link || oldTitle !== title) {
            await deleteSongFromGitHub(oldGenre, oldLink, oldTitle);
            purgeDeletedSongEverywhere({ id: songId, link: oldLink, title: oldTitle, genre: oldGenre });
          } else {
            await deleteSongFromGitHub(genre, oldLink, oldTitle);
          }
          await commitSongsToGitHub(genre, [{
            title,
            artist,
            link,
            thumbnail,
            genre
          }]);
        }
      } catch {}

      // Update local genre cache
      try {
        const cacheKey = `musicsaura_json_cache_${genre}`;
        const rawCached = localStorage.getItem(cacheKey);
        if (rawCached) {
          const list = JSON.parse(rawCached);
          if (Array.isArray(list)) {
            const matchIdx = list.findIndex(s => s && (s.link === oldLink || s.title === oldTitle));
            if (matchIdx >= 0) {
              list[matchIdx] = { ...list[matchIdx], title, artist, genre, thumbnail, link };
            } else {
              list.push({ title, artist, genre, thumbnail, link });
            }
            localStorage.setItem(cacheKey, JSON.stringify(list));
          }
        }
      } catch {}

      // Update duplicate registry
      registerNewSong(title, link);

      // Update in-memory master catalogue and re-render
      const inMemoryMatch = masterAllSongs.find((s) => s.id === songId || (oldLink && s.link === oldLink));
      if (inMemoryMatch) {
        inMemoryMatch.title = title;
        inMemoryMatch.artist = artist;
        inMemoryMatch.genre = genre;
        inMemoryMatch.thumbnail = thumbnail;
        inMemoryMatch.link = link;
      }
      applyLibraryFilters();

      showAlert(`🎉 Updated "${title}" details, audio link & artwork and synced to GitHub!`);
      closeEditModal();

    } catch (err) {
      showAlert("Error updating song: " + (err?.message || "Unknown error"), true);
    } finally {
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.innerHTML = `<span class="material-icons" style="font-size:1.1rem;vertical-align:middle;margin-right:4px">save</span> Save Changes`;
      }
    }
  });
}

function escapeHtml(str) {
  return (str || "").toString().replace(/[&<>"']/g, (m) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[m]);
}

// ─── GITHUB SYNC TOKEN SETTINGS ─────────────────────────────────
const btnGithubSettings   = document.getElementById("btn-github-settings");
const githubSettingsBox   = document.getElementById("github-settings-box");
const inputGithubToken    = document.getElementById("input-github-token");
const btnSaveGithubToken  = document.getElementById("btn-save-github-token");
const githubTokenStatus   = document.getElementById("github-token-status");

if (btnGithubSettings && githubSettingsBox) {
  btnGithubSettings.addEventListener("click", () => {
    const isHidden = githubSettingsBox.style.display === "none";
    githubSettingsBox.style.display = isHidden ? "block" : "none";
    if (isHidden && inputGithubToken) {
      const currentToken = localStorage.getItem("musicsaura_github_token") || "";
      inputGithubToken.value = currentToken;
      if (currentToken && githubTokenStatus) {
        githubTokenStatus.style.display = "block";
        githubTokenStatus.style.color = "var(--cyan)";
        githubTokenStatus.textContent = "Custom GitHub Token is currently configured.";
      }
    }
  });
}

if (btnSaveGithubToken && inputGithubToken) {
  btnSaveGithubToken.addEventListener("click", async () => {
    const token = inputGithubToken.value.trim();
    if (!token) {
      localStorage.removeItem("musicsaura_github_token");
      if (githubTokenStatus) {
        githubTokenStatus.style.display = "block";
        githubTokenStatus.style.color = "var(--text-muted)";
        githubTokenStatus.textContent = "Custom token removed. Reverted to embedded token.";
      }
      return;
    }

    btnSaveGithubToken.disabled = true;
    btnSaveGithubToken.textContent = "Validating...";

    try {
      const res = await fetch("https://api.github.com/user", {
        headers: { "Authorization": `Bearer ${token}`, "Accept": "application/vnd.github.v3+json" }
      });
      if (res.ok) {
        const u = await res.json();
        localStorage.setItem("musicsaura_github_token", token);
        if (githubTokenStatus) {
          githubTokenStatus.style.display = "block";
          githubTokenStatus.style.color = "#4ade80";
          githubTokenStatus.textContent = `✅ Connected as @${u.login}! Auto-commit to GitHub is active.`;
        }
      } else {
        if (githubTokenStatus) {
          githubTokenStatus.style.display = "block";
          githubTokenStatus.style.color = "#f87171";
          githubTokenStatus.textContent = "❌ Invalid GitHub Token (401 Bad Credentials). Please check token permissions.";
        }
      }
    } catch (e) {
      if (githubTokenStatus) {
        githubTokenStatus.style.display = "block";
        githubTokenStatus.style.color = "#f87171";
        githubTokenStatus.textContent = "❌ Connection failed: " + e.message;
      }
    } finally {
      btnSaveGithubToken.disabled = false;
      btnSaveGithubToken.textContent = "Save Token";
    }
  });
}

// ─── OWNER-ONLY ACCESS GATE (prabhakaraaryan2007@gmail.com) ────────
onAuthStateChanged(auth, (user) => {
  const email = (user?.email || user?.providerData?.find(p => p.email)?.email || "").toLowerCase().trim();
  const isOwner = isAdmin(email);

  if (!user || !isOwner) {
    document.body.innerHTML = `
      <div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#080811;color:#fff;font-family:'DM Sans',sans-serif;padding:2rem;text-align:center">
        <div style="max-width:440px;background:rgba(255,255,255,0.03);border:1px solid rgba(255,255,255,0.1);border-radius:18px;padding:2.5rem 2rem;box-shadow:0 20px 40px rgba(0,0,0,0.6)">
          <span class="material-icons" style="font-size:3.5rem;color:#f43f5e;margin-bottom:1rem">lock</span>
          <h2 style="font-family:'Syne',sans-serif;font-size:1.4rem;font-weight:800;margin-bottom:0.6rem">Owner Access Only</h2>
          <p style="font-size:0.9rem;color:rgba(255,255,255,0.6);line-height:1.6;margin-bottom:1.5rem">
            Track Auto-Publisher & Creator Studio is restricted exclusively to <strong>prabhakaraaryan2007@gmail.com</strong>.
          </p>
          <a href="index.html" style="display:inline-flex;align-items:center;gap:8px;padding:0.75rem 1.6rem;background:linear-gradient(135deg,#8b5cf6,#ec4899);color:#fff;text-decoration:none;border-radius:999px;font-weight:700;font-size:0.9rem">
            <span class="material-icons" style="font-size:1.1rem">home</span>
            Return to Music Player
          </a>
        </div>
      </div>
    `;
    return;
  }

  // Owner verified — initialize Studio
  (async () => {
    await loadExistingRegistry();
    loadCommunityUploads();
  })();
});
