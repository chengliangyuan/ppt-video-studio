export const TTS_PROVIDER_OPTIONS = [
  { id: "", name: "跟随全局设置" },
  { id: "edge", name: "Edge 免费" },
  { id: "azure", name: "Azure Speech（微软官方）" },
  { id: "custom", name: "自定义（OpenAI 兼容）" },
];

export const DEFAULT_EDGE_TTS_VOICE = "zh-CN-XiaoxiaoNeural";

export const EDGE_TTS_VOICES = [
  { id: "zh-CN-XiaoxiaoNeural", name: "晓晓（温暖自然女声）" },
  { id: "zh-CN-YunyangNeural", name: "云扬（专业沉稳男声）" },
  { id: "zh-CN-XiaoyiNeural", name: "晓伊（亲切明快女声）" },
  { id: "zh-CN-YunjianNeural", name: "云健（浑厚叙事男声）" },
  { id: "zh-CN-YunxiNeural", name: "云希（阳光青年男声）" },
  { id: "zh-CN-XiaochenNeural", name: "晓辰（知性讲师女声）" },
];

export const NARRATION_TEMPLATES = [
  { id: "training", name: "课程培训（默认）", description: "企业培训讲师口吻，注重讲清原理、动作与注意事项。" },
  { id: "product", name: "产品汇报", description: "商务与产品汇报风格，突出背景、价值亮点与落地收益。" },
  { id: "brief", name: "简明速览", description: "直奔核心结论，精炼不啰嗦，适合快节奏概览。" },
  { id: "custom", name: "自定义模板", description: "使用自定义系统提示词控制讲稿风格与角色。" },
];

export const NARRATION_LENGTH_OPTIONS = [
  { id: "brief", name: "简明（2-4句 / 约 60-140 字）" },
  { id: "standard", name: "标准（4-7句 / 约 120-260 字）" },
  { id: "detailed", name: "详细（7-10句 / 约 220-400 字）" },
];

export const DEFAULT_NARRATION_TEMPLATE = "training";
export const DEFAULT_NARRATION_LENGTH = "standard";
export const DEFAULT_VISION_MIN_TEXT_LENGTH = 30;

export const CAPTION_PRESETS = [
  {
    id: "clean-bottom",
    name: "底部简洁条",
  },
  {
    id: "glass-box",
    name: "玻璃字幕框",
  },
  {
    id: "contrast-bold",
    name: "高对比加粗",
  },
];

export const VIDEO_EXPORT_MODES = [
  {
    id: "compatible",
    name: "兼容导出（Windows 7 稳定）",
    description: "分段统一编码参数后无损快速合并（兼容播放），仅合并异常时自动回退重编码。",
  },
  {
    id: "fast",
    name: "快速导出（微调优先）",
    description: "分段编码后默认无损拼接并开启 faststart，兼顾导出速度与常规播放。",
  },
];

export const DEFAULT_VIDEO_EXPORT_MODE = "compatible";

export const TRANSITION_OPTIONS = [
  {
    id: "fade",
    name: "淡入淡出（0.5s xfade）",
    description: "页间平滑淡入淡出，合并阶段重编码。",
  },
  {
    id: "none",
    name: "无转场（硬切 -c copy 最快）",
    description: "无转场效果，无 BGM 时默认 -c copy 无损极速合并。",
  },
];

export const DEFAULT_TRANSITION = "fade";
export const DEFAULT_TRANSITION_DURATION_SEC = 0.5;
export const DEFAULT_SENTENCE_PAUSE_MS = 250;
export const DEFAULT_SLIDE_PAUSE_MS = 450;
export const DEFAULT_BGM_VOLUME = 0.12;

export const NARRATION_REVIEW_STATUS = {
  DRAFT: "draft",
  EDITED: "edited",
  APPROVED: "approved",
};

export const EXTRACTION_TRACKS = {
  CONTENT: "pptx-content",
  VISUAL: "ppt-origin-visual",
};

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function cleanupTitle(title) {
  return String(title).replace(/\s+/g, " ").trim();
}

function normalizeComparableText(value) {
  return String(value)
    .replace(/\s+/g, "")
    .replace(/[《》〈〉「」『』【】〔〕()（）:：,，.。;；、\-—_]/g, "")
    .trim();
}

function normalizeNarrationWhitespace(value) {
  return String(value).replace(/\s+/g, " ").trim();
}

function unique(items) {
  return items.filter((item, index) => item && item !== items[index - 1]);
}

