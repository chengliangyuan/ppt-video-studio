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
}) {
  const sentences = splitNarrationIntoSentences(slide?.narration || "");
  if (sentences.length === 0) {
    throw new Error(`幻灯片 ${slide?.id || ""} 没有可生成语音的文稿。`);
  }

  const resolvedMeta =
    ttsProvider && typeof ttsProvider.resolveCacheMetadata === "function"
      ? ttsProvider.resolveCacheMetadata({ voiceProfile: voiceProfile || {}, settings: settings || {} })
      : null;

  const effectiveProvider = provider || resolvedMeta?.provider || ttsProvider?.id || "";
  const effectiveModel = model !== undefined ? model : resolvedMeta?.model || "";
  const effectiveVoice = voice !== undefined ? voice : resolvedMeta?.voice || "";
  const effectiveInstructions = instructions !== undefined ? instructions : resolvedMeta?.instructions || "";
  const effectiveExtension = resolvedMeta?.extension || ttsProvider?.defaultExtension || sentenceExtension || ".wav";

  await fs.mkdir(ttsCacheDir, { recursive: true });
  await fs.mkdir(generatedAudioDir, { recursive: true });

  const safeSentencePauseMs = normalizePauseMs(sentencePauseMs, DEFAULT_SENTENCE_PAUSE_MS);
  const safeSlidePauseMs = normalizePauseMs(slidePauseMs, DEFAULT_SLIDE_PAUSE_MS);

  const sentenceEntries = [];
  const sentencePaths = [];
  const sentenceKeys = [];
  let cacheHits = 0;

  for (const sentence of sentences) {
    const key = buildSentenceTtsCacheKey({
      provider: effectiveProvider,
      model: effectiveModel,
      voice: effectiveVoice,
      instructions: effectiveInstructions,
      sentence,
    });
    sentenceKeys.push(key);
    const cachedPath = path.join(ttsCacheDir, `${key}${effectiveExtension}`);
    const metaPath = path.join(ttsCacheDir, `${key}.meta.json`);
    let wordBoundaries = [];
    let reportedDurationMs = 0;

    if (await fileExists(cachedPath)) {
      cacheHits += 1;
      await touchFileForLru(cachedPath);
      const cachedMeta = await readCachedSentenceMetadata(metaPath);
      wordBoundaries = cachedMeta.wordBoundaries;
      reportedDurationMs = cachedMeta.durationMs;
      if (wordBoundaries.length > 0) {
        await touchFileForLru(metaPath);
      }
    } else {
      const tempPath = path.join(ttsCacheDir, `.${key}-${randomUUID().slice(0, 8)}.tmp${effectiveExtension}`);
      try {
        if (ttsProvider && typeof ttsProvider.synthesizeSentence === "function") {
          const synthResult = await ttsProvider.synthesizeSentence({
            sentence,
            voiceProfile: voiceProfile || {},
            settings: settings || {},
            targetPath: tempPath,
            ffmpegBin,
          });
          const producedPath = synthResult?.audioPath || tempPath;
          if (producedPath !== cachedPath) {
            await fs.rename(producedPath, cachedPath);
          }
          if (Array.isArray(synthResult?.wordBoundaries) && synthResult.wordBoundaries.length > 0) {
            wordBoundaries = synthResult.wordBoundaries;
          }
          if (Number.isFinite(Number(synthResult?.durationMs)) && Number(synthResult?.durationMs) > 0) {
            reportedDurationMs = Number(synthResult.durationMs);
          }
          if (wordBoundaries.length > 0 || reportedDurationMs > 0) {
            await fs
              .writeFile(
                metaPath,
                JSON.stringify({ wordBoundaries, durationMs: reportedDurationMs }),
                "utf8",
              )
              .catch(() => undefined);
          }
        } else if (typeof synthesizeSentenceToFile === "function") {
          await synthesizeSentenceToFile(sentence, tempPath);
          await fs.rename(tempPath, cachedPath);
        } else {
          throw new Error("缺少有效的逐句语音合成实现。");
        }
      } finally {
        await fs.unlink(tempPath).catch(() => undefined);
      }
    }

    let durationSec = 0;
    try {
      durationSec = await measureAudioDurationSec(cachedPath, { ffmpegBin });
    } catch (measureError) {
      if (reportedDurationMs > 0) {
        durationSec = reportedDurationMs / 1000;
      } else {
        throw measureError;
      }
    }

    sentencePaths.push(cachedPath);
    sentenceEntries.push({
      text: sentence,
      cacheKey: key,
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
  };
}
