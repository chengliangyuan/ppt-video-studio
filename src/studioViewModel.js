import {
  DEFAULT_EDGE_TTS_VOICE,
  EDGE_TTS_VOICES,
  splitNarrationIntoCaptionSegments,
} from "./studioModel.js";
import { buildProjectCoverUrl } from "./projectLibrary.js";

export const VALID_VIEWS = Object.freeze(["projects", "editor", "exports", "settings"]);

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function countCharacters(value) {
  return String(value || "").replace(/\s+/g, "").length;
}

export function formatFileSize(sizeBytes) {
  const bytes = Math.max(0, Number(sizeBytes) || 0);
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

export function formatShortDateTime(isoString) {
  if (!isoString) {
    return "--";
  }
  const timestamp = Date.parse(isoString);
  if (!Number.isFinite(timestamp)) {
    return "--";
  }
  const date = new Date(timestamp);
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return sameYear ? `${month}-${day} ${hours}:${minutes}` : `${date.getFullYear()}-${month}-${day} ${hours}:${minutes}`;
}

export function parseRouteHash(rawHash = "") {
  const cleaned = String(rawHash || "").replace(/^#\/?/u, "").trim();
  if (!cleaned) {
    return { view: "projects", projectId: "" };
  }
  const [segment, ...rest] = cleaned.split("/").filter(Boolean);
  if (segment === "editor") {
    let projectId = "";
    if (rest[0]) {
      try {
        projectId = decodeURIComponent(rest[0]);
      } catch {
        projectId = rest[0];
      }
    }
    return { view: "editor", projectId };
  }
  if (segment === "exports" || segment === "settings" || segment === "projects") {
    return { view: segment, projectId: "" };
  }
  return { view: "projects", projectId: "" };
}

export function buildRouteHash(view, projectId = "") {
  if (view === "editor") {
    return projectId ? `#/editor/${encodeURIComponent(projectId)}` : "#/editor";
  }
  if (view === "exports" || view === "settings") {
    return `#/${view}`;
  }
  return "#/projects";
}

export function isAzureReadyInSettings(aiSettings = {}) {
  return Boolean(
    aiSettings?.azureReady ||
      (aiSettings?.azureConfigured && String(aiSettings?.azureRegion || "").trim()),
  );
}

export function getGlobalDefaultTtsProvider(aiSettings = {}) {
  const raw = String(aiSettings?.ttsProvider || "").trim().toLowerCase();
  if (raw === "custom") {
    return "custom";
  }
  return isAzureReadyInSettings(aiSettings) ? "azure" : "edge";
}

export function getEffectiveTtsProvider(project, aiSettings = {}) {
  const override = String(project?.ttsProvider || "").trim().toLowerCase();
  if (override === "edge" || override === "custom") {
    return override;
  }
  if (override === "azure") {
    return isAzureReadyInSettings(aiSettings) ? "azure" : "edge";
  }
  return getGlobalDefaultTtsProvider(aiSettings);
}

export function getTtsProviderLabel(providerId) {
  if (providerId === "azure") return "Azure 官方";
  if (providerId === "custom") return "自定义 TTS";
  return "Edge 免费";
}

export function getEngineStatusBadge(aiSettings = {}) {
  const providerId = getGlobalDefaultTtsProvider(aiSettings);
  if (providerId === "azure") {
    return {
      providerId: "azure",
      label: "Azure 官方",
      detail: aiSettings?.azureRegion ? `Azure Speech · ${aiSettings.azureRegion}` : "Azure Speech",
      tone: "accent",
    };
  }
  if (providerId === "custom") {
    return {
      providerId: "custom",
      label: "自定义 TTS",
      detail: aiSettings?.customTtsBaseUrl ? `自定义引擎 · ${aiSettings.customTtsBaseUrl}` : "自定义 OpenAI 兼容引擎",
      tone: "info",
    };
  }
  return {
    providerId: "edge",
    label: "Edge 免费",
    detail: "Edge 免费神经语音（无需 Key）",
    tone: "neutral",
  };
}

export function getLegacyProviderOverrideInfo(project, aiSettings = {}) {
  const rawOverride = String(project?.ttsProvider || "").trim().toLowerCase();
  if (!rawOverride || !["edge", "azure", "custom"].includes(rawOverride)) {
    return null;
  }
  const globalProvider = getGlobalDefaultTtsProvider(aiSettings);
  if (rawOverride === globalProvider) {
    return null;
  }
  return {
    providerId: rawOverride,
    label: getTtsProviderLabel(rawOverride),
    globalLabel: getTtsProviderLabel(globalProvider),
  };
}

export function getEdgeVoiceDisplayLabel(edgeVoiceId, aiSettings = {}) {
  const effective = String(edgeVoiceId || aiSettings?.edgeTtsVoice || DEFAULT_EDGE_TTS_VOICE).trim();
  const matched = EDGE_TTS_VOICES.find((item) => item.id === effective);
  return matched ? matched.name : effective;
}

export function getSlideStatusState(slide) {
  if (slide?.narrationLocked === true) {
    return {
      state: "locked",
      dotClass: "dot-locked",
      label: "已锁定",
    };
  }
  const text = String(slide?.narration || "").trim();
  if (
    text &&
    (slide?.narrationSource === "ai" ||
      slide?.narrationSource === "manual" ||
      slide?.narrationSource === "external")
  ) {
    return {
      state: "ready",
      dotClass: "dot-ready",
      label:
        slide?.narrationSource === "manual"
          ? "人工已改"
          : slide?.narrationSource === "external"
            ? "外部润色导入"
            : "已润色",
    };
  }
  return {
    state: "draft",
    dotClass: "dot-draft",
    label: text ? "模板初稿" : "未写稿",
  };
}

export function getSlideFirstSentenceSummary(slide) {
  const raw = String(slide?.narration || "").trim();
  if (!raw) {
    return {
      prefix: "",
      text: "未写稿",
      isEmpty: true,
      isTemplate: false,
    };
  }
  const segments = splitNarrationIntoCaptionSegments(raw);
  const first = segments[0] || raw;
  const isTemplate = slide?.narrationSource === "template";
  return {
    prefix: isTemplate ? "模板 · " : "",
    text: first,
    isEmpty: false,
    isTemplate,
  };
}

export function getNarrationSourceLabel(slide) {
  if (slide?.narrationSource === "manual") {
    return "人工修改";
  }
  if (slide?.narrationSource === "external") {
    return "外部润色导入";
  }
  if (slide?.narrationProvider === "deepseek") {
    return "DeepSeek";
  }
  if (slide?.narrationProvider === "qwen") {
    return "Qwen";
  }
  if (slide?.narrationProvider === "qwen-vl") {
    return "Qwen-VL 看图写稿";
  }
  if (slide?.narrationSource === "template") {
    return "本地模板";
  }
  return "AI 生成";
}

export function getPrimaryActionState({ project, renderJob, snapshotCount = 0, busy = false } = {}) {
  const hasSlides = Boolean(project && Array.isArray(project.slides) && project.slides.length > 0);
  const running = renderJob?.status === "running";
  const isError = renderJob?.status === "error";
  const progressPct = Math.max(0, Math.min(100, Math.round((Number(renderJob?.progress) || 0) * 100)));

  if (running) {
    return {
      label: `生成中 ${progressPct}%`,
      disabled: true,
      running: true,
      isError: false,
      progressPct,
      title: renderJob?.message || "正在服务端合成视频...",
    };
  }

  if (!hasSlides) {
    return {
      label: "生成视频",
      disabled: true,
      running: false,
      isError: false,
      progressPct: 0,
      title: "请先导入 PPTX 文件",
    };
  }

  if (snapshotCount <= 0) {
    return {
      label: "等待页图...",
      disabled: true,
      running: false,
      isError: false,
      progressPct: 0,
      title: "正在准备原页快照",
    };
  }

  return {
    label: isError ? "重试生成视频" : "生成视频",
    disabled: Boolean(busy),
    running: false,
    isError,
    progressPct: 0,
    title: isError ? renderJob?.error || "上次渲染失败，点击重试" : "将当前项目合成为 MP4 视频",
  };
}

export function getSaveStatusMeta(saveStatus = "idle", savedAt = "") {
  switch (saveStatus) {
    case "saving":
      return { label: "保存中...", dotClass: "dot-warn", clickable: false };
    case "dirty":
      return { label: "未保存 · 点击立刻保存", dotClass: "dot-warn", clickable: true };
    case "error":
      return { label: "保存失败 · 点击重试", dotClass: "dot-danger", clickable: true };
    case "saved":
      return {
        label: savedAt ? `已保存 ${formatShortDateTime(savedAt)}` : "已保存",
        dotClass: "dot-locked",
        clickable: true,
      };
    default:
      return {
        label: savedAt ? `已保存 ${formatShortDateTime(savedAt)}` : "点击保存草稿",
        dotClass: "dot-draft",
        clickable: true,
      };
  }
}

export function getImportScriptCardOptions(aiSettings = {}, options = {}) {
  const qwenConfigured = Boolean(aiSettings?.qwenConfigured);
  const deepseekConfigured = Boolean(aiSettings?.deepseekConfigured);
  const hasAnyLlm = qwenConfigured || deepseekConfigured;
  const hasServerSnapshots = options.hasServerSnapshots !== false;

  return {
    vision: {
      disabled: !qwenConfigured || !hasServerSnapshots,
      hint: !qwenConfigured
        ? "需先在设置页配置百炼 Key"
        : !hasServerSnapshots
          ? "需要服务端原页快照就绪后可用"
          : "图文页由视觉模型看图生成，文字页 AI 润色",
    },
    refine: {
      disabled: !hasAnyLlm,
      hint: !hasAnyLlm ? "需先在设置页配置 DeepSeek 或百炼 Key" : "基于 PPTX 正文与演讲备注统一 AI 润色",
    },
    manual: {
      disabled: false,
      hint: "保留当前草稿，稍后逐页手动编辑或按需润色",
    },
  };
}

export function matchExportsWithProjects(exportItems = [], projectItems = []) {
  const byVideoFile = new Map();
  for (const project of Array.isArray(projectItems) ? projectItems : []) {
    const fileName = String(project?.videoFileName || "").trim();
    if (fileName && !byVideoFile.has(fileName)) {
      byVideoFile.set(fileName, project);
    }
  }

  return (Array.isArray(exportItems) ? exportItems : []).map((item) => {
    const matched = byVideoFile.get(item.fileName) || null;
    return {
      ...item,
      projectId: matched?.id || "",
      projectTitle: matched ? matched.displayTitle || matched.title || "" : "",
      coverUrl: matched ? buildProjectCoverUrl(matched) : "",
      durationSec: matched ? Number(matched.totalDurationSec || 0) : 0,
    };
  });
}

export function summarizeRenderQueue(jobs = []) {
  const list = Array.isArray(jobs) ? jobs : [];
  const runningJobs = list.filter((j) => j?.status === "running");
  const queuedJobs = list.filter((j) => j?.status === "queued");
  const activeCount = runningJobs.length + queuedJobs.length;
  const doneCount = list.filter((j) => j?.status === "done").length;
  const totalInBatch = activeCount + doneCount;

  let chipLabel = "";
  if (activeCount > 0) {
    const runningIndex = Math.max(1, doneCount + 1);
    chipLabel =
      totalInBatch > 1 ? `渲染中 ${Math.min(runningIndex, totalInBatch)}/${totalInBatch}` : "渲染中";
  }

  return {
    activeCount,
    runningCount: runningJobs.length,
    queuedCount: queuedJobs.length,
    doneCount,
    chipLabel,
  };
}
