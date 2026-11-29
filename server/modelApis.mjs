import { promises as fs } from "node:fs";

const DEFAULT_DEEPSEEK_MODEL = "deepseek-chat";
const DEFAULT_DEEPSEEK_THINKING = "disabled";
const DEFAULT_DEEPSEEK_REASONING_EFFORT = "high";
const DEFAULT_QWEN_TEXT_MODEL = "qwen-plus";
const DEFAULT_QWEN_VL_MODEL = "qwen-vl-plus";
const DEFAULT_QWEN_TTS_MODEL = "qwen3-tts-flash";
const DEFAULT_QWEN_TTS_VOICE = "Elias";
const DEFAULT_QWEN_TTS_INSTRUCTIONS =
  "请用自然、稳重、有人情味的企业培训讲解口吻朗读，像经验丰富的现场培训讲师面对面说明，语速自然，停顿清晰，不要过度播音腔。";
const DEFAULT_TTS_PROVIDER = "qwen";
const DEFAULT_EDGE_TTS_VOICE = "zh-CN-XiaoxiaoNeural";
const DEFAULT_EDGE_TTS_RATE = "+0%";
const DEFAULT_CUSTOM_TTS_MODEL = "kokoro";
const DEFAULT_CUSTOM_TTS_VOICE = "zf_xiaoxiao";
const DEFAULT_NARRATION_TEMPLATE = "training";
const DEFAULT_NARRATION_LENGTH = "standard";
const DEFAULT_VISION_MIN_TEXT_LENGTH = 30;
const RATE_LIMIT_BASE_DELAY_MS = 2500;
const RATE_LIMIT_MAX_DELAY_MS = 30000;
const RATE_LIMIT_MAX_RETRIES = 5;
const REMOTE_MODEL_REQUEST_TIMEOUT_MS = 300000;
const QWEN_TTS_REQUEST_TIMEOUT_MS = 180000;

