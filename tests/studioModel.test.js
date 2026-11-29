import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCaptionTimeline,
  buildProjectFromDeck,
  buildRenderPlan,
  collectNarrationRefinementCandidates,
  estimateDurationFromNarration,
  formatDuration,
  generateNarration,
  getCaptionTextAtTime,
  generateSrtCaptions,
  markAiNarration,
  markManualNarrationApproved,
  markManualNarrationEdited,
  NARRATION_REVIEW_STATUS,
  normalizeProjectDraft,
  splitNarrationIntoCaptionSegments,
  VIDEO_EXPORT_MODES,
} from "../src/studioModel.js";

const sampleDeck = {
  fileName: "sample.pptx",
  deckTitle: "示例课程与学习资料整理",
  slides: [
    {
      id: "slide-1",
      index: 1,
      title: "示例课程与学习资料整理",
      bodyPoints: [],
      rawText: "",
      sourcePath: "ppt/slides/slide1.xml",
    },
    {
      id: "slide-2",
      index: 2,
      title: "核心目标",
      bodyPoints: ["实现资料分类管理", "规范资料命名", "统一文件编号规则"],
      rawText: "",
      sourcePath: "ppt/slides/slide2.xml",
    },
  ],
};

test("buildProjectFromDeck creates editable slide drafts with narration", () => {
  const project = buildProjectFromDeck(sampleDeck, {
    sourceFileName: sampleDeck.fileName,
    visualSourceFileName: sampleDeck.fileName,
    visualTrack: {
      id: "ppt-origin-visual",
      strategy: "libreoffice-pdftoppm",
      label: "服务端 LibreOffice + pdftoppm 直出",
      summary: "服务端已基于 PPTX 直出原页画面。",
      status: "ready",
      engine: "libreoffice-pdftoppm",
      engineLabel: "服务端 LibreOffice + pdftoppm 直出",
      approximate: false,
      fallbackLabel: "",
      warnings: [],
      sourceFileName: sampleDeck.fileName,
    },
  });

  assert.equal(project.title, sampleDeck.deckTitle);
  assert.equal(project.slides.length, 2);
  assert.equal(project.ttsProvider, "");
  assert.equal(project.edgeVoice, "");
  assert.equal("voiceId" in project, false);
  assert.equal("qwenFixedVoice" in project, false);
  assert.equal(project.videoExportMode, "compatible");
  assert.equal(project.contentSourceFileName, "sample.pptx");
  assert.equal(project.visualSourceFileName, "sample.pptx");
  assert.equal(project.contentTrack.strategy, "pptx-xml");
  assert.equal(project.visualTrack.strategy, "libreoffice-pdftoppm");
  assert.match(project.slides[0].narration, /简要解读/);
  assert.equal(project.slides[1].sceneLabel, "目标拆解");
  assert.match(project.slides[1].narration, /以下几点/);
  assert.equal(project.slides[1].contentTrack.strategy, "pptx-xml");
  assert.equal(project.visualTrack.sourceFileName, "sample.pptx");
  assert.equal(project.slides[1].visualTrack.status, "pending");
});

test("normalizeProjectDraft remains compatible with legacy uploaded-pdf manifests", () => {
  const legacyPdfProject = {
    id: "legacy-pdf-1",
    sourceFileName: "legacy.pptx",
    visualSourceFileName: "legacy.pdf",
    visualTrack: {
      id: "ppt-origin-visual",
      strategy: "uploaded-pdf",
      label: "用户上传 PDF 原稿",
      engine: "uploaded-pdf",
      pdfUrl: "/generated/native-preview/old/legacy.pdf",
      sourceFileName: "legacy.pdf",
    },
    slides: [{ id: "s1", narration: "旧项目口播稿" }],
  };

  const normalized = normalizeProjectDraft(legacyPdfProject);
  assert.equal(normalized.visualTrack.engine, "uploaded-pdf");
  assert.equal(normalized.visualSourceFileName, "legacy.pdf");
  assert.equal(normalized.slides.length, 1);
});

test("normalizeProjectDraft migrates legacy ttsProvider='qwen', voiceId, and qwenFixedVoice safely to default Edge voice", () => {
  const legacyQwenProject = {
    id: "legacy-qwen-1",
    title: "旧千问课件",
    sourceFileName: "legacy-qwen.pptx",
    ttsProvider: "qwen",
    voiceId: "ranran",
    qwenFixedVoice: "Elias",
    slides: [
      { id: "s1", index: 1, title: "封面", narration: "旧千问项目口播稿" },
      { id: "s2", index: 2, title: "正文", narration: "第二页内容" },
    ],
  };

  const normalized = normalizeProjectDraft(legacyQwenProject);
  assert.equal(normalized.id, "legacy-qwen-1");
  assert.equal(normalized.ttsProvider, "");
  assert.equal(normalized.edgeVoice, "zh-CN-XiaoxiaoNeural");
  assert.equal("voiceId" in normalized, false);
  assert.equal("qwenFixedVoice" in normalized, false);
  assert.equal(normalized.slides.length, 2);
  assert.equal(normalized.slides[0].narration, "旧千问项目口播稿");

  // Preserves explicit Edge voice if legacy project already had one
  const legacyWithEdgeVoice = normalizeProjectDraft({
    id: "legacy-qwen-2",
    ttsProvider: "qwen",
    voiceId: "jingbo",
    edgeVoice: "zh-CN-YunyangNeural",
    slides: [{ id: "s1", narration: "测试" }],
  });
  assert.equal(legacyWithEdgeVoice.ttsProvider, "");
  assert.equal(legacyWithEdgeVoice.edgeVoice, "zh-CN-YunyangNeural");
});

