import { toBlob } from "../node_modules/html-to-image/es/index.js";
import { parse as parsePptVisualJson } from "../node_modules/pptxtojson/dist/index.js";
import { resolveSnapshotRenderSize } from "./snapshotSizing.js";

const PT_TO_PX = 4 / 3;

function ptToPx(value) {
  return (Number(value) || 0) * PT_TO_PX;
}

function resolveAssetUrl(value) {
  if (!value) {
    return "";
  }

  if (typeof value === "string") {
    return value;
  }

  if (typeof value === "object") {
    return (
      value.url ||
      value.src ||
      value.path ||
      value.picBase64 ||
      value.data ||
      value.image ||
      value.value ||
      ""
    );
  }

  return "";
}

function applyFrameStyle(node, element) {
  node.style.position = "absolute";
  node.style.left = `${ptToPx(element.left)}px`;
  node.style.top = `${ptToPx(element.top)}px`;
  node.style.width = `${ptToPx(element.width)}px`;
  node.style.height = `${ptToPx(element.height)}px`;
  node.style.transformOrigin = "center center";
  const transforms = [];
  if (element.rotate) {
    transforms.push(`rotate(${element.rotate}deg)`);
  }
  if (element.isFlipH) {
    transforms.push("scaleX(-1)");
  }
  if (element.isFlipV) {
    transforms.push("scaleY(-1)");
  }
  if (transforms.length > 0) {
    node.style.transform = transforms.join(" ");
  }
}

function applyShadow(node, shadow) {
  if (!shadow) {
    return;
  }

  const offsetX = ptToPx(shadow.offsetX ?? 0);
  const offsetY = ptToPx(shadow.offsetY ?? 0);
  const blur = ptToPx(shadow.blur ?? 0);
  const color = shadow.color ?? "rgba(0,0,0,0.18)";
  node.style.boxShadow = `${offsetX}px ${offsetY}px ${blur}px ${color}`;
}

function applyBorder(node, element) {
  if (!element.borderWidth || !element.borderColor) {
    return;
  }

  node.style.border = `${ptToPx(element.borderWidth)}px ${element.borderType === "dashed" ? "dashed" : "solid"} ${element.borderColor}`;
}

function gradientToCss(fill) {
  const angle = Number(fill.angle ?? 180);
  const stops = Array.isArray(fill.color)
    ? fill.color.map((item, index) => {
        const color = item.color ?? "#ffffff";
        const pos = item.pos != null ? `${item.pos * 100}%` : `${(index / Math.max(fill.color.length - 1, 1)) * 100}%`;
        return `${color} ${pos}`;
      })
    : [];
  return `linear-gradient(${angle}deg, ${stops.join(", ")})`;
}

function applyFill(node, fill) {
  if (!fill) {
    return;
  }

  if (fill.type === "color" && fill.value) {
    node.style.background = fill.value;
    return;
  }

  if (fill.type === "gradient" && fill.value) {
    node.style.background = gradientToCss(fill.value);
    return;
  }

  if (fill.type === "image" && fill.value) {
    const imageUrl = resolveAssetUrl(fill.value);
    if (!imageUrl) {
      return;
    }
    node.style.backgroundImage = `url("${imageUrl}")`;
    node.style.backgroundPosition = "center";
    node.style.backgroundRepeat = "no-repeat";
    node.style.backgroundSize = "cover";
    return;
  }

  if (fill.color && Array.isArray(fill.color)) {
    node.style.background = gradientToCss(fill);
  }
}

function createTextBox(element) {
  const node = document.createElement("div");
  node.className = "ppt-visual-element ppt-visual-text";
  applyFrameStyle(node, element);
  applyFill(node, element.fill);
  applyBorder(node, element);
  applyShadow(node, element.shadow);
  node.style.overflow = "hidden";
  node.style.padding = "2px";
  node.style.display = "flex";
  node.style.alignItems =
    element.vAlign === "down" ? "flex-end" : element.vAlign === "up" ? "flex-start" : "center";
  node.style.justifyContent = "flex-start";
  node.style.borderRadius = element.shapType?.includes("round") ? "20px" : "0";

  const content = document.createElement("div");
  content.className = "ppt-visual-richtext";
  content.innerHTML = element.content || "";
  node.appendChild(content);
  return node;
}

