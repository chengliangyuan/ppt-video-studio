import { randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import WsWebSocket from "ws";
import { measureAudioDurationSec } from "../ttsPipeline.mjs";

export const EDGE_TTS_PROVIDER_ID = "edge";
export const EDGE_TTS_TRUSTED_CLIENT_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
export const EDGE_TTS_CHROMIUM_FULL_VERSION = "143.0.3650.75";
export const EDGE_TTS_CHROMIUM_MAJOR_VERSION = EDGE_TTS_CHROMIUM_FULL_VERSION.split(".")[0];
export const EDGE_TTS_SEC_MS_GEC_VERSION = `2-${EDGE_TTS_CHROMIUM_FULL_VERSION}`;
export const EDGE_TTS_OUTPUT_FORMAT = "audio-24khz-48kbitrate-mono-mp3";
export const EDGE_TTS_BASE_WSS_URL = "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";
export const DEFAULT_EDGE_TTS_VOICE = "zh-CN-XiaoxiaoNeural";
export const DEFAULT_EDGE_TTS_RATE = "+0%";
export const DEFAULT_EDGE_TTS_TIMEOUT_MS = 30000;

export const EDGE_TTS_VOICES = Object.freeze([
  { id: "zh-CN-XiaoxiaoNeural", name: "晓晓（温暖自然女声）", locale: "zh-CN", gender: "Female" },
  { id: "zh-CN-YunyangNeural", name: "云扬（专业沉稳男声）", locale: "zh-CN", gender: "Male" },
  { id: "zh-CN-XiaoyiNeural", name: "晓伊（亲切明快女声）", locale: "zh-CN", gender: "Female" },
  { id: "zh-CN-YunjianNeural", name: "云健（浑厚叙事男声）", locale: "zh-CN", gender: "Male" },
  { id: "zh-CN-YunxiNeural", name: "云希（阳光青年男声）", locale: "zh-CN", gender: "Male" },
  { id: "zh-CN-XiaochenNeural", name: "晓辰（知性讲师女声）", locale: "zh-CN", gender: "Female" },
]);

const WIN_EPOCH_OFFSET_SEC = 11644473600;

const SHA256_INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];
const SHA256_STATE = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a,
  0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
];
const SHA256_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba,
  0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6,
  0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33,
  0xd258b060, 0x72766564,
];
const SHA256_ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const SHA256_ADJUSTMENT = 0xc9dc06a7;
const SHA256_BLOCK_CONSTANTS = [
  ...SHA256_ROUND_CONSTANTS.slice(0, 14),
  SHA256_ADJUSTMENT,
  ...SHA256_ROUND_CONSTANTS.slice(15),
];
const SHA256_SIGMA0_ADJUSTMENT = 0x059c0b80;
const SHA256_SIGMA1_ADJUSTMENT = 0x000b92c0;

const CS64_COEFFICIENTS = [
  [0xe82e91b1, 0xb32700d0],
  [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5],
  [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6],
  [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3],
  [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1],
  [0xcb49e3c6, 0xc5626167],
];
const CS64_FACTOR = 0x82893933;
const CS64_ADJUSTMENT0 = 0xf2f90b1a;
const CS64_ADJUSTMENT1 = 0x0b1a0000;

function rol16(value) {
  return ((value << 16) | (value >>> 16)) >>> 0;
}

function rotr32(value, shift) {
  return ((value >>> shift) | (value << (32 - shift))) >>> 0;
}

function sigma0(value) {
  return (rotr32(value, 7) ^ rotr32(value, 18) ^ (value >>> 3)) >>> 0;
}

function sigma1(value) {
  return (rotr32(value, 17) ^ rotr32(value, 19) ^ (value >>> 10)) >>> 0;
}

function expandSha256Schedule(words, firstWord = 16) {
  for (let i = firstWord; i < 64; i += 1) {
    words.push((sigma1(words[i - 2]) + words[i - 7] + sigma0(words[i - 15]) + words[i - 16]) >>> 0);
  }
}

