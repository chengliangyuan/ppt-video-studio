import test from "node:test";
import assert from "node:assert/strict";

import {
  buildNarrationExport,
  buildNarrationExportFileName,
  formatNarrationImportSummary,
  parseNarrationImport,
  sanitizeExportFileName,
} from "../src/scriptExchange.js";
import {
  applyNarrationImport,
  buildProjectFromDeck,
  buildRenderPlan,
  markAiNarration,
  markManualNarrationApproved,
  normalizeProjectDraft,
} from "../src/studioModel.js";
import {
  getNarrationSourceLabel,
  getSlideFirstSentenceSummary,
  getSlideStatusState,
} from "../src/studioViewModel.js";

const sampleDeck = {
  fileName: "q3-report.pptx",
  deckTitle: "2026 Q3 业务复盘",
  slides: [
    {
      id: "slide-1",
      index: 1,
      title: "封面",
      bodyPoints: [],
      rawText: "",
      sourcePath: "ppt/slides/slide1.xml",
    },
    {
      id: "slide-2",
      index: 2,
      title: "核心指标",
      bodyPoints: ["营收增长 18%", "客户留存 92%"],
      rawText: "",
      sourcePath: "ppt/slides/slide2.xml",
    },
    {
      id: "slide-3",
      index: 3,
      title: "下阶段计划",
      bodyPoints: ["优化交付周期", "扩充重点区域"],
      rawText: "",
      sourcePath: "ppt/slides/slide3.xml",
    },
  ],
};

test("buildNarrationExport includes project title, AI instructions, all page markers, and empty-script slides", () => {
  const project = {
    title: "安全培训：Q3/总览",
    slides: [
      { id: "s1", narration: "大家好，今天我们一起看安全规范。" },
      { id: "s2", narration: "   " },
      { id: "s3", narration: "第一段提醒。\n\n第二段总结。" },
    ],
  };

  const exported = buildNarrationExport(project);

  assert.match(exported, /安全培训：Q3\/总览/);
  assert.match(exported, /口播稿润色师/);
  assert.match(exported, /===/);
  assert.match(exported, /±20%/);
  assert.match(exported, /导回软件/);
  assert.match(exported, /^=== 第1页 ===\n大家好，今天我们一起看安全规范。$/m);
  assert.match(exported, /^=== 第2页 ===\n\n=== 第3页 ===$/m);
  assert.match(exported, /^=== 第3页 ===\n第一段提醒。\n\n第二段总结。$/m);

  assert.equal(sanitizeExportFileName('安全培训:Q3/总览*?"<>|'), "安全培训-Q3-总览");
  assert.equal(buildNarrationExportFileName(project), "安全培训：Q3-总览-讲稿.md");
  assert.equal(buildNarrationExportFileName({ title: "   " }), "未命名项目-讲稿.md");
});

test("parseNarrationImport round-trips buildNarrationExport after modifying two pages", () => {
  const project = {
    title: "产品发布会讲稿",
    slides: [
      { id: "s1", narration: "各位来宾下午好，欢迎来到产品发布会。" },
      { id: "s2", narration: "" },
      { id: "s3", narration: "第一个核心亮点是速度提升 40%。\n\n第二个亮点是成本降低 25%。" },
      { id: "s4", narration: "感谢大家的聆听，欢迎会后交流。" },
    ],
  };

  const exported = buildNarrationExport(project);
  const edited = exported
    .replace("各位来宾下午好，欢迎来到产品发布会。", "欢迎各位朋友来到今天的产品发布会现场。")
    .replace("感谢大家的聆听，欢迎会后交流。", "以上就是今天的全部内容，谢谢大家！");

  const parsed = parseNarrationImport(edited);
  assert.deepEqual(parsed.warnings, []);
  assert.deepEqual(parsed.pages, [
    { page: 1, text: "欢迎各位朋友来到今天的产品发布会现场。" },
    { page: 2, text: "" },
    { page: 3, text: "第一个核心亮点是速度提升 40%。\n\n第二个亮点是成本降低 25%。" },
    { page: 4, text: "以上就是今天的全部内容，谢谢大家！" },
  ]);
});

test("parseNarrationImport tolerates four marker variants with optional spaces and ignores preamble text", () => {
  const aiReply = [
    "好的！我已经按照口播风格为你润色好了全文，以下是结果：",
    "（提示：正文保留了所有数字与事实）",
    "",
    "=== 第 1 页 ===",
    "",
    "第一页润色稿，开头有一段寒暄已经被忽略。",
    "",
    "## 第 2 页",
    "第二页使用二级标题标记。",
    "",
    "内部段落依然保留。",
    "",
    "** 第 3 页 **",
    "第三页使用加粗标记。",
    "",
    "[ 第 4 页 ]",
    "第四页使用方括号标记。",
    "",
    "#### 第5页",
    "第五页验证四级标题标记。",
    "",
    "【 第 6 页 】",
    "第六页验证中文方括号标记。",
  ].join("\n");

  const parsed = parseNarrationImport(aiReply);
  assert.deepEqual(parsed.warnings, []);
  assert.deepEqual(parsed.pages, [
    { page: 1, text: "第一页润色稿，开头有一段寒暄已经被忽略。" },
    { page: 2, text: "第二页使用二级标题标记。\n\n内部段落依然保留。" },
    { page: 3, text: "第三页使用加粗标记。" },
    { page: 4, text: "第四页使用方括号标记。" },
    { page: 5, text: "第五页验证四级标题标记。" },
    { page: 6, text: "第六页验证中文方括号标记。" },
  ]);
});

