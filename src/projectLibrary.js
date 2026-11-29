const DB_NAME = "ppt-video-studio-library";
const DB_VERSION = 2;
const STORE_NAME = "completed-projects";
const DRAFT_STORE_NAME = "draft-project-assets";
const CURRENT_DRAFT_KEY = "current-draft";
const DRAFT_SNAPSHOT_RECORD_TYPE = "draft-snapshot";
const LEGACY_MIGRATION_DISMISSED_KEY = "ppt-video-studio-legacy-import-dismissed";

function cloneProject(project) {
  return JSON.parse(JSON.stringify(project || null));
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB 请求失败。"));
  });
}

function transactionToPromise(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB 事务已中断。"));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB 事务失败。"));
  });
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("当前浏览器不支持本地离线缓存数据库。"));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME, {
          keyPath: "id",
        });
      }
      if (!database.objectStoreNames.contains(DRAFT_STORE_NAME)) {
        database.createObjectStore(DRAFT_STORE_NAME, {
          keyPath: "id",
        });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("无法打开本地离线缓存数据库。"));
  });
}

function buildProjectTotalDuration(project) {
  return Array.isArray(project?.slides)
    ? project.slides.reduce((sum, slide) => sum + (Number(slide?.durationSec) || 0), 0)
    : 0;
}

async function snapshotToStoredSnapshot(snapshot, index) {
  let blob = snapshot?.blob ?? null;
  if (!(blob instanceof Blob)) {
    const snapshotUrl = snapshot?.url;
    if (!snapshotUrl) {
      throw new Error(`第 ${index + 1} 页快照缺少可保存的数据。`);
    }

    const response = await fetch(snapshotUrl);
    if (!response.ok) {
      throw new Error(`第 ${index + 1} 页快照读取失败。`);
    }
    blob = await response.blob();
  }

  return {
    id: snapshot?.id || `snapshot-${index + 1}`,
    width: Number(snapshot?.width) || 0,
    height: Number(snapshot?.height) || 0,
    blob,
  };
}

function restoreStoredSnapshots(storedSnapshots = []) {
  return storedSnapshots
    .filter((snapshot) => snapshot?.blob instanceof Blob)
    .map((snapshot, index) => ({
      id: snapshot.id || `snapshot-${index + 1}`,
      width: Number(snapshot.width) || 0,
      height: Number(snapshot.height) || 0,
      blob: snapshot.blob,
      url: URL.createObjectURL(snapshot.blob),
      serverReady: false,
    }));
}

export function buildDraftSnapshotRecordId(projectId, index) {
  return `${CURRENT_DRAFT_KEY}:${String(projectId || "project")}:${Number(index) || 0}`;
}

function restoreDraftSnapshotRecords(records = [], projectId) {
  const slideSnapshots = [];

  records
    .filter((record) => record?.type === DRAFT_SNAPSHOT_RECORD_TYPE && record.projectId === projectId)
    .sort((left, right) => (Number(left.index) || 0) - (Number(right.index) || 0))
    .forEach((record) => {
      const index = Number(record.index);
      const snapshot = record.snapshot;
      if (!Number.isInteger(index) || index < 0 || !(snapshot?.blob instanceof Blob)) {
        return;
      }

      slideSnapshots[index] = {
        id: snapshot.id || `snapshot-${index + 1}`,
        width: Number(snapshot.width) || 0,
        height: Number(snapshot.height) || 0,
        blob: snapshot.blob,
        url: URL.createObjectURL(snapshot.blob),
        serverReady: false,
      };
    });

  return slideSnapshots;
}

export function supportsProjectLibrary() {
  return true;
}

export function supportsLocalIndexedDb() {
  return typeof indexedDB !== "undefined";
}

export function buildCompletedProjectSummary(project, options = {}) {
  const safeProject = project || {};
  const savedAt = options.savedAt || safeProject.librarySavedAt || safeProject.updatedAt || safeProject.createdAt || "";
  const exportedAt = options.exportedAt || safeProject.completedAt || "";
  const videoExport = options.videoExport || safeProject.videoExport || null;

  const rawProvider = String(safeProject.ttsProvider || "").trim().toLowerCase();
  const ttsProvider =
    rawProvider === "edge" || rawProvider === "azure" || rawProvider === "custom" ? rawProvider : "";

  return {
    id: options.id || safeProject.libraryEntryId || safeProject.id || "",
    title: safeProject.title || "未命名项目",
    displayTitle: safeProject.displayTitle || safeProject.title || "未命名项目",
    sourceFileName: safeProject.sourceFileName || "",
    slideCount: Array.isArray(safeProject.slides) ? safeProject.slides.length : 0,
    totalDurationSec: buildProjectTotalDuration(safeProject),
    ttsProvider,
    edgeVoice: String(safeProject.edgeVoice || "").trim(),
    customTtsVoice: String(safeProject.customTtsVoice || "").trim(),
    savedAt,
    exportedAt,
    videoFileName: videoExport?.fileName || options.videoFileName || "",
    snapshotCount: Number(options.snapshotCount || safeProject.snapshotCount || 0),
  };
}

