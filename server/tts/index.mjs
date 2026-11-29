import { getAiConfig } from "../modelApis.mjs";
import {
  DEFAULT_TTS_RETRY_DELAYS_MS,
  synthesizeSentenceWithResilience,
} from "../ttsPipeline.mjs";
import {
  edgeTtsProvider,
  EDGE_TTS_PROVIDER_ID,
  EDGE_TTS_VOICES,
  DEFAULT_EDGE_TTS_VOICE,
} from "./edgeProvider.mjs";
import {
  azureTtsProvider,
  AZURE_TTS_PROVIDER_ID,
  AZURE_TTS_VOICES,
  DEFAULT_AZURE_TTS_VOICE,
  isAzureTtsAvailable,
} from "./azureProvider.mjs";
import {
  customTtsProvider,
  CUSTOM_TTS_PROVIDER_ID,
  DEFAULT_CUSTOM_TTS_MODEL,
  DEFAULT_CUSTOM_TTS_VOICE,
} from "./customProvider.mjs";

export {
  EDGE_TTS_PROVIDER_ID,
  AZURE_TTS_PROVIDER_ID,
  CUSTOM_TTS_PROVIDER_ID,
  EDGE_TTS_VOICES,
  AZURE_TTS_VOICES,
  DEFAULT_EDGE_TTS_VOICE,
  DEFAULT_AZURE_TTS_VOICE,
  DEFAULT_CUSTOM_TTS_MODEL,
  DEFAULT_CUSTOM_TTS_VOICE,
  DEFAULT_TTS_RETRY_DELAYS_MS,
  isAzureTtsAvailable,
  synthesizeSentenceWithResilience,
};

export const DEFAULT_TTS_PROVIDER = EDGE_TTS_PROVIDER_ID;

const PROVIDER_REGISTRY = new Map([
  [EDGE_TTS_PROVIDER_ID, edgeTtsProvider],
  [AZURE_TTS_PROVIDER_ID, azureTtsProvider],
  [CUSTOM_TTS_PROVIDER_ID, customTtsProvider],
]);

export function normalizeTtsProviderId(value, fallback = DEFAULT_TTS_PROVIDER) {
  const normalized = String(value || "").trim().toLowerCase();
  if (PROVIDER_REGISTRY.has(normalized)) {
    return normalized;
  }
  return fallback;
}

/**
 * 解析当前默认生效的内置引擎：
 * - 全局设置中 azureKey 与 azureRegion 均非空（且区域合法）→ 自动切换到 azure
 * - 任一为空 → 回落到 edge（免费层）
 */
export function resolveDefaultTtsProviderId(settings = getAiConfig()) {
  return isAzureTtsAvailable(settings) ? AZURE_TTS_PROVIDER_ID : EDGE_TTS_PROVIDER_ID;
}

/**
 * 解析最终生效的语音引擎 ID：
 * - 项目级覆盖为 edge / custom → 直接生效
 * - 项目级覆盖为 azure → 已填 Key+Region 时生效 azure，否则自动回落 edge
 * - 项目级覆盖为旧值 qwen → 归一化落到默认生效引擎（azure 或 edge）
 * - 项目级留空（跟随全局）→ 全局若明确选 custom 则 custom，否则按 Azure 配置状态落到 azure 或 edge
 */
