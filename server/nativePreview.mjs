import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

import { createSubsetPptxBuffer } from "./pptxSubset.mjs";
import { normalizePptxFontsForRender, normalizePreviewHtmlFonts } from "./pptxFontMap.mjs";
import { preprocessPptxSmartArtForRender } from "./pptxSmartArt.mjs";
import { prepareLibreOfficeFontconfig } from "./fontAssets.mjs";
import { resolvePresentationRenderEngineStatus } from "./renderEngine.mjs";

const execFileAsync = promisify(execFile);
const NATIVE_PREVIEW_CACHE_REVISION = "2026-12-18-smartart-v1";
const PREVIEW_STRATEGIES = {
  libreoffice: {
    engine: "libreoffice-pdf",
    engineLabel: "LibreOffice PDF 渲染",
    fidelity: "high",
    approximate: false,
  },
  quicklook: {
    engine: "quicklook-office",
    engineLabel: "系统 Quick Look 兼容预览",
    fidelity: "medium",
    approximate: true,
  },
};

function supportsQuickLookPreview(platform = process.platform) {
  return platform === "darwin";
}

function getRenderFallbackWarnings(renderEngineStatus) {
  if (Array.isArray(renderEngineStatus?.warnings) && renderEngineStatus.warnings.length > 0) {
    return renderEngineStatus.warnings;
  }

  return ["当前未检测到独立 Office 渲染引擎，复杂 WPS 版式仍可能存在偏差。正式打包时建议内置 LibreOffice 渲染内核。"];
}

function buildFontReplacementWarnings(replacements = []) {
  const seen = new Set();
  return replacements
    .map(({ fromName, toName }) => `渲染时已将 ${fromName} 映射为 ${toName}。`)
    .filter((message) => {
      if (seen.has(message)) {
        return false;
      }
      seen.add(message);
      return true;
    });
}

const LENGTH_PROPERTIES = [
  "top",
  "left",
  "right",
  "bottom",
  "width",
  "height",
  "font-size",
  "margin-top",
  "margin-left",
  "margin-bottom",
  "margin-right",
  "padding-top",
  "padding-left",
  "padding-bottom",
  "padding-right",
  "border-width",
];

function fileNameExists(targetPath) {
  return fs.access(targetPath).then(
    () => true,
    () => false,
  );
}

