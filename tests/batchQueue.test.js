import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createRenderJobManager } from "../server/renderPipeline.mjs";
import { listServerRenderJobs, submitBatchProjectRenderJobs } from "../src/videoRenderer.js";

test("createRenderJobManager executes batch jobs serially and tracks metadata and queuePosition", async () => {
  const manager = createRenderJobManager();
  const executionOrder = [];
  const gates = [];

  const createDeferredJob = (id, title) =>
    manager.submit(
      async (onProgress) => {
        executionOrder.push(`start:${id}`);
        onProgress({ phase: "segments", progress: 50, message: `渲染 ${title}` });
        await new Promise((resolve) => {
          gates.push(() => {
            executionOrder.push(`end:${id}`);
            resolve();
          });
        });
        return { fileName: `${id}.mp4` };
      },
      { projectId: id, title, fileName: `${id}.mp4` },
    );

  const job1 = createDeferredJob("p1", "课件一");
  const job2 = createDeferredJob("p2", "课件二");
  const job3 = createDeferredJob("p3", "课件三");

  // Wait one tick for job1 to start running while job2/job3 remain queued
  await new Promise((resolve) => setTimeout(resolve, 15));

  const listed = manager.list();
  assert.equal(listed.length, 3);
  const byId = new Map(listed.map((j) => [j.jobId, j]));
  assert.equal(byId.get(job1.jobId).status, "running");
  assert.equal(byId.get(job1.jobId).title, "课件一");
  assert.equal(byId.get(job1.jobId).queuePosition, 0);

  assert.equal(byId.get(job2.jobId).status, "queued");
  assert.equal(byId.get(job2.jobId).queuePosition, 1);

  assert.equal(byId.get(job3.jobId).status, "queued");
  assert.equal(byId.get(job3.jobId).queuePosition, 2);

  // Release gates one by one
  gates.shift()();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(manager.get(job1.jobId).status, "done");
  assert.equal(manager.get(job2.jobId).status, "running");
  assert.equal(manager.get(job3.jobId).queuePosition, 1);

  gates.shift()();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(manager.get(job2.jobId).status, "done");
  assert.equal(manager.get(job3.jobId).status, "running");

  gates.shift()();
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(manager.get(job3.jobId).status, "done");

  assert.deepEqual(executionOrder, ["start:p1", "end:p1", "start:p2", "end:p2", "start:p3", "end:p3"]);
});

test("submitBatchProjectRenderJobs submits each selected project sequentially and collects partial failures", async () => {
  const requests = [];
  const mockFetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    requests.push({ url, method: init?.method || "GET", body });
    if (body?.projectId === "proj-missing") {
      return {
        ok: false,
        status: 404,
        json: async () => ({ error: "未找到服务端项目：proj-missing" }),
      };
    }
    return {
      ok: true,
      status: 202,
      json: async () => ({
        ok: true,
        jobId: `job-${body.projectId}`,
        projectId: body.projectId,
        status: "queued",
        progress: 0,
      }),
    };
  };

  const result = await submitBatchProjectRenderJobs(["proj-a", "proj-missing", "proj-b", "proj-a"], {
    fetchImpl: mockFetch,
  });

  assert.equal(requests.length, 3);
  assert.deepEqual(
    requests.map((r) => [r.url, r.body.projectId, r.body.fromStoredProject]),
    [
      ["/api/render/video-fast", "proj-a", true],
      ["/api/render/video-fast", "proj-missing", true],
      ["/api/render/video-fast", "proj-b", true],
    ],
  );
  assert.equal(result.submitted.length, 2);
  assert.equal(result.submitted[0].jobId, "job-proj-a");
  assert.equal(result.submitted[1].jobId, "job-proj-b");
  assert.equal(result.failed.length, 1);
  assert.equal(result.failed[0].projectId, "proj-missing");

  const jobs = await listServerRenderJobs(async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, jobs: [{ jobId: "job-proj-a", status: "running", progress: 45 }] }),
  }));
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].jobId, "job-proj-a");
});

test("HTTP GET /api/render/jobs and stored-project batch validation work on devServer", async (t) => {
  const tempHome = await fs.mkdtemp(path.join(tmpdir(), "ppt-batch-http-"));
  const projectsDir = path.join(tempHome, "projects");
  const exportsDir = path.join(tempHome, "exports");
  const configDir = path.join(tempHome, "config");
  t.after(() => fs.rm(tempHome, { recursive: true, force: true }));

  const serverProcess = spawn(process.execPath, ["server/devServer.mjs"], {
    env: {
      ...process.env,
      HOME: tempHome,
      PORT: "0",
      PPT_VIDEO_STUDIO_PROJECTS_DIR: projectsDir,
      PPT_VIDEO_STUDIO_EXPORTS_DIR: exportsDir,
      PPT_VIDEO_STUDIO_CONFIG_DIR: configDir,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  const baseUrl = await new Promise((resolve, reject) => {
    let stderr = "";
    const timeout = setTimeout(() => reject(new Error(`Server start timeout: ${stderr}`)), 10000);
    serverProcess.stdout.on("data", (chunk) => {
      const match = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/u);
      if (match) {
        clearTimeout(timeout);
        resolve(match[0]);
      }
    });
    serverProcess.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    serverProcess.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`Server exited prematurely (${code}): ${stderr}`));
    });
  });

  t.after(() => {
    serverProcess.kill("SIGTERM");
  });

  const listRes = await fetch(`${baseUrl}/api/render/jobs`);
  assert.equal(listRes.status, 200);
  const listData = await listRes.json();
  assert.equal(listData.ok, true);
  assert.deepEqual(listData.jobs, []);

  // Missing stored project -> 404
  const missingRes = await fetch(`${baseUrl}/api/render/video-fast`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: "not-exist-proj", fromStoredProject: true }),
  });
  assert.equal(missingRes.status, 404);

  // Invalid projectId -> 400
  const invalidRes = await fetch(`${baseUrl}/api/render/video-fast`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: "../escape", fromStoredProject: true }),
  });
  assert.equal(invalidRes.status, 400);
});
