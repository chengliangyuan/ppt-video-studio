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
  CAPTION_MAX_LINES_PER_CUE,
  CAPTION_MAX_LINE_UNITS,
  LOUDNORM_FILTER,
  buildAssDocument,
  buildBgmMixFilterComplex,
  buildCompatibleH264Args,
  buildFastConcatMp4OutputArgs,
  buildSegmentAss,
  buildSegmentFilterComplex,
  buildSegmentOutputArgs,
  buildXfadeFilterComplex,
  createRenderJobManager,
  formatAssTimestamp,
  measureCaptionUnits,
  parseFfmpegProgressLine,
  resolveAssStyleDefinition,
  resolveFastRenderSegmentConcurrency,
  resolveSubtitleForceStyle,
  splitCaptionCues,
  wrapCaptionLines,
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
  assert.equal(h264Args[timescaleIndex + 1], "15360");

  const pixFmtIndex = h264Args.indexOf("-pix_fmt");
  assert.notEqual(pixFmtIndex, -1);
  assert.equal(h264Args[pixFmtIndex + 1], "yuv420p");

  const segmentArgs = buildSegmentOutputArgs("/tmp/seg.mp4");
  assert.equal(segmentArgs.includes("-threads"), true);
  assert.equal(segmentArgs.includes("-video_track_timescale"), true);
  assert.equal(segmentArgs.includes("yuv420p"), true);

  const singleFilter = buildSegmentFilterComplex({ audioInputCount: 1, captionStyleId: "clean-bottom", srtPath: "" });
  assert.match(singleFilter, /loudnorm=I=-16:TP=-1\.5:LRA=11,.*aresample=async=1:first_pts=0\[a\]/);
  assert.match(singleFilter, /format=yuv420p\[v\]/);

  const multiFilter = buildSegmentFilterComplex({ audioInputCount: 3, captionStyleId: "clean-bottom", srtPath: "" });
  assert.match(multiFilter, /concat=n=3:v=0:a=1,loudnorm=I=-16:TP=-1\.5:LRA=11,.*aresample=async=1:first_pts=0\[a\]/);

  const assFilter = buildSegmentFilterComplex({
    audioInputCount: 1,
    captionStyleId: "clean-bottom",
    assPath: "/tmp/seg.ass",
    srtPath: "/tmp/seg.srt",
  });
  assert.match(assFilter, /ass='\/tmp\/seg\.ass'/);
  assert.doesNotMatch(assFilter, /subtitles=/);

  const concatArgs = buildFastConcatMp4OutputArgs("/tmp/out.mp4");
  assert.deepEqual(concatArgs.slice(0, 4), ["-c", "copy", "-movflags", "+faststart"]);
  assert.equal(LOUDNORM_FILTER, "loudnorm=I=-16:TP=-1.5:LRA=11");
});

test("ASS builder emits 1920x1080 PlayRes, single-line cues, lowered MarginV, WrapStyle 1, and accurate timestamps", () => {
  assert.equal(formatAssTimestamp(0), "0:00:00.00");
  assert.equal(formatAssTimestamp(62.55), "0:01:02.55");

  const ass = buildAssDocument(
    [
      { text: "第一句字幕。", startSec: 0, endSec: 2.25 },
      { text: "第二句{测试}\n换行", startSec: 2.5, endSec: 5.1 },
    ],
    { captionStyleId: "contrast-bold", platform: "linux" },
  );
  assert.match(ass, /PlayResX: 1920/);
  assert.match(ass, /PlayResY: 1080/);
  assert.match(ass, /WrapStyle: 1/);
  assert.doesNotMatch(ass, /WrapStyle: 2/);
  assert.match(ass, /Style: Default,Noto Sans CJK SC,64,.*,120,120,62,1/);
  assert.doesNotMatch(ass, /\\N/);
  assert.match(ass, /Dialogue: 0,0:00:00\.00,0:00:02\.25,Default,,0,0,0,,第一句字幕。/);
  // "第二句{测试}\n换行" (7 chars + 2 chars, span 2.6s) splits into two single-line cues without \N
  assert.match(ass, /Dialogue: 0,0:00:02\.50,0:00:04\.52,Default,,0,0,0,,第二句\\\{测试\\\}/);
  assert.match(ass, /Dialogue: 0,0:00:04\.52,0:00:05\.10,Default,,0,0,0,,换行/);

  const segAss = buildSegmentAss([
    { durationSec: 3.0, captionSegments: [{ text: "页1", startSec: 0, endSec: 2.5 }] },
    { durationSec: 4.0, captionSegments: [{ text: "页2", startSec: 0, endSec: 3.0 }] },
  ]);
  assert.match(segAss, /Dialogue: 0,0:00:00\.00,0:00:02\.50,Default,,0,0,0,,页1/);
  assert.match(segAss, /Dialogue: 0,0:00:03\.00,0:00:06\.00,Default,,0,0,0,,页2/);
});

