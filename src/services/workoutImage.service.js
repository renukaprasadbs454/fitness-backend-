const { createHmac, timingSafeEqual } = require("node:crypto");
const { promises: fs } = require("node:fs");
const path = require("node:path");
const env = require("../config/env");
const ApiError = require("../utils/ApiError");
const { saveFile } = require("../utils/storage");

const route = `/api/${env.apiVersion}/workouts/images`;
// The generic uploads mount explicitly ignores dot directories.
const directory = ".workout-images";
const filenamePattern = /^\d+-[0-9a-f-]{36}\.(jpg|png|webp|heic)$/;

function signature(imagePath, expires) {
  return createHmac("sha256", env.jwt.accessSecret)
    .update(`fitnerve-workout-image:${imagePath}:${expires}`)
    .digest("hex");
}

function matchesSignature(imagePath, expires, token) {
  return typeof expires === "string" && /^\d{10}$/.test(expires)
    && typeof token === "string" && /^[0-9a-f]{64}$/.test(token)
    && timingSafeEqual(Buffer.from(signature(imagePath, expires)), Buffer.from(token));
}

function displayUrl(imageUrl) {
  if (!imageUrl?.startsWith(`${route}/private/`)) return imageUrl;
  const expires = String(Math.floor(Date.now() / 1000) + 86400);
  return `${imageUrl}?expires=${expires}&token=${signature(imageUrl, expires)}`;
}

function normalizeImageUrl(value, { allowPrivate = true } = {}) {
  if (!value.startsWith("/")) {
    try {
      const url = new URL(value);
      if (["http:", "https:"].includes(url.protocol)) return value;
    } catch {
      return null;
    }
    return null;
  }
  if (!value.startsWith(`${route}/`)) return null;
  const url = new URL(value, "https://workout-image.invalid");
  const [visibility, filename, extra] = url.pathname.slice(route.length + 1).split("/");
  if (extra !== undefined || !filenamePattern.test(filename ?? "")) return null;
  if (visibility === "public" && !url.search) return url.pathname;
  if (visibility === "private" && allowPrivate && matchesSignature(url.pathname, url.searchParams.get("expires"), url.searchParams.get("token"))) {
    return url.pathname;
  }
  return null;
}

async function upload(file, visibility) {
  const { storageKey } = await saveFile(file, `${directory}/${visibility}`, { local: true });
  return displayUrl(`${route}/${visibility}/${path.posix.basename(storageKey)}`);
}

function serve(req, res, next) {
  const { visibility, filename } = req.params;
  if (!["public", "private"].includes(visibility) || !filenamePattern.test(filename)) {
    return next(ApiError.notFound("Workout image not found"));
  }
  if (visibility === "private") {
    const imagePath = `${route}/private/${filename}`;
    const { expires, token } = req.query;
    if (!matchesSignature(imagePath, expires, token) || Number(expires) <= Date.now() / 1000) {
      return next(ApiError.forbidden("This workout image link is invalid or has expired"));
    }
    res.set("Cache-Control", "private, no-store");
  }
  const root = path.resolve(env.storage.localUploadDir, directory, visibility);
  return res.sendFile(filename, { root, maxAge: visibility === "public" ? "30d" : 0 }, (error) => {
    if (error) next(error.status === 404 ? ApiError.notFound("Workout image not found") : error);
  });
}

function isPrivateImage(imageUrl) {
  const prefix = `${route}/private/`;
  return Boolean(imageUrl?.startsWith(prefix)) && filenamePattern.test(imageUrl.slice(prefix.length));
}

async function removePrivateImage(imageUrl) {
  if (!isPrivateImage(imageUrl)) return;
  await fs.rm(path.resolve(env.storage.localUploadDir, directory, "private", path.posix.basename(imageUrl)), { force: true });
}

module.exports = { upload, serve, displayUrl, normalizeImageUrl, isPrivateImage, removePrivateImage };