function createImageBox(element) {
  const wrapper = document.createElement("div");
  wrapper.className = "ppt-visual-element ppt-visual-image";
  applyFrameStyle(wrapper, element);
  applyShadow(wrapper, element.shadow);
  wrapper.style.overflow = "hidden";
  wrapper.style.borderRadius = element.geom === "ellipse" ? "50%" : "0";

  const image = document.createElement("img");
  image.src = resolveAssetUrl(element.src) || "";
  image.alt = element.name || "";
  image.draggable = false;
  image.style.width = "100%";
  image.style.height = "100%";
  image.style.objectFit = "fill";
  wrapper.appendChild(image);
  return wrapper;
}

function createTableBox(element) {
  const wrapper = document.createElement("div");
  wrapper.className = "ppt-visual-element ppt-visual-table";
  applyFrameStyle(wrapper, element);
  wrapper.style.overflow = "hidden";
  wrapper.style.background = "#ffffff";
  applyBorder(wrapper, {
    borderWidth: 0.75,
    borderColor: "#d6d6d6",
    borderType: "solid",
  });

  const table = document.createElement("table");
  table.style.width = "100%";
  table.style.height = "100%";
  table.style.borderCollapse = "collapse";
  table.style.tableLayout = "fixed";
  (element.data || []).forEach((row) => {
    const tr = document.createElement("tr");
    (row || []).forEach((cell) => {
      const td = document.createElement("td");
      td.style.border = "1px solid #d6d6d6";
      td.style.padding = "6px";
      td.style.verticalAlign = "middle";
      td.innerHTML = cell?.text || cell?.html || "";
      tr.appendChild(td);
    });
    table.appendChild(tr);
  });
  wrapper.appendChild(table);
  return wrapper;
}

function createPlaceholder(element, label) {
  const node = document.createElement("div");
  node.className = "ppt-visual-element ppt-visual-placeholder";
  applyFrameStyle(node, element);
  node.textContent = label;
  return node;
}

function renderElement(element) {
  if (!element) {
    return null;
  }

  if (element.type === "text" || element.type === "shape") {
    return createTextBox(element);
  }

  if (element.type === "image") {
    return createImageBox(element);
  }

  if (element.type === "table") {
    return createTableBox(element);
  }

  if (element.type === "group") {
    const wrapper = document.createElement("div");
    wrapper.className = "ppt-visual-element ppt-visual-group";
    applyFrameStyle(wrapper, element);
    wrapper.style.overflow = "visible";
    (element.elements || []).forEach((child) => {
      const node = renderElement(child);
      if (node) {
        wrapper.appendChild(node);
      }
    });
    return wrapper;
  }

  if (element.type === "diagram" && Array.isArray(element.elements)) {
    const wrapper = document.createElement("div");
    wrapper.className = "ppt-visual-element ppt-visual-group";
    applyFrameStyle(wrapper, element);
    (element.elements || []).forEach((child) => {
      const node = renderElement(child);
      if (node) {
        wrapper.appendChild(node);
      }
    });
    return wrapper;
  }

  if (element.type === "chart") {
    return createPlaceholder(element, "图表");
  }

  if (element.type === "video") {
    return createPlaceholder(element, "视频");
  }

  if (element.type === "audio") {
    return createPlaceholder(element, "音频");
  }

  if (element.type === "math") {
    if (element.picBase64) {
      return createImageBox({
        ...element,
        src: element.picBase64,
      });
    }
    return createPlaceholder(element, "公式");
  }

  return null;
}

function createSlideNode(deck, slide) {
  const width = ptToPx(deck.size.width);
  const height = ptToPx(deck.size.height);
  const node = document.createElement("div");
  node.className = "ppt-visual-slide";
  node.style.width = `${width}px`;
  node.style.height = `${height}px`;
  node.style.position = "relative";
  node.style.overflow = "hidden";
  node.style.background = "#ffffff";

  applyFill(node, slide.fill);

  const orderedElements = [...(slide.layoutElements || []), ...(slide.elements || [])];
  orderedElements.forEach((element) => {
    const child = renderElement(element);
    if (child) {
      node.appendChild(child);
    }
  });

  return node;
}

function waitFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function waitTaskYield() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function normalizeSlideIndices(count, indices) {
  if (!Array.isArray(indices) || indices.length === 0) {
    return Array.from({ length: count }, (_, index) => index);
  }

  const uniqueIndices = new Set();
  indices.forEach((value) => {
    const index = Number(value);
    if (Number.isInteger(index) && index >= 0 && index < count) {
      uniqueIndices.add(index);
    }
  });
  return [...uniqueIndices].sort((left, right) => left - right);
}

export async function prepareSlideVisualDeck(bytes) {
  const deck = await parsePptVisualJson(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const width = ptToPx(deck.size.width);
  const height = ptToPx(deck.size.height);
  const renderSize = resolveSnapshotRenderSize(width, height);

  return {
    deck,
    width,
    height,
    renderWidth: renderSize.width,
    renderHeight: renderSize.height,
    renderScale: renderSize.scale,
  };
}

export async function createSlideVisualSnapshots(source, options = {}) {
  const prepared = source?.deck ? source : await prepareSlideVisualDeck(source);
  const { deck, width, height, renderWidth, renderHeight, renderScale } = prepared;
  const host = document.createElement("div");
  host.style.position = "fixed";
  host.style.left = "-20000px";
  host.style.top = "0";
  host.style.width = "0";
  host.style.height = "0";
  host.style.overflow = "hidden";
  host.style.pointerEvents = "none";
  host.style.opacity = "0";
  document.body.appendChild(host);

  const slideIndices = normalizeSlideIndices(deck.slides.length, options.indices);
  const yieldEvery = Math.max(1, Number(options.yieldEvery) || 4);
  const snapshots = [];

  try {
    if (document.fonts?.ready) {
      await document.fonts.ready.catch(() => undefined);
    }

    for (let position = 0; position < slideIndices.length; position += 1) {
      const index = slideIndices[position];
      options.onProgress?.({
        phase: "visuals",
        progress: position / Math.max(slideIndices.length, 1),
        message: `正在生成第 ${index + 1}/${deck.slides.length} 页原画面快照`,
        slideIndex: index + 1,
        totalSlides: deck.slides.length,
        completedSlides: position,
      });

      const slideNode = createSlideNode(deck, deck.slides[index]);
      try {
        host.appendChild(slideNode);
        await waitFrame();
        await waitFrame();

        const blob = await toBlob(slideNode, {
          cacheBust: false,
          pixelRatio: renderScale,
          canvasWidth: renderWidth,
          canvasHeight: renderHeight,
          skipFonts: true,
          backgroundColor: "#ffffff",
        });

        if (!blob) {
          throw new Error(`第 ${index + 1} 页快照生成失败。`);
        }

        const snapshot = {
          id: `snapshot-${index + 1}`,
          width: renderWidth,
          height: renderHeight,
          sourceWidth: width,
          sourceHeight: height,
          scale: renderScale,
          blob,
          url: URL.createObjectURL(blob),
        };

        snapshots.push(snapshot);
        options.onSnapshot?.(snapshot, index);
      } finally {
        slideNode.remove();
      }

      if ((position + 1) % yieldEvery === 0) {
        await waitTaskYield();
      }
    }
  } finally {
    host.remove();
  }

  options.onProgress?.({
    phase: "visuals",
    progress: 1,
    message: `已生成 ${slideIndices.length} 页原画面快照`,
    slideIndex: slideIndices.at(-1) != null ? slideIndices.at(-1) + 1 : 0,
    totalSlides: deck.slides.length,
    completedSlides: slideIndices.length,
  });

  return {
    width,
    height,
    renderWidth,
    renderHeight,
    renderScale,
    snapshots,
  };
}

export function revokeSlideSnapshots(snapshots = []) {
  snapshots.forEach((item) => {
    if (item?.url) {
      URL.revokeObjectURL(item.url);
    }
  });
}
