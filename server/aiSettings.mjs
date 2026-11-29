import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getAiConfig, setRuntimeAiSettings } from "./modelApis.mjs";

const fields = {
  deepseekApiKey: "DEEPSEEK_API_KEY",
  dashscopeApiKey: "DASHSCOPE_API_KEY",
  deepseekModel: "DEEPSEEK_MODEL",
  deepseekThinking: "DEEPSEEK_THINKING",
  deepseekReasoningEffort: "DEEPSEEK_REASONING_EFFORT",
  qwenTextModel: "QWEN_TEXT_MODEL",
  qwenVlModel: "QWEN_VL_MODEL",
  qwenTtsModel: "QWEN_TTS_MODEL",
  qwenTtsVoice: "QWEN_TTS_VOICE",
  qwenTtsInstructions: "QWEN_TTS_INSTRUCTIONS",
  ttsProvider: "TTS_PROVIDER",
  edgeTtsVoice: "EDGE_TTS_VOICE",
  edgeTtsRate: "EDGE_TTS_RATE",
  customTtsBaseUrl: "CUSTOM_TTS_BASE_URL",
  customTtsModel: "CUSTOM_TTS_MODEL",
  customTtsVoice: "CUSTOM_TTS_VOICE",
  customTtsApiKey: "CUSTOM_TTS_API_KEY",
  narrationTemplate: "NARRATION_TEMPLATE",
  narrationLength: "NARRATION_LENGTH",
  narrationCustomPrompt: "NARRATION_CUSTOM_PROMPT",
  visionScriptEnabled: "VISION_SCRIPT_ENABLED",
  visionMinTextLength: "VISION_MIN_TEXT_LENGTH",
};
const secretFields = new Set(["deepseekApiKey", "dashscopeApiKey", "customTtsApiKey"]);
const multilineFields = new Set(["qwenTtsInstructions", "narrationCustomPrompt"]);

export function createAiSettingsStore(directory = process.env.PPT_VIDEO_STUDIO_CONFIG_DIR || path.join(homedir(), ".config", "ppt-video-studio")) {
  const filePath = path.join(directory, "settings.json");
  let current = {};
  let pendingSave = Promise.resolve();

  function activate(settings) {
    current = settings;
    setRuntimeAiSettings(Object.fromEntries(Object.entries(fields).map(([key, envKey]) => [envKey, current[key] || ""])));
  }

  function publicSettings() {
    const { deepseekApiKey, dashscopeApiKey, customTtsApiKey, ...visible } = getAiConfig();
    return {
      ...visible,
      deepseekConfigured: Boolean(deepseekApiKey),
      qwenConfigured: Boolean(dashscopeApiKey),
      customTtsApiKeyConfigured: Boolean(customTtsApiKey),
    };
  }

  async function load() {
    try {
      const parsed = JSON.parse(await fs.readFile(filePath, "utf8"));
      const settings = {};
      for (const key of Object.keys(fields)) {
        if (typeof parsed[key] === "string") settings[key] = parsed[key];
      }
      await fs.chmod(filePath, 0o600);
      activate(settings);
    } catch (error) {
      if (error.code !== "ENOENT") throw new Error("无法读取本机 API 设置，请检查 settings.json 的格式和权限。");
      activate({});
    }
    return publicSettings();
  }

  async function write(patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("设置格式无效。");
    const next = { ...current };
    for (const key of Object.keys(fields)) {
      if (!(key in patch)) continue;
      const isMultiline = multilineFields.has(key);
      if (typeof patch[key] !== "string" || patch[key].length > (isMultiline ? 4000 : 512)) {
        throw new Error("设置内容无效或过长。");
      }
      const value = patch[key].trim();
      if (secretFields.has(key) && !value) continue;
      if (!isMultiline && /[\r\n\0]/u.test(value)) throw new Error("设置不能包含换行。");
      if (isMultiline && /\0/u.test(value)) throw new Error("设置不能包含空字符。");
      next[key] = value;
    }
    if (patch.clearDeepseekKey === true) delete next.deepseekApiKey;
    if (patch.clearQwenKey === true) delete next.dashscopeApiKey;
    if (patch.clearCustomTtsKey === true) delete next.customTtsApiKey;
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const temporaryPath = path.join(directory, `.settings-${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temporaryPath, JSON.stringify(next, null, 2), { mode: 0o600, flag: "wx" });
      await fs.rename(temporaryPath, filePath);
    } finally {
      await fs.unlink(temporaryPath).catch(() => undefined);
    }
    activate(next);
    return publicSettings();
  }

  return {
    load,
    publicSettings,
    save(patch) {
      const result = pendingSave.then(() => write(patch));
      pendingSave = result.catch(() => undefined);
      return result;
    },
  };
}
