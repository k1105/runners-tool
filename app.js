const SVG_NS = "http://www.w3.org/2000/svg";

const state = {
  segments: [],
  fitMode: "balanced",
  activeView: "fit",
  matched: false,
  bestIndex: 0,
  matchScores: [],
  showGrid: true,
};

const refs = {};

document.addEventListener("DOMContentLoaded", () => {
  bindRefs();
  bindEvents();
  generateCurve();
  renderAll();
});

function bindRefs() {
  Object.assign(refs, {
    appStatus: document.querySelector("#appStatus"),
    previewPanel: document.querySelector(".preview-panel"),
    previewSvg: document.querySelector("#previewSvg"),
    targetCurvePath: document.querySelector("#targetCurvePath"),
    controlNetGroup: document.querySelector("#controlNetGroup"),
    sampleGroup: document.querySelector("#sampleGroup"),
    fitGuideGroup: document.querySelector("#fitGuideGroup"),
    glyphGroup: document.querySelector("#glyphGroup"),
    seedInput: document.querySelector("#seedInput"),
    segmentInput: document.querySelector("#segmentInput"),
    sampleInput: document.querySelector("#sampleInput"),
    sampleValue: document.querySelector("#sampleValue"),
    tangentInput: document.querySelector("#tangentInput"),
    tangentValue: document.querySelector("#tangentValue"),
    curvatureInput: document.querySelector("#curvatureInput"),
    curvatureValue: document.querySelector("#curvatureValue"),
    scaleInput: document.querySelector("#scaleInput"),
    scaleValue: document.querySelector("#scaleValue"),
    glyphTextInput: document.querySelector("#glyphTextInput"),
    pathModeInput: document.querySelector("#pathModeInput"),
    randomCurveButton: document.querySelector("#randomCurveButton"),
    matchButton: document.querySelector("#matchButton"),
    resetButton: document.querySelector("#resetButton"),
    gridButton: document.querySelector("#gridButton"),
    uploadButton: document.querySelector("#uploadButton"),
    fileInput: document.querySelector("#fileInput"),
    fileSummary: document.querySelector("#fileSummary"),
    dropTarget: document.querySelector("#dropTarget"),
    candidateList: document.querySelector("#candidateList"),
    bestGlyphMetric: document.querySelector("#bestGlyphMetric"),
    scoreMetric: document.querySelector("#scoreMetric"),
    angleMetric: document.querySelector("#angleMetric"),
    scaleMetric: document.querySelector("#scaleMetric"),
    exportButton: document.querySelector("#exportButton"),
    exportText: document.querySelector("#exportText"),
  });
}

function bindEvents() {
  refs.randomCurveButton.addEventListener("click", () => {
    generateCurve();
    state.matched = false;
    setStatus("曲線を更新");
    renderAll();
  });

  refs.matchButton.addEventListener("click", () => {
    runMatchPreview();
    setStatus("照合プレビュー更新");
    renderAll();
  });

  refs.resetButton.addEventListener("click", () => {
    refs.seedInput.value = "4312";
    refs.segmentInput.value = "3";
    refs.sampleInput.value = "32";
    refs.glyphTextInput.value = "SVG";
    refs.pathModeInput.value = "glyph";
    refs.tangentInput.value = "0.58";
    refs.curvatureInput.value = "0.34";
    refs.scaleInput.value = "18";
    refs.exportText.value = "";
    state.fitMode = "balanced";
    state.activeView = "fit";
    state.matched = false;
    state.bestIndex = 0;
    updateSegmentedButtons();
    generateCurve();
    setStatus("初期化完了");
    renderAll();
  });

  refs.gridButton.addEventListener("click", () => {
    state.showGrid = !state.showGrid;
    document.body.classList.toggle("grid-off", !state.showGrid);
  });

  refs.sampleInput.addEventListener("input", renderAll);
  refs.tangentInput.addEventListener("input", () => {
    state.matched = false;
    renderAll();
  });
  refs.curvatureInput.addEventListener("input", () => {
    state.matched = false;
    renderAll();
  });
  refs.scaleInput.addEventListener("input", renderAll);

  refs.segmentInput.addEventListener("change", () => {
    generateCurve();
    state.matched = false;
    renderAll();
  });

  refs.seedInput.addEventListener("change", () => {
    generateCurve();
    state.matched = false;
    renderAll();
  });

  refs.glyphTextInput.addEventListener("input", () => {
    state.matched = false;
    refs.exportText.value = "";
    renderAll();
  });

  refs.pathModeInput.addEventListener("change", () => {
    state.matched = false;
    renderAll();
  });

  document.querySelectorAll(".segment-option").forEach((button) => {
    button.addEventListener("click", () => {
      state.fitMode = button.dataset.fitMode;
      state.matched = false;
      updateSegmentedButtons();
      renderAll();
    });
  });

  document.querySelectorAll(".view-tab").forEach((button) => {
    button.addEventListener("click", () => {
      state.activeView = button.dataset.view;
      updateViewTabs();
    });
  });

  refs.uploadButton.addEventListener("click", () => refs.fileInput.click());
  refs.fileInput.addEventListener("change", () => updateFileSummary(refs.fileInput.files));

  ["dragenter", "dragover"].forEach((eventName) => {
    refs.dropTarget.addEventListener(eventName, (event) => {
      event.preventDefault();
      refs.dropTarget.classList.add("is-dragover");
    });
  });

  ["dragleave", "drop"].forEach((eventName) => {
    refs.dropTarget.addEventListener(eventName, (event) => {
      event.preventDefault();
      refs.dropTarget.classList.remove("is-dragover");
    });
  });

  refs.dropTarget.addEventListener("drop", (event) => {
    updateFileSummary(event.dataTransfer.files);
    setStatus("SVGファイルを受信");
  });

  refs.exportButton.addEventListener("click", () => {
    refs.exportText.value = createExportPreview();
    setStatus("SVGプレビュー生成");
  });
}

