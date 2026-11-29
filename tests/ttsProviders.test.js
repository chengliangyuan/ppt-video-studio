import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import ffmpegPath from "ffmpeg-static";
import WsWebSocket, { WebSocketServer } from "ws";
import {
  AZURE_TTS_PROVIDER_ID,
  CUSTOM_TTS_PROVIDER_ID,
  DEFAULT_TTS_PROVIDER,
  EDGE_TTS_PROVIDER_ID,
  EDGE_TTS_VOICES,
  getTtsProvider,
  isAzureTtsAvailable,
  listTtsProviders,
  normalizeTtsProviderId,
  resolveDefaultTtsProviderId,
  resolveEffectiveTtsProviderId,
  resolveTtsAvailability,
  resolveTtsFallbackProviderIds,
  synthesizeSentence,
} from "../server/tts/index.mjs";
import {
  buildEdgeSpeechConfigMessage,
  buildEdgeSsmlMessage,
  buildEdgeTtsWsUrl,
  generateSecMsGec,
  normalizeEdgeWsMessage,
  parseEdgeWordBoundaries,
  synthesizeEdgeAudioBuffer,
  synthesizeEdgeSentence,
} from "../server/tts/edgeProvider.mjs";
import {
  buildAzureSsml,
  buildAzureTtsEndpoint,
  buildAzureTtsRequest,
  resolveAzureVoiceName,
  synthesizeAzureAudioBuffer,
  synthesizeAzureSentence,
} from "../server/tts/azureProvider.mjs";
import {
  buildCustomTtsEndpoint,
  buildCustomTtsRequest,
  synthesizeCustomSentence,
} from "../server/tts/customProvider.mjs";
import { buildSentenceTtsCacheKey, synthesizeSlideBySentence } from "../server/ttsPipeline.mjs";
import { AZURE_SPEECH_SETTINGS_DESCRIPTION } from "../src/apiSettings.js";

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

function buildEdgeBinaryAudioFrame(audioPayload) {
  const header = Buffer.from("X-RequestId:abc123\r\nContent-Type:audio/mpeg\r\nPath:audio\r\n", "utf8");
  const prefix = Buffer.alloc(2);
  prefix.writeUInt16BE(header.length, 0);
  return Buffer.concat([prefix, header, audioPayload]);
}

function createMockWebSocketClass(behavior) {
  const sentMessages = [];
  const openedUrls = [];
  const openedOptions = [];

  class MockWebSocket {
    constructor(url, options) {
      this.url = url;
      this.options = options;
      this.readyState = 0;
      this.binaryType = "blob";
      this._listeners = new Map();
      openedUrls.push(url);
      openedOptions.push(options);

      queueMicrotask(() => {
        behavior.onConstruct?.(this);
      });
    }

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) {
        this._listeners.set(type, []);
      }
      this._listeners.get(type).push(fn);
    }

    emit(type, event) {
      for (const fn of this._listeners.get(type) || []) {
        fn(event);
      }
    }

    send(message) {
      this._sent = (this._sent || 0) + 1;
      sentMessages.push(message);
      behavior.onSend?.(this, message, this._sent);
    }

    close() {
      this.readyState = 3;
    }
  }

  return { MockWebSocket, sentMessages, openedUrls, openedOptions };
}

