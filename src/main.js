import {
  CAPTION_PRESETS,
  DEFAULT_EDGE_TTS_VOICE,
  EDGE_TTS_VOICES,
  NARRATION_LENGTH_OPTIONS,
  NARRATION_REVIEW_STATUS,
  NARRATION_TEMPLATES,
  TRANSITION_OPTIONS,
  TTS_PROVIDER_OPTIONS,
  VIDEO_EXPORT_MODES,
  buildPendingVisualTrack,
  buildProjectFromDeck,
  buildVisualTrackFromManifest,
  collectNarrationRefinementCandidates,
  getCaptionTextAtTime,
  buildRenderPlan,
  formatDuration,
  markAiNarration,
  markManualNarrationApproved,
  markManualNarrationEdited,
  normalizeProjectDraft,
  generateSrtCaptions,
  recalculateProjectDurations,
  setNarrationLocked,
} from "./studioModel.js";
import { parsePptxBytes } from "./pptxParser.js";
import { openApiSettings } from "./apiSettings.js";
import {
  clearDraftProjectAssets,
  deleteCompletedProject,
  dismissLegacyImportPrompt,
  importLegacyLocalProjectsToServer,
  isLegacyImportDismissed,
  listCompletedProjects,
  listLegacyLocalProjects,
  loadDraftProjectAssets,
  loadCompletedProject,
  loadServerProject,
  removeProjectBgm,
  saveDraftProjectSnapshotPatch,
  saveCompletedProject,
  saveServerProjectDraft,
  supportsProjectLibrary,
  uploadProjectBgm,
} from "./projectLibrary.js";
import { createSlideVisualSnapshots, prepareSlideVisualDeck, revokeSlideSnapshots } from "./pptVisuals.js";
import {
  createNativePreviewSnapshots,
  prepareNativePreviewSource,
  requestNativePreviewBundle,
  requestServerPptxSnapshots,
  revokeNativePreviewSource,
} from "./nativePreview.js";
import {
  buildExportDownloadUrl,
  listServerExports,
  listServerRenderJobs,
  pollServerRenderJob,
  preloadAudioAssets,
  renderProjectToVideo,
  submitBatchProjectRenderJobs,
} from "./videoRenderer.js";

const STORAGE_KEY = "ppt-video-studio-draft";
const ACTIVE_RENDER_JOB_STORAGE_KEY = "ppt-video-studio-active-render-job";
const APP = document.getElementById("app");
const PREVIEW_TICK_MS = 120;
const SNAPSHOT_IMPORT_LEAD_COUNT = 1;
const SNAPSHOT_BACKGROUND_BATCH_SIZE = 4;
const SNAPSHOT_RENDER_THROTTLE_MS = 140;
const NATIVE_PREVIEW_RANGE_MAX_SLIDES = 3;
const NARRATION_BATCH_SIZE = 8;

let previewAudioContext = null;
let previewSourceNode = null;
let previewGainNode = null;
let previewPlaybackToken = 0;
const previewAudioCache = new Map();
let sourcePptxBytes = null;
let preparedVisualSourcePromise = null;
let preparedVisualSource = null;
let nativePreviewBundlePromise = null;
let nativePreviewBundleResult = null;
let nativePreviewRangeSourceCache = new Map();
let nativePreviewRangeSourcePromises = new Map();
let snapshotTaskToken = 0;
let snapshotRenderTimerId = null;
let snapshotBackgroundPromise = null;
let draftSnapshotPersistTimerId = null;
let draftSnapshotPersistProjectId = "";
let serverDraftSaveTimerId = null;
let renderQueuePollTimerId = null;
const pendingDraftSnapshotIndexes = new Set();
let pendingImportPptxFile = null;
const uiMemory = {
  windowScrollY: 0,
  slideListScrollTop: 0,
  slideListScrollLeft: 0,
  mainPanelScrollTop: 0,
  rightPanelScrollTop: 0,
};

const state = {
  project: loadDraft(),
  selectedSlideIndex: 0,
  busy: false,
  error: "",
  notice: "",
  busyMessage: "",
  renderExport: null,
  videoExport: null,
  slideSnapshots: [],
  renderJob: {
    status: "idle",
    phase: "idle",
    progress: 0,
    message: "",
    slideIndex: 0,
    totalSlides: 0,
    jobId: "",
    error: "",
  },
  preview: {
    mode: "idle",
    currentIndex: 0,
    startedAt: 0,
    timerId: null,
    audioStartedAtSec: 0,
    activeDurationSec: 0,
  },
  snapshotJob: {
    status: "idle",
    progress: 0,
    message: "",
    completedSlides: 0,
    totalSlides: 0,
  },
  nativePreviewTasks: {
    lead: {
      status: "idle",
      message: "",
    },
    full: {
      status: "idle",
      message: "",
    },
  },
  previewSource: {
    engine: "",
    label: "",
    fidelity: "",
    approximate: false,
    fallbackLabel: "",
    warnings: [],
  },
  renderEngine: {
    loading: false,
    platform: "",
    available: false,
    binaryPath: "",
    sourceLabel: "",
    preferredEngineLabel: "",
    approximate: true,
    warnings: [],
    fontAssets: {
      available: false,
      bundledAvailable: false,
      sourceLabel: "",
      fontFiles: 0,
      warnings: [],
    },
  },
  library: {
    items: [],
    loading: false,
    error: "",
    selectedIds: [],
    batchSubmitting: false,
  },
  renderQueue: {
    jobs: [],
    loading: false,
    error: "",
  },
  legacyImport: {
    items: [],
    importing: false,
    dismissed: isLegacyImportDismissed(),
  },
  exports: {
    items: [],
    loading: false,
    error: "",
  },
  importSelection: {
    pptxName: "",
  },
  aiSettings: {
    ttsProvider: "edge",
    edgeTtsVoice: DEFAULT_EDGE_TTS_VOICE,
    azureRegion: "",
    azureConfigured: false,
    azureReady: false,
    customTtsBaseUrl: "",
    customTtsModel: "kokoro",
    customTtsVoice: "zf_xiaoxiao",
    qwenVlModel: "qwen-vl-plus",
    visionMinTextLength: "30",
    qwenConfigured: false,
    deepseekConfigured: false,
  },
};

function loadDraft() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalizeProjectDraft(JSON.parse(raw)) : null;
  } catch (error) {
    console.warn("Failed to read draft", error);
    return null;
  }
}

function scheduleServerDraftSave(project) {
  if (!project?.id) {
    return;
  }

  if (serverDraftSaveTimerId !== null) {
    window.clearTimeout(serverDraftSaveTimerId);
    serverDraftSaveTimerId = null;
  }

  const expectedProjectId = project.id;
  serverDraftSaveTimerId = window.setTimeout(async () => {
    serverDraftSaveTimerId = null;
    const current = getProject();
    if (!current || current.id !== expectedProjectId) {
      return;
    }

    try {
      const saved = await saveServerProjectDraft(current, {
        videoExport: state.videoExport || current.videoExport || null,
      });
      if (saved && getProject()?.id === expectedProjectId) {
        current.libraryEntryId = saved.id;
        current.librarySavedAt = saved.savedAt;
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeProjectDraft(current)));
        } catch {
          // ignore localStorage quota errors
        }
        void refreshCompletedLibrary({ render: true });
      }
    } catch (error) {
      console.warn("Failed to auto-save draft to server", error);
    }
  }, 800);
}

function persistDraft(project, options = {}) {
  const normalized = normalizeProjectDraft(project);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  } catch (error) {
    console.warn("Failed to cache draft in localStorage", error);
  }
  if (options.skipServer !== true) {
    scheduleServerDraftSave(normalized);
  }
}

function clearDraft() {
  if (serverDraftSaveTimerId !== null) {
    window.clearTimeout(serverDraftSaveTimerId);
    serverDraftSaveTimerId = null;
  }
  localStorage.removeItem(STORAGE_KEY);
}

function cancelDraftSnapshotPersist() {
  if (draftSnapshotPersistTimerId !== null) {
    window.clearTimeout(draftSnapshotPersistTimerId);
    draftSnapshotPersistTimerId = null;
  }
  pendingDraftSnapshotIndexes.clear();
  draftSnapshotPersistProjectId = "";
}

function scheduleDraftSnapshotPersist(project = getProject(), options = {}) {
  if (!project?.id || !supportsProjectLibrary() || getSnapshotCount(project) === 0) {
    return;
  }

  const requestedIndexes = Array.isArray(options.indexes)
    ? options.indexes
    : Number.isInteger(options.index)
      ? [options.index]
      : state.slideSnapshots.reduce((indexes, snapshot, index) => {
          if (snapshot) {
            indexes.push(index);
          }
          return indexes;
        }, []);

  if (requestedIndexes.length === 0) {
    return;
  }

  if (draftSnapshotPersistProjectId && draftSnapshotPersistProjectId !== project.id) {
    pendingDraftSnapshotIndexes.clear();
  }
  draftSnapshotPersistProjectId = project.id;
  requestedIndexes.forEach((index) => {
    if (Number.isInteger(index) && index >= 0 && state.slideSnapshots[index]) {
      pendingDraftSnapshotIndexes.add(index);
    }
  });

  if (draftSnapshotPersistTimerId !== null) {
    window.clearTimeout(draftSnapshotPersistTimerId);
    draftSnapshotPersistTimerId = null;
  }

  const expectedProjectId = project.id;
  draftSnapshotPersistTimerId = window.setTimeout(async () => {
    draftSnapshotPersistTimerId = null;

    if (getProject()?.id !== expectedProjectId || pendingDraftSnapshotIndexes.size === 0) {
      return;
    }

    const snapshotEntries = [...pendingDraftSnapshotIndexes]
      .sort((left, right) => left - right)
      .map((index) => ({
        index,
        snapshot: state.slideSnapshots[index],
      }))
      .filter((entry) => entry.snapshot);
    pendingDraftSnapshotIndexes.clear();

    try {
      await saveDraftProjectSnapshotPatch(getProject(), snapshotEntries);
    } catch (error) {
      snapshotEntries.forEach((entry) => pendingDraftSnapshotIndexes.add(entry.index));
      console.warn("Failed to persist current draft snapshots", error);
    }
  }, 320);
}

function syncPendingImportSelection() {
  state.importSelection = {
    pptxName: pendingImportPptxFile?.name || "",
  };
}

function clearPendingImportSelection(options = {}) {
  pendingImportPptxFile = null;
  syncPendingImportSelection();
  if (options.render) {
    render();
  }
}

function captureUiMemory() {
  uiMemory.windowScrollY = window.scrollY || window.pageYOffset || 0;
  const slideList = APP.querySelector(".slide-list");
  if (slideList instanceof HTMLElement) {
    uiMemory.slideListScrollTop = slideList.scrollTop;
    uiMemory.slideListScrollLeft = slideList.scrollLeft;
  }
  const mainPanel = APP.querySelector(".panel-main");
  if (mainPanel instanceof HTMLElement) {
    uiMemory.mainPanelScrollTop = mainPanel.scrollTop;
  }
  const rightPanelBody = APP.querySelector(".panel-right-body");
  if (rightPanelBody instanceof HTMLElement) {
    uiMemory.rightPanelScrollTop = rightPanelBody.scrollTop;
  }
}

function restoreUiMemory() {
  const slideList = APP.querySelector(".slide-list");
  if (slideList instanceof HTMLElement) {
    slideList.scrollTop = uiMemory.slideListScrollTop;
    slideList.scrollLeft = uiMemory.slideListScrollLeft;
  }
  const mainPanel = APP.querySelector(".panel-main");
  if (mainPanel instanceof HTMLElement) {
    mainPanel.scrollTop = uiMemory.mainPanelScrollTop;
  }
  const rightPanelBody = APP.querySelector(".panel-right-body");
  if (rightPanelBody instanceof HTMLElement) {
    rightPanelBody.scrollTop = uiMemory.rightPanelScrollTop;
  }
  window.scrollTo(0, uiMemory.windowScrollY);
}

function queueImportFiles(fileList) {
  const files = Array.from(fileList || []);
  const nextPptx = files.find((file) => /\.pptx$/i.test(file.name));

  if (nextPptx) {
    pendingImportPptxFile = nextPptx;
  }

  syncPendingImportSelection();
  render();
}

function resetSourcePptxSession() {
  sourcePptxBytes = null;
  nativePreviewBundlePromise = null;
  nativePreviewBundleResult = null;
  state.nativePreviewTasks = {
    lead: {
      status: "idle",
      message: "",
    },
    full: {
      status: "idle",
      message: "",
    },
  };
  state.previewSource = {
    engine: "",
    label: "",
    fidelity: "",
    approximate: false,
    fallbackLabel: "",
    warnings: [],
  };
  if (preparedVisualSource?.kind === "native") {
    revokeNativePreviewSource(preparedVisualSource);
  }
  nativePreviewRangeSourceCache.forEach((source) => {
    if (source?.kind === "native") {
      revokeNativePreviewSource(source);
    }
  });
  nativePreviewRangeSourceCache = new Map();
  nativePreviewRangeSourcePromises = new Map();
  preparedVisualSource = null;
  preparedVisualSourcePromise = null;
  snapshotTaskToken += 1;
  snapshotBackgroundPromise = null;
}

function resetSnapshotJob() {
  state.snapshotJob = {
    status: "idle",
    progress: 0,
    message: "",
    completedSlides: 0,
    totalSlides: 0,
  };
}

function updateNativePreviewTask(taskKey, partial) {
  state.nativePreviewTasks = {
    ...state.nativePreviewTasks,
    [taskKey]: {
      ...state.nativePreviewTasks[taskKey],
      ...partial,
    },
  };
  scheduleSnapshotRender();
}

function formatTaskSlideLabel(indices) {
  if (!Array.isArray(indices) || indices.length === 0) {
    return "";
  }

  const labels = indices.map((value) => Number(value) + 1).filter((value) => Number.isInteger(value) && value > 0);
  if (labels.length === 0) {
    return "";
  }

  return labels.length === 1 ? `第 ${labels[0]} 页` : `第 ${labels[0]}-${labels.at(-1)} 页`;
}

function buildLeadPreviewTaskMessage(indices) {
  const label = formatTaskSlideLabel(indices);
  if (!label) {
    return "首屏高保真生成中";
  }

  if (indices[0] === 0) {
    return `首屏高保真生成中（${label}）`;
  }

  return `当前页高保真生成中（${label}）`;
}

function renderNativePreviewTaskMarkup() {
  const tasks = state.nativePreviewTasks;
  const entries = [];

  if (tasks.lead.status !== "idle") {
    entries.push({
      status: tasks.lead.status,
      message:
        tasks.lead.message ||
        (tasks.lead.status === "ready" ? "首屏高保真已就绪" : tasks.lead.status === "error" ? "首屏高保真生成失败" : "首屏高保真生成中"),
    });
  }

  if (tasks.full.status !== "idle") {
    entries.push({
      status: tasks.full.status,
      message:
        tasks.full.message ||
        (tasks.full.status === "ready" ? "整份高保真已就绪" : tasks.full.status === "error" ? "整份高保真生成失败" : "整份后台生成中"),
    });
  }

  if (entries.length === 0) {
    return "";
  }

  return `
    <div class="native-preview-task-list">
      ${entries
        .map(
          (entry) => `
            <div class="native-preview-task native-preview-task-${entry.status}">
              <span class="native-preview-task-dot"></span>
              <span>${escapeHtml(entry.message)}</span>
            </div>
          `,
        )
        .join("")}
    </div>
  `;
}

function isMacOsClient() {
  const platform = String(navigator?.userAgentData?.platform || navigator?.platform || "");
  const userAgent = String(navigator?.userAgent || "");
  return /mac/i.test(platform) || /Macintosh|Mac OS X/i.test(userAgent);
}

function supportsQuickLookLeadPreview() {
  const serverPlatform = String(state.renderEngine.platform || "").trim().toLowerCase();
  if (serverPlatform) {
    return serverPlatform === "darwin";
  }
  return isMacOsClient();
}

