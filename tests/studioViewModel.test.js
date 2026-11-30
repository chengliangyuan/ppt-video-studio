import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  buildRouteHash,
  getEngineStatusBadge,
  getImportScriptCardOptions,
  getLegacyProviderOverrideInfo,
  getNarrationSourceLabel,
  getPrimaryActionState,
  getSaveStatusMeta,
  getSlideFirstSentenceSummary,
  getSlideStatusState,
  matchExportsWithProjects,
  parseRouteHash,
  summarizeRenderQueue,
} from "../src/studioViewModel.js";
import {
  buildRenderPlan,
  generateSrtCaptions,
  markManualNarrationApproved,
  markManualNarrationEdited,
  normalizeProjectDraft,
} from "../src/studioModel.js";

test("hash router parses and builds canonical v2 routes", () => {
  assert.deepEqual(parseRouteHash(""), { view: "projects", projectId: "" });
  assert.deepEqual(parseRouteHash("#/projects"), { view: "projects", projectId: "" });
  assert.deepEqual(parseRouteHash("#/exports"), { view: "exports", projectId: "" });
  assert.deepEqual(parseRouteHash("#/settings"), { view: "settings", projectId: "" });
  assert.deepEqual(parseRouteHash("#/editor"), { view: "editor", projectId: "" });
  assert.deepEqual(parseRouteHash("#/editor/project-123"), { view: "editor", projectId: "project-123" });
  assert.deepEqual(parseRouteHash("#/unknown"), { view: "projects", projectId: "" });

  assert.equal(buildRouteHash("projects"), "#/projects");
  assert.equal(buildRouteHash("exports"), "#/exports");
  assert.equal(buildRouteHash("settings"), "#/settings");
  assert.equal(buildRouteHash("editor"), "#/editor");
  assert.equal(buildRouteHash("editor", "proj_1"), "#/editor/proj_1");
});

test("getPrimaryActionState provides single source of truth for desktop topbar and mobile bar", () => {
  const empty = getPrimaryActionState({ project: null, renderJob: { status: "idle" }, snapshotCount: 0 });
  assert.equal(empty.disabled, true);
  assert.equal(empty.label, "生成视频");

  const project = { id: "p1", slides: [{ id: "s1" }] };
  const waitingSnaps = getPrimaryActionState({ project, renderJob: { status: "idle" }, snapshotCount: 0 });
  assert.equal(waitingSnaps.disabled, true);
  assert.equal(waitingSnaps.label, "等待页图...");

  const ready = getPrimaryActionState({ project, renderJob: { status: "idle" }, snapshotCount: 1 });
  assert.equal(ready.disabled, false);
  assert.equal(ready.label, "生成视频");

  const running = getPrimaryActionState({
    project,
    renderJob: { status: "running", progress: 0.64, message: "合成中" },
    snapshotCount: 1,
  });
  assert.equal(running.disabled, true);
  assert.equal(running.running, true);
  assert.equal(running.label, "生成中 64%");

  const failed = getPrimaryActionState({
    project,
    renderJob: { status: "error", error: "渲染异常" },
    snapshotCount: 1,
  });
  assert.equal(failed.disabled, false);
  assert.equal(failed.isError, true);
  assert.equal(failed.label, "重试生成视频");
});

