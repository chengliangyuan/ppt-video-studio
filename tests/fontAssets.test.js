import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { getFontPackRecommendation, resolveFontAssetStatus } from "../server/fontAssets.mjs";

test("getFontPackRecommendation warns when no bundled fonts are present", () => {
  assert.deepEqual(getFontPackRecommendation({ bundledAvailable: false }), {
    approximate: true,
    warnings: ["当前没有检测到应用内置字体包，遇到 WPS 常用字体缺失时，LibreOffice 仍可能发生换字重排。"],
  });
});

test("resolveFontAssetStatus detects bundled font directories", async () => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "ppt-font-assets-"));
  const fontDir = path.join(rootDir, "vendor", "office-fonts");
  await mkdir(fontDir, { recursive: true });
  await writeFile(path.join(fontDir, "Example.ttf"), "font");

  const status = await resolveFontAssetStatus(rootDir);
  assert.equal(status.available, true);
  assert.equal(status.bundledAvailable, true);
  assert.ok(status.fontFiles >= 1);
  assert.equal(status.sourceLabel, "应用内置字体包已就绪");
  assert.equal(status.approximate, false);
  assert.ok(status.directories.some((entry) => entry.path === fontDir && entry.fontFiles === 1));
});