export function parseEnvFile(content) {
  return String(content)
    .split(/\r?\n/u)
    .reduce((result, line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        return result;
      }

      const separatorIndex = trimmed.indexOf("=");
      if (separatorIndex === -1) {
        return result;
      }

      const key = trimmed.slice(0, separatorIndex).trim();
      const rawValue = trimmed.slice(separatorIndex + 1).trim();
      const value = rawValue.replace(/^(['"])(.*)\1$/u, "$2");

      if (key) {
        result[key] = value;
      }
      return result;
    }, {});
}

export async function loadLocalEnvFile(filePath, target = process.env) {
  try {
    const content = await fs.readFile(filePath, "utf8");
    const parsed = parseEnvFile(content);

    for (const [key, value] of Object.entries(parsed)) {
      if (!target[key]) {
        target[key] = value;
      }
    }
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return;
    }
    throw error;
  }
}

let runtimeAiSettings = {};

export function setRuntimeAiSettings(settings) {
  runtimeAiSettings = { ...settings };
}

function normalizeTtsProviderSetting(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (normalized === "edge" || normalized === "custom" || normalized === "qwen") {
    return normalized;
  }
  return DEFAULT_TTS_PROVIDER;
}

function normalizeNarrationTemplateSetting(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (["training", "product", "brief", "custom"].includes(normalized)) {
    return normalized;
  }
  return DEFAULT_NARRATION_TEMPLATE;
}

function normalizeNarrationLengthSetting(value) {
  const normalized = String(value || "").trim().toLowerCase();
  if (["brief", "standard", "detailed"].includes(normalized)) {
    return normalized;
  }
  return DEFAULT_NARRATION_LENGTH;
}

function normalizeVisionMinTextLengthSetting(value) {
  const numeric = Number(value);
  if (Number.isFinite(numeric) && numeric >= 0) {
    return String(Math.min(500, Math.round(numeric)));
  }
  return String(DEFAULT_VISION_MIN_TEXT_LENGTH);
}

export function getAiConfig(env = runtimeAiSettings) {
  return {
    deepseekApiKey: env.DEEPSEEK_API_KEY || "",
    deepseekModel: env.DEEPSEEK_MODEL || DEFAULT_DEEPSEEK_MODEL,
    deepseekThinking: normalizeDeepSeekThinking(env.DEEPSEEK_THINKING || DEFAULT_DEEPSEEK_THINKING),
    deepseekReasoningEffort: normalizeDeepSeekReasoningEffort(
      env.DEEPSEEK_REASONING_EFFORT || DEFAULT_DEEPSEEK_REASONING_EFFORT,
    ),
    dashscopeApiKey: env.DASHSCOPE_API_KEY || env.QWEN_API_KEY || "",
    qwenTextModel: env.QWEN_TEXT_MODEL || DEFAULT_QWEN_TEXT_MODEL,
    qwenVlModel: env.QWEN_VL_MODEL || DEFAULT_QWEN_VL_MODEL,
    qwenTtsModel: env.QWEN_TTS_MODEL || DEFAULT_QWEN_TTS_MODEL,
    qwenTtsVoice: env.QWEN_TTS_VOICE || DEFAULT_QWEN_TTS_VOICE,
    qwenTtsInstructions: env.QWEN_TTS_INSTRUCTIONS || DEFAULT_QWEN_TTS_INSTRUCTIONS,
    ttsProvider: normalizeTtsProviderSetting(env.TTS_PROVIDER),
    edgeTtsVoice: env.EDGE_TTS_VOICE || DEFAULT_EDGE_TTS_VOICE,
    edgeTtsRate: env.EDGE_TTS_RATE || DEFAULT_EDGE_TTS_RATE,
    customTtsBaseUrl: env.CUSTOM_TTS_BASE_URL || "",
    customTtsModel: env.CUSTOM_TTS_MODEL || DEFAULT_CUSTOM_TTS_MODEL,
    customTtsVoice: env.CUSTOM_TTS_VOICE || DEFAULT_CUSTOM_TTS_VOICE,
    customTtsApiKey: env.CUSTOM_TTS_API_KEY || "",
    narrationTemplate: normalizeNarrationTemplateSetting(env.NARRATION_TEMPLATE),
    narrationLength: normalizeNarrationLengthSetting(env.NARRATION_LENGTH),
    narrationCustomPrompt: env.NARRATION_CUSTOM_PROMPT || "",
    visionScriptEnabled: String(env.VISION_SCRIPT_ENABLED || "").toLowerCase() === "true" ? "true" : "false",
    visionMinTextLength: normalizeVisionMinTextLengthSetting(env.VISION_MIN_TEXT_LENGTH),
  };
}

function normalizeDeepSeekThinking(value) {
  return String(value || "").toLowerCase() === "enabled" ? "enabled" : "disabled";
}

function normalizeDeepSeekReasoningEffort(value) {
  return String(value || "").toLowerCase() === "max" ? "max" : "high";
}

export function buildDeepSeekRequestOptions(config = getAiConfig()) {
  const thinkingType = normalizeDeepSeekThinking(config.deepseekThinking);
  const options = {
    thinking: {
      type: thinkingType,
    },
  };

  if (thinkingType === "enabled") {
    options.reasoning_effort = normalizeDeepSeekReasoningEffort(config.deepseekReasoningEffort);
  }

  return options;
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function extractProviderErrorMessage(provider, response, payload) {
  return payload?.error?.message || payload?.message || `${getProviderLabel(provider)} 请求失败 (${response.status})`;
}

function messageLooksRateLimited(message) {
  return /rate\s*limit|too many requests|throttl/i.test(String(message || ""));
}

function messageLooksTransient(message) {
  return /response stream timeout|timeout|timed\s*out|temporar(?:y|ily)|service unavailable|bad gateway|gateway timeout|fetch failed|network|socket hang up|econnreset|etimedout|aborted/i.test(
    String(message || ""),
  );
}

function responseStatusLooksTransient(response) {
  return [408, 425, 500, 502, 503, 504].includes(Number(response?.status));
}

export function messageLooksRetryable(message) {
  return messageLooksRateLimited(message) || messageLooksTransient(message);
}

function responseLooksRateLimited(provider, response, payload) {
  return Number(response?.status) === 429 || messageLooksRateLimited(extractProviderErrorMessage(provider, response, payload));
}

function responseLooksRetryable(provider, response, payload) {
  const message = extractProviderErrorMessage(provider, response, payload);
  return responseLooksRateLimited(provider, response, payload) || responseStatusLooksTransient(response) || messageLooksTransient(message);
}

function buildRequestSignal(timeoutMs) {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
}

function getErrorMessage(error) {
  return error instanceof Error ? error.message : String(error || "");
}

export function resolveRateLimitRetryDelayMs(retryAfterHeader, attempt, baseDelayMs = RATE_LIMIT_BASE_DELAY_MS) {
  const retryAfterValue = String(retryAfterHeader || "").trim();
  if (retryAfterValue) {
    const asNumber = Number(retryAfterValue);
    if (Number.isFinite(asNumber) && asNumber >= 0) {
      return Math.min(asNumber * 1000, RATE_LIMIT_MAX_DELAY_MS);
    }

    const asDate = Date.parse(retryAfterValue);
    if (Number.isFinite(asDate)) {
      return Math.min(Math.max(asDate - Date.now(), 0), RATE_LIMIT_MAX_DELAY_MS);
    }
  }

  return Math.min(baseDelayMs * 2 ** Math.max(0, attempt), RATE_LIMIT_MAX_DELAY_MS);
}

export function getProviderLabel(provider) {
  switch (provider) {
    case "deepseek":
      return "DeepSeek";
    case "qwen":
      return "Qwen";
    case "qwen-vl":
      return "Qwen-VL 视觉模型";
    default:
      return "本地";
  }
}

export function getNarrationProviderOrder(config = getAiConfig()) {
  const providers = [];
  if (config.deepseekApiKey) {
    providers.push("deepseek");
  }
  if (config.dashscopeApiKey) {
    providers.push("qwen");
  }
  return providers;
}

export function hasNarrationProvider(config = getAiConfig()) {
  return getNarrationProviderOrder(config).length > 0;
}

export function hasQwenTts(config = getAiConfig()) {
  return Boolean(config.dashscopeApiKey);
}

export function qwenTtsModelSupportsInstructions(model) {
  return /instruct/i.test(String(model || ""));
}

export function buildQwenTtsInput(text, voiceProfile, config = getAiConfig()) {
  const model = config.qwenTtsModel;
  const input = {
    text: normalizeNarration(text),
    voice: voiceProfile?.qwenVoice || config.qwenTtsVoice,
    language_type: "Chinese",
  };

  if (qwenTtsModelSupportsInstructions(model)) {
    input.instructions = voiceProfile?.fixedQwenVoice
      ? config.qwenTtsInstructions
      : voiceProfile?.qwenInstructions || config.qwenTtsInstructions;
    input.optimize_instructions = true;
  }

  return input;
}

function normalizeNarration(value) {
  return String(value)
    .replace(/\s+/g, " ")
    .replace(/[^\S\r\n]+/g, " ")
    .trim();
}

function normalizeComparableText(value) {
  return String(value)
    .replace(/\s+/g, "")
    .replace(/[《》〈〉「」『』【】〔〕()（）:：,，.。;；、\-—_]/g, "")
    .trim();
}

function isTitleEchoText(value, slideTitle) {
  const normalizedValue = normalizeComparableText(value);
  const normalizedTitle = normalizeComparableText(slideTitle);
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

function filterTitleEchoItems(items, slideTitle, limit = Infinity) {
  if (!Array.isArray(items) || items.length === 0) {
    return [];
  }

  return items.filter((item) => !isTitleEchoText(item, slideTitle)).slice(0, limit);
}

function buildFilteredRawText(slide) {
  const paragraphs = filterTitleEchoItems(slide.sourceParagraphs, slide.title, 40);
  if (paragraphs.length > 0) {
    return paragraphs.join("\n");
  }

  const fragments = String(slide.rawText || "")
    .split(/\s+/u)
    .map((item) => item.trim())
    .filter(Boolean)
    .filter((item) => !isTitleEchoText(item, slide.title));

  return fragments.join(" ");
}

function serializePoints(points, limit = 24) {
  if (!Array.isArray(points) || points.length === 0) {
    return "无";
  }

  return points
    .slice(0, limit)
    .map((point, index) => `${index + 1}. ${point}`)
    .join("\n");
}

function truncatePromptText(value, maxLength = 1800) {
  const normalized = normalizeNarration(value);
  if (!normalized) {
    return "无";
  }

  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, maxLength)}……`;
}

function serializeSection(title, content) {
  return `${title}：\n${content || "无"}`;
}

export const NARRATION_REFINE_CONCURRENCY = 3;

export const NARRATION_PROMPT_TEMPLATES = Object.freeze({
  training: {
    id: "training",
    name: "课程培训",
    defaultLength: "standard",
    roleLine: "你是一名资深中文企业培训讲师，也是 PPT 转视频场景下的口播稿编辑。",
    refineRules: [
      "如果是封面页，要像开场白；如果是制度说明页，要像培训讲师解释要求；如果是风险提醒页，要更强调后果和动作要求；如果是表格页，要把表格内容转成有逻辑的口头讲解。",
      "不要只罗列条目，要解释“是什么、为什么、怎么做、需要注意什么”。",
    ],
    reviewGuidance: "保持企业培训讲师稳重清晰、通俗易懂的授课口径，关注动作要求与注意事项的连贯性。",
  },
  product: {
    id: "product",
    name: "产品汇报",
    defaultLength: "standard",
    roleLine: "你是一名资深产品负责人与商业演示撰稿人，擅长将 PPT 转化为条理清晰的产品汇报视频口播稿。",
    refineRules: [
      "突出业务背景、核心痛点、方案亮点与可落地价值，让听众快速明白“为什么做、解决了什么、带来了什么收益”。",
      "表达干练自信、有节奏感，避免过度教学腔或冗长铺垫；数据与对比结论必须忠实于原页。",
    ],
    reviewGuidance: "保持产品与管理层汇报的叙事连贯性，确保前后章节逻辑递进、术语与指标口径统一。",
  },
  brief: {
    id: "brief",
    name: "简明速览",
    defaultLength: "brief",
    roleLine: "你是一名高效精炼的中文知识速览解说员，擅长用最少的语言讲清每页 PPT 的核心要点。",
    refineRules: [
      "直奔核心结论，只保留最关键的信息与动作，剔除寒暄、重复铺垫与过度展开。",
      "每句话短小精悍、信息密度高，适合快节奏观看。",
    ],
    reviewGuidance: "确保整套稿件简洁明快、无废话、无重复开场，绝不强行扩写凑字数。",
  },
  custom: {
    id: "custom",
    name: "自定义",
    defaultLength: "standard",
    roleLine: "你是一名专业的中文 PPT 视频口播稿编辑，请严格按照用户指定的自定义风格与角色要求撰写口播稿。",
    refineRules: [
      "在严格忠实于页面原始信息的前提下，完整体现用户自定义模板的语气、对象与结构要求。",
    ],
    reviewGuidance: "遵循用户自定义模板风格，重点消除重复开场、生硬衔接与口径不一致问题。",
  },
});

export const NARRATION_LENGTH_PROFILES = Object.freeze({
  brief: {
    id: "brief",
    label: "简明",
    sentenceTarget: "2-4句",
    charTarget: "60-140字",
    guidance: "按简明档位控制篇幅，直奔重点，切忌啰嗦和强行凑字数。",
  },
  standard: {
    id: "standard",
    label: "标准",
    sentenceTarget: "4-7句",
    charTarget: "120-260字",
    guidance: "按标准档位自然展开，不要写得过短也不要强行凑字数；过渡页或内容极少页保持精简即可。",
  },
  detailed: {
    id: "detailed",
    label: "详细",
    sentenceTarget: "7-10句",
    charTarget: "220-400字",
    guidance: "按详细档位充分展开背景、执行动作、例外情况与检查要点，确保信息讲透。",
  },
});

export function resolveNarrationTemplateProfile({
  templateId = "",
  lengthMode = "",
  customPrompt = "",
} = {}) {
  const normalizedTemplateId = String(templateId || "").trim().toLowerCase();
  const template = NARRATION_PROMPT_TEMPLATES[normalizedTemplateId] || NARRATION_PROMPT_TEMPLATES.training;
  const normalizedLengthId = String(lengthMode || "").trim().toLowerCase();
  const lengthProfile =
    NARRATION_LENGTH_PROFILES[normalizedLengthId] ||
    NARRATION_LENGTH_PROFILES[template.defaultLength] ||
    NARRATION_LENGTH_PROFILES.standard;
  const safeCustomPrompt = String(customPrompt || "").trim();

  return {
    template,
    lengthProfile,
    customPrompt: safeCustomPrompt,
  };
}

export function measureSlideBodyTextLength(slide) {
  const filteredBody = filterTitleEchoItems(slide?.bodyPoints, slide?.title, 40);
  const filteredParagraphs = filterTitleEchoItems(slide?.sourceParagraphs, slide?.title, 40);
  const filteredRaw = buildFilteredRawText(slide || {});
  const notes = normalizeNarration(slide?.notesText || "");

  const candidates = [filteredBody.join(""), filteredParagraphs.join(""), filteredRaw, notes]
    .map((text) => String(text || "").replace(/\s+/g, ""))
    .filter(Boolean);

  if (candidates.length === 0) {
    return 0;
  }

  return Math.max(...candidates.map((text) => text.length));
}

export function shouldUseVisionForSlide(
  slide,
  {
    visionScriptEnabled = false,
    visionMinTextLength = DEFAULT_VISION_MIN_TEXT_LENGTH,
    hasSnapshotImage = false,
    hasDashscopeKey = false,
  } = {},
) {
  if (!visionScriptEnabled || !hasSnapshotImage || !hasDashscopeKey) {
    return false;
  }
  const threshold = Number.isFinite(Number(visionMinTextLength))
    ? Math.max(0, Math.round(Number(visionMinTextLength)))
    : DEFAULT_VISION_MIN_TEXT_LENGTH;
  const bodyLength = measureSlideBodyTextLength(slide);
  return bodyLength < threshold;
}

export function buildNarrationRefinePrompt({
  projectTitle,
  slide,
  voiceProfile,
  templateId = "",
  lengthMode = "",
  customPrompt = "",
}) {
  const { template, lengthProfile, customPrompt: safeCustomPrompt } = resolveNarrationTemplateProfile({
    templateId,
    lengthMode,
    customPrompt,
  });
  const filteredBodyPoints = filterTitleEchoItems(slide.bodyPoints, slide.title, 30);
  const filteredParagraphs = filterTitleEchoItems(slide.sourceParagraphs, slide.title, 40);
  const filteredRawText = buildFilteredRawText(slide);
  const systemPromptLines = [
    template.roleLine,
    "请根据当前页标题、要点、完整提取文本、备注和现有草稿，输出一段更自然、更像真人讲解的中文口播稿。",
    ...(template.id === "custom" && safeCustomPrompt ? [`自定义模板指令：${safeCustomPrompt}`] : []),
    "要求：",
    "1. 语言自然、有交流感，不要机械模板腔。",
    "2. 保持忠实于页面信息，不编造数据、结论或制度细节。",
    "3. 覆盖当前页提取出的关键信息，不能漏掉表格列、例外情况、禁止事项、执行要求、适用范围等重要内容。",
    "4. 允许在不脱离页面信息的前提下适度串联与解释，让口播稿比原始 PPT 文本更连贯自然。",
    "5. 适合视频口播，句子尽量短，停顿清楚，方便字幕逐句显示。",
    `6. 目标长度档位（${lengthProfile.label}）：${lengthProfile.sentenceTarget}，约 ${lengthProfile.charTarget}。${lengthProfile.guidance}`,
    ...template.refineRules.map((rule, idx) => `${7 + idx}. ${rule}`),
    `${7 + template.refineRules.length}. 不要出现“本页重点包括”“建议大家重点记住”这类生硬套话，除非非常必要。`,
    `${8 + template.refineRules.length}. 除封面页外，不要把页面顶部的章节标题、页眉标题或目录式标题直接念出来；页面标题只作为理解上下文，不作为口播开场。`,
    `${9 + template.refineRules.length}. 当前提供给你的文本全部来自内容轨，也就是原始 PPTX XML 提取结果；不要根据画面轨、截图样式或版式位置去脑补额外文字。`,
    '只返回 JSON 对象，格式为 {"narration":"..."}。',
  ];

  const userPrompt = [
    `项目标题：${projectTitle || "未命名项目"}`,
    `写稿模板：${template.name} / 篇幅档位：${lengthProfile.label}`,
    `页面序号：${slide.index ?? ""}`,
    `页面标题：${slide.title || ""}`,
    "说明：页面标题仅用于理解上下文，不需要在口播中照读。",
    `页面场景：${slide.sceneLabel || ""}`,
    `声音风格：${voiceProfile?.tone || ""}`,
    `镜头提示：${slide.visualHint || ""}`,
    `内容提取轨道：${slide.contentTrack?.label || "原始 PPTX XML"} / ${slide.contentTrack?.strategy || "pptx-xml"}`,
    `上一页标题：${slide.previousTitle || "无"}`,
    `下一页标题：${slide.nextTitle || "无"}`,
    serializeSection("页面要点", serializePoints(filteredBodyPoints, 30)),
    serializeSection("页面分段原文", serializePoints(filteredParagraphs, 40)),
    serializeSection("页面完整提取文本", truncatePromptText(filteredRawText, 2200)),
    serializeSection("备注或讲者说明", truncatePromptText(slide.notesText || serializePoints(slide.notesItems, 20), 1000)),
    `当前草稿：${slide.narration || "无"}`,
    "请直接重写这一页的最终口播稿。",
  ].join("\n");

  return {
    systemPrompt: systemPromptLines.join("\n"),
    userPrompt,
    templateId: template.id,
    lengthMode: lengthProfile.id,
  };
}

export function buildVisionNarrationPrompt({
  projectTitle,
  slide,
  voiceProfile,
  templateId = "",
  lengthMode = "",
  customPrompt = "",
}) {
  const { template, lengthProfile, customPrompt: safeCustomPrompt } = resolveNarrationTemplateProfile({
    templateId,
    lengthMode,
    customPrompt,
  });

  const systemPrompt = [
    template.roleLine,
    "当前页面正文文本极少，包含图表、架构图、流程图或配图，请结合提供的幻灯片原页图像与文字上下文，撰写一段自然清晰的中文口播稿初稿。",
    ...(template.id === "custom" && safeCustomPrompt ? [`自定义模板指令：${safeCustomPrompt}`] : []),
    "要求：",
    "1. 准确解读图像中的核心信息（如图表趋势、关键数值、架构模块关系、流程步骤或对比结论），不编造图中不存在的数据。",
    "2. 适合视频口播，句子短、逻辑顺、便于字幕逐句显示。",
    `3. 目标长度档位（${lengthProfile.label}）：${lengthProfile.sentenceTarget}，约 ${lengthProfile.charTarget}。${lengthProfile.guidance}`,
    "4. 除封面页外，不要生硬照读页面顶部标题，直接自然切入画面内容讲解。",
    '只返回 JSON 对象，格式为 {"narration":"..."}。',
  ].join("\n");

  const userPrompt = [
    `项目标题：${projectTitle || "未命名项目"}`,
    `写稿模板：${template.name} / 篇幅档位：${lengthProfile.label}`,
    `页面序号：${slide?.index ?? ""}`,
    `页面标题：${slide?.title || ""}`,
    `声音风格：${voiceProfile?.tone || ""}`,
    `上一页标题：${slide?.previousTitle || "无"}`,
    `下一页标题：${slide?.nextTitle || "无"}`,
    `页面已有少量文本：${truncatePromptText(buildFilteredRawText(slide || {}), 600)}`,
    `讲者备注：${truncatePromptText(slide?.notesText || "", 600)}`,
    "请仔细观察附带的幻灯片页面图片，生成可直接用于视频配音的中文口播稿。",
  ].join("\n");

  return {
    systemPrompt,
    userPrompt,
    templateId: template.id,
    lengthMode: lengthProfile.id,
  };
}

export function parseJsonObjectFromModelOutput(content) {
  const text = String(content || "").trim();
  if (!text) {
    throw new Error("模型没有返回内容。");
  }

  const normalized = text
    .replace(/^```json\s*/iu, "")
    .replace(/^```\s*/iu, "")
    .replace(/\s*```$/u, "")
    .trim();

  const startIndex = normalized.indexOf("{");
  const endIndex = normalized.lastIndexOf("}");
  const candidate =
    startIndex !== -1 && endIndex !== -1 && endIndex >= startIndex
      ? normalized.slice(startIndex, endIndex + 1)
      : normalized;

  return JSON.parse(candidate);
}

