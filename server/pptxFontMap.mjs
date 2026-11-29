import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

const BASE_FONT_ALIASES = [
  ["Microsoft YaHei", "PingFang SC"],
  ["微软雅黑", "PingFang SC"],
  ["微软雅黑 Light", "PingFang SC"],
  ["Microsoft JhengHei", "PingFang TC"],
  ["等线", "PingFang SC"],
  ["DengXian", "PingFang SC"],
  ["黑体", "Heiti SC"],
  ["SimHei", "Heiti SC"],
  ["思源黑体 Regular", "PingFang SC"],
  ["思源黑體 Regular", "PingFang SC"],
  ["思源黑體 Bold", "PingFang SC"],
  ["思源黑体 Bold", "PingFang SC"],
  ["宋体", "Songti SC"],
  ["SimSun", "Songti SC"],
  ["新細明體", "Songti TC"],
  ["PMingLiU", "Songti TC"],
  ["仿宋", "STFangsong"],
  ["仿宋_GB2312", "STFangsong"],
  ["FangSong", "STFangsong"],
  ["FangSong_GB2312", "STFangsong"],
  ["楷体_GB2312", "Kaiti SC"],
  ["楷体", "Kaiti SC"],
  ["KaiTi", "Kaiti SC"],
  ["KaiTi_GB2312", "Kaiti SC"],
  ["华文中宋", "STSong"],
  ["STZhongsong", "STSong"],
  ["华文细黑", "STHeiti"],
  ["STXihei", "STHeiti"],
  ["华文新魏", "STHeiti"],
  ["STXinwei", "STHeiti"],
];

const PLATFORM_FONT_ALIASES = {
  darwin: BASE_FONT_ALIASES,
  linux: [
    ["Microsoft YaHei", "Noto Sans CJK SC"],
    ["微软雅黑", "Noto Sans CJK SC"],
    ["微软雅黑 Light", "Noto Sans CJK SC"],
    ["等线", "Noto Sans CJK SC"],
    ["DengXian", "Noto Sans CJK SC"],
    ["黑体", "Noto Sans CJK SC"],
    ["SimHei", "Noto Sans CJK SC"],
    ["思源黑体 Regular", "Noto Sans CJK SC"],
    ["思源黑體 Regular", "Noto Sans CJK SC"],
    ["思源黑體 Bold", "Noto Sans CJK SC"],
    ["思源黑体 Bold", "Noto Sans CJK SC"],
    ["宋体", "Noto Serif CJK SC"],
    ["SimSun", "Noto Serif CJK SC"],
    ["仿宋", "Noto Serif CJK SC"],
    ["仿宋_GB2312", "Noto Serif CJK SC"],
    ["楷体_GB2312", "Noto Serif CJK SC"],
    ["楷体", "Noto Serif CJK SC"],
  ],
  win32: [],
};

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getFontAliasEntries(platform = process.platform) {
  const entries = PLATFORM_FONT_ALIASES[platform] ?? BASE_FONT_ALIASES;
  const seen = new Set();
  return entries.filter(([fromName, toName]) => {
    const key = `${fromName}->${toName}`;
    if (!fromName || !toName || fromName === toName || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function replaceFontAttributes(xml, aliases, appliedReplacements) {
  let output = xml;

  aliases.forEach(([fromName, toName]) => {
    const attributePattern = new RegExp(`((?:typeface|fontFace)=\"?)${escapeRegExp(fromName)}(?=\"?)`, "g");
    let replaced = false;

    output = output.replace(attributePattern, (_, prefix) => {
      replaced = true;
      return `${prefix}${toName}`;
    });

    if (replaced) {
      appliedReplacements.set(fromName, toName);
    }
  });

  return output;
}

export function normalizePptxFontsForRender(buffer, options = {}) {
  const aliases = Array.isArray(options.aliases) && options.aliases.length > 0 ? options.aliases : getFontAliasEntries(options.platform);
  if (!buffer || aliases.length === 0) {
    return {
      buffer: buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || []),
      replacements: [],
      changed: false,
    };
  }

  const archive = unzipSync(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
  const nextArchive = { ...archive };
  const appliedReplacements = new Map();
  let changed = false;

  Object.keys(archive).forEach((entryPath) => {
    if (!entryPath.endsWith(".xml")) {
      return;
    }

    const sourceXml = strFromU8(archive[entryPath]);
    const rewrittenXml = replaceFontAttributes(sourceXml, aliases, appliedReplacements);
    if (rewrittenXml === sourceXml) {
      return;
    }

    nextArchive[entryPath] = strToU8(rewrittenXml);
    changed = true;
  });

  return {
    buffer: changed ? zipSync(nextArchive, { level: 6 }) : buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer),
    replacements: [...appliedReplacements.entries()].map(([fromName, toName]) => ({ fromName, toName })),
    changed,
  };
}

export function normalizePreviewHtmlFonts(html, options = {}) {
  const aliases = Array.isArray(options.aliases) && options.aliases.length > 0 ? options.aliases : getFontAliasEntries(options.platform);
  const replacements = new Map();
  let output = String(html);

  aliases.forEach(([fromName, toName]) => {
    const quotedDouble = new RegExp(`\"${escapeRegExp(fromName)}\"`, "g");
    const quotedSingle = new RegExp(`'${escapeRegExp(fromName)}'`, "g");
    let changed = false;

    output = output.replace(quotedDouble, () => {
      changed = true;
      return `"${toName}"`;
    });

    output = output.replace(quotedSingle, () => {
      changed = true;
      return `'${toName}'`;
    });

    if (changed) {
      replacements.set(fromName, toName);
    }
  });

  return {
    html: output,
    replacements: [...replacements.entries()].map(([fromName, toName]) => ({ fromName, toName })),
    changed: replacements.size > 0,
  };
}
