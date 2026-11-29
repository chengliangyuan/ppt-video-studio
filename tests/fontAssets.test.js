import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  buildFontconfigXml,
  getFontPackRecommendation,
  isAllowedUploadFontFileName,
  prepareLibreOfficeFontconfig,
  resolveFontAssetStatus,
  validateFontBufferHeader,
} from "../server/fontAssets.mjs";
import { buildLibreOfficeSpawnEnv } from "../server/nativePreview.mjs";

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
  await rm(rootDir, { recursive: true, force: true });
});

test("buildLibreOfficeSpawnEnv injects FONTCONFIG_FILE with vendor/office-fonts and user fonts", async (t) => {
  const rootDir = await mkdtemp(path.join(tmpdir(), "ppt-fontconfig-"));
  const vendorFontsDir = path.join(rootDir, "vendor", "office-fonts");
  const userFontsDir = path.join(rootDir, "home-fonts");
  const previewRootDir = path.join(rootDir, "preview-run");
  await mkdir(vendorFontsDir, { recursive: true });
  await mkdir(userFontsDir, { recursive: true });
  await mkdir(previewRootDir, { recursive: true });
  t.after(() => rm(rootDir, { recursive: true, force: true }));

  const { env, fontconfig } = await buildLibreOfficeSpawnEnv({
    previewRootDir,
    projectRoot: rootDir,
    baseEnv: {
      PATH: process.env.PATH || "",
      PPT_VIDEO_STUDIO_FONTS_DIR: userFontsDir,
    },
  });

  assert.equal(env.HOME, previewRootDir);
  assert.equal(env.FONTCONFIG_FILE, fontconfig.configPath);
  const xml = await readFile(fontconfig.configPath, "utf8");
  assert.match(xml, /<include ignore_missing="yes">\/etc\/fonts\/fonts\.conf<\/include>/);
  assert.ok(xml.includes(`<dir>${vendorFontsDir}</dir>`));
  assert.ok(xml.includes(`<dir>${userFontsDir}</dir>`));
  assert.ok(xml.includes(`<cachedir>${fontconfig.cacheDir}</cachedir>`));

  const standaloneXml = buildFontconfigXml({ fontDirs: ["/a&b"], cacheDir: "/cache" });
  assert.ok(standaloneXml.includes("<dir>/a&amp;b</dir>"));
  assert.ok(prepareLibreOfficeFontconfig);
});

test("font upload validation enforces extension, filename safety, and magic header", () => {
  assert.equal(isAllowedUploadFontFileName("SourceHanSans.otf"), true);
  assert.equal(isAllowedUploadFontFileName("Custom-Regular.ttf"), true);
  assert.equal(isAllowedUploadFontFileName("../evil.ttf"), false);
  assert.equal(isAllowedUploadFontFileName(".hidden.ttf"), false);
  assert.equal(isAllowedUploadFontFileName("script.sh"), false);

  const validTtf = Buffer.from([0x00, 0x01, 0x00, 0x00, 0x00, 0x10]);
  const validOtf = Buffer.from("OTTO\x00\x10", "latin1");
  const invalidBytes = Buffer.from("NOT_A_FONT");

  assert.equal(validateFontBufferHeader(validTtf, ".ttf").valid, true);
  assert.equal(validateFontBufferHeader(validOtf, ".otf").valid, true);
  assert.equal(validateFontBufferHeader(invalidBytes, ".ttf").valid, false);
  assert.equal(validateFontBufferHeader(invalidBytes, ".otf").valid, false);
  assert.equal(validateFontBufferHeader(validOtf, ".ttf").valid, false);
});

test("HTTP /api/fonts uploads valid .ttf/.otf fonts, rejects invalid files, and lists installed fonts", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "ppt-fonts-http-"));
  const fontsDir = path.join(dir, "fonts");
  const configDir = path.join(dir, "config");
  const root = fileURLToPath(new URL("../", import.meta.url));
  await mkdir(configDir, { recursive: true });

  const server = spawn(process.execPath, ["server/devServer.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: "0",
      PPT_VIDEO_STUDIO_CONFIG_DIR: configDir,
      PPT_VIDEO_STUDIO_FONTS_DIR: fontsDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  t.after(async () => {
    server.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  });

  const base = await new Promise((resolve, reject) => {
    let output = "";
    server.stdout.on("data", (data) => {
      output += data;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/u);
      if (match) resolve(match[0]);
    });
    server.once("error", reject);
    server.once("exit", () => reject(new Error("Server exited before startup")));
  });

  const initialRes = await fetch(`${base}/api/fonts`);
  assert.equal(initialRes.status, 200);
  assert.deepEqual((await initialRes.json()).files, []);

  // Reject bad magic header
  const badMagicRes = await fetch(`${base}/api/fonts?fileName=fake.ttf`, {
    method: "POST",
    body: Buffer.from("hello world"),
  });
  assert.equal(badMagicRes.status, 400);

  // Reject bad extension
  const badExtRes = await fetch(`${base}/api/fonts?fileName=bad.exe`, {
    method: "POST",
    body: Buffer.from([0x00, 0x01, 0x00, 0x00]),
  });
  assert.equal(badExtRes.status, 400);

  // Upload valid TTF
  const ttfBytes = Buffer.concat([Buffer.from([0x00, 0x01, 0x00, 0x00]), Buffer.alloc(64, 1)]);
  const okTtfRes = await fetch(`${base}/api/fonts?fileName=${encodeURIComponent("演示黑体.ttf")}`, {
    method: "POST",
    body: ttfBytes,
  });
  assert.equal(okTtfRes.status, 200);
  const okTtfJson = await okTtfRes.json();
  assert.equal(okTtfJson.ok, true);
  assert.equal(okTtfJson.file.fileName, "演示黑体.ttf");

  // Upload valid OTF
  const otfBytes = Buffer.concat([Buffer.from("OTTO", "latin1"), Buffer.alloc(64, 2)]);
  const okOtfRes = await fetch(`${base}/api/fonts?fileName=Brand.otf`, {
    method: "POST",
    body: otfBytes,
  });
  assert.equal(okOtfRes.status, 200);

  const listJson = await (await fetch(`${base}/api/fonts`)).json();
  assert.equal(listJson.files.length, 2);
  assert.ok(listJson.files.some((f) => f.fileName === "演示黑体.ttf"));
  assert.ok(listJson.files.some((f) => f.fileName === "Brand.otf"));
});