test("caption splitting produces single-line cues within the 24-unit budget without \\N and preserves total duration", () => {
  assert.equal(CAPTION_MAX_LINE_UNITS, 24);
  assert.equal(CAPTION_MAX_LINES_PER_CUE, 1);

  const longSentence =
    "把项目地址直接发给电脑版豆包，告诉它你想把这个项目装到电脑上，它会读懂仓库里的教程，一步一步带着你操作。";
  const lines = wrapCaptionLines(longSentence);
  assert.ok(lines.length >= 2, "long sentence should split into multiple single-line chunks");
  for (const line of lines) {
    assert.ok(measureCaptionUnits(line) <= 24, `line exceeds 24-unit budget: ${line} (${measureCaptionUnits(line)})`);
    assert.equal(line.includes("\n"), false, "chunk must not contain newline");
    assert.equal(line.includes("\\N"), false, "chunk must not contain ASS \\N");
  }
  assert.equal(lines.join(""), longSentence, "splitting must not drop or add characters");

  const cues = splitCaptionCues([{ text: longSentence, startSec: 0, endSec: 9 }]);
  assert.equal(cues.length, lines.length, "each single-line chunk should become its own cue");
  assert.equal(cues[0].startSec, 0);
  assert.equal(cues[cues.length - 1].endSec, 9);
  let totalDuration = 0;
  for (let i = 0; i < cues.length; i += 1) {
    const cue = cues[i];
    if (i > 0) {
      assert.equal(cue.startSec, cues[i - 1].endSec, "split cues must be time-contiguous");
    }
    assert.ok(cue.endSec > cue.startSec, "each cue must have positive duration");
    totalDuration += cue.endSec - cue.startSec;
    assert.equal(cue.text.split("\n").length, 1, "each cue must be strictly single-line");
    assert.equal(cue.text.includes("\\N"), false, "cue text must not contain \\N");
    assert.ok(
      measureCaptionUnits(cue.text) <= 24,
      `cue exceeds 24-unit budget: ${cue.text} (${measureCaptionUnits(cue.text)})`,
    );
  }
  assert.ok(Math.abs(totalDuration - 9) < 1e-6, `total allocated duration should stay 9s, got ${totalDuration}`);

  const ass = buildAssDocument([{ text: longSentence, startSec: 0, endSec: 9 }]);
  const dialogueLines = ass.split("\n").filter((line) => line.startsWith("Dialogue:"));
  assert.equal(dialogueLines.length, cues.length);
  for (const dialogueLine of dialogueLines) {
    assert.equal(dialogueLine.includes("\\N"), false, `ASS dialogue must not contain \\N: ${dialogueLine}`);
  }
  assert.match(ass, /WrapStyle: 1/);
});

test("splitCaptionCues strictly enforces <= 24 units and single-line output on punctuation/ASCII/newline edge cases", () => {
  const samples = [
    "," + "中".repeat(19) + "abcdefgh" + "文",
    "A".repeat(100),
    "第一行内容12345\n第二行内容ABCDE\r\n第三行：请核对安全规范与操作手册中的关键条款，确保现场零事故。",
  ];

  for (const text of samples) {
    const cues = splitCaptionCues([{ text, startSec: 1.5, endSec: 11.5 }]);
    assert.ok(cues.length >= 2, `expected multiple cues for: ${text}`);
    assert.equal(cues[0].startSec, 1.5);
    assert.equal(cues[cues.length - 1].endSec, 11.5);
    let durationSum = 0;
    for (let i = 0; i < cues.length; i += 1) {
      const cue = cues[i];
      if (i > 0) {
        assert.equal(cue.startSec, cues[i - 1].endSec);
      }
      durationSum += cue.endSec - cue.startSec;
      assert.equal(cue.text.includes("\n"), false);
      assert.equal(cue.text.includes("\r"), false);
      assert.equal(cue.text.includes("\\N"), false);
      assert.ok(
        measureCaptionUnits(cue.text) <= 24,
        `edge-case cue exceeded 24 units: ${cue.text} (${measureCaptionUnits(cue.text)})`,
      );
    }
    assert.ok(Math.abs(durationSum - 10) < 1e-6);
  }
});

