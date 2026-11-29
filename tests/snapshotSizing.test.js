import test from "node:test";
import assert from "node:assert/strict";

import {
  SNAPSHOT_MAX_SCALE,
  SNAPSHOT_TARGET_HEIGHT,
  SNAPSHOT_TARGET_WIDTH,
  resolveSnapshotRenderSize,
} from "../src/snapshotSizing.js";

test("resolveSnapshotRenderSize upscales 720p slide snapshots for sharper export", () => {
  const result = resolveSnapshotRenderSize(1280, 720);

  assert.equal(result.scale, 2);
  assert.equal(result.width, 2560);
  assert.equal(result.height, 1440);
});

test("resolveSnapshotRenderSize respects cap for larger canvases", () => {
  const result = resolveSnapshotRenderSize(2200, 1238);

  assert.equal(result.scale, Math.min(SNAPSHOT_MAX_SCALE, Math.max(1, SNAPSHOT_TARGET_WIDTH / 2200, SNAPSHOT_TARGET_HEIGHT / 1238)));
  assert.equal(result.width, Math.round(2200 * result.scale));
  assert.equal(result.height, Math.round(1238 * result.scale));
});
