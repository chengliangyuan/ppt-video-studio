import test from "node:test";
import assert from "node:assert/strict";

import { strToU8, zipSync } from "fflate";

import { parsePptxBytes } from "../src/pptxParser.js";

function buildMinimalPptx() {
  return zipSync({
    "ppt/presentation.xml": strToU8(`
      <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
        xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst>
          <p:sldId id="256" r:id="rId2"/>
          <p:sldId id="257" r:id="rId5"/>
          <p:sldId id="258" r:id="rId7"/>
        </p:sldIdLst>
      </p:presentation>
    `),
    "ppt/_rels/presentation.xml.rels": strToU8(`
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId2" Type="slide" Target="slides/slide2.xml"/>
        <Relationship Id="rId5" Type="slide" Target="slides/slide1.xml"/>
        <Relationship Id="rId7" Type="slide" Target="slides/slide3.xml"/>
      </Relationships>
    `),
    "ppt/slides/_rels/slide2.xml.rels": strToU8(`
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
      </Relationships>
    `),
    "ppt/slides/slide1.xml": strToU8(`
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
        xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <a:t>第二页总结</a:t>
        <a:t>执行要求</a:t>
      </p:sld>
    `),
    "ppt/slides/slide2.xml": strToU8(`
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
        xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <a:p><a:r><a:t>第一页概述</a:t></a:r></a:p>
        <a:p><a:r><a:t>1.</a:t></a:r><a:r><a:t>背景说明</a:t></a:r></a:p>
        <a:p><a:r><a:t>2.</a:t></a:r><a:r><a:t>关键目标</a:t></a:r></a:p>
        <a:p><a:r><a:t>设备</a:t></a:r></a:p>
        <a:p><a:r><a:t>/</a:t></a:r></a:p>
        <a:p><a:r><a:t>材料分区</a:t></a:r></a:p>
      </p:sld>
    `),
    "ppt/slides/slide3.xml": strToU8(`
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
        xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <a:t>核心目标</a:t>
        <a:t>1、核心</a:t>
        <a:t>目标</a:t>
        <a:t>执行事项</a:t>
      </p:sld>
    `),
    "ppt/notesSlides/notesSlide1.xml": strToU8(`
      <p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
        xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <a:p><a:r><a:t>讲者备注：这一页需要先说明背景，再引出目标。</a:t></a:r></a:p>
      </p:notes>
    `),
  });
}

test("parsePptxBytes respects presentation order and merges list markers", () => {
  const deck = parsePptxBytes(buildMinimalPptx(), { fileName: "演示稿.pptx" });

  assert.equal(deck.slides.length, 3);
  assert.equal(deck.deckTitle, "第一页概述");
  assert.equal(deck.slides[0].title, "第一页概述");
  assert.deepEqual(deck.slides[0].bodyPoints, ["1.背景说明", "2.关键目标", "设备/材料分区"]);
  assert.equal(deck.slides[0].notesText, "讲者备注：这一页需要先说明背景，再引出目标。");
  assert.equal(deck.slides[1].title, "第二页总结");
  assert.deepEqual(deck.slides[2].bodyPoints, ["执行事项"]);
});
