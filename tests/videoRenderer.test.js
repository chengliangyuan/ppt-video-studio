import test from "node:test";
import assert from "node:assert/strict";

import {
  VIDEO_EXPORT_SIZE,
  buildExportDownloadUrl,
  pollServerRenderJob,
  replaceVideoExtension,
  shouldUploadSlideSnapshot,
} from "../src/videoRenderer.js";

test("replaceVideoExtension swaps video suffix safely", () => {
  assert.equal(replaceVideoExtension("施工方案.webm", "mp4"), "施工方案.mp4");
  assert.equal(replaceVideoExtension("施工方案", ".mp4"), "施工方案.mp4");
  assert.equal(replaceVideoExtension("a/b\\c:webm?.webm", "mp4"), "a-b-c-webm-.mp4");
});

test("buildExportDownloadUrl encodes filenames safely", () => {
  assert.equal(buildExportDownloadUrl("示例 课件.mp4"), "/api/exports/%E7%A4%BA%E4%BE%8B%20%E8%AF%BE%E4%BB%B6.mp4");
});

test("video export defaults to 1080p", () => {
  assert.deepEqual(VIDEO_EXPORT_SIZE, {
    width: 1920,
    height: 1080,
    frameRate: 12,
  });
});

test("202 accepted is not treated as completed TTS asset payload", async () => {
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../src/videoRenderer.js", import.meta.url), "utf8"),
  );

  assert.match(source, /response\.status === 202/);
  assert.match(source, /if \(response\.ok\)/);
});

test("server fast render sends the selected export mode and never silently falls back to local recorder", async () => {
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../src/videoRenderer.js", import.meta.url), "utf8"),
  );

  assert.match(source, /exportMode: project\.videoExportMode \|\| "compatible"/);
  assert.doesNotMatch(source, /falling back to local recorder/i);
  assert.match(source, /export async function renderProjectToVideo\(project, options = \{\}\) \{\s*return renderProjectToVideoFast\(project, options\);\s*\}/u);
});

test("pollServerRenderJob polls queued -> running -> done and reports mapped progress", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const responses = [
    { status: "queued", progress: 0, phase: "queued", message: "已排队" },
    { status: "running", progress: 50, phase: "segments", message: "分段合成中" },
    {
      status: "done",
      progress: 100,
      phase: "done",
      result: {
        fileName: "demo.mp4",
        sizeBytes: 12345,
        mimeType: "video/mp4",
        exportMode: "compatible",
        mergeStrategy: "copy",
        downloadUrl: "/api/exports/demo.mp4",
      },
    },
  ];
  let callIndex = 0;
  globalThis.fetch = async () => {
    const payload = responses[Math.min(callIndex, responses.length - 1)];
    callIndex += 1;
    return {
      ok: true,
      status: 200,
      async json() {
        return payload;
      },
    };
  };

  const progressEvents = [];
  const result = await pollServerRenderJob("job-123", {
    pollIntervalMs: 5,
    progressRange: [0.4, 1],
    onProgress(event) {
      progressEvents.push(event);
    },
  });

  assert.equal(callIndex, 3);
  assert.equal(result.directSaved, true);
  assert.equal(result.fileName, "demo.mp4");
  assert.equal(result.downloadUrl, "/api/exports/demo.mp4");
  assert.equal(result.mergeStrategy, "copy");
  assert.equal(progressEvents.length, 3);
  assert.equal(Math.round(progressEvents[1].progress * 100), 70);
  assert.equal(progressEvents[2].progress, 1);
});

test("pollServerRenderJob throws explicitly when server render job fails", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        status: "error",
        progress: 42,
        error: "FFmpeg 编码失败：磁盘不足",
      };
    },
  });

  await assert.rejects(
    () => pollServerRenderJob("job-err", { pollIntervalMs: 5 }),
    /FFmpeg 编码失败：磁盘不足/,
  );
});

test("non-macOS skips quicklook range preview request in main.js", async () => {
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../src/main.js", import.meta.url), "utf8"),
  );

  assert.match(source, /function supportsQuickLookLeadPreview\(\)/);
  assert.match(source, /serverPlatform === "darwin"/);
  assert.match(source, /if \(!supportsQuickLookLeadPreview\(\)\) \{\s*return null;\s*\}/u);
});

test("shouldUploadSlideSnapshot skips uploading snapshots that are already ready on server", () => {
  assert.equal(shouldUploadSlideSnapshot({ url: "/api/render/snapshots/p1/0001.png", serverReady: true }), false);
  assert.equal(shouldUploadSlideSnapshot({ url: "blob:local", serverReady: false }), true);
  assert.equal(shouldUploadSlideSnapshot({ url: "blob:local" }), true);
  assert.equal(shouldUploadSlideSnapshot(null), false);
});