function generateCurve() {
  const seed = Number(refs.seedInput.value) || 4312;
  const random = mulberry32(seed);
  const count = Number(refs.segmentInput.value) || 3;
  const left = 92;
  const right = 870;
  const step = (right - left) / count;
  let current = { x: left, y: 170 + random() * 250 };
  const nextSegments = [];

  for (let index = 0; index < count; index += 1) {
    const targetX = left + step * (index + 1);
    const targetY = clamp(current.y + (random() - 0.5) * 280, 95, 520);
    const c1 = {
      x: current.x + step * (0.28 + random() * 0.28),
      y: clamp(current.y + (random() - 0.5) * 260, 60, 560),
    };
    const c2 = {
      x: targetX - step * (0.28 + random() * 0.28),
      y: clamp(targetY + (random() - 0.5) * 260, 60, 560),
    };
    const end = { x: targetX, y: targetY };
    nextSegments.push({ p0: current, c1, c2, p1: end });
    current = end;
  }

  state.segments = nextSegments;
}

function renderAll() {
  updateOutputs();
  updateViewTabs();
  renderCurve();
  renderSamples();
  renderFitGuides();
  renderGlyphs();
  renderCandidates();
  renderMetrics();
}

function updateOutputs() {
  refs.sampleValue.textContent = refs.sampleInput.value;
  refs.tangentValue.textContent = Number(refs.tangentInput.value).toFixed(2);
  refs.curvatureValue.textContent = Number(refs.curvatureInput.value).toFixed(2);
  refs.scaleValue.textContent = `${refs.scaleInput.value}%`;
}

function updateSegmentedButtons() {
  document.querySelectorAll(".segment-option").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.fitMode === state.fitMode);
  });
}

function updateViewTabs() {
  refs.previewPanel.dataset.view = state.activeView;
  document.querySelectorAll(".view-tab").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.view === state.activeView);
  });
}

function renderCurve() {
  refs.targetCurvePath.setAttribute("d", curvePathData());
  clear(refs.controlNetGroup);

  state.segments.forEach((segment) => {
    refs.controlNetGroup.append(
      svgEl("path", {
        d: `M${segment.p0.x} ${segment.p0.y} L${segment.c1.x} ${segment.c1.y} M${segment.c2.x} ${segment.c2.y} L${segment.p1.x} ${segment.p1.y}`,
      }),
      svgEl("circle", { cx: segment.c1.x, cy: segment.c1.y, r: 5 }),
      svgEl("circle", { cx: segment.c2.x, cy: segment.c2.y, r: 5 }),
    );
  });
}

function renderSamples() {
  clear(refs.sampleGroup);
  const sampleCount = Number(refs.sampleInput.value) || 32;

  for (let index = 0; index < sampleCount; index += 1) {
    const ratio = index / Math.max(1, sampleCount - 1);
    const { point } = pointAtRatio(ratio);
    refs.sampleGroup.append(svgEl("circle", { cx: point.x, cy: point.y, r: 3.8 }));
  }
}

