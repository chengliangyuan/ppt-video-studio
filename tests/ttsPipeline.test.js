import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import ffmpegPath from "ffmpeg-static";
import {
  DEFAULT_TTS_RETRY_DELAYS_MS,
  buildMeasuredCaptionTimeline,
  buildSentenceAudioConcatArgs,
  buildSentenceTtsCacheKey,
  measureAudioDurationSec,
  parseFfmpegDurationFromStderr,
  parseWavDurationFromBuffer,
  splitNarrationIntoSentences,
  synthesizeSlideBySentence,
} from "../server/ttsPipeline.mjs";
import { createLockedTtsSession } from "../server/tts/index.mjs";

const execFileAsync = promisify(execFile);

function createSilentWavBuffer(durationSec, sampleRate = 24000, numChannels = 1, bitsPerSample = 16) {
  const bytesPerSample = bitsPerSample / 8;
  const numSamples = Math.round(durationSec * sampleRate);
  const dataSize = numSamples * numChannels * bytesPerSample;
  const byteRate = sampleRate * numChannels * bytesPerSample;
  const blockAlign = numChannels * bytesPerSample;
  const buf = Buffer.alloc(44 + dataSize);

  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

test("buildSentenceTtsCacheKey uses exact sha1(provider|model|voice|instructions|sentence) format", () => {
  const key = buildSentenceTtsCacheKey({
    provider: "edge",
    model: "audio-24khz-48kbitrate-mono-mp3",
    voice: "zh-CN-XiaoxiaoNeural",
    instructions: "rate=+0%",
    sentence: "各位同事，大家好。",
  });

  const expected = createHash("sha1")
    .update("edge|audio-24khz-48kbitrate-mono-mp3|zh-CN-XiaoxiaoNeural|rate=+0%|各位同事，大家好。")
    .digest("hex");

  assert.equal(key, expected);

  const changedSentenceKey = buildSentenceTtsCacheKey({
    provider: "edge",
    model: "audio-24khz-48kbitrate-mono-mp3",
    voice: "zh-CN-XiaoxiaoNeural",
    instructions: "rate=+0%",
    sentence: "各位同事，下午好。",
  });
  assert.notEqual(key, changedSentenceKey);
});

test("splitNarrationIntoSentences reuses studioModel sentence segmentation", () => {
  assert.deepEqual(splitNarrationIntoSentences("第一句。第二句！第三句；第四句？"), [
    "第一句。",
    "第二句！",
    "第三句；",
    "第四句？",
  ]);
});

test("parseWavDurationFromBuffer and parseFfmpegDurationFromStderr measure audio accurately", () => {
  const wav15 = createSilentWavBuffer(1.5, 24000, 1, 16);
  const measured = parseWavDurationFromBuffer(wav15);
  assert.ok(Math.abs(measured - 1.5) < 0.001);

  assert.equal(parseWavDurationFromBuffer(Buffer.from("not wav")), null);
  assert.equal(
    parseFfmpegDurationFromStderr("  Duration: 00:01:05.25, start: 0.000000, bitrate: 128 kb/s"),
    65.25,
  );
  assert.equal(parseFfmpegDurationFromStderr("no duration here"), null);
});

test("buildMeasuredCaptionTimeline computes exact sentence intervals with sentence and slide pauses", () => {
  const timeline = buildMeasuredCaptionTimeline(
    [
      { text: "第一句。", durationSec: 2.0 },
      { text: "第二句。", durationSec: 3.0 },
      { text: "第三句。", durationSec: 1.5 },
    ],
    { sentencePauseMs: 250, slidePauseMs: 450 },
  );

  assert.deepEqual(timeline.captionSegments, [
    { text: "第一句。", startSec: 0, endSec: 2.0 },
    { text: "第二句。", startSec: 2.25, endSec: 5.25 },
    { text: "第三句。", startSec: 5.5, endSec: 7.0 },
  ]);
  assert.equal(timeline.totalDurationSec, 7.45);

  // Pause = 0 disables pauses cleanly
  const noPause = buildMeasuredCaptionTimeline(
    [
      { text: "第一句。", durationSec: 2.0 },
      { text: "第二句。", durationSec: 3.0 },
    ],
    { sentencePauseMs: 0, slidePauseMs: 0 },
  );
  assert.deepEqual(noPause.captionSegments, [
    { text: "第一句。", startSec: 0, endSec: 2.0 },
    { text: "第二句。", startSec: 2.0, endSec: 5.0 },
  ]);
  assert.equal(noPause.totalDurationSec, 5.0);
});

test("buildSentenceAudioConcatArgs constructs apad pause filters and concat cleanly", () => {
  const args = buildSentenceAudioConcatArgs({
    sentencePaths: ["/tmp/s1.wav", "/tmp/s2.wav"],
    sentencePauseMs: 250,
    slidePauseMs: 450,
    outputPath: "/tmp/out.wav",
  });
  const filterIdx = args.indexOf("-filter_complex");
  assert.notEqual(filterIdx, -1);
  const filter = args[filterIdx + 1];
  assert.match(filter, /apad=pad_dur=0\.250\[s0\]/);
  assert.match(filter, /apad=pad_dur=0\.450\[s1\]/);
  assert.match(filter, /\[s0\]\[s1\]concat=n=2:v=0:a=1\[aout\]/);
});

test("synthesizeSlideBySentence caches individual sentences, reuses hits, and measures real WAV/FFmpeg durations", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-tts-pipe-"));
  const cacheDir = path.join(dir, "tts-cache");
  const audioDir = path.join(dir, "generated-audio");
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const synthesizedSentences = [];
  const mockSynth = async (sentence, tempPath) => {
    synthesizedSentences.push(sentence);
    const dur = sentence.includes("第二") ? 0.8 : 0.6;
    await fs.writeFile(tempPath, createSilentWavBuffer(dur));
  };

  // First run: 2 sentences -> 2 synth calls, 0 cache hits
  const asset1 = await synthesizeSlideBySentence({
    slide: { id: "s1", narration: "第一句。第二句。" },
    provider: "edge",
    model: "audio-24khz-48kbitrate-mono-mp3",
    voice: "zh-CN-XiaoxiaoNeural",
    instructions: "rate=+0%",
    ttsCacheDir: cacheDir,
    generatedAudioDir: audioDir,
    ffmpegBin: ffmpegPath,
    sentencePauseMs: 250,
    slidePauseMs: 450,
    synthesizeSentenceToFile: mockSynth,
  });

  assert.equal(synthesizedSentences.length, 2);
  assert.equal(asset1.cacheHits, 0);
  assert.equal(asset1.sentenceCount, 2);
  assert.equal(asset1.captionSegments.length, 2);
  assert.equal(asset1.captionSegments[0].startSec, 0);
  assert.equal(asset1.captionSegments[0].endSec, 0.6);
  assert.equal(asset1.captionSegments[1].startSec, 0.85);
  assert.equal(asset1.captionSegments[1].endSec, 1.65);
  // Total = 0.6 + 0.25 + 0.8 + 0.45 = 2.10s
  assert.ok(Math.abs(asset1.durationSec - 2.1) < 0.08, `Expected ~2.1s, got ${asset1.durationSec}`);

  // Second run editing ONLY sentence 2 -> sentence 1 hits cache!
  const asset2 = await synthesizeSlideBySentence({
    slide: { id: "s1", narration: "第一句。修改后的第二句。" },
    provider: "edge",
    model: "audio-24khz-48kbitrate-mono-mp3",
    voice: "zh-CN-XiaoxiaoNeural",
    instructions: "rate=+0%",
    ttsCacheDir: cacheDir,
    generatedAudioDir: audioDir,
    ffmpegBin: ffmpegPath,
    sentencePauseMs: 250,
    slidePauseMs: 450,
    synthesizeSentenceToFile: mockSynth,
  });

  assert.equal(synthesizedSentences.length, 3);
  assert.equal(asset2.cacheHits, 1);

  // Verify non-WAV fallback duration measurement using ffmpeg -i
  const m4aPath = path.join(dir, "sample.m4a");
  await execFileAsync(ffmpegPath, [
    "-y",
    "-f",
    "lavfi",
    "-i",
    "anullsrc=r=44100:cl=mono",
    "-t",
    "1.2",
    "-c:a",
    "aac",
    m4aPath,
  ]);
  const m4aDur = await measureAudioDurationSec(m4aPath, { ffmpegBin: ffmpegPath });
  assert.ok(Math.abs(m4aDur - 1.2) < 0.15, `Expected ~1.2s, got ${m4aDur}`);
});