function formatFileSize(sizeBytes) {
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

function triggerExportDownload(downloadUrl, fileName) {
  if (!downloadUrl) {
    return;
  }
  const link = document.createElement("a");
  link.href = downloadUrl;
  if (fileName) {
    link.download = fileName;
  }
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function saveActiveRenderJobMeta(meta) {
  try {
    localStorage.setItem(ACTIVE_RENDER_JOB_STORAGE_KEY, JSON.stringify(meta));
  } catch (error) {
    console.warn("Failed to persist active render job", error);
  }
}

function loadActiveRenderJobMeta() {
  try {
    const raw = localStorage.getItem(ACTIVE_RENDER_JOB_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function clearActiveRenderJobMeta() {
  try {
    localStorage.removeItem(ACTIVE_RENDER_JOB_STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
}

async function refreshExportFiles(options = {}) {
  state.exports.loading = true;
  state.exports.error = "";
  if (options.render !== false) {
    render();
  }

  try {
    state.exports.items = await listServerExports();
  } catch (error) {
    console.error(error);
    state.exports.items = [];
    state.exports.error = error instanceof Error ? error.message : "历史成品列表读取失败。";
  } finally {
    state.exports.loading = false;
    if (options.render !== false) {
      render();
    }
  }
}

async function loadRenderEngineStatus() {
  state.renderEngine.loading = true;
  render();

  try {
    const response = await fetch("/api/render-engine/status");
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload.error || "渲染内核状态读取失败。");
    }

    state.renderEngine = {
      loading: false,
      platform: String(payload.platform || ""),
      available: Boolean(payload.available),
      binaryPath: String(payload.binaryPath || ""),
      sourceLabel: String(payload.sourceLabel || ""),
      preferredEngineLabel: String(payload.preferredEngineLabel || ""),
      approximate: Boolean(payload.approximate),
      warnings: Array.isArray(payload.warnings) ? payload.warnings.map((item) => String(item)) : [],
      fontAssets: {
        available: Boolean(payload.fontAssets?.available),
        bundledAvailable: Boolean(payload.fontAssets?.bundledAvailable),
        sourceLabel: String(payload.fontAssets?.sourceLabel || ""),
        fontFiles: Number(payload.fontAssets?.fontFiles || 0),
        warnings: Array.isArray(payload.fontAssets?.warnings) ? payload.fontAssets.warnings.map((item) => String(item)) : [],
      },
    };
  } catch (error) {
    state.renderEngine = {
      loading: false,
      platform: "",
      available: false,
      binaryPath: "",
      sourceLabel: "渲染内核状态读取失败",
      preferredEngineLabel: "",
      approximate: true,
      warnings: [error instanceof Error ? error.message : "渲染内核状态读取失败。"],
      fontAssets: {
        available: false,
        bundledAvailable: false,
        sourceLabel: "",
        fontFiles: 0,
        warnings: [],
      },
    };
  }

  render();
}

function clearSlideSnapshots() {
  cancelDraftSnapshotPersist();
  revokeSlideSnapshots(state.slideSnapshots);
  state.slideSnapshots = [];
  if (snapshotRenderTimerId !== null) {
    window.clearTimeout(snapshotRenderTimerId);
    snapshotRenderTimerId = null;
  }
  resetSnapshotJob();
}

function scheduleSnapshotRender() {
  if (snapshotRenderTimerId !== null) {
    return;
  }

  snapshotRenderTimerId = window.setTimeout(() => {
    snapshotRenderTimerId = null;
    render();
  }, SNAPSHOT_RENDER_THROTTLE_MS);
}

function getSnapshotCount(project = getProject()) {
  if (!project || !Array.isArray(project.slides)) {
    return 0;
  }

  return project.slides.reduce((count, _, index) => count + (state.slideSnapshots[index] ? 1 : 0), 0);
}

function hasAllSlideSnapshots(project = getProject()) {
  if (!project || !Array.isArray(project.slides) || project.slides.length === 0) {
    return false;
  }

  return getSnapshotCount(project) >= project.slides.length;
}

function getMissingSnapshotIndices(project = getProject()) {
  if (!project || !Array.isArray(project.slides)) {
    return [];
  }

  return project.slides.reduce((indices, _, index) => {
    if (!state.slideSnapshots[index]) {
      indices.push(index);
    }
    return indices;
  }, []);
}

function clearPreviewAudioCache() {
  previewAudioCache.clear();
}

function getVideoExportModeLabel(exportModeId) {
  return VIDEO_EXPORT_MODES.find((item) => item.id === exportModeId)?.name || VIDEO_EXPORT_MODES[0].name;
}

function stopActivePreviewAudio() {
  if (previewSourceNode) {
    previewSourceNode.onended = null;
    try {
      previewSourceNode.stop();
    } catch {
      // The node may already be stopped, which is fine for preview teardown.
    }
    previewSourceNode.disconnect();
    previewSourceNode = null;
  }

  if (previewGainNode) {
    previewGainNode.disconnect();
    previewGainNode = null;
  }
}

async function ensurePreviewAudioContext() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) {
    throw new Error("当前浏览器不支持带声音的预览，请使用最新版 Chrome。");
  }

  if (!previewAudioContext || previewAudioContext.state === "closed") {
    previewAudioContext = new AudioContextClass();
    clearPreviewAudioCache();
  }

  await previewAudioContext.resume();
  return previewAudioContext;
}

function isAzureTtsConfiguredInSettings() {
  return Boolean(
    state.aiSettings?.azureReady ||
      (state.aiSettings?.azureConfigured && String(state.aiSettings?.azureRegion || "").trim()),
  );
}

function getGlobalDefaultTtsProvider() {
  const globalProvider = String(state.aiSettings?.ttsProvider || "").trim().toLowerCase();
  if (globalProvider === "custom") {
    return "custom";
  }
  return isAzureTtsConfiguredInSettings() ? "azure" : "edge";
}

function getEffectiveTtsProvider(project) {
  const override = String(project?.ttsProvider || "").trim().toLowerCase();
  if (override === "edge" || override === "custom") {
    return override;
  }
  if (override === "azure") {
    return isAzureTtsConfiguredInSettings() ? "azure" : "edge";
  }
  if (override === "qwen") {
    return isAzureTtsConfiguredInSettings() ? "azure" : "edge";
  }
  return getGlobalDefaultTtsProvider();
}

function getTtsProviderDisplayLabel(providerId) {
  if (providerId === "azure") return "Azure Speech";
  if (providerId === "custom") return "自定义 TTS";
  return "Edge 免费";
}

function getEdgeVoiceDisplayLabel(edgeVoiceId) {
  const effective = String(edgeVoiceId || state.aiSettings?.edgeTtsVoice || DEFAULT_EDGE_TTS_VOICE).trim();
  const matched = EDGE_TTS_VOICES.find((item) => item.id === effective);
  return matched ? matched.name : effective;
}

function getEffectiveVoiceSummary(project) {
  const providerId = getEffectiveTtsProvider(project);
  if (providerId === "azure") {
    return `Azure Speech · ${getEdgeVoiceDisplayLabel(project?.edgeVoice)}`;
  }
  if (providerId === "custom") {
    const voice = String(project?.customTtsVoice || state.aiSettings?.customTtsVoice || "默认音色").trim();
    return `自定义 TTS · ${voice}`;
  }
  return `Edge 免费 · ${getEdgeVoiceDisplayLabel(project?.edgeVoice)}`;
}

async function loadPublicAiSettings() {
  try {
    const response = await fetch("/api/settings", { cache: "no-store" });
    if (!response.ok) return;
    const payload = await response.json().catch(() => null);
    if (payload && typeof payload === "object") {
      state.aiSettings = {
        ...state.aiSettings,
        ...payload,
      };
      render();
    }
  } catch {
    // ignore startup settings load failures
  }
}

function getSlideAudioSignature(project, slide) {
  const providerId = getEffectiveTtsProvider(project);
  const voiceKey =
    providerId === "custom"
      ? `${state.aiSettings?.customTtsBaseUrl || ""}:${state.aiSettings?.customTtsModel || ""}:${project?.customTtsVoice || state.aiSettings?.customTtsVoice || ""}`
      : `${providerId === "azure" ? state.aiSettings?.azureRegion || "" : "edge"}:${String(project?.edgeVoice || state.aiSettings?.edgeTtsVoice || DEFAULT_EDGE_TTS_VOICE)}`;
  return `${providerId}::${voiceKey}::${project?.sentencePauseMs ?? 250}::${project?.slidePauseMs ?? 450}::${slide?.id || ""}::${String(slide?.narration || "").trim()}`;
}

function getPreviewElapsedSec() {
  if (state.preview.mode === "idle") {
    return 0;
  }

  if (previewAudioContext && state.preview.audioStartedAtSec > 0) {
    return Math.max(0, previewAudioContext.currentTime - state.preview.audioStartedAtSec);
  }

  if (state.preview.startedAt > 0) {
    return Math.max(0, (Date.now() - state.preview.startedAt) / 1000);
  }

  return 0;
}

function getPreviewDurationSec(slide) {
  return Math.max(state.preview.activeDurationSec || slide?.durationSec || 0.1, 0.1);
}

async function ensurePreviewAudioAssets(project, slides, scopeLabel) {
  const requestedSlides = Array.isArray(slides) ? slides.filter(Boolean) : [];
  if (requestedSlides.length === 0) {
    return [];
  }

  const missingSlides = requestedSlides.filter((slide) => !previewAudioCache.has(getSlideAudioSignature(project, slide)));
  if (missingSlides.length > 0) {
    const audioContext = await ensurePreviewAudioContext();
    state.busy = true;
    state.busyMessage = scopeLabel;
    render();

    try {
      const pendingSlides = new Map(missingSlides.map((slide) => [slide.id, slide]));
      const decodedAssets = await preloadAudioAssets(
        {
          ...project,
          slides: missingSlides,
        },
        audioContext,
        (progress) => {
          state.busyMessage = progress.message || scopeLabel;
          render();
        },
      );

      decodedAssets.forEach((asset) => {
        const matchedSlide = pendingSlides.get(asset.slideId);
        if (matchedSlide) {
          previewAudioCache.set(getSlideAudioSignature(project, matchedSlide), asset);
        }
      });
    } finally {
      state.busy = false;
      state.busyMessage = "";
      render();
    }
  }

  return requestedSlides
    .map((slide) => previewAudioCache.get(getSlideAudioSignature(project, slide)))
    .filter(Boolean);
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function countCharacters(value) {
  return value.replace(/\s+/g, "").length;
}

function setNotice(message) {
  state.notice = message;
  render();
  window.clearTimeout(setNotice.timerId);
  setNotice.timerId = window.setTimeout(() => {
    state.notice = "";
    render();
  }, 2600);
}

async function refreshCompletedLibrary(options = {}) {
  if (!supportsProjectLibrary()) {
    state.library.loading = false;
    state.library.error = "当前浏览器不支持本地已完成列表。";
    state.library.items = [];
    if (options.render !== false) {
      render();
    }
    return;
  }

  state.library.loading = true;
  state.library.error = "";
  if (options.render !== false) {
    render();
  }

  try {
    state.library.items = await listCompletedProjects();
  } catch (error) {
    console.error(error);
    state.library.items = [];
    state.library.error = error instanceof Error ? error.message : "已完成列表读取失败。";
  } finally {
    state.library.loading = false;
    if (options.render !== false) {
      render();
    }
  }
}

async function hydrateCurrentProjectSnapshotsFromLibrary() {
  const project = getProject();
  const targetId = project?.libraryEntryId || project?.id;
  if (!targetId || getSnapshotCount(project) > 0) {
    return;
  }

  try {
    const entry = await loadServerProject(targetId);
    if (!entry || !Array.isArray(entry.slideSnapshots) || entry.slideSnapshots.length === 0) {
      return;
    }
    clearSlideSnapshots();
    state.slideSnapshots = entry.slideSnapshots;
    state.videoExport = state.videoExport || entry.videoExport || null;
    updateSnapshotJob({
      status: "done",
      progress: getSnapshotCount(project) / Math.max(project.slides.length, 1),
      message: `已从服务端恢复 ${getSnapshotCount(project)}/${project.slides.length} 页视频画面`,
      completedSlides: getSnapshotCount(project),
      totalSlides: project.slides.length,
    });
    render();
  } catch (error) {
    console.warn("Failed to hydrate current project snapshots from server", error);
  }
}

async function checkLegacyLocalProjectsForImport() {
  if (state.legacyImport.dismissed) {
    return;
  }
  const serverIds = new Set(state.library.items.map((item) => item.id));
  const legacyItems = await listLegacyLocalProjects(serverIds);
  state.legacyImport.items = legacyItems;
  if (legacyItems.length > 0) {
    render();
  }
}

async function runLegacyLocalProjectsImport() {
  if (state.legacyImport.importing) {
    return;
  }
  state.legacyImport.importing = true;
  state.error = "";
  render();
  try {
    const serverIds = new Set(state.library.items.map((item) => item.id));
    const result = await importLegacyLocalProjectsToServer(serverIds);
    await refreshCompletedLibrary({ render: false });
    const nextServerIds = new Set(state.library.items.map((item) => item.id));
    state.legacyImport.items = await listLegacyLocalProjects(nextServerIds);
    if (result.importedCount > 0) {
      setNotice(`已成功将 ${result.importedCount} 个浏览器本地旧项目导入到服务端。`);
    } else {
      setNotice("没有需要导入的本地旧项目。");
    }
  } catch (error) {
    state.error = error instanceof Error ? error.message : "导入本地旧项目失败。";
  } finally {
    state.legacyImport.importing = false;
    render();
  }
}

function dismissLegacyImportBanner() {
  dismissLegacyImportPrompt();
  state.legacyImport.dismissed = true;
  state.legacyImport.items = [];
  render();
}

async function handleBgmFileSelected(file) {
  const project = getProject();
  if (!project || !(file instanceof File)) {
    return;
  }
  state.busy = true;
  state.busyMessage = `正在上传背景音乐 ${file.name}...`;
  state.error = "";
  render();
  try {
    const result = await uploadProjectBgm(project.id, file);
    updateProject((draft) => {
      draft.bgmFileName = result.fileName || file.name;
      draft.bgmEnabled = true;
    });
    setNotice(`背景音乐《${result.fileName || file.name}》已上传并启用。`);
  } catch (error) {
    state.error = error instanceof Error ? error.message : "上传背景音乐失败。";
    render();
  } finally {
    state.busy = false;
    state.busyMessage = "";
    render();
  }
}

async function handleRemoveProjectBgm() {
  const project = getProject();
  if (!project) {
    return;
  }
  state.busy = true;
  state.busyMessage = "正在移除背景音乐...";
  state.error = "";
  render();
  try {
    await removeProjectBgm(project.id);
    updateProject((draft) => {
      draft.bgmFileName = "";
      draft.bgmEnabled = false;
    });
    setNotice("已移除背景音乐。");
  } catch (error) {
    state.error = error instanceof Error ? error.message : "移除背景音乐失败。";
    render();
  } finally {
    state.busy = false;
    state.busyMessage = "";
    render();
  }
}

async function hydrateCurrentProjectSnapshotsFromDraftAssets() {
  const project = getProject();
  if (!project?.id || getSnapshotCount(project) > 0 || !supportsProjectLibrary()) {
    return;
  }

  try {
    const draftAssets = await loadDraftProjectAssets(project.id);
    if (!draftAssets || !Array.isArray(draftAssets.slideSnapshots) || draftAssets.slideSnapshots.length === 0) {
      return;
    }

    clearSlideSnapshots();
    state.slideSnapshots = draftAssets.slideSnapshots;
    updateSnapshotJob({
      status: "done",
      progress: getSnapshotCount(project) / Math.max(project.slides.length, 1),
      message: `已从本地草稿恢复 ${getSnapshotCount(project)}/${project.slides.length} 页视频画面`,
      completedSlides: getSnapshotCount(project),
      totalSlides: project.slides.length,
    });
    render();
  } catch (error) {
    console.warn("Failed to hydrate current draft snapshots", error);
  }
}

async function saveCurrentProjectToLibrary(options = {}) {
  const project = getProject();
  if (!project) {
    return null;
  }

  if (!supportsProjectLibrary()) {
    if (!options.silentError) {
      state.error = "当前浏览器不支持本地已完成列表。";
      render();
    }
    return null;
  }

  if (getSnapshotCount(project) === 0) {
    if (!options.silentError) {
      state.error = "当前项目缺少原页快照，请重新导入或先从已完成列表打开后再保存。";
      render();
    }
    return null;
  }

  const previousBusy = state.busy;
  const previousBusyMessage = state.busyMessage;
  if (options.showBusy !== false) {
    state.busy = true;
    state.busyMessage =
      options.busyMessage ||
      (hasAllSlideSnapshots(project) ? "正在保存到已完成列表..." : "正在补齐原页快照并保存到已完成列表...");
    render();
  }

  try {
    if (!hasAllSlideSnapshots(project) && sourcePptxBytes) {
      if (snapshotBackgroundPromise) {
        await snapshotBackgroundPromise.catch(() => undefined);
      }

      const remainingIndices = getMissingSnapshotIndices(project);
      if (remainingIndices.length > 0) {
        await ensureSlideSnapshots(remainingIndices, {
          project,
          projectId: project.id,
          taskToken: snapshotTaskToken,
          background: false,
          renderImmediately: false,
          yieldEvery: SNAPSHOT_BACKGROUND_BATCH_SIZE,
        });
      }
    }

    if (!hasAllSlideSnapshots(project)) {
      throw new Error("原页快照还没有全部准备好，请稍后再保存到已完成列表。");
    }

    const hadLibraryEntry = Boolean(project.libraryEntryId);
    const result = await saveCompletedProject(project, state.slideSnapshots, {
      id: project.libraryEntryId,
      exportedAt: options.exportedAt || state.videoExport?.exportedAt || "",
      videoExport: options.videoExport || state.videoExport || null,
    });

    project.libraryEntryId = result.id;
    project.librarySavedAt = result.savedAt;
    persistDraft(project);
    await refreshCompletedLibrary({ render: false });

    if (!options.silentNotice) {
      setNotice(hadLibraryEntry ? "当前项目已更新到已完成列表。" : "已加入已完成列表。");
    } else {
      render();
    }

    return result;
  } catch (error) {
    console.error(error);
    if (!options.silentError) {
      state.error = error instanceof Error ? error.message : "保存到已完成列表失败。";
      render();
    }
    return null;
  } finally {
    if (options.showBusy !== false) {
      state.busy = previousBusy;
      state.busyMessage = previousBusyMessage;
      render();
    }
  }
}

async function openCompletedProjectEntry(id) {
  if (!id) {
    return;
  }

  state.busy = true;
  state.busyMessage = "正在从已完成列表恢复项目...";
  state.error = "";
  render();

  try {
    const entry = await loadCompletedProject(id);
    stopPreview(false);
    clearPreviewAudioCache();
    resetSourcePptxSession();
    clearSlideSnapshots();
    state.project = normalizeProjectDraft(entry.project);
    state.slideSnapshots = entry.slideSnapshots;
    scheduleDraftSnapshotPersist(state.project);
    state.selectedSlideIndex = 0;
    state.renderExport = null;
    state.videoExport = entry.videoExport || null;
    persistDraft(state.project);
    await refreshCompletedLibrary({ render: false });
    state.busy = false;
    state.busyMessage = "";
    render();
    setNotice(`已从已完成列表打开《${entry.summary.displayTitle}》。`);
  } catch (error) {
    console.error(error);
    state.busy = false;
    state.busyMessage = "";
    state.error = error instanceof Error ? error.message : "已完成项目打开失败。";
    render();
  }
}

async function removeCompletedProjectEntry(id) {
  if (!id || !supportsProjectLibrary()) {
    return;
  }

  state.busy = true;
  state.busyMessage = "正在从已完成列表移除项目...";
  state.error = "";
  render();

  try {
    await deleteCompletedProject(id);
    if (state.project?.libraryEntryId === id) {
      state.project.libraryEntryId = "";
      state.project.librarySavedAt = "";
      persistDraft(state.project);
    }
    await refreshCompletedLibrary({ render: false });
    state.busy = false;
    state.busyMessage = "";
    render();
    setNotice("已从已完成列表移除项目。");
  } catch (error) {
    console.error(error);
    state.busy = false;
    state.busyMessage = "";
    state.error = error instanceof Error ? error.message : "删除已完成项目失败。";
    render();
  }
}

function getProject() {
  return state.project;
}

function syncProjectVisualTrack(project, visualTrack, options = {}) {
  if (!project || !visualTrack) {
    return;
  }

  const visualSourceFileName = visualTrack.sourceFileName || project.visualSourceFileName || project.sourceFileName;
  project.visualSourceFileName = visualSourceFileName;
  project.visualTrack = {
    ...buildPendingVisualTrack({ sourceFileName: visualSourceFileName }),
    ...visualTrack,
  };
  project.slides.forEach((slide) => {
    slide.visualTrack = {
      ...(slide.visualTrack || {}),
      strategy: project.visualTrack.strategy,
      status: project.visualTrack.status,
      engine: project.visualTrack.engine,
      approximate: project.visualTrack.approximate,
    };
  });
  persistDraft(project);
  if (options.render) {
    render();
  }
}

function markProjectVisualTrackError(project, message) {
  if (!project) {
    return;
  }

  syncProjectVisualTrack(project, {
    ...buildPendingVisualTrack({ sourceFileName: project.visualSourceFileName || project.sourceFileName }),
    label: "画面轨回退到兼容模式",
    summary: "原页快照生成失败，当前只能使用兼容预览；口播稿仍只使用原始 PPTX 文本。",
    status: "error",
    warnings: [message],
  });
}

function syncPreviewSourceFromManifest(manifest, options = {}) {
  if (!manifest) {
    return;
  }

  state.previewSource = {
    engine: String(manifest.engine || ""),
    label: String(manifest.engineLabel || ""),
    fidelity: String(manifest.fidelity || ""),
    approximate: Boolean(manifest.approximate),
    fallbackLabel: String(manifest.fallbackLabel || ""),
    warnings: Array.isArray(manifest.warnings) ? manifest.warnings.map((item) => String(item)) : [],
  };

  if (options.project) {
    syncProjectVisualTrack(
      options.project,
      buildVisualTrackFromManifest(manifest, { sourceFileName: manifest.sourceFileName || options.project.visualSourceFileName || options.project.sourceFileName }),
      { render: options.render === true },
    );
  }
}

function getContentTrackLabel(project) {
  return project?.contentTrack?.label || "原始 PPTX XML";
}

function getContentTrackSummary(project) {
  const contentTrack = project?.contentTrack;
  if (!contentTrack) {
    return "口播稿会优先使用原始 PPTX 文本。";
  }

  return contentTrack.summary || `已从原始 PPTX 提取 ${project.slides.length} 页文本。`;
}

function getVisualTrackLabel(project) {
  if (state.previewSource.label) {
    return state.previewSource.label;
  }

  return project?.visualTrack?.label || "原页快照待生成";
}

function getVisualTrackSummary(project) {
  const visualTrack = project?.visualTrack;
  if (!visualTrack) {
    return "画面轨会单独生成原页快照，不参与口播稿提取。";
  }

  if (state.previewSource.label) {
    return state.previewSource.approximate
      ? `${state.previewSource.label} 正在服务当前预览；即使画面轨回退，口播稿仍只依赖内容轨。`
      : `${state.previewSource.label} 正在服务当前预览；画面轨与内容轨保持独立。`;
  }

  return visualTrack.summary || "画面轨会单独生成原页快照，不参与口播稿提取。";
}

function getContentSourceFileName(project) {
  return project?.contentSourceFileName || project?.sourceFileName || "未命名 PPTX";
}

function getVisualSourceFileName(project) {
  return project?.visualSourceFileName || project?.visualTrack?.sourceFileName || "内置画面轨";
}

function renderTrackOverviewCard(project, options = {}) {
  const compact = options.compact === true;
  const contentOnly = options.contentOnly === true;
  const wrapperClass = compact ? "status-card track-source-card track-source-card-compact" : "status-card track-source-card";

  if (contentOnly) {
    return `
      <div class="${wrapperClass}">
        <div class="panel-head is-tight">
          <div>
            <p class="section-label">口播稿提取模块</p>
            <strong>PPTX 负责提取讲稿素材</strong>
          </div>
        </div>
        <div class="track-source-item track-source-item-single">
          <span class="track-source-label">内容轨</span>
          <strong>${escapeHtml(getContentTrackLabel(project))}</strong>
          <p>${escapeHtml(getContentTrackSummary(project))}</p>
          <p class="track-source-file">当前内容源：${escapeHtml(getContentSourceFileName(project))}</p>
        </div>
      </div>
    `;
  }

  return `
    <div class="${wrapperClass}">
      <div class="panel-head is-tight">
        <div>
          <p class="section-label">PPTX 导入</p>
          <strong>PPTX 画面与口播稿来源</strong>
        </div>
        <div class="track-source-actions">
          <button class="mini-button" type="button" data-action="open-ppt-upload">导入 PPT</button>
        </div>
      </div>
      <p>视频页面由服务端基于 PPTX 自动生成原页快照，口播稿和讲稿润色均基于 PPTX 提取内容。</p>
      <div class="track-source-grid">
        <article class="track-source-item">
          <span class="track-source-label">口播稿来源</span>
          <strong>${escapeHtml(getContentTrackLabel(project))}</strong>
          <p>${escapeHtml(getContentTrackSummary(project))}</p>
          <p class="track-source-file">当前内容源：${escapeHtml(getContentSourceFileName(project))}</p>
        </article>
        <article class="track-source-item">
          <span class="track-source-label">视频画面来源</span>
          <strong>${escapeHtml(getVisualTrackLabel(project))}</strong>
          <p>${escapeHtml(getVisualTrackSummary(project))}</p>
          <p class="track-source-file">当前画面源：${escapeHtml(getVisualSourceFileName(project))}</p>
        </article>
      </div>
    </div>
  `;
}

function normalizeRequestedPreviewIndices(project, indices) {
  if (!project || !Array.isArray(project.slides) || project.slides.length === 0 || !Array.isArray(indices) || indices.length === 0) {
    return [];
  }

  const unique = new Set();
  indices.forEach((value) => {
    const index = Number(value);
    if (Number.isInteger(index) && index >= 0 && index < project.slides.length) {
      unique.add(index);
    }
  });

  return [...unique].sort((left, right) => left - right);
}

function buildSlideIndexKey(indices) {
  return indices.join(",");
}

function buildSourceIndicesForPreparedSource(preparedSource, requestedIndices) {
  if (!Array.isArray(preparedSource?.projectIndices) || preparedSource.projectIndices.length === 0) {
    return requestedIndices;
  }

  const lookup = new Map(preparedSource.projectIndices.map((projectIndex, localIndex) => [projectIndex, localIndex]));
  return requestedIndices.map((index) => lookup.get(index)).filter((value) => Number.isInteger(value) && value >= 0);
}

async function getPreparedRangeVisualSource(project, requestedIndices) {
  if (!supportsQuickLookLeadPreview()) {
    return null;
  }

  const normalizedIndices = normalizeRequestedPreviewIndices(project, requestedIndices);
  if (!sourcePptxBytes || normalizedIndices.length === 0) {
    return null;
  }

  const cacheKey = buildSlideIndexKey(normalizedIndices);
  const cachedSource = nativePreviewRangeSourceCache.get(cacheKey);
  if (cachedSource) {
    updateNativePreviewTask("lead", {
      status: "ready",
      message: normalizedIndices[0] === 0 ? "首屏高保真已就绪" : `当前页高保真已就绪（${formatTaskSlideLabel(normalizedIndices)}）`,
    });
    return cachedSource;
  }

  let sourcePromise = nativePreviewRangeSourcePromises.get(cacheKey);
  if (!sourcePromise) {
    updateNativePreviewTask("lead", {
      status: "running",
      message: buildLeadPreviewTaskMessage(normalizedIndices),
    });
    sourcePromise = requestNativePreviewBundle(project.sourceFileName || "deck.pptx", sourcePptxBytes, {
      slideIndices: normalizedIndices,
      engineHint: "quicklook",
    })
      .then(async (manifest) => {
        syncPreviewSourceFromManifest(manifest);
        updateNativePreviewTask("lead", {
          status: "ready",
          message: normalizedIndices[0] === 0 ? "首屏高保真已就绪" : `当前页高保真已就绪（${formatTaskSlideLabel(normalizedIndices)}）`,
        });
        render();
        const preparedSource = manifest?.htmlUrl ? await prepareNativePreviewSource(manifest) : null;

        if (!preparedSource) {
          throw new Error("指定页码范围没有生成可用的原生预览。");
        }

        nativePreviewRangeSourceCache.set(cacheKey, preparedSource);
        return preparedSource;
      })
      .catch((error) => {
        nativePreviewRangeSourcePromises.delete(cacheKey);
        updateNativePreviewTask("lead", {
          status: "error",
          message: error instanceof Error ? `首屏高保真生成失败：${error.message}` : "首屏高保真生成失败",
        });
        throw error;
      });
    nativePreviewRangeSourcePromises.set(cacheKey, sourcePromise);
  }

  return sourcePromise;
}

async function getPreparedVisualSource(options = {}) {
  const project = options.project || getProject();
  const requestedIndices = normalizeRequestedPreviewIndices(project, options.indices);

  if (preparedVisualSource) {
    return preparedVisualSource;
  }

  if (!sourcePptxBytes) {
    throw new Error("当前会话里没有可用的 PPT 源文件，请重新导入后再继续生成原页画面。");
  }

  if (
    supportsQuickLookLeadPreview() &&
    requestedIndices.length > 0 &&
    requestedIndices.length <= NATIVE_PREVIEW_RANGE_MAX_SLIDES &&
    nativePreviewBundlePromise &&
    !nativePreviewBundleResult
  ) {
    try {
      const rangeSource = await getPreparedRangeVisualSource(project, requestedIndices);
      if (rangeSource) {
        return rangeSource;
      }
    } catch (error) {
      console.warn("Falling back while waiting for ranged native preview", error);
    }
  }

  if (!preparedVisualSourcePromise) {
    preparedVisualSourcePromise = (async () => {
      if (nativePreviewBundlePromise) {
        try {
          const nativePreviewBundle = nativePreviewBundleResult || (await nativePreviewBundlePromise);
          if (nativePreviewBundle?.htmlUrl) {
            return prepareNativePreviewSource(nativePreviewBundle);
          }
        } catch (error) {
          console.warn("Falling back to browser-rendered PPT visuals", error);
        }
      }

      return {
        kind: "browser-fallback",
        ...(await prepareSlideVisualDeck(sourcePptxBytes)),
      };
    })();
  }

  preparedVisualSource = await preparedVisualSourcePromise;
  return preparedVisualSource;
}

function updateSnapshotJob(partial) {
  state.snapshotJob = {
    ...state.snapshotJob,
    ...partial,
  };
  scheduleSnapshotRender();
}

async function ensureSlideSnapshots(indices, options = {}) {
  const project = options.project || getProject();
  if (!project || !Array.isArray(project.slides) || project.slides.length === 0) {
    return 0;
  }

  const requestedIndices = Array.isArray(indices) ? indices : [];
  const missingIndices = requestedIndices.filter((index) => Number.isInteger(index) && !state.slideSnapshots[index]);
  if (missingIndices.length === 0) {
    return 0;
  }

  const expectedProjectId = options.projectId || project.id;
  const taskToken = options.taskToken ?? snapshotTaskToken;
  const completedBefore = getSnapshotCount(project);
  const totalSlides = project.slides.length;
  let completedLocal = 0;
  const renderImmediately = options.renderImmediately === true;
  const background = options.background !== false;

  if (background) {
    updateSnapshotJob({
      status: "running",
      progress: completedBefore / Math.max(totalSlides, 1),
      message: options.message || `正在后台准备原页快照（${completedBefore}/${totalSlides}）`,
      completedSlides: completedBefore,
      totalSlides,
    });
  }

  const preparedSource = await getPreparedVisualSource({
    project,
    indices: missingIndices,
  });
  if (taskToken !== snapshotTaskToken || getProject()?.id !== expectedProjectId) {
    return 0;
  }

  const snapshotFactory =
    preparedSource.kind === "native" ? createNativePreviewSnapshots : createSlideVisualSnapshots;
  const sourceIndices = buildSourceIndicesForPreparedSource(preparedSource, missingIndices);

  if (sourceIndices.length === 0) {
    return 0;
  }

  await snapshotFactory(preparedSource, {
    indices: sourceIndices,
    yieldEvery: options.yieldEvery || SNAPSHOT_BACKGROUND_BATCH_SIZE,
    onProgress(progress) {
      if (taskToken !== snapshotTaskToken || getProject()?.id !== expectedProjectId || !background) {
        return;
      }

      const completedSlides = Math.min(totalSlides, completedBefore + Number(progress.completedSlides || 0));
      updateSnapshotJob({
        status: "running",
        progress: completedSlides / Math.max(totalSlides, 1),
        message: options.message || `正在后台准备原页快照（${completedSlides}/${totalSlides}）`,
        completedSlides,
        totalSlides,
      });
    },
    onSnapshot(snapshot, index) {
      if (taskToken !== snapshotTaskToken || getProject()?.id !== expectedProjectId) {
        revokeSlideSnapshots([snapshot]);
        return;
      }

      if (state.slideSnapshots[index]?.url) {
        revokeSlideSnapshots([state.slideSnapshots[index]]);
      }

      state.slideSnapshots[index] = snapshot;
      scheduleDraftSnapshotPersist(project, { index });
      completedLocal += 1;
      const completedSlides = Math.min(totalSlides, completedBefore + completedLocal);

      if (background) {
        updateSnapshotJob({
          status: "running",
          progress: completedSlides / Math.max(totalSlides, 1),
          message: options.message || `正在后台准备原页快照（${completedSlides}/${totalSlides}）`,
          completedSlides,
          totalSlides,
        });
      }

      if (renderImmediately || index === state.selectedSlideIndex || completedLocal % SNAPSHOT_BACKGROUND_BATCH_SIZE === 0) {
        scheduleSnapshotRender();
      }
    },
  });

  if (taskToken !== snapshotTaskToken || getProject()?.id !== expectedProjectId) {
    return completedLocal;
  }

  const completedSlides = getSnapshotCount(project);
  updateSnapshotJob({
    status: completedSlides >= totalSlides ? "done" : "running",
    progress: completedSlides / Math.max(totalSlides, 1),
    message:
      completedSlides >= totalSlides
        ? `原页快照已全部准备完成（${completedSlides}/${totalSlides}）`
        : options.message || `正在后台准备原页快照（${completedSlides}/${totalSlides}）`,
    completedSlides,
    totalSlides,
  });

  if (completedSlides >= totalSlides) {
    window.setTimeout(() => {
      if (state.snapshotJob.status === "done" && getProject()?.id === expectedProjectId && getSnapshotCount(getProject()) >= totalSlides) {
        resetSnapshotJob();
        render();
      }
    }, 2000);
  }

  if (renderImmediately) {
    render();
  }

  return completedLocal;
}

function startBackgroundSnapshotGeneration(project) {
  if (!project) {
    return Promise.resolve(0);
  }

  const missingIndices = getMissingSnapshotIndices(project);
  if (missingIndices.length === 0) {
    resetSnapshotJob();
    render();
    return Promise.resolve(0);
  }

  const taskToken = snapshotTaskToken;
  const taskProjectId = project.id;
  snapshotBackgroundPromise = ensureSlideSnapshots(missingIndices, {
    project,
    projectId: taskProjectId,
    taskToken,
    background: true,
    renderImmediately: false,
    message: `正在后台准备原页快照（${getSnapshotCount(project)}/${project.slides.length}）`,
    yieldEvery: SNAPSHOT_BACKGROUND_BATCH_SIZE,
  }).catch((error) => {
    if (taskToken === snapshotTaskToken && getProject()?.id === taskProjectId) {
      console.error(error);
      updateSnapshotJob({
        status: "error",
        message: error instanceof Error ? error.message : "原页快照后台生成失败。",
      });
      render();
    }
    return 0;
  });

  return snapshotBackgroundPromise;
}

function getNarrationReviewLabel(slide) {
  switch (slide.narrationReviewStatus) {
    case NARRATION_REVIEW_STATUS.APPROVED:
      return "人工已审核";
    case NARRATION_REVIEW_STATUS.EDITED:
      return "人工修改中";
    default:
      return slide.narrationSource === "template" ? "模板草稿" : "AI 草稿";
  }
}

function getNarrationReviewTone(slide) {
  switch (slide.narrationReviewStatus) {
    case NARRATION_REVIEW_STATUS.APPROVED:
      return "approved";
    case NARRATION_REVIEW_STATUS.EDITED:
      return "edited";
    default:
      return slide.narrationSource === "template" ? "template" : "draft";
  }
}

function getNarrationProviderLabel(slide) {
  if (slide.narrationSource === "manual") {
    return "人工修改";
  }
  if (slide.narrationProvider === "deepseek") {
    return "DeepSeek";
  }
  if (slide.narrationProvider === "qwen") {
    return "Qwen";
  }
  if (slide.narrationProvider === "qwen-vl") {
    return "Qwen-VL 看图写稿";
  }
  if (slide.narrationSource === "template") {
    return "本地模板";
  }
  return "AI 生成";
}

function getSelectedSlide(project = getProject()) {
  if (!project || project.slides.length === 0) {
    return null;
  }

  const nextIndex = Math.min(state.selectedSlideIndex, project.slides.length - 1);
  return project.slides[nextIndex];
}

function getPreviewIndex(project = getProject()) {
  if (!project || project.slides.length === 0) {
    return 0;
  }

  if (state.preview.mode === "idle") {
    return Math.min(state.selectedSlideIndex, project.slides.length - 1);
  }

  return Math.min(state.preview.currentIndex, project.slides.length - 1);
}

function getPreviewSlide(project = getProject()) {
  if (!project) {
    return null;
  }

  return project.slides[getPreviewIndex(project)] ?? null;
}

function stopPreview(shouldRender = true) {
  previewPlaybackToken += 1;
  stopActivePreviewAudio();
  if (state.preview.timerId !== null) {
    window.clearInterval(state.preview.timerId);
  }

  state.preview = {
    mode: "idle",
    currentIndex: state.selectedSlideIndex,
    startedAt: 0,
    timerId: null,
    audioStartedAtSec: 0,
    activeDurationSec: 0,
  };

  if (shouldRender) {
    render();
  }
}

function updateProgressUi(project) {
  const activeSlide = getPreviewSlide(project);
  const bar = document.querySelector("[data-preview-progress]");
  const caption = document.querySelector("[data-live-caption]");

  if (!activeSlide || !caption) {
    return;
  }

  if (state.preview.mode === "idle") {
    if (bar) {
      bar.style.width = "0%";
    }
    caption.textContent = project.subtitleEnabled
      ? getCaptionTextAtTime(activeSlide.narration, activeSlide.durationSec, 0) || "字幕在此显示"
      : "字幕已关闭";
    return;
  }

  const durationSec = getPreviewDurationSec(activeSlide);
  const elapsedSec = getPreviewElapsedSec();
  const progress = Math.min(1, elapsedSec / durationSec);
  if (bar) {
    bar.style.width = `${progress * 100}%`;
  }
  caption.textContent = project.subtitleEnabled
    ? getCaptionTextAtTime(activeSlide.narration, durationSec, elapsedSec) || "字幕在此显示"
    : "字幕已关闭";
}

function tickPreview() {
  const project = getProject();
  const currentSlide = getPreviewSlide(project);

  if (!project || !currentSlide) {
    stopPreview();
    return;
  }

  updateProgressUi(project);
}

async function playPreviewSlide(project, index, mode, token) {
  if (token !== previewPlaybackToken) {
    return;
  }

  const slide = project.slides[index];
  if (!slide) {
    stopPreview();
    return;
  }

  const audioContext = await ensurePreviewAudioContext();
  if (token !== previewPlaybackToken) {
    return;
  }

  const asset = previewAudioCache.get(getSlideAudioSignature(project, slide));
  if (!asset?.audioBuffer) {
    throw new Error(`没有找到第 ${index + 1} 页对应的预览语音资源。`);
  }

  stopActivePreviewAudio();
  const gainNode = audioContext.createGain();
  gainNode.connect(audioContext.destination);

  const sourceNode = audioContext.createBufferSource();
  sourceNode.buffer = asset.audioBuffer;
  sourceNode.connect(gainNode);

  previewGainNode = gainNode;
  previewSourceNode = sourceNode;

  const durationSec = Math.max(asset.audioBuffer.duration, 0.2);
  const startAt = audioContext.currentTime + 0.04;
  state.preview.mode = mode;
  state.preview.currentIndex = index;
  state.selectedSlideIndex = index;
  state.preview.startedAt = Date.now();
  state.preview.audioStartedAtSec = startAt;
  state.preview.activeDurationSec = durationSec;
  if (state.preview.timerId !== null) {
    window.clearInterval(state.preview.timerId);
  }
  state.preview.timerId = window.setInterval(tickPreview, PREVIEW_TICK_MS);
  render();

  sourceNode.onended = () => {
    if (token !== previewPlaybackToken) {
      return;
    }

    stopActivePreviewAudio();
    if (mode === "global") {
      const currentProject = getProject();
      if (currentProject && index < currentProject.slides.length - 1) {
        void playPreviewSlide(currentProject, index + 1, mode, token);
        return;
      }
    }

    stopPreview();
  };

  sourceNode.start(startAt);
  updateProgressUi(project);
}

async function startPreview(mode) {
  const project = getProject();
  if (!project) {
    return;
  }

  stopPreview(false);
  const token = ++previewPlaybackToken;
  const requestedSlides =
    mode === "global" ? project.slides : [project.slides[state.selectedSlideIndex]].filter(Boolean);
  const startIndex = mode === "global" ? 0 : state.selectedSlideIndex;

  state.preview.mode = mode;
  state.preview.currentIndex = startIndex;
  state.preview.startedAt = 0;
  state.preview.audioStartedAtSec = 0;
  state.preview.activeDurationSec = 0;
  state.selectedSlideIndex = state.preview.currentIndex;
  render();

  try {
    await ensurePreviewAudioAssets(
      project,
      requestedSlides,
      mode === "global" ? "正在准备全局预览语音..." : "正在准备当前页预览语音...",
    );
    if (token !== previewPlaybackToken) {
      return;
    }
    await playPreviewSlide(project, startIndex, mode, token);
  } catch (error) {
    if (token !== previewPlaybackToken) {
      return;
    }
    stopPreview(false);
    state.error = error instanceof Error ? error.message : "预览语音加载失败。";
    render();
  }
}

function downloadTextFile(name, content, mimeType) {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function downloadBlobFile(name, blob) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 2500);
}

function serializeSlideForNarrationRefinement(slide, context = {}) {
  return {
    id: slide.id,
    index: slide.index,
    title: slide.title,
    sceneLabel: slide.sceneLabel,
    visualHint: slide.visualHint,
    bodyPoints: slide.bodyPoints,
    sourceParagraphs: slide.sourceParagraphs,
    rawText: slide.rawText,
    notesItems: slide.notesItems,
    notesText: slide.notesText,
    contentTrack: slide.contentTrack,
    narration: slide.narration,
    previousTitle: context.previousTitle || "",
    nextTitle: context.nextTitle || "",
  };
}

function serializeSlideForNarrationReview(slide, context = {}) {
  return {
    id: slide.id,
    index: slide.index,
    title: slide.title,
    sceneLabel: slide.sceneLabel,
    narration: slide.narration,
    narrationLocked: Boolean(slide.narrationLocked),
    previousTitle: context.previousTitle || "",
    nextTitle: context.nextTitle || "",
  };
}

async function requestNarrationRefinement(project, slides) {
  const response = await fetch("/api/narration/refine", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      projectId: project.id,
      projectTitle: project.title,
      templateId: project.narrationTemplate || "training",
      lengthMode: project.narrationLength || "standard",
      customPrompt: project.narrationCustomPrompt || "",
      visionScriptEnabled: Boolean(project.visionScriptEnabled),
      visionMinTextLength: Number.isFinite(Number(project.visionMinTextLength))
        ? Number(project.visionMinTextLength)
        : Number(state.aiSettings?.visionMinTextLength || 30),
      slides: slides.map((slide) => {
        const slideIndex = project.slides.findIndex((item) => item.id === slide.id);
        return {
          ...serializeSlideForNarrationRefinement(slide, {
            previousTitle: slideIndex > 0 ? project.slides[slideIndex - 1]?.title : "",
            nextTitle: slideIndex >= 0 ? project.slides[slideIndex + 1]?.title : "",
          }),
          slideIndex: slideIndex >= 0 ? slideIndex : Math.max(0, (Number(slide.index) || 1) - 1),
        };
      }),
    }),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? "口播稿润色失败。");
  }

  return payload;
}

