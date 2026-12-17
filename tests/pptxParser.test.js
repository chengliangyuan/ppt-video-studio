import test from "node:test";
import assert from "node:assert/strict";

import { strToU8, zipSync } from "fflate";

import { extractSmartArtTextItems, parsePptxBytes } from "../src/pptxParser.js";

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

function buildSmartArtFixturePptx() {
  return zipSync({
    "ppt/presentation.xml": strToU8(`
      <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
        xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst>
          <p:sldId id="256" r:id="rId1"/>
        </p:sldIdLst>
        <p:sldSz cx="12192000" cy="6858000"/>
      </p:presentation>
    `),
    "ppt/_rels/presentation.xml.rels": strToU8(`
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
      </Relationships>
    `),
    "ppt/slides/_rels/slide1.xml.rels": strToU8(`
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Target="../diagrams/data1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Id="rId2"/>
        <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramLayout" Target="../diagrams/layout1.xml"/>
      </Relationships>
    `),
    "ppt/slides/slide1.xml": strToU8(`
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
        xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
        xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:cSld>
          <p:spTree>
            <p:sp>
              <p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
              <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>核心流程总览</a:t></a:r></a:p></p:txBody>
            </p:sp>
            <p:graphicFrame>
              <p:nvGraphicFramePr><p:cNvPr id="5" name="Diagram 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
              <p:xfrm><a:off x="914400" y="1600200"/><a:ext cx="10363200" cy="4500000"/></p:xfrm>
              <a:graphic>
                <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram">
                  <dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rId2" r:lo="rId3"/>
                </a:graphicData>
              </a:graphic>
            </p:graphicFrame>
          </p:spTree>
        </p:cSld>
      </p:sld>
    `),
    "ppt/diagrams/data1.xml": strToU8(`
      <dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"
        xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <dgm:ptLst>
          <dgm:pt modelId="{DOC}" type="doc"/>
          <dgm:pt modelId="{P2}" type="node">
            <dgm:t><a:p><a:r><a:t>第二步：方案评审</a:t></a:r></a:p></dgm:t>
          </dgm:pt>
          <dgm:pt modelId="{P1}">
            <dgm:t><a:p><a:r><a:t>第一步：需求确认</a:t></a:r></a:p></dgm:t>
          </dgm:pt>
          <dgm:pt modelId="{P3}" type="node">
            <dgm:t><a:p><a:r><a:t>第三步：上线验收</a:t></a:r></a:p></dgm:t>
          </dgm:pt>
          <dgm:pt modelId="{P2_SUB}" type="node">
            <dgm:t><a:p><a:r><a:t>输出技术规格书</a:t></a:r></a:p></dgm:t>
          </dgm:pt>
          <dgm:pt modelId="{PRES}" type="pres">
            <dgm:t><a:p><a:r><a:t>布局占位不应重复</a:t></a:r></a:p></dgm:t>
          </dgm:pt>
        </dgm:ptLst>
        <dgm:cxnLst>
          <dgm:cxn modelId="{C1}" type="parOf" srcId="{DOC}" destId="{P1}" srcOrd="0" destOrd="0"/>
          <dgm:cxn modelId="{C2}" type="parOf" srcId="{DOC}" destId="{P2}" srcOrd="1" destOrd="0"/>
          <dgm:cxn modelId="{C3}" type="parOf" srcId="{P2}" destId="{P2_SUB}" srcOrd="0" destOrd="0"/>
          <dgm:cxn modelId="{C4}" type="parOf" srcId="{DOC}" destId="{P3}" srcOrd="2" destOrd="0"/>
        </dgm:cxnLst>
      </dgm:dataModel>
    `),
  });
}

test("parsePptxBytes extracts SmartArt diagram texts in reading order into bodyPoints and sourceParagraphs", () => {
  const deck = parsePptxBytes(buildSmartArtFixturePptx(), { fileName: "smartart-demo.pptx" });

  assert.equal(deck.slides.length, 1);
  assert.equal(deck.slides[0].title, "核心流程总览");
  assert.deepEqual(deck.slides[0].bodyPoints, [
    "第一步：需求确认",
    "第二步：方案评审",
    "输出技术规格书",
    "第三步：上线验收",
  ]);
  assert.deepEqual(deck.slides[0].sourceParagraphs, [
    "核心流程总览",
    "第一步：需求确认",
    "第二步：方案评审",
    "输出技术规格书",
    "第三步：上线验收",
  ]);
});

test("extractSmartArtTextItems handles flat diagram XML without cxnLst", () => {
  const xml = `
    <dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <dgm:ptLst>
        <dgm:pt modelId="{1}" type="node"><dgm:t><a:p><a:r><a:t>循环节点A</a:t></a:r></a:p></dgm:t></dgm:pt>
        <dgm:pt modelId="{2}" type="node"><dgm:t><a:p><a:r><a:t>[文本]</a:t></a:r></a:p></dgm:t></dgm:pt>
        <dgm:pt modelId="{3}" type="node"><dgm:t><a:p><a:r><a:t>循环节点B</a:t></a:r></a:p></dgm:t></dgm:pt>
      </dgm:ptLst>
    </dgm:dataModel>
  `;
  assert.deepEqual(extractSmartArtTextItems(xml), ["循环节点A", "循环节点B"]);
});
