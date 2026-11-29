import { promises as fs } from "node:fs";
import { measureAudioDurationSec } from "../ttsPipeline.mjs";
import {
  DEFAULT_EDGE_TTS_RATE,
  DEFAULT_EDGE_TTS_VOICE,
  EDGE_TTS_OUTPUT_FORMAT,
  EDGE_TTS_VOICES,
  escapeSsmlXml,
  normalizeEdgeRate,
} from "./edgeProvider.mjs";

export const AZURE_TTS_PROVIDER_ID = "azure";
export const AZURE_TTS_OUTPUT_FORMAT = EDGE_TTS_OUTPUT_FORMAT;
export const DEFAULT_AZURE_TTS_VOICE = DEFAULT_EDGE_TTS_VOICE;
export const DEFAULT_AZURE_TTS_RATE = DEFAULT_EDGE_TTS_RATE;
export const DEFAULT_AZURE_TTS_TIMEOUT_MS = 30000;
export const AZURE_TTS_VOICES = EDGE_TTS_VOICES;

export function normalizeAzureRegion(region) {
  return String(region || "").trim().toLowerCase();
}

export function isValidAzureRegion(region) {
  const normalized = normalizeAzureRegion(region);
  return /^[a-z0-9][a-z0-9-]{1,31}$/u.test(normalized);
}

export function resolveAzureKey(settings = {}) {
  return String(settings?.azureKey || "").trim();
}

export function resolveAzureRegion(settings = {}) {
  return normalizeAzureRegion(settings?.azureRegion);
}

export function isAzureTtsAvailable(settings = {}) {
  const key = resolveAzureKey(settings);
  const region = resolveAzureRegion(settings);
  return Boolean(key && isValidAzureRegion(region));
}

export function buildAzureTtsEndpoint(region) {
  const normalized = normalizeAzureRegion(region);
  if (!normalized) {
    throw new Error("未配置 Azure Speech 区域（Region），请在「API 设置」中填写（如 eastasia）。");
  }
  if (!isValidAzureRegion(normalized)) {
    throw new Error(`Azure Speech 区域格式无效（${normalized}），请填写有效的微软区域代码（如 eastasia、eastus）。`);
  }
  return `https://${normalized}.tts.speech.microsoft.com/cognitiveservices/v1`;
}

export function resolveAzureVoiceName(voiceProfile = {}, settings = {}) {
  const candidate = String(
    voiceProfile?.azureVoice || voiceProfile?.edgeVoice || settings?.edgeTtsVoice || "",
  ).trim();
  return candidate || DEFAULT_AZURE_TTS_VOICE;
}

export function buildAzureSsml({
  voice = DEFAULT_AZURE_TTS_VOICE,
  rate = DEFAULT_AZURE_TTS_RATE,
  text = "",
} = {}) {
  const localeMatch = String(voice || "").match(/^([a-z]{2}-[A-Z]{2})-/u);
  const lang = localeMatch ? localeMatch[1] : "zh-CN";
  const escapedText = escapeSsmlXml(text);
  const safeRate = normalizeEdgeRate(rate);
  return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'><voice name='${escapeSsmlXml(voice)}'><prosody rate='${escapeSsmlXml(safeRate)}'>${escapedText}</prosody></voice></speak>`;
}

export function buildAzureTtsRequest({
  sentence,
  voiceProfile = {},
  settings = {},
  voice: explicitVoice = "",
  rate: explicitRate = "",
} = {}) {
  const key = resolveAzureKey(settings);
  const region = resolveAzureRegion(settings);
  if (!key || !region) {
    throw new Error("未配置 Azure Speech Key 或区域，请在「API 设置」中完善配置。");
  }

  const endpoint = buildAzureTtsEndpoint(region);
  const voice = String(explicitVoice || "").trim() || resolveAzureVoiceName(voiceProfile, settings);
  const rate = normalizeEdgeRate(explicitRate || settings?.edgeTtsRate || DEFAULT_AZURE_TTS_RATE);
  const ssml = buildAzureSsml({
    voice,
    rate,
    text: String(sentence || "").trim(),
  });

  const headers = {
    "Ocp-Apim-Subscription-Key": key,
    "Content-Type": "application/ssml+xml",
    "X-Microsoft-OutputFormat": AZURE_TTS_OUTPUT_FORMAT,
    "User-Agent": "ppt-video-studio",
  };

  return {
    endpoint,
    region,
    voice,
    rate,
    headers,
    body: ssml,
    outputFormat: AZURE_TTS_OUTPUT_FORMAT,
  };
}

