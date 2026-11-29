import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_CACHE_MAX_AGE_MS,
  DEFAULT_TTS_CACHE_MAX_BYTES,
  getDiskUsage,
  pruneExpiredCacheEntries,
  pruneTtsCacheLru,
  resolveCacheMaxAgeMs,
  resolveTtsCacheMaxBytes,
  runDiskCleanup,
} from "../server/diskCleanup.mjs";

async function setFileAgeDays(targetPath, ageDays, nowMs) {
  const ts = new Date(nowMs - ageDays * 24 * 60 * 60 * 1000);
  await fs.utimes(targetPath, ts, ts);
}

test("disk cleanup env helpers default to 2GB TTS cache and 7-day TTL and honor overrides", () => {
  assert.equal(resolveTtsCacheMaxBytes({}), DEFAULT_TTS_CACHE_MAX_BYTES);
  assert.equal(resolveTtsCacheMaxBytes({ PPT_VIDEO_STUDIO_TTS_CACHE_MAX_BYTES: "4096" }), 4096);
  assert.equal(resolveTtsCacheMaxBytes({ PPT_VIDEO_STUDIO_TTS_CACHE_MAX_MB: "10" }), 10 * 1024 * 1024);

  assert.equal(resolveCacheMaxAgeMs({}), DEFAULT_CACHE_MAX_AGE_MS);
  assert.equal(resolveCacheMaxAgeMs({ PPT_VIDEO_STUDIO_CACHE_MAX_AGE_DAYS: "3" }), 3 * 24 * 60 * 60 * 1000);
});

test("pruneTtsCacheLru evicts oldest files first until total size fits within maxBytes", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-lru-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const nowMs = Date.now();
  const f1 = path.join(dir, "oldest.wav");
  const f2 = path.join(dir, "middle.wav");
  const f3 = path.join(dir, "newest.wav");

  await fs.writeFile(f1, Buffer.alloc(1000, 1));
  await fs.writeFile(f2, Buffer.alloc(1000, 2));
  await fs.writeFile(f3, Buffer.alloc(1000, 3));

  await setFileAgeDays(f1, 10, nowMs);
  await setFileAgeDays(f2, 5, nowMs);
  await setFileAgeDays(f3, 1, nowMs);

  // Total 3000 bytes, cap 1800 bytes -> must delete oldest (1000) and middle (1000), keep newest (1000)
  const stats = await pruneTtsCacheLru(dir, { maxBytes: 1800 });
  assert.equal(stats.scannedFiles, 3);
  assert.equal(stats.deletedFiles, 2);
  assert.equal(stats.freedBytes, 2000);
  assert.equal(stats.remainingBytes, 1000);

  const remaining = await fs.readdir(dir);
  assert.deepEqual(remaining, ["newest.wav"]);
});

test("pruneExpiredCacheEntries deletes only entries older than TTL and preserves fresh and container dirs", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-ttl-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const nowMs = Date.now();
  const assetsRoot = path.join(dir, "server-render-assets");
  const oldProj = path.join(assetsRoot, "proj-old");
  const freshProj = path.join(assetsRoot, "proj-fresh");
  await fs.mkdir(oldProj, { recursive: true });
  await fs.mkdir(freshProj, { recursive: true });

  const oldPng = path.join(oldProj, "0001.png");
  const freshPng = path.join(freshProj, "0001.png");
  await fs.writeFile(oldPng, Buffer.alloc(512, 9));
  await fs.writeFile(freshPng, Buffer.alloc(512, 8));

  await setFileAgeDays(oldPng, 9, nowMs);
  await setFileAgeDays(oldProj, 9, nowMs);
  await setFileAgeDays(freshPng, 2, nowMs);
  await setFileAgeDays(freshProj, 2, nowMs);

  const res = await pruneExpiredCacheEntries(dir, {
    maxAgeMs: 7 * 24 * 60 * 60 * 1000,
    nowMs,
    containerSubdirs: ["server-render-assets"],
  });

  assert.equal(res.deletedEntries, 1);
  assert.equal(res.freedBytes, 512);
  const remainingProjects = await fs.readdir(assetsRoot);
  assert.deepEqual(remainingProjects, ["proj-fresh"]);
});

