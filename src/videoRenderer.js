import { buildCaptionTimeline, getCaptionTextAtTime } from "./studioModel.js";

const DESIGN_WIDTH = 1280;
const FRAME_WIDTH = 1920;
const FRAME_HEIGHT = 1080;
const FRAME_RATE = 12;
const FRAME_SCALE = FRAME_WIDTH / DESIGN_WIDTH;
const FRAME_INTERVAL_MS = Math.round(1000 / FRAME_RATE);
const VIDEO_BITS_PER_SECOND = 4_000_000;
const AUDIO_BITS_PER_SECOND = 128_000;
const SERVER_RENDER_UPLOAD_CONCURRENCY = 4;
const SERVER_RENDER_POLL_INTERVAL_MS = 1000;
const SERVER_RENDER_MAX_TRANSIENT_ERRORS = 3;

export const VIDEO_EXPORT_SIZE = {
  width: FRAME_WIDTH,
  height: FRAME_HEIGHT,
  frameRate: FRAME_RATE,
};

export function buildExportDownloadUrl(fileName) {
  return `/api/exports/${encodeURIComponent(String(fileName || ""))}`;
}

export async function listServerExports() {
  const response = await fetch("/api/exports", {
    cache: "no-store",
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? "成品视频列表读取失败。");
  }
  return Array.isArray(payload.files) ? payload.files : [];
}

export async function listServerRenderJobs(fetchImpl = globalThis.fetch) {
  const response = await fetchImpl("/api/render/jobs", {
    cache: "no-store",
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? "渲染队列状态读取失败。");
  }
  return Array.isArray(payload.jobs) ? payload.jobs : [];
}

export async function submitStoredProjectRenderJob(projectId, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const response = await fetchImpl("/api/render/video-fast", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      projectId,
      fromStoredProject: true,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? `项目 ${projectId} 提交渲染失败。`);
  }
  return payload;
}

export async function submitBatchProjectRenderJobs(projectIds = [], options = {}) {
  const uniqueIds = Array.from(new Set((Array.isArray(projectIds) ? projectIds : []).map((id) => String(id || "").trim()).filter(Boolean)));
  const submitted = [];
  const failed = [];

  for (const projectId of uniqueIds) {
    try {
      const job = await submitStoredProjectRenderJob(projectId, options);
      submitted.push(job);
      options.onSubmitted?.(job);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || "提交失败");
      failed.push({ projectId, error: message });
      options.onFailed?.({ projectId, error: message });
    }
  }

  return {
    submitted,
    failed,
  };
}

function isAcceptedJobResponse(response, payload) {
  return response.status === 202 && Boolean(payload?.jobId || payload?.status === "running" || payload?.status === "queued");
}

function chooseMimeType() {
  const candidates = [
    "video/webm;codecs=vp9,opus",
    "video/webm;codecs=vp8,opus",
    "video/webm",
  ];

  return candidates.find((value) => MediaRecorder.isTypeSupported(value)) ?? "";
}

function safeVideoName(title) {
  return `${title.replace(/[\\/:*?"<>|]/g, "-")}.webm`;
}

