import {
  CAPTION_PRESETS,
  DEFAULT_EDGE_TTS_VOICE,
  EDGE_TTS_VOICES,
  TRANSITION_OPTIONS,
  VIDEO_EXPORT_MODES,
  formatDuration,
  getCaptionTextAtTime,
} from "./studioModel.js";
import { buildExportDownloadUrl } from "./videoRenderer.js";
import {
  countCharacters,
  escapeHtml,
  formatFileSize,
  formatShortDateTime,
  getEffectiveTtsProvider,
  getEngineStatusBadge,
  getImportScriptCardOptions,
  getLegacyProviderOverrideInfo,
  getNarrationSourceLabel,
  getSlideFirstSentenceSummary,
  getSlideStatusState,
} from "./studioViewModel.js";
import { countNarrationHighlights, renderHighlightedNarrationHtml } from "./narrationHighlight.js";

function renderSlideThumbMarkup(slide, index, snapshot, isActive) {
  const status = getSlideStatusState(slide);
  const summary = getSlideFirstSentenceSummary(slide);
  return `
    <button
      type="button"
      class="slide-thumb-item ${isActive ? "is-active" : ""}"
      data-action="select-slide"
      data-index="${index}"
      data-slide-item-index="${index}"
    >
      <div class="slide-thumb-preview">
        ${
          snapshot?.url
            ? `<img src="${escapeHtml(snapshot.url)}" alt="第 ${index + 1} 页" loading="lazy" />`
            : `<span class="slide-thumb-placeholder">生成页图中...</span>`
        }
      </div>
      <div class="slide-thumb-row">
        <span class="slide-thumb-num">
          <span class="status-dot ${status.dotClass}" title="${escapeHtml(status.label)}"></span>
          <span>第 ${index + 1} 页</span>
        </span>
        <span class="slide-thumb-dur">${escapeHtml(formatDuration(slide.durationSec || 0))}</span>
      </div>
      <p class="slide-thumb-summary ${summary.isEmpty ? "is-empty" : ""}" title="${escapeHtml(summary.prefix + summary.text)}">${
        summary.prefix ? `<span class="slide-thumb-prefix">${escapeHtml(summary.prefix)}</span>` : ""
      }${escapeHtml(summary.text)}</p>
    </button>
  `;
}

export function mountEditorShell(container, state) {
  const project = state.project;
  if (!project || !Array.isArray(project.slides) || project.slides.length === 0) {
    container.dataset.editorProjectId = "";
    container.innerHTML = `
      <div class="editor-empty-shell">
        <div class="dropzone-empty" data-action="open-ppt-upload" data-dropzone="editor" role="button" tabindex="0">
          <button type="button" class="btn btn-lg btn-primary" data-action="open-ppt-upload">+ 导入 PPTX</button>
          <p class="dropzone-title">当前项目还没有页面，选择或拖放 .pptx 开始编辑</p>
          <p class="dropzone-desc">支持直接拖放 .pptx 到此处，导入后即可逐页改稿、试听与合成视频。</p>
        </div>
      </div>
    `;
    return;
  }

  container.dataset.editorProjectId = project.id || "active";
  container.innerHTML = `
    <div class="editor-layout">
      <!-- Left Column: Slides -->
      <aside class="editor-panel" data-region="editor-slides">
        <div class="editor-panel-head">
          <h2 class="editor-panel-title">页面</h2>
          <span class="status-inline" title="绿=已锁定，蓝=已润色/已改，灰=初稿/未写稿">
            <span class="status-dot dot-locked"></span>
            <span class="status-dot dot-ready"></span>
            <span class="status-dot dot-draft"></span>
          </span>
        </div>
        <div class="slides-scroll" data-region="editor-slides-list"></div>
        <div class="slides-footer" data-region="editor-slides-footer"></div>
      </aside>

      <!-- Center Column: Stage + Import Card + Script -->
      <main class="editor-center">
        <section class="stage-card" data-region="editor-stage">
          <div data-region="stage-progress-strip"></div>
          <div class="stage-frame-wrap">
            <div data-region="stage-warning"></div>
            <img class="stage-img" data-stage-img alt="当前幻灯片画面" style="display:none;" />
            <div class="stage-placeholder" data-stage-placeholder>原页画面准备中...</div>
            <div class="stage-caption" data-live-caption></div>
            <div class="stage-progress-track">
              <div class="stage-progress-fill" data-preview-progress></div>
            </div>
          </div>
        </section>

        <div data-region="editor-import-card"></div>

        <section class="script-card" data-region="editor-script">
          <div class="script-head" data-region="script-head"></div>
          <div class="script-body">
            <div class="script-editor-stack">
              <div class="script-highlight-backdrop" data-narration-backdrop aria-hidden="true"></div>
              <textarea
                class="script-textarea"
                data-field="narration"
                placeholder="在此输入或编辑当前页口播讲稿..."
              ></textarea>
            </div>
            <div class="visual-hint-row">
              <label class="visual-hint-label" for="editor-visual-hint">镜头提示</label>
              <input
                id="editor-visual-hint"
                class="visual-hint-input"
                type="text"
                data-slide-field="visualHint"
                maxlength="200"
                placeholder="可选：标注本页讲解节奏或重点镜头提示"
              />
            </div>
          </div>
          <div class="script-footer" data-region="script-footer"></div>
        </section>
      </main>

      <!-- Right Column: Inspector -->
      <aside class="editor-panel inspector-col" data-region="editor-inspector">
        <div class="editor-panel-head">
          <h2 class="editor-panel-title">声音与导出</h2>
        </div>
        <div class="inspector-scroll" data-region="editor-sound"></div>
        <div class="inspector-generate" data-region="editor-generate">
          <div data-region="editor-render-progress"></div>
          <div data-region="editor-latest-video"></div>
          <div data-region="editor-queue"></div>
        </div>
      </aside>
    </div>
  `;
}