async function requestNarrationReview(project) {
  const response = await fetch("/api/narration/review", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      projectId: project.id,
      projectTitle: project.title,
      templateId: project.narrationTemplate || "training",
      lengthMode: project.narrationLength || "standard",
      customPrompt: project.narrationCustomPrompt || "",
      slides: project.slides.map((slide, index) =>
        serializeSlideForNarrationReview(slide, {
          previousTitle: index > 0 ? project.slides[index - 1]?.title : "",
          nextTitle: index >= 0 ? project.slides[index + 1]?.title : "",
        }),
      ),
    }),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? "整套口播稿整体审校失败。");
  }

  return payload;
}

async function refineNarrationWithApi(options = {}) {
  const project = getProject();
  if (!project) {
    return false;
  }

  const scope = options.scope === "slide" ? "slide" : "all";
  const candidateSelection = collectNarrationRefinementCandidates(project, {
    scope,
    selectedSlideIndex: state.selectedSlideIndex,
  });
  const candidateSlides = candidateSelection.slides;
  const skippedLockedCount = candidateSelection.skippedLockedCount;

  if (candidateSlides.length === 0) {
    if (scope === "all") {
      setNotice(
        skippedLockedCount > 0
          ? `整套润色已自动跳过 ${skippedLockedCount} 页人工锁定稿，没有可继续润色的页面。`
          : "当前没有可用于整套润色的页面。",
      );
      return true;
    }
    return false;
  }

  state.busy = true;
  state.error = "";
  state.busyMessage =
    scope === "slide" ? "正在调用大模型润色当前页口播稿..." : "正在调用大模型润色整套口播稿...";
  render();

  try {
    const narrationById = new Map();
    let providerLabel = "";
    let fallbackLabel = "";
    let finalProvider = "";
    let reviewProviderLabel = "";
    let reviewFallbackLabel = "";
    let reviewSummary = "";
    let reviewRevisedCount = 0;
    let duplicateOpeningGroups = 0;
    let visionSlideCount = 0;
    const slideProviderById = new Map();
    const batches = [];

    for (let index = 0; index < candidateSlides.length; index += NARRATION_BATCH_SIZE) {
      batches.push(candidateSlides.slice(index, index + NARRATION_BATCH_SIZE));
    }

    for (let batchIndex = 0; batchIndex < batches.length; batchIndex += 1) {
      const currentBatch = batches[batchIndex];
      const processedCount = batchIndex * NARRATION_BATCH_SIZE;
      state.busyMessage =
        scope === "slide"
          ? "正在调用大模型润色当前页口播稿..."
          : `正在并发调用大模型润色口播稿（${processedCount + 1}-${Math.min(processedCount + currentBatch.length, candidateSlides.length)}/${candidateSlides.length}）...`;
      render();

      const payload = await requestNarrationRefinement(project, currentBatch);
      visionSlideCount += Number(payload.visionCount || 0);
      (Array.isArray(payload.slides) ? payload.slides : []).forEach((slide) => {
        narrationById.set(slide.id, slide.narration);
        if (slide.provider) {
          slideProviderById.set(slide.id, slide.provider);
        }
      });
      providerLabel = providerLabel || payload.providerLabel || "大模型";
      fallbackLabel = fallbackLabel || payload.fallbackLabel || "";
      finalProvider = finalProvider || payload.provider || "remote-llm";

      updateProject((draft) => {
        draft.slides.forEach((slide) => {
          const narration = narrationById.get(slide.id);
          if (narration) {
            markAiNarration(slide, narration, {
              provider: slideProviderById.get(slide.id) || finalProvider,
            });
          }
        });
      }, { render: false });

      render();
    }

    if (scope === "all" && candidateSlides.length > 1) {
      state.busyMessage = "正在做整套口播稿一致性审校，检查重复开场和不通顺语句...";
      render();

      try {
        const reviewPayload = await requestNarrationReview(getProject());
        reviewProviderLabel = reviewPayload.providerLabel || "大模型";
        reviewFallbackLabel = reviewPayload.fallbackLabel || "";
        reviewSummary = String(reviewPayload.reviewSummary || "").trim();
        reviewRevisedCount = Array.isArray(reviewPayload.slides) ? reviewPayload.slides.length : 0;
        duplicateOpeningGroups = Number(reviewPayload.duplicateOpeningGroups || 0);

        if (reviewRevisedCount > 0) {
          const reviewedNarrationById = new Map(
            reviewPayload.slides.map((slide) => [String(slide.id || ""), String(slide.narration || "")]).filter((entry) => entry[0] && entry[1]),
          );
          updateProject((draft) => {
            draft.slides.forEach((slide) => {
              const narration = reviewedNarrationById.get(slide.id);
              if (narration) {
                markAiNarration(slide, narration, {
                  provider: reviewPayload.provider || finalProvider || "remote-llm",
                });
              }
            });
          }, { render: false });
          render();
        }
      } catch (reviewError) {
        reviewSummary = reviewError instanceof Error ? reviewError.message : "整套口播稿整体审校失败。";
      }
    }

    const scopeLabel = scope === "slide" ? "当前页口播稿" : "整套口播稿";
    const fallbackSuffix =
      fallbackLabel && providerLabel
        ? `，已从 ${fallbackLabel} 自动切换到 ${providerLabel}`
        : "";
    const skipLockedSuffix =
      scope === "all" && skippedLockedCount > 0 ? `，自动跳过了 ${skippedLockedCount} 页人工锁定稿` : "";
    const reviewFallbackSuffix =
      reviewFallbackLabel && reviewProviderLabel ? `，整套审校已从 ${reviewFallbackLabel} 自动切换到 ${reviewProviderLabel}` : "";
    const reviewSuffix =
      scope === "all"
        ? reviewRevisedCount > 0
          ? `；随后已用 ${reviewProviderLabel || providerLabel || "大模型"} 完成整套审校${reviewFallbackSuffix}，额外修订了 ${reviewRevisedCount} 页`
          : reviewSummary
            ? `；整套审校结果：${reviewSummary}`
            : duplicateOpeningGroups > 0
              ? `；整套审校已完成，当前批次未发现需要修订的页面，已检查 ${duplicateOpeningGroups} 组重复开场风险`
              : "；整套审校已完成，未发现需要统一修订的页面"
        : "";

    const visionSuffix =
      visionSlideCount > 0 ? `，其中 ${visionSlideCount} 页图文页由视觉模型看图生成` : "";

    state.busy = false;
    state.busyMessage = "";
    render();
    setNotice(`已使用 ${providerLabel} 润色${scopeLabel}${fallbackSuffix}${visionSuffix}${skipLockedSuffix}${reviewSuffix}。`);
    return true;
  } catch (error) {
    state.busy = false;
    state.busyMessage = "";
    if (!options.silentError) {
      state.error = error instanceof Error ? error.message : "口播稿润色失败。";
    }
    render();
    return false;
  }
}