export function formatAzureHttpError(status, detail = "") {
  const code = Number(status) || 0;
  const cleanDetail = String(detail || "").replace(/\s+/g, " ").trim().slice(0, 160);
  if (code === 401) {
    return "Azure Speech 认证失败（401）：API Key 无效或与所选区域不匹配，请检查「API 设置」中的 Azure Speech Key 和区域。";
  }
  if (code === 403) {
    return "Azure Speech 访问被拒绝（403）：密钥权限不足、订阅已停用或免费额度已用尽，请检查 Azure 账户状态。";
  }
  if (code === 429) {
    return "Azure Speech 触发限流（429）：请求过于频繁或超出配额，请稍后重试。";
  }
  if (code === 400) {
    return `Azure Speech 请求参数无效（400）${cleanDetail ? `：${cleanDetail}` : ""}，请检查音色名称或文本内容。`;
  }
  return `Azure Speech 服务返回错误（${code || "未知状态"}）${cleanDetail ? `：${cleanDetail}` : ""}。`;
}

export function resolveAzureCacheMetadata({ voiceProfile = {}, settings = {} } = {}) {
  const voice = resolveAzureVoiceName(voiceProfile, settings);
  const rate = normalizeEdgeRate(settings?.edgeTtsRate || DEFAULT_AZURE_TTS_RATE);
  const region = resolveAzureRegion(settings);
  return {
    provider: AZURE_TTS_PROVIDER_ID,
    model: `${region || "azure"}::${AZURE_TTS_OUTPUT_FORMAT}`,
    voice,
    instructions: `rate=${rate}`,
    extension: ".mp3",
  };
}

export async function synthesizeAzureAudioBuffer({
  sentence,
  voiceProfile = {},
  settings = {},
  voice = "",
  rate = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_AZURE_TTS_TIMEOUT_MS,
} = {}) {
  const cleanText = String(sentence || "").trim();
  if (!cleanText) {
    throw new Error("Azure Speech 收到空文本，无法合成语音。");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("当前运行环境缺少可用的 HTTP 客户端（fetch），无法调用 Azure Speech。");
  }

  const req = buildAzureTtsRequest({
    sentence: cleanText,
    voiceProfile,
    settings,
    voice,
    rate,
  });

  let response;
  try {
    response = await fetchImpl(req.endpoint, {
      method: "POST",
      headers: req.headers,
      body: req.body,
      signal:
        typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(timeoutMs)
          : undefined,
    });
  } catch (error) {
    const rawDetail = error instanceof Error ? error.message : String(error || "网络异常");
    const wrapped = new Error(`Azure Speech 网络请求失败或超时（${rawDetail}），请检查服务器网络连通性及区域配置。`);
    wrapped.cause = error;
    throw wrapped;
  }

  if (!response.ok) {
    let detail = "";
    try {
      detail = (await response.text()).slice(0, 300);
    } catch {
      // ignore body read error
    }
    const err = new Error(formatAzureHttpError(response.status, detail));
    err.statusCode = response.status;
    throw err;
  }

  const audioBuffer = Buffer.from(await response.arrayBuffer());
  if (audioBuffer.length === 0) {
    throw new Error("Azure Speech 服务返回了空音频数据。");
  }

  return {
    audioBuffer,
    voice: req.voice,
    region: req.region,
    outputFormat: req.outputFormat,
  };
}

export async function synthesizeAzureSentence({
  sentence,
  voiceProfile = {},
  settings = {},
  targetPath,
  ffmpegBin = "",
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_AZURE_TTS_TIMEOUT_MS,
} = {}) {
  const result = await synthesizeAzureAudioBuffer({
    sentence,
    voiceProfile,
    settings,
    fetchImpl,
    timeoutMs,
  });

  await fs.writeFile(targetPath, result.audioBuffer);
  const durationSec = await measureAudioDurationSec(targetPath, { ffmpegBin });

  return {
    audioPath: targetPath,
    durationMs: Math.max(50, Math.round(durationSec * 1000)),
    provider: AZURE_TTS_PROVIDER_ID,
    voice: result.voice,
    wordBoundaries: [],
  };
}

export const azureTtsProvider = {
  id: AZURE_TTS_PROVIDER_ID,
  label: "Azure Speech（微软官方）",
  defaultExtension: ".mp3",
  voices: AZURE_TTS_VOICES,
  isAvailable: isAzureTtsAvailable,
  resolveCacheMetadata: resolveAzureCacheMetadata,
  synthesizeSentence: synthesizeAzureSentence,
};
