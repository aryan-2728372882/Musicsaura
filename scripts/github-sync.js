// scripts/github-sync.js — Automatic GitHub Repository Sync for MusicsAura 3.0
// Commits uploaded tracks directly into jsons/{genre}.json in the GitHub repository

const GITHUB_REPO_OWNER = "aryan-2728372882";
const GITHUB_REPO_NAME  = "Musicsaura";
const GITHUB_BRANCHES   = ["main", "master"];

function getGitHubToken() {
  try {
    const custom = localStorage.getItem("musicsaura_github_token");
    if (custom && custom.trim().length > 10) return custom.trim();
  } catch {}
  return "";
}

function encodeUtf8Base64(text) {
  const utf8Bytes = new TextEncoder().encode(text);
  let binary = "";
  for (let i = 0; i < utf8Bytes.length; i++) {
    binary += String.fromCharCode(utf8Bytes[i]);
  }
  return btoa(binary);
}

function decodeUtf8Base64(b64) {
  const binary = atob((b64 || "").replace(/\s/g, ""));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Commits an array of song objects directly into jsons/{genre}.json on GitHub.
 * Requires a GitHub token stored by the owner in localStorage ("musicsaura_github_token").
 * @param {string} genre
 * @param {Array<Object>} newSongs
 * @returns {Promise<{success: boolean, message: string}>}
 */
export async function commitSongsToGitHub(genre, newSongs) {
  if (!Array.isArray(newSongs) || newSongs.length === 0) {
    return { success: true, message: "No songs to commit" };
  }

  const token = getGitHubToken();
  if (!token) {
    return {
      success: false,
      message: "GitHub token not configured. Add your rotated token in localStorage ('musicsaura_github_token')."
    };
  }

  const cleanGenre = (genre || "hindi").toLowerCase().replace(/[^a-z0-9_-]/g, "").trim() || "hindi";
  const filePath = `jsons/${cleanGenre}.json`;
  const succeededBranches = [];
  const errors = [];

  try {
    for (const branch of GITHUB_BRANCHES) {
      const url = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/contents/${filePath}?ref=${branch}`;
      let currentSongs = [];
      let sha = null;

      const getRes = await fetch(url, {
        headers: {
          "Authorization": `Bearer ${token}`,
          "Accept": "application/vnd.github.v3+json"
        }
      });

      if (getRes.ok) {
        const fileData = await getRes.json();
        sha = fileData.sha;
        try {
          const parsed = JSON.parse(decodeUtf8Base64(fileData.content));
          currentSongs = Array.isArray(parsed) ? parsed : [];
        } catch {
          currentSongs = [];
        }
      } else if (getRes.status === 404 && branch !== "main") {
        // Skip absent secondary branch (e.g. repo uses main only)
        continue;
      } else if (getRes.status === 401 || getRes.status === 403) {
        return { success: false, message: `GitHub authentication failed (HTTP ${getRes.status}).` };
      }

      const seenLinks = new Set();
      const seenTitles = new Set();
      const mergedList = [];

      newSongs.forEach((s) => {
        if (!s || !s.link) return;
        const linkKey = s.link.split("?")[0].toLowerCase().trim();
        const titleKey = (s.title || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();
        if (!seenLinks.has(linkKey) && (!titleKey || !seenTitles.has(titleKey))) {
          seenLinks.add(linkKey);
          if (titleKey) seenTitles.add(titleKey);
          mergedList.push({
            title: s.title,
            artist: s.artist || "Various Artists",
            link: s.link,
            thumbnail: s.thumbnail || s.artwork || "assets/logo.png",
            keywords: Array.isArray(s.keywords) ? s.keywords : [s.title, s.artist, cleanGenre].filter(Boolean),
            genre: s.genre ? (s.genre.charAt(0).toUpperCase() + s.genre.slice(1).toLowerCase()) : "Hindi"
          });
        }
      });

      currentSongs.forEach((s) => {
        if (!s || !s.link) return;
        const linkKey = s.link.split("?")[0].toLowerCase().trim();
        const titleKey = (s.title || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();
        if (!seenLinks.has(linkKey) && (!titleKey || !seenTitles.has(titleKey))) {
          seenLinks.add(linkKey);
          if (titleKey) seenTitles.add(titleKey);
          mergedList.push(s);
        }
      });

      const jsonString = JSON.stringify(mergedList, null, 2) + "\n";
      const putBody = {
        message: `auto-publish: add ${newSongs.length} track(s) to ${filePath} via MusicsAura Studio [skip ci] [skip vercel]`,
        content: encodeUtf8Base64(jsonString),
        branch
      };
      if (sha) putBody.sha = sha;

      const putRes = await fetch(url, {
        method: "PUT",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Accept": "application/vnd.github.v3+json",
          "Content-Type": "application/json"
        },
        body: JSON.stringify(putBody)
      });

      if (putRes.ok) {
        succeededBranches.push(branch);
      } else {
        errors.push(`${branch}: HTTP ${putRes.status}`);
      }
    }

    if (succeededBranches.length === 0) {
      return {
        success: false,
        message: errors.length ? `GitHub commit failed (${errors.join(", ")})` : `No target branches updated for ${filePath}.`
      };
    }

    return {
      success: true,
      message: `Saved ${newSongs.length} track(s) into ${filePath} on ${succeededBranches.join(" & ")}!`
    };
  } catch (err) {
    return { success: false, message: err?.message || "GitHub commit failed" };
  }
}

/**
 * Removes a song from jsons/{genre}.json in the GitHub repository.
 * Matches by link first; only falls back to exact title if no link is provided.
 * @param {string} genre
 * @param {string} songLink
 * @param {string} songTitle
 * @returns {Promise<{success: boolean, message: string}>}
 */
export async function deleteSongFromGitHub(genre, songLink, songTitle) {
  const token = getGitHubToken();
  if (!token) {
    return {
      success: false,
      message: "GitHub token not configured. Add your rotated token in localStorage ('musicsaura_github_token')."
    };
  }

  const cleanGenre = (genre || "hindi").toLowerCase().replace(/[^a-z0-9_-]/g, "").trim() || "hindi";
  const filePath = `jsons/${cleanGenre}.json`;
  const succeededBranches = [];
  const errors = [];

  try {
    for (const branch of GITHUB_BRANCHES) {
      const url = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/contents/${filePath}?ref=${branch}`;
      const getRes = await fetch(url, {
        headers: {
          "Authorization": `Bearer ${token}`,
          "Accept": "application/vnd.github.v3+json"
        }
      });

      if (!getRes.ok) {
        if (getRes.status === 404 && branch !== "main") continue;
        if (getRes.status === 401 || getRes.status === 403) {
          return { success: false, message: `GitHub authentication failed (HTTP ${getRes.status}).` };
        }
        errors.push(`${branch}: GET HTTP ${getRes.status}`);
        continue;
      }

      const fileData = await getRes.json();
      const sha = fileData.sha;
      let currentSongs = [];
      try {
        const parsed = JSON.parse(decodeUtf8Base64(fileData.content));
        currentSongs = Array.isArray(parsed) ? parsed : [];
      } catch {
        errors.push(`${branch}: invalid JSON`);
        continue;
      }

      const targetLinkKey = (songLink || "").split("?")[0].toLowerCase().trim();
      const targetTitleKey = (songTitle || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();

      const filteredSongs = currentSongs.filter((s) => {
        if (!s) return false;
        const lKey = (s.link || "").split("?")[0].toLowerCase().trim();
        const tKey = (s.title || "").toLowerCase().replace(/[^a-z0-9]/g, "").trim();
        if (targetLinkKey) {
          return lKey !== targetLinkKey;
        }
        if (targetTitleKey && tKey === targetTitleKey) return false;
        return true;
      });

      if (filteredSongs.length === currentSongs.length) {
        succeededBranches.push(branch);
        continue;
      }

      const jsonString = JSON.stringify(filteredSongs, null, 2) + "\n";
      const putBody = {
        message: `auto-delete: remove ${songTitle || "track"} from ${filePath} via MusicsAura Studio [skip ci] [skip vercel]`,
        content: encodeUtf8Base64(jsonString),
        branch,
        sha
      };

      const putRes = await fetch(url, {
        method: "PUT",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Accept": "application/vnd.github.v3+json",
          "Content-Type": "application/json"
        },
        body: JSON.stringify(putBody)
      });

      if (putRes.ok) {
        succeededBranches.push(branch);
      } else {
        errors.push(`${branch}: PUT HTTP ${putRes.status}`);
      }
    }

    if (succeededBranches.length === 0) {
      return {
        success: false,
        message: errors.length ? `GitHub delete failed (${errors.join(", ")})` : `No target branches updated for ${filePath}.`
      };
    }

    return {
      success: true,
      message: `Removed track from ${filePath} on ${succeededBranches.join(" & ")}!`
    };
  } catch (err) {
    return { success: false, message: err?.message || "GitHub delete failed" };
  }
}