test("synthesizeSlideBySentence retries failed sentences with 1s/3s/8s exponential backoff and logs retries", async (t) => {
  assert.deepEqual([...DEFAULT_TTS_RETRY_DELAYS_MS], [1000, 3000, 8000]);

  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-tts-retry-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  let calls = 0;
  const sleepCalls = [];
  const logs = [];
  const flakyEdge = {
    id: "edge",
    label: "Edge（免费）",
    defaultExtension: ".wav",
    isAvailable: () => true,
    resolveCacheMetadata: () => ({
      provider: "edge",
      model: "edge-test",
      voice: "zh-CN-XiaoxiaoNeural",
      instructions: "rate=+0%",
      extension: ".wav",
    }),
    synthesizeSentence: async ({ targetPath }) => {
      calls += 1;
      if (calls <= 2) {
        throw new Error("语音合成（Edge TTS）失败（连接超时）");
      }
      await fs.writeFile(targetPath, createSilentWavBuffer(0.5));
      return { audioPath: targetPath, durationMs: 500, provider: "edge", voice: "zh-CN-XiaoxiaoNeural", wordBoundaries: [] };
    },
  };

  // Single-sentence audition path also runs through retry logic
  const session = createLockedTtsSession({
    voiceProfile: { ttsProvider: "edge", edgeVoice: "zh-CN-XiaoxiaoNeural" },
    settings: {},
    providerOverrides: { edge: flakyEdge },
  });

  const asset = await synthesizeSlideBySentence({
    slide: { id: "audition-1", narration: "单句试听重试验证。" },
    lockedSession: session,
    ttsCacheDir: path.join(dir, "cache"),
    generatedAudioDir: path.join(dir, "audio"),
    ffmpegBin: ffmpegPath,
    sleepImpl: async (ms) => {
      sleepCalls.push(ms);
    },
    onLog: (entry) => logs.push(entry),
  });

  assert.equal(calls, 3);
  assert.deepEqual(sleepCalls, [1000, 3000]);
  assert.equal(logs.length, 2);
  assert.equal(logs[0].type, "retry");
  assert.match(logs[0].message, /第 1 句.*第 1\/3 次重试/);
  assert.match(logs[1].message, /第 1 句.*第 2\/3 次重试/);
  assert.equal(asset.sentenceCount, 1);
});