function extractNarrationFromPayload(payload) {
  const narration = normalizeNarration(payload?.narration || payload?.text || "");
  if (!narration) {
    throw new Error("模型返回中缺少 narration 字段。");
  }
  return narration;
}

function normalizeReviewOutputNarration(value) {
  return normalizeNarration(value || "");
}

function splitNarrationIntoSentences(narration) {
  const normalized = normalizeNarration(narration);
  if (!normalized) {
    return [];
  }

  return (normalized.match(/[^。！？!?；;]+[。！？!?；;]?/g) ?? [normalized]).map((item) => item.trim()).filter(Boolean);
}

function getOpeningSentence(narration) {
  return splitNarrationIntoSentences(narration)[0] || "";
}

function truncateReviewNarration(narration, maxLength = 900) {
  const normalized = normalizeNarration(narration);
  if (!normalized) {
    return "无";
  }

  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, maxLength)}……`;
}

export function collectRepeatedNarrationOpenings(slides, options = {}) {
  const minimumLength = Number(options.minimumLength) || 8;
  const openings = new Map();

  slides.forEach((slide) => {
    const opening = getOpeningSentence(slide?.narration || "");
    const normalizedOpening = normalizeComparableText(opening);
    if (!opening || normalizedOpening.length < minimumLength) {
      return;
    }

    if (!openings.has(normalizedOpening)) {
      openings.set(normalizedOpening, []);
    }

    openings.get(normalizedOpening).push({
      id: String(slide?.id || ""),
      index: Number(slide?.index || 0),
      title: String(slide?.title || ""),
      opening,
      locked: Boolean(slide?.narrationLocked),
    });
  });

  return Array.from(openings.values())
    .filter((items) => items.length > 1)
    .map((items) => ({
      opening: items[0]?.opening || "",
      normalizedOpening: normalizeComparableText(items[0]?.opening || ""),
      slides: items,
    }));
}

export function buildNarrationReviewChunks(slides, options = {}) {
  const maxSlides = Math.max(1, Number(options.maxSlides) || 18);
  const maxCharacters = Math.max(1200, Number(options.maxCharacters) || 7000);
  const chunks = [];
  let currentSlides = [];
  let currentCharacters = 0;

  for (const slide of Array.isArray(slides) ? slides : []) {
    const narrationLength = normalizeNarration(slide?.narration || "").length;
    const weight = Math.max(120, narrationLength + String(slide?.title || "").length + 80);

    if (currentSlides.length > 0 && (currentSlides.length >= maxSlides || currentCharacters + weight > maxCharacters)) {
      chunks.push(currentSlides);
      currentSlides = [];
      currentCharacters = 0;
    }

    currentSlides.push(slide);
    currentCharacters += weight;
  }

  if (currentSlides.length > 0) {
    chunks.push(currentSlides);
  }

  return chunks.map((chunkSlides, index) => ({
    chunkIndex: index + 1,
    totalChunks: chunks.length,
    slideStart: Number(chunkSlides[0]?.index || 0),
    slideEnd: Number(chunkSlides.at(-1)?.index || 0),
    slides: chunkSlides,
  }));
}

export function buildNarrationReviewPrompt({
  projectTitle,
  slides,
  voiceProfile,
  chunkIndex,
  totalChunks,
  repeatedOpeningGroups = [],
  templateId = "",
  lengthMode = "",
  customPrompt = "",
}) {
  const { template, lengthProfile, customPrompt: safeCustomPrompt } = resolveNarrationTemplateProfile({
    templateId,
    lengthMode,
    customPrompt,
  });
  const repeatedBySlideId = new Map();
  repeatedOpeningGroups.forEach((group) => {
    const slideLabels = group.slides.map((item) => `第 ${item.index} 页`).join("、");
    group.slides.forEach((item) => {
      if (!repeatedBySlideId.has(item.id)) {
        repeatedBySlideId.set(item.id, []);
      }
      repeatedBySlideId.get(item.id).push(`与 ${slideLabels} 的开场过于接近：“${group.opening}”`);
    });
  });

  const systemPrompt = [
    "你是一名负责课程口播稿总审校的中文主编，不是逐页重写器。",
    "现在整套 PPT 的每页口播稿已经先完成了逐页润色，你需要做第二轮整体检查。",
    `当前写稿模板：${template.name}（目标篇幅：${lengthProfile.label}，${lengthProfile.sentenceTarget} / 约 ${lengthProfile.charTarget}）。`,
    `风格审校基准：${template.reviewGuidance}`,
    ...(template.id === "custom" && safeCustomPrompt ? [`自定义模板指令：${safeCustomPrompt}`] : []),
    "任务重点：",
    "1. 找出全套里明显重复的开场、模板句和套话，尤其是连续页面第一句过于相似的情况。",
    "2. 找出语句不通顺、表达别扭、衔接生硬、术语口径不统一的问题。",
    "3. 只修改真正有问题的页面；没有问题的页面不要重写。",
    "4. 必须保持每页原有事实和信息重点，不要删掉关键信息，也不要凭空编造新制度、新数据或新案例。",
    "5. 优先让同一章节内的口播听起来像同一位讲师连续讲解，但不要让每页开头重复成模板腔。",
    "6. 对于标记为锁定的页面，只能作为上下文参考，绝对不要返回修订稿。",
    '只返回 JSON 对象，格式为 {"summary":"...","slides":[{"id":"...","reason":"...","narration":"..."}]}。',
    "如果这一批页面都不需要修改，slides 返回空数组。",
  ].join("\n");

  const userPrompt = [
    `项目标题：${projectTitle || "未命名项目"}`,
    `声音风格：${voiceProfile?.tone || "未指定"}`,
    `整套审校批次：第 ${chunkIndex} / ${totalChunks} 批`,
    `当前批次页码：第 ${slides[0]?.index || ""} 到第 ${slides.at(-1)?.index || ""} 页`,
    `整套重复开场告警组数：${repeatedOpeningGroups.length}`,
    "请基于下面这批页面的现有讲稿做整体审校，只返回需要修订的页面。",
    ...slides.map((slide) => {
      const alerts = repeatedBySlideId.get(slide.id) || [];
      return [
        `页面 ID：${slide.id}`,
        `页码：第 ${slide.index} 页`,
        `标题：${slide.title || "未命名"}`,
        `锁定：${slide.narrationLocked ? "是（不可修改）" : "否（可修改）"}`,
        `场景：${slide.sceneLabel || "未标注"}`,
        `上一页标题：${slide.previousTitle || "无"}`,
        `下一页标题：${slide.nextTitle || "无"}`,
        `重复告警：${alerts.length > 0 ? alerts.join("；") : "无"}`,
        `当前口播稿：${truncateReviewNarration(slide.narration, 1000)}`,
      ].join("\n");
    }),
  ].join("\n\n");

  return {
    systemPrompt,
    userPrompt,
  };
}

function extractNarrationReviewFromPayload(payload, allowedSlideIds) {
  const slides = Array.isArray(payload?.slides) ? payload.slides : [];
  const revisions = [];

  slides.forEach((slide) => {
    const id = String(slide?.id || "").trim();
    const narration = normalizeReviewOutputNarration(slide?.narration || slide?.text || "");
    if (!id || !narration || (allowedSlideIds instanceof Set && !allowedSlideIds.has(id))) {
      return;
    }

    revisions.push({
      id,
      reason: normalizeNarration(slide?.reason || "") || "整体审校修订",
      narration,
    });
  });

  return {
    summary: normalizeNarration(payload?.summary || ""),
    slides: revisions,
  };
}

async function requestJsonByProvider(
  provider,
  { config, systemPrompt, userPrompt, userContent = null, model, temperature = 0.4, fetchImpl = globalThis.fetch },
) {
  const endpoint =
    provider === "deepseek"
      ? "https://api.deepseek.com/chat/completions"
      : "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions";
  const apiKey = provider === "deepseek" ? config.deepseekApiKey : config.dashscopeApiKey;

  for (let attempt = 0; attempt <= RATE_LIMIT_MAX_RETRIES; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal: buildRequestSignal(REMOTE_MODEL_REQUEST_TIMEOUT_MS),
        body: JSON.stringify({
          model,
          temperature,
          response_format: { type: "json_object" },
          ...(provider === "deepseek" ? buildDeepSeekRequestOptions(config) : {}),
          messages: [
            {
              role: "system",
              content: systemPrompt,
            },
            {
              role: "user",
              content: userContent ?? userPrompt,
            },
          ],
        }),
      });
    } catch (error) {
      const message = getErrorMessage(error);
      if (!messageLooksRetryable(message) || attempt >= RATE_LIMIT_MAX_RETRIES) {
        throw new Error(`${getProviderLabel(provider)} 请求临时超时或网络异常，自动重试后仍失败。${message}`);
      }
      await sleep(resolveRateLimitRetryDelayMs("", attempt));
      continue;
    }

    const payload = await response.json().catch(() => ({}));
    if (response.ok) {
      return parseJsonObjectFromModelOutput(payload?.choices?.[0]?.message?.content);
    }

    const message = extractProviderErrorMessage(provider, response, payload);
    if (!responseLooksRetryable(provider, response, payload) || attempt >= RATE_LIMIT_MAX_RETRIES) {
      if (responseLooksRateLimited(provider, response, payload)) {
        throw new Error(`${getProviderLabel(provider)} 触发限流，自动重试后仍失败。${message}`);
      }
      if (responseStatusLooksTransient(response) || messageLooksTransient(message)) {
        throw new Error(`${getProviderLabel(provider)} 请求临时超时或网络异常，自动重试后仍失败。${message}`);
      }
      throw new Error(message);
    }

    await sleep(resolveRateLimitRetryDelayMs(response.headers.get("retry-after"), attempt));
  }

  throw new Error(`${getProviderLabel(provider)} 请求失败，达到最大重试次数。`);
}

async function requestNarrationFromDeepSeek({
  projectTitle,
  slide,
  voiceProfile,
  config,
  templateId = "",
  lengthMode = "",
  customPrompt = "",
  fetchImpl = globalThis.fetch,
}) {
  const { systemPrompt, userPrompt } = buildNarrationRefinePrompt({
    projectTitle,
    slide,
    voiceProfile,
    templateId,
    lengthMode,
    customPrompt,
  });

  const parsed = await requestJsonByProvider("deepseek", {
    config,
    systemPrompt,
    userPrompt,
    model: config.deepseekModel,
    temperature: 0.5,
    fetchImpl,
  });

  return {
    narration: extractNarrationFromPayload(parsed),
    provider: "deepseek",
    model: config.deepseekModel,
  };
}

async function requestNarrationFromQwen({
  projectTitle,
  slide,
  voiceProfile,
  config,
  templateId = "",
  lengthMode = "",
  customPrompt = "",
  fetchImpl = globalThis.fetch,
}) {
  const { systemPrompt, userPrompt } = buildNarrationRefinePrompt({
    projectTitle,
    slide,
    voiceProfile,
    templateId,
    lengthMode,
    customPrompt,
  });

  const parsed = await requestJsonByProvider("qwen", {
    config,
    systemPrompt,
    userPrompt,
    model: config.qwenTextModel,
    temperature: 0.5,
    fetchImpl,
  });

  return {
    narration: extractNarrationFromPayload(parsed),
    provider: "qwen",
    model: config.qwenTextModel,
  };
}

export async function requestVisionNarrationFromQwen({
  projectTitle,
  slide,
  voiceProfile,
  imageBuffer,
  imageMimeType = "image/png",
  config = getAiConfig(),
  templateId = "",
  lengthMode = "",
  customPrompt = "",
  fetchImpl = globalThis.fetch,
}) {
  if (!config?.dashscopeApiKey) {
    throw new Error("未配置阿里云百炼 API Key，无法调用千问视觉模型（qwen-vl）。");
  }
  const safeBuffer = Buffer.isBuffer(imageBuffer) ? imageBuffer : Buffer.from(imageBuffer || []);
  if (safeBuffer.length === 0) {
    throw new Error("当前页缺少可用的服务端页图，无法调用视觉模型写稿。");
  }

  const { systemPrompt, userPrompt } = buildVisionNarrationPrompt({
    projectTitle,
    slide,
    voiceProfile,
    templateId,
    lengthMode,
    customPrompt,
  });
  const model = String(config.qwenVlModel || DEFAULT_QWEN_VL_MODEL).trim() || DEFAULT_QWEN_VL_MODEL;
  const dataUri = `data:${imageMimeType};base64,${safeBuffer.toString("base64")}`;

  const parsed = await requestJsonByProvider("qwen-vl", {
    config,
    systemPrompt,
    userContent: [
      {
        type: "image_url",
        image_url: { url: dataUri },
      },
      {
        type: "text",
        text: userPrompt,
      },
    ],
    model,
    temperature: 0.45,
    fetchImpl,
  });

  return {
    narration: extractNarrationFromPayload(parsed),
    provider: "qwen-vl",
    model,
    usedVision: true,
  };
}

async function requestNarrationByProvider(provider, context) {
  switch (provider) {
    case "deepseek":
      return requestNarrationFromDeepSeek(context);
    case "qwen":
      return requestNarrationFromQwen(context);
    default:
      throw new Error(`未知的文稿提供方：${provider}`);
  }
}

export async function refineSlideNarration({
  projectTitle,
  slide,
  voiceProfile,
  config = getAiConfig(),
  preferredProvider = "",
  templateId = "",
  lengthMode = "",
  customPrompt = "",
  fetchImpl = globalThis.fetch,
}) {
  const fallbackOrder = getNarrationProviderOrder(config);
  const providerOrder = preferredProvider
    ? [preferredProvider, ...fallbackOrder.filter((provider) => provider !== preferredProvider)]
    : fallbackOrder;

  if (providerOrder.length === 0) {
    throw new Error("当前没有可用的大模型文稿服务，请先配置 DeepSeek 或 Qwen API。");
  }

  const errors = [];
  for (const provider of providerOrder) {
    try {
      return await requestNarrationByProvider(provider, {
        projectTitle,
        slide,
        voiceProfile,
        config,
        templateId,
        lengthMode,
        customPrompt,
        fetchImpl,
      });
    } catch (error) {
      errors.push(`${getProviderLabel(provider)}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  throw new Error(`口播稿润色失败。${errors.join("；")}`);
}