function sanitizeFileName(fileName) {
  const safeName = path.basename(String(fileName || "deck.pptx")).replace(/[\\/:*?"<>|]/g, "-");
  if (path.extname(safeName)) {
    return safeName;
  }
  return `${safeName}.pptx`;
}

function appendRangeSuffixToFileName(fileName, slideRangeLabel) {
  if (!slideRangeLabel) {
    return fileName;
  }

  const extension = fileName.match(/\.[^.]+$/u)?.[0] || ".pptx";
  const baseName = extension ? fileName.slice(0, -extension.length) : fileName;
  return `${baseName}--pages-${slideRangeLabel}${extension}`;
}

function normalizePreviewRequestSignature(options = {}) {
  const slideIndices = Array.isArray(options.slideIndices)
    ? options.slideIndices
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value >= 0)
        .sort((left, right) => left - right)
    : [];
  const engineHint = String(options.engineHint || "").trim().toLowerCase();

  return {
    slideIndices,
    engineHint,
  };
}

export function createNativePreviewCacheKey(buffer, options = {}) {
  return createHash("sha1")
    .update(buffer)
    .update(NATIVE_PREVIEW_CACHE_REVISION)
    .update(JSON.stringify(normalizePreviewRequestSignature(options)))
    .digest("hex")
    .slice(0, 20);
}

export function buildLibreOfficeUserInstallationArg(profileDir) {
  return `-env:UserInstallation=${pathToFileURL(profileDir).toString()}`;
}

export function normalizeQuickLookPreviewHtml(html) {
  const pattern = new RegExp(
    `((?:${LENGTH_PROPERTIES.map((item) => item.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&")).join("|")})\\s*:\\s*)(-?\\d+(?:\\.\\d+)?)(?=\\s*(?:;|}|\"))`,
    "g",
  );

  return String(html).replace(pattern, (_, prefix, rawValue) => {
    if (rawValue === "0") {
      return `${prefix}0`;
    }
    return `${prefix}${rawValue}px`;
  });
}

export function pickPresentationPreviewStrategy({ renderEngineStatus = null, engineHint = "", platform = process.platform } = {}) {
  if (engineHint === "quicklook" && supportsQuickLookPreview(platform)) {
    return PREVIEW_STRATEGIES.quicklook;
  }

  if (renderEngineStatus?.available && String(renderEngineStatus.binaryPath || "").trim()) {
    return PREVIEW_STRATEGIES.libreoffice;
  }

  return PREVIEW_STRATEGIES.quicklook;
}

export function countQuickLookSlides(html) {
  return [...String(html).matchAll(/<div class="slide"/g)].length;
}

export function extractQuickLookSlideSize(html) {
  const match = String(html).match(
    /div\.slide,\s*div\.loading-slide\s*\{\s*width:\s*(\d+(?:\.\d+)?)px;\s*height:\s*(\d+(?:\.\d+)?)px;/,
  );

  if (!match) {
    return {
      width: 1280,
      height: 720,
    };
  }

  return {
    width: Math.round(Number(match[1]) || 1280),
    height: Math.round(Number(match[2]) || 720),
  };
}

function buildPreviewManifest({
  cacheKey,
  safeFileName,
  bundleName,
  html,
  strategy,
  fallbackFrom = "",
  warnings = [],
  sourceSlideIndices = [],
  totalSlideCount = 0,
  partial = false,
}) {
  return {
    id: cacheKey,
    sourceFileName: safeFileName,
    slideCount: countQuickLookSlides(html),
    slideSize: extractQuickLookSlideSize(html),
    htmlUrl: `/generated/native-preview/${cacheKey}/${encodeURIComponent(bundleName)}/Preview.normalized.html`,
    bundleUrl: `/generated/native-preview/${cacheKey}/${encodeURIComponent(bundleName)}/`,
    engine: strategy.engine,
    engineLabel: strategy.engineLabel,
    fidelity: strategy.fidelity,
    approximate: strategy.approximate,
    fallbackFrom,
    fallbackLabel: fallbackFrom ? (PREVIEW_STRATEGIES[fallbackFrom]?.engineLabel || "") : "",
    warnings,
    sourceSlideIndices,
    totalSlideCount,
    partial,
  };
}

function encodePathSegmentPath(relativePath) {
  return String(relativePath)
    .split(path.sep)
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function buildPdfPreviewManifest({
  cacheKey,
  safeFileName,
  previewRootDir,
  pdfPath,
  strategy,
  fallbackFrom = "",
  warnings = [],
  sourceSlideIndices = [],
  totalSlideCount = 0,
  partial = false,
}) {
  const relativePdfPath = encodePathSegmentPath(path.relative(previewRootDir, pdfPath));

  return {
    id: cacheKey,
    sourceFileName: safeFileName,
    slideCount: 0,
    slideSize: {
      width: 0,
      height: 0,
    },
    pdfUrl: `/generated/native-preview/${cacheKey}/${relativePdfPath}`,
    bundleUrl: `/generated/native-preview/${cacheKey}/`,
    engine: strategy.engine,
    engineLabel: strategy.engineLabel,
    fidelity: strategy.fidelity,
    approximate: strategy.approximate,
    fallbackFrom,
    fallbackLabel: fallbackFrom ? (PREVIEW_STRATEGIES[fallbackFrom]?.engineLabel || "") : "",
    warnings,
    sourceSlideIndices,
    totalSlideCount,
    partial,
  };
}

async function prepareQuickLookBundle({
  previewRootDir,
  sourcePath,
  safeFileName,
  cacheKey,
  strategy,
  fallbackFrom = "",
  warnings = [],
  sourceSlideIndices = [],
  totalSlideCount = 0,
  partial = false,
}) {
  if (!supportsQuickLookPreview()) {
    throw new Error("当前系统不支持 Quick Look 兼容预览，请改用 LibreOffice PDF 渲染。");
  }

  await execFileAsync("/usr/bin/qlmanage", ["-o", previewRootDir, "-p", sourcePath]);

  const entries = await fs.readdir(previewRootDir);
  const bundleName = entries.find((entry) => entry.endsWith(".qlpreview"));
  if (!bundleName) {
    throw new Error("系统没有生成可用的 Quick Look 原生预览。");
  }

  const bundleDir = path.join(previewRootDir, bundleName);
  const previewHtmlPath = path.join(bundleDir, "Preview.html");
  let html = await fs.readFile(previewHtmlPath, "utf8");
  const normalizedPreviewFonts = normalizePreviewHtmlFonts(html);
  html = normalizedPreviewFonts.html;
  html = await convertPdfAttachments(bundleDir, html);
  html = normalizeQuickLookPreviewHtml(html);

  const normalizedHtmlName = "Preview.normalized.html";
  await fs.writeFile(path.join(bundleDir, normalizedHtmlName), html, "utf8");

  return buildPreviewManifest({
    cacheKey,
    safeFileName,
    bundleName,
    html,
    strategy,
    fallbackFrom,
    warnings,
    ...(
      normalizedPreviewFonts.replacements.length > 0
        ? { warnings: [...buildFontReplacementWarnings(normalizedPreviewFonts.replacements), ...warnings] }
        : {}
    ),
    sourceSlideIndices,
    totalSlideCount,
    partial,
  });
}

export async function buildLibreOfficeSpawnEnv({ previewRootDir, projectRoot = "", baseEnv = process.env } = {}) {
  const fontconfig = await prepareLibreOfficeFontconfig({
    projectRoot,
    workDir: previewRootDir,
    env: baseEnv,
  });

  // 通过 FONTCONFIG_FILE 把 vendor/office-fonts 与 $HOME/fonts 真正注入给 soffice，
  // 即使下面为了隔离 LibreOffice 配置把 HOME 指向 previewRootDir，fontconfig 仍能加载自定义字体与系统字体。
  const env = {
    ...baseEnv,
    HOME: previewRootDir,
    FONTCONFIG_FILE: fontconfig.configPath,
  };

  return {
    env,
    fontconfig,
  };
}

export async function convertPresentationToPdfWithLibreOffice({
  previewRootDir,
  safeFileName,
  sourcePath,
  libreOfficeBinary,
  projectRoot = "",
}) {
  const convertDir = path.join(previewRootDir, "libreoffice-pdf");
  const profileDir = path.join(previewRootDir, "libreoffice-profile");
  await fs.mkdir(convertDir, { recursive: true });
  await fs.mkdir(profileDir, { recursive: true });

  const { env } = await buildLibreOfficeSpawnEnv({
    previewRootDir,
    projectRoot,
    baseEnv: process.env,
  });

  await execFileAsync(
    libreOfficeBinary,
    [
      buildLibreOfficeUserInstallationArg(profileDir),
      "--headless",
      "--nologo",
      "--nodefault",
      "--nolockcheck",
      "--norestore",
      "--convert-to",
      "pdf",
      "--outdir",
      convertDir,
      sourcePath,
    ],
    {
      timeout: 180000,
      killSignal: "SIGKILL",
      maxBuffer: 16 * 1024 * 1024,
      env,
    },
  );

  const expectedPdfName = `${path.basename(safeFileName, path.extname(safeFileName))}.pdf`;
  const expectedPdfPath = path.join(convertDir, expectedPdfName);
  if (await fileNameExists(expectedPdfPath)) {
    return expectedPdfPath;
  }

  const entries = await fs.readdir(convertDir);
  const actualPdfName = entries.find((entry) => entry.toLowerCase().endsWith(".pdf"));
  if (!actualPdfName) {
    throw new Error("LibreOffice 没有生成可用的 PDF。");
  }

  return path.join(convertDir, actualPdfName);
}

async function convertPdfAttachments(bundleDir, html) {
  const files = await fs.readdir(bundleDir);
  const pdfFiles = files.filter((fileName) => fileName.toLowerCase().endsWith(".pdf"));
  let rewrittenHtml = html;

  for (const pdfFileName of pdfFiles) {
    const pngFileName = `${pdfFileName}.png`;
    const pdfPath = path.join(bundleDir, pdfFileName);
    const pngPath = path.join(bundleDir, pngFileName);

    if (!(await fileNameExists(pngPath))) {
      await execFileAsync("/usr/bin/sips", ["-s", "format", "png", pdfPath, "--out", pngPath]);
    }

    rewrittenHtml = rewrittenHtml.replaceAll(pdfFileName, pngFileName);
  }

  return rewrittenHtml;
}

export async function ensureNativePreviewBundle({
  buffer,
  fileName,
  generatedPreviewDir,
  slideIndices = [],
  engineHint = "",
  preprocessSmartArt = true,
}) {
  if (!buffer || buffer.length === 0) {
    throw new Error("没有收到可生成原生预览的 PPT 文件。");
  }

  const subset = createSubsetPptxBuffer(buffer, slideIndices);
  const smartArtProcessed = preprocessSmartArt
    ? preprocessPptxSmartArtForRender(subset.buffer)
    : { buffer: subset.buffer, changed: false, replacedCount: 0, replacedSlides: [] };
  const normalizedFonts = normalizePptxFontsForRender(smartArtProcessed.buffer);
  const fontReplacementWarnings = buildFontReplacementWarnings(normalizedFonts.replacements);
  const safeFileName = appendRangeSuffixToFileName(sanitizeFileName(fileName), subset.partial ? subset.slideRangeLabel : "");
  const cacheKey = createNativePreviewCacheKey(buffer, {
    slideIndices: subset.partial ? subset.selectedIndices : [],
    engineHint,
  });
  const previewRootDir = path.join(generatedPreviewDir, cacheKey);
  const manifestPath = path.join(previewRootDir, "manifest.json");
  const projectRoot = path.resolve(generatedPreviewDir, "..", "..");
  const renderEngineStatus = await resolvePresentationRenderEngineStatus(projectRoot);
  const preferredStrategy = pickPresentationPreviewStrategy({ renderEngineStatus, engineHint });

  if (await fileNameExists(manifestPath)) {
    let cachedManifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    if (cachedManifest.sourceFileName !== safeFileName) {
      cachedManifest = {
        ...cachedManifest,
        sourceFileName: safeFileName,
      };
      await fs.writeFile(manifestPath, JSON.stringify(cachedManifest, null, 2), "utf8");
    }

    if (preferredStrategy.engine === PREVIEW_STRATEGIES.libreoffice.engine && cachedManifest.engine !== preferredStrategy.engine) {
      await fs.rm(previewRootDir, { recursive: true, force: true });
    } else {
      return cachedManifest;
    }
  }

  await fs.mkdir(previewRootDir, { recursive: true });
  const sourcePath = path.join(previewRootDir, safeFileName);
  if (!(await fileNameExists(sourcePath))) {
    // 保留 native-preview 里的原始 PPTX 文件本体，不写入 SmartArt 预处理或字体改写后的副本。
    await fs.writeFile(sourcePath, subset.buffer);
  }

  const needsRenderWorkingCopy = smartArtProcessed.changed || normalizedFonts.changed;
  const renderWorkDir = needsRenderWorkingCopy ? path.join(previewRootDir, ".render-work") : "";
  const renderSourcePath = needsRenderWorkingCopy ? path.join(renderWorkDir, safeFileName) : sourcePath;

  let manifest = null;
  try {
    if (needsRenderWorkingCopy) {
      await fs.mkdir(renderWorkDir, { recursive: true });
      await fs.writeFile(renderSourcePath, normalizedFonts.buffer);
    }

    if (preferredStrategy.engine === PREVIEW_STRATEGIES.libreoffice.engine) {
      try {
        const pdfPath = await convertPresentationToPdfWithLibreOffice({
          previewRootDir,
          safeFileName,
          sourcePath: renderSourcePath,
          libreOfficeBinary: renderEngineStatus.binaryPath,
          projectRoot,
        });
        manifest = buildPdfPreviewManifest({
          previewRootDir,
          pdfPath,
          safeFileName,
          cacheKey,
          strategy: PREVIEW_STRATEGIES.libreoffice,
          sourceSlideIndices: subset.partial ? subset.selectedIndices : [],
          totalSlideCount: subset.totalSlides,
          partial: subset.partial,
        });
      } catch (error) {
        if (!supportsQuickLookPreview()) {
          throw new Error(
            error instanceof Error
              ? `LibreOffice 渲染失败，且当前系统不支持 Quick Look 回退：${error.message}`
              : "LibreOffice 渲染失败，且当前系统不支持 Quick Look 回退。",
          );
        }

        manifest = await prepareQuickLookBundle({
          previewRootDir,
          sourcePath: renderSourcePath,
          safeFileName,
          cacheKey,
          strategy: PREVIEW_STRATEGIES.quicklook,
          fallbackFrom: "libreoffice",
          warnings: [
            ...fontReplacementWarnings,
            error instanceof Error ? error.message : "LibreOffice 渲染失败，已回退到系统兼容预览。",
            ...getRenderFallbackWarnings(renderEngineStatus),
          ],
          sourceSlideIndices: subset.partial ? subset.selectedIndices : [],
          totalSlideCount: subset.totalSlides,
          partial: subset.partial,
        });
      }
    } else {
      if (!supportsQuickLookPreview()) {
        throw new Error("当前系统没有可用的独立 Office 渲染内核，请先打包或配置 LibreOffice。");
      }

      manifest = await prepareQuickLookBundle({
        previewRootDir,
        sourcePath: renderSourcePath,
        safeFileName,
        cacheKey,
        strategy: PREVIEW_STRATEGIES.quicklook,
        warnings: [
          ...fontReplacementWarnings,
          ...getRenderFallbackWarnings(renderEngineStatus),
        ],
        sourceSlideIndices: subset.partial ? subset.selectedIndices : [],
        totalSlideCount: subset.totalSlides,
        partial: subset.partial,
      });
    }
  } finally {
    if (renderWorkDir) {
      await fs.rm(renderWorkDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  if (normalizedFonts.replacements.length > 0) {
    manifest = {
      ...manifest,
      warnings: [...fontReplacementWarnings, ...(Array.isArray(manifest.warnings) ? manifest.warnings : [])],
    };
  }

  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf8");
  return manifest;
}