export function resolveEffectiveTtsProviderId(voiceProfile = {}, settings = getAiConfig()) {
  const projectOverride = String(voiceProfile?.ttsProvider || "").trim().toLowerCase();
  if (projectOverride === EDGE_TTS_PROVIDER_ID) {
    return EDGE_TTS_PROVIDER_ID;
  }
  if (projectOverride === CUSTOM_TTS_PROVIDER_ID) {
    return CUSTOM_TTS_PROVIDER_ID;
  }
  if (projectOverride === AZURE_TTS_PROVIDER_ID) {
    return isAzureTtsAvailable(settings) ? AZURE_TTS_PROVIDER_ID : EDGE_TTS_PROVIDER_ID;
  }
  if (projectOverride === "qwen") {
    return resolveDefaultTtsProviderId(settings);
  }

  const globalProvider = String(settings?.ttsProvider || "").trim().toLowerCase();
  if (globalProvider === CUSTOM_TTS_PROVIDER_ID) {
    return CUSTOM_TTS_PROVIDER_ID;
  }
  return resolveDefaultTtsProviderId(settings);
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
 * 对称兜底链：
 * - 生效=edge 时：兜底目标为 [custom]（若配置）
 * - 生效=azure 时：兜底目标为 [edge, custom]（edge 优先，其次 custom）
 * - 生效=custom 时：无自动外网兜底
 */
export function resolveTtsFallbackProviderIds(primaryProviderId, settings = getAiConfig()) {
  const normalized = normalizeTtsProviderId(primaryProviderId, DEFAULT_TTS_PROVIDER);
  const candidates =
    normalized === AZURE_TTS_PROVIDER_ID
      ? [EDGE_TTS_PROVIDER_ID, CUSTOM_TTS_PROVIDER_ID]
      : normalized === EDGE_TTS_PROVIDER_ID
        ? [CUSTOM_TTS_PROVIDER_ID]
        : [];
  return candidates.filter((candidateId) => isTtsProviderAvailable(candidateId, settings));
}

function createSingleProviderLock({ providerId, provider, voiceProfile, settingsSnapshot }) {
  const cacheMeta = Object.freeze({
    ...provider.resolveCacheMetadata({
      voiceProfile,
      settings: settingsSnapshot,
    }),
  });
  const lockedVoice = String(cacheMeta.voice || "");
  const lockedVoiceProfile = Object.freeze({
    ttsProvider: providerId,
    edgeVoice:
      providerId === EDGE_TTS_PROVIDER_ID || providerId === AZURE_TTS_PROVIDER_ID
        ? lockedVoice
        : String(voiceProfile?.edgeVoice || ""),
    azureVoice:
      providerId === EDGE_TTS_PROVIDER_ID || providerId === AZURE_TTS_PROVIDER_ID
        ? lockedVoice
        : String(voiceProfile?.azureVoice || ""),
    customTtsVoice:
      providerId === CUSTOM_TTS_PROVIDER_ID ? lockedVoice : String(voiceProfile?.customTtsVoice || ""),
  });

  return Object.freeze({
    providerId,
    providerLabel: provider.label,
    provider,
    voice: lockedVoice,
    cacheMeta,
    lockedVoiceProfile,
    settingsSnapshot,
  });
}

/**
 * 一轮渲染开始时解析并冻结整轮的生效引擎、锁定音色常量与兜底链。
 * 整轮所有页面和句子共享同一份冻结会话对象，在代码结构上杜绝中途变声或配置漂移。
 */
export function createLockedTtsSession({
  voiceProfile = {},
  settings = getAiConfig(),
  providerOverrides = {},
} = {}) {
  const settingsSnapshot = Object.freeze({ ...(settings || {}) });
  const primaryProviderId = resolveEffectiveTtsProviderId(voiceProfile, settingsSnapshot);
  const primaryProvider = providerOverrides[primaryProviderId] || getTtsProvider(primaryProviderId);
  const primaryLock = createSingleProviderLock({
    providerId: primaryProviderId,
    provider: primaryProvider,
    voiceProfile,
    settingsSnapshot,
  });

  const fallbackIds = resolveTtsFallbackProviderIds(primaryProviderId, settingsSnapshot);
  const fallbackSessions = Object.freeze(
    fallbackIds.map((fallbackId) => {
      const fallbackProvider = providerOverrides[fallbackId] || getTtsProvider(fallbackId);
      return createSingleProviderLock({
        providerId: fallbackId,
        provider: fallbackProvider,
        voiceProfile,
        settingsSnapshot,
      });
    }),
  );

  return Object.freeze({
    ...primaryLock,
    fallbackSessions,
  });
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
