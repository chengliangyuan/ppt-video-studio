import { escapeHtml } from "./studioViewModel.js";

/**
 * 匹配讲稿中容易引起 TTS 读音偏差的片段：
 * - 数字串（含千分位逗号、小数点/多段版本号、比值/时间冒号）
 * - 连续英文字母（含内部点号，如 node.js / U.S）
 * - 独立或相连的非中文标点符号（%、℃、°、±、×、→、/ 等）
 * 中文标点（，。！？；：、“”‘’（）【】《》—…·～ 等）与空白字符不高亮。
 */
const HIGHLIGHT_TOKEN_PATTERN =
  /\d+(?:,\d{3})*(?:\.\d+)*(?::\d+(?:\.\d+)*)*|[A-Za-z]+(?:\.[A-Za-z]+)*|[%‰‱℃℉°±×÷→←↑↓↔⇒⇐⇔≥≤≠≈≡∞√∑∏∫∂µμαβγδεθλπσωΔΩ￥¥€£$@#&*^~+\-=/\\|<>_§®©™㎡㎥㎜㎝㎞㎏㎎㎖²³¹½¼¾Ⅰ-Ⅹ]+/gu;

/**
 * 纯函数：将讲稿文本切分为显示片段数组，不改动任何原字符。
 * 相邻高亮片段会自动合并（例如 170 + cm -> 170cm，35 + ℃ -> 35℃，3.5 + % -> 3.5%）。
 *
 * @param {string} text
 * @returns {Array<{ text: string, highlight: boolean }>}
 */
export function segmentNarrationForHighlight(text) {
  const source = String(text ?? "");
  if (!source) {
    return [];
  }

  const segments = [];
  const pushSegment = (chunk, highlight) => {
    if (!chunk) {
      return;
    }
    const previous = segments[segments.length - 1];
    if (previous && previous.highlight === highlight) {
      previous.text += chunk;
      return;
    }
    segments.push({ text: chunk, highlight });
  };

  let cursor = 0;
  HIGHLIGHT_TOKEN_PATTERN.lastIndex = 0;

  for (const match of source.matchAll(HIGHLIGHT_TOKEN_PATTERN)) {
    const start = match.index ?? 0;
    const token = match[0];
    if (start > cursor) {
      pushSegment(source.slice(cursor, start), false);
    }
    pushSegment(token, true);
    cursor = start + token.length;
  }

  if (cursor < source.length) {
    pushSegment(source.slice(cursor), false);
  }

  return segments;
}

export function countNarrationHighlights(text) {
  return segmentNarrationForHighlight(text).reduce((count, seg) => count + (seg.highlight ? 1 : 0), 0);
}

/**
 * 将讲稿渲染为 textarea 背景高亮层 HTML。
 * 仅用于纯视觉显示层，所有文本均做 HTML 转义；末尾换行补零宽空格以保持与 textarea 滚动高度严格一致。
 */
export function renderHighlightedNarrationHtml(text) {
  const source = String(text ?? "");
  if (!source) {
    return "";
  }

  const html = segmentNarrationForHighlight(source)
    .map((segment) => {
      const escaped = escapeHtml(segment.text);
      return segment.highlight ? `<mark class="narration-hl">${escaped}</mark>` : escaped;
    })
    .join("");

  return source.endsWith("\n") ? `${html}\u200b` : html;
}