function buildContentTrackFromDeck(deck, options = {}) {
  const slides = Array.isArray(deck?.slides) ? deck.slides : [];
  const notesSlides = slides.filter((slide) => (Array.isArray(slide.notesItems) ? slide.notesItems.length : 0) > 0).length;
  return {
    id: EXTRACTION_TRACKS.CONTENT,
    strategy: "pptx-xml",
    label: "原始 PPTX XML",
    summary: notesSlides > 0 ? `已从原始 PPTX 提取 ${slides.length} 页文本，含 ${notesSlides} 页备注。` : `已从原始 PPTX 提取 ${slides.length} 页文本。`,
    status: slides.length > 0 ? "ready" : "idle",
    slideCount: slides.length,
    notesSlides,
    approximate: false,
    sourceFileName: options.sourceFileName ?? deck?.fileName ?? "",
  };
}

export function buildPendingVisualTrack(options = {}) {
  return {
    id: EXTRACTION_TRACKS.VISUAL,
    strategy: "native-preview",
    label: "原页快照待生成",
    summary: "画面轨会单独生成原页快照，不参与口播稿内容提取。",
    status: "pending",
    engine: "",
    engineLabel: "",
    approximate: true,
    fallbackLabel: "",
    warnings: [],
    sourceFileName: options.sourceFileName || "",
  };
}

export function buildVisualTrackFromManifest(manifest, options = {}) {
  const engineLabel = String(manifest?.engineLabel || manifest?.engine || "原页快照");
  const approximate = Boolean(manifest?.approximate);
  return {
    id: EXTRACTION_TRACKS.VISUAL,
    strategy: String(manifest?.engine || "native-preview"),
    label: engineLabel,
    summary: approximate
      ? `${engineLabel} 已接管画面轨；当前属于兼容预览，口播稿仍只使用原始 PPTX 文本。`
      : `${engineLabel} 已接管画面轨；口播稿继续只使用原始 PPTX 文本。`,
    status: "ready",
    engine: String(manifest?.engine || ""),
    engineLabel,
    approximate,
    fallbackLabel: String(manifest?.fallbackLabel || ""),
    warnings: Array.isArray(manifest?.warnings) ? manifest.warnings.map((item) => String(item)) : [],
    sourceFileName: options.sourceFileName || "",
  };
}

function buildSlideContentTrack(sourceSlide) {
  return {
    id: EXTRACTION_TRACKS.CONTENT,
    strategy: "pptx-xml",
    status: "ready",
    sourcePath: sourceSlide.sourcePath || "",
    notesPath: sourceSlide.notesPath || "",
    paragraphCount: Array.isArray(sourceSlide.sourceParagraphs) ? sourceSlide.sourceParagraphs.length : 0,
    notesCount: Array.isArray(sourceSlide.notesItems) ? sourceSlide.notesItems.length : 0,
    approximate: false,
  };
}

function buildSlideVisualTrack() {
  return {
    id: EXTRACTION_TRACKS.VISUAL,
    strategy: "native-preview",
    status: "pending",
    engine: "",
    approximate: true,
  };
}

function trimSentenceEnding(value) {
  return value.replace(/[。；;、，,\s]+$/g, "").trim();
}

function inferSceneLabel(title) {
  if (/目标|原则/.test(title)) {
    return "目标拆解";
  }
  if (/标准|规范|要求/.test(title)) {
    return "制度说明";
  }
  if (/方案|概述|介绍/.test(title)) {
    return "方案介绍";
  }
  if (/风险|禁令|问题/.test(title)) {
    return "风险提醒";
  }
  return "要点讲解";
}

function inferVisualHint(title, points) {
  if (/标准|规范|要求/.test(title)) {
    return "强调对照表与关键规则";
  }
  if (/目标/.test(title)) {
    return "聚焦三到四个结论型关键词";
  }
  if (points.length >= 4) {
    return "拆成分栏卡片，突出重点条目";
  }
  return "保留课件原意，适当加入镜头停顿";
}

function voiceLead(voiceId) {
  switch (voiceId) {
    case "qingyan":
      return "我们一起快速看一下";
    case "jingbo":
      return "这一页建议重点关注";
    default:
      return "这一页主要讲的是";
  }
}