test("TTS provider defaults to edge, removes qwen, activates azure when key+region configured, and normalizes legacy qwen", () => {
  assert.equal(DEFAULT_TTS_PROVIDER, EDGE_TTS_PROVIDER_ID);
  assert.deepEqual(
    listTtsProviders().map((p) => p.id),
    [EDGE_TTS_PROVIDER_ID, AZURE_TTS_PROVIDER_ID, CUSTOM_TTS_PROVIDER_ID],
  );
  assert.throws(() => getTtsProvider("qwen"), /未知的 TTS 语音引擎/);
  assert.equal(normalizeTtsProviderId("qwen"), EDGE_TTS_PROVIDER_ID);

  // Fresh install (no keys) -> default is edge
  assert.equal(resolveDefaultTtsProviderId({}), EDGE_TTS_PROVIDER_ID);
  assert.equal(resolveEffectiveTtsProviderId({}, {}), EDGE_TTS_PROVIDER_ID);

  // Legacy project ttsProvider="qwen" normalizes to edge (no Azure key) or azure (with Azure key+region)
  assert.equal(resolveEffectiveTtsProviderId({ ttsProvider: "qwen" }, {}), EDGE_TTS_PROVIDER_ID);
  assert.equal(
    resolveEffectiveTtsProviderId({ ttsProvider: "qwen" }, { azureKey: "k", azureRegion: "eastasia" }),
    AZURE_TTS_PROVIDER_ID,
  );

  // Azure requires BOTH key and region; either empty falls back to edge
  assert.equal(isAzureTtsAvailable({ azureKey: "k", azureRegion: "" }), false);
  assert.equal(isAzureTtsAvailable({ azureKey: "", azureRegion: "eastasia" }), false);
  assert.equal(isAzureTtsAvailable({ azureKey: "k", azureRegion: "eastasia" }), true);
  assert.equal(resolveEffectiveTtsProviderId({}, { azureKey: "k", azureRegion: "" }), EDGE_TTS_PROVIDER_ID);
  assert.equal(resolveEffectiveTtsProviderId({}, { azureKey: "", azureRegion: "eastasia" }), EDGE_TTS_PROVIDER_ID);
  assert.equal(resolveEffectiveTtsProviderId({}, { azureKey: "k", azureRegion: "eastasia" }), AZURE_TTS_PROVIDER_ID);

  // Project-level overrides
  assert.equal(
    resolveEffectiveTtsProviderId({ ttsProvider: "edge" }, { azureKey: "k", azureRegion: "eastasia" }),
    EDGE_TTS_PROVIDER_ID,
  );
  assert.equal(resolveEffectiveTtsProviderId({ ttsProvider: "azure" }, {}), EDGE_TTS_PROVIDER_ID);
  assert.equal(
    resolveEffectiveTtsProviderId({ ttsProvider: "custom" }, { ttsProvider: "edge" }),
    CUSTOM_TTS_PROVIDER_ID,
  );
  assert.equal(resolveEffectiveTtsProviderId({ ttsProvider: "unknown" }, {}), EDGE_TTS_PROVIDER_ID);

  // Symmetric fallback chains
  assert.deepEqual(resolveTtsFallbackProviderIds("edge", {}), []);
  assert.deepEqual(
    resolveTtsFallbackProviderIds("edge", { customTtsBaseUrl: "http://127.0.0.1:8880" }),
    [CUSTOM_TTS_PROVIDER_ID],
  );
  assert.deepEqual(
    resolveTtsFallbackProviderIds("azure", { azureKey: "k", azureRegion: "eastasia" }),
    [EDGE_TTS_PROVIDER_ID],
  );
  assert.deepEqual(
    resolveTtsFallbackProviderIds("azure", {
      azureKey: "k",
      azureRegion: "eastasia",
      customTtsBaseUrl: "http://127.0.0.1:8880",
    }),
    [EDGE_TTS_PROVIDER_ID, CUSTOM_TTS_PROVIDER_ID],
  );
  assert.deepEqual(resolveTtsFallbackProviderIds("custom", { customTtsBaseUrl: "http://127.0.0.1:8880" }), []);

  // Availability checks
  const edgeAvail = resolveTtsAvailability({ ttsProvider: "edge" }, {});
  assert.equal(edgeAvail.providerId, "edge");
  assert.equal(edgeAvail.available, true);

  const customMissing = resolveTtsAvailability({ ttsProvider: "custom" }, { customTtsBaseUrl: "" });
  assert.equal(customMissing.available, false);

  const customReady = resolveTtsAvailability({ ttsProvider: "custom" }, { customTtsBaseUrl: "http://127.0.0.1:8880" });
  assert.equal(customReady.available, true);
});

test("EDGE_TTS_VOICES contains required Chinese neural voices and cache keys isolate edge/azure/custom providers", () => {
  const ids = new Set(EDGE_TTS_VOICES.map((v) => v.id));
  for (const required of [
    "zh-CN-XiaoxiaoNeural",
    "zh-CN-YunyangNeural",
    "zh-CN-XiaoyiNeural",
    "zh-CN-YunjianNeural",
  ]) {
    assert.equal(ids.has(required), true, `Missing required Edge voice: ${required}`);
  }

  const edgeKey = buildSentenceTtsCacheKey({
    provider: "edge",
    model: "m",
    voice: "zh-CN-XiaoxiaoNeural",
    instructions: "",
    sentence: "同一句话。",
  });
  const azureKey = buildSentenceTtsCacheKey({
    provider: "azure",
    model: "m",
    voice: "zh-CN-XiaoxiaoNeural",
    instructions: "",
    sentence: "同一句话。",
  });
  const customKey = buildSentenceTtsCacheKey({
    provider: "custom",
    model: "m",
    voice: "zh-CN-XiaoxiaoNeural",
    instructions: "",
    sentence: "同一句话。",
  });
  assert.notEqual(edgeKey, azureKey);
  assert.notEqual(edgeKey, customKey);
  assert.notEqual(azureKey, customKey);
});

