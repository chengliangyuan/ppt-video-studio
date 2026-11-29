import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { splitNarrationIntoCaptionSegments } from "../src/studioModel.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_SENTENCE_PAUSE_MS = 250;
export const DEFAULT_SLIDE_PAUSE_MS = 450;
export const DEFAULT_TTS_RETRY_DELAYS_MS = Object.freeze([1000, 3000, 8000]);

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function resolveTtsCacheDir(env = process.env) {
  const override = String(env?.PPT_VIDEO_STUDIO_TTS_CACHE_DIR || "").trim();
  if (override) {
    return path.resolve(override);
  }
  const home = String(env?.HOME || "").trim() || homedir();
  return path.join(home, "tts-cache");
}

export function normalizePauseMs(value, fallback = 0) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  return Math.max(0, Math.min(5000, Math.round(numeric)));
}

export function splitNarrationIntoSentences(narration) {
  return splitNarrationIntoCaptionSegments(String(narration || ""));
}

/**
 * 句级 TTS 缓存 key：sha1(provider|model|voice|instructions|sentence)
 */
export function buildSentenceTtsCacheKey({
  provider = "",
  model = "",
  voice = "",
  instructions = "",
  sentence = "",
}) {
  const normalizedSentence = String(sentence || "").replace(/\s+/g, " ").trim();
  const payload = [
    String(provider || "").trim(),
    String(model || "").trim(),
    String(voice || "").trim(),
    String(instructions || "").trim(),
    normalizedSentence,
  ].join("|");
  return createHash("sha1").update(payload).digest("hex");
}

/**
 * 解析标准及带扩展块（LIST/fact/JUNK 等）的 RIFF WAVE 头，计算精确音频时长（秒）。
 */
export function parseWavDurationFromBuffer(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (bytes.length < 44) {
    return null;
  }

  if (bytes.subarray(0, 4).toString("ascii") !== "RIFF" || bytes.subarray(8, 12).toString("ascii") !== "WAVE") {
    return null;
  }

  let byteRate = 0;
  let sampleRate = 0;
  let numChannels = 0;
  let bitsPerSample = 0;
  let dataSize = 0;
  let offset = 12;

  while (offset + 8 <= bytes.length) {
    const chunkId = bytes.subarray(offset, offset + 4).toString("ascii");
    const chunkSize = bytes.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;

    if (chunkId === "fmt " && chunkDataStart + 16 <= bytes.length) {
      numChannels = bytes.readUInt16LE(chunkDataStart + 2);
      sampleRate = bytes.readUInt32LE(chunkDataStart + 4);
      byteRate = bytes.readUInt32LE(chunkDataStart + 8);
      bitsPerSample = bytes.readUInt16LE(chunkDataStart + 14);
    } else if (chunkId === "data") {
      dataSize = Math.min(chunkSize, Math.max(0, bytes.length - chunkDataStart));
    }

    const paddedSize = chunkSize + (chunkSize % 2);
    offset = chunkDataStart + paddedSize;
    if (paddedSize === 0 && chunkSize === 0) {
      break;
    }
  }

  const effectiveByteRate =
    byteRate > 0 ? byteRate : sampleRate > 0 && numChannels > 0 && bitsPerSample > 0 ? (sampleRate * numChannels * bitsPerSample) / 8 : 0;

  if (dataSize > 0 && effectiveByteRate > 0) {
    return dataSize / effectiveByteRate;
  }

  return null;
}

export function parseFfmpegDurationFromStderr(stderr) {
  const text = String(stderr || "");
  const match = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/iu);
  if (!match) {
    return null;
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (!Number.isFinite(hours) || !Number.isFinite(minutes) || !Number.isFinite(seconds)) {
    return null;
  }

  const total = hours * 3600 + minutes * 60 + seconds;
  return total > 0 ? total : null;
}

