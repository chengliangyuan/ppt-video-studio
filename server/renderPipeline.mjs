import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { cpus } from "node:os";

export const VIDEO_EXPORT_FRAME_RATE = 30;
export const FAST_RENDER_SEGMENT_SLIDE_COUNT = 12;
export const FFMPEG_ENCODE_THREADS = 2;
export const MP4_AUDIO_BITRATE = "128k";
export const MP4_AUDIO_SAMPLE_RATE = "44100";
export const MP4_H264_LEVEL = "4.0";
export const VIDEO_TRACK_TIMESCALE = "15360";
export const VIDEO_EXPORT_MODES = new Set(["compatible", "fast"]);
export const VIDEO_TRANSITIONS = new Set(["none", "fade"]);
export const DEFAULT_TRANSITION_DURATION_SEC = 0.5;
export const DEFAULT_BGM_VOLUME = 0.12;
export const LOUDNORM_FILTER = "loudnorm=I=-16:TP=-1.5:LRA=11";
export const ASS_PLAY_RES_X = 1920;
export const ASS_PLAY_RES_Y = 1080;

const STDERR_TAIL_LIMIT_BYTES = 64 * 1024;

export function resolveFastRenderSegmentConcurrency(cpuCount = cpus().length) {
  const numericCpus = Number(cpuCount);
  const safeCpus = Number.isFinite(numericCpus) && numericCpus > 0 ? Math.floor(numericCpus) : 1;
  return Math.min(2, Math.max(1, Math.floor(safeCpus / 2)));
}

export function normalizeVideoExportMode(value) {
  const mode = String(value || "compatible").trim();
  return VIDEO_EXPORT_MODES.has(mode) ? mode : "compatible";
}

export function normalizeVideoTransition(value, fallback = "none") {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) {
    return fallback;
  }
  return VIDEO_TRANSITIONS.has(raw) ? raw : fallback;
}

export function normalizeTransitionDurationSec(value, fallback = DEFAULT_TRANSITION_DURATION_SEC) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return fallback;
  }
  return Math.max(0.1, Math.min(2.0, Number(numeric.toFixed(3))));
}

export function normalizeBgmVolume(value, fallback = DEFAULT_BGM_VOLUME) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, Number(numeric.toFixed(3))));
}

