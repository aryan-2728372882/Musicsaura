// scripts/user.js — MusicsAura 3.0 User Profile Controller
import {
  auth, db, provider,
  onAuthStateChanged, signOut, deleteUser, reauthenticateWithPopup, updateProfile,
  doc, getDoc, updateDoc, deleteDoc
} from "./firebase-config.js";

const avatarEl       = document.getElementById("avatar");
const nameEl         = document.getElementById("display-name");
const emailEl        = document.getElementById("email");
const minutesEl      = document.getElementById("minutes");
const songsEl        = document.getElementById("songs");
const newNameEl      = document.getElementById("new-name");
const saveBtnEl      = document.getElementById("save-name");
const favoritesList  = document.getElementById("favorites-list");
const favCountEl     = document.getElementById("fav-count");
const logoutBtn      = document.getElementById("logout");
const deleteAccBtn   = document.getElementById("delete-account");

let currentUid = null;

function sanitizeUrl(url, fallback = "assets/logo.png") {
  const raw = String(url || "").trim();
  if (!raw) return fallback;
  if (raw.startsWith("assets/") || raw.startsWith("/assets/") || raw.startsWith("data:image/")) {
    return raw;
  }
  try {
    const parsed = new URL(raw, location.origin);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
  } catch {}
  return fallback;
}

function escapeHtml(str) {
  return (str || "").toString().replace(/[&<>"']/g, (m) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[m]);
}

async function loadUserStats(uid, initialPhoto = null, setAvatar = null) {
  currentUid = uid;
  try {
    const localStats = JSON.parse(localStorage.getItem("musicsaura_local_stats") || "{}");
    if (minutesEl && localStats.minutesListened) minutesEl.textContent = Math.round(localStats.minutesListened).toLocaleString();
    if (songsEl && localStats.songsPlayed) songsEl.textContent = (localStats.songsPlayed).toLocaleString();

    const snap = await getDoc(doc(db, "users", uid));
    if (snap.exists()) {
      const d = snap.data();
      if (minutesEl) minutesEl.textContent = Math.round(d.minutesListened || 0).toLocaleString();
      if (songsEl) songsEl.textContent = (d.songsPlayed || 0).toLocaleString();

      if (setAvatar) {
        const bestPhoto = initialPhoto || d.photoURL;
        if (bestPhoto && avatarEl && avatarEl.src !== bestPhoto) {
          setAvatar(bestPhoto);
        }
      }

      if (initialPhoto && (!d.photoURL || d.photoURL !== initialPhoto)) {
        updateDoc(doc(db, "users", uid), { photoURL: initialPhoto }).catch(() => {});
      }
    }
  } catch {}
}

// ─── FAVORITES MANAGEMENT ──────────────────────────────────────────
function loadFavorites() {
  if (!favoritesList) return;

  try {
    const raw = localStorage.getItem("musicsaura_favorites") || "[]";
    const favs = JSON.parse(raw);

    if (favCountEl) favCountEl.textContent = `${favs.length} songs`;

    if (!favs.length) {
      favoritesList.innerHTML = `<div class="empty-state">No favorite songs yet. Click the heart icon on any track to add it here!</div>`;
      return;
    }

    const frag = document.createDocumentFragment();
    favs.forEach((song, idx) => {
      const item = document.createElement("div");
      item.className = "fav-item";

      const img = document.createElement("img");
      img.src = sanitizeUrl(song.thumbnail);
      img.alt = "";
      img.className = "fav-thumb";
      img.onerror = () => { img.onerror = null; img.src = "assets/logo.png"; };

      const info = document.createElement("div");
      info.className = "fav-info";
      const title = document.createElement("div");
      title.className = "fav-title";
      title.textContent = song.title || "Untitled";
      const artist = document.createElement("div");
      artist.className = "fav-artist";
      artist.textContent = song.artist || "Unknown";
      info.append(title, artist);

      const btn = document.createElement("button");
      btn.className = "action-btn remove-fav-btn";
      btn.dataset.index = String(idx);
      btn.title = "Remove from favorites";
      btn.innerHTML = `<span class="material-icons">favorite</span>`;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        removeFavorite(idx);
      });

      item.append(img, info, btn);
      frag.appendChild(item);
    });

    favoritesList.replaceChildren(frag);
  } catch {}
}

