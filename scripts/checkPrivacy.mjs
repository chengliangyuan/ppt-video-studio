import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { auditReleaseFiles, listReleaseFiles } from "./releaseFiles.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const files = new Set(await listReleaseFiles(root));
try {
  const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  tracked.split("\0").filter(Boolean).forEach((file) => files.add(file));
} catch { /* A source archive may have no Git metadata. */ }
const issues = await auditReleaseFiles(root, [...files]);
if (issues.length) {
  console.error(issues.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`Privacy check passed: ${files.size} source paths; no matching secrets or personal paths.`);
}
