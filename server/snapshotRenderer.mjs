import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { ensureNativePreviewBundle } from "./nativePreview.mjs";
import { resolvePresentationRenderEngineStatus } from "./renderEngine.mjs";

const execFileAsync = promisify(execFile);

export const SNAPSHOT_TARGET_WIDTH = 1920;
export const SNAPSHOT_TARGET_HEIGHT = 1080;
export const PDFTOPPM_DPI = 150;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const NORMALIZE_CONCURRENCY = 2;

export function isValidSnapshotProjectId(value) {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed !== value) {
    return false;
  }
  return /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/u.test(trimmed);
}

export function isValidSnapshotFileName(fileName) {
  return typeof fileName === "string" && /^\d{4}\.png$/u.test(fileName);
}

export function validatePptxBuffer(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (bytes.length < 4) {
    return { valid: false, reason: "PPTX 文件内容为空或已损坏。" };
  }
  const isZip =
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08));
  if (!isZip) {
    return { valid: false, reason: "上传的文件不是有效的 PPTX（ZIP）格式。" };
  }
  return { valid: true };
}

export function validatePdfBuffer(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (bytes.length < 5) {
    return { valid: false, reason: "PDF 文件内容为空或已损坏。" };
  }
  const head = bytes.subarray(0, Math.min(bytes.length, 1024)).toString("latin1");
  if (!head.includes("%PDF-")) {
    return { valid: false, reason: "上传的文件不是有效的 PDF 格式（缺少 %PDF- 文件头）。" };
  }
  return { valid: true };
}

export function readPngDimensions(buffer) {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { width: 0, height: 0 };
  }
  if (bytes.subarray(12, 16).toString("ascii") !== "IHDR") {
    return { width: 0, height: 0 };
  }
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
  };
}

export function parsePdftoppmOutputFiles(entries, prefix) {
  const escaped = String(prefix || "page").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`^${escaped}-(\\d+)\\.png$`, "u");
  return Array.from(entries || [])
    .map((name) => {
      const match = String(name || "").match(pattern);
      if (!match) {
        return null;
      }
      return {
        name: String(name),
        pageNumber: Number(match[1]),
      };
    })
    .filter(Boolean)
    .sort((left, right) => left.pageNumber - right.pageNumber)
    .map((item) => item.name);
}

async function fileExists(targetPath) {
  if (!targetPath) {
    return false;
  }
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function resolvePdftoppmBinary(env = process.env) {
  const candidates = [
    env?.PDFTOPPM_PATH,
    "/usr/bin/pdftoppm",
    "/usr/local/bin/pdftoppm",
    "/opt/homebrew/bin/pdftoppm",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (await fileExists(candidate)) {
      return candidate;
    }
  }

  try {
    const { stdout } = await execFileAsync(process.platform === "win32" ? "where" : "which", ["pdftoppm"]);
    const resolved = String(stdout || "")
      .split(/\r?\n/u)
      .map((item) => item.trim())
      .find(Boolean);
    if (resolved && (await fileExists(resolved))) {
      return resolved;
    }
  } catch {
    // pdftoppm not in PATH
  }

  return "";
}

async function mapWithLimit(items, limit, worker) {
  const list = Array.from(items || []);
  const results = new Array(list.length);
  const workerCount = Math.max(1, Math.min(limit, list.length));
  let cursor = 0;

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < list.length) {
        const index = cursor;
        cursor += 1;
        results[index] = await worker(list[index], index);
      }
    }),
  );

  return results;
}

async function normalizePngToTargetSize(inputPath, outputPath, ffmpegBin) {
  const inputBytes = await fs.readFile(inputPath);
  const current = readPngDimensions(inputBytes);
  if (current.width === SNAPSHOT_TARGET_WIDTH && current.height === SNAPSHOT_TARGET_HEIGHT) {
    await fs.copyFile(inputPath, outputPath);
    return current;
  }

  if (ffmpegBin) {
    await fs.chmod(ffmpegBin, 0o755).catch(() => undefined);
    await execFileAsync(
      ffmpegBin,
      [
        "-y",
        "-i",
        inputPath,
        "-vf",
        `scale=${SNAPSHOT_TARGET_WIDTH}:${SNAPSHOT_TARGET_HEIGHT}:force_original_aspect_ratio=decrease,pad=${SNAPSHOT_TARGET_WIDTH}:${SNAPSHOT_TARGET_HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=0f1616`,
        "-frames:v",
        "1",
        outputPath,
      ],
      { maxBuffer: 16 * 1024 * 1024 },
    );
    const normalizedBytes = await fs.readFile(outputPath);
    return readPngDimensions(normalizedBytes);
  }

  await fs.copyFile(inputPath, outputPath);
  return current;
}

