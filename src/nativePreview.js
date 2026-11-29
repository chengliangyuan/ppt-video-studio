import { toBlob } from "../node_modules/html-to-image/es/index.js";
import { resolveSnapshotRenderSize } from "./snapshotSizing.js";

const NATIVE_PREVIEW_POLL_INTERVAL_MS = 1500;
const NATIVE_PREVIEW_POLL_TIMEOUT_MS = 4 * 60 * 1000;

function waitFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function normalizeIndices(count, indices) {
  if (!Array.isArray(indices) || indices.length === 0) {
    return Array.from({ length: count }, (_, index) => index);
  }

  const unique = new Set();
  indices.forEach((value) => {
    const index = Number(value);
    if (Number.isInteger(index) && index >= 0 && index < count) {
      unique.add(index);
    }
  });
  return [...unique].sort((left, right) => left - right);
}

async function waitForIframeLoad(iframe, expectedUrl = "") {
  const currentHref = iframe.contentWindow?.location?.href || "";
  if (iframe.contentDocument?.readyState === "complete" && currentHref && !currentHref.startsWith("about:blank")) {
    if (!expectedUrl || currentHref.includes(expectedUrl)) {
      return;
    }
  }

  if (iframe.contentDocument?.readyState === "complete" && iframe.src && iframe.src === currentHref) {
    return;
  }

  await new Promise((resolve, reject) => {
    function handleLoad() {
      cleanup();
      resolve();
    }

    function handleError() {
      cleanup();
      reject(new Error("原生预览页面加载失败。"));
    }

    function cleanup() {
      iframe.removeEventListener("load", handleLoad);
      iframe.removeEventListener("error", handleError);
    }

    iframe.addEventListener("load", handleLoad, { once: true });
    iframe.addEventListener("error", handleError, { once: true });
  });
}

async function waitForSlideAssets(slideNode) {
  const images = Array.from(slideNode.querySelectorAll("img"));
  await Promise.all(
    images.map((image) => {
      if (image.complete && image.naturalWidth > 0) {
        return undefined;
      }

      return new Promise((resolve) => {
        function done() {
          image.removeEventListener("load", done);
          image.removeEventListener("error", done);
          resolve();
        }

        image.addEventListener("load", done, { once: true });
        image.addEventListener("error", done, { once: true });
      });
    }),
  );
}

function buildNativePreviewRequestUrl(fileName, options = {}) {
  const searchParams = new URLSearchParams();
  searchParams.set("fileName", fileName);

  if (Array.isArray(options.slideIndices) && options.slideIndices.length > 0) {
    searchParams.set(
      "slideIndices",
      options.slideIndices
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value >= 0)
        .join(","),
    );
  }

  const engineHint = String(options.engineHint || "").trim();
  if (engineHint) {
    searchParams.set("engineHint", engineHint);
  }

  return `/api/native-preview?${searchParams.toString()}`;
}

export async function requestServerPptxSnapshots(projectId, fileName, bytes) {
  const searchParams = new URLSearchParams();
  searchParams.set("projectId", String(projectId || ""));
  searchParams.set("fileName", String(fileName || "deck.pptx"));

  const response = await fetch(`/api/render/snapshots/from-pptx?${searchParams.toString()}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    },
    body: bytes,
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error ?? "服务端 PPTX 直出页图失败。");
    error.statusCode = response.status;
    error.code = payload.code || "";
    error.fallback = payload.fallback || "";
    error.pdfUrl = payload.pdfUrl || "";
    error.manifest = payload.manifest || null;
    throw error;
  }

  return payload;
}

export async function requestServerPdfSnapshots(projectId, file) {
  const searchParams = new URLSearchParams();
  searchParams.set("projectId", String(projectId || ""));
  searchParams.set("fileName", String(file?.name || "slides.pdf"));

  const body = file instanceof Blob ? await file.arrayBuffer() : file;
  const response = await fetch(`/api/render/snapshots/from-pdf?${searchParams.toString()}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/pdf",
    },
    body,
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error ?? "服务端 PDF 直出页图失败。");
    error.statusCode = response.status;
    error.code = payload.code || "";
    error.fallback = payload.fallback || "";
    throw error;
  }

  return payload;
}

export async function requestNativePreviewBundle(fileName, bytes, options = {}) {
  const response = await fetch(buildNativePreviewRequestUrl(fileName, options), {
    method: "POST",
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    },
    body: bytes,
  });

  const payload = await response.json().catch(() => ({}));
  if (response.status === 202 && payload?.jobId) {
    return pollNativePreviewBundle(payload.jobId);
  }

  if (!response.ok) {
    throw new Error(payload.error ?? "系统原生预览生成失败。");
  }

  return payload;
}

