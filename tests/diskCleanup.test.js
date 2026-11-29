import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  DEFAULT_CACHE_MAX_AGE_MS,
  DEFAULT_TTS_CACHE_MAX_BYTES,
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
  await fs.writeFile(settingsJson, '{"ttsProvider":"qwen"}');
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
  assert.equal(await fs.readFile(settingsJson, "utf8"), '{"ttsProvider":"qwen"}');
  // Fresh preview must remain
  assert.equal(await fs.readFile(freshPrevFile, "utf8"), "{}");
});
