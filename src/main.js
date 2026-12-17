import {
  DEFAULT_EDGE_TTS_VOICE,
  applyNarrationImport,
  buildPendingVisualTrack,
  buildProjectFromDeck,
  buildRenderPlan,
  buildVisualTrackFromManifest,
  collectNarrationRefinementCandidates,
  generateSrtCaptions,
  getCaptionTextAtTime,
  markAiNarration,
  markManualNarrationApproved,
  markManualNarrationEdited,
  normalizeProjectDraft,
  recalculateProjectDurations,
  setNarrationLocked,
} from "./studioModel.js";
import {
  buildNarrationExport,
  buildNarrationExportFileName,
  formatNarrationImportSummary,
  parseNarrationImport,
} from "./scriptExchange.js";
import { parsePptxBytes } from "./pptxParser.js";
import { mountSettingsView } from "./apiSettings.js";
import {
  clearDraftProjectAssets,
  deleteCompletedProject,
  dismissLegacyImportPrompt,
  importLegacyLocalProjectsToServer,
  isLegacyImportDismissed,
  listCompletedProjects,
  listLegacyLocalProjects,
  loadCompletedProject,
  loadDraftProjectAssets,
  loadServerProject,
  removeProjectBgm,
  renameServerProject,
  saveCompletedProject,
  saveDraftProjectSnapshotPatch,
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
import {
  buildRouteHash,
  escapeHtml,
  formatFileSize,
  getEffectiveTtsProvider,
  getEngineStatusBadge,
  getPrimaryActionState,
  getSaveStatusMeta,
  parseRouteHash,
  summarizeRenderQueue,
} from "./studioViewModel.js";
import { renderProjectsView } from "./viewProjects.js";
import {
  mountEditorShell,
  patchSingleSlideThumb,
  renderQueueItemsMarkup,
  syncNarrationHighlightBackdrop,
  updateEditorImportChoiceRegion,
  updateEditorLatestVideoRegion,
  updateEditorQueueRegion,
  updateEditorRenderProgressRegion,
  updateEditorScriptFooter,
  updateEditorScriptRegion,
  updateEditorSlidesRegion,
  updateEditorSoundRegion,
  updateEditorStageRegion,
} from "./viewEditor.js";
import {
  mountExportsShell,
  updateExportsDiskBar,
  updateExportsList,
  updateExportsPlayer,
} from "./viewExports.js";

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
let noticeTimerId = null;
let settingsViewController = null;
let currentMountedView = "";
const pendingDraftSnapshotIndexes = new Set();

const state = {
  route: parseRouteHash(window.location.hash),
  project: loadDraft(),
  selectedSlideIndex: 0,
  saveStatus: "idle",
  busy: false,
  busyMessage: "",
  error: "",
  notice: "",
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
    lead: { status: "idle", message: "" },
    full: { status: "idle", message: "" },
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
    batchMode: false,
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
  diskUsage: {
    data: null,
    loading: false,
    cleaning: false,
  },
  aiSettings: {
    ttsProvider: "edge",
    edgeTtsVoice: DEFAULT_EDGE_TTS_VOICE,
    edgeTtsRate: "+0%",
    azureRegion: "",
    azureConfigured: false,
    azureReady: false,
    customTtsBaseUrl: "",
    customTtsModel: "kokoro",
    customTtsVoice: "zf_xiaoxiao",
    customTtsApiKeyConfigured: false,
    deepseekModel: "deepseek-chat",
    deepseekThinking: "disabled",
    deepseekReasoningEffort: "high",
    qwenTextModel: "qwen-plus",
    qwenVlModel: "qwen-vl-plus",
    narrationTemplate: "training",
    narrationLength: "standard",
    narrationCustomPrompt: "",
    visionScriptEnabled: "false",
    visionMinTextLength: "30",
    importScriptMode: "ask",
    qwenConfigured: false,
    deepseekConfigured: false,
  },
  ui: {
    editingTitle: false,
    openProjectMenuId: "",
    openScriptMenu: false,
    openExportScriptMenu: false,
    openQueuePopover: false,
    showImportScriptCard: false,
    rememberImportScriptMode: false,
    previewExportFileName: "",
  },
};

// ---------- Shell Mounting & Regional Updates ----------

let shellMounted = false;

function getRegion(name) {
  return APP.querySelector(`[data-region="${name}"]`);
}

function ensureAppShell() {
  if (shellMounted) return;
  shellMounted = true;
  APP.innerHTML = `
    <div class="app-shell">
      <header class="topbar" data-region="topbar"></header>
      <input id="ppt-file-input" class="sr-only" type="file" accept=".pptx" />
      <input id="bgm-file-input" class="sr-only" type="file" accept=".mp3,.wav,.m4a,.aac,.ogg,.flac,audio/*" />
      <div class="toast-stack" data-region="toasts"></div>
      <div class="view-root" data-region="view-root"></div>
      <div data-region="mobile-bar"></div>
    </div>
  `;
}

function syncBodyEditorLock() {
  const isLocked = state.route.view === "editor" && Boolean(state.project && state.project.slides?.length > 0);
  document.body.classList.toggle("editor-locked-desktop", isLocked);
}

function renderTopbar() {
  ensureAppShell();
  const topbar = getRegion("topbar");
  if (!topbar) return;

  // Preserve inline title input while actively editing
  if (state.ui.editingTitle && topbar.querySelector("[data-editor-title-input]")) {
    updateTopbarStatusAndActions();
    return;
  }

  const view = state.route.view;
  const project = state.project;
  const hasSlides = Boolean(project && Array.isArray(project.slides) && project.slides.length > 0);
  topbar.classList.toggle("is-editor-active", view === "editor" && hasSlides);
  const engine = getEngineStatusBadge(state.aiSettings);
  const queueSummary = summarizeRenderQueue(state.renderQueue.jobs);
  const engineDotClass = engine.tone === "accent" ? "dot-locked" : engine.tone === "info" ? "dot-ready" : "dot-draft";

  const queueChipHtml =
    queueSummary.activeCount > 0
      ? `
        <div class="popover-anchor">
          <button type="button" class="chip chip-queue" data-action="toggle-queue-popover" title="查看服务端渲染队列">
            <span class="status-dot dot-ready"></span>
            <span>${escapeHtml(queueSummary.chipLabel)}</span>
          </button>
          ${
            state.ui.openQueuePopover
              ? `
                <div class="popover-panel" data-queue-popover>
                  <div class="compact-row" style="margin-bottom:8px;">
                    <strong>渲染队列 (${state.renderQueue.jobs.length})</strong>
                    <button type="button" class="btn btn-sm btn-ghost" data-action="refresh-render-queue">刷新</button>
                  </div>
                  <div data-region="queue-popover-body">${renderQueueItemsMarkup(state.renderQueue.jobs)}</div>
                </div>
              `
              : ""
          }
        </div>
      `
      : "";

  const engineChipHtml = `
    <a href="#/settings" class="chip ${engine.tone === "accent" ? "chip-accent" : ""}" title="${escapeHtml(engine.detail)}">
      <span class="status-dot ${engineDotClass}"></span>
      <span>${escapeHtml(engine.label)}</span>
    </a>
  `;

  if (view === "editor") {
    const titleText = project ? project.displayTitle || project.title || "未命名项目" : "新建项目";
    const saveMeta = getSaveStatusMeta(state.saveStatus, project?.librarySavedAt || "");
    const primary = getPrimaryActionState({
      project,
      renderJob: state.renderJob,
      snapshotCount: getSnapshotCount(project),
      busy: state.busy,
    });
    const isGlobalPreview = state.preview.mode === "global";

    topbar.innerHTML = `
      <div class="topbar-left">
        <button type="button" class="editor-back-btn" data-action="back-to-projects">← 项目库</button>
        ${
          project
            ? state.ui.editingTitle
              ? `<input class="editor-title-input" type="text" data-editor-title-input value="${escapeHtml(
                  titleText,
                )}" maxlength="120" aria-label="编辑项目标题" />`
              : `<button type="button" class="editor-title-btn" data-action="start-edit-title" title="点击修改项目标题">${escapeHtml(
                  titleText,
                )}</button>`
            : `<span class="editor-title-btn" style="cursor:default;">未导入项目</span>`
        }
        ${
          project
            ? `<button type="button" class="save-status-btn topbar-desktop-only" data-action="save-draft" data-topbar-save-status title="点击立刻保存到服务端">
                <span class="status-dot ${saveMeta.dotClass}"></span>
                <span>${escapeHtml(saveMeta.label)}</span>
              </button>`
            : ""
        }
      </div>
      <div class="topbar-right">
        ${queueChipHtml}
        ${engineChipHtml}
        <a href="#/settings" class="btn btn-sm topbar-desktop-only">设置</a>
        ${
          project
            ? `
              <div class="popover-anchor" data-export-script-anchor>
                <button
                  type="button"
                  class="btn btn-sm ${state.ui.openExportScriptMenu ? "btn-soft" : ""}"
                  data-action="toggle-export-script-menu"
                  data-topbar-export-script-btn
                  ${state.busy || !hasSlides ? "disabled" : ""}
                >导出讲稿</button>
                ${
                  state.ui.openExportScriptMenu
                    ? `
                      <div class="menu-popover" data-export-script-popover>
                        <button type="button" class="menu-item" data-action="copy-narration-export">复制全文</button>
                        <button type="button" class="menu-item" data-action="download-narration-export">下载 .md</button>
                      </div>
                    `
                    : ""
                }
              </div>
              <button
                type="button"
                class="btn btn-sm"
                data-action="open-import-narration-dialog"
                data-topbar-import-script-btn
                ${state.busy || !hasSlides ? "disabled" : ""}
              >导入讲稿</button>
              <button
                type="button"
                class="btn btn-sm ${isGlobalPreview ? "btn-soft" : ""}"
                data-action="preview-global"
                data-topbar-preview-btn
                ${state.busy ? "disabled" : ""}
              >${isGlobalPreview ? "❚❚ 停止预览" : "▶ 整套预览"}</button>
              <button
                type="button"
                class="btn btn-sm btn-primary topbar-desktop-only"
                data-action="generate-video"
                data-topbar-primary-btn
                title="${escapeHtml(primary.title)}"
                ${primary.disabled ? "disabled" : ""}
              >${escapeHtml(primary.label)}</button>
            `
            : ""
        }
      </div>
    `;
    return;
  }

  topbar.innerHTML = `
    <div class="topbar-left">
      <a href="#/projects" class="brand-link">
        <span class="brand-mark">P</span>
        <span class="brand-name-text">PPT 视频工作台</span>
      </a>
    </div>
    <nav class="topbar-center nav-tabs" aria-label="主视图切换">
      <a href="#/projects" class="nav-tab ${view === "projects" ? "is-active" : ""}">项目库</a>
      <a href="#/exports" class="nav-tab ${view === "exports" ? "is-active" : ""}">成品库</a>
    </nav>
    <div class="topbar-right">
      ${queueChipHtml}
      ${engineChipHtml}
      <a href="#/settings" class="btn btn-sm ${view === "settings" ? "btn-soft" : ""}">设置</a>
    </div>
  `;
}

function updateTopbarStatusAndActions() {
  const topbar = getRegion("topbar");
  if (!topbar) return;
  const project = state.project;
  const saveEl = topbar.querySelector("[data-topbar-save-status]");
  if (saveEl && project) {
    const saveMeta = getSaveStatusMeta(state.saveStatus, project.librarySavedAt || "");
    saveEl.innerHTML = `<span class="status-dot ${saveMeta.dotClass}"></span><span>${escapeHtml(saveMeta.label)}</span>`;
  }
  const primaryBtn = topbar.querySelector("[data-topbar-primary-btn]");
  if (primaryBtn && project) {
    const primary = getPrimaryActionState({
      project,
      renderJob: state.renderJob,
      snapshotCount: getSnapshotCount(project),
      busy: state.busy,
    });
    primaryBtn.textContent = primary.label;
    primaryBtn.disabled = primary.disabled;
    primaryBtn.title = primary.title;
  }
  const previewBtn = topbar.querySelector("[data-topbar-preview-btn]");
  if (previewBtn) {
    const isGlobal = state.preview.mode === "global";
    previewBtn.textContent = isGlobal ? "❚❚ 停止预览" : "▶ 整套预览";
    previewBtn.classList.toggle("btn-soft", isGlobal);
    previewBtn.disabled = state.busy;
  }
  const hasSlides = Boolean(project && Array.isArray(project.slides) && project.slides.length > 0);
  const exportScriptBtn = topbar.querySelector("[data-topbar-export-script-btn]");
  if (exportScriptBtn) {
    exportScriptBtn.disabled = state.busy || !hasSlides;
  }
  const importScriptBtn = topbar.querySelector("[data-topbar-import-script-btn]");
  if (importScriptBtn) {
    importScriptBtn.disabled = state.busy || !hasSlides;
  }
  const queuePopoverBody = topbar.querySelector('[data-region="queue-popover-body"]');
  if (queuePopoverBody) {
    queuePopoverBody.innerHTML = renderQueueItemsMarkup(state.renderQueue.jobs);
  }
}

function renderMobileBar() {
  ensureAppShell();
  const mount = getRegion("mobile-bar");
  if (!mount) return;

  const project = state.project;
  if (state.route.view !== "editor" || !project || !project.slides?.length) {
    mount.innerHTML = "";
    return;
  }

  const primary = getPrimaryActionState({
    project,
    renderJob: state.renderJob,
    snapshotCount: getSnapshotCount(project),
    busy: state.busy,
  });

  mount.innerHTML = `
    <div class="mobile-action-bar">
      <button type="button" class="btn" data-action="save-draft" ${state.saveStatus === "saving" ? "disabled" : ""}>${
        state.saveStatus === "saving" ? "保存中..." : "保存草稿"
      }</button>
      <button
        type="button"
        class="btn btn-primary"
        data-action="generate-video"
        title="${escapeHtml(primary.title)}"
        ${primary.disabled ? "disabled" : ""}
      >${escapeHtml(primary.label)}</button>
    </div>
  `;
}

function renderToasts() {
  ensureAppShell();
  const mount = getRegion("toasts");
  if (!mount) return;

  const items = [];
  if (state.busy && state.busyMessage) {
    items.push(`
      <div class="toast toast-info" role="status">
        <span>${escapeHtml(state.busyMessage)}</span>
      </div>
    `);
  }
  if (state.notice) {
    items.push(`
      <div class="toast toast-success" role="status">
        <span>${escapeHtml(state.notice)}</span>
        <button type="button" class="btn btn-sm btn-ghost btn-icon" data-action="dismiss-notice" aria-label="关闭">×</button>
      </div>
    `);
  }
  if (state.error) {
    items.push(`
      <div class="toast toast-error" role="alert">
        <span>${escapeHtml(state.error)}</span>
        <div class="toast-actions">
          ${
            state.renderJob.status === "error" && state.project
              ? `<button type="button" class="btn btn-sm btn-danger" data-action="generate-video">重试</button>`
              : ""
          }
          <button type="button" class="btn btn-sm btn-ghost btn-icon" data-action="dismiss-error" aria-label="关闭">×</button>
        </div>
      </div>
    `);
  }

  mount.innerHTML = items.join("");
}

function renderCurrentView(options = {}) {
  ensureAppShell();
  syncBodyEditorLock();
  const viewRoot = getRegion("view-root");
  if (!viewRoot) return;

  const view = state.route.view;

  if (view === "projects") {
    settingsViewController = null;
    currentMountedView = "projects";
    renderProjectsView(viewRoot, state);
    return;
  }

  if (view === "exports") {
    settingsViewController = null;
    if (currentMountedView !== "exports") {
      currentMountedView = "exports";
      mountExportsShell(viewRoot);
    }
    updateExportsDiskBar(viewRoot, state);
    updateExportsPlayer(viewRoot, state);
    updateExportsList(viewRoot, state);
    return;
  }

  if (view === "settings") {
    if (currentMountedView !== "settings") {
      currentMountedView = "settings";
      settingsViewController = mountSettingsView(viewRoot, {
        aiSettings: state.aiSettings,
        renderEngine: state.renderEngine,
        onSettingsSaved(nextSettings, meta) {
          previewAudioCache.clear();
          state.aiSettings = { ...state.aiSettings, ...nextSettings };
          renderTopbar();
          if (!meta?.silent) {
            void loadRenderEngineStatus();
          }
        },
        onFontUploaded() {
          void loadRenderEngineStatus();
        },
      });
    } else {
      settingsViewController?.updateRenderEngine(state.renderEngine);
    }
    return;
  }

  // Editor view
  settingsViewController = null;
  const project = state.project;
  const expectedProjectKey = project && project.slides?.length ? project.id || "active" : "";
  if (currentMountedView !== "editor" || viewRoot.dataset.editorProjectId !== expectedProjectKey) {
    currentMountedView = "editor";
    mountEditorShell(viewRoot, state);
  }

  if (project && project.slides?.length > 0) {
    updateEditorSlidesRegion(viewRoot, state);
    updateEditorStageRegion(viewRoot, state);
    updateEditorImportChoiceRegion(viewRoot, state);
    updateEditorScriptRegion(viewRoot, state, { syncInputValues: options.syncInputValues !== false });
    updateEditorSoundRegion(viewRoot, state);
    updateEditorRenderProgressRegion(viewRoot, state);
    updateEditorLatestVideoRegion(viewRoot, state);
    updateEditorQueueRegion(viewRoot, state);
    updateProgressUi(project);
  }
}

function refreshEditorViewParts(parts = []) {
  if (state.route.view !== "editor") return;
  const viewRoot = getRegion("view-root");
  if (!viewRoot || !state.project) return;
  const set = new Set(parts);
  if (set.has("slides")) updateEditorSlidesRegion(viewRoot, state);
  if (set.has("stage")) updateEditorStageRegion(viewRoot, state);
  if (set.has("import-card")) updateEditorImportChoiceRegion(viewRoot, state);
  if (set.has("script")) updateEditorScriptRegion(viewRoot, state, { syncInputValues: true });
  if (set.has("script-head-only")) updateEditorScriptRegion(viewRoot, state, { syncInputValues: false });
  if (set.has("script-footer")) updateEditorScriptFooter(viewRoot, state);
  if (set.has("sound")) updateEditorSoundRegion(viewRoot, state);
  if (set.has("progress")) updateEditorRenderProgressRegion(viewRoot, state);
  if (set.has("latest-video")) updateEditorLatestVideoRegion(viewRoot, state);
  if (set.has("queue")) updateEditorQueueRegion(viewRoot, state);
  if (set.has("stage") || set.has("script")) updateProgressUi(state.project);
}

function renderAll(options = {}) {
  renderTopbar();
  renderToasts();
  renderCurrentView(options);
  renderMobileBar();
}

// ---------- Native Modal Helpers (Confirm / Rename) ----------

function showConfirmDialog({ title, message, confirmLabel = "确认", danger = false }) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "v2-dialog";
    dialog.innerHTML = `
      <form method="dialog" class="v2-dialog-body">
        <h3 class="v2-dialog-title">${escapeHtml(title)}</h3>
        <p class="v2-dialog-text">${escapeHtml(message)}</p>
        <div class="v2-dialog-actions">
          <button type="submit" value="cancel" class="btn">取消</button>
          <button type="submit" value="ok" class="btn ${danger ? "btn-danger-solid" : "btn-primary"}">${escapeHtml(confirmLabel)}</button>
        </div>
      </form>
    `;
    document.body.appendChild(dialog);
    dialog.addEventListener("close", () => {
      const ok = dialog.returnValue === "ok";
      dialog.remove();
      resolve(ok);
    });
    dialog.showModal();
  });
}

function showRenameDialog(currentTitle) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "v2-dialog";
    dialog.innerHTML = `
      <form method="dialog" class="v2-dialog-body">
        <h3 class="v2-dialog-title">重命名项目</h3>
        <input type="text" class="form-control" name="title" maxlength="120" value="${escapeHtml(currentTitle)}" required />
        <div class="v2-dialog-actions">
          <button type="button" data-cancel class="btn">取消</button>
          <button type="submit" value="ok" class="btn btn-primary">保存</button>
        </div>
      </form>
    `;
    document.body.appendChild(dialog);
    const input = dialog.querySelector("input[name='title']");
    dialog.querySelector("[data-cancel]")?.addEventListener("click", () => dialog.close("cancel"));
    dialog.addEventListener("close", () => {
      const result = dialog.returnValue === "ok" ? String(input?.value || "").trim() : null;
      dialog.remove();
      resolve(result);
    });
    dialog.showModal();
    input?.focus();
    input?.select();
  });
}

function showImportNarrationDialog(project) {
  return new Promise((resolve) => {
    const slideCount = Array.isArray(project?.slides) ? project.slides.length : 0;
    const dialog = document.createElement("dialog");
    dialog.className = "v2-dialog v2-dialog-wide";
    dialog.innerHTML = `
      <div class="v2-dialog-body">
        <h3 class="v2-dialog-title">导入润色讲稿</h3>
        <p class="v2-dialog-text">粘贴外部 AI 润色后的全文，或选择 .md / .txt 文件导入（当前共 ${slideCount} 页，已锁定页面不会被覆盖）。</p>
        <div class="v2-dialog-file-row">
          <input type="file" class="sr-only" accept=".md,.txt,text/markdown,text/plain" data-import-file-input />
          <button type="button" class="btn btn-sm" data-import-file-btn>选择 .md / .txt 文件</button>
          <span class="v2-dialog-file-hint" data-import-file-name>支持 === 第N页 ===、## 第N页、**第N页**、[第N页] 等标记</span>
        </div>
        <textarea
          class="form-control v2-dialog-textarea"
          name="narrationText"
          rows="10"
          placeholder="在此粘贴包含页码标记的完整润色讲稿（例如：=== 第1页 ===）..."
        ></textarea>
        <p class="v2-dialog-error" data-import-error hidden></p>
        <div class="v2-dialog-actions">
          <button type="button" data-cancel class="btn">取消</button>
          <button type="button" data-confirm-import class="btn btn-primary">导入</button>
        </div>
      </div>
    `;
    document.body.appendChild(dialog);

    const textarea = dialog.querySelector('textarea[name="narrationText"]');
    const fileInput = dialog.querySelector("[data-import-file-input]");
    const fileBtn = dialog.querySelector("[data-import-file-btn]");
    const fileNameEl = dialog.querySelector("[data-import-file-name]");
    const errorEl = dialog.querySelector("[data-import-error]");
    let resolvedParsed = null;

    const showInlineError = (message) => {
      if (!errorEl) return;
      errorEl.textContent = message;
      errorEl.hidden = false;
    };

    const clearInlineError = () => {
      if (!errorEl) return;
      errorEl.textContent = "";
      errorEl.hidden = true;
    };

    fileBtn?.addEventListener("click", () => {
      fileInput?.click();
    });

    fileInput?.addEventListener("change", async () => {
      const file = fileInput.files?.[0];
      fileInput.value = "";
      if (!file) return;
      try {
        const text = await file.text();
        if (textarea) {
          textarea.value = text;
        }
        if (fileNameEl) {
          fileNameEl.textContent = `已载入：${file.name}`;
          fileNameEl.title = file.name;
        }
        clearInlineError();
      } catch {
        showInlineError("读取文件失败，请确认文件为 UTF-8 文本或直接粘贴内容。");
      }
    });

    textarea?.addEventListener("input", () => {
      if (errorEl && !errorEl.hidden) {
        clearInlineError();
      }
    });

    dialog.querySelector("[data-cancel]")?.addEventListener("click", () => {
      resolvedParsed = null;
      dialog.close("cancel");
    });

    dialog.querySelector("[data-confirm-import]")?.addEventListener("click", () => {
      const rawText = String(textarea?.value || "");
      if (!rawText.trim()) {
        showInlineError("请先粘贴讲稿全文，或选择 .md / .txt 文件。");
        textarea?.focus();
        return;
      }
      const parsed = parseNarrationImport(rawText);
      if (!parsed.pages.length) {
        showInlineError(parsed.warnings[0] || "未识别到任何页码标记（如 === 第1页 ===），请检查内容后重试。");
        textarea?.focus();
        return;
      }
      resolvedParsed = parsed;
      dialog.close("ok");
    });

    dialog.addEventListener("close", () => {
      const result = dialog.returnValue === "ok" ? resolvedParsed : null;
      dialog.remove();
      resolve(result);
    });

    dialog.showModal();
    textarea?.focus();
  });
}

// ---------- Persistence & Draft Helpers ----------

function getProject() {
  return state.project;
}

function loadDraft() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalizeProjectDraft(JSON.parse(raw)) : null;
  } catch (error) {
    console.warn("Failed to read draft", error);
    return null;
  }
}

async function flushServerDraftSave() {
  if (serverDraftSaveTimerId !== null) {
    window.clearTimeout(serverDraftSaveTimerId);
    serverDraftSaveTimerId = null;
  }
  const current = getProject();
  if (!current?.id || state.saveStatus !== "dirty") {
    return;
  }
  await performServerDraftSave(current);
}

async function performServerDraftSave(project) {
  if (!project?.id) return null;
  const expectedProjectId = project.id;
  state.saveStatus = "saving";
  updateTopbarStatusAndActions();
  renderMobileBar();
  try {
    const saved = await saveServerProjectDraft(project, {
      videoExport: state.videoExport || project.videoExport || null,
    });
    if (saved && getProject()?.id === expectedProjectId) {
      project.libraryEntryId = saved.id;
      project.librarySavedAt = saved.savedAt;
      state.saveStatus = "saved";
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeProjectDraft(project)));
      } catch {
        // ignore storage quota errors
      }
      updateTopbarStatusAndActions();
      renderMobileBar();
      void refreshCompletedLibrary({ silent: true });
    }
    return saved;
  } catch (error) {
    console.warn("Failed to save draft to server", error);
    if (getProject()?.id === expectedProjectId) {
      state.saveStatus = "error";
      updateTopbarStatusAndActions();
      renderMobileBar();
    }
    return null;
  }
}

function scheduleServerDraftSave(project) {
  if (!project?.id) return;
  if (serverDraftSaveTimerId !== null) {
    window.clearTimeout(serverDraftSaveTimerId);
    serverDraftSaveTimerId = null;
  }
  state.saveStatus = "dirty";
  updateTopbarStatusAndActions();

  const expectedProjectId = project.id;
  serverDraftSaveTimerId = window.setTimeout(() => {
    serverDraftSaveTimerId = null;
    const current = getProject();
    if (!current || current.id !== expectedProjectId) return;
    void performServerDraftSave(current);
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

function updateProject(mutator, options = {}) {
  const project = getProject();
  if (!project) return;
  mutator(project);
  recalculateProjectDurations(project);
  persistDraft(project, { skipServer: options.skipServer });
  if (options.parts) {
    refreshEditorViewParts(options.parts);
  } else if (options.render !== false) {
    renderCurrentView({ syncInputValues: options.syncInputValues });
  }
}

function setNotice(message) {
  state.notice = message;
  renderToasts();
  window.clearTimeout(noticeTimerId);
  noticeTimerId = window.setTimeout(() => {
    state.notice = "";
    renderToasts();
  }, 3200);
}

function setError(message) {
  state.error = message;
  renderToasts();
}

function setBusy(busy, message = "") {
  state.busy = Boolean(busy);
  state.busyMessage = busy ? message : "";
  renderToasts();
  updateTopbarStatusAndActions();
  renderMobileBar();
  if (state.route.view === "editor") {
    refreshEditorViewParts(["script-head-only", "import-card", "sound"]);
  } else if (state.route.view === "projects") {
    renderCurrentView();
  }
}

// ---------- Hash Router ----------

function navigateTo(view, projectId = "") {
  const nextHash = buildRouteHash(view, projectId);
  if (window.location.hash !== nextHash) {
    window.location.hash = nextHash;
  } else {
    void handleRouteChange();
  }
}

async function handleRouteChange() {
  const previousView = state.route.view;
  const nextRoute = parseRouteHash(window.location.hash);

  if (previousView === "editor" && (nextRoute.view !== "editor" || (nextRoute.projectId && nextRoute.projectId !== state.project?.id))) {
    await flushServerDraftSave();
    stopPreview(false);
    state.ui.editingTitle = false;
    state.ui.openScriptMenu = false;
  }

  state.route = nextRoute;
  state.ui.openProjectMenuId = "";
  state.ui.openExportScriptMenu = false;
  state.ui.openQueuePopover = false;

  if (nextRoute.view === "editor" && nextRoute.projectId) {
    if (state.project?.id !== nextRoute.projectId && state.project?.libraryEntryId !== nextRoute.projectId) {
      await openCompletedProjectEntry(nextRoute.projectId, { fromRoute: true });
      return;
    }
  }

  renderAll();

  if (nextRoute.view === "projects") {
    void refreshCompletedLibrary();
  } else if (nextRoute.view === "exports") {
    void Promise.all([refreshExportFiles(), refreshDiskUsage(), refreshCompletedLibrary({ silent: true })]);
  } else if (nextRoute.view === "settings") {
    void loadRenderEngineStatus();
  } else if (nextRoute.view === "editor" && state.project) {
    if (getSnapshotCount(state.project) === 0) {
      await hydrateCurrentProjectSnapshotsFromLibrary();
      await hydrateCurrentProjectSnapshotsFromDraftAssets();
    }
  }
}

// ---------- Snapshot & Native Preview Orchestration ----------

function cancelDraftSnapshotPersist() {
  if (draftSnapshotPersistTimerId !== null) {
    window.clearTimeout(draftSnapshotPersistTimerId);
    draftSnapshotPersistTimerId = null;
  }
  pendingDraftSnapshotIndexes.clear();
  draftSnapshotPersistProjectId = "";
}

function scheduleDraftSnapshotPersist(project = getProject(), options = {}) {
  if (!project?.id || !supportsProjectLibrary() || getSnapshotCount(project) === 0) return;

  const requestedIndexes = Array.isArray(options.indexes)
    ? options.indexes
    : Number.isInteger(options.index)
      ? [options.index]
      : state.slideSnapshots.reduce((indexes, snapshot, index) => {
          if (snapshot) indexes.push(index);
          return indexes;
        }, []);

  if (requestedIndexes.length === 0) return;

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
    if (getProject()?.id !== expectedProjectId || pendingDraftSnapshotIndexes.size === 0) return;
    const snapshotEntries = [...pendingDraftSnapshotIndexes]
      .sort((a, b) => a - b)
      .map((index) => ({ index, snapshot: state.slideSnapshots[index] }))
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

function resetSourcePptxSession() {
  sourcePptxBytes = null;
  nativePreviewBundlePromise = null;
  nativePreviewBundleResult = null;
  state.nativePreviewTasks = {
    lead: { status: "idle", message: "" },
    full: { status: "idle", message: "" },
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
    if (source?.kind === "native") revokeNativePreviewSource(source);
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

function scheduleSnapshotRender() {
  if (snapshotRenderTimerId !== null) return;
  snapshotRenderTimerId = window.setTimeout(() => {
    snapshotRenderTimerId = null;
    refreshEditorViewParts(["slides", "stage"]);
    updateTopbarStatusAndActions();
    renderMobileBar();
  }, SNAPSHOT_RENDER_THROTTLE_MS);
}

function updateNativePreviewTask(taskKey, partial) {
  state.nativePreviewTasks = {
    ...state.nativePreviewTasks,
    [taskKey]: { ...state.nativePreviewTasks[taskKey], ...partial },
  };
  scheduleSnapshotRender();
}

function updateSnapshotJob(partial) {
  state.snapshotJob = { ...state.snapshotJob, ...partial };
  scheduleSnapshotRender();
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

function getSnapshotCount(project = getProject()) {
  if (!project || !Array.isArray(project.slides)) return 0;
  return project.slides.reduce((count, _, index) => count + (state.slideSnapshots[index] ? 1 : 0), 0);
}

function hasAllSlideSnapshots(project = getProject()) {
  if (!project || !Array.isArray(project.slides) || project.slides.length === 0) return false;
  return getSnapshotCount(project) >= project.slides.length;
}

function getMissingSnapshotIndices(project = getProject()) {
  if (!project || !Array.isArray(project.slides)) return [];
  return project.slides.reduce((indices, _, index) => {
    if (!state.slideSnapshots[index]) indices.push(index);
    return indices;
  }, []);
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

function formatTaskSlideLabel(indices) {
  if (!Array.isArray(indices) || indices.length === 0) return "";
  const labels = indices.map((v) => Number(v) + 1).filter((v) => Number.isInteger(v) && v > 0);
  if (labels.length === 0) return "";
  return labels.length === 1 ? `第 ${labels[0]} 页` : `第 ${labels[0]}-${labels.at(-1)} 页`;
}

function normalizeRequestedPreviewIndices(project, indices) {
  if (!project || !Array.isArray(project.slides) || !Array.isArray(indices)) return [];
  const unique = new Set();
  indices.forEach((value) => {
    const index = Number(value);
    if (Number.isInteger(index) && index >= 0 && index < project.slides.length) unique.add(index);
  });
  return [...unique].sort((a, b) => a - b);
}

function buildSourceIndicesForPreparedSource(preparedSource, requestedIndices) {
  if (!Array.isArray(preparedSource?.projectIndices) || preparedSource.projectIndices.length === 0) {
    return requestedIndices;
  }
  const lookup = new Map(preparedSource.projectIndices.map((projectIndex, localIndex) => [projectIndex, localIndex]));
  return requestedIndices.map((index) => lookup.get(index)).filter((v) => Number.isInteger(v) && v >= 0);
}

function syncProjectVisualTrack(project, visualTrack) {
  if (!project || !visualTrack) return;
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
}

function markProjectVisualTrackError(project, message) {
  if (!project) return;
  syncProjectVisualTrack(project, {
    ...buildPendingVisualTrack({ sourceFileName: project.visualSourceFileName || project.sourceFileName }),
    label: "画面轨回退到兼容模式",
    summary: "原页快照生成失败，当前只能使用兼容预览；口播稿仍只使用原始 PPTX 文本。",
    status: "error",
    warnings: [message],
  });
}

function syncPreviewSourceFromManifest(manifest, options = {}) {
  if (!manifest) return;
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
      buildVisualTrackFromManifest(manifest, {
        sourceFileName: manifest.sourceFileName || options.project.visualSourceFileName || options.project.sourceFileName,
      }),
    );
  }
}

async function getPreparedRangeVisualSource(project, requestedIndices) {
  if (!supportsQuickLookLeadPreview()) {
    return null;
  }

  const normalizedIndices = normalizeRequestedPreviewIndices(project, requestedIndices);
  if (!sourcePptxBytes || normalizedIndices.length === 0) {
    return null;
  }

  const cacheKey = normalizedIndices.join(",");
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
      message: `高保真生成中（${formatTaskSlideLabel(normalizedIndices)}）`,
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
  if (preparedVisualSource) return preparedVisualSource;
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
      if (rangeSource) return rangeSource;
    } catch (error) {
      console.warn("Falling back while waiting for ranged native preview", error);
    }
  }

  if (!preparedVisualSourcePromise) {
    preparedVisualSourcePromise = (async () => {
      if (nativePreviewBundlePromise) {
        try {
          const bundle = nativePreviewBundleResult || (await nativePreviewBundlePromise);
          if (bundle?.htmlUrl) {
            return prepareNativePreviewSource(bundle);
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

async function ensureSlideSnapshots(indices, options = {}) {
  const project = options.project || getProject();
  if (!project || !Array.isArray(project.slides) || project.slides.length === 0) return 0;

  const missingIndices = (Array.isArray(indices) ? indices : []).filter(
    (index) => Number.isInteger(index) && !state.slideSnapshots[index],
  );
  if (missingIndices.length === 0) return 0;

  const expectedProjectId = options.projectId || project.id;
  const taskToken = options.taskToken ?? snapshotTaskToken;
  const completedBefore = getSnapshotCount(project);
  const totalSlides = project.slides.length;
  let completedLocal = 0;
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

  const preparedSource = await getPreparedVisualSource({ project, indices: missingIndices });
  if (taskToken !== snapshotTaskToken || getProject()?.id !== expectedProjectId) return 0;

  const snapshotFactory = preparedSource.kind === "native" ? createNativePreviewSnapshots : createSlideVisualSnapshots;
  const sourceIndices = buildSourceIndicesForPreparedSource(preparedSource, missingIndices);
  if (sourceIndices.length === 0) return 0;

  await snapshotFactory(preparedSource, {
    indices: sourceIndices,
    yieldEvery: options.yieldEvery || SNAPSHOT_BACKGROUND_BATCH_SIZE,
    onProgress(progress) {
      if (taskToken !== snapshotTaskToken || getProject()?.id !== expectedProjectId || !background) return;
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
      if (index === state.selectedSlideIndex || completedLocal % SNAPSHOT_BACKGROUND_BATCH_SIZE === 0) {
        scheduleSnapshotRender();
      }
    },
  });

  if (taskToken !== snapshotTaskToken || getProject()?.id !== expectedProjectId) return completedLocal;

  const completedSlides = getSnapshotCount(project);
  updateSnapshotJob({
    status: completedSlides >= totalSlides ? "done" : "running",
    progress: completedSlides / Math.max(totalSlides, 1),
    message:
      completedSlides >= totalSlides
        ? `原页快照已就绪（${completedSlides}/${totalSlides}）`
        : options.message || `正在后台准备原页快照（${completedSlides}/${totalSlides}）`,
    completedSlides,
    totalSlides,
  });

  if (completedSlides >= totalSlides) {
    window.setTimeout(() => {
      if (state.snapshotJob.status === "done" && getProject()?.id === expectedProjectId) {
        resetSnapshotJob();
        refreshEditorViewParts(["stage"]);
      }
    }, 1800);
  }

  return completedLocal;
}

function startBackgroundSnapshotGeneration(project) {
  if (!project) return Promise.resolve(0);
  const missingIndices = getMissingSnapshotIndices(project);
  if (missingIndices.length === 0) {
    resetSnapshotJob();
    return Promise.resolve(0);
  }
  const taskToken = snapshotTaskToken;
  const taskProjectId = project.id;
  snapshotBackgroundPromise = ensureSlideSnapshots(missingIndices, {
    project,
    projectId: taskProjectId,
    taskToken,
    background: true,
    yieldEvery: SNAPSHOT_BACKGROUND_BATCH_SIZE,
  }).catch((error) => {
    if (taskToken === snapshotTaskToken && getProject()?.id === taskProjectId) {
      console.error(error);
      updateSnapshotJob({
        status: "error",
        message: error instanceof Error ? error.message : "原页快照后台生成失败。",
      });
    }
    return 0;
  });
  return snapshotBackgroundPromise;
}

function applyServerRenderedSnapshots(project, serverResult) {
  const renderedSnapshots = Array.isArray(serverResult?.snapshots) ? serverResult.snapshots : [];
  if (renderedSnapshots.length === 0) return 0;

  clearSlideSnapshots();
  const nextSnapshots = [];
  for (const item of renderedSnapshots) {
    const index = Number(item?.index);
    if (!Number.isInteger(index) || index < 0 || !item?.url) continue;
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
  updateNativePreviewTask("lead", { status: "idle", message: "" });
  updateNativePreviewTask("full", { status: "idle", message: "" });
  syncPreviewSourceFromManifest(nativePreviewBundleResult, { project });
  resetSnapshotJob();
  return renderedSnapshots.length;
}

// ---------- Audio Preview (Merged Audition + Global Preview) ----------

function clearPreviewAudioCache() {
  previewAudioCache.clear();
}

function stopActivePreviewAudio() {
  if (previewSourceNode) {
    previewSourceNode.onended = null;
    try {
      previewSourceNode.stop();
    } catch {
      // already stopped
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

function getSlideAudioSignature(project, slide) {
  const providerId = getEffectiveTtsProvider(project, state.aiSettings);
  const voiceKey =
    providerId === "custom"
      ? `${state.aiSettings?.customTtsBaseUrl || ""}:${state.aiSettings?.customTtsModel || ""}:${project?.customTtsVoice || state.aiSettings?.customTtsVoice || ""}`
      : `${providerId === "azure" ? state.aiSettings?.azureRegion || "" : "edge"}:${String(project?.edgeVoice || state.aiSettings?.edgeTtsVoice || DEFAULT_EDGE_TTS_VOICE)}`;
  const rate = String(state.aiSettings?.edgeTtsRate || "+0%");
  return `${providerId}::${voiceKey}::${rate}::${project?.sentencePauseMs ?? 250}::${project?.slidePauseMs ?? 450}::${slide?.id || ""}::${String(slide?.narration || "").trim()}`;
}

function getPreviewElapsedSec() {
  if (state.preview.mode === "idle") return 0;
  if (previewAudioContext && state.preview.audioStartedAtSec > 0) {
    return Math.max(0, previewAudioContext.currentTime - state.preview.audioStartedAtSec);
  }
  if (state.preview.startedAt > 0) {
    return Math.max(0, (Date.now() - state.preview.startedAt) / 1000);
  }
  return 0;
}

function updateProgressUi(project) {
  if (!project) return;
  const activeIndex = state.preview.mode === "idle" ? state.selectedSlideIndex : state.preview.currentIndex;
  const activeSlide = project.slides[Math.min(Math.max(0, activeIndex), project.slides.length - 1)];
  const bar = APP.querySelector("[data-preview-progress]");
  const caption = APP.querySelector("[data-live-caption]");
  if (!activeSlide || !caption) return;

  if (state.preview.mode === "idle") {
    if (bar) bar.style.width = "0%";
    caption.textContent = project.subtitleEnabled
      ? getCaptionTextAtTime(activeSlide.narration, activeSlide.durationSec, 0) || "字幕在此显示"
      : "";
    return;
  }

  const durationSec = Math.max(state.preview.activeDurationSec || activeSlide.durationSec || 0.1, 0.1);
  const elapsedSec = getPreviewElapsedSec();
  const progress = Math.min(1, elapsedSec / durationSec);
  if (bar) bar.style.width = `${progress * 100}%`;
  caption.textContent = project.subtitleEnabled
    ? getCaptionTextAtTime(activeSlide.narration, durationSec, elapsedSec) || "字幕在此显示"
    : "";
}

function stopPreview(shouldUpdateUi = true) {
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
  if (shouldUpdateUi) {
    updateTopbarStatusAndActions();
    refreshEditorViewParts(["script-head-only", "stage"]);
    updateProgressUi(getProject());
  }
}

async function ensurePreviewAudioAssets(project, slides, scopeLabel) {
  const requestedSlides = (Array.isArray(slides) ? slides : []).filter(Boolean);
  if (requestedSlides.length === 0) return [];
  const missingSlides = requestedSlides.filter((slide) => !previewAudioCache.has(getSlideAudioSignature(project, slide)));
  if (missingSlides.length > 0) {
    const audioContext = await ensurePreviewAudioContext();
    setBusy(true, scopeLabel);
    try {
      const pendingSlides = new Map(missingSlides.map((slide) => [slide.id, slide]));
      const decodedAssets = await preloadAudioAssets(
        { ...project, slides: missingSlides },
        audioContext,
        (progress) => {
          state.busyMessage = progress.message || scopeLabel;
          renderToasts();
        },
      );
      decodedAssets.forEach((asset) => {
        const matchedSlide = pendingSlides.get(asset.slideId);
        if (matchedSlide) {
          previewAudioCache.set(getSlideAudioSignature(project, matchedSlide), asset);
        }
      });
    } finally {
      setBusy(false, "");
    }
  }
  return requestedSlides
    .map((slide) => previewAudioCache.get(getSlideAudioSignature(project, slide)))
    .filter(Boolean);
}

async function playPreviewSlide(project, index, mode, token) {
  if (token !== previewPlaybackToken) return;
  const slide = project.slides[index];
  if (!slide) {
    stopPreview();
    return;
  }

  const audioContext = await ensurePreviewAudioContext();
  if (token !== previewPlaybackToken) return;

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

  if (state.preview.timerId !== null) window.clearInterval(state.preview.timerId);
  state.preview.timerId = window.setInterval(() => {
    const cur = getProject();
    if (!cur) {
      stopPreview();
      return;
    }
    updateProgressUi(cur);
  }, PREVIEW_TICK_MS);

  updateTopbarStatusAndActions();
  refreshEditorViewParts(["slides", "stage", "script"]);

  sourceNode.onended = () => {
    if (token !== previewPlaybackToken) return;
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
  if (!project) return;
  stopPreview(false);
  const token = ++previewPlaybackToken;
  const startIndex = mode === "global" ? 0 : state.selectedSlideIndex;
  const requestedSlides = mode === "global" ? project.slides : [project.slides[startIndex]].filter(Boolean);

  state.preview.mode = mode;
  state.preview.currentIndex = startIndex;
  state.selectedSlideIndex = startIndex;
  updateTopbarStatusAndActions();
  refreshEditorViewParts(["script-head-only"]);

  try {
    await ensurePreviewAudioAssets(
      project,
      requestedSlides,
      mode === "global" ? "正在合成整套预览语音..." : "正在合成当前页试听语音...",
    );
    if (token !== previewPlaybackToken) return;
    await playPreviewSlide(project, startIndex, mode, token);
  } catch (error) {
    if (token !== previewPlaybackToken) return;
    stopPreview(true);
    setError(error instanceof Error ? error.message : "预览语音加载失败。");
  }
}

// ---------- Narration Refinement & Review ----------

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

async function requestNarrationRefinement(project, slides, options = {}) {
  const visionEnabled =
    options.visionScriptEnabledOverride !== undefined
      ? Boolean(options.visionScriptEnabledOverride)
      : Boolean(project.visionScriptEnabled);

  const response = await fetch("/api/narration/refine", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId: project.id,
      projectTitle: project.title,
      templateId: state.aiSettings?.narrationTemplate || project.narrationTemplate || "training",
      lengthMode: state.aiSettings?.narrationLength || project.narrationLength || "standard",
      customPrompt: state.aiSettings?.narrationCustomPrompt || project.narrationCustomPrompt || "",
      visionScriptEnabled: visionEnabled,
      visionMinTextLength: Number.isFinite(Number(state.aiSettings?.visionMinTextLength))
        ? Number(state.aiSettings.visionMinTextLength)
        : Number(project.visionMinTextLength || 30),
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
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      projectId: project.id,
      projectTitle: project.title,
      templateId: state.aiSettings?.narrationTemplate || project.narrationTemplate || "training",
      lengthMode: state.aiSettings?.narrationLength || project.narrationLength || "standard",
      customPrompt: state.aiSettings?.narrationCustomPrompt || project.narrationCustomPrompt || "",
      slides: project.slides.map((slide, index) =>
        serializeSlideForNarrationReview(slide, {
          previousTitle: index > 0 ? project.slides[index - 1]?.title : "",
          nextTitle: project.slides[index + 1]?.title || "",
        }),
      ),
    }),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? "整套口播稿一致性审校失败。");
  }
  return payload;
}

async function refineNarrationWithApi(options = {}) {
  const project = getProject();
  if (!project) return false;

  const scope = options.scope === "slide" ? "slide" : "all";
  const selection = collectNarrationRefinementCandidates(project, {
    scope,
    selectedSlideIndex: state.selectedSlideIndex,
  });
  const candidateSlides = selection.slides;
  const skippedLockedCount = selection.skippedLockedCount;

  if (candidateSlides.length === 0) {
    if (scope === "all") {
      setNotice(
        skippedLockedCount > 0
          ? `整套润色已自动跳过 ${skippedLockedCount} 页人工锁定稿，没有可继续润色的页面。`
          : "当前没有可润色的页面。",
      );
      return true;
    }
    return false;
  }

  state.error = "";
  setBusy(true, scope === "slide" ? "正在润色当前页口播稿..." : "正在润色整套口播稿...");

  try {
    const narrationById = new Map();
    const slideProviderById = new Map();
    let providerLabel = "";
    let fallbackLabel = "";
    let finalProvider = "";
    let reviewProviderLabel = "";
    let reviewRevisedCount = 0;
    let visionSlideCount = 0;

    const batches = [];
    for (let i = 0; i < candidateSlides.length; i += NARRATION_BATCH_SIZE) {
      batches.push(candidateSlides.slice(i, i + NARRATION_BATCH_SIZE));
    }

    for (let b = 0; b < batches.length; b += 1) {
      const currentBatch = batches[b];
      const processed = b * NARRATION_BATCH_SIZE;
      state.busyMessage =
        scope === "slide"
          ? "正在润色当前页口播稿..."
          : `正在并发润色讲稿（${processed + 1}-${Math.min(processed + currentBatch.length, candidateSlides.length)}/${candidateSlides.length}）...`;
      renderToasts();

      const payload = await requestNarrationRefinement(project, currentBatch, options);
      visionSlideCount += Number(payload.visionCount || 0);
      (Array.isArray(payload.slides) ? payload.slides : []).forEach((item) => {
        narrationById.set(item.id, item.narration);
        if (item.provider) slideProviderById.set(item.id, item.provider);
      });
      providerLabel = providerLabel || payload.providerLabel || "大模型";
      fallbackLabel = fallbackLabel || payload.fallbackLabel || "";
      finalProvider = finalProvider || payload.provider || "remote-llm";

      updateProject(
        (draft) => {
          draft.slides.forEach((slide) => {
            const narration = narrationById.get(slide.id);
            if (narration) {
              markAiNarration(slide, narration, {
                provider: slideProviderById.get(slide.id) || finalProvider,
              });
            }
          });
        },
        { parts: ["slides", "script", "stage"] },
      );
    }

    if (scope === "all" && candidateSlides.length > 1) {
      state.busyMessage = "正在进行整套讲稿一致性审校...";
      renderToasts();
      try {
        const reviewPayload = await requestNarrationReview(getProject());
        reviewProviderLabel = reviewPayload.providerLabel || providerLabel || "大模型";
        reviewRevisedCount = Array.isArray(reviewPayload.slides) ? reviewPayload.slides.length : 0;
        if (reviewRevisedCount > 0) {
          const reviewedMap = new Map(
            reviewPayload.slides
              .map((s) => [String(s.id || ""), String(s.narration || "")])
              .filter((e) => e[0] && e[1]),
          );
          updateProject(
            (draft) => {
              draft.slides.forEach((slide) => {
                const narration = reviewedMap.get(slide.id);
                if (narration) {
                  markAiNarration(slide, narration, {
                    provider: reviewPayload.provider || finalProvider || "remote-llm",
                  });
                }
              });
            },
            { parts: ["slides", "script", "stage"] },
          );
        }
      } catch (reviewError) {
        console.warn("Narration review step failed:", reviewError);
      }
    }

    const parts = [`已使用 ${providerLabel} 润色${scope === "slide" ? "当前页" : "整套"}讲稿`];
    if (fallbackLabel) parts.push(`由 ${fallbackLabel} 自动切换`);
    if (visionSlideCount > 0) parts.push(`${visionSlideCount} 页由视觉模型看图生成`);
    if (scope === "all" && skippedLockedCount > 0) parts.push(`已跳过 ${skippedLockedCount} 页锁定稿`);
    if (scope === "all" && reviewRevisedCount > 0) parts.push(`${reviewProviderLabel} 审校修订 ${reviewRevisedCount} 页`);

    setBusy(false, "");
    setNotice(`${parts.join("，")}。`);
    return true;
  } catch (error) {
    setBusy(false, "");
    setError(error instanceof Error ? error.message : "口播稿润色失败。");
    return false;
  }
}

async function persistImportScriptModePreference(mode) {
  try {
    const response = await fetch("/api/settings", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-PPT-Studio-Settings": "1",
      },
      body: JSON.stringify({ importScriptMode: mode }),
    });
    if (response.ok) {
      const updated = await response.json().catch(() => null);
      if (updated) {
        state.aiSettings = { ...state.aiSettings, ...updated };
      }
    }
  } catch (error) {
    console.warn("Failed to persist importScriptMode:", error);
  }
}

async function handleImportScriptChoice(mode) {
  const remember = Boolean(state.ui.rememberImportScriptMode);
  state.ui.showImportScriptCard = false;
  state.ui.rememberImportScriptMode = false;
  refreshEditorViewParts(["import-card"]);

  if (remember) {
    void persistImportScriptModePreference(mode);
  }

  if (mode === "vision") {
    updateProject((draft) => {
      draft.visionScriptEnabled = true;
    }, { render: false });
    await refineNarrationWithApi({ scope: "all", visionScriptEnabledOverride: true });
    return;
  }
  if (mode === "refine") {
    updateProject((draft) => {
      draft.visionScriptEnabled = false;
    }, { render: false });
    await refineNarrationWithApi({ scope: "all", visionScriptEnabledOverride: false });
    return;
  }
  setNotice("已保留初始草稿，你可以逐页编辑或随时点击「润色本页 / 润色整套」。");
}

// ---------- PPTX Import Flow ----------

async function importProjectFile(pptxFile) {
  if (!(pptxFile instanceof File)) return;
  await flushServerDraftSave();
  stopPreview(false);
  clearPreviewAudioCache();
  resetSourcePptxSession();
  clearSlideSnapshots();
  if (supportsProjectLibrary()) {
    await clearDraftProjectAssets().catch(() => undefined);
  }

  state.error = "";
  state.ui.showImportScriptCard = false;
  setBusy(true, `正在导入 ${pptxFile.name}：解析内容并生成原页画面...`);

  try {
    const importToken = snapshotTaskToken;
    const bytes = new Uint8Array(await pptxFile.arrayBuffer());
    sourcePptxBytes = bytes;
    const deck = parsePptxBytes(bytes, { fileName: pptxFile.name });
    const project = buildProjectFromDeck(deck, {
      sourceFileName: pptxFile.name,
      visualSourceFileName: pptxFile.name,
      aiSettings: state.aiSettings,
    });
    state.project = project;
    state.selectedSlideIndex = 0;
    state.videoExport = null;
    state.saveStatus = "dirty";
    persistDraft(project, { skipServer: true });
    navigateTo("editor", project.id);

    let usedServerSnapshots = false;
    let serverPptxResult = null;
    let fallbackManifestFromServer = null;

    try {
      state.busyMessage = "正在由服务端直出 1080p 页图...";
      renderToasts();
      serverPptxResult = await requestServerPptxSnapshots(project.id, pptxFile.name, bytes);
    } catch (serverError) {
      if (serverError?.manifest?.htmlUrl) {
        fallbackManifestFromServer = serverError.manifest;
      }
      console.warn("Server PPTX direct snapshots unavailable, falling back to preview bundle", serverError);
    }

    if (importToken !== snapshotTaskToken) return;

    if (serverPptxResult && Array.isArray(serverPptxResult.snapshots) && serverPptxResult.snapshots.length > 0) {
      applyServerRenderedSnapshots(project, serverPptxResult);
      usedServerSnapshots = true;
    } else {
      nativePreviewBundlePromise = (
        fallbackManifestFromServer
          ? Promise.resolve(fallbackManifestFromServer)
          : requestNativePreviewBundle(pptxFile.name, bytes)
      )
        .then((manifest) => {
          if (importToken !== snapshotTaskToken) return manifest;
          nativePreviewBundleResult = manifest;
          syncPreviewSourceFromManifest(manifest, { project: getProject() });
          updateNativePreviewTask("full", { status: "ready", message: "整份高保真已就绪" });
          return manifest;
        })
        .catch((error) => {
          console.warn("Native preview unavailable, falling back to browser visuals", error);
          if (importToken === snapshotTaskToken) {
            updateNativePreviewTask("full", {
              status: "error",
              message: error instanceof Error ? `原生预览失败：${error.message}` : "原生预览失败",
            });
            markProjectVisualTrackError(getProject(), error instanceof Error ? error.message : "原生预览失败");
            state.previewSource = {
              engine: "browser-fallback",
              label: "浏览器近似重建",
              fidelity: "low",
              approximate: true,
              fallbackLabel: "",
              warnings: ["未检测到独立渲染引擎，复杂 PPT 排版可能偏差。"],
            };
            refreshEditorViewParts(["stage"]);
          }
          return null;
        });

      updateNativePreviewTask("full", { status: "running", message: "整份原页预览后台生成中" });
      const leadIndices = Array.from({ length: Math.min(SNAPSHOT_IMPORT_LEAD_COUNT, project.slides.length) }, (_, i) => i);
      void ensureSlideSnapshots(leadIndices, {
        project,
        projectId: project.id,
        taskToken: snapshotTaskToken,
        background: true,
        yieldEvery: 1,
      });
      void startBackgroundSnapshotGeneration(project);
    }

    // Immediately persist the new project to server so it appears in Projects library
    await performServerDraftSave(project);
    setBusy(false, "");
    renderAll();

    // Post-import script generation choice card / remembered default (§2-6)
    const defaultMode = String(state.aiSettings?.importScriptMode || "ask").toLowerCase();
    const canVision = Boolean(state.aiSettings?.qwenConfigured) && usedServerSnapshots;
    const canRefine = Boolean(state.aiSettings?.deepseekConfigured || state.aiSettings?.qwenConfigured);

    if (defaultMode === "vision" && canVision) {
      setNotice(`已导入 ${project.slides.length} 页 PPT，按全局默认开始看图写稿...`);
      void handleImportScriptChoice("vision");
    } else if (defaultMode === "refine" && canRefine) {
      setNotice(`已导入 ${project.slides.length} 页 PPT，按全局默认开始 AI 润色...`);
      void handleImportScriptChoice("refine");
    } else if (defaultMode === "manual") {
      setNotice(`已导入 ${project.slides.length} 页 PPT，当前保留初始讲稿。`);
    } else {
      state.ui.showImportScriptCard = true;
      refreshEditorViewParts(["import-card"]);
      setNotice(
        usedServerSnapshots
          ? `已导入 ${project.slides.length} 页 PPT（服务端直出 1080p 页图已就绪）。`
          : `已导入 ${project.slides.length} 页 PPT，原页快照正在后台补齐。`,
      );
    }
  } catch (error) {
    console.error(error);
    setBusy(false, "");
    setError(error instanceof Error ? error.message : "PPT 解析失败，请更换文件后重试。");
  }
}

async function handleDroppedFiles(fileList) {
  const files = Array.from(fileList || []);
  const pptxFile = files.find((f) => /\.pptx$/i.test(f.name));
  if (!pptxFile) {
    setError("请拖入 .pptx 文件。");
    return;
  }

  // §2-9: Confirm before replacing when editor already has an active project
  if (state.route.view === "editor" && state.project && state.project.slides?.length > 0) {
    const confirmed = await showConfirmDialog({
      title: "导入新的 PPTX 项目",
      message: `确定导入「${pptxFile.name}」吗？将新建项目并打开，当前项目已自动保存，不会丢失。`,
      confirmLabel: "导入新项目",
    });
    if (!confirmed) return;
  }

  await importProjectFile(pptxFile);
}

// ---------- Projects Library & Plan Export ----------

function downloadTextFile(name, content, mimeType) {
  const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function exportProjectPlanFiles(project) {
  if (!project) return;
  const plan = buildRenderPlan(project);
  const safeTitle = String(project.title || "project").replace(/[\\/:*?"<>|]/g, "-");
  downloadTextFile(`${safeTitle}-render-plan.json`, JSON.stringify(plan, null, 2), "application/json");
  downloadTextFile(`${safeTitle}-captions.srt`, generateSrtCaptions(project), "text/plain;charset=utf-8");
  setNotice("已导出渲染方案 JSON 与 SRT 字幕文件。");
}

function handleDownloadNarrationExport() {
  state.ui.openExportScriptMenu = false;
  renderTopbar();
  const project = getProject();
  if (!project || !project.slides?.length) return;
  const content = buildNarrationExport(project);
  const fileName = buildNarrationExportFileName(project);
  downloadTextFile(fileName, content, "text/markdown;charset=utf-8");
  setNotice(`已下载讲稿文件：${fileName}`);
}

async function handleCopyNarrationExport() {
  state.ui.openExportScriptMenu = false;
  renderTopbar();
  const project = getProject();
  if (!project || !project.slides?.length) return;
  const content = buildNarrationExport(project);
  const fileName = buildNarrationExportFileName(project);
  try {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function") {
      throw new Error("clipboard unavailable");
    }
    await navigator.clipboard.writeText(content);
    setNotice(`已复制全套讲稿（共 ${project.slides.length} 页），可直接粘贴到网页 AI 润色。`);
  } catch {
    downloadTextFile(fileName, content, "text/markdown;charset=utf-8");
    setNotice(`剪贴板不可用，已自动下载讲稿文件：${fileName}`);
  }
}

async function handleImportNarrationDialog() {
  const project = getProject();
  if (!project || !project.slides?.length) return;
  if (state.ui.openExportScriptMenu || state.ui.openQueuePopover || state.ui.openScriptMenu) {
    state.ui.openExportScriptMenu = false;
    state.ui.openQueuePopover = false;
    state.ui.openScriptMenu = false;
    renderTopbar();
    refreshEditorViewParts(["script-head-only"]);
  }

  const parsed = await showImportNarrationDialog(project);
  if (!parsed) return;

  if (state.preview.mode !== "idle") stopPreview(false);
  if (
    document.activeElement instanceof HTMLTextAreaElement &&
    document.activeElement.getAttribute("data-field") === "narration"
  ) {
    document.activeElement.blur();
  }

  let importSummary = null;
  updateProject(
    (draft) => {
      importSummary = applyNarrationImport(draft, parsed);
    },
    { parts: ["slides", "stage", "script"] },
  );

  if (importSummary) {
    setNotice(formatNarrationImportSummary(importSummary));
  }
}

async function exportProjectPlanById(projectId) {
  if (!projectId) return;
  if (state.project?.id === projectId) {
    exportProjectPlanFiles(state.project);
    return;
  }
  setBusy(true, "正在读取项目导出方案...");
  try {
    const loaded = await loadServerProject(projectId);
    exportProjectPlanFiles(normalizeProjectDraft(loaded.project));
  } catch (error) {
    setError(error instanceof Error ? error.message : "导出方案失败。");
  } finally {
    setBusy(false, "");
  }
}

async function refreshCompletedLibrary(options = {}) {
  if (!supportsProjectLibrary()) return;
  const silent = options.silent === true;
  if (!silent) {
    state.library.loading = true;
    state.library.error = "";
    if (state.route.view === "projects") renderCurrentView();
  }
  try {
    state.library.items = await listCompletedProjects();
    state.library.error = "";
  } catch (error) {
    console.error(error);
    state.library.error = error instanceof Error ? error.message : "项目库读取失败。";
  } finally {
    state.library.loading = false;
    if (state.route.view === "projects" || state.route.view === "exports") {
      renderCurrentView();
    }
  }
}

async function openCompletedProjectEntry(id, options = {}) {
  if (!id) return;
  setBusy(true, "正在加载项目...");
  state.error = "";
  try {
    const entry = await loadCompletedProject(id);
    stopPreview(false);
    clearPreviewAudioCache();
    resetSourcePptxSession();
    clearSlideSnapshots();
    state.project = normalizeProjectDraft(entry.project);
    state.slideSnapshots = entry.slideSnapshots;
    state.selectedSlideIndex = 0;
    state.videoExport = entry.videoExport || state.project.videoExport || null;
    state.saveStatus = "saved";
    state.ui.showImportScriptCard = false;
    persistDraft(state.project, { skipServer: true });
    setBusy(false, "");
    if (!options.fromRoute) {
      navigateTo("editor", state.project.id);
    } else {
      renderAll();
    }
  } catch (error) {
    console.error(error);
    setBusy(false, "");
    setError(error instanceof Error ? error.message : "项目加载失败。");
    if (options.fromRoute) {
      renderAll();
    }
  }
}

async function handleRenameProjectCard(projectId) {
  const item = state.library.items.find((p) => p.id === projectId);
  if (!item) return;
  const nextTitle = await showRenameDialog(item.displayTitle || item.title || "");
  if (!nextTitle || nextTitle === (item.displayTitle || item.title)) return;
  setBusy(true, "正在重命名项目...");
  try {
    await renameServerProject(projectId, nextTitle);
    if (state.project?.id === projectId) {
      state.project.title = nextTitle;
      state.project.displayTitle = nextTitle;
      persistDraft(state.project, { skipServer: true });
    }
    await refreshCompletedLibrary({ silent: true });
    if (state.route.view === "projects") renderCurrentView();
    setNotice(`项目已重命名为「${nextTitle}」。`);
  } catch (error) {
    setError(error instanceof Error ? error.message : "重命名失败。");
  } finally {
    setBusy(false, "");
  }
}

async function handleDeleteProjectCard(projectId) {
  const item = state.library.items.find((p) => p.id === projectId);
  const title = item?.displayTitle || item?.title || projectId;
  const ok = await showConfirmDialog({
    title: "删除项目",
    message: `确定要删除项目「${title}」吗？此操作会移除服务端项目与快照，但不会删除成品库中已导出的 MP4。`,
    confirmLabel: "删除项目",
    danger: true,
  });
  if (!ok) return;

  setBusy(true, "正在删除项目...");
  try {
    await deleteCompletedProject(projectId);
    if (state.project?.id === projectId || state.project?.libraryEntryId === projectId) {
      state.project = null;
      clearSlideSnapshots();
      localStorage.removeItem(STORAGE_KEY);
    }
    state.library.selectedIds = (state.library.selectedIds || []).filter((id) => id !== projectId);
    await refreshCompletedLibrary({ silent: true });
    if (state.route.view === "projects") renderCurrentView();
    setNotice(`已删除项目「${title}」。`);
  } catch (error) {
    setError(error instanceof Error ? error.message : "删除项目失败。");
  } finally {
    setBusy(false, "");
  }
}

async function hydrateCurrentProjectSnapshotsFromLibrary() {
  const project = getProject();
  const targetId = project?.libraryEntryId || project?.id;
  if (!targetId || getSnapshotCount(project) > 0) return;
  try {
    const entry = await loadServerProject(targetId);
    if (!entry || !Array.isArray(entry.slideSnapshots) || entry.slideSnapshots.length === 0) return;
    clearSlideSnapshots();
    state.slideSnapshots = entry.slideSnapshots;
    state.videoExport = state.videoExport || entry.videoExport || null;
    refreshEditorViewParts(["slides", "stage", "latest-video"]);
    updateTopbarStatusAndActions();
    renderMobileBar();
  } catch {
    // ignore hydration misses
  }
}

async function hydrateCurrentProjectSnapshotsFromDraftAssets() {
  const project = getProject();
  if (!project?.id || getSnapshotCount(project) > 0 || !supportsProjectLibrary()) return;
  try {
    const draftAssets = await loadDraftProjectAssets(project.id);
    if (!draftAssets?.slideSnapshots?.length) return;
    clearSlideSnapshots();
    state.slideSnapshots = draftAssets.slideSnapshots;
    refreshEditorViewParts(["slides", "stage"]);
    updateTopbarStatusAndActions();
    renderMobileBar();
  } catch {
    // ignore draft asset hydration misses
  }
}

async function checkLegacyLocalProjectsForImport() {
  if (state.legacyImport.dismissed) return;
  const serverIds = new Set(state.library.items.map((item) => item.id));
  const legacyItems = await listLegacyLocalProjects(serverIds);
  state.legacyImport.items = legacyItems;
  if (legacyItems.length > 0 && state.route.view === "projects") {
    renderCurrentView();
  }
}

async function runLegacyLocalProjectsImport() {
  if (state.legacyImport.importing) return;
  state.legacyImport.importing = true;
  if (state.route.view === "projects") renderCurrentView();
  try {
    const serverIds = new Set(state.library.items.map((item) => item.id));
    const result = await importLegacyLocalProjectsToServer(serverIds);
    await refreshCompletedLibrary({ silent: true });
    const nextIds = new Set(state.library.items.map((item) => item.id));
    state.legacyImport.items = await listLegacyLocalProjects(nextIds);
    setNotice(result.importedCount > 0 ? `已成功导入 ${result.importedCount} 个本地旧项目到服务端。` : "没有需要导入的旧项目。");
  } catch (error) {
    setError(error instanceof Error ? error.message : "导入旧项目失败。");
  } finally {
    state.legacyImport.importing = false;
    if (state.route.view === "projects") renderCurrentView();
  }
}

// ---------- BGM ----------

async function handleBgmFileSelected(file) {
  const project = getProject();
  if (!project || !(file instanceof File)) return;
  setBusy(true, `正在上传背景音乐 ${file.name}...`);
  try {
    const result = await uploadProjectBgm(project.id, file);
    updateProject(
      (draft) => {
        draft.bgmFileName = result.fileName || file.name;
        draft.bgmEnabled = true;
      },
      { parts: ["sound"] },
    );
    setNotice(`背景音乐「${result.fileName || file.name}」已上传并启用。`);
  } catch (error) {
    setError(error instanceof Error ? error.message : "上传背景音乐失败。");
  } finally {
    setBusy(false, "");
  }
}

async function handleRemoveProjectBgm() {
  const project = getProject();
  if (!project) return;
  setBusy(true, "正在移除背景音乐...");
  try {
    await removeProjectBgm(project.id);
    updateProject(
      (draft) => {
        draft.bgmFileName = "";
        draft.bgmEnabled = false;
      },
      { parts: ["sound"] },
    );
    setNotice("已移除背景音乐。");
  } catch (error) {
    setError(error instanceof Error ? error.message : "移除背景音乐失败。");
  } finally {
    setBusy(false, "");
  }
}

// ---------- Exports & Disk Cleanup ----------

async function refreshExportFiles(options = {}) {
  const silent = options.silent === true;
  if (!silent) {
    state.exports.loading = true;
    state.exports.error = "";
    if (state.route.view === "exports") renderCurrentView();
  }
  try {
    state.exports.items = await listServerExports();
    state.exports.error = "";
  } catch (error) {
    state.exports.error = error instanceof Error ? error.message : "成品列表读取失败。";
  } finally {
    state.exports.loading = false;
    if (state.route.view === "exports") {
      const viewRoot = getRegion("view-root");
      updateExportsDiskBar(viewRoot, state);
      updateExportsList(viewRoot, state);
    }
  }
}

async function refreshDiskUsage() {
  state.diskUsage.loading = true;
  if (state.route.view === "exports") {
    updateExportsDiskBar(getRegion("view-root"), state);
  }
  try {
    const response = await fetch("/api/disk/usage", { cache: "no-store" });
    const payload = await response.json().catch(() => null);
    if (response.ok && payload?.ok) {
      state.diskUsage.data = payload;
    }
  } catch {
    // non-fatal
  } finally {
    state.diskUsage.loading = false;
    if (state.route.view === "exports") {
      updateExportsDiskBar(getRegion("view-root"), state);
    }
  }
}

async function handleRunDiskCleanup() {
  if (state.diskUsage.cleaning) return;
  state.diskUsage.cleaning = true;
  if (state.route.view === "exports") {
    updateExportsDiskBar(getRegion("view-root"), state);
  }
  try {
    const response = await fetch("/api/disk/cleanup", { method: "POST" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "缓存清理失败。");
    if (payload.usage) {
      state.diskUsage.data = payload.usage;
    }
    const deleted = Number(payload.totalDeleted || 0);
    const freed = formatFileSize(Number(payload.totalFreedBytes || 0));
    setNotice(deleted > 0 ? `缓存清理完成：删除 ${deleted} 项，释放 ${freed}。` : "当前没有超过保留期的缓存文件需要清理。");
  } catch (error) {
    setError(error instanceof Error ? error.message : "缓存清理失败。");
  } finally {
    state.diskUsage.cleaning = false;
    if (state.route.view === "exports") {
      updateExportsDiskBar(getRegion("view-root"), state);
    }
  }
}

async function handleDeleteExportFile(fileName) {
  if (!fileName) return;
  const ok = await showConfirmDialog({
    title: "删除成品视频",
    message: `确定永久删除成品文件「${fileName}」吗？此操作无法撤销。`,
    confirmLabel: "删除视频",
    danger: true,
  });
  if (!ok) return;

  try {
    const response = await fetch(`/api/exports/${encodeURIComponent(fileName)}`, {
      method: "DELETE",
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "删除成品视频失败。");
    if (state.ui.previewExportFileName === fileName) {
      state.ui.previewExportFileName = "";
      if (state.route.view === "exports") {
        updateExportsPlayer(getRegion("view-root"), state);
      }
    }
    await Promise.all([refreshExportFiles({ silent: true }), refreshDiskUsage()]);
    setNotice(`已删除成品视频「${fileName}」。`);
  } catch (error) {
    setError(error instanceof Error ? error.message : "删除成品视频失败。");
  }
}

// ---------- Render Engine Status & Public AI Settings ----------

async function loadRenderEngineStatus() {
  state.renderEngine.loading = true;
  if (state.route.view === "settings") {
    settingsViewController?.updateRenderEngine(state.renderEngine);
  }
  try {
    const response = await fetch("/api/render-engine/status", { cache: "no-store" });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "渲染内核状态读取失败。");
    state.renderEngine = {
      loading: false,
      platform: String(payload.platform || ""),
      available: Boolean(payload.available),
      binaryPath: String(payload.binaryPath || ""),
      sourceLabel: String(payload.sourceLabel || ""),
      preferredEngineLabel: String(payload.preferredEngineLabel || ""),
      approximate: Boolean(payload.approximate),
      warnings: Array.isArray(payload.warnings) ? payload.warnings.map(String) : [],
      fontAssets: {
        available: Boolean(payload.fontAssets?.available),
        bundledAvailable: Boolean(payload.fontAssets?.bundledAvailable),
        sourceLabel: String(payload.fontAssets?.sourceLabel || ""),
        fontFiles: Number(payload.fontAssets?.fontFiles || 0),
        warnings: Array.isArray(payload.fontAssets?.warnings) ? payload.fontAssets.warnings.map(String) : [],
      },
    };
  } catch (error) {
    state.renderEngine = {
      ...state.renderEngine,
      loading: false,
      available: false,
      sourceLabel: "渲染内核状态读取失败",
      warnings: [error instanceof Error ? error.message : "渲染内核状态读取失败。"],
    };
  }
  if (state.route.view === "settings") {
    settingsViewController?.updateRenderEngine(state.renderEngine);
  }
}

async function loadPublicAiSettings() {
  try {
    const response = await fetch("/api/settings", { cache: "no-store" });
    if (!response.ok) return;
    const payload = await response.json().catch(() => null);
    if (payload && typeof payload === "object") {
      state.aiSettings = { ...state.aiSettings, ...payload };
      renderTopbar();
      if (state.route.view === "editor") {
        refreshEditorViewParts(["sound", "import-card"]);
      } else if (state.route.view === "settings") {
        settingsViewController?.updateSettings(state.aiSettings);
      }
    }
  } catch {
    // ignore startup errors
  }
}

// ---------- Video Rendering & Render Queue ----------

function saveActiveRenderJobMeta(meta) {
  try {
    localStorage.setItem(ACTIVE_RENDER_JOB_STORAGE_KEY, JSON.stringify(meta));
  } catch {
    // ignore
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
    // ignore
  }
}

function triggerExportDownload(downloadUrl, fileName) {
  if (!downloadUrl) return;
  const link = document.createElement("a");
  link.href = downloadUrl;
  if (fileName) link.download = fileName;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

async function finalizeServerVideoExport(result, project, options = {}) {
  const savedFileName = result.fileName || "video.mp4";
  const downloadUrl = result.downloadUrl || buildExportDownloadUrl(savedFileName);
  const exportMode = result.exportMode || project?.videoExportMode || "compatible";
  const videoExportRecord = {
    exportedAt: new Date().toISOString(),
    fileName: savedFileName,
    mimeType: result.mimeType || "video/mp4",
    sizeBytes: Number(result.sizeBytes || 0),
    savedPath: result.savedPath ?? "",
    downloadUrl,
    exportMode,
    mergeStrategy: result.mergeStrategy || "copy",
    mergeFallbackReason: result.mergeFallbackReason || "",
  };
  state.videoExport = videoExportRecord;

  if (options.autoDownload !== false) {
    triggerExportDownload(downloadUrl, savedFileName);
  }

  if (project && getSnapshotCount(project) > 0) {
    try {
      await saveCompletedProject(project, state.slideSnapshots, {
        id: project.libraryEntryId || project.id,
        videoExport: videoExportRecord,
      });
      project.videoExport = videoExportRecord;
      state.saveStatus = "saved";
      persistDraft(project, { skipServer: true });
    } catch (error) {
      console.warn("Failed to update server project with latest video export", error);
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

  updateTopbarStatusAndActions();
  renderMobileBar();
  refreshEditorViewParts(["progress", "latest-video"]);
  void refreshExportFiles({ silent: true });
  void refreshCompletedLibrary({ silent: true });
  void refreshRenderQueue({ silent: true });

  const fallbackNote = videoExportRecord.mergeStrategy === "reencode-fallback" ? "（已自动回退重编码合并）" : "";
  setNotice(`视频已生成完成${fallbackNote}：${savedFileName}`);
}

async function generateVideoFile() {
  const project = getProject();
  if (!project || state.renderJob.status === "running") return;
  if (getSnapshotCount(project) === 0) {
    setError("当前项目还没有可用的原页快照，请稍候或重新导入 PPTX。");
    return;
  }

  await flushServerDraftSave();
  stopPreview(false);
  state.error = "";
  state.renderJob = {
    status: "running",
    phase: "tts",
    progress: 0,
    message: "正在准备旁白音频与服务端渲染任务...",
    slideIndex: 0,
    totalSlides: project.slides.length,
    jobId: "",
    error: "",
  };
  updateTopbarStatusAndActions();
  renderMobileBar();
  refreshEditorViewParts(["progress"]);

  let lastUiCommit = 0;

  try {
    if (!hasAllSlideSnapshots(project) && sourcePptxBytes) {
      if (snapshotBackgroundPromise) {
        await snapshotBackgroundPromise.catch(() => undefined);
      }
      const remaining = getMissingSnapshotIndices(project);
      if (remaining.length > 0) {
        state.renderJob.phase = "visuals";
        state.renderJob.message = `正在补齐原页快照（${getSnapshotCount(project)}/${project.slides.length}）...`;
        refreshEditorViewParts(["progress"]);
        await ensureSlideSnapshots(remaining, {
          project,
          projectId: project.id,
          taskToken: snapshotTaskToken,
          background: false,
          yieldEvery: SNAPSHOT_BACKGROUND_BATCH_SIZE,
        });
      }
    }

    if (!hasAllSlideSnapshots(project)) {
      throw new Error("仍有部分原页快照未就绪，请稍等后再试。");
    }

    const result = await renderProjectToVideo(
      { ...project, slideSnapshots: state.slideSnapshots },
      {
        onJobCreated(job) {
          saveActiveRenderJobMeta({
            jobId: job.jobId,
            projectId: project.id,
            fileName: `${project.title}.mp4`,
            exportMode: project.videoExportMode || "compatible",
          });
          void refreshRenderQueue({ silent: true });
        },
        onProgress(progress) {
          const now = performance.now();
          state.renderJob = {
            ...state.renderJob,
            status: "running",
            phase: progress.phase ?? state.renderJob.phase,
            progress: progress.progress ?? state.renderJob.progress,
            message: progress.message ?? state.renderJob.message,
            slideIndex: progress.slideIndex ?? state.renderJob.slideIndex,
            totalSlides: progress.totalSlides ?? state.renderJob.totalSlides,
            jobId: progress.jobId ?? state.renderJob.jobId,
          };
          if (now - lastUiCommit > 220 || (progress.progress ?? 0) >= 1) {
            lastUiCommit = now;
            updateTopbarStatusAndActions();
            renderMobileBar();
            refreshEditorViewParts(["progress"]);
          }
        },
      },
    );

    clearActiveRenderJobMeta();
    await finalizeServerVideoExport(result, project, { autoDownload: true });
  } catch (error) {
    console.error(error);
    clearActiveRenderJobMeta();
    const message = error instanceof Error ? error.message : "服务端视频渲染失败，请重试。";
    state.renderJob = {
      ...state.renderJob,
      status: "error",
      phase: "error",
      message,
      error: message,
    };
    setError(message);
    updateTopbarStatusAndActions();
    renderMobileBar();
    refreshEditorViewParts(["progress"]);
  }
}

async function resumePendingServerRenderJob() {
  const activeMeta = loadActiveRenderJobMeta();
  if (!activeMeta?.jobId || state.renderJob.status === "running") return;
  try {
    const response = await fetch(`/api/render/jobs/${encodeURIComponent(activeMeta.jobId)}`, { cache: "no-store" });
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
      await finalizeServerVideoExport({ directSaved: true, jobId: activeMeta.jobId, ...job.result }, matchedProject, {
        autoDownload: false,
      });
      return;
    }

    if (job.status === "error") {
      clearActiveRenderJobMeta();
      const message = job.error || "上次后台视频渲染任务失败。";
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
      setError(message);
      refreshEditorViewParts(["progress"]);
      return;
    }

    if (job.status === "queued" || job.status === "running") {
      state.renderJob = {
        status: "running",
        phase: job.phase || "rendering",
        progress: Number(job.progress || 0) / 100,
        message: job.message || "已恢复后台渲染任务...",
        slideIndex: 0,
        totalSlides: matchedProject?.slides?.length || 0,
        jobId: activeMeta.jobId,
        error: "",
      };
      updateTopbarStatusAndActions();
      renderMobileBar();
      refreshEditorViewParts(["progress"]);

      const result = await pollServerRenderJob(activeMeta.jobId, {
        totalSlides: matchedProject?.slides?.length || 0,
        defaultFileName: activeMeta.fileName || "video.mp4",
        defaultExportMode: activeMeta.exportMode || "compatible",
        progressRange: [0, 1],
        onProgress(progress) {
          state.renderJob = {
            ...state.renderJob,
            status: "running",
            phase: progress.phase ?? state.renderJob.phase,
            progress: progress.progress ?? state.renderJob.progress,
            message: progress.message ?? state.renderJob.message,
          };
          updateTopbarStatusAndActions();
          renderMobileBar();
          refreshEditorViewParts(["progress"]);
        },
      });
      clearActiveRenderJobMeta();
      await finalizeServerVideoExport(result, matchedProject, { autoDownload: false });
    }
  } catch (error) {
    clearActiveRenderJobMeta();
    const message = error instanceof Error ? error.message : "后台渲染任务失败。";
    state.renderJob = { ...state.renderJob, status: "error", phase: "error", message, error: message };
    setError(message);
    refreshEditorViewParts(["progress"]);
  }
}

async function refreshRenderQueue(options = {}) {
  const silent = options.silent === true;
  if (!silent) {
    state.renderQueue.loading = true;
    state.renderQueue.error = "";
  }

  try {
    const prevActive = state.renderQueue.jobs.filter((j) => j.status === "queued" || j.status === "running").length;
    const jobs = await listServerRenderJobs();
    state.renderQueue.jobs = jobs;
    state.renderQueue.loading = false;
    state.renderQueue.error = "";

    const activeCount = jobs.filter((j) => j.status === "queued" || j.status === "running").length;
    if (prevActive > 0 && activeCount < prevActive) {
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

    // Targeted partial updates ONLY — NEVER wipes active textarea or <video> player!
    if ((prevActive > 0) !== (activeCount > 0)) {
      renderTopbar();
    } else {
      updateTopbarStatusAndActions();
      const chipLabelEl = APP.querySelector(".chip-queue span:last-child");
      const summary = summarizeRenderQueue(jobs);
      if (chipLabelEl && summary.chipLabel) chipLabelEl.textContent = summary.chipLabel;
    }
    if (state.route.view === "editor") {
      refreshEditorViewParts(["queue"]);
    }
  } catch (error) {
    state.renderQueue.loading = false;
    state.renderQueue.error = error instanceof Error ? error.message : "队列读取失败。";
  }
}

async function startBatchVideoGeneration() {
  const availableIds = new Set(state.library.items.map((i) => i.id));
  const targetIds = (state.library.selectedIds || []).filter((id) => availableIds.has(id));
  if (targetIds.length === 0) {
    setNotice("请先勾选至少一个项目。");
    return;
  }

  state.library.batchSubmitting = true;
  if (state.route.view === "projects") renderCurrentView();

  try {
    const { submitted, failed } = await submitBatchProjectRenderJobs(targetIds);
    state.library.selectedIds = [];
    state.library.batchMode = false;
    await refreshRenderQueue({ silent: true });
    if (failed.length > 0) {
      setError(`部分项目提交失败（${failed.length} 项）：${failed.map((f) => `${f.projectId}: ${f.error}`).join("；")}`);
    }
    if (submitted.length > 0) {
      setNotice(`已提交 ${submitted.length} 个项目进入服务端渲染队列。`);
    }
  } catch (error) {
    setError(error instanceof Error ? error.message : "批量提交失败。");
  } finally {
    state.library.batchSubmitting = false;
    if (state.route.view === "projects") renderCurrentView();
  }
}

// ---------- Inline Editor Title Commit ----------

function commitEditorTitleEdit(rawValue) {
  state.ui.editingTitle = false;
  const clean = String(rawValue || "").replace(/\s+/g, " ").trim();
  const project = getProject();
  if (project && clean && (project.title !== clean || project.displayTitle !== clean)) {
    updateProject(
      (draft) => {
        draft.title = clean;
        draft.displayTitle = clean;
      },
      { render: false },
    );
  }
  renderTopbar();
}

// ---------- Event Delegation ----------

function closeTransientMenus(event) {
  const target = event.target instanceof Element ? event.target : null;
  let changed = false;
  if (state.ui.openProjectMenuId && !target?.closest(".popover-anchor")) {
    state.ui.openProjectMenuId = "";
    changed = true;
  }
  if (state.ui.openScriptMenu && !target?.closest(".popover-anchor")) {
    state.ui.openScriptMenu = false;
    changed = true;
  }
  if (state.ui.openQueuePopover && !target?.closest(".popover-anchor")) {
    state.ui.openQueuePopover = false;
    renderTopbar();
  }
  if (state.ui.openExportScriptMenu && !target?.closest("[data-export-script-anchor]")) {
    state.ui.openExportScriptMenu = false;
    renderTopbar();
  }
  if (changed) {
    if (state.route.view === "projects") renderCurrentView();
    if (state.route.view === "editor") refreshEditorViewParts(["script-head-only"]);
  }
}

document.addEventListener("click", (event) => {
  closeTransientMenus(event);
});

APP.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (target.closest("[data-stop-propagation='1']")) return;

  const actionEl = target.closest("[data-action]");
  if (!actionEl) return;

  const action = actionEl.getAttribute("data-action");

  switch (action) {
    case "dismiss-notice":
      state.notice = "";
      renderToasts();
      break;
    case "dismiss-error":
      state.error = "";
      renderToasts();
      break;
    case "toggle-queue-popover":
      state.ui.openExportScriptMenu = false;
      state.ui.openQueuePopover = !state.ui.openQueuePopover;
      renderTopbar();
      if (state.ui.openQueuePopover) void refreshRenderQueue({ silent: true });
      break;
    case "toggle-export-script-menu":
      state.ui.openQueuePopover = false;
      state.ui.openExportScriptMenu = !state.ui.openExportScriptMenu;
      renderTopbar();
      break;
    case "copy-narration-export":
      void handleCopyNarrationExport();
      break;
    case "download-narration-export":
      handleDownloadNarrationExport();
      break;
    case "open-import-narration-dialog":
      void handleImportNarrationDialog();
      break;
    case "back-to-projects":
      navigateTo("projects");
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
    case "refresh-projects":
      void refreshCompletedLibrary();
      break;
    case "toggle-batch-mode":
      state.library.batchMode = !state.library.batchMode;
      if (!state.library.batchMode) state.library.selectedIds = [];
      state.ui.openProjectMenuId = "";
      renderCurrentView();
      break;
    case "toggle-card-select": {
      const id = actionEl.getAttribute("data-project-id") || "";
      if (!id) break;
      const set = new Set(state.library.selectedIds || []);
      if (set.has(id)) set.delete(id);
      else set.add(id);
      state.library.selectedIds = Array.from(set);
      renderCurrentView();
      break;
    }
    case "toggle-select-all-library": {
      const allIds = state.library.items.map((item) => item.id).filter(Boolean);
      const selected = new Set(state.library.selectedIds || []);
      const allSelected = allIds.length > 0 && allIds.every((id) => selected.has(id));
      state.library.selectedIds = allSelected ? [] : allIds;
      renderCurrentView();
      break;
    }
    case "batch-generate-videos":
      void startBatchVideoGeneration();
      break;
    case "open-project": {
      const id = actionEl.getAttribute("data-project-id") || "";
      if (id) void openCompletedProjectEntry(id);
      break;
    }
    case "toggle-project-menu": {
      const id = actionEl.getAttribute("data-project-id") || "";
      state.ui.openProjectMenuId = state.ui.openProjectMenuId === id ? "" : id;
      renderCurrentView();
      break;
    }
    case "rename-project": {
      const id = actionEl.getAttribute("data-project-id") || "";
      state.ui.openProjectMenuId = "";
      renderCurrentView();
      void handleRenameProjectCard(id);
      break;
    }
    case "export-project-plan": {
      const id = actionEl.getAttribute("data-project-id") || "";
      state.ui.openProjectMenuId = "";
      renderCurrentView();
      void exportProjectPlanById(id);
      break;
    }
    case "delete-project": {
      const id = actionEl.getAttribute("data-project-id") || "";
      state.ui.openProjectMenuId = "";
      renderCurrentView();
      void handleDeleteProjectCard(id);
      break;
    }
    case "import-legacy-projects":
      void runLegacyLocalProjectsImport();
      break;
    case "dismiss-legacy-import":
      dismissLegacyImportPrompt();
      state.legacyImport.dismissed = true;
      state.legacyImport.items = [];
      renderCurrentView();
      break;
    case "start-edit-title":
      state.ui.editingTitle = true;
      renderTopbar();
      {
        const input = APP.querySelector("[data-editor-title-input]");
        if (input instanceof HTMLInputElement) {
          input.focus();
          input.select();
        }
      }
      break;
    case "save-draft":
      void performServerDraftSave(getProject()).then((saved) => {
        if (saved) setNotice("草稿已保存到服务端。");
      });
      break;
    case "select-slide": {
      const index = Number(actionEl.getAttribute("data-index") || 0);
      if (state.preview.mode !== "idle") stopPreview(false);
      state.selectedSlideIndex = index;
      const activeProject = getProject();
      if (activeProject && !state.slideSnapshots[index] && sourcePptxBytes) {
        void ensureSlideSnapshots([index], {
          project: activeProject,
          projectId: activeProject.id,
          taskToken: snapshotTaskToken,
          background: true,
          yieldEvery: 1,
        });
      }
      refreshEditorViewParts(["slides", "stage", "script"]);
      break;
    }
    case "audition-slide":
      if (state.preview.mode === "slide" || state.preview.mode === "audio") {
        stopPreview(true);
      } else {
        void startPreview("slide");
      }
      break;
    case "preview-global":
      if (state.preview.mode === "global") {
        stopPreview(true);
      } else {
        void startPreview("global");
      }
      break;
    case "optimize-script":
      stopPreview(false);
      void refineNarrationWithApi({ scope: "slide" });
      break;
    case "toggle-script-menu":
      state.ui.openScriptMenu = !state.ui.openScriptMenu;
      refreshEditorViewParts(["script-head-only"]);
      break;
    case "optimize-all-scripts":
      state.ui.openScriptMenu = false;
      refreshEditorViewParts(["script-head-only"]);
      stopPreview(false);
      void refineNarrationWithApi({ scope: "all" });
      break;
    case "export-plan":
      state.ui.openScriptMenu = false;
      refreshEditorViewParts(["script-head-only"]);
      exportProjectPlanFiles(getProject());
      break;
    case "dismiss-import-card":
      state.ui.showImportScriptCard = false;
      refreshEditorViewParts(["import-card"]);
      break;
    case "import-script-vision":
      void handleImportScriptChoice("vision");
      break;
    case "import-script-refine":
      void handleImportScriptChoice("refine");
      break;
    case "import-script-manual":
      void handleImportScriptChoice("manual");
      break;
    case "clear-legacy-tts-provider":
      stopPreview(false);
      clearPreviewAudioCache();
      updateProject(
        (draft) => {
          draft.ttsProvider = "";
        },
        { parts: ["sound"] },
      );
      setNotice("已改为跟随全局语音引擎设置。");
      break;
    case "generate-video":
      void generateVideoFile();
      break;
    case "refresh-render-queue":
      void refreshRenderQueue();
      break;
    case "refresh-exports":
      void Promise.all([refreshExportFiles(), refreshDiskUsage()]);
      break;
    case "run-disk-cleanup":
      void handleRunDiskCleanup();
      break;
    case "play-export": {
      const fileName = actionEl.getAttribute("data-export-file") || "";
      state.ui.previewExportFileName = fileName;
      updateExportsPlayer(getRegion("view-root"), state);
      break;
    }
    case "close-export-player":
      state.ui.previewExportFileName = "";
      updateExportsPlayer(getRegion("view-root"), state);
      break;
    case "delete-export": {
      const fileName = actionEl.getAttribute("data-export-file") || "";
      void handleDeleteExportFile(fileName);
      break;
    }
    default:
      break;
  }
});

APP.addEventListener("keydown", (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement && target.hasAttribute("data-editor-title-input")) {
    if (event.key === "Enter") {
      event.preventDefault();
      commitEditorTitleEdit(target.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      state.ui.editingTitle = false;
      renderTopbar();
    }
  }
});

APP.addEventListener("focusout", (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement && target.hasAttribute("data-editor-title-input")) {
    commitEditorTitleEdit(target.value);
  }
});

APP.addEventListener(
  "scroll",
  (event) => {
    const target = event.target;
    if (target instanceof HTMLTextAreaElement && target.getAttribute("data-field") === "narration") {
      const stack = target.closest(".script-editor-stack");
      const backdrop = stack?.querySelector("[data-narration-backdrop]");
      if (backdrop) {
        backdrop.scrollTop = target.scrollTop;
        backdrop.scrollLeft = target.scrollLeft;
      }
    }
  },
  true,
);

APP.addEventListener("input", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;

  // Narration editing: ZERO full re-render, ZERO focus loss!
  if (target.getAttribute("data-field") === "narration") {
    if (state.preview.mode !== "idle") stopPreview(false);
    updateProject(
      (project) => {
        const slide = project.slides[state.selectedSlideIndex];
        if (slide) markManualNarrationEdited(slide, target.value);
      },
      { render: false },
    );
    const viewRoot = getRegion("view-root");
    syncNarrationHighlightBackdrop(viewRoot, target.value, target);
    updateEditorScriptFooter(viewRoot, state);
    patchSingleSlideThumb(viewRoot, state, state.selectedSlideIndex);
    updateProgressUi(getProject());
    return;
  }

  const slideField = target.getAttribute("data-slide-field");
  if (slideField) {
    updateProject(
      (project) => {
        const slide = project.slides[state.selectedSlideIndex];
        if (slide) slide[slideField] = target.value;
      },
      { render: false },
    );
    return;
  }

  const projectField = target.getAttribute("data-project-field");
  if (projectField) {
    updateProject(
      (project) => {
        project[projectField] = target.value;
      },
      { render: false },
    );
    return;
  }

  const projectNumberField = target.getAttribute("data-project-number");
  if (projectNumberField) {
    const parsed = Number(target.value);
    if (Number.isFinite(parsed)) {
      updateProject(
        (project) => {
          project[projectNumberField] = parsed;
        },
        { render: false },
      );
      if (projectNumberField === "bgmVolume") {
        const volLabel = APP.querySelector("[data-bgm-vol-label]");
        if (volLabel) volLabel.textContent = `${Math.round(parsed * 100)}%`;
      }
    }
  }
});

APP.addEventListener("change", (event) => {
  const target = event.target;

  if (target instanceof HTMLInputElement && target.id === "ppt-file-input") {
    const file = target.files?.[0];
    target.value = "";
    if (file) void importProjectFile(file);
    return;
  }

  if (target instanceof HTMLInputElement && target.id === "bgm-file-input") {
    const file = target.files?.[0];
    target.value = "";
    if (file) void handleBgmFileSelected(file);
    return;
  }

  if (target instanceof HTMLSelectElement) {
    const projectField = target.getAttribute("data-project-field");
    if (projectField) {
      if (projectField === "edgeVoice" || projectField === "customTtsVoice") {
        if (state.preview.mode !== "idle") stopPreview(false);
        clearPreviewAudioCache();
      }
      updateProject(
        (project) => {
          project[projectField] = target.value;
        },
        { parts: projectField === "captionStyleId" ? ["stage"] : ["sound"] },
      );
      return;
    }
  }

  if (target instanceof HTMLInputElement && target.type === "checkbox") {
    const uiToggle = target.getAttribute("data-ui-toggle");
    if (uiToggle === "rememberImportScriptMode") {
      state.ui.rememberImportScriptMode = target.checked;
      return;
    }

    const librarySelectId = target.getAttribute("data-library-select");
    if (librarySelectId) {
      const set = new Set(state.library.selectedIds || []);
      if (target.checked) set.add(librarySelectId);
      else set.delete(librarySelectId);
      state.library.selectedIds = Array.from(set);
      renderCurrentView();
      return;
    }

    const slideToggle = target.getAttribute("data-slide-toggle");
    if (slideToggle === "narrationLocked") {
      updateProject(
        (project) => {
          const slide = project.slides[state.selectedSlideIndex];
          if (!slide) return;
          if (target.checked) {
            markManualNarrationApproved(slide, { locked: true });
          } else {
            setNarrationLocked(slide, false);
          }
        },
        { render: false },
      );
      const viewRoot = getRegion("view-root");
      updateEditorScriptRegion(viewRoot, state, { syncInputValues: false });
      patchSingleSlideThumb(viewRoot, state, state.selectedSlideIndex);
      return;
    }

    const projectToggle = target.getAttribute("data-project-toggle");
    if (projectToggle) {
      updateProject(
        (project) => {
          project[projectToggle] = target.checked;
        },
        { parts: projectToggle === "subtitleEnabled" ? ["sound", "stage"] : ["sound"] },
      );
    }
  }
});

// ---------- Drag & Drop ----------

window.addEventListener("dragover", (event) => {
  event.preventDefault();
  APP.querySelectorAll("[data-dropzone]").forEach((el) => el.classList.add("is-dragover"));
});

window.addEventListener("dragleave", (event) => {
  if (event.relatedTarget === null) {
    APP.querySelectorAll("[data-dropzone]").forEach((el) => el.classList.remove("is-dragover"));
  }
});

window.addEventListener("drop", (event) => {
  event.preventDefault();
  APP.querySelectorAll("[data-dropzone]").forEach((el) => el.classList.remove("is-dragover"));
  if (state.route.view === "projects" || state.route.view === "editor") {
    void handleDroppedFiles(event.dataTransfer?.files ?? null);
  }
});

window.addEventListener("hashchange", () => {
  void handleRouteChange();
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

// ---------- Bootstrap ----------

ensureAppShell();
if (!window.location.hash) {
  window.location.hash = "#/projects";
  renderAll();
} else {
  void handleRouteChange();
}

void refreshCompletedLibrary().then(async () => {
  if (state.route.view === "editor" && state.project) {
    await hydrateCurrentProjectSnapshotsFromLibrary();
    await hydrateCurrentProjectSnapshotsFromDraftAssets();
  }
  await checkLegacyLocalProjectsForImport();
});
void refreshExportFiles({ silent: true });
void refreshRenderQueue({ silent: true });
void loadRenderEngineStatus();
void loadPublicAiSettings();
void resumePendingServerRenderJob();
