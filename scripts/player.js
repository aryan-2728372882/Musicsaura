// scripts/player.js — MusicsAura 3.0 Pro Audio Engine
// Unified Single-Engine Architecture for Flawless Android Background/Lockscreen Playback & Spotify-Grade MediaSession

import {
  auth, db,
  doc, updateDoc, increment, serverTimestamp
} from "./firebase-config.js";
import { getTrackBlobFromStorage, saveTrackToStorage, getAllPersistedTracks } from "./storage-db.js";

// ─── UNIFIED HIGH-PERFORMANCE AUDIO ENGINE ─────────────────────────
// Dual-Deck Studio Architecture for 100% Android 14/15/16 Lockscreen Playback & True Equal-Power DJ Crossfade
// Silent 1-sample 44.1kHz mono WAV (44 bytes) to pre-unlock both media channels on mobile browsers
const SILENT_AUDIO_WAV = "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA";

export function isTVDevice() {
  if (typeof navigator === "undefined") return false;
  const ua = (navigator.userAgent || "").toLowerCase();
  if (/smart-tv|smarttv|googletv|appletv|hbbtv|pov_tv|netcast|viera|bravia|tizen|webos|android tv|crkey|aft[sbm]|firetv|roku|silk|boxee|kylo|mi tv|mitv|hisense|vidaa/i.test(ua)) {
    return true;
  }
  if (typeof window !== "undefined" && window.screen) {
    const isLarge = window.screen.width >= 1280 && window.screen.height >= 720;
    const noTouch = !("ontouchstart" in window) && (navigator.maxTouchPoints === 0 || navigator.maxTouchPoints === undefined);
    const isTVPlatform = /linux|android|crkey/i.test(ua) && !/windows|macintosh|iphone|ipad/i.test(ua);
    if (isLarge && noTouch && isTVPlatform) {
      return true;
    }
  }
  if (typeof localStorage !== "undefined") {
    const pref = localStorage.getItem("musicsaura_tv_mode");
    if (pref === "on" || pref === "true") return true;
    if (pref === "off" || pref === "false") return false;
  }
  return false;
}

export let isTV = isTVDevice();

// ─── NATIVE ANDROID MEDIA3 EXOPLAYER BRIDGE (ZERO-LIMIT BACKGROUND PLAYBACK) ──
const nativeBridge = (typeof window !== "undefined" && window.MusicsAuraNative && typeof window.MusicsAuraNative.setQueueAndPlay === "function")
  ? window.MusicsAuraNative
  : null;
const isNativeApp = !!nativeBridge;
const nativeState = {
  isPlaying: false,
  isBuffering: false,
  currentTime: 0,
  duration: 0,
  currentIndex: 0,
  currentId: ""
};

if (typeof window !== "undefined") {
  window.__onNativePlayerState = (jsonStr) => {
    try {
      const s = typeof jsonStr === "string" ? JSON.parse(jsonStr) : jsonStr;
      if (!s) return;
      nativeState.isPlaying = !!s.isPlaying;
      nativeState.isBuffering = !!s.isBuffering;
      nativeState.currentTime = Number.isFinite(s.currentTime) ? s.currentTime : 0;
      nativeState.duration = Number.isFinite(s.duration) ? s.duration : 0;
      if (Number.isInteger(s.currentIndex) && s.currentIndex >= 0 && s.currentIndex < playlist.length) {
        const changedTrack = s.currentIndex !== currentIndex;
        nativeState.currentIndex = s.currentIndex;
        currentIndex = s.currentIndex;
        if (changedTrack || !currentSong) {
          currentSong = playlist[currentIndex] || currentSong;
        }
      }
      isBuffering = nativeState.isBuffering;
      userPaused = !nativeState.isPlaying && !nativeState.isBuffering;
      if (typeof updateUI === "function") updateUI();
      if (typeof updateProgress === "function") updateProgress();
    } catch {}
  };
}

if (typeof navigator !== "undefined" && "audioSession" in navigator) {
  try {
    navigator.audioSession.type = "playback";
  } catch {}
}

function createAudioElement(preloadMode = "auto") {
  const d = new Audio();
  d.preload = preloadMode;
  d.setAttribute("playsinline", "");
  d.setAttribute("webkit-playsinline", "");
  return d;
}

function disposeAudioElement(d) {
  if (!d) return;
  d._disposed = true;
  try {
    d.pause();
    d.removeAttribute("src");
    d.load();
  } catch {}
}

let deckA = createAudioElement("auto");
let deckB = createAudioElement(isTV ? "none" : "auto");

const corsBypassedUrls = new Set();

function isSlowNetwork() {
  try {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
    if (!conn) return false;
    if (conn.saveData) return true;
    if (conn.effectiveType === "slow-2g" || conn.effectiveType === "2g" || conn.effectiveType === "3g") return true;
    if (typeof conn.downlink === "number" && conn.downlink > 0 && conn.downlink < 1.5) return true;
  } catch {}
  return false;
}

// Resilient CORS Audio Loader: Sets crossOrigin="anonymous" ONLY when Web Audio EQ/Boost DSP is active,
// skipping it for local/blob URLs, CORS-failed URLs, Smart TVs, and flat playback for instant startup.
function prepareDeckSource(deck, src) {
  if (!src) return;
  const isLocalOrBlob = src.startsWith("blob:") || src.startsWith("data:") || src.startsWith(location.origin);
  const needCors = !isLocalOrBlob && !isTV && !corsBypassedUrls.has(src) && (isDspActive() || !!deck._hasMediaSource);
  deck._corsDisabled = !needCors && !isLocalOrBlob;
  if (!needCors) {
    if (deck.hasAttribute("crossOrigin") || deck.crossOrigin) {
      deck.removeAttribute("crossOrigin");
      deck.crossOrigin = null;
    }
  } else {
    if (deck.crossOrigin !== "anonymous") {
      deck.crossOrigin = "anonymous";
    }
  }
  if (deck.src !== src) {
    deck.src = src;
  }
}

let activeDeck = deckA;
let standbyDeck = deckB;
let audio = activeDeck;
window._musicsaura_audio = activeDeck;

let isTransitioning = false;
let crossfadeTimer = null;
let transitionTriggeredForSongId = null;
let endApproachingTicker = null;
let transitionSessionId = 0;
let transitionPromiseResolver = null;
let onSectionChangeHandler = null;
let sectionAdvancer = null;

// In-Memory Offline Blob URL Cache for 0ms synchronous background track transitions
const offlineBlobUrlCache = new Map();

// ─── DOM ELEMENT BINDINGS ──────────────────────────────────────────
const titleEl         = document.getElementById("player-title");
const artistEl        = document.getElementById("player-artist");
const thumbEl         = document.getElementById("player-thumb");
const playBtnEl       = document.getElementById("play-pause");
const playBtnIcon     = playBtnEl ? playBtnEl.querySelector(".material-icons") : null;
const prevBtn         = document.getElementById("prev");
const nextBtn         = document.getElementById("next");
const repeatBtnEl     = document.getElementById("repeat");
const repeatIcon      = repeatBtnEl ? repeatBtnEl.querySelector(".material-icons") : null;
const shuffleBtnEl    = document.getElementById("shuffle");
const seekBar         = document.getElementById("seek");
const progressFill    = document.getElementById("progress-fill");
const currentTimeEl   = document.getElementById("current-time");
const durationEl      = document.getElementById("duration-time");
const playerEl        = document.getElementById("player");
const volumeSlider    = document.getElementById("volume-slider");
const volumeBtn       = document.getElementById("volume-btn");

// ─── CONSTANTS & PERSISTENCE KEYS ──────────────────────────────────
const STATS_MIN_PLAY_SECONDS = 25;
const CROSSFADE_STORAGE_KEY  = "musicsaura_crossfade_sec";
const EQ_PRESET_KEY          = "musicsaura_eq_preset";
const VOLUME_STORAGE_KEY     = "musicsaura_volume";
const SPEED_STORAGE_KEY      = "musicsaura_playback_speed";

// ─── PLAYER STATE ──────────────────────────────────────────────────
let playlist          = [];
let originalList      = [];
let currentIndex      = 0;
let currentSong       = null;
let repeatMode        = "off"; // 'off' | 'one' | 'all'
let isShuffle         = false;
let isSeeking         = false;
let userPaused        = false;
let playbackGeneration = 0;

// Audio Configuration (12s Apple Music Standard Crossfade & Gapless Default, -1 is Off, max 20s)
const savedCrossfade = localStorage.getItem(CROSSFADE_STORAGE_KEY);
let crossfadeSeconds = 12;
if (savedCrossfade !== null) {
  const parsed = parseFloat(savedCrossfade);
  if (!isNaN(parsed)) {
    crossfadeSeconds = clamp(parsed, -1, 20);
  }
}
localStorage.setItem(CROSSFADE_STORAGE_KEY, String(crossfadeSeconds));
let playbackRate      = parseFloat(localStorage.getItem(SPEED_STORAGE_KEY)) || 1.0;
let masterVolume      = clamp(parseFloat(localStorage.getItem(VOLUME_STORAGE_KEY)) || 1.0, 0, 1);

// Web Audio API Equalizer & 500% Speaker Booster Nodes
let audioCtx          = null;
let subBassFilter     = null; // 60Hz Lowshelf
let bassFilter        = null; // 250Hz Peaking
let midFilter         = null; // 1000Hz Peaking
let presenceFilter    = null; // 3500Hz Peaking
let trebleFilter      = null; // 10000Hz Highshelf
let boostGainNode      = null; // 100% - 500% Gain Amplifier
let peakLimiterNode    = null; // Studio Peak Limiter (Anti-Tearing / Anti-Clipping DSP)
let analyserNode      = null;
let sourceNodeA       = null;
let sourceNodeB       = null;
let wakeLock          = null;

const BOOST_STORAGE_KEY = "musicsaura_volume_boost";
let volumeBoostPercent = parseInt(localStorage.getItem(BOOST_STORAGE_KEY) || "100", 10);
if (isNaN(volumeBoostPercent) || volumeBoostPercent < 100 || volumeBoostPercent > 500) {
  volumeBoostPercent = 100;
}

// Stats Tracking
let playSessionStart  = 0;
let accumulatedPlaySec= 0;
let hasRecordedStat   = false;

// Sleep Timer
let sleepTimerId      = null;

// State Change Subscribers
const stateListeners  = new Set();

// ─── HELPER UTILITIES ──────────────────────────────────────────────
function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