async function saveDraft() {
  const project = getProject();
  if (!project) {
    return;
  }

  persistDraft(project, { skipServer: true });
  try {
    const saved = await saveServerProjectDraft(project, {
      videoExport: state.videoExport || project.videoExport || null,
    });
    if (saved) {
      project.libraryEntryId = saved.id;
      project.librarySavedAt = saved.savedAt;
      persistDraft(project, { skipServer: true });
      await refreshCompletedLibrary({ render: false });
    }
    setNotice("草稿已保存到服务端，换设备可继续编辑。");
  } catch (error) {
    console.warn("Failed to save draft to server", error);
    setNotice("服务端保存失败，已暂存到浏览器离线缓存。");
  }
}

function resetStudio() {
  stopPreview(false);
  clearPreviewAudioCache();
  resetSourcePptxSession();
  clearSlideSnapshots();
  if (supportsProjectLibrary()) {
    void clearDraftProjectAssets().catch((error) => console.warn("Failed to clear current draft snapshots", error));
  }
  clearPendingImportSelection();
  state.project = null;
  state.selectedSlideIndex = 0;
  state.renderExport = null;
  state.videoExport = null;
  state.notice = "";
  state.error = "";
  state.busy = false;
  state.busyMessage = "";
  clearDraft();
  render();
}

function updateProject(mutator, options = {}) {
  const project = getProject();
  if (!project) {
    return;
  }

  mutator(project);
  recalculateProjectDurations(project);
  persistDraft(project);
  if (options.render !== false) {
    render();
  }
}

async function importSelectedSources() {
  if (!(pendingImportPptxFile instanceof File)) {
    state.error = "请先选择一份 .pptx 文件。";
    render();
    return;
  }

  await importProjectFiles({
    pptxFile: pendingImportPptxFile,
  });
}

function applyServerRenderedSnapshots(project, serverResult) {
  const renderedSnapshots = Array.isArray(serverResult?.snapshots) ? serverResult.snapshots : [];
  if (renderedSnapshots.length === 0) {
    return 0;
  }

  clearSlideSnapshots();
  const nextSnapshots = [];
  for (const item of renderedSnapshots) {
    const index = Number(item?.index);
    if (!Number.isInteger(index) || index < 0 || !item?.url) {
      continue;
    }
    nextSnapshots[index] = {
      id: item.id || `snapshot-${index + 1}`,
      width: Number(item.width) || 1920,
      height: Number(item.height) || 1080,
      url: item.url,
      fileName: item.fileName || "",
      serverReady: true,
    };
  }

  state.slideSnapshots = nextSnapshots;
  nativePreviewBundleResult = {
    engine: serverResult.engine || "libreoffice-pdftoppm",
    engineLabel: serverResult.engineLabel || "服务端直出页图",
    fidelity: serverResult.fidelity || "high",
    approximate: false,
    fallbackLabel: "",
    warnings: Array.isArray(serverResult.warnings) ? serverResult.warnings : [],
    sourceFileName: serverResult.sourceFileName || project.visualSourceFileName || project.sourceFileName,
  };
  updateNativePreviewTask("lead", {
    status: "ready",
    message: `服务端直出首屏就绪（${renderedSnapshots.length} 页）`,
  });
  updateNativePreviewTask("full", {
    status: "ready",
    message: `服务端已直出全部 ${renderedSnapshots.length}/${project.slides.length} 页 1080p 快照`,
  });
  syncPreviewSourceFromManifest(nativePreviewBundleResult, { project });
  updateSnapshotJob({
    status: "done",
    progress: 1,
    message: `服务端已直出 ${renderedSnapshots.length}/${project.slides.length} 页高清页图，导出时无需重复上传。`,
    completedSlides: renderedSnapshots.length,
    totalSlides: project.slides.length,
  });
  return renderedSnapshots.length;
}