function runSha256Rounds(state, words, firstRound = 0) {
  let [a, b, c, d, e, f, g, h] = state;
  const constants = firstRound === 14 ? SHA256_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS;
  for (let i = firstRound; i < 64; i += 1) {
    const s1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
    const ch = (g ^ (e & (f ^ g))) >>> 0;
    const t1 = (h + s1 + ch + constants[i] + words[i]) >>> 0;
    const s0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
    const maj = ((a & b) | (c & (a | b))) >>> 0;
    const t2 = (s0 + maj) >>> 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function sha256TokenInit(data) {
  const words = new Array(14).fill(0);
  words.push(((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0);
  words.push(data.readUInt32BE(3));
  for (let i = 16; i < 30; i += 1) {
    let value = SHA256_SCHEDULE[i - 16];
    if (i - 2 >= 14) {
      const s1 = sigma1(words[i - 2]);
      value = (value + (i === 16 ? ((s1 ^ SHA256_SIGMA1_ADJUSTMENT) >>> 0) : s1)) >>> 0;
    }
    if (i - 7 >= 14) {
      value = (value + words[i - 7]) >>> 0;
    }
    if (i - 15 >= 14) {
      const s0 = sigma0(words[i - 15]);
      value = (value + (i === 29 ? ((s0 ^ SHA256_SIGMA0_ADJUSTMENT) >>> 0) : s0)) >>> 0;
    }
    words.push(value >>> 0);
  }
  words.push(
    (
      sigma1(words[28]) +
      words[23] +
      sigma0(words[15]) +
      words[14] +
      SHA256_ADJUSTMENT -
      SHA256_ROUND_CONSTANTS[14]
    ) >>> 0,
  );
  expandSha256Schedule(words, 31);
  const working = runSha256Rounds(SHA256_STATE, words, 14);
  return SHA256_INITIAL.map((x, idx) => (x + working[idx]) >>> 0);
}

function sha256TokenDigest(data) {
  const length = 57 + data.length;
  const zeroPadLen = (((55 - length) % 64) + 64) % 64;
  const lenBuf = Buffer.alloc(8);
  lenBuf.writeBigUInt64BE(BigInt(length) * 8n, 0);
  const padded = Buffer.concat([data.subarray(7), Buffer.from([0x80]), Buffer.alloc(zeroPadLen), lenBuf]);

  let state = sha256TokenInit(data.subarray(0, 7));
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = [];
    for (let i = 0; i < 16; i += 1) {
      words.push(padded.readUInt32BE(offset + i * 4));
    }
    expandSha256Schedule(words, 16);
    const working = runSha256Rounds(state, words, 0);
    state = state.map((x, idx) => (x + working[idx]) >>> 0);
  }

  const out = Buffer.alloc(32);
  for (let i = 0; i < 8; i += 1) {
    out.writeUInt32BE(state[i], i * 4);
  }
  return out;
}

function wordsLe4Even(data) {
  const padLen = (4 - (data.length % 4)) % 4;
  const padded = padLen > 0 ? Buffer.concat([data, Buffer.alloc(padLen)]) : data;
  if (padded.length === 0) return [];
  const words = [];
  for (let offset = 0; offset < padded.length; offset += 4) {
    words.push(padded.readUInt32LE(offset));
  }
  if (words.length % 2 === 1) {
    words.push(0);
  }
  return words;
}

function cs64TokenDigest(data, digest) {
  const keyA = (digest.readUInt32LE(0) | 1) >>> 0;
  const keyB = (digest.readUInt32LE(4) | 1) >>> 0;
  const factors = [Math.imul(keyA, CS64_FACTOR) >>> 0, Math.imul(keyB, CS64_FACTOR) >>> 0];
  const terms = CS64_COEFFICIENTS.map(([coeff], idx) => Math.imul(coeff, factors[idx % 2]) >>> 0);
  const offsets = CS64_COEFFICIENTS.map(([, offset]) => offset >>> 0);

  const prefixed = Buffer.concat([Buffer.from([0]), data]);
  const words = wordsLe4Even(prefixed);
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i];
    let term = Math.imul(word, i % 2 === 0 ? keyA : keyB) >>> 0;
    let offset = Math.imul(rol16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
    if (i === 0) {
      term = (term + (Math.imul(CS64_ADJUSTMENT0, factors[0]) >>> 0)) >>> 0;
      offset = (offset + CS64_ADJUSTMENT1) >>> 0;
    }
    terms.push(term >>> 0);
    offsets.push(offset >>> 0);
  }

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i];
    const y = terms[i + 1];

    let t = rol16((offsets[i] + x) >>> 0);
    let q = Math.imul(t, 0x76f50f34) >>> 0;
    swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xc3efea97) + q) >>> 0)) >>> 0;

    t = rol16((offsets[i + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881ce3c) >>> 0;
    swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;

    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(rol16(state), 0xcf98b111) >>> 0;
    state = Math.imul(rol16(state), 0x87085b9f) >>> 0;
    state = Math.imul(rol16(state), 0x12ceb96d) >>> 0;
    state = Math.imul(rol16(state), 0x257e1d83) >>> 0;
    acc = (acc + state) >>> 0;

    t = (Math.imul(state, keyB) + y) >>> 0;
    t = Math.imul(rol16(t), 0xa27416f5) >>> 0;
    t = Math.imul(rol16(t), 0xd38396ff) >>> 0;
    state = Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }

  const out = Buffer.alloc(8);
  out.writeUInt32LE((swapLast ^ state) >>> 0, 0);
  out.writeUInt32LE((swapAcc ^ acc) >>> 0, 4);
  return out.toString("hex").toUpperCase();
}