export async function measureAudioDurationSec(filePath, { ffmpegBin = "" } = {}) {
  const ext = path.extname(String(filePath || "")).toLowerCase();
  try {
    const buffer = await fs.readFile(filePath);
    if (ext === ".wav" || (buffer.length >= 12 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WAVE")) {
      const wavDuration = parseWavDurationFromBuffer(buffer);
      if (Number.isFinite(wavDuration) && wavDuration > 0) {
        return wavDuration;
      }
    }
  } catch {
    // fall through to ffmpeg -i
  }

  if (!ffmpegBin) {
    throw new Error(`无法测量音频时长（缺少 FFmpeg）：${filePath}`);
  }

  await fs.chmod(ffmpegBin, 0o755).catch(() => undefined);
  let stderrText = "";
  try {
    const result = await execFileAsync(ffmpegBin, ["-i", filePath], {
      maxBuffer: 4 * 1024 * 1024,
    });
    stderrText = result.stderr || "";
  } catch (error) {
    // ffmpeg -i <input> without output exits with code 1 while printing stream metadata to stderr
    stderrText = String(error?.stderr || error?.message || "");
  }

  const parsed = parseFfmpegDurationFromStderr(stderrText);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }

  throw new Error(`无法通过 FFmpeg 解析音频时长：${path.basename(filePath)}`);
}

export function buildMeasuredCaptionTimeline(
  sentenceEntries = [],
  { sentencePauseMs = DEFAULT_SENTENCE_PAUSE_MS, slidePauseMs = DEFAULT_SLIDE_PAUSE_MS } = {},
) {
  const safeSentencePauseMs = normalizePauseMs(sentencePauseMs, DEFAULT_SENTENCE_PAUSE_MS);
  const safeSlidePauseMs = normalizePauseMs(slidePauseMs, DEFAULT_SLIDE_PAUSE_MS);
  const sentencePauseSec = safeSentencePauseMs / 1000;
  const slidePauseSec = safeSlidePauseMs / 1000;

  let cursor = 0;
  const captionSegments = [];
  const validEntries = Array.from(sentenceEntries || []).filter((entry) => String(entry?.text || "").trim());

  validEntries.forEach((entry, index) => {
    const durationSec = Math.max(0.05, Number(entry.durationSec) || 0.05);
    const startSec = Number(cursor.toFixed(3));
    const endSec = Number((cursor + durationSec).toFixed(3));
    const segment = {
      text: String(entry.text).trim(),
      startSec,
      endSec,
    };
    if (Array.isArray(entry.wordBoundaries) && entry.wordBoundaries.length > 0) {
      segment.wordBoundaries = entry.wordBoundaries.map((wb) => ({
        text: String(wb.text || ""),
        startSec: Number((startSec + (Number(wb.offsetMs) || 0) / 1000).toFixed(3)),
        endSec: Number((startSec + ((Number(wb.offsetMs) || 0) + (Number(wb.durationMs) || 0)) / 1000).toFixed(3)),
      }));
    }
    captionSegments.push(segment);
    cursor += durationSec;
    if (index < validEntries.length - 1 && sentencePauseSec > 0) {
      cursor += sentencePauseSec;
    }
  });

  if (slidePauseSec > 0) {
    cursor += slidePauseSec;
  }

  return {
    captionSegments,
    totalDurationSec: Number(Math.max(0.2, cursor).toFixed(3)),
    sentencePauseMs: safeSentencePauseMs,
    slidePauseMs: safeSlidePauseMs,
  };
}

export function buildSentenceAudioConcatArgs({
  sentencePaths = [],
  sentencePauseMs = DEFAULT_SENTENCE_PAUSE_MS,
  slidePauseMs = DEFAULT_SLIDE_PAUSE_MS,
  outputPath,
}) {
  const list = Array.from(sentencePaths || []).filter(Boolean);
  if (list.length === 0) {
    throw new Error("没有可用于拼接的逐句音频文件。");
  }

  const sentencePauseSec = normalizePauseMs(sentencePauseMs, DEFAULT_SENTENCE_PAUSE_MS) / 1000;
  const slidePauseSec = normalizePauseMs(slidePauseMs, DEFAULT_SLIDE_PAUSE_MS) / 1000;

  const args = ["-y"];
  list.forEach((filePath) => {
    args.push("-i", filePath);
  });

  const filterParts = [];
  const streamLabels = [];

  list.forEach((_, index) => {
    const isLast = index === list.length - 1;
    const padSec = isLast ? slidePauseSec : sentencePauseSec;
    const label = `[s${index}]`;
    const base = `[${index}:a]aformat=sample_rates=44100:channel_layouts=stereo`;
    if (padSec > 0) {
      filterParts.push(`${base},apad=pad_dur=${padSec.toFixed(3)}${label}`);
    } else {
      filterParts.push(`${base}${label}`);
    }
    streamLabels.push(label);
  });

  let mapLabel = streamLabels[0];
  if (list.length > 1) {
    filterParts.push(`${streamLabels.join("")}concat=n=${list.length}:v=0:a=1[aout]`);
    mapLabel = "[aout]";
  }

  args.push(
    "-filter_complex",
    filterParts.join(";"),
    "-map",
    mapLabel,
    "-c:a",
    "pcm_s16le",
    "-ar",
    "44100",
    "-ac",
    "2",
    outputPath,
  );

  return args;
}