function inferNarrationFocus(slide) {
  const title = cleanupTitle(slide.title);
  const sceneLabel = slide.sceneLabel || inferSceneLabel(title);

  if (slide.index === 1) {
    return "cover";
  }
  if (sceneLabel === "目标拆解") {
    return "goal";
  }
  if (sceneLabel === "制度说明") {
    return "standard";
  }
  if (sceneLabel === "风险提醒") {
    return "risk";
  }
  return "general";
}

function formatEnumeratedPoints(points) {
  const prefixes = ["第一", "第二", "第三", "第四", "第五"];
  return points
    .slice(0, prefixes.length)
    .map((point, index) => `${prefixes[index]}，${point}`)
    .join("；");
}

function isTitleEchoText(value, title) {
  const normalizedValue = normalizeComparableText(value);
  const normalizedTitle = normalizeComparableText(title);
  if (!normalizedValue || !normalizedTitle) {
    return false;
  }

  if (normalizedValue === normalizedTitle) {
    return true;
  }

  const minimumLength = Math.min(normalizedValue.length, normalizedTitle.length);
  if (minimumLength < 4) {
    return false;
  }

  return normalizedValue.startsWith(normalizedTitle) || normalizedTitle.startsWith(normalizedValue);
}

function buildNarrationIntro(slide, projectTitle, voiceId, focus) {
  if (focus === "cover") {
    return `各位同事，大家好。下面把《${projectTitle}》的重点内容做一次简要解读。`;
  }

  if (focus === "goal") {
    return "先来看这一页的目标和方向。这一页主要说明我们为什么做，以及最终要把工作落实到什么程度。";
  }

  if (focus === "standard") {
    return "接下来聚焦这一页的执行标准和落地要求。这一页重点统一执行标准，确保实际操作、检查口径和规范呈现保持一致。";
  }

  if (focus === "risk") {
    return "再看这一页的风险提醒。这里主要提醒大家哪些做法容易出问题，哪些要求必须严格遵守。";
  }

  return `${voiceLead(voiceId)}本页需要重点落实的关键信息。这一页我们把需要执行的内容快速梳理一下。`;
}

function buildNarrationBody(points, focus, concise) {
  if (points.length === 0) {
    if (focus === "cover") {
      return "后面我会按页面顺序，带大家逐项看清标准、禁令和落地要求。";
    }
    return "这一页主要起到过渡和引入作用，先把整体方向建立起来就可以。";
  }

  if (points.length === 1) {
    return concise
      ? `这一页先抓住一个核心点：${points[0]}。`
      : `这一页先抓住一个核心点，就是${points[0]}。把这一点理解透，后续执行口径就不会跑偏。`;
  }

  const pointSentence = formatEnumeratedPoints(points);
  return concise
    ? `这里重点记住：${pointSentence}。`
    : `这里建议大家重点记住以下几点：${pointSentence}。`;
}

function buildNarrationClosing(focus, pointCount, concise) {
  if (focus === "cover") {
    return concise ? "我们先建立整体认识，再逐页展开。" : "先建立整体认识，后面再逐页展开执行要求。";
  }

  if (focus === "goal") {
    return concise ? "后续动作都围绕这些目标展开。" : "后续所有动作、检查和整改，基本都围绕这几个目标展开。";
  }

  if (focus === "standard") {
    return concise
      ? "实际执行时按这些标准逐项对照即可。"
      : "实际执行时，建议大家按这些标准逐项对照，避免出现理解不一、做法不一的情况。";
  }

  if (focus === "risk") {
    return concise
      ? "这些地方一旦出错，会直接影响执行规范性。"
      : "这些地方一旦做错，不仅影响执行规范性，也容易在检查时被直接指出。";
  }

  if (pointCount <= 1) {
    return concise ? "后续按这个点继续展开即可。" : "后续落地时，只要围绕这个核心点持续展开就可以。";
  }

  return concise ? "落地时按这些要点逐项核对。" : "真正落地时，建议大家按这些要点逐项核对，保证动作一致、口径统一。";
}

export function estimateDurationFromNarration(narration) {
  const characterCount = narration.replace(/\s+/g, "").length;
  return clamp(Math.ceil(characterCount / 5), 6, 40);
}

export function splitNarrationIntoCaptionSegments(narration) {
  const normalized = normalizeNarrationWhitespace(narration);
  if (!normalized) {
    return [];
  }

  const segments = normalized.match(/[^。！？!?；;]+[。！？!?；;]?/g) ?? [normalized];
  return segments.map((segment) => segment.trim()).filter(Boolean);
}

