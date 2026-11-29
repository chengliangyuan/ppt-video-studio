import { GlobalWorkerOptions, getDocument } from "../node_modules/pdfjs-dist/build/pdf.mjs";
import { resolveSnapshotRenderSize } from "./snapshotSizing.js";

GlobalWorkerOptions.workerSrc = new URL("../node_modules/pdfjs-dist/build/pdf.worker.mjs", import.meta.url).toString();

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

function canvasToBlob(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
        return;
      }

      reject(new Error("PDF 页面渲染后没有生成可用图片。"));
    }, "image/png");
  });
}

export async function preparePdfPreviewSource(previewBundle) {
  if (!previewBundle?.pdfUrl) {
    throw new Error("没有拿到可用的 PDF 预览地址。");
  }

  const loadingTask = getDocument({
    url: previewBundle.pdfUrl,
    isEvalSupported: false,
  });
  const pdf = await loadingTask.promise;
  const firstPage = await pdf.getPage(1);
  const firstViewport = firstPage.getViewport({ scale: 1 });
  const width = Math.round(firstViewport.width || 1280);
  const height = Math.round(firstViewport.height || 720);
  const renderSize = resolveSnapshotRenderSize(width, height);
  firstPage.cleanup();

  return {
    kind: "pdf",
    loadingTask,
    pdf,
    sourceFileName: String(previewBundle.sourceFileName || ""),
    pageCount: pdf.numPages,
    projectIndices:
      Array.isArray(previewBundle.sourceSlideIndices) && previewBundle.sourceSlideIndices.length > 0
        ? previewBundle.sourceSlideIndices.map((value) => Number(value)).filter((value) => Number.isInteger(value) && value >= 0)
        : Array.from({ length: pdf.numPages }, (_, index) => index),
    totalSlides: Number(previewBundle.totalSlideCount) || pdf.numPages,
    width,
    height,
    renderWidth: renderSize.width,
    renderHeight: renderSize.height,
    renderScale: renderSize.scale,
  };
}

export async function preparePdfPreviewFile(file, options = {}) {
  if (!(file instanceof File)) {
    throw new Error("没有拿到可用的 PDF 文件。");
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const source = await preparePdfPreviewSource({
      pdfUrl: objectUrl,
      sourceFileName: file.name,
      totalSlideCount: options.totalSlideCount,
      sourceSlideIndices: options.sourceSlideIndices,
    });
    return {
      ...source,
      objectUrl,
    };
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw error;
  }
}

export async function createPdfPreviewSnapshots(source, options = {}) {
  const slideIndices = normalizeIndices(source.pageCount, options.indices);
  const snapshots = [];
  const scale = source.renderWidth / Math.max(source.width, 1);

  for (let position = 0; position < slideIndices.length; position += 1) {
    const index = slideIndices[position];
    const page = await source.pdf.getPage(index + 1);
    const projectIndex = Array.isArray(source.projectIndices) ? source.projectIndices[index] ?? index : index;
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);

    options.onProgress?.({
      phase: "visuals",
      progress: position / Math.max(slideIndices.length, 1),
      message: `正在渲染第 ${projectIndex + 1}/${source.totalSlides} 页 PDF 页图`,
      slideIndex: projectIndex + 1,
      totalSlides: source.totalSlides,
      completedSlides: position,
    });

    const context = canvas.getContext("2d", { alpha: false });
    if (!context) {
      page.cleanup();
      throw new Error("无法创建 PDF 页图渲染上下文。");
    }

    await page.render({
      canvasContext: context,
      viewport,
    }).promise;

    const blob = await canvasToBlob(canvas);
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
    page.cleanup();
    canvas.width = 0;
    canvas.height = 0;
  }

  options.onProgress?.({
    phase: "visuals",
    progress: 1,
    message: `已生成 ${slideIndices.length} 页 PDF 页图`,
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

export function revokePdfPreviewSource(source) {
  source?.pdf?.cleanup?.();
  source?.loadingTask?.destroy?.();
  if (source?.objectUrl) {
    URL.revokeObjectURL(source.objectUrl);
  }
}
