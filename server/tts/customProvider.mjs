import { promises as fs } from "node:fs";
import { measureAudioDurationSec } from "../ttsPipeline.mjs";

export const CUSTOM_TTS_PROVIDER_ID = "custom";
export const DEFAULT_CUSTOM_TTS_MODEL = "kokoro";
export const DEFAULT_CUSTOM_TTS_VOICE = "zf_xiaoxiao";
export const DEFAULT_CUSTOM_TTS_FORMAT = "mp3";
export const DEFAULT_CUSTOM_TTS_TIMEOUT_MS = 120000;

export function buildCustomTtsEndpoint(baseUrl) {
  const raw = String(baseUrl || "").trim();
  if (!raw) {
    throw new Error("自定义 TTS 未配置接口地址（Base URL），请在「API 设置」中填写。");
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`自定义 TTS 接口地址无效：${raw}`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("自定义 TTS 接口地址仅支持 http:// 或 https:// 协议。");
  }

  const trimmedPath = parsed.pathname.replace(/\/+$/u, "");
  if (trimmedPath.endsWith("/audio/speech")) {
    parsed.pathname = trimmedPath;
  } else if (trimmedPath.endsWith("/v1")) {
    parsed.pathname = `${trimmedPath}/audio/speech`;
  } else {
    parsed.pathname = `${trimmedPath}/v1/audio/speech`;
  }
  return parsed.toString();
}

export function buildCustomTtsRequest({ sentence, voiceProfile = {}, settings = {} } = {}) {
  const endpoint = buildCustomTtsEndpoint(settings?.customTtsBaseUrl);
  const model = String(settings?.customTtsModel || DEFAULT_CUSTOM_TTS_MODEL).trim() || DEFAULT_CUSTOM_TTS_MODEL;
  const voice =
    String(voiceProfile?.customTtsVoice || settings?.customTtsVoice || DEFAULT_CUSTOM_TTS_VOICE).trim() ||
    DEFAULT_CUSTOM_TTS_VOICE;
  const apiKey = String(settings?.customTtsApiKey || "").trim();

  const headers = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }

  const body = {
    model,
    input: String(sentence || "").trim(),
    voice,
    response_format: DEFAULT_CUSTOM_TTS_FORMAT,
  };

  return {
    endpoint,
    headers,
    body,
    model,
    voice,
  };
}

export function resolveCustomCacheMetadata({ voiceProfile = {}, settings = {} } = {}) {
  const baseUrl = String(settings?.customTtsBaseUrl || "").trim().replace(/\/+$/u, "");
  const model = String(settings?.customTtsModel || DEFAULT_CUSTOM_TTS_MODEL).trim() || DEFAULT_CUSTOM_TTS_MODEL;
  const voice =
    String(voiceProfile?.customTtsVoice || settings?.customTtsVoice || DEFAULT_CUSTOM_TTS_VOICE).trim() ||
    DEFAULT_CUSTOM_TTS_VOICE;

  return {
    provider: CUSTOM_TTS_PROVIDER_ID,
    model: `${baseUrl}::${model}`,
    voice,
    instructions: "",
    extension: ".mp3",
  };
}

export function isCustomTtsAvailable(settings = {}) {
  const raw = String(settings?.customTtsBaseUrl || "").trim();
  if (!raw) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export async function synthesizeCustomSentence({
  sentence,
  voiceProfile = {},
  settings = {},
  targetPath,
  ffmpegBin = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_CUSTOM_TTS_TIMEOUT_MS,
} = {}) {
  const cleanSentence = String(sentence || "").trim();
  if (!cleanSentence) {
    throw new Error("自定义 TTS 收到空文本，无法合成语音。");
  }

  const req = buildCustomTtsRequest({
    sentence: cleanSentence,
    voiceProfile,
    settings,
  });

  let response;
  try {
    response = await fetchImpl(req.endpoint, {
      method: "POST",
      headers: req.headers,
      body: JSON.stringify(req.body),
      signal:
        typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(timeoutMs)
          : undefined,
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error || "网络异常");
    throw new Error(`自定义 TTS 请求失败（${req.endpoint}）：${detail}。请检查服务是否启动，或切换为 Edge / Azure 语音引擎。`);
  }

  if (!response.ok) {
    let errorMessage = "";
    try {
      const contentType = String(response.headers?.get?.("content-type") || "");
      if (contentType.includes("application/json")) {
        const errJson = await response.json();
        errorMessage = errJson?.error?.message || errJson?.detail || errJson?.message || "";
      } else {
        errorMessage = (await response.text()).slice(0, 300);
      }
    } catch {
      // ignore body read error
    }
    throw new Error(
      `自定义 TTS 服务返回错误 (${response.status})${errorMessage ? `：${errorMessage}` : ""}。请检查自定义端点配置或切换其他语音引擎。`,
    );
  }

  const audioBuffer = Buffer.from(await response.arrayBuffer());
  if (audioBuffer.length === 0) {
    throw new Error("自定义 TTS 服务返回了空音频数据。");
  }

  await fs.writeFile(targetPath, audioBuffer);
  const durationSec = await measureAudioDurationSec(targetPath, { ffmpegBin });

  return {
    audioPath: targetPath,
    durationMs: Math.max(50, Math.round(durationSec * 1000)),
    provider: CUSTOM_TTS_PROVIDER_ID,
    voice: req.voice,
    wordBoundaries: [],
  };
}

export const customTtsProvider = {
  id: CUSTOM_TTS_PROVIDER_ID,
  label: "自定义（OpenAI 兼容）",
  defaultExtension: ".mp3",
  isAvailable: isCustomTtsAvailable,
  resolveCacheMetadata: resolveCustomCacheMetadata,
  synthesizeSentence: synthesizeCustomSentence,
};
