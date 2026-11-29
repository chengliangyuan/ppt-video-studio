import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  buildAttachmentContentDisposition,
  deleteExportFile,
  extractExportFileNameFromUrl,
  isAllowedExportFileName,
  listExportFiles,
  resolveExportFile,
} from "../server/exportsStore.mjs";

test("exportsStore filename validation blocks traversal, hidden files and non-video files", () => {
  assert.equal(isAllowedExportFileName("培训课程.mp4"), true);
  assert.equal(isAllowedExportFileName("demo (1).webm"), true);
  assert.equal(isAllowedExportFileName(".partial.mp4"), false);
  assert.equal(isAllowedExportFileName("../escape.mp4"), false);
  assert.equal(isAllowedExportFileName("sub/video.mp4"), false);
  assert.equal(isAllowedExportFileName("sub\\video.mp4"), false);
  assert.equal(isAllowedExportFileName("notes.txt"), false);
  assert.equal(isAllowedExportFileName("video.mp4\0.png"), false);

  assert.equal(extractExportFileNameFromUrl("/api/exports/%E5%9F%B9%E8%AE%AD%E8%AF%BE%E7%A8%8B.mp4"), "培训课程.mp4");
  for (const badUrl of [
    "/api/exports/",
    "/api/exports/..%2fsecret.mp4",
    "/api/exports/..%5csecret.mp4",
    "/api/exports/../secret.mp4",
    "/api/exports/sub/video.mp4",
    "/api/exports/.hidden.mp4",
    "/api/exports/secret.txt",
    "/api/exports/%zz.mp4",
  ]) {
    assert.equal(extractExportFileNameFromUrl(badUrl), null, badUrl);
  }

  const header = buildAttachmentContentDisposition("培训 课程.mp4");
  assert.match(header, /^attachment;/);
  assert.match(header, /filename\*=UTF-8''%E5%9F%B9%E8%AE%AD%20%E8%AF%BE%E7%A8%8B\.mp4/);
});

test("exportsStore lists videos newest-first and blocks escaping symlinks", async (t) => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "ppt-exports-unit-"));
  const exportsDir = path.join(root, "Downloads");
  await fs.mkdir(exportsDir, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const olderPath = path.join(exportsDir, "older.mp4");
  const newerPath = path.join(exportsDir, "newer.mp4");
  const outsidePath = path.join(root, "outside.mp4");

  await fs.writeFile(olderPath, Buffer.from("older-bytes"));
  await fs.writeFile(newerPath, Buffer.from("newer-bytes-longer"));
  await fs.writeFile(path.join(exportsDir, ".tmp.partial.mp4"), Buffer.from("partial"));
  await fs.writeFile(path.join(exportsDir, "readme.txt"), "ignore");
  await fs.writeFile(outsidePath, Buffer.from("secret-outside"));

  const olderTime = new Date("2026-01-01T00:00:00Z");
  const newerTime = new Date("2026-02-01T00:00:00Z");
  await fs.utimes(olderPath, olderTime, olderTime);
  await fs.utimes(newerPath, newerTime, newerTime);

  if (process.platform !== "win32") {
    await fs.symlink(outsidePath, path.join(exportsDir, "escaped.mp4"));
  }

  const files = await listExportFiles(exportsDir);
  assert.deepEqual(
    files.map((item) => item.fileName),
    ["newer.mp4", "older.mp4"],
  );
  assert.equal(files[0].sizeBytes, Buffer.byteLength("newer-bytes-longer"));
  assert.equal(files[0].downloadUrl, "/api/exports/newer.mp4");

  if (process.platform !== "win32") {
    assert.equal(await resolveExportFile(exportsDir, "escaped.mp4"), null);
  }
});

