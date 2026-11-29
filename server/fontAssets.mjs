import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const FONT_FILE_PATTERN = /\.(ttf|otf|ttc|otc|woff|woff2)$/iu;
export const ALLOWED_UPLOAD_FONT_EXTENSIONS = new Set([".ttf", ".otf"]);
export const MAX_UPLOAD_FONT_BYTES = 50 * 1024 * 1024;

function contained(root, target) {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export function resolveUserFontsDir(env = process.env) {
  const override = String(env?.PPT_VIDEO_STUDIO_FONTS_DIR || "").trim();
  if (override) {
    return path.resolve(override);
  }
  const home = String(env?.HOME || "").trim() || homedir();
  return path.join(home, "fonts");
}

function escapeXmlText(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function isAllowedUploadFontFileName(fileName) {
  if (typeof fileName !== "string") {
    return false;
  }

  const trimmed = fileName.trim();
  if (!trimmed || trimmed !== fileName) {
    return false;
  }

  if (
    trimmed.startsWith(".") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    trimmed.includes("..") ||
    /[\r\n]/u.test(trimmed)
  ) {
    return false;
  }

  const ext = path.extname(trimmed).toLowerCase();
  return ALLOWED_UPLOAD_FONT_EXTENSIONS.has(ext);
}

export function validateFontBufferHeader(buffer, ext = "") {
  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (bytes.length < 4) {
    return { valid: false, reason: "字体文件内容过小或已损坏。" };
  }

  const tag0 = bytes[0];
  const tag1 = bytes[1];
  const tag2 = bytes[2];
  const tag3 = bytes[3];
  const isTrueTypeSfnt = tag0 === 0x00 && tag1 === 0x01 && tag2 === 0x00 && tag3 === 0x00;
  const isAppleTrueType = bytes.subarray(0, 4).toString("ascii") === "true";
  const isOpenTypeCff = bytes.subarray(0, 4).toString("ascii") === "OTTO";
  const normalizedExt = String(ext || "").toLowerCase();

  if (normalizedExt === ".ttf") {
    if (isTrueTypeSfnt || isAppleTrueType) {
      return { valid: true, format: "ttf" };
    }
    return { valid: false, reason: "文件头不符合 TrueType (.ttf) 字体规范。" };
  }

  if (normalizedExt === ".otf") {
    if (isOpenTypeCff || isTrueTypeSfnt) {
      return { valid: true, format: "otf" };
    }
    return { valid: false, reason: "文件头不符合 OpenType (.otf) 字体规范。" };
  }

  if (isTrueTypeSfnt || isAppleTrueType || isOpenTypeCff) {
    return { valid: true, format: isOpenTypeCff ? "otf" : "ttf" };
  }

  return { valid: false, reason: "仅支持标准的 .ttf 或 .otf 字体文件。" };
}

export async function listUserFonts(userFontsDir = resolveUserFontsDir()) {
  let entries;
  try {
    entries = await fs.readdir(userFontsDir, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") {
      return [];
    }
    throw error;
  }

  let realDir;
  try {
    realDir = await fs.realpath(userFontsDir);
  } catch {
    return [];
  }

  const files = [];
  for (const entry of entries) {
    if (!isAllowedUploadFontFileName(entry.name)) {
      continue;
    }

    try {
      const candidate = path.join(realDir, entry.name);
      const realTarget = await fs.realpath(candidate);
      if (!contained(realDir, realTarget) || path.dirname(realTarget) !== realDir) {
        continue;
      }

      const stats = await fs.stat(realTarget);
      if (!stats.isFile()) {
        continue;
      }

      files.push({
        fileName: entry.name,
        ext: path.extname(entry.name).toLowerCase(),
        sizeBytes: stats.size,
        modifiedAt: stats.mtime.toISOString(),
        mtimeMs: stats.mtimeMs,
      });
    } catch {
      continue;
    }
  }

  files.sort((left, right) => {
    if (right.mtimeMs !== left.mtimeMs) {
      return right.mtimeMs - left.mtimeMs;
    }
    return left.fileName.localeCompare(right.fileName, "zh-CN");
  });

  return files.map(({ mtimeMs, ...item }) => item);
}

export async function saveUserFont(userFontsDir, fileName, buffer) {
  const safeName = path.basename(String(fileName || "").trim());
  if (!isAllowedUploadFontFileName(safeName)) {
    const error = new Error("字体文件名无效，仅支持 .ttf 或 .otf 文件且不能包含路径字符。");
    error.statusCode = 400;
    throw error;
  }

  const bytes = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
  if (bytes.length === 0) {
    const error = new Error("上传的字体文件为空。");
    error.statusCode = 400;
    throw error;
  }
  if (bytes.length > MAX_UPLOAD_FONT_BYTES) {
    const error = new Error("单个字体文件不能超过 50MB。");
    error.statusCode = 413;
    throw error;
  }

  const ext = path.extname(safeName).toLowerCase();
  const headerCheck = validateFontBufferHeader(bytes, ext);
  if (!headerCheck.valid) {
    const error = new Error(headerCheck.reason);
    error.statusCode = 400;
    throw error;
  }

  await fs.mkdir(userFontsDir, { recursive: true });
  const realDir = await fs.realpath(userFontsDir);
  const targetPath = path.join(realDir, safeName);
  if (!contained(realDir, targetPath) || path.dirname(targetPath) !== realDir) {
    const error = new Error("字体保存路径无效。");
    error.statusCode = 400;
    throw error;
  }

  await fs.writeFile(targetPath, bytes);
  const stats = await fs.stat(targetPath);
  return {
    fileName: safeName,
    ext,
    sizeBytes: stats.size,
    modifiedAt: stats.mtime.toISOString(),
    targetPath,
  };
}

export function buildFontconfigXml({ fontDirs = [], cacheDir = "", includeSystemConfig = true } = {}) {
  const lines = [
    '<?xml version="1.0"?>',
    '<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">',
    "<fontconfig>",
  ];

  if (includeSystemConfig) {
    lines.push('  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>');
  }

  const seenDirs = new Set();
  for (const dir of fontDirs) {
    const normalized = String(dir || "").trim();
    if (!normalized || seenDirs.has(normalized)) {
      continue;
    }
    seenDirs.add(normalized);
    lines.push(`  <dir>${escapeXmlText(normalized)}</dir>`);
  }

  if (cacheDir) {
    lines.push(`  <cachedir>${escapeXmlText(cacheDir)}</cachedir>`);
  }

  lines.push("</fontconfig>");
  return `${lines.join("\n")}\n`;
}

export async function collectExtraFontDirectories(projectRoot, options = {}) {
  const env = options.env || process.env;
  const candidates = [
    env.OFFICE_FONT_DIR,
    env.LIBREOFFICE_FONT_DIR,
    env.FONT_PACK_PATH,
    projectRoot ? path.join(projectRoot, "vendor", "office-fonts") : "",
    projectRoot ? path.join(projectRoot, "vendor", "fonts") : "",
    projectRoot ? path.join(projectRoot, "resources", "office-fonts") : "",
    projectRoot ? path.join(projectRoot, "resources", "fonts") : "",
    resolveUserFontsDir(env),
  ].filter(Boolean);

  const uniqueDirs = [];
  const seen = new Set();
  for (const dir of candidates) {
    const resolved = path.resolve(dir);
    if (seen.has(resolved)) {
      continue;
    }
    seen.add(resolved);
    if (await directoryExists(resolved)) {
      uniqueDirs.push(resolved);
    }
  }

  return uniqueDirs;
}

/**
 * 为 LibreOffice (soffice) 生成独立的 fontconfig 配置文件并通过 FONTCONFIG_FILE 注入。
 *
 * 选用 FONTCONFIG_FILE（而非仅靠 FONTCONFIG_PATH）：
 * 1. convertPresentationToPdfWithLibreOffice 会将子进程 HOME 重定向到临时 previewRootDir，
 *    导致 fontconfig 默认不会扫描真实用户目录（$HOME/fonts）和项目内 vendor/office-fonts；
 * 2. FONTCONFIG_FILE 指向此处生成的 fonts.conf，内部先 `<include ignore_missing="yes">/etc/fonts/fonts.conf</include>`
 *    保留系统全部字体与别名规则，再追加 `<dir>` 注入应用内置字体目录与用户上传字体目录，并指定可写 `<cachedir>`，
 *    在 Linux 容器下确保 LibreOffice 稳定加载全部自定义字体且不丢失系统字体。
 */
export async function prepareLibreOfficeFontconfig({ projectRoot, workDir, env = process.env } = {}) {
  const fontDirs = await collectExtraFontDirectories(projectRoot, { env });
  const fontconfigDir = path.join(workDir, "fontconfig");
  const cacheDir = path.join(fontconfigDir, "cache");
  await fs.mkdir(cacheDir, { recursive: true });

  const configPath = path.join(fontconfigDir, "fonts.conf");
  const xml = buildFontconfigXml({
    fontDirs,
    cacheDir,
    includeSystemConfig: true,
  });
  await fs.writeFile(configPath, xml, "utf8");

  return {
    configPath,
    cacheDir,
    fontDirs,
  };
}

function uniqueEntries(entries) {
  const seen = new Set();
  return entries.filter((entry) => {
    const normalizedPath = String(entry?.path || "").trim();
    if (!normalizedPath || seen.has(normalizedPath)) {
      return false;
    }
    seen.add(normalizedPath);
    return true;
  });
}

async function directoryExists(targetPath) {
  if (!targetPath) {
    return false;
  }

  try {
    const stat = await fs.stat(targetPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function countFontFiles(rootDir, options = {}) {
  const maxFiles = Number(options.maxFiles || 5000);
  let total = 0;
  const queue = [rootDir];

  while (queue.length > 0) {
    const currentDir = queue.shift();
    if (!currentDir) {
      continue;
    }

    let entries = [];
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.name.startsWith(".")) {
        continue;
      }

      const entryPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        queue.push(entryPath);
        continue;
      }

      if (FONT_FILE_PATTERN.test(entry.name)) {
        total += 1;
        if (total >= maxFiles) {
          return total;
        }
      }
    }
  }

  return total;
}

function buildFontCandidateEntries(projectRoot) {
  const envCandidates = [process.env.OFFICE_FONT_DIR, process.env.LIBREOFFICE_FONT_DIR, process.env.FONT_PACK_PATH]
    .filter(Boolean)
    .map((entryPath) => ({
      source: "environment",
      sourceLabel: "环境变量指定字体目录",
      path: entryPath,
      bundled: true,
    }));

  const bundledRoots = [
    path.join(projectRoot, "vendor", "office-fonts"),
    path.join(projectRoot, "vendor", "fonts"),
    path.join(projectRoot, "resources", "office-fonts"),
    path.join(projectRoot, "resources", "fonts"),
    process.resourcesPath ? path.join(process.resourcesPath, "office-fonts") : "",
    process.resourcesPath ? path.join(process.resourcesPath, "fonts") : "",
  ].filter(Boolean);

  const bundledCandidates = bundledRoots.map((entryPath) => ({
    source: "bundled",
    sourceLabel: "应用内置字体包",
    path: entryPath,
    bundled: true,
  }));

  const systemCandidates = process.platform === "darwin"
    ? [
        "/Library/Fonts",
        "/System/Library/Fonts",
        path.join(process.env.HOME || "", "Library", "Fonts"),
      ]
    : process.platform === "win32"
      ? [
          "C:\\Windows\\Fonts",
        ]
      : [
          "/usr/share/fonts",
          "/usr/local/share/fonts",
          path.join(process.env.HOME || "", ".local", "share", "fonts"),
          path.join(process.env.HOME || "", ".fonts"),
        ];

  const userFontCandidate = {
    source: "user",
    sourceLabel: "用户上传字体目录",
    path: resolveUserFontsDir(),
    bundled: true,
  };

  return uniqueEntries([
    ...envCandidates,
    userFontCandidate,
    ...bundledCandidates,
    ...systemCandidates.filter(Boolean).map((entryPath) => ({
      source: "system",
      sourceLabel: "系统字体目录",
      path: entryPath,
      bundled: false,
    })),
  ]);
}

export function getFontPackRecommendation(status) {
  if (status.bundledAvailable) {
    return {
      approximate: false,
      warnings: [],
    };
  }

  return {
    approximate: true,
    warnings: ["当前没有检测到应用内置字体包，遇到 WPS 常用字体缺失时，LibreOffice 仍可能发生换字重排。"],
  };
}

export async function resolveFontAssetStatus(projectRoot) {
  const candidates = buildFontCandidateEntries(projectRoot);
  const directories = [];
  let totalFontFiles = 0;
  let bundledAvailable = false;

  for (const candidate of candidates) {
    if (!(await directoryExists(candidate.path))) {
      continue;
    }

    const fontFiles = await countFontFiles(candidate.path);
    if (fontFiles <= 0) {
      continue;
    }

    directories.push({
      path: candidate.path,
      source: candidate.source,
      sourceLabel: candidate.sourceLabel,
      bundled: candidate.bundled,
      fontFiles,
    });
    totalFontFiles += fontFiles;
    if (candidate.bundled) {
      bundledAvailable = true;
    }
  }

  const recommendation = getFontPackRecommendation({ bundledAvailable });

  return {
    available: directories.length > 0,
    bundledAvailable,
    sourceLabel: bundledAvailable ? "应用内置字体包已就绪" : directories.length > 0 ? "当前仅检测到系统字体目录" : "未检测到可用字体目录",
    fontFiles: totalFontFiles,
    directories,
    ...recommendation,
  };
}
