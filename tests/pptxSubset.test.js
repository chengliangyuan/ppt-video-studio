import test from "node:test";
import assert from "node:assert/strict";

import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

import { createSubsetPptxBuffer } from "../server/pptxSubset.mjs";

function readArchiveText(archive, entryPath) {
  const file = archive[entryPath];
  return file ? strFromU8(file) : "";
}

function buildFixtureDeck() {
  return zipSync(
    {
      "[Content_Types].xml": strToU8("<Types></Types>"),
      "ppt/presentation.xml": strToU8(
        [
          '<p:presentation xmlns:p="p" xmlns:r="r">',
          '<p:sldIdLst>',
          '<p:sldId id="256" r:id="rId1"/>',
          '<p:sldId id="257" r:id="rId2"/>',
          '<p:sldId id="258" r:id="rId3"/>',
          "</p:sldIdLst>",
          "</p:presentation>",
        ].join(""),
      ),
      "ppt/_rels/presentation.xml.rels": strToU8(
        [
          '<Relationships xmlns="rels">',
          '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>',
          '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>',
          '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide3.xml"/>',
          '<Relationship Id="rIdTheme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>',
          "</Relationships>",
        ].join(""),
      ),
      "ppt/slides/slide1.xml": strToU8("<slide>one</slide>"),
      "ppt/slides/slide2.xml": strToU8("<slide>two</slide>"),
      "ppt/slides/slide3.xml": strToU8("<slide>three</slide>"),
      "ppt/slides/_rels/slide1.xml.rels": strToU8(
        '<Relationships xmlns="rels"><Relationship Id="rIdNotes1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>',
      ),
      "ppt/slides/_rels/slide2.xml.rels": strToU8("<Relationships></Relationships>"),
      "ppt/slides/_rels/slide3.xml.rels": strToU8("<Relationships></Relationships>"),
      "ppt/notesSlides/notesSlide1.xml": strToU8("<notes>slide1</notes>"),
      "ppt/notesSlides/_rels/notesSlide1.xml.rels": strToU8("<Relationships></Relationships>"),
      "ppt/theme/theme1.xml": strToU8("<theme></theme>"),
    },
    { level: 0 },
  );
}

test("createSubsetPptxBuffer keeps only selected slides in presentation order", () => {
  const subset = createSubsetPptxBuffer(buildFixtureDeck(), [1]);

  assert.equal(subset.partial, true);
  assert.deepEqual(subset.selectedIndices, [1]);
  assert.equal(subset.totalSlides, 3);
  assert.equal(subset.slideRangeLabel, "2");

  const archive = unzipSync(subset.buffer);
  const presentationXml = readArchiveText(archive, "ppt/presentation.xml");
  const presentationRelsXml = readArchiveText(archive, "ppt/_rels/presentation.xml.rels");

  assert.match(presentationXml, /r:id="rId2"/);
  assert.doesNotMatch(presentationXml, /r:id="rId1"/);
  assert.doesNotMatch(presentationXml, /r:id="rId3"/);
  assert.match(presentationRelsXml, /Id="rId2"/);
  assert.doesNotMatch(presentationRelsXml, /Id="rId1"/);
  assert.doesNotMatch(presentationRelsXml, /Id="rId3"/);
  assert.ok(archive["ppt/slides/slide2.xml"]);
  assert.equal(archive["ppt/slides/slide1.xml"], undefined);
  assert.equal(archive["ppt/slides/slide3.xml"], undefined);
  assert.equal(archive["ppt/notesSlides/notesSlide1.xml"], undefined);
});

test("createSubsetPptxBuffer returns original bytes when all slides are requested", () => {
  const original = buildFixtureDeck();
  const subset = createSubsetPptxBuffer(original, []);

  assert.equal(subset.partial, false);
  assert.deepEqual(subset.selectedIndices, [0, 1, 2]);
  assert.equal(subset.totalSlides, 3);
  assert.equal(subset.slideRangeLabel, "1-3");
});