test("Edge TTS falls back to custom after 3 retries when configured, and fails with clean Chinese error when unconfigured", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-tts-fallback-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const sleepCalls = [];
  const edgeAttempts = [];
  const customAttempts = [];
  const fallbackEvents = [];

  const failingEdgeOnSentence2 = {
    id: "edge",
    label: "Edge（免费）",
    defaultExtension: ".wav",
    isAvailable: () => true,
    resolveCacheMetadata: () => ({
      provider: "edge",
      model: "edge-test",
      voice: "zh-CN-XiaoxiaoNeural",
      instructions: "rate=+0%",
      extension: ".wav",
    }),
    synthesizeSentence: async ({ sentence, targetPath }) => {
      edgeAttempts.push(sentence);
      if (sentence.includes("第二句")) {
        throw new Error("connect ETIMEDOUT 1.2.3.4:443\n    at TCPConnectWrap.afterConnect (node:net:1600:16)");
      }
      await fs.writeFile(targetPath, createSilentWavBuffer(0.5));
      return { audioPath: targetPath, durationMs: 500, provider: "edge", voice: "zh-CN-XiaoxiaoNeural", wordBoundaries: [] };
    },
  };

  const mockCustom = {
    id: "custom",
    label: "自定义（OpenAI 兼容）",
    defaultExtension: ".wav",
    isAvailable: () => true,
    resolveCacheMetadata: () => ({
      provider: "custom",
      model: "http://127.0.0.1:8880::kokoro",
      voice: "zf_xiaoxiao",
      instructions: "",
      extension: ".wav",
    }),
    synthesizeSentence: async ({ sentence, targetPath }) => {
      customAttempts.push(sentence);
      await fs.writeFile(targetPath, createSilentWavBuffer(0.6));
      return { audioPath: targetPath, durationMs: 600, provider: "custom", voice: "zf_xiaoxiao", wordBoundaries: [] };
    },
  };

  // Case 1: Custom configured -> Edge retries 3 times on sentence 2, then falls back to custom
  const sessionWithCustom = createLockedTtsSession({
    voiceProfile: { ttsProvider: "edge", edgeVoice: "zh-CN-XiaoxiaoNeural" },
    settings: { customTtsBaseUrl: "http://127.0.0.1:8880", customTtsVoice: "zf_xiaoxiao" },
    providerOverrides: { edge: failingEdgeOnSentence2, custom: mockCustom },
  });

  const asset = await synthesizeSlideBySentence({
    slide: { id: "s-fb", narration: "第一句正常。第二句触发兜底。" },
    lockedSession: sessionWithCustom,
    ttsCacheDir: path.join(dir, "cache-1"),
    generatedAudioDir: path.join(dir, "audio-1"),
    ffmpegBin: ffmpegPath,
    sleepImpl: async (ms) => sleepCalls.push(ms),
    onFallback: (evt) => fallbackEvents.push(evt),
  });

  assert.deepEqual(sleepCalls, [1000, 3000, 8000]);
  assert.equal(edgeAttempts.filter((s) => s.includes("第二句")).length, 4); // 1 initial + 3 retries
  assert.deepEqual(customAttempts, ["第二句触发兜底。"]);
  assert.equal(fallbackEvents.length, 1);
  assert.equal(fallbackEvents[0].fromProviderId, "edge");
  assert.equal(fallbackEvents[0].toProviderId, "custom");
  assert.equal(asset.fallbackEvents.length, 1);

  // Case 2: No custom configured -> fails with clean Chinese error including "语音合成（Edge TTS）失败" & sentence number, no stack trace
  const sessionNoCustom = createLockedTtsSession({
    voiceProfile: { ttsProvider: "edge", edgeVoice: "zh-CN-XiaoxiaoNeural" },
    settings: { customTtsBaseUrl: "" },
    providerOverrides: { edge: failingEdgeOnSentence2 },
  });

  await assert.rejects(
    synthesizeSlideBySentence({
      slide: { id: "s-fail", narration: "第一句正常。第二句必然失败。" },
      lockedSession: sessionNoCustom,
      ttsCacheDir: path.join(dir, "cache-2"),
      generatedAudioDir: path.join(dir, "audio-2"),
      ffmpegBin: ffmpegPath,
      sleepImpl: async () => {},
    }),
    (error) => {
      assert.match(error.message, /语音合成（Edge TTS）失败/);
      assert.match(error.message, /第 2 句/);
      assert.doesNotMatch(error.message, /TCPConnectWrap|node:net|at\s+\w+/);
      return true;
    },
  );
});

