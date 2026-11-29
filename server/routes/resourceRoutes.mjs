import { promises as fs } from "node:fs";
import path from "node:path";

import {
  buildAttachmentContentDisposition,
  deleteExportFile,
  extractExportFileNameFromUrl,
  listExportFiles,
  resolveExportFile,
} from "../exportsStore.mjs";
import { MAX_UPLOAD_FONT_BYTES, listUserFonts, saveUserFont } from "../fontAssets.mjs";
import {
  MAX_BGM_BYTES,
  deleteProject,
  deleteProjectBgmFile,
  extractProjectIdFromUrl,
  extractProjectSubpathFromUrl,
  getProject as loadStoredProject,
  isValidProjectId,
  listProjects,
  resolveProjectBgmFile,
  resolveProjectSnapshotFile,
  saveProject,
  saveProjectBgmFile,
  syncSnapshotsToProjectDir,
} from "../projectStore.mjs";
import {
  isValidSnapshotFileName,
  isValidSnapshotProjectId,
  renderPptxBufferToSnapshots,
} from "../snapshotRenderer.mjs";

/**
 * 轻量抽离 exports / projects / fonts / snapshots 四组资源路由，
 * 保持与 devServer.mjs 原路由语义、状态码与路径安全校验 100% 一致。
 */
