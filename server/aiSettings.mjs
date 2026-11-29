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
  azureKey: "AZURE_SPEECH_KEY",
  azureRegion: "AZURE_SPEECH_REGION",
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
  importScriptMode: "IMPORT_SCRIPT_MODE",
};
const VALID_IMPORT_SCRIPT_MODES = new Set(["ask", "vision", "refine", "manual"]);
const secretFields = new Set(["deepseekApiKey", "dashscopeApiKey", "azureKey", "customTtsApiKey"]);
const multilineFields = new Set(["narrationCustomPrompt"]);

export function createAiSettingsStore(directory = process.env.PPT_VIDEO_STUDIO_CONFIG_DIR || path.join(homedir(), ".config", "ppt-video-studio")) {
  const filePath = path.join(directory, "settings.json");
  let current = {};
  let pendingSave = Promise.resolve();

  function activate(settings) {
    current = settings;
    setRuntimeAiSettings(Object.fromEntries(Object.entries(fields).map(([key, envKey]) => [envKey, current[key] || ""])));
  }

  function publicSettings() {
    const { deepseekApiKey, dashscopeApiKey, azureKey, customTtsApiKey, ...visible } = getAiConfig();
    const azureConfigured = Boolean(azureKey);
    const azureReady = Boolean(azureKey && /^[a-z0-9][a-z0-9-]{1,31}$/u.test(String(visible.azureRegion || "")));
    return {
      ...visible,
      deepseekConfigured: Boolean(deepseekApiKey),
      qwenConfigured: Boolean(dashscopeApiKey),
      azureConfigured,
      azureReady,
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
      if (String(settings.ttsProvider || "").trim().toLowerCase() === "qwen") {
        delete settings.ttsProvider;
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
      if (key === "importScriptMode") {
        const normalizedMode = value.toLowerCase();
        if (normalizedMode && !VALID_IMPORT_SCRIPT_MODES.has(normalizedMode)) {
          throw new Error("导入讲稿默认模式无效，仅支持 ask、vision、refine、manual。");
        }
        next[key] = normalizedMode;
        continue;
      }
      next[key] = value;
    }
    if (String(next.ttsProvider || "").trim().toLowerCase() === "qwen") {
      delete next.ttsProvider;
    }
    if (patch.clearDeepseekKey === true) delete next.deepseekApiKey;
    if (patch.clearQwenKey === true) delete next.dashscopeApiKey;
    if (patch.clearAzureKey === true) delete next.azureKey;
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
