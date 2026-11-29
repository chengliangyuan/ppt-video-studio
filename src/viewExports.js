import { formatDuration } from "./studioModel.js";
import { buildExportDownloadUrl } from "./videoRenderer.js";
import {
  escapeHtml,
  formatFileSize,
  formatShortDateTime,
  matchExportsWithProjects,
} from "./studioViewModel.js";

export function mountExportsShell(container) {
  if (!container) return;
  container.innerHTML = `
    <div class="page-wrap">
      <div data-region="exports-disk-bar"></div>
      <div data-region="exports-player"></div>
      <div data-region="exports-list"></div>
    </div>
  `;
}

export function updateExportsDiskBar(container, state) {
  const el = container.querySelector('[data-region="exports-disk-bar"]');
  if (!el) return;

  const usage = state.diskUsage.data;
  const exportItems = state.exports.items || [];
  const exportsCount = usage ? Number(usage.exports?.fileCount || 0) : exportItems.length;
  const exportsBytes = usage
    ? Number(usage.exports?.sizeBytes || 0)
    : exportItems.reduce((sum, item) => sum + (Number(item.sizeBytes) || 0), 0);
  const cacheTotal = usage ? Number(usage.caches?.totalBytes || 0) : 0;
  const ttsBytes = usage ? Number(usage.caches?.ttsCache?.sizeBytes || 0) : 0;
  const tmpBytes = usage ? Number(usage.caches?.tmpVideoCache?.sizeBytes || 0) : 0;
  const previewBytes = usage ? Number(usage.caches?.nativePreview?.sizeBytes || 0) : 0;

  el.innerHTML = `
    <div class="disk-bar">
      <div class="disk-bar-stats">
        <span><strong>成品总计：</strong>${escapeHtml(formatFileSize(exportsBytes))}（共 ${exportsCount} 个）</span>
        ${
          usage
            ? `<span class="disk-bar-sub">缓存占用：${escapeHtml(formatFileSize(cacheTotal))}（TTS ${escapeHtml(
                formatFileSize(ttsBytes),
              )} · 临时视频 ${escapeHtml(formatFileSize(tmpBytes))} · 预览 ${escapeHtml(formatFileSize(previewBytes))}）</span>`
            : `<span class="disk-bar-sub">${state.diskUsage.loading ? "正在读取磁盘占用..." : "服务端缓存每 24 小时自动清理"}</span>`
        }
      </div>
      <div class="disk-bar-actions">
        <button type="button" class="btn btn-sm" data-action="refresh-exports" ${state.exports.loading ? "disabled" : ""}>刷新</button>
        <button type="button" class="btn btn-sm btn-soft" data-action="run-disk-cleanup" ${
          state.diskUsage.cleaning ? "disabled" : ""
        }>${state.diskUsage.cleaning ? "清理中..." : "清理过期缓存"}</button>
      </div>
    </div>
  `;
}

export function updateExportsPlayer(container, state) {
  const el = container.querySelector('[data-region="exports-player"]');
  if (!el) return;

  const activeFile = state.ui.previewExportFileName || "";
  if (el.dataset.activeFile === activeFile) {
    return;
  }
  el.dataset.activeFile = activeFile;

  if (!activeFile) {
    el.innerHTML = "";
    return;
  }

  const matchedItem = (state.exports.items || []).find((item) => item.fileName === activeFile);
  const downloadUrl = matchedItem?.downloadUrl || buildExportDownloadUrl(activeFile);

  el.innerHTML = `
    <div class="export-player-banner">
      <div class="compact-row">
        <strong>正在播放：${escapeHtml(activeFile)}</strong>
        <div class="toast-actions">
          <a class="btn btn-sm btn-soft" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(activeFile)}">↓ 下载 MP4</a>
          <button type="button" class="btn btn-sm btn-ghost" data-action="close-export-player">× 关闭</button>
        </div>
      </div>
      <video class="export-player-video" controls autoplay preload="metadata" src="${escapeHtml(downloadUrl)}"></video>
    </div>
  `;
}

