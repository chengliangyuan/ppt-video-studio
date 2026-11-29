const DB_NAME = "ppt-video-studio-library";
const DB_VERSION = 2;
const STORE_NAME = "completed-projects";
const DRAFT_STORE_NAME = "draft-project-assets";
const CURRENT_DRAFT_KEY = "current-draft";
const DRAFT_SNAPSHOT_RECORD_TYPE = "draft-snapshot";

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
      reject(new Error("当前浏览器不支持本地已完成列表存储。"));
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
    request.onerror = () => reject(request.error ?? new Error("无法打开本地已完成列表数据库。"));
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
      };
    });

  return slideSnapshots;
}

export function supportsProjectLibrary() {
  return typeof indexedDB !== "undefined";
}

export function buildCompletedProjectSummary(project, options = {}) {
  const safeProject = project || {};
  const savedAt = options.savedAt || safeProject.librarySavedAt || safeProject.updatedAt || safeProject.createdAt || "";
  const exportedAt = options.exportedAt || safeProject.completedAt || "";
  const videoExport = options.videoExport || safeProject.videoExport || null;

  return {
    id: options.id || safeProject.libraryEntryId || "",
    title: safeProject.title || "未命名项目",
    displayTitle: safeProject.displayTitle || safeProject.title || "未命名项目",
    sourceFileName: safeProject.sourceFileName || "",
    slideCount: Array.isArray(safeProject.slides) ? safeProject.slides.length : 0,
    totalDurationSec: buildProjectTotalDuration(safeProject),
    voiceId: safeProject.voiceId || "",
    qwenFixedVoice: safeProject.qwenFixedVoice || "",
    savedAt,
    exportedAt,
    videoFileName: videoExport?.fileName || options.videoFileName || "",
  };
}

export function sortCompletedProjects(items = []) {
  return [...items].sort((left, right) => {
    const rightTime = Date.parse(right?.savedAt || "") || 0;
    const leftTime = Date.parse(left?.savedAt || "") || 0;
    return rightTime - leftTime;
  });
}

export async function listCompletedProjects() {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const store = transaction.objectStore(STORE_NAME);
    const records = await requestToPromise(store.getAll());
    await transactionToPromise(transaction);

    return sortCompletedProjects(
      records.map((record) => record.summary || buildCompletedProjectSummary(record.project, {
        id: record.id,
        savedAt: record.savedAt,
        exportedAt: record.exportedAt,
        videoExport: record.videoExport,
      })),
    );
  } finally {
    database.close();
  }
}

export async function saveCompletedProject(project, slideSnapshots, options = {}) {
  if (!project) {
    throw new Error("没有可保存的项目。");
  }

  if (!Array.isArray(slideSnapshots) || slideSnapshots.length === 0) {
    throw new Error("当前项目缺少原页快照，无法保存到已完成列表。");
  }

  const database = await openDatabase();
  try {
    const normalizedProject = cloneProject(project);
    const id = options.id || normalizedProject.libraryEntryId || `completed-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const savedAt = options.savedAt || new Date().toISOString();
    const videoExport = options.videoExport || null;

    normalizedProject.libraryEntryId = id;
    normalizedProject.librarySavedAt = savedAt;

    const storedSnapshots = await Promise.all(slideSnapshots.map(snapshotToStoredSnapshot));
    const summary = buildCompletedProjectSummary(normalizedProject, {
      id,
      savedAt,
      exportedAt: options.exportedAt || videoExport?.exportedAt || "",
      videoExport,
    });

    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    store.put({
      id,
      savedAt,
      exportedAt: summary.exportedAt,
      summary,
      project: normalizedProject,
      slideSnapshots: storedSnapshots,
      videoExport,
    });
    await transactionToPromise(transaction);

    return {
      id,
      savedAt,
      project: normalizedProject,
      summary,
    };
  } finally {
    database.close();
  }
}

export async function loadCompletedProject(id) {
  if (!id) {
    throw new Error("缺少已完成项目 ID。");
  }

  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readonly");
    const store = transaction.objectStore(STORE_NAME);
    const record = await requestToPromise(store.get(id));
    await transactionToPromise(transaction);

    if (!record) {
      throw new Error("未找到对应的已完成项目。");
    }

    const project = cloneProject(record.project);
    if (!project) {
      throw new Error("已完成项目内容损坏，无法打开。");
    }

    project.libraryEntryId = record.id;
    project.librarySavedAt = record.savedAt || project.librarySavedAt || "";

    const slideSnapshots = Array.isArray(record.slideSnapshots) ? restoreStoredSnapshots(record.slideSnapshots) : [];

    return {
      id: record.id,
      project,
      slideSnapshots,
      summary: record.summary || buildCompletedProjectSummary(project, {
        id: record.id,
        savedAt: record.savedAt,
        exportedAt: record.exportedAt,
        videoExport: record.videoExport,
      }),
      videoExport: record.videoExport || null,
    };
  } finally {
    database.close();
  }
}

export async function deleteCompletedProject(id) {
  if (!id) {
    return;
  }

  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    store.delete(id);
    await transactionToPromise(transaction);
  } finally {
    database.close();
  }
}

export async function saveDraftProjectAssets(project, slideSnapshots) {
  if (!project?.id || !Array.isArray(slideSnapshots) || slideSnapshots.length === 0) {
    return null;
  }

  const entries = slideSnapshots
    .map((snapshot, index) => ({ index, snapshot }))
    .filter((entry) => entry.snapshot);

  return saveDraftProjectSnapshotPatch(project, entries);
}

export async function saveDraftProjectSnapshotPatch(project, entries) {
  if (!project?.id || !Array.isArray(entries) || entries.length === 0) {
    return null;
  }

  const normalizedEntries = entries
    .map((entry) => ({
      index: Number(entry?.index),
      snapshot: entry?.snapshot,
    }))
    .filter((entry) => Number.isInteger(entry.index) && entry.index >= 0 && entry.snapshot);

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
  if (!projectId) {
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
