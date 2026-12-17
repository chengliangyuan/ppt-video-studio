import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

import { ensureNativePreviewBundle } from "../server/nativePreview.mjs";
import { extractSmartArtBarItems, preprocessPptxSmartArtForRender } from "../server/pptxSmartArt.mjs";

function buildSmartArtAndTablePptx() {
  return zipSync({
    "ppt/presentation.xml": strToU8(`
      <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
        xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:sldIdLst>
          <p:sldId id="256" r:id="rId1"/>
          <p:sldId id="257" r:id="rId2"/>
          <p:sldId id="258" r:id="rId3"/>
        </p:sldIdLst>
        <p:sldSz cx="12192000" cy="6858000"/>
      </p:presentation>
    `),
    "ppt/_rels/presentation.xml.rels": strToU8(`
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>
        <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>
      </Relationships>
    `),
    "ppt/slides/_rels/slide1.xml.rels": strToU8(`
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Target="../diagrams/data1.xml"/>
        <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramLayout" Target="../diagrams/layout1.xml"/>
        <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramQuickStyle" Target="../diagrams/quickStyle1.xml"/>
        <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramColors" Target="../diagrams/colors1.xml"/>
        <Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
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
              <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>三步推进路径</a:t></a:r></a:p></p:txBody>
            </p:sp>
            <p:graphicFrame>
              <p:nvGraphicFramePr><p:cNvPr id="10" name="SmartArt 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
              <p:xfrm><a:off x="914400" y="1600200"/><a:ext cx="10363200" cy="4500000"/></p:xfrm>
              <a:graphic>
                <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram">
                  <dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rId2" r:lo="rId3" r:qs="rId4" r:cs="rId5"/>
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
          <dgm:pt modelId="{N1}" type="node"><dgm:t><a:p><a:r><a:t>第一项：数据采集</a:t></a:r></a:p></dgm:t></dgm:pt>
          <dgm:pt modelId="{N2}" type="node"><dgm:t><a:p><a:r><a:t>第二项：指标分析</a:t></a:r></a:p></dgm:t></dgm:pt>
          <dgm:pt modelId="{N3}" type="node"><dgm:t><a:p><a:r><a:t>第三项：复盘优化</a:t></a:r></a:p></dgm:t></dgm:pt>
        </dgm:ptLst>
        <dgm:cxnLst>
          <dgm:cxn modelId="{C1}" type="parOf" srcId="{DOC}" destId="{N1}" srcOrd="0"/>
          <dgm:cxn modelId="{C2}" type="parOf" srcId="{DOC}" destId="{N2}" srcOrd="1"/>
          <dgm:cxn modelId="{C3}" type="parOf" srcId="{DOC}" destId="{N3}" srcOrd="2"/>
        </dgm:cxnLst>
      </dgm:dataModel>
    `),
    // Slide 2: regular table graphicFrame must NOT be touched
    "ppt/slides/slide2.xml": strToU8(`
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
        xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <p:cSld>
          <p:spTree>
            <p:graphicFrame>
              <p:nvGraphicFramePr><p:cNvPr id="3" name="Table 1"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
              <p:xfrm><a:off x="500000" y="1500000"/><a:ext cx="8000000" cy="3000000"/></p:xfrm>
              <a:graphic>
                <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
                  <a:tbl><a:tr h="370840"><a:tc><a:txBody><a:p><a:r><a:t>表格单元格</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl>
                </a:graphicData>
              </a:graphic>
            </p:graphicFrame>
          </p:spTree>
        </p:cSld>
      </p:sld>
    `),
    // Slide 3: circular/hierarchical SmartArt with parent + child nodes
    "ppt/slides/_rels/slide3.xml.rels": strToU8(`
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/diagramData" Target="../diagrams/data2.xml"/>
      </Relationships>
    `),
    "ppt/slides/slide3.xml": strToU8(`
      <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
        xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
        xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <p:cSld>
          <p:spTree>
            <p:graphicFrame>
              <p:nvGraphicFramePr><p:cNvPr id="4" name="Cycle Diagram"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>
              <p:xfrm><a:off x="1000000" y="1800000"/><a:ext cx="10000000" cy="4200000"/></p:xfrm>
              <a:graphic>
                <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/diagram">
                  <dgm:relIds xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" r:dm="rId9"/>
                </a:graphicData>
              </a:graphic>
            </p:graphicFrame>
          </p:spTree>
        </p:cSld>
      </p:sld>
    `),
    "ppt/diagrams/data2.xml": strToU8(`
      <dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"
        xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
        <dgm:ptLst>
          <dgm:pt modelId="{D}" type="doc"/>
          <dgm:pt modelId="{A}" type="node"><dgm:t><a:p><a:r><a:t>计划</a:t></a:r></a:p></dgm:t></dgm:pt>
          <dgm:pt modelId="{A1}" type="node"><dgm:t><a:p><a:r><a:t>制定目标</a:t></a:r></a:p></dgm:t></dgm:pt>
          <dgm:pt modelId="{B}" type="node"><dgm:t><a:p><a:r><a:t>执行</a:t></a:r></a:p></dgm:t></dgm:pt>
          <dgm:pt modelId="{B1}" type="node"><dgm:t><a:p><a:r><a:t>落地跟踪</a:t></a:r></a:p></dgm:t></dgm:pt>
        </dgm:ptLst>
        <dgm:cxnLst>
          <dgm:cxn modelId="{X1}" type="parOf" srcId="{D}" destId="{A}" srcOrd="0"/>
          <dgm:cxn modelId="{X2}" type="parOf" srcId="{A}" destId="{A1}" srcOrd="0"/>
          <dgm:cxn modelId="{X3}" type="parOf" srcId="{D}" destId="{B}" srcOrd="1"/>
          <dgm:cxn modelId="{X4}" type="parOf" srcId="{B}" destId="{B1}" srcOrd="0"/>
        </dgm:cxnLst>
      </dgm:dataModel>
    `),
  });
}

