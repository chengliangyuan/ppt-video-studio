import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { constants as fsConstants, createReadStream } from "node:fs";
import { createServer } from "node:http";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import ffmpegPath from "ffmpeg-static";
import { buildCaptionTimeline } from "../src/studioModel.js";
import {
  NARRATION_REFINE_CONCURRENCY,
  getAiConfig,
  getProviderLabel,
  hasNarrationProvider,
  loadLocalEnvFile,
  refineSlidesWithConcurrency,
  reviewProjectNarrations,
} from "./modelApis.mjs";
import { createNativePreviewCacheKey, ensureNativePreviewBundle } from "./nativePreview.mjs";
import { resolveFontAssetStatus, resolveUserFontsDir } from "./fontAssets.mjs";
import { resolvePresentationRenderEngineStatus } from "./renderEngine.mjs";
import { createAiSettingsStore } from "./aiSettings.mjs";
import { isLocalRequest, resolvePublicFile } from "./httpSecurity.mjs";
import {
  getProject as loadStoredProject,
  isValidProjectId,
  resolveProjectBgmFile,
  resolveProjectSnapshotFile,
  resolveProjectsDir,
  saveProject,
} from "./projectStore.mjs";
import { resolvePdftoppmBinary } from "./snapshotRenderer.mjs";
import { createResourceRouteHandler } from "./routes/resourceRoutes.mjs";
import {
  FAST_RENDER_SEGMENT_SLIDE_COUNT,
  VIDEO_EXPORT_FRAME_RATE,
  buildBgmMixFilterComplex,
  buildCompatibleAacArgs,
  buildFastConcatMp4OutputArgs,
  buildSegmentAss,
  buildSegmentFilterComplex,
  buildSegmentOutputArgs,
  buildWindowsCompatibleMp4OutputArgs,
  buildXfadeFilterComplex,
  createRenderJobManager,
  normalizeBgmVolume,
  normalizeTransitionDurationSec,
  normalizeVideoExportMode,
  normalizeVideoTransition,
  resolveFastRenderSegmentConcurrency,
  runFfmpegWithProgress,
} from "./renderPipeline.mjs";
import {
  DEFAULT_SENTENCE_PAUSE_MS,
  DEFAULT_SLIDE_PAUSE_MS,
  measureAudioDurationSec,
  normalizePauseMs,
  resolveTtsCacheDir,
  synthesizeSlideBySentence,
} from "./ttsPipeline.mjs";
import {
  DEFAULT_EDGE_TTS_VOICE,
  EDGE_TTS_VOICES,
  createLockedTtsSession,
  isAzureTtsAvailable,
  resolveTtsAvailability,
} from "./tts/index.mjs";
import {
  getDiskUsage,
  resolveCacheMaxAgeMs,
  resolveTtsCacheMaxBytes,
  runDiskCleanup,
  scheduleDiskCleanup,
} from "./diskCleanup.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const generatedAudioDir = path.join(projectRoot, "generated", "audio");
const generatedNativePreviewDir = path.join(projectRoot, "generated", "native-preview");
const tempAudioDir = path.join(projectRoot, ".tmp-audio-cache");
const tempVideoDir = path.join(projectRoot, ".tmp-video-cache");
const localEnvPath = path.join(projectRoot, ".env.local");
const downloadsDir = process.env.PPT_VIDEO_STUDIO_EXPORTS_DIR || path.join(homedir(), "Downloads");
const projectsDir = resolveProjectsDir();
const ttsCacheDir = resolveTtsCacheDir();
const userFontsDir = resolveUserFontsDir();
const port = Number(process.env.PORT || 5173);
const aiSettings = createAiSettingsStore();
const nativePreviewJobs = new Map();
const ttsJobs = new Map();
const renderJobs = createRenderJobManager();
const TTS_JOB_CONCURRENCY = 2;
const FAST_RENDER_SEGMENT_CONCURRENCY = resolveFastRenderSegmentConcurrency();

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".m4a": "audio/mp4",
  ".mjs": "text/javascript; charset=utf-8",
  ".mp4": "video/mp4",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".plist": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wav": "audio/wav",
};

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  response.end(body);
}

function sendText(response, statusCode, message) {
  response.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": Buffer.byteLength(message),
    "Cache-Control": "no-store",
  });
  response.end(message);
}

async function fileExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

const DEFAULT_NARRATION_VOICE_PROFILE = Object.freeze({
  tone: "清晰、稳重、适合培训与汇报讲解",
});

function resolveTtsVoiceProfile(options = {}) {
  const rawProvider = String(options?.ttsProvider || "").trim().toLowerCase();
  const hadLegacyQwen = rawProvider === "qwen" || Boolean(options?.voiceId) || Boolean(options?.qwenFixedVoice);
  const ttsProvider =
    rawProvider === "edge" || rawProvider === "azure" || rawProvider === "custom" ? rawProvider : "";
  const rawEdgeVoice = String(options?.edgeVoice || options?.azureVoice || "").trim();
  const edgeVoice = rawEdgeVoice || (hadLegacyQwen ? DEFAULT_EDGE_TTS_VOICE : "");
  const customTtsVoice = String(options?.customTtsVoice || "").trim();

  return {
    ttsProvider,
    edgeVoice,
    azureVoice: edgeVoice,
    customTtsVoice,
  };
}

function sanitizeNarrationText(value) {
  return String(value)
    .replace(/\s+/g, " ")
    .replace(/[^\S\r\n]+/g, " ")
    .trim();
}

async function ensureAudioAsset(slide, lockedSession, options = {}) {
  const narration = sanitizeNarrationText(slide.narration);
  if (!narration) {
    throw new Error(`幻灯片 ${slide.id} 没有可生成语音的文稿。`);
  }

  const sentencePauseMs = normalizePauseMs(options.sentencePauseMs, DEFAULT_SENTENCE_PAUSE_MS);
  const slidePauseMs = normalizePauseMs(options.slidePauseMs, DEFAULT_SLIDE_PAUSE_MS);

  if (lockedSession.provider.isAvailable(lockedSession.settingsSnapshot)) {
    const asset = await synthesizeSlideBySentence({
      slide: { ...slide, narration },
      lockedSession,
      ttsCacheDir,
      generatedAudioDir,
      ffmpegBin: ffmpegPath || "",
      sentencePauseMs,
      slidePauseMs,
      onLog: options.onLog,
      onFallback: options.onFallback,
    });

    return {
      ...asset,
      voiceName: lockedSession.voice,
    };
  }

  if (lockedSession.providerId === "custom") {
    throw new Error("当前选择了自定义 TTS 引擎，但尚未配置有效的 Base URL，请在「API 设置」中填写或切换为 Edge / Azure 引擎。");
  }

  throw new Error(`当前语音引擎（${lockedSession.providerLabel}）未配置或不可用，请在「API 设置」中完善配置或切换为 Edge 免费引擎。`);
}

function createTtsJobKey(lockedSession, slides, options = {}) {
  const sentencePauseMs = normalizePauseMs(options.sentencePauseMs, DEFAULT_SENTENCE_PAUSE_MS);
  const slidePauseMs = normalizePauseMs(options.slidePauseMs, DEFAULT_SLIDE_PAUSE_MS);
  const cacheMeta = lockedSession.cacheMeta;
  return createHash("sha1")
    .update(
      JSON.stringify({
        v: 4,
        provider: cacheMeta.provider,
        model: cacheMeta.model,
        voice: cacheMeta.voice,
        instructions: cacheMeta.instructions,
        fallbackProviders: lockedSession.fallbackSessions.map((session) => `${session.providerId}:${session.voice}`),
        sentencePauseMs,
        slidePauseMs,
        slides: slides.map((slide) => ({
          id: String(slide?.id || ""),
          narration: sanitizeNarrationText(slide?.narration || ""),
        })),
      }),
    )
    .digest("hex")
    .slice(0, 20);
}

