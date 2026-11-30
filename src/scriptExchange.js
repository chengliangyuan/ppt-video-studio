function normalizeLineEndings(value) {
  return String(value ?? "").replace(/^\uFEFF/u, "").replace(/\r\n?/g, "\n");
}

function trimOuterBlankLines(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") {
    start += 1;
  }
  while (end > start && lines[end - 1].trim() === "") {
    end -= 1;
  }
  return lines.slice(start, end);
}

function normalizeSlideNarrationForExport(narration) {
  const normalized = normalizeLineEndings(narration);
  if (!normalized.trim()) {
    return "";
  }
  return trimOuterBlankLines(normalized.split("\n")).join("\n");
}

const PAGE_MARKER_PATTERNS = [
  // === 第1页 === / === 第 1 页 === / == 第1页 == / === 第1页
  /^={2,}\s*第\s*(\d+)\s*页\s*={0,}\s*$/u,
  // **=== 第1页 ===** (AI occasionally wraps === marker in bold)
  /^(?:\*\*|__)\s*={2,}\s*第\s*(\d+)\s*页\s*={0,}\s*(?:\*\*|__)\s*$/u,
  // # 第1页 / ## 第 1 页 / ### 第1页 / #### 第1页 (1-4 #)
  /^#{1,4}\s*第\s*(\d+)\s*页(?:\s*#{1,4})?\s*$/u,
  // **第1页** / __第 1 页__
  /^(?:\*\*|__)\s*第\s*(\d+)\s*页\s*(?:\*\*|__)\s*$/u,
  // [第1页] / [ 第 1 页 ]
  /^\[\s*第\s*(\d+)\s*页\s*\]\s*$/u,
  // 【第1页】 / 【 第 1 页 】
  /^【\s*第\s*(\d+)\s*页\s*】\s*$/u,
  // --- 第1页 ---
  /^-{2,}\s*第\s*(\d+)\s*页\s*-{2,}\s*$/u,
];

function matchPageMarker(line) {
  const trimmed = String(line ?? "").trim();
  if (!trimmed) {
    return null;
  }
  for (const pattern of PAGE_MARKER_PATTERNS) {
    const match = trimmed.match(pattern);
    if (match) {
      const page = Number.parseInt(match[1], 10);
      if (Number.isInteger(page) && page >= 1) {
        return page;
      }
      return null;
    }
  }
  return null;
}

export function sanitizeExportFileName(rawName, fallback = "未命名项目") {
  const cleaned = String(rawName ?? "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/^[.\s-]+|[.\s-]+$/g, "")
    .trim();
  return cleaned || fallback;
}

export function buildNarrationExportFileName(project) {
  const title = sanitizeExportFileName(project?.title || project?.displayTitle || "", "未命名项目");
  return `${title}-讲稿.md`;
}

export function buildNarrationExport(project) {
  const slides = Array.isArray(project?.slides) ? project.slides : [];
  const projectTitle = String(project?.title || project?.displayTitle || "未命名项目").replace(/\s+/g, " ").trim() || "未命名项目";

  const headerLines = [
    `你是一名专业的中文口播稿润色师。请帮我润色 PPT 演示文稿《${projectTitle}》（共 ${slides.length} 页）的逐页口播讲稿。`,
    "",
    "润色要求：",
    "1. 严格保持页数与顺序不变，不要增删页面，也不要合并或拆分页面。",
    "2. 不要修改任何以 === 开头的分页标记行（例如保持“=== 第N页 ===”的格式与位置不变）。",
    "3. 口语流畅自然，适合配音朗读，去掉生硬书面语和不必要的重复。",
    "4. 严格保留原文中的所有事实、专有名词与数字，不要改动数据。",
    "5. 不要添加原文没有的新观点、新案例或额外内容。",
    "6. 每页润色后的长度与原文大致相当（控制在 ±20% 以内）；原文为空的页面请保持留空。",
    "",
    "润色完成后，请把包含所有分页标记的全文原样发回（不要在结尾附加额外解释或寒暄），我会把整段文本导回软件自动按页对位。",
  ];

  const slideBlocks = slides.map((slide, index) => {
    const marker = `=== 第${index + 1}页 ===`;
    const body = normalizeSlideNarrationForExport(slide?.narration);
    return body ? `${marker}\n${body}` : marker;
  });

  return `${[headerLines.join("\n"), ...slideBlocks].join("\n\n")}\n`;
}

export function parseNarrationImport(text) {
  const normalized = normalizeLineEndings(text);
  const warnings = [];

  if (!normalized.trim()) {
    warnings.push("导入文本为空，未找到任何页码标记（如 === 第1页 ===）。");
    return { pages: [], warnings };
  }

  const lines = normalized.split("\n");
  const rawSections = [];
  let current = null;

  for (const line of lines) {
    const page = matchPageMarker(line);
    if (page !== null) {
      if (current) {
        rawSections.push(current);
      }
      current = { page, lines: [] };
      continue;
    }

    if (current) {
      current.lines.push(line);
    }
  }

  if (current) {
    rawSections.push(current);
  }

  if (rawSections.length === 0) {
    warnings.push("未找到任何页码标记（如 === 第1页 ===、## 第1页、**第1页**、[第1页]），请检查粘贴内容。");
    return { pages: [], warnings };
  }

  const pages = [];
  const seenIndexByPage = new Map();

  for (const section of rawSections) {
    const body = trimOuterBlankLines(section.lines).join("\n");
    if (seenIndexByPage.has(section.page)) {
      warnings.push(`检测到重复页码：第 ${section.page} 页（已采用最后一次出现的内容）。`);
      const existingIndex = seenIndexByPage.get(section.page);
      pages[existingIndex] = { page: section.page, text: body };
    } else {
      seenIndexByPage.set(section.page, pages.length);
      pages.push({ page: section.page, text: body });
    }
  }

  return { pages, warnings };
}

export function formatNarrationImportSummary(summary = {}) {
  const updatedCount = Array.isArray(summary.updated) ? summary.updated.length : Number(summary.updated) || 0;
  const skippedLockedCount = Array.isArray(summary.skippedLocked)
    ? summary.skippedLocked.length
    : Number(summary.skippedLocked) || 0;
  const unmatchedCount = Array.isArray(summary.unmatched) ? summary.unmatched.length : Number(summary.unmatched) || 0;

  const parts = [];
  if (updatedCount > 0) {
    parts.push(`已更新 ${updatedCount} 页`);
  }
  if (skippedLockedCount > 0) {
    parts.push(`跳过锁定 ${skippedLockedCount} 页`);
  }
  if (unmatchedCount > 0) {
    parts.push(`未匹配 ${unmatchedCount} 页`);
  }

  if (parts.length === 0) {
    return "已更新 0 页";
  }

  return parts.join(" · ");
}
