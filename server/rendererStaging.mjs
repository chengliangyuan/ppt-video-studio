import path from "node:path";

function executableNameFor(platform) {
  return platform === "win32" ? "soffice.exe" : "soffice";
}

function normalizeSourcePath(inputPath) {
  return path.resolve(String(inputPath || "").trim());
}

export function buildRendererStagingPlan(sourcePath, projectRoot, options = {}) {
  const platform = options.platform || process.platform;
  const executableName = executableNameFor(platform);
  const normalizedSourcePath = normalizeSourcePath(sourcePath);
  const normalizedProjectRoot = path.resolve(projectRoot);
  const bundledRoot = path.join(normalizedProjectRoot, "vendor", "office-renderer");

  const sourceBaseName = path.basename(normalizedSourcePath);
  const sourceDirName = path.dirname(normalizedSourcePath);
  const sourceDirBaseName = path.basename(sourceDirName);
  const sourceGrandparentBaseName = path.basename(path.dirname(sourceDirName));

  if (platform === "darwin") {
    const appBundleFromBinary =
      sourceBaseName === executableName && sourceDirBaseName === "MacOS" && sourceGrandparentBaseName === "Contents"
        ? path.dirname(path.dirname(sourceDirName))
        : "";
    const appBundleFromContentsDir =
      path.basename(normalizedSourcePath) === "Contents" ? path.dirname(normalizedSourcePath) : "";
    const sourceAppBundle = appBundleFromBinary || appBundleFromContentsDir || (normalizedSourcePath.endsWith(".app") ? normalizedSourcePath : "");

    if (sourceAppBundle) {
      const appBundleName = path.basename(sourceAppBundle);
      return {
        kind: "macos-app-bundle",
        sourcePath: sourceAppBundle,
        targetPath: path.join(bundledRoot, appBundleName),
        expectedBinaryPath: path.join(bundledRoot, appBundleName, "Contents", "MacOS", executableName),
      };
    }
  }

  if (sourceBaseName === executableName && sourceDirBaseName === "program") {
    return {
      kind: "program-dir",
      sourcePath: sourceDirName,
      targetPath: path.join(bundledRoot, "program"),
      expectedBinaryPath: path.join(bundledRoot, "program", executableName),
    };
  }

  return {
    kind: "binary-file",
    sourcePath: normalizedSourcePath,
    targetPath: path.join(bundledRoot, executableName),
    expectedBinaryPath: path.join(bundledRoot, executableName),
  };
}
