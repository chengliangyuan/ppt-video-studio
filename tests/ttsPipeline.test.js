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
  buildMeasuredCaptionTimeline,
  buildSentenceAudioConcatArgs,
  buildSentenceTtsCacheKey,
  measureAudioDurationSec,
  parseFfmpegDurationFromStderr,
  parseWavDurationFromBuffer,
  splitNarrationIntoSentences,
  synthesizeSlideBySentence,
} from "../server/ttsPipeline.mjs";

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
    provider: "qwen",
    model: "qwen3-tts-flash",
    voice: "Elias",
    instructions: "稳重讲解",
    sentence: "各位同事，大家好。",
  });

  const expected = createHash("sha1")
    .update("qwen|qwen3-tts-flash|Elias|稳重讲解|各位同事，大家好。")
    .digest("hex");

  assert.equal(key, expected);

  const changedSentenceKey = buildSentenceTtsCacheKey({
    provider: "qwen",
    model: "qwen3-tts-flash",
    voice: "Elias",
    instructions: "稳重讲解",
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
    provider: "qwen",
    model: "qwen3-tts-flash",
    voice: "Elias",
    instructions: "自然",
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
    provider: "qwen",
    model: "qwen3-tts-flash",
    voice: "Elias",
    instructions: "自然",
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
