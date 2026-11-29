import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { auditReleaseFiles, listReleaseFiles } from "./releaseFiles.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const target = path.resolve(process.argv[2] || path.join(root, ".release", "ppt-video-studio"));
const files = await listReleaseFiles(root);
const issues = await auditReleaseFiles(root, files);
if (issues.length) throw new Error(issues.join("\n"));
await fs.mkdir(path.dirname(target), { recursive: true });
await fs.mkdir(target); // Refuse to overwrite any existing project or repository.
for (const file of files) {
  const destination = path.join(target, file);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.copyFile(path.join(root, file), destination);
}
console.log(`Prepared ${files.length} source files in ${target}. No Git history or runtime data copied.`);
