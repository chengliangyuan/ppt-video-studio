import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCompletedProjectSummary,
  buildDraftSnapshotRecordId,
  buildProjectCoverUrl,
  sortCompletedProjects,
} from "../src/projectLibrary.js";

test("buildCompletedProjectSummary summarizes completed project metadata and normalizes legacy qwen provider", () => {
  const summary = buildCompletedProjectSummary(
    {
      libraryEntryId: "completed-1",
      title: "示例课程与学习资料整理",
      displayTitle: "示例课程与学习资料整理解读",
      sourceFileName: "示例课程与学习资料整理.pptx",
      ttsProvider: "edge",
      edgeVoice: "zh-CN-YunyangNeural",
      slides: [
        { durationSec: 18 },
        { durationSec: 22 },
      ],
    },
    {
      savedAt: "2026-03-08T12:00:00.000Z",
      exportedAt: "2026-03-08T12:10:00.000Z",
      videoExport: {
        fileName: "示例课程与学习资料整理.mp4",
      },
    },
  );

  assert.equal(summary.id, "completed-1");
  assert.equal(summary.slideCount, 2);
  assert.equal(summary.totalDurationSec, 40);
  assert.equal(summary.ttsProvider, "edge");
  assert.equal(summary.edgeVoice, "zh-CN-YunyangNeural");
  assert.equal("voiceId" in summary, false);
  assert.equal("qwenFixedVoice" in summary, false);
  assert.equal(summary.videoFileName, "示例课程与学习资料整理.mp4");

  const legacySummary = buildCompletedProjectSummary({
    id: "legacy-1",
    ttsProvider: "qwen",
    voiceId: "jingbo",
    qwenFixedVoice: "Neil",
    slides: [{ durationSec: 10 }],
  });
  assert.equal(legacySummary.ttsProvider, "");
  assert.equal(legacySummary.edgeVoice, "");
});

test("sortCompletedProjects keeps newest project first", () => {
  const items = sortCompletedProjects([
    { id: "old", savedAt: "2026-03-08T10:00:00.000Z" },
    { id: "new", savedAt: "2026-03-08T12:00:00.000Z" },
    { id: "mid", savedAt: "2026-03-08T11:00:00.000Z" },
  ]);

  assert.deepEqual(
    items.map((item) => item.id),
    ["new", "mid", "old"],
  );
});

test("buildDraftSnapshotRecordId scopes draft snapshots by project and slide index", () => {
  assert.equal(buildDraftSnapshotRecordId("project-123", 7), "current-draft:project-123:7");
});

test("buildProjectCoverUrl returns versioned snapshot 0001 URL only when snapshots exist", () => {
  assert.equal(
    buildProjectCoverUrl({ id: "proj-1", snapshotCount: 3, savedAt: "2026-11-30T01:00:00.000Z" }),
    "/api/projects/proj-1/snapshots/0001.png?v=2026-11-30T01%3A00%3A00.000Z",
  );
  assert.equal(buildProjectCoverUrl({ id: "proj-1", snapshotCount: 0 }), "");
  assert.equal(buildProjectCoverUrl({ id: "", snapshotCount: 2 }), "");
});