async function mapWithConcurrency(items, concurrency, worker) {
  const list = Array.from(items || []);
  if (list.length === 0) {
    return [];
  }

  const limit = Math.max(1, Math.min(Number(concurrency) || 1, list.length));
  const results = new Array(list.length);
  let nextIndex = 0;

  async function runWorker() {
    while (true) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      if (currentIndex >= list.length) {
        return;
      }

      results[currentIndex] = await worker(list[currentIndex], currentIndex);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

async function generateTtsAssets(slides, voiceProfile, onProgress, options = {}) {
  const totalSlides = slides.length;
  let completedSlides = 0;
  // 声音锁定：一轮渲染开始时解析并冻结一次生效引擎、音色与兜底链，整轮共用同一个不可变会话常量
  const lockedSession =
    options.lockedSession ||
    createLockedTtsSession({
      voiceProfile,
      settings: options.config || getAiConfig(),
    });
  const fallbackEvents = [];

  const assets = await mapWithConcurrency(slides, TTS_JOB_CONCURRENCY, async (slide, index) => {
    const slideLabel = `第 ${index + 1}/${totalSlides} 页`;
    const handleLog = (entry) => {
      const text = `${slideLabel}：${entry.message}`;
      console.warn(`[TTS] ${text}`);
      onProgress?.({
        totalSlides,
        completedSlides,
        progress: completedSlides / Math.max(totalSlides, 1),
        message: text,
        log: { ...entry, slideIndex: index + 1, message: text, at: new Date().toISOString() },
      });
    };
    const handleFallback = (event) => {
      const enriched = {
        ...event,
        slideIndex: index + 1,
        message: `${slideLabel}：${event.message}`,
      };
      fallbackEvents.push(enriched);
      onProgress?.({
        totalSlides,
        completedSlides,
        progress: completedSlides / Math.max(totalSlides, 1),
        message: enriched.message,
        fallbackEvent: enriched,
      });
    };

    let asset;
    try {
      asset = await ensureAudioAsset(slide, lockedSession, {
        ...options,
        onLog: handleLog,
        onFallback: handleFallback,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || "未知错误");
      throw new Error(`${slideLabel}${message.startsWith("语音合成") ? " " : "语音生成失败："}${message}`);
    }

    completedSlides += 1;
    const fallbackNote =
      fallbackEvents.length > 0 ? `（含 ${fallbackEvents.length} 句自动兜底）` : "";
    onProgress?.({
      totalSlides,
      completedSlides,
      progress: completedSlides / Math.max(totalSlides, 1),
      message: `正在逐句生成旁白音频（${completedSlides}/${totalSlides}）${fallbackNote}`,
    });
    return asset;
  });

  return assets;
}

async function readRequestBuffer(request, maxBytes = 1024 * 1024 * 1024) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      request.resume();
      const error = new Error("上传内容超过此接口允许的大小。");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}

async function readJsonBody(request) {
  const body = await readRequestBuffer(request, 16 * 1024 * 1024);

  if (body.length === 0) {
    return {};
  }

  return JSON.parse(body.toString("utf8"));
}

function replaceFileExtension(fileName, extension) {
  const normalizedExtension = String(extension).replace(/^\./u, "") || "mp4";
  const sanitizedName = path.basename(String(fileName || "video.webm")).replace(/[\\/:*?"<>|]/g, "-");
  const baseName = sanitizedName.replace(/\.[^.]+$/u, "") || "video";
  return `${baseName}.${normalizedExtension}`;
}

async function allocateDownloadPath(fileName) {
  const safeName = replaceFileExtension(fileName, path.extname(fileName || "video.bin") || ".bin");
  const extension = path.extname(safeName);
  const baseName = extension ? safeName.slice(0, -extension.length) : safeName;
  let targetPath = path.join(downloadsDir, safeName);
  let counter = 1;

  while (await fileExists(targetPath)) {
    targetPath = path.join(downloadsDir, `${baseName} (${counter})${extension}`);
    counter += 1;
  }

  return targetPath;
}

async function saveBufferToDownloads(buffer, fileName) {
  await fs.mkdir(downloadsDir, { recursive: true });
  const targetPath = await allocateDownloadPath(fileName);
  await fs.writeFile(targetPath, buffer);
  return {
    savedPath: targetPath,
    fileName: path.basename(targetPath),
  };
}

async function moveFileToDownloads(sourcePath, fileName) {
  await fs.mkdir(downloadsDir, { recursive: true });

  const safeName = replaceFileExtension(fileName, path.extname(fileName || "video.mp4") || ".mp4");
  const extension = path.extname(safeName);
  const baseName = extension ? safeName.slice(0, -extension.length) : safeName;
  let targetPath = "";

  for (let counter = 0; ; counter += 1) {
    const candidateName = counter === 0 ? safeName : `${baseName} (${counter})${extension}`;
    targetPath = path.join(downloadsDir, candidateName);

    try {
      await fs.link(sourcePath, targetPath);
      break;
    } catch (error) {
      if (error?.code === "EEXIST") {
        continue;
      }

      if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV"].includes(error?.code)) {
        throw error;
      }

      try {
        await fs.copyFile(sourcePath, targetPath, fsConstants.COPYFILE_EXCL);
        break;
      } catch (copyError) {
        if (copyError?.code === "EEXIST") {
          continue;
        }
        throw copyError;
      }
    }
  }

  await fs.unlink(sourcePath).catch(() => undefined);
  const stats = await fs.stat(targetPath);
  return {
    savedPath: targetPath,
    fileName: path.basename(targetPath),
    sizeBytes: stats.size,
  };
}

function sanitizeProjectId(value) {
  return String(value || "project")
    .replace(/[^a-z0-9_-]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "project";
}

async function ensureFastRenderProjectDir(projectId) {
  const normalizedId = sanitizeProjectId(projectId);
  const projectDir = path.join(tempVideoDir, "server-render-assets", normalizedId);
  const snapshotsDir = path.join(projectDir, "snapshots");
  await fs.mkdir(snapshotsDir, { recursive: true });
  return {
    projectDir,
    snapshotsDir,
  };
}

function resolveFastRenderSnapshotPath(projectId, slideIndex) {
  const normalizedId = sanitizeProjectId(projectId);
  return path.join(
    tempVideoDir,
    "server-render-assets",
    normalizedId,
    "snapshots",
    `${String(Number(slideIndex) + 1).padStart(4, "0")}.png`,
  );
}

function resolveFastRenderSnapshotsDir(projectId) {
  const normalizedId = sanitizeProjectId(projectId);
  return path.join(tempVideoDir, "server-render-assets", normalizedId, "snapshots");
}

async function resolveRenderableSnapshotPath(projectId, slideIndex) {
  const fastPath = resolveFastRenderSnapshotPath(projectId, slideIndex);
  if (await fileExists(fastPath)) {
    return fastPath;
  }

  const fileName = `${String(Number(slideIndex) + 1).padStart(4, "0")}.png`;
  const stored = await resolveProjectSnapshotFile(projectsDir, sanitizeProjectId(projectId), fileName);
  if (stored?.targetPath) {
    return stored.targetPath;
  }

  return "";
}

function resolveGeneratedAudioPath(audioUrl) {
  const normalized = String(audioUrl || "");
  if (!normalized.startsWith("/generated/audio/")) {
    throw new Error("快速合成只支持当前服务生成的语音资源。");
  }

  const audioPath = path.resolve(projectRoot, `.${normalized}`);
  if (!audioPath.startsWith(`${generatedAudioDir}${path.sep}`) && audioPath !== generatedAudioDir) {
    throw new Error("语音资源路径无效。");
  }

  return audioPath;
}

function formatSrtTimestamp(seconds) {
  const totalMilliseconds = Math.max(0, Math.round(Number(seconds || 0) * 1000));
  const hours = Math.floor(totalMilliseconds / 3_600_000);
  const minutes = Math.floor((totalMilliseconds % 3_600_000) / 60_000);
  const secs = Math.floor((totalMilliseconds % 60_000) / 1000);
  const milliseconds = totalMilliseconds % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(milliseconds).padStart(3, "0")}`;
}

function buildSlideSrt(captionSegments = []) {
  return captionSegments
    .map((segment, index) => {
      const text = String(segment?.text || "").trim();
      if (!text) {
        return "";
      }

      return [
        String(index + 1),
        `${formatSrtTimestamp(segment.startSec)} --> ${formatSrtTimestamp(segment.endSec)}`,
        text,
        "",
      ].join("\n");
    })
    .filter(Boolean)
    .join("\n");
}

function normalizeSegmentDuration(value) {
  const duration = Number(value);
  return Number.isFinite(duration) && duration > 0 ? Math.max(duration, 0.2) : 0.2;
}

function splitIntoBatches(items, batchSize) {
  const list = Array.from(items || []);
  const size = Math.max(1, Number(batchSize) || 1);
  const batches = [];
  for (let index = 0; index < list.length; index += size) {
    batches.push(list.slice(index, index + size));
  }
  return batches;
}

function escapeConcatFilePath(targetPath) {
  return String(targetPath).replace(/'/g, "'\\''");
}

function buildImageConcatManifest(segmentSlides) {
  const lines = ["ffconcat version 1.0"];

  segmentSlides.forEach((slide) => {
    lines.push(`file '${escapeConcatFilePath(slide.snapshotPath)}'`);
    lines.push(`duration ${normalizeSegmentDuration(slide.durationSec).toFixed(3)}`);
  });

  if (segmentSlides.length > 0) {
    lines.push(`file '${escapeConcatFilePath(segmentSlides[segmentSlides.length - 1].snapshotPath)}'`);
  }

  return `${lines.join("\n")}\n`;
}

function buildSegmentSrt(segmentSlides) {
  const mergedSegments = [];
  let offsetSec = 0;

  segmentSlides.forEach((slide) => {
    const captionSegments = Array.isArray(slide.captionSegments) ? slide.captionSegments : [];
    captionSegments.forEach((segment) => {
      const text = String(segment?.text || "").trim();
      if (!text) {
        return;
      }

      mergedSegments.push({
        startSec: offsetSec + Math.max(0, Number(segment.startSec) || 0),
        endSec: offsetSec + Math.max(0, Number(segment.endSec) || 0),
        text,
      });
    });
    offsetSec += normalizeSegmentDuration(slide.durationSec);
  });

  return buildSlideSrt(mergedSegments);
}

const FFMPEG_EXEC_OPTIONS = { maxBuffer: 16 * 1024 * 1024 };

async function renderFastVideo(payload, options = {}) {
  const onProgress = typeof options.onProgress === "function" ? options.onProgress : null;
  if (!ffmpegPath) {
    throw new Error("当前环境没有可用的 FFmpeg 渲染器。");
  }

  const slides = Array.isArray(payload?.slides) ? payload.slides : [];
  if (slides.length === 0) {
    throw new Error("没有可用于合成视频的页面资源。");
  }

  const projectId = sanitizeProjectId(payload.projectId || payload.title || "project");
  const exportMode = normalizeVideoExportMode(payload.exportMode);
  const transition = normalizeVideoTransition(payload.transition, "none");
  const transitionDurationSec = normalizeTransitionDurationSec(payload.transitionDurationSec);
  const bgmEnabled = Boolean(payload.bgmEnabled);
  const bgmVolume = normalizeBgmVolume(payload.bgmVolume);
  const renderKey = createHash("sha1")
    .update(
      JSON.stringify({
        projectId,
        fileName: payload.fileName || "",
        exportMode,
        transition,
        transitionDurationSec,
        bgmEnabled,
        bgmVolume,
        subtitleEnabled: Boolean(payload.subtitleEnabled),
        captionStyleId: payload.captionStyleId || "",
        slides: slides.map((slide) => ({
          index: Number(slide.index) || 0,
          audioUrl: String(slide.audioUrl || ""),
          durationSec: Number(slide.durationSec) || 0,
          captions: Array.isArray(slide.captionSegments) ? slide.captionSegments.length : 0,
        })),
      }),
    )
    .digest("hex")
    .slice(0, 20);

  const renderDir = path.join(tempVideoDir, "server-render-jobs", `${renderKey}-${randomUUID().slice(0, 8)}`);
  const segmentsDir = path.join(renderDir, "segments");
  const subtitlesDir = path.join(renderDir, "subtitles");
  const manifestsDir = path.join(renderDir, "manifests");
  await fs.mkdir(segmentsDir, { recursive: true });
  await fs.mkdir(subtitlesDir, { recursive: true });
  await fs.mkdir(manifestsDir, { recursive: true });
  await fs.chmod(ffmpegPath, 0o755).catch(() => undefined);

  let mergedPath = "";
  try {
    onProgress?.({
      phase: "preparing",
      progress: 2,
      message: "正在校验页面快照与旁白音频...",
    });

    const preparedSlides = [];

    for (const slide of slides) {
      const slideIndex = Number(slide.index) || 0;
      const snapshotPath = await resolveRenderableSnapshotPath(projectId, slideIndex);
      if (!snapshotPath) {
        throw new Error(`第 ${slideIndex + 1} 页快照还没有上传到服务端。`);
      }

      const audioPath = resolveGeneratedAudioPath(slide.audioUrl);
      if (!(await fileExists(audioPath))) {
        throw new Error(`第 ${slideIndex + 1} 页语音资源不存在。`);
      }

      preparedSlides.push({
        ...slide,
        index: slideIndex,
        snapshotPath,
        audioPath,
        durationSec: normalizeSegmentDuration(slide.durationSec),
        captionSegments: Array.isArray(slide.captionSegments) ? slide.captionSegments : [],
      });
    }

    const bgmFile = bgmEnabled ? await resolveProjectBgmFile(projectsDir, projectId) : null;
    const useBgm = Boolean(bgmFile?.targetPath);
    const useXfade = transition !== "none" && preparedSlides.length >= 2;
    const segmentBatchSize = useXfade ? 1 : FAST_RENDER_SEGMENT_SLIDE_COUNT;

    const slideBatches = splitIntoBatches(preparedSlides, segmentBatchSize);
    const batchDurations = slideBatches.map((batch) =>
      Math.max(
        0.2,
        batch.reduce((sum, slide) => sum + slide.durationSec, 0),
      ),
    );
    const totalDurationSec = Math.max(
      0.2,
      batchDurations.reduce((sum, duration) => sum + duration, 0),
    );
    const batchProgress = new Array(slideBatches.length).fill(0);
    let completedBatches = 0;

    const reportSegmentProgress = () => {
      const weighted =
        batchDurations.reduce((sum, duration, index) => sum + duration * batchProgress[index], 0) / totalDurationSec;
      const overallProgress = 5 + weighted * 80;
      onProgress?.({
        phase: "segments",
        progress: overallProgress,
        message: `正在分段合成视频（已完成 ${completedBatches}/${slideBatches.length} 段）...`,
      });
    };

    onProgress?.({
      phase: "segments",
      progress: 5,
      message: `正在分段合成视频（0/${slideBatches.length} 段，并发 ${FAST_RENDER_SEGMENT_CONCURRENCY}）...`,
    });

    const renderedSegments = await mapWithConcurrency(
      slideBatches,
      FAST_RENDER_SEGMENT_CONCURRENCY,
      async (segmentSlides, batchIndex) => {
        const segmentOrder = String(batchIndex + 1).padStart(4, "0");
        const segmentPath = path.join(segmentsDir, `${segmentOrder}.mp4`);
        const manifestPath = path.join(manifestsDir, `${segmentOrder}.ffconcat`);
        await fs.writeFile(manifestPath, buildImageConcatManifest(segmentSlides), "utf8");

        let assPath = "";
        let srtPath = "";
        if (payload.subtitleEnabled) {
          const segmentAss = buildSegmentAss(segmentSlides, {
            captionStyleId: payload.captionStyleId,
          });
          if (segmentAss.trim()) {
            assPath = path.join(subtitlesDir, `${segmentOrder}.ass`);
            await fs.writeFile(assPath, segmentAss, "utf8");
          } else {
            const segmentSrt = buildSegmentSrt(segmentSlides);
            if (segmentSrt.trim()) {
              srtPath = path.join(subtitlesDir, `${segmentOrder}.srt`);
              await fs.writeFile(srtPath, segmentSrt, "utf8");
            }
          }
        }

        const ffmpegArgs = [
          "-y",
          "-f",
          "concat",
          "-safe",
          "0",
          "-i",
          manifestPath,
        ];

        segmentSlides.forEach((slide) => {
          ffmpegArgs.push("-i", slide.audioPath);
        });

        ffmpegArgs.push(
          "-filter_complex",
          buildSegmentFilterComplex({
            audioInputCount: segmentSlides.length,
            captionStyleId: payload.captionStyleId,
            assPath,
            srtPath,
            loudnorm: true,
          }),
          "-map",
          "[v]",
          "-map",
          "[a]",
          ...buildSegmentOutputArgs(segmentPath),
        );

        const expectedBatchDuration = batchDurations[batchIndex];
        await runFfmpegWithProgress(ffmpegPath, ffmpegArgs, {
          onTimeSec(outTimeSec) {
            const ratio = Math.max(0, Math.min(0.99, outTimeSec / expectedBatchDuration));
            if (ratio > batchProgress[batchIndex]) {
              batchProgress[batchIndex] = ratio;
              reportSegmentProgress();
            }
          },
        });

        batchProgress[batchIndex] = 1;
        completedBatches += 1;
        reportSegmentProgress();
        return segmentPath;
      },
    );

    const concatListPath = path.join(renderDir, "segments.txt");
    await fs.writeFile(
      concatListPath,
      renderedSegments.map((segmentPath) => `file '${segmentPath.replace(/'/g, "'\\''")}'`).join("\n"),
      "utf8",
    );

    await fs.mkdir(downloadsDir, { recursive: true });
    mergedPath = path.join(downloadsDir, `.${renderKey}-${randomUUID()}.partial.mp4`);
    const baseConcatArgs = [
      "-y",
      "-fflags",
      "+genpts",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      concatListPath,
    ];

    let mergeStrategy = "copy";
    let mergeFallbackReason = "";

    const runXfadePass = async (segmentFiles, durations, targetPath, optionsPass = {}) => {
      const xfadePlan = buildXfadeFilterComplex({
        segmentDurations: durations,
        transition,
        transitionDurationSec,
        bgmInputIndex: optionsPass.bgmPath ? segmentFiles.length : -1,
        bgmVolume,
      });

      const xfadeArgs = ["-y"];
      for (const filePath of segmentFiles) {
        xfadeArgs.push("-i", filePath);
      }
      if (optionsPass.bgmPath) {
        xfadeArgs.push("-stream_loop", "-1", "-i", optionsPass.bgmPath);
      }
      xfadeArgs.push(
        "-filter_complex",
        xfadePlan.filterComplex,
        "-map",
        xfadePlan.videoMapLabel,
        "-map",
        xfadePlan.audioMapLabel,
        "-vsync",
        "cfr",
        ...buildWindowsCompatibleMp4OutputArgs(targetPath),
      );

      await runFfmpegWithProgress(ffmpegPath, xfadeArgs, {
        onTimeSec(outTimeSec) {
          optionsPass.onTimeSec?.(outTimeSec, xfadePlan.totalDurationSec);
        },
      });
      return xfadePlan.totalDurationSec;
    };

    if (useXfade) {
      mergeStrategy = useBgm ? "xfade+bgm-mix" : "xfade";
      onProgress?.({
        phase: "merging",
        progress: 86,
        message: useBgm
          ? "正在合成转场动画（xfade）并混入 BGM 背景音乐..."
          : "正在合成页间淡入淡出转场（xfade）...",
      });

      const measuredDurations = await Promise.all(
        renderedSegments.map(async (segmentPath, index) => {
          try {
            return await measureAudioDurationSec(segmentPath, { ffmpegBin: ffmpegPath });
          } catch {
            return batchDurations[index] || 0.5;
          }
        }),
      );

      const XFADE_GROUP_LIMIT = 18;
      if (renderedSegments.length <= XFADE_GROUP_LIMIT) {
        await runXfadePass(renderedSegments, measuredDurations, mergedPath, {
          bgmPath: useBgm ? bgmFile.targetPath : "",
          onTimeSec(outTimeSec, expectedSec) {
            const ratio = Math.max(0, Math.min(1, outTimeSec / Math.max(0.2, expectedSec)));
            onProgress?.({
              phase: "merging",
              progress: 86 + ratio * 11,
              message: useBgm
                ? "正在合成转场动画（xfade）并混入 BGM 背景音乐..."
                : "正在合成页间淡入淡出转场（xfade）...",
            });
          },
        });
      } else {
        // 分组层级 xfade，避免长课件（>18 页）同时打开过多输入流撑爆内存
        const groupFiles = [];
        const groupDurations = [];
        const totalGroups = Math.ceil(renderedSegments.length / XFADE_GROUP_LIMIT);
        for (let groupIndex = 0; groupIndex < totalGroups; groupIndex += 1) {
          const start = groupIndex * XFADE_GROUP_LIMIT;
          const end = Math.min(renderedSegments.length, start + XFADE_GROUP_LIMIT);
          const sliceFiles = renderedSegments.slice(start, end);
          const sliceDurs = measuredDurations.slice(start, end);
          if (sliceFiles.length === 1) {
            groupFiles.push(sliceFiles[0]);
            groupDurations.push(sliceDurs[0]);
            continue;
          }
          const groupOut = path.join(renderDir, `xfade-group-${String(groupIndex + 1).padStart(3, "0")}.mp4`);
          const estDur = await runXfadePass(sliceFiles, sliceDurs, groupOut);
          let actualDur = estDur;
          try {
            actualDur = await measureAudioDurationSec(groupOut, { ffmpegBin: ffmpegPath });
          } catch {
            // keep estimate
          }
          groupFiles.push(groupOut);
          groupDurations.push(actualDur);
          onProgress?.({
            phase: "merging",
            progress: 86 + ((groupIndex + 1) / (totalGroups + 1)) * 8,
            message: `正在合成转场分组（${groupIndex + 1}/${totalGroups}）...`,
          });
        }

        await runXfadePass(groupFiles, groupDurations, mergedPath, {
          bgmPath: useBgm ? bgmFile.targetPath : "",
          onTimeSec(outTimeSec, expectedSec) {
            const ratio = Math.max(0, Math.min(1, outTimeSec / Math.max(0.2, expectedSec)));
            onProgress?.({
              phase: "merging",
              progress: 94 + ratio * 3,
              message: useBgm
                ? "正在完成最终转场与 BGM 混音..."
                : "正在完成最终转场合并...",
            });
          },
        });
      }
    } else if (useBgm) {
      mergeStrategy = "bgm-mix";
      onProgress?.({
        phase: "merging",
        progress: 88,
        message: "正在混入 BGM 背景音乐并封装 MP4...",
      });

      const bgmFilter = buildBgmMixFilterComplex({
        bgmVolume,
        voiceInputLabel: "[0:a]",
        bgmInputLabel: "[1:a]",
        outputLabel: "[a_mix]",
      });

      await runFfmpegWithProgress(
        ffmpegPath,
        [
          ...baseConcatArgs,
          "-stream_loop",
          "-1",
          "-i",
          bgmFile.targetPath,
          "-filter_complex",
          bgmFilter,
          "-map",
          "0:v:0",
          "-map",
          "[a_mix]",
          "-max_muxing_queue_size",
          "1024",
          "-c:v",
          "copy",
          ...buildCompatibleAacArgs(),
          "-movflags",
          "+faststart",
          "-avoid_negative_ts",
          "make_zero",
          "-shortest",
          mergedPath,
        ],
        {
          onTimeSec(outTimeSec) {
            const ratio = Math.max(0, Math.min(1, outTimeSec / totalDurationSec));
            onProgress?.({
              phase: "merging",
              progress: 88 + ratio * 9,
              message: "正在混入 BGM 背景音乐并封装 MP4...",
            });
          },
        },
      );
    } else {
      onProgress?.({
        phase: "merging",
        progress: 89,
        message: "正在无损合并分段视频（-c copy +faststart）...",
      });

      try {
        await runFfmpegWithProgress(
          ffmpegPath,
          [...baseConcatArgs, ...buildFastConcatMp4OutputArgs(mergedPath)],
          {
            onTimeSec(outTimeSec) {
              const ratio = Math.max(0, Math.min(1, outTimeSec / totalDurationSec));
              onProgress?.({
                phase: "merging",
                progress: 89 + ratio * 8,
                message: "正在无损合并分段视频（-c copy +faststart）...",
              });
            },
          },
        );
      } catch (copyError) {
        mergeStrategy = "reencode-fallback";
        mergeFallbackReason = copyError instanceof Error ? copyError.message : String(copyError || "copy 合并失败");
        console.warn(`[renderFastVideo] -c copy 合并失败，自动回退一次重编码合并：${mergeFallbackReason}`);
        await fs.unlink(mergedPath).catch(() => undefined);

        onProgress?.({
          phase: "merging",
          progress: 90,
          message: "无损合并失败，正在自动回退一次重编码合并...",
        });

        await runFfmpegWithProgress(
          ffmpegPath,
          [
            ...baseConcatArgs,
            "-map",
            "0:v:0",
            "-map",
            "0:a:0",
            "-vf",
            `fps=${VIDEO_EXPORT_FRAME_RATE},setpts=PTS-STARTPTS,format=yuv420p`,
            "-af",
            "aresample=async=1:first_pts=0",
            "-vsync",
            "cfr",
            ...buildWindowsCompatibleMp4OutputArgs(mergedPath),
          ],
          {
            onTimeSec(outTimeSec) {
              const ratio = Math.max(0, Math.min(1, outTimeSec / totalDurationSec));
              onProgress?.({
                phase: "merging",
                progress: 90 + ratio * 7,
                message: "无损合并失败，正在自动回退一次重编码合并...",
              });
            },
          },
        );
      }
    }

    onProgress?.({
      phase: "saving",
      progress: 98,
      message: "正在写入成品 MP4 文件...",
    });

    const saveResult = await moveFileToDownloads(
      mergedPath,
      replaceFileExtension(payload.fileName || payload.title || "video.mp4", "mp4"),
    );
    return {
      ...saveResult,
      mimeType: "video/mp4",
      exportMode,
      mergeStrategy,
      mergeFallbackReason,
      downloadUrl: `/api/exports/${encodeURIComponent(saveResult.fileName)}`,
    };
  } finally {
    if (mergedPath) {
      await fs.unlink(mergedPath).catch(() => undefined);
    }
    await fs.rm(renderDir, {
      recursive: true,
      force: true,
    }).catch(() => undefined);
  }
}

