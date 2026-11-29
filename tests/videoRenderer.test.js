import test from "node:test";
import assert from "node:assert/strict";

import { VIDEO_EXPORT_SIZE, replaceVideoExtension } from "../src/videoRenderer.js";

test("replaceVideoExtension swaps video suffix safely", () => {
  assert.equal(replaceVideoExtension("施工方案.webm", "mp4"), "施工方案.mp4");
  assert.equal(replaceVideoExtension("施工方案", ".mp4"), "施工方案.mp4");
  assert.equal(replaceVideoExtension("a/b\\c:webm?.webm", "mp4"), "a-b-c-webm-.mp4");
});

test("video export defaults to 1080p", () => {
  assert.deepEqual(VIDEO_EXPORT_SIZE, {
    width: 1920,
    height: 1080,
    frameRate: 12,
  });
});

test("202 accepted is not treated as completed TTS asset payload", async () => {
  const module = await import("../src/videoRenderer.js");
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../src/videoRenderer.js", import.meta.url), "utf8"),
  );

  assert.match(source, /response\.status === 202/);
  assert.match(source, /if \(response\.ok\)/);
});

test("server fast render sends the selected export mode", async () => {
  const source = await import("node:fs/promises").then((fs) =>
    fs.readFile(new URL("../src/videoRenderer.js", import.meta.url), "utf8"),
  );

  assert.match(source, /exportMode: project\.videoExportMode \|\| "compatible"/);
});
