import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { cpus } from "node:os";

export const VIDEO_EXPORT_FRAME_RATE = 12;
export const FAST_RENDER_SEGMENT_SLIDE_COUNT = 12;
export const FFMPEG_ENCODE_THREADS = 2;
export const MP4_AUDIO_BITRATE = "128k";
export const MP4_AUDIO_SAMPLE_RATE = "44100";
export const MP4_H264_LEVEL = "4.0";
export const VIDEO_TRACK_TIMESCALE = "90000";
export const VIDEO_EXPORT_MODES = new Set(["compatible", "fast"]);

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
    return `Alignment=2,MarginV=26,FontName=${fontName},FontSize=17,BorderStyle=3,Outline=2,Shadow=0,PrimaryColour=&H00FFF8EF,OutlineColour=&H00101812,BackColour=&H80101812,Bold=1`;
  }

  if (captionStyleId === "glass-box") {
    return `Alignment=2,MarginV=24,FontName=${fontName},FontSize=16,BorderStyle=3,Outline=1,Shadow=0,PrimaryColour=&H00122122,OutlineColour=&H00FFFFFF,BackColour=&H66FFFFFF`;
  }

  return `Alignment=2,MarginV=24,FontName=${fontName},FontSize=16,BorderStyle=3,Outline=1,Shadow=0,PrimaryColour=&H00FFF8EF,OutlineColour=&H0011211F,BackColour=&H8011211F`;
}

export function buildSegmentFilterComplex({
  audioInputCount,
  captionStyleId,
  srtPath,
  platform = process.platform,
}) {
  const videoFilters = [
    `fps=${VIDEO_EXPORT_FRAME_RATE}`,
    "scale=1920:1080:force_original_aspect_ratio=decrease",
    "pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0f1616",
  ];

  if (srtPath) {
    videoFilters.push(
      `subtitles='${escapeFilterPath(srtPath)}':force_style='${resolveSubtitleForceStyle(captionStyleId, platform)}'`,
    );
  }

  videoFilters.push("format=yuv420p");

  const audioFilter =
    audioInputCount === 1
      ? "[1:a]aresample=async=1:first_pts=0[a]"
      : `${Array.from({ length: audioInputCount }, (_, index) => `[${index + 1}:a]`).join("")}concat=n=${audioInputCount}:v=0:a=1,aresample=async=1:first_pts=0[a]`;

  return [`[0:v]${videoFilters.join(",")}[v]`, audioFilter].join(";");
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
    "baseline",
    "-level",
    MP4_H264_LEVEL,
    "-tune",
    "stillimage",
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

  function snapshot(job) {
    const base = {
      jobId: job.jobId,
      status: job.status,
      progress: job.progress,
      phase: job.phase,
      message: job.message,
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

  function submit(runner) {
    const now = new Date().toISOString();
    const job = {
      jobId: randomUUID(),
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
    return snapshot(job);
  }

  function get(jobId) {
    const job = jobs.get(String(jobId || ""));
    return job ? snapshot(job) : null;
  }

  return {
    submit,
    get,
  };
}
