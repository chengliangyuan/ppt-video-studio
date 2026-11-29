import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAiSettingsStore } from "../server/aiSettings.mjs";
import { getAiConfig, setRuntimeAiSettings } from "../server/modelApis.mjs";

test("runtime credentials never fall back to inherited environment secrets", () => {
  const previous = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test-env-credential";
  try {
    setRuntimeAiSettings({});
    assert.equal(getAiConfig().deepseekApiKey, "");
  } finally {
    if (previous === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = previous;
  }
});

test("settings persist privately, redact credentials, preserve blank keys and allow deletion", async (t) => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "ppt-settings-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createAiSettingsStore(directory);
  assert.equal((await store.load()).deepseekConfigured, false);
  const saved = await store.save({ deepseekApiKey: "test-secret-a", dashscopeApiKey: "test-secret-b", deepseekModel: "custom-model" });
  assert.equal(saved.deepseekConfigured, true);
  assert.equal(saved.qwenConfigured, true);
  assert.equal("deepseekApiKey" in saved, false);
  assert.equal("dashscopeApiKey" in saved, false);
  assert.equal(JSON.stringify(saved).includes("test-secret"), false);
  assert.equal(getAiConfig().deepseekApiKey, "test-secret-a");
  assert.equal(getAiConfig().dashscopeApiKey, "test-secret-b");
  const file = path.join(directory, "settings.json");
  if (process.platform !== "win32") assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  await store.save({ deepseekApiKey: "", qwenVlModel: "qwen-vl-max" });
  const restarted = createAiSettingsStore(directory);
  assert.equal((await restarted.load()).deepseekConfigured, true);
  assert.equal(getAiConfig().qwenVlModel, "qwen-vl-max");
  await assert.rejects(restarted.save({ deepseekApiKey: "bad\nkey" }));
  assert.equal(getAiConfig().deepseekApiKey, "test-secret-a");
  await Promise.all([restarted.save({ deepseekModel: "model-a" }), restarted.save({ qwenTextModel: "model-b" })]);
  assert.equal(getAiConfig().deepseekModel, "model-a");
  assert.equal(getAiConfig().qwenTextModel, "model-b");
  const cleared = await restarted.save({ clearDeepseekKey: true, clearQwenKey: true });
  assert.equal(cleared.deepseekConfigured, false);
  assert.equal(cleared.qwenConfigured, false);
  assert.equal((await fs.readFile(file, "utf8")).includes("test-secret"), false);
});

test("TTS provider defaults to edge, switches automatically to azure when key+region configured, and falls back when cleared", async (t) => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "ppt-tts-settings-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createAiSettingsStore(directory);
  const initial = await store.load();
  assert.equal(initial.ttsProvider, "edge");
  assert.equal(initial.edgeTtsVoice, "zh-CN-XiaoxiaoNeural");
  assert.equal(initial.azureConfigured, false);
  assert.equal(initial.azureReady, false);
  assert.equal(initial.customTtsApiKeyConfigured, false);

  // Fill Azure key only (missing region) -> stays edge
  const onlyKey = await store.save({ azureKey: "azure-secret-123", azureRegion: "" });
  assert.equal(onlyKey.azureConfigured, true);
  assert.equal(onlyKey.azureReady, false);
  assert.equal(onlyKey.ttsProvider, "edge");
  assert.equal("azureKey" in onlyKey, false);
  assert.equal(JSON.stringify(onlyKey).includes("azure-secret-123"), false);

  // Fill Azure region as well -> auto-switches to azure
  const bothAzure = await store.save({ azureRegion: "eastasia" });
  assert.equal(bothAzure.azureConfigured, true);
  assert.equal(bothAzure.azureReady, true);
  assert.equal(bothAzure.azureRegion, "eastasia");
  assert.equal(bothAzure.ttsProvider, "azure");
  assert.equal(getAiConfig().azureKey, "azure-secret-123");

  // Clear Azure key -> falls back to edge
  const clearedAzure = await store.save({ clearAzureKey: true });
  assert.equal(clearedAzure.azureConfigured, false);
  assert.equal(clearedAzure.azureReady, false);
  assert.equal(clearedAzure.ttsProvider, "edge");
  assert.equal(getAiConfig().azureKey, "");

  // Custom TTS settings persist cleanly and redact optional custom API key
  const saved = await store.save({
    ttsProvider: "custom",
    edgeTtsVoice: "zh-CN-YunyangNeural",
    customTtsBaseUrl: "http://127.0.0.1:8880",
    customTtsModel: "kokoro",
    customTtsVoice: "zf_xiaoxiao",
    customTtsApiKey: "custom-secret-token",
    qwenVlModel: "qwen-vl-max",
  });
  assert.equal(saved.ttsProvider, "custom");
  assert.equal(saved.edgeTtsVoice, "zh-CN-YunyangNeural");
  assert.equal(saved.customTtsBaseUrl, "http://127.0.0.1:8880");
  assert.equal(saved.customTtsApiKeyConfigured, true);
  assert.equal("customTtsApiKey" in saved, false);
  assert.equal(JSON.stringify(saved).includes("custom-secret-token"), false);
  assert.equal(getAiConfig().customTtsApiKey, "custom-secret-token");
  assert.equal(getAiConfig().qwenVlModel, "qwen-vl-max");

  const cleared = await store.save({ clearCustomTtsKey: true });
  assert.equal(cleared.customTtsApiKeyConfigured, false);
  assert.equal(getAiConfig().customTtsApiKey, "");
});

test("legacy settings.json with qwen TTS fields loads cleanly and maps to edge or azure", async (t) => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "ppt-legacy-settings-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(directory, "settings.json"),
    JSON.stringify({
      dashscopeApiKey: "bailian-vl-key",
      qwenVlModel: "qwen-vl-plus",
      qwenTtsModel: "qwen3-tts-flash",
      qwenTtsVoice: "Elias",
      qwenTtsInstructions: "旧千问指令",
      ttsProvider: "qwen",
    }),
    { mode: 0o600 },
  );

  const store = createAiSettingsStore(directory);
  const loaded = await store.load();
  assert.equal(loaded.ttsProvider, "edge");
  assert.equal(loaded.qwenConfigured, true);
  assert.equal(loaded.qwenVlModel, "qwen-vl-plus");
  assert.equal("qwenTtsModel" in loaded, false);
  assert.equal("qwenTtsVoice" in loaded, false);
  assert.equal("qwenTtsInstructions" in loaded, false);
  assert.equal(getAiConfig().dashscopeApiKey, "bailian-vl-key");
});

test("importScriptMode defaults to ask, persists valid modes, and rejects invalid values", async (t) => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "ppt-import-mode-settings-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createAiSettingsStore(directory);

  const initial = await store.load();
  assert.equal(initial.importScriptMode, "ask");

  for (const mode of ["vision", "refine", "manual", "ask"]) {
    const saved = await store.save({ importScriptMode: mode });
    assert.equal(saved.importScriptMode, mode);
    assert.equal(getAiConfig().importScriptMode, mode);
  }

  await store.save({ importScriptMode: "vision" });
  const reloaded = createAiSettingsStore(directory);
  assert.equal((await reloaded.load()).importScriptMode, "vision");

  await assert.rejects(reloaded.save({ importScriptMode: "invalid-mode" }));
  assert.equal(getAiConfig().importScriptMode, "vision");
});
