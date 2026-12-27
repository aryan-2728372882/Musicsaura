// server.js — Hardened native HTTP static server for MusicsAura 3.0
// Zero external dependencies, safe path checks, validated Range streaming & aligned Cache-Control

const http = require("http");
const fs = require("fs");
const path = require("path");

const PORT = parseInt(process.env.PORT || "3000", 10);
const PUBLIC_DIR = path.resolve(__dirname);

const BLOCKED_FILES = new Set([
  "server.js",
  "firestore.rules",
  "package.json",
  "package-lock.json",
  "vercel.json",
  "netlify.toml",
  "rebuild.md",
  "force-commit.txt",
  ".gitignore",
  ".npmrc"
]);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css":  "text/css; charset=utf-8",
  ".js":   "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png":  "image/png",
  ".jpg":  "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg":  "image/svg+xml",
  ".ico":  "image/x-icon",
  ".mp3":  "audio/mpeg",
  ".wav":  "audio/wav",
  ".ogg":  "audio/ogg",
  ".webm": "audio/webm",
  ".m4a":  "audio/mp4",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf":  "font/ttf"
};

function isBlockedRelativePath(relPath) {
  const segments = relPath.split(/[\\/]+/).filter(Boolean);
  if (segments.some((s) => s.startsWith("."))) return true;
  if (segments.length === 1 && BLOCKED_FILES.has(segments[0].toLowerCase())) return true;
  if (segments[0] === "graphify-out" || segments[0] === "node_modules") return true;
  return false;
}

function send404(req, res, isAssetRequest) {
  if (isAssetRequest) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    if (req.method !== "HEAD") res.end("404 Not Found");
    else res.end();
    return;
  }
  const notFoundPath = path.join(PUBLIC_DIR, "404.html");
  fs.stat(notFoundPath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      if (req.method !== "HEAD") res.end("404 Not Found");
      else res.end();
      return;
    }
    res.writeHead(404, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": stats.size,
      "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0"
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const s = fs.createReadStream(notFoundPath);
    s.on("error", () => { if (!res.headersSent) res.writeHead(500); res.end(); });
    s.pipe(res);
  });
}

function serveFile(req, res, filePath, relPath, stats) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const fileSize = stats.size;
  const isImmutableAsset = relPath.startsWith("assets/") || relPath.startsWith("assets\\");
  const cacheControl = isImmutableAsset
    ? "public, max-age=31536000, immutable"
    : "no-store, no-cache, must-revalidate, max-age=0";

  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(String(range).trim());
    if (!match || fileSize === 0) {
      res.writeHead(416, { "Content-Range": `bytes */${fileSize}` });
      res.end();
      return;
    }

    let start;
    let end;
    if (match[1] === "" && match[2] === "") {
      res.writeHead(416, { "Content-Range": `bytes */${fileSize}` });
      res.end();
      return;
    } else if (match[1] === "") {
      const suffix = parseInt(match[2], 10);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        res.writeHead(416, { "Content-Range": `bytes */${fileSize}` });
        res.end();
        return;
      }
      start = Math.max(0, fileSize - suffix);
      end = fileSize - 1;
    } else {
      start = parseInt(match[1], 10);
      end = match[2] !== "" ? parseInt(match[2], 10) : fileSize - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= fileSize || end < start) {
        res.writeHead(416, { "Content-Range": `bytes */${fileSize}` });
        res.end();
        return;
      }
      end = Math.min(end, fileSize - 1);
    }

    const chunkSize = end - start + 1;
    res.writeHead(206, {
      "Content-Range": `bytes ${start}-${end}/${fileSize}`,
      "Accept-Ranges": "bytes",
      "Content-Length": chunkSize,
      "Content-Type": contentType,
      "Cache-Control": cacheControl
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath, { start, end });
    stream.on("error", () => { if (!res.headersSent) res.writeHead(500); res.end(); });
    stream.pipe(res);
    return;
  }

  res.writeHead(200, {
    "Content-Length": fileSize,
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": cacheControl
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on("error", () => { if (!res.headersSent) res.writeHead(500); res.end(); });
  stream.pipe(res);
}

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("405 Method Not Allowed");
    return;
  }

  let reqPath;
  try {
    reqPath = decodeURIComponent((req.url || "/").split("?")[0]);
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("400 Bad Request");
    return;
  }

  if (reqPath === "/" || reqPath === "") {
    reqPath = "/index.html";
  }

  const resolvedPath = path.resolve(PUBLIC_DIR, "." + (reqPath.startsWith("/") ? reqPath : "/" + reqPath));
  if (!resolvedPath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("403 Forbidden");
    return;
  }

  const relPath = path.relative(PUBLIC_DIR, resolvedPath);
  const ext = path.extname(resolvedPath).toLowerCase();
  const isAssetRequest = !!ext && ext !== ".html";

  if (isBlockedRelativePath(relPath)) {
    send404(req, res, isAssetRequest);
    return;
  }

  fs.stat(resolvedPath, (err, stats) => {
    if (err || !stats.isFile()) {
      send404(req, res, isAssetRequest);
      return;
    }
    serveFile(req, res, resolvedPath, relPath, stats);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  process.stdout.write(`MusicsAura 3.0 Server running on http://localhost:${PORT}\n`);
});