test("Azure TTS retries 3 times and falls back symmetrically to Edge free tier", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-tts-azure-fb-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  let azureCalls = 0;
  let edgeCalls = 0;
  const sleepCalls = [];
  const fallbackEvents = [];

  const failingAzure = {
    id: "azure",
    label: "Azure Speech（微软官方）",
    defaultExtension: ".wav",
    isAvailable: () => true,
    resolveCacheMetadata: () => ({
      provider: "azure",
      model: "eastasia::mp3",
      voice: "zh-CN-YunyangNeural",
      instructions: "rate=+0%",
      extension: ".wav",
    }),
    synthesizeSentence: async () => {
      azureCalls += 1;
      throw new Error("Azure Speech 触发限流（429）");
    },
  };

  const healthyEdge = {
    id: "edge",
    label: "Edge（免费）",
    defaultExtension: ".wav",
    isAvailable: () => true,
    resolveCacheMetadata: ({ voiceProfile }) => ({
      provider: "edge",
      model: "edge-mp3",
      voice: voiceProfile?.edgeVoice || "zh-CN-XiaoxiaoNeural",
      instructions: "rate=+0%",
      extension: ".wav",
    }),
    synthesizeSentence: async ({ voiceProfile, targetPath }) => {
      edgeCalls += 1;
      assert.equal(voiceProfile.edgeVoice, "zh-CN-YunyangNeural"); // preserves same voice name!
      await fs.writeFile(targetPath, createSilentWavBuffer(0.5));
      return { audioPath: targetPath, durationMs: 500, provider: "edge", voice: voiceProfile.edgeVoice, wordBoundaries: [] };
    },
  };

  const session = createLockedTtsSession({
    voiceProfile: { edgeVoice: "zh-CN-YunyangNeural" },
    settings: { azureKey: "az-key", azureRegion: "eastasia" },
    providerOverrides: { azure: failingAzure, edge: healthyEdge },
  });
  assert.equal(session.providerId, "azure");
  assert.equal(session.fallbackSessions[0].providerId, "edge");
  assert.equal(session.fallbackSessions[0].voice, "zh-CN-YunyangNeural");

  const asset = await synthesizeSlideBySentence({
    slide: { id: "s-az-fb", narration: "Azure 失败时自动回落 Edge 免费。" },
    lockedSession: session,
    ttsCacheDir: path.join(dir, "cache"),
    generatedAudioDir: path.join(dir, "audio"),
    ffmpegBin: ffmpegPath,
    sleepImpl: async (ms) => sleepCalls.push(ms),
    onFallback: (evt) => fallbackEvents.push(evt),
  });

  assert.equal(azureCalls, 4); // 1 initial + 3 retries
  assert.equal(edgeCalls, 1);
  assert.deepEqual(sleepCalls, [1000, 3000, 8000]);
  assert.equal(fallbackEvents.length, 1);
  assert.equal(fallbackEvents[0].fromProviderId, "azure");
  assert.equal(fallbackEvents[0].toProviderId, "edge");
  assert.equal(asset.sentenceCount, 1);
});