export function createResourceRouteHandler({
  projectRoot,
  projectsDir,
  downloadsDir,
  userFontsDir,
  generatedNativePreviewDir,
  tempVideoDir,
  ffmpegPath,
  execFileAsync,
  sendJson,
  sendText,
  readRequestBuffer,
  readJsonBody,
  streamFileWithRange,
  sanitizeProjectId,
  ensureFastRenderProjectDir,
  resolveFastRenderSnapshotsDir,
}) {
  return async function handleResourceRoutes(request, response) {
    const pathname = String(request.url || "").split("?")[0];

    // ---- Fonts routes ----
    if (request.method === "GET" && pathname === "/api/fonts") {
      const files = await listUserFonts(userFontsDir);
      sendJson(response, 200, {
        ok: true,
        fontsDir: userFontsDir,
        files,
      });
      return true;
    }

    if (request.method === "POST" && pathname === "/api/fonts") {
      const requestUrl = new URL(request.url, "http://127.0.0.1");
      const fileName = String(requestUrl.searchParams.get("fileName") || "").trim();
      if (!fileName) {
        sendJson(response, 400, { error: "缺少字体文件名参数 fileName。" });
        return true;
      }

      const fontBuffer = await readRequestBuffer(request, MAX_UPLOAD_FONT_BYTES);
      try {
        const saved = await saveUserFont(userFontsDir, fileName, fontBuffer);
        if (process.platform === "linux") {
          await execFileAsync("fc-cache", ["-f", userFontsDir]).catch(() => undefined);
        }
        const files = await listUserFonts(userFontsDir);
        sendJson(response, 200, {
          ok: true,
          file: {
            fileName: saved.fileName,
            ext: saved.ext,
            sizeBytes: saved.sizeBytes,
            modifiedAt: saved.modifiedAt,
          },
          files,
        });
      } catch (fontError) {
        const statusCode = Number(fontError?.statusCode) || 400;
        sendJson(response, statusCode, {
          error: fontError instanceof Error ? fontError.message : "字体上传失败。",
        });
      }
      return true;
    }

    // ---- Snapshot routes ----
    if (request.method === "POST" && pathname === "/api/render/snapshots/from-pptx") {
      const requestUrl = new URL(request.url, "http://127.0.0.1");
      const projectId = String(requestUrl.searchParams.get("projectId") || "").trim();
      const fileName = String(requestUrl.searchParams.get("fileName") || "deck.pptx").trim();
      if (!isValidSnapshotProjectId(projectId)) {
        sendJson(response, 400, { error: "缺少有效的 projectId（仅允许字母、数字、连字符和下划线）。" });
        return true;
      }

      const sourceBuffer = await readRequestBuffer(request);
      if (sourceBuffer.length === 0) {
        sendJson(response, 400, { error: "没有收到可用的 PPTX 文件内容。" });
        return true;
      }

      try {
        const { snapshotsDir } = await ensureFastRenderProjectDir(projectId);
        const result = await renderPptxBufferToSnapshots({
          buffer: sourceBuffer,
          fileName,
          projectId,
          snapshotsDir,
          generatedNativePreviewDir,
          projectRoot,
          ffmpegBin: ffmpegPath || "",
          workRootDir: path.join(tempVideoDir, "snapshot-jobs"),
        });
        await syncSnapshotsToProjectDir(snapshotsDir, projectsDir, projectId, {
          createIfMissing: false,
          replaceAll: true,
        }).catch(() => undefined);
        sendJson(response, 200, result);
      } catch (renderError) {
        const statusCode = Number(renderError?.statusCode) || 500;
        sendJson(response, statusCode, {
          error: renderError instanceof Error ? renderError.message : "服务端 PPTX 直出页图失败。",
          code: renderError?.code || "",
          fallback: renderError?.fallback || "",
          pdfUrl: renderError?.pdfUrl || "",
          manifest: renderError?.manifest || null,
        });
      }
      return true;
    }

    if ((request.method === "GET" || request.method === "HEAD") && pathname.startsWith("/api/render/snapshots/")) {
      const parsed = extractProjectSubpathFromUrl(request.url, "/api/render/snapshots/");
      if (!parsed || parsed.segments.length !== 1 || !isValidSnapshotFileName(parsed.segments[0])) {
        sendJson(response, 400, { error: "请求的页图路径无效。" });
        return true;
      }

      const fileInfo = await resolveProjectSnapshotFile(
        projectsDir,
        parsed.projectId,
        parsed.segments[0],
        resolveFastRenderSnapshotsDir(parsed.projectId),
      );
      if (!fileInfo) {
        sendJson(response, 404, { error: "未找到对应的页图快照。" });
        return true;
      }

      await streamFileWithRange(fileInfo.targetPath, response, {
        headOnly: request.method === "HEAD",
        rangeHeader: request.headers.range,
        contentType: "image/png",
        cacheControl: "no-store",
      });
      return true;
    }

    if (request.method === "POST" && pathname === "/api/render/snapshot") {
      const requestUrl = new URL(request.url, "http://127.0.0.1");
      const projectId = String(requestUrl.searchParams.get("projectId") || "").trim();
      const slideIndex = Number(requestUrl.searchParams.get("index"));
      if (!projectId || !Number.isInteger(slideIndex) || slideIndex < 0) {
        sendJson(response, 400, { error: "缺少有效的项目或页码信息。" });
        return true;
      }

      const sourceBuffer = await readRequestBuffer(request);
      if (sourceBuffer.length === 0) {
        sendJson(response, 400, { error: "没有收到可用的页面快照数据。" });
        return true;
      }

      const { snapshotsDir } = await ensureFastRenderProjectDir(projectId);
      const snapshotPath = path.join(snapshotsDir, `${String(slideIndex + 1).padStart(4, "0")}.png`);
      await fs.writeFile(snapshotPath, sourceBuffer);
      await syncSnapshotsToProjectDir(snapshotsDir, projectsDir, sanitizeProjectId(projectId), {
        createIfMissing: false,
        replaceAll: false,
      }).catch(() => undefined);
      sendJson(response, 200, {
        ok: true,
        projectId: sanitizeProjectId(projectId),
        slideIndex,
      });
      return true;
    }

    // ---- Projects routes ----
    if (request.method === "GET" && pathname === "/api/projects") {
      const projects = await listProjects(projectsDir);
      sendJson(response, 200, {
        ok: true,
        projects,
      });
      return true;
    }

    if (request.method === "POST" && pathname === "/api/projects") {
      const payload = await readJsonBody(request);
      const candidateId = String(payload?.id || payload?.project?.id || "").trim();
      if (candidateId && !isValidProjectId(candidateId)) {
        sendJson(response, 400, { error: "projectId 格式无效，仅允许字母、数字、连字符和下划线。" });
        return true;
      }

      try {
        const fastSnapshotsDir = candidateId ? resolveFastRenderSnapshotsDir(candidateId) : "";
        const saved = await saveProject(projectsDir, payload, {
          fastRenderSnapshotsDir: fastSnapshotsDir,
        });
        sendJson(response, 200, {
          ok: true,
          ...saved,
        });
      } catch (projectError) {
        const statusCode = Number(projectError?.statusCode) || 400;
        sendJson(response, statusCode, {
          error: projectError instanceof Error ? projectError.message : "保存项目失败。",
        });
      }
      return true;
    }

    if (pathname.startsWith("/api/projects/")) {
      const subpath = extractProjectSubpathFromUrl(request.url, "/api/projects/");
      if (subpath && subpath.segments.length === 2 && subpath.segments[0] === "snapshots") {
        if (request.method !== "GET" && request.method !== "HEAD") {
          sendText(response, 405, "Method not allowed");
          return true;
        }
        const fileName = subpath.segments[1];
        if (!isValidSnapshotFileName(fileName)) {
          sendJson(response, 400, { error: "请求的快照文件名无效。" });
          return true;
        }
        const fileInfo = await resolveProjectSnapshotFile(
          projectsDir,
          subpath.projectId,
          fileName,
          resolveFastRenderSnapshotsDir(subpath.projectId),
        );
        if (!fileInfo) {
          sendJson(response, 404, { error: "未找到对应的项目页图快照。" });
          return true;
        }
        await streamFileWithRange(fileInfo.targetPath, response, {
          headOnly: request.method === "HEAD",
          rangeHeader: request.headers.range,
          contentType: "image/png",
          cacheControl: "no-store",
        });
        return true;
      }

      if (subpath && subpath.segments.length === 1 && subpath.segments[0] === "bgm") {
        if (request.method === "POST") {
          const requestUrl = new URL(request.url, "http://127.0.0.1");
          const fileName = String(requestUrl.searchParams.get("fileName") || "").trim();
          if (!fileName) {
            sendJson(response, 400, { error: "缺少 BGM 文件名参数 fileName。" });
            return true;
          }
          const bgmBuffer = await readRequestBuffer(request, MAX_BGM_BYTES);
          try {
            const saved = await saveProjectBgmFile(projectsDir, subpath.projectId, fileName, bgmBuffer);
            sendJson(response, 200, {
              ok: true,
              projectId: saved.projectId,
              fileName: saved.fileName,
              storedName: saved.storedName,
              sizeBytes: saved.sizeBytes,
            });
          } catch (bgmError) {
            const statusCode = Number(bgmError?.statusCode) || 400;
            sendJson(response, statusCode, {
              error: bgmError instanceof Error ? bgmError.message : "BGM 上传失败。",
            });
          }
          return true;
        }

        if (request.method === "DELETE") {
          const removed = await deleteProjectBgmFile(projectsDir, subpath.projectId);
          sendJson(response, 200, {
            ok: true,
            projectId: subpath.projectId,
            removed,
          });
          return true;
        }

        if (request.method === "GET") {
          const bgm = await resolveProjectBgmFile(projectsDir, subpath.projectId);
          sendJson(response, 200, {
            ok: true,
            projectId: subpath.projectId,
            hasBgm: Boolean(bgm),
            fileName: bgm?.fileName || "",
            sizeBytes: bgm?.sizeBytes || 0,
          });
          return true;
        }

        sendText(response, 405, "Method not allowed");
        return true;
      }

      const projectId = extractProjectIdFromUrl(request.url, "/api/projects/");
      if (!projectId) {
        sendJson(response, 400, { error: "请求的项目 ID 无效。" });
        return true;
      }

      if (request.method === "GET") {
        const entry = await loadStoredProject(projectsDir, projectId, {
          fastRenderSnapshotsDir: resolveFastRenderSnapshotsDir(projectId),
        });
        if (!entry) {
          sendJson(response, 404, { error: "未找到对应的服务端项目。" });
          return true;
        }
        sendJson(response, 200, {
          ok: true,
          ...entry,
        });
        return true;
      }

      if (request.method === "DELETE") {
        const deleted = await deleteProject(projectsDir, projectId);
        if (!deleted) {
          sendJson(response, 404, { error: "未找到要删除的服务端项目。" });
          return true;
        }
        sendJson(response, 200, {
          ok: true,
          id: projectId,
        });
        return true;
      }

      sendText(response, 405, "Method not allowed");
      return true;
    }

    // ---- Exports routes ----
    if (request.method === "GET" && pathname === "/api/exports") {
      const files = await listExportFiles(downloadsDir);
      sendJson(response, 200, { files });
      return true;
    }

    if ((request.method === "GET" || request.method === "HEAD") && pathname.startsWith("/api/exports/")) {
      const fileName = extractExportFileNameFromUrl(request.url);
      if (!fileName) {
        sendJson(response, 400, { error: "请求的视频文件名无效。" });
        return true;
      }

      const fileInfo = await resolveExportFile(downloadsDir, fileName);
      if (!fileInfo) {
        sendJson(response, 404, { error: "没有找到对应的成品视频文件。" });
        return true;
      }

      await streamFileWithRange(fileInfo.targetPath, response, {
        headOnly: request.method === "HEAD",
        rangeHeader: request.headers.range,
        contentType: fileInfo.mimeType,
        cacheControl: "no-store",
        extraHeaders: {
          "Content-Disposition": buildAttachmentContentDisposition(fileInfo.fileName),
        },
      });
      return true;
    }

    if (request.method === "DELETE" && pathname.startsWith("/api/exports/")) {
      const fileName = extractExportFileNameFromUrl(request.url);
      if (!fileName) {
        sendJson(response, 400, { error: "请求的视频文件名无效。" });
        return true;
      }

      const deleted = await deleteExportFile(downloadsDir, fileName);
      if (!deleted) {
        sendJson(response, 404, { error: "没有找到对应的成品视频文件。" });
        return true;
      }

      sendJson(response, 200, {
        ok: true,
        fileName: deleted.fileName,
        sizeBytes: deleted.sizeBytes,
      });
      return true;
    }

    return false;
  };
}
