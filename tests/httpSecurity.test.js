import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isLocalRequest, resolvePublicFile } from "../server/httpSecurity.mjs";

test("local request guard rejects foreign hosts, origins and cross-site requests", () => {
  const headers = { host: "127.0.0.1:5173" };
  assert.equal(isLocalRequest({ headers }), true);
  assert.equal(isLocalRequest({ headers: { ...headers, origin: "http://127.0.0.1:5173" } }), true);
  assert.equal(isLocalRequest({ headers: { host: "evil.example:5173" } }), false);
  assert.equal(isLocalRequest({ headers: { ...headers, origin: "https://evil.example" } }), false);
  assert.equal(isLocalRequest({ headers: { ...headers, "sec-fetch-site": "cross-site" } }), false);
});

test("local request guard allows configured LAZYCAT_APP_DOMAIN without weakening foreign rejection", () => {
  const env = { LAZYCAT_APP_DOMAIN: "pptvideo.example.heiyu.space" };
  assert.equal(isLocalRequest({ headers: { host: "pptvideo.example.heiyu.space" } }, { env }), true);
  assert.equal(
    isLocalRequest({ headers: { host: "pptvideo.example.heiyu.space", origin: "https://pptvideo.example.heiyu.space", "sec-fetch-site": "same-origin" } }, { env }),
    true,
  );
  assert.equal(
    isLocalRequest({ headers: { host: "127.0.0.1:5173", origin: "https://pptvideo.example.heiyu.space", "sec-fetch-site": "same-origin" } }, { env }),
    true,
  );
  assert.equal(isLocalRequest({ headers: { host: "pptvideo.example.heiyu.space.evil.test" } }, { env }), false);
  assert.equal(
    isLocalRequest({ headers: { host: "pptvideo.example.heiyu.space", origin: "https://evil.example" } }, { env }),
    false,
  );
  assert.equal(
    isLocalRequest({ headers: { host: "pptvideo.example.heiyu.space", origin: "https://pptvideo.example.heiyu.space", "sec-fetch-site": "cross-site" } }, { env }),
    false,
  );
});

test("public file allowlist rejects credentials, traversal and escaping symlinks", async (t) => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "ppt-http-test-"));
  const root = path.join(directory, "app");
  await fs.mkdir(path.join(root, "src"), { recursive: true });
  await fs.writeFile(path.join(root, "index.html"), "sample");
  await fs.writeFile(path.join(root, ".env.local"), "TEST_ONLY=true");
  await fs.writeFile(path.join(directory, "outside.js"), "private");
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  assert.equal(await resolvePublicFile(root, "/"), await fs.realpath(path.join(root, "index.html")));
  for (const url of ["/.env.local", "/%2eenv.local", "/.git/config", "/server/modelApis.mjs", "/src/../../outside.js", "/src/%2e%2e/outside.js", "/src/%00.js", "/%zz"]) {
    assert.equal(await resolvePublicFile(root, url), null, url);
  }
  if (process.platform !== "win32") {
    await fs.symlink(path.join(directory, "outside.js"), path.join(root, "src", "linked.js"));
    assert.equal(await resolvePublicFile(root, "/src/linked.js"), null);
  }
});