test("Edge TTS protocol builders construct Sec-MS-GEC URL, speech.config, and XML-escaped SSML", () => {
  const gec1 = generateSecMsGec(1735689600_000);
  const gec2 = generateSecMsGec(1735689600_000 + 120_000); // same 5-min bucket
  const gec3 = generateSecMsGec(1735689600_000 + 301_000); // next 5-min bucket
  assert.match(gec1, /^[A-F0-9]{16}-[A-F0-9]{64}$/);
  assert.equal(gec1, gec2);
  assert.notEqual(gec1, gec3);

  const wsUrl = buildEdgeTtsWsUrl({ connectionId: "deadbeef", nowMs: 1735689600_000 });
  const parsed = new URL(wsUrl);
  assert.equal(parsed.protocol, "wss:");
  assert.equal(parsed.searchParams.get("ConnectionId"), "deadbeef");
  assert.equal(parsed.searchParams.get("Sec-MS-GEC"), gec1);
  assert.ok(parsed.searchParams.get("TrustedClientToken"));
  assert.match(parsed.searchParams.get("Sec-MS-GEC-Version") || "", /^2-\d+\.\d+\.\d+\.\d+$/);

  const configMsg = buildEdgeSpeechConfigMessage("Sun, 29 Nov 2026 00:00:00 GMT");
  assert.match(configMsg, /Path:speech\.config/);
  assert.match(configMsg, /"wordBoundaryEnabled":"true"/);
  assert.match(configMsg, /audio-24khz-48kbitrate-mono-mp3/);

  const ssmlMsg = buildEdgeSsmlMessage({
    requestId: "req01",
    voice: "zh-CN-YunyangNeural",
    rate: "+10%",
    text: "A & B < C > \"D\" 'E'",
  });
  assert.match(ssmlMsg, /X-RequestId:req01/);
  assert.match(ssmlMsg, /Path:ssml/);
  assert.match(ssmlMsg, /<voice name='zh-CN-YunyangNeural'>/);
  assert.match(ssmlMsg, /rate='\+10%'/);
  assert.match(ssmlMsg, /A &amp; B &lt; C &gt; &quot;D&quot; &apos;E&apos;/);
});

