import { promises as fs } from "node:fs";
import { getAiConfig, synthesizeSpeechWithQwen } from "../modelApis.mjs";
import { measureAudioDurationSec } from "../ttsPipeline.mjs";

export const QWEN_TTS_PROVIDER_ID = "qwen";

export function resolveQwenCacheMetadata({ voiceProfile = {}, settings = getAiConfig() } = {}) {
  const model = String(settings?.qwenTtsModel || "qwen3-tts-flash").trim();
  const voice = String(voiceProfile?.qwenVoice || settings?.qwenTtsVoice || "Elias").trim();
  const instructions = String(
    voiceProfile?.fixedQwenVoice
      ? settings?.qwenTtsInstructions || ""
      : voiceProfile?.qwenInstructions || settings?.qwenTtsInstructions || "",
  ).trim();

  return {
    provider: QWEN_TTS_PROVIDER_ID,
    model,
    voice,
    instructions,
    extension: ".wav",
  };
}

export function isQwenTtsAvailable(settings = getAiConfig()) {
  return Boolean(String(settings?.dashscopeApiKey || "").trim());
}

export async function synthesizeQwenSentence({
  sentence,
  voiceProfile = {},
  settings = getAiConfig(),
  targetPath,
  ffmpegBin = "",
  fetchImpl = globalThis.fetch,
  synthesizeImpl = synthesizeSpeechWithQwen,
}) {
  if (!isQwenTtsAvailable(settings)) {
    throw new Error("没有配置可用的千问（百炼）API Key，请在 AI 设置中填写或切换至 Edge（免费）语音引擎。");
  }

  const qwenResult = await synthesizeImpl({
    text: sentence,
    voiceProfile,
    config: settings,
  });

  let audioBuffer = null;
  if (qwenResult.audioData) {
    audioBuffer = Buffer.from(qwenResult.audioData, "base64");
  } else if (qwenResult.audioUrl) {
    const audioResponse = await fetchImpl(qwenResult.audioUrl);
    if (!audioResponse.ok) {
      throw new Error(`Qwen 音频下载失败 (${audioResponse.status})`);
    }
    audioBuffer = Buffer.from(await audioResponse.arrayBuffer());
  }

  if (!audioBuffer || audioBuffer.length === 0) {
    throw new Error("Qwen TTS 没有返回可保存的音频数据。");
  }

  await fs.writeFile(targetPath, audioBuffer);
  const durationSec = await measureAudioDurationSec(targetPath, { ffmpegBin });

  return {
    audioPath: targetPath,
    durationMs: Math.max(50, Math.round(durationSec * 1000)),
    provider: QWEN_TTS_PROVIDER_ID,
    voice: qwenResult.voice || voiceProfile?.qwenVoice || settings?.qwenTtsVoice || "",
    wordBoundaries: [],
  };
}

export const qwenTtsProvider = {
  id: QWEN_TTS_PROVIDER_ID,
  label: "千问（阿里云百炼）",
  defaultExtension: ".wav",
  isAvailable: isQwenTtsAvailable,
  resolveCacheMetadata: resolveQwenCacheMetadata,
  synthesizeSentence: synthesizeQwenSentence,
};