function createVideoBufferCacheKey(buffer, fileName) {
  const safeBuffer = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  const headSize = Math.min(safeBuffer.length, 1024 * 1024);
  const tailSize = Math.min(Math.max(safeBuffer.length - headSize, 0), 1024 * 1024);
  const hash = createHash("sha1");

  hash.update(String(fileName || ""));
  hash.update(String(safeBuffer.length));
  hash.update(safeBuffer.subarray(0, headSize));
  if (tailSize > 0) {
    hash.update(safeBuffer.subarray(safeBuffer.length - tailSize));
  }

  return hash.digest("hex").slice(0, 20);
}

async function transcodeWebmToMp4(inputBuffer, fileName) {
  if (!ffmpegPath) {
    throw new Error("当前环境没有可用的 FFmpeg 转码器。");
  }

  const cacheKey = createVideoBufferCacheKey(inputBuffer, fileName);
  const inputPath = path.join(tempVideoDir, `${cacheKey}.webm`);
  const outputPath = path.join(tempVideoDir, `${cacheKey}.mp4`);

  if (!(await fileExists(outputPath))) {
    await fs.writeFile(inputPath, inputBuffer);
    await fs.chmod(ffmpegPath, 0o755).catch(() => undefined);

    try {
      await execFileAsync(ffmpegPath, [
        "-y",
        "-fflags",
        "+genpts",
        "-r",
        String(VIDEO_EXPORT_FRAME_RATE),
        "-i",
        inputPath,
        "-vf",
        `fps=${VIDEO_EXPORT_FRAME_RATE},setpts=PTS-STARTPTS,format=yuv420p`,
        "-af",
        "aresample=async=1:first_pts=0",
        "-vsync",
        "cfr",
        ...buildWindowsCompatibleMp4OutputArgs(outputPath),
      ], FFMPEG_EXEC_OPTIONS);
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown ffmpeg error";
      throw new Error(`MP4 转码失败: ${message}`);
    } finally {
      await fs.unlink(inputPath).catch(() => undefined);
    }
  }

  return {
    buffer: await fs.readFile(outputPath),
    fileName: replaceFileExtension(fileName, "mp4"),
  };
}

