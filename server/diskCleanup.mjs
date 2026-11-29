import { promises as fs } from "node:fs";
import path from "node:path";
import { listExportFiles } from "./exportsStore.mjs";

export const DEFAULT_TTS_CACHE_MAX_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
export const DEFAULT_CACHE_MAX_AGE_DAYS = 7;
export const DEFAULT_CACHE_MAX_AGE_MS = DEFAULT_CACHE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
export const DEFAULT_DISK_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

export function resolveTtsCacheMaxBytes(env = process.env) {
  const bytesOverride = Number(env?.PPT_VIDEO_STUDIO_TTS_CACHE_MAX_BYTES);
  if (Number.isFinite(bytesOverride) && bytesOverride >= 0) {
    return Math.floor(bytesOverride);
  }
  const mbOverride = Number(env?.PPT_VIDEO_STUDIO_TTS_CACHE_MAX_MB);
  if (Number.isFinite(mbOverride) && mbOverride >= 0) {
    return Math.floor(mbOverride * 1024 * 1024);
  }
  return DEFAULT_TTS_CACHE_MAX_BYTES;
}

export function resolveCacheMaxAgeMs(env = process.env) {
  const daysOverride = Number(env?.PPT_VIDEO_STUDIO_CACHE_MAX_AGE_DAYS);
  if (Number.isFinite(daysOverride) && daysOverride >= 0) {
    return Math.floor(daysOverride * 24 * 60 * 60 * 1000);
  }
  return DEFAULT_CACHE_MAX_AGE_MS;
}