async function fileExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function assembleSlideAudioWithPauses({
  sentencePaths,
  sentencePauseMs = DEFAULT_SENTENCE_PAUSE_MS,
  slidePauseMs = DEFAULT_SLIDE_PAUSE_MS,
  outputPath,
  ffmpegBin,
}) {
  const safeSentencePauseMs = normalizePauseMs(sentencePauseMs, DEFAULT_SENTENCE_PAUSE_MS);
  const safeSlidePauseMs = normalizePauseMs(slidePauseMs, DEFAULT_SLIDE_PAUSE_MS);

  if (
    sentencePaths.length === 1 &&
    safeSlidePauseMs === 0 &&
    path.extname(sentencePaths[0]).toLowerCase() === ".wav" &&
    path.extname(outputPath).toLowerCase() === ".wav"
  ) {
    await fs.copyFile(sentencePaths[0], outputPath);
    return outputPath;
  }

  if (!ffmpegBin) {
    throw new Error("缺少 FFmpeg，无法拼接逐句旁白音频与停顿。");
  }

  await fs.chmod(ffmpegBin, 0o755).catch(() => undefined);
  const tempOut = `${outputPath}.${randomUUID().slice(0, 8)}.tmp.wav`;
  const args = buildSentenceAudioConcatArgs({
    sentencePaths,
    sentencePauseMs: safeSentencePauseMs,
    slidePauseMs: safeSlidePauseMs,
    outputPath: tempOut,
  });

  try {
    await execFileAsync(ffmpegBin, args, { maxBuffer: 16 * 1024 * 1024 });
    await fs.rename(tempOut, outputPath);
    return outputPath;
  } finally {
    await fs.unlink(tempOut).catch(() => undefined);
  }
}

async function readCachedSentenceMetadata(metaPath) {
  try {
    const raw = await fs.readFile(metaPath, "utf8");
    const parsed = JSON.parse(raw);
    return {
      wordBoundaries: Array.isArray(parsed?.wordBoundaries) ? parsed.wordBoundaries : [],
      durationMs: Number.isFinite(Number(parsed?.durationMs)) && Number(parsed?.durationMs) > 0 ? Number(parsed.durationMs) : 0,
    };
  } catch {
    return { wordBoundaries: [], durationMs: 0 };
  }
}

async function touchFileForLru(targetPath) {
  const now = new Date();
  await fs.utimes(targetPath, now, now).catch(() => undefined);
}

function getProviderChineseTitle(providerId, providerLabel = "") {
  const normalized = String(providerId || "").trim().toLowerCase();
  if (normalized === "edge") return "Edge TTS";
  if (normalized === "azure") return "Azure Speech";
  if (normalized === "custom") return "自定义 TTS";
  return providerLabel || "TTS";
}

function sanitizeFailureReasonForUser(error) {
  const raw = error instanceof Error ? error.message : String(error || "");
  const firstLine = raw.split(/\r?\n/u)[0].trim();
  if (!firstLine) {
    return "网络连接异常或服务暂时不可用";
  }
  // 去掉任何潜在的栈信息前缀，仅保留友好摘要
  const stripped = firstLine.replace(/^\s*(?:Error|TypeError|RangeError):\s*/iu, "").trim();
  if (/^[\x20-\x7E]+$/u.test(stripped)) {
    return "网络连接异常或上游服务无响应";
  }
  return stripped.slice(0, 200);
}