export function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const totalSec = Math.floor(seconds);
  const hrs  = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function normalizeUrl(url) {
  if (!url) return "";
  let clean = url.trim();
  if (clean.startsWith("http://")) clean = "https://" + clean.slice(7);

  // Auto-clean .webm extension if present in File Garden / web links
  clean = clean.replace(/\.webm(?=[\?&#]|$)/gi, "").replace(/%2Ewebm(?=[\?&#]|$)/gi, "");

  try {
    let decoded;
    try { decoded = decodeURI(clean); } catch { decoded = clean; }
    const encoded = encodeURI(decoded);
    const u = new URL(encoded);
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

function toAbsoluteUrl(url) {
  if (!url) return new URL("assets/logo.png", location.href).href;
  try {
    return new URL(url, location.href).href;
  } catch {
    return url;
  }

}

// ─── EQUALIZER & AUDIO CONTEXT (LAZY DSP + ZERO-SILENCE RECOVERY) ───
let sourceA = null;
let sourceB = null;
let customEqActive = false;
let customEqGains = { subBass: 0, bass: 0, mid: 0, presence: 0, treble: 0 };
let audioCtxSuspendTimer = null;

function isDspActive() {
  if (isTV) return false;
  if (volumeBoostPercent > 100) return true;
  if (customEqActive) return true;
  try {
    const preset = (localStorage.getItem(EQ_PRESET_KEY) || "flat").toLowerCase();
    if (preset !== "flat") return true;
  } catch {}
  return false;
}

function canAttachMediaElementSource(deck) {
  if (!deck) return false;
  const s = deck.src || "";
  if (!s || s.startsWith("blob:") || s.startsWith("data:") || s.startsWith(location.origin)) return true;
  return !deck._corsDisabled && deck.crossOrigin === "anonymous";
}

function teardownWebAudio() {
  clearTimeout(audioCtxSuspendTimer);
  audioCtxSuspendTimer = null;
  if (audioCtx) {
    const oldCtx = audioCtx;
    audioCtx = null;
    try { oldCtx.onstatechange = null; } catch {}
    try { oldCtx.close().catch(() => {}); } catch {}
  }
  sourceA = null;
  sourceB = null;
  subBassFilter = null;
  bassFilter = null;
  midFilter = null;
  presenceFilter = null;
  trebleFilter = null;
  boostGainNode = null;
  peakLimiterNode = null;
  analyserNode = null;
}

function connectDecksToAudioContext() {
  // NEVER attach createMediaElementSource while AudioContext is suspended/interrupted or screen is locked:
  // wiring <audio> into a non-running AudioContext silences earbuds/speaker while currentTime advances.
  if (isTV || !isDspActive() || !audioCtx || !subBassFilter || audioCtx.state !== "running" || document.hidden) return;

  if (!sourceA && deckA && !deckA._hasMediaSource && canAttachMediaElementSource(deckA)) {
    try {
      sourceA = audioCtx.createMediaElementSource(deckA);
      sourceA.connect(subBassFilter);
      deckA._hasMediaSource = true;
    } catch {}
  }

  if (!sourceB && deckB && !deckB._hasMediaSource && canAttachMediaElementSource(deckB)) {
    try {
      sourceB = audioCtx.createMediaElementSource(deckB);
      sourceB.connect(subBassFilter);
      deckB._hasMediaSource = true;
    } catch {}
  }
}

function initAudioContext() {
  if (audioCtx) return audioCtx;
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;

    audioCtx = new AudioContextClass();

    subBassFilter = audioCtx.createBiquadFilter();
    subBassFilter.type = "lowshelf";
    subBassFilter.frequency.value = 60;

    bassFilter = audioCtx.createBiquadFilter();
    bassFilter.type = "peaking";
    bassFilter.frequency.value = 250;
    bassFilter.Q.value = 1.0;

    midFilter = audioCtx.createBiquadFilter();
    midFilter.type = "peaking";
    midFilter.frequency.value = 1000;
    midFilter.Q.value = 1.0;

    presenceFilter = audioCtx.createBiquadFilter();
    presenceFilter.type = "peaking";
    presenceFilter.frequency.value = 3500;
    presenceFilter.Q.value = 1.0;

    trebleFilter = audioCtx.createBiquadFilter();
    trebleFilter.type = "highshelf";
    trebleFilter.frequency.value = 10000;

    // 500% Volume Booster Gain Node
    boostGainNode = audioCtx.createGain();
    boostGainNode.gain.value = volumeBoostPercent / 100;

    // Hardware-accelerated Studio Peak Limiter (DynamicsCompressorNode)
    // Prevents clipping, audio distortion & speaker tearing sounds up to 500% boost across web/mobile
    peakLimiterNode = audioCtx.createDynamicsCompressor();
    peakLimiterNode.threshold.value = -1.5; // -1.5 dBFS prevents hitting 0dB digital ceiling
    peakLimiterNode.knee.value = 10;        // Soft knee curve for natural musical compression
    peakLimiterNode.ratio.value = 20;       // Limiter ratio
    peakLimiterNode.attack.value = 0.003;   // 3ms ultra-fast transient attack
    peakLimiterNode.release.value = 0.15;   // 150ms transparent musical decay

    analyserNode = audioCtx.createAnalyser();
    analyserNode.fftSize = 128;
    analyserNode.smoothingTimeConstant = 0.8;

    subBassFilter.connect(bassFilter);
    bassFilter.connect(midFilter);
    midFilter.connect(presenceFilter);
    presenceFilter.connect(trebleFilter);
    trebleFilter.connect(boostGainNode);
    boostGainNode.connect(peakLimiterNode);
    peakLimiterNode.connect(analyserNode);
    analyserNode.connect(audioCtx.destination);

    if (audioCtx.state === "running") {
      connectDecksToAudioContext();
    }

    if (customEqActive) {
      subBassFilter.gain.value  = clamp(customEqGains.subBass, -15, 15);
      bassFilter.gain.value     = clamp(customEqGains.bass, -15, 15);
      midFilter.gain.value      = clamp(customEqGains.mid, -15, 15);
      presenceFilter.gain.value = clamp(customEqGains.presence, -15, 15);
      trebleFilter.gain.value   = clamp(customEqGains.treble, -15, 15);
    } else {
      try {
        const savedPreset = localStorage.getItem(EQ_PRESET_KEY) || "flat";
        applyPresetGains(savedPreset);
      } catch {}
    }

    audioCtx.onstatechange = () => {
      if (!audioCtx) return;
      if (audioCtx.state === "running") {
        clearTimeout(audioCtxSuspendTimer);
        audioCtxSuspendTimer = null;
        connectDecksToAudioContext();
        // OS returned audio focus to WebAudio after a phone/VoIP call ended
        if (wasInterruptedBySystem && !userPaused && currentSong && activeDeck.paused && !isResumingFromInterruption) {
          clearTimeout(resumeDebounceTimer);
          resumeDebounceTimer = setTimeout(() => {
            if (wasInterruptedBySystem && !userPaused && currentSong && audioCtx && audioCtx.state === "running") {
              resumeAfterInterruption();
            }
          }, 220);
        }
        return;
      }

      // Immediate phone call / telephony focus loss detection:
      // Delay 250ms before pausing in JS so Chromium's native AudioFocus pause arrives first
      // and retains paused_by_audio_focus for automatic OS resume after hangup.
      if ((audioCtx.state === "suspended" || audioCtx.state === "interrupted") && !wasInterruptedBySystem && !userPaused && currentSong) {
        if (!activeDeck.paused || isTransitioning) {
          clearTimeout(audioCtxSuspendTimer);
          audioCtxSuspendTimer = setTimeout(() => {
            audioCtxSuspendTimer = null;
            if (audioCtx && (audioCtx.state === "suspended" || audioCtx.state === "interrupted") && !wasInterruptedBySystem && !userPaused && currentSong && (!activeDeck.paused || isTransitioning)) {
              handleSystemInterruption(activeDeck.currentTime || 0, false);
            }
          }, 250);
        }
      }
    };

    return audioCtx;
  } catch {
    return null;
  }
}

function applyPresetGains(presetName) {
  if (!subBassFilter || !bassFilter || !midFilter || !presenceFilter || !trebleFilter) return;
  switch (presetName.toLowerCase()) {
    case "bass":
      subBassFilter.gain.value = 11; bassFilter.gain.value = 7; midFilter.gain.value = 0; presenceFilter.gain.value = 2; trebleFilter.gain.value = 3;
      break;
    case "vocal":
      subBassFilter.gain.value = -3; bassFilter.gain.value = -1; midFilter.gain.value = 8; presenceFilter.gain.value = 5; trebleFilter.gain.value = 2;
      break;
    case "acoustic":
      subBassFilter.gain.value = 3; bassFilter.gain.value = 4; midFilter.gain.value = 3; presenceFilter.gain.value = 4; trebleFilter.gain.value = 5;
      break;
    case "electronic":
      subBassFilter.gain.value = 10; bassFilter.gain.value = 6; midFilter.gain.value = -1; presenceFilter.gain.value = 4; trebleFilter.gain.value = 7;
      break;
    case "rock":
      subBassFilter.gain.value = 7; bassFilter.gain.value = 5; midFilter.gain.value = 3; presenceFilter.gain.value = 6; trebleFilter.gain.value = 4;
      break;
    default:
      subBassFilter.gain.value = 0; bassFilter.gain.value = 0; midFilter.gain.value = 0; presenceFilter.gain.value = 0; trebleFilter.gain.value = 0;
      break;
  }
}

let bothDecksUnlocked = false;

function primeIdleDeckWithSilentWav(d) {
  if (!d || d._gestureUnlocked || d.src || !d.paused) return;
  d._gestureUnlocked = true;
  const prevVol = d.volume;
  try {
    d.volume = 0;
    d.muted = true;
    d.src = SILENT_AUDIO_WAV;
    const p = d.play();
    if (p !== undefined) {
      p.then(() => {
        if (!d.src || d.src === SILENT_AUDIO_WAV || d.src.startsWith("data:audio/wav")) {
          try { d.pause(); d.removeAttribute("src"); d.load(); } catch {}
        }
        d.muted = false;
        d.volume = prevVol;
      }).catch(() => {
        d._gestureUnlocked = false;
        if (!d.src || d.src === SILENT_AUDIO_WAV || d.src.startsWith("data:audio/wav")) {
          try { d.removeAttribute("src"); d.load(); } catch {}
        }
        d.muted = false;
        d.volume = prevVol;
      });
    } else {
      d.pause();
      d.removeAttribute("src");
      d.load();
      d.muted = false;
      d.volume = prevVol;
    }
  } catch {
    d._gestureUnlocked = false;
    d.muted = false;
    d.volume = prevVol;
  }
}

async function unlockBothDecks() {
  if (isTV || wasInterruptedBySystem) return;
  if (!bothDecksUnlocked) {
    bothDecksUnlocked = true;
    // ONLY prime the idle standbyDeck — never hijack/mute activeDeck while user taps a song card!
    if (standbyDeck && standbyDeck !== activeDeck) {
      primeIdleDeckWithSilentWav(standbyDeck);
    }
  }
  if (isDspActive()) {
    await unlockAudioContext();
  }
}

async function unlockAudioContext(forceConnect = false) {
  if (isTV || wasInterruptedBySystem) return null;
  if (!forceConnect && !isDspActive()) return null;
  if (!audioCtx) initAudioContext();
  if (audioCtx) {
    if (audioCtx.state === "suspended" || audioCtx.state === "interrupted") {
      try {
        await Promise.race([
          audioCtx.resume(),
          new Promise((resolve) => setTimeout(resolve, 400))
        ]);
      } catch {}
    }
    if (audioCtx && audioCtx.state === "running" && (isDspActive() || forceConnect)) {
      connectDecksToAudioContext();
    } else if (audioCtx && audioCtx.state !== "running" && !deckA?._hasMediaSource && !deckB?._hasMediaSource) {
      // Autoplay/background blocked WebAudio: tear down suspended context cleanly so native audio isn't silenced
      teardownWebAudio();
    }
  }
  return audioCtx;
}

// ─── WAKE LOCK API ────────────────────────────────────────────────
async function acquireWakeLock() {
  if ("wakeLock" in navigator) {
    try {
      if (!wakeLock) {
        wakeLock = await navigator.wakeLock.request("screen");
        wakeLock.addEventListener("release", () => { wakeLock = null; });
      }
    } catch {}
  }
}

function releaseWakeLock() {
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

// ─── MEDIA SESSION API (SPOTIFY-GRADE LOCKSCREEN & NOTIFICATIONS) ──
let lastPositionStateSyncAt = 0;

function safeSetMediaAction(action, handler) {
  try {
    navigator.mediaSession.setActionHandler(action, handler);
  } catch {}
}

function registerMediaSessionActions() {
  if (isNativeApp || !("mediaSession" in navigator)) return;

  safeSetMediaAction("play", () => {
    if (wasInterruptedBySystem || needsSinkResetAfterCall || routeChangedDuringInterruption) {
      resumeAfterInterruption();
    } else {
      player.play();
    }
  });
  safeSetMediaAction("pause", () => player.pause());
  safeSetMediaAction("previoustrack", () => player.prev());
  safeSetMediaAction("nexttrack", () => player.next());

  // Always register seekto independently so Android SystemUI displays the lockscreen seek bar
  safeSetMediaAction("seekto", (d) => {
    if (!d || d.seekTime === undefined || d.seekTime === null) return;
    if (d.fastSeek && typeof activeDeck.fastSeek === "function") {
      try { activeDeck.fastSeek(d.seekTime); } catch {}
    }
    player.seek(d.seekTime);
  });
  safeSetMediaAction("seekbackward", (d) => {
    const offset = (d && Number.isFinite(d.seekOffset)) ? d.seekOffset : 10;
    player.seek((activeDeck.currentTime || 0) - offset);
  });
  safeSetMediaAction("seekforward", (d) => {
    const offset = (d && Number.isFinite(d.seekOffset)) ? d.seekOffset : 10;
    player.seek((activeDeck.currentTime || 0) + offset);
  });
}

function initMediaSession() {
  registerMediaSessionActions();
}

function updateMediaSession(song) {
  if (isNativeApp || !("mediaSession" in navigator) || !song) return;

  registerMediaSessionActions();

  const artworkUrl = toAbsoluteUrl(song.thumbnail);
  const artworkList = [
    { src: artworkUrl, sizes: "96x96" },
    { src: artworkUrl, sizes: "128x128" },
    { src: artworkUrl, sizes: "192x192" },
    { src: artworkUrl, sizes: "256x256" },
    { src: artworkUrl, sizes: "384x384" },
    { src: artworkUrl, sizes: "512x512" }
  ];

  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: song.title || "MusicsAura Track",
      artist: song.artist || "MusicsAura Artist",
      album: song.genre ? `${song.genre.toUpperCase()} Hits` : "MusicsAura",
      artwork: artworkList
    });
  } catch {}

  const treatAsPlaying = !userPaused && !wasInterruptedBySystem && (!activeDeck.paused || isTransitioning || isStartingPlayback || advancingTrack);
  navigator.mediaSession.playbackState = treatAsPlaying ? "playing" : "paused";
  updatePositionState(true);
}

function updatePositionState(force = false) {
  if (isNativeApp || !("mediaSession" in navigator) || !("setPositionState" in navigator.mediaSession)) return;
  const now = Date.now();
  if (!force && now - lastPositionStateSyncAt < 5000) return;

  const dur = activeDeck?.duration;
  if (!Number.isFinite(dur) || dur <= 0) return;

  const rawPos = Number.isFinite(activeDeck?.currentTime) ? activeDeck.currentTime : 0;
  const pos = clamp(rawPos, 0, dur);
  const rate = (Number.isFinite(activeDeck?.playbackRate) && activeDeck.playbackRate > 0) ? activeDeck.playbackRate : 1;

  try {
    navigator.mediaSession.setPositionState({
      duration: dur,
      playbackRate: rate,
      position: pos
    });
    lastPositionStateSyncAt = now;
  } catch {}
}

// ─── LISTENING TIME STATS TRACKING ────────────────────────────────
function capturePlaySeconds() {
  if (playSessionStart > 0) {
    accumulatedPlaySec += (Date.now() - playSessionStart) / 1000;
    playSessionStart = 0;
  }
}

let pendingSongsCount     = 0;
let pendingMinutesCount   = 0;
let statsFlushTimer       = null;

async function flushStatsToFirebase(forceImmediate = false) {
  capturePlaySeconds();
  if (!currentSong || accumulatedPlaySec < STATS_MIN_PLAY_SECONDS || hasRecordedStat) return;

  hasRecordedStat = true;
  // Auto-cache played track in background so every replay/previous/shuffle starts in 0ms
  if (currentSong && !isSlowNetwork() && navigator.onLine && !activeDeck?.src?.startsWith("blob:")) {
    prefetchFullTrackToCache(currentSong).catch(() => {});
  }
  const minutes = Math.max(0.5, Math.round((accumulatedPlaySec / 60) * 2) / 2);
  pendingSongsCount += 1;
  pendingMinutesCount += minutes;

  try {
    const stats = JSON.parse(localStorage.getItem("musicsaura_local_stats") || "{}");
    stats.songsPlayed = (stats.songsPlayed || 0) + 1;
    stats.minutesListened = (stats.minutesListened || 0) + minutes;
    localStorage.setItem("musicsaura_local_stats", JSON.stringify(stats));
  } catch {}

  // Flush immediately if forced, otherwise debounce write to max once every 3 minutes
  if (forceImmediate) {
    commitPendingStats();
  } else if (!statsFlushTimer) {
    statsFlushTimer = setTimeout(() => {
      commitPendingStats();
      statsFlushTimer = null;
    }, 180000); // 3 minutes buffer (saves 90% Firestore write quota)
  }
}

async function commitPendingStats() {
  if (!auth.currentUser || (pendingSongsCount === 0 && pendingMinutesCount === 0)) return;

  const toCommitSongs = pendingSongsCount;
  const toCommitMins = pendingMinutesCount;
  pendingSongsCount = 0;
  pendingMinutesCount = 0;

  try {
    const userRef = doc(db, "users", auth.currentUser.uid);
    await updateDoc(userRef, {
      songsPlayed: increment(toCommitSongs),
      minutesListened: increment(toCommitMins),
      lastPlayed: serverTimestamp(),
      lastActive: new Date().toLocaleString("en-US", { timeZone: "Asia/Kolkata" }) + " IST"
    });
  } catch {}
}

// Flush on tab close or navigation
window.addEventListener("beforeunload", () => {
  commitPendingStats();
});

window.addEventListener("pagehide", () => {
  commitPendingStats();
});

let isBuffering          = false;
let isCushionBuffering    = false;
let isStartingPlayback    = false;
let cushionCheckInterval  = null;
let stallWatchdogTimer    = null;
let stallCount            = 0;
let advancingTrack       = false;
let hasPlayerEverBeenShown = false;
let userQueue             = [];

function getBufferedAhead(deck) {
  try {
    if (!deck || !deck.buffered || deck.buffered.length === 0) return 0;
    const cur = deck.currentTime || 0;
    for (let i = 0; i < deck.buffered.length; i++) {
      const start = deck.buffered.start(i);
      const end = deck.buffered.end(i);
      if (cur >= start && cur <= end) {
        return end - cur;
      }
    }
    if (deck.buffered.start(0) <= cur + 0.5) {
      return Math.max(0, deck.buffered.end(0) - cur);
    }
    return 0;
  } catch {
    return 0;
  }
}

function startCushionBuffering(deck) {
  if (userPaused || wasInterruptedBySystem || !currentSong || isStartingPlayback || isCushionBuffering) return;
  if (!deck || deck !== activeDeck) return;
  isBuffering = true;
  updateUI();

  // Only build a buffer cushion on genuine network starvation (< 1.0s buffered ahead)
  if (getBufferedAhead(deck) >= 1.0) return;

  isCushionBuffering = true;
  const startedAt = Date.now();
  const targetSongRef = currentSong;

  clearInterval(cushionCheckInterval);
  cushionCheckInterval = setInterval(() => {
    if (userPaused || wasInterruptedBySystem || !currentSong || currentSong !== targetSongRef || deck !== activeDeck) {
      stopCushionBuffering();
      return;
    }
    const ahead = getBufferedAhead(deck);
    const waitedMs = Date.now() - startedAt;
    if (ahead >= 3.0 || waitedMs >= 7000 || deck.ended) {
      stopCushionBuffering();
      updateUI();
      if (!userPaused && !wasInterruptedBySystem && deck.paused && !deck.ended) {
        deck.play().catch(() => {});
      }
    }
  }, 350);
}

function stopCushionBuffering() {
  isBuffering = false;
  isCushionBuffering = false;
  if (cushionCheckInterval) {
    clearInterval(cushionCheckInterval);
    cushionCheckInterval = null;
  }
}

// ─── UI SYNCHRONIZATION ────────────────────────────────────────────
function emitStateChange() {
  const state = player.getState();
  stateListeners.forEach((fn) => {
    try { fn(state); } catch {}
  });
}

function updateUI() {
  if (playerEl) {
    if (currentSong || hasPlayerEverBeenShown) {
      hasPlayerEverBeenShown = true;
      playerEl.hidden = false;
      playerEl.removeAttribute("hidden");
      playerEl.classList.add("visible");
      playerEl.style.display = "flex";
      playerEl.style.visibility = "visible";
      playerEl.style.opacity = "1";
    }
  }

  if (titleEl)  titleEl.textContent  = currentSong?.title || "Select a track";
  if (artistEl) artistEl.textContent = currentSong?.artist || "MusicsAura";

  if (thumbEl) {
    if (currentSong?.thumbnail) {
      thumbEl.style.backgroundImage = `url("${currentSong.thumbnail}")`;
      thumbEl.classList.remove("no-thumb");
    } else {
      thumbEl.style.backgroundImage = "";
      thumbEl.classList.add("no-thumb");
    }
  }

  if (playBtnIcon) {
    if (isBuffering && !userPaused && !wasInterruptedBySystem) {
      playBtnIcon.textContent = "refresh";
      if (playBtnEl) playBtnEl.classList.add("is-buffering");
    } else {
      const playingNow = isNativeApp ? nativeState.isPlaying : (!activeDeck.paused && !userPaused && !wasInterruptedBySystem);
      playBtnIcon.textContent = playingNow ? "pause" : "play_arrow";
      if (playBtnEl) playBtnEl.classList.remove("is-buffering");
    }
  }

  const liveWave = document.querySelector(".live-wave-visualizer");
  if (liveWave) {
    liveWave.classList.toggle("is-buffering", isBuffering && !userPaused && !wasInterruptedBySystem);
  }

  if (repeatIcon && repeatBtnEl) {
    repeatIcon.textContent = repeatMode === "one" ? "repeat_one" : "repeat";
    repeatBtnEl.classList.toggle("active", repeatMode !== "off");
  }

  if (shuffleBtnEl) {
    shuffleBtnEl.classList.toggle("active", isShuffle);
  }

  document.querySelectorAll(".song-card").forEach((card) => {
    const isPlayingThis = currentSong && card.dataset.id === (currentSong.id || currentSong.link);
    card.classList.toggle("is-playing", !!isPlayingThis);
  });

  emitStateChange();
}

let isAppHidden = false;

function updateProgress() {
  if (isSeeking || isAppHidden) return;
  const cur = isNativeApp ? nativeState.currentTime : (activeDeck.currentTime || 0);
  const dur = isNativeApp ? nativeState.duration : (activeDeck.duration || 0);

  if (currentTimeEl) currentTimeEl.textContent = formatTime(cur);
  if (durationEl)    durationEl.textContent    = formatTime(dur);

  if (Number.isFinite(dur) && dur > 0) {
    const pct = clamp((cur / dur) * 100, 0, 100);
    if (progressFill) progressFill.style.width = `${pct}%`;
    if (seekBar) seekBar.value = pct;
  } else {
    if (progressFill) progressFill.style.width = "0%";
    if (seekBar) seekBar.value = 0;
  }
}

export function evictOfflineBlobCache(songOrId) {
  if (!songOrId) return;
  const link = typeof songOrId === "string" ? songOrId : (songOrId.link || "");
  const id = typeof songOrId === "object" ? (songOrId.id || songOrId.link) : songOrId;
  const norm = link ? normalizeUrl(link) : "";
  const keys = [id, String(id || "").split("?")[0], link, link.split("?")[0], norm, norm.split("?")[0]].filter(Boolean);
  const revoked = new Set();
  for (const k of keys) {
    const url = offlineBlobUrlCache.get(k);
    if (url && !revoked.has(url)) {
      revoked.add(url);
      try { URL.revokeObjectURL(url); } catch {}
    }
    offlineBlobUrlCache.delete(k);
  }
}

export async function getOfflineAudioBlobUrl(songOrLink, optionalId = null) {
  if (!songOrLink) return null;
  const link = typeof songOrLink === "string" ? songOrLink : (songOrLink.link || "");
  const id = typeof songOrLink === "object" ? (songOrLink.id || songOrLink.link) : (optionalId || link);
  const song = typeof songOrLink === "object" ? songOrLink : null;

  const rawTarget = link ? link.split("?")[0] : "";
  const rawId = id ? String(id).split("?")[0] : "";

  if (rawTarget && offlineBlobUrlCache.has(rawTarget)) return offlineBlobUrlCache.get(rawTarget);
  if (link && offlineBlobUrlCache.has(link)) return offlineBlobUrlCache.get(link);
  if (id && offlineBlobUrlCache.has(id)) return offlineBlobUrlCache.get(id);
  if (rawId && offlineBlobUrlCache.has(rawId)) return offlineBlobUrlCache.get(rawId);

  try {
    const blob = await getTrackBlobFromStorage(id || link, song || { id, link });
    if (blob && blob.size > 10240) {
      const bUrl = URL.createObjectURL(blob);
      if (rawTarget) offlineBlobUrlCache.set(rawTarget, bUrl);
      if (link) offlineBlobUrlCache.set(link, bUrl);
      if (id) offlineBlobUrlCache.set(id, bUrl);
      if (rawId) offlineBlobUrlCache.set(rawId, bUrl);
      return bUrl;
    }
  } catch {}
  return null;
}

function prewarmNextSongOfflineBlob() {
  if (!playlist || playlist.length <= 1) return;
  const nextIdx = (currentIndex + 1) % playlist.length;
  const nextSong = playlist[nextIdx];
  if (nextSong) {
    getOfflineAudioBlobUrl(nextSong).catch(() => {});
  }
}

export async function prewarmAllOfflineTracks() {
  try {
    // 1. Prewarm all persisted tracks directly from permanent IndexedDB
    const persisted = await getAllPersistedTracks();
    if (persisted && persisted.length > 0) {
      persisted.forEach((t) => {
        if (t) getOfflineAudioBlobUrl(t).catch(() => {});
      });
    }

    // 2. Also prewarm from localStorage offline catalogue
    const list = JSON.parse(localStorage.getItem("musicsaura_offline_songs") || "[]");
    list.forEach((s) => {
      if (s) getOfflineAudioBlobUrl(s).catch(() => {});
    });
  } catch {}
}

if (typeof window !== "undefined") {
  prewarmAllOfflineTracks();
  if (document.readyState === "loading") {
    window.addEventListener("DOMContentLoaded", () => setTimeout(prewarmAllOfflineTracks, 200));
  } else {
    setTimeout(prewarmAllOfflineTracks, 200);
  }
}

let prewarmedTrackUrl = null;

function prewarmNextTrackStream() {
  if (!playlist || playlist.length <= 1 || !navigator.onLine) return;
  const nextIdx = (currentIndex + 1) % playlist.length;
  const nextSong = playlist[nextIdx];
  if (!nextSong || !nextSong.link) return;

  const nextUrl = normalizeUrl(nextSong.link);
  if (!nextUrl || prewarmedTrackUrl === nextUrl) return;
  prewarmedTrackUrl = nextUrl;

  // Pre-prime TCP connection, TLS session, and initial audio chunks (256KB) into browser cache
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    fetch(nextUrl, {
      signal: controller.signal,
      headers: { Range: "bytes=0-262143" },
      mode: "cors"
    }).then(() => clearTimeout(timeout)).catch(() => {});
  } catch {}
}

function isSongStoredOffline(song) {
  if (!song) return false;
  try {
    const list = JSON.parse(localStorage.getItem("musicsaura_offline_songs") || "[]");
    const id = song.id || song.link;
    return list.some((s) => (s.id || s.link) === id);
  } catch {
    return false;
  }
}

// ─── ULTRA-SLOW NETWORK RESILIENT STALL WATCHDOG ──────────────────
let isRecoveringStall = false;
let streamRetryCount = 0;
let streamRetryTimer = null;

function startStallWatchdog() {
  clearTimeout(stallWatchdogTimer);
  if (wasInterruptedBySystem || userPaused || !currentSong || activeDeck.paused) return;
  if (getBufferedAhead(activeDeck) >= 2.0) return; // Buffered in RAM; stall is OS/hardware focus, not network
  stallWatchdogTimer = setTimeout(async () => {
    if (isBuffering && !activeDeck.paused && !userPaused && !wasInterruptedBySystem && currentSong && !isRecoveringStall) {
      if (getBufferedAhead(activeDeck) >= 2.0) return;
      stallCount++;

      // Check if we have an offline cached blob for this song in storage
      try {
        const offlineUrl = await getOfflineAudioBlobUrl(currentSong);
        if (wasInterruptedBySystem || userPaused || activeDeck.paused) return;
        if (offlineUrl && activeDeck.src !== offlineUrl) {
          const cur = activeDeck.currentTime || 0;
          activeDeck.src = offlineUrl;
          if (cur > 0) activeDeck.currentTime = cur;
          activeDeck.play().catch(() => {});
          return;
        }
      } catch {}

      // If playback is stalling on slow connection, gently request play() to keep the decoder alive
      if (!activeDeck.paused && !userPaused && !wasInterruptedBySystem) {
        activeDeck.play().catch(() => {});
      }
    }
  }, 6000);
}

function clearStallWatchdog() {
  clearTimeout(stallWatchdogTimer);
  clearTimeout(streamRetryTimer);
  streamRetryTimer = null;
  stallCount = 0;
  isRecoveringStall = false;
}

// Progressive background audio pre-fetcher for slow 2G/3G connections
const prefetchInProgress = new Set();

export async function prefetchFullTrackToCache(song) {
  if (!song || !song.link || !navigator.onLine || !("caches" in window) || isBuffering) return;
  const songUrl = normalizeUrl(song.link);
  if (!songUrl || songUrl.startsWith("blob:") || songUrl.startsWith("data:")) return;
  if (prefetchInProgress.has(songUrl)) return;

  try {
    const cache = await caches.open("musicsaura-pwa-storage-v2");
    const matched = await cache.match(songUrl, { ignoreSearch: true });
    if (matched) return; // Already cached!

    prefetchInProgress.add(songUrl);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60000); // 60s timeout for slow 2G/3G

    const res = await fetch(songUrl, {
      signal: controller.signal,
      cache: "force-cache",
      mode: "cors"
    });
    clearTimeout(timeout);

    if (res && res.ok) {
      const blob = await res.blob();
      if (blob && blob.size > 10240) {
        await saveTrackToStorage(song, blob);
        // Pre-warm into in-memory blob cache for 0ms instant playback
        getOfflineAudioBlobUrl(song).catch(() => {});
      }
    }
  } catch (err) {
    // Non-critical background task
  } finally {
    prefetchInProgress.delete(songUrl);
  }
}