async function bootstrapDirectories() {
  await fs.mkdir(generatedAudioDir, { recursive: true });
  await fs.mkdir(generatedNativePreviewDir, { recursive: true });
  await fs.mkdir(tempAudioDir, { recursive: true });
  await fs.mkdir(tempVideoDir, { recursive: true });
  await fs.mkdir(downloadsDir, { recursive: true });
}

function getNativePreviewManifestPath(cacheKey) {
  return path.join(generatedNativePreviewDir, cacheKey, "manifest.json");
}

async function readCachedNativePreviewManifest(cacheKey) {
  const manifestPath = getNativePreviewManifestPath(cacheKey);
  if (!(await fileExists(manifestPath))) {
    return null;
  }

  return JSON.parse(await fs.readFile(manifestPath, "utf8"));
}

function parseSlideIndicesParam(searchParams) {
  const rawValue = String(searchParams.get("slideIndices") || "").trim();
  if (!rawValue) {
    return [];
  }

  return rawValue
    .split(",")
    .map((item) => Number(item.trim()))
    .filter((value) => Number.isInteger(value) && value >= 0);
}

function parseEngineHintParam(searchParams) {
  const value = String(searchParams.get("engineHint") || "").trim().toLowerCase();
  return value === "quicklook" || value === "libreoffice" ? value : "";
}