test("runDiskCleanup cleans cache dirs, logs summary, and NEVER touches projects, Downloads, or config", async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "ppt-cleanup-full-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const nowMs = Date.now();
  const ttsCacheDir = path.join(root, "tts-cache");
  const tmpVideoCacheDir = path.join(root, ".tmp-video-cache");
  const nativePreviewDir = path.join(root, "generated", "native-preview");
  const projectsDir = path.join(root, "projects", "proj-1");
  const downloadsDir = path.join(root, "Downloads");
  const configDir = path.join(root, ".config", "ppt-video-studio");

  await Promise.all([
    fs.mkdir(ttsCacheDir, { recursive: true }),
    fs.mkdir(path.join(tmpVideoCacheDir, "server-render-assets", "stale-proj"), { recursive: true }),
    fs.mkdir(path.join(nativePreviewDir, "stale-preview"), { recursive: true }),
    fs.mkdir(path.join(nativePreviewDir, "fresh-preview"), { recursive: true }),
    fs.mkdir(projectsDir, { recursive: true }),
    fs.mkdir(downloadsDir, { recursive: true }),
    fs.mkdir(configDir, { recursive: true }),
  ]);

  // Populate TTS cache (exceeds 1500 byte limit)
  const ttsOld = path.join(ttsCacheDir, "a-old.wav");
  const ttsNew = path.join(ttsCacheDir, "b-new.wav");
  await fs.writeFile(ttsOld, Buffer.alloc(1000, 1));
  await fs.writeFile(ttsNew, Buffer.alloc(1000, 2));
  await setFileAgeDays(ttsOld, 20, nowMs);
  await setFileAgeDays(ttsNew, 1, nowMs);

  // Populate stale tmp video cache and native preview (>7d)
  const staleTmpFile = path.join(tmpVideoCacheDir, "server-render-assets", "stale-proj", "0001.png");
  await fs.writeFile(staleTmpFile, Buffer.alloc(600, 3));
  await setFileAgeDays(staleTmpFile, 12, nowMs);
  await setFileAgeDays(path.dirname(staleTmpFile), 12, nowMs);

  const stalePrevFile = path.join(nativePreviewDir, "stale-preview", "manifest.json");
  const freshPrevFile = path.join(nativePreviewDir, "fresh-preview", "manifest.json");
  await fs.writeFile(stalePrevFile, "{}".repeat(100));
  await fs.writeFile(freshPrevFile, "{}");
  await setFileAgeDays(stalePrevFile, 15, nowMs);
  await setFileAgeDays(path.dirname(stalePrevFile), 15, nowMs);
  await setFileAgeDays(freshPrevFile, 1, nowMs);

  // Populate protected directories with VERY OLD timestamps (30 days)
  const projectJson = path.join(projectsDir, "project.json");
  const exportMp4 = path.join(downloadsDir, "important.mp4");
  const settingsJson = path.join(configDir, "settings.json");
  await fs.writeFile(projectJson, '{"id":"proj-1"}');
  await fs.writeFile(exportMp4, Buffer.alloc(2048, 7));
  await fs.writeFile(settingsJson, '{"ttsProvider":"edge"}');
  await setFileAgeDays(projectJson, 30, nowMs);
  await setFileAgeDays(exportMp4, 30, nowMs);
  await setFileAgeDays(settingsJson, 30, nowMs);

  const logs = [];
  const summary = await runDiskCleanup({
    ttsCacheDir,
    tmpVideoCacheDir,
    nativePreviewDir,
    ttsCacheMaxBytes: 1500,
    maxAgeMs: 7 * 24 * 60 * 60 * 1000,
    nowMs,
    logger: { log: (msg) => logs.push(msg) },
  });

  assert.equal(summary.ttsCache.deletedFiles, 1);
  assert.equal(summary.tmpVideoCache.deletedEntries, 1);
  assert.equal(summary.nativePreview.deletedEntries, 1);
  assert.equal(summary.totalDeleted, 3);
  assert.equal(summary.totalFreedBytes, 1000 + 600 + 200);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /\[disk-cleanup\]/);
  assert.match(logs[0], /共删除 3 项/);

  // Protected user data MUST remain untouched!
  assert.equal(await fs.readFile(projectJson, "utf8"), '{"id":"proj-1"}');
  assert.equal((await fs.stat(exportMp4)).size, 2048);
  assert.equal(await fs.readFile(settingsJson, "utf8"), '{"ttsProvider":"edge"}');
  // Fresh preview must remain
  assert.equal(await fs.readFile(freshPrevFile, "utf8"), "{}");
});