async function importProjectFiles({ pptxFile }) {
  stopPreview(false);
  clearPreviewAudioCache();
  resetSourcePptxSession();
  clearSlideSnapshots();
  if (supportsProjectLibrary()) {
    await clearDraftProjectAssets().catch((error) => console.warn("Failed to clear previous draft snapshots", error));
  }
  state.busy = true;
  state.busyMessage = "正在导入 PPTX：解析讲稿内容并准备画面...";
  state.error = "";
  render();

  try {
    const importToken = snapshotTaskToken;
    const bytes = new Uint8Array(await pptxFile.arrayBuffer());
    sourcePptxBytes = bytes;
    const deck = parsePptxBytes(bytes, { fileName: pptxFile.name });
    const project = buildProjectFromDeck(deck, {
      sourceFileName: pptxFile.name,
      visualSourceFileName: pptxFile.name,
    });
    state.project = project;
    state.selectedSlideIndex = 0;
    state.renderExport = null;
    state.videoExport = null;
    stopPreview(false);
    persistDraft(project);
    render();

    let usedServerSnapshots = false;

    let serverPptxResult = null;
    let fallbackManifestFromServer = null;
    try {
      state.busyMessage = "正在由服务端直出 PPTX 1080p 页图（免浏览器转图）...";
      render();
      serverPptxResult = await requestServerPptxSnapshots(project.id, pptxFile.name, bytes);
    } catch (serverError) {
      if (serverError?.manifest?.htmlUrl) {
        fallbackManifestFromServer = serverError.manifest;
      }
      console.warn("Server PPTX direct snapshots unavailable, falling back to preview bundle", serverError);
    }

    if (importToken !== snapshotTaskToken) {
      return;
    }

    if (serverPptxResult && Array.isArray(serverPptxResult.snapshots) && serverPptxResult.snapshots.length > 0) {
      applyServerRenderedSnapshots(project, serverPptxResult);
      usedServerSnapshots = true;
      render();
    } else {
      nativePreviewBundlePromise = (
        fallbackManifestFromServer
          ? Promise.resolve(fallbackManifestFromServer)
          : requestNativePreviewBundle(pptxFile.name, bytes)
      )
        .then((manifest) => {
          if (importToken !== snapshotTaskToken) {
            return manifest;
          }

          nativePreviewBundleResult = manifest;
          syncPreviewSourceFromManifest(manifest, {
            project: getProject(),
          });
          updateNativePreviewTask("full", {
            status: "ready",
            message: "整份高保真已就绪",
          });
          render();
          return manifest;
        })
        .catch((error) => {
          console.warn("Native preview generation unavailable, falling back to browser visuals", error);
          if (importToken === snapshotTaskToken) {
            updateNativePreviewTask("full", {
              status: "error",
              message: error instanceof Error ? `整份高保真生成失败：${error.message}` : "整份高保真生成失败",
            });
            markProjectVisualTrackError(getProject(), error instanceof Error ? error.message : "整份高保真生成失败");
            state.previewSource = {
              engine: "browser-fallback",
              label: "浏览器近似重建",
              fidelity: "low",
              approximate: true,
              fallbackLabel: "",
              warnings: ["当前没有可用的独立渲染引擎，复杂 PPT 页面可能出现跑版。"],
            };
            render();
          }
          return null;
        });
      updateNativePreviewTask("full", {
        status: "running",
        message: "整份后台生成中",
      });
    }

    if (!usedServerSnapshots) {
      const leadIndices = Array.from({ length: Math.min(SNAPSHOT_IMPORT_LEAD_COUNT, project.slides.length) }, (_, index) => index);
      void ensureSlideSnapshots(leadIndices, {
        project,
        projectId: project.id,
        taskToken: snapshotTaskToken,
        background: true,
        renderImmediately: true,
        message: `正在准备系统原生预览（${Math.min(getSnapshotCount(project), leadIndices.length)}/${project.slides.length}）`,
        yieldEvery: 1,
      });

      void startBackgroundSnapshotGeneration(project);
    }
    clearPendingImportSelection();

    setNotice(
      usedServerSnapshots
        ? `已导入 ${project.slides.length} 页 PPT，并由服务端直出全部 1080p 页图（导出时无需重复上传）。`
        : `已导入 ${project.slides.length} 页 PPT。导入后不会自动调用 AI 润色，你可以在需要时手动点“优化当前页”或“润色整套”。`,
    );

    void nativePreviewBundlePromise?.then((manifest) => {
      if (!manifest || importToken !== snapshotTaskToken || getProject()?.id !== project.id) {
        return;
      }

      if (manifest.approximate) {
        setNotice(
          `已导入 ${project.slides.length} 页 PPT。当前仅检测到 ${manifest.engineLabel}，复杂 WPS 版式仍可能存在偏差。建议在服务端启用 LibreOffice 与 pdftoppm 直出高清页图。`,
        );
      }
    });
  } catch (error) {
    console.error(error);
    state.error = error instanceof Error ? error.message : "PPT 解析失败，请更换文件后重试。";
  } finally {
    state.busy = false;
    state.busyMessage = "";
    render();
  }
}

function buildGenerationOutput() {
  const project = getProject();
  if (!project) {
    return;
  }

  const plan = buildRenderPlan(project);
  const safeTitle = project.title.replace(/[\\/:*?"<>|]/g, "-");
  downloadTextFile(`${safeTitle}-render-plan.json`, JSON.stringify(plan, null, 2), "application/json");
  downloadTextFile(`${safeTitle}-captions.srt`, generateSrtCaptions(project), "text/plain;charset=utf-8");
  state.renderExport = {
    exportedAt: new Date().toISOString(),
    totalDurationSec: plan.totals.totalDurationSec,
    slideCount: plan.slides.length,
    fileName: `${safeTitle}-render-plan.json`,
  };
  persistDraft(project);
  setNotice("已导出渲染计划和字幕文件，服务端接入后即可提交原页视频渲染任务。");
  render();
}

async function finalizeServerVideoExport(result, project, options = {}) {
  const savedPath = result.savedPath ?? "";
  const savedFileName = result.fileName || "video.mp4";
  const sizeBytes = Number(result.sizeBytes || 0);
  const exportedMimeType = result.mimeType || "video/mp4";
  const exportMode = result.exportMode || project?.videoExportMode || "compatible";
  const downloadUrl = result.downloadUrl || buildExportDownloadUrl(savedFileName);
  const mergeStrategy = result.mergeStrategy || "copy";
  const mergeFallbackReason = result.mergeFallbackReason || "";

  const fallbackNote =
    mergeStrategy === "reencode-fallback"
      ? "（无损合并失败，已自动回退一次重编码合并）"
      : "";
  const exportNotice =
    exportMode === "fast"
      ? `视频已按快速模式合成完成${fallbackNote}：${savedFileName}`
      : `视频已按兼容模式合成完成${fallbackNote}：${savedFileName}`;

  const videoExportRecord = {
    exportedAt: new Date().toISOString(),
    fileName: savedFileName,
    mimeType: exportedMimeType,
    sizeBytes,
    savedPath,
    downloadUrl,
    exportMode,
    mergeStrategy,
    mergeFallbackReason,
  };
  state.videoExport = videoExportRecord;

  if (options.autoDownload !== false) {
    triggerExportDownload(downloadUrl, savedFileName);
  }

  await refreshExportFiles({ render: false });

  let librarySaved = false;
  if (project && getSnapshotCount(project) > 0) {
    try {
      const libraryResult = await saveCurrentProjectToLibrary({
        silentNotice: true,
        silentError: true,
        showBusy: false,
        videoExport: videoExportRecord,
        exportedAt: videoExportRecord.exportedAt,
      });
      librarySaved = Boolean(libraryResult);
    } catch (libraryError) {
      console.error(libraryError);
    }
  }

  state.renderJob = {
    status: "idle",
    phase: "idle",
    progress: 0,
    message: "",
    slideIndex: 0,
    totalSlides: 0,
    jobId: "",
    error: "",
  };
  render();
  setNotice(librarySaved ? `${exportNotice}，已触发下载并保存到已完成列表。` : `${exportNotice}，已开始下载。`);
}

async function resumePendingServerRenderJob() {
  const activeMeta = loadActiveRenderJobMeta();
  if (!activeMeta?.jobId || state.renderJob.status === "running") {
    return;
  }

  try {
    const response = await fetch(`/api/render/jobs/${encodeURIComponent(activeMeta.jobId)}`, {
      cache: "no-store",
    });
    if (!response.ok) {
      clearActiveRenderJobMeta();
      return;
    }

    const job = await response.json().catch(() => null);
    if (!job) {
      clearActiveRenderJobMeta();
      return;
    }

    const project = getProject();
    const matchedProject = project && project.id === activeMeta.projectId ? project : null;

    if (job.status === "done" && job.result) {
      clearActiveRenderJobMeta();
      await finalizeServerVideoExport(
        {
          directSaved: true,
          jobId: activeMeta.jobId,
          ...job.result,
        },
        matchedProject,
        { autoDownload: false },
      );
      return;
    }

    if (job.status === "error") {
      clearActiveRenderJobMeta();
      const message = job.error || "上次后台视频渲染任务失败，请重试。";
      state.error = message;
      state.renderJob = {
        status: "error",
        phase: "error",
        progress: Number(job.progress || 0) / 100,
        message,
        slideIndex: 0,
        totalSlides: matchedProject?.slides?.length || 0,
        jobId: activeMeta.jobId,
        error: message,
      };
      render();
      return;
    }

    if (job.status === "queued" || job.status === "running") {
      state.renderJob = {
        status: "running",
        phase: job.phase || "rendering",
        progress: Number(job.progress || 0) / 100,
        message: job.message || "已恢复后台视频渲染任务进度...",
        slideIndex: matchedProject?.slides?.length || 0,
        totalSlides: matchedProject?.slides?.length || 0,
        jobId: activeMeta.jobId,
        error: "",
      };
      render();

      const result = await pollServerRenderJob(activeMeta.jobId, {
        totalSlides: matchedProject?.slides?.length || 0,
        defaultFileName: activeMeta.fileName || "video.mp4",
        defaultExportMode: activeMeta.exportMode || "compatible",
        progressRange: [0, 1],
        onProgress(progress) {
          state.renderJob = {
            status: "running",
            phase: progress.phase ?? state.renderJob.phase,
            progress: progress.progress ?? state.renderJob.progress,
            message: progress.message ?? state.renderJob.message,
            slideIndex: progress.slideIndex ?? state.renderJob.slideIndex,
            totalSlides: progress.totalSlides ?? state.renderJob.totalSlides,
            jobId: activeMeta.jobId,
            error: "",
          };
          render();
        },
      });
      clearActiveRenderJobMeta();
      await finalizeServerVideoExport(result, matchedProject, { autoDownload: false });
    }
  } catch (error) {
    clearActiveRenderJobMeta();
    const message = error instanceof Error ? error.message : "后台视频渲染任务失败，请重试。";
    state.error = message;
    state.renderJob = {
      status: "error",
      phase: "error",
      progress: state.renderJob.progress || 0,
      message,
      slideIndex: state.renderJob.slideIndex || 0,
      totalSlides: state.renderJob.totalSlides || 0,
      jobId: activeMeta.jobId,
      error: message,
    };
    render();
  }
}

async function generateVideoFile() {
  const project = getProject();
  if (!project || state.renderJob.status === "running") {
    return;
  }

  if (getSnapshotCount(project) === 0) {
    state.error = "当前草稿没有可用的 PPT 原页快照，请重新导入源文件后再生成视频。";
    render();
    return;
  }

  stopPreview(false);
  state.error = "";
  state.renderJob = {
    status: "running",
    phase: "tts",
    progress: 0,
    message: "正在准备旁白音频和服务端渲染任务...",
    slideIndex: 0,
    totalSlides: project.slides.length,
    jobId: "",
    error: "",
  };
  render();

  let lastUiCommit = 0;
  let lastPhase = "";
  let lastSlideIndex = -1;

  try {
    if (!hasAllSlideSnapshots(project)) {
      const missingIndices = getMissingSnapshotIndices(project);
      if (missingIndices.length > 0) {
        if (snapshotBackgroundPromise) {
          await snapshotBackgroundPromise.catch(() => undefined);
        }

        const remainingIndices = getMissingSnapshotIndices(project);
        if (remainingIndices.length > 0) {
          state.renderJob = {
            status: "running",
            phase: "visuals",
            progress: getSnapshotCount(project) / Math.max(project.slides.length, 1),
            message: `正在补齐原页快照（${getSnapshotCount(project)}/${project.slides.length}）...`,
            slideIndex: getSnapshotCount(project),
            totalSlides: project.slides.length,
            jobId: "",
            error: "",
          };
          render();

          await ensureSlideSnapshots(remainingIndices, {
            project,
            projectId: project.id,
            taskToken: snapshotTaskToken,
            background: false,
            renderImmediately: false,
            yieldEvery: SNAPSHOT_BACKGROUND_BATCH_SIZE,
          });
        }
      }
    }

    if (!hasAllSlideSnapshots(project)) {
      throw new Error("还有部分原页快照未准备完成，请稍等后台生成结束后再导出视频。");
    }

    const result = await renderProjectToVideo(
      {
        ...project,
        slideSnapshots: state.slideSnapshots,
      },
      {
        onJobCreated(job) {
          saveActiveRenderJobMeta({
            jobId: job.jobId,
            projectId: project.id,
            fileName: `${project.title}.mp4`,
            exportMode: project.videoExportMode || "compatible",
          });
        },
        onProgress(progress) {
          const now = performance.now();
          state.renderJob = {
            status: "running",
            phase: progress.phase ?? state.renderJob.phase,
            progress: progress.progress ?? state.renderJob.progress,
            message: progress.message ?? state.renderJob.message,
            slideIndex: progress.slideIndex ?? state.renderJob.slideIndex,
            totalSlides: progress.totalSlides ?? state.renderJob.totalSlides,
            jobId: progress.jobId ?? state.renderJob.jobId,
            error: "",
          };

          if (
            now - lastUiCommit > 220 ||
            progress.phase !== lastPhase ||
            progress.slideIndex !== lastSlideIndex ||
            (progress.progress ?? 0) >= 1
          ) {
            lastUiCommit = now;
            lastPhase = progress.phase ?? lastPhase;
            lastSlideIndex = progress.slideIndex ?? lastSlideIndex;
            render();
          }
        },
      },
    );

    clearActiveRenderJobMeta();
    await finalizeServerVideoExport(result, project, { autoDownload: true });
  } catch (error) {
    console.error(error);
    clearActiveRenderJobMeta();
    const errorMessage = error instanceof Error ? error.message : "服务端视频渲染失败，请重试。";
    state.error = errorMessage;
    state.renderJob = {
      status: "error",
      phase: "error",
      progress: state.renderJob.progress || 0,
      message: errorMessage,
      slideIndex: state.renderJob.slideIndex || 0,
      totalSlides: project.slides.length,
      jobId: state.renderJob.jobId || "",
      error: errorMessage,
    };
    render();
  }
}

function handleDroppedSourceFiles(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) {
    return;
  }

  const hasPptx = files.some((file) => /\.pptx$/i.test(file.name));

  if (!hasPptx) {
    state.error = "请拖入 .pptx 文件。";
    render();
    return;
  }

  queueImportFiles(files);
  if (pendingImportPptxFile) {
    void importSelectedSources();
  }
}

function getProjectMetrics(project) {
  const totalDuration = project.slides.reduce((sum, slide) => sum + slide.durationSec, 0);

  return {
    totalDuration,
    voiceName: getEffectiveVoiceSummary(project),
  };
}

async function refreshRenderQueue(options = {}) {
  const silent = options.silent === true;
  if (!silent) {
    state.renderQueue.loading = true;
    state.renderQueue.error = "";
    render();
  }

  try {
    const prevJobs = state.renderQueue.jobs;
    const prevActiveCount = prevJobs.filter((j) => j.status === "queued" || j.status === "running").length;
    const jobs = await listServerRenderJobs();
    state.renderQueue.jobs = jobs;
    state.renderQueue.loading = false;
    state.renderQueue.error = "";

    const activeCount = jobs.filter((j) => j.status === "queued" || j.status === "running").length;
    if (prevActiveCount > 0 && activeCount < prevActiveCount) {
      void refreshExportFiles({ silent: true });
      void refreshCompletedLibrary({ silent: true });
    }

    if (activeCount > 0) {
      if (renderQueuePollTimerId === null) {
        renderQueuePollTimerId = window.setInterval(() => {
          void refreshRenderQueue({ silent: true });
        }, 2000);
      }
    } else if (renderQueuePollTimerId !== null) {
      window.clearInterval(renderQueuePollTimerId);
      renderQueuePollTimerId = null;
    }
    render();
  } catch (error) {
    state.renderQueue.loading = false;
    state.renderQueue.error = error instanceof Error ? error.message : "渲染队列状态读取失败。";
    if (!silent) {
      render();
    }
  }
}

function toggleLibraryBatchSelection(projectId, checked) {
  const id = String(projectId || "").trim();
  if (!id) return;
  const selected = new Set(state.library.selectedIds || []);
  if (checked) {
    selected.add(id);
  } else {
    selected.delete(id);
  }
  state.library.selectedIds = Array.from(selected);
  render();
}

function toggleSelectAllLibraryProjects() {
  const allIds = state.library.items.map((item) => item.id).filter(Boolean);
  const selected = new Set(state.library.selectedIds || []);
  const allSelected = allIds.length > 0 && allIds.every((id) => selected.has(id));
  state.library.selectedIds = allSelected ? [] : allIds;
  render();
}

async function startBatchVideoGeneration() {
  const availableIds = new Set(state.library.items.map((item) => item.id));
  const targetIds = (state.library.selectedIds || []).filter((id) => availableIds.has(id));
  if (targetIds.length === 0) {
    setNotice("请先在项目库中勾选至少一个项目。");
    return;
  }

  state.library.batchSubmitting = true;
  state.error = "";
  render();

  try {
    const { submitted, failed } = await submitBatchProjectRenderJobs(targetIds);
    state.library.selectedIds = [];
    await refreshRenderQueue({ silent: true });
    if (failed.length > 0) {
      state.error = `部分项目提交失败（${failed.length} 项）：${failed.map((f) => `${f.projectId}: ${f.error}`).join("；")}`;
    }
    if (submitted.length > 0) {
      setNotice(`已提交 ${submitted.length} 个项目进入服务端渲染队列，将按顺序自动串行合成。`);
    }
  } catch (error) {
    state.error = error instanceof Error ? error.message : "批量提交渲染任务失败。";
  } finally {
    state.library.batchSubmitting = false;
    render();
  }
}

function renderRenderQueueCard() {
  const jobs = state.renderQueue.jobs || [];
  if (jobs.length === 0 && !state.renderQueue.loading && !state.renderQueue.error) {
    return "";
  }

  const statusMeta = {
    queued: { label: "排队中", cls: "queue-badge-queued" },
    running: { label: "合成中", cls: "queue-badge-running" },
    done: { label: "已完成", cls: "queue-badge-done" },
    error: { label: "失败", cls: "queue-badge-error" },
  };

  const bodyMarkup = state.renderQueue.loading
    ? `<p>正在读取渲染任务队列...</p>`
    : state.renderQueue.error
      ? `<p>${escapeHtml(state.renderQueue.error)}</p>`
      : `
        <div class="library-list">
          ${jobs
            .slice(0, 12)
            .map((job) => {
              const meta = statusMeta[job.status] || { label: job.status || "未知", cls: "" };
              const badgeText =
                job.status === "queued" && Number(job.queuePosition) > 0
                  ? `${meta.label} #${job.queuePosition}`
                  : meta.label;
              const pct = Math.max(0, Math.min(100, Math.round(Number(job.progress || 0))));
              const downloadUrl =
                job.status === "done" && job.result?.fileName
                  ? job.result.downloadUrl || buildExportDownloadUrl(job.result.fileName)
                  : "";
              return `
                <article class="library-item queue-job-item">
                  <div class="library-item-head">
                    <strong>${escapeHtml(job.title || job.fileName || job.projectId || job.jobId.slice(0, 8))}</strong>
                    <span class="library-badge ${meta.cls}">${escapeHtml(badgeText)} · ${pct}%</span>
                  </div>
                  <p class="library-item-meta">${escapeHtml(job.error || job.message || "等待处理")}</p>
                  <div class="playback-track playback-track-compact">
                    <div class="playback-fill" style="width:${pct}%"></div>
                  </div>
                  ${
                    downloadUrl
                      ? `<div class="library-item-actions"><a class="mini-button mini-button-accent export-download-link" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(job.result.fileName)}">下载 MP4</a></div>`
                      : ""
                  }
                </article>
              `;
            })
            .join("")}
        </div>
      `;

  return `
    <div class="status-card library-card render-queue-card">
      <div class="panel-head is-tight">
        <div>
          <p class="section-label">渲染队列状态</p>
          <strong>串行队列任务与实时进度</strong>
        </div>
        <button class="mini-button" type="button" data-action="refresh-render-queue">刷新</button>
      </div>
      ${bodyMarkup}
    </div>
  `;
}

