import { promises as fs } from "node:fs";
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { resolvePresentationRenderEngineStatus, resolveSystemLibreOfficeBinary } from "../server/renderEngine.mjs";
import { buildRendererStagingPlan } from "../server/rendererStaging.mjs";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const executableName = process.platform === "win32" ? "soffice.exe" : "soffice";
const rawArgs = process.argv.slice(2);
const shouldCopy = rawArgs.includes("--copy");
const explicitBinaryPath = String(rawArgs.find((item) => item !== "--copy") || "").trim();
const bundledRendererDir = path.join(projectRoot, "vendor", "office-renderer");

async function pathExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const sourceBinaryPath = explicitBinaryPath || (await resolveSystemLibreOfficeBinary(projectRoot));

  if (!sourceBinaryPath || !(await pathExists(sourceBinaryPath))) {
    console.error("没有找到可接入的 LibreOffice 渲染内核。");
    console.error("可以先安装 LibreOffice，或把 soffice 路径作为参数传进来。");
    console.error(`示例: npm run setup:renderer -- /Applications/LibreOffice.app/Contents/MacOS/soffice`);
    console.error(`如需把运行时目录复制到项目中，可使用: npm run setup:renderer -- --copy /Applications/LibreOffice.app`);
    process.exitCode = 1;
    return;
  }

  const stagePlan = buildRendererStagingPlan(sourceBinaryPath, projectRoot);

  await fs.mkdir(path.dirname(stagePlan.targetPath), { recursive: true });
  await fs.rm(stagePlan.targetPath, { recursive: true, force: true });

  if (path.resolve(stagePlan.sourcePath) !== path.resolve(stagePlan.targetPath)) {
    if (shouldCopy) {
      const stat = await fs.stat(stagePlan.sourcePath);
      if (stat.isDirectory()) {
        if (process.platform === "darwin") {
          await execFileAsync("/usr/bin/ditto", [stagePlan.sourcePath, stagePlan.targetPath]);
        } else {
          await fs.cp(stagePlan.sourcePath, stagePlan.targetPath, {
            recursive: true,
            dereference: true,
            verbatimSymlinks: false,
          });
        }
      } else {
        await fs.copyFile(stagePlan.sourcePath, stagePlan.targetPath);
      }
    } else {
      const stat = await fs.stat(stagePlan.sourcePath);
      await fs.symlink(stagePlan.sourcePath, stagePlan.targetPath, stat.isDirectory() ? "dir" : "file");
    }
  }

  const status = await resolvePresentationRenderEngineStatus(projectRoot);
  console.log(
    JSON.stringify(
      {
        linked: !shouldCopy,
        copied: shouldCopy,
        sourceBinaryPath,
        stagedSourcePath: stagePlan.sourcePath,
        bundledRendererPath: stagePlan.targetPath,
        expectedBinaryPath: stagePlan.expectedBinaryPath,
        stageKind: stagePlan.kind,
        preferredEngineLabel: status.preferredEngineLabel,
        sourceLabel: status.sourceLabel,
      },
      null,
      2,
    ),
  );
}

await main();
