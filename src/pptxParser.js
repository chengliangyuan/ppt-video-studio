import { strFromU8, unzipSync } from "fflate";

function decodeXmlEntities(value) {
  return value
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

function stripXml(value) {
  return value.replace(/<[^>]+>/g, "");
}

function normalizeWhitespace(value) {
  return value.replace(/\s+/g, " ").trim();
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

function readArchiveText(archive, path) {
  const file = archive[path];
  return file ? strFromU8(file) : "";
}

function uniqueConsecutive(items) {
  return items.filter((item, index) => item && item !== items[index - 1]);
}

function mergeBrokenTextFragments(items) {
  const merged = [];

  for (let index = 0; index < items.length; index += 1) {
    const current = items[index];
    const next = items[index + 1];
    const nextNext = items[index + 2];

    if (current === "/" && merged.length > 0 && next) {
      merged[merged.length - 1] = `${merged.at(-1)}/${next}`;
      index += 1;
      continue;
    }

    if (next === "/" && nextNext) {
      merged.push(`${current}/${nextNext}`);
      index += 2;
      continue;
    }

    if (
      /^[\d一二三四五六七八九十]+[.、．][^：:；;，,。!?！？\s]{1,3}$/.test(current) &&
      next &&
      next.length <= 8 &&
      !/^[\d一二三四五六七八九十]+[.、．]/.test(next)
    ) {
      merged.push(`${current}${next}`);
      index += 1;
      continue;
    }

    if (/[（(/-]$/.test(current) && next) {
      merged.push(`${current}${next}`);
      index += 1;
      continue;
    }

    merged.push(current);
  }

  return merged;
}

function mergeListMarkers(items) {
  const merged = [];

  for (let index = 0; index < items.length; index += 1) {
    const current = items[index];
    const next = items[index + 1];
    if (/^[\d一二三四五六七八九十]+[.、]?$/.test(current) && next) {
      merged.push(`${current}${next}`);
      index += 1;
      continue;
    }

    if (/^[•\-—]+$/.test(current) && next) {
      merged.push(next);
      index += 1;
      continue;
    }

    merged.push(current);
  }

  return merged;
}

function cleanTextItems(items) {
  const flattened = items
    .map((item) => normalizeWhitespace(decodeXmlEntities(stripXml(item))))
    .filter(Boolean)
    .filter((item) => !/^第?\d+页$/.test(item))
    .filter((item) => item !== "点击此处添加标题" && item !== "点击此处添加文本");

  return mergeBrokenTextFragments(mergeListMarkers(uniqueConsecutive(flattened)));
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
    });
  }
  return entries;
}

function parseRelationships(xml, baseDirectory) {
  const map = new Map();
  for (const entry of parseRelationshipEntries(xml, baseDirectory)) {
    map.set(entry.id, entry.target);
  }
  return map;
}

function getOrderedSlidePaths(archive) {
  const presentationXml = readArchiveText(archive, "ppt/presentation.xml");
  const relationshipXml = readArchiveText(archive, "ppt/_rels/presentation.xml.rels");

  if (presentationXml && relationshipXml) {
    const relationshipMap = parseRelationships(relationshipXml, "ppt");
    const orderedIds = [...presentationXml.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/g)].map((match) => match[1]);
    const orderedPaths = orderedIds
      .map((id) => relationshipMap.get(id))
      .filter((path) => path && archive[path]);

    if (orderedPaths.length > 0) {
      return orderedPaths;
    }
  }

  return Object.keys(archive)
    .filter((path) => /^ppt\/slides\/slide\d+\.xml$/.test(path))
    .sort((left, right) => {
      const leftNumber = Number(left.match(/slide(\d+)\.xml/)?.[1] ?? 0);
      const rightNumber = Number(right.match(/slide(\d+)\.xml/)?.[1] ?? 0);
      return leftNumber - rightNumber;
    });
}

function extractParagraphText(xml) {
  const paragraphs = [...xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)]
    .map((match) => {
      const paragraphXml = match[1];
      const textRuns = [...paragraphXml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((item) => item[1]);
      return textRuns.join("");
    })
    .filter(Boolean);

  if (paragraphs.length > 0) {
    return cleanTextItems(paragraphs);
  }

  const textRuns = [...xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g)].map((match) => match[1]);
  return cleanTextItems(textRuns);
}