test("slide status dot and first-sentence summary follow v2 three-state rules", () => {
  assert.equal(getSlideStatusState({ narration: "", narrationSource: "template", narrationLocked: false }).state, "draft");
  assert.equal(getSlideStatusState({ narration: "模板初稿。", narrationSource: "template", narrationLocked: false }).state, "draft");
  assert.equal(getSlideStatusState({ narration: "AI 润色稿。", narrationSource: "ai", narrationLocked: false }).state, "ready");
  assert.equal(getSlideStatusState({ narration: "人工改稿。", narrationSource: "manual", narrationLocked: false }).state, "ready");
  const externalStatus = getSlideStatusState({
    narration: "外部润色稿。",
    narrationSource: "external",
    narrationLocked: false,
  });
  assert.equal(externalStatus.state, "ready");
  assert.equal(externalStatus.label, "外部润色导入");
  assert.equal(getNarrationSourceLabel({ narrationSource: "external", narrationProvider: "deepseek" }), "外部润色导入");
  assert.equal(getNarrationSourceLabel({ narrationSource: "template" }), "本地模板");
  assert.equal(getNarrationSourceLabel({ narrationSource: "manual" }), "人工修改");
  assert.equal(getNarrationSourceLabel({ narrationSource: "ai", narrationProvider: "deepseek" }), "DeepSeek");
  assert.equal(getSlideStatusState({ narration: "锁定稿。", narrationSource: "template", narrationLocked: true }).state, "locked");

  const emptySummary = getSlideFirstSentenceSummary({ narration: "   ", narrationSource: "template" });
  assert.equal(emptySummary.isEmpty, true);
  assert.equal(emptySummary.text, "未写稿");

  const templateSummary = getSlideFirstSentenceSummary({ narration: "第一句。第二句。", narrationSource: "template" });
  assert.equal(templateSummary.prefix, "模板 · ");
  assert.equal(templateSummary.text, "第一句。");

  const aiSummary = getSlideFirstSentenceSummary({ narration: "开场白！正文内容。", narrationSource: "ai" });
  assert.equal(aiSummary.prefix, "");
  assert.equal(aiSummary.text, "开场白！");
});

test("engine status badge and legacy ttsProvider compatibility info derive accurately", () => {
  assert.equal(getEngineStatusBadge({ ttsProvider: "edge" }).label, "Edge 免费");
  assert.equal(getEngineStatusBadge({ ttsProvider: "azure", azureReady: true, azureRegion: "eastasia" }).label, "Azure 官方");
  assert.equal(getEngineStatusBadge({ ttsProvider: "custom", customTtsBaseUrl: "http://127.0.0.1:8880" }).label, "自定义 TTS");

  assert.equal(getLegacyProviderOverrideInfo({ ttsProvider: "" }, { ttsProvider: "edge" }), null);
  assert.equal(getLegacyProviderOverrideInfo({ ttsProvider: "edge" }, { ttsProvider: "edge" }), null);
  const diff = getLegacyProviderOverrideInfo({ ttsProvider: "edge" }, { ttsProvider: "azure", azureReady: true });
  assert.deepEqual(diff, { providerId: "edge", label: "Edge 免费", globalLabel: "Azure 官方" });
});

test("import script card options enforce API key and snapshot prerequisites", () => {
  const none = getImportScriptCardOptions({ qwenConfigured: false, deepseekConfigured: false }, { hasServerSnapshots: true });
  assert.equal(none.vision.disabled, true);
  assert.equal(none.refine.disabled, true);
  assert.equal(none.manual.disabled, false);

  const deepseekOnly = getImportScriptCardOptions({ qwenConfigured: false, deepseekConfigured: true }, { hasServerSnapshots: true });
  assert.equal(deepseekOnly.vision.disabled, true);
  assert.equal(deepseekOnly.refine.disabled, false);

  const qwenNoSnaps = getImportScriptCardOptions({ qwenConfigured: true, deepseekConfigured: false }, { hasServerSnapshots: false });
  assert.equal(qwenNoSnaps.vision.disabled, true);
  assert.equal(qwenNoSnaps.refine.disabled, false);

  const allReady = getImportScriptCardOptions({ qwenConfigured: true, deepseekConfigured: true }, { hasServerSnapshots: true });
  assert.equal(allReady.vision.disabled, false);
  assert.equal(allReady.refine.disabled, false);
});