function renderExportFilesCard() {
  const items = state.exports.items;

  const bodyMarkup = state.exports.loading
    ? `<p>正在读取服务端历史成品列表...</p>`
    : state.exports.error
      ? `<p>${escapeHtml(state.exports.error)}</p>`
      : items.length === 0
        ? `<p>成品目录里还没有可下载的视频文件。点击「生成视频」后会自动出现在这里。</p>`
        : `
          <div class="library-list">
            ${items
              .map((item) => {
                const modifiedLabel = item.modifiedAt ? new Date(item.modifiedAt).toLocaleString("zh-CN") : "未知时间";
                const downloadUrl = item.downloadUrl || buildExportDownloadUrl(item.fileName);
                return `
                  <article class="library-item">
                    <div class="library-item-head">
                      <strong class="export-file-name">${escapeHtml(item.fileName)}</strong>
                    </div>
                    <p class="library-item-meta">${escapeHtml(formatFileSize(item.sizeBytes))} · ${escapeHtml(modifiedLabel)}</p>
                    <div class="library-item-actions">
                      <a class="mini-button mini-button-accent export-download-link" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(item.fileName)}">下载 MP4</a>
                    </div>
                  </article>
                `;
              })
              .join("")}
          </div>
        `;

  return `
    <div class="status-card library-card export-files-card">
      <div class="panel-head is-tight">
        <div>
          <p class="section-label">历史成品视频</p>
          <strong>直接下载已导出 MP4</strong>
        </div>
        <button class="mini-button" type="button" data-action="refresh-exports">刷新</button>
      </div>
      <p>所有在服务端合成完成的视频都会保存在成品目录，可随时直接下载或断点续传。</p>
      ${bodyMarkup}
    </div>
  `;
}

function renderCompletedLibrary(currentProject = getProject()) {
  const supportsLibrary = supportsProjectLibrary();
  const items = state.library.items;
  const currentLibraryId = currentProject?.libraryEntryId || "";
  const availableExportNames = new Set(state.exports.items.map((item) => item.fileName));
  const selectedIdSet = new Set(state.library.selectedIds || []);
  const selectedCount = items.filter((item) => selectedIdSet.has(item.id)).length;
  const allSelected = items.length > 0 && selectedCount === items.length;

  const batchBarMarkup =
    items.length > 0
      ? `
        <div class="library-batch-bar">
          <button class="mini-button" type="button" data-action="toggle-select-all-library">${
            allSelected ? "取消全选" : "全选"
          }</button>
          <button class="mini-button mini-button-accent" type="button" data-action="batch-generate-videos" ${
            selectedCount === 0 || state.library.batchSubmitting ? "disabled" : ""
          }>${
            state.library.batchSubmitting
              ? "正在提交队列..."
              : `批量生成视频${selectedCount > 0 ? ` (${selectedCount})` : ""}`
          }</button>
        </div>
      `
      : "";

  const bodyMarkup = !supportsLibrary
    ? `<p>当前浏览器不支持本地已完成列表。</p>`
    : state.library.loading
      ? `<p>正在读取已完成列表...</p>`
      : state.library.error
        ? `<p>${escapeHtml(state.library.error)}</p>`
        : items.length === 0
          ? `<p>还没有已完成项目。生成视频成功后会自动收录到这里，后续可直接打开微调。</p>`
          : `
            ${batchBarMarkup}
            <div class="library-list">
              ${items
                .map((item) => {
                  const isCurrent = item.id === currentLibraryId;
                  const isChecked = selectedIdSet.has(item.id);
                  const savedAtLabel = item.savedAt ? new Date(item.savedAt).toLocaleString("zh-CN") : "未知时间";
                  const canDownloadVideo = Boolean(item.videoFileName) && (availableExportNames.size === 0 || availableExportNames.has(item.videoFileName));
                  const downloadUrl = item.videoFileName ? buildExportDownloadUrl(item.videoFileName) : "";
                  return `
                    <article class="library-item ${isCurrent ? "is-current" : ""} ${isChecked ? "is-selected" : ""}">
                      <div class="library-item-head">
                        <label class="library-select-label">
                          <input type="checkbox" ${isChecked ? "checked" : ""} data-library-select="${escapeHtml(item.id)}" />
                          <strong>${escapeHtml(item.displayTitle || item.title)}</strong>
                        </label>
                        ${isCurrent ? `<span class="library-badge">当前</span>` : ""}
                      </div>
                      <p class="library-item-meta">${item.slideCount} 页 · ${formatDuration(item.totalDurationSec)} · ${escapeHtml(
                        getEffectiveVoiceSummary(item),
                      )}</p>
                      <p class="library-item-meta">最近保存 ${escapeHtml(savedAtLabel)}${
                        item.videoFileName ? ` · ${escapeHtml(item.videoFileName)}` : ""
                      }</p>
                      <div class="library-item-actions">
                        <button class="mini-button" type="button" data-action="open-library-item" data-library-id="${item.id}">打开</button>
                        ${
                          canDownloadVideo
                            ? `<a class="mini-button mini-button-accent export-download-link" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(item.videoFileName)}">下载 MP4</a>`
                            : ""
                        }
                        <button class="mini-button" type="button" data-action="delete-library-item" data-library-id="${item.id}">删除</button>
                      </div>
                    </article>
                  `;
                })
                .join("")}
            </div>
          `;

  return `
    <div class="status-card library-card">
      <div class="panel-head is-tight">
        <div>
          <p class="section-label">已完成列表</p>
          <strong>免上传继续微调</strong>
        </div>
        ${
          currentProject
            ? `<button class="mini-button" type="button" data-action="save-library-item">${
                currentProject.libraryEntryId ? "更新当前" : "加入列表"
              }</button>`
            : ""
        }
      </div>
      <p>生成完成的 PPT 会自动保存到这里；后续需要改讲稿、换声音或重新导出时，可以直接从列表打开。</p>
      ${bodyMarkup}
    </div>
  `;
}

function renderImportSelectionCard(options = {}) {
  const compact = options.compact === true;
  const pptxName = state.importSelection.pptxName;
  const ready = Boolean(pptxName);
  const wrapperClass = compact ? "status-card import-card import-card-compact" : "import-card import-card-hero";

  return `
    <div class="${wrapperClass}">
      <div class="panel-head is-tight">
        <div>
          <p class="section-label">导入 PPTX</p>
          <strong>选择 .pptx 课件开始制作</strong>
        </div>
        ${
          pptxName
            ? `<button class="mini-button" type="button" data-action="clear-import-selection">清空选择</button>`
            : ""
        }
      </div>
      <div class="import-action-row">
        <button class="ghost-button import-select-button" type="button" data-action="open-ppt-upload">导入 PPT</button>
      </div>
      <p>${compact ? "选择新的 .pptx 课件后，将自动解析讲稿并由服务端直出 1080p 原页画面。" : "上传或拖入 .pptx 课件，系统会自动提取每页讲稿素材并由服务端直出 1080p 高清原页画面。"}
      </p>
      <div class="import-card-grid">
        <div class="upload-card ${compact ? "" : "is-large"}" data-action="open-ppt-upload">
          <span class="upload-icon">${compact ? "PPTX" : "01"}</span>
          <strong>${pptxName ? "替换 PPTX 文件" : "选择 .pptx 文件"}</strong>
          <span>${pptxName ? escapeHtml(pptxName) : "用于提取标题、正文、备注，并生成原页高清画面。"}</span>
        </div>
      </div>
      <div class="import-selection-meta">
        <span>${pptxName ? `已选择：${escapeHtml(pptxName)}` : "尚未选择 .pptx 文件（支持直接拖拽到页面）"}</span>
      </div>
      <div class="import-selection-actions">
        <button class="primary-button" type="button" data-action="start-import" ${ready ? "" : "disabled"}>
          导入 PPTX
        </button>
      </div>
    </div>
  `;
}

function renderTopbar(project) {
  const settingsDisabled = state.busy || state.renderJob.status === "running" ? "disabled" : "";

  if (!project) {
    return `
      <header class="topbar topbar-empty">
        <div class="topbar-brand">
          <span class="topbar-app-name">PPT 转视频工作台</span>
          <span class="topbar-sep" aria-hidden="true">/</span>
          <span class="topbar-project-title is-placeholder">未打开项目</span>
        </div>
        <div class="topbar-actions">
          <button class="ghost-button topbar-btn" type="button" data-action="api-settings" ${settingsDisabled}>API 与字体设置</button>
        </div>
      </header>
    `;
  }

  const metrics = getProjectMetrics(project);
  const visualTrackLabel = getVisualTrackLabel(project);

  return `
    <header class="topbar">
      <div class="topbar-brand">
        <span class="topbar-app-name">PPT 转视频工作台</span>
        <span class="topbar-sep" aria-hidden="true">/</span>
        <h1 class="topbar-project-title" title="${escapeHtml(project.displayTitle)}">${escapeHtml(project.displayTitle)}</h1>
      </div>
      <div class="topbar-metrics" aria-label="项目关键指标">
        <span class="metric-chip" title="页数：${project.slides.length} 页">
          <span class="metric-chip-label">页数</span>
          <strong>${project.slides.length} 页</strong>
        </span>
        <span class="metric-chip" title="预计总时长：${formatDuration(metrics.totalDuration)}">
          <span class="metric-chip-label">时长</span>
          <strong>${formatDuration(metrics.totalDuration)}</strong>
        </span>
        <span class="metric-chip metric-chip-truncate" title="声音：${escapeHtml(metrics.voiceName)}">
          <span class="metric-chip-label">声音</span>
          <strong>${escapeHtml(metrics.voiceName)}</strong>
        </span>
        <span class="metric-chip metric-chip-truncate" title="画面提取：${escapeHtml(visualTrackLabel)}">
          <span class="metric-chip-label">画面</span>
          <strong>${escapeHtml(visualTrackLabel)}</strong>
        </span>
      </div>
      <div class="topbar-actions">
        <button class="ghost-button topbar-btn" type="button" data-action="api-settings" ${settingsDisabled}>API 与字体设置</button>
        <button class="ghost-button topbar-btn" type="button" data-action="save-draft">保存草稿</button>
        <button class="ghost-button topbar-btn" type="button" data-action="save-library-item">${
          project.libraryEntryId ? "更新已完成" : "加入已完成"
        }</button>
        <button class="ghost-button topbar-btn" type="button" data-action="export-plan">导出方案</button>
      </div>
    </header>
  `;
}

function getPrimaryActionState() {
  const isRendering = state.renderJob.status === "running";
  const isBusy = Boolean(state.busy);
  const progressPct = Math.round((state.renderJob.progress || 0) * 100);
  const generateLabel = isRendering
    ? progressPct > 0
      ? `渲染中 ${progressPct}%`
      : "渲染中..."
    : "生成视频";
  const disabledAttr = isRendering || isBusy ? "disabled" : "";
  return {
    isRendering,
    isBusy,
    generateLabel,
    generateDisabledAttr: disabledAttr,
    saveDraftDisabledAttr: disabledAttr,
  };
}

function renderMobileActionBar(project) {
  if (!project) {
    return "";
  }
  const { generateLabel, generateDisabledAttr, saveDraftDisabledAttr } = getPrimaryActionState();
  return `
    <div class="mobile-action-bar" role="region" aria-label="快捷操作栏">
      <button class="ghost-button mobile-action-secondary" type="button" data-action="save-draft" ${saveDraftDisabledAttr}>保存草稿</button>
      <button class="primary-button mobile-action-primary" type="button" data-action="generate-video" ${generateDisabledAttr}>${generateLabel}</button>
    </div>
  `;
}

function renderEmptyState() {
  const fontAssetSummary = state.renderEngine.fontAssets?.bundledAvailable
    ? `内置字体包已就绪，当前检测到 ${state.renderEngine.fontAssets.fontFiles} 个字体文件。`
    : "当前还没有内置字体包，遇到 WPS 专用字体时仍可能出现换字重排。";
  const renderEngineSummary = state.renderEngine.loading
    ? "正在检查独立渲染内核..."
    : state.renderEngine.available
      ? `${state.renderEngine.sourceLabel} 已就绪，当前会优先使用 ${state.renderEngine.preferredEngineLabel}。`
      : "当前未接入独立渲染内核，复杂 WPS 页面仍可能在兼容预览下产生偏移。";

  return `
    <section class="empty-layout">
      <section class="hero-card">
        <div class="hero-copy">
          <p class="eyebrow">PPT To Video Studio</p>
          <h1>直接使用 PPT 原页画面，补上讲稿、配音和字幕后生成视频。</h1>
          <p class="hero-text">
            这一版先把上传、解析、逐页口播稿、原页快照预览和视频导出打通。
            页面不再叠加数字人，生成结果会尽量保留 PPT 的原始视觉内容。
          </p>
        </div>
        ${renderImportSelectionCard()}
        <div class="hero-grid">
          <article class="feature-card">
            <span>02</span>
            <h2>逐页文稿编辑</h2>
            <p>每页都能单独改口播稿、时长、字幕和视觉提示。</p>
          </article>
          <article class="feature-card">
            <span>03</span>
            <h2>视频渲染计划</h2>
            <p>导出 JSON 渲染任务与 SRT 字幕，方便后端接入 FFmpeg 或云渲染队列。</p>
          </article>
          <article class="feature-card">
            <span>04</span>
            <h2>原页直出链路</h2>
            <p>${escapeHtml(renderEngineSummary)}</p>
          </article>
          <article class="feature-card">
            <span>05</span>
            <h2>字体兼容</h2>
            <p>${escapeHtml(fontAssetSummary)}</p>
          </article>
        </div>
      </section>
      <section class="output-section output-section-empty">
        <div class="output-grid">
          ${renderRenderQueueCard()}
          ${renderExportFilesCard()}
          ${renderCompletedLibrary(null)}
        </div>
      </section>
    </section>
  `;
}