function captionSegmentWeight(text) {
  const normalized = normalizeNarrationWhitespace(text);
  const characterCount = Math.max(1, normalized.replace(/\s+/g, "").length);
  const tail = normalized.at(-1) ?? "";

  if (/[。！？!?]/.test(tail)) {
    return characterCount + 10;
  }

  if (/[；;]/.test(tail)) {
    return characterCount + 6;
  }

  return characterCount + 2;
}

export function buildCaptionTimeline(narration, durationSec) {
  const segments = splitNarrationIntoCaptionSegments(narration);
  if (segments.length === 0) {
    return [];
  }

  const safeDuration = Math.max(0.1, Number(durationSec) || 0);
  const averageDuration = safeDuration / segments.length;
  const minimumDuration = Math.min(1.2, Math.max(0.28, averageDuration * 0.45));
  const weights = segments.map(captionSegmentWeight);
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0) || 1;

  let segmentDurations = weights.map((weight) => (safeDuration * weight) / totalWeight);
  segmentDurations = segmentDurations.map((value) => Math.max(value, minimumDuration));

  const scaledTotal = segmentDurations.reduce((sum, value) => sum + value, 0) || safeDuration;
  const scale = safeDuration / scaledTotal;
  segmentDurations = segmentDurations.map((value) => value * scale);

  let cursor = 0;
  return segments.map((text, index) => {
    const startSec = cursor;
    const endSec =
      index === segments.length - 1 ? safeDuration : Math.min(safeDuration, cursor + segmentDurations[index]);
    cursor = endSec;
    return {
      text,
      startSec,
      endSec,
    };
  });
}

export function getCaptionTextAtTime(narration, durationSec, elapsedSec) {
  const timeline = buildCaptionTimeline(narration, durationSec);
  if (timeline.length === 0) {
    return "";
  }

  const safeElapsed = Math.max(0, Number(elapsedSec) || 0);
  const activeSegment =
    timeline.find((segment, index) => safeElapsed < segment.endSec || index === timeline.length - 1) ?? timeline[0];
  return activeSegment.text;
}

export function generateNarration(slide, projectTitle, options = {}) {
  const points = unique(slide.bodyPoints)
    .slice(0, 5)
    .map(trimSentenceEnding)
    .filter(Boolean)
    .filter((point) => !isTitleEchoText(point, slide.title));
  const focus = inferNarrationFocus(slide);
  const concise = options.concise === true;
  const intro = buildNarrationIntro(slide, projectTitle, options.voiceId, focus);
  const body = buildNarrationBody(points, focus, concise);
  const closing = buildNarrationClosing(focus, points.length, concise);

  return [intro, body, closing].filter(Boolean).join("");
}

function ensureNarrationAuditFields(slide) {
  const now = new Date().toISOString();
  slide.narrationSource = slide.narrationSource || "template";
  slide.narrationProvider = slide.narrationProvider || "local-template";
  slide.narrationReviewStatus = slide.narrationReviewStatus || NARRATION_REVIEW_STATUS.DRAFT;
  slide.narrationLocked = Boolean(slide.narrationLocked);
  slide.narrationEditedAt = slide.narrationEditedAt || "";
  slide.narrationSavedAt = slide.narrationSavedAt || now;
  slide.narrationReviewedAt = slide.narrationReviewedAt || "";
  return slide;
}

export function markAiNarration(slide, narration, options = {}) {
  const timestamp = options.timestamp || new Date().toISOString();
  slide.narration = narration;
  slide.narrationSource = "ai";
  slide.narrationProvider = options.provider || "remote-llm";
  slide.narrationReviewStatus = NARRATION_REVIEW_STATUS.DRAFT;
  slide.narrationLocked = false;
  slide.narrationEditedAt = "";
  slide.narrationSavedAt = timestamp;
  slide.narrationReviewedAt = "";
  return ensureNarrationAuditFields(slide);
}

export function markManualNarrationEdited(slide, narration, options = {}) {
  const timestamp = options.timestamp || new Date().toISOString();
  slide.narration = narration;
  slide.narrationSource = "manual";
  slide.narrationProvider = options.provider || "human";
  slide.narrationReviewStatus = NARRATION_REVIEW_STATUS.EDITED;
  slide.narrationEditedAt = timestamp;
  slide.narrationReviewedAt = "";
  return ensureNarrationAuditFields(slide);
}

