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
  assert.equal(JSON.stringify(saved).includes("test-secret"), false);
  assert.equal(getAiConfig().deepseekApiKey, "test-secret-a");
  const file = path.join(directory, "settings.json");
  if (process.platform !== "win32") assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  await store.save({ deepseekApiKey: "", qwenTtsModel: "custom-tts" });
  const restarted = createAiSettingsStore(directory);
  assert.equal((await restarted.load()).deepseekConfigured, true);
  assert.equal(getAiConfig().qwenTtsModel, "custom-tts");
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
