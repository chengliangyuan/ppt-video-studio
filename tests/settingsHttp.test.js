import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

test("settings HTTP flow persists without exposing secrets or contacting providers", { timeout: 20000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "ppt-http-settings-"));
  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = spawn(process.execPath, ["server/devServer.mjs"], {
    cwd: root,
    env: { ...process.env, PORT: "0", PPT_VIDEO_STUDIO_CONFIG_DIR: directory },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  t.after(async () => { server.kill(); await exited; await fs.rm(directory, { recursive: true, force: true }); });
  const base = await new Promise((resolve, reject) => {
    let output = "";
    server.stdout.on("data", (data) => {
      output += data;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/u);
      if (match) resolve(match[0]);
    });
    server.once("error", reject);
    server.once("exit", () => reject(new Error("Test server exited before startup")));
  });
  const send = (body, extra = {}) => fetch(`${base}/api/settings`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-PPT-Studio-Settings": "1", ...extra }, body: JSON.stringify(body),
  });
  assert.equal((await (await fetch(`${base}/api/settings`)).json()).deepseekConfigured, false);
  assert.equal((await (await fetch(`${base}/api/settings`)).json()).ttsProvider, "edge");
  const saved = await (await send({ deepseekApiKey: "test-http-secret", azureKey: "azure-http-secret", azureRegion: "eastasia" })).json();
  assert.equal(saved.deepseekConfigured, true);
  assert.equal(saved.azureConfigured, true);
  assert.equal(saved.azureReady, true);
  assert.equal(saved.ttsProvider, "azure");
  const publicBody = await (await fetch(`${base}/api/settings`)).text();
  assert.equal(publicBody.includes("test-http-secret"), false);
  assert.equal(publicBody.includes("azure-http-secret"), false);
  assert.equal(publicBody.includes("deepseekApiKey"), false);
  assert.equal(publicBody.includes("azureKey"), false);
  assert.equal((await send({}, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await send({}, { "X-PPT-Studio-Settings": "" })).status, 403);
  assert.equal((await send({ deepseekApiKey: "x".repeat(20000) })).status, 400);
  for (const url of ["/.env.local", "/.env.local.example", "/.git/config", "/server/modelApis.mjs"]) {
    assert.equal((await fetch(`${base}${url}`)).status, 404);
  }
  assert.equal((await fetch(`${base}/src/apiSettings.js`)).status, 200);
  const removed = await (await send({ clearDeepseekKey: true, clearAzureKey: true })).json();
  assert.equal(removed.deepseekConfigured, false);
  assert.equal(removed.azureConfigured, false);
  assert.equal(removed.ttsProvider, "edge");
  assert.equal((await fs.readFile(path.join(directory, "settings.json"), "utf8")).includes("test-http-secret"), false);
  assert.equal((await fs.readFile(path.join(directory, "settings.json"), "utf8")).includes("azure-http-secret"), false);
});

test("settings HTTP persists importScriptMode and rejects out-of-domain values", { timeout: 20000 }, async (t) => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "ppt-http-import-mode-"));
  const root = fileURLToPath(new URL("../", import.meta.url));
  const server = spawn(process.execPath, ["server/devServer.mjs"], {
    cwd: root,
    env: { ...process.env, PORT: "0", PPT_VIDEO_STUDIO_CONFIG_DIR: directory },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = new Promise((resolve) => server.once("exit", resolve));
  t.after(async () => { server.kill(); await exited; await fs.rm(directory, { recursive: true, force: true }); });
  const base = await new Promise((resolve, reject) => {
    let output = "";
    server.stdout.on("data", (data) => {
      output += data;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/u);
      if (match) resolve(match[0]);
    });
    server.once("error", reject);
    server.once("exit", () => reject(new Error("Test server exited before startup")));
  });
  const send = (body) => fetch(`${base}/api/settings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-PPT-Studio-Settings": "1" },
    body: JSON.stringify(body),
  });

  const initial = await (await fetch(`${base}/api/settings`)).json();
  assert.equal(initial.importScriptMode, "ask");

  const updated = await (await send({ importScriptMode: "refine" })).json();
  assert.equal(updated.importScriptMode, "refine");

  const badRes = await send({ importScriptMode: "unknown" });
  assert.equal(badRes.status, 400);

  const afterBad = await (await fetch(`${base}/api/settings`)).json();
  assert.equal(afterBad.importScriptMode, "refine");
});
