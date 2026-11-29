import { formatDuration } from "./studioModel.js";
import { buildProjectCoverUrl } from "./projectLibrary.js";
import { buildExportDownloadUrl } from "./videoRenderer.js";
import { escapeHtml, formatShortDateTime } from "./studioViewModel.js";

export function renderProjectsView(container, state) {
  if (!container) return;

  const items = state.library.items || [];
  const legacyItems = state.legacyImport.dismissed ? [] : state.legacyImport.items || [];
  const batchMode = Boolean(state.library.batchMode);
  const selectedIds = new Set(state.library.selectedIds || []);
  const selectedCount = items.filter((item) => selectedIds.has(item.id)).length;
  const allSelected = items.length > 0 && selectedCount === items.length;
  const openMenuId = state.ui.openProjectMenuId || "";

  const legacyBannerHtml =
    legacyItems.length > 0
      ? `
        <div class="banner-strip">
          <span>检测到浏览器本地还有 <strong>${legacyItems.length}</strong> 个旧版项目，可一键导入服务端实现跨设备同步。</span>
          <div class="banner-strip-actions">
            <button type="button" class="btn btn-sm btn-primary" data-action="import-legacy-projects" ${
              state.legacyImport.importing ? "disabled" : ""
            }>${state.legacyImport.importing ? "导入中..." : "导入到服务端"}</button>
            <button type="button" class="btn btn-sm" data-action="dismiss-legacy-import">忽略</button>
          </div>
        </div>
      `
      : "";

  const toolbarHtml =
    items.length > 0
      ? `
        <div class="projects-toolbar" data-dropzone="projects">
          <div class="projects-toolbar-left">
            <button type="button" class="btn btn-lg btn-primary" data-action="open-ppt-upload" ${state.busy ? "disabled" : ""}>+ 导入 PPTX</button>
            <span class="projects-toolbar-hint">也可直接将 .pptx 文件拖放到页面任意位置</span>
          </div>
          <div class="projects-toolbar-right">
            ${
              batchMode
                ? `
                  <button type="button" class="btn btn-sm" data-action="toggle-select-all-library">${
                    allSelected ? "取消全选" : "全选"
                  }</button>
                  <button type="button" class="btn btn-sm btn-primary" data-action="batch-generate-videos" ${
                    selectedCount === 0 || state.library.batchSubmitting ? "disabled" : ""
                  }>${state.library.batchSubmitting ? "提交中..." : `提交批量生成 (${selectedCount})`}</button>
                  <button type="button" class="btn btn-sm btn-ghost" data-action="toggle-batch-mode">退出批量</button>
                `
                : `
                  <button type="button" class="btn btn-sm" data-action="toggle-batch-mode">批量生成</button>
                `
            }
          </div>
        </div>
      `
      : "";

  let bodyHtml = "";
  if (state.library.loading && items.length === 0) {
    bodyHtml = `<p class="projects-toolbar-hint">正在读取项目库...</p>`;
  } else if (state.library.error && items.length === 0) {
    bodyHtml = `
      <div class="banner-strip banner-strip-warn">
        <span>${escapeHtml(state.library.error)}</span>
        <button type="button" class="btn btn-sm" data-action="refresh-projects">重试</button>
      </div>
    `;
  } else if (items.length === 0) {
    bodyHtml = `
      <div class="dropzone-empty" data-action="open-ppt-upload" data-dropzone="projects" role="button" tabindex="0">
        <button type="button" class="btn btn-lg btn-primary" data-action="open-ppt-upload">+ 导入 PPTX</button>
        <p class="dropzone-title">拖放或选择一份 .pptx 文件开始制作</p>
        <p class="dropzone-desc">导入后自动提取页图与文本，进入编辑器修改讲稿并一键合成 1080p 有声视频。</p>
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="projects-grid">
        ${items
          .map((item) => {
            const coverUrl = buildProjectCoverUrl(item);
            const isExported = Boolean(item.videoFileName || item.exportedAt);
            const isSelected = batchMode && selectedIds.has(item.id);
            const isMenuOpen = openMenuId === item.id;
            const title = item.displayTitle || item.title || "未命名项目";
            const downloadUrl = item.videoFileName ? buildExportDownloadUrl(item.videoFileName) : "";
            return `
              <article class="project-card ${isSelected ? "is-selected" : ""}" data-project-card="${escapeHtml(item.id)}">
                <div class="project-cover-wrap" data-action="${batchMode ? "toggle-card-select" : "open-project"}" data-project-id="${escapeHtml(item.id)}">
                  ${
                    batchMode
                      ? `<label class="project-batch-check" data-stop-propagation="1">
                          <input type="checkbox" ${isSelected ? "checked" : ""} data-library-select="${escapeHtml(item.id)}" />
                        </label>`
                      : ""
                  }
                  ${
                    coverUrl
                      ? `<img class="project-cover-img" src="${escapeHtml(coverUrl)}" alt="${escapeHtml(title)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='block';" /><span class="project-cover-placeholder" style="display:none;">暂无封面</span>`
                      : `<span class="project-cover-placeholder">暂无封面</span>`
                  }
                </div>
                <div class="project-card-body">
                  <div class="project-card-head">
                    <h2 class="project-card-title" data-action="${batchMode ? "toggle-card-select" : "open-project"}" data-project-id="${escapeHtml(item.id)}" title="${escapeHtml(title)}">${escapeHtml(title)}</h2>
                    <div class="popover-anchor">
                      <button type="button" class="btn btn-ghost btn-icon" data-action="toggle-project-menu" data-project-id="${escapeHtml(item.id)}" aria-label="更多操作">⋯</button>
                      ${
                        isMenuOpen
                          ? `
                            <div class="menu-popover" data-menu-popover>
                              <button type="button" class="menu-item" data-action="rename-project" data-project-id="${escapeHtml(item.id)}">重命名</button>
                              <button type="button" class="menu-item" data-action="export-project-plan" data-project-id="${escapeHtml(item.id)}">导出方案 (JSON+SRT)</button>
                              ${
                                downloadUrl
                                  ? `<a class="menu-item" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(item.videoFileName)}">↓ 下载 MP4</a>`
                                  : ""
                              }
                              <div class="menu-sep"></div>
                              <button type="button" class="menu-item menu-item-danger" data-action="delete-project" data-project-id="${escapeHtml(item.id)}">删除项目</button>
                            </div>
                          `
                          : ""
                      }
                    </div>
                  </div>
                  <div class="project-card-meta">
                    <span>${Number(item.slideCount || 0)} 页 · ${escapeHtml(formatDuration(Number(item.totalDurationSec || 0)))}</span>
                    <span class="status-inline">
                      <span class="status-dot ${isExported ? "dot-locked" : "dot-draft"}"></span>
                      <span>${isExported ? "已生成" : "编辑中"}</span>
                    </span>
                  </div>
                  <div class="project-card-meta">
                    <span>编辑于 ${escapeHtml(formatShortDateTime(item.savedAt))}</span>
                  </div>
                </div>
              </article>
            `;
          })
          .join("")}
      </div>
    `;
  }

  container.innerHTML = `
    <div class="page-wrap">
      ${legacyBannerHtml}
      ${toolbarHtml}
      ${bodyHtml}
    </div>
  `;
}