// ─── DUAL-DECK AUDIO SOURCE RESOLVER & STANDBY PRELOADER ───────────
function resolveAudioSourceSync(song) {
  if (!song || !song.link) return "";
  const id = song.id || song.link;
  const cleanUrl = normalizeUrl(song.link);
  const rawTarget = cleanUrl.split("?")[0];
  const rawId = id ? String(id).split("?")[0] : "";

  const cachedBlobUrl =
    (id ? offlineBlobUrlCache.get(id) : null) ||
    (rawId ? offlineBlobUrlCache.get(rawId) : null) ||
    offlineBlobUrlCache.get(rawTarget) ||
    offlineBlobUrlCache.get(cleanUrl) ||
    offlineBlobUrlCache.get(song.link);

  if (cachedBlobUrl) return cachedBlobUrl;
  return cleanUrl;
}

async function resolveAudioSource(song) {
  if (!song || !song.link) return "";
  const syncSrc = resolveAudioSourceSync(song);
  if (syncSrc && syncSrc.startsWith("blob:")) return syncSrc;

  try {
    const blobUrl = await getOfflineAudioBlobUrl(song);
    if (blobUrl) return blobUrl;
  } catch {}

  return syncSrc;
}

function getNextTrackCandidate() {
  if (repeatMode === "one" && currentSong) {
    return { song: currentSong, index: currentIndex, isRepeatOne: true };
  }

  // 1. PRIORITY QUEUE: Explicit user-queued songs take highest priority!
  if (userQueue.length > 0) {
    return {
      song: userQueue[0],
      index: currentIndex, // Retain playlist index so natural playlist flow resumes after priority queue
      isUserQueue: true
    };
  }

  // 2. Shuffle mode
  if (isShuffle && playlist && playlist.length > 0) {
    let randIdx = Math.floor(Math.random() * playlist.length);
    if (playlist.length > 1 && randIdx === currentIndex) {
      randIdx = (randIdx + 1) % playlist.length;
    }
    return { song: playlist[randIdx], index: randIdx };
  }

  // 3. Normal sequential advance in current playlist: ALL songs in section play in order
  const nextIdx = currentIndex + 1;
  if (playlist && nextIdx < playlist.length) {
    return { song: playlist[nextIdx], index: nextIdx };
  }

  // 4. ALL SONGS IN CURRENT SECTION HAVE COMPLETED!
  // Advance to the next section when section advancer is available
  if (sectionAdvancer && currentSong) {
    const adv = sectionAdvancer(currentSong?.genre);
    if (adv && adv.songs && adv.songs.length > 0) {
      return {
        song: adv.songs[adv.index || 0],
        index: adv.index || 0,
        nextPlaylist: adv.songs,
        nextGenre: adv.genre
      };
    }
  }

  // 5. Current playlist reached end: Repeat all within current playlist if repeatMode is all
  if (repeatMode === "all" && playlist && playlist.length > 0) {
    return { song: playlist[0], index: 0 };
  }

  return null;
}

let standbySong = null;
let standbyIndex = -1;
let standbyIsUserQueue = false;

async function armStandbyDeck() {
  if (isTV || isTransitioning) return;
  const candidate = getNextTrackCandidate();
  if (!candidate || !candidate.song) {
    standbySong = null;
    standbyIndex = -1;
    standbyIsUserQueue = false;
    return;
  }

  // If already armed with this exact song and has src, don't reload
  if (standbySong && (standbySong.id || standbySong.link) === (candidate.song.id || candidate.song.link) && standbyDeck.src && !standbyDeck.src.startsWith("data:")) {
    return;
  }

  standbySong = candidate.song;
  standbyIndex = candidate.index;
  standbyIsUserQueue = !!candidate.isUserQueue;

  const resolvedUrl = await resolveAudioSource(standbySong);
  if (!resolvedUrl || isTransitioning) return;

  if (standbyDeck.src !== resolvedUrl) {
    prepareDeckSource(standbyDeck, resolvedUrl);
    standbyDeck.playbackRate = playbackRate;
    standbyDeck.volume = 0;
    // Never steal active song bandwidth on slow connections with eager full-file preload
    standbyDeck.preload = (isTV || isSlowNetwork()) ? "metadata" : "auto";
    standbyDeck.load();
  }
  try { standbyDeck.currentTime = 0; } catch {}
}

let transitioningTargetSong = null;
let transitioningTargetIndex = null;
let transitioningTargetPlaylist = null;
let transitioningTargetGenre = null;
let transitioningIsUserQueue = false;

function cancelAnyTransition() {
  if (crossfadeTimer) {
    clearInterval(crossfadeTimer);
    crossfadeTimer = null;
  }
  if (transitionPromiseResolver) {
    const r = transitionPromiseResolver;
    transitionPromiseResolver = null;
    try { r(); } catch {}
  }
  isTransitioning = false;
  transitionSessionId++;
  advancingTrack = false;
  transitioningTargetSong = null;
  transitioningTargetIndex = null;
  transitioningTargetPlaylist = null;
  transitioningTargetGenre = null;
  transitioningIsUserQueue = false;
  try {
    standbyDeck.pause();
    standbyDeck.removeAttribute("src");
    standbyDeck.load();
  } catch {}
  standbyDeck.volume = masterVolume;
  standbyDeck.muted = false;
  if (activeDeck) {
    activeDeck.volume = masterVolume;
    activeDeck.muted = false;
  }
}

