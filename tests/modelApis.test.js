import test from "node:test";
import assert from "node:assert/strict";

import {
  NARRATION_REFINE_CONCURRENCY,
  buildDeepSeekRequestOptions,
  buildNarrationReviewChunks,
  buildNarrationReviewPrompt,
  buildQwenTtsInput,
  buildNarrationRefinePrompt,
  collectRepeatedNarrationOpenings,
  getAiConfig,
  measureSlideBodyTextLength,
  messageLooksRetryable,
  parseEnvFile,
  parseJsonObjectFromModelOutput,
  qwenTtsModelSupportsInstructions,
  refineSlideNarration,
  refineSlidesWithConcurrency,
  requestVisionNarrationFromQwen,
  resolveRateLimitRetryDelayMs,
  shouldUseVisionForSlide,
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

test("prompt templates and length tiers customize both refine and review system prompts without forced detailMode expansion", async () => {
  const sampleSlide = {
    index: 2,
    title: "架构演进",
    bodyPoints: ["服务端出图", "异步队列"],
    sourceParagraphs: ["服务端出图", "异步队列"],
    rawText: "架构演进 服务端出图 异步队列",
    narration: "原稿",
  };

  const productPrompt = buildNarrationRefinePrompt({
    projectTitle: "季度汇报",
    slide: sampleSlide,
    voiceProfile: { tone: "干练" },
    templateId: "product",
    lengthMode: "brief",
  });
  assert.match(productPrompt.systemPrompt, /产品负责人/);
  assert.match(productPrompt.systemPrompt, /目标长度档位（简明）/);
  assert.match(productPrompt.systemPrompt, /切忌啰嗦和强行凑字数/);

  const customPrompt = buildNarrationRefinePrompt({
    projectTitle: "技术内训",
    slide: sampleSlide,
    voiceProfile: { tone: "专业" },
    templateId: "custom",
    lengthMode: "detailed",
    customPrompt: "请使用资深架构师视角，强调容错设计。",
  });
  assert.match(customPrompt.systemPrompt, /自定义模板指令：请使用资深架构师视角，强调容错设计。/);
  assert.match(customPrompt.systemPrompt, /目标长度档位（详细）/);

  const reviewPrompt = buildNarrationReviewPrompt({
    projectTitle: "季度汇报",
    slides: [{ ...sampleSlide, id: "s2", narrationLocked: false }],
    voiceProfile: { tone: "干练" },
    chunkIndex: 1,
    totalChunks: 1,
    templateId: "brief",
    lengthMode: "brief",
  });
  assert.match(reviewPrompt.systemPrompt, /当前写稿模板：简明速览/);
  assert.match(reviewPrompt.systemPrompt, /绝不强行扩写凑字数/);

  // Verify refineSlideNarration calls provider ONCE even for short narration (no detailMode 2x call)
  let callCount = 0;
  const result = await refineSlideNarration({
    projectTitle: "测试项目",
    slide: sampleSlide,
    voiceProfile: { tone: "简明" },
    config: { deepseekApiKey: "fake-key", deepseekModel: "deepseek-chat", deepseekThinking: "disabled" },
    templateId: "brief",
    lengthMode: "brief",
    fetchImpl: async () => {
      callCount += 1;
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ narration: "简短核心结论。" }) } }],
        }),
      };
    },
  });
  assert.equal(callCount, 1);
  assert.equal(result.narration, "简短核心结论。");
});

test("refineSlidesWithConcurrency enforces concurrency limit 3 and preserves exact slide order", async () => {
  assert.equal(NARRATION_REFINE_CONCURRENCY, 3);
  const slides = Array.from({ length: 7 }, (_, i) => ({
    id: `slide-${i + 1}`,
    index: i + 1,
    title: `标题 ${i + 1}`,
    bodyPoints: [`这是第 ${i + 1} 页的完整正文要点描述内容，字数足够长不会触发看图。`],
    rawText: `这是第 ${i + 1} 页的完整正文要点描述内容，字数足够长不会触发看图。`,
    narration: "",
  }));

  let active = 0;
  let maxActive = 0;
  const delays = [60, 10, 45, 5, 35, 15, 25];

  const batch = await refineSlidesWithConcurrency({
    projectTitle: "并发测试",
    slides,
    voiceProfile: { tone: "自然" },
    config: { deepseekApiKey: "fake-ds" },
    concurrency: NARRATION_REFINE_CONCURRENCY,
    refineSlideImpl: async ({ slide }) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      const delay = delays[slide.index - 1] ?? 10;
      await new Promise((resolve) => setTimeout(resolve, delay));
      active -= 1;
      return {
        narration: `润色稿-${slide.index}`,
        provider: "deepseek",
        model: "deepseek-chat",
      };
    },
  });

  assert.equal(maxActive, 3);
  assert.deepEqual(
    batch.slides.map((s) => [s.id, s.narration]),
    slides.map((s) => [s.id, `润色稿-${s.index}`]),
  );
  assert.equal(batch.provider, "deepseek");
  assert.equal(batch.visionCount, 0);
});