test("Edge TTS client synthesizes via mocked WebSocket and records word boundaries", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-edge-tts-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const fakeWav = createSilentWavBuffer(0.75);
  const metadataFrame = [
    "X-RequestId:abc123",
    "Content-Type:application/json; charset=utf-8",
    "Path:audio.metadata",
    "",
    JSON.stringify({
      Metadata: [
        { Type: "WordBoundary", Data: { Offset: 1000000, Duration: 2500000, text: { Text: "各位" } } },
        { Type: "WordBoundary", Data: { Offset: 3500000, Duration: 3000000, text: { Text: "同事" } } },
      ],
    }),
  ].join("\r\n");

  const { MockWebSocket, sentMessages, openedUrls } = createMockWebSocketClass({
    onConstruct(ws) {
      ws.readyState = 1;
      ws.emit("open", {});
    },
    onSend(ws, _msg, count) {
      if (count === 2) {
        queueMicrotask(() => {
          ws.emit("message", { data: metadataFrame });
          ws.emit("message", { data: buildEdgeBinaryAudioFrame(fakeWav.subarray(0, 1000)) });
          ws.emit("message", { data: buildEdgeBinaryAudioFrame(fakeWav.subarray(1000)) });
          ws.emit("message", { data: "X-RequestId:abc123\r\nPath:turn.end\r\n\r\n" });
        });
      }
    },
  });

  const outPath = path.join(dir, "edge-sentence.mp3");
  const res = await synthesizeEdgeSentence({
    sentence: "各位同事，大家好。",
    voiceProfile: { edgeVoice: "zh-CN-XiaoyiNeural" },
    settings: { edgeTtsVoice: "zh-CN-XiaoxiaoNeural" },
    targetPath: outPath,
    ffmpegBin: ffmpegPath,
    WebSocketImpl: MockWebSocket,
  });

  assert.equal(openedUrls.length, 1);
  assert.equal(sentMessages.length, 2);
  assert.match(sentMessages[0], /Path:speech\.config/);
  assert.match(sentMessages[1], /zh-CN-XiaoyiNeural/);
  assert.equal(res.audioPath, outPath);
  assert.ok(Math.abs(res.durationMs - 750) < 30, `Expected ~750ms, got ${res.durationMs}`);
  assert.deepEqual(res.wordBoundaries, [
    { text: "各位", offsetMs: 100, durationMs: 250 },
    { text: "同事", offsetMs: 350, durationMs: 300 },
  ]);

  // Verify synthesizeSlideBySentence persists wordBoundaries and hits cache on second run
  const cacheDir = path.join(dir, "cache");
  const audioDir = path.join(dir, "audio");
  let synthCalls = 0;
  const mockEdgeProvider = {
    ...getTtsProvider("edge"),
    synthesizeSentence: async (params) => {
      synthCalls += 1;
      return synthesizeEdgeSentence({ ...params, WebSocketImpl: MockWebSocket });
    },
  };

  const slideRes1 = await synthesizeSlideBySentence({
    slide: { id: "s1", narration: "各位同事，大家好。" },
    ttsProvider: mockEdgeProvider,
    voiceProfile: { edgeVoice: "zh-CN-XiaoyiNeural" },
    settings: {},
    ttsCacheDir: cacheDir,
    generatedAudioDir: audioDir,
    ffmpegBin: ffmpegPath,
    sentencePauseMs: 250,
    slidePauseMs: 450,
  });

  assert.equal(synthCalls, 1);
  assert.equal(slideRes1.provider, "edge");
  assert.equal(slideRes1.captionSegments[0].wordBoundaries.length, 2);
  assert.equal(slideRes1.captionSegments[0].wordBoundaries[0].text, "各位");

  const slideRes2 = await synthesizeSlideBySentence({
    slide: { id: "s1", narration: "各位同事，大家好。" },
    ttsProvider: mockEdgeProvider,
    voiceProfile: { edgeVoice: "zh-CN-XiaoyiNeural" },
    settings: {},
    ttsCacheDir: cacheDir,
    generatedAudioDir: audioDir,
    ffmpegBin: ffmpegPath,
    sentencePauseMs: 250,
    slidePauseMs: 450,
  });
  assert.equal(synthCalls, 1);
  assert.equal(slideRes2.cacheHits, 1);
  assert.equal(slideRes2.captionSegments[0].wordBoundaries.length, 2);
});

test("Edge TTS errors bubble up explicitly in Chinese without mentioning removed Qwen TTS", async () => {
  const { MockWebSocket: FailSocket } = createMockWebSocketClass({
    onConstruct(ws) {
      ws.emit("error", { message: "ENOTFOUND speech.platform.bing.com" });
    },
  });

  await assert.rejects(
    synthesizeEdgeAudioBuffer({
      sentence: "测试网络错误。",
      WebSocketImpl: FailSocket,
    }),
    (error) => {
      assert.match(error.message, /语音合成（Edge TTS）失败/);
      assert.match(error.message, /ENOTFOUND/);
      assert.doesNotMatch(error.message, /千问/);
      return true;
    },
  );

  const { MockWebSocket: AbruptCloseSocket } = createMockWebSocketClass({
    onConstruct(ws) {
      ws.readyState = 1;
      ws.emit("open", {});
      queueMicrotask(() => ws.emit("close", { code: 1006, reason: "handshake rejected" }));
    },
  });

  await assert.rejects(
    synthesizeEdgeAudioBuffer({
      sentence: "测试连接中断。",
      WebSocketImpl: AbruptCloseSocket,
    }),
    (error) => {
      assert.match(error.message, /语音合成（Edge TTS）失败/);
      assert.match(error.message, /1006/);
      assert.doesNotMatch(error.message, /千问/);
      return true;
    },
  );

  assert.deepEqual(parseEdgeWordBoundaries("not-json"), []);
});