function formatBytesHuman(bytes) {
  const safe = Math.max(0, Number(bytes) || 0);
  if (safe < 1024) return `${safe} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1)} KB`;
  if (safe < 1024 * 1024 * 1024) return `${(safe / (1024 * 1024)).toFixed(2)} MB`;
  return `${(safe / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

async function computePathStatsRecursive(targetPath) {
  let stat;
  try {
    stat = await fs.lstat(targetPath);
  } catch {
    return { sizeBytes: 0, latestMtimeMs: 0 };
  }

  if (stat.isSymbolicLink()) {
    return { sizeBytes: 0, latestMtimeMs: stat.mtimeMs };
  }

  if (stat.isFile()) {
    return { sizeBytes: stat.size, latestMtimeMs: stat.mtimeMs };
  }

  if (!stat.isDirectory()) {
    return { sizeBytes: 0, latestMtimeMs: stat.mtimeMs };
  }

  let sizeBytes = 0;
  let latestMtimeMs = stat.mtimeMs;
  let entries = [];
  try {
    entries = await fs.readdir(targetPath);
  } catch {
    return { sizeBytes, latestMtimeMs };
  }

  for (const name of entries) {
    const child = await computePathStatsRecursive(path.join(targetPath, name));
    sizeBytes += child.sizeBytes;
    if (child.latestMtimeMs > latestMtimeMs) {
      latestMtimeMs = child.latestMtimeMs;
    }
  }

  return { sizeBytes, latestMtimeMs };
}

/**
 * 按总容量上限对 tts-cache 目录执行 LRU 淘汰（优先淘汰最久未访问/未修改的文件）。
 */
export async function pruneTtsCacheLru(ttsCacheDir, { maxBytes = DEFAULT_TTS_CACHE_MAX_BYTES } = {}) {
  const result = {
    dir: ttsCacheDir || "",
    scannedFiles: 0,
    deletedFiles: 0,
    freedBytes: 0,
    remainingBytes: 0,
  };
  if (!ttsCacheDir) {
    return result;
  }

  let names;
  try {
    names = await fs.readdir(ttsCacheDir);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return result;
    }
    throw error;
  }

  const files = [];
  let totalBytes = 0;

  for (const name of names) {
    const filePath = path.join(ttsCacheDir, name);
    let stat;
    try {
      stat = await fs.lstat(filePath);
    } catch {
      continue;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) {
      continue;
    }
    const lastUsedMs = Math.max(Number(stat.atimeMs) || 0, Number(stat.mtimeMs) || 0);
    files.push({
      filePath,
      name,
      sizeBytes: stat.size,
      lastUsedMs,
    });
    totalBytes += stat.size;
  }

  result.scannedFiles = files.length;
  result.remainingBytes = totalBytes;

  if (totalBytes <= maxBytes) {
    return result;
  }

  files.sort((left, right) => {
    if (left.lastUsedMs !== right.lastUsedMs) {
      return left.lastUsedMs - right.lastUsedMs;
    }
    return left.name.localeCompare(right.name);
  });

  for (const file of files) {
    if (totalBytes <= maxBytes) {
      break;
    }
    try {
      await fs.unlink(file.filePath);
      totalBytes = Math.max(0, totalBytes - file.sizeBytes);
      result.deletedFiles += 1;
      result.freedBytes += file.sizeBytes;
    } catch {
      // ignore concurrent unlink errors
    }
  }

  result.remainingBytes = totalBytes;
  return result;
}

/**
 * 清理指定目录中超过 maxAgeMs 的缓存条目（文件或子目录）。
 * containerSubdirs 用于指定应按其直接子项逐个判定过期的容器目录（如 .tmp-video-cache/server-render-assets）。
 */
export async function pruneExpiredCacheEntries(
  targetDir,
  {
    maxAgeMs = DEFAULT_CACHE_MAX_AGE_MS,
    nowMs = Date.now(),
    containerSubdirs = [],
  } = {},
) {
  const result = {
    dir: targetDir || "",
    scannedEntries: 0,
    deletedEntries: 0,
    freedBytes: 0,
  };
  if (!targetDir) {
    return result;
  }

  const containerSet = new Set(containerSubdirs);
  const cutoffMs = nowMs - Math.max(0, Number(maxAgeMs) || 0);

  async function pruneChildrenOf(dirPath, checkContainers) {
    let entries;
    try {
      entries = await fs.readdir(dirPath, { withFileTypes: true });
    } catch (error) {
      if (error?.code === "ENOENT") {
        return;
      }
      throw error;
    }

    for (const entry of entries) {
      const entryPath = path.join(dirPath, entry.name);
      if (checkContainers && entry.isDirectory() && containerSet.has(entry.name)) {
        await pruneChildrenOf(entryPath, false);
        continue;
      }

      result.scannedEntries += 1;
      const stats = await computePathStatsRecursive(entryPath);
      if (stats.latestMtimeMs > 0 && stats.latestMtimeMs < cutoffMs) {
        try {
          await fs.rm(entryPath, { recursive: true, force: true });
          result.deletedEntries += 1;
          result.freedBytes += stats.sizeBytes;
        } catch {
          // ignore concurrent deletion errors
        }
      }
    }
  }

  await pruneChildrenOf(targetDir, true);
  return result;
}

/**
 * 执行一次完整的服务端缓存磁盘清理（绝不触碰 projects、Downloads 及配置文件目录）。
 */
export async function runDiskCleanup({
  ttsCacheDir = "",
  tmpVideoCacheDir = "",
  nativePreviewDir = "",
  ttsCacheMaxBytes = resolveTtsCacheMaxBytes(),
  maxAgeMs = DEFAULT_CACHE_MAX_AGE_MS,
  nowMs = Date.now(),
  logger = console,
} = {}) {
  const [ttsCache, tmpVideoCache, nativePreview] = await Promise.all([
    pruneTtsCacheLru(ttsCacheDir, { maxBytes: ttsCacheMaxBytes }),
    pruneExpiredCacheEntries(tmpVideoCacheDir, {
      maxAgeMs,
      nowMs,
      containerSubdirs: ["server-render-assets", "server-render-jobs", "snapshot-jobs"],
    }),
    pruneExpiredCacheEntries(nativePreviewDir, {
      maxAgeMs,
      nowMs,
    }),
  ]);

  const totalDeleted = ttsCache.deletedFiles + tmpVideoCache.deletedEntries + nativePreview.deletedEntries;
  const totalFreedBytes = ttsCache.freedBytes + tmpVideoCache.freedBytes + nativePreview.freedBytes;

  logger?.log?.(
    `[disk-cleanup] 清理完成：共删除 ${totalDeleted} 项，释放 ${formatBytesHuman(totalFreedBytes)}` +
      `（tts-cache: 删 ${ttsCache.deletedFiles} 项 / 释放 ${formatBytesHuman(ttsCache.freedBytes)} / 剩余 ${formatBytesHuman(ttsCache.remainingBytes)}；` +
      `.tmp-video-cache: 删 ${tmpVideoCache.deletedEntries} 项 / 释放 ${formatBytesHuman(tmpVideoCache.freedBytes)}；` +
      `native-preview: 删 ${nativePreview.deletedEntries} 项 / 释放 ${formatBytesHuman(nativePreview.freedBytes)}）`,
  );

  return {
    totalDeleted,
    totalFreedBytes,
    ttsCache,
    tmpVideoCache,
    nativePreview,
  };
}

export function scheduleDiskCleanup({
  intervalMs = DEFAULT_DISK_CLEANUP_INTERVAL_MS,
  ...cleanupOptions
} = {}) {
  const runNow = () =>
    runDiskCleanup(cleanupOptions).catch((error) => {
      cleanupOptions.logger?.warn?.(
        `[disk-cleanup] 清理执行异常：${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    });

  void runNow();
  const timer = setInterval(() => {
    void runNow();
  }, Math.max(60_000, Number(intervalMs) || DEFAULT_DISK_CLEANUP_INTERVAL_MS));
  if (typeof timer.unref === "function") {
    timer.unref();
  }

  return {
    timer,
    runNow,
  };
}