test("getDiskUsage reports exports and cache directory byte totals accurately", async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "ppt-disk-usage-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const downloadsDir = path.join(root, "Downloads");
  const ttsCacheDir = path.join(root, "tts-cache");
  const tmpVideoCacheDir = path.join(root, ".tmp-video-cache");
  const nativePreviewDir = path.join(root, "native-preview");

  await Promise.all([
    fs.mkdir(downloadsDir, { recursive: true }),
    fs.mkdir(ttsCacheDir, { recursive: true }),
    fs.mkdir(tmpVideoCacheDir, { recursive: true }),
    fs.mkdir(nativePreviewDir, { recursive: true }),
  ]);

  await fs.writeFile(path.join(downloadsDir, "course.mp4"), Buffer.alloc(4096, 1));
  await fs.writeFile(path.join(downloadsDir, "notes.txt"), Buffer.alloc(999, 2)); // non-video ignored
  await fs.writeFile(path.join(ttsCacheDir, "a.wav"), Buffer.alloc(1200, 3));
  await fs.writeFile(path.join(tmpVideoCacheDir, "seg.mp4"), Buffer.alloc(800, 4));
  await fs.writeFile(path.join(nativePreviewDir, "p.png"), Buffer.alloc(500, 5));

  const usage = await getDiskUsage({
    downloadsDir,
    ttsCacheDir,
    tmpVideoCacheDir,
    nativePreviewDir,
  });

  assert.equal(usage.exports.fileCount, 1);
  assert.equal(usage.exports.sizeBytes, 4096);
  assert.equal(usage.caches.ttsCache.sizeBytes, 1200);
  assert.equal(usage.caches.tmpVideoCache.sizeBytes, 800);
  assert.equal(usage.caches.nativePreview.sizeBytes, 500);
  assert.equal(usage.caches.totalBytes, 2500);
  assert.equal(usage.totalBytes, 6596);
});

test("HTTP GET /api/disk/usage and POST /api/disk/cleanup report usage and trigger cache cleanup without touching exports", { timeout: 20000 }, async (t) => {
  const rootDir = await fs.mkdtemp(path.join(tmpdir(), "ppt-disk-http-"));
  const exportsDir = path.join(rootDir, "Downloads");
  const configDir = path.join(rootDir, "config");
  const ttsCacheDir = path.join(rootDir, "tts-cache");
  await Promise.all([
    fs.mkdir(exportsDir, { recursive: true }),
    fs.mkdir(configDir, { recursive: true }),
    fs.mkdir(ttsCacheDir, { recursive: true }),
  ]);

  const exportFile = path.join(exportsDir, "keep-me.mp4");
  await fs.writeFile(exportFile, Buffer.alloc(3000, 7));

  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = spawn(process.execPath, ["server/devServer.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: "0",
      PPT_VIDEO_STUDIO_CONFIG_DIR: configDir,
      PPT_VIDEO_STUDIO_EXPORTS_DIR: exportsDir,
      PPT_VIDEO_STUDIO_TTS_CACHE_DIR: ttsCacheDir,
      PPT_VIDEO_STUDIO_TTS_CACHE_MAX_BYTES: "1500",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  t.after(async () => {
    server.kill();
    await exited;
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  const base = await new Promise((resolve, reject) => {
    let output = "";
    server.stdout.on("data", (data) => {
      output += data;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/u);
      if (match) resolve(match[0]);
    });
    server.once("error", reject);
    server.once("exit", () => reject(new Error("Test server exited before startup")));
  });

  // Write TTS cache files after startup cleanup so manual POST /api/disk/cleanup will prune them
  const oldWav = path.join(ttsCacheDir, "old.wav");
  const newWav = path.join(ttsCacheDir, "new.wav");
  await fs.writeFile(oldWav, Buffer.alloc(1000, 1));
  await fs.writeFile(newWav, Buffer.alloc(1000, 2));
  const nowMs = Date.now();
  await setFileAgeDays(oldWav, 10, nowMs);
  await setFileAgeDays(newWav, 1, nowMs);

  const usageRes = await fetch(`${base}/api/disk/usage`);
  assert.equal(usageRes.status, 200);
  const usageBefore = await usageRes.json();
  assert.equal(usageBefore.ok, true);
  assert.equal(usageBefore.exports.fileCount, 1);
  assert.equal(usageBefore.exports.sizeBytes, 3000);
  assert.equal(usageBefore.caches.ttsCache.sizeBytes, 2000);

  const cleanupRes = await fetch(`${base}/api/disk/cleanup`, { method: "POST" });
  assert.equal(cleanupRes.status, 200);
  const cleanupPayload = await cleanupRes.json();
  assert.equal(cleanupPayload.ok, true);
  assert.equal(cleanupPayload.ttsCache.deletedFiles, 1);
  assert.equal(cleanupPayload.ttsCache.freedBytes, 1000);
  assert.equal(cleanupPayload.usage.exports.sizeBytes, 3000);
  assert.equal(cleanupPayload.usage.caches.ttsCache.sizeBytes, 1000);

  // Export video must still exist intact
  assert.equal((await fs.stat(exportFile)).size, 3000);
});