test("buildRenderPlan summarizes the whole render task", () => {
  const project = buildProjectFromDeck(sampleDeck, { sourceFileName: sampleDeck.fileName });
  const plan = buildRenderPlan(project);

  assert.equal(plan.totals.slideCount, 2);
  assert(plan.totals.totalDurationSec > 0);
  assert.equal(plan.project.renderMode, "ppt-origin-frame");
  assert.equal(plan.project.contentSourceFileName, "sample.pptx");
  assert.equal(plan.project.visualSourceFileName, "sample.pptx");
  assert.equal(plan.project.ttsProvider, "");
  assert.equal(plan.project.edgeVoice, "");
  assert.equal("voiceId" in plan.project, false);
  assert.equal("qwenFixedVoice" in plan.project, false);
  assert.equal(plan.project.videoExportMode, "compatible");
  assert.equal(plan.project.contentTrack.strategy, "pptx-xml");
  assert.equal(plan.project.visualTrack.strategy, "native-preview");
  assert.equal(plan.pipeline[0], "pptx-content-extract");
  assert.equal(plan.pipeline[1], "ppt-origin-visual-extract");
  assert.equal(plan.pipeline.at(-1), "video-render");
});

test("generateSrtCaptions creates sequential subtitle blocks", () => {
  const project = buildProjectFromDeck(sampleDeck, { sourceFileName: sampleDeck.fileName });
  const srt = generateSrtCaptions(project);

  assert.match(srt, /^1/m);
  assert.match(srt, /-->/);
  assert.match(srt, /各位同事，大家好。/);
});

test("formatDuration and estimateDurationFromNarration keep runtime readable", () => {
  assert.equal(formatDuration(75), "01:15");
  assert.equal(estimateDurationFromNarration("这是一段二十个字左右的说明文案，用来估算时长。") >= 6, true);
});

test("caption segments split narration into sentence-level chunks", () => {
  const narration = "各位同事，大家好。接下来为大家解读方案。本页重点包括标准更新；资料分类；资料检查要求。";
  assert.deepEqual(splitNarrationIntoCaptionSegments(narration), [
    "各位同事，大家好。",
    "接下来为大家解读方案。",
    "本页重点包括标准更新；",
    "资料分类；",
    "资料检查要求。",
  ]);
});

test("caption timeline and caption lookup follow elapsed time", () => {
  const timeline = buildCaptionTimeline("第一句。第二句。第三句。", 9);

  assert.equal(timeline.length, 3);
  assert.equal(Math.round(timeline.at(-1).endSec), 9);
  assert.equal(getCaptionTextAtTime("第一句。第二句。第三句。", 9, 0.5), "第一句。");
  assert.equal(getCaptionTextAtTime("第一句。第二句。第三句。", 9, 4), "第二句。");
  assert.equal(getCaptionTextAtTime("第一句。第二句。第三句。", 9, 8.5), "第三句。");
});

test("generateNarration produces a polished training-style script without industry hardcoding", () => {
  const coverNarration = generateNarration(
    {
      id: "slide-1",
      index: 1,
      title: "示例课程与学习资料整理",
      bodyPoints: [],
      sceneLabel: "方案介绍",
    },
    "示例课程与学习资料整理",
    { voiceId: "ranran" },
  );
  assert.match(coverNarration, /把《示例课程与学习资料整理》的重点内容做一次简要解读/);
  assert.doesNotMatch(coverNarration, /施工现场/);

  const goalNarration = generateNarration(
    {
      id: "slide-2",
      index: 2,
      title: "核心目标",
      bodyPoints: ["提升交付效率"],
      sceneLabel: "目标拆解",
    },
    "示例课程与学习资料整理",
    { voiceId: "ranran" },
  );
  assert.doesNotMatch(goalNarration, /现场管理/);

  const narration = generateNarration(
    {
      id: "slide-3",
      index: 3,
      title: "学习资料规范",
      bodyPoints: ["学习资料规范", "区分纸质与电子资料", "避免重复编号", "保持颜色和用途一致"],
      sceneLabel: "制度说明",
    },
    "示例课程与学习资料整理",
    { voiceId: "ranran" },
  );

  assert.doesNotMatch(narration, /学习资料规范/);
  assert.doesNotMatch(narration, /现场做法|现场执行/);
  assert.match(narration, /统一执行标准/);
  assert.match(narration, /第一，区分纸质与电子资料/);
  assert.match(narration, /实际执行时/);
});