test("parseNarrationImport returns empty pages and warning when no page markers exist", () => {
  const noMarker = parseNarrationImport("这是一段没有分页标记的普通讲稿内容。\n第二行内容。");
  assert.deepEqual(noMarker.pages, []);
  assert.equal(noMarker.warnings.length > 0, true);

  const empty = parseNarrationImport("   \n\t  ");
  assert.deepEqual(empty.pages, []);
  assert.equal(empty.warnings.length > 0, true);
});

test("applyNarrationImport updates unlocked slides as external, skips locked slides, and reports unmatched pages", () => {
  const project = buildProjectFromDeck(sampleDeck, { sourceFileName: sampleDeck.fileName });
  markAiNarration(project.slides[0], "原有 AI 润色稿。", { provider: "deepseek" });
  markManualNarrationApproved(project.slides[1]);
  const lockedOriginalNarration = project.slides[1].narration;
  const untouchedOriginalNarration = project.slides[2].narration;

  const parsed = parseNarrationImport(
    [
      "=== 第1页 ===",
      "外部 AI 润色后的第一页全新讲稿，更加自然流畅。",
      "",
      "=== 第2页 ===",
      "试图覆盖已锁定第二页的文本，应该被跳过。",
      "",
      "=== 第5页 ===",
      "超出总页数的第五页文本。",
    ].join("\n"),
  );

  const result = applyNarrationImport(project, parsed, {
    timestamp: "2026-11-30T03:00:00.000Z",
  });

  assert.deepEqual(result.updated, [1]);
  assert.deepEqual(result.skippedLocked, [2]);
  assert.deepEqual(result.unmatched, [5]);
  assert.equal(result.warnings.length, 1);

  // Page 1 updated & marked external
  assert.equal(project.slides[0].narration, "外部 AI 润色后的第一页全新讲稿，更加自然流畅。");
  assert.equal(project.slides[0].narrationSource, "external");
  assert.equal(project.slides[0].narrationProvider, "external-import");
  assert.equal(project.slides[0].narrationLocked, false);

  // Page 2 locked -> never overwritten
  assert.equal(project.slides[1].narration, lockedOriginalNarration);
  assert.equal(project.slides[1].narrationSource, "manual");
  assert.equal(project.slides[1].narrationLocked, true);

  // Page 3 not present in import -> kept intact without error
  assert.equal(project.slides[2].narration, untouchedOriginalNarration);
  assert.equal(project.slides[2].narrationSource, "template");

  // Normalization & render plan preserve external narrationSource
  normalizeProjectDraft(project);
  assert.equal(project.slides[0].narrationSource, "external");
  const plan = buildRenderPlan(project);
  assert.equal(plan.slides[0].narrationSource, "external");

  // View model labels & states for external narration
  const status = getSlideStatusState(project.slides[0]);
  assert.equal(status.state, "ready");
  assert.equal(status.dotClass, "dot-ready");
  assert.equal(status.label, "外部润色导入");
  assert.equal(getNarrationSourceLabel(project.slides[0]), "外部润色导入");

  const summary = getSlideFirstSentenceSummary(project.slides[0]);
  assert.equal(summary.prefix, "");
  assert.equal(summary.isTemplate, false);
  assert.equal(summary.text, "外部 AI 润色后的第一页全新讲稿，更加自然流畅。");
});

test("formatNarrationImportSummary formats breadcrumb notice and omits zero counts", () => {
  assert.equal(
    formatNarrationImportSummary({ updated: [1, 2, 3], skippedLocked: [], unmatched: [] }),
    "已更新 3 页",
  );
  assert.equal(
    formatNarrationImportSummary({ updated: [1, 3], skippedLocked: [2], unmatched: [] }),
    "已更新 2 页 · 跳过锁定 1 页",
  );
  assert.equal(
    formatNarrationImportSummary({ updated: [1], skippedLocked: [2], unmatched: [4, 5] }),
    "已更新 1 页 · 跳过锁定 1 页 · 未匹配 2 页",
  );
  assert.equal(
    formatNarrationImportSummary({ updated: [], skippedLocked: [1, 2], unmatched: [] }),
    "跳过锁定 2 页",
  );
});
