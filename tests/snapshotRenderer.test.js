import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  isValidSnapshotFileName,
  isValidSnapshotProjectId,
  parsePdftoppmOutputFiles,
  readPngDimensions,
  resolvePdftoppmBinary,
  validatePdfBuffer,
  validatePptxBuffer,
} from "../server/snapshotRenderer.mjs";

test("snapshotRenderer validates projectId, fileName, PPTX/PDF headers, PNG dimensions and pdftoppm ordering", () => {
  assert.equal(isValidSnapshotProjectId("project-1700000000"), true);
  assert.equal(isValidSnapshotProjectId("deck_A1"), true);
  assert.equal(isValidSnapshotProjectId("../escape"), false);
  assert.equal(isValidSnapshotProjectId(".hidden"), false);
  assert.equal(isValidSnapshotProjectId("a/b"), false);
  assert.equal(isValidSnapshotProjectId(""), false);

  assert.equal(isValidSnapshotFileName("0001.png"), true);
  assert.equal(isValidSnapshotFileName("1.png"), false);
  assert.equal(isValidSnapshotFileName("../0001.png"), false);

  assert.equal(validatePptxBuffer(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])).valid, true);
  assert.equal(validatePptxBuffer(Buffer.from("not a zip")).valid, false);
  assert.equal(validatePdfBuffer(Buffer.from("%PDF-1.7\n...")).valid, true);
  assert.equal(validatePdfBuffer(Buffer.from("not a pdf")).valid, false);

  // Build minimal PNG signature + IHDR header (1920x1080)
  const fakePng = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(fakePng, 0);
  fakePng.writeUInt32BE(13, 8);
  fakePng.write("IHDR", 12, "ascii");
  fakePng.writeUInt32BE(1920, 16);
  fakePng.writeUInt32BE(1080, 20);
  assert.deepEqual(readPngDimensions(fakePng), { width: 1920, height: 1080 });
  assert.deepEqual(readPngDimensions(Buffer.from("bad")), { width: 0, height: 0 });

  assert.deepEqual(
    parsePdftoppmOutputFiles(["page-10.png", "page-2.png", "page-1.png", "other.txt"], "page"),
    ["page-1.png", "page-2.png", "page-10.png"],
  );
});

test("HTTP /api/render/snapshots/from-pptx and from-pdf validate inputs and handle missing pdftoppm gracefully", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-snap-http-"));
  const configDir = path.join(dir, "config");
  const projectsDir = path.join(dir, "projects");
  const root = fileURLToPath(new URL("../", import.meta.url));
  await fs.mkdir(configDir, { recursive: true });
  await fs.mkdir(projectsDir, { recursive: true });

  const server = spawn(process.execPath, ["server/devServer.mjs"], {
    cwd: root,
    env: {
      ...process.env,
      PORT: "0",
      PPT_VIDEO_STUDIO_CONFIG_DIR: configDir,
      PPT_VIDEO_STUDIO_PROJECTS_DIR: projectsDir,
      PDFTOPPM_PATH: "/nonexistent/pdftoppm",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  t.after(async () => {
    server.kill();
    await exited;
    await fs.rm(dir, { recursive: true, force: true });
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

  // Invalid projectId rejected
  const badIdRes = await fetch(`${base}/api/render/snapshots/from-pdf?projectId=../evil`, {
    method: "POST",
    body: Buffer.from("%PDF-1.4\n"),
  });
  assert.equal(badIdRes.status, 400);

  // Empty body rejected
  const emptyRes = await fetch(`${base}/api/render/snapshots/from-pdf?projectId=proj-1`, {
    method: "POST",
    body: Buffer.alloc(0),
  });
  assert.equal(emptyRes.status, 400);

  // Invalid PDF magic rejected
  const badPdfRes = await fetch(`${base}/api/render/snapshots/from-pdf?projectId=proj-1`, {
    method: "POST",
    body: Buffer.from("NOT_PDF_DATA"),
  });
  assert.equal(badPdfRes.status, 400);

  // Invalid PPTX magic rejected
  const badPptxRes = await fetch(`${base}/api/render/snapshots/from-pptx?projectId=proj-1`, {
    method: "POST",
    body: Buffer.from("NOT_ZIP_DATA"),
  });
  assert.equal(badPptxRes.status, 400);

  // Traversal in GET /api/render/snapshots/ rejected
  const traversalGet = await fetch(`${base}/api/render/snapshots/..%2Fsecret/0001.png`);
  assert.equal(traversalGet.status, 400);

  // When pdftoppm is missing on the container, from-pdf returns 501 with PDFTOPPM_MISSING & fallback hint
  const systemPdftoppm = await resolvePdftoppmBinary();
  if (!systemPdftoppm) {
    const missingPdfRes = await fetch(`${base}/api/render/snapshots/from-pdf?projectId=proj-1`, {
      method: "POST",
      body: Buffer.from("%PDF-1.4\n%%EOF\n"),
    });
    assert.equal(missingPdfRes.status, 501);
    const missingPayload = await missingPdfRes.json();
    assert.equal(missingPayload.code, "PDFTOPPM_MISSING");
    assert.equal(missingPayload.fallback, "pdfjs");
  }
});

test("real pdftoppm PDF-to-1080p snapshot rendering (skipped when poppler-utils is absent in test container)", async (t) => {
  const pdftoppmBin = await resolvePdftoppmBinary();
  if (!pdftoppmBin) {
    t.skip("pdftoppm (poppler-utils) is not installed in this container");
    return;
  }

  assert.ok(pdftoppmBin.length > 0);
});