export function sortCompletedProjects(items = []) {
  return [...items].sort((left, right) => {
    const rightTime = Date.parse(right?.savedAt || "") || 0;
    const leftTime = Date.parse(left?.savedAt || "") || 0;
    return rightTime - leftTime;
  });
}

export function buildProjectCoverUrl(item) {
  const id = String(item?.id || "").trim();
  const snapshotCount = Number(item?.snapshotCount || 0);
  if (!id || snapshotCount <= 0) {
    return "";
  }
  const version = encodeURIComponent(String(item?.savedAt || "1"));
  return `/api/projects/${encodeURIComponent(id)}/snapshots/0001.png?v=${version}`;
}

export async function renameServerProject(id, newTitle) {
  const cleanTitle = String(newTitle || "").replace(/\s+/g, " ").trim();
  if (!id || !cleanTitle) {
    throw new Error("项目名称不能为空。");
  }
  const loaded = await loadServerProject(id);
  const project = loaded.project;
  project.title = cleanTitle;
  project.displayTitle = cleanTitle;
  return saveServerProjectDraft(project, {
    id: loaded.id,
    videoExport: loaded.videoExport || project.videoExport || null,
  });
}

function normalizeServerSnapshots(rawSnapshots = []) {
  const slideSnapshots = [];
  for (const item of Array.isArray(rawSnapshots) ? rawSnapshots : []) {
    const index = Number(item?.index);
    if (!Number.isInteger(index) || index < 0 || !item?.url) {
      continue;
    }
    slideSnapshots[index] = {
      id: item.id || `snapshot-${index + 1}`,
      width: Number(item.width) || 1920,
      height: Number(item.height) || 1080,
      url: item.url,
      fileName: item.fileName || "",
      serverReady: true,
    };
  }
  return slideSnapshots;
}

async function uploadPendingLocalSnapshotsToServer(projectId, slideSnapshots = []) {
  const list = Array.isArray(slideSnapshots) ? slideSnapshots : [];
  for (let index = 0; index < list.length; index += 1) {
    const snapshot = list[index];
    if (!snapshot || snapshot.serverReady) {
      continue;
    }

    let blob = snapshot.blob instanceof Blob ? snapshot.blob : null;
    if (!blob && snapshot.url) {
      const response = await fetch(snapshot.url, { cache: "no-store" });
      if (response.ok) {
        blob = await response.blob();
      }
    }
    if (!blob) {
      continue;
    }

    const uploadRes = await fetch(
      `/api/render/snapshot?projectId=${encodeURIComponent(projectId)}&index=${index}`,
      {
        method: "POST",
        headers: {
          "Content-Type": blob.type || "image/png",
        },
        body: blob,
      },
    );
    if (uploadRes.ok) {
      snapshot.serverReady = true;
    }
  }
}

export async function listServerProjects() {
  const response = await fetch("/api/projects", { cache: "no-store" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? "服务端项目列表读取失败。");
  }
  const projects = Array.isArray(payload.projects) ? payload.projects : [];
  return sortCompletedProjects(projects);
}

export async function saveServerProjectDraft(project, options = {}) {
  if (!project?.id) {
    return null;
  }

  const normalizedProject = cloneProject(project);
  delete normalizedProject.slideSnapshots;
  const response = await fetch("/api/projects", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      id: options.id || normalizedProject.id,
      project: normalizedProject,
      videoExport: options.videoExport !== undefined ? options.videoExport : normalizedProject.videoExport ?? null,
    }),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? "保存项目到服务端失败。");
  }
  return {
    id: payload.id,
    savedAt: payload.savedAt,
    project: payload.project || normalizedProject,
    summary: payload.summary || buildCompletedProjectSummary(normalizedProject, { id: payload.id, savedAt: payload.savedAt }),
    snapshots: normalizeServerSnapshots(payload.snapshots),
  };
}