export function generateSecMsGec(nowMs = Date.now(), token = EDGE_TTS_TRUSTED_CLIENT_TOKEN) {
  let ticks = Math.floor(nowMs / 1000) + WIN_EPOCH_OFFSET_SEC;
  ticks -= ticks % 300;
  const ticks100ns = BigInt(ticks) * 10_000_000n;
  const raw = Buffer.from(`${ticks100ns.toString()}${token}`, "ascii");
  const digest = sha256TokenDigest(raw);
  const cs64 = cs64TokenDigest(raw, digest);
  return `${cs64}-${digest.toString("hex").toUpperCase()}`;
}

export function generateEdgeMuid() {
  return randomBytes(16).toString("hex").toUpperCase();
}

export function buildEdgeTtsWsUrl({
  connectionId = randomUUID().replace(/-/g, ""),
  nowMs = Date.now(),
  token = EDGE_TTS_TRUSTED_CLIENT_TOKEN,
} = {}) {
  const secMsGec = generateSecMsGec(nowMs, token);
  const url = new URL(EDGE_TTS_BASE_WSS_URL);
  url.searchParams.set("TrustedClientToken", token);
  url.searchParams.set("ConnectionId", connectionId);
  url.searchParams.set("Sec-MS-GEC", secMsGec);
  url.searchParams.set("Sec-MS-GEC-Version", EDGE_TTS_SEC_MS_GEC_VERSION);
  return url.toString();
}

export function buildEdgeTtsWsHeaders({ muid = generateEdgeMuid() } = {}) {
  return {
    Pragma: "no-cache",
    "Cache-Control": "no-cache",
    Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
    "Accept-Encoding": "gzip, deflate, br, zstd",
    "Accept-Language": "en-US,en;q=0.9",
    "User-Agent": `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_TTS_CHROMIUM_MAJOR_VERSION}.0.0.0 Safari/537.36 Edg/${EDGE_TTS_CHROMIUM_MAJOR_VERSION}.0.0.0`,
    Cookie: `muid=${muid};`,
  };
}

export function escapeSsmlXml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function normalizeEdgeRate(rate) {
  const raw = String(rate || "").trim();
  if (/^[+-]\d{1,3}%$/u.test(raw)) {
    return raw;
  }
  return DEFAULT_EDGE_TTS_RATE;
}

export function resolveEdgeVoiceName(voiceProfile = {}, settings = {}) {
  const candidate = String(voiceProfile?.edgeVoice || settings?.edgeTtsVoice || "").trim();
  return candidate || DEFAULT_EDGE_TTS_VOICE;
}

export function buildEdgeSpeechConfigMessage(timestamp = new Date().toUTCString(), outputFormat = EDGE_TTS_OUTPUT_FORMAT) {
  const body = JSON.stringify({
    context: {
      synthesis: {
        audio: {
          metadataoptions: {
            sentenceBoundaryEnabled: "false",
            wordBoundaryEnabled: "true",
          },
          outputFormat,
        },
      },
    },
  });
  return [
    `X-Timestamp:${timestamp}`,
    "Content-Type:application/json; charset=utf-8",
    "Path:speech.config",
    "",
    body,
  ].join("\r\n");
}

