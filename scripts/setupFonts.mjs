import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveFontAssetStatus } from "../server/fontAssets.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "..");
const explicitFontDir = String(process.argv[2] || "").trim();
const bundledFontDir = path.join(projectRoot, "vendor", "office-fonts");

async function directoryExists(targetPath) {
  try {
    const stat = await fs.stat(targetPath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

async function main() {
  if (!explicitFontDir || !(await directoryExists(explicitFontDir))) {
    console.error("没有找到可接入的字体目录。");
    console.error("请把字体文件所在目录作为参数传进来。");
    console.error("示例: npm run setup:fonts -- /path/to/fonts");
    process.exitCode = 1;
    return;
  }

  await fs.mkdir(path.dirname(bundledFontDir), { recursive: true });
  await fs.rm(bundledFontDir, { recursive: true, force: true });

  if (path.resolve(explicitFontDir) !== path.resolve(bundledFontDir)) {
    await fs.symlink(explicitFontDir, bundledFontDir, "dir");
  }

  const status = await resolveFontAssetStatus(projectRoot);
  console.log(
    JSON.stringify(
      {
        linked: true,
        sourceFontDir: explicitFontDir,
        bundledFontDir,
        bundledAvailable: status.bundledAvailable,
        fontFiles: status.fontFiles,
        sourceLabel: status.sourceLabel,
      },
      null,
      2,
    ),
  );
}

await main();
