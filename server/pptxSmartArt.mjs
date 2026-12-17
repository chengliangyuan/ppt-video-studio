import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

const DEFAULT_SLIDE_CX = 12192000;
const DEFAULT_SLIDE_CY = 6858000;
const SMARTART_FILL_HEX = "5B9BD5";
const SMARTART_TEXT_HEX = "FFFFFF";
const SMARTART_FONT_TYPEFACE = "Microsoft YaHei";
const EMU_PER_PT = 12700;

function decodeXmlEntities(value) {
  return String(value || "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&#10;", "\n")
    .replaceAll("&#13;", "\r")
    .replaceAll("&#9;", "\t")
    .replaceAll("&#160;", " ")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function escapeXml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function normalizeWhitespace(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function stripXml(value) {
  return String(value || "").replace(/<[^>]+>/g, "");
}

function normalizeOfficePath(baseDirectory, target) {
  const segments = `${baseDirectory}/${target}`.split("/");
  const resolved = [];

  for (const segment of segments) {
    if (!segment || segment === ".") {
      continue;
    }
    if (segment === "..") {
      resolved.pop();
      continue;
    }
    resolved.push(segment);
  }

  return resolved.join("/");
}

function pathDirectoryName(filePath) {
  const parts = String(filePath || "").split("/");
  parts.pop();
  return parts.join("/");
}

function getSlideRelationshipsPath(slidePath) {
  const fileName = String(slidePath || "").split("/").at(-1);
  return `ppt/slides/_rels/${fileName}.rels`;
}

function readArchiveText(archive, entryPath) {
  const file = archive[entryPath];
  return file ? strFromU8(file) : "";
}

function parseXmlAttributes(tagXml) {
  const attrs = {};
  for (const match of String(tagXml || "").matchAll(/([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g)) {
    attrs[match[1]] = match[2];
  }
  return attrs;
}

function parseRelationshipEntries(xml, baseDirectory) {
  const entries = [];
  for (const match of String(xml || "").matchAll(/<Relationship\b[^>]*>/g)) {
    const attrs = parseXmlAttributes(match[0]);
    if (!attrs.Id || !attrs.Target) {
      continue;
    }
    entries.push({
      id: attrs.Id,
      type: attrs.Type || "",
      target: normalizeOfficePath(baseDirectory, attrs.Target),
      raw: match[0],
    });
  }
  return entries;
}

function isSmartArtPlaceholderText(value) {
  const trimmed = String(value || "").trim();
  return (
    !trimmed ||
    trimmed === "[文本]" ||
    trimmed === "[Text]" ||
    trimmed === "点击此处添加文本" ||
    trimmed === "点击此处添加标题"
  );
}

function extractParagraphsFromXml(xml) {
  const paragraphs = [...String(xml || "").matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)]
    .map((match) => {
      const runs = [...match[1].matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((item) => item[1]);
      return normalizeWhitespace(decodeXmlEntities(stripXml(runs.join(""))));
    })
    .filter((item) => !isSmartArtPlaceholderText(item));

  if (paragraphs.length > 0) {
    return paragraphs;
  }

  return [...String(xml || "").matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)]
    .map((match) => normalizeWhitespace(decodeXmlEntities(stripXml(match[1]))))
    .filter((item) => !isSmartArtPlaceholderText(item));
}

function uniqueConsecutive(items) {
  return items.filter((item, index) => item && item !== items[index - 1]);
}

export function extractSmartArtBarItems(diagramXml) {
  const xml = String(diagramXml || "");
  if (!xml) {
    return [];
  }

  const points = [];
  const pointsById = new Map();
  const ptMatcher = /<dgm:pt\b([^>]*?)(?:\/>|>([\s\S]*?)<\/dgm:pt>)/g;

  for (const match of xml.matchAll(ptMatcher)) {
    const attrs = parseXmlAttributes(match[1]);
    const body = match[2] || "";
    const modelId = attrs.modelId || "";
    const type = attrs.type || "node";
    const tMatch = body.match(/<dgm:t\b[^>]*>([\s\S]*?)<\/dgm:t>/);
    const texts = tMatch ? uniqueConsecutive(extractParagraphsFromXml(tMatch[1])) : [];
    const point = {
      modelId,
      type,
      texts,
      order: points.length,
    };
    points.push(point);
    if (modelId && !pointsById.has(modelId)) {
      pointsById.set(modelId, point);
    }
  }

  const childrenByParent = new Map();
  const childIds = new Set();
  const cxnMatcher = /<dgm:cxn\b([^>]*?)(?:\/>|>[\s\S]*?<\/dgm:cxn>)/g;
  let cxnOrder = 0;

  for (const match of xml.matchAll(cxnMatcher)) {
    const attrs = parseXmlAttributes(match[1]);
    const type = attrs.type || "parOf";
    if (type !== "parOf") {
      continue;
    }
    const srcId = attrs.srcId || "";
    const destId = attrs.destId || "";
    if (!srcId || !destId) {
      continue;
    }
    const rawOrd = attrs.srcOrd !== undefined ? Number(attrs.srcOrd) : Number.POSITIVE_INFINITY;
    const srcOrd = Number.isFinite(rawOrd) ? rawOrd : Number.POSITIVE_INFINITY;
    if (!childrenByParent.has(srcId)) {
      childrenByParent.set(srcId, []);
    }
    childrenByParent.get(srcId).push({ destId, srcOrd, order: cxnOrder });
    childIds.add(destId);
    cxnOrder += 1;
  }

  for (const children of childrenByParent.values()) {
    children.sort((left, right) => {
      if (left.srcOrd !== right.srcOrd) {
        return left.srcOrd - right.srcOrd;
      }
      return left.order - right.order;
    });
  }

  const isDataTextPoint = (point) => point && (point.type === "node" || point.type === "asst");

  const collectSubtreeTexts = (modelId, visited) => {
    if (!modelId || visited.has(modelId)) {
      return [];
    }
    visited.add(modelId);
    const point = pointsById.get(modelId);
    const collected = [];
    if (isDataTextPoint(point) && point.texts.length > 0) {
      collected.push(...point.texts);
    }
    const children = childrenByParent.get(modelId) || [];
    for (const child of children) {
      collected.push(...collectSubtreeTexts(child.destId, visited));
    }
    return uniqueConsecutive(collected);
  };

  const collectDfsBars = (startIds) => {
    const bars = [];
    const visited = new Set();
    const visit = (modelId) => {
      if (!modelId || visited.has(modelId)) {
        return;
      }
      visited.add(modelId);
      const point = pointsById.get(modelId);
      if (isDataTextPoint(point) && point.texts.length > 0) {
        bars.push({ lines: [...point.texts] });
      }
      const children = childrenByParent.get(modelId) || [];
      for (const child of children) {
        visit(child.destId);
      }
    };

    for (const id of startIds) {
      visit(id);
    }
    for (const point of points) {
      if (!isDataTextPoint(point) || point.texts.length === 0) {
        continue;
      }
      if (point.modelId && visited.has(point.modelId)) {
        continue;
      }
      if (point.modelId) {
        visited.add(point.modelId);
      }
      bars.push({ lines: [...point.texts] });
    }
    return bars;
  };

  const docRoots = points.filter((point) => point.type === "doc" && point.modelId);
  if (docRoots.length > 0 && childrenByParent.size > 0) {
    const topBranchIds = [];
    for (const docRoot of docRoots) {
      const directChildren = childrenByParent.get(docRoot.modelId) || [];
      for (const child of directChildren) {
        topBranchIds.push(child.destId);
      }
    }

    const nonEmptyBranches = topBranchIds.filter((branchId) => {
      const probe = collectSubtreeTexts(branchId, new Set());
      return probe.length > 0;
    });

    if (nonEmptyBranches.length >= 2) {
      const visited = new Set(docRoots.map((root) => root.modelId));
      const bars = [];
      for (const branchId of nonEmptyBranches) {
        if (visited.has(branchId)) {
          continue;
        }
        visited.add(branchId);
        const branchPoint = pointsById.get(branchId);
        const ownTexts = isDataTextPoint(branchPoint) ? [...branchPoint.texts] : [];
        const descendantTexts = [];
        for (const child of childrenByParent.get(branchId) || []) {
          descendantTexts.push(...collectSubtreeTexts(child.destId, visited));
        }
        const uniqueDescendants = uniqueConsecutive(descendantTexts);
        if (ownTexts.length > 0 && uniqueDescendants.length > 0) {
          bars.push({
            lines: [ownTexts.join(" "), uniqueDescendants.join("；")],
          });
        } else if (ownTexts.length > 0) {
          bars.push({ lines: ownTexts });
        } else if (uniqueDescendants.length > 0) {
          bars.push({ lines: uniqueDescendants });
        }
      }

      for (const point of points) {
        if (!isDataTextPoint(point) || point.texts.length === 0) {
          continue;
        }
        if (point.modelId && visited.has(point.modelId)) {
          continue;
        }
        if (point.modelId) {
          visited.add(point.modelId);
        }
        bars.push({ lines: [...point.texts] });
      }

      if (bars.length > 0) {
        return bars;
      }
    }

    const dfsBars = collectDfsBars(docRoots.map((root) => root.modelId));
    if (dfsBars.length > 0) {
      return dfsBars;
    }
  }

  const rootIds = points.filter((point) => point.modelId && !childIds.has(point.modelId)).map((point) => point.modelId);
  const dfsBars = collectDfsBars(rootIds);
  if (dfsBars.length > 0) {
    return dfsBars;
  }

  const fallbackParagraphs = uniqueConsecutive(extractParagraphsFromXml(xml));
  return fallbackParagraphs.map((line) => ({ lines: [line] }));
}

function readSlideDimensions(archive) {
  const presentationXml = readArchiveText(archive, "ppt/presentation.xml");
  const match = presentationXml.match(/<p:sldSz\b([^>]*?)\/?>/);
  if (!match) {
    return { cx: DEFAULT_SLIDE_CX, cy: DEFAULT_SLIDE_CY };
  }
  const attrs = parseXmlAttributes(match[1]);
  const cx = Number(attrs.cx);
  const cy = Number(attrs.cy);
  return {
    cx: Number.isFinite(cx) && cx > 0 ? Math.round(cx) : DEFAULT_SLIDE_CX,
    cy: Number.isFinite(cy) && cy > 0 ? Math.round(cy) : DEFAULT_SLIDE_CY,
  };
}

function extractGraphicFrameBox(frameXml, slideSize) {
  const fallback = {
    x: Math.round(slideSize.cx * 0.08),
    y: Math.round(slideSize.cy * 0.24),
    cx: Math.round(slideSize.cx * 0.84),
    cy: Math.round(slideSize.cy * 0.66),
  };

  const xfrmMatch = frameXml.match(/<p:xfrm\b[^>]*>([\s\S]*?)<\/p:xfrm>/);
  if (!xfrmMatch) {
    return fallback;
  }

  const offMatch = xfrmMatch[1].match(/<a:off\b([^>]*?)\/?>/);
  const extMatch = xfrmMatch[1].match(/<a:ext\b([^>]*?)\/?>/);
  const offAttrs = offMatch ? parseXmlAttributes(offMatch[1]) : {};
  const extAttrs = extMatch ? parseXmlAttributes(extMatch[1]) : {};

  const x = Number(offAttrs.x);
  const y = Number(offAttrs.y);
  const cx = Number(extAttrs.cx);
  const cy = Number(extAttrs.cy);

  if (!Number.isFinite(cx) || cx <= 0 || !Number.isFinite(cy) || cy <= 0) {
    return fallback;
  }

  return {
    x: Number.isFinite(x) && x >= 0 ? Math.round(x) : fallback.x,
    y: Number.isFinite(y) && y >= 0 ? Math.round(y) : fallback.y,
    cx: Math.round(cx),
    cy: Math.round(cy),
  };
}

function findMaxShapeId(slideXml) {
  let maxId = 100;
  for (const match of String(slideXml || "").matchAll(/<p:cNvPr\b[^>]*\bid="(\d+)"/g)) {
    const parsed = Number(match[1]);
    if (Number.isInteger(parsed) && parsed > maxId) {
      maxId = parsed;
    }
  }
  return maxId;
}

function isSmartArtGraphicFrame(frameXml) {
  return /schemas\.openxmlformats\.org\/drawingml\/2006\/diagram/i.test(frameXml) || /<dgm:relIds\b/u.test(frameXml);
}

function computeBarFontSizeHundredthsPt(barCy, lineCount, longestLineChars) {
  const barPt = barCy / EMU_PER_PT;
  const usablePt = Math.max(10, barPt - 8);
  const heightBoundPt = (usablePt / Math.max(1, lineCount)) * 0.56;
  let sizePt = Math.min(18, Math.max(10, Math.floor(heightBoundPt)));
  if (longestLineChars > 48) {
    sizePt = Math.min(sizePt, 12);
  } else if (longestLineChars > 32) {
    sizePt = Math.min(sizePt, 14);
  }
  return Math.max(1000, Math.min(1800, Math.round(sizePt) * 100));
}

function buildRoundedRectGroupXml(bars, box, nextIdFn, groupIndex) {
  const count = bars.length;
  let gap = 0;
  if (count > 1) {
    gap = Math.min(140000, Math.round(box.cy * 0.04));
    const candidateBarH = Math.floor((box.cy - gap * (count - 1)) / count);
    if (candidateBarH < 180000) {
      gap = Math.max(20000, Math.floor(box.cy / (count * 8)));
    }
  }

  const totalGap = gap * Math.max(0, count - 1);
  const barCy = Math.max(120000, Math.floor((box.cy - totalGap) / count));
  const groupId = nextIdFn();

  const shapesXml = bars
    .map((bar, index) => {
      const shapeId = nextIdFn();
      const barY = box.y + index * (barCy + gap);
      const lines = Array.isArray(bar.lines) && bar.lines.length > 0 ? bar.lines : [""];
      const longestChars = lines.reduce((max, line) => Math.max(max, String(line).length), 0);
      const baseFontSize = computeBarFontSizeHundredthsPt(barCy, lines.length, longestChars);

      const paragraphsXml = lines
        .map((line, lineIndex) => {
          const lineSize = lineIndex === 0 ? baseFontSize : Math.max(1000, baseFontSize - 200);
          return `<a:p><a:pPr algn="l"/><a:r><a:rPr lang="zh-CN" sz="${lineSize}" b="1" dirty="0"><a:solidFill><a:srgbClr val="${SMARTART_TEXT_HEX}"/></a:solidFill><a:latin typeface="${SMARTART_FONT_TYPEFACE}"/><a:ea typeface="${SMARTART_FONT_TYPEFACE}"/></a:rPr><a:t>${escapeXml(line)}</a:t></a:r></a:p>`;
        })
        .join("");

      return [
        `<p:sp>`,
        `<p:nvSpPr><p:cNvPr id="${shapeId}" name="SmartArt Bar ${groupIndex}-${index + 1}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>`,
        `<p:spPr>`,
        `<a:xfrm><a:off x="${box.x}" y="${barY}"/><a:ext cx="${box.cx}" cy="${barCy}"/></a:xfrm>`,
        `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val 12000"/></a:avLst></a:prstGeom>`,
        `<a:solidFill><a:srgbClr val="${SMARTART_FILL_HEX}"/></a:solidFill>`,
        `<a:ln><a:noFill/></a:ln>`,
        `</p:spPr>`,
        `<p:txBody>`,
        `<a:bodyPr wrap="square" lIns="140000" tIns="45000" rIns="140000" bIns="45000" anchor="ctr"><a:normAutofit/></a:bodyPr>`,
        `<a:lstStyle/>`,
        paragraphsXml,
        `</p:txBody>`,
        `</p:sp>`,
      ].join("");
    })
    .join("");

  return [
    `<p:grpSp>`,
    `<p:nvGrpSpPr><p:cNvPr id="${groupId}" name="SmartArt Replacement Group ${groupIndex}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>`,
    `<p:grpSpPr><a:xfrm><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.cx}" cy="${box.cy}"/><a:chOff x="${box.x}" y="${box.y}"/><a:chExt cx="${box.cx}" cy="${box.cy}"/></a:xfrm></p:grpSpPr>`,
    shapesXml,
    `</p:grpSp>`,
  ].join("");
}

function removeDiagramRelationships(relsXml, removedRelIds, removeDrawingRels) {
  if (!relsXml || (removedRelIds.size === 0 && !removeDrawingRels)) {
    return relsXml;
  }

  return relsXml.replace(/<Relationship\b[^>]*\/>|<Relationship\b[^>]*>[\s\S]*?<\/Relationship>/g, (tagXml) => {
    const attrs = parseXmlAttributes(tagXml);
    if (attrs.Id && removedRelIds.has(attrs.Id)) {
      return "";
    }
    if (removeDrawingRels && /\/diagramDrawing$/u.test(attrs.Type || "")) {
      return "";
    }
    return tagXml;
  });
}

export function preprocessPptxSmartArtForRender(buffer) {
  const inputBytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || []);
  if (inputBytes.length === 0) {
    return {
      buffer: inputBytes,
      changed: false,
      replacedCount: 0,
      replacedSlides: [],
    };
  }

  let archive;
  try {
    archive = unzipSync(inputBytes);
  } catch {
    return {
      buffer: inputBytes,
      changed: false,
      replacedCount: 0,
      replacedSlides: [],
    };
  }

  const slidePaths = Object.keys(archive)
    .filter((entryPath) => /^ppt\/slides\/slide\d+\.xml$/u.test(entryPath))
    .sort((left, right) => {
      const leftNum = Number(left.match(/slide(\d+)\.xml$/u)?.[1] ?? 0);
      const rightNum = Number(right.match(/slide(\d+)\.xml$/u)?.[1] ?? 0);
      return leftNum - rightNum;
    });

  if (slidePaths.length === 0) {
    return {
      buffer: inputBytes,
      changed: false,
      replacedCount: 0,
      replacedSlides: [],
    };
  }

  const slideSize = readSlideDimensions(archive);
  const nextArchive = { ...archive };
  const replacedSlides = [];
  let totalReplacedCount = 0;

  for (const slidePath of slidePaths) {
    const slideXml = readArchiveText(archive, slidePath);
    if (!slideXml || !slideXml.includes("graphicFrame")) {
      continue;
    }

    const relsPath = getSlideRelationshipsPath(slidePath);
    const relsXml = readArchiveText(archive, relsPath);
    const relEntries = parseRelationshipEntries(relsXml, pathDirectoryName(slidePath));
    const relById = new Map(relEntries.map((entry) => [entry.id, entry]));
    const fallbackDiagramDataRel = relEntries.find((entry) => /\/diagramData$/u.test(entry.type)) || null;
    const drawingRels = relEntries.filter((entry) => /\/diagramDrawing$/u.test(entry.type));

    let nextShapeId = findMaxShapeId(slideXml) + 1;
    const allocateId = () => {
      const id = nextShapeId;
      nextShapeId += 1;
      return id;
    };

    const removedRelIds = new Set();
    const slideDiagramPaths = [];
    let slideReplacedFrames = 0;
    let slideBarCount = 0;
    let remainingSmartArtFrames = 0;

    const rewrittenSlideXml = slideXml.replace(/<p:graphicFrame\b[\s\S]*?<\/p:graphicFrame>/g, (frameXml) => {
      if (!isSmartArtGraphicFrame(frameXml)) {
        return frameXml;
      }

      const relIdsMatch = frameXml.match(/<dgm:relIds\b([^>]*?)\/?>/);
      const relIdsAttrs = relIdsMatch ? parseXmlAttributes(relIdsMatch[1]) : {};
      const dmRel = (relIdsAttrs["r:dm"] && relById.get(relIdsAttrs["r:dm"])) || fallbackDiagramDataRel;
      const dataPath = dmRel?.target || "";
      const dataXml = dataPath ? readArchiveText(archive, dataPath) : "";

      let bars = dataXml ? extractSmartArtBarItems(dataXml) : [];
      if (bars.length === 0 && drawingRels.length > 0) {
        const drawingTexts = [];
        for (const drawingRel of drawingRels) {
          const drawingXml = readArchiveText(archive, drawingRel.target);
          drawingTexts.push(...extractParagraphsFromXml(drawingXml));
        }
        bars = uniqueConsecutive(drawingTexts).map((line) => ({ lines: [line] }));
      }

      if (bars.length === 0) {
        remainingSmartArtFrames += 1;
        return frameXml;
      }

      const box = extractGraphicFrameBox(frameXml, slideSize);
      slideReplacedFrames += 1;
      slideBarCount += bars.length;
      if (dataPath) {
        slideDiagramPaths.push(dataPath);
      }

      for (const attrKey of ["r:dm", "r:lo", "r:qs", "r:cs"]) {
        if (relIdsAttrs[attrKey]) {
          removedRelIds.add(relIdsAttrs[attrKey]);
        }
      }
      if (dmRel?.id) {
        removedRelIds.add(dmRel.id);
      }

      return buildRoundedRectGroupXml(bars, box, allocateId, slideReplacedFrames);
    });

    if (slideReplacedFrames > 0) {
      nextArchive[slidePath] = strToU8(rewrittenSlideXml);
      if (relsXml) {
        const cleanedRels = removeDiagramRelationships(relsXml, removedRelIds, remainingSmartArtFrames === 0);
        nextArchive[relsPath] = strToU8(cleanedRels);
      }
      totalReplacedCount += slideReplacedFrames;
      replacedSlides.push({
        slidePath,
        diagramPaths: slideDiagramPaths,
        barCount: slideBarCount,
      });
    }
  }

  if (totalReplacedCount === 0) {
    return {
      buffer: inputBytes,
      changed: false,
      replacedCount: 0,
      replacedSlides: [],
    };
  }

  return {
    buffer: zipSync(nextArchive, { level: 6 }),
    changed: true,
    replacedCount: totalReplacedCount,
    replacedSlides,
  };
}