export function updateEditorSlidesRegion(container, state) {
  const project = state.project;
  if (!project) return;
  const listEl = container.querySelector('[data-region="editor-slides-list"]');
  const footerEl = container.querySelector('[data-region="editor-slides-footer"]');
  if (listEl) {
    const scrollTop = listEl.scrollTop;
    const scrollLeft = listEl.scrollLeft;
    listEl.innerHTML = project.slides
      .map((slide, index) =>
        renderSlideThumbMarkup(slide, index, state.slideSnapshots[index], index === state.selectedSlideIndex),
      )
      .join("");
    listEl.scrollTop = scrollTop;
    listEl.scrollLeft = scrollLeft;
  }
  if (footerEl) {
    const totalSec = project.slides.reduce((sum, s) => sum + (Number(s.durationSec) || 0), 0);
    footerEl.innerHTML = `
      <span>共 ${project.slides.length} 页</span>
      <span>预计 ${escapeHtml(formatDuration(totalSec))}</span>
    `;
  }
}

export function patchSingleSlideThumb(container, state, slideIndex) {
  const project = state.project;
  if (!project || !project.slides[slideIndex]) return;
  const itemEl = container.querySelector(`[data-slide-item-index="${slideIndex}"]`);
  const slide = project.slides[slideIndex];
  if (itemEl) {
    const status = getSlideStatusState(slide);
    const summary = getSlideFirstSentenceSummary(slide);
    const dotEl = itemEl.querySelector(".status-dot");
    if (dotEl) {
      dotEl.className = `status-dot ${status.dotClass}`;
      dotEl.title = status.label;
    }
    const durEl = itemEl.querySelector(".slide-thumb-dur");
    if (durEl) {
      durEl.textContent = formatDuration(slide.durationSec || 0);
    }
    const summaryEl = itemEl.querySelector(".slide-thumb-summary");
    if (summaryEl) {
      summaryEl.className = `slide-thumb-summary ${summary.isEmpty ? "is-empty" : ""}`;
      summaryEl.title = summary.prefix + summary.text;
      summaryEl.innerHTML = `${
        summary.prefix ? `<span class="slide-thumb-prefix">${escapeHtml(summary.prefix)}</span>` : ""
      }${escapeHtml(summary.text)}`;
    }
  }
  const footerEl = container.querySelector('[data-region="editor-slides-footer"]');
  if (footerEl) {
    const totalSec = project.slides.reduce((sum, s) => sum + (Number(s.durationSec) || 0), 0);
    footerEl.innerHTML = `
      <span>共 ${project.slides.length} 页</span>
      <span>预计 ${escapeHtml(formatDuration(totalSec))}</span>
    `;
  }
}