export function formatSentenceTtsFailureMessage({
  providerId = "edge",
  providerLabel = "",
  sentenceNumber = 1,
  retriesAttempted = 3,
  lastError = null,
} = {}) {
  const engineName = getProviderChineseTitle(providerId, providerLabel);
  const reason = sanitizeFailureReasonForUser(lastError);
  return `语音合成（${engineName}）失败：第 ${sentenceNumber} 句在重试 ${retriesAttempted} 次后仍未成功（${reason}）。`;
}

/**
 * 逐句带指数退避重试与引擎兜底链的合成执行器。
 * - 默认重试 3 次，退避间隔 [1000, 3000, 8000] ms（共最多 4 次尝试）。
 * - 若主引擎耗尽重试仍失败，依次尝试 fallbackSessions 中的兜底引擎，并在日志/回调中注明。
 * - 若所有可用引擎均失败，抛出中文友好错误（含引擎名称与失败句子序号，不含英文堆栈）。
 */
export async function synthesizeSentenceWithResilience({
  sentence,
  sentenceNumber = 1,
  primarySession,
  fallbackSessions = [],
  createTempPath,
  ffmpegBin = "",
  retryDelaysMs = DEFAULT_TTS_RETRY_DELAYS_MS,
  sleepImpl = defaultSleep,
  onLog = null,
  onFallback = null,
}) {
  const delays = Array.isArray(retryDelaysMs) ? retryDelaysMs : DEFAULT_TTS_RETRY_DELAYS_MS;
  const maxRetries = delays.length;

  const runSessionWithRetries = async (session, isFallbackAttempt) => {
    const provider = session.provider;
    const providerLabel = session.providerLabel || provider?.label || getProviderChineseTitle(session.providerId);
    let lastError = null;

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const ext = session.cacheMeta?.extension || provider?.defaultExtension || ".mp3";
      const tempPath = createTempPath(session.providerId, ext);
      try {
        const synthResult = await provider.synthesizeSentence({
          sentence,
          voiceProfile: session.lockedVoiceProfile,
          settings: session.settingsSnapshot,
          targetPath: tempPath,
          ffmpegBin,
        });
        return {
          synthResult,
          producedPath: synthResult?.audioPath || tempPath,
          tempPath,
          session,
          attemptsUsed: attempt + 1,
          retriesUsed: attempt,
        };
      } catch (error) {
        lastError = error;
        await fs.unlink(tempPath).catch(() => undefined);

        if (attempt < maxRetries) {
          const delayMs = Math.max(0, Number(delays[attempt]) || 0);
          const delaySec = Number((delayMs / 1000).toFixed(delayMs % 1000 === 0 ? 0 : 1));
          const reason = sanitizeFailureReasonForUser(error);
          const logMsg = `第 ${sentenceNumber} 句${isFallbackAttempt ? "兜底引擎 " : ""}${providerLabel} 合成失败（${reason}），${delaySec}s 后进行第 ${attempt + 1}/${maxRetries} 次重试`;
          onLog?.({
            level: "warn",
            type: "retry",
            providerId: session.providerId,
            providerLabel,
            sentenceNumber,
            retryAttempt: attempt + 1,
            maxRetries,
            delayMs,
            message: logMsg,
          });
          if (delayMs > 0) {
            await sleepImpl(delayMs);
          }
        }
      }
    }

    throw lastError || new Error("语音合成失败");
  };

  let primaryError = null;
  try {
    const primaryOutcome = await runSessionWithRetries(primarySession, false);
    return {
      ...primaryOutcome,
      fallbackUsed: false,
      fallbackFrom: "",
    };
  } catch (error) {
    primaryError = error;
  }

  const primaryLabel =
    primarySession.providerLabel || primarySession.provider?.label || getProviderChineseTitle(primarySession.providerId);
  const fallbacks = Array.isArray(fallbackSessions) ? fallbackSessions : [];
  let lastError = primaryError;

  for (const fallbackSession of fallbacks) {
    const fallbackLabel =
      fallbackSession.providerLabel ||
      fallbackSession.provider?.label ||
      getProviderChineseTitle(fallbackSession.providerId);
    const fallbackMsg = `第 ${sentenceNumber} 句 ${primaryLabel} 重试 ${maxRetries} 次后仍失败，自动兜底切换至 ${fallbackLabel} 补合成`;
    onLog?.({
      level: "warn",
      type: "fallback",
      fromProviderId: primarySession.providerId,
      fromProviderLabel: primaryLabel,
      toProviderId: fallbackSession.providerId,
      toProviderLabel: fallbackLabel,
      sentenceNumber,
      message: fallbackMsg,
    });

    try {
      const fallbackOutcome = await runSessionWithRetries(fallbackSession, true);
      onFallback?.({
        sentenceNumber,
        fromProviderId: primarySession.providerId,
        fromProviderLabel: primaryLabel,
        toProviderId: fallbackSession.providerId,
        toProviderLabel: fallbackLabel,
        voice: fallbackSession.voice,
        message: fallbackMsg,
      });
      return {
        ...fallbackOutcome,
        fallbackUsed: true,
        fallbackFrom: primarySession.providerId,
      };
    } catch (fallbackErr) {
      lastError = fallbackErr;
      const failFallbackMsg = `第 ${sentenceNumber} 句兜底引擎 ${fallbackLabel} 重试 ${maxRetries} 次后仍失败（${sanitizeFailureReasonForUser(fallbackErr)}）`;
      onLog?.({
        level: "error",
        type: "fallback-failed",
        providerId: fallbackSession.providerId,
        providerLabel: fallbackLabel,
        sentenceNumber,
        message: failFallbackMsg,
      });
    }
  }

  const finalMessage = formatSentenceTtsFailureMessage({
    providerId: primarySession.providerId,
    providerLabel: primaryLabel,
    sentenceNumber,
    retriesAttempted: maxRetries,
    lastError: primaryError || lastError,
  });
  const finalError = new Error(finalMessage);
  finalError.sentenceNumber = sentenceNumber;
  finalError.providerId = primarySession.providerId;
  throw finalError;
}

