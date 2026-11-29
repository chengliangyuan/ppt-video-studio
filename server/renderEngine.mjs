import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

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

function getExecutableNames() {
  if (process.platform === "win32") {
    return ["soffice.exe"];
  }

  return ["soffice"];
}

function buildCandidateEntries(projectRoot) {
  const executableNames = getExecutableNames();
  const envCandidates = [process.env.LIBREOFFICE_PATH, process.env.SOFFICE_PATH]
    .filter(Boolean)
    .map((entryPath) => ({
      source: "environment",
      sourceLabel: "环境变量指定",
      path: entryPath,
    }));

  const bundledRoots = [
    path.join(projectRoot, "vendor", "office-renderer"),
    path.join(projectRoot, "vendor", "libreoffice"),
    path.join(projectRoot, "resources", "office-renderer"),
    path.join(projectRoot, "resources", "libreoffice"),
    process.resourcesPath ? path.join(process.resourcesPath, "office-renderer") : "",
    process.resourcesPath ? path.join(process.resourcesPath, "libreoffice") : "",
  ].filter(Boolean);

  const bundledCandidates = bundledRoots.flatMap((rootDir) =>
    executableNames.flatMap((executableName) => [
      {
        source: "bundled",
        sourceLabel: "应用内置渲染内核",
        path: path.join(rootDir, executableName),
      },
      {
        source: "bundled",
        sourceLabel: "应用内置渲染内核",
        path: path.join(rootDir, "program", executableName),
      },
      {
        source: "bundled",
        sourceLabel: "应用内置渲染内核",
        path: path.join(rootDir, "Contents", "MacOS", executableName),
      },
      {
        source: "bundled",
        sourceLabel: "应用内置渲染内核",
        path: path.join(rootDir, "LibreOffice.app", "Contents", "MacOS", executableName),
      },
      {
        source: "bundled",
        sourceLabel: "应用内置渲染内核",
        path: path.join(rootDir, "Collabora Office.app", "Contents", "MacOS", executableName),
      },
    ]),
  );

  const systemCandidates = process.platform === "darwin"
    ? [
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
        "/Applications/Collabora Office.app/Contents/MacOS/soffice",
      ]
    : process.platform === "win32"
      ? [
          "C:\\Program Files\\LibreOffice\\program\\soffice.exe",
          "C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe",
        ]
      : ["/usr/bin/soffice", "/usr/local/bin/soffice", "/snap/bin/libreoffice"];

  return uniqueEntries([
    ...envCandidates,
    ...bundledCandidates,
    ...systemCandidates.map((entryPath) => ({
      source: "system",
      sourceLabel: "系统安装的 LibreOffice",
      path: entryPath,
    })),
  ]);
}

async function resolvePathFromWhich() {
  try {
    const { stdout } = await execFileAsync(process.platform === "win32" ? "where" : "which", ["soffice"]);
    return String(stdout || "")
      .split(/\r?\n/u)
      .map((item) => item.trim())
      .find(Boolean) || "";
  } catch {
    return "";
  }
}

export function getRenderEngineRecommendation(status) {
  if (status.available) {
    return {
      preferredEngine: "libreoffice-pdf",
      preferredEngineLabel: "LibreOffice PDF 渲染",
      approximate: false,
      warnings: [],
    };
  }

  return {
    preferredEngine: "quicklook-office",
    preferredEngineLabel: "系统 Quick Look 兼容预览",
    approximate: true,
    warnings: [
      "当前未检测到独立 Office 渲染内核，复杂 WPS 排版仍可能存在偏差。正式打包时建议内置 LibreOffice 渲染器。",
    ],
  };
}

export async function resolvePresentationRenderEngineStatus(projectRoot) {
  const candidates = buildCandidateEntries(projectRoot);

  for (const candidate of candidates) {
    if (await fileExists(candidate.path)) {
      const recommendation = getRenderEngineRecommendation({ available: true });
      return {
        available: true,
        binaryPath: candidate.path,
        source: candidate.source,
        sourceLabel: candidate.sourceLabel,
        checkedCandidates: candidates.length,
        ...recommendation,
      };
    }
  }

  const resolvedFromPath = await resolvePathFromWhich();
  if (resolvedFromPath && (await fileExists(resolvedFromPath))) {
    const recommendation = getRenderEngineRecommendation({ available: true });
    return {
      available: true,
      binaryPath: resolvedFromPath,
      source: "system",
      sourceLabel: "PATH 中的 LibreOffice",
      checkedCandidates: candidates.length + 1,
      ...recommendation,
    };
  }

  const recommendation = getRenderEngineRecommendation({ available: false });
  return {
    available: false,
    binaryPath: "",
    source: "none",
    sourceLabel: "未检测到独立渲染内核",
    checkedCandidates: candidates.length + 1,
    ...recommendation,
  };
}

export async function resolveSystemLibreOfficeBinary(projectRoot) {
  const status = await resolvePresentationRenderEngineStatus(projectRoot);
  if (status.available && status.source !== "bundled") {
    return status.binaryPath;
  }

  return "";
}