function finalizeTransition(outgoingDeck, incomingDeck, targetSong, targetIndex, nextPlaylist = null, nextGenre = null, isUserQueue = false) {
  if (!isTransitioning && outgoingDeck === activeDeck && incomingDeck !== standbyDeck) return;
  isTransitioning = false;
  transitionSessionId++; // Invalidate running crossfade watchdog / intervals

  if (crossfadeTimer) {
    clearInterval(crossfadeTimer);
    crossfadeTimer = null;
  }
  if (transitionPromiseResolver) {
    const r = transitionPromiseResolver;
    transitionPromiseResolver = null;
    try { r(); } catch {}
  }

  // 1. Start incoming deck FIRST at full masterVolume while outgoingDeck still holds
  // Android's active MediaSession/AudioFocus so the tab never drops to 0 active players.
  incomingDeck.muted = false;
  incomingDeck.volume = masterVolume;
  let incomingPlayPromise = null;
  if (!wasInterruptedBySystem && !userPaused) {
    try {
      incomingPlayPromise = incomingDeck.play();
      if (incomingPlayPromise !== undefined) {
        incomingPlayPromise.catch(() => {});
      }
    } catch {}
  }

  // 2. Swap deck pointers BEFORE pausing outgoingDeck so outgoingDeck's queued 'pause'
  // event never triggers handleSystemInterruption on the active deck.
  activeDeck = incomingDeck;
  standbyDeck = outgoingDeck;
  audio = activeDeck;
  window._musicsaura_audio = activeDeck;

  // 3. Mute outgoingDeck immediately, then pause/clear it cleanly once incoming starts
  // (or immediately if already ended/paused/interrupted)
  const cleanupOutgoing = () => {
    if (outgoingDeck === activeDeck) return;
    try {
      outgoingDeck.pause();
      outgoingDeck.currentTime = 0;
      outgoingDeck.removeAttribute("src");
      outgoingDeck.load();
    } catch {}
    outgoingDeck.muted = false;
    outgoingDeck.volume = masterVolume;
  };
  outgoingDeck.muted = true;
  if (incomingPlayPromise && !outgoingDeck.ended && !outgoingDeck.paused && !wasInterruptedBySystem && !userPaused) {
    let cleaned = false;
    const runCleanupOnce = () => {
      if (cleaned) return;
      cleaned = true;
      cleanupOutgoing();
    };
    incomingPlayPromise.then(runCleanupOnce).catch(runCleanupOnce);
    setTimeout(runCleanupOnce, 450);
  } else {
    cleanupOutgoing();
  }

  if (nextPlaylist && Array.isArray(nextPlaylist) && nextPlaylist.length > 0) {
    playlist = [...nextPlaylist];
    originalList = [...nextPlaylist];
    currentIndex = targetIndex !== null && targetIndex >= 0 ? targetIndex : 0;
  } else if (!isUserQueue && !transitioningIsUserQueue && targetIndex !== null && targetIndex >= 0) {
    currentIndex = targetIndex;
  }

  if (targetSong) {
    currentSong = targetSong;
  }

  // Consume from userQueue if this transition was for a queued song
  if (isUserQueue || transitioningIsUserQueue) {
    const qIdx = userQueue.findIndex((s) => (s.id || s.link) === (targetSong?.id || targetSong?.link));
    if (qIdx >= 0) userQueue.splice(qIdx, 1);
    else if (userQueue.length > 0) userQueue.shift();
  }

  userPaused = false;
  advancingTrack = false;
  transitioningTargetSong = null;
  transitioningTargetIndex = null;
  transitioningTargetPlaylist = null;
  transitioningTargetGenre = null;
  transitioningIsUserQueue = false;
  standbySong = null;
  standbyIndex = -1;
  standbyIsUserQueue = false;
  transitionTriggeredForSongId = null; // CRITICAL: Reset for next song!

  flushStatsToFirebase().catch(() => {});
  hasRecordedStat    = false;
  accumulatedPlaySec = 0;
  playSessionStart   = Date.now();

  updateMediaSession(currentSong);
  updateUI();
  updateProgress();

  // Notify section change if genre changed
  if (nextGenre && typeof onSectionChangeHandler === "function") {
    try { onSectionChangeHandler(nextGenre); } catch {}
  }

  // Pre-arm standby deck for the next track well in advance
  setTimeout(() => {
    armStandbyDeck();
  }, 1000);
}

function finalizeTransitionImmediately() {
  if (!isTransitioning) return;
  finalizeTransition(activeDeck, standbyDeck, transitioningTargetSong, transitioningTargetIndex, transitioningTargetPlaylist, transitioningTargetGenre, transitioningIsUserQueue);
}

// ─── APPLE MUSIC EQUAL-POWER CROSSFADE & GAPLESS ENGINE ───────────
// Equal-Power Sine/Cosine Curve: Constant acoustic energy: cos²(p*π/2) + sin²(p*π/2) = 1
async function triggerDeckTransition(fadeSec = 0, forcedNextSong = null, forcedNextIndex = null, forcedNextPlaylist = null, forcedNextGenre = null, forcedIsUserQueue = false) {
  if (isTV || document.hidden || isAppHidden) {
    // Android 17 Lockscreen / Background & Smart TV Single-Deck Architecture:
    // Reuse the EXACT SAME activeDeck that already owns the live OS AudioTrack & MediaSession
    // so next songs ALWAYS play audibly in earbuds/speaker without waiting for screen unlock.
    const target = forcedNextSong || getNextTrackCandidate()?.song;
    if (!target) {
      player.pause();
      return;
    }
    player.playSong(target, forcedNextPlaylist, forcedNextIndex);
    return;
  }

  if (isTransitioning) {
    finalizeTransitionImmediately();
  }

  let targetSong = forcedNextSong;
  let targetIndex = forcedNextIndex;
  let targetPlaylist = forcedNextPlaylist;
  let targetGenre = forcedNextGenre;
  let targetIsUserQueue = forcedIsUserQueue;

  if (!targetSong) {
    const candidate = getNextTrackCandidate();
    if (!candidate || !candidate.song) {
      player.pause();
      return;
    }
    targetSong = candidate.song;
    targetIndex = candidate.index;
    targetPlaylist = candidate.nextPlaylist || null;
    targetGenre = candidate.nextGenre || null;
    targetIsUserQueue = !!candidate.isUserQueue;
  }

  const thisSession = ++transitionSessionId;
  transitioningTargetSong = targetSong;
  transitioningTargetIndex = targetIndex;
  transitioningTargetPlaylist = targetPlaylist;
  transitioningTargetGenre = targetGenre;
  transitioningIsUserQueue = targetIsUserQueue;
  isTransitioning = true;
  advancingTrack = true;

  const outgoingDeck = activeDeck;
  const incomingDeck = standbyDeck;

  // Make sure incomingDeck has the resolved source
  const targetSrc = await resolveAudioSource(targetSong);
  if (thisSession !== transitionSessionId || wasInterruptedBySystem || userPaused) return;

  if (incomingDeck.src !== targetSrc) {
    prepareDeckSource(incomingDeck, targetSrc);
    incomingDeck.load();
  }

  try { incomingDeck.currentTime = 0; } catch {}
  incomingDeck.playbackRate = playbackRate;

  if (crossfadeTimer) {
    clearInterval(crossfadeTimer);
    crossfadeTimer = null;
  }

  const durationSec = Math.max(0, fadeSec);
  // Always perform the crossfade when requested & outgoing is playing — NEVER slam-cut
  // a song 20s early just because the screen is off / tab is backgrounded.
  const isCrossfade = durationSec >= 0.8 && !outgoingDeck.paused;

  // Initial volume setup:
  // If crossfading: incoming begins at 0 volume and smoothly blends in
  // If gapless (0s): incoming begins immediately at full masterVolume
  incomingDeck.muted = false;
  incomingDeck.volume = isCrossfade ? 0 : masterVolume;

  // Start incoming deck playback immediately in background
  let incomingPlayFailed = false;
  try {
    try { incomingDeck.currentTime = 0; } catch {}
    const playPromise = incomingDeck.play();
    if (playPromise !== undefined) {
      playPromise.catch(() => { incomingPlayFailed = true; });
    }
  } catch {
    incomingPlayFailed = true;
  }

  if (thisSession !== transitionSessionId || wasInterruptedBySystem || userPaused) return;

  // Smooth DJ Equal-Power Crossfade Animation
  if (isCrossfade && !incomingPlayFailed) {
    // Keep outgoingDeck at full 100% volume until incomingDeck actually starts playing decoded audio (up to 5000ms)
    const incomingReady = await new Promise((readyResolve) => {
      if (incomingDeck.readyState >= 2 && !incomingDeck.paused && !incomingPlayFailed) {
        readyResolve(true);
        return;
      }
      let resolved = false;
      const done = (ok) => {
        if (!resolved) {
          resolved = true;
          clearTimeout(readyTimeout);
          incomingDeck.removeEventListener("playing", onPlay);
          incomingDeck.removeEventListener("canplay", onCanPlay);
          incomingDeck.removeEventListener("error", onErr);
          readyResolve(ok);
        }
      };
      const onPlay = () => done(!incomingPlayFailed);
      const onCanPlay = () => done(!incomingPlayFailed && !incomingDeck.paused);
      const onErr = () => done(false);
      const readyTimeout = setTimeout(() => {
        done(!incomingPlayFailed && incomingDeck.readyState >= 2 && !incomingDeck.paused);
      }, 5000);
      incomingDeck.addEventListener("playing", onPlay, { once: true });
      incomingDeck.addEventListener("canplay", onCanPlay, { once: true });
      incomingDeck.addEventListener("error", onErr, { once: true });
    });

    if (thisSession !== transitionSessionId || !isTransitioning || wasInterruptedBySystem || userPaused) return;

    // If incoming track failed to start in time, keep outgoing playing cleanly at full volume
    // until natural track end rather than fading out into silence.
    if (!incomingReady || incomingPlayFailed) {
      outgoingDeck.volume = masterVolume;
      isTransitioning = false;
      advancingTrack = false;
      transitionTriggeredForSongId = null;
      return;
    }

    // Fit fade cleanly inside remaining outgoing duration so the mix finishes smoothly at track end
    const outDur = outgoingDeck.duration;
    const outCur = outgoingDeck.currentTime;
    const remainingMs = (Number.isFinite(outDur) && outDur > 0)
      ? Math.max(800, (outDur - outCur - 0.15) * 1000)
      : durationSec * 1000;
    const fadeDurationMs = Math.min(durationSec * 1000, remainingMs);
    let fadeElapsedMs = 0;
    let lastTickAt = performance.now();
    let switchedMetaAtMidpoint = false;

    await new Promise((resolve) => {
      let resolved = false;
      const cleanupAndResolve = () => {
        if (!resolved) {
          resolved = true;
          if (crossfadeTimer) {
            clearInterval(crossfadeTimer);
            crossfadeTimer = null;
          }
          clearTimeout(watchdog);
          outgoingDeck.removeEventListener("timeupdate", stepFade);
          resolve();
        }
      };

      transitionPromiseResolver = cleanupAndResolve;

      const stepFade = () => {
        if (thisSession !== transitionSessionId || !isTransitioning || wasInterruptedBySystem || userPaused) {
          cleanupAndResolve();
          return;
        }

        const now = performance.now();
        const dt = Math.max(0, now - lastTickAt);
        lastTickAt = now;

        // If incomingDeck temporarily stalls mid-blend, hold fade instead of dropping outgoing into silence
        if (incomingDeck.readyState >= 2 && !incomingDeck.paused) {
          fadeElapsedMs += dt;
        }

        const progress = clamp(fadeElapsedMs / fadeDurationMs, 0, 1);

        // True DJ Equal-Power Crossfade Curve (NO double-easing smoothstep that hides the first/last 5s):
        // cos²(p*π/2) + sin²(p*π/2) = 1 keeps constant energy and audible two-track blending from start to end
        const outFactor = Math.cos(progress * 0.5 * Math.PI);
        const inFactor  = Math.sin(progress * 0.5 * Math.PI);

        outgoingDeck.volume = clamp(outFactor * masterVolume, 0, 1);
        incomingDeck.volume = clamp(inFactor * masterVolume, 0, 1);

        // Switch lockscreen/UI metadata smoothly at 50% crossover
        if (progress >= 0.5 && !switchedMetaAtMidpoint) {
          switchedMetaAtMidpoint = true;
          currentSong = targetSong;
          if (targetPlaylist && Array.isArray(targetPlaylist) && targetPlaylist.length > 0) {
            playlist = [...targetPlaylist];
            originalList = [...targetPlaylist];
            currentIndex = targetIndex !== null && targetIndex >= 0 ? targetIndex : 0;
          } else if (targetIndex !== null && targetIndex >= 0) {
            currentIndex = targetIndex;
          }
          updateMediaSession(currentSong);
          updateUI();
        }

        if (progress >= 1 || outgoingDeck.ended) {
          cleanupAndResolve();
        }
      };

      const watchdog = setTimeout(cleanupAndResolve, fadeDurationMs + 6000);
      outgoingDeck.addEventListener("timeupdate", stepFade);
      crossfadeTimer = setInterval(stepFade, 40);
      stepFade();
    });
  }

  // Finalize switch
  if (thisSession === transitionSessionId && isTransitioning) {
    finalizeTransition(outgoingDeck, incomingDeck, targetSong, targetIndex, targetPlaylist, targetGenre, targetIsUserQueue);
  }
}

// ─── AUDIO FOCUS & BLUETOOTH / CALL INTERRUPTION RECOVERY ────────
let wasInterruptedBySystem         = false;
let needsSinkResetAfterCall        = false;
let routeChangedDuringInterruption   = false;
let pendingPostCallRebind          = false;
let pendingRoutePauseTimer         = null;
let attemptedPostCallWakeResume    = false;
let interruptedTrack               = null;
let interruptedPosition            = 0;
let interruptedTimestamp           = 0;
let lastResumeTimestamp            = 0;
let lastDeviceChangeAt             = 0;
let lastDeviceChangeRebindAt       = 0;
let rebindGeneration               = 0;
let resumeDebounceTimer            = null;
let rebindRouteTimer               = null;
let isResumingFromInterruption     = false;
let isRebuildingPipeline           = false;
let healthMonitorInterval          = null;
let healthLastWall                 = 0;
let healthLastMediaTime            = 0;
let healthStallStrikes             = 0;

function resetPlaybackHealthSnapshot() {
  healthLastWall = performance.now();
  healthLastMediaTime = activeDeck?.currentTime || 0;
  healthStallStrikes = 0;
}

function stopPlaybackHealthMonitor() {
  if (healthMonitorInterval) {
    clearInterval(healthMonitorInterval);
    healthMonitorInterval = null;
  }
  healthStallStrikes = 0;
}

function startPlaybackHealthMonitor() {
  resetPlaybackHealthSnapshot();
  if (healthMonitorInterval) return;
  healthMonitorInterval = setInterval(() => {
    if (!activeDeck || activeDeck.paused || userPaused || wasInterruptedBySystem || isTransitioning || isBuffering || isRebuildingPipeline || !currentSong) {
      resetPlaybackHealthSnapshot();
      return;
    }

    const now = performance.now();
    const wallDelta = (now - healthLastWall) / 1000;
    const cur = activeDeck.currentTime || 0;
    const mediaDelta = Math.abs(cur - healthLastMediaTime);
    healthLastWall = now;
    healthLastMediaTime = cur;

    // Detect silent OS Telephony / Bluetooth HFP audio sink freeze when Android
    // suppresses PCM output without firing a DOM 'pause' event (prevents 3-4s call beeps)
    if (wallDelta >= 1.0 && mediaDelta < 0.15 && getBufferedAhead(activeDeck) >= 2.5 && activeDeck.readyState >= 3) {
      healthStallStrikes++;
      if (healthStallStrikes >= 2) {
        handleSystemInterruption(cur, false);
      }
    } else {
      healthStallStrikes = 0;
    }
  }, 1200);
}