export function buildEdgeSsmlMessage({
  requestId = randomUUID().replace(/-/g, ""),
  timestamp = new Date().toUTCString(),
  voice = DEFAULT_EDGE_TTS_VOICE,
  rate = DEFAULT_EDGE_TTS_RATE,
  pitch = "+0Hz",
  volume = "+0%",
  text = "",
} = {}) {
  const localeMatch = String(voice || "").match(/^([a-z]{2}-[A-Z]{2})-/u);
  const lang = localeMatch ? localeMatch[1] : "zh-CN";
  const escaped = escapeSsmlXml(text);
  const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${lang}'><voice name='${escapeSsmlXml(voice)}'><prosody pitch='${escapeSsmlXml(pitch)}' rate='${escapeSsmlXml(normalizeEdgeRate(rate))}' volume='${escapeSsmlXml(volume)}'>${escaped}</prosody></voice></speak>`;

  return [
    `X-RequestId:${requestId}`,
    "Content-Type:application/ssml+xml",
    `X-Timestamp:${timestamp}`,
    "Path:ssml",
    "",
    ssml,
  ].join("\r\n");
}

export function parseEdgeTextFrame(frameText) {
  const text = String(frameText || "");
  const separatorIdx = text.indexOf("\r\n\r\n");
  const headerPart = separatorIdx === -1 ? text : text.slice(0, separatorIdx);
  const bodyPart = separatorIdx === -1 ? "" : text.slice(separatorIdx + 4);
  const headers = {};
  for (const line of headerPart.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) {
      headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
    }
  }
  return {
    path: headers.path || "",
    headers,
    body: bodyPart,
  };
}

export function parseEdgeWordBoundaries(metadataJsonText) {
  if (!metadataJsonText) {
    return [];
  }
  let parsed;
  try {
    parsed = typeof metadataJsonText === "string" ? JSON.parse(metadataJsonText) : metadataJsonText;
  } catch {
    return [];
  }
  const items = Array.isArray(parsed?.Metadata) ? parsed.Metadata : [];
  const results = [];
  for (const item of items) {
    if (item?.Type !== "WordBoundary") {
      continue;
    }
    const offsetTicks = Number(item?.Data?.Offset);
    const durationTicks = Number(item?.Data?.Duration);
    const wordText = String(item?.Data?.text?.Text || "").trim();
    if (!wordText || !Number.isFinite(offsetTicks) || !Number.isFinite(durationTicks)) {
      continue;
    }
    results.push({
      text: wordText,
      offsetMs: Math.max(0, Math.round(offsetTicks / 10_000)),
      durationMs: Math.max(1, Math.round(durationTicks / 10_000)),
    });
  }
  return results;
}

export function parseEdgeBinaryFrame(data) {
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (buffer.length < 2) {
    return { path: "", audioChunk: null };
  }
  const headerLen = buffer.readUInt16BE(0);
  const headerEnd = 2 + headerLen;
  if (headerEnd > buffer.length) {
    return { path: "", audioChunk: null };
  }
  const headerText = buffer.subarray(2, headerEnd).toString("utf8");
  const parsed = parseEdgeTextFrame(headerText);
  if (parsed.path === "audio") {
    return {
      path: "audio",
      audioChunk: buffer.subarray(headerEnd),
    };
  }
  return { path: parsed.path, audioChunk: null };
}

async function toBufferFromWsData(data) {
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (Array.isArray(data)) {
    const parts = [];
    for (const chunk of data) {
      const buf = await toBufferFromWsData(chunk);
      if (buf) parts.push(buf);
    }
    return parts.length > 0 ? Buffer.concat(parts) : null;
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data && typeof data.arrayBuffer === "function") {
    return Buffer.from(await data.arrayBuffer());
  }
  return null;
}