export function updateEditorStageRegion(container, state) {
  const project = state.project;
  if (!project) return;
  const activeIndex = state.preview.mode === "idle" ? state.selectedSlideIndex : state.preview.currentIndex;
  const safeIndex = Math.min(Math.max(0, activeIndex), project.slides.length - 1);
  const slide = project.slides[safeIndex];
  const snapshot = state.slideSnapshots[safeIndex];

  // Snapshot / native preview progress strip (Item #12)
  const stripEl = container.querySelector('[data-region="stage-progress-strip"]');
  if (stripEl) {
    const parts = [];
    let isError = false;
    if (state.snapshotJob.status === "running" || state.snapshotJob.status === "error") {
      parts.push(state.snapshotJob.message || `原页快照准备中 (${state.snapshotJob.completedSlides}/${state.snapshotJob.totalSlides})`);
      if (state.snapshotJob.status === "error") isError = true;
    }
    if (state.nativePreviewTasks.lead.status === "running" || state.nativePreviewTasks.lead.status === "error") {
      parts.push(state.nativePreviewTasks.lead.message);
      if (state.nativePreviewTasks.lead.status === "error") isError = true;
    }
    if (state.nativePreviewTasks.full.status === "running" || state.nativePreviewTasks.full.status === "error") {
      parts.push(state.nativePreviewTasks.full.message);
      if (state.nativePreviewTasks.full.status === "error") isError = true;
    }
    stripEl.innerHTML =
      parts.length > 0
        ? `<div class="stage-progress-strip ${isError ? "is-error" : ""}"><span>${escapeHtml(parts.join(" · "))}</span></div>`
        : "";
  }

  // Visual track warning badge (Item #4)
  const warningEl = container.querySelector('[data-region="stage-warning"]');
  if (warningEl) {
    const visualTrack = project.visualTrack || {};
    const warnings = [
      ...(Array.isArray(state.previewSource.warnings) ? state.previewSource.warnings : []),
      ...(Array.isArray(visualTrack.warnings) ? visualTrack.warnings : []),
    ].filter(Boolean);
    const isApprox = Boolean(state.previewSource.approximate || (visualTrack.status === "error"));
    const label = state.previewSource.label || visualTrack.label || "";
    if (isApprox || warnings.length > 0) {
      const tip = warnings[0] || `${label || "兼容预览"}（口播稿仍只使用原始 PPTX 文本）`;
      warningEl.innerHTML = `<span class="stage-warning-badge" title="${escapeHtml(tip)}">▲ ${escapeHtml(
        visualTrack.status === "error" ? "画面轨回退" : label || "兼容预览",
      )}</span>`;
    } else {
      warningEl.innerHTML = "";
    }
  }

  // Stage image
  const imgEl = container.querySelector("[data-stage-img]");
  const phEl = container.querySelector("[data-stage-placeholder]");
  if (imgEl && phEl) {
    if (snapshot?.url) {
      if (imgEl.getAttribute("src") !== snapshot.url) {
        imgEl.setAttribute("src", snapshot.url);
      }
      imgEl.style.display = "block";
      phEl.style.display = "none";
    } else {
      imgEl.style.display = "none";
      phEl.style.display = "block";
      phEl.textContent = `第 ${safeIndex + 1} 页原画面生成中...`;
    }
  }

  // Caption style class
  const captionEl = container.querySelector("[data-live-caption]");
  if (captionEl && slide) {
    const styleClass =
      project.captionStyleId === "glass-box"
        ? "style-glass-box"
        : project.captionStyleId === "contrast-bold"
          ? "style-contrast-bold"
          : "";
    captionEl.className = `stage-caption ${styleClass}${project.subtitleEnabled ? "" : " is-hidden"}`;
    if (state.preview.mode === "idle") {
      captionEl.textContent = project.subtitleEnabled
        ? getCaptionTextAtTime(slide.narration, slide.durationSec, 0) || "字幕在此显示"
        : "";
    }
  }
}