export function markManualNarrationApproved(slide, options = {}) {
  const timestamp = options.timestamp || new Date().toISOString();
  slide.narrationSource = "manual";
  slide.narrationProvider = options.provider || "human";
  slide.narrationReviewStatus = NARRATION_REVIEW_STATUS.APPROVED;
  slide.narrationLocked = options.locked ?? true;
  slide.narrationEditedAt = slide.narrationEditedAt || timestamp;
  slide.narrationSavedAt = timestamp;
  slide.narrationReviewedAt = timestamp;
  return ensureNarrationAuditFields(slide);
}

export function markExternalNarrationImported(slide, narration, options = {}) {
  const timestamp = options.timestamp || new Date().toISOString();
  slide.narration = String(narration ?? "");
  slide.narrationSource = "external";
  slide.narrationProvider = options.provider || "external-import";
  slide.narrationReviewStatus = NARRATION_REVIEW_STATUS.EDITED;
  slide.narrationLocked = false;
  slide.narrationEditedAt = timestamp;
  slide.narrationSavedAt = timestamp;
  slide.narrationReviewedAt = "";
  return ensureNarrationAuditFields(slide);
}

export function applyNarrationImport(project, parsedImport, options = {}) {
  const slides = Array.isArray(project?.slides) ? project.slides : [];
  const pages = Array.isArray(parsedImport)
    ? parsedImport
    : Array.isArray(parsedImport?.pages)
      ? parsedImport.pages
      : [];
  const warnings = Array.isArray(parsedImport?.warnings) ? [...parsedImport.warnings] : [];
  const timestamp = options.timestamp || new Date().toISOString();

  const updated = [];
  const skippedLocked = [];
  const unmatched = [];

  for (const entry of pages) {
    const pageNum = Number(entry?.page);
    if (!Number.isInteger(pageNum) || pageNum < 1 || pageNum > slides.length) {
      if (Number.isInteger(pageNum)) {
        unmatched.push(pageNum);
      }
      warnings.push(`第 ${entry?.page} 页超出当前项目页数（共 ${slides.length} 页），已跳过。`);
      continue;
    }

    const slide = slides[pageNum - 1];
    if (!slide) {
      unmatched.push(pageNum);
      warnings.push(`第 ${pageNum} 页未找到对应幻灯片，已跳过。`);
      continue;
    }

    if (slide.narrationLocked === true) {
      skippedLocked.push(pageNum);
      continue;
    }

    markExternalNarrationImported(slide, entry?.text ?? "", {
      timestamp,
      provider: options.provider,
    });
    slide.durationSec = estimateDurationFromNarration(slide.narration);
    updated.push(pageNum);
  }

  return {
    updated,
    skippedLocked,
    unmatched,
    warnings,
  };
}

export function setNarrationLocked(slide, locked) {
  slide.narrationLocked = Boolean(locked);
  return ensureNarrationAuditFields(slide);
}

export function collectNarrationRefinementCandidates(project, options = {}) {
  const scope = options.scope === "slide" ? "slide" : "all";
  const slides = Array.isArray(project?.slides) ? project.slides : [];
  const selectedSlideIndex = Number(options.selectedSlideIndex) || 0;

  if (scope === "slide") {
    return {
      slides: [slides[selectedSlideIndex]].filter(Boolean),
      skippedLockedCount: 0,
      lockedSlides: [],
    };
  }

  const lockedSlides = slides.filter((slide) => slide?.narrationLocked);
  return {
    slides: slides.filter((slide) => !slide?.narrationLocked),
    skippedLockedCount: lockedSlides.length,
    lockedSlides,
  };
}