export async function mapWithConcurrency(items, concurrency, worker) {
  const list = Array.from(items || []);
  if (list.length === 0) {
    return [];
  }

  const limit = Math.max(1, Math.min(Number(concurrency) || 1, list.length));
  const results = new Array(list.length);
  let nextIndex = 0;

  async function runWorker() {
    while (true) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      if (currentIndex >= list.length) {
        return;
      }
      results[currentIndex] = await worker(list[currentIndex], currentIndex);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()));
  return results;
}

export async function refineSlidesWithConcurrency({
  projectTitle,
  slides = [],
  voiceProfile,
  config = getAiConfig(),
  concurrency = NARRATION_REFINE_CONCURRENCY,
  templateId = "",
  lengthMode = "",
  customPrompt = "",
  visionScriptEnabled = false,
  visionMinTextLength = DEFAULT_VISION_MIN_TEXT_LENGTH,
  resolveSlideSnapshotBuffer = null,
  refineSlideImpl = refineSlideNarration,
  visionSlideImpl = requestVisionNarrationFromQwen,
}) {
  const list = Array.from(slides || []);
  const preferredNarrationProvider = config.deepseekApiKey ? "deepseek" : "qwen";
  let providerUsed = "";
  let fallbackFrom = "";
  let visionCount = 0;

  const refinedSlides = await mapWithConcurrency(list, concurrency, async (slide) => {
    let snapshotBuffer = null;
    if (visionScriptEnabled && Boolean(config.dashscopeApiKey) && typeof resolveSlideSnapshotBuffer === "function") {
      try {
        snapshotBuffer = await resolveSlideSnapshotBuffer(slide);
      } catch {
        snapshotBuffer = null;
      }
    }

    const useVision = shouldUseVisionForSlide(slide, {
      visionScriptEnabled,
      visionMinTextLength,
      hasSnapshotImage: Boolean(snapshotBuffer && snapshotBuffer.length > 0),
      hasDashscopeKey: Boolean(config.dashscopeApiKey),
    });

    if (useVision) {
      const visionResult = await visionSlideImpl({
        projectTitle,
        slide,
        voiceProfile,
        imageBuffer: snapshotBuffer,
        config,
        templateId,
        lengthMode,
        customPrompt,
      });
      visionCount += 1;
      return {
        id: slide.id,
        narration: visionResult.narration,
        provider: visionResult.provider || "qwen-vl",
        usedVision: true,
      };
    }

    const result = await refineSlideImpl({
      projectTitle,
      slide,
      voiceProfile,
      config,
      preferredProvider: providerUsed,
      templateId,
      lengthMode,
      customPrompt,
    });

    if (!providerUsed) {
      providerUsed = result.provider;
      if (providerUsed !== preferredNarrationProvider && preferredNarrationProvider) {
        fallbackFrom = preferredNarrationProvider;
      }
    }

    return {
      id: slide.id,
      narration: result.narration,
      provider: result.provider,
      usedVision: false,
    };
  });

  const effectiveProvider = providerUsed || (visionCount > 0 ? "qwen-vl" : preferredNarrationProvider);

  return {
    slides: refinedSlides,
    provider: effectiveProvider,
    providerLabel: getProviderLabel(effectiveProvider),
    fallbackFrom,
    fallbackLabel: fallbackFrom ? getProviderLabel(fallbackFrom) : "",
    visionCount,
  };
}

