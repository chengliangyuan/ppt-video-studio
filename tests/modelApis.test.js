import test from "node:test";
import assert from "node:assert/strict";

import {
  buildDeepSeekRequestOptions,
  buildNarrationReviewChunks,
  buildNarrationReviewPrompt,
  buildQwenTtsInput,
  buildNarrationRefinePrompt,
  collectRepeatedNarrationOpenings,
  getAiConfig,
  messageLooksRetryable,
  parseEnvFile,
  parseJsonObjectFromModelOutput,
  qwenTtsModelSupportsInstructions,
  resolveRateLimitRetryDelayMs,
} from "../server/modelApis.mjs";

test("parseEnvFile reads simple key value pairs", () => {
  const parsed = parseEnvFile(`
    # comment
    DEEPSEEK_API_KEY=test-1
    DASHSCOPE_API_KEY="test-2"
  `);

  assert.equal(parsed.DEEPSEEK_API_KEY, "test-1");
  assert.equal(parsed.DASHSCOPE_API_KEY, "test-2");
});

test("parseJsonObjectFromModelOutput accepts fenced json", () => {
  const parsed = parseJsonObjectFromModelOutput('```json\n{"narration":"大家好。"}\n```');
  assert.equal(parsed.narration, "大家好。");
});

test("buildNarrationRefinePrompt includes project and slide context", () => {
  const prompt = buildNarrationRefinePrompt({
    projectTitle: "示例课程与学习资料整理",
    voiceProfile: { tone: "适合培训讲解" },
    slide: {
      index: 3,
      title: "学习资料规范",
      sceneLabel: "制度说明",
      visualHint: "强调禁令与替代方案",
      bodyPoints: ["区分纸质与电子资料", "避免重复编号"],
      sourceParagraphs: ["学习资料规范", "电子资料需要统一命名", "纸质资料使用统一标签"],
      rawText: "学习资料规范 电子资料需要统一命名 纸质资料使用统一标签",
      notesText: "备注：解释例外场景和替代方案。",
      contentTrack: {
        label: "原始 PPTX XML",
        strategy: "pptx-xml",
      },
      previousTitle: "核心目标",
      nextTitle: "巡检要求",
      narration: "旧稿",
    },
  });

  assert.match(prompt.systemPrompt, /企业培训讲师/);
  assert.match(prompt.systemPrompt, /不要写得过短/);
  assert.match(prompt.systemPrompt, /不要把页面顶部的章节标题/);
  assert.match(prompt.userPrompt, /示例课程与学习资料整理/);
  assert.match(prompt.userPrompt, /学习资料规范/);
  assert.match(prompt.userPrompt, /区分纸质与电子资料/);
  assert.match(prompt.userPrompt, /页面完整提取文本/);
  assert.match(prompt.userPrompt, /备注或讲者说明/);
  assert.match(prompt.userPrompt, /内容提取轨道/);
  assert.match(prompt.userPrompt, /核心目标/);
  assert.equal(prompt.userPrompt.split("学习资料规范").length - 1, 1);
});

test("getAiConfig defaults DeepSeek to deepseek-chat and Qwen TTS to the steadier flash model", () => {
  const config = getAiConfig({});
  assert.equal(config.deepseekModel, "deepseek-chat");
  assert.equal(config.deepseekThinking, "disabled");
  assert.equal(config.qwenTtsModel, "qwen3-tts-flash");
});

test("buildDeepSeekRequestOptions configures V4 thinking mode explicitly", () => {
  assert.deepEqual(
    buildDeepSeekRequestOptions({
      deepseekThinking: "disabled",
      deepseekReasoningEffort: "max",
    }),
    {
      thinking: {
        type: "disabled",
      },
    },
  );

  assert.deepEqual(
    buildDeepSeekRequestOptions({
      deepseekThinking: "enabled",
      deepseekReasoningEffort: "max",
    }),
    {
      thinking: {
        type: "enabled",
      },
      reasoning_effort: "max",
    },
  );
});

test("messageLooksRetryable treats provider stream timeouts as retryable", () => {
  assert.equal(messageLooksRetryable("Response stream timeout (timeout_seconds=298, elapsed_ms=298010)"), true);
  assert.equal(messageLooksRetryable("Requests rate limit exceeded, please try again later."), true);
  assert.equal(messageLooksRetryable("Invalid API key."), false);
});

