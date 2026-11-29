import test from "node:test";
import assert from "node:assert/strict";

import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

import { normalizePptxFontsForRender, normalizePreviewHtmlFonts } from "../server/pptxFontMap.mjs";

function readArchiveText(archive, entryPath) {
  const file = archive[entryPath];
  return file ? strFromU8(file) : "";
}

function buildFontFixtureDeck() {
  return zipSync(
    {
      "[Content_Types].xml": strToU8("<Types></Types>"),
      "ppt/presentation.xml": strToU8('<p:presentation><a:ea typeface="宋体"/><a:latin typeface="Times New Roman"/></p:presentation>'),
      "ppt/theme/theme1.xml": strToU8('<a:theme><a:fontScheme><a:minorFont><a:ea typeface="微软雅黑"/></a:minorFont></a:fontScheme></a:theme>'),
      "ppt/slides/slide1.xml": strToU8('<p:sld><a:rPr typeface="微软雅黑"/><a:rPr fontFace="楷体_GB2312"/></p:sld>'),
    },
    { level: 0 },
  );
}

test("normalizePptxFontsForRender maps common WPS font names for macOS rendering", () => {
  const result = normalizePptxFontsForRender(buildFontFixtureDeck(), { platform: "darwin" });

  assert.equal(result.changed, true);
  assert.deepEqual(
    result.replacements.sort((left, right) => left.fromName.localeCompare(right.fromName, "zh-CN")),
    [
      { fromName: "楷体_GB2312", toName: "Kaiti SC" },
      { fromName: "宋体", toName: "Songti SC" },
      { fromName: "微软雅黑", toName: "PingFang SC" },
    ],
  );

  const archive = unzipSync(result.buffer);
  const presentationXml = readArchiveText(archive, "ppt/presentation.xml");
  const themeXml = readArchiveText(archive, "ppt/theme/theme1.xml");
  const slideXml = readArchiveText(archive, "ppt/slides/slide1.xml");

  assert.match(presentationXml, /typeface="Songti SC"/);
  assert.match(themeXml, /typeface="PingFang SC"/);
  assert.match(slideXml, /typeface="PingFang SC"/);
  assert.match(slideXml, /fontFace="Kaiti SC"/);
});

test("normalizePptxFontsForRender leaves archive untouched when nothing matches", () => {
  const source = zipSync(
    {
      "ppt/slides/slide1.xml": strToU8('<p:sld><a:rPr typeface="Arial"/></p:sld>'),
    },
    { level: 0 },
  );

  const result = normalizePptxFontsForRender(source, { platform: "darwin" });
  assert.equal(result.changed, false);
  assert.deepEqual(result.replacements, []);
});

test("normalizePreviewHtmlFonts rewrites Quick Look CSS font families to local equivalents", () => {
  const html = '<style>.title{font-family:"微软雅黑";}.body{font-family:"宋体";}.note{font-family:"黑体";}</style>';
  const result = normalizePreviewHtmlFonts(html, { platform: "darwin" });

  assert.equal(result.changed, true);
  assert.match(result.html, /"PingFang SC"/);
  assert.match(result.html, /"Songti SC"/);
  assert.match(result.html, /"Heiti SC"/);
});