export function updateEditorImportChoiceRegion(container, state) {
  const mount = container.querySelector('[data-region="editor-import-card"]');
  if (!mount) return;
  if (!state.ui.showImportScriptCard || !state.project) {
    mount.innerHTML = "";
    return;
  }

  const hasServerSnapshots = state.slideSnapshots.some((snap) => snap?.serverReady);
  const opts = getImportScriptCardOptions(state.aiSettings, { hasServerSnapshots });
  const rememberChecked = Boolean(state.ui.rememberImportScriptMode);

  mount.innerHTML = `
    <div class="import-choice-card">
      <div class="import-choice-head">
        <p class="import-choice-title">为全套生成讲稿（共 ${state.project.slides.length} 页）</p>
        <button type="button" class="btn btn-ghost btn-icon" data-action="dismiss-import-card" aria-label="关闭">×</button>
      </div>
      <div class="import-choice-actions">
        <button
          type="button"
          class="btn btn-sm btn-primary"
          data-action="import-script-vision"
          ${opts.vision.disabled || state.busy ? "disabled" : ""}
          title="${escapeHtml(opts.vision.hint)}"
        >看图写稿</button>
        <button
          type="button"
          class="btn btn-sm"
          data-action="import-script-refine"
          ${opts.refine.disabled || state.busy ? "disabled" : ""}
          title="${escapeHtml(opts.refine.hint)}"
        >AI 润色讲稿（正文+备注）</button>
        <button
          type="button"
          class="btn btn-sm btn-ghost"
          data-action="import-script-manual"
          ${state.busy ? "disabled" : ""}
          title="${escapeHtml(opts.manual.hint)}"
        >稍后手动</button>
      </div>
      <div class="compact-row">
        <label class="import-choice-remember">
          <input type="checkbox" data-ui-toggle="rememberImportScriptMode" ${rememberChecked ? "checked" : ""} />
          <span>记住我的选择（写入全局默认，可在设置页修改）</span>
        </label>
        ${
          opts.vision.disabled || opts.refine.disabled
            ? `<a href="#/settings" style="font-size:12px;">去设置配置 API Key →</a>`
            : ""
        }
      </div>
    </div>
  `;
}

export function updateEditorScriptRegion(container, state, { syncInputValues = true } = {}) {
  const project = state.project;
  if (!project) return;
  const slide = project.slides[state.selectedSlideIndex];
  if (!slide) return;

  const headEl = container.querySelector('[data-region="script-head"]');
  const footerEl = container.querySelector('[data-region="script-footer"]');
  const textareaEl = container.querySelector('textarea[data-field="narration"]');
  const hintInputEl = container.querySelector('input[data-slide-field="visualHint"]');

  const isAuditioning = state.preview.mode === "slide" || state.preview.mode === "audio";
  const isMenuOpen = Boolean(state.ui.openScriptMenu);

  if (headEl) {
    headEl.innerHTML = `
      <div class="script-head-title">
        <span class="script-slide-index">P${state.selectedSlideIndex + 1}</span>
        <span class="script-slide-name" title="${escapeHtml(slide.title || `第 ${state.selectedSlideIndex + 1} 页`)}">${escapeHtml(
          slide.title || `第 ${state.selectedSlideIndex + 1} 页`,
        )}</span>
      </div>
      <div class="script-head-actions">
        <button
          type="button"
          class="btn btn-sm ${isAuditioning ? "btn-soft" : ""}"
          data-action="audition-slide"
          ${state.busy ? "disabled" : ""}
        >${isAuditioning ? "❚❚ 停止" : "▶ 试听"}</button>
        <button
          type="button"
          class="btn btn-sm"
          data-action="optimize-script"
          ${state.busy ? "disabled" : ""}
        >润色本页</button>
        <label class="lock-toggle ${slide.narrationLocked ? "is-locked" : ""}" title="锁定后整套润色与讲稿导入将跳过本页，并标记为已审核">
          <input type="checkbox" data-slide-toggle="narrationLocked" ${slide.narrationLocked ? "checked" : ""} />
          <span>${slide.narrationLocked ? "已锁定" : "锁定"}</span>
        </label>
        <div class="popover-anchor">
          <button type="button" class="btn btn-sm btn-icon" data-action="toggle-script-menu" aria-label="讲稿更多操作">⋯</button>
          ${
            isMenuOpen
              ? `
                <div class="menu-popover" data-menu-popover>
                  <button type="button" class="menu-item" data-action="optimize-all-scripts" ${state.busy ? "disabled" : ""}>润色整套（含一致性审校）</button>
                  <button type="button" class="menu-item" data-action="export-plan">导出方案 (JSON+SRT)</button>
                </div>
              `
              : ""
          }
        </div>
      </div>
    `;
  }

  if (syncInputValues) {
    if (textareaEl && document.activeElement !== textareaEl) {
      textareaEl.value = slide.narration || "";
    }
    if (hintInputEl && document.activeElement !== hintInputEl) {
      hintInputEl.value = slide.visualHint || "";
    }
  }

  syncNarrationHighlightBackdrop(container, textareaEl ? textareaEl.value : slide.narration || "", textareaEl);
  updateEditorScriptFooter(container, state);
}