/**
 * 统计成品目录与各缓存目录的磁盘占用（字节）。
 */
export async function getDiskUsage({
  downloadsDir = "",
  ttsCacheDir = "",
  tmpVideoCacheDir = "",
  nativePreviewDir = "",
} = {}) {
  const [exportFiles, ttsStats, tmpVideoStats, nativePreviewStats] = await Promise.all([
    downloadsDir ? listExportFiles(downloadsDir).catch(() => []) : Promise.resolve([]),
    ttsCacheDir ? computePathStatsRecursive(ttsCacheDir) : Promise.resolve({ sizeBytes: 0, latestMtimeMs: 0 }),
    tmpVideoCacheDir ? computePathStatsRecursive(tmpVideoCacheDir) : Promise.resolve({ sizeBytes: 0, latestMtimeMs: 0 }),
    nativePreviewDir ? computePathStatsRecursive(nativePreviewDir) : Promise.resolve({ sizeBytes: 0, latestMtimeMs: 0 }),
  ]);

  const exportsSizeBytes = exportFiles.reduce((sum, item) => sum + (Number(item?.sizeBytes) || 0), 0);
  const ttsCacheBytes = Number(ttsStats?.sizeBytes) || 0;
  const tmpVideoCacheBytes = Number(tmpVideoStats?.sizeBytes) || 0;
  const nativePreviewBytes = Number(nativePreviewStats?.sizeBytes) || 0;
  const cacheTotalBytes = ttsCacheBytes + tmpVideoCacheBytes + nativePreviewBytes;

  return {
    exports: {
      fileCount: exportFiles.length,
      sizeBytes: exportsSizeBytes,
    },
    caches: {
      ttsCache: {
        sizeBytes: ttsCacheBytes,
      },
      tmpVideoCache: {
        sizeBytes: tmpVideoCacheBytes,
      },
      nativePreview: {
        sizeBytes: nativePreviewBytes,
      },
      totalBytes: cacheTotalBytes,
    },
    totalBytes: exportsSizeBytes + cacheTotalBytes,
  };
}
