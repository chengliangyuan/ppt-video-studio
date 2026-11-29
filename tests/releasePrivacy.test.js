import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { auditReleaseFiles, isReleaseFile, listReleaseFiles } from "../scripts/releaseFiles.mjs";

test("release allowlist excludes private data, history and unrelated applications", () => {
  for (const file of [".env.local", "generated/audio/sample.wav", ".git/config", "course.pptx", "course.pdf", "video.mp4", "docs/private.pdf", "src/private.json", "pipe-calc-android/app.kt"]) {
    assert.equal(isReleaseFile(file), false, file);
  }
  assert.equal(isReleaseFile("src/main.js"), true);
  assert.equal(isReleaseFile("docs/usage-zh-CN.md"), true);
});

test("release scan catches secrets in otherwise allowed source files", async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "ppt-release-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "src"));
  await fs.writeFile(path.join(root, "src", "sample.js"), "export const sample = true;");
  const files = await listReleaseFiles(root);
  assert.deepEqual(files, ["src/sample.js"]);
  assert.deepEqual(await auditReleaseFiles(root, files), []);
  await fs.writeFile(path.join(root, "src", "sample.js"), "sk-" + "a".repeat(32));
  assert.equal((await auditReleaseFiles(root, files)).length, 1);
  assert.equal((await auditReleaseFiles(root, ["private.pdf"])).length, 1);
});
