import { getAiConfig } from "../modelApis.mjs";
import { qwenTtsProvider, QWEN_TTS_PROVIDER_ID } from "./qwenProvider.mjs";
import { edgeTtsProvider, EDGE_TTS_PROVIDER_ID, EDGE_TTS_VOICES, DEFAULT_EDGE_TTS_VOICE } from "./edgeProvider.mjs";
import {
  customTtsProvider,
  CUSTOM_TTS_PROVIDER_ID,
  DEFAULT_CUSTOM_TTS_MODEL,
  DEFAULT_CUSTOM_TTS_VOICE,
} from "./customProvider.mjs";

export {
  QWEN_TTS_PROVIDER_ID,
  EDGE_TTS_PROVIDER_ID,
  CUSTOM_TTS_PROVIDER_ID,
  EDGE_TTS_VOICES,
  DEFAULT_EDGE_TTS_VOICE,
  DEFAULT_CUSTOM_TTS_MODEL,
  DEFAULT_CUSTOM_TTS_VOICE,
};

export const DEFAULT_TTS_PROVIDER = QWEN_TTS_PROVIDER_ID;

const PROVIDER_REGISTRY = new Map([
  [QWEN_TTS_PROVIDER_ID, qwenTtsProvider],
  [EDGE_TTS_PROVIDER_ID, edgeTtsProvider],
  [CUSTOM_TTS_PROVIDER_ID, customTtsProvider],
]);

export function normalizeTtsProviderId(value, fallback = DEFAULT_TTS_PROVIDER) {
  const normalized = String(value || "").trim().toLowerCase();
  if (PROVIDER_REGISTRY.has(normalized)) {
    return normalized;
  }
  return fallback;
}

export function resolveEffectiveTtsProviderId(voiceProfile = {}, settings = getAiConfig()) {
  const projectOverride = String(voiceProfile?.ttsProvider || "").trim().toLowerCase();
  if (projectOverride && PROVIDER_REGISTRY.has(projectOverride)) {
    return projectOverride;
  }
  return normalizeTtsProviderId(settings?.ttsProvider, DEFAULT_TTS_PROVIDER);
}

export function getTtsProvider(providerId) {
  const normalized = normalizeTtsProviderId(providerId, "");
  const provider = PROVIDER_REGISTRY.get(normalized);
  if (!provider) {
    throw new Error(`未知的 TTS 语音引擎：${providerId}`);
  }
  return provider;
}

export function listTtsProviders() {
  return Array.from(PROVIDER_REGISTRY.values());
}

export function isTtsProviderAvailable(providerId, settings = getAiConfig()) {
  const provider = PROVIDER_REGISTRY.get(normalizeTtsProviderId(providerId, ""));
  if (!provider) {
    return false;
  }
  return Boolean(provider.isAvailable(settings));
}

export function resolveTtsAvailability(voiceProfile = {}, settings = getAiConfig()) {
  const providerId = resolveEffectiveTtsProviderId(voiceProfile, settings);
  const provider = getTtsProvider(providerId);
  return {
    providerId,
    providerLabel: provider.label,
    available: Boolean(provider.isAvailable(settings)),
  };
}

/**
 * 统一逐句 TTS 合成接口：
 * synthesizeSentence({ sentence, voiceProfile, settings, targetPath, ... }) -> { audioPath, durationMs, ... }
 */
export async function synthesizeSentence({
  sentence,
  voiceProfile = {},
  settings = getAiConfig(),
  provider: explicitProvider = "",
  targetPath,
  ffmpegBin = "",
  ...extraOptions
}) {
  const providerId = explicitProvider
    ? normalizeTtsProviderId(explicitProvider)
    : resolveEffectiveTtsProviderId(voiceProfile, settings);
  const provider = getTtsProvider(providerId);
  return provider.synthesizeSentence({
    sentence,
    voiceProfile,
    settings,
    targetPath,
    ffmpegBin,
    ...extraOptions,
  });
}