function getSlideRelationshipsPath(slidePath) {
  const fileName = slidePath.split("/").at(-1);
  return `ppt/slides/_rels/${fileName}.rels`;
}

function getNotesPathForSlide(archive, slidePath) {
  const relationshipsPath = getSlideRelationshipsPath(slidePath);
  const xml = readArchiveText(archive, relationshipsPath);
  if (!xml) {
    return "";
  }

  for (const entry of parseRelationshipEntries(xml, pathDirectoryName(slidePath))) {
    if (/\/notesSlide$/u.test(entry.type)) {
      return entry.target || "";
    }
  }

  return "";
}

function isSmartArtPlaceholderText(value) {
  const trimmed = String(value || "").trim();
  return !trimmed || trimmed === "[文本]" || trimmed === "[Text]" || trimmed === "点击此处添加文本" || trimmed === "点击此处添加标题";
}

export function extractSmartArtTextItems(diagramXml) {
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
    const texts = tMatch ? extractParagraphText(tMatch[1]).filter((item) => !isSmartArtPlaceholderText(item)) : [];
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
  const collected = [];
  const visitedIds = new Set();

  const visit = (modelId) => {
    if (!modelId || visitedIds.has(modelId)) {
      return;
    }
    visitedIds.add(modelId);
    const point = pointsById.get(modelId);
    if (isDataTextPoint(point) && point.texts.length > 0) {
      collected.push(...point.texts);
    }
    const children = childrenByParent.get(modelId) || [];
    for (const child of children) {
      visit(child.destId);
    }
  };

  const docRoots = points.filter((point) => point.type === "doc" && point.modelId);
  if (docRoots.length > 0) {
    for (const root of docRoots) {
      visit(root.modelId);
    }
  } else {
    for (const point of points) {
      if (point.modelId && !childIds.has(point.modelId)) {
        visit(point.modelId);
      }
    }
  }

  for (const point of points) {
    if (!isDataTextPoint(point) || point.texts.length === 0) {
      continue;
    }
    if (point.modelId && visitedIds.has(point.modelId)) {
      continue;
    }
    if (point.modelId) {
      visitedIds.add(point.modelId);
    }
    collected.push(...point.texts);
  }

  if (collected.length > 0) {
    return uniqueConsecutive(collected);
  }

  return extractParagraphText(xml).filter((item) => !isSmartArtPlaceholderText(item));
}

function getDiagramDataPathsForSlide(archive, slidePath, slideXml) {
  const relationshipsPath = getSlideRelationshipsPath(slidePath);
  const relsXml = readArchiveText(archive, relationshipsPath);
  if (!relsXml) {
    return { dataPaths: [], drawingPaths: [] };
  }

  const entries = parseRelationshipEntries(relsXml, pathDirectoryName(slidePath));
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const dataPaths = [];
  const seenDataPaths = new Set();

  const pushDataPath = (target) => {
    if (target && archive[target] && !seenDataPaths.has(target)) {
      seenDataPaths.add(target);
      dataPaths.push(target);
    }
  };

  for (const match of String(slideXml || "").matchAll(/<dgm:relIds\b([^>]*?)\/?>/g)) {
    const attrs = parseXmlAttributes(match[1]);
    const dmId = attrs["r:dm"];
    if (dmId && byId.has(dmId)) {
      pushDataPath(byId.get(dmId).target);
    }
  }

  const drawingPaths = [];
  const seenDrawingPaths = new Set();
  for (const entry of entries) {
    if (/\/diagramData$/u.test(entry.type)) {
      pushDataPath(entry.target);
    } else if (/\/diagramDrawing$/u.test(entry.type) && entry.target && archive[entry.target] && !seenDrawingPaths.has(entry.target)) {
      seenDrawingPaths.add(entry.target);
      drawingPaths.push(entry.target);
    }
  }

  return { dataPaths, drawingPaths };
}

function readSlideSmartArtTexts(archive, slidePath, slideXml) {
  const { dataPaths, drawingPaths } = getDiagramDataPathsForSlide(archive, slidePath, slideXml);
  if (dataPaths.length === 0 && drawingPaths.length === 0) {
    return [];
  }

  const items = [];
  for (const dataPath of dataPaths) {
    const diagramXml = readArchiveText(archive, dataPath);
    items.push(...extractSmartArtTextItems(diagramXml));
  }

  if (items.length === 0 && drawingPaths.length > 0) {
    for (const drawingPath of drawingPaths) {
      const drawingXml = readArchiveText(archive, drawingPath);
      items.push(...extractParagraphText(drawingXml).filter((item) => !isSmartArtPlaceholderText(item)));
    }
  }

  return uniqueConsecutive(items);
}

function pathDirectoryName(filePath) {
  const parts = filePath.split("/");
  parts.pop();
  return parts.join("/");
}

function readSlideNotes(archive, slidePath) {
  const notesPath = getNotesPathForSlide(archive, slidePath);
  if (!notesPath || !archive[notesPath]) {
    return {
      notesItems: [],
      notesText: "",
      notesPath: "",
    };
  }

  const notesXml = readArchiveText(archive, notesPath);
  const notesItems = extractParagraphText(notesXml).filter((item) => item !== "点击此处添加备注");

  return {
    notesItems,
    notesText: notesItems.join("\n"),
    notesPath,
  };
}

function sanitizeTitle(value, fallbackIndex) {
  const clean = value.replace(/^[\d一二三四五六七八九十]+[.、\s]*/, "").trim();
  return clean || `第 ${fallbackIndex} 页`;
}

function pickTitle(textItems, fallbackIndex) {
  const preferred = textItems.find((item) => !/^[\d一二三四五六七八九十]+[.、]?$/.test(item));
  return sanitizeTitle(preferred ?? `第 ${fallbackIndex} 页`, fallbackIndex);
}

function pickBodyPoints(textItems, title) {
  const compactTitle = title.replace(/\s+/g, "");

  return textItems
    .filter((item) => sanitizeTitle(item, 1) !== title)
    .filter((item) => !/^[\d一二三四五六七八九十]+[.、]?$/.test(item))
    .filter((item) => {
      const compactItem = sanitizeTitle(item, 1).replace(/\s+/g, "");
      if (compactItem.length <= 4 && compactTitle.includes(compactItem)) {
        return false;
      }
      return true;
    });
}

function deckTitleFrom(fileName, slides) {
  const firstSlideTitle = slides[0]?.title?.trim();
  if (firstSlideTitle) {
    return firstSlideTitle;
  }

  return fileName.replace(/\.pptx$/i, "");
}

export function parsePptxBytes(bytes, { fileName = "deck.pptx" } = {}) {
  const archive = unzipSync(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
  const slidePaths = getOrderedSlidePaths(archive);

  if (slidePaths.length === 0) {
    throw new Error("没有在文件中找到有效的 PPT 幻灯片。");
  }

  const slides = slidePaths.map((path, index) => {
    const slideXml = readArchiveText(archive, path);
    const slideTextItems = extractParagraphText(slideXml);
    const smartArtTextItems = readSlideSmartArtTexts(archive, path, slideXml);
    const textItems = uniqueConsecutive([...slideTextItems, ...smartArtTextItems]);
    const notes = readSlideNotes(archive, path);
    const title = pickTitle(textItems, index + 1);
    const bodyPoints = pickBodyPoints(textItems, title);

    return {
      id: `slide-${index + 1}`,
      index: index + 1,
      title,
      bodyPoints,
      sourceParagraphs: textItems,
      textItems,
      rawText: textItems.join("\n"),
      notesItems: notes.notesItems,
      notesText: notes.notesText,
      notesPath: notes.notesPath,
      sourcePath: path,
    };
  });

  return {
    fileName,
    deckTitle: deckTitleFrom(fileName, slides),
    contentTrack: {
      id: "pptx-content",
      strategy: "pptx-xml",
      label: "原始 PPTX XML",
      status: "ready",
      slideCount: slides.length,
      notesSlides: slides.filter((slide) => slide.notesItems.length > 0).length,
      approximate: false,
      sourceFileName: fileName,
    },
    slides,
  };
}

export async function parsePptxFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return parsePptxBytes(bytes, { fileName: file.name });
}