function trackNativePreviewJob(cacheKey, runner) {
  const existingJob = nativePreviewJobs.get(cacheKey);
  if (existingJob?.status === "running" || existingJob?.status === "ready") {
    return existingJob;
  }

  const startedAt = new Date().toISOString();
  const jobRecord = {
    id: cacheKey,
    status: "running",
    startedAt,
    updatedAt: startedAt,
    manifest: null,
    error: "",
  };

  const promise = runner()
    .then((manifest) => {
      jobRecord.status = "ready";
      jobRecord.manifest = manifest;
      jobRecord.updatedAt = new Date().toISOString();
      return manifest;
    })
    .catch((error) => {
      jobRecord.status = "error";
      jobRecord.error = error instanceof Error ? error.message : "系统原生预览生成失败。";
      jobRecord.updatedAt = new Date().toISOString();
      return null;
    });

  jobRecord.promise = promise;
  nativePreviewJobs.set(cacheKey, jobRecord);
  return jobRecord;
}

function trackTtsJob(jobId, runner) {
  const existingJob = ttsJobs.get(jobId);
  if (existingJob?.status === "running" || existingJob?.status === "ready") {
    return existingJob;
  }

  const startedAt = new Date().toISOString();
  const jobRecord = {
    id: jobId,
    status: "running",
    startedAt,
    updatedAt: startedAt,
    progress: 0,
    completedSlides: 0,
    totalSlides: 0,
    message: "正在准备旁白音频任务...",
    logs: [],
    fallbackEvents: [],
    payload: null,
    error: "",
  };

  const promise = runner((progress) => {
    jobRecord.progress = Number(progress?.progress || 0);
    jobRecord.completedSlides = Number(progress?.completedSlides || 0);
    jobRecord.totalSlides = Number(progress?.totalSlides || jobRecord.totalSlides || 0);
    jobRecord.message = String(progress?.message || jobRecord.message || "正在生成旁白音频...");
    if (progress?.log) {
      jobRecord.logs.push(progress.log);
      if (jobRecord.logs.length > 200) {
        jobRecord.logs.shift();
      }
    }
    if (progress?.fallbackEvent) {
      jobRecord.fallbackEvents.push(progress.fallbackEvent);
    }
    jobRecord.updatedAt = new Date().toISOString();
  })
    .then((payload) => {
      jobRecord.status = "ready";
      jobRecord.progress = 1;
      jobRecord.payload = {
        ...payload,
        logs: jobRecord.logs,
        fallbackEvents: jobRecord.fallbackEvents,
      };
      jobRecord.completedSlides = Number(payload?.assets?.length || jobRecord.completedSlides);
      jobRecord.totalSlides = Number(payload?.assets?.length || jobRecord.totalSlides);
      jobRecord.message =
        jobRecord.fallbackEvents.length > 0
          ? `旁白音频已全部就绪（其中 ${jobRecord.fallbackEvents.length} 句已自动兜底合成）。`
          : "旁白音频已全部就绪。";
      jobRecord.updatedAt = new Date().toISOString();
      return jobRecord.payload;
    })
    .catch((error) => {
      jobRecord.status = "error";
      jobRecord.error = error instanceof Error ? error.message : "旁白音频生成失败。";
      jobRecord.updatedAt = new Date().toISOString();
      return null;
    });

  jobRecord.promise = promise;
  ttsJobs.set(jobId, jobRecord);
  return jobRecord;
}

async function streamFileWithRange(targetPath, response, options = {}) {
  const stats = await fs.stat(targetPath);
  const extension = path.extname(targetPath).toLowerCase();
  const headers = {
    "Content-Type": options.contentType ?? mimeTypes[extension] ?? "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cache-Control":
      options.cacheControl ??
      (extension === ".m4a" || extension === ".wav" ? "public, max-age=31536000, immutable" : "no-store"),
    ...(options.extraHeaders || {}),
  };
  const rangeHeader = String(options.rangeHeader || "");
  const rangeMatch = rangeHeader.match(/^bytes=(\d*)-(\d*)$/u);
  let range = null;

  if (rangeMatch && stats.size > 0 && (rangeMatch[1] || rangeMatch[2])) {
    const [, startText, endText] = rangeMatch;
    let start;
    let end;

    if (!startText) {
      const suffixLength = Number(endText);
      if (Number.isSafeInteger(suffixLength) && suffixLength > 0) {
        start = Math.max(stats.size - suffixLength, 0);
        end = stats.size - 1;
      }
    } else {
      start = Number(startText);
      end = endText ? Number(endText) : stats.size - 1;
      if (Number.isSafeInteger(start) && Number.isSafeInteger(end)) {
        end = Math.min(end, stats.size - 1);
      }
    }

    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end < start ||
      start >= stats.size
    ) {
      response.writeHead(416, {
        "Content-Range": `bytes */${stats.size}`,
        "Accept-Ranges": "bytes",
      });
      response.end();
      return;
    }

    range = { start, end };
  }

  const start = range?.start ?? 0;
  const end = range?.end ?? Math.max(stats.size - 1, 0);
  headers["Content-Length"] = range ? end - start + 1 : stats.size;
  if (range) {
    headers["Content-Range"] = `bytes ${start}-${end}/${stats.size}`;
  }

  response.writeHead(range ? 206 : 200, headers);
  if (options.headOnly || stats.size === 0) {
    response.end();
    return;
  }

  const stream = createReadStream(targetPath, range ? { start, end } : undefined);
  stream.on("error", (error) => response.destroy(error));
  stream.pipe(response);
}

async function serveStatic(requestPath, response, options = {}) {
  const targetPath = await resolvePublicFile(projectRoot, requestPath);
  if (!targetPath) {
    sendText(response, 404, "Not found");
    return;
  }

  await streamFileWithRange(targetPath, response, options);
}

const handleResourceRoutes = createResourceRouteHandler({
  projectRoot,
  projectsDir,
  downloadsDir,
  userFontsDir,
  generatedNativePreviewDir,
  tempVideoDir,
  ffmpegPath,
  execFileAsync,
  sendJson,
  sendText,
  readRequestBuffer,
  readJsonBody,
  streamFileWithRange,
  sanitizeProjectId,
  ensureFastRenderProjectDir,
  resolveFastRenderSnapshotsDir,
});

