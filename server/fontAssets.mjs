import { promises as fs } from "node:fs";
import path from "node:path";

const FONT_FILE_PATTERN = /\.(ttf|otf|ttc|otc|woff|woff2)$/iu;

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

  return uniqueEntries([
    ...envCandidates,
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