test("exports HTTP endpoints list, stream with Range + attachment, and reject traversal", { timeout: 20000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "ppt-exports-http-"));
  const exportsDir = path.join(directory, "Downloads");
  const configDir = path.join(directory, "config");
  await fs.mkdir(exportsDir, { recursive: true });
  await fs.mkdir(configDir, { recursive: true });

  const sampleContent = Buffer.from("0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ");
  const chineseName = "课程讲解 01.mp4";
  await fs.writeFile(path.join(exportsDir, chineseName), sampleContent);
  await fs.writeFile(path.join(exportsDir, ".hidden.partial.mp4"), Buffer.from("partial"));
  await fs.writeFile(path.join(exportsDir, "notes.txt"), "not a video");
  await fs.writeFile(path.join(directory, "outside.mp4"), Buffer.from("outside"));
  if (process.platform !== "win32") {
    await fs.symlink(path.join(directory, "outside.mp4"), path.join(exportsDir, "linked.mp4"));
  }

  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = spawn(process.execPath, ["server/devServer.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: "0",
      PPT_VIDEO_STUDIO_CONFIG_DIR: configDir,
      PPT_VIDEO_STUDIO_EXPORTS_DIR: exportsDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  t.after(async () => {
    server.kill();
    await exited;
    await fs.rm(directory, { recursive: true, force: true });
  });

  const base = await new Promise((resolve, reject) => {
    let output = "";
    server.stdout.on("data", (data) => {
      output += data;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/u);
      if (match) resolve(match[0]);
    });
    server.once("error", reject);
    server.once("exit", () => reject(new Error("Test server exited before startup")));
  });

  const listResponse = await fetch(`${base}/api/exports`);
  assert.equal(listResponse.status, 200);
  const listPayload = await listResponse.json();
  assert.equal(listPayload.files.length, 1);
  assert.equal(listPayload.files[0].fileName, chineseName);
  assert.equal(listPayload.files[0].sizeBytes, sampleContent.length);
  assert.ok(listPayload.files[0].modifiedAt);

  const downloadUrl = `${base}${listPayload.files[0].downloadUrl}`;
  const fullResponse = await fetch(downloadUrl);
  assert.equal(fullResponse.status, 200);
  assert.equal(fullResponse.headers.get("content-type"), "video/mp4");
  assert.equal(fullResponse.headers.get("accept-ranges"), "bytes");
  assert.match(fullResponse.headers.get("content-disposition") || "", /^attachment;/);
  assert.deepEqual(Buffer.from(await fullResponse.arrayBuffer()), sampleContent);

  const rangeResponse = await fetch(downloadUrl, {
    headers: { Range: "bytes=5-14" },
  });
  assert.equal(rangeResponse.status, 206);
  assert.equal(rangeResponse.headers.get("content-range"), `bytes 5-14/${sampleContent.length}`);
  assert.equal(rangeResponse.headers.get("content-length"), "10");
  assert.deepEqual(Buffer.from(await rangeResponse.arrayBuffer()), sampleContent.subarray(5, 15));

  const badRangeResponse = await fetch(downloadUrl, {
    headers: { Range: "bytes=999-1000" },
  });
  assert.equal(badRangeResponse.status, 416);

  const headResponse = await fetch(downloadUrl, { method: "HEAD" });
  assert.equal(headResponse.status, 200);
  assert.equal(headResponse.headers.get("content-length"), String(sampleContent.length));

  assert.equal((await fetch(`${base}/api/exports/..%2foutside.mp4`)).status, 400);
  assert.equal((await fetch(`${base}/api/exports/.hidden.partial.mp4`)).status, 400);
  assert.equal((await fetch(`${base}/api/exports/notes.txt`)).status, 400);
  assert.equal((await fetch(`${base}/api/exports/missing.mp4`)).status, 404);
  if (process.platform !== "win32") {
    assert.equal((await fetch(`${base}/api/exports/linked.mp4`)).status, 404);
  }
});

test("DELETE /api/exports/:fileName removes valid export and rejects traversal, symlinks and missing files", { timeout: 20000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "ppt-exports-delete-"));
  const exportsDir = path.join(directory, "Downloads");
  const configDir = path.join(directory, "config");
  await fs.mkdir(exportsDir, { recursive: true });
  await fs.mkdir(configDir, { recursive: true });

  const chineseName = "待删除课程 02.mp4";
  const targetPath = path.join(exportsDir, chineseName);
  const outsidePath = path.join(directory, "outside.mp4");
  await fs.writeFile(targetPath, Buffer.from("video-bytes-to-delete"));
  await fs.writeFile(outsidePath, Buffer.from("outside-must-survive"));
  if (process.platform !== "win32") {
    await fs.symlink(outsidePath, path.join(exportsDir, "linked.mp4"));
  }

  // Unit check: deleteExportFile rejects bad names without throwing
  assert.equal(await deleteExportFile(exportsDir, "../outside.mp4"), null);
  assert.equal(await deleteExportFile(exportsDir, "missing.mp4"), null);

  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = spawn(process.execPath, ["server/devServer.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: "0",
      PPT_VIDEO_STUDIO_CONFIG_DIR: configDir,
      PPT_VIDEO_STUDIO_EXPORTS_DIR: exportsDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  t.after(async () => {
    server.kill();
    await exited;
    await fs.rm(directory, { recursive: true, force: true });
  });

  const base = await new Promise((resolve, reject) => {
    let output = "";
    server.stdout.on("data", (data) => {
      output += data;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/u);
      if (match) resolve(match[0]);
    });
    server.once("error", reject);
    server.once("exit", () => reject(new Error("Test server exited before startup")));
  });

  // Invalid / traversal / non-video -> 400
  assert.equal((await fetch(`${base}/api/exports/..%2foutside.mp4`, { method: "DELETE" })).status, 400);
  assert.equal((await fetch(`${base}/api/exports/.hidden.mp4`, { method: "DELETE" })).status, 400);
  assert.equal((await fetch(`${base}/api/exports/notes.txt`, { method: "DELETE" })).status, 400);

  // Escaping symlink -> 404 and outside target untouched
  if (process.platform !== "win32") {
    assert.equal((await fetch(`${base}/api/exports/linked.mp4`, { method: "DELETE" })).status, 404);
    assert.equal((await fs.readFile(outsidePath, "utf8")), "outside-must-survive");
  }

  // Valid delete -> 200
  const deleteRes = await fetch(`${base}/api/exports/${encodeURIComponent(chineseName)}`, { method: "DELETE" });
  assert.equal(deleteRes.status, 200);
  const deletePayload = await deleteRes.json();
  assert.equal(deletePayload.ok, true);
  assert.equal(deletePayload.fileName, chineseName);
  assert.equal(deletePayload.sizeBytes, Buffer.byteLength("video-bytes-to-delete"));

  // Second delete -> 404
  const secondRes = await fetch(`${base}/api/exports/${encodeURIComponent(chineseName)}`, { method: "DELETE" });
  assert.equal(secondRes.status, 404);

  // List is now empty
  const listRes = await fetch(`${base}/api/exports`);
  const listPayload = await listRes.json();
  assert.equal(listPayload.files.length, 0);
});
