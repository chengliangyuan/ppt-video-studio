import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import ffmpegPath from "ffmpeg-static";
import {
  buildCompatibleH264Args,
  buildFastConcatMp4OutputArgs,
  buildSegmentFilterComplex,
  buildSegmentOutputArgs,
  createRenderJobManager,
  parseFfmpegProgressLine,
  resolveFastRenderSegmentConcurrency,
} from "../server/renderPipeline.mjs";

const execFileAsync = promisify(execFile);

test("resolveFastRenderSegmentConcurrency caps concurrency cleanly for low-core boxes", () => {
  assert.equal(resolveFastRenderSegmentConcurrency(1), 1);
  assert.equal(resolveFastRenderSegmentConcurrency(2), 1);
  assert.equal(resolveFastRenderSegmentConcurrency(3), 1);
  assert.equal(resolveFastRenderSegmentConcurrency(4), 2);
  assert.equal(resolveFastRenderSegmentConcurrency(8), 2);
  assert.equal(resolveFastRenderSegmentConcurrency(16), 2);
});

test("segment encoding args unify timescale, yuv420p, threads and aresample for copy concat", () => {
  const h264Args = buildCompatibleH264Args();
  const threadsIndex = h264Args.indexOf("-threads");
  assert.notEqual(threadsIndex, -1);
  assert.equal(h264Args[threadsIndex + 1], "2");

  const timescaleIndex = h264Args.indexOf("-video_track_timescale");
  assert.notEqual(timescaleIndex, -1);
  assert.equal(h264Args[timescaleIndex + 1], "90000");

  const pixFmtIndex = h264Args.indexOf("-pix_fmt");
  assert.notEqual(pixFmtIndex, -1);
  assert.equal(h264Args[pixFmtIndex + 1], "yuv420p");

  const segmentArgs = buildSegmentOutputArgs("/tmp/seg.mp4");
  assert.equal(segmentArgs.includes("-threads"), true);
  assert.equal(segmentArgs.includes("-video_track_timescale"), true);
  assert.equal(segmentArgs.includes("yuv420p"), true);

  const singleFilter = buildSegmentFilterComplex({ audioInputCount: 1, captionStyleId: "clean-bottom", srtPath: "" });
  assert.match(singleFilter, /aresample=async=1:first_pts=0\[a\]/);
  assert.match(singleFilter, /format=yuv420p\[v\]/);

  const multiFilter = buildSegmentFilterComplex({ audioInputCount: 3, captionStyleId: "clean-bottom", srtPath: "" });
  assert.match(multiFilter, /concat=n=3:v=0:a=1,aresample=async=1:first_pts=0\[a\]/);

  const concatArgs = buildFastConcatMp4OutputArgs("/tmp/out.mp4");
  assert.deepEqual(concatArgs.slice(0, 4), ["-c", "copy", "-movflags", "+faststart"]);
});

test("parseFfmpegProgressLine parses out_time_us, out_time and progress=end", () => {
  assert.deepEqual(parseFfmpegProgressLine("out_time_us=12500000"), { outTimeSec: 12.5 });
  assert.deepEqual(parseFfmpegProgressLine("out_time=00:01:02.500000"), { outTimeSec: 62.5 });
  assert.deepEqual(parseFfmpegProgressLine("progress=end"), { ended: true });
  assert.equal(parseFfmpegProgressLine("out_time_us=N/A"), null);
  assert.equal(parseFfmpegProgressLine("frame=42"), null);
});

test("createRenderJobManager tracks queued -> running -> done/error and queues serially", async () => {
  const manager = createRenderJobManager();
  let releaseFirst;
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });

  const job1 = manager.submit(async (onProgress) => {
    onProgress({ progress: 35, phase: "segments", message: "段 1/2" });
    await firstGate;
    onProgress({ progress: 92, phase: "merging", message: "合并中" });
    return { fileName: "first.mp4" };
  });

  const job2 = manager.submit(async () => {
    throw new Error("模拟渲染失败");
  });

  assert.equal(job1.status, "queued");
  assert.equal(job2.status, "queued");

  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(manager.get(job1.jobId).status, "running");
  assert.equal(manager.get(job1.jobId).progress, 35);
  assert.equal(manager.get(job2.jobId).status, "queued");

  releaseFirst();
  await new Promise((resolve) => setTimeout(resolve, 40));

  const done1 = manager.get(job1.jobId);
  assert.equal(done1.status, "done");
  assert.equal(done1.progress, 100);
  assert.deepEqual(done1.result, { fileName: "first.mp4" });

  const err2 = manager.get(job2.jobId);
  assert.equal(err2.status, "error");
  assert.equal(err2.error, "模拟渲染失败");
});