function handleSystemInterruption(pos = null, fromNativePause = false) {
  const capturedPos = (pos !== null && pos > 0) ? pos : (activeDeck.currentTime || interruptedPosition || 0);
  rebindGeneration++;
  wasInterruptedBySystem = true;
  needsSinkResetAfterCall = true;
  pendingPostCallRebind = false;
  attemptedPostCallWakeResume = false;
  interruptedTrack = currentSong;
  interruptedPosition = capturedPos;
  interruptedTimestamp = Date.now();
  isStartingPlayback = false;
  isBuffering = false;
  advancingTrack = false;

  clearTimeout(resumeDebounceTimer);
  clearTimeout(rebindRouteTimer);
  rebindRouteTimer = null;
  clearTimeout(pendingRoutePauseTimer);
  pendingRoutePauseTimer = null;
  clearTimeout(audioCtxSuspendTimer);
  audioCtxSuspendTimer = null;
  clearStallWatchdog();
  stopCushionBuffering();
  stopPlaybackHealthMonitor();
  if (endApproachingTicker) {
    clearInterval(endApproachingTicker);
    endApproachingTicker = null;
  }
  if (isTransitioning || (standbyDeck && !standbyDeck.paused)) {
    cancelAnyTransition();
  }

  // CRITICAL: When OS AudioFocus ALREADY paused activeDeck (fromNativePause=true),
  // do NOT call activeDeck.pause() in JS — calling .pause() clears Chromium's
  // internal paused_by_audio_focus flag and blocks OS auto-resume after call disconnect!
  if (!fromNativePause && !activeDeck.paused) {
    try { activeDeck.pause(); } catch {}
  }
  try { if (standbyDeck && !standbyDeck.paused) standbyDeck.pause(); } catch {}
  if (audioCtx && audioCtx.state === "running") {
    try { audioCtx.suspend().catch(() => {}); } catch {}
  }

  capturePlaySeconds();
  if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
  updateUI();
}

function waitForDeckReady(deck, timeoutMs = 1500) {
  if (!deck) return Promise.resolve();
  if (deck.readyState >= 2) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(tid);
      deck.removeEventListener("loadeddata", finish);
      deck.removeEventListener("canplay", finish);
      deck.removeEventListener("error", finish);
      resolve();
    };
    const tid = setTimeout(finish, timeoutMs);
    deck.addEventListener("loadeddata", finish, { once: true });
    deck.addEventListener("canplay", finish, { once: true });
    deck.addEventListener("error", finish, { once: true });
  });
}

function resetSpareDeckElement(d) {
  if (!d) return createAudioElement("auto");
  if (d._hasMediaSource && !audioCtx) {
    disposeAudioElement(d);
    const replacement = createAudioElement(d === deckB && isTV ? "none" : "auto");
    replacement._gestureUnlocked = true;
    replacement.volume = masterVolume;
    bindDeckEvents(replacement);
    return replacement;
  }
  try {
    d.pause();
    d.currentTime = 0;
    d.removeAttribute("src");
    d.load();
  } catch {}
  d.muted = false;
  d.volume = masterVolume;
  d._corsDisabled = false;
  return d;
}

function rebuildDecksAndPipelineSync(targetSrc = "", resumePos = 0) {
  isRebuildingPipeline = true;

  teardownWebAudio();

  const wasActiveA = (activeDeck === deckA);
  disposeAudioElement(deckA);
  disposeAudioElement(deckB);

  deckA = createAudioElement("auto");
  deckB = createAudioElement(isTV ? "none" : "auto");
  deckA._gestureUnlocked = true;
  deckB._gestureUnlocked = true;
  deckA.volume = masterVolume;
  deckB.volume = masterVolume;
  bindDeckEvents(deckA);
  bindDeckEvents(deckB);

  activeDeck = wasActiveA ? deckA : deckB;
  standbyDeck = wasActiveA ? deckB : deckA;
  audio = activeDeck;
  window._musicsaura_audio = activeDeck;

  standbySong = null;
  standbyIndex = -1;
  standbyIsUserQueue = false;

  if (typeof activeDeck.setSinkId === "function" && activeDeck.sinkId) {
    try { activeDeck.setSinkId("").catch(() => {}); } catch {}
  }

  if (targetSrc) {
    prepareDeckSource(activeDeck, targetSrc);
    activeDeck.playbackRate = playbackRate;
    activeDeck.volume = masterVolume;
    activeDeck.muted = false;
    if (resumePos > 0.5) {
      activeDeck.addEventListener("loadedmetadata", () => {
        try { activeDeck.currentTime = resumePos; } catch {}
      }, { once: true });
      try { activeDeck.currentTime = resumePos; } catch {}
    }
  }

  isRebuildingPipeline = false;
  return activeDeck;
}

async function rebindDeckWithoutDroppingSession(targetSrc, resumePos) {
  if (!targetSrc || !currentSong || wasInterruptedBySystem || userPaused || isTransitioning) return false;
  const gen = ++rebindGeneration;
  const oldDeck = activeDeck;
  const hadDsp = !!audioCtx || !!sourceA || !!sourceB || !!oldDeck?._hasMediaSource || isDspActive();

  standbySong = null;
  standbyIndex = -1;
  standbyIsUserQueue = false;

  // Use a fresh un-wired element when WebAudio ever touched existing decks, otherwise reuse pre-unlocked standbyDeck
  const reusingStandby = !hadDsp && standbyDeck && !standbyDeck._disposed && !standbyDeck._hasMediaSource;
  const incoming = reusingStandby ? standbyDeck : createAudioElement("auto");
  if (!reusingStandby) {
    incoming._gestureUnlocked = true;
    bindDeckEvents(incoming);
  }

  try { incoming.pause(); } catch {}
  incoming.playbackRate = playbackRate;
  incoming.volume = masterVolume;
  incoming.muted = false;
  if (typeof incoming.setSinkId === "function" && incoming.sinkId) {
    try { incoming.setSinkId("").catch(() => {}); } catch {}
  }

  prepareDeckSource(incoming, targetSrc);
  if (resumePos > 0.3) {
    incoming.addEventListener("loadedmetadata", () => {
      try { incoming.currentTime = resumePos; } catch {}
    }, { once: true });
  }
  try { incoming.load(); } catch {}

  await waitForDeckReady(incoming, 1500);

  if (gen !== rebindGeneration || wasInterruptedBySystem || userPaused || !currentSong || isTransitioning || activeDeck !== oldDeck) {
    if (reusingStandby) {
      const cleaned = resetSpareDeckElement(incoming);
      if (standbyDeck === deckA) deckA = cleaned; else deckB = cleaned;
      standbyDeck = cleaned;
    } else {
      disposeAudioElement(incoming);
    }
    return false;
  }

  const latestPos = (!oldDeck.paused && Number.isFinite(oldDeck.currentTime) && oldDeck.currentTime > 0.2)
    ? oldDeck.currentTime
    : resumePos;
  if (latestPos > 0.3 && Number.isFinite(incoming.duration) && latestPos < incoming.duration - 0.5 && Math.abs((incoming.currentTime || 0) - latestPos) > 0.5) {
    try { incoming.currentTime = latestPos; } catch {}
  }

  // Keep oldDeck active until incoming begins playing cleanly so Android never tears down MediaSession mid-handoff
  const prevOldMuted = oldDeck.muted;
  oldDeck.muted = true;

  try {
    await incoming.play();
  } catch (err) {
    oldDeck.muted = prevOldMuted;
    oldDeck.volume = masterVolume;
    if (reusingStandby) {
      const cleaned = resetSpareDeckElement(incoming);
      if (standbyDeck === deckA) deckA = cleaned; else deckB = cleaned;
      standbyDeck = cleaned;
    } else {
      disposeAudioElement(incoming);
    }

    // Fallback: if background blocked a second element, reopen sink in-place on user-activated oldDeck
    if (!oldDeck._hasMediaSource && !wasInterruptedBySystem && !userPaused) {
      try {
        isRebuildingPipeline = true;
        prepareDeckSource(oldDeck, targetSrc);
        oldDeck.load();
        if (latestPos > 0.3) {
          oldDeck.addEventListener("loadedmetadata", () => { try { oldDeck.currentTime = latestPos; } catch {} }, { once: true });
          try { oldDeck.currentTime = latestPos; } catch {}
        }
        isRebuildingPipeline = false;
        await oldDeck.play();
        needsSinkResetAfterCall = false;
        routeChangedDuringInterruption = false;
        pendingPostCallRebind = false;
        resetPlaybackHealthSnapshot();
        return true;
      } catch {
        isRebuildingPipeline = false;
      }
    }
    return false;
  }

  // Swap decks atomically inside isRebuildingPipeline guard so oldDeck.pause() does not fire false interruption
  isRebuildingPipeline = true;
  if (reusingStandby) {
    const cleanedOld = resetSpareDeckElement(oldDeck);
    activeDeck = incoming;
    standbyDeck = cleanedOld;
    if (activeDeck === deckA) deckB = cleanedOld; else deckA = cleanedOld;
  } else {
    const oldWasA = (oldDeck === deckA);
    disposeAudioElement(oldDeck);
    if (oldWasA) {
      deckA = incoming;
      if (deckB && deckB._hasMediaSource) {
        disposeAudioElement(deckB);
        deckB = createAudioElement(isTV ? "none" : "auto");
        deckB._gestureUnlocked = true;
        deckB.volume = masterVolume;
        bindDeckEvents(deckB);
      }
      standbyDeck = deckB;
    } else {
      deckB = incoming;
      if (deckA && deckA._hasMediaSource) {
        disposeAudioElement(deckA);
        deckA = createAudioElement("auto");
        deckA._gestureUnlocked = true;
        deckA.volume = masterVolume;
        bindDeckEvents(deckA);
      }
      standbyDeck = deckA;
    }
    activeDeck = incoming;
  }

  audio = activeDeck;
  window._musicsaura_audio = activeDeck;
  needsSinkResetAfterCall = false;
  routeChangedDuringInterruption = false;
  pendingPostCallRebind = false;
  isRebuildingPipeline = false;

  if (hadDsp) {
    teardownWebAudio();
    if (isDspActive() && !isTV && !wasInterruptedBySystem && !userPaused) {
      unlockAudioContext(false).catch(() => {});
    }
  }

  if (latestPos > 0.5 && Math.abs((activeDeck.currentTime || 0) - latestPos) > 2.0) {
    try { activeDeck.currentTime = latestPos; } catch {}
  }

  resetPlaybackHealthSnapshot();
  if (currentSong) updateMediaSession(currentSong);
  updateUI();
  setTimeout(() => {
    if (!wasInterruptedBySystem && !userPaused && currentSong) armStandbyDeck();
  }, 900);
  return true;
}

function rebindPlayingAudioRoute(delayMs = 800, reason = "post-call") {
  clearTimeout(rebindRouteTimer);
  rebindRouteTimer = setTimeout(() => {
    rebindRouteTimer = null;
    if (wasInterruptedBySystem || userPaused || !currentSong || activeDeck.paused || isTransitioning) {
      return;
    }
    if (typeof navigator !== "undefined" && navigator.audioSession && navigator.audioSession.state === "interrupted") {
      return;
    }
    const now = Date.now();
    if (reason === "devicechange") {
      if (now - lastDeviceChangeRebindAt < 1000) return;
      lastDeviceChangeRebindAt = now;
    }

    const pos = activeDeck.currentTime || interruptedPosition || 0;
    const syncSrc = resolveAudioSourceSync(currentSong);
    const src = (syncSrc && syncSrc.startsWith("blob:")) ? syncSrc : (activeDeck.src || syncSrc);
    if (!src) return;

    rebindDeckWithoutDroppingSession(src, pos).catch(() => {});
  }, delayMs);
}

async function recoverAudioPipeline(deck, targetTime = null) {
  const pos = targetTime !== null && targetTime > 0 ? targetTime : (deck.currentTime || 0);
  const currentSrc = deck.src;
  if (!currentSrc) return;

  if (isDspActive() && !wasInterruptedBySystem) {
    await unlockAudioContext();
  }

  try {
    deck.pause();
    deck.load();
    if (pos > 0) {
      deck.addEventListener("loadedmetadata", () => {
        try { deck.currentTime = pos; } catch {}
      }, { once: true });
    }
  } catch {}
}

function resumeAfterInterruption() {
  if (userPaused || !currentSong || isResumingFromInterruption) return;
  if (!wasInterruptedBySystem && !needsSinkResetAfterCall && !routeChangedDuringInterruption) return;
  isResumingFromInterruption = true;
  rebindGeneration++;

  const resumePos = interruptedPosition || activeDeck.currentTime || 0;
  const syncSrc = resolveAudioSourceSync(currentSong);
  const targetSrc = (syncSrc && syncSrc.startsWith("blob:")) ? syncSrc : (activeDeck.src || syncSrc);
  const hasWiredWebAudio = !!audioCtx || !!sourceA || !!sourceB || !!activeDeck._hasMediaSource || !!standbyDeck._hasMediaSource;
  const needRouteReset = routeChangedDuringInterruption || needsSinkResetAfterCall || activeDeck.networkState === HTMLMediaElement.NETWORK_EMPTY || !!activeDeck.error || !activeDeck.src;

  wasInterruptedBySystem = false;
  needsSinkResetAfterCall = false;
  routeChangedDuringInterruption = false;
  pendingPostCallRebind = false;
  attemptedPostCallWakeResume = false;
  lastResumeTimestamp = Date.now();
  clearTimeout(resumeDebounceTimer);
  clearTimeout(rebindRouteTimer);
  rebindRouteTimer = null;

  let deckToPlay = activeDeck;
  if (hasWiredWebAudio && targetSrc) {
    // WebAudio was attached: cleanly replace wired decks synchronously, start native play inside user gesture,
    // and only re-enable WebAudio if AudioContext reaches 'running' state cleanly
    deckToPlay = rebuildDecksAndPipelineSync(targetSrc, resumePos);
  } else {
    deckToPlay.playbackRate = playbackRate;
    deckToPlay.volume = masterVolume;
    deckToPlay.muted = false;
    if (typeof deckToPlay.setSinkId === "function" && deckToPlay.sinkId) {
      try { deckToPlay.setSinkId("").catch(() => {}); } catch {}
    }
    if (needRouteReset && targetSrc) {
      prepareDeckSource(deckToPlay, targetSrc);
      try { deckToPlay.load(); } catch {}
      if (resumePos > 0.5) {
        deckToPlay.addEventListener("loadedmetadata", () => {
          try { deckToPlay.currentTime = resumePos; } catch {}
        }, { once: true });
        try { deckToPlay.currentTime = resumePos; } catch {}
      }
    }
  }

  try {
    if (typeof navigator !== "undefined" && "audioSession" in navigator) {
      try { navigator.audioSession.type = "playback"; } catch {}
    }
    const playPromise = deckToPlay.play();
    if (playPromise !== undefined) {
      playPromise.then(() => {
        interruptedTrack = null;
        interruptedPosition = 0;
        if (resumePos > 0.5 && Math.abs((deckToPlay.currentTime || 0) - resumePos) > 2.5) {
          try { deckToPlay.currentTime = resumePos; } catch {}
        }
        if (isDspActive() && !isTV && !wasInterruptedBySystem) {
          unlockAudioContext(false).catch(() => {});
        }
        resetPlaybackHealthSnapshot();
        updateMediaSession(currentSong);
        updateUI();
      }).catch(() => {
        // Stay cleanly paused if OS still holds telephony call focus — never attach full-screen tap hijacks
        wasInterruptedBySystem = true;
        needsSinkResetAfterCall = true;
        isBuffering = false;
        clearStallWatchdog();
        updateUI();
      });
    }
  } catch {
    wasInterruptedBySystem = true;
    needsSinkResetAfterCall = true;
    isBuffering = false;
    clearStallWatchdog();
  }

  // If song wasn't in memory blob cache sync, asynchronously upgrade if stored offline
  if (targetSrc && !targetSrc.startsWith("blob:") && isSongStoredOffline(currentSong)) {
    const resumingSong = currentSong;
    getOfflineAudioBlobUrl(resumingSong).then((blobUrl) => {
      if (blobUrl && !wasInterruptedBySystem && !userPaused && activeDeck.src !== blobUrl && (currentSong?.id || currentSong?.link) === (resumingSong.id || resumingSong.link)) {
        const curTime = activeDeck.currentTime || resumePos || 0;
        const wasPlaying = !activeDeck.paused;
        prepareDeckSource(activeDeck, blobUrl);
        if (curTime > 0.5) {
          activeDeck.addEventListener("loadedmetadata", () => {
            try { activeDeck.currentTime = curTime; } catch {}
          }, { once: true });
        }
        if (wasPlaying && !wasInterruptedBySystem) activeDeck.play().catch(() => {});
      }
    }).catch(() => {});
  }

  isResumingFromInterruption = false;
}