export async function normalizeEdgeWsMessage(rawData, isBinary) {
  if (isBinary === false) {
    if (typeof rawData === "string") {
      return { kind: "text", text: rawData };
    }
    const textBuf = await toBufferFromWsData(rawData);
    return textBuf ? { kind: "text", text: textBuf.toString("utf8") } : null;
  }
  if (typeof rawData === "string") {
    return { kind: "text", text: rawData };
  }
  const binaryBuf = await toBufferFromWsData(rawData);
  return binaryBuf ? { kind: "binary", buffer: binaryBuf } : null;
}

export function formatEdgeTtsError(detail) {
  const reason = String(detail || "网络连接失败").trim();
  return `语音合成（Edge TTS）失败（${reason}）。请检查服务器外网连通性，或在「API 设置」中配置 Azure Speech / 自定义语音引擎。`;
}

export function synthesizeEdgeAudioBuffer({
  sentence,
  voice = DEFAULT_EDGE_TTS_VOICE,
  rate = DEFAULT_EDGE_TTS_RATE,
  timeoutMs = DEFAULT_EDGE_TTS_TIMEOUT_MS,
  WebSocketImpl = WsWebSocket,
  nowMs = Date.now(),
} = {}) {
  const cleanText = String(sentence || "").trim();
  if (!cleanText) {
    return Promise.reject(new Error("Edge TTS 收到空文本，无法合成语音。"));
  }
  if (typeof WebSocketImpl !== "function") {
    return Promise.reject(new Error(formatEdgeTtsError("未找到可用的 WebSocket 客户端实现")));
  }

  return new Promise((resolve, reject) => {
    const connectionId = randomUUID().replace(/-/g, "");
    const requestId = randomUUID().replace(/-/g, "");
    const url = buildEdgeTtsWsUrl({ connectionId, nowMs });
    const headers = buildEdgeTtsWsHeaders();

    let settled = false;
    let ws;
    const audioChunks = [];
    const wordBoundaries = [];

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ws && (ws.readyState === 0 || ws.readyState === 1)) {
        try {
          ws.close();
        } catch {
          // ignore close errors
        }
      }
      if (err) {
        reject(err);
      } else {
        resolve(value);
      }
    };

    const timer = setTimeout(() => {
      finish(new Error(formatEdgeTtsError(`连接或合成超时（>${Math.round(timeoutMs / 1000)}s）`)));
    }, Math.max(1000, Number(timeoutMs) || DEFAULT_EDGE_TTS_TIMEOUT_MS));

    try {
      ws = new WebSocketImpl(url, { headers });
      if (typeof ws.on !== "function" && "binaryType" in ws) {
        ws.binaryType = "arraybuffer";
      }
    } catch (error) {
      finish(new Error(formatEdgeTtsError(error instanceof Error ? error.message : String(error))));
      return;
    }

    const onOpen = () => {
      try {
        const timestamp = new Date(nowMs).toUTCString();
        ws.send(buildEdgeSpeechConfigMessage(timestamp));
        ws.send(
          buildEdgeSsmlMessage({
            requestId,
            timestamp,
            voice,
            rate,
            text: cleanText,
          }),
        );
      } catch (error) {
        finish(new Error(formatEdgeTtsError(error instanceof Error ? error.message : String(error))));
      }
    };

    let messageChain = Promise.resolve();

    const handleMessagePayload = async (rawData, isBinary) => {
      if (settled) return;
      try {
        const normalized = await normalizeEdgeWsMessage(rawData, isBinary);
        if (!normalized) return;

        if (normalized.kind === "text") {
          const frame = parseEdgeTextFrame(normalized.text);
          if (frame.path === "audio.metadata") {
            const boundaries = parseEdgeWordBoundaries(frame.body);
            if (boundaries.length > 0) {
              wordBoundaries.push(...boundaries);
            }
          } else if (frame.path === "turn.end") {
            const audioBuffer = Buffer.concat(audioChunks);
            if (audioBuffer.length === 0) {
              finish(new Error(formatEdgeTtsError("微软语音服务未返回有效音频流")));
              return;
            }
            finish(null, {
              audioBuffer,
              wordBoundaries,
              voice,
              outputFormat: EDGE_TTS_OUTPUT_FORMAT,
            });
          }
          return;
        }

        const parsed = parseEdgeBinaryFrame(normalized.buffer);
        if (parsed.path === "audio" && parsed.audioChunk && parsed.audioChunk.length > 0) {
          audioChunks.push(parsed.audioChunk);
        }
      } catch (error) {
        finish(new Error(formatEdgeTtsError(error instanceof Error ? error.message : String(error))));
      }
    };

    const onMessage = (rawData, isBinary) => {
      messageChain = messageChain.then(() => handleMessagePayload(rawData, isBinary));
    };

    const onError = (event) => {
      const detail = event?.error?.message || event?.message || "WebSocket 连接异常";
      finish(new Error(formatEdgeTtsError(detail)));
    };

    const onClose = (event) => {
      if (settled) return;
      const code = event?.code ? `code=${event.code}` : "连接意外中断";
      const reasonText = Buffer.isBuffer(event?.reason)
        ? event.reason.toString("utf8")
        : String(event?.reason || "");
      const reason = reasonText ? `, ${reasonText}` : "";
      finish(new Error(formatEdgeTtsError(`${code}${reason}`)));
    };

    if (typeof ws.on === "function") {
      ws.on("open", onOpen);
      ws.on("message", (data, isBinary) => onMessage(data, isBinary));
      ws.on("error", onError);
      ws.on("close", (code, reason) => onClose({ code, reason }));
    } else if (typeof ws.addEventListener === "function") {
      ws.addEventListener("open", onOpen);
      ws.addEventListener("message", (event) => onMessage(event?.data ?? event));
      ws.addEventListener("error", onError);
      ws.addEventListener("close", onClose);
    } else {
      finish(new Error(formatEdgeTtsError("WebSocket 实例不支持事件监听")));
    }
  });
}

