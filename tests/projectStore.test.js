import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  extractProjectIdFromUrl,
  extractProjectSubpathFromUrl,
  isValidProjectId,
  saveProject,
} from "../server/projectStore.mjs";

test("projectStore validates projectId and blocks path traversal in URLs", () => {
  assert.equal(isValidProjectId("project-123_abc"), true);
  assert.equal(isValidProjectId("A"), true);
  assert.equal(isValidProjectId(""), false);
  assert.equal(isValidProjectId(".hidden"), false);
  assert.equal(isValidProjectId(".."), false);
  assert.equal(isValidProjectId("../etc"), false);
  assert.equal(isValidProjectId("a/b"), false);
  assert.equal(isValidProjectId("a\\b"), false);
  assert.equal(isValidProjectId("a\0b"), false);

  assert.equal(extractProjectIdFromUrl("/api/projects/demo-1"), "demo-1");
  assert.equal(extractProjectIdFromUrl("/api/projects/demo-1?x=1"), "demo-1");
  assert.equal(extractProjectIdFromUrl("/api/projects/..%2Fetc"), null);
  assert.equal(extractProjectIdFromUrl("/api/projects/demo%5c1"), null);
  assert.equal(extractProjectIdFromUrl("/api/projects/demo/extra"), null);

  assert.deepEqual(extractProjectSubpathFromUrl("/api/projects/demo-1/snapshots/0001.png"), {
    projectId: "demo-1",
    segments: ["snapshots", "0001.png"],
  });
  assert.equal(extractProjectSubpathFromUrl("/api/projects/..%2Fsecret/snapshots/0001.png"), null);
  assert.equal(extractProjectSubpathFromUrl("/api/projects/demo-1/snapshots/..%2F0001.png"), null);
});