function renderApp() {
  const project = getProject();

  if (!project) {
    return renderEmptyState();
  }

  const selectedSlide = getSelectedSlide(project);
  const previewSlide = getPreviewSlide(project);
  const previewSnapshot = state.slideSnapshots[getPreviewIndex(project)] ?? null;
  const primaryActions = getPrimaryActionState();
  const isPreviewing = state.preview.mode !== "idle";
  const isRenderingVideo = primaryActions.isRendering;
  const isRenderError = state.renderJob.status === "error";
  const snapshotCount = getSnapshotCount(project);
  const activePreviewDuration = isPreviewing ? getPreviewDurationSec(previewSlide) : previewSlide.durationSec;
  const previewStatusLabel =
    state.preview.mode === "global"
      ? "全局播放中"
      : state.preview.mode === "audio"
        ? "语音试听中"
        : state.preview.mode === "slide"
          ? "当前页预览中"
          : "待播放";

  const snapshotStatusMarkup =
    state.snapshotJob.status !== "idle" || snapshotCount < project.slides.length
      ? `
          <div class="status-card">
            <div>
              <p class="section-label">原页快照</p>
              <strong>${
                state.snapshotJob.status === "error"
                  ? "后台生成失败"
                  : snapshotCount >= project.slides.length
                    ? "原页快照已全部就绪"
                    : "后台持续生成中"
              }</strong>
            </div>
            <p>${
              state.snapshotJob.message ||
              `当前已准备 ${snapshotCount}/${project.slides.length} 页，导入完成后可先编辑，剩余页面会在后台继续补齐。`
            }</p>
            ${
              state.previewSource.label
                ? `<p>预览引擎：${escapeHtml(state.previewSource.label)}${
                    state.previewSource.approximate ? "，当前属于兼容预览，复杂页仍可能轻微偏移。" : "，当前属于真实渲染页图。"
                  }</p>`
                : ""
            }
            ${
              state.previewSource.warnings?.length
                ? `<p>${escapeHtml(state.previewSource.warnings[0])}</p>`
                : ""
            }
            ${renderNativePreviewTaskMarkup()}
            <div class="playback-track playback-track-compact">
              <div class="playback-fill" style="width:${Math.round((snapshotCount / Math.max(project.slides.length, 1)) * 100)}%"></div>
            </div>
          </div>
        `
      : "";

  const slidesMarkup = project.slides
    .map((slide, index) => {
      const isSelected = index === state.selectedSlideIndex;
      const snapshot = state.slideSnapshots[index] ?? null;
      const slideNum = String(slide.index).padStart(2, "0");
      const thumbMarkup = snapshot?.url
        ? `<span class="slide-thumb"><img class="slide-thumb-img" src="${snapshot.url}" alt="${escapeHtml(slide.title)}" loading="lazy" /><span class="slide-index">${slideNum}</span></span>`
        : `<span class="slide-thumb slide-thumb-placeholder"><span class="slide-index">${slideNum}</span><span class="slide-thumb-fallback">${escapeHtml(slide.title)}</span></span>`;
      return `
        <button class="slide-card ${isSelected ? "is-selected" : ""}" type="button" data-action="select-slide" data-index="${index}">
          ${thumbMarkup}
          <span class="slide-card-body">
            <span class="slide-title" title="${escapeHtml(slide.title)}">${escapeHtml(slide.title)}</span>
            <span class="slide-meta-row">
              <span class="slide-meta">${slide.sceneLabel} · ${formatDuration(slide.durationSec)}</span>
              <span class="slide-audit slide-audit-${getNarrationReviewTone(slide)}">${escapeHtml(getNarrationReviewLabel(slide))}</span>
            </span>
          </span>
        </button>
      `;
    })
    .join("");

  const effectiveTtsProvider = getEffectiveTtsProvider(project);
  const azureAvailable = isAzureTtsConfiguredInSettings();
  const customConfigured = Boolean(String(state.aiSettings?.customTtsBaseUrl || "").trim());
  const globalTtsProviderLabel = getTtsProviderDisplayLabel(getGlobalDefaultTtsProvider());
  const ttsProviderOptions = TTS_PROVIDER_OPTIONS.filter(
    (option) => option.id !== "custom" || customConfigured || String(project.ttsProvider || "") === "custom",
  )
    .map((option) => {
      const isAzureDisabled = option.id === "azure" && !azureAvailable;
      const label =
        option.id === ""
          ? `跟随全局设置（当前：${globalTtsProviderLabel}）`
          : isAzureDisabled
            ? "Azure Speech（未填 Key 或区域，请在 API 设置中配置）"
            : option.name;
      const selected = String(project.ttsProvider || "") === option.id && !isAzureDisabled;
      return `
        <option value="${option.id}" ${selected ? "selected" : ""} ${isAzureDisabled ? "disabled" : ""}>
          ${escapeHtml(label)}
        </option>
      `;
    })
    .join("");

  const edgeVoiceOptions = [
    `<option value="" ${!project.edgeVoice ? "selected" : ""}>跟随全局音色（${escapeHtml(getEdgeVoiceDisplayLabel(""))}）</option>`,
    ...EDGE_TTS_VOICES.map(
      (voice) => `
        <option value="${voice.id}" ${String(project.edgeVoice || "") === voice.id ? "selected" : ""}>
          ${escapeHtml(voice.name)} (${voice.id})
        </option>
      `,
    ),
  ].join("");

  const narrationTemplateOptions = NARRATION_TEMPLATES.map(
    (item) => `
      <option value="${item.id}" ${(project.narrationTemplate || "training") === item.id ? "selected" : ""}>
        ${escapeHtml(item.name)}
      </option>
    `,
  ).join("");
  const activeNarrationTemplate =
    NARRATION_TEMPLATES.find((item) => item.id === (project.narrationTemplate || "training")) || NARRATION_TEMPLATES[0];

  const narrationLengthOptions = NARRATION_LENGTH_OPTIONS.map(
    (item) => `
      <option value="${item.id}" ${(project.narrationLength || "standard") === item.id ? "selected" : ""}>
        ${escapeHtml(item.name)}
      </option>
    `,
  ).join("");

  const captionOptions = CAPTION_PRESETS.map(
    (preset) => `
      <option value="${preset.id}" ${project.captionStyleId === preset.id ? "selected" : ""}>
        ${preset.name}
      </option>
    `,
  ).join("");

  const exportModeOptions = VIDEO_EXPORT_MODES.map(
    (mode) => `
      <option value="${mode.id}" ${project.videoExportMode === mode.id ? "selected" : ""}>
        ${mode.name}
      </option>
    `,
  ).join("");
  const activeExportMode = VIDEO_EXPORT_MODES.find((mode) => mode.id === project.videoExportMode) || VIDEO_EXPORT_MODES[0];

  const transitionOptions = TRANSITION_OPTIONS.map(
    (item) => `
      <option value="${item.id}" ${(project.transition || "fade") === item.id ? "selected" : ""}>
        ${item.name}
      </option>
    `,
  ).join("");
  const activeTransition = TRANSITION_OPTIONS.find((item) => item.id === (project.transition || "fade")) || TRANSITION_OPTIONS[0];
  const bgmVolumePercent = Math.round(Number(project.bgmVolume ?? 0.12) * 100);

  const renderProgressMarkup = isRenderingVideo
    ? `
      <div class="status-card status-card-render">
        <div>
          <p class="section-label">视频导出进度</p>
          <strong>${escapeHtml(state.renderJob.message || "正在准备视频导出...")}</strong>
        </div>
        <p>${state.renderJob.slideIndex > 0 ? `第 ${state.renderJob.slideIndex}/${state.renderJob.totalSlides} 页` : "正在准备资源"} · ${Math.round((state.renderJob.progress || 0) * 100)}%</p>
        <div class="playback-track playback-track-compact">
          <div class="playback-fill" style="width:${Math.round((state.renderJob.progress || 0) * 100)}%"></div>
        </div>
        <p class="render-job-hint">渲染任务已在服务端后台运行，关闭网页后仍会继续完成。</p>
      </div>
    `
    : isRenderError
      ? `
        <div class="status-card status-card-error">
          <div>
            <p class="section-label">视频导出失败</p>
            <strong>服务端 FFmpeg 合成未完成</strong>
          </div>
          <p>${escapeHtml(state.renderJob.error || state.renderJob.message || "视频渲染失败，请检查配置或稍后重试。")}</p>
          <div class="export-card-actions">
            <button class="primary-button" type="button" data-action="generate-video">重试生成视频</button>
          </div>
        </div>
      `
      : `
        <div class="status-card">
          <div>
            <p class="section-label">服务端视频导出</p>
            <strong>服务端 FFmpeg 异步合成 1080p MP4</strong>
          </div>
          <p>${
            snapshotCount > 0
              ? `${activeExportMode.description} 当前为 1080p / 12fps / MP4，合成后自动提供浏览器下载。`
              : "请重新导入源文件后生成原页快照。"
          }</p>
        </div>
      `;

  const videoExportDownloadUrl = state.videoExport
    ? state.videoExport.downloadUrl || buildExportDownloadUrl(state.videoExport.fileName)
    : "";
  const mergeStrategyLabelMap = {
    copy: "无损合并 (-c copy)",
    xfade: "xfade 转场合并",
    "bgm-mix": "BGM 混音合并",
    "xfade+bgm-mix": "xfade + BGM 混音合并",
    "reencode-fallback": "合并回退重编码",
  };
  const mergeStrategyLabel = state.videoExport?.mergeStrategy
    ? mergeStrategyLabelMap[state.videoExport.mergeStrategy] || state.videoExport.mergeStrategy
    : "";
  const videoExportMarkup = state.videoExport
    ? `
      <div class="status-card">
        <div>
          <p class="section-label">最近一次视频导出</p>
          <strong class="export-file-name">${escapeHtml(state.videoExport.fileName)}</strong>
        </div>
        <p>${escapeHtml(state.videoExport.mimeType)} · ${escapeHtml(formatFileSize(state.videoExport.sizeBytes))}${
          state.videoExport.savedPath ? ` · 已保存到 ${escapeHtml(state.videoExport.savedPath)}` : ""
        } · ${escapeHtml(getVideoExportModeLabel(state.videoExport.exportMode))}${
          mergeStrategyLabel ? ` · ${escapeHtml(mergeStrategyLabel)}` : ""
        } · ${new Date(state.videoExport.exportedAt).toLocaleString("zh-CN")}</p>
        <div class="export-card-actions">
          <a class="primary-button export-download-link" href="${escapeHtml(videoExportDownloadUrl)}" download="${escapeHtml(state.videoExport.fileName)}">下载 MP4</a>
        </div>
      </div>
    `
    : "";

  const exportMarkup = state.renderExport
    ? `
      <div class="status-card">
        <div>
          <p class="section-label">最近一次方案导出</p>
          <strong>${escapeHtml(state.renderExport.fileName)}</strong>
        </div>
        <p>${formatDuration(state.renderExport.totalDurationSec)} · ${state.renderExport.slideCount} 页 · ${new Date(
          state.renderExport.exportedAt,
        ).toLocaleString("zh-CN")}</p>
      </div>
    `
    : `
      <div class="status-card">
        <div>
          <p class="section-label">生成说明</p>
          <strong>当前同时支持方案导出和本地 MP4 视频导出</strong>
        </div>
        <p>如果需要 MP4、队列渲染或云端转码，可以在下一步把同一份方案文件接入服务端。</p>
      </div>
    `;

  const dualTrackMarkup = renderTrackOverviewCard(project);

  return `
    <section class="studio-layout">
      <aside class="panel panel-left">
        <div class="panel-head is-tight panel-left-head">
          <div class="panel-head-title">
            <p class="section-label">幻灯片 · ${project.slides.length} 页</p>
            <strong title="${escapeHtml(project.title)}">${escapeHtml(project.title)}</strong>
          </div>
          <button class="mini-button" type="button" data-action="reset-studio">清空</button>
        </div>
        <div class="slide-list">${slidesMarkup}</div>
      </aside>

      <main class="panel panel-main">
        <div class="panel-head is-tight panel-main-head">
          <div class="panel-head-inline">
            <p class="section-label">画面预览</p>
            <span class="stage-slide-counter">第 ${previewSlide.index} / ${project.slides.length} 页</span>
          </div>
          <div class="preview-actions">
            <button class="ghost-button" type="button" data-action="preview-slide">${
              state.preview.mode === "slide" ? "当前页播放中..." : "预览当前页"
            }</button>
            <button class="primary-button" type="button" data-action="preview-global">${
              state.preview.mode === "global" ? "播放中..." : "全局预览"
            }</button>
            ${isPreviewing ? `<button class="ghost-button" type="button" data-action="stop-preview">停止播放</button>` : ""}
          </div>
        </div>

        <div class="stage-card stage-card-image">
          <div class="stage-frame">
            ${
              previewSnapshot
                ? `<img class="stage-slide-image" src="${previewSnapshot.url}" alt="${escapeHtml(previewSlide.title)}" />`
                : `
                  <div class="stage-placeholder">
                    <p class="stage-eyebrow">${sourcePptxBytes ? "原页快照生成中" : "原页快照不可用"}</p>
                    <h2>${escapeHtml(previewSlide.title)}</h2>
                    <p>${
                      sourcePptxBytes
                        ? "这一页的原画面还在后台生成，先编辑讲稿即可；稍后会自动补齐。"
                        : "当前草稿来自本地缓存，请重新导入源文件以恢复 PPT 原画面预览。"
                    }</p>
                  </div>
                `
            }
            <div class="caption-bar ${project.subtitleEnabled ? "is-on" : "is-off"}" data-live-caption>
              ${
                project.subtitleEnabled
                  ? escapeHtml(getCaptionTextAtTime(previewSlide.narration, previewSlide.durationSec, 0) || "字幕在此显示")
                  : "字幕已关闭"
              }
            </div>
          </div>
        </div>

        <div class="playback-card playback-card-compact">
          <div class="playback-inline-status">
            <span class="section-label">预览状态</span>
            <strong>${previewStatusLabel}</strong>
          </div>
          <div class="playback-track">
            <div class="playback-fill" data-preview-progress></div>
          </div>
          <p class="playback-inline-meta">${escapeHtml(getEffectiveVoiceSummary(project))} · ${formatDuration(activePreviewDuration)}</p>
        </div>

        <div class="script-card">
          <div class="panel-head is-tight">
            <div class="panel-head-title">
              <p class="section-label">口播稿</p>
              <strong title="${escapeHtml(selectedSlide.title)}">${escapeHtml(selectedSlide.title)}</strong>
            </div>
            <div class="script-actions">
              <button class="mini-button" type="button" data-action="play-slide-audio">${
                state.preview.mode === "audio" ? "停止试听" : "试听语音"
              }</button>
              <button class="mini-button" type="button" data-action="optimize-script">优化当前页</button>
              <button class="mini-button" type="button" data-action="optimize-all-scripts">润色整套</button>
              <button class="mini-button mini-button-accent" type="button" data-action="save-script">保存当前页</button>
            </div>
          </div>
          <div class="script-status-bar">
            <span class="script-status-pill script-status-pill-${getNarrationReviewTone(selectedSlide)}">${escapeHtml(getNarrationReviewLabel(selectedSlide))}</span>
            <span>来源：${escapeHtml(getNarrationProviderLabel(selectedSlide))}</span>
            <span>${selectedSlide.narrationLocked ? "已锁定，整套润色会跳过此页" : "未锁定，可被整套润色覆盖"}</span>
          </div>
          <textarea class="script-editor" data-field="narration">${escapeHtml(selectedSlide.narration)}</textarea>
          <div class="script-bottom-bar">
            <label class="field-switch field-switch-compact script-lock-switch">
              <span>人工审核后锁定当前页口播稿</span>
              <input type="checkbox" ${selectedSlide.narrationLocked ? "checked" : ""} data-slide-toggle="narrationLocked" />
            </label>
            <div class="script-footer">
              <span>字数 ${countCharacters(selectedSlide.narration)}</span>
              <span>建议时长 ${formatDuration(selectedSlide.durationSec)}</span>
              <span>${project.subtitleEnabled ? "字幕已开启" : "字幕已关闭"}</span>
              <span>${selectedSlide.narrationSavedAt ? `最近保存 ${new Date(selectedSlide.narrationSavedAt).toLocaleString("zh-CN")}` : "尚未保存"}</span>
            </div>
          </div>
        </div>
      </main>

      <aside class="panel panel-right">
        <div class="panel-head is-tight panel-right-head">
          <div>
            <p class="section-label">生成配置</p>
            <strong>声音 / 字幕 / 导出</strong>
          </div>
        </div>

        <div class="panel-right-body">
          <div class="form-grid">
            <label class="field">
              <span>项目标题</span>
              <input type="text" value="${escapeHtml(project.displayTitle)}" data-project-field="displayTitle" />
            </label>

            <label class="field">
              <span>语音引擎（项目级覆盖）</span>
              <select data-project-field="ttsProvider">${ttsProviderOptions}</select>
              <small>当前生效：${escapeHtml(getTtsProviderDisplayLabel(effectiveTtsProvider))}</small>
            </label>

            ${
              effectiveTtsProvider === "custom"
                ? `
                  <label class="field">
                    <span>自定义引擎音色 ID</span>
                    <input type="text" value="${escapeHtml(project.customTtsVoice || "")}" placeholder="留空使用全局默认（${escapeHtml(state.aiSettings?.customTtsVoice || "zf_xiaoxiao")}）" data-project-field="customTtsVoice" />
                    <small>接口地址：${escapeHtml(state.aiSettings?.customTtsBaseUrl || "未配置，请先在 API 设置中填写")}</small>
                  </label>
                `
                : `
                  <label class="field">
                    <span>${effectiveTtsProvider === "azure" ? "Azure / Edge 中文神经音色" : "Edge 中文神经音色"}</span>
                    <select data-project-field="edgeVoice">${edgeVoiceOptions}</select>
                    <small>${
                      effectiveTtsProvider === "azure"
                        ? "使用 Azure Speech 微软官方接口；切回 Edge 免费时自动保留同名音色，异常时自动重试并兜底。"
                        : "使用微软 Edge 免费神经语音，无需 API Key；在 API 设置填入 Azure Key 后自动升级官方接口并保留同名音色。"
                    }</small>
                  </label>
                `
            }

            <div class="bgm-config-box">
              <div class="panel-head is-tight">
                <span>AI 写稿模板与看图写稿</span>
              </div>
              <label class="field">
                <span>写稿模板</span>
                <select data-project-field="narrationTemplate">${narrationTemplateOptions}</select>
                <small>${escapeHtml(activeNarrationTemplate.description)}</small>
              </label>
              <label class="field">
                <span>目标长度档位</span>
                <select data-project-field="narrationLength">${narrationLengthOptions}</select>
              </label>
              ${
                (project.narrationTemplate || "training") === "custom"
                  ? `
                    <label class="field">
                      <span>自定义模板提示词</span>
                      <textarea rows="3" placeholder="例如：面向新入职研发工程师，语气轻松但技术概念严谨..." data-project-field="narrationCustomPrompt">${escapeHtml(project.narrationCustomPrompt || "")}</textarea>
                    </label>
                  `
                  : ""
              }
              <label class="field field-switch field-switch-compact">
                <span>图文页用视觉模型写稿（qwen-vl）</span>
                <input type="checkbox" ${project.visionScriptEnabled ? "checked" : ""} data-project-toggle="visionScriptEnabled" />
              </label>
              ${
                project.visionScriptEnabled
                  ? `
                    <label class="field">
                      <span>正文少于多少字触发看图写稿</span>
                      <input type="number" min="0" max="500" step="5" value="${Number(project.visionMinTextLength ?? 30)}" data-project-number="visionMinTextLength" />
                      <small>复用阿里云百炼 API Key（模型：${escapeHtml(state.aiSettings?.qwenVlModel || "qwen-vl-plus")}），仅在存在服务端页图时生效。</small>
                    </label>
                  `
                  : `<small>开启后，对正文极少（默认 &lt; 30 字）且有页图的图表/架构页自动发给千问视觉模型生成口播稿。</small>`
              }
            </div>

            <label class="field">
              <span>字幕样式</span>
              <select data-project-field="captionStyleId">${captionOptions}</select>
            </label>

            <label class="field">
              <span>导出速度</span>
              <select data-project-field="videoExportMode">${exportModeOptions}</select>
              <small>${escapeHtml(activeExportMode.description)}</small>
            </label>

            <label class="field">
              <span>页间转场</span>
              <select data-project-field="transition">${transitionOptions}</select>
              <small>${escapeHtml(activeTransition.description)}</small>
            </label>

            <div class="field-pair">
              <label class="field">
                <span>句间停顿 (ms)</span>
                <input type="number" min="0" max="3000" step="50" value="${Number(project.sentencePauseMs ?? 250)}" data-project-number="sentencePauseMs" />
              </label>
              <label class="field">
                <span>页间停顿 (ms)</span>
                <input type="number" min="0" max="5000" step="50" value="${Number(project.slidePauseMs ?? 450)}" data-project-number="slidePauseMs" />
              </label>
            </div>

            <div class="bgm-config-box">
              <div class="panel-head is-tight">
                <span>背景音乐（BGM）</span>
                <div class="bgm-actions">
                  <button class="mini-button" type="button" data-action="open-bgm-upload">${
                    project.bgmFileName ? "更换 BGM" : "上传 BGM"
                  }</button>
                  ${
                    project.bgmFileName
                      ? `<button class="mini-button" type="button" data-action="remove-bgm">移除</button>`
                      : ""
                  }
                </div>
              </div>
              <small>${
                project.bgmFileName
                  ? `当前音轨：${escapeHtml(project.bgmFileName)}`
                  : "可选上传一首 .mp3 / .wav / .m4a 音乐，合成时自动循环垫底。"
              }</small>
              <label class="field field-switch field-switch-compact">
                <span>启用背景音乐</span>
                <input type="checkbox" ${project.bgmEnabled ? "checked" : ""} ${project.bgmFileName ? "" : "disabled"} data-project-toggle="bgmEnabled" />
              </label>
              <label class="field">
                <span>BGM 音量（${bgmVolumePercent}%）</span>
                <input type="range" min="0" max="1" step="0.02" value="${Number(project.bgmVolume ?? 0.12)}" data-project-number="bgmVolume" />
              </label>
            </div>

            <label class="field">
              <span>镜头提示</span>
              <input type="text" value="${escapeHtml(selectedSlide.visualHint)}" data-slide-field="visualHint" />
            </label>

            <label class="field field-switch">
              <span>字幕标记</span>
              <input type="checkbox" ${project.subtitleEnabled ? "checked" : ""} data-project-toggle="subtitleEnabled" />
            </label>

            <label class="field field-switch">
              <span>允许后续 AI 润色</span>
              <input type="checkbox" ${project.autoNarration ? "checked" : ""} data-project-toggle="autoNarration" />
            </label>
          </div>
        </div>

        <div class="panel-right-footer">
          <button class="primary-button generate-video-cta" type="button" data-action="generate-video" ${primaryActions.generateDisabledAttr}>${primaryActions.generateLabel}</button>
          ${renderProgressMarkup}
        </div>
      </aside>
    </section>

    <section class="output-section">
      <div class="output-section-head">
        <div>
          <p class="section-label">产出与项目库</p>
          <h2>渲染队列 · 成品下载 · 已完成库与链路状态</h2>
        </div>
      </div>
      <div class="output-grid">
        ${renderRenderQueueCard()}
        ${videoExportMarkup}
        ${renderExportFilesCard()}
        ${renderCompletedLibrary(project)}
        ${snapshotStatusMarkup}
        ${dualTrackMarkup}
        ${exportMarkup}
        <div class="checklist-card">
          <p class="section-label">链路状态</p>
          <ul>
            <li class="is-done">PPT 解析完成</li>
            <li class="is-done">逐页脚本已生成</li>
            <li class="is-done">原画面和声音已装配</li>
            <li class="${state.videoExport ? "is-done" : "is-pending"}">${
              state.videoExport
                ? state.videoExport.mimeType === "video/mp4"
                  ? "已导出 MP4 视频"
                  : "已导出 WebM 视频"
                : "等待导出真实视频文件"
            }</li>
          </ul>
        </div>
      </div>
    </section>
  `;
}