function removeFavorite(index) {
  try {
    const raw = localStorage.getItem("musicsaura_favorites") || "[]";
    const favs = JSON.parse(raw);
    favs.splice(index, 1);
    localStorage.setItem("musicsaura_favorites", JSON.stringify(favs));
    loadFavorites();
  } catch {}
}

// ─── DYNAMIC NAME AVATAR GENERATOR ─────────────────────────────────
export function generateNameAvatar(nameOrEmail, size = 100) {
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
    `<defs><linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${col1}"/><stop offset="100%" stop-color="${col2}"/></linearGradient></defs>` +
    `<circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}" fill="url(#g)"/>` +
    `<text x="50%" y="50%" font-size="${fontSize}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" font-weight="700" fill="#ffffff" text-anchor="middle" dominant-baseline="central">${escapeHtml(initials)}</text>` +
    `</svg>`;

  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

// ─── AUTH SYNC ─────────────────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  if (!user) {
    location.href = "auth.html";
    return;
  }

  const displayName = user.displayName || user.providerData?.find((p) => p.displayName)?.displayName || "";
  const email = user.email || user.providerData?.find((p) => p.email)?.email || "";
  const nameAvatar = generateNameAvatar(displayName || email, 100);

  if (nameEl) nameEl.textContent = displayName || email?.split("@")[0] || "MusicsAura Listener";
  if (emailEl) emailEl.textContent = email;
  if (newNameEl) newNameEl.value = displayName;

  const setAvatar = (photoUrl) => {
    if (!avatarEl) return;
    avatarEl.referrerPolicy = "no-referrer";
    avatarEl.onerror = () => {
      avatarEl.onerror = null;
      avatarEl.src = nameAvatar;
    };
    avatarEl.src = sanitizeUrl(photoUrl, nameAvatar);
  };

  const initialPhoto = user.photoURL || user.providerData?.find((p) => p.photoURL)?.photoURL || user.providerData?.[0]?.photoURL || null;
  setAvatar(initialPhoto);

  await loadUserStats(user.uid, initialPhoto, setAvatar);
  loadFavorites();
});

// Update Profile Display Name (sync both Auth profile & Firestore)
if (saveBtnEl) {
  saveBtnEl.addEventListener("click", async () => {
    const user = auth.currentUser;
    if (!user) return;
    const name = newNameEl.value.trim();
    if (!name) {
      alert("Please enter a valid display name.");
      return;
    }

    saveBtnEl.disabled = true;
    saveBtnEl.textContent = "Saving...";

    try {
      await Promise.all([
        updateProfile(user, { displayName: name }),
        updateDoc(doc(db, "users", user.uid), { displayName: name })
      ]);
      if (nameEl) nameEl.textContent = name;
      saveBtnEl.textContent = "Saved!";
      setTimeout(() => {
        saveBtnEl.disabled = false;
        saveBtnEl.textContent = "Save Changes";
      }, 2000);
    } catch (err) {
      alert("Error updating profile: " + err.message);
      saveBtnEl.disabled = false;
      saveBtnEl.textContent = "Save Changes";
    }
  });
}

// Delete Account Handler (branches properly by auth provider)
if (deleteAccBtn) {
  deleteAccBtn.addEventListener("click", async () => {
    if (!confirm("Are you sure you want to permanently delete your MusicsAura account? All saved stats will be deleted.")) {
      return;
    }

    const user = auth.currentUser;
    if (!user) return;

    const isGoogleUser = (user.providerData || []).some((p) => p.providerId === "google.com");

    try {
      if (isGoogleUser) {
        await reauthenticateWithPopup(user, provider);
      }
      await deleteDoc(doc(db, "users", user.uid));
      await deleteUser(user);
      location.href = "auth.html";
    } catch (err) {
      if (err?.code === "auth/requires-recent-login") {
        alert("For security, please log out, sign back in, and then try deleting your account again.");
      } else {
        alert("Could not delete account: " + (err?.message || "Unknown error"));
      }
    }
  });
}

// Logout Handler
if (logoutBtn) {
  logoutBtn.addEventListener("click", () => {
    signOut(auth).then(() => { location.href = "auth.html"; });
  });
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && currentUid) {
    loadUserStats(currentUid);
  }
});
