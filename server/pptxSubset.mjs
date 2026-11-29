import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

function readArchiveText(archive, entryPath) {
  const file = archive[entryPath];
  return file ? strFromU8(file) : "";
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
  const parts = filePath.split("/");
  parts.pop();
  return parts.join("/");
}

function parseRelationships(xml, baseDirectory) {
  const relationships = [];
  const matcher = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Type="([^"]+)"[^>]*Target="([^"]+)"[^>]*\/>/g;

  for (const match of xml.matchAll(matcher)) {
    relationships.push({
      id: match[1],
      type: match[2],
      target: normalizeOfficePath(baseDirectory, match[3]),
      xml: match[0],
    });
  }

  return relationships;
}

function parsePresentationSlides(presentationXml, presentationRelsXml) {
  const slideMatches = [...presentationXml.matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"[^>]*\/>/g)];
  const relMap = new Map(parseRelationships(presentationRelsXml, "ppt").map((item) => [item.id, item]));

  return slideMatches
    .map((match) => {
      const relationship = relMap.get(match[1]);
      return relationship
        ? {
            relId: match[1],
            path: relationship.target,
            xml: match[0],
          }
        : null;
    })
    .filter(Boolean);
}

function normalizeRequestedSlideIndices(totalSlides, requestedIndices) {
  if (!Array.isArray(requestedIndices) || requestedIndices.length === 0) {
    return Array.from({ length: totalSlides }, (_, index) => index);
  }

  const seen = new Set();
  const normalized = [];
  requestedIndices.forEach((value) => {
    const index = Number(value);
    if (!Number.isInteger(index) || index < 0 || index >= totalSlides || seen.has(index)) {
      return;
    }
    seen.add(index);
    normalized.push(index);
  });

  return normalized.sort((left, right) => left - right);
}

function formatSlideRange(selectedIndices) {
  if (!Array.isArray(selectedIndices) || selectedIndices.length === 0) {
    return "";
  }

  const groups = [];
  let start = selectedIndices[0];
  let end = selectedIndices[0];

  for (let index = 1; index < selectedIndices.length; index += 1) {
    const value = selectedIndices[index];
    if (value === end + 1) {
      end = value;
      continue;
    }

    groups.push(start === end ? `${start + 1}` : `${start + 1}-${end + 1}`);
    start = value;
    end = value;
  }

  groups.push(start === end ? `${start + 1}` : `${start + 1}-${end + 1}`);
  return groups.join(",");
}

function replaceXmlSection(xml, sectionName, content) {
  const pattern = new RegExp(`<${sectionName}\\b[^>]*>[\\s\\S]*?<\\/${sectionName}>`);
  return xml.replace(pattern, (sectionXml) => {
    const openTag = sectionXml.match(new RegExp(`^<${sectionName}\\b[^>]*>`))?.[0] || `<${sectionName}>`;
    return `${openTag}${content}</${sectionName}>`;
  });
}

function rewritePresentationXml(presentationXml, selectedSlideEntries) {
  return replaceXmlSection(presentationXml, "p:sldIdLst", selectedSlideEntries.map((entry) => entry.xml).join(""));
}

function rewritePresentationRelsXml(presentationRelsXml, selectedRelIds) {
  const filteredRelationships = parseRelationships(presentationRelsXml, "ppt").filter((relationship) => {
    if (!/\/slide$/u.test(relationship.type)) {
      return true;
    }
    return selectedRelIds.has(relationship.id);
  });

  return replaceXmlSection(presentationRelsXml, "Relationships", filteredRelationships.map((entry) => entry.xml).join(""));
}

function getSlideRelationshipsPath(slidePath) {
  const fileName = slidePath.split("/").at(-1);
  return `ppt/slides/_rels/${fileName}.rels`;
}

function collectAuxiliaryEntriesForRemovedSlide(archive, slidePath) {
  const relsPath = getSlideRelationshipsPath(slidePath);
  const relsXml = readArchiveText(archive, relsPath);
  if (!relsXml) {
    return [];
  }

  const relatedEntries = [];
  parseRelationships(relsXml, pathDirectoryName(slidePath)).forEach((relationship) => {
    if (/\/notesSlide$/u.test(relationship.type)) {
      relatedEntries.push(relationship.target, `ppt/notesSlides/_rels/${relationship.target.split("/").at(-1)}.rels`);
    }
  });

  return relatedEntries;
}

export function createSubsetPptxBuffer(buffer, requestedIndices = []) {
  const archive = unzipSync(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
  const presentationXmlPath = "ppt/presentation.xml";
  const presentationRelsPath = "ppt/_rels/presentation.xml.rels";
  const presentationXml = readArchiveText(archive, presentationXmlPath);
  const presentationRelsXml = readArchiveText(archive, presentationRelsPath);

  if (!presentationXml || !presentationRelsXml) {
    throw new Error("PPTX 文件缺少 presentation.xml，无法裁切指定页码范围。");
  }

  const slideEntries = parsePresentationSlides(presentationXml, presentationRelsXml);
  if (slideEntries.length === 0) {
    throw new Error("PPTX 文件里没有可裁切的幻灯片。");
  }

  const selectedIndices = normalizeRequestedSlideIndices(slideEntries.length, requestedIndices);
  if (selectedIndices.length === 0) {
    throw new Error("指定的页码范围不在 PPT 幻灯片范围内。");
  }

  if (selectedIndices.length === slideEntries.length) {
    return {
      buffer: buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer),
      selectedIndices,
      totalSlides: slideEntries.length,
      slideRangeLabel: formatSlideRange(selectedIndices),
      partial: false,
    };
  }

  const selectedEntries = selectedIndices.map((index) => slideEntries[index]);
  const selectedRelIds = new Set(selectedEntries.map((entry) => entry.relId));
  const selectedPaths = new Set(selectedEntries.map((entry) => entry.path));
  const subsetArchive = { ...archive };

  subsetArchive[presentationXmlPath] = strToU8(rewritePresentationXml(presentationXml, selectedEntries));
  subsetArchive[presentationRelsPath] = strToU8(rewritePresentationRelsXml(presentationRelsXml, selectedRelIds));

  slideEntries.forEach((entry) => {
    if (selectedPaths.has(entry.path)) {
      return;
    }

    delete subsetArchive[entry.path];
    delete subsetArchive[getSlideRelationshipsPath(entry.path)];
    collectAuxiliaryEntriesForRemovedSlide(archive, entry.path).forEach((entryPath) => {
      delete subsetArchive[entryPath];
    });
  });

  return {
    buffer: zipSync(subsetArchive, { level: 6 }),
    selectedIndices,
    totalSlides: slideEntries.length,
    slideRangeLabel: formatSlideRange(selectedIndices),
    partial: true,
  };
}
