import { promises as fs } from "node:fs";
import path from "node:path";

export const EXPORT_VIDEO_MIME_TYPES = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
};

function contained(root, target) {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function isAllowedExportFileName(fileName) {
  if (typeof fileName !== "string") {
    return false;
  }

  const trimmed = fileName.trim();
  if (!trimmed || trimmed !== fileName) {
    return false;
  }

  if (
    trimmed.startsWith(".") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    /[\r\n]/u.test(trimmed)
  ) {
    return false;
  }

  const ext = path.extname(trimmed).toLowerCase();
  return Object.prototype.hasOwnProperty.call(EXPORT_VIDEO_MIME_TYPES, ext);
}

export function extractExportFileNameFromUrl(requestUrl) {
  const rawPath = String(requestUrl || "").split("?")[0];
  if (!rawPath.startsWith("/api/exports/")) {
    return null;
  }

  const rawSegment = rawPath.slice("/api/exports/".length);
  if (!rawSegment || rawSegment.includes("/") || rawSegment.includes("\\")) {
    return null;
  }

  if (/%2f|%5c|%00/iu.test(rawSegment)) {
    return null;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(rawSegment);
  } catch {
    return null;
  }

  if (!isAllowedExportFileName(decoded)) {
    return null;
  }

  return decoded;
}

export function buildAttachmentContentDisposition(fileName) {
  const safeFallback = String(fileName || "video.mp4")
    .replace(/[^\x20-\x7e]/g, "_")
    .replace(/["\\;]/g, "_");
  return `attachment; filename="${safeFallback}"; filename*=UTF-8''${encodeURIComponent(String(fileName || "video.mp4"))}`;
}

export async function resolveExportFile(downloadsDir, fileName) {
  if (!isAllowedExportFileName(fileName)) {
    return null;
  }

  try {
    const realDir = await fs.realpath(downloadsDir);
    const candidatePath = path.join(realDir, fileName);
    const realTarget = await fs.realpath(candidatePath);

    if (!contained(realDir, realTarget) || path.dirname(realTarget) !== realDir) {
      return null;
    }

    const stats = await fs.stat(realTarget);
    if (!stats.isFile()) {
      return null;
    }

    const ext = path.extname(fileName).toLowerCase();
    return {
      targetPath: realTarget,
      fileName,
      sizeBytes: stats.size,
      modifiedAt: stats.mtime.toISOString(),
      mtimeMs: stats.mtimeMs,
      mimeType: EXPORT_VIDEO_MIME_TYPES[ext] || "application/octet-stream",
    };
  } catch {
    return null;
  }
}

export async function listExportFiles(downloadsDir) {
  let entries;
  try {
    entries = await fs.readdir(downloadsDir, { withFileTypes: true });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  const resolved = [];
  for (const entry of entries) {
    if (!isAllowedExportFileName(entry.name)) {
      continue;
    }

    const fileInfo = await resolveExportFile(downloadsDir, entry.name);
    if (!fileInfo) {
      continue;
    }

    resolved.push({
      fileName: fileInfo.fileName,
      sizeBytes: fileInfo.sizeBytes,
      modifiedAt: fileInfo.modifiedAt,
      mtimeMs: fileInfo.mtimeMs,
      mimeType: fileInfo.mimeType,
      downloadUrl: `/api/exports/${encodeURIComponent(fileInfo.fileName)}`,
    });
  }

  resolved.sort((left, right) => {
    if (right.mtimeMs !== left.mtimeMs) {
      return right.mtimeMs - left.mtimeMs;
    }
    return left.fileName.localeCompare(right.fileName, "zh-CN");
  });

  return resolved.map(({ mtimeMs, ...item }) => item);
}

export async function deleteExportFile(downloadsDir, fileName) {
  const fileInfo = await resolveExportFile(downloadsDir, fileName);
  if (!fileInfo) {
    return null;
  }

  try {
    const realDir = await fs.realpath(downloadsDir);
    const candidatePath = path.join(realDir, fileName);
    const lstat = await fs.lstat(candidatePath);
    if (lstat.isSymbolicLink() || !lstat.isFile()) {
      return null;
    }
    await fs.unlink(candidatePath);
    return fileInfo;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}