async function pollNativePreviewBundle(jobId) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < NATIVE_PREVIEW_POLL_TIMEOUT_MS) {
    const response = await fetch(`/api/native-preview/status?id=${encodeURIComponent(jobId)}`, {
      cache: "no-store",
    });
    const payload = await response.json().catch(() => ({}));

    if (response.ok) {
      return payload;
    }

    if (response.status !== 202) {
      throw new Error(payload.error ?? "系统原生预览生成失败。");
    }

    await new Promise((resolve) => window.setTimeout(resolve, NATIVE_PREVIEW_POLL_INTERVAL_MS));
  }

  throw new Error("系统原生预览生成超时，请稍后重试。");
}

export async function prepareNativePreviewSource(previewBundle) {
  if (!previewBundle?.htmlUrl) {
    throw new Error("没有拿到可用的系统原生预览地址。");
  }

  const iframe = document.createElement("iframe");
  iframe.className = "native-preview-frame";
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.position = "fixed";
  iframe.style.left = "-24000px";
  iframe.style.top = "0";
  iframe.style.width = `${Math.max(Number(previewBundle.slideSize?.width) || 1280, 1280)}px`;
  iframe.style.height = `${Math.max(Number(previewBundle.slideSize?.height) || 720, 720)}px`;
  iframe.style.opacity = "0";
  iframe.style.pointerEvents = "none";
  iframe.style.border = "0";
  iframe.src = previewBundle.htmlUrl;
  document.body.appendChild(iframe);

  try {
    await waitForIframeLoad(iframe, previewBundle.htmlUrl);
    const doc = iframe.contentDocument;
    if (!doc) {
      throw new Error("无法访问系统原生预览文档。");
    }

    if (doc.fonts?.ready) {
      await doc.fonts.ready.catch(() => undefined);
    }

    await waitFrame();
    await waitFrame();

    const slides = Array.from(doc.querySelectorAll("div.slide"));
    if (slides.length === 0) {
      throw new Error("系统原生预览里没有找到可用的幻灯片页面。");
    }

    const rect = slides[0].getBoundingClientRect();
    const width = Math.round(rect.width || Number(previewBundle.slideSize?.width) || 1280);
    const height = Math.round(rect.height || Number(previewBundle.slideSize?.height) || 720);
    const renderSize = resolveSnapshotRenderSize(width, height);

    return {
      kind: "native",
      iframe,
      slides,
      projectIndices:
        Array.isArray(previewBundle.sourceSlideIndices) && previewBundle.sourceSlideIndices.length > 0
          ? previewBundle.sourceSlideIndices.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value >= 0)
          : Array.from({ length: slides.length }, (_, index) => index),
      totalSlides: Number(previewBundle.totalSlideCount) || slides.length,
      width,
      height,
      renderWidth: renderSize.width,
      renderHeight: renderSize.height,
      renderScale: renderSize.scale,
    };
  } catch (error) {
    iframe.remove();
    throw error;
  }
}

export async function createNativePreviewSnapshots(source, options = {}) {
  const slideIndices = normalizeIndices(source.slides.length, options.indices);
  const snapshots = [];

  for (let position = 0; position < slideIndices.length; position += 1) {
    const index = slideIndices[position];
    const slideNode = source.slides[index];
    if (!slideNode) {
      continue;
    }
    const projectIndex = Array.isArray(source.projectIndices) ? source.projectIndices[index] ?? index : index;

    options.onProgress?.({
      phase: "visuals",
      progress: position / Math.max(slideIndices.length, 1),
      message: `正在生成第 ${projectIndex + 1}/${source.totalSlides} 页系统原生快照`,
      slideIndex: projectIndex + 1,
      totalSlides: source.totalSlides,
      completedSlides: position,
    });

    await waitForSlideAssets(slideNode);
    await waitFrame();
    await waitFrame();

    const blob = await toBlob(slideNode, {
      cacheBust: false,
      pixelRatio: source.renderScale,
      canvasWidth: source.renderWidth,
      canvasHeight: source.renderHeight,
      backgroundColor: "#ffffff",
    });

    if (!blob) {
      throw new Error(`第 ${index + 1} 页系统原生快照生成失败。`);
    }

    const snapshot = {
      id: `snapshot-${index + 1}`,
      width: source.renderWidth,
      height: source.renderHeight,
      sourceWidth: source.width,
      sourceHeight: source.height,
      scale: source.renderScale,
      blob,
      url: URL.createObjectURL(blob),
    };

    snapshots.push(snapshot);
    options.onSnapshot?.(snapshot, projectIndex);
  }

  options.onProgress?.({
    phase: "visuals",
    progress: 1,
    message: `已生成 ${slideIndices.length} 页系统原生快照`,
    slideIndex: slideIndices.at(-1) != null ? (source.projectIndices?.[slideIndices.at(-1)] ?? slideIndices.at(-1)) + 1 : 0,
    totalSlides: source.totalSlides,
    completedSlides: slideIndices.length,
  });

  return {
    width: source.width,
    height: source.height,
    renderWidth: source.renderWidth,
    renderHeight: source.renderHeight,
    renderScale: source.renderScale,
    snapshots,
  };
}

export function revokeNativePreviewSource(source) {
  source?.iframe?.remove();
}