function renderFitGuides() {
  clear(refs.fitGuideGroup);
  const chars = currentGlyphs();
  const count = Math.max(chars.length, 1);

  chars.forEach((_, index) => {
    const ratio = placementRatio(index, count);
    const { point, tangent } = pointAtRatio(ratio);
    const normal = normalize({ x: -tangent.y, y: tangent.x });
    refs.fitGuideGroup.append(
      svgEl("line", {
        x1: point.x - normal.x * 32,
        y1: point.y - normal.y * 32,
        x2: point.x + normal.x * 32,
        y2: point.y + normal.y * 32,
      }),
    );
  });

  const focusPath = samplePathBetween(0.18, 0.82, 24);
  refs.fitGuideGroup.append(svgEl("path", { d: focusPath }));
}

function renderGlyphs() {
  clear(refs.glyphGroup);
  const chars = currentGlyphs();
  const count = Math.max(chars.length, 1);
  const scaleBoost = 1 + Number(refs.scaleInput.value) / 180;

  chars.forEach((char, index) => {
    const ratio = placementRatio(index, count);
    const { point, angle } = pointAtRatio(ratio);
    const score = state.matchScores[index] ?? 0.62;
    const size = Math.round(52 + score * 28 * scaleBoost);
    const text = svgEl("text", {
      x: point.x,
      y: point.y,
      transform: `rotate(${angle.toFixed(2)} ${point.x.toFixed(2)} ${point.y.toFixed(2)})`,
      "font-size": size,
      "data-glyph": char,
    });
    text.textContent = char;
    refs.glyphGroup.append(text);
  });
}

function renderCandidates() {
  clear(refs.candidateList);
  currentGlyphs().forEach((char, index) => {
    const row = document.createElement("div");
    const score = state.matchScores[index];
    row.className = `candidate-row${state.matched && index === state.bestIndex ? " is-best" : ""}`;
    row.innerHTML = `
      <span class="candidate-glyph">${escapeHtml(char)}</span>
      <span class="candidate-meta">
        <strong>path-${String(index + 1).padStart(2, "0")}</strong>
        <span>${escapeHtml(refs.pathModeInput.value)} / ${index + 4} curves</span>
      </span>
      <span class="candidate-score">${state.matched ? score.toFixed(3) : "--"}</span>
    `;
    refs.candidateList.append(row);
  });
}

function renderMetrics() {
  const chars = currentGlyphs();
  const bestChar = chars[state.bestIndex] ?? chars[0] ?? "-";
  const { angle } = pointAtRatio(placementRatio(state.bestIndex, Math.max(chars.length, 1)));
  const bestScore = state.matchScores[state.bestIndex];

  refs.bestGlyphMetric.textContent = state.matched ? bestChar : "-";
  refs.scoreMetric.textContent = state.matched ? bestScore.toFixed(3) : "-";
  refs.angleMetric.textContent = state.matched ? `${Math.round(angle)}deg` : "-";
  refs.scaleMetric.textContent = state.matched ? `${100 + Number(refs.scaleInput.value)}%` : "-";
}

function runMatchPreview() {
  const chars = currentGlyphs();
  const tangentWeight = Number(refs.tangentInput.value);
  const curvatureWeight = Number(refs.curvatureInput.value);
  const modeBias = state.fitMode === "tangent" ? 0.08 : state.fitMode === "curvature" ? -0.03 : 0.02;

  state.matchScores = chars.map((char, index) => {
    const charCode = char.codePointAt(0) ?? 1;
    const noise = ((charCode * 37 + index * 101 + state.segments.length * 17) % 91) / 1000;
    const ratio = placementRatio(index, Math.max(chars.length, 1));
    const localCurve = Math.abs(Math.sin(ratio * Math.PI * state.segments.length));
    const raw = 0.46 + tangentWeight * 0.24 + curvatureWeight * 0.18 + localCurve * 0.12 + modeBias + noise;
    return clamp(raw, 0.01, 0.995);
  });

  state.bestIndex = state.matchScores.reduce((best, score, index, scores) => {
    return score > scores[best] ? index : best;
  }, 0);
  state.matched = true;
}