const server = createServer(async (request, response) => {
  try {
    if (!isLocalRequest(request)) {
      sendJson(response, 403, { error: "仅允许本机页面访问。" });
      return;
    }
    if (!request.url) {
      sendText(response, 400, "Bad request");
      return;
    }

    if (request.method === "GET" && request.url === "/api/settings") {
      sendJson(response, 200, aiSettings.publicSettings());
      return;
    }

    if (request.method === "POST" && request.url === "/api/settings") {
      if (request.headers["x-ppt-studio-settings"] !== "1" || !String(request.headers["content-type"]).startsWith("application/json")) {
        sendJson(response, 403, { error: "请在软件的 API 设置中保存配置。" });
        return;
      }
      if ([...ttsJobs.values()].some((job) => job.status === "running")) {
        sendJson(response, 409, { error: "语音生成任务进行中，请完成后再修改 API 设置。" });
        return;
      }
      try {
        const patch = JSON.parse((await readRequestBuffer(request, 16 * 1024)).toString("utf8"));
        const settings = await aiSettings.save(patch);
        ttsJobs.clear();
        sendJson(response, 200, settings);
      } catch {
        sendJson(response, 400, { error: "设置保存失败，请检查输入格式及本机配置目录权限。" });
      }
      return;
    }

    if (request.method === "GET" && request.url === "/api/health") {
      const config = getAiConfig();
      const ttsAvail = resolveTtsAvailability({}, config);
      sendJson(response, 200, {
        ok: true,
        platform: process.platform,
        providers: {
          narration: hasNarrationProvider(config) ? "remote-llm" : "local-template",
          tts: ttsAvail.available ? ttsAvail.providerId : "unavailable",
        },
        configured: {
          deepseek: Boolean(config.deepseekApiKey),
          deepseekModel: config.deepseekModel,
          deepseekThinking: config.deepseekThinking,
          qwen: Boolean(config.dashscopeApiKey),
          azure: isAzureTtsAvailable(config),
          azureRegion: config.azureRegion || "",
          ttsProvider: config.ttsProvider,
          edgeTtsVoices: EDGE_TTS_VOICES.length,
          customTts: Boolean(config.customTtsBaseUrl),
        },
      });
      return;
    }

    if (request.method === "POST" && request.url === "/api/narration/refine") {
      const config = getAiConfig();
      if (!hasNarrationProvider(config)) {
        sendJson(response, 503, { error: "当前没有配置可用的大模型文稿服务，请先填写 API Key。" });
        return;
      }

      const body = await readJsonBody(request);
      const projectId = String(body.projectId || "").trim();
      const projectTitle = String(body.projectTitle || "未命名项目");
      const voiceProfile = DEFAULT_NARRATION_VOICE_PROFILE;
      const slides = Array.isArray(body.slides) ? body.slides : [];
      if (slides.length === 0) {
        sendJson(response, 400, { error: "没有收到需要润色的幻灯片。" });
        return;
      }

      const templateId = String(body.templateId || config.narrationTemplate || "training").trim();
      const lengthMode = String(body.lengthMode || config.narrationLength || "").trim();
      const customPrompt = String(body.customPrompt ?? config.narrationCustomPrompt ?? "").trim();
      const visionScriptEnabled =
        body.visionScriptEnabled !== undefined
          ? Boolean(body.visionScriptEnabled)
          : config.visionScriptEnabled === "true";
      const visionMinTextLength =
        body.visionMinTextLength !== undefined && Number.isFinite(Number(body.visionMinTextLength))
          ? Number(body.visionMinTextLength)
          : Number(config.visionMinTextLength || 30);

      const batchResult = await refineSlidesWithConcurrency({
        projectTitle,
        slides,
        voiceProfile,
        config,
        concurrency: NARRATION_REFINE_CONCURRENCY,
        templateId,
        lengthMode,
        customPrompt,
        visionScriptEnabled,
        visionMinTextLength,
        resolveSlideSnapshotBuffer: projectId
          ? async (slide) => {
              const zeroBasedIndex = Number.isInteger(Number(slide?.slideIndex))
                ? Number(slide.slideIndex)
                : Math.max(0, (Number(slide?.index) || 1) - 1);
              const snapshotPath = await resolveRenderableSnapshotPath(projectId, zeroBasedIndex);
              if (!snapshotPath) {
                return null;
              }
              return fs.readFile(snapshotPath);
            }
          : null,
      });

      sendJson(response, 200, {
        slides: batchResult.slides,
        provider: batchResult.provider,
        providerLabel: batchResult.providerLabel,
        fallbackFrom: batchResult.fallbackFrom,
        fallbackLabel: batchResult.fallbackLabel,
        visionCount: batchResult.visionCount,
        concurrency: NARRATION_REFINE_CONCURRENCY,
      });
      return;
    }

    if (request.method === "POST" && request.url === "/api/narration/review") {
      const config = getAiConfig();
      if (!hasNarrationProvider(config)) {
        sendJson(response, 503, { error: "当前没有配置可用的大模型文稿服务，请先填写 API Key。" });
        return;
      }

      const body = await readJsonBody(request);
      const projectTitle = String(body.projectTitle || "未命名项目");
      const voiceProfile = DEFAULT_NARRATION_VOICE_PROFILE;
      const slides = Array.isArray(body.slides) ? body.slides : [];
      if (slides.length === 0) {
        sendJson(response, 400, { error: "没有收到需要整体审校的口播稿页面。" });
        return;
      }

      const templateId = String(body.templateId || config.narrationTemplate || "training").trim();
      const lengthMode = String(body.lengthMode || config.narrationLength || "").trim();
      const customPrompt = String(body.customPrompt ?? config.narrationCustomPrompt ?? "").trim();
      const preferredNarrationProvider = config.deepseekApiKey ? "deepseek" : "qwen";
      const result = await reviewProjectNarrations({
        projectTitle,
        slides,
        voiceProfile,
        config,
        preferredProvider: preferredNarrationProvider,
        templateId,
        lengthMode,
        customPrompt,
      });

      sendJson(response, 200, {
        slides: result.slides,
        provider: result.provider,
        providerLabel: getProviderLabel(result.provider),
        fallbackFrom: result.fallbackFrom,
        fallbackLabel: result.fallbackFrom ? getProviderLabel(result.fallbackFrom) : "",
        reviewSummary: result.summary,
        reviewedChunks: result.reviewedChunks,
        duplicateOpeningGroups: result.duplicateOpeningGroups,
      });
      return;
    }

    if (request.method === "POST" && request.url === "/api/tts") {
      const config = getAiConfig();
      const body = await readJsonBody(request);
      const voiceProfile = resolveTtsVoiceProfile({
        voiceId: body.voiceId,
        qwenFixedVoice: body.qwenFixedVoice,
        ttsProvider: body.ttsProvider,
        edgeVoice: body.edgeVoice,
        azureVoice: body.azureVoice,
        customTtsVoice: body.customTtsVoice,
      });
      const ttsAvail = resolveTtsAvailability(voiceProfile, config);
      if (!ttsAvail.available) {
        sendJson(response, 501, {
          error:
            ttsAvail.providerId === "custom"
              ? "当前选择了自定义 TTS 引擎，但尚未配置接口地址（Base URL），请在「API 设置」中填写或切换为 Edge / Azure 引擎。"
              : `当前选择的语音引擎（${ttsAvail.providerLabel}）不可用，请在「API 设置」中完善配置或切换为 Edge 免费引擎。`,
        });
        return;
      }

      const slides = Array.isArray(body.slides) ? body.slides : [];
      if (slides.length === 0) {
        sendJson(response, 400, { error: "没有收到要生成语音的幻灯片。" });
        return;
      }

      const sentencePauseMs = normalizePauseMs(body.sentencePauseMs, DEFAULT_SENTENCE_PAUSE_MS);
      const slidePauseMs = normalizePauseMs(body.slidePauseMs, DEFAULT_SLIDE_PAUSE_MS);
      // 声音锁定：本次请求（含单句试听与整套预生成）在开始时一次性解析并冻结生效引擎与音色
      const lockedSession = createLockedTtsSession({ voiceProfile, settings: config });
      const voicePayload = {
        provider: lockedSession.providerId,
        providerLabel: lockedSession.providerLabel,
        edgeVoice: lockedSession.lockedVoiceProfile.edgeVoice,
        customTtsVoice: lockedSession.lockedVoiceProfile.customTtsVoice,
        effectiveVoice: lockedSession.voice,
        sentencePauseMs,
        slidePauseMs,
      };
      const jobId = createTtsJobKey(lockedSession, slides, { sentencePauseMs, slidePauseMs });
      const existingJob = ttsJobs.get(jobId);
      if (existingJob?.status === "ready" && existingJob.payload) {
        sendJson(response, 200, existingJob.payload);
        return;
      }

      const job = trackTtsJob(jobId, async (onProgress) => {
        const assets = await generateTtsAssets(slides, voiceProfile, onProgress, {
          sentencePauseMs,
          slidePauseMs,
          lockedSession,
        });
        return {
          assets,
          voice: voicePayload,
        };
      });

      if (job.status === "ready" && job.payload) {
        sendJson(response, 200, job.payload);
        return;
      }

      sendJson(response, 202, {
        ok: true,
        status: job.status,
        jobId,
        progress: job.progress,
        completedSlides: job.completedSlides,
        totalSlides: job.totalSlides || slides.length,
        message: job.message || "正在生成旁白音频...",
        logs: job.logs,
        fallbackEvents: job.fallbackEvents,
      });
      return;
    }

    if (request.method === "GET" && request.url.startsWith("/api/tts/status")) {
      const requestUrl = new URL(request.url, "http://127.0.0.1");
      const jobId = String(requestUrl.searchParams.get("id") || "").trim();
      if (!jobId) {
        sendJson(response, 400, { error: "缺少旁白音频任务 id。" });
        return;
      }

      const job = ttsJobs.get(jobId);
      if (!job) {
        sendJson(response, 404, { error: "没有找到对应的旁白音频任务。" });
        return;
      }

      if (job.status === "error") {
        sendJson(response, 500, {
          error: job.error || "旁白音频生成失败。",
          logs: job.logs,
          fallbackEvents: job.fallbackEvents,
        });
        return;
      }

      if (job.status === "ready" && job.payload) {
        sendJson(response, 200, job.payload);
        return;
      }

      sendJson(response, 202, {
        ok: true,
        status: job.status,
        jobId,
        progress: job.progress,
        completedSlides: job.completedSlides,
        totalSlides: job.totalSlides,
        message: job.message || "正在生成旁白音频...",
        logs: job.logs,
        fallbackEvents: job.fallbackEvents,
      });
      return;
    }

    if (request.method === "GET" && request.url === "/api/render-engine/status") {
      const [renderEngineStatus, fontAssetStatus, pdftoppmPath] = await Promise.all([
        resolvePresentationRenderEngineStatus(projectRoot),
        resolveFontAssetStatus(projectRoot),
        resolvePdftoppmBinary(),
      ]);
      sendJson(response, 200, {
        ok: true,
        platform: process.platform,
        ...renderEngineStatus,
        pdftoppmAvailable: Boolean(pdftoppmPath),
        pdftoppmPath,
        fontAssets: fontAssetStatus,
      });
      return;
    }

    if (request.method === "GET" && request.url.split("?")[0] === "/api/disk/usage") {
      const usage = await getDiskUsage({
        downloadsDir,
        ttsCacheDir,
        tmpVideoCacheDir: tempVideoDir,
        nativePreviewDir: generatedNativePreviewDir,
      });
      sendJson(response, 200, {
        ok: true,
        ...usage,
      });
      return;
    }

    if (request.method === "POST" && request.url.split("?")[0] === "/api/disk/cleanup") {
      const result = await runDiskCleanup({
        ttsCacheDir,
        tmpVideoCacheDir: tempVideoDir,
        nativePreviewDir: generatedNativePreviewDir,
        ttsCacheMaxBytes: resolveTtsCacheMaxBytes(),
        maxAgeMs: resolveCacheMaxAgeMs(),
      });
      const usage = await getDiskUsage({
        downloadsDir,
        ttsCacheDir,
        tmpVideoCacheDir: tempVideoDir,
        nativePreviewDir: generatedNativePreviewDir,
      });
      sendJson(response, 200, {
        ok: true,
        totalDeleted: result.totalDeleted,
        totalFreedBytes: result.totalFreedBytes,
        ttsCache: {
          scannedFiles: result.ttsCache.scannedFiles,
          deletedFiles: result.ttsCache.deletedFiles,
          freedBytes: result.ttsCache.freedBytes,
          remainingBytes: result.ttsCache.remainingBytes,
        },
        tmpVideoCache: {
          scannedEntries: result.tmpVideoCache.scannedEntries,
          deletedEntries: result.tmpVideoCache.deletedEntries,
          freedBytes: result.tmpVideoCache.freedBytes,
        },
        nativePreview: {
          scannedEntries: result.nativePreview.scannedEntries,
          deletedEntries: result.nativePreview.deletedEntries,
          freedBytes: result.nativePreview.freedBytes,
        },
        usage,
      });
      return;
    }

    if (await handleResourceRoutes(request, response)) {
      return;
    }

    if (request.method === "POST" && request.url.startsWith("/api/native-preview")) {
      const renderEngineStatus = await resolvePresentationRenderEngineStatus(projectRoot);
      if (process.platform !== "darwin" && !renderEngineStatus.available) {
        sendJson(response, 501, { error: "当前系统没有可用的 Office 渲染内核，请先内置或配置 LibreOffice。" });
        return;
      }

      const requestUrl = new URL(request.url, "http://127.0.0.1");
      const sourceBuffer = await readRequestBuffer(request);
      if (sourceBuffer.length === 0) {
        sendJson(response, 400, { error: "没有收到要生成原生预览的 PPT 文件。" });
        return;
      }

      const fileName = requestUrl.searchParams.get("fileName") || "deck.pptx";
      const slideIndices = parseSlideIndicesParam(requestUrl.searchParams);
      const engineHint = parseEngineHintParam(requestUrl.searchParams);
      const cacheKey = createNativePreviewCacheKey(sourceBuffer, { slideIndices, engineHint });
      const cachedManifest = await readCachedNativePreviewManifest(cacheKey);
      if (cachedManifest) {
        sendJson(response, 200, cachedManifest);
        return;
      }

      const job = trackNativePreviewJob(cacheKey, () =>
        ensureNativePreviewBundle({
          buffer: sourceBuffer,
          fileName,
          generatedPreviewDir: generatedNativePreviewDir,
          slideIndices,
          engineHint,
        }),
      );

      if (job.status === "ready" && job.manifest) {
        sendJson(response, 200, job.manifest);
        return;
      }

      sendJson(response, 202, {
        ok: true,
        status: job.status,
        jobId: cacheKey,
        message: "系统原生预览正在后台生成中。",
      });
      return;
    }

    if (request.method === "GET" && request.url.startsWith("/api/native-preview/status")) {
      const requestUrl = new URL(request.url, "http://127.0.0.1");
      const jobId = String(requestUrl.searchParams.get("id") || "").trim();
      if (!jobId) {
        sendJson(response, 400, { error: "缺少原生预览任务 id。" });
        return;
      }
      if (!/^[a-f0-9]{1,64}$/iu.test(jobId)) {
        sendJson(response, 400, { error: "原生预览任务 id 无效。" });
        return;
      }

      const cachedManifest = await readCachedNativePreviewManifest(jobId);
      if (cachedManifest) {
        sendJson(response, 200, cachedManifest);
        return;
      }

      const job = nativePreviewJobs.get(jobId);
      if (!job) {
        sendJson(response, 404, { error: "没有找到对应的原生预览任务。" });
        return;
      }

      if (job.status === "error") {
        sendJson(response, 500, { error: job.error || "系统原生预览生成失败。" });
        return;
      }

      if (job.status === "ready" && job.manifest) {
        sendJson(response, 200, job.manifest);
        return;
      }

      sendJson(response, 202, {
        ok: true,
        status: job.status,
        jobId,
        message: "系统原生预览仍在后台生成中。",
      });
      return;
    }

    if (request.method === "POST" && request.url === "/api/render/video-fast") {
      if (!ffmpegPath) {
        sendJson(response, 503, { error: "当前环境没有可用的 FFmpeg 渲染器。" });
        return;
      }

      const payload = await readJsonBody(request);
      if (payload?.fromStoredProject === true) {
        const projectId = String(payload.projectId || "").trim();
        if (!isValidProjectId(projectId)) {
          sendJson(response, 400, { error: "批量导出需要有效的服务端 projectId。" });
          return;
        }

        const storedEntry = await loadStoredProject(projectsDir, projectId, {
          fastRenderSnapshotsDir: resolveFastRenderSnapshotsDir(projectId),
        });
        if (!storedEntry?.project) {
          sendJson(response, 404, { error: `未找到服务端项目：${projectId}` });
          return;
        }

        const storedProject = storedEntry.project;
        const storedSlides = Array.isArray(storedProject.slides) ? storedProject.slides : [];
        if (storedSlides.length === 0) {
          sendJson(response, 400, { error: `项目「${storedProject.title || projectId}」没有可渲染的幻灯片。` });
          return;
        }

        const voiceProfile = resolveTtsVoiceProfile({
          voiceId: storedProject.voiceId,
          qwenFixedVoice: storedProject.qwenFixedVoice,
          ttsProvider: storedProject.ttsProvider,
          edgeVoice: storedProject.edgeVoice,
          azureVoice: storedProject.azureVoice,
          customTtsVoice: storedProject.customTtsVoice,
        });
        const config = getAiConfig();
        const ttsAvail = resolveTtsAvailability(voiceProfile, config);
        if (!ttsAvail.available) {
          sendJson(response, 501, {
            error: `项目「${storedProject.title || projectId}」所选语音引擎（${ttsAvail.providerLabel}）不可用，请在 API 设置中完善配置或切换为 Edge 免费引擎。`,
          });
          return;
        }
        const lockedSession = createLockedTtsSession({ voiceProfile, settings: config });

        const fileName = replaceFileExtension(
          String(payload.fileName || storedProject.title || projectId),
          "mp4",
        );
        const title = String(storedProject.displayTitle || storedProject.title || projectId);
        const sentencePauseMs = normalizePauseMs(storedProject.sentencePauseMs, DEFAULT_SENTENCE_PAUSE_MS);
        const slidePauseMs = normalizePauseMs(storedProject.slidePauseMs, DEFAULT_SLIDE_PAUSE_MS);

        const job = renderJobs.submit(
          async (onProgress) => {
            onProgress?.({
              phase: "tts",
              progress: 2,
              message: `正在为「${title}」逐句生成旁白音频...`,
            });
            const speechAssets = await generateTtsAssets(
              storedSlides.map((slide) => ({ id: slide.id, narration: slide.narration })),
              voiceProfile,
              (ttsProgress) => {
                const ratio = Math.max(0, Math.min(1, Number(ttsProgress?.progress || 0)));
                onProgress?.({
                  phase: "tts",
                  progress: 2 + ratio * 33,
                  message: ttsProgress?.message || `正在生成旁白音频...`,
                });
              },
              { sentencePauseMs, slidePauseMs, lockedSession },
            );
            const assetMap = new Map(speechAssets.map((asset) => [asset.slideId, asset]));
            const slidePayloads = storedSlides.map((slide, index) => {
              const asset = assetMap.get(slide.id);
              if (!asset) {
                throw new Error(`第 ${index + 1} 页缺少语音资源。`);
              }
              const durationSec = Math.max(0.2, Number(asset.durationSec) || Number(slide.durationSec) || 0.2);
              const measuredCaptions =
                Array.isArray(asset.captionSegments) && asset.captionSegments.length > 0 ? asset.captionSegments : null;
              const captionSegments =
                storedProject.subtitleEnabled !== false
                  ? measuredCaptions || buildCaptionTimeline(slide.narration, durationSec)
                  : [];
              return {
                index,
                slideId: slide.id,
                audioUrl: asset.url,
                durationSec,
                captionSegments,
              };
            });

            const renderResult = await renderFastVideo(
              {
                projectId,
                title: storedProject.title || title,
                fileName,
                exportMode: storedProject.videoExportMode || "compatible",
                subtitleEnabled: storedProject.subtitleEnabled !== false,
                captionStyleId: storedProject.captionStyleId || "clean-bottom",
                transition: storedProject.transition || "none",
                transitionDurationSec: storedProject.transitionDurationSec,
                sentencePauseMs,
                slidePauseMs,
                bgmEnabled: Boolean(storedProject.bgmEnabled),
                bgmVolume: storedProject.bgmVolume,
                slides: slidePayloads,
              },
              {
                onProgress(renderUpdate) {
                  const subProgress = Math.max(0, Math.min(100, Number(renderUpdate?.progress || 0)));
                  onProgress?.({
                    phase: renderUpdate?.phase || "segments",
                    progress: 35 + (subProgress / 100) * 64,
                    message: renderUpdate?.message || "正在合成视频...",
                  });
                },
              },
            );

            await saveProject(
              projectsDir,
              {
                id: projectId,
                project: storedProject,
                videoExport: {
                  fileName: renderResult.fileName,
                  savedPath: renderResult.savedPath,
                  downloadUrl: renderResult.downloadUrl,
                  sizeBytes: renderResult.sizeBytes,
                  mimeType: renderResult.mimeType,
                  exportMode: renderResult.exportMode,
                  mergeStrategy: renderResult.mergeStrategy,
                  exportedAt: new Date().toISOString(),
                },
              },
              { fastRenderSnapshotsDir: resolveFastRenderSnapshotsDir(projectId) },
            ).catch(() => undefined);

            return renderResult;
          },
          { projectId, title, fileName },
        );

        sendJson(response, 202, {
          ok: true,
          jobId: job.jobId,
          projectId: job.projectId,
          title: job.title,
          fileName: job.fileName,
          status: job.status,
          progress: job.progress,
          phase: job.phase,
          queuePosition: job.queuePosition,
          message: job.message,
        });
        return;
      }

      const slides = Array.isArray(payload?.slides) ? payload.slides : [];
      if (slides.length === 0) {
        sendJson(response, 400, { error: "没有可用于合成视频的页面资源。" });
        return;
      }

      const job = renderJobs.submit(
        (onProgress) => renderFastVideo(payload, { onProgress }),
        {
          projectId: String(payload.projectId || ""),
          title: String(payload.title || payload.fileName || "未命名视频"),
          fileName: String(payload.fileName || ""),
        },
      );
      sendJson(response, 202, {
        ok: true,
        jobId: job.jobId,
        projectId: job.projectId,
        title: job.title,
        fileName: job.fileName,
        status: job.status,
        progress: job.progress,
        phase: job.phase,
        queuePosition: job.queuePosition,
        message: job.message,
      });
      return;
    }

    if (request.method === "GET" && request.url.split("?")[0] === "/api/render/jobs") {
      sendJson(response, 200, {
        ok: true,
        jobs: renderJobs.list(),
      });
      return;
    }

    if (request.method === "GET" && request.url.startsWith("/api/render/jobs/")) {
      const rawPath = request.url.split("?")[0];
      const rawJobId = rawPath.slice("/api/render/jobs/".length);
      if (!rawJobId || !/^[a-zA-Z0-9_-]{1,80}$/u.test(rawJobId)) {
        sendJson(response, 400, { error: "视频渲染任务 ID 无效。" });
        return;
      }

      const job = renderJobs.get(rawJobId);
      if (!job) {
        sendJson(response, 404, { error: "没有找到对应的视频渲染任务。" });
        return;
      }

      sendJson(response, 200, job);
      return;
    }

    if (request.method === "POST" && request.url.startsWith("/api/transcode/mp4")) {
      const requestUrl = new URL(request.url, "http://127.0.0.1");
      const sourceBuffer = await readRequestBuffer(request);

      if (sourceBuffer.length === 0) {
        sendJson(response, 400, { error: "没有收到可转码的视频数据。" });
        return;
      }

      const sourceFileName = requestUrl.searchParams.get("fileName") ?? "video.webm";
      const result = await transcodeWebmToMp4(sourceBuffer, sourceFileName);
      response.writeHead(200, {
        "Content-Type": "video/mp4",
        "Content-Length": result.buffer.length,
        "Content-Disposition": `attachment; filename="${encodeURIComponent(result.fileName)}"`,
        "Cache-Control": "no-store",
        "X-Export-File-Name": encodeURIComponent(result.fileName),
      });
      response.end(result.buffer);
      return;
    }

    if (request.method === "POST" && request.url.startsWith("/api/export/save")) {
      const requestUrl = new URL(request.url, "http://127.0.0.1");
      const fileBuffer = await readRequestBuffer(request);
      if (fileBuffer.length === 0) {
        sendJson(response, 400, { error: "没有收到需要保存的文件内容。" });
        return;
      }

      const requestedFileName = requestUrl.searchParams.get("fileName") ?? "video.bin";
      const saveResult = await saveBufferToDownloads(fileBuffer, requestedFileName);
      sendJson(response, 200, saveResult);
      return;
    }

    if (request.url.startsWith("/api/")) {
      sendJson(response, 404, { error: "未找到对应的接口路径。" });
      return;
    }

    if (request.method === "GET" || request.method === "HEAD") {
      await serveStatic(request.url, response, {
        headOnly: request.method === "HEAD",
        rangeHeader: request.headers.range,
      });
      return;
    }

    sendText(response, 405, "Method not allowed");
  } catch (error) {
    console.error(error);
    if (!response.headersSent) {
      sendJson(response, error.statusCode || 500, {
        error: error instanceof Error ? error.message : "Unexpected server error.",
      });
    } else if (!response.writableEnded) {
      response.end();
    }
  }
});

await loadLocalEnvFile(localEnvPath);
await aiSettings.load();
await bootstrapDirectories();
scheduleDiskCleanup({
  ttsCacheDir,
  tmpVideoCacheDir: tempVideoDir,
  nativePreviewDir: generatedNativePreviewDir,
  ttsCacheMaxBytes: resolveTtsCacheMaxBytes(),
  maxAgeMs: resolveCacheMaxAgeMs(),
});
server.listen(port, "127.0.0.1", () => {
  console.log(`PPT Video Studio dev server running at http://127.0.0.1:${server.address().port}`);
});