export function resolveEdgeCacheMetadata({ voiceProfile = {}, settings = {} } = {}) {
  const voice = resolveEdgeVoiceName(voiceProfile, settings);
  const rate = normalizeEdgeRate(settings?.edgeTtsRate || DEFAULT_EDGE_TTS_RATE);
  return {
    provider: EDGE_TTS_PROVIDER_ID,
    model: EDGE_TTS_OUTPUT_FORMAT,
    voice,
    instructions: `rate=${rate}`,
    extension: ".mp3",
  };
}

export function isEdgeTtsAvailable() {
  return typeof WsWebSocket === "function";
}

export async function synthesizeEdgeSentence({
  sentence,
  voiceProfile = {},
  settings = {},
  targetPath,
  ffmpegBin = "",
  WebSocketImpl = WsWebSocket,
  timeoutMs = DEFAULT_EDGE_TTS_TIMEOUT_MS,
} = {}) {
  const voice = resolveEdgeVoiceName(voiceProfile, settings);
  const rate = normalizeEdgeRate(settings?.edgeTtsRate || DEFAULT_EDGE_TTS_RATE);

  const result = await synthesizeEdgeAudioBuffer({
    sentence,
    voice,
    rate,
    timeoutMs,
    WebSocketImpl,
  });

  await fs.writeFile(targetPath, result.audioBuffer);

  let durationMs = 0;
  try {
    const durationSec = await measureAudioDurationSec(targetPath, { ffmpegBin });
    if (Number.isFinite(durationSec) && durationSec > 0) {
      durationMs = Math.max(50, Math.round(durationSec * 1000));
    }
  } catch (measureError) {
    if (result.wordBoundaries.length > 0) {
      const lastWord = result.wordBoundaries[result.wordBoundaries.length - 1];
      durationMs = Math.max(50, lastWord.offsetMs + lastWord.durationMs);
    } else {
      throw measureError;
    }
  }

  return {
    audioPath: targetPath,
    durationMs,
    provider: EDGE_TTS_PROVIDER_ID,
    voice,
    wordBoundaries: result.wordBoundaries,
  };
}

export const edgeTtsProvider = {
  id: EDGE_TTS_PROVIDER_ID,
  label: "Edge（免费）",
  defaultExtension: ".mp3",
  voices: EDGE_TTS_VOICES,
  isAvailable: isEdgeTtsAvailable,
  resolveCacheMetadata: resolveEdgeCacheMetadata,
  synthesizeSentence: synthesizeEdgeSentence,
};