test("matchExportsWithProjects links exports to project covers/durations and summarizeRenderQueue computes chip", () => {
  const matched = matchExportsWithProjects(
    [
      { fileName: "demo.mp4", sizeBytes: 1000, modifiedAt: "2026-11-30T01:00:00.000Z" },
      { fileName: "orphan.mp4", sizeBytes: 2000, modifiedAt: "2026-11-29T01:00:00.000Z" },
    ],
    [
      {
        id: "proj-1",
        title: "示例",
        displayTitle: "示例课件",
        videoFileName: "demo.mp4",
        snapshotCount: 4,
        totalDurationSec: 95,
        savedAt: "2026-11-30T01:00:00.000Z",
      },
    ],
  );

  assert.equal(matched[0].projectId, "proj-1");
  assert.equal(matched[0].projectTitle, "示例课件");
  assert.equal(matched[0].durationSec, 95);
  assert.match(matched[0].coverUrl, /\/api\/projects\/proj-1\/snapshots\/0001\.png/);

  assert.equal(matched[1].projectId, "");
  assert.equal(matched[1].coverUrl, "");
  assert.equal(matched[1].durationSec, 0);

  const queue = summarizeRenderQueue([
    { status: "done" },
    { status: "running" },
    { status: "queued" },
  ]);
  assert.equal(queue.activeCount, 2);
  assert.equal(queue.chipLabel, "渲染中 2/3");

  assert.equal(getSaveStatusMeta("saving").label, "保存中...");
  assert.match(getSaveStatusMeta("dirty").label, /未保存/);
  assert.match(getSaveStatusMeta("error").label, /保存失败/);
});