function buildAdHocLockedSession({ ttsProvider, voiceProfile = {}, settings = {} }) {
  const settingsSnapshot = Object.freeze({ ...(settings || {}) });
  const cacheMeta = Object.freeze(
    typeof ttsProvider.resolveCacheMetadata === "function"
      ? { ...ttsProvider.resolveCacheMetadata({ voiceProfile: voiceProfile || {}, settings: settingsSnapshot }) }
      : {
          provider: ttsProvider.id || "",
          model: "",
          voice: "",
          instructions: "",
          extension: ttsProvider.defaultExtension || ".mp3",
        },
  );
  const lockedVoice = String(cacheMeta.voice || "");
  const lockedVoiceProfile = Object.freeze({
    ...(voiceProfile || {}),
    ...(ttsProvider.id === "edge" || ttsProvider.id === "azure"
      ? { edgeVoice: lockedVoice, azureVoice: lockedVoice }
      : {}),
    ...(ttsProvider.id === "custom" ? { customTtsVoice: lockedVoice } : {}),
  });

  return Object.freeze({
    providerId: cacheMeta.provider || ttsProvider.id || "",
    providerLabel: ttsProvider.label || getProviderChineseTitle(ttsProvider.id),
    provider: ttsProvider,
    voice: lockedVoice,
    cacheMeta,
    lockedVoiceProfile,
    settingsSnapshot,
    fallbackSessions: Object.freeze([]),
  });
}