test("Voice locking freezes effective voice at render start so mid-run mutations cannot change voice", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-tts-lock-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const mutableVoiceProfile = { ttsProvider: "edge", edgeVoice: "zh-CN-YunyangNeural" };
  const mutableSettings = { edgeTtsVoice: "zh-CN-XiaoxiaoNeural" };
  const observedVoices = [];

  const spyEdge = {
    id: "edge",
    label: "Edge（免费）",
    defaultExtension: ".wav",
    isAvailable: () => true,
    resolveCacheMetadata: ({ voiceProfile, settings }) => ({
      provider: "edge",
      model: "edge-mp3",
      voice: voiceProfile?.edgeVoice || settings?.edgeTtsVoice || "zh-CN-XiaoxiaoNeural",
      instructions: "rate=+0%",
      extension: ".wav",
    }),
    synthesizeSentence: async ({ voiceProfile, settings, targetPath }) => {
      observedVoices.push({
        profileVoice: voiceProfile.edgeVoice,
        settingsVoice: settings.edgeTtsVoice,
      });
      // Attempt to mutate external profile/settings mid-round
      mutableVoiceProfile.edgeVoice = "zh-CN-XiaoyiNeural";
      mutableSettings.edgeTtsVoice = "zh-CN-YunjianNeural";
      await fs.writeFile(targetPath, createSilentWavBuffer(0.4));
      return { audioPath: targetPath, durationMs: 400, provider: "edge", voice: voiceProfile.edgeVoice, wordBoundaries: [] };
    },
  };

  const lockedSession = createLockedTtsSession({
    voiceProfile: mutableVoiceProfile,
    settings: mutableSettings,
    providerOverrides: { edge: spyEdge },
  });
  assert.equal(Object.isFrozen(lockedSession), true);
  assert.equal(Object.isFrozen(lockedSession.lockedVoiceProfile), true);
  assert.equal(lockedSession.voice, "zh-CN-YunyangNeural");

  await synthesizeSlideBySentence({
    slide: { id: "s-lock", narration: "第一句。第二句。第三句。" },
    lockedSession,
    ttsCacheDir: path.join(dir, "cache"),
    generatedAudioDir: path.join(dir, "audio"),
    ffmpegBin: ffmpegPath,
  });

  assert.equal(observedVoices.length, 3);
  assert.deepEqual(
    observedVoices.map((v) => v.profileVoice),
    ["zh-CN-YunyangNeural", "zh-CN-YunyangNeural", "zh-CN-YunyangNeural"],
  );
  assert.deepEqual(
    observedVoices.map((v) => v.settingsVoice),
    ["zh-CN-XiaoxiaoNeural", "zh-CN-XiaoxiaoNeural", "zh-CN-XiaoxiaoNeural"],
  );
});
