import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { getRenderEngineRecommendation, resolvePresentationRenderEngineStatus } from "../server/renderEngine.mjs";

test("getRenderEngineRecommendation flags Quick Look as approximate when no renderer exists", () => {
  assert.deepEqual(getRenderEngineRecommendation({ available: false }), {
    preferredEngine: "quicklook-office",
    preferredEngineLabel: "系统 Quick Look 兼容预览",
    approximate: true,
    warnings: ["当前未检测到独立 Office 渲染内核，复杂 WPS 排版仍可能存在偏差。正式打包时建议内置 LibreOffice 渲染器。"],
  });
});

test("resolvePresentationRenderEngineStatus detects a bundled renderer binary", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "ppt-render-engine-"));
  const bundledDir = path.join(rootDir, "vendor", "office-renderer");
  const executableName = process.platform === "win32" ? "soffice.exe" : "soffice";
  const bundledBinaryPath = path.join(bundledDir, executableName);

  await mkdir(bundledDir, { recursive: true });
  await writeFile(bundledBinaryPath, "");

  const status = await resolvePresentationRenderEngineStatus(rootDir);
  assert.equal(status.available, true);
  assert.equal(status.source, "bundled");
  assert.equal(status.binaryPath, bundledBinaryPath);
  assert.equal(status.preferredEngineLabel, "LibreOffice PDF 渲染");
  assert.equal(status.approximate, false);
});