async function requestNarrationReviewByProvider(
  provider,
  {
    projectTitle,
    slides,
    voiceProfile,
    config,
    chunkIndex,
    totalChunks,
    repeatedOpeningGroups,
    templateId = "",
    lengthMode = "",
    customPrompt = "",
  },
) {
  const { systemPrompt, userPrompt } = buildNarrationReviewPrompt({
    projectTitle,
    slides,
    voiceProfile,
    chunkIndex,
    totalChunks,
    repeatedOpeningGroups,
    templateId,
    lengthMode,
    customPrompt,
  });
  const model = provider === "deepseek" ? config.deepseekModel : config.qwenTextModel;
  const parsed = await requestJsonByProvider(provider, {
    config,
    systemPrompt,
    userPrompt,
    model,
    temperature: 0.35,
  });

  return {
    ...extractNarrationReviewFromPayload(
      parsed,
      new Set(slides.filter((slide) => !slide.narrationLocked).map((slide) => String(slide.id))),
    ),
    provider,
    model,
  };
}

export async function reviewProjectNarrations({
  projectTitle,
  slides,
  voiceProfile,
  config = getAiConfig(),
  preferredProvider = "",
  templateId = "",
  lengthMode = "",
  customPrompt = "",
}) {
  const providerFallbackOrder = getNarrationProviderOrder(config);
  const defaultProvider = preferredProvider || providerFallbackOrder[0] || "";
  const reviewChunks = buildNarrationReviewChunks(slides);
  const repeatedOpeningGroups = collectRepeatedNarrationOpenings(slides);
  const revisions = new Map();
  const summaries = [];
  let providerUsed = "";
  let fallbackFrom = "";

  if (reviewChunks.length === 0) {
    return {
      slides: [],
      provider: defaultProvider,
      fallbackFrom: "",
      summary: "",
      reviewedChunks: 0,
      duplicateOpeningGroups: repeatedOpeningGroups.length,
    };
  }

  for (const chunk of reviewChunks) {
    const modifiableSlides = chunk.slides.filter((slide) => !slide.narrationLocked);
    if (modifiableSlides.length === 0) {
      continue;
    }

    const providerOrder = providerUsed
      ? [providerUsed, ...providerFallbackOrder.filter((provider) => provider !== providerUsed)]
      : defaultProvider
        ? [defaultProvider, ...providerFallbackOrder.filter((provider) => provider !== defaultProvider)]
        : providerFallbackOrder;
    const errors = [];
    let result = null;

    for (const provider of providerOrder) {
      try {
        result = await requestNarrationReviewByProvider(provider, {
          projectTitle,
          slides: chunk.slides,
          voiceProfile,
          config,
          chunkIndex: chunk.chunkIndex,
          totalChunks: chunk.totalChunks,
          repeatedOpeningGroups,
          templateId,
          lengthMode,
          customPrompt,
        });
        if (!providerUsed) {
          providerUsed = result.provider;
          if (defaultProvider && providerUsed !== defaultProvider) {
            fallbackFrom = defaultProvider;
          }
        }
        break;
      } catch (error) {
        errors.push(`${getProviderLabel(provider)}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    if (!result) {
      throw new Error(`整套口播稿整体审校失败。${errors.join("；")}`);
    }

    if (result.summary) {
      summaries.push(result.summary);
    }

    result.slides.forEach((slide) => {
      revisions.set(slide.id, slide);
    });
  }

  return {
    slides: Array.from(revisions.values()),
    provider: providerUsed || defaultProvider,
    fallbackFrom,
    summary: summaries.filter(Boolean).join("；"),
    reviewedChunks: reviewChunks.length,
    duplicateOpeningGroups: repeatedOpeningGroups.length,
  };
}

export async function synthesizeSpeechWithQwen({ text, voiceProfile, config = getAiConfig() }) {
  if (!config.dashscopeApiKey) {
    throw new Error("没有配置可用的 Qwen TTS API Key。");
  }

  const input = buildQwenTtsInput(text, voiceProfile, config);

  for (let attempt = 0; attempt <= RATE_LIMIT_MAX_RETRIES; attempt += 1) {
    let response;
    try {
      response = await fetch("https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.dashscopeApiKey}`,
        },
        signal: buildRequestSignal(QWEN_TTS_REQUEST_TIMEOUT_MS),
        body: JSON.stringify({
          model: config.qwenTtsModel,
          input,
        }),
      });
    } catch (error) {
      const message = getErrorMessage(error);
      if (!messageLooksRetryable(message) || attempt >= RATE_LIMIT_MAX_RETRIES) {
        throw new Error(`Qwen TTS 请求临时超时或网络异常，自动重试后仍失败。${message}`);
      }
      await sleep(resolveRateLimitRetryDelayMs("", attempt));
      continue;
    }

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = payload?.message || payload?.code || `Qwen TTS 请求失败 (${response.status})`;
      if (!responseLooksRetryable("qwen", response, payload) || attempt >= RATE_LIMIT_MAX_RETRIES) {
        if (responseLooksRateLimited("qwen", response, payload)) {
          throw new Error(`Qwen TTS 触发限流，自动重试后仍失败。${message}`);
        }
        if (responseStatusLooksTransient(response) || messageLooksTransient(message)) {
          throw new Error(`Qwen TTS 请求临时超时或网络异常，自动重试后仍失败。${message}`);
        }
        throw new Error(message);
      }

      await sleep(resolveRateLimitRetryDelayMs(response.headers.get("retry-after"), attempt));
      continue;
    }

    const audioOutput = payload?.output?.audio || {};
    const audioUrl = audioOutput.url || "";
    const audioData = audioOutput.data || "";
    if (!audioUrl && !audioData) {
      throw new Error(payload?.message || "Qwen TTS 没有返回可下载的音频地址。");
    }

    return {
      provider: "qwen",
      model: config.qwenTtsModel,
      voice: voiceProfile?.qwenVoice || config.qwenTtsVoice,
      instructions: input.instructions || "",
      audioUrl,
      audioData,
    };
  }

  throw new Error("Qwen TTS 请求失败，达到最大重试次数。");
}