test("preprocessPptxSmartArtForRender replaces SmartArt graphicFrames with #5B9BD5 rounded bars and preserves tables", () => {
  const originalBytes = buildSmartArtAndTablePptx();
  const snapshotBefore = Buffer.from(originalBytes);

  const result = preprocessPptxSmartArtForRender(originalBytes);
  assert.equal(result.changed, true);
  assert.equal(result.replacedCount, 2);
  assert.equal(result.replacedSlides.length, 2);

  // Input buffer must remain completely untouched
  assert.deepEqual(Buffer.from(originalBytes), snapshotBefore);

  const outArchive = unzipSync(result.buffer);
  const slide1Xml = strFromU8(outArchive["ppt/slides/slide1.xml"]);
  const slide1Rels = strFromU8(outArchive["ppt/slides/_rels/slide1.xml.rels"]);
  const slide2Xml = strFromU8(outArchive["ppt/slides/slide2.xml"]);
  const slide3Xml = strFromU8(outArchive["ppt/slides/slide3.xml"]);

  // Slide 1: SmartArt graphicFrame removed, replaced by rounded-rect group with #5B9BD5 fill & bold white text
  assert.equal(slide1Xml.includes("<p:graphicFrame"), false);
  assert.equal(slide1Xml.includes("<p:grpSp>"), true);
  assert.equal(slide1Xml.includes('prst="roundRect"'), true);
  assert.equal(slide1Xml.includes('val="5B9BD5"'), true);
  assert.equal(slide1Xml.includes('val="FFFFFF"'), true);
  assert.equal(slide1Xml.includes('b="1"'), true);
  assert.equal(slide1Xml.includes("第一项：数据采集"), true);
  assert.equal(slide1Xml.includes("第二项：指标分析"), true);
  assert.equal(slide1Xml.includes("第三项：复盘优化"), true);
  // Title preserved
  assert.equal(slide1Xml.includes("三步推进路径"), true);

  // Vertical bars evenly stacked top-to-bottom starting at original frame y=1600200
  const grpMatch = slide1Xml.match(/<p:grpSp>[\s\S]*?<\/p:grpSp>/);
  assert.ok(grpMatch);
  const yCoords = [...grpMatch[0].matchAll(/<p:sp><p:nvSpPr>[\s\S]*?<a:off x="914400" y="(\d+)"\/>/g)].map((m) =>
    Number(m[1]),
  );
  assert.equal(yCoords.length, 3);
  assert.equal(yCoords[0], 1600200);
  assert.ok(yCoords[1] > yCoords[0]);
  assert.ok(yCoords[2] > yCoords[1]);

  // Slide 1 rels: diagram rels removed, notesSlide rel preserved
  assert.equal(slide1Rels.includes("diagramData"), false);
  assert.equal(slide1Rels.includes("notesSlide"), true);

  // Slide 2: regular table graphicFrame is untouched
  assert.equal(slide2Xml.includes("<p:graphicFrame>"), true);
  assert.equal(slide2Xml.includes("表格单元格"), true);

  // Slide 3: hierarchical/cycle SmartArt converted to vertical bars with both parent and child texts
  assert.equal(slide3Xml.includes("<p:graphicFrame"), false);
  assert.equal(slide3Xml.includes("计划"), true);
  assert.equal(slide3Xml.includes("制定目标"), true);
  assert.equal(slide3Xml.includes("执行"), true);
  assert.equal(slide3Xml.includes("落地跟踪"), true);
});