test("HTTP /api/projects supports full CRUD, snapshot persistence, BGM upload/delete, and traversal rejection", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-projects-http-"));
  const configDir = path.join(dir, "config");
  const projectsDir = path.join(dir, "projects");
  const outsideFile = path.join(dir, "secret.json");
  const root = fileURLToPath(new URL("../", import.meta.url));
  await fs.mkdir(configDir, { recursive: true });
  await fs.mkdir(projectsDir, { recursive: true });
  await fs.writeFile(outsideFile, '{"secret":true}', "utf8");

  const projectId = `proj-crud-${Date.now()}`;
  const uploadedAssetsDir = path.join(root, ".tmp-video-cache", "server-render-assets", projectId);

  const server = spawn(process.execPath, ["server/devServer.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: "0",
      PPT_VIDEO_STUDIO_CONFIG_DIR: configDir,
      PPT_VIDEO_STUDIO_PROJECTS_DIR: projectsDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  t.after(async () => {
    server.kill();
    await exited;
    await fs.rm(dir, { recursive: true, force: true });
    await fs.rm(uploadedAssetsDir, { recursive: true, force: true }).catch(() => undefined);
  });

  const base = await new Promise((resolve, reject) => {
    let output = "";
    server.stdout.on("data", (data) => {
      output += data;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/u);
      if (match) resolve(match[0]);
    });
    server.once("error", reject);
    server.once("exit", () => reject(new Error("Server exited before startup")));
  });

  // 1. Initially empty
  const list0 = await (await fetch(`${base}/api/projects`)).json();
  assert.deepEqual(list0.projects, []);

  // 2. Upload a snapshot to fast-render dir first, then save project -> snapshots sync into projectsDir
  const fakePng = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(fakePng, 0);
  fakePng.writeUInt32BE(13, 8);
  fakePng.write("IHDR", 12, "ascii");
  fakePng.writeUInt32BE(1920, 16);
  fakePng.writeUInt32BE(1080, 20);

  const snapUpload = await fetch(`${base}/api/render/snapshot?projectId=${encodeURIComponent(projectId)}&index=0`, {
    method: "POST",
    headers: { "Content-Type": "image/png" },
    body: fakePng,
  });
  assert.equal(snapUpload.status, 200);

  // 3. Create/Save project
  const saveRes = await fetch(`${base}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      id: projectId,
      project: {
        id: projectId,
        title: "跨设备测试课件",
        displayTitle: "跨设备测试课件解读",
        voiceId: "ranran",
        subtitleEnabled: true,
        captionStyleId: "clean-bottom",
        transition: "fade",
        bgmEnabled: false,
        bgmVolume: 0.12,
        slides: [
          {
            id: "slide-1",
            index: 1,
            title: "封面",
            narration: "大家好。这是第一页。",
            narrationLocked: true,
            durationSec: 8,
          },
        ],
      },
    }),
  });
  assert.equal(saveRes.status, 200);
  const savedPayload = await saveRes.json();
  assert.equal(savedPayload.ok, true);
  assert.equal(savedPayload.id, projectId);
  assert.equal(savedPayload.snapshots.length, 1);
  assert.equal(savedPayload.snapshots[0].width, 1920);
  assert.equal(savedPayload.snapshots[0].height, 1080);

  // 4. List projects
  const list1 = await (await fetch(`${base}/api/projects`)).json();
  assert.equal(list1.projects.length, 1);
  assert.equal(list1.projects[0].id, projectId);
  assert.equal(list1.projects[0].snapshotCount, 1);

  // 5. Get project & stream its persisted snapshot PNG
  const getRes = await fetch(`${base}/api/projects/${encodeURIComponent(projectId)}`);
  assert.equal(getRes.status, 200);
  const loaded = await getRes.json();
  assert.equal(loaded.project.title, "跨设备测试课件");
  assert.equal(loaded.project.slides[0].narrationLocked, true);
  assert.equal(loaded.project.ttsProvider, "");
  assert.equal(loaded.project.edgeVoice, "zh-CN-XiaoxiaoNeural");
  assert.equal("voiceId" in loaded.project, false);
  assert.equal("qwenFixedVoice" in loaded.project, false);
  assert.equal(loaded.snapshots.length, 1);

  const pngRes = await fetch(`${base}${loaded.snapshots[0].url}`);
  assert.equal(pngRes.status, 200);
  assert.equal(pngRes.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await pngRes.arrayBuffer()), fakePng);

  // 6. Upload & delete BGM on project
  const badBgmRes = await fetch(`${base}/api/projects/${encodeURIComponent(projectId)}/bgm?fileName=bad.exe`, {
    method: "POST",
    body: Buffer.from("nope"),
  });
  assert.equal(badBgmRes.status, 400);

  const bgmUploadRes = await fetch(`${base}/api/projects/${encodeURIComponent(projectId)}/bgm?fileName=soft.mp3`, {
    method: "POST",
    body: Buffer.from("ID3dummy-mp3-data"),
  });
  assert.equal(bgmUploadRes.status, 200);
  const bgmStatus = await (await fetch(`${base}/api/projects/${encodeURIComponent(projectId)}/bgm`)).json();
  assert.equal(bgmStatus.hasBgm, true);

  const bgmDel = await fetch(`${base}/api/projects/${encodeURIComponent(projectId)}/bgm`, { method: "DELETE" });
  assert.equal(bgmDel.status, 200);
  const bgmStatusAfter = await (await fetch(`${base}/api/projects/${encodeURIComponent(projectId)}/bgm`)).json();
  assert.equal(bgmStatusAfter.hasBgm, false);

  // 7. Traversal & escaping symlink blocked
  const badSave = await fetch(`${base}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "../escape", project: { title: "x" } }),
  });
  assert.equal(badSave.status, 400);

  assert.equal((await fetch(`${base}/api/projects/..%2Fsecret`)).status, 400);
  assert.equal((await fetch(`${base}/api/projects/${encodeURIComponent(projectId)}/snapshots/..%2Fproject.json`)).status, 400);

  const escapeLinkDir = path.join(projectsDir, "symlink-escape");
  await fs.symlink(dir, escapeLinkDir);
  assert.equal((await fetch(`${base}/api/projects/symlink-escape`)).status, 404);

  // 8. Delete project
  const delRes = await fetch(`${base}/api/projects/${encodeURIComponent(projectId)}`, { method: "DELETE" });
  assert.equal(delRes.status, 200);
  assert.equal((await fetch(`${base}/api/projects/${encodeURIComponent(projectId)}`)).status, 404);
});