export function syncNarrationHighlightBackdrop(container, text, textareaEl = null) {
  if (!container) return;
  const backdropEl = container.querySelector("[data-narration-backdrop]");
  if (!backdropEl) return;
  backdropEl.innerHTML = renderHighlightedNarrationHtml(text || "");
  const activeTextarea = textareaEl || container.querySelector('textarea[data-field="narration"]');
  if (activeTextarea) {
    backdropEl.scrollTop = activeTextarea.scrollTop;
    backdropEl.scrollLeft = activeTextarea.scrollLeft;
  }
}

export function updateEditorScriptFooter(container, state) {
  const project = state.project;
  if (!project) return;
  const slide = project.slides[state.selectedSlideIndex];
  const footerEl = container.querySelector('[data-region="script-footer"]');
  if (!slide || !footerEl) return;

  const chars = countCharacters(slide.narration || "");
  const highlightCount = countNarrationHighlights(slide.narration || "");
  const dur = formatDuration(slide.durationSec || 0);
  const sourceLabel = getNarrationSourceLabel(slide);
  const status = getSlideStatusState(slide);
  const savedStamp = slide.narrationReviewedAt || slide.narrationEditedAt || slide.narrationSavedAt;

  footerEl.innerHTML = `
    <div class="script-footer-metrics">
      <span>${chars} 字</span>
      <span>预计 ${escapeHtml(dur)}</span>
      <span>来源：${escapeHtml(sourceLabel)}</span>
      ${
        highlightCount > 0
          ? `<span class="script-hl-count" title="讲稿中含英文、数字或符号，已用浅黄底标注，试听时可重点核对 TTS 发音">高亮 ${highlightCount} 处</span>`
          : ""
      }
    </div>
    <span class="status-inline">
      <span class="status-dot ${status.dotClass}"></span>
      <span>${escapeHtml(status.label)}${savedStamp ? ` · ${escapeHtml(formatShortDateTime(savedStamp))}` : ""}</span>
    </span>
  `;
}