function createExportPreview() {
  const glyphs = currentGlyphs();
  const glyphNodes = glyphs.map((char, index) => {
    const ratio = placementRatio(index, Math.max(glyphs.length, 1));
    const { point, angle } = pointAtRatio(ratio);
    return `  <text x="${point.x.toFixed(1)}" y="${point.y.toFixed(1)}" transform="rotate(${angle.toFixed(1)} ${point.x.toFixed(1)} ${point.y.toFixed(1)})">${escapeXml(char)}</text>`;
  });

  return [
    `<svg viewBox="0 0 960 620" xmlns="http://www.w3.org/2000/svg">`,
    `  <path d="${curvePathData()}" fill="none" stroke="#007c89" stroke-width="7" stroke-linecap="round"/>`,
    `  <g font-family="system-ui, sans-serif" font-size="72" font-weight="800" text-anchor="middle" dominant-baseline="middle" fill="none" stroke="#e94f6a" stroke-width="2">`,
    ...glyphNodes,
    `  </g>`,
    `</svg>`,
  ].join("\n");
}

function updateFileSummary(files) {
  const names = Array.from(files ?? []).map((file) => file.name);
  refs.fileSummary.textContent = names.length ? names.join(", ") : "未選択";
}

function curvePathData() {
  if (!state.segments.length) {
    return "";
  }

  const [first] = state.segments;
  return state.segments.reduce((path, segment) => {
    return `${path} C${segment.c1.x.toFixed(1)} ${segment.c1.y.toFixed(1)}, ${segment.c2.x.toFixed(1)} ${segment.c2.y.toFixed(1)}, ${segment.p1.x.toFixed(1)} ${segment.p1.y.toFixed(1)}`;
  }, `M${first.p0.x.toFixed(1)} ${first.p0.y.toFixed(1)}`);
}

function samplePathBetween(start, end, count) {
  const points = [];
  for (let index = 0; index < count; index += 1) {
    const ratio = start + ((end - start) * index) / Math.max(1, count - 1);
    points.push(pointAtRatio(ratio).point);
  }
  return points
    .map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
    .join(" ");
}

function pointAtRatio(ratio) {
  const clamped = clamp(ratio, 0, 0.999999);
  const segmentIndex = Math.min(state.segments.length - 1, Math.floor(clamped * state.segments.length));
  const segment = state.segments[segmentIndex] ?? state.segments[0];
  const localT = clamped * state.segments.length - segmentIndex;
  const point = cubicPoint(segment, localT);
  const tangent = normalize(cubicTangent(segment, localT));
  const angle = (Math.atan2(tangent.y, tangent.x) * 180) / Math.PI;
  return { point, tangent, angle };
}

function cubicPoint(segment, t) {
  const mt = 1 - t;
  const a = mt * mt * mt;
  const b = 3 * mt * mt * t;
  const c = 3 * mt * t * t;
  const d = t * t * t;
  return {
    x: a * segment.p0.x + b * segment.c1.x + c * segment.c2.x + d * segment.p1.x,
    y: a * segment.p0.y + b * segment.c1.y + c * segment.c2.y + d * segment.p1.y,
  };
}

function cubicTangent(segment, t) {
  const mt = 1 - t;
  return {
    x:
      3 * mt * mt * (segment.c1.x - segment.p0.x) +
      6 * mt * t * (segment.c2.x - segment.c1.x) +
      3 * t * t * (segment.p1.x - segment.c2.x),
    y:
      3 * mt * mt * (segment.c1.y - segment.p0.y) +
      6 * mt * t * (segment.c2.y - segment.c1.y) +
      3 * t * t * (segment.p1.y - segment.c2.y),
  };
}

function placementRatio(index, count) {
  if (count <= 1) {
    return 0.5;
  }
  return (index + 0.8) / (count + 0.6);
}

function currentGlyphs() {
  const text = refs.glyphTextInput.value.trim() || "SVG";
  return Array.from(text).slice(0, 12);
}

function setStatus(message) {
  refs.appStatus.textContent = message;
  window.clearTimeout(setStatus.timeout);
  setStatus.timeout = window.setTimeout(() => {
    refs.appStatus.textContent = "Interface Prototype";
  }, 1800);
}

function svgEl(tagName, attrs = {}) {
  const element = document.createElementNS(SVG_NS, tagName);
  Object.entries(attrs).forEach(([name, value]) => {
    element.setAttribute(name, value);
  });
  return element;
}

function clear(element) {
  element.replaceChildren();
}

function normalize(vector) {
  const length = Math.hypot(vector.x, vector.y) || 1;
  return { x: vector.x / length, y: vector.y / length };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function mulberry32(seed) {
  let value = seed;
  return function next() {
    value |= 0;
    value = (value + 0x6d2b79f5) | 0;
    let t = Math.imul(value ^ (value >>> 15), 1 | value);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeXml(value) {
  return escapeHtml(value).replace(/'/g, "&apos;");
}