export function replaceVideoExtension(fileName, extension) {
  const normalizedExtension = String(extension).replace(/^\./u, "") || "mp4";
  const sanitized = String(fileName || "video.webm").replace(/[\\/:*?"<>|]/g, "-");
  const baseName = sanitized.replace(/\.[^.]+$/u, "") || "video";
  return `${baseName}.${normalizedExtension}`;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function scale(value) {
  return Math.round(Number(value) * FRAME_SCALE);
}

function waitForAnimationFrame() {
  return new Promise((resolve) => window.requestAnimationFrame(resolve));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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

function wrapChineseText(context, text, maxWidth) {
  const lines = [];
  let current = "";

  for (const char of String(text)) {
    const test = current + char;
    if (context.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = char;
    } else {
      current = test;
    }
  }

  if (current) {
    lines.push(current);
  }

  return lines.length > 0 ? lines : [""];
}

function drawRoundedRect(context, x, y, width, height, radius) {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

function drawSlideImage(context, image) {
  const imageRatio = image.width / image.height;
  const frameRatio = FRAME_WIDTH / FRAME_HEIGHT;
  const drawWidth = imageRatio > frameRatio ? FRAME_WIDTH : FRAME_HEIGHT * imageRatio;
  const drawHeight = imageRatio > frameRatio ? FRAME_WIDTH / imageRatio : FRAME_HEIGHT;
  const x = (FRAME_WIDTH - drawWidth) / 2;
  const y = (FRAME_HEIGHT - drawHeight) / 2;

  context.fillStyle = "#0f1616";
  context.fillRect(0, 0, FRAME_WIDTH, FRAME_HEIGHT);
  context.save();
  context.shadowColor = "rgba(0, 0, 0, 0.24)";
  context.shadowBlur = scale(24);
  context.drawImage(image, x, y, drawWidth, drawHeight);
  context.restore();
}

function drawCaption(context, text, captionStyleId) {
  if (captionStyleId === "contrast-bold") {
    context.font = `700 ${scale(22)}px 'Noto Sans SC', sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    const lines = wrapChineseText(context, text, scale(930)).slice(0, 2);
    drawRoundedRect(context, scale(130), scale(590), scale(1020), scale(76), scale(18));
    context.fillStyle = "rgba(10, 16, 16, 0.84)";
    context.fill();
    context.fillStyle = "#fff8ef";
    lines.forEach((line, index) => {
      context.fillText(line, FRAME_WIDTH / 2, scale(621) + index * scale(24));
    });
    return;
  }

  if (captionStyleId === "glass-box") {
    context.font = `600 ${scale(21)}px 'Noto Sans SC', sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    const lines = wrapChineseText(context, text, scale(930)).slice(0, 2);
    drawRoundedRect(context, scale(152), scale(598), scale(976), scale(70), scale(18));
    context.fillStyle = "rgba(255, 255, 255, 0.28)";
    context.fill();
    context.strokeStyle = "rgba(255, 255, 255, 0.36)";
    context.lineWidth = Math.max(1, scale(1));
    context.stroke();
    context.fillStyle = "#122122";
    lines.forEach((line, index) => {
      context.fillText(line, FRAME_WIDTH / 2, scale(624) + index * scale(22));
    });
    return;
  }

  context.font = `500 ${scale(20)}px 'Noto Sans SC', sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  const lines = wrapChineseText(context, text, scale(930)).slice(0, 2);
  drawRoundedRect(context, scale(146), scale(602), scale(988), scale(66), scale(18));
  context.fillStyle = "rgba(17, 33, 31, 0.7)";
  context.fill();
  context.fillStyle = "#fff8ef";
  lines.forEach((line, index) => {
    context.fillText(line, FRAME_WIDTH / 2, scale(626) + index * scale(22));
  });
}

function drawFrame(context, project, slide, slideImage, elapsedSec, durationSec) {
  context.clearRect(0, 0, FRAME_WIDTH, FRAME_HEIGHT);
  drawSlideImage(context, slideImage);

  if (project.subtitleEnabled) {
    drawCaption(context, getCaptionTextAtTime(slide.narration, durationSec, elapsedSec), project.captionStyleId);
  }
}

async function pollSpeechAssets(jobId, onProgress) {
  while (true) {
    const response = await fetch(`/api/tts/status?id=${encodeURIComponent(jobId)}`, {
      cache: "no-store",
    });
    const payload = await response.json().catch(() => ({}));

    if (isAcceptedJobResponse(response, payload)) {
      onProgress?.({
        phase: "tts",
        progress: Number(payload.progress || 0),
        message: payload.message || "正在生成旁白音频...",
        slideIndex: Number(payload.completedSlides || 0),
        totalSlides: Number(payload.totalSlides || 0),
      });

      await new Promise((resolve) => window.setTimeout(resolve, 900));
      continue;
    }

    if (response.ok) {
      return payload.assets;
    }

    throw new Error(payload.error ?? "语音生成失败。");
  }
}

async function requestSpeechAssets(project, onProgress) {
  const response = await fetch("/api/tts", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      voiceId: project.voiceId,
      qwenFixedVoice: project.qwenFixedVoice || "",
      ttsProvider: project.ttsProvider || "",
      edgeVoice: project.edgeVoice || "",
      customTtsVoice: project.customTtsVoice || "",
      sentencePauseMs: Number.isFinite(Number(project.sentencePauseMs)) ? Number(project.sentencePauseMs) : 250,
      slidePauseMs: Number.isFinite(Number(project.slidePauseMs)) ? Number(project.slidePauseMs) : 450,
      slides: project.slides.map((slide) => ({
        id: slide.id,
        narration: slide.narration,
      })),
    }),
  });

  const payload = await response.json().catch(() => ({}));
  if (isAcceptedJobResponse(response, payload)) {
    onProgress?.({
      phase: "tts",
      progress: Number(payload.progress || 0),
      message: payload.message || "正在生成旁白音频...",
      slideIndex: Number(payload.completedSlides || 0),
      totalSlides: Number(payload.totalSlides || project.slides.length || 0),
    });
    return pollSpeechAssets(payload.jobId, onProgress);
  }

  if (response.ok) {
    return payload.assets;
  }

  if (!response.ok) {
    throw new Error(payload.error ?? "语音生成失败。");
  }

  return [];
}

async function decodeAudioAsset(asset, audioContext) {
  const response = await fetch(`${asset.url}?cacheKey=${asset.cacheKey}`, {
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`音频资源加载失败: ${asset.url}`);
  }
  const buffer = await response.arrayBuffer();
  const audioBuffer = await audioContext.decodeAudioData(buffer.slice(0));
  return {
    ...asset,
    audioBuffer,
  };
}

export async function preloadAudioAssets(project, audioContext, onProgress) {
  const assets = await requestSpeechAssets(project, onProgress);
  const decoded = [];

  for (let index = 0; index < assets.length; index += 1) {
    const asset = await decodeAudioAsset(assets[index], audioContext);
    decoded.push(asset);
    onProgress?.({
      phase: "audio",
      progress: (index + 1) / assets.length,
      message: `正在加载音频 ${index + 1}/${assets.length}`,
      slideIndex: index + 1,
      totalSlides: assets.length,
    });
  }

  return decoded;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`幻灯片快照加载失败: ${url}`));
    image.src = url;
  });
}

async function snapshotToBlob(snapshot) {
  if (snapshot?.blob instanceof Blob) {
    return snapshot.blob;
  }

  if (!snapshot?.url) {
    throw new Error("当前页缺少可上传的原画面快照。");
  }

  const response = await fetch(snapshot.url, {
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error("原画面快照读取失败。");
  }
  return response.blob();
}

function loadAudioDurationSec(asset) {
  return new Promise((resolve, reject) => {
    const audio = document.createElement("audio");
    const cleanup = () => {
      audio.removeAttribute("src");
      audio.load();
    };

    audio.preload = "metadata";
    audio.onloadedmetadata = () => {
      const durationSec = Number(audio.duration);
      cleanup();
      resolve(Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0.2);
    };
    audio.onerror = () => {
      cleanup();
      reject(new Error(`音频时长读取失败: ${asset.url}`));
    };
    audio.src = `${asset.url}?cacheKey=${asset.cacheKey}`;
  });
}

export function shouldUploadSlideSnapshot(snapshot) {
  return Boolean(snapshot && !snapshot.serverReady);
}

async function uploadServerRenderSnapshot(projectId, snapshotIndex, snapshot) {
  const blob = await snapshotToBlob(snapshot);
  const response = await fetch(`/api/render/snapshot?projectId=${encodeURIComponent(projectId)}&index=${snapshotIndex}`, {
    method: "POST",
    headers: {
      "Content-Type": blob.type || "image/png",
    },
    body: blob,
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? `第 ${snapshotIndex + 1} 页快照上传失败。`);
  }

  return payload;
}

function normalizeServerRenderResult(rawResult, options = {}) {
  const fileName = rawResult?.fileName || options.defaultFileName || "video.mp4";
  return {
    directSaved: true,
    jobId: options.jobId || rawResult?.jobId || "",
    mimeType: rawResult?.mimeType || "video/mp4",
    fileName,
    savedPath: rawResult?.savedPath || "",
    sizeBytes: Number(rawResult?.sizeBytes || 0),
    exportMode: rawResult?.exportMode || options.defaultExportMode || "compatible",
    mergeStrategy: rawResult?.mergeStrategy || "copy",
    mergeFallbackReason: rawResult?.mergeFallbackReason || "",
    downloadUrl: rawResult?.downloadUrl || buildExportDownloadUrl(fileName),
  };
}

export async function pollServerRenderJob(jobId, options = {}) {
  const [rangeStart, rangeEnd] = Array.isArray(options.progressRange) ? options.progressRange : [0, 1];
  const pollIntervalMs = Number(options.pollIntervalMs || SERVER_RENDER_POLL_INTERVAL_MS);
  const maxTransientErrors = Number(options.maxTransientErrors || SERVER_RENDER_MAX_TRANSIENT_ERRORS);
  let transientErrors = 0;

  while (true) {
    let response;
    try {
      response = await fetch(`/api/render/jobs/${encodeURIComponent(jobId)}`, {
        cache: "no-store",
      });
    } catch (networkError) {
      transientErrors += 1;
      if (transientErrors > maxTransientErrors) {
        throw new Error(
          networkError instanceof Error
            ? `查询视频渲染进度失败：${networkError.message}`
            : "查询视频渲染进度失败，请检查网络连接后重试。",
        );
      }
      await sleep(pollIntervalMs);
      continue;
    }

    const payload = await response.json().catch(() => ({}));

    if (!response.ok) {
      if ([502, 503, 504].includes(response.status) && transientErrors < maxTransientErrors) {
        transientErrors += 1;
        await sleep(pollIntervalMs);
        continue;
      }
      throw new Error(payload.error ?? `查询视频渲染任务失败 (${response.status})。`);
    }

    transientErrors = 0;
    const jobStatus = String(payload.status || "");
    const rawProgress = clamp(Number(payload.progress || 0), 0, 100);
    const mappedProgress = rangeStart + (rawProgress / 100) * (rangeEnd - rangeStart);

    if (jobStatus === "queued" || jobStatus === "running") {
      options.onProgress?.({
        phase: payload.phase || "rendering",
        status: jobStatus,
        jobId,
        serverProgress: rawProgress,
        progress: mappedProgress,
        message:
          payload.message ||
          (jobStatus === "queued"
            ? "视频渲染任务已排队，等待服务端开始..."
            : `服务端正在合成视频（${Math.round(rawProgress)}%）...`),
        slideIndex: options.totalSlides || 0,
        totalSlides: options.totalSlides || 0,
      });

      await sleep(pollIntervalMs);
      continue;
    }

    if (jobStatus === "done") {
      options.onProgress?.({
        phase: "done",
        status: "done",
        jobId,
        serverProgress: 100,
        progress: 1,
        message: "视频合成完成，正在准备下载...",
        slideIndex: options.totalSlides || 0,
        totalSlides: options.totalSlides || 0,
      });

      return normalizeServerRenderResult(payload.result || payload, {
        jobId,
        defaultFileName: options.defaultFileName,
        defaultExportMode: options.defaultExportMode,
      });
    }

    if (jobStatus === "error") {
      throw new Error(payload.error || payload.message || "服务端视频渲染失败。");
    }

    throw new Error(`服务端返回了未知的渲染任务状态：${jobStatus || "unknown"}`);
  }
}

async function renderProjectToVideoFast(project, options = {}) {
  const totalSlides = project.slides.length;
  const defaultFileName = replaceVideoExtension(safeVideoName(project.title), "mp4");
  const defaultExportMode = project.videoExportMode || "compatible";

  options.onProgress?.({
    phase: "tts",
    progress: 0,
    message: "正在生成旁白音频...",
    slideIndex: 0,
    totalSlides,
  });

  const speechAssets = await requestSpeechAssets(project, (ttsProgress) => {
    const ratio = clamp(Number(ttsProgress?.progress || 0), 0, 1);
    options.onProgress?.({
      ...ttsProgress,
      phase: "tts",
      progress: ratio * 0.25,
    });
  });
  const assetMap = new Map(speechAssets.map((asset) => [asset.slideId, asset]));

  let uploadedCount = 0;
  const slidePayloads = await mapWithConcurrency(project.slides, SERVER_RENDER_UPLOAD_CONCURRENCY, async (slide, index) => {
    const asset = assetMap.get(slide.id);
    if (!asset) {
      throw new Error(`没有找到第 ${index + 1} 页对应的语音资源。`);
    }

    const snapshot = project.slideSnapshots[index];
    if (!snapshot) {
      throw new Error(`没有找到第 ${index + 1} 页对应的原画面快照。`);
    }

    const needUpload = shouldUploadSlideSnapshot(snapshot);
    const hasMeasuredDuration = Number.isFinite(Number(asset.durationSec)) && Number(asset.durationSec) > 0;

    const [durationSec] = await Promise.all([
      hasMeasuredDuration ? Promise.resolve(Number(asset.durationSec)) : loadAudioDurationSec(asset),
      needUpload ? uploadServerRenderSnapshot(project.id, index, snapshot) : Promise.resolve({ skipped: true }),
    ]);

    uploadedCount += 1;
    options.onProgress?.({
      phase: "preload",
      progress: 0.25 + (uploadedCount / Math.max(totalSlides, 1)) * 0.15,
      message: needUpload
        ? `正在上传页面画面资源（${uploadedCount}/${totalSlides}）...`
        : `正在校验服务端页图与语音资源（${uploadedCount}/${totalSlides}）...`,
      slideIndex: uploadedCount,
      totalSlides,
    });

    const measuredCaptions =
      Array.isArray(asset.captionSegments) && asset.captionSegments.length > 0 ? asset.captionSegments : null;
    const captionSegments = project.subtitleEnabled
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

  options.onProgress?.({
    phase: "rendering",
    progress: 0.4,
    message: "正在向服务端提交 FFmpeg 异步渲染任务...",
    slideIndex: totalSlides,
    totalSlides,
  });

  const response = await fetch("/api/render/video-fast", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      projectId: project.id,
      title: project.title,
      fileName: defaultFileName,
      exportMode: project.videoExportMode || "compatible",
      subtitleEnabled: project.subtitleEnabled,
      captionStyleId: project.captionStyleId,
      transition: project.transition || "none",
      transitionDurationSec: Number.isFinite(Number(project.transitionDurationSec))
        ? Number(project.transitionDurationSec)
        : 0.5,
      sentencePauseMs: Number.isFinite(Number(project.sentencePauseMs)) ? Number(project.sentencePauseMs) : 250,
      slidePauseMs: Number.isFinite(Number(project.slidePauseMs)) ? Number(project.slidePauseMs) : 450,
      bgmEnabled: Boolean(project.bgmEnabled),
      bgmVolume: Number.isFinite(Number(project.bgmVolume)) ? Number(project.bgmVolume) : 0.12,
      slides: slidePayloads,
    }),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? "FFmpeg 渲染任务提交失败。");
  }

  if (isAcceptedJobResponse(response, payload) && payload.jobId) {
    options.onJobCreated?.(payload);
    options.onProgress?.({
      phase: payload.phase || "queued",
      status: payload.status || "queued",
      jobId: payload.jobId,
      serverProgress: Number(payload.progress || 0),
      progress: 0.4,
      message: payload.message || "视频渲染任务已提交，等待服务端开始合成...",
      slideIndex: totalSlides,
      totalSlides,
    });

    return pollServerRenderJob(payload.jobId, {
      onProgress: options.onProgress,
      totalSlides,
      defaultFileName,
      defaultExportMode,
      progressRange: [0.4, 1],
      pollIntervalMs: options.pollIntervalMs,
    });
  }

  if (response.ok && payload.fileName) {
    return normalizeServerRenderResult(payload, {
      defaultFileName,
      defaultExportMode,
    });
  }

  throw new Error(payload.error ?? "服务端未返回有效的视频渲染任务 ID。");
}

async function renderSlideSegment({
  audioBuffer,
  audioContext,
  destination,
  onProgress,
  project,
  slide,
  slideImage,
  slideIndex,
  totalSlides,
  context,
}) {
  const gainNode = audioContext.createGain();
  gainNode.connect(destination);

  const sourceNode = audioContext.createBufferSource();
  sourceNode.buffer = audioBuffer;
  sourceNode.connect(gainNode);

  const durationSec = Math.max(audioBuffer.duration, 0.2);
  const startAt = audioContext.currentTime + 0.03;
  const endAt = startAt + durationSec;

  drawFrame(context, project, slide, slideImage, 0, durationSec);
  sourceNode.start(startAt);

  while (true) {
    const now = audioContext.currentTime;
    const elapsed = clamp(now - startAt, 0, durationSec);
    drawFrame(context, project, slide, slideImage, elapsed, durationSec);
    onProgress?.({
      phase: "rendering",
      slideIndex: slideIndex + 1,
      totalSlides,
      progress: (slideIndex + clamp(elapsed / durationSec, 0, 1)) / totalSlides,
      message: `正在渲染第 ${slideIndex + 1}/${totalSlides} 页`,
    });

    if (now >= endAt + 0.02) {
      break;
    }

    await sleep(FRAME_INTERVAL_MS);
  }

  gainNode.disconnect();
}

export function supportsLocalVideoRender() {
  return Boolean(
    window.MediaRecorder &&
      HTMLCanvasElement.prototype.captureStream &&
      chooseMimeType() &&
      (window.AudioContext || window.webkitAudioContext),
  );
}

export async function renderProjectToVideo(project, options = {}) {
  return renderProjectToVideoFast(project, options);
}

export async function renderProjectToVideoLocal(project, options = {}) {
  if (!supportsLocalVideoRender()) {
    throw new Error("当前浏览器不支持本地视频录制，请使用最新版 Chrome。");
  }
  if (!Array.isArray(project.slideSnapshots) || project.slideSnapshots.length === 0) {
    throw new Error("当前项目缺少 PPT 原页快照，无法生成视频。");
  }

  const mimeType = chooseMimeType();
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const audioContext = new AudioContextClass();
  await audioContext.resume();

  options.onProgress?.({
    phase: "tts",
    progress: 0,
    message: "正在生成旁白音频...",
    slideIndex: 0,
    totalSlides: project.slides.length,
  });

  const speechAssets = await requestSpeechAssets(project, options.onProgress);
  const assetMap = new Map(speechAssets.map((asset) => [asset.slideId, asset]));

  const canvas = document.createElement("canvas");
  canvas.width = FRAME_WIDTH;
  canvas.height = FRAME_HEIGHT;
  const context = canvas.getContext("2d");

  const mediaDestination = audioContext.createMediaStreamDestination();
  const canvasStream = canvas.captureStream(FRAME_RATE);
  const composedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...mediaDestination.stream.getAudioTracks(),
  ]);

  const chunks = [];
  const recorder = new MediaRecorder(composedStream, {
    mimeType,
    videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
    audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
  });

  recorder.ondataavailable = (event) => {
    if (event.data?.size) {
      chunks.push(event.data);
    }
  };

  const stopped = new Promise((resolve, reject) => {
    recorder.onstop = resolve;
    recorder.onerror = () => reject(recorder.error ?? new Error("视频录制失败。"));
  });

  recorder.start(1000);

  for (let index = 0; index < project.slides.length; index += 1) {
    const slide = project.slides[index];
    const asset = assetMap.get(slide.id);
    if (!asset) {
      throw new Error(`没有找到第 ${index + 1} 页对应的语音资源。`);
    }

    const snapshot = project.slideSnapshots[index];
    if (!snapshot?.url) {
      throw new Error(`没有找到第 ${index + 1} 页对应的原画面快照。`);
    }

    options.onProgress?.({
      phase: "preload",
      progress: index / Math.max(project.slides.length, 1),
      message: `正在装配第 ${index + 1}/${project.slides.length} 页资源...`,
      slideIndex: index + 1,
      totalSlides: project.slides.length,
    });

    const [decodedAsset, slideImage] = await Promise.all([
      decodeAudioAsset(asset, audioContext),
      loadImage(snapshot.url),
    ]);

    await renderSlideSegment({
      audioBuffer: decodedAsset.audioBuffer,
      audioContext,
      destination: mediaDestination,
      onProgress: options.onProgress,
      project,
      slide,
      slideImage,
      slideIndex: index,
      totalSlides: project.slides.length,
      context,
    });
    await waitForAnimationFrame();
  }

  recorder.stop();
  await stopped;

  for (const track of composedStream.getTracks()) {
    track.stop();
  }
  await audioContext.close();

  return {
    blob: new Blob(chunks, { type: mimeType }),
    mimeType,
    fileName: safeVideoName(project.title),
  };
}

export async function transcodeVideoToMp4(videoFile) {
  const response = await fetch(`/api/transcode/mp4?fileName=${encodeURIComponent(videoFile.fileName)}`, {
    method: "POST",
    headers: {
      "Content-Type": videoFile.mimeType || "video/webm",
    },
    body: videoFile.blob,
  });

  const contentType = response.headers.get("content-type") || "";
  if (!response.ok || contentType.includes("application/json")) {
    let message = "MP4 转码失败。";
    try {
      const payload = await response.json();
      message = payload.error ?? message;
    } catch {
      message = response.statusText || message;
    }
    throw new Error(message);
  }

  const fileNameHeader = response.headers.get("x-export-file-name");
  const fileName = fileNameHeader
    ? decodeURIComponent(fileNameHeader)
    : replaceVideoExtension(videoFile.fileName, "mp4");

  return {
    blob: await response.blob(),
    mimeType: "video/mp4",
    fileName,
  };
}

export async function saveVideoToDownloads(videoFile) {
  const response = await fetch(`/api/export/save?fileName=${encodeURIComponent(videoFile.fileName)}`, {
    method: "POST",
    headers: {
      "Content-Type": videoFile.mimeType || "application/octet-stream",
    },
    body: videoFile.blob,
  });

  const payload = await response.json();
  if (!response.ok) {
    throw new Error(payload.error ?? "保存到下载文件夹失败。");
  }

  return payload;
}
