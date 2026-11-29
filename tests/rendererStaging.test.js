import test from "node:test";
import assert from "node:assert/strict";

import { buildRendererStagingPlan } from "../server/rendererStaging.mjs";

test("buildRendererStagingPlan stages a macOS app bundle as a full app runtime", () => {
  const plan = buildRendererStagingPlan(
    "/Applications/LibreOffice.app/Contents/MacOS/soffice",
    "/tmp/ppt-video-studio",
    { platform: "darwin" },
  );

  assert.deepEqual(plan, {
    kind: "macos-app-bundle",
    sourcePath: "/Applications/LibreOffice.app",
    targetPath: "/tmp/ppt-video-studio/vendor/office-renderer/LibreOffice.app",
    expectedBinaryPath: "/tmp/ppt-video-studio/vendor/office-renderer/LibreOffice.app/Contents/MacOS/soffice",
  });
});

test("buildRendererStagingPlan stages a program directory on linux-style layouts", () => {
  const plan = buildRendererStagingPlan("/opt/libreoffice/program/soffice", "/tmp/ppt-video-studio", {
    platform: "linux",
  });

  assert.deepEqual(plan, {
    kind: "program-dir",
    sourcePath: "/opt/libreoffice/program",
    targetPath: "/tmp/ppt-video-studio/vendor/office-renderer/program",
    expectedBinaryPath: "/tmp/ppt-video-studio/vendor/office-renderer/program/soffice",
  });
});

test("buildRendererStagingPlan falls back to direct binary staging", () => {
  const plan = buildRendererStagingPlan("/custom/soffice", "/tmp/ppt-video-studio", {
    platform: "linux",
  });

  assert.deepEqual(plan, {
    kind: "binary-file",
    sourcePath: "/custom/soffice",
    targetPath: "/tmp/ppt-video-studio/vendor/office-renderer/soffice",
    expectedBinaryPath: "/tmp/ppt-video-studio/vendor/office-renderer/soffice",
  });
});