// ─── PERSISTENT DUAL-DECK AUDIO EVENT BINDINGS ─────────────────────
function bindDeckEvents(deck) {
  deck.addEventListener("loadstart", () => {
    if (deck._disposed) return;
    if (deck === activeDeck && !wasInterruptedBySystem) {
      isBuffering = true;
      updateUI();
    }
  });

  deck.addEventListener("loadedmetadata", () => {
    if (deck._disposed || deck !== activeDeck) return;
    updateProgress();
    if (currentSong) updateMediaSession(currentSong);
    else updatePositionState(true);
  });

  deck.addEventListener("durationchange", () => {
    if (deck._disposed || deck !== activeDeck) return;
    updateProgress();
    updatePositionState(true);
  });

  deck.addEventListener("ratechange", () => {
    if (deck._disposed || deck !== activeDeck) return;
    updatePositionState(true);
  });

  deck.addEventListener("waiting", () => {
    if (deck._disposed) return;
    if (deck === activeDeck && !wasInterruptedBySystem && !userPaused && !deck.paused) {
      const bufferedAhead = getBufferedAhead(deck);
      if (bufferedAhead >= 2.5) {
        // Plenty of audio buffered in RAM: stall is OS Telephony/Bluetooth HFP blocking sink.
        // Wait 450ms so Chrome's native AudioFocus pause arrives first (preserving OS auto-resume).
        if (Date.now() - lastDeviceChangeAt < 4000 && !pendingRoutePauseTimer) {
          const startPos = deck.currentTime || 0;
          pendingRoutePauseTimer = setTimeout(() => {
            pendingRoutePauseTimer = null;
            if (deck === activeDeck && !wasInterruptedBySystem && !userPaused && !deck.paused &&
                Math.abs((deck.currentTime || 0) - startPos) < 0.05 && getBufferedAhead(deck) >= 2.5) {
              handleSystemInterruption(deck.currentTime || 0, false);
            }
          }, 450);
        }
        return;
      }
      isBuffering = true;
      updateUI();
      startCushionBuffering(deck);
      startStallWatchdog();
    }
  });

  deck.addEventListener("stalled", () => {
    if (deck._disposed) return;
    if (deck === activeDeck && !wasInterruptedBySystem && !userPaused && !deck.paused) {
      const bufferedAhead = getBufferedAhead(deck);
      if (bufferedAhead >= 2.5) {
        if (Date.now() - lastDeviceChangeAt < 4000 && !pendingRoutePauseTimer) {
          const startPos = deck.currentTime || 0;
          pendingRoutePauseTimer = setTimeout(() => {
            pendingRoutePauseTimer = null;
            if (deck === activeDeck && !wasInterruptedBySystem && !userPaused && !deck.paused &&
                Math.abs((deck.currentTime || 0) - startPos) < 0.05 && getBufferedAhead(deck) >= 2.5) {
              handleSystemInterruption(deck.currentTime || 0, false);
            }
          }, 450);
        }
        return;
      }
      isBuffering = true;
      updateUI();
      startCushionBuffering(deck);
      startStallWatchdog();
    }
  });

  deck.addEventListener("canplay", () => {
    if (deck._disposed) return;
    if (deck === activeDeck) {
      clearStallWatchdog();
      isBuffering = false;
      updateUI();
    }
  });

  deck.addEventListener("canplaythrough", () => {
    if (deck._disposed) return;
    if (deck === activeDeck) {
      stopCushionBuffering();
      isBuffering = false;
      clearStallWatchdog();
      updateUI();
    }
  });

  deck.addEventListener("playing", () => {
    if (deck._disposed) return;
    if (deck === activeDeck) {
      clearTimeout(pendingRoutePauseTimer);
      pendingRoutePauseTimer = null;
      clearTimeout(audioCtxSuspendTimer);
      audioCtxSuspendTimer = null;

      deck.muted = false;
      if (!isTransitioning) {
        deck.volume = masterVolume;
      }

      const resumedFromOSFocus = !isRebuildingPipeline && (wasInterruptedBySystem || needsSinkResetAfterCall || routeChangedDuringInterruption);
      const shouldRebindRoute = resumedFromOSFocus && (needsSinkResetAfterCall || routeChangedDuringInterruption || !!audioCtx || !!sourceA || !!sourceB || !!deck._hasMediaSource);

      wasInterruptedBySystem = false;
      interruptedTrack = null;
      attemptedPostCallWakeResume = false;
      lastResumeTimestamp = Date.now();
      clearTimeout(resumeDebounceTimer);
      advancingTrack = false;
      isBuffering = false;
      stopCushionBuffering();
      clearStallWatchdog();
      userPaused = false;
      playSessionStart = Date.now();
      startPlaybackHealthMonitor();
      acquireWakeLock();
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
      updatePositionState(true);
      updateUI();

      // Wake any suspended AudioContext immediately so audio isn't silent prior to route settle
      if (audioCtx && (audioCtx.state === "suspended" || audioCtx.state === "interrupted")) {
        try { audioCtx.resume().catch(() => {}); } catch {}
      }

      // If Android OS auto-resumed via AUDIOFOCUS_GAIN after a call/BT route change,
      // wait 950ms for Bluetooth HFP -> A2DP handshake then rebind sink without dropping session.
      if (shouldRebindRoute) {
        pendingPostCallRebind = true;
        rebindPlayingAudioRoute(950, "post-call");
      } else {
        needsSinkResetAfterCall = false;
        routeChangedDuringInterruption = false;
        pendingPostCallRebind = false;
        if (!isRebuildingPipeline && isDspActive() && !isTV) {
          unlockAudioContext(false).catch(() => {});
        }
      }
    }
  });

  deck.addEventListener("pause", () => {
    if (deck._disposed) return;
    if (deck === activeDeck) {
      stopPlaybackHealthMonitor();
      if (!userPaused && currentSong && !deck.ended && !isRebuildingPipeline) {
        // Paused natively by OS AudioFocus (phone call / telephony focus loss):
        // Record interruption without calling activeDeck.pause() so Chrome auto-resumes on AUDIOFOCUS_GAIN.
        handleSystemInterruption(deck.currentTime || 0, true);
        return;
      }

      if (userPaused) {
        wasInterruptedBySystem = false;
        interruptedTrack = null;
        clearTimeout(resumeDebounceTimer);
        advancingTrack = false;
      }
      clearStallWatchdog();
      capturePlaySeconds();
      if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
      updatePositionState(true);
      updateUI();
      if (userPaused) releaseWakeLock();
    }
  });

  deck.addEventListener("seeking", () => {
    if (deck._disposed) return;
    if (deck === activeDeck) {
      isBuffering = true;
      updateUI();
    }
  });

  deck.addEventListener("seeked", () => {
    if (deck._disposed) return;
    if (deck === activeDeck) {
      isBuffering = false;
      resetPlaybackHealthSnapshot();
      updatePositionState(true);
      updateUI();
    }
  });

  deck.addEventListener("progress", () => {
    if (deck._disposed) return;
    if (deck === activeDeck && deck.buffered.length > 0) {
      clearStallWatchdog();
    }
  });

  deck.addEventListener("timeupdate", () => {
    if (deck._disposed || deck !== activeDeck) return;
    updateProgress();
    updatePositionState(false);

    if (crossfadeSeconds === -1 || wasInterruptedBySystem || userPaused) {
      // Crossfade/gapless disabled or playback interrupted/paused — do not pre-arm or transition
      return;
    }

    // Auto-advance / Studio crossfade check
    const dur = deck.duration;
    const cur = deck.currentTime;

    // Arm standby deck ONLY after active song has a healthy buffer (or approaching transition zone)
    // so 100% of startup bandwidth goes to the currently playing track on slow connections.
    const activeAhead = getBufferedAhead(deck);
    const readyToPreloadNext =
      (Number.isFinite(dur) && cur > 3 && dur - cur <= (isSlowNetwork() ? 22 : 45)) ||
      (!isSlowNetwork() && activeAhead >= 20);
    if (readyToPreloadNext && (!standbySong || !standbyDeck.src || standbyDeck.src.startsWith("data:"))) {
      armStandbyDeck();
    }

    if (playSessionStart > 0 && !hasRecordedStat) {
      const currentSessionSec = (Date.now() - playSessionStart) / 1000;
      if (accumulatedPlaySec + currentSessionSec >= STATS_MIN_PLAY_SECONDS) {
        flushStatsToFirebase();
      }
    }

    if (Number.isFinite(dur) && dur > 10 && !isTransitioning && !userPaused && !wasInterruptedBySystem && !advancingTrack) {
      if (repeatMode === "one") {
        if (dur - cur <= 0.25) {
          deck.currentTime = 0;
        }
        return;
      }
      if (repeatMode === "off" && !sectionAdvancer && currentIndex >= playlist.length - 1) {
        return; // Play to the very end of last song if repeat is off and no section advancer
      }

      // Honor user's full crossfade slider (up to 20s), safely capped at 35% of very short tracks
      const fadeSec = crossfadeSeconds > 0 ? Math.min(crossfadeSeconds, Math.floor(dur * 0.35), 20) : 0;
      const remaining = dur - cur;
      const songKey = currentSong?.id || currentSong?.link;

      // Pre-warm standby audio buffer near end of track without competing with active playback
      if (remaining <= Math.max(fadeSec + 10, 20) && standbyDeck.preload !== "auto") {
        standbyDeck.preload = "auto";
      }

      // ── APPLE MUSIC EQUAL-POWER CROSSFADE TRIGGER (foreground only) ──
      // While screen is locked (document.hidden / isAppHidden), let the current song play cleanly
      // to completion and advance on the SAME live activeDeck via 'ended' so Android 17 never mutes audio.
      if (!document.hidden && !isAppHidden && fadeSec >= 1.0 && remaining <= fadeSec && cur >= (dur * 0.5) && remaining > 0.05) {
        if (transitionTriggeredForSongId !== songKey) {
          transitionTriggeredForSongId = songKey;
          triggerDeckTransition(fadeSec);
        }
      }
      // ── GAPLESS PLAYBACK TRIGGER (0s) ──
      else if (fadeSec === 0 && remaining <= 0.15 && cur >= (dur * 0.95) && remaining > 0) {
        if (transitionTriggeredForSongId !== songKey) {
          transitionTriggeredForSongId = songKey;
          triggerDeckTransition(0);
        }
      }

      // High-resolution end-approaching ticker for gapless:
      // When 1.5 seconds remain, poll every 20ms so we never miss the exact track boundary
      if (fadeSec === 0 && remaining <= 1.5 && cur >= (dur * 0.95) && remaining > 0.15 && !endApproachingTicker && !isTransitioning) {
        endApproachingTicker = setInterval(() => {
          if (!activeDeck || activeDeck.paused || isTransitioning || isAppHidden || wasInterruptedBySystem || userPaused) {
            clearInterval(endApproachingTicker);
            endApproachingTicker = null;
            return;
          }
          const d = activeDeck.duration;
          const c = activeDeck.currentTime;
          if (Number.isFinite(d) && d > 0) {
            const rem = d - c;
            if (rem <= 0.15 && rem > 0 && c >= (d * 0.95)) {
              clearInterval(endApproachingTicker);
              endApproachingTicker = null;
              const key = currentSong?.id || currentSong?.link;
              if (transitionTriggeredForSongId !== key) {
                transitionTriggeredForSongId = key;
                triggerDeckTransition(0);
              }
            }
          }
        }, 20);
      }
    }
  });

  deck.addEventListener("ended", () => {
    if (deck._disposed || deck !== activeDeck) return;

    if (crossfadeTimer) {
      clearInterval(crossfadeTimer);
      crossfadeTimer = null;
    }
    if (endApproachingTicker) {
      clearInterval(endApproachingTicker);
      endApproachingTicker = null;
    }
    if (isTransitioning) {
      finalizeTransitionImmediately();
      return;
    }

    if (wasInterruptedBySystem || userPaused) {
      clearStallWatchdog();
      isBuffering = false;
      advancingTrack = false;
      updateUI();
      return;
    }

    // Guard against premature network stream truncation
    const dur = deck.duration;
    const cur = deck.currentTime;
    const isPremature = Number.isFinite(dur) && dur > 10 && cur < (dur - 4.0);
    if (isPremature && !userPaused && !wasInterruptedBySystem) {
      deck.load();
      try { deck.currentTime = cur; } catch {}
      deck.play().catch(() => {});
      return;
    }

    advancingTrack = false;
    transitioningTargetSong = null;
    transitioningTargetIndex = null;

    flushStatsToFirebase();
    isBuffering = false;
    clearStallWatchdog();

    if (repeatMode === "one") {
      deck.currentTime = 0;
      deck.play().catch(() => {});
      return;
    }

    // GAPLESS BACKUP: Only swap to standbyDeck when screen is ON (foreground).
    // When screen is locked (Android 17), reuse the exact same live activeDeck via player.next(true)
    // so earbuds/speaker keep playing audibly without needing to unlock the screen.
    if (!document.hidden && !isAppHidden && standbySong && standbyDeck.src && standbyDeck.readyState >= 2) {
      finalizeTransition(activeDeck, standbyDeck, standbySong, standbyIndex, transitioningTargetPlaylist, transitioningTargetGenre, standbyIsUserQueue);
      return;
    }

    // Standard advance (same-deck handoff while locked)
    player.next(true);
  });

  deck.addEventListener("error", async () => {
    if (deck._disposed) return;

    // Opportunistic CORS Fallback
    if (deck.hasAttribute("crossOrigin") || deck.crossOrigin) {
      deck._corsDisabled = true;
      deck.removeAttribute("crossOrigin");
      deck.crossOrigin = null;
      const retrySrc = deck.src;
      if (retrySrc) {
        corsBypassedUrls.add(retrySrc);
        if (deck._hasMediaSource && !userPaused && !wasInterruptedBySystem) {
          if (deck === activeDeck) {
            const cur = deck.currentTime || 0;
            const fresh = rebuildDecksAndPipelineSync(retrySrc, cur);
            fresh.play().catch(() => {});
            return;
          }
          if (isTransitioning && deck === standbyDeck) {
            cancelAnyTransition();
            const fresh = rebuildDecksAndPipelineSync(retrySrc, 0);
            fresh.play().catch(() => {});
            return;
          }
        }
        deck.load();
        if (deck === activeDeck && !userPaused && !wasInterruptedBySystem) {
          deck.play().catch(() => {});
        }
        return;
      }
    }

    if (deck !== activeDeck) return;
    advancingTrack = false;
    isTransitioning = false;
    isBuffering = false;
    clearStallWatchdog();

    // Never retry network/blob playback while interrupted by a phone call or paused by user
    if (wasInterruptedBySystem || userPaused) {
      updateUI();
      return;
    }

    // Offline storage recovery: If server fails, check if we have a locally downloaded offline blob
    if (currentSong) {
      try {
        const offlineUrl = await getOfflineAudioBlobUrl(currentSong);
        if (wasInterruptedBySystem || userPaused) return;
        if (offlineUrl && deck.src !== offlineUrl) {
          deck.removeAttribute("crossOrigin");
          deck.crossOrigin = null;
          deck.src = offlineUrl;
          deck.load();
          if (!userPaused && !wasInterruptedBySystem) {
            deck.play().catch(() => {});
          }
          player.showToast(`📱 Playing "${currentSong.title}" from offline storage`, 2500);
          updateUI();
          return;
        }
      } catch {}
    }

    // Transient network glitch retry (up to 2 automatic retries on slow connections)
    if (streamRetryCount < 2 && currentSong && !userPaused && !wasInterruptedBySystem) {
      streamRetryCount++;
      player.showToast("🔄 Re-connecting audio stream...", 2000);
      clearTimeout(streamRetryTimer);
      streamRetryTimer = setTimeout(() => {
        streamRetryTimer = null;
        if (!userPaused && !wasInterruptedBySystem && currentSong && deck === activeDeck && !deck._disposed) {
          deck.load();
          deck.play().catch(() => {});
        }
      }, 1000);
      return;
    }

    deck.pause();
    player.showToast(`⚠️ Network stream stalled. Tap play to resume "${currentSong?.title || "track"}".`, 3500);
    updateUI();
    // NEVER auto-advance on error — stays on current track without skipping
  });
}