export async function synthesizeSlideBySentence({
  slide,
  provider,
  model,
  voice,
  instructions,
  sentenceExtension = ".wav",
  ttsCacheDir = resolveTtsCacheDir(),
  generatedAudioDir,
  ffmpegBin,
  sentencePauseMs = DEFAULT_SENTENCE_PAUSE_MS,
  slidePauseMs = DEFAULT_SLIDE_PAUSE_MS,
  synthesizeSentenceToFile,
  ttsProvider = null,
  voiceProfile = null,
  settings = null,
  lockedSession = null,
  retryDelaysMs = DEFAULT_TTS_RETRY_DELAYS_MS,
  sleepImpl = defaultSleep,
  onLog = null,
  onFallback = null,
}) {
  const sentences = splitNarrationIntoSentences(slide?.narration || "");
  if (sentences.length === 0) {
    throw new Error(`幻灯片 ${slide?.id || ""} 没有可生成语音的文稿。`);
  }

  // 一轮渲染开始时锁定一次生效音色与配置快照，整页所有句子共用同一个不可变会话常量
  const activeSession =
    lockedSession ||
    (ttsProvider && typeof ttsProvider.synthesizeSentence === "function"
      ? buildAdHocLockedSession({ ttsProvider, voiceProfile, settings })
      : null);

  const resolvedMeta = activeSession?.cacheMeta || null;
  const effectiveProvider = provider || resolvedMeta?.provider || activeSession?.providerId || ttsProvider?.id || "";
  const effectiveModel = model !== undefined ? model : resolvedMeta?.model || "";
  const effectiveVoice = voice !== undefined ? voice : resolvedMeta?.voice || "";
  const effectiveInstructions = instructions !== undefined ? instructions : resolvedMeta?.instructions || "";
  const effectiveExtension = resolvedMeta?.extension || ttsProvider?.defaultExtension || sentenceExtension || ".mp3";

  await fs.mkdir(ttsCacheDir, { recursive: true });
  await fs.mkdir(generatedAudioDir, { recursive: true });

  const safeSentencePauseMs = normalizePauseMs(sentencePauseMs, DEFAULT_SENTENCE_PAUSE_MS);
  const safeSlidePauseMs = normalizePauseMs(slidePauseMs, DEFAULT_SLIDE_PAUSE_MS);

  const sentenceEntries = [];
  const sentencePaths = [];
  const sentenceKeys = [];
  const fallbackEvents = [];
  const logs = [];
  let cacheHits = 0;

  const recordLog = (entry) => {
    logs.push(entry);
    onLog?.(entry);
  };

  for (let sentenceIndex = 0; sentenceIndex < sentences.length; sentenceIndex += 1) {
    const sentence = sentences[sentenceIndex];
    const sentenceNumber = sentenceIndex + 1;
    const primaryKey = buildSentenceTtsCacheKey({
      provider: effectiveProvider,
      model: effectiveModel,
      voice: effectiveVoice,
      instructions: effectiveInstructions,
      sentence,
    });
    const primaryCachedPath = path.join(ttsCacheDir, `${primaryKey}${effectiveExtension}`);
    const primaryMetaPath = path.join(ttsCacheDir, `${primaryKey}.meta.json`);

    let finalKey = primaryKey;
    let finalCachedPath = primaryCachedPath;
    let wordBoundaries = [];
    let reportedDurationMs = 0;

    if (await fileExists(primaryCachedPath)) {
      cacheHits += 1;
      await touchFileForLru(primaryCachedPath);
      const cachedMeta = await readCachedSentenceMetadata(primaryMetaPath);
      wordBoundaries = cachedMeta.wordBoundaries;
      reportedDurationMs = cachedMeta.durationMs;
      if (wordBoundaries.length > 0) {
        await touchFileForLru(primaryMetaPath);
      }
    } else if (activeSession) {
      const outcome = await synthesizeSentenceWithResilience({
        sentence,
        sentenceNumber,
        primarySession: activeSession,
        fallbackSessions: activeSession.fallbackSessions || [],
        createTempPath: (provId, ext) =>
          path.join(ttsCacheDir, `.${provId}-${primaryKey.slice(0, 12)}-${randomUUID().slice(0, 8)}.tmp${ext}`),
        ffmpegBin,
        retryDelaysMs,
        sleepImpl,
        onLog: recordLog,
        onFallback: (event) => {
          fallbackEvents.push(event);
          onFallback?.(event);
        },
      });

      const usedMeta = outcome.session?.cacheMeta || resolvedMeta;
      const usedExtension = usedMeta?.extension || effectiveExtension;
      finalKey = outcome.fallbackUsed
        ? buildSentenceTtsCacheKey({
            provider: usedMeta?.provider || outcome.session.providerId,
            model: usedMeta?.model || "",
            voice: usedMeta?.voice || outcome.session.voice || "",
            instructions: usedMeta?.instructions || "",
            sentence,
          })
        : primaryKey;
      finalCachedPath = path.join(ttsCacheDir, `${finalKey}${usedExtension}`);
      const finalMetaPath = path.join(ttsCacheDir, `${finalKey}.meta.json`);

      try {
        if (outcome.producedPath !== finalCachedPath) {
          await fs.rename(outcome.producedPath, finalCachedPath);
        }
        if (Array.isArray(outcome.synthResult?.wordBoundaries) && outcome.synthResult.wordBoundaries.length > 0) {
          wordBoundaries = outcome.synthResult.wordBoundaries;
        }
        if (Number.isFinite(Number(outcome.synthResult?.durationMs)) && Number(outcome.synthResult?.durationMs) > 0) {
          reportedDurationMs = Number(outcome.synthResult.durationMs);
        }
        if (wordBoundaries.length > 0 || reportedDurationMs > 0) {
          await fs
            .writeFile(
              finalMetaPath,
              JSON.stringify({ wordBoundaries, durationMs: reportedDurationMs }),
              "utf8",
            )
            .catch(() => undefined);
        }
      } finally {
        if (outcome.tempPath && outcome.tempPath !== finalCachedPath) {
          await fs.unlink(outcome.tempPath).catch(() => undefined);
        }
      }
    } else if (typeof synthesizeSentenceToFile === "function") {
      const tempPath = path.join(ttsCacheDir, `.${primaryKey}-${randomUUID().slice(0, 8)}.tmp${effectiveExtension}`);
      try {
        await synthesizeSentenceToFile(sentence, tempPath);
        await fs.rename(tempPath, primaryCachedPath);
      } finally {
        await fs.unlink(tempPath).catch(() => undefined);
      }
    } else {
      throw new Error("缺少有效的逐句语音合成实现。");
    }

    let durationSec = 0;
    try {
      durationSec = await measureAudioDurationSec(finalCachedPath, { ffmpegBin });
    } catch (measureError) {
      if (reportedDurationMs > 0) {
        durationSec = reportedDurationMs / 1000;
      } else {
        throw measureError;
      }
    }

    sentenceKeys.push(finalKey);
    sentencePaths.push(finalCachedPath);
    sentenceEntries.push({
      text: sentence,
      cacheKey: finalKey,
      durationSec,
      wordBoundaries,
    });
  }

  const timeline = buildMeasuredCaptionTimeline(sentenceEntries, {
    sentencePauseMs: safeSentencePauseMs,
    slidePauseMs: safeSlidePauseMs,
  });

  const slideCacheKey = createHash("sha1")
    .update(
      JSON.stringify({
        v: 2,
        sentenceKeys,
        sentencePauseMs: safeSentencePauseMs,
        slidePauseMs: safeSlidePauseMs,
      }),
    )
    .digest("hex")
    .slice(0, 20);

  const slideOutputPath = path.join(generatedAudioDir, `${slideCacheKey}.wav`);
  if (!(await fileExists(slideOutputPath))) {
    await assembleSlideAudioWithPauses({
      sentencePaths,
      sentencePauseMs: safeSentencePauseMs,
      slidePauseMs: safeSlidePauseMs,
      outputPath: slideOutputPath,
      ffmpegBin,
    });
  }

  let measuredSlideDurationSec = timeline.totalDurationSec;
  try {
    const actualDuration = await measureAudioDurationSec(slideOutputPath, { ffmpegBin });
    if (Number.isFinite(actualDuration) && actualDuration > 0) {
      measuredSlideDurationSec = Number(actualDuration.toFixed(3));
    }
  } catch {
    // keep timeline totalDurationSec
  }

  return {
    slideId: slide.id,
    cacheKey: slideCacheKey,
    url: `/generated/audio/${slideCacheKey}.wav`,
    durationSec: measuredSlideDurationSec,
    captionSegments: timeline.captionSegments,
    sentenceCount: sentences.length,
    cacheHits,
    sentencePauseMs: safeSentencePauseMs,
    slidePauseMs: safeSlidePauseMs,
    provider: effectiveProvider,
    voice: effectiveVoice,
    fallbackEvents,
    logs,
  };
}
