import test from "node:test";
import assert from "node:assert/strict";

import {
  buildLibreOfficeUserInstallationArg,
  countQuickLookSlides,
  createNativePreviewCacheKey,
  extractQuickLookSlideSize,
  normalizeQuickLookPreviewHtml,
  pickPresentationPreviewStrategy,
} from "../server/nativePreview.mjs";

test("buildLibreOfficeUserInstallationArg creates a file URL flag", () => {
  const argument = buildLibreOfficeUserInstallationArg("/tmp/libreoffice profile");
  assert.match(argument, /^-env:UserInstallation=file:\/\//);
  assert.match(argument, /libreoffice%20profile/);
});

test("normalizeQuickLookPreviewHtml adds px to Quick Look numeric lengths", () => {
  const html = `
    <style>
      div.slide, div.loading-slide { width: 720; height: 404;}
      .title { top:14; left:0; width:331; height:31; font-size:18; }
    </style>
  `;

  const normalized = normalizeQuickLookPreviewHtml(html);
  assert.match(normalized, /width: 720px;/);
  assert.match(normalized, /height: 404px;/);
  assert.match(normalized, /top:14px;/);
  assert.match(normalized, /font-size:18px;/);
});

test("countQuickLookSlides and extractQuickLookSlideSize read preview metadata", () => {
  const html = `
    <style>div.slide, div.loading-slide { width: 1280px; height: 720px;}</style>
    <div class="slide"></div>
    <div class="slide"></div>
    <div class="slide"></div>
  `;

  assert.equal(countQuickLookSlides(html), 3);
  assert.deepEqual(extractQuickLookSlideSize(html), {
    width: 1280,
    height: 720,
  });
});

test("pickPresentationPreviewStrategy prefers LibreOffice when a renderer binary is available", () => {
  assert.deepEqual(
    pickPresentationPreviewStrategy({
      renderEngineStatus: {
        available: true,
        binaryPath: "/Applications/LibreOffice.app/Contents/MacOS/soffice",
      },
    }),
    {
      engine: "libreoffice-pdf",
      engineLabel: "LibreOffice PDF 渲染",
      fidelity: "high",
      approximate: false,
    },
  );
});

test("pickPresentationPreviewStrategy falls back to Quick Look compatibility mode without LibreOffice", () => {
  assert.deepEqual(pickPresentationPreviewStrategy({ renderEngineStatus: { available: false, binaryPath: "" } }), {
    engine: "quicklook-office",
    engineLabel: "系统 Quick Look 兼容预览",
    fidelity: "medium",
    approximate: true,
  });
});

test("pickPresentationPreviewStrategy honors an explicit Quick Look hint for fast ranged previews", () => {
  assert.deepEqual(
    pickPresentationPreviewStrategy({
      renderEngineStatus: {
        available: true,
        binaryPath: "/Applications/LibreOffice.app/Contents/MacOS/soffice",
      },
      engineHint: "quicklook",
      platform: "darwin",
    }),
    {
      engine: "quicklook-office",
      engineLabel: "系统 Quick Look 兼容预览",
      fidelity: "medium",
      approximate: true,
    },
  );
});

test("Quick Look hints never override LibreOffice on non-macOS platforms", () => {
  for (const platform of ["linux", "win32"]) {
    const strategy = pickPresentationPreviewStrategy({
      renderEngineStatus: { available: true, binaryPath: "/example/soffice" },
      engineHint: "quicklook",
      platform,
    });
    assert.equal(strategy.engine, "libreoffice-pdf");
  }
});

test("createNativePreviewCacheKey changes when a page range is requested", () => {
  const source = new Uint8Array([1, 2, 3, 4]);

  assert.notEqual(
    createNativePreviewCacheKey(source, {}),
    createNativePreviewCacheKey(source, { slideIndices: [0] }),
  );
  assert.equal(
    createNativePreviewCacheKey(source, { slideIndices: [2, 0] }),
    createNativePreviewCacheKey(source, { slideIndices: [0, 2] }),
  );
  assert.notEqual(
    createNativePreviewCacheKey(source, { slideIndices: [0, 2] }),
    createNativePreviewCacheKey(source, { slideIndices: [0, 2], engineHint: "quicklook" }),
  );
});