function render() {
  captureUiMemory();
  const project = getProject();
  const legacyCount = state.legacyImport.dismissed ? 0 : state.legacyImport.items.length;
  APP.innerHTML = `
    <div class="app-shell">
      ${renderTopbar(project)}
      <input id="ppt-file-input" class="sr-only" type="file" accept=".pptx" />
      <input id="bgm-file-input" class="sr-only" type="file" accept=".mp3,.wav,.m4a,.aac,.ogg,.flac,audio/*" />
      ${
        legacyCount > 0
          ? `<div class="banner banner-info legacy-import-banner">
              <span>检测到浏览器本地还有 ${legacyCount} 个旧版项目，可一键导入到服务端实现换设备同步。</span>
              <div class="legacy-import-actions">
                <button class="mini-button mini-button-accent" type="button" data-action="import-legacy-projects" ${state.legacyImport.importing ? "disabled" : ""}>${
                  state.legacyImport.importing ? "导入中..." : "导入到服务端"
                }</button>
                <button class="mini-button" type="button" data-action="dismiss-legacy-import">忽略</button>
              </div>
            </div>`
          : ""
      }
      ${state.notice ? `<div class="banner banner-success">${escapeHtml(state.notice)}</div>` : ""}
      ${
        state.error
          ? `<div class="banner banner-error"><span>${escapeHtml(state.error)}</span>${
              state.renderJob.status === "error" && project
                ? `<button class="mini-button mini-button-accent" type="button" data-action="generate-video">重试生成视频</button>`
                : ""
            }</div>`
          : ""
      }
      ${state.busy ? `<div class="banner banner-info">${escapeHtml(state.busyMessage || "正在导入源文件并生成视频草稿，请稍候...")}</div>` : ""}
      ${renderApp()}
      ${renderMobileActionBar(project)}
      ${
        state.renderJob.status === "running"
          ? `
            <div class="render-overlay">
              <div class="render-overlay-card">
                <p class="section-label">服务端视频渲染中</p>
                <strong>${escapeHtml(state.renderJob.message || "正在处理...")}</strong>
                <p>${state.renderJob.slideIndex > 0 ? `第 ${state.renderJob.slideIndex}/${state.renderJob.totalSlides} 页` : "准备资源中"} · ${Math.round(
                  (state.renderJob.progress || 0) * 100,
                )}%</p>
                <div class="playback-track playback-track-compact">
                  <div class="playback-fill" style="width:${Math.round((state.renderJob.progress || 0) * 100)}%"></div>
                </div>
                <p>任务在服务端异步执行，即使关闭页面也会继续完成。</p>
              </div>
            </div>
          `
          : ""
      }
    </div>
  `;
  updateProgressUi(project);
  restoreUiMemory();
}

APP.addEventListener("click", (event) => {
  const target = event.target.closest("[data-action]");
  if (!target) {
    return;
  }

  const action = target.getAttribute("data-action");
  if ((state.renderJob.status === "running" || state.busy) && action !== "generate-video") {
    return;
  }

  switch (action) {
    case "api-settings":
      stopPreview(false);
      void openApiSettings((info) => {
        previewAudioCache.clear();
        if (info?.settings) {
          state.aiSettings = {
            ...state.aiSettings,
            ...info.settings,
          };
          render();
        } else {
          void loadPublicAiSettings();
        }
        void loadRenderEngineStatus();
      });
      break;
    case "open-ppt-upload":
      document.getElementById("ppt-file-input")?.click();
      break;
    case "open-bgm-upload":
      document.getElementById("bgm-file-input")?.click();
      break;
    case "remove-bgm":
      void handleRemoveProjectBgm();
      break;
    case "import-legacy-projects":
      void runLegacyLocalProjectsImport();
      break;
    case "dismiss-legacy-import":
      dismissLegacyImportBanner();
      break;
    case "start-import":
      void importSelectedSources();
      break;
    case "clear-import-selection":
      clearPendingImportSelection({ render: true });
      break;
    case "save-draft":
      void saveDraft();
      break;
    case "save-library-item":
      void saveCurrentProjectToLibrary();
      break;
    case "export-plan":
      buildGenerationOutput();
      break;
    case "generate-video":
      generateVideoFile();
      break;
    case "select-slide":
      state.selectedSlideIndex = Number(target.getAttribute("data-index") || 0);
      if (!state.slideSnapshots[state.selectedSlideIndex] && sourcePptxBytes) {
        const activeProject = getProject();
        if (activeProject) {
          void ensureSlideSnapshots([state.selectedSlideIndex], {
            project: activeProject,
            projectId: activeProject.id,
            taskToken: snapshotTaskToken,
            background: true,
            renderImmediately: false,
            message: `正在优先准备当前页原画面（${getSnapshotCount(activeProject)}/${activeProject.slides.length}）`,
            yieldEvery: 1,
          });
        }
      }
      if (state.preview.mode === "idle") {
        render();
      } else {
        stopPreview(false);
        render();
      }
      break;
    case "preview-slide":
      if (state.preview.mode === "slide") {
        stopPreview();
      } else {
        void startPreview("slide");
      }
      break;
    case "preview-global":
      if (state.preview.mode === "global") {
        stopPreview();
      } else {
        void startPreview("global");
      }
      break;
    case "stop-preview":
      stopPreview();
      break;
    case "play-slide-audio":
      if (state.preview.mode === "audio") {
        stopPreview();
      } else {
        void startPreview("audio");
      }
      break;
    case "optimize-script":
      stopPreview(false);
      void refineNarrationWithApi({ scope: "slide" });
      break;
    case "optimize-all-scripts":
      stopPreview(false);
      void refineNarrationWithApi({ scope: "all" });
      break;
    case "save-script":
      stopPreview(false);
      updateProject((project) => {
        const slide = project.slides[state.selectedSlideIndex];
        if (!slide) {
          return;
        }
        markManualNarrationApproved(slide, {
          locked: slide.narrationLocked !== false,
        });
      });
      setNotice("当前页口播稿已保存，并标记为人工审核版本。");
      break;
    case "reset-studio":
      resetStudio();
      break;
    case "open-library-item":
      void openCompletedProjectEntry(target.getAttribute("data-library-id") || "");
      break;
    case "delete-library-item":
      void removeCompletedProjectEntry(target.getAttribute("data-library-id") || "");
      break;
    case "refresh-exports":
      void refreshExportFiles();
      break;
    case "refresh-render-queue":
      void refreshRenderQueue();
      break;
    case "toggle-select-all-library":
      toggleSelectAllLibraryProjects();
      break;
    case "batch-generate-videos":
      void startBatchVideoGeneration();
      break;
    default:
      break;
  }
});

APP.addEventListener("input", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) {
    return;
  }

  const projectField = target.getAttribute("data-project-field");
  if (projectField) {
    updateProject((project) => {
      project[projectField] = target.value;
    }, { render: false });
    return;
  }

  const projectNumberField = target.getAttribute("data-project-number");
  if (projectNumberField) {
    const parsed = Number(target.value);
    if (Number.isFinite(parsed)) {
      updateProject((project) => {
        project[projectNumberField] = parsed;
      }, { render: projectNumberField === "bgmVolume" });
    }
    return;
  }

  const slideField = target.getAttribute("data-slide-field");
  if (slideField) {
    updateProject((project) => {
      const slide = project.slides[state.selectedSlideIndex];
      if (slide) {
        slide[slideField] = target.value;
      }
    }, { render: false });
    return;
  }

  const field = target.getAttribute("data-field");
  if (field === "narration") {
    if (state.preview.mode !== "idle") {
      stopPreview(false);
    }
    updateProject((project) => {
      const slide = project.slides[state.selectedSlideIndex];
      if (slide) {
        markManualNarrationEdited(slide, target.value);
      }
    }, { render: false });
  }
});

APP.addEventListener("change", (event) => {
  const target = event.target;

  if (target instanceof HTMLInputElement && target.id === "ppt-file-input") {
    queueImportFiles(target.files);
    if (getProject() && pendingImportPptxFile instanceof File) {
      void importSelectedSources();
    }
    target.value = "";
    return;
  }

  if (target instanceof HTMLInputElement && target.id === "bgm-file-input") {
    const bgmFile = target.files?.[0];
    if (bgmFile) {
      void handleBgmFileSelected(bgmFile);
    }
    target.value = "";
    return;
  }

  if (target instanceof HTMLSelectElement) {
    const projectField = target.getAttribute("data-project-field");
    if (projectField) {
      if (
        (projectField === "ttsProvider" ||
          projectField === "edgeVoice" ||
          projectField === "customTtsVoice") &&
        state.preview.mode !== "idle"
      ) {
        stopPreview(false);
      }
      updateProject((project) => {
        project[projectField] = target.value;
      });
      return;
    }
  }

  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    if (
      target.getAttribute("data-project-field") ||
      target.getAttribute("data-slide-field") ||
      target.getAttribute("data-field")
    ) {
      render();
    }
  }

  if (target instanceof HTMLInputElement && target.type === "checkbox") {
    const librarySelectId = target.getAttribute("data-library-select");
    if (librarySelectId) {
      toggleLibraryBatchSelection(librarySelectId, target.checked);
      return;
    }

    const slideToggleField = target.getAttribute("data-slide-toggle");
    if (slideToggleField === "narrationLocked") {
      updateProject((project) => {
        const slide = project.slides[state.selectedSlideIndex];
        if (slide) {
          setNarrationLocked(slide, target.checked);
        }
      });
      return;
    }

    const toggleField = target.getAttribute("data-project-toggle");
    if (!toggleField) {
      return;
    }

    updateProject((project) => {
      project[toggleField] = target.checked;
    });
  }
});

window.addEventListener("dragover", (event) => {
  event.preventDefault();
});

window.addEventListener("drop", (event) => {
  event.preventDefault();
  handleDroppedSourceFiles(event.dataTransfer?.files ?? null);
});

window.addEventListener("beforeunload", () => {
  stopPreview(false);
  if (previewAudioContext && previewAudioContext.state !== "closed") {
    void previewAudioContext.close();
  }
  previewAudioContext = null;
  cancelDraftSnapshotPersist();
  clearPreviewAudioCache();
});

render();
void refreshCompletedLibrary().then(async () => {
  await hydrateCurrentProjectSnapshotsFromLibrary();
  await hydrateCurrentProjectSnapshotsFromDraftAssets();
  await checkLegacyLocalProjectsForImport();
});
void refreshExportFiles();
void refreshRenderQueue({ silent: true });
void loadRenderEngineStatus();
void loadPublicAiSettings();
void resumePendingServerRenderJob();
