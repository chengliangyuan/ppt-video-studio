import test from "node:test";
import assert from "node:assert/strict";

import { buildCompletedProjectSummary, buildDraftSnapshotRecordId, sortCompletedProjects } from "../src/projectLibrary.js";

test("buildCompletedProjectSummary summarizes completed project metadata", () => {
  const summary = buildCompletedProjectSummary(
    {
      libraryEntryId: "completed-1",
      title: "示例课程与学习资料整理",
      displayTitle: "示例课程与学习资料整理解读",
      sourceFileName: "示例课程与学习资料整理.pptx",
      voiceId: "jingbo",
      qwenFixedVoice: "Neil",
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
  assert.equal(summary.voiceId, "jingbo");
  assert.equal(summary.qwenFixedVoice, "Neil");
  assert.equal(summary.videoFileName, "示例课程与学习资料整理.mp4");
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