export async function loadServerProject(id) {
  if (!id) {
    throw new Error("缺少项目 ID。");
  }

  const response = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
    cache: "no-store",
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? "服务端项目加载失败。");
  }

  const project = cloneProject(payload.project);
  if (!project) {
    throw new Error("服务端项目内容为空或已损坏。");
  }
  project.id = payload.id || project.id;
  project.libraryEntryId = payload.id || project.id;
  project.librarySavedAt = payload.savedAt || project.librarySavedAt || "";

  return {
    id: payload.id,
    project,
    slideSnapshots: normalizeServerSnapshots(payload.snapshots),
    summary: payload.summary || buildCompletedProjectSummary(project, { id: payload.id, savedAt: payload.savedAt }),
    videoExport: payload.videoExport || null,
    hasBgm: Boolean(payload.hasBgm),
  };
}

export async function deleteServerProject(id) {
  if (!id) {
    return;
  }

  const response = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!response.ok && response.status !== 404) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error ?? "删除服务端项目失败。");
  }
}

export async function uploadProjectBgm(projectId, file) {
  if (!projectId || !(file instanceof File)) {
    throw new Error("请先选择有效的 BGM 音频文件。");
  }

  const response = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/bgm?fileName=${encodeURIComponent(file.name)}`,
    {
      method: "POST",
      headers: {
        "Content-Type": file.type || "application/octet-stream",
      },
      body: await file.arrayBuffer(),
    },
  );
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error ?? "上传 BGM 失败。");
  }
  return payload;
}

export async function removeProjectBgm(projectId) {
  if (!projectId) {
    return;
  }

  const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/bgm`, {
    method: "DELETE",
  });
  if (!response.ok && response.status !== 404) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error ?? "删除 BGM 失败。");
  }
}

export async function listCompletedProjects() {
  return listServerProjects();
}

export async function saveCompletedProject(project, slideSnapshots, options = {}) {
  if (!project) {
    throw new Error("没有可保存的项目。");
  }

  const normalizedProject = cloneProject(project);
  const id = options.id || normalizedProject.id || normalizedProject.libraryEntryId || `project-${Date.now()}`;
  normalizedProject.id = id;
  normalizedProject.libraryEntryId = id;

  if (Array.isArray(slideSnapshots) && slideSnapshots.length > 0) {
    await uploadPendingLocalSnapshotsToServer(id, slideSnapshots);
  }

  return saveServerProjectDraft(normalizedProject, {
    id,
    videoExport: options.videoExport ?? normalizedProject.videoExport ?? null,
  });
}

export async function loadCompletedProject(id) {
  return loadServerProject(id);
}

export async function deleteCompletedProject(id) {
  return deleteServerProject(id);
}

// ---------- Legacy browser IndexedDB helpers (offline fallback & one-time import) ----------

