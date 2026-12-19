import { promises as fs } from "node:fs";
import path from "node:path";

const rootFiles = new Set([
  "package.json",
  "package-lock.json",
  "index.html",
  "styles.css",
  ".gitignore",
  ".env.local.example",
  "README.md",
  "LICENSE",
  "SECURITY.md",
  "CONTRIBUTING.md",
  "Dockerfile",
  "docker-compose.example.yml",
]);
export function isReleaseFile(file) {
  return (
    rootFiles.has(file) ||
    /^(src\/[\w-]+\.js|server\/(?:(?:tts|routes)\/)?[\w-]+\.mjs|scripts\/[\w-]+\.mjs|tests\/[\w-]+\.test\.js|docs\/[\w-]+\.md|\.github\/workflows\/[\w-]+\.ya?ml)$/u.test(
      file,
    )
  );
}

export async function listReleaseFiles(root) {
  const files = [];
  for (const name of rootFiles) {
    if (await fs.lstat(path.join(root, name)).catch(() => null)) files.push(name);
  }
  for (const directory of ["src", "server", "server/tts", "server/routes", "scripts", "tests", "docs", ".github/workflows"]) {
    const directoryPath = path.join(root, directory);
    const stat = await fs.lstat(directoryPath).catch(() => null);
    if (!stat) continue;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Invalid release directory: ${directory}`);
    for (const name of await fs.readdir(directoryPath)) {
      const file = `${directory}/${name}`;
      if (isReleaseFile(file)) files.push(file);
    }
  }
  return files.sort();
}

export async function auditReleaseFiles(root, files) {
  const issues = [];
  const sensitivePatterns = [
    /\bsk-[a-zA-Z0-9_-]{20,}\b/u,
    /\bgh[pousr]_[a-zA-Z0-9]{20,}\b/u,
    /\bgithub_pat_[a-zA-Z0-9_]{20,}\b/u,
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/u,
    /\/Users\/[a-zA-Z0-9_.-]+\//u,
    /[A-Z]:\\Users\\[a-zA-Z0-9_.-]+\\/u,
  ];
  for (const file of files) {
    if (!isReleaseFile(file)) { issues.push(`${file}: outside source allowlist`); continue; }
    const stat = await fs.lstat(path.join(root, file)).catch(() => null);
    if (!stat) continue;
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) {
      issues.push(`${file}: not a small regular source file`);
      continue;
    }
    const content = await fs.readFile(path.join(root, file), "utf8");
    if (content.includes("\0") || sensitivePatterns.some((pattern) => pattern.test(content))) {
      issues.push(`${file}: possible secret, personal path or binary content`);
    }
  }
  return issues;
}