test("Edge TTS real ws client sends Origin/User-Agent headers and handles ws Buffer frames", async (t) => {
  // Unit-check message normalization for ws v8 Buffer/ArrayBuffer/fragment formats
  const textFromBuf = await normalizeEdgeWsMessage(Buffer.from("Path:turn.end\r\n\r\n", "utf8"), false);
  assert.deepEqual(textFromBuf, { kind: "text", text: "Path:turn.end\r\n\r\n" });

  const binFromArrBuf = await normalizeEdgeWsMessage(new Uint8Array([1, 2, 3]).buffer, true);
  assert.equal(binFromArrBuf.kind, "binary");
  assert.deepEqual(binFromArrBuf.buffer, Buffer.from([1, 2, 3]));

  const binFromFragments = await normalizeEdgeWsMessage([Buffer.from([4, 5]), Buffer.from([6])], true);
  assert.equal(binFromFragments.kind, "binary");
  assert.deepEqual(binFromFragments.buffer, Buffer.from([4, 5, 6]));

  // Integration check with a real local ws WebSocketServer verifying handshake headers
  const fakeWav = createSilentWavBuffer(0.5);
  let capturedHeaders = null;
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => wss.once("listening", resolve));
  t.after(() => new Promise((resolve) => wss.close(resolve)));

  wss.on("connection", (socket, req) => {
    capturedHeaders = req.headers;
    let receivedCount = 0;
    socket.on("message", () => {
      receivedCount += 1;
      if (receivedCount === 2) {
        const meta = [
          "X-RequestId:localws1",
          "Content-Type:application/json; charset=utf-8",
          "Path:audio.metadata",
          "",
          JSON.stringify({
            Metadata: [{ Type: "WordBoundary", Data: { Offset: 0, Duration: 5000000, text: { Text: "你好" } } }],
          }),
        ].join("\r\n");
        socket.send(meta, { binary: false });
        socket.send(buildEdgeBinaryAudioFrame(fakeWav), { binary: true });
        socket.send("X-RequestId:localws1\r\nPath:turn.end\r\n\r\n", { binary: false });
      }
    });
  });

  const port = wss.address().port;
  class LocalRedirectWs extends WsWebSocket {
    constructor(_remoteUrl, options) {
      super(`ws://127.0.0.1:${port}`, options);
    }
  }

  const result = await synthesizeEdgeAudioBuffer({
    sentence: "你好。",
    voice: "zh-CN-XiaoxiaoNeural",
    WebSocketImpl: LocalRedirectWs,
  });

  assert.ok(capturedHeaders, "Server should have received handshake headers");
  assert.equal(capturedHeaders.origin, "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold");
  assert.match(String(capturedHeaders["user-agent"] || ""), /Edg\//);
  assert.match(String(capturedHeaders.cookie || ""), /muid=[A-F0-9]{32};/);
  assert.equal(result.audioBuffer.length, fakeWav.length);
  assert.deepEqual(result.wordBoundaries, [{ text: "你好", offsetMs: 0, durationMs: 500 }]);
});