test("main ASS styles lower MarginV (54 / 62) with WrapStyle 1 while leaving 16/17pt force_style untouched", () => {
  const defaultStyle = resolveAssStyleDefinition("clean-bottom", "linux");
  const glassStyle = resolveAssStyleDefinition("glass-box", "linux");
  const contrastStyle = resolveAssStyleDefinition("contrast-bold", "linux");
  const fallbackStyle = resolveAssStyleDefinition("unknown-style", "linux");

  assert.equal(defaultStyle.marginV, 54);
  assert.equal(glassStyle.marginV, 54);
  assert.equal(contrastStyle.marginV, 62);
  assert.equal(fallbackStyle.marginV, 54);

  const defaultAss = buildAssDocument([{ text: "测试", startSec: 0, endSec: 1 }], { captionStyleId: "clean-bottom", platform: "linux" });
  const glassAss = buildAssDocument([{ text: "测试", startSec: 0, endSec: 1 }], { captionStyleId: "glass-box", platform: "linux" });
  const contrastAss = buildAssDocument([{ text: "测试", startSec: 0, endSec: 1 }], { captionStyleId: "contrast-bold", platform: "linux" });

  assert.match(defaultAss, /WrapStyle: 1/);
  assert.match(defaultAss, /Style: Default,Noto Sans CJK SC,60,.*,120,120,54,1/);
  assert.match(glassAss, /WrapStyle: 1/);
  assert.match(glassAss, /Style: Default,Noto Sans CJK SC,60,.*,120,120,54,1/);
  assert.match(contrastAss, /WrapStyle: 1/);
  assert.match(contrastAss, /Style: Default,Noto Sans CJK SC,64,.*,120,120,62,1/);

  // Non-main 16/17pt force_style definitions remain untouched
  assert.match(resolveSubtitleForceStyle("clean-bottom", "linux"), /MarginV=24,FontName=Noto Sans CJK SC,FontSize=16,/);
  assert.match(resolveSubtitleForceStyle("glass-box", "linux"), /MarginV=24,FontName=Noto Sans CJK SC,FontSize=16,/);
  assert.match(resolveSubtitleForceStyle("contrast-bold", "linux"), /MarginV=26,FontName=Noto Sans CJK SC,FontSize=17,/);
});

test("caption box colours are translucent in both ASS style and force_style paths", () => {
  const style = resolveAssStyleDefinition("clean-bottom", "linux");
  assert.match(style.outlineColour, /^&H[1-9A-F][0-9A-F]/, "outline (box) colour must carry alpha");
  assert.equal(style.outlineColour.slice(0, 4), style.backColour.slice(0, 4), "box alpha must agree in both colour fields");
});