test("v2 flat frontend assets serve HTTP 200 and v1.4.0 legacy project round-trips cleanly", { timeout: 20000 }, async (t) => {
  const workDir = await fs.mkdtemp(path.join(tmpdir(), "ppt-v2-compat-"));
  const projectsDir = path.join(workDir, "projects");
  const configDir = path.join(workDir, "config");
  const exportsDir = path.join(workDir, "Downloads");
  await Promise.all([
    fs.mkdir(projectsDir, { recursive: true }),
    fs.mkdir(configDir, { recursive: true }),
    fs.mkdir(exportsDir, { recursive: true }),
  ]);

  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = spawn(process.execPath, ["server/devServer.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: "0",
      PPT_VIDEO_STUDIO_PROJECTS_DIR: projectsDir,
      PPT_VIDEO_STUDIO_CONFIG_DIR: configDir,
      PPT_VIDEO_STUDIO_EXPORTS_DIR: exportsDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  t.after(async () => {
    server.kill();
    await exited;
    await fs.rm(workDir, { recursive: true, force: true });
  });

  const base = await new Promise((resolve, reject) => {
    let output = "";
    server.stdout.on("data", (data) => {
      output += data;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/u);
      if (match) resolve(match[0]);
    });
    server.once("error", reject);
    server.once("exit", () => reject(new Error("Test server exited before startup")));
  });

  // 1. All flat v2 frontend modules serve 200 via unmodified httpSecurity.mjs
  for (const assetPath of [
    "/",
    "/index.html",
    "/styles.css",
    "/src/main.js",
    "/src/apiSettings.js",
    "/src/studioModel.js",
    "/src/scriptExchange.js",
    "/src/projectLibrary.js",
    "/src/studioViewModel.js",
    "/src/viewProjects.js",
    "/src/viewEditor.js",
    "/src/viewExports.js",
  ]) {
    const res = await fetch(`${base}${assetPath}`);
    assert.equal(res.status, 200, `Expected 200 for ${assetPath}`);
  }

  // 2. Verify styles.css enforces v2 flat visual constraints (no gradients, no glassmorphism)
  const css = await fs.readFile(path.join(root, "styles.css"), "utf8");
  assert.doesNotMatch(css, /linear-gradient|radial-gradient|backdrop-filter/i);
  assert.match(css, /#0f766e/i);

  // 3. v1.4.0 legacy project open -> edit -> save -> render plan / SRT round-trip
  const legacyV14Project = {
    id: "legacy-v14-course",
    title: "v1.4 旧版安全培训",
    displayTitle: "v1.4 旧版安全培训解读",
    sourceFileName: "v14-safety.pptx",
    ttsProvider: "edge",
    edgeVoice: "zh-CN-YunyangNeural",
    captionStyleId: "glass-box",
    videoExportMode: "compatible",
    transition: "fade",
    sentencePauseMs: 250,
    slidePauseMs: 450,
    subtitleEnabled: true,
    autoNarration: true,
    slides: [
      {
        id: "slide-1",
        index: 1,
        title: "封面页",
        sceneLabel: "方案介绍",
        visualHint: "封面停留",
        bodyPoints: [],
        narration: "欢迎来到旧版安全培训课程。",
        durationSec: 8,
        narrationSource: "ai",
        narrationProvider: "deepseek",
        narrationLocked: false,
      },
      {
        id: "slide-2",
        index: 2,
        title: "核心规范",
        sceneLabel: "制度说明",
        visualHint: "重点对照",
        bodyPoints: ["规范操作流程", "严格佩戴防护装备"],
        narration: "第二页强调核心规范与防护要求。",
        durationSec: 10,
        narrationSource: "manual",
        narrationLocked: true,
      },
    ],
  };

  // Persist v1.4.0 project to server
  const saveRes = await fetch(`${base}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: legacyV14Project.id, project: legacyV14Project }),
  });
  assert.equal(saveRes.status, 200);

  // Open via GET /api/projects/:id and normalize
  const loadRes = await fetch(`${base}/api/projects/${legacyV14Project.id}`);
  assert.equal(loadRes.status, 200);
  const loadedPayload = await loadRes.json();
  const opened = normalizeProjectDraft(loadedPayload.project);
  assert.equal(opened.ttsProvider, "edge");
  assert.equal(opened.slides.length, 2);
  assert.equal(opened.slides[1].narrationLocked, true);

  // Edit narration + lock + rename (dual-write title & displayTitle) + clear legacy ttsProvider
  markManualNarrationEdited(opened.slides[0], "欢迎来到升级后的 v2 安全培训课程。");
  markManualNarrationApproved(opened.slides[0]);
  opened.title = "安全培训 2026 版";
  opened.displayTitle = "安全培训 2026 版";
  opened.ttsProvider = "";

  const updateRes = await fetch(`${base}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: opened.id, project: opened }),
  });
  assert.equal(updateRes.status, 200);

  const reloaded = normalizeProjectDraft((await (await fetch(`${base}/api/projects/${opened.id}`)).json()).project);
  assert.equal(reloaded.title, "安全培训 2026 版");
  assert.equal(reloaded.displayTitle, "安全培训 2026 版");
  assert.equal(reloaded.ttsProvider, "");
  assert.equal(reloaded.slides[0].narrationLocked, true);
  assert.match(reloaded.slides[0].narration, /升级后的 v2/);

  // Plan & SRT export still work identically
  const plan = buildRenderPlan(reloaded);
  assert.equal(plan.totals.slideCount, 2);
  assert.equal(plan.project.title, "安全培训 2026 版");
  const srt = generateSrtCaptions(reloaded);
  assert.match(srt, /欢迎来到升级后的 v2 安全培训课程。/);

  // Re-generate submission path: upload minimal 1x1 PNG snapshots + submit stored-project render job (202 Accepted)
  const png1x1 = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  for (let i = 0; i < reloaded.slides.length; i += 1) {
    const snapRes = await fetch(`${base}/api/render/snapshot?projectId=${encodeURIComponent(reloaded.id)}&index=${i}`, {
      method: "POST",
      headers: { "Content-Type": "image/png" },
      body: png1x1,
    });
    assert.equal(snapRes.status, 200);
  }
  const renderSubmitRes = await fetch(`${base}/api/render/video-fast`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fromStoredProject: true, projectId: reloaded.id }),
  });
  assert.equal(renderSubmitRes.status, 202);
  const renderJobPayload = await renderSubmitRes.json();
  assert.equal(renderJobPayload.ok, true);
  assert.equal(renderJobPayload.projectId, reloaded.id);
  assert.ok(renderJobPayload.jobId);
});