async function clearExistingSnapshots(snapshotsDir) {
  try {
    const entries = await fs.readdir(snapshotsDir);
    await Promise.all(
      entries
        .filter((name) => isValidSnapshotFileName(name))
        .map((name) => fs.unlink(path.join(snapshotsDir, name)).catch(() => undefined)),
    );
  } catch (error) {
    if (error?.code !== "ENOENT") {
      throw error;
    }
  }
}

export async function renderPdfFileToSnapshots({
  pdfPath,
  projectId,
  snapshotsDir,
  ffmpegBin = "",
  pdftoppmBin = "",
  workRootDir,
}) {
  if (!isValidSnapshotProjectId(projectId)) {
    const error = new Error("projectId 格式无效，仅允许字母、数字、连字符和下划线。");
    error.statusCode = 400;
    throw error;
  }

  const resolvedPdftoppm = pdftoppmBin || (await resolvePdftoppmBinary());
  if (!resolvedPdftoppm) {
    const error = new Error("服务端未安装 pdftoppm（poppler-utils），无法直出页图。请降级使用浏览器 PDF 渲染或安装 poppler-utils。");
    error.code = "PDFTOPPM_MISSING";
    error.statusCode = 501;
    throw error;
  }

  const runDir = path.join(workRootDir, `pdftoppm-${projectId}-${randomUUID().slice(0, 8)}`);
  const outPrefix = path.join(runDir, "page");
  await fs.mkdir(runDir, { recursive: true });
  await fs.mkdir(snapshotsDir, { recursive: true });

  try {
    await execFileAsync(
      resolvedPdftoppm,
      ["-png", "-r", String(PDFTOPPM_DPI), pdfPath, outPrefix],
      {
        timeout: 180000,
        maxBuffer: 16 * 1024 * 1024,
      },
    );

    const rawEntries = await fs.readdir(runDir);
    const pageFiles = parsePdftoppmOutputFiles(rawEntries, "page");
    if (pageFiles.length === 0) {
      throw new Error("pdftoppm 未能从 PDF 导出任何页面图片。");
    }

    await clearExistingSnapshots(snapshotsDir);
    const cacheBust = Date.now();

    const snapshots = await mapWithLimit(pageFiles, NORMALIZE_CONCURRENCY, async (pageFileName, index) => {
      const targetFileName = `${String(index + 1).padStart(4, "0")}.png`;
      const targetPath = path.join(snapshotsDir, targetFileName);
      const dims = await normalizePngToTargetSize(path.join(runDir, pageFileName), targetPath, ffmpegBin);
      return {
        index,
        id: `snapshot-${index + 1}`,
        fileName: targetFileName,
        width: dims.width || SNAPSHOT_TARGET_WIDTH,
        height: dims.height || SNAPSHOT_TARGET_HEIGHT,
        serverReady: true,
        url: `/api/render/snapshots/${encodeURIComponent(projectId)}/${targetFileName}?v=${cacheBust}`,
      };
    });

    return {
      ok: true,
      projectId,
      pageCount: snapshots.length,
      snapshots,
    };
  } finally {
    await fs.rm(runDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function renderPdfBufferToSnapshots({
  buffer,
  fileName = "slides.pdf",
  projectId,
  snapshotsDir,
  ffmpegBin = "",
  pdftoppmBin = "",
  workRootDir,
}) {
  if (!isValidSnapshotProjectId(projectId)) {
    const error = new Error("projectId 格式无效，仅允许字母、数字、连字符和下划线。");
    error.statusCode = 400;
    throw error;
  }

  const check = validatePdfBuffer(buffer);
  if (!check.valid) {
    const error = new Error(check.reason);
    error.statusCode = 400;
    throw error;
  }

  const resolvedPdftoppm = pdftoppmBin || (await resolvePdftoppmBinary());
  if (!resolvedPdftoppm) {
    const error = new Error("服务端未安装 pdftoppm（poppler-utils），无法直出 PDF 页图。");
    error.code = "PDFTOPPM_MISSING";
    error.statusCode = 501;
    throw error;
  }

  const runDir = path.join(workRootDir, `pdf-upload-${projectId}-${randomUUID().slice(0, 8)}`);
  const pdfPath = path.join(runDir, "source.pdf");
  await fs.mkdir(runDir, { recursive: true });

  try {
    await fs.writeFile(pdfPath, buffer);
    const rendered = await renderPdfFileToSnapshots({
      pdfPath,
      projectId,
      snapshotsDir,
      ffmpegBin,
      pdftoppmBin: resolvedPdftoppm,
      workRootDir,
    });

    return {
      ...rendered,
      source: "server-pdf",
      sourceFileName: path.basename(String(fileName || "slides.pdf")),
      engine: "pdf-pdftoppm",
      engineLabel: "服务端 PDF 直出（pdftoppm）",
      fidelity: "source-pdf",
      approximate: false,
      warnings: [],
    };
  } finally {
    await fs.rm(runDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function renderPptxBufferToSnapshots({
  buffer,
  fileName = "deck.pptx",
  projectId,
  snapshotsDir,
  generatedNativePreviewDir,
  projectRoot,
  ffmpegBin = "",
  pdftoppmBin = "",
  workRootDir,
}) {
  if (!isValidSnapshotProjectId(projectId)) {
    const error = new Error("projectId 格式无效，仅允许字母、数字、连字符和下划线。");
    error.statusCode = 400;
    throw error;
  }

  const check = validatePptxBuffer(buffer);
  if (!check.valid) {
    const error = new Error(check.reason);
    error.statusCode = 400;
    throw error;
  }

  const renderEngineStatus = await resolvePresentationRenderEngineStatus(projectRoot);
  if (!renderEngineStatus.available) {
    const error = new Error("当前服务端未检测到 LibreOffice，无法从 PPTX 直出页图。");
    error.code = "LIBREOFFICE_MISSING";
    error.statusCode = 501;
    throw error;
  }

  const manifest = await ensureNativePreviewBundle({
    buffer,
    fileName,
    generatedPreviewDir: generatedNativePreviewDir,
    preprocessSmartArt: true,
  });

  if (!manifest?.pdfUrl) {
    const error = new Error("LibreOffice 未生成可用于直出页图的 PDF 文件。");
    error.code = "LIBREOFFICE_PDF_MISSING";
    error.statusCode = 500;
    throw error;
  }

  const relativePdfPath = decodeURIComponent(String(manifest.pdfUrl).replace(/^\/+/u, ""));
  const pdfPath = path.resolve(projectRoot, relativePdfPath);
  const resolvedRoot = path.resolve(generatedNativePreviewDir);
  if (!pdfPath.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error("生成的 PDF 路径无效。");
  }

  const resolvedPdftoppm = pdftoppmBin || (await resolvePdftoppmBinary());
  if (!resolvedPdftoppm) {
    const error = new Error("服务端未安装 pdftoppm（poppler-utils），已返回 LibreOffice PDF 供浏览器降级渲染。");
    error.code = "PDFTOPPM_MISSING";
    error.statusCode = 501;
    error.fallback = "pdfjs";
    error.pdfUrl = manifest.pdfUrl;
    error.manifest = manifest;
    throw error;
  }

  const rendered = await renderPdfFileToSnapshots({
    pdfPath,
    projectId,
    snapshotsDir,
    ffmpegBin,
    pdftoppmBin: resolvedPdftoppm,
    workRootDir,
  });

  return {
    ...rendered,
    source: "server-pptx",
    sourceFileName: manifest.sourceFileName || path.basename(String(fileName || "deck.pptx")),
    engine: "libreoffice-pdftoppm",
    engineLabel: "服务端 LibreOffice + pdftoppm 直出",
    fidelity: "high",
    approximate: false,
    warnings: Array.isArray(manifest.warnings) ? manifest.warnings : [],
    pdfUrl: manifest.pdfUrl,
  };
}