test("BGM mix and xfade filter builders construct accurate offsets, acrossfade, and amix chains", () => {
  const bgmFilter = buildBgmMixFilterComplex({ bgmVolume: 0.12 });
  assert.match(bgmFilter, /volume=0\.120\[bgm_bed\]/);
  assert.match(bgmFilter, /amix=inputs=2:duration=first:dropout_transition=2:normalize=0/);

  const xfade = buildXfadeFilterComplex({
    segmentDurations: [4.0, 5.0, 3.0],
    transition: "fade",
    transitionDurationSec: 0.5,
  });
  assert.equal(xfade.videoMapLabel, "[v_out]");
  assert.equal(xfade.audioMapLabel, "[a_voice]");
  assert.equal(xfade.effectiveTransitions.length, 2);
  // Boundary 1: offset = 4.0 - 0.5 = 3.5; cumulative = 4.0 + 5.0 - 0.5 = 8.5
  assert.equal(xfade.effectiveTransitions[0].offsetSec, 3.5);
  // Boundary 2: offset = 8.5 - 0.5 = 8.0; cumulative = 8.5 + 3.0 - 0.5 = 11.0
  assert.equal(xfade.effectiveTransitions[1].offsetSec, 8.0);
  assert.equal(xfade.totalDurationSec, 11.0);
  assert.match(xfade.filterComplex, /xfade=transition=fade:duration=0\.500:offset=3\.500\[vx_1\]/);
  assert.match(xfade.filterComplex, /acrossfade=d=0\.500:c1=tri:c2=tri\[ax_1\]/);
  assert.match(xfade.filterComplex, /xfade=transition=fade:duration=0\.500:offset=8\.000\[v_out\]/);

  const xfadeWithBgm = buildXfadeFilterComplex({
    segmentDurations: [3.0, 3.0],
    transition: "fade",
    transitionDurationSec: 0.5,
    bgmInputIndex: 2,
    bgmVolume: 0.15,
  });
  assert.equal(xfadeWithBgm.audioMapLabel, "[a_out]");
  assert.match(xfadeWithBgm.filterComplex, /\[2:a\]aresample=async=1:first_pts=0,volume=0\.150\[bgm_bed\]/);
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

test("real FFmpeg E2E supports xfade transition and bgm-mix merge strategies with ASS subtitles", { timeout: 30000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "ppt-render-p2-"));
  const exportsDir = path.join(directory, "Downloads");
  const configDir = path.join(directory, "config");
  const projectsDir = path.join(directory, "projects");
  const root = fileURLToPath(new URL("../", import.meta.url));
  const generatedAudioDir = path.join(root, "generated", "audio");
  const testAudioName = `test-p2-${Date.now()}.wav`;
  const testAudioPath = path.join(generatedAudioDir, testAudioName);
  const testBgmPath = path.join(directory, "bgm.wav");
  const testImagePath = path.join(directory, "slide.png");

  await fs.mkdir(exportsDir, { recursive: true });
  await fs.mkdir(configDir, { recursive: true });
  await fs.mkdir(projectsDir, { recursive: true });
  await fs.mkdir(generatedAudioDir, { recursive: true });

  await execFileAsync(ffmpegPath, [
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=0x164a4a:s=320x180:d=0.1",
    "-frames:v",
    "1",
    testImagePath,
  ]);
  await execFileAsync(ffmpegPath, [
    "-y",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=44100:duration=1.2",
    testAudioPath,
  ]);
  await execFileAsync(ffmpegPath, [
    "-y",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=220:sample_rate=44100:duration=1.0",
    testBgmPath,
  ]);
  const pngBuffer = await fs.readFile(testImagePath);
  const bgmBuffer = await fs.readFile(testBgmPath);

  const server = spawn(process.execPath, ["server/devServer.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: "0",
      PPT_VIDEO_STUDIO_CONFIG_DIR: configDir,
      PPT_VIDEO_STUDIO_EXPORTS_DIR: exportsDir,
      PPT_VIDEO_STUDIO_PROJECTS_DIR: projectsDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  const projectId = `test-p2-${Date.now()}`;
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

  // Upload 2 snapshots + BGM
  for (let index = 0; index < 2; index += 1) {
    const res = await fetch(`${base}/api/render/snapshot?projectId=${encodeURIComponent(projectId)}&index=${index}`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: pngBuffer,
    });
    assert.equal(res.status, 200);
  }
  const bgmRes = await fetch(`${base}/api/projects/${encodeURIComponent(projectId)}/bgm?fileName=bgm.wav`, {
    method: "POST",
    body: bgmBuffer,
  });
  assert.equal(bgmRes.status, 200);

  async function runJob(body) {
    const submitRes = await fetch(`${base}/api/render/video-fast`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(submitRes.status, 202);
    const { jobId } = await submitRes.json();
    for (let attempt = 0; attempt < 80; attempt += 1) {
      const job = await (await fetch(`${base}/api/render/jobs/${encodeURIComponent(jobId)}`)).json();
      if (job.status === "done" || job.status === "error") {
        return job;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw new Error("Render job timed out");
  }

  const baseSlides = [
    {
      index: 0,
      slideId: "s1",
      audioUrl: `/generated/audio/${testAudioName}`,
      durationSec: 1.2,
      captionSegments: [{ text: "Slide One", startSec: 0, endSec: 1.0 }],
    },
    {
      index: 1,
      slideId: "s2",
      audioUrl: `/generated/audio/${testAudioName}`,
      durationSec: 1.2,
      captionSegments: [{ text: "Slide Two", startSec: 0, endSec: 1.0 }],
    },
  ];

  // 1. xfade only
  const xfadeJob = await runJob({
    projectId,
    title: "xfade-test",
    fileName: "xfade-test.mp4",
    exportMode: "compatible",
    subtitleEnabled: true,
    captionStyleId: "clean-bottom",
    transition: "fade",
    transitionDurationSec: 0.4,
    bgmEnabled: false,
    slides: baseSlides,
  });
  assert.equal(xfadeJob.status, "done", xfadeJob.error || "");
  assert.equal(xfadeJob.result.mergeStrategy, "xfade");
  assert.ok(xfadeJob.result.sizeBytes > 1000);

  // 2. bgm-mix only (transition: none)
  const bgmJob = await runJob({
    projectId,
    title: "bgm-test",
    fileName: "bgm-test.mp4",
    exportMode: "compatible",
    subtitleEnabled: false,
    transition: "none",
    bgmEnabled: true,
    bgmVolume: 0.12,
    slides: baseSlides,
  });
  assert.equal(bgmJob.status, "done", bgmJob.error || "");
  assert.equal(bgmJob.result.mergeStrategy, "bgm-mix");
  assert.ok(bgmJob.result.sizeBytes > 1000);
});
