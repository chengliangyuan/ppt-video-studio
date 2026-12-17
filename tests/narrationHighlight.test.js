import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import {
  countNarrationHighlights,
  renderHighlightedNarrationHtml,
  segmentNarrationForHighlight,
} from "../src/narrationHighlight.js";
import { resolvePublicFile } from "../server/httpSecurity.mjs";

test("segmentNarrationForHighlight does not highlight pure Chinese text and Chinese punctuation", () => {
  const text = "大家好，今天我们学习“标准流程”（共三步）：准备、核对、执行！请问有疑问吗？——没有。……";
  const segments = segmentNarrationForHighlight(text);

  assert.deepEqual(segments, [{ text, highlight: false }]);
  assert.equal(countNarrationHighlights(text), 0);
  assert.deepEqual(segmentNarrationForHighlight(""), []);
});

test("segmentNarrationForHighlight highlights English words and abbreviations accurately", () => {
  const text = "这套流程支持用 AI 和 TTS 自动生成 PPTX 配音，可对接 API Key。";
  const segments = segmentNarrationForHighlight(text);

  assert.deepEqual(segments, [
    { text: "这套流程支持用 ", highlight: false },
    { text: "AI", highlight: true },
    { text: " 和 ", highlight: false },
    { text: "TTS", highlight: true },
    { text: " 自动生成 ", highlight: false },
    { text: "PPTX", highlight: true },
    { text: " 配音，可对接 ", highlight: false },
    { text: "API", highlight: true },
    { text: " ", highlight: false },
    { text: "Key", highlight: true },
    { text: "。", highlight: false },
  ]);
  assert.equal(segments.map((s) => s.text).join(""), text);
  assert.equal(countNarrationHighlights(text), 5);
});

test("segmentNarrationForHighlight highlights numbers with units, decimals, thousands separators, and percentages", () => {
  const text = "身高170cm，体温35℃，增长3.5%，营收1,234.56万元，误差±0.5°。";
  const segments = segmentNarrationForHighlight(text);

  assert.deepEqual(segments, [
    { text: "身高", highlight: false },
    { text: "170cm", highlight: true },
    { text: "，体温", highlight: false },
    { text: "35℃", highlight: true },
    { text: "，增长", highlight: false },
    { text: "3.5%", highlight: true },
    { text: "，营收", highlight: false },
    { text: "1,234.56", highlight: true },
    { text: "万元，误差", highlight: false },
    { text: "±0.5°", highlight: true },
    { text: "。", highlight: false },
  ]);
  assert.equal(segments.map((s) => s.text).join(""), text);
});

test("segmentNarrationForHighlight highlights standalone symbols and mixed sentences losslessly", () => {
  const text = "设备/材料按1:2配比，流程A→B，规格3×4，占比%与℃需口播展开，版本v2.1.3。";
  const segments = segmentNarrationForHighlight(text);

  assert.deepEqual(segments, [
    { text: "设备", highlight: false },
    { text: "/", highlight: true },
    { text: "材料按", highlight: false },
    { text: "1:2", highlight: true },
    { text: "配比，流程", highlight: false },
    { text: "A→B", highlight: true },
    { text: "，规格", highlight: false },
    { text: "3×4", highlight: true },
    { text: "，占比", highlight: false },
    { text: "%", highlight: true },
    { text: "与", highlight: false },
    { text: "℃", highlight: true },
    { text: "需口播展开，版本", highlight: false },
    { text: "v2.1.3", highlight: true },
    { text: "。", highlight: false },
  ]);
  assert.equal(segments.map((s) => s.text).join(""), text);
});

test("renderHighlightedNarrationHtml escapes HTML safely and preserves trailing newline for backdrop alignment", () => {
  const raw = "指标<35℃ & >10%\n";
  const html = renderHighlightedNarrationHtml(raw);

  assert.equal(html.includes("<35"), false);
  assert.equal(
    html,
    '指标<mark class="narration-hl">&lt;35℃</mark> <mark class="narration-hl">&amp;</mark> <mark class="narration-hl">&gt;10%</mark>\n\u200b',
  );
});

test("narrationHighlight.js is allowed by flat /src/*.js static allowlist", async () => {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const resolved = await resolvePublicFile(root, "/src/narrationHighlight.js");
  assert.ok(resolved && resolved.endsWith("/src/narrationHighlight.js"));
});