export function escapeFilterPath(targetPath) {
  return String(targetPath)
    .replace(/\\/g, "/")
    .replace(/:/g, "\\:")
    .replace(/'/g, "\\'")
    .replace(/,/g, "\\,")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

export function resolveSubtitleForceStyle(captionStyleId, platform = process.platform) {
  const fontName = platform === "linux" ? "Noto Sans CJK SC" : "Noto Sans SC";
  if (captionStyleId === "contrast-bold") {
    return `Alignment=2,MarginV=26,FontName=${fontName},FontSize=17,BorderStyle=3,Outline=2,Shadow=0,PrimaryColour=&H00FFF8EF,OutlineColour=&H80101812,BackColour=&H80101812,Bold=1`;
  }

  if (captionStyleId === "glass-box") {
    return `Alignment=2,MarginV=24,FontName=${fontName},FontSize=16,BorderStyle=3,Outline=1,Shadow=0,PrimaryColour=&H00122122,OutlineColour=&H66FFFFFF,BackColour=&H66FFFFFF`;
  }

  return `Alignment=2,MarginV=24,FontName=${fontName},FontSize=16,BorderStyle=3,Outline=1,Shadow=0,PrimaryColour=&H00FFF8EF,OutlineColour=&HA611211F,BackColour=&HA611211F`;
}

/**
 * 基于 PlayResX=1920, PlayResY=1080 坐标系定义三套主字幕 ASS 样式：
 * 字号与描边按 1080 / 288 = 3.75 比例换算，MarginV 统一较基线下调 36px（54 / 62）以减少遮挡画面主体。
 */
export function resolveAssStyleDefinition(captionStyleId, platform = process.platform) {
  const fontName = platform === "linux" ? "Noto Sans CJK SC" : "Noto Sans SC";
  if (captionStyleId === "contrast-bold") {
    return {
      name: "Default",
      fontName,
      fontSize: 64,
      primaryColour: "&H00FFF8EF",
      secondaryColour: "&H00FFF8EF",
      outlineColour: "&H80101812",
      backColour: "&H80101812",
      bold: -1,
      borderStyle: 3,
      outline: 8,
      shadow: 0,
      alignment: 2,
      marginL: 120,
      marginR: 120,
      marginV: 62,
    };
  }

  if (captionStyleId === "glass-box") {
    return {
      name: "Default",
      fontName,
      fontSize: 60,
      primaryColour: "&H00122122",
      secondaryColour: "&H00122122",
      outlineColour: "&H66FFFFFF",
      backColour: "&H66FFFFFF",
      bold: 0,
      borderStyle: 3,
      outline: 4,
      shadow: 0,
      alignment: 2,
      marginL: 120,
      marginR: 120,
      marginV: 54,
    };
  }

  return {
    name: "Default",
    fontName,
    fontSize: 60,
    primaryColour: "&H00FFF8EF",
    secondaryColour: "&H00FFF8EF",
    outlineColour: "&HA611211F",
    backColour: "&HA611211F",
    bold: 0,
    borderStyle: 3,
    outline: 4,
    shadow: 0,
    alignment: 2,
    marginL: 120,
    marginR: 120,
    marginV: 54,
  };
}

export function formatAssTimestamp(seconds) {
  const totalCentis = Math.max(0, Math.round(Number(seconds || 0) * 100));
  const hours = Math.floor(totalCentis / 360_000);
  const minutes = Math.floor((totalCentis % 360_000) / 6_000);
  const secs = Math.floor((totalCentis % 6_000) / 100);
  const centis = totalCentis % 100;
  return `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(centis).padStart(2, "0")}`;
}

export function escapeAssText(text) {
  return String(text || "")
    .replace(/\\/g, "\\\\")
    .replace(/\{/g, "\\{")
    .replace(/\}/g, "\\}")
    .replace(/\r?\n/g, " ")
    .trim();
}

/**
 * 字幕排版约束：1920×1080 画布、左右边距各 120（可用宽 1680px），FontSize 64 下 24 全角单位约 1536px；
 * 取 24 个全角字宽为单行上限（半角字按 0.55 宽计），每条字幕固定单行（不换行、不输出 \N）。
 * 长句按标点/空白切分为多条单行字幕，并按字数比例分配时间，保证单行放得进画面且不压内容。
 */
export const CAPTION_MAX_LINE_UNITS = 24;
export const CAPTION_MAX_LINES_PER_CUE = 1;

const CAPTION_FULLWIDTH_HUNDREDTHS = 100;
const CAPTION_HALFWIDTH_HUNDREDTHS = 55;
const CAPTION_BREAK_AFTER = new Set(["，", "。", "；", "：", "、", "！", "？", "）", "】", "》", ",", ".", ";", ":", "!", "?", "…"]);

function captionCharUnitHundredths(char) {
  return /[\u1100-\u11FF\u2E80-\u9FFF\uA000-\uA4FF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{20000}-\u{3FFFD}]/u.test(char)
    ? CAPTION_FULLWIDTH_HUNDREDTHS
    : CAPTION_HALFWIDTH_HUNDREDTHS;
}

export function measureCaptionUnits(text) {
  let hundredths = 0;
  for (const ch of Array.from(String(text || ""))) {
    hundredths += captionCharUnitHundredths(ch);
  }
  return hundredths / 100;
}

export function wrapCaptionLines(text, maxUnits = CAPTION_MAX_LINE_UNITS) {
  const maxHundredths = Math.max(
    CAPTION_FULLWIDTH_HUNDREDTHS,
    Math.round(Number(maxUnits || CAPTION_MAX_LINE_UNITS) * 100),
  );
  const lines = [];
  for (const hardLine of String(text || "").split(/\r?\n/)) {
    const chars = Array.from(hardLine.replace(/[ \t]+/g, " ").trim());
    if (chars.length === 0) {
      continue;
    }
    let current = "";
    let currentHundredths = 0;
    let breakIndex = -1; // current 内最后一个可断点之后的位置
    const flush = (upto) => {
      const line = current.slice(0, upto).trim();
      if (line) {
        lines.push(line);
      }
      const rest = current.slice(upto).replace(/^ +/, "");
      current = rest;
      currentHundredths = 0;
      for (const ch of Array.from(rest)) {
        currentHundredths += captionCharUnitHundredths(ch);
      }
      breakIndex = -1;
    };
    for (const char of chars) {
      const charHundredths = captionCharUnitHundredths(char);
      if (currentHundredths + charHundredths > maxHundredths && current.length > 0) {
        if (breakIndex > 0) {
          flush(breakIndex);
        }
        if (currentHundredths + charHundredths > maxHundredths && current.length > 0) {
          flush(current.length);
        }
      }
      current += char;
      currentHundredths += charHundredths;
      if (CAPTION_BREAK_AFTER.has(char) || char === " ") {
        breakIndex = current.length;
      }
    }
    if (current.trim()) {
      lines.push(current.trim());
    }
  }
  return lines;
}

export function splitCaptionCues(segments = [], { maxUnits = CAPTION_MAX_LINE_UNITS } = {}) {
  const cues = [];
  for (const segment of Array.isArray(segments) ? segments : []) {
    const rawText = String(segment?.text || "").trim();
    if (!rawText) {
      continue;
    }
    const startSec = Math.max(0, Number(segment?.startSec) || 0);
    const endSec = Math.max(startSec + 0.05, Number(segment?.endSec) || startSec + 0.05);
    const lines = wrapCaptionLines(rawText, maxUnits);
    if (lines.length === 0) {
      continue;
    }
    if (lines.length === 1) {
      cues.push({ text: lines[0], startSec, endSec });
      continue;
    }
    const totalChars = lines.reduce((sum, line) => sum + Array.from(line).length, 0) || 1;
    let cursor = startSec;
    lines.forEach((line, index) => {
      const share = Array.from(line).length / totalChars;
      const cueEnd = index === lines.length - 1 ? endSec : Number((cursor + (endSec - startSec) * share).toFixed(3));
      cues.push({ text: line, startSec: Number(cursor.toFixed(3)), endSec: cueEnd });
      cursor = cueEnd;
    });
  }
  return cues;
}

export function buildAssDocument(captionSegments = [], { captionStyleId = "clean-bottom", platform = process.platform } = {}) {
  const style = resolveAssStyleDefinition(captionStyleId, platform);
  const dialogues = [];

  for (const cue of splitCaptionCues(captionSegments)) {
    const text = escapeAssText(cue.text || "");
    if (!text) {
      continue;
    }
    dialogues.push(`Dialogue: 0,${formatAssTimestamp(cue.startSec)},${formatAssTimestamp(cue.endSec)},${style.name},,0,0,0,,${text}`);
  }

  if (dialogues.length === 0) {
    return "";
  }

  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${ASS_PLAY_RES_X}`,
    `PlayResY: ${ASS_PLAY_RES_Y}`,
    "WrapStyle: 1",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: ${style.name},${style.fontName},${style.fontSize},${style.primaryColour},${style.secondaryColour},${style.outlineColour},${style.backColour},${style.bold},0,0,0,100,100,0,0,${style.borderStyle},${style.outline},${style.shadow},${style.alignment},${style.marginL},${style.marginR},${style.marginV},1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...dialogues,
    "",
  ].join("\n");
}

export function buildSegmentAss(segmentSlides = [], { captionStyleId = "clean-bottom", platform = process.platform } = {}) {
  const mergedSegments = [];
  let offsetSec = 0;

  for (const slide of Array.isArray(segmentSlides) ? segmentSlides : []) {
    const captionSegments = Array.isArray(slide?.captionSegments) ? slide.captionSegments : [];
    for (const segment of captionSegments) {
      const text = String(segment?.text || "").trim();
      if (!text) {
        continue;
      }
      mergedSegments.push({
        startSec: offsetSec + Math.max(0, Number(segment.startSec) || 0),
        endSec: offsetSec + Math.max(0, Number(segment.endSec) || 0),
        text,
      });
    }
    const dur = Number(slide?.durationSec);
    offsetSec += Number.isFinite(dur) && dur > 0 ? Math.max(dur, 0.2) : 0.2;
  }

  return buildAssDocument(mergedSegments, { captionStyleId, platform });
}

export function buildSegmentFilterComplex({
  audioInputCount,
  captionStyleId,
  assPath = "",
  srtPath = "",
  loudnorm = true,
  platform = process.platform,
}) {
  const videoFilters = [
    `fps=${VIDEO_EXPORT_FRAME_RATE}`,
    "scale=1920:1080:force_original_aspect_ratio=decrease",
    "pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0f1616",
  ];

  if (assPath) {
    videoFilters.push(`ass='${escapeFilterPath(assPath)}'`);
  } else if (srtPath) {
    videoFilters.push(
      `subtitles='${escapeFilterPath(srtPath)}':force_style='${resolveSubtitleForceStyle(captionStyleId, platform)}'`,
    );
  }

  videoFilters.push("format=yuv420p");

  // loudnorm 内部会升采样至 192kHz（dbl 浮点）进行真峰值测算，且在纯静音分段可能产生 NaN；
  // 因此将 loudnorm 放在 aresample 之前，先经 aformat=sample_fmts=s16:sample_rates=44100:channel_layouts=stereo
  // 统一回落到 44.1kHz 立体声并过滤浮点 NaN，再由 aresample=async=1:first_pts=0 对齐首帧时间戳，保证 -c copy 稳定。
  const audioPostChain = loudnorm
    ? `${LOUDNORM_FILTER},aformat=sample_fmts=s16:sample_rates=${MP4_AUDIO_SAMPLE_RATE}:channel_layouts=stereo,aresample=async=1:first_pts=0`
    : "aresample=async=1:first_pts=0";

  const audioFilter =
    audioInputCount === 1
      ? `[1:a]${audioPostChain}[a]`
      : `${Array.from({ length: audioInputCount }, (_, index) => `[${index + 1}:a]`).join("")}concat=n=${audioInputCount}:v=0:a=1,${audioPostChain}[a]`;

  return [`[0:v]${videoFilters.join(",")}[v]`, audioFilter].join(";");
}

/**
 * BGM 混音滤镜：采用 volume + amix(normalize=0, duration=first) 方案，
 * 避免 sidechaincompress 在停顿处的抽吸感或静音段参数不稳定，同时保持人声 -16 LUFS 响度不被衰减。
 */
export function buildBgmMixFilterComplex({
  bgmVolume = DEFAULT_BGM_VOLUME,
  voiceInputLabel = "[0:a]",
  bgmInputLabel = "[1:a]",
  outputLabel = "[a_mix]",
} = {}) {
  const safeVolume = normalizeBgmVolume(bgmVolume);
  return [
    `${voiceInputLabel}aresample=async=1:first_pts=0[voice_base]`,
    `${bgmInputLabel}aresample=async=1:first_pts=0,volume=${safeVolume.toFixed(3)}[bgm_bed]`,
    `[voice_base][bgm_bed]amix=inputs=2:duration=first:dropout_transition=2:normalize=0,aresample=async=1:first_pts=0${outputLabel}`,
  ].join(";");
}

/**
 * 构造多段 xfade（视频淡入淡出）+ acrossfade（音频平滑交叉淡化）合并滤镜链；
 * 可选在末尾叠加 BGM 循环垫底混音，避免二次重编码。
 */
export function buildXfadeFilterComplex({
  segmentDurations = [],
  transition = "fade",
  transitionDurationSec = DEFAULT_TRANSITION_DURATION_SEC,
  bgmInputIndex = -1,
  bgmVolume = DEFAULT_BGM_VOLUME,
} = {}) {
  const durations = Array.from(segmentDurations || []).map((value) => {
    const numeric = Number(value);
    return Number.isFinite(numeric) && numeric > 0 ? numeric : 0.5;
  });

  if (durations.length < 2) {
    throw new Error("xfade 至少需要 2 个视频分段。");
  }

  const safeTransition = normalizeVideoTransition(transition, "fade");
  const requestedDur = normalizeTransitionDurationSec(transitionDurationSec);
  const filters = [];

  for (let index = 0; index < durations.length; index += 1) {
    filters.push(`[${index}:v]fps=${VIDEO_EXPORT_FRAME_RATE},settb=1/${VIDEO_TRACK_TIMESCALE},format=yuv420p[v_in_${index}]`);
    filters.push(`[${index}:a]aresample=async=1:first_pts=0[a_in_${index}]`);
  }

  let currentVideoLabel = "[v_in_0]";
  let currentAudioLabel = "[a_in_0]";
  let cumulativeSec = durations[0];
  const effectiveTransitions = [];

  for (let index = 1; index < durations.length; index += 1) {
    const prevSpan = index === 1 ? durations[0] : cumulativeSec;
    const nextDur = durations[index];
    const maxSafeDur = Math.min(prevSpan * 0.45, nextDur * 0.45);
    const effectiveDur = Number(Math.max(0.05, Math.min(requestedDur, maxSafeDur)).toFixed(3));
    const offset = Number(Math.max(0, cumulativeSec - effectiveDur).toFixed(3));

    const nextVideoLabel = index === durations.length - 1 ? "[v_out]" : `[vx_${index}]`;
    const nextAudioLabel = index === durations.length - 1 ? "[a_voice]" : `[ax_${index}]`;

    filters.push(
      `${currentVideoLabel}[v_in_${index}]xfade=transition=${safeTransition}:duration=${effectiveDur.toFixed(3)}:offset=${offset.toFixed(3)}${nextVideoLabel}`,
    );
    filters.push(
      `${currentAudioLabel}[a_in_${index}]acrossfade=d=${effectiveDur.toFixed(3)}:c1=tri:c2=tri${nextAudioLabel}`,
    );

    currentVideoLabel = nextVideoLabel;
    currentAudioLabel = nextAudioLabel;
    cumulativeSec = cumulativeSec + nextDur - effectiveDur;
    effectiveTransitions.push({
      boundaryIndex: index,
      durationSec: effectiveDur,
      offsetSec: offset,
    });
  }

  let finalAudioLabel = currentAudioLabel;
  if (Number.isInteger(bgmInputIndex) && bgmInputIndex >= durations.length) {
    filters.push(
      buildBgmMixFilterComplex({
        bgmVolume,
        voiceInputLabel: currentAudioLabel,
        bgmInputLabel: `[${bgmInputIndex}:a]`,
        outputLabel: "[a_out]",
      }),
    );
    finalAudioLabel = "[a_out]";
  }

  return {
    filterComplex: filters.join(";"),
    videoMapLabel: currentVideoLabel,
    audioMapLabel: finalAudioLabel,
    totalDurationSec: Number(Math.max(0.2, cumulativeSec).toFixed(3)),
    effectiveTransitions,
  };
}

export function buildCompatibleH264Args() {
  return [
    "-threads",
    String(FFMPEG_ENCODE_THREADS),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-profile:v",
    "high",
    "-level",
    MP4_H264_LEVEL,
    "-crf",
    "22",
    "-pix_fmt",
    "yuv420p",
    "-bf",
    "0",
    "-refs",
    "1",
    "-x264-params",
    `keyint=${VIDEO_EXPORT_FRAME_RATE * 2}:min-keyint=1:scenecut=0`,
    "-r",
    String(VIDEO_EXPORT_FRAME_RATE),
    "-video_track_timescale",
    VIDEO_TRACK_TIMESCALE,
  ];
}

export function buildCompatibleAacArgs() {
  return [
    "-c:a",
    "aac",
    "-b:a",
    MP4_AUDIO_BITRATE,
    "-ar",
    MP4_AUDIO_SAMPLE_RATE,
    "-ac",
    "2",
  ];
}

export function buildSegmentOutputArgs(segmentPath) {
  return [
    "-max_muxing_queue_size",
    "1024",
    "-vsync",
    "cfr",
    ...buildCompatibleH264Args(),
    ...buildCompatibleAacArgs(),
    "-avoid_negative_ts",
    "make_zero",
    "-shortest",
    segmentPath,
  ];
}

export function buildFastConcatMp4OutputArgs(outputPath) {
  return [
    "-c",
    "copy",
    "-movflags",
    "+faststart",
    "-avoid_negative_ts",
    "make_zero",
    outputPath,
  ];
}

export function buildWindowsCompatibleMp4OutputArgs(outputPath) {
  return [
    "-max_muxing_queue_size",
    "1024",
    ...buildCompatibleH264Args(),
    ...buildCompatibleAacArgs(),
    "-movflags",
    "+faststart",
    "-avoid_negative_ts",
    "make_zero",
    outputPath,
  ];
}

export function parseFfmpegProgressLine(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed) {
    return null;
  }

  const separatorIndex = trimmed.indexOf("=");
  if (separatorIndex === -1) {
    return null;
  }

  const key = trimmed.slice(0, separatorIndex).trim();
  const value = trimmed.slice(separatorIndex + 1).trim();

  if (key === "out_time_us") {
    const micros = Number(value);
    if (Number.isFinite(micros) && micros >= 0) {
      return { outTimeSec: micros / 1_000_000 };
    }
    return null;
  }

  if (key === "out_time") {
    const match = value.match(/^(\d+):(\d+):(\d+(?:\.\d+)?)$/u);
    if (match) {
      const hours = Number(match[1]);
      const minutes = Number(match[2]);
      const seconds = Number(match[3]);
      if (Number.isFinite(hours) && Number.isFinite(minutes) && Number.isFinite(seconds)) {
        return { outTimeSec: hours * 3600 + minutes * 60 + seconds };
      }
    }
    return null;
  }

  if (key === "progress" && value === "end") {
    return { ended: true };
  }

  return null;
}

export function runFfmpegWithProgress(ffmpegBin, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBin, ["-progress", "pipe:1", "-nostats", ...args], {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdoutBuffer = "";
    let stderrTail = "";

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdoutBuffer += chunk;
      const lines = stdoutBuffer.split(/\r?\n/u);
      stdoutBuffer = lines.pop() ?? "";

      for (const line of lines) {
        const parsed = parseFfmpegProgressLine(line);
        if (parsed?.outTimeSec !== undefined) {
          options.onTimeSec?.(parsed.outTimeSec);
        }
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderrTail += chunk;
      if (stderrTail.length > STDERR_TAIL_LIMIT_BYTES) {
        stderrTail = stderrTail.slice(-STDERR_TAIL_LIMIT_BYTES);
      }
    });

    child.once("error", (error) => {
      reject(error);
    });

    child.once("close", (code, signal) => {
      if (stdoutBuffer) {
        const parsed = parseFfmpegProgressLine(stdoutBuffer);
        if (parsed?.outTimeSec !== undefined) {
          options.onTimeSec?.(parsed.outTimeSec);
        }
      }

      if (code === 0) {
        resolve({ stderr: stderrTail });
        return;
      }

      const tailLines = stderrTail
        .trim()
        .split(/\r?\n/u)
        .filter(Boolean)
        .slice(-6)
        .join(" | ");
      const reason = signal ? `signal ${signal}` : `exit code ${code}`;
      reject(new Error(`FFmpeg 执行失败 (${reason})${tailLines ? `: ${tailLines}` : ""}`));
    });
  });
}

function clampJobProgress(value, min = 0, max = 100) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return min;
  }
  return Math.max(min, Math.min(max, Math.round(numeric)));
}

export function createRenderJobManager({ maxRetainedJobs = 50 } = {}) {
  const jobs = new Map();
  let queueTail = Promise.resolve();

  function snapshot(job, queuePosition = 0) {
    const base = {
      jobId: job.jobId,
      projectId: job.projectId || "",
      title: job.title || "",
      fileName: job.fileName || "",
      status: job.status,
      progress: job.progress,
      phase: job.phase,
      message: job.message,
      queuePosition,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    };

    if (job.status === "done") {
      base.result = job.result;
    }

    if (job.status === "error") {
      base.error = job.error;
    }

    return base;
  }

  function computeQueuePosition(targetJobId) {
    let position = 0;
    for (const job of jobs.values()) {
      if (job.status === "queued") {
        position += 1;
        if (job.jobId === targetJobId) {
          return position;
        }
      }
    }
    return 0;
  }

  function pruneOldJobs() {
    if (jobs.size <= maxRetainedJobs) {
      return;
    }

    for (const [id, job] of jobs.entries()) {
      if (jobs.size <= maxRetainedJobs) {
        break;
      }
      if (job.status === "done" || job.status === "error") {
        jobs.delete(id);
      }
    }
  }

  function submit(runner, meta = {}) {
    const now = new Date().toISOString();
    const job = {
      jobId: randomUUID(),
      projectId: String(meta?.projectId || ""),
      title: String(meta?.title || ""),
      fileName: String(meta?.fileName || ""),
      status: "queued",
      progress: 0,
      phase: "queued",
      message: "视频渲染任务已排队，准备开始合成...",
      createdAt: now,
      updatedAt: now,
      result: null,
      error: "",
    };

    jobs.set(job.jobId, job);
    pruneOldJobs();

    const execute = async () => {
      job.status = "running";
      job.phase = "preparing";
      job.progress = Math.max(job.progress, 1);
      job.message = "正在准备视频渲染资源...";
      job.updatedAt = new Date().toISOString();

      try {
        const result = await runner((update) => {
          if (job.status !== "running") {
            return;
          }
          if (update?.progress !== undefined) {
            job.progress = Math.max(job.progress, clampJobProgress(update.progress, 0, 99));
          }
          if (update?.phase) {
            job.phase = String(update.phase);
          }
          if (update?.message) {
            job.message = String(update.message);
          }
          job.updatedAt = new Date().toISOString();
        });

        job.status = "done";
        job.phase = "done";
        job.progress = 100;
        job.message = "视频合成完成。";
        job.result = result;
        job.updatedAt = new Date().toISOString();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error || "视频渲染失败。");
        job.status = "error";
        job.phase = "error";
        job.error = message;
        job.message = message;
        job.updatedAt = new Date().toISOString();
      } finally {
        pruneOldJobs();
      }
    };

    queueTail = queueTail.then(execute, execute);
    return snapshot(job, computeQueuePosition(job.jobId));
  }

  function get(jobId) {
    const job = jobs.get(String(jobId || ""));
    return job ? snapshot(job, computeQueuePosition(job.jobId)) : null;
  }

  function list() {
    let queuedRank = 0;
    const positions = new Map();
    for (const job of jobs.values()) {
      if (job.status === "queued") {
        queuedRank += 1;
        positions.set(job.jobId, queuedRank);
      }
    }
    return Array.from(jobs.values())
      .reverse()
      .map((job) => snapshot(job, positions.get(job.jobId) || 0));
  }

  return {
    submit,
    get,
    list,
  };
}