export function normalizeProjectDraft(project) {
  if (!project || !Array.isArray(project.slides)) {
    return project;
  }

  project.contentSourceFileName = project.contentSourceFileName || project.sourceFileName || "";
  project.visualSourceFileName = project.visualSourceFileName || project.visualTrack?.sourceFileName || project.sourceFileName || "";
  const rawTtsProvider = String(project.ttsProvider || "").trim().toLowerCase();
  const hadLegacyQwen =
    rawTtsProvider === "qwen" || Boolean(project.voiceId) || Boolean(project.qwenFixedVoice);
  project.ttsProvider = ["", "edge", "azure", "custom"].includes(rawTtsProvider) ? rawTtsProvider : "";
  project.edgeVoice = String(project.edgeVoice || "").trim() || (hadLegacyQwen ? DEFAULT_EDGE_TTS_VOICE : "");
  project.customTtsVoice = String(project.customTtsVoice || "").trim();
  delete project.voiceId;
  delete project.qwenFixedVoice;
  project.narrationTemplate = NARRATION_TEMPLATES.some((item) => item.id === project.narrationTemplate)
    ? project.narrationTemplate
    : DEFAULT_NARRATION_TEMPLATE;
  project.narrationLength = NARRATION_LENGTH_OPTIONS.some((item) => item.id === project.narrationLength)
    ? project.narrationLength
    : DEFAULT_NARRATION_LENGTH;
  project.narrationCustomPrompt = String(project.narrationCustomPrompt || "");
  project.visionScriptEnabled = Boolean(project.visionScriptEnabled);
  project.visionMinTextLength = Number.isFinite(Number(project.visionMinTextLength))
    ? clamp(Math.round(Number(project.visionMinTextLength)), 0, 500)
    : DEFAULT_VISION_MIN_TEXT_LENGTH;
  project.videoExportMode = VIDEO_EXPORT_MODES.some((mode) => mode.id === project.videoExportMode)
    ? project.videoExportMode
    : DEFAULT_VIDEO_EXPORT_MODE;
  project.transition = TRANSITION_OPTIONS.some((item) => item.id === project.transition)
    ? project.transition
    : DEFAULT_TRANSITION;
  project.transitionDurationSec =
    Number.isFinite(Number(project.transitionDurationSec)) && Number(project.transitionDurationSec) > 0
      ? clamp(Number(project.transitionDurationSec), 0.1, 2.0)
      : DEFAULT_TRANSITION_DURATION_SEC;
  project.sentencePauseMs = Number.isFinite(Number(project.sentencePauseMs))
    ? clamp(Math.round(Number(project.sentencePauseMs)), 0, 5000)
    : DEFAULT_SENTENCE_PAUSE_MS;
  project.slidePauseMs = Number.isFinite(Number(project.slidePauseMs))
    ? clamp(Math.round(Number(project.slidePauseMs)), 0, 5000)
    : DEFAULT_SLIDE_PAUSE_MS;
  project.bgmEnabled = Boolean(project.bgmEnabled);
  project.bgmVolume = Number.isFinite(Number(project.bgmVolume))
    ? clamp(Number(project.bgmVolume), 0, 1)
    : DEFAULT_BGM_VOLUME;
  project.bgmFileName = String(project.bgmFileName || "");
  project.contentTrack = project.contentTrack || buildContentTrackFromDeck(project, { sourceFileName: project.contentSourceFileName });
  project.visualTrack = project.visualTrack || buildPendingVisualTrack({ sourceFileName: project.visualSourceFileName });
  project.slides.forEach((slide) => {
    slide.bodyPoints = Array.isArray(slide.bodyPoints) ? slide.bodyPoints : [];
    slide.sourceParagraphs = Array.isArray(slide.sourceParagraphs) ? slide.sourceParagraphs : [];
    slide.notesItems = Array.isArray(slide.notesItems) ? slide.notesItems : [];
    slide.rawText = slide.rawText || slide.sourceParagraphs.join("\n") || "";
    slide.notesText = slide.notesText || slide.notesItems.join("\n") || "";
    slide.notesPath = slide.notesPath || "";
    slide.contentTrack = slide.contentTrack || buildSlideContentTrack(slide);
    slide.visualTrack = slide.visualTrack || buildSlideVisualTrack();
    ensureNarrationAuditFields(slide);
  });

  return project;
}

export function createSlideDraft(sourceSlide, projectTitle, voiceId) {
  const isCoverSlide = sourceSlide.index === 1 && sourceSlide.bodyPoints.length === 0;
  const slide = {
    id: sourceSlide.id,
    index: sourceSlide.index,
    title: cleanupTitle(sourceSlide.title),
    bodyPoints: unique(sourceSlide.bodyPoints.map(cleanupTitle)).slice(0, 24),
    sourceParagraphs: Array.isArray(sourceSlide.sourceParagraphs)
      ? unique(sourceSlide.sourceParagraphs.map(cleanupTitle)).slice(0, 32)
      : [],
    sourcePath: sourceSlide.sourcePath,
    rawText: sourceSlide.rawText,
    notesItems: Array.isArray(sourceSlide.notesItems) ? unique(sourceSlide.notesItems.map(cleanupTitle)).slice(0, 24) : [],
    notesText: sourceSlide.notesText || "",
    notesPath: sourceSlide.notesPath || "",
    contentTrack: buildSlideContentTrack(sourceSlide),
    visualTrack: buildSlideVisualTrack(),
    sceneLabel: isCoverSlide ? "方案介绍" : inferSceneLabel(sourceSlide.title),
    transition: "淡入切换",
    visualHint: isCoverSlide
      ? "封面页停留后切入讲解，保留主题信息"
      : inferVisualHint(sourceSlide.title, sourceSlide.bodyPoints),
  };

  markAiNarration(slide, generateNarration(slide, projectTitle, { voiceId }), {
    provider: "local-template",
  });
  slide.narrationSource = "template";
  slide.durationSec = estimateDurationFromNarration(slide.narration);
  return ensureNarrationAuditFields(slide);
}