test("saveProject never overwrites existing project snapshots from fastRenderSnapshotsDir staging area", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-save-no-overwrite-"));
  const projectsDir = path.join(dir, "projects");
  const stagingDir = path.join(dir, "server-render-assets", "proj-fix-a", "snapshots");
  await fs.mkdir(projectsDir, { recursive: true });
  await fs.mkdir(stagingDir, { recursive: true });
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  const makePng = (tag, width = 1920, height = 1080) => {
    const tagBytes = Buffer.from(tag, "utf8");
    const buf = Buffer.alloc(24 + tagBytes.length);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
    buf.writeUInt32BE(13, 8);
    buf.write("IHDR", 12, "ascii");
    buf.writeUInt32BE(width, 16);
    buf.writeUInt32BE(height, 20);
    tagBytes.copy(buf, 24);
    return buf;
  };

  const stagingSlide1 = makePng("STAGING-OLD-SLIDE-1");
  const stagingSlide2 = makePng("STAGING-OLD-SLIDE-2");
  await fs.writeFile(path.join(stagingDir, "0001.png"), stagingSlide1);
  await fs.writeFile(path.join(stagingDir, "0002.png"), stagingSlide2);

  // Initial save: copies initial snapshots into projects/<id>/snapshots/
  const firstSave = await saveProject(
    projectsDir,
    {
      id: "proj-fix-a",
      project: {
        id: "proj-fix-a",
        title: "快照保护测试",
        slides: [
          { id: "slide-1", index: 1, title: "第一页", narration: "初稿", durationSec: 5 },
          { id: "slide-2", index: 2, title: "第二页", narration: "初稿2", durationSec: 5 },
        ],
      },
    },
    { fastRenderSnapshotsDir: stagingDir },
  );
  assert.equal(firstSave.snapshots.length, 2);

  // Manually repair slide 1 in the authoritative project snapshots directory
  const projectSnapshotsDir = path.join(projectsDir, "proj-fix-a", "snapshots");
  const repairedSlide1 = makePng("REPAIRED-MANUAL-SLIDE-1");
  await fs.writeFile(path.join(projectSnapshotsDir, "0001.png"), repairedSlide1);

  // Add a previously missing slide 3 to staging
  const stagingSlide3 = makePng("STAGING-NEW-SLIDE-3");
  await fs.writeFile(path.join(stagingDir, "0003.png"), stagingSlide3);

  // Subsequent save (e.g. user edits narration / prompt and saves)
  const secondSave = await saveProject(
    projectsDir,
    {
      id: "proj-fix-a",
      project: {
        id: "proj-fix-a",
        title: "快照保护测试",
        slides: [
          { id: "slide-1", index: 1, title: "第一页", narration: "润色后的讲稿", durationSec: 6 },
          { id: "slide-2", index: 2, title: "第二页", narration: "初稿2", durationSec: 5 },
        ],
      },
    },
    { fastRenderSnapshotsDir: stagingDir },
  );
  assert.equal(secondSave.snapshots.length, 3);

  // Assert slide 1 was NOT overwritten by staging
  const slide1After = await fs.readFile(path.join(projectSnapshotsDir, "0001.png"));
  assert.deepEqual(slide1After, repairedSlide1);
  // Assert slide 2 remained intact
  const slide2After = await fs.readFile(path.join(projectSnapshotsDir, "0002.png"));
  assert.deepEqual(slide2After, stagingSlide2);
  // Assert missing slide 3 was backfilled from staging
  const slide3After = await fs.readFile(path.join(projectSnapshotsDir, "0003.png"));
  assert.deepEqual(slide3After, stagingSlide3);

  // Explicit replaceSnapshots: true still replaces all when intentionally requested
  await saveProject(
    projectsDir,
    {
      id: "proj-fix-a",
      project: { id: "proj-fix-a", title: "快照保护测试", slides: [] },
    },
    { fastRenderSnapshotsDir: stagingDir, replaceSnapshots: true },
  );
  const slide1Replaced = await fs.readFile(path.join(projectSnapshotsDir, "0001.png"));
  assert.deepEqual(slide1Replaced, stagingSlide1);
});