export function updateEditorSoundRegion(container, state) {
  const project = state.project;
  const soundEl = container.querySelector('[data-region="editor-sound"]');
  if (!project || !soundEl) return;

  const effectiveProvider = getEffectiveTtsProvider(project, state.aiSettings);
  const badge = getEngineStatusBadge(state.aiSettings);
  const legacyOverride = getLegacyProviderOverrideInfo(project, state.aiSettings);
  const globalRate = String(state.aiSettings?.edgeTtsRate || "+0%").trim() || "+0%";
  const bgmPct = Math.round((Number(project.bgmVolume ?? 0.12)) * 100);
  const openAdvanced = Boolean(soundEl.querySelector("details[data-advanced-details]")?.open);

  const edgeVoiceOptionsHtml = [
    `<option value="">跟随全局默认 (${escapeHtml(state.aiSettings?.edgeTtsVoice || DEFAULT_EDGE_TTS_VOICE)})</option>`,
    ...EDGE_TTS_VOICES.map(
      (voice) =>
        `<option value="${escapeHtml(voice.id)}" ${project.edgeVoice === voice.id ? "selected" : ""}>${escapeHtml(voice.name)}</option>`,
    ),
  ].join("");

  const captionStyleOptionsHtml = CAPTION_PRESETS.map(
    (preset) =>
      `<option value="${escapeHtml(preset.id)}" ${project.captionStyleId === preset.id ? "selected" : ""}>${escapeHtml(preset.name)}</option>`,
  ).join("");

  const transitionOptionsHtml = TRANSITION_OPTIONS.map(
    (opt) =>
      `<option value="${escapeHtml(opt.id)}" ${project.transition === opt.id ? "selected" : ""}>${escapeHtml(opt.name)}</option>`,
  ).join("");

  const exportModeOptionsHtml = VIDEO_EXPORT_MODES.map(
    (mode) =>
      `<option value="${escapeHtml(mode.id)}" ${project.videoExportMode === mode.id ? "selected" : ""}>${escapeHtml(mode.name)}</option>`,
  ).join("");

  soundEl.innerHTML = `
    <p class="inspector-section-title">声音设置</p>

    <div class="compact-row">
      <span class="compact-label">语音引擎</span>
      <span class="compact-value">
        <span class="status-dot ${badge.tone === "accent" ? "dot-locked" : badge.tone === "info" ? "dot-ready" : "dot-draft"}"></span>
        <span>${escapeHtml(badge.label)}</span>
        <a href="#/settings">去设置切换</a>
      </span>
    </div>

    ${
      legacyOverride
        ? `
          <div class="legacy-override-box">
            <span>沿用旧项目设置：<strong>${escapeHtml(legacyOverride.label)}</strong></span>
            <button type="button" class="btn btn-sm" data-action="clear-legacy-tts-provider">改为跟随全局（${escapeHtml(
              legacyOverride.globalLabel,
            )}）</button>
          </div>
        `
        : ""
    }

    ${
      effectiveProvider === "custom"
        ? `
          <div class="field-stack">
            <label class="compact-label" for="insp-custom-voice">音色 ID（自定义引擎）</label>
            <input
              id="insp-custom-voice"
              class="form-control"
              type="text"
              data-project-field="customTtsVoice"
              value="${escapeHtml(project.customTtsVoice || "")}"
              placeholder="留空跟随全局 (${escapeHtml(state.aiSettings?.customTtsVoice || "zf_xiaoxiao")})"
            />
          </div>
        `
        : `
          <div class="field-stack">
            <label class="compact-label" for="insp-edge-voice">本项目音色</label>
            <select id="insp-edge-voice" class="form-control" data-project-field="edgeVoice">
              ${edgeVoiceOptionsHtml}
            </select>
          </div>
        `
    }

    <div class="compact-row">
      <span class="compact-label">全局语速</span>
      <span class="compact-value">
        <span>${escapeHtml(globalRate)}</span>
        <a href="#/settings">去设置修改</a>
      </span>
    </div>

    <label class="toggle-line">
      <span>显示字幕</span>
      <input type="checkbox" data-project-toggle="subtitleEnabled" ${project.subtitleEnabled ? "checked" : ""} />
    </label>

    ${
      project.subtitleEnabled
        ? `
          <div class="field-stack">
            <label class="compact-label" for="insp-caption-style">字幕样式</label>
            <select id="insp-caption-style" class="form-control" data-project-field="captionStyleId">
              ${captionStyleOptionsHtml}
            </select>
          </div>
        `
        : ""
    }

    <div class="field-stack">
      <label class="compact-label" for="insp-transition">页间转场</label>
      <select id="insp-transition" class="form-control" data-project-field="transition">
        ${transitionOptionsHtml}
      </select>
    </div>

    <div class="bgm-box">
      <div class="compact-row">
        <span class="compact-label">背景音乐 (BGM)</span>
        <div class="toast-actions">
          <button type="button" class="btn btn-sm" data-action="open-bgm-upload" ${state.busy ? "disabled" : ""}>${
            project.bgmFileName ? "更换" : "上传"
          }</button>
          ${
            project.bgmFileName
              ? `<button type="button" class="btn btn-sm btn-danger" data-action="remove-bgm" ${state.busy ? "disabled" : ""}>移除</button>`
              : ""
          }
        </div>
      </div>
      ${
        project.bgmFileName
          ? `
            <span class="bgm-file-name" title="${escapeHtml(project.bgmFileName)}">${escapeHtml(project.bgmFileName)}</span>
            <label class="toggle-line">
              <span>启用背景音乐</span>
              <input type="checkbox" data-project-toggle="bgmEnabled" ${project.bgmEnabled ? "checked" : ""} />
            </label>
            <div class="bgm-slider-row">
              <span>音量</span>
              <input type="range" min="0" max="1" step="0.01" value="${Number(project.bgmVolume ?? 0.12)}" data-project-number="bgmVolume" />
              <span data-bgm-vol-label>${bgmPct}%</span>
            </div>
          `
          : `<span class="settings-page-note">未上传背景音乐（支持 mp3 / wav / m4a）</span>`
      }
    </div>

    <details class="inspector-details" data-advanced-details ${openAdvanced ? "open" : ""}>
      <summary>高级导出与停顿</summary>
      <div class="inspector-details-body">
        <div class="field-stack">
          <label class="compact-label" for="insp-export-mode">导出模式</label>
          <select id="insp-export-mode" class="form-control" data-project-field="videoExportMode">
            ${exportModeOptionsHtml}
          </select>
        </div>
        <div class="field-grid-2">
          <div class="field-stack">
            <label class="compact-label" for="insp-sentence-pause">句间停顿 (ms)</label>
            <input
              id="insp-sentence-pause"
              class="form-control"
              type="number"
              min="0"
              max="5000"
              step="50"
              value="${Number(project.sentencePauseMs ?? 250)}"
              data-project-number="sentencePauseMs"
            />
          </div>
          <div class="field-stack">
            <label class="compact-label" for="insp-slide-pause">页间停顿 (ms)</label>
            <input
              id="insp-slide-pause"
              class="form-control"
              type="number"
              min="0"
              max="5000"
              step="50"
              value="${Number(project.slidePauseMs ?? 450)}"
              data-project-number="slidePauseMs"
            />
          </div>
        </div>
      </div>
    </details>
  `;
}