export function isLegacyImportDismissed() {
  try {
    return localStorage.getItem(LEGACY_MIGRATION_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function dismissLegacyImportPrompt() {
  try {
    localStorage.setItem(LEGACY_MIGRATION_DISMISSED_KEY, "1");
  } catch {
    // ignore storage errors
  }
}

export async function listLegacyLocalProjects(serverProjectIds = new Set()) {
  if (!supportsLocalIndexedDb()) {
    return [];
  }

  try {
    const database = await openDatabase();
    try {
      const transaction = database.transaction(STORE_NAME, "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const records = await requestToPromise(store.getAll());
      await transactionToPromise(transaction);

      return records
        .filter((record) => record?.project && !serverProjectIds.has(record.id) && !serverProjectIds.has(record.project.id))
        .map((record) => ({
          id: record.id,
          title: record.summary?.displayTitle || record.project?.displayTitle || record.project?.title || "本地旧项目",
          slideCount: Array.isArray(record.project?.slides) ? record.project.slides.length : 0,
          savedAt: record.savedAt || "",
        }));
    } finally {
      database.close();
    }
  } catch {
    return [];
  }
}

export async function importLegacyLocalProjectsToServer(serverProjectIds = new Set()) {
  if (!supportsLocalIndexedDb()) {
    return { importedCount: 0, failedCount: 0 };
  }

  const database = await openDatabase();
  let records = [];
  try {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const store = transaction.objectStore(STORE_NAME);
    records = await requestToPromise(store.getAll());
    await transactionToPromise(transaction);
  } finally {
    database.close();
  }

  let importedCount = 0;
  let failedCount = 0;

  for (const record of records) {
    if (!record?.project) {
      continue;
    }
    const targetId = String(record.project.id || record.id || "").replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 72) || `legacy-${Date.now()}`;
    if (serverProjectIds.has(targetId) || serverProjectIds.has(record.id)) {
      continue;
    }

    try {
      const restoredSnapshots = Array.isArray(record.slideSnapshots) ? restoreStoredSnapshots(record.slideSnapshots) : [];
      try {
        await uploadPendingLocalSnapshotsToServer(targetId, restoredSnapshots);
      } finally {
        restoredSnapshots.forEach((snap) => {
          if (snap?.url?.startsWith("blob:")) {
            URL.revokeObjectURL(snap.url);
          }
        });
      }

      const projectToSave = cloneProject(record.project);
      projectToSave.id = targetId;
      await saveServerProjectDraft(projectToSave, {
        id: targetId,
        videoExport: record.videoExport || null,
      });
      importedCount += 1;
    } catch (error) {
      console.warn("Failed to migrate legacy local project", record.id, error);
      failedCount += 1;
    }
  }

  return { importedCount, failedCount };
}

export async function saveDraftProjectAssets(project, slideSnapshots) {
  if (!supportsLocalIndexedDb() || !project?.id || !Array.isArray(slideSnapshots) || slideSnapshots.length === 0) {
    return null;
  }

  const entries = slideSnapshots
    .map((snapshot, index) => ({ index, snapshot }))
    .filter((entry) => entry.snapshot && !entry.snapshot.serverReady);

  return saveDraftProjectSnapshotPatch(project, entries);
}

export async function saveDraftProjectSnapshotPatch(project, entries) {
  if (!supportsLocalIndexedDb() || !project?.id || !Array.isArray(entries) || entries.length === 0) {
    return null;
  }

  const normalizedEntries = entries
    .map((entry) => ({
      index: Number(entry?.index),
      snapshot: entry?.snapshot,
    }))
    .filter((entry) => Number.isInteger(entry.index) && entry.index >= 0 && entry.snapshot && !entry.snapshot.serverReady);

  if (normalizedEntries.length === 0) {
    return null;
  }

  const database = await openDatabase();
  try {
    const storedSnapshots = await Promise.all(
      normalizedEntries.map(async (entry) => ({
        index: entry.index,
        snapshot: await snapshotToStoredSnapshot(entry.snapshot, entry.index),
      })),
    );
    const savedAt = new Date().toISOString();
    const transaction = database.transaction(DRAFT_STORE_NAME, "readwrite");
    const store = transaction.objectStore(DRAFT_STORE_NAME);
    store.put({
      id: CURRENT_DRAFT_KEY,
      projectId: project.id,
      savedAt,
      storageMode: "per-slide",
      slideCount: Array.isArray(project.slides) ? project.slides.length : 0,
    });

    storedSnapshots.forEach((entry) => {
      store.put({
        id: buildDraftSnapshotRecordId(project.id, entry.index),
        type: DRAFT_SNAPSHOT_RECORD_TYPE,
        projectId: project.id,
        index: entry.index,
        savedAt,
        snapshot: entry.snapshot,
      });
    });
    await transactionToPromise(transaction);

    return {
      projectId: project.id,
      slideCount: storedSnapshots.length,
    };
  } finally {
    database.close();
  }
}

export async function loadDraftProjectAssets(projectId) {
  if (!supportsLocalIndexedDb() || !projectId) {
    return null;
  }

  const database = await openDatabase();
  try {
    const transaction = database.transaction(DRAFT_STORE_NAME, "readonly");
    const store = transaction.objectStore(DRAFT_STORE_NAME);
    const record = await requestToPromise(store.get(CURRENT_DRAFT_KEY));
    const records = await requestToPromise(store.getAll());
    await transactionToPromise(transaction);

    if (!record || record.projectId !== projectId) {
      return null;
    }

    const slideSnapshots =
      record.storageMode === "per-slide"
        ? restoreDraftSnapshotRecords(records, projectId)
        : Array.isArray(record.slideSnapshots)
          ? restoreStoredSnapshots(record.slideSnapshots)
          : [];

    return {
      projectId: record.projectId,
      savedAt: record.savedAt || "",
      slideSnapshots,
    };
  } finally {
    database.close();
  }
}

export async function clearDraftProjectAssets() {
  if (!supportsLocalIndexedDb()) {
    return;
  }

  const database = await openDatabase();
  try {
    const transaction = database.transaction(DRAFT_STORE_NAME, "readwrite");
    const store = transaction.objectStore(DRAFT_STORE_NAME);
    const records = await requestToPromise(store.getAll());
    records.forEach((record) => {
      if (record?.id) {
        store.delete(record.id);
      }
    });
    await transactionToPromise(transaction);
  } finally {
    database.close();
  }
}