test("Azure Speech provider builds REST request, reuses no-word-boundary timeline path, and formats 401 errors in Chinese", async (t) => {
  assert.equal(
    buildAzureTtsEndpoint("EastAsia"),
    "https://eastasia.tts.speech.microsoft.com/cognitiveservices/v1",
  );
  assert.throws(() => buildAzureTtsEndpoint(""), /区域/);
  assert.throws(() => buildAzureTtsEndpoint("eastasia.evil.com"), /区域格式无效/);

  // Voice name interoperability with Edge
  assert.equal(resolveAzureVoiceName({ edgeVoice: "zh-CN-YunyangNeural" }, {}), "zh-CN-YunyangNeural");
  assert.equal(resolveAzureVoiceName({}, { edgeTtsVoice: "zh-CN-XiaoyiNeural" }), "zh-CN-XiaoyiNeural");
  assert.equal(resolveAzureVoiceName({}, {}), "zh-CN-XiaoxiaoNeural");

  const ssml = buildAzureSsml({
    voice: "zh-CN-YunyangNeural",
    rate: "+5%",
    text: "测试 & <SSML>",
  });
  assert.match(ssml, /<voice name='zh-CN-YunyangNeural'>/);
  assert.match(ssml, /rate='\+5%'/);
  assert.match(ssml, /测试 &amp; &lt;SSML&gt;/);

  const req = buildAzureTtsRequest({
    sentence: "欢迎使用 Azure Speech。",
    voiceProfile: { edgeVoice: "zh-CN-XiaoyiNeural" },
    settings: { azureKey: "demo-key", azureRegion: "eastasia", edgeTtsRate: "+0%" },
  });
  assert.equal(req.endpoint, "https://eastasia.tts.speech.microsoft.com/cognitiveservices/v1");
  assert.equal(req.headers["Ocp-Apim-Subscription-Key"], "demo-key");
  assert.equal(req.headers["Content-Type"], "application/ssml+xml");
  assert.equal(req.headers["X-Microsoft-OutputFormat"], "audio-24khz-48kbitrate-mono-mp3");
  assert.match(req.body, /zh-CN-XiaoyiNeural/);

  // Mock 200 synthesis + no-word-boundary caption timeline reuse in synthesizeSlideBySentence
  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-azure-tts-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const wavBytes = createSilentWavBuffer(0.8);
  const mockFetchOk = async () => ({
    ok: true,
    status: 200,
    arrayBuffer: async () => wavBytes.buffer.slice(wavBytes.byteOffset, wavBytes.byteOffset + wavBytes.byteLength),
  });

  const outPath = path.join(dir, "azure.mp3");
  const synthRes = await synthesizeAzureSentence({
    sentence: "第一句。",
    voiceProfile: { edgeVoice: "zh-CN-XiaoxiaoNeural" },
    settings: { azureKey: "demo-key", azureRegion: "eastasia" },
    targetPath: outPath,
    ffmpegBin: ffmpegPath,
    fetchImpl: mockFetchOk,
  });
  assert.equal(synthRes.provider, "azure");
  assert.equal(synthRes.voice, "zh-CN-XiaoxiaoNeural");
  assert.deepEqual(synthRes.wordBoundaries, []);
  assert.ok(Math.abs(synthRes.durationMs - 800) < 30);

  const mockAzureProvider = {
    ...getTtsProvider("azure"),
    synthesizeSentence: (params) => synthesizeAzureSentence({ ...params, fetchImpl: mockFetchOk }),
  };
  const slideAsset = await synthesizeSlideBySentence({
    slide: { id: "az-s1", narration: "第一句。第二句。" },
    ttsProvider: mockAzureProvider,
    voiceProfile: { edgeVoice: "zh-CN-XiaoxiaoNeural" },
    settings: { azureKey: "demo-key", azureRegion: "eastasia" },
    ttsCacheDir: path.join(dir, "cache"),
    generatedAudioDir: path.join(dir, "audio"),
    ffmpegBin: ffmpegPath,
    sentencePauseMs: 250,
    slidePauseMs: 450,
  });
  assert.equal(slideAsset.provider, "azure");
  assert.equal(slideAsset.captionSegments.length, 2);
  assert.equal(slideAsset.captionSegments[0].startSec, 0);
  assert.equal(slideAsset.captionSegments[0].endSec, 0.8);
  assert.equal(slideAsset.captionSegments[1].startSec, 1.05);
  assert.equal(slideAsset.captionSegments[1].endSec, 1.85);
  assert.equal("wordBoundaries" in slideAsset.captionSegments[0], false);

  // Mock 401 unauthorized -> Chinese friendly error with statusCode=401
  await assert.rejects(
    synthesizeAzureAudioBuffer({
      sentence: "测试认证失败。",
      settings: { azureKey: "invalid-key", azureRegion: "eastasia" },
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        text: async () => "Unauthorized",
      }),
    }),
    (error) => {
      assert.equal(error.statusCode, 401);
      assert.match(error.message, /Azure Speech 认证失败（401）/);
      assert.match(error.message, /API Key 无效或与所选区域不匹配/);
      return true;
    },
  );

  // Verbatim settings explanation copy check
  assert.equal(
    AZURE_SPEECH_SETTINGS_DESCRIPTION,
    "不填 Key 时，使用 Edge 免费朗读接口：无需注册、完全免费，但它是非官方接口，微软变更规则时可能暂时不可用。填入你自己的 Azure Speech Key 和区域后，自动切换到微软官方接口：每月有 50 万字符免费额度（约 11 小时语音），超出部分按量计费、走你自己的 Azure 账户。Key 只保存在这台设备本地，不会发送到 Azure 接口以外的任何地方。",
  );
});