test("async render HTTP flow returns 202, reports real progress, merges with -c copy, and serves download", { timeout: 30000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "ppt-render-http-"));
  const exportsDir = path.join(directory, "Downloads");
  const configDir = path.join(directory, "config");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const generatedAudioDir = path.join(root, "generated", "audio");
  const testAudioName = `test-render-${Date.now()}.wav`;
  const testAudioPath = path.join(generatedAudioDir, testAudioName);
  const testImagePath = path.join(directory, "slide.png");

  await fs.mkdir(exportsDir, { recursive: true });
  await fs.mkdir(configDir, { recursive: true });
  await fs.mkdir(generatedAudioDir, { recursive: true });

  await execFileAsync(ffmpegPath, [
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=0x1a9887:s=320x180:d=0.1",
    "-frames:v",
    "1",
    testImagePath,
  ]);
  await execFileAsync(ffmpegPath, [
    "-y",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=24000:cl=mono",
    "-t",
    "0.5",
    testAudioPath,
  ]);
  const pngBuffer = await fs.readFile(testImagePath);

  const server = spawn(process.execPath, ["server/devServer.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: "0",
      PPT_VIDEO_STUDIO_CONFIG_DIR: configDir,
      PPT_VIDEO_STUDIO_EXPORTS_DIR: exportsDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  const projectId = `test-render-${Date.now()}`;
  const uploadedAssetsDir = path.join(root, ".tmp-video-cache", "server-render-assets", projectId);

  t.after(async () => {
    server.kill();
    await exited;
    await fs.rm(directory, { recursive: true, force: true });
    await fs.unlink(testAudioPath).catch(() => undefined);
    await fs.rm(uploadedAssetsDir, { recursive: true, force: true }).catch(() => undefined);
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

  // Invalid render request returns 400 synchronously
  const emptyRes = await fetch(`${base}/api/render/video-fast`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId, slides: [] }),
  });
  assert.equal(emptyRes.status, 400);

  // Unknown job returns 404
  assert.equal((await fetch(`${base}/api/render/jobs/nonexistent-job`)).status, 404);

  // Upload 13 snapshots so FAST_RENDER_SEGMENT_SLIDE_COUNT=12 produces 2 segments (12 + 1)
  // exercising both multi-audio concat and single-audio aresample + multi-segment -c copy merge
  const slideCount = 13;
  for (let index = 0; index < slideCount; index += 1) {
    const uploadRes = await fetch(`${base}/api/render/snapshot?projectId=${encodeURIComponent(projectId)}&index=${index}`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: pngBuffer,
    });
    assert.equal(uploadRes.status, 200);
  }

  // Submit async render job
  const submitRes = await fetch(`${base}/api/render/video-fast`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId,
      title: "异步测试课件",
      fileName: "异步测试课件.mp4",
      exportMode: "compatible",
      subtitleEnabled: false,
      captionStyleId: "clean-bottom",
      slides: Array.from({ length: slideCount }, (_, index) => ({
        index,
        slideId: `s${index + 1}`,
        audioUrl: `/generated/audio/${testAudioName}`,
        durationSec: 0.3,
        captionSegments: [],
      })),
    }),
  });
  assert.equal(submitRes.status, 202);
  const submitPayload = await submitRes.json();
  assert.ok(submitPayload.jobId);

  let finalJob = null;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const pollRes = await fetch(`${base}/api/render/jobs/${encodeURIComponent(submitPayload.jobId)}`);
    assert.equal(pollRes.status, 200);
    const jobPayload = await pollRes.json();
    if (jobPayload.status === "done" || jobPayload.status === "error") {
      finalJob = jobPayload;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }

  assert.ok(finalJob, "Render job should complete within timeout");
  assert.equal(finalJob.status, "done", finalJob.error || "");
  assert.equal(finalJob.progress, 100);
  assert.equal(finalJob.result.mergeStrategy, "copy");
  assert.equal(finalJob.result.fileName, "异步测试课件.mp4");
  assert.ok(finalJob.result.sizeBytes > 1000);

  // Verify the exported MP4 is listed and downloadable via /api/exports
  const exportsPayload = await (await fetch(`${base}/api/exports`)).json();
  assert.equal(exportsPayload.files.length, 1);
  assert.equal(exportsPayload.files[0].fileName, "异步测试课件.mp4");

  const mp4Res = await fetch(`${base}${finalJob.result.downloadUrl}`);
  assert.equal(mp4Res.status, 200);
  assert.match(mp4Res.headers.get("content-disposition") || "", /^attachment;/);
  const mp4Bytes = Buffer.from(await mp4Res.arrayBuffer());
  assert.equal(mp4Bytes.includes(Buffer.from("ftyp")), true);

  // Failed async render job (missing snapshot) reports error status cleanly
  const failSubmit = await (
    await fetch(`${base}/api/render/video-fast`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectId,
        title: "missing-snap",
        slides: [{ index: 99, slideId: "s99", audioUrl: `/generated/audio/${testAudioName}`, durationSec: 0.5 }],
      }),
    })
  ).json();

  let failedJob = null;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const jobPayload = await (await fetch(`${base}/api/render/jobs/${encodeURIComponent(failSubmit.jobId)}`)).json();
    if (jobPayload.status === "error") {
      failedJob = jobPayload;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  assert.ok(failedJob, "Missing snapshot job should fail");
  assert.equal(failedJob.status, "error");
  assert.match(failedJob.error, /快照还没有上传到服务端/);
});