// Bind events to both hardware audio channels
bindDeckEvents(deckA);
bindDeckEvents(deckB);

// Initial volume calibration
deckA.volume = masterVolume;
deckB.volume = masterVolume;
if (volumeSlider) volumeSlider.value = Math.round(masterVolume * 100);

// ─── EXPORTED PLAYER API ──────────────────────────────────────────
export const player = {
  subscribe(fn) {
    stateListeners.add(fn);
    return () => stateListeners.delete(fn);
  },

  getState() {
    return {
      currentSong,
      isPlaying: isNativeApp ? nativeState.isPlaying : !activeDeck.paused,
      isBuffering: isNativeApp ? nativeState.isBuffering : isBuffering,
      currentTime: isNativeApp ? nativeState.currentTime : (activeDeck.currentTime || 0),
      duration: isNativeApp ? nativeState.duration : (activeDeck.duration || 0),
      playlist,
      currentIndex,
      userQueue: [...userQueue],
      repeatMode,
      isShuffle,
      volume: masterVolume,
      volumeBoostPercent,
      crossfadeSeconds,
      playbackRate
    };
  },

  setPlaylist(songs, startIndex = 0) {
    originalList = [...songs];
    if (isShuffle) {
      playlist = player.shuffleArray([...songs]);
      currentIndex = playlist.findIndex((s) => (s.id || s.link) === (songs[startIndex]?.id || songs[startIndex]?.link));
      if (currentIndex < 0) currentIndex = 0;
    } else {
      playlist = [...songs];
      currentIndex = startIndex;
    }
  },

  addToQueue(song) {
    if (!song || !song.link) return 0;
    const cleanSong = { ...song };
    userQueue.push(cleanSong);
    armStandbyDeck();
    emitStateChange();
    updateUI();
    return userQueue.length;
  },

  removeFromQueue(index) {
    if (!playlist || index < 0 || index >= playlist.length) return;
    playlist.splice(index, 1);
    originalList.splice(index, 1);
    if (currentIndex >= playlist.length) {
      currentIndex = Math.max(0, playlist.length - 1);
    } else if (index < currentIndex) {
      currentIndex = Math.max(0, currentIndex - 1);
    }
    armStandbyDeck();
    emitStateChange();
    updateUI();
  },

  removeFromUserQueue(index) {
    if (index >= 0 && index < userQueue.length) {
      userQueue.splice(index, 1);
      armStandbyDeck();
      emitStateChange();
      updateUI();
    }
  },

  getUserQueue() {
    return [...userQueue];
  },

  prefetchAudioStream(link) {
    // Handled natively by armStandbyDeck()
  },

  async checkAndRefreshStaleOfflineTrack(song) {
    if (!song || !song.link || !navigator.onLine) return;
    const cleanUrl = normalizeUrl(song.link).split("?")[0];
    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);
      const headRes = await fetch(cleanUrl, {
        method: "HEAD",
        cache: "no-cache",
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      if (!headRes.ok) return;

      const serverSize = parseInt(headRes.headers.get("content-length"), 10);
      if (!serverSize || isNaN(serverSize)) return;

      const localBlob = await getTrackBlobFromStorage(song.link);
      if (!localBlob) return;

      if (Math.abs(serverSize - localBlob.size) > 1024) {
        player.showToast(`🔄 Updating to latest version of "${song.title}"...`, 3000);

        const getRes = await fetch(cleanUrl, { cache: "reload" });
        if (getRes.ok) {
          const freshBlob = await getRes.blob();
          if (freshBlob && freshBlob.size > 10240) {
            await saveTrackToStorage(song, freshBlob);
            const newBlobUrl = URL.createObjectURL(freshBlob);

            if (currentSong && (currentSong.id || currentSong.link) === (song.id || song.link)) {
              const curTime = activeDeck.currentTime || 0;
              const wasPlaying = !activeDeck.paused && !wasInterruptedBySystem && !userPaused;
              activeDeck.src = newBlobUrl;
              if (curTime > 0 && curTime < (activeDeck.duration || 9999)) {
                activeDeck.currentTime = curTime;
              }
              if (wasPlaying) activeDeck.play().catch(() => {});
            }

            player.showToast(`✨ "${song.title}" updated to latest version!`, 3500);
          }
        }
      }
    } catch {}
  },

  playSong(song, playlistContext = null, index = null, isDirectSelection = false) {
    if (!song || !song.link) return;

    // If this song was in userQueue, remove it from the priority queue
    const qIdx = userQueue.findIndex((s) => (s.id || s.link) === (song.id || song.link));
    if (qIdx >= 0) {
      userQueue.splice(qIdx, 1);
    }

    const needPostCallReset = wasInterruptedBySystem || needsSinkResetAfterCall || routeChangedDuringInterruption;
    wasInterruptedBySystem = false;
    needsSinkResetAfterCall = false;
    routeChangedDuringInterruption = false;
    pendingPostCallRebind = false;
    attemptedPostCallWakeResume = false;
    interruptedTrack = null;
    interruptedPosition = 0;
    clearTimeout(resumeDebounceTimer);
    clearTimeout(rebindRouteTimer);
    clearStallWatchdog();

    if (needPostCallReset) {
      rebuildDecksAndPipelineSync("", 0);
    }

    unlockBothDecks();

    const requestGeneration = ++playbackGeneration;

    if (playlistContext) {
      if (index !== null) {
        player.setPlaylist(playlistContext, index);
      } else {
        const found = playlistContext.findIndex((s) => (s.id || s.link) === (song.id || song.link));
        player.setPlaylist(playlistContext, found >= 0 ? found : 0);
      }
    } else if (index !== null) {
      currentIndex = index;
    }

    if (isNativeApp) {
      const qList = playlist.length ? playlist : [song];
      const safeIdx = clamp(currentIndex, 0, Math.max(0, qList.length - 1));
      const payload = qList.map((t) => ({
        id: t.id || t.link,
        title: t.title || "MusicsAura Track",
        artist: t.artist || "MusicsAura",
        genre: t.genre || "hindi",
        link: normalizeUrl(t.link),
        thumbnail: t.thumbnail || ""
      }));
      currentSong = qList[safeIdx] || song;
      userPaused = false;
      isBuffering = true;
      nativeState.isBuffering = true;
      nativeState.currentTime = 0;
      nativeBridge.setQueueAndPlay(JSON.stringify(payload), safeIdx, true);
      nativeBridge.setRepeatMode(repeatMode);
      nativeBridge.setShuffle(isShuffle);
      nativeBridge.setVolume(masterVolume);
      nativeBridge.setPlaybackSpeed(playbackRate);
      updateUI();
      flushStatsToFirebase().catch(() => {});
      hasRecordedStat = false;
      accumulatedPlaySec = 0;
      playSessionStart = Date.now();
      return;
    }

    // Apple Music Equal-Power DJ Crossfade Transition on song selection when already playing in foreground
    const canCrossfadeOnSelect = !isTV && !document.hidden && !isAppHidden && !needPostCallReset && crossfadeSeconds > 0 && !activeDeck.paused && activeDeck.currentTime > 0.8;
    if (canCrossfadeOnSelect) {
      const mixDuration = Math.min(crossfadeSeconds, 2.0);
      triggerDeckTransition(mixDuration, song, currentIndex, playlistContext);
      return;
    }

    // Direct playback initiation: cancel any running crossfade timer immediately
    cancelAnyTransition();

    currentSong = song;
    userPaused = false;
    lastResumeTimestamp = Date.now();
    prewarmedTrackUrl = null;
    transitionTriggeredForSongId = null; // CRITICAL: Reset for the new song!
    streamRetryCount = 0;
    if (endApproachingTicker) {
      clearInterval(endApproachingTicker);
      endApproachingTicker = null;
    }

    // Fast synchronous source resolution: preserves mobile user gesture activation for line-speed playback
    const src = resolveAudioSourceSync(song);
    prepareDeckSource(activeDeck, src);

    // Asynchronous offline blob verification: If the track is stored in downloads, swap to verified local blob
    if (!src.startsWith("blob:") && isSongStoredOffline(song)) {
      getOfflineAudioBlobUrl(song).then((blobUrl) => {
        if (blobUrl && !wasInterruptedBySystem && !userPaused && activeDeck.src !== blobUrl && (currentSong?.id || currentSong?.link) === (song.id || song.link)) {
          const curTime = activeDeck.currentTime || 0;
          const wasPlaying = !activeDeck.paused;
          prepareDeckSource(activeDeck, blobUrl);
          if (curTime > 0) activeDeck.currentTime = curTime;
          if ((wasPlaying || !userPaused) && !wasInterruptedBySystem) {
            activeDeck.play().catch(() => {});
          }
        }
      });
    }

    // Standby deck will arm lazily 35s before song ends (in timeupdate), saving 100% bandwidth for active song

    // Only reset currentTime if not already at 0 (avoids aborting/restarting initial HTTP Range fetch on slow networks)
    if (activeDeck.currentTime > 0.05) {
      try { activeDeck.currentTime = 0; } catch {}
    }
    activeDeck.addEventListener("loadedmetadata", () => {
      if (activeDeck.currentTime > 0.5) {
        try { activeDeck.currentTime = 0; } catch {}
      }
    }, { once: true });

    activeDeck.playbackRate = playbackRate;
    activeDeck.muted = false;
    activeDeck.volume = masterVolume;

    try {
      isStartingPlayback = true;
      const playPromise = activeDeck.play();
      if (playPromise !== undefined) {
        playPromise.then(() => {
          isStartingPlayback = false;
          isBuffering = false;
          if (activeDeck.currentTime > 1.5) {
            try { activeDeck.currentTime = 0; } catch {}
          }
          updateUI();
        }).catch((err) => {
          isStartingPlayback = false;
          // Expected browser behavior: play request was superseded by pause or track switch
          if (err && err.name === "AbortError") {
            return;
          }
          isBuffering = false;
          updateUI();
        });
      }
    } catch {
      isStartingPlayback = false;
      isBuffering = false;
      updateUI();
    }

    // Defer standby pre-arm until activeDeck has buffered ahead (saves 100% startup bandwidth on slow networks)
    if (!isTV && crossfadeSeconds !== -1) {
      setTimeout(() => {
        if (!wasInterruptedBySystem && !userPaused && currentSong && !isTransitioning) {
          const bufferedAhead = getBufferedAhead(activeDeck);
          const dur = activeDeck.duration;
          const cur = activeDeck.currentTime || 0;
          if (!isSlowNetwork() && (bufferedAhead >= 15 || (Number.isFinite(dur) && dur - cur <= 40))) {
            armStandbyDeck();
          }
        }
      }, isSlowNetwork() ? 12000 : 4000);
    }

    updateMediaSession(song);
    updateUI();

    flushStatsToFirebase().catch(() => {});
    hasRecordedStat    = false;
    accumulatedPlaySec = 0;
    playSessionStart   = Date.now();
  },

  async play() {
    if (isNativeApp) {
      if (!currentSong && playlist.length > 0) {
        return player.playSong(playlist[currentIndex], playlist, currentIndex, true);
      }
      userPaused = false;
      nativeBridge.play();
      updateUI();
      return;
    }
    if (wasInterruptedBySystem || needsSinkResetAfterCall || routeChangedDuringInterruption) {
      userPaused = false;
      return resumeAfterInterruption();
    }
    if (isDspActive()) {
      await unlockBothDecks();
    }
    if (!currentSong) {
      if (userQueue.length > 0) {
        const queuedSong = userQueue.shift();
        return player.playSong(queuedSong, null, 0, true);
      }
      if (playlist.length > 0) {
        return player.playSong(playlist[currentIndex]);
      }
      return;
    }
    // If current track is finished and not repeatMode 'one', advance to next track
    if ((activeDeck.ended || (activeDeck.duration > 0 && activeDeck.currentTime >= activeDeck.duration - 0.5)) && repeatMode !== "one") {
      return player.next(true);
    }
    userPaused = false;
    wasInterruptedBySystem = false;
    needsSinkResetAfterCall = false;
    routeChangedDuringInterruption = false;
    activeDeck.muted = false;
    activeDeck.volume = masterVolume;
    lastResumeTimestamp = Date.now();

    // If audio element has no source or encountered an error, recover pipeline before playing
    if (!activeDeck.src || activeDeck.error) {
      recoverAudioPipeline(activeDeck).then(() => {
        if (!wasInterruptedBySystem && !userPaused) {
          activeDeck.play().catch(() => {});
        }
        updateUI();
      });
      return;
    }

    try {
      const p = activeDeck.play();
      if (p !== undefined) p.catch(() => {});
    } catch {}
    updateUI();
  },

  pause() {
    if (isNativeApp) {
      userPaused = true;
      nativeBridge.pause();
      updateUI();
      return;
    }
    userPaused = true;
    wasInterruptedBySystem = false;
    interruptedTrack = null;
    interruptedPosition = 0;
    if (pendingPostCallRebind || rebindRouteTimer) {
      needsSinkResetAfterCall = true;
    }
    pendingPostCallRebind = false;
    attemptedPostCallWakeResume = false;
    rebindGeneration++;
    clearTimeout(resumeDebounceTimer);
    clearTimeout(rebindRouteTimer);
    rebindRouteTimer = null;
    clearTimeout(pendingRoutePauseTimer);
    pendingRoutePauseTimer = null;
    clearTimeout(audioCtxSuspendTimer);
    audioCtxSuspendTimer = null;
    clearStallWatchdog();
    stopPlaybackHealthMonitor();
    stopCushionBuffering();
    cancelAnyTransition();
    activeDeck.pause();
    activeDeck.muted = false;
    try { standbyDeck.pause(); standbyDeck.muted = false; } catch {}
    activeDeck.volume = masterVolume;
    if (audioCtx && audioCtx.state === "running") {
      try { audioCtx.suspend().catch(() => {}); } catch {}
    }
    updateUI();
  },

  togglePlay() {
    if (isNativeApp) {
      if (nativeState.isPlaying) player.pause();
      else player.play();
      return;
    }
    if (activeDeck.paused) {
      player.play();
    } else {
      player.pause();
    }
  },

  next(isAuto = false) {
    if (isNativeApp) {
      nativeBridge.next();
      return;
    }
    if (!playlist.length && !userQueue.length) return;
    if (!isAuto) {
      userPaused = false;
      wasInterruptedBySystem = false;
    }

    if (repeatMode === "off" && !sectionAdvancer && currentIndex >= playlist.length - 1 && userQueue.length === 0 && isAuto) {
      player.pause();
      advancingTrack = false;
      return;
    }

    const candidate = getNextTrackCandidate();
    if (!candidate || !candidate.song) return;

    const canFade = !document.hidden && !isAppHidden && !needsSinkResetAfterCall && !routeChangedDuringInterruption && !activeDeck.paused && activeDeck.currentTime > 1.0 && crossfadeSeconds > 0 && !isTransitioning;

    if (candidate.isUserQueue) {
      const queuedSong = userQueue.shift();
      if (canFade) {
        triggerDeckTransition(Math.min(crossfadeSeconds, 2.5), queuedSong, currentIndex, null, null, true);
      } else {
        player.playSong(queuedSong, null, currentIndex);
      }
      return;
    }

    const nextSong = candidate.song;
    const nextIdx = candidate.index;
    const nextPlaylist = candidate.nextPlaylist || null;

    if (canFade) {
      triggerDeckTransition(Math.min(crossfadeSeconds, 2.5), nextSong, nextIdx, nextPlaylist, candidate.nextGenre);
    } else {
      if (nextPlaylist && Array.isArray(nextPlaylist) && nextPlaylist.length > 0) {
        player.setPlaylist(nextPlaylist, nextIdx);
      }
      if (candidate.nextGenre && typeof onSectionChangeHandler === "function") {
        try { onSectionChangeHandler(candidate.nextGenre); } catch {}
      }
      player.playSong(nextSong, nextPlaylist, nextIdx);
    }
  },

  prev() {
    if (isNativeApp) {
      nativeBridge.prev();
      return;
    }
    userPaused = false;
    if (activeDeck.currentTime > 3.5) {
      activeDeck.currentTime = 0;
      updateProgress();
      updatePositionState(true);
      return;
    }
    if (!playlist.length) return;
    const prevIdx = (currentIndex - 1 + playlist.length) % playlist.length;
    player.playSong(playlist[prevIdx], null, prevIdx);
  },

  seek(seconds) {
    if (isNativeApp) {
      const dur = nativeState.duration || 0;
      const clamped = dur > 0 ? clamp(seconds, 0, dur) : Math.max(0, seconds);
      nativeBridge.seek(clamped);
      nativeState.currentTime = clamped;
      updateProgress();
      return;
    }
    if (!Number.isFinite(activeDeck.duration) || activeDeck.duration <= 0) return;
    cancelAnyTransition();
    activeDeck.volume = masterVolume;

    const wasPlaying = !activeDeck.paused && !userPaused && !wasInterruptedBySystem;
    const clamped = clamp(seconds, 0, activeDeck.duration);

    isBuffering = true;
    updateUI();

    activeDeck.currentTime = clamped;
    updateProgress();
    updatePositionState(true);

    if ((wasPlaying || !userPaused) && !wasInterruptedBySystem) {
      userPaused = false;
      const playPromise = activeDeck.play();
      if (playPromise !== undefined) {
        playPromise.catch(() => {});
      }
    }
  },

  setVolume(vol) {
    masterVolume = clamp(vol, 0, 1);
    if (isNativeApp) {
      nativeBridge.setVolume(masterVolume);
    }
    if (!isTransitioning) {
      activeDeck.volume = masterVolume;
      standbyDeck.volume = masterVolume;
    }
    localStorage.setItem(VOLUME_STORAGE_KEY, String(masterVolume));
    if (volumeSlider) volumeSlider.value = Math.round(masterVolume * 100);
    if (volumeBtn) {
      const icon = volumeBtn.querySelector(".material-icons");
      if (icon) {
        icon.textContent = masterVolume === 0 ? "volume_off" : masterVolume < 0.5 ? "volume_down" : "volume_up";
      }
    }
  },

  toggleMute() {
    if (masterVolume > 0) {
      activeDeck._prevVol = masterVolume;
      player.setVolume(0);
    } else {
      player.setVolume(activeDeck._prevVol || 1.0);
    }
  },

  setVolumeBoost(percent) {
    const clamped = clamp(parseInt(percent, 10) || 100, 100, 500);
    volumeBoostPercent = clamped;
    localStorage.setItem(BOOST_STORAGE_KEY, String(volumeBoostPercent));

    if ((volumeBoostPercent > 100 || audioCtx) && !wasInterruptedBySystem) {
      unlockAudioContext(true);
    }

    if (boostGainNode && audioCtx) {
      try {
        boostGainNode.gain.setTargetAtTime(volumeBoostPercent / 100, audioCtx.currentTime, 0.03);
      } catch {
        boostGainNode.gain.value = volumeBoostPercent / 100;
      }
    }
    player.showToast(
      volumeBoostPercent === 100
        ? "🔊 Speaker Boost: Normal (100%)"
        : `🚀 Speaker Boost: ${volumeBoostPercent}% (Peak Limiter Protected)`
    );
    emitStateChange();
  },

  getVolumeBoost() {
    return volumeBoostPercent;
  },

  setCrossfade(sec) {
    const parsed = parseFloat(sec);
    if (parsed === -1) {
      crossfadeSeconds = -1;
      localStorage.setItem(CROSSFADE_STORAGE_KEY, "-1");
      player.showToast("🛑 Crossfade & Gapless OFF (Standard Playback)");
    } else {
      crossfadeSeconds = clamp(parsed || 0, 0, 20);
      localStorage.setItem(CROSSFADE_STORAGE_KEY, String(crossfadeSeconds));
      player.showToast(crossfadeSeconds === 0 ? "⚡ Gapless playback active (0s)" : (crossfadeSeconds === 12 ? "🎚️ Crossfade: 12s (Default)" : `🎚️ Crossfade Active: ${crossfadeSeconds}s`));
    }
    armStandbyDeck();
    emitStateChange();
  },

  setPlaybackSpeed(speed) {
    playbackRate = clamp(parseFloat(speed) || 1.0, 0.5, 2.0);
    if (isNativeApp) {
      nativeBridge.setPlaybackSpeed(playbackRate);
    }
    activeDeck.playbackRate = playbackRate;
    standbyDeck.playbackRate = playbackRate;
    localStorage.setItem(SPEED_STORAGE_KEY, String(playbackRate));
    player.showToast(`⏩ Playback speed: ${playbackRate}x`);
  },

  setEqualizerPreset(presetName) {
    localStorage.setItem(EQ_PRESET_KEY, presetName);
    customEqActive = presetName.toLowerCase() !== "flat";
    if (customEqActive) {
      customEqGains = { subBass: 0, bass: 0, mid: 0, presence: 0, treble: 0 };
    }

    if ((isDspActive() || audioCtx) && !wasInterruptedBySystem) {
      unlockAudioContext(true);
    }

    if (subBassFilter && bassFilter && midFilter && presenceFilter && trebleFilter) {
      applyPresetGains(presetName);
    }

    switch (presetName.toLowerCase()) {
      case "bass":
        player.showToast("🔥 Bass Boost Active (+11dB Sub-Bass)");
        break;
      case "vocal":
        player.showToast("🎤 Vocal Focus Active");
        break;
      case "acoustic":
        player.showToast("🎸 Acoustic Warmth Active");
        break;
      case "electronic":
        player.showToast("🪩 Club / EDM Profile Active");
        break;
      case "rock":
        player.showToast("⚡ Rock & Swag Profile Active");
        break;
      default:
        player.showToast("🎧 Pure Flat Studio Reference");
        break;
    }
  },

  setEqualizerCustom(subBass, bass, mid, presence, treble) {
    customEqGains = {
      subBass: clamp(subBass, -15, 15),
      bass: clamp(bass, -15, 15),
      mid: clamp(mid, -15, 15),
      presence: clamp(presence, -15, 15),
      treble: clamp(treble, -15, 15)
    };
    customEqActive = (
      customEqGains.subBass !== 0 ||
      customEqGains.bass !== 0 ||
      customEqGains.mid !== 0 ||
      customEqGains.presence !== 0 ||
      customEqGains.treble !== 0
    );

    if ((isDspActive() || audioCtx) && !wasInterruptedBySystem) {
      unlockAudioContext(true);
    }
    if (!subBassFilter || !bassFilter || !midFilter || !presenceFilter || !trebleFilter) return;

    subBassFilter.gain.value  = customEqGains.subBass;
    bassFilter.gain.value     = customEqGains.bass;
    midFilter.gain.value      = customEqGains.mid;
    presenceFilter.gain.value = customEqGains.presence;
    trebleFilter.gain.value   = customEqGains.treble;
  },

  cycleRepeat() {
    if (repeatMode === "off") repeatMode = "all";
    else if (repeatMode === "all") repeatMode = "one";
    else repeatMode = "off";

    if (isNativeApp) {
      nativeBridge.setRepeatMode(repeatMode);
    }
    updateUI();
    armStandbyDeck();
    player.showToast(
      repeatMode === "one" ? "🔂 Repeat single track" :
      repeatMode === "all" ? "🔁 Repeat playlist" : "➡️ Repeat off"
    );
  },

  toggleShuffle() {
    isShuffle = !isShuffle;
    if (isShuffle) {
      const current = currentSong;
      playlist = player.shuffleArray([...originalList]);
      if (current) {
        playlist = [current, ...playlist.filter((s) => (s.id || s.link) !== (current.id || current.link))];
        currentIndex = 0;
      }
    } else {
      playlist = [...originalList];
      if (currentSong) {
        currentIndex = playlist.findIndex((s) => (s.id || s.link) === (currentSong.id || currentSong.link));
        if (currentIndex < 0) currentIndex = 0;
      }
    }
    if (isNativeApp) {
      nativeBridge.setShuffle(isShuffle);
    }
    updateUI();
    armStandbyDeck();
    player.showToast(isShuffle ? "🔀 Shuffle mode on" : "➡️ Normal order");
  },

  shuffleArray(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  },

  setSleepTimer(minutes) {
    if (sleepTimerId) {
      clearTimeout(sleepTimerId);
      sleepTimerId = null;
    }

    if (!minutes || minutes <= 0) {
      player.showToast("⏰ Sleep timer cancelled");
      return;
    }

    player.showToast(`⏰ Sleep timer set for ${minutes} minutes`);

    sleepTimerId = setTimeout(() => {
      player.pause();
      sleepTimerId = null;
      player.showToast("🌙 Sleep timer ended playback");
    }, minutes * 60 * 1000);
  },

  showToast(message, duration = 2500) {
    let toast = document.getElementById("toast");
    if (!toast) {
      toast = document.createElement("div");
      toast.id = "toast";
      toast.className = "toast";
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add("visible");
    clearTimeout(toast._timer);
    toast._timer = setTimeout(() => {
      toast.classList.remove("visible");
    }, duration);
  },

  setSectionAdvancer(fn) {
    sectionAdvancer = typeof fn === "function" ? fn : null;
  },

  onSectionChange(fn) {
    onSectionChangeHandler = typeof fn === "function" ? fn : null;
  },

  setTvMode(enabled) {
    isTV = !!enabled;
    if (isTV) {
      deckA.removeAttribute("crossOrigin");
      deckA.crossOrigin = null;
      deckB.removeAttribute("crossOrigin");
      deckB.crossOrigin = null;
      deckB.preload = "none";
    }
  },

  isTVMode() {
    return isTV;
  },

  unlockBothDecks
};

// ─── HARDWARE & BROWSER EVENT BINDINGS ─────────────────────────────
initMediaSession();

["click", "touchend", "pointerdown", "keydown"].forEach((evt) => {
  document.addEventListener(evt, () => {
    unlockBothDecks();
  }, { passive: true });
});

if (playBtnEl)    playBtnEl.onclick    = () => player.togglePlay();
if (prevBtn)      prevBtn.onclick      = () => player.prev();
if (nextBtn)      nextBtn.onclick      = () => player.next();
if (repeatBtnEl)  repeatBtnEl.onclick  = () => player.cycleRepeat();
if (shuffleBtnEl) shuffleBtnEl.onclick = () => player.toggleShuffle();

if (seekBar) {
  seekBar.addEventListener("input", () => {
    isSeeking = true;
    if (Number.isFinite(activeDeck.duration) && activeDeck.duration > 0) {
      const sec = (seekBar.value / 100) * activeDeck.duration;
      if (progressFill)  progressFill.style.width = `${seekBar.value}%`;
      if (currentTimeEl) currentTimeEl.textContent = formatTime(sec);
    }
  });

  seekBar.addEventListener("change", () => {
    isSeeking = false;
    if (Number.isFinite(activeDeck.duration) && activeDeck.duration > 0) {
      const sec = (seekBar.value / 100) * activeDeck.duration;
      player.seek(sec);
    }
  });
}

if (volumeSlider) {
  volumeSlider.addEventListener("input", (e) => {
    player.setVolume(parseFloat(e.target.value) / 100);
  });
}
if (volumeBtn) {
  volumeBtn.addEventListener("click", () => player.toggleMute());
}

function scheduleOneShotWakeResume(delayMs = 350) {
  if (!wasInterruptedBySystem || userPaused || !currentSong || attemptedPostCallWakeResume) return;
  if (Date.now() - interruptedTimestamp < 1800) return;
  attemptedPostCallWakeResume = true;
  clearTimeout(resumeDebounceTimer);
  resumeDebounceTimer = setTimeout(() => {
    resumeDebounceTimer = null;
    if (wasInterruptedBySystem && !userPaused && currentSong && !document.hidden && activeDeck.paused) {
      resumeAfterInterruption();
    }
  }, delayMs);
}

document.addEventListener("visibilitychange", () => {
  isAppHidden = document.hidden;
  if (document.hidden) {
    // Do NOT slam-cut an active crossfade when locking screen; let timeupdate + timer finish smoothly
    if (!activeDeck.paused && "mediaSession" in navigator) {
      if (currentSong) updateMediaSession(currentSong);
      navigator.mediaSession.playbackState = "playing";
      updatePositionState(true);
    }
  } else {
    // When returning to foreground / unlocking screen after a VoIP or long call,
    // allow one clean resume attempt if OS focus wasn't auto-delivered natively
    if (wasInterruptedBySystem && !userPaused && currentSong) {
      scheduleOneShotWakeResume(350);
    } else if (!activeDeck.paused) {
      acquireWakeLock();
      if (isDspActive() && !isTV && (!audioCtx || audioCtx.state !== "running")) {
        unlockAudioContext(false).catch(() => {});
      }
      updateMediaSession(currentSong);
      updateUI();
      updateProgress();
    }
  }
});

window.addEventListener("focus", () => {
  if (wasInterruptedBySystem && !userPaused && currentSong && !document.hidden) {
    scheduleOneShotWakeResume(350);
  } else if (!activeDeck.paused) {
    if (isDspActive() && !isTV && (!audioCtx || audioCtx.state !== "running")) {
      unlockAudioContext(false).catch(() => {});
    }
    updateUI();
  }
});

// OS AudioSession state listener (Chromium / WebKit post-call interruption end notification)
if (typeof navigator !== "undefined" && navigator.audioSession && typeof navigator.audioSession.addEventListener === "function") {
  navigator.audioSession.addEventListener("statechange", () => {
    const st = navigator.audioSession.state;
    if (st && st !== "interrupted" && wasInterruptedBySystem && !userPaused && currentSong && activeDeck.paused) {
      clearTimeout(resumeDebounceTimer);
      resumeDebounceTimer = setTimeout(() => {
        if (wasInterruptedBySystem && !userPaused && currentSong) {
          resumeAfterInterruption();
        }
      }, 300);
    }
  });
}

// Bluetooth Earbuds Connect / Disconnect / Call Profile Switch listener
if (navigator.mediaDevices && typeof navigator.mediaDevices.addEventListener === "function") {
  navigator.mediaDevices.addEventListener("devicechange", () => {
    lastDeviceChangeAt = Date.now();

    // NEVER start/resume audio inside devicechange while interrupted by a call:
    // Switching A2DP -> HFP fires devicechange when calls start/renegotiate, which causes call beeps.
    if (wasInterruptedBySystem || userPaused || !currentSong) {
      if (wasInterruptedBySystem) {
        routeChangedDuringInterruption = true;
        needsSinkResetAfterCall = true;
      }
      return;
    }

    // Whenever active playback experiences a Bluetooth/headset route switch (e.g. delayed HFP -> A2DP),
    // wait 750ms for the profile handshake burst to settle, then rebind output sink cleanly.
    if (!activeDeck.paused && !isRebuildingPipeline) {
      rebindPlayingAudioRoute(750, "devicechange");
    }
  });
}

// Synchronize deletion with active queue & playlist
window.addEventListener("musicsaura:song-deleted", (e) => {
  const p = e.detail;
  if (!p) return;
  const targetLink = (p.link || "").split("?")[0].toLowerCase().trim();
  const targetId = p.id ? String(p.id).trim() : "";
  const targetTitle = (p.title || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();

  const isMatching = (s) => {
    if (!s) return false;
    const sLink = (s.link || "").split("?")[0].toLowerCase().trim();
    if (targetLink && sLink && sLink === targetLink) return true;
    const sId = s.id ? String(s.id).trim() : "";
    if (targetId && sId && sId === targetId) return true;
    const sTitle = (s.title || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();
    if (targetTitle && sTitle && sTitle === targetTitle) return true;
    return false;
  };

  userQueue = userQueue.filter((s) => !isMatching(s));
  playlist = playlist.filter((s) => !isMatching(s));
  emitStateChange();
});