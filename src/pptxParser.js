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

function parseRelationships(xml, baseDirectory) {
  const map = new Map();
  const matcher = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g;

  for (const match of xml.matchAll(matcher)) {
    const [, id, target] = match;
    map.set(id, normalizeOfficePath(baseDirectory, target));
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

  const relationshipMap = parseRelationships(xml, pathDirectoryName(slidePath));
  for (const match of xml.matchAll(/<Relationship\b[^>]*Id="([^"]+)"[^>]*Type="([^"]+)"[^>]*>/g)) {
    const [, id, type] = match;
    if (/\/notesSlide$/u.test(type)) {
      return relationshipMap.get(id) || "";
    }
  }

  return "";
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
    const textItems = extractParagraphText(slideXml);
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