test("vision script triggers only when enabled, sparse body text, snapshot present, and DashScope key configured", async () => {
  const sparseSlide = {
    id: "slide-chart",
    index: 3,
    title: "系统总体架构图",
    bodyPoints: ["系统总体架构图", "核心链路"],
    sourceParagraphs: ["系统总体架构图", "核心链路"],
    rawText: "系统总体架构图 核心链路",
    notesText: "",
  };
  const denseSlide = {
    id: "slide-dense",
    index: 4,
    title: "规范细则",
    bodyPoints: ["第一条：所有操作必须遵循标准流程并保留完整审计记录，确保可追溯性与合规要求落实到位。"],
    rawText: "规范细则 第一条：所有操作必须遵循标准流程并保留完整审计记录，确保可追溯性与合规要求落实到位。",
  };

  assert.equal(measureSlideBodyTextLength(sparseSlide) < 30, true);
  assert.equal(measureSlideBodyTextLength(denseSlide) >= 30, true);

  // Disabled -> false
  assert.equal(
    shouldUseVisionForSlide(sparseSlide, {
      visionScriptEnabled: false,
      visionMinTextLength: 30,
      hasSnapshotImage: true,
      hasDashscopeKey: true,
    }),
    false,
  );
  // Missing snapshot -> false
  assert.equal(
    shouldUseVisionForSlide(sparseSlide, {
      visionScriptEnabled: true,
      visionMinTextLength: 30,
      hasSnapshotImage: false,
      hasDashscopeKey: true,
    }),
    false,
  );
  // Missing DashScope key -> false
  assert.equal(
    shouldUseVisionForSlide(sparseSlide, {
      visionScriptEnabled: true,
      visionMinTextLength: 30,
      hasSnapshotImage: true,
      hasDashscopeKey: false,
    }),
    false,
  );
  // Dense slide -> false
  assert.equal(
    shouldUseVisionForSlide(denseSlide, {
      visionScriptEnabled: true,
      visionMinTextLength: 30,
      hasSnapshotImage: true,
      hasDashscopeKey: true,
    }),
    false,
  );
  // Sparse + snapshot + key + enabled -> true
  assert.equal(
    shouldUseVisionForSlide(sparseSlide, {
      visionScriptEnabled: true,
      visionMinTextLength: 30,
      hasSnapshotImage: true,
      hasDashscopeKey: true,
    }),
    true,
  );
  // Custom threshold works
  assert.equal(
    shouldUseVisionForSlide(sparseSlide, {
      visionScriptEnabled: true,
      visionMinTextLength: 2,
      hasSnapshotImage: true,
      hasDashscopeKey: true,
    }),
    false,
  );

  // Verify requestVisionNarrationFromQwen payload structure
  const capturedBodies = [];
  const visionRes = await requestVisionNarrationFromQwen({
    projectTitle: "架构评审",
    slide: sparseSlide,
    voiceProfile: { tone: "专业" },
    imageBuffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    config: { dashscopeApiKey: "bailian-key", qwenVlModel: "qwen-vl-plus" },
    templateId: "product",
    lengthMode: "standard",
    fetchImpl: async (url, init) => {
      capturedBodies.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ narration: "这张架构图展示了核心链路。" }) } }],
        }),
      };
    },
  });

  assert.equal(visionRes.provider, "qwen-vl");
  assert.equal(visionRes.usedVision, true);
  assert.equal(visionRes.narration, "这张架构图展示了核心链路。");
  assert.equal(capturedBodies[0].url, "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions");
  assert.equal(capturedBodies[0].headers.Authorization, "Bearer bailian-key");
  assert.equal(capturedBodies[0].body.model, "qwen-vl-plus");
  assert.equal(capturedBodies[0].body.messages[1].content[0].type, "image_url");
  assert.match(capturedBodies[0].body.messages[1].content[0].image_url.url, /^data:image\/png;base64,/);

  // Mixed batch routes sparse slide to vision and dense slide to text
  const batch = await refineSlidesWithConcurrency({
    projectTitle: "混合页测试",
    slides: [sparseSlide, denseSlide],
    voiceProfile: { tone: "自然" },
    config: { deepseekApiKey: "ds-key", dashscopeApiKey: "qwen-key", qwenVlModel: "qwen-vl-plus" },
    visionScriptEnabled: true,
    visionMinTextLength: 30,
    resolveSlideSnapshotBuffer: async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    visionSlideImpl: async ({ slide }) => ({
      narration: `看图稿-${slide.id}`,
      provider: "qwen-vl",
      usedVision: true,
    }),
    refineSlideImpl: async ({ slide }) => ({
      narration: `文本稿-${slide.id}`,
      provider: "deepseek",
    }),
  });
  assert.equal(batch.visionCount, 1);
  assert.deepEqual(
    batch.slides.map((s) => [s.id, s.provider, s.usedVision, s.narration]),
    [
      ["slide-chart", "qwen-vl", true, "看图稿-slide-chart"],
      ["slide-dense", "deepseek", false, "文本稿-slide-dense"],
    ],
  );
});
