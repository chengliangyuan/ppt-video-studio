import { randomUUID } from "node:crypto";
import { constants as fsConstants, promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { isValidSnapshotFileName, readPngDimensions } from "./snapshotRenderer.mjs";

export const ALLOWED_BGM_EXTENSIONS = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac"]);
export const MAX_BGM_BYTES = 50 * 1024 * 1024;

function contained(root, target) {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function resolveProjectsDir(env = process.env) {
  const override = String(env?.PPT_VIDEO_STUDIO_PROJECTS_DIR || "").trim();
  if (override) {
    return path.resolve(override);
  }
  const home = String(env?.HOME || "").trim() || homedir();
  return path.join(home, "projects");
}

export function isValidProjectId(projectId) {
  if (typeof projectId !== "string") {
    return false;
  }

  const trimmed = projectId.trim();
  if (!trimmed || trimmed !== projectId) {
    return false;
  }

  if (
    trimmed.startsWith(".") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    trimmed.includes("..") ||
    /[\r\n]/u.test(trimmed)
  ) {
    return false;
  }

  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/u.test(trimmed);
}

export function extractProjectIdFromUrl(requestUrl, prefix = "/api/projects/") {
  const rawPath = String(requestUrl || "").split("?")[0];
  if (!rawPath.startsWith(prefix)) {
    return null;
  }

  const rawSegment = rawPath.slice(prefix.length);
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

  return isValidProjectId(decoded) ? decoded : null;
}

export function extractProjectSubpathFromUrl(requestUrl, prefix = "/api/projects/") {
  const rawPath = String(requestUrl || "").split("?")[0];
  if (!rawPath.startsWith(prefix)) {
    return null;
  }

  const remainder = rawPath.slice(prefix.length);
  if (!remainder || remainder.includes("\\") || /%2f|%5c|%00/iu.test(remainder)) {
    return null;
  }

  const parts = remainder.split("/");
  if (parts.length < 2) {
    return null;
  }

  let projectId;
  try {
    projectId = decodeURIComponent(parts[0]);
  } catch {
    return null;
  }
  if (!isValidProjectId(projectId)) {
    return null;
  }

  const rest = [];
  for (let index = 1; index < parts.length; index += 1) {
    try {
      const decodedPart = decodeURIComponent(parts[index]);
      if (!decodedPart || decodedPart.includes("/") || decodedPart.includes("\\") || decodedPart.includes("\0")) {
        return null;
      }
      rest.push(decodedPart);
    } catch {
      return null;
    }
  }

  return {
    projectId,
    segments: rest,
  };
}

function buildTotalDuration(project) {
  return Array.isArray(project?.slides)
    ? project.slides.reduce((sum, slide) => sum + (Number(slide?.durationSec) || 0), 0)
    : 0;
}

export function buildProjectSummary(project, options = {}) {
  const safeProject = project || {};
  const id = String(options.id || safeProject.id || "");
  const savedAt = String(options.savedAt || safeProject.updatedAt || safeProject.librarySavedAt || safeProject.createdAt || "");
  const videoExport = options.videoExport ?? safeProject.videoExport ?? null;
  const exportedAt = String(options.exportedAt || videoExport?.exportedAt || safeProject.completedAt || "");
  const rawTtsProvider = String(safeProject.ttsProvider || "").trim().toLowerCase();
  const normalizedTtsProvider =
    rawTtsProvider === "edge" || rawTtsProvider === "azure" || rawTtsProvider === "custom" ? rawTtsProvider : "";

  return {
    id,
    title: String(safeProject.title || "未命名项目"),
    displayTitle: String(safeProject.displayTitle || safeProject.title || "未命名项目"),
    sourceFileName: String(safeProject.sourceFileName || ""),
    slideCount: Array.isArray(safeProject.slides) ? safeProject.slides.length : 0,
    totalDurationSec: buildTotalDuration(safeProject),
    ttsProvider: normalizedTtsProvider,
    edgeVoice: String(safeProject.edgeVoice || "").trim(),
    customTtsVoice: String(safeProject.customTtsVoice || "").trim(),
    transition: String(safeProject.transition || "fade"),
    bgmEnabled: Boolean(safeProject.bgmEnabled),
    bgmFileName: String(safeProject.bgmFileName || ""),
    savedAt,
    exportedAt,
    videoFileName: String(videoExport?.fileName || options.videoFileName || ""),
    snapshotCount: Number(options.snapshotCount || 0),
  };
}

async function resolveSafeExistingProjectDir(projectsDir, projectId) {
  if (!isValidProjectId(projectId)) {
    return null;
  }

  try {
    const realRoot = await fs.realpath(projectsDir);
    const candidate = path.join(realRoot, projectId);
    const realTarget = await fs.realpath(candidate);
    if (!contained(realRoot, realTarget) || path.dirname(realTarget) !== realRoot) {
      return null;
    }
    const stats = await fs.stat(realTarget);
    if (!stats.isDirectory()) {
      return null;
    }
    return realTarget;
  } catch {
    return null;
  }
}

async function ensureSafeProjectDir(projectsDir, projectId) {
  if (!isValidProjectId(projectId)) {
    const error = new Error("projectId 格式无效，仅允许字母、数字、连字符和下划线。");
    error.statusCode = 400;
    throw error;
  }

  await fs.mkdir(projectsDir, { recursive: true });
  const realRoot = await fs.realpath(projectsDir);
  const projectDir = path.join(realRoot, projectId);
  if (!contained(realRoot, projectDir) || path.dirname(projectDir) !== realRoot) {
    const error = new Error("项目存储路径无效。");
    error.statusCode = 400;
    throw error;
  }

  await fs.mkdir(path.join(projectDir, "snapshots"), { recursive: true });
  const realTarget = await fs.realpath(projectDir);
  if (!contained(realRoot, realTarget) || path.dirname(realTarget) !== realRoot) {
    const error = new Error("项目存储路径越界。");
    error.statusCode = 400;
    throw error;
  }
  return realTarget;
}

async function listSnapshotFilesInDir(snapshotsDir, projectId, urlBase = "/api/projects") {
  let entries;
  try {
    entries = await fs.readdir(snapshotsDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  const validNames = entries
    .filter((entry) => entry.isFile() && isValidSnapshotFileName(entry.name))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right, "en"));

  const snapshots = [];
  for (const fileName of validNames) {
    const index = Number(fileName.slice(0, 4)) - 1;
    if (!Number.isInteger(index) || index < 0) {
      continue;
    }
    const filePath = path.join(snapshotsDir, fileName);
    let width = 1920;
    let height = 1080;
    let mtimeMs = 0;
    try {
      const [fd, stats] = await Promise.all([fs.open(filePath, "r"), fs.stat(filePath)]);
      try {
        const header = Buffer.alloc(24);
        await fd.read(header, 0, 24, 0);
        const dims = readPngDimensions(header);
        if (dims.width > 0 && dims.height > 0) {
          width = dims.width;
          height = dims.height;
        }
      } finally {
        await fd.close();
      }
      mtimeMs = Math.round(stats.mtimeMs || 0);
    } catch {
      // keep defaults
    }

    snapshots.push({
      index,
      id: `snapshot-${index + 1}`,
      fileName,
      width,
      height,
      serverReady: true,
      url: `${urlBase}/${encodeURIComponent(projectId)}/snapshots/${fileName}${mtimeMs ? `?v=${mtimeMs}` : ""}`,
    });
  }

  return snapshots;
}

export async function syncSnapshotsToProjectDir(sourceSnapshotsDir, projectsDir, projectId, options = {}) {
  if (!sourceSnapshotsDir || !isValidProjectId(projectId)) {
    return 0;
  }

  let sourceEntries;
  try {
    sourceEntries = await fs.readdir(sourceSnapshotsDir, { withFileTypes: true });
  } catch {
    return 0;
  }

  const pngFiles = sourceEntries
    .filter((entry) => entry.isFile() && isValidSnapshotFileName(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (pngFiles.length === 0) {
    return 0;
  }

  const projectDir = options.createIfMissing
    ? await ensureSafeProjectDir(projectsDir, projectId)
    : await resolveSafeExistingProjectDir(projectsDir, projectId);
  if (!projectDir) {
    return 0;
  }

  const targetSnapshotsDir = path.join(projectDir, "snapshots");
  await fs.mkdir(targetSnapshotsDir, { recursive: true });

  const overwrite = options.overwrite !== undefined ? Boolean(options.overwrite) : Boolean(options.replaceAll);

  if (options.replaceAll) {
    const existing = await fs.readdir(targetSnapshotsDir).catch(() => []);
    const incomingSet = new Set(pngFiles);
    await Promise.all(
      existing
        .filter((name) => isValidSnapshotFileName(name) && !incomingSet.has(name))
        .map((name) => fs.unlink(path.join(targetSnapshotsDir, name)).catch(() => undefined)),
    );
  }

  let copiedCount = 0;
  for (const fileName of pngFiles) {
    const src = path.join(sourceSnapshotsDir, fileName);
    const dst = path.join(targetSnapshotsDir, fileName);
    if (path.resolve(src) === path.resolve(dst)) {
      continue;
    }
    if (!overwrite) {
      try {
        await fs.copyFile(src, dst, fsConstants.COPYFILE_EXCL);
        copiedCount += 1;
      } catch (error) {
        if (error?.code === "EEXIST") {
          continue;
        }
        throw error;
      }
      continue;
    }
    await fs.copyFile(src, dst);
    copiedCount += 1;
  }

  return copiedCount;
}

function sanitizeProjectPayloadForDisk(rawProject, projectId, savedAt, videoExport) {
  const cloned = JSON.parse(JSON.stringify(rawProject || {}));
  delete cloned.slideSnapshots;
  cloned.id = projectId;
  cloned.libraryEntryId = projectId;
  cloned.updatedAt = savedAt;
  cloned.librarySavedAt = savedAt;
  if (videoExport !== undefined) {
    cloned.videoExport = videoExport;
  }
  return cloned;
}

export async function saveProject(projectsDir, payload, options = {}) {
  const rawProject = payload?.project && typeof payload.project === "object" ? payload.project : payload;
  if (!rawProject || typeof rawProject !== "object") {
    const error = new Error("缺少有效的项目数据。");
    error.statusCode = 400;
    throw error;
  }

  const requestedId = String(payload?.id || rawProject.id || "").trim();
  const projectId = requestedId || `project-${Date.now()}-${randomUUID().slice(0, 6)}`;
  if (!isValidProjectId(projectId)) {
    const error = new Error("projectId 格式无效，仅允许字母、数字、连字符和下划线。");
    error.statusCode = 400;
    throw error;
  }

  const projectDir = await ensureSafeProjectDir(projectsDir, projectId);
  const savedAt = new Date().toISOString();
  const videoExport = payload?.videoExport !== undefined ? payload.videoExport : rawProject.videoExport ?? null;
  const projectToStore = sanitizeProjectPayloadForDisk(rawProject, projectId, savedAt, videoExport);

  if (options.fastRenderSnapshotsDir) {
    await syncSnapshotsToProjectDir(options.fastRenderSnapshotsDir, projectsDir, projectId, {
      createIfMissing: false,
      replaceAll: options.replaceSnapshots === true,
      overwrite: options.replaceSnapshots === true,
    });
  }

  const snapshots = await listSnapshotFilesInDir(path.join(projectDir, "snapshots"), projectId, "/api/projects");
  const summary = buildProjectSummary(projectToStore, {
    id: projectId,
    savedAt,
    videoExport,
    snapshotCount: snapshots.length,
  });

  const record = {
    version: 2,
    id: projectId,
    savedAt,
    summary,
    videoExport,
    project: projectToStore,
  };

  const jsonPath = path.join(projectDir, "project.json");
  const tempPath = path.join(projectDir, `.project.${randomUUID().slice(0, 8)}.tmp`);
  await fs.writeFile(tempPath, JSON.stringify(record, null, 2), "utf8");
  await fs.rename(tempPath, jsonPath);

  return {
    id: projectId,
    savedAt,
    summary,
    project: projectToStore,
    videoExport,
    snapshots,
  };
}

export async function listProjects(projectsDir) {
  let entries;
  try {
    entries = await fs.readdir(projectsDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  const summaries = [];
  for (const entry of entries) {
    if (!isValidProjectId(entry.name)) {
      continue;
    }

    const projectDir = await resolveSafeExistingProjectDir(projectsDir, entry.name);
    if (!projectDir) {
      continue;
    }

    const jsonPath = path.join(projectDir, "project.json");
    try {
      const raw = JSON.parse(await fs.readFile(jsonPath, "utf8"));
      const project = raw?.project || raw;
      const snapshotEntries = await fs.readdir(path.join(projectDir, "snapshots")).catch(() => []);
      const snapshotCount = snapshotEntries.filter((name) => isValidSnapshotFileName(name)).length;
      const summary = buildProjectSummary(project, {
        id: entry.name,
        savedAt: raw?.savedAt || project?.updatedAt || "",
        videoExport: raw?.videoExport ?? project?.videoExport ?? null,
        snapshotCount,
      });
      summaries.push(summary);
    } catch {
      continue;
    }
  }

  summaries.sort((left, right) => {
    const rightTime = Date.parse(right.savedAt || "") || 0;
    const leftTime = Date.parse(left.savedAt || "") || 0;
    if (rightTime !== leftTime) {
      return rightTime - leftTime;
    }
    return left.id.localeCompare(right.id, "en");
  });

  return summaries;
}

export async function getProject(projectsDir, projectId, options = {}) {
  const projectDir = await resolveSafeExistingProjectDir(projectsDir, projectId);
  if (!projectDir) {
    return null;
  }

  const jsonPath = path.join(projectDir, "project.json");
  let raw;
  try {
    raw = JSON.parse(await fs.readFile(jsonPath, "utf8"));
  } catch {
    return null;
  }

  const project = raw?.project || raw;
  if (project && typeof project === "object") {
    const rawProvider = String(project.ttsProvider || "").trim().toLowerCase();
    const hadLegacyQwen = rawProvider === "qwen" || Boolean(project.voiceId) || Boolean(project.qwenFixedVoice);
    if (rawProvider === "edge" || rawProvider === "azure" || rawProvider === "custom") {
      project.ttsProvider = rawProvider;
    } else {
      project.ttsProvider = "";
    }
    project.edgeVoice = String(project.edgeVoice || "").trim() || (hadLegacyQwen ? "zh-CN-XiaoxiaoNeural" : "");
    delete project.voiceId;
    delete project.qwenFixedVoice;
  }
  let snapshots = await listSnapshotFilesInDir(path.join(projectDir, "snapshots"), projectId, "/api/projects");
  if (snapshots.length === 0 && options.fastRenderSnapshotsDir) {
    snapshots = await listSnapshotFilesInDir(options.fastRenderSnapshotsDir, projectId, "/api/render/snapshots");
  }

  const bgmInfo = await resolveProjectBgmFile(projectsDir, projectId);
  if (bgmInfo && !project.bgmFileName) {
    project.bgmFileName = bgmInfo.fileName;
  }

  const videoExport = raw?.videoExport ?? project?.videoExport ?? null;
  const savedAt = raw?.savedAt || project?.updatedAt || "";
  const summary = buildProjectSummary(project, {
    id: projectId,
    savedAt,
    videoExport,
    snapshotCount: snapshots.length,
  });

  return {
    id: projectId,
    savedAt,
    summary,
    project,
    videoExport,
    snapshots,
    hasBgm: Boolean(bgmInfo),
  };
}

export async function deleteProject(projectsDir, projectId) {
  const projectDir = await resolveSafeExistingProjectDir(projectsDir, projectId);
  if (!projectDir) {
    return false;
  }

  await fs.rm(projectDir, { recursive: true, force: true });
  return true;
}

export async function resolveProjectSnapshotFile(projectsDir, projectId, fileName, fallbackSnapshotsDir = "") {
  if (!isValidProjectId(projectId) || !isValidSnapshotFileName(fileName)) {
    return null;
  }

  const candidates = [];
  const projectDir = await resolveSafeExistingProjectDir(projectsDir, projectId);
  if (projectDir) {
    candidates.push(path.join(projectDir, "snapshots"));
  }
  if (fallbackSnapshotsDir) {
    candidates.push(fallbackSnapshotsDir);
  }

  for (const dir of candidates) {
    try {
      const realDir = await fs.realpath(dir);
      const targetPath = path.join(realDir, fileName);
      const realTarget = await fs.realpath(targetPath);
      if (!contained(realDir, realTarget) || path.dirname(realTarget) !== realDir) {
        continue;
      }
      const stats = await fs.stat(realTarget);
      if (stats.isFile()) {
        return {
          targetPath: realTarget,
          fileName,
          sizeBytes: stats.size,
        };
      }
    } catch {
      continue;
    }
  }

  return null;
}

export async function saveProjectBgmFile(projectsDir, projectId, fileName, buffer) {
  if (!isValidProjectId(projectId)) {
    const error = new Error("projectId 格式无效。");
    error.statusCode = 400;
    throw error;
  }

  const safeBaseName = path.basename(String(fileName || "").trim());
  const ext = path.extname(safeBaseName).toLowerCase();
  if (!safeBaseName || !ALLOWED_BGM_EXTENSIONS.has(ext)) {
    const error = new Error("BGM 文件格式不支持，请上传 .mp3 / .wav / .m4a / .aac / .ogg / .flac 音频。");
    error.statusCode = 400;
    throw error;
  }

  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (bytes.length === 0) {
    const error = new Error("上传的 BGM 音频文件为空。");
    error.statusCode = 400;
    throw error;
  }
  if (bytes.length > MAX_BGM_BYTES) {
    const error = new Error("BGM 音频文件不能超过 50MB。");
    error.statusCode = 413;
    throw error;
  }

  const projectDir = await ensureSafeProjectDir(projectsDir, projectId);
  await deleteProjectBgmFile(projectsDir, projectId);

  const storedName = `bgm${ext}`;
  const targetPath = path.join(projectDir, storedName);
  await fs.writeFile(targetPath, bytes);
  const stats = await fs.stat(targetPath);

  return {
    projectId,
    fileName: safeBaseName,
    storedName,
    targetPath,
    sizeBytes: stats.size,
  };
}

export async function resolveProjectBgmFile(projectsDir, projectId) {
  const projectDir = await resolveSafeExistingProjectDir(projectsDir, projectId);
  if (!projectDir) {
    return null;
  }

  for (const ext of ALLOWED_BGM_EXTENSIONS) {
    const storedName = `bgm${ext}`;
    const candidate = path.join(projectDir, storedName);
    try {
      const realTarget = await fs.realpath(candidate);
      if (!contained(projectDir, realTarget) || path.dirname(realTarget) !== projectDir) {
        continue;
      }
      const stats = await fs.stat(realTarget);
      if (stats.isFile()) {
        return {
          targetPath: realTarget,
          storedName,
          fileName: storedName,
          sizeBytes: stats.size,
        };
      }
    } catch {
      continue;
    }
  }

  return null;
}

export async function deleteProjectBgmFile(projectsDir, projectId) {
  const projectDir = await resolveSafeExistingProjectDir(projectsDir, projectId);
  if (!projectDir) {
    return false;
  }

  let removed = false;
  for (const ext of ALLOWED_BGM_EXTENSIONS) {
    const candidate = path.join(projectDir, `bgm${ext}`);
    try {
      await fs.unlink(candidate);
      removed = true;
    } catch {
      // ignore missing
    }
  }
  return removed;
}