test("manual narration save flow tracks edited and approved states", () => {
  const project = buildProjectFromDeck(sampleDeck, { sourceFileName: sampleDeck.fileName });
  const slide = project.slides[1];

  markManualNarrationEdited(slide, "这是人工修改后的讲稿。");
  assert.equal(slide.narrationSource, "manual");
  assert.equal(slide.narrationReviewStatus, NARRATION_REVIEW_STATUS.EDITED);
  assert.equal(slide.narrationLocked, false);

  markManualNarrationApproved(slide);
  assert.equal(slide.narrationReviewStatus, NARRATION_REVIEW_STATUS.APPROVED);
  assert.equal(slide.narrationLocked, true);
  assert.match(slide.narrationReviewedAt, /T/);
});

test("normalizeProjectDraft backfills narration audit fields for older drafts", () => {
  const legacyDraft = {
    slides: [
      {
        id: "slide-legacy",
        narration: "旧稿",
      },
    ],
  };

  normalizeProjectDraft(legacyDraft);
  assert.equal(legacyDraft.slides[0].narrationSource, "template");
  assert.equal(legacyDraft.slides[0].narrationReviewStatus, NARRATION_REVIEW_STATUS.DRAFT);
  assert.equal(legacyDraft.contentSourceFileName, "");
  assert.equal(legacyDraft.visualSourceFileName, "");
  assert.equal(legacyDraft.ttsProvider, "");
  assert.equal(legacyDraft.edgeVoice, "");
  assert.equal("qwenFixedVoice" in legacyDraft, false);
  assert.equal(legacyDraft.videoExportMode, "compatible");
  assert.equal(legacyDraft.contentTrack.strategy, "pptx-xml");
  assert.equal(legacyDraft.visualTrack.strategy, "native-preview");
  assert.equal(legacyDraft.transition, "fade");
  assert.equal(legacyDraft.transitionDurationSec, 0.5);
  assert.equal(legacyDraft.sentencePauseMs, 250);
  assert.equal(legacyDraft.slidePauseMs, 450);
  assert.equal(legacyDraft.bgmEnabled, false);
  assert.equal(legacyDraft.bgmVolume, 0.12);
});

test("generateSrtCaptions prefers measured slide captionSegments when present", () => {
  const project = {
    slides: [
      {
        id: "s1",
        narration: "第一句。第二句。",
        durationSec: 4.7,
        captionSegments: [
          { text: "第一句。", startSec: 0, endSec: 1.5 },
          { text: "第二句。", startSec: 1.75, endSec: 4.25 },
        ],
      },
    ],
  };

  const srt = generateSrtCaptions(project);
  assert.match(srt, /00:00:00,000 --> 00:00:01,500/);
  assert.match(srt, /00:00:01,750 --> 00:00:04,250/);
});

test("video export modes include fast and compatible choices", () => {
  assert.deepEqual(
    VIDEO_EXPORT_MODES.map((mode) => mode.id),
    ["compatible", "fast"],
  );
});

test("ai narration rewrite unlocks slides for fresh review", () => {
  const project = buildProjectFromDeck(sampleDeck, { sourceFileName: sampleDeck.fileName });
  const slide = project.slides[0];

  markManualNarrationApproved(slide);
  markAiNarration(slide, "这是 AI 重新生成的版本。", { provider: "deepseek" });

  assert.equal(slide.narrationSource, "ai");
  assert.equal(slide.narrationProvider, "deepseek");
  assert.equal(slide.narrationReviewStatus, NARRATION_REVIEW_STATUS.DRAFT);
  assert.equal(slide.narrationLocked, false);
});

test("collectNarrationRefinementCandidates skips locked slides for batch refinement", () => {
  const project = buildProjectFromDeck(sampleDeck, { sourceFileName: sampleDeck.fileName });
  markManualNarrationApproved(project.slides[0]);

  const batchSelection = collectNarrationRefinementCandidates(project, { scope: "all" });
  assert.equal(batchSelection.slides.length, 1);
  assert.equal(batchSelection.slides[0].id, "slide-2");
  assert.equal(batchSelection.skippedLockedCount, 1);

  const singleSelection = collectNarrationRefinementCandidates(project, {
    scope: "slide",
    selectedSlideIndex: 0,
  });
  assert.equal(singleSelection.slides.length, 1);
  assert.equal(singleSelection.slides[0].id, "slide-1");
  assert.equal(singleSelection.skippedLockedCount, 0);
});

test("buildProjectFromDeck inherits global aiSettings defaults when provided", () => {
  const project = buildProjectFromDeck(sampleDeck, {
    sourceFileName: sampleDeck.fileName,
    aiSettings: {
      narrationTemplate: "custom",
      narrationLength: "detailed",
      narrationCustomPrompt: "请用金融分析师口吻解读。",
      visionScriptEnabled: "true",
      visionMinTextLength: "45",
    },
  });

  assert.equal(project.narrationTemplate, "custom");
  assert.equal(project.narrationLength, "detailed");
  assert.equal(project.narrationCustomPrompt, "请用金融分析师口吻解读。");
  assert.equal(project.visionScriptEnabled, true);
  assert.equal(project.visionMinTextLength, 45);
});