export function updateEditorRenderProgressRegion(container, state) {
  const el = container.querySelector('[data-region="editor-render-progress"]');
  if (!el) return;
  const job = state.renderJob;
  if (job.status === "running") {
    const pct = Math.max(0, Math.min(100, Math.round((Number(job.progress) || 0) * 100)));
    el.innerHTML = `
      <div class="progress-block">
        <div class="compact-row">
          <strong style="font-size:12px;">服务端合成中 · ${pct}%</strong>
          <span class="settings-page-note">${job.slideIndex > 0 ? `第 ${job.slideIndex}/${job.totalSlides} 页` : "准备中"}</span>
        </div>
        <div class="progress-bar"><div class="progress-bar-fill" style="width:${pct}%"></div></div>
        <span class="settings-page-note">${escapeHtml(job.message || "任务在服务端异步执行，不阻断编辑。")}</span>
      </div>
    `;
    return;
  }

  if (job.status === "error") {
    el.innerHTML = `
      <div class="progress-block is-error">
        <strong style="font-size:12px;color:var(--danger);">上次生成失败</strong>
        <span class="settings-page-note" style="color:var(--danger);">${escapeHtml(job.error || job.message || "渲染异常")}</span>
        <div>
          <button type="button" class="btn btn-sm btn-danger" data-action="generate-video">重试</button>
        </div>
      </div>
    `;
    return;
  }

  el.innerHTML = `<p class="inspector-section-title">成品与队列</p>`;
}