export function updateExportsList(container, state) {
  const el = container.querySelector('[data-region="exports-list"]');
  if (!el) return;

  if (state.exports.loading && (state.exports.items || []).length === 0) {
    el.innerHTML = `<p class="projects-toolbar-hint">正在读取成品列表...</p>`;
    return;
  }

  if (state.exports.error && (state.exports.items || []).length === 0) {
    el.innerHTML = `
      <div class="banner-strip banner-strip-warn">
        <span>${escapeHtml(state.exports.error)}</span>
        <button type="button" class="btn btn-sm" data-action="refresh-exports">重试</button>
      </div>
    `;
    return;
  }

  const enriched = matchExportsWithProjects(state.exports.items || [], state.library.items || []);
  if (enriched.length === 0) {
    el.innerHTML = `
      <div class="dropzone-empty" style="cursor:default;">
        <p class="dropzone-title">成品库还是空的</p>
        <p class="dropzone-desc">在项目编辑器中点击「生成视频」后，导出的 MP4 会自动出现在这里。</p>
        <a href="#/projects" class="btn btn-primary">前往项目库</a>
      </div>
    `;
    return;
  }

  const rowsHtml = enriched
    .map((item) => {
      const downloadUrl = item.downloadUrl || buildExportDownloadUrl(item.fileName);
      const durationText = item.durationSec > 0 ? `~${formatDuration(item.durationSec)}` : "--";
      const thumbHtml = item.coverUrl
        ? `<img src="${escapeHtml(item.coverUrl)}" alt="${escapeHtml(item.fileName)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='inline';" /><span class="export-thumb-fallback" style="display:none;">MP4</span>`
        : `<span class="export-thumb-fallback">MP4</span>`;
      const projectCell = item.projectId
        ? `<a href="#/editor/${encodeURIComponent(item.projectId)}">${escapeHtml(item.projectTitle || item.projectId)}</a>`
        : `<span class="export-project-sub">未关联项目</span>`;

      return `
        <tr>
          <td style="width:80px;"><div class="export-thumb">${thumbHtml}</div></td>
          <td class="export-name-cell">
            <div class="export-file-title" title="${escapeHtml(item.fileName)}">${escapeHtml(item.fileName)}</div>
          </td>
          <td>${projectCell}</td>
          <td style="white-space:nowrap;">${escapeHtml(formatShortDateTime(item.modifiedAt))}</td>
          <td style="white-space:nowrap;font-variant-numeric:tabular-nums;">${escapeHtml(durationText)}</td>
          <td style="white-space:nowrap;font-variant-numeric:tabular-nums;">${escapeHtml(formatFileSize(item.sizeBytes))}</td>
          <td>
            <div class="export-actions-cell">
              <button type="button" class="btn btn-sm" data-action="play-export" data-export-file="${escapeHtml(item.fileName)}">▶ 播放</button>
              <a class="btn btn-sm btn-soft" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(item.fileName)}">↓ 下载</a>
              <button type="button" class="btn btn-sm btn-danger" data-action="delete-export" data-export-file="${escapeHtml(item.fileName)}">删除</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  const cardsHtml = enriched
    .map((item) => {
      const downloadUrl = item.downloadUrl || buildExportDownloadUrl(item.fileName);
      const durationText = item.durationSec > 0 ? `~${formatDuration(item.durationSec)}` : "--";
      const thumbHtml = item.coverUrl
        ? `<img src="${escapeHtml(item.coverUrl)}" alt="${escapeHtml(item.fileName)}" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='inline';" /><span class="export-thumb-fallback" style="display:none;">MP4</span>`
        : `<span class="export-thumb-fallback">MP4</span>`;
      const projectLink = item.projectId
        ? `<a href="#/editor/${encodeURIComponent(item.projectId)}">${escapeHtml(item.projectTitle || item.projectId)}</a>`
        : `<span>未关联项目</span>`;

      return `
        <article class="export-mobile-card">
          <div class="export-mobile-top">
            <div class="export-thumb">${thumbHtml}</div>
            <div style="min-width:0;flex:1 1 auto;">
              <div class="export-file-title" title="${escapeHtml(item.fileName)}">${escapeHtml(item.fileName)}</div>
              <div class="export-project-sub">${projectLink}</div>
            </div>
          </div>
          <div class="export-mobile-meta">
            <span>${escapeHtml(formatShortDateTime(item.modifiedAt))}</span>
            <span>时长 ${escapeHtml(durationText)}</span>
            <span>${escapeHtml(formatFileSize(item.sizeBytes))}</span>
          </div>
          <div class="export-actions-cell" style="justify-content:flex-start;">
            <button type="button" class="btn btn-sm" data-action="play-export" data-export-file="${escapeHtml(item.fileName)}">▶ 播放</button>
            <a class="btn btn-sm btn-soft" href="${escapeHtml(downloadUrl)}" download="${escapeHtml(item.fileName)}">↓ 下载</a>
            <button type="button" class="btn btn-sm btn-danger" data-action="delete-export" data-export-file="${escapeHtml(item.fileName)}">删除</button>
          </div>
        </article>
      `;
    })
    .join("");

  el.innerHTML = `
    <div class="exports-table-wrap">
      <table class="exports-table">
        <thead>
          <tr>
            <th>封面</th>
            <th>文件名</th>
            <th>所属项目</th>
            <th>生成时间</th>
            <th>时长</th>
            <th>大小</th>
            <th style="text-align:right;">操作</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
    <div class="exports-cards">${cardsHtml}</div>
  `;
}