export function buildProjectFromDeck(deck, options = {}) {
  const projectTitle = cleanupTitle(deck.deckTitle || options.sourceFileName || "未命名项目");
  const slides = deck.slides.map((slide) => createSlideDraft(slide, projectTitle));
  const contentSourceFileName = options.sourceFileName ?? deck.fileName;
  const visualSourceFileName = options.visualSourceFileName || contentSourceFileName;
  const visualTrack =
    options.visualTrack ||
    buildPendingVisualTrack({
      sourceFileName: visualSourceFileName,
    });
  const globalDefaults = options.aiSettings && typeof options.aiSettings === "object" ? options.aiSettings : null;
  const inheritedTemplate = globalDefaults?.narrationTemplate || DEFAULT_NARRATION_TEMPLATE;
  const inheritedLength = globalDefaults?.narrationLength || DEFAULT_NARRATION_LENGTH;
  const inheritedCustomPrompt = String(globalDefaults?.narrationCustomPrompt || "");
  const inheritedVisionEnabled =
    globalDefaults && globalDefaults.visionScriptEnabled !== undefined
      ? String(globalDefaults.visionScriptEnabled).toLowerCase() === "true" || globalDefaults.visionScriptEnabled === true
      : false;
  const inheritedVisionMinLen =
    globalDefaults && globalDefaults.visionMinTextLength !== undefined && Number.isFinite(Number(globalDefaults.visionMinTextLength))
      ? Number(globalDefaults.visionMinTextLength)
      : DEFAULT_VISION_MIN_TEXT_LENGTH;

  return normalizeProjectDraft({
    id: `project-${Date.now()}`,
    title: projectTitle,
    displayTitle: `${projectTitle}解读`,
    sourceFileName: contentSourceFileName,
    contentSourceFileName,
    visualSourceFileName,
    contentTrack: deck.contentTrack || buildContentTrackFromDeck(deck, { sourceFileName: contentSourceFileName }),
    visualTrack,
    ttsProvider: "",
    edgeVoice: "",
    customTtsVoice: "",
    narrationTemplate: inheritedTemplate,
    narrationLength: inheritedLength,
    narrationCustomPrompt: inheritedCustomPrompt,
    visionScriptEnabled: inheritedVisionEnabled,
    visionMinTextLength: inheritedVisionMinLen,
    captionStyleId: "clean-bottom",
    videoExportMode: DEFAULT_VIDEO_EXPORT_MODE,
    transition: DEFAULT_TRANSITION,
    transitionDurationSec: DEFAULT_TRANSITION_DURATION_SEC,
    sentencePauseMs: DEFAULT_SENTENCE_PAUSE_MS,
    slidePauseMs: DEFAULT_SLIDE_PAUSE_MS,
    bgmEnabled: false,
    bgmVolume: DEFAULT_BGM_VOLUME,
    bgmFileName: "",
    subtitleEnabled: true,
    autoNarration: true,
    createdAt: new Date().toISOString(),
    slides,
  });
}

export function recalculateProjectDurations(project) {
  project.slides.forEach((slide) => {
    slide.durationSec = estimateDurationFromNarration(slide.narration);
  });
  return project;
}