test("Qwen TTS instructions are only attached for instruct models", () => {
  assert.equal(qwenTtsModelSupportsInstructions("qwen3-tts-instruct-flash"), true);
  assert.equal(qwenTtsModelSupportsInstructions("qwen3-tts-flash"), false);

  const voiceProfile = {
    qwenVoice: "Elias",
    qwenInstructions: "请用自然、稳重的企业培训口吻朗读。",
  };

  const flashInput = buildQwenTtsInput("大家好，欢迎参加培训。", voiceProfile, {
    qwenTtsModel: "qwen3-tts-flash",
    qwenTtsVoice: "Elias",
    qwenTtsInstructions: "默认指令",
  });
  assert.equal(flashInput.voice, "Elias");
  assert.equal("instructions" in flashInput, false);
  assert.equal("optimize_instructions" in flashInput, false);

  const instructInput = buildQwenTtsInput("大家好，欢迎参加培训。", voiceProfile, {
    qwenTtsModel: "qwen3-tts-instruct-flash",
    qwenTtsVoice: "Elias",
    qwenTtsInstructions: "默认指令",
  });
  assert.equal(instructInput.instructions, "请用自然、稳重的企业培训口吻朗读。");
  assert.equal(instructInput.optimize_instructions, true);

  const lockedInput = buildQwenTtsInput(
    "大家好，欢迎参加培训。",
    {
      ...voiceProfile,
      fixedQwenVoice: true,
      qwenVoice: "Neil",
      qwenInstructions: "另一套风格指令",
    },
    {
      qwenTtsModel: "qwen3-tts-instruct-flash",
      qwenTtsVoice: "Elias",
      qwenTtsInstructions: "默认指令",
    },
  );
  assert.equal(lockedInput.voice, "Neil");
  assert.equal(lockedInput.instructions, "默认指令");
});

test("collectRepeatedNarrationOpenings groups repeated opening sentences", () => {
  const groups = collectRepeatedNarrationOpenings([
    {
      id: "slide-1",
      index: 1,
      title: "第一页",
      narration: "这一页主要讲的是现场目标。后面继续展开。",
    },
    {
      id: "slide-2",
      index: 2,
      title: "第二页",
      narration: "这一页主要讲的是现场目标。这里补充执行要求。",
    },
    {
      id: "slide-3",
      index: 3,
      title: "第三页",
      narration: "接下来我们看巡检安排。请大家重点关注。",
    },
  ]);

  assert.equal(groups.length, 1);
  assert.equal(groups[0].slides.length, 2);
  assert.equal(groups[0].slides[0].id, "slide-1");
  assert.equal(groups[0].slides[1].id, "slide-2");
});

test("buildNarrationReviewChunks splits long decks into bounded review batches", () => {
  const slides = Array.from({ length: 10 }, (_, index) => ({
    id: `slide-${index + 1}`,
    index: index + 1,
    title: `第 ${index + 1} 页`,
    narration: "这是一段用于整体审校的口播稿。".repeat(20),
  }));

  const chunks = buildNarrationReviewChunks(slides, {
    maxSlides: 3,
    maxCharacters: 800,
  });

  assert.equal(chunks.length > 1, true);
  assert.equal(chunks[0].slides.length <= 3, true);
  assert.equal(chunks.at(-1).slideEnd, 10);
});

test("buildNarrationReviewPrompt includes locked-state and duplicate-opening alerts", () => {
  const slides = [
    {
      id: "slide-4",
      index: 4,
      title: "巡检要求",
      sceneLabel: "制度说明",
      narration: "这一页主要讲的是现场目标。请先统一巡检标准。",
      narrationLocked: true,
      previousTitle: "资料规范",
      nextTitle: "整改动作",
    },
    {
      id: "slide-5",
      index: 5,
      title: "整改动作",
      sceneLabel: "制度说明",
      narration: "这一页主要讲的是现场目标。后续还要落实整改闭环。",
      narrationLocked: false,
      previousTitle: "巡检要求",
      nextTitle: "结束页",
    },
  ];

  const prompt = buildNarrationReviewPrompt({
    projectTitle: "示例学习课程",
    voiceProfile: { tone: "稳重、自然" },
    slides,
    chunkIndex: 1,
    totalChunks: 3,
    repeatedOpeningGroups: collectRepeatedNarrationOpenings(slides),
  });

  assert.match(prompt.systemPrompt, /总审校/);
  assert.match(prompt.userPrompt, /锁定：是（不可修改）/);
  assert.match(prompt.userPrompt, /锁定：否（可修改）/);
  assert.match(prompt.userPrompt, /重复开场告警组数：1/);
  assert.match(prompt.userPrompt, /开场过于接近/);
});

test("resolveRateLimitRetryDelayMs honors retry-after seconds", () => {
  assert.equal(resolveRateLimitRetryDelayMs("3", 0), 3000);
});

test("resolveRateLimitRetryDelayMs falls back to exponential backoff", () => {
  assert.equal(resolveRateLimitRetryDelayMs("", 0, 2500), 2500);
  assert.equal(resolveRateLimitRetryDelayMs("", 2, 2500), 10000);
});