test("extractSmartArtBarItems flattens single-root hierarchy so each node gets its own bar", () => {
  const orgChartXml = `
    <dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"
      xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
      <dgm:ptLst>
        <dgm:pt modelId="{DOC}" type="doc"/>
        <dgm:pt modelId="{CEO}" type="node"><dgm:t><a:p><a:r><a:t>总负责人</a:t></a:r></a:p></dgm:t></dgm:pt>
        <dgm:pt modelId="{D1}" type="node"><dgm:t><a:p><a:r><a:t>研发部</a:t></a:r></a:p></dgm:t></dgm:pt>
        <dgm:pt modelId="{D2}" type="node"><dgm:t><a:p><a:r><a:t>产品部</a:t></a:r></a:p></dgm:t></dgm:pt>
      </dgm:ptLst>
      <dgm:cxnLst>
        <dgm:cxn modelId="{C0}" type="parOf" srcId="{DOC}" destId="{CEO}" srcOrd="0"/>
        <dgm:cxn modelId="{C1}" type="parOf" srcId="{CEO}" destId="{D1}" srcOrd="0"/>
        <dgm:cxn modelId="{C2}" type="parOf" srcId="{CEO}" destId="{D2}" srcOrd="1"/>
      </dgm:cxnLst>
    </dgm:dataModel>
  `;
  const bars = extractSmartArtBarItems(orgChartXml);
  assert.deepEqual(bars, [
    { lines: ["总负责人"] },
    { lines: ["研发部"] },
    { lines: ["产品部"] },
  ]);
});

test("ensureNativePreviewBundle passes SmartArt-preprocessed working copy to LibreOffice while keeping original PPTX untouched", async (t) => {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "ppt-smartart-preview-"));
  const generatedPreviewDir = path.join(dir, "generated", "native-preview");
  const capturedInputPath = path.join(dir, "captured-soffice-input.pptx");
  const fakeSofficePath = path.join(dir, "fake-soffice.sh");
  const prevLibreOfficePath = process.env.LIBREOFFICE_PATH;

  await fs.writeFile(
    fakeSofficePath,
    `#!/bin/sh
OUT_DIR=""
INPUT_FILE=""
while [ "$#" -gt 0 ]; do
  if [ "$1" = "--outdir" ]; then
    shift
    OUT_DIR="$1"
  else
    INPUT_FILE="$1"
  fi
  shift
done
cp "$INPUT_FILE" "${capturedInputPath}"
BASE_NAME=$(basename "$INPUT_FILE" .pptx)
printf '%%PDF-1.4\\n%%%%EOF\\n' > "$OUT_DIR/$BASE_NAME.pdf"
`,
    { mode: 0o755 },
  );

  process.env.LIBREOFFICE_PATH = fakeSofficePath;
  t.after(async () => {
    if (prevLibreOfficePath === undefined) {
      delete process.env.LIBREOFFICE_PATH;
    } else {
      process.env.LIBREOFFICE_PATH = prevLibreOfficePath;
    }
    await fs.rm(dir, { recursive: true, force: true });
  });

  const originalBytes = buildSmartArtAndTablePptx();
  const manifest = await ensureNativePreviewBundle({
    buffer: originalBytes,
    fileName: "smartart-demo.pptx",
    generatedPreviewDir,
    preprocessSmartArt: true,
  });

  assert.equal(manifest.engine, "libreoffice-pdf");
  assert.ok(manifest.pdfUrl.endsWith(".pdf"));

  // 1. Original PPTX saved inside native-preview/<cacheKey>/ must remain byte-for-byte unchanged
  const savedOriginalPath = path.join(generatedPreviewDir, manifest.id, "smartart-demo.pptx");
  const savedOriginalBytes = await fs.readFile(savedOriginalPath);
  assert.deepEqual(savedOriginalBytes, Buffer.from(originalBytes));
  const savedOriginalSlide1 = strFromU8(unzipSync(savedOriginalBytes)["ppt/slides/slide1.xml"]);
  assert.equal(savedOriginalSlide1.includes("<p:graphicFrame>"), true);

  // 2. Working copy passed to LibreOffice must have SmartArt replaced with rounded rects
  const capturedBytes = await fs.readFile(capturedInputPath);
  const capturedSlide1 = strFromU8(unzipSync(capturedBytes)["ppt/slides/slide1.xml"]);
  assert.equal(capturedSlide1.includes("<p:graphicFrame"), false);
  assert.equal(capturedSlide1.includes('val="5B9BD5"'), true);
  assert.equal(capturedSlide1.includes("第一项：数据采集"), true);

  // 3. Temporary .render-work directory must be cleaned up
  await assert.rejects(() => fs.access(path.join(generatedPreviewDir, manifest.id, ".render-work")));
});