test("Custom OpenAI-compatible TTS builds /v1/audio/speech requests with optional apiKey and synthesizes", async (t) => {
  assert.equal(buildCustomTtsEndpoint("http://127.0.0.1:8880"), "http://127.0.0.1:8880/v1/audio/speech");
  assert.equal(buildCustomTtsEndpoint("http://127.0.0.1:8880/"), "http://127.0.0.1:8880/v1/audio/speech");
  assert.equal(buildCustomTtsEndpoint("http://127.0.0.1:8880/v1"), "http://127.0.0.1:8880/v1/audio/speech");
  assert.equal(
    buildCustomTtsEndpoint("https://tts.example.com/v1/audio/speech"),
    "https://tts.example.com/v1/audio/speech",
  );
  assert.throws(() => buildCustomTtsEndpoint(""), /Base URL/);
  assert.throws(() => buildCustomTtsEndpoint("ftp://127.0.0.1:8880"), /http:\/\/ 或 https:\/\//);

  const noKeyReq = buildCustomTtsRequest({
    sentence: "你好 Kokoro。",
    voiceProfile: {},
    settings: {
      customTtsBaseUrl: "http://127.0.0.1:8880",
      customTtsModel: "kokoro",
      customTtsVoice: "zf_xiaoxiao",
      customTtsApiKey: "",
    },
  });
  assert.equal(noKeyReq.endpoint, "http://127.0.0.1:8880/v1/audio/speech");
  assert.equal("Authorization" in noKeyReq.headers, false);
  assert.deepEqual(noKeyReq.body, {
    model: "kokoro",
    input: "你好 Kokoro。",
    voice: "zf_xiaoxiao",
    response_format: "mp3",
  });

  const withKeyReq = buildCustomTtsRequest({
    sentence: "项目级音色覆盖。",
    voiceProfile: { customTtsVoice: "zm_yunjian" },
    settings: {
      customTtsBaseUrl: "http://127.0.0.1:8880/v1",
      customTtsModel: "tts-1",
      customTtsVoice: "zf_xiaoxiao",
      customTtsApiKey: "local-secret-token",
    },
  });
  assert.equal(withKeyReq.headers.Authorization, "Bearer local-secret-token");
  assert.equal(withKeyReq.body.voice, "zm_yunjian");

  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-custom-tts-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const wavBytes = createSilentWavBuffer(0.9);
  const captured = [];

  const mockFetch = async (url, init) => {
    captured.push({ url, init });
    return {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "audio/wav" }),
      arrayBuffer: async () => wavBytes.buffer.slice(wavBytes.byteOffset, wavBytes.byteOffset + wavBytes.byteLength),
    };
  };

  const outPath = path.join(dir, "custom.mp3");
  const result = await synthesizeSentence({
    provider: "custom",
    sentence: "本地自建引擎测试。",
    voiceProfile: { customTtsVoice: "zf_xiaoyi" },
    settings: {
      customTtsBaseUrl: "http://127.0.0.1:8880",
      customTtsModel: "kokoro",
      customTtsVoice: "zf_xiaoxiao",
      customTtsApiKey: "",
    },
    targetPath: outPath,
    ffmpegBin: ffmpegPath,
    fetchImpl: mockFetch,
  });

  assert.equal(captured.length, 1);
  assert.equal(captured[0].url, "http://127.0.0.1:8880/v1/audio/speech");
  assert.equal(result.audioPath, outPath);
  assert.equal(result.provider, "custom");
  assert.ok(Math.abs(result.durationMs - 900) < 30, `Expected ~900ms, got ${result.durationMs}`);

  // Error bubbling on HTTP 500
  await assert.rejects(
    synthesizeCustomSentence({
      sentence: "失败测试。",
      settings: { customTtsBaseUrl: "http://127.0.0.1:8880" },
      targetPath: path.join(dir, "fail.mp3"),
      fetchImpl: async () => ({
        ok: false,
        status: 500,
        headers: new Headers({ "content-type": "application/json" }),
        json: async () => ({ error: { message: "model not loaded" } }),
      }),
    }),
    /自定义 TTS 服务返回错误 \(500\)：model not loaded/,
  );
});