export function buildRenderPlan(project) {
  const totalDurationSec = project.slides.reduce((sum, slide) => sum + slide.durationSec, 0);

  return {
    version: 1,
    sourceFileName: project.sourceFileName,
    project: {
      id: project.id,
      title: project.title,
      displayTitle: project.displayTitle,
      createdAt: project.createdAt,
      renderMode: "ppt-origin-frame",
      contentSourceFileName: project.contentSourceFileName || project.sourceFileName,
      visualSourceFileName: project.visualSourceFileName || project.visualTrack?.sourceFileName || project.sourceFileName,
      ttsProvider: project.ttsProvider || "",
      edgeVoice: project.edgeVoice || "",
      customTtsVoice: project.customTtsVoice || "",
      narrationTemplate: project.narrationTemplate || DEFAULT_NARRATION_TEMPLATE,
      narrationLength: project.narrationLength || DEFAULT_NARRATION_LENGTH,
      visionScriptEnabled: Boolean(project.visionScriptEnabled),
      visionMinTextLength: Number.isFinite(Number(project.visionMinTextLength))
        ? Number(project.visionMinTextLength)
        : DEFAULT_VISION_MIN_TEXT_LENGTH,
      captionStyleId: project.captionStyleId,
      videoExportMode: project.videoExportMode || DEFAULT_VIDEO_EXPORT_MODE,
      transition: project.transition || DEFAULT_TRANSITION,
      transitionDurationSec: Number(project.transitionDurationSec || DEFAULT_TRANSITION_DURATION_SEC),
      sentencePauseMs: Number.isFinite(Number(project.sentencePauseMs)) ? Number(project.sentencePauseMs) : DEFAULT_SENTENCE_PAUSE_MS,
      slidePauseMs: Number.isFinite(Number(project.slidePauseMs)) ? Number(project.slidePauseMs) : DEFAULT_SLIDE_PAUSE_MS,
      bgmEnabled: Boolean(project.bgmEnabled),
      bgmVolume: Number.isFinite(Number(project.bgmVolume)) ? Number(project.bgmVolume) : DEFAULT_BGM_VOLUME,
      bgmFileName: String(project.bgmFileName || ""),
      subtitleEnabled: project.subtitleEnabled,
      contentTrack: project.contentTrack,
      visualTrack: project.visualTrack,
    },
    slides: project.slides.map((slide, index) => ({
      slideId: slide.id,
      order: index + 1,
      title: slide.title,
      durationSec: slide.durationSec,
      transition: slide.transition,
      sceneLabel: slide.sceneLabel,
      visualHint: slide.visualHint,
      narration: slide.narration,
      narrationSource: slide.narrationSource,
      narrationProvider: slide.narrationProvider,
      narrationReviewStatus: slide.narrationReviewStatus,
      narrationLocked: slide.narrationLocked,
      rawText: slide.rawText,
      notesText: slide.notesText,
      sourceParagraphs: slide.sourceParagraphs,
      contentTrack: slide.contentTrack,
      visualTrack: slide.visualTrack,
      captionSegments: buildCaptionTimeline(slide.narration, slide.durationSec),
      bodyPoints: slide.bodyPoints,
    })),
    totals: {
      slideCount: project.slides.length,
      totalDurationSec,
    },
    pipeline: [
      "pptx-content-extract",
      "ppt-origin-visual-extract",
      "narration-edit",
      "tts-render",
      "subtitle-compose",
      "video-render",
    ],
  };
}

export function formatDuration(totalSeconds) {
  const rounded = Math.max(0, Math.round(totalSeconds));
  const minutes = String(Math.floor(rounded / 60)).padStart(2, "0");
  const seconds = String(rounded % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

function toSrtTime(totalSeconds) {
  const milliseconds = Math.round(totalSeconds * 1000);
  const hours = String(Math.floor(milliseconds / 3600000)).padStart(2, "0");
  const minutes = String(Math.floor((milliseconds % 3600000) / 60000)).padStart(2, "0");
  const seconds = String(Math.floor((milliseconds % 60000) / 1000)).padStart(2, "0");
  const millis = String(milliseconds % 1000).padStart(3, "0");
  return `${hours}:${minutes}:${seconds},${millis}`;
}

export function generateSrtCaptions(project) {
  let cursor = 0;
  let blockIndex = 1;

  return project.slides
    .flatMap((slide) => {
      const measured =
        Array.isArray(slide.captionSegments) && slide.captionSegments.length > 0 ? slide.captionSegments : null;
      const timeline = measured || buildCaptionTimeline(slide.narration, slide.durationSec);
      const segments =
        timeline.length > 0
          ? timeline
          : [
              {
                text: slide.narration,
                startSec: 0,
                endSec: slide.durationSec,
              },
            ];

      const blocks = segments.map((segment) => {
        const start = toSrtTime(cursor + segment.startSec);
        const end = toSrtTime(cursor + segment.endSec);
        const block = `${blockIndex}\n${start} --> ${end}\n${segment.text}\n`;
        blockIndex += 1;
        return block;
      });

      cursor += slide.durationSec;
      return blocks;
    })
    .join("\n");
}