export function updateEditorLatestVideoRegion(container, state) {
  const el = container.querySelector('[data-region="editor-latest-video"]');
  if (!el) return;

  const project = state.project;
  const video = state.videoExport || project?.videoExport || null;
  const fileName = video?.fileName || "";
  const downloadUrl = fileName ? video.downloadUrl || buildExportDownloadUrl(fileName) : "";
  const signature = downloadUrl ? `${downloadUrl}::${video.exportedAt || ""}` : "";

  // Preserve <video> DOM node across 2s queue polls when export URL has not changed
  if (el.dataset.videoSignature === signature) {
    return;
  }
  el.dataset.videoSignature = signature;

  if (!downloadUrl) {
    el.innerHTML = `<p class="settings-page-note" style="margin:0;">本项目尚未生成视频，点击顶栏「生成视频」开始合成。</p>`;
    return;
  }

  const sizeLabel = video.sizeBytes ? formatFileSize(video.sizeBytes) : "";
  const exportedLabel = video.exportedAt ? formatShortDateTime(video.exportedAt) : "";

  el.innerHTML = `
    <div class="latest-video-card">
      <video class="latest-video-player" controls preload="metadata" src="${escapeHtml(downloadUrl)}"></video>
      <div class="latest-video-meta" title="${escapeHtml(fileName)}">${escapeHtml(fileName)}</div>
      <div class="compact-row">
        <span class="settings-page-note">${[sizeLabel, exportedLabel].filter(Boolean).join(" · ")}</span>
        <a class="btn btn-sm btn-soft" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(fileName)}">↓ 下载 MP4</a>
      </div>
    </div>
  `;
}

export function renderQueueItemsMarkup(jobs = []) {
  if (!Array.isArray(jobs) || jobs.length === 0) {
    return `<p class="settings-page-note" style="margin:0;">当前没有渲染队列任务。</p>`;
  }

  const statusMeta = {
    queued: { label: "排队中", dot: "dot-draft" },
    running: { label: "合成中", dot: "dot-ready" },
    done: { label: "已完成", dot: "dot-locked" },
    error: { label: "失败", dot: "dot-danger" },
  };

  return `
    <div class="queue-mini-list">
      ${jobs
        .slice(0, 8)
        .map((job) => {
          const meta = statusMeta[job.status] || { label: job.status || "未知", dot: "dot-draft" };
          const pct = Math.max(0, Math.min(100, Math.round(Number(job.progress || 0))));
          const badge =
            job.status === "queued" && Number(job.queuePosition) > 0
              ? `${meta.label} #${job.queuePosition}`
              : `${meta.label} · ${pct}%`;
          const downloadUrl =
            job.status === "done" && job.result?.fileName
              ? job.result.downloadUrl || buildExportDownloadUrl(job.result.fileName)
              : "";
          return `
            <div class="queue-item">
              <div class="queue-item-head">
                <span class="queue-item-title" title="${escapeHtml(job.title || job.fileName || job.jobId)}">${escapeHtml(
                  job.title || job.fileName || job.projectId || job.jobId.slice(0, 8),
                )}</span>
                <span class="status-inline">
                  <span class="status-dot ${meta.dot}"></span>
                  <span>${escapeHtml(badge)}</span>
                </span>
              </div>
              <p class="queue-item-msg">${escapeHtml(job.error || job.message || "等待处理")}</p>
              <div class="progress-bar"><div class="progress-bar-fill" style="width:${pct}%"></div></div>
              ${
                downloadUrl
                  ? `<div><a class="btn btn-sm btn-soft" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(
                      job.result.fileName,
                    )}">↓ 下载 MP4</a></div>`
                  : ""
              }
            </div>
          `;
        })
        .join("")}
    </div>
  `;
}

export function updateEditorQueueRegion(container, state) {
  const el = container.querySelector('[data-region="editor-queue"]');
  if (!el) return;
  const jobs = state.renderQueue.jobs || [];
  if (jobs.length === 0) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `
    <div class="compact-row" style="margin-bottom:6px;">
      <span class="inspector-section-title" style="margin:0;">渲染队列 (${jobs.length})</span>
      <button type="button" class="btn btn-sm btn-ghost" data-action="refresh-render-queue">刷新</button>
    </div>
    ${renderQueueItemsMarkup(jobs)}
  `;
}
