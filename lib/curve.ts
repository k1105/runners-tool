import { getBuiltInGlyphPaths, hasBuiltInGlyph } from "@/lib/generatedGlyphs";

export type Point = {
  x: number;
  y: number;
};

export type CubicSegment = {
  p0: Point;
  c1: Point;
  c2: Point;
  p1: Point;
};

export type CurveSample = {
  point: Point;
  tangent: Point;
  angle: number;
};

export type FitMode = "balanced" | "tangent" | "curvature";
export type PathMode = "glyph" | "contour" | "stroke";

export type PathCandidate = {
  id: string;
  label: string;
  glyphId: string;
  glyphPathData: string;
  glyphStartRatio: number;
  glyphEndRatio: number;
  startRatio: number;
  endRatio: number;
  length: number;
  glyphLength: number;
  score: number;
  pathData: string;
  transform: {
    x: number;
    y: number;
    angle: number;
  };
  errors: {
    position: number;
    tangent: number;
    curvature: number;
    length: number;
  };
};

const targetWindowFraction = 0.05;
const candidateLimit = 10;
const minGlyphScale = 0.04;

export function generateRandomCurve(seed: number, count: number): CubicSegment[] {
  const random = mulberry32(seed || 4312);
  const left = 92;
  const right = 870;
  const step = (right - left) / count;
  let current = { x: left, y: 170 + random() * 250 };
  const segments: CubicSegment[] = [];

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
    segments.push({ p0: current, c1, c2, p1: end });
    current = end;
  }

  return segments;
}

export function closeCurveSegments(segments: CubicSegment[]): CubicSegment[] {
  const first = segments[0];
  const last = segments[segments.length - 1];

  if (!first || !last) {
    return segments;
  }

  if (Math.hypot(last.p1.x - first.p0.x, last.p1.y - first.p0.y) < 0.001) {
    return segments;
  }

  const distance = Math.hypot(first.p0.x - last.p1.x, first.p0.y - last.p1.y);
  const handleLength = clamp(distance / 3, 28, 180);
  const outgoing = normalize({
    x: last.p1.x - last.c2.x,
    y: last.p1.y - last.c2.y,
  });
  const incoming = normalize({
    x: first.c1.x - first.p0.x,
    y: first.c1.y - first.p0.y,
  });

  return [
    ...segments,
    {
      p0: last.p1,
      c1: {
        x: last.p1.x + outgoing.x * handleLength,
        y: last.p1.y + outgoing.y * handleLength,
      },
      c2: {
        x: first.p0.x - incoming.x * handleLength,
        y: first.p0.y - incoming.y * handleLength,
      },
      p1: first.p0,
    },
  ];
}

export function extractFirstSvgPathData(svgText: string): string | null {
  const pathTags = svgText.match(/<path\b[^>]*>/gi) ?? [];

  for (const tag of pathTags) {
    const match = tag.match(/\sd\s*=\s*(["'])([\s\S]*?)\1/i);
    if (match?.[2]) {
      return decodeSvgAttribute(match[2]);
    }
  }

  return null;
}

export function parseSvgPathData(pathData: string): { segments: CubicSegment[]; closed: boolean } {
  const tokens = pathData.match(/[AaCcHhLlMmQqSsTtVvZz]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? [];
  const segments: CubicSegment[] = [];
  let index = 0;
  let command = "";
  let current = { x: 0, y: 0 };
  let subpathStart = { x: 0, y: 0 };
  let hasMove = false;
  let closed = false;
  let previousCubicControl: Point | null = null;
  let previousQuadraticControl: Point | null = null;

  const canReadNumber = () => index < tokens.length && !isPathCommand(tokens[index]);
  const readNumber = () => {
    const token = tokens[index];

    if (token === undefined || isPathCommand(token)) {
      throw new Error("SVG path contains an incomplete command.");
    }

    index += 1;
    return Number(token);
  };
  const readPoint = (relative: boolean) => {
    const x = readNumber();
    const y = readNumber();

    return relative ? { x: current.x + x, y: current.y + y } : { x, y };
  };
  const appendLine = (to: Point) => {
    if (pointsAreEqual(current, to)) {
      current = to;
      return;
    }

    segments.push(lineToCubicSegment(current, to));
    current = to;
  };
  const resetControls = () => {
    previousCubicControl = null;
    previousQuadraticControl = null;
  };

  while (index < tokens.length) {
    const token = tokens[index];

    if (isPathCommand(token)) {
      command = token;
      index += 1;
    }

    if (!command) {
      throw new Error("SVG path must start with a command.");
    }

    const relative = command === command.toLowerCase();

    switch (command.toUpperCase()) {
      case "M": {
        const nextPoint = readPoint(relative);

        if (hasMove && segments.length > 0) {
          return { segments, closed };
        }

        current = nextPoint;
        subpathStart = nextPoint;
        hasMove = true;
        resetControls();

        while (canReadNumber()) {
          appendLine(readPoint(relative));
        }
        break;
      }
      case "L": {
        while (canReadNumber()) {
          appendLine(readPoint(relative));
        }
        resetControls();
        break;
      }
      case "H": {
        while (canReadNumber()) {
          const x = readNumber();
          appendLine({ x: relative ? current.x + x : x, y: current.y });
        }
        resetControls();
        break;
      }
      case "V": {
        while (canReadNumber()) {
          const y = readNumber();
          appendLine({ x: current.x, y: relative ? current.y + y : y });
        }
        resetControls();
        break;
      }
      case "C": {
        while (canReadNumber()) {
          const c1 = readPoint(relative);
          const c2 = readPoint(relative);
          const p1 = readPoint(relative);
          segments.push({ p0: current, c1, c2, p1 });
          current = p1;
          previousCubicControl = c2;
          previousQuadraticControl = null;
        }
        break;
      }
      case "S": {
        while (canReadNumber()) {
          const c1 = previousCubicControl ? reflectPoint(previousCubicControl, current) : current;
          const c2 = readPoint(relative);
          const p1 = readPoint(relative);
          segments.push({ p0: current, c1, c2, p1 });
          current = p1;
          previousCubicControl = c2;
          previousQuadraticControl = null;
        }
        break;
      }
      case "Q": {
        while (canReadNumber()) {
          const control = readPoint(relative);
          const p1 = readPoint(relative);
          segments.push(quadraticToCubicSegment(current, control, p1));
          current = p1;
          previousQuadraticControl = control;
          previousCubicControl = null;
        }
        break;
      }
      case "T": {
        while (canReadNumber()) {
          const control: Point = previousQuadraticControl ? reflectPoint(previousQuadraticControl, current) : current;
          const p1 = readPoint(relative);
          segments.push(quadraticToCubicSegment(current, control, p1));
          current = p1;
          previousQuadraticControl = control;
          previousCubicControl = null;
        }
        break;
      }
      case "Z": {
        appendLine(subpathStart);
        closed = true;
        resetControls();
        break;
      }
      case "A":
        throw new Error("SVG arc commands are not supported yet.");
      default:
        throw new Error(`Unsupported SVG path command: ${command}`);
    }
  }

  return { segments, closed };
}

export function curvePathData(segments: CubicSegment[]): string {
  return cubicSegmentsPathData(segments);
}

export function forwardSubpathData(segments: CubicSegment[], startRatio: number): string {
  return subpathData(segments, startRatio, 1);
}

export function subpathData(
  segments: CubicSegment[],
  startRatio: number,
  endRatio: number,
  closed = false,
): string {
  if (!segments.length) {
    return "";
  }

  if (closed) {
    return closedSubpathData(segments, startRatio, endRatio);
  }

  const start = clamp(startRatio, 0, 1);
  const end = clamp(endRatio, 0, 1);

  if (end <= start) {
    const point = pointAtRatio(segments, start).point;
    return `M${format(point.x)} ${format(point.y)}`;
  }

  return cubicSegmentsPathData(sliceCubicSegments(segments, start, end));
}

export function pointAtRatio(segments: CubicSegment[], ratio: number, closed = false): CurveSample {
  const fallback = segments[0];
  if (!fallback) {
    return {
      point: { x: 0, y: 0 },
      tangent: { x: 1, y: 0 },
      angle: 0,
    };
  }

  const clamped = closed ? normalizeRatio(ratio) : clamp(ratio, 0, 0.999999);
  const segmentIndex = Math.min(segments.length - 1, Math.floor(clamped * segments.length));
  const segment = segments[segmentIndex] ?? fallback;
  const localT = clamped * segments.length - segmentIndex;
  const point = cubicPoint(segment, localT);
  const tangent = normalize(cubicTangent(segment, localT));
  const angle = (Math.atan2(tangent.y, tangent.x) * 180) / Math.PI;

  return { point, tangent, angle };
}

export function placementRatio(index: number, count: number): number {
  if (count <= 1) {
    return 0.5;
  }
  return (index + 0.8) / (count + 0.6);
}

export function samplePoints(segments: CubicSegment[], count: number): Point[] {
  return Array.from({ length: count }, (_, index) => {
    const ratio = index / Math.max(1, count - 1);
    return pointAtRatio(segments, ratio).point;
  });
}

export function nearestRatioToPoint(segments: CubicSegment[], point: Point, sampleCount = 240, closed = false): number {
  let bestRatio = 0;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (let index = 0; index < sampleCount; index += 1) {
    const ratio = index / Math.max(1, sampleCount - 1);
    const sample = pointAtRatio(segments, ratio, closed).point;
    const distance = Math.hypot(sample.x - point.x, sample.y - point.y);

    if (distance < bestDistance) {
      bestDistance = distance;
      bestRatio = ratio;
    }
  }

  return bestRatio;
}

export function curveArcLength(
  segments: CubicSegment[],
  start: number,
  end: number,
  sampleCount = 80,
  closed = false,
): number {
  let length = 0;
  const rangeStart = closed ? start : clamp(start, 0, 1);
  const rangeEnd = closed ? Math.max(start, end) : clamp(end, rangeStart, 1);
  let previous = pointAtRatio(segments, rangeStart, closed).point;

  for (let index = 1; index < sampleCount; index += 1) {
    const ratio = rangeStart + ((rangeEnd - rangeStart) * index) / Math.max(1, sampleCount - 1);
    const point = pointAtRatio(segments, ratio, closed).point;
    length += Math.hypot(point.x - previous.x, point.y - previous.y);
    previous = point;
  }

  return length;
}

export function buildPathCandidates({
  glyph,
  segments,
  startRatio,
  targetClosed = false,
  pathMode,
  glyphScale = 1,
  tangentWeight,
  curvatureWeight,
  fitMode,
}: {
  glyph: string;
  segments: CubicSegment[];
  startRatio: number;
  targetClosed?: boolean;
  pathMode: PathMode;
  glyphScale?: number;
  tangentWeight: number;
  curvatureWeight: number;
  fitMode: FitMode;
}): PathCandidate[] {
  const clampedStart = targetClosed ? startRatio : clamp(startRatio, 0, 1);
  const glyphPaths = getBuiltInGlyphPaths(glyph, pathMode);
  const scale = clamp(glyphScale, minGlyphScale, 4);
  const targetTotalLength = curveArcLength(segments, 0, 1, 96, targetClosed);
  const windowLimits = getVisualWindowLimits(targetTotalLength, scale);
  const targetMaxRatio = targetClosed ? clampedStart + 1 : 1;

  return glyphPaths
    .flatMap((sourceGlyphPath) => {
      const glyphPath = {
        ...sourceGlyphPath,
        segments: scaleCubicSegments(sourceGlyphPath.segments, scale),
      };

      return buildGlyphWindows(glyphPath, windowLimits).map((window) => {
        const glyphLength = window.length;
        const endRatio = ratioAfterArcLength(segments, clampedStart, glyphLength, targetMaxRatio, targetClosed);
        const length = curveArcLength(segments, clampedStart, endRatio, 72, targetClosed);
        const samples = buildComparisonSamples({
          glyphSegments: glyphPath.segments,
          targetSegments: segments,
          glyphStartRatio: window.startRatio,
          glyphEndRatio: window.endRatio,
          targetStartRatio: clampedStart,
          targetEndRatio: endRatio,
          targetClosed,
          glyphLength,
          targetLength: length,
        });
        const transform = computeLeastSquaresTransform(samples);
        const errors = compareCurveSamples({
          samples,
          transform,
          glyphLength,
          targetLength: length,
        });
        const score = scoreCurveFit({
          errors,
          glyphLength,
          preferredLength: windowLimits.max,
          tangentWeight,
          curvatureWeight,
          fitMode,
        });

        return {
          id: `${glyphPath.id}-${format(window.startRatio)}-${format(window.endRatio)}-${format(normalizeRatio(clampedStart))}`,
          label: window.label,
          glyphId: glyphPath.id,
          glyphPathData: subpathData(glyphPath.segments, window.startRatio, window.endRatio),
          glyphStartRatio: window.startRatio,
          glyphEndRatio: window.endRatio,
          startRatio: clampedStart,
          endRatio,
          length,
          glyphLength,
          score,
          pathData: subpathData(segments, clampedStart, endRatio, targetClosed),
          transform,
          errors,
        };
      });
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, candidateLimit);
}

export function getCurrentGlyph(text: string): string {
  const glyph = Array.from(text.trim() || "S")[0] ?? "S";
  return hasBuiltInGlyph(glyph) ? glyph : "S";
}

export function normalize(vector: Point): Point {
  const length = Math.hypot(vector.x, vector.y) || 1;
  return { x: vector.x / length, y: vector.y / length };
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

type GlyphWindow = {
  startRatio: number;
  endRatio: number;
  label: string;
  length: number;
};

type ComparisonSample = {
  glyph: CurveSample;
  target: CurveSample;
};

function buildGlyphWindows(
  glyphPath: {
    label: string;
    mode: PathMode;
    segments: CubicSegment[];
  },
  limits: { min: number; max: number },
): GlyphWindow[] {
  const windows: GlyphWindow[] = [];
  const fallbackWindows: GlyphWindow[] = [];
  const seen = new Set<string>();
  const totalLength = curveArcLength(glyphPath.segments, 0, 1, 96);

  if (totalLength <= 0) {
    return windows;
  }

  const addWindow = (startRatio: number, endRatio: number, allowOverflow = false) => {
    const start = clamp(startRatio, 0, 1);
    const end = clamp(endRatio, 0, 1);

    if (end <= start + 0.025) {
      return;
    }

    const length = curveArcLength(glyphPath.segments, start, end, 48);
    if (length < limits.min) {
      return;
    }

    const key = `${start.toFixed(3)}:${end.toFixed(3)}`;
    if (seen.has(key)) {
      return;
    }

    const window = {
      startRatio: start,
      endRatio: end,
      label: `${glyphPath.label} ${(start * 100).toFixed(0)}-${(end * 100).toFixed(0)}%`,
      length,
    };

    if (length > limits.max) {
      if (allowOverflow) {
        const cappedEnd = ratioAfterArcLength(glyphPath.segments, start, limits.max, end);
        const cappedLength = curveArcLength(glyphPath.segments, start, cappedEnd, 48);

        if (cappedEnd > start + 0.025 && cappedLength >= limits.min) {
          const cappedKey = `${start.toFixed(3)}:${cappedEnd.toFixed(3)}`;
          if (!seen.has(cappedKey)) {
            seen.add(cappedKey);
            windows.push({
              startRatio: start,
              endRatio: cappedEnd,
              label: `${glyphPath.label} ${(start * 100).toFixed(0)}-${(cappedEnd * 100).toFixed(0)}%`,
              length: cappedLength,
            });
          }
        } else {
          fallbackWindows.push(window);
        }
      }
      return;
    }

    seen.add(key);
    windows.push(window);
  };

  if (glyphPath.mode === "stroke" || glyphPath.segments.length <= 1) {
    addWindow(0, 1, true);
    return windows.length ? windows : fallbackWindows.sort((a, b) => a.length - b.length).slice(0, 1);
  }

  for (let startIndex = 0; startIndex < glyphPath.segments.length; startIndex += 1) {
    for (let endIndex = startIndex + 2; endIndex <= glyphPath.segments.length; endIndex += 1) {
      const start = startIndex / glyphPath.segments.length;
      const end = endIndex / glyphPath.segments.length;
      const length = curveArcLength(glyphPath.segments, start, end, 48);

      if (length > limits.max * 1.22) {
        addWindow(start, end, true);
        break;
      }

      addWindow(start, end);
    }
  }

  addWindow(0, 1, true);

  return (windows.length ? windows : fallbackWindows)
    .sort((a, b) => {
      const aDistance = Math.abs(limits.max - a.length);
      const bDistance = Math.abs(limits.max - b.length);
      return aDistance - bDistance;
    })
    .slice(0, 12);
}

function scaleCubicSegments(segments: CubicSegment[], scale: number): CubicSegment[] {
  return segments.map((segment) => ({
    p0: scalePoint(segment.p0, scale),
    c1: scalePoint(segment.c1, scale),
    c2: scalePoint(segment.c2, scale),
    p1: scalePoint(segment.p1, scale),
  }));
}

function scalePoint(point: Point, scale: number): Point {
  return {
    x: point.x * scale,
    y: point.y * scale,
  };
}

function getVisualWindowLimits(targetTotalLength: number, glyphScale: number): { min: number; max: number } {
  const scale = clamp(glyphScale, minGlyphScale, 4);
  const maxFloor = Math.max(1, 28 * scale);
  const maxCeiling = Math.max(maxFloor, 58 * scale);
  const max = clamp(targetTotalLength * targetWindowFraction * scale, maxFloor, maxCeiling);
  const minFloor = Math.max(0.5, 12 * scale);
  const minCeiling = Math.max(minFloor, 26 * scale);

  return {
    min: clamp(max * 0.45, minFloor, minCeiling),
    max,
  };
}

function buildComparisonSamples({
  glyphSegments,
  targetSegments,
  glyphStartRatio,
  glyphEndRatio,
  targetStartRatio,
  targetEndRatio,
  targetClosed,
  glyphLength,
  targetLength,
}: {
  glyphSegments: CubicSegment[];
  targetSegments: CubicSegment[];
  glyphStartRatio: number;
  glyphEndRatio: number;
  targetStartRatio: number;
  targetEndRatio: number;
  targetClosed: boolean;
  glyphLength: number;
  targetLength: number;
}): ComparisonSample[] {
  const sampleCount = 18;
  return Array.from({ length: sampleCount }, (_, index) => {
    const arcRatio = index / Math.max(1, sampleCount - 1);
    return {
      glyph: pointAtArcRatio(glyphSegments, glyphStartRatio, glyphEndRatio, arcRatio, glyphLength),
      target: pointAtArcRatio(targetSegments, targetStartRatio, targetEndRatio, arcRatio, targetLength, targetClosed),
    };
  });
}

function computeLeastSquaresTransform(samples: ComparisonSample[]): PathCandidate["transform"] {
  if (!samples.length) {
    return { x: 0, y: 0, angle: 0 };
  }

  const glyphCenter = averagePoint(samples.map((sample) => sample.glyph.point));
  const targetCenter = averagePoint(samples.map((sample) => sample.target.point));
  let dot = 0;
  let cross = 0;

  for (const sample of samples) {
    const glyphX = sample.glyph.point.x - glyphCenter.x;
    const glyphY = sample.glyph.point.y - glyphCenter.y;
    const targetX = sample.target.point.x - targetCenter.x;
    const targetY = sample.target.point.y - targetCenter.y;

    dot += glyphX * targetX + glyphY * targetY;
    cross += glyphX * targetY - glyphY * targetX;
  }

  const angle = normalizeAngle((Math.atan2(cross, dot) * 180) / Math.PI);
  const rotatedCenter = rotatePoint(glyphCenter, angle);

  return {
    x: targetCenter.x - rotatedCenter.x,
    y: targetCenter.y - rotatedCenter.y,
    angle,
  };
}

function compareCurveSamples({
  samples,
  transform,
  glyphLength,
  targetLength,
}: {
  samples: ComparisonSample[];
  transform: PathCandidate["transform"];
  glyphLength: number;
  targetLength: number;
}): PathCandidate["errors"] {
  const positionScale = Math.max(18, glyphLength * 0.35);
  let positionError = 0;
  let tangentError = 0;
  let curvatureError = 0;
  let previousGlyphAngle: number | null = null;
  let previousTargetAngle: number | null = null;

  for (const sample of samples) {
    const glyphPoint = transformPoint(sample.glyph.point, transform);
    const glyphAngle = normalizeAngle(sample.glyph.angle + transform.angle);
    const targetAngle = normalizeAngle(sample.target.angle);
    const normalizedDistance =
      Math.hypot(glyphPoint.x - sample.target.point.x, glyphPoint.y - sample.target.point.y) / positionScale;

    positionError += normalizedDistance * normalizedDistance;
    tangentError += Math.abs(shortestAngleDelta(glyphAngle, targetAngle)) / 180;

    if (previousGlyphAngle !== null && previousTargetAngle !== null) {
      const glyphTurn = shortestAngleDelta(previousGlyphAngle, glyphAngle);
      const targetTurn = shortestAngleDelta(previousTargetAngle, targetAngle);
      curvatureError += Math.abs(glyphTurn - targetTurn) / 180;
    }

    previousGlyphAngle = glyphAngle;
    previousTargetAngle = targetAngle;
  }

  return {
    position: Math.sqrt(positionError / Math.max(1, samples.length)),
    tangent: tangentError / Math.max(1, samples.length),
    curvature: curvatureError / Math.max(1, samples.length - 1),
    length: Math.abs(targetLength - glyphLength) / Math.max(1, glyphLength),
  };
}

function averagePoint(points: Point[]): Point {
  if (!points.length) {
    return { x: 0, y: 0 };
  }

  const total = points.reduce(
    (sum, point) => ({
      x: sum.x + point.x,
      y: sum.y + point.y,
    }),
    { x: 0, y: 0 },
  );

  return {
    x: total.x / points.length,
    y: total.y / points.length,
  };
}

function scoreCurveFit({
  errors,
  glyphLength,
  preferredLength,
  tangentWeight,
  curvatureWeight,
  fitMode,
}: {
  errors: PathCandidate["errors"];
  glyphLength: number;
  preferredLength: number;
  tangentWeight: number;
  curvatureWeight: number;
  fitMode: FitMode;
}): number {
  const tangentMultiplier = fitMode === "tangent" ? 1.45 : fitMode === "curvature" ? 0.78 : 1;
  const curvatureMultiplier = fitMode === "curvature" ? 1.55 : fitMode === "tangent" ? 0.7 : 1;
  const positionTerm = errors.position * 0.74;
  const tangentTerm = errors.tangent * (0.18 + tangentWeight * 0.82) * tangentMultiplier;
  const curvatureTerm = errors.curvature * (0.16 + curvatureWeight * 0.84) * curvatureMultiplier;
  const lengthTerm = errors.length * 0.24;
  const denominator = 1.16 + tangentWeight * tangentMultiplier + curvatureWeight * curvatureMultiplier;
  const normalizedError = (positionTerm + tangentTerm + curvatureTerm + lengthTerm) / denominator;
  const coverage = clamp(glyphLength / Math.max(1, preferredLength), 0, 1);
  const coverageMultiplier = 0.88 + coverage * 0.12;

  return clamp((1 - normalizedError) * coverageMultiplier, 0.01, 0.995);
}

function pointAtArcRatio(
  segments: CubicSegment[],
  startRatio: number,
  endRatio: number,
  arcRatio: number,
  length: number,
  closed = false,
): CurveSample {
  const start = closed ? startRatio : clamp(startRatio, 0, 1);
  const end = closed ? Math.max(start, endRatio) : clamp(endRatio, 0, 1);

  if (end <= start || length <= 0) {
    return pointAtRatio(segments, start, closed);
  }

  const ratio = ratioAfterArcLength(segments, start, length * clamp(arcRatio, 0, 1), end, closed);
  return pointAtRatio(segments, ratio, closed);
}

function ratioAfterArcLength(
  segments: CubicSegment[],
  startRatio: number,
  distance: number,
  maxRatio = 1,
  closed = false,
): number {
  const start = closed ? startRatio : clamp(startRatio, 0, 1);
  const end = closed ? Math.max(start, maxRatio) : clamp(maxRatio, start, 1);
  const targetDistance = Math.max(0, distance);

  if (!segments.length || start >= end || targetDistance <= 0) {
    return start;
  }

  const availableLength = curveArcLength(segments, start, end, 72, closed);

  if (targetDistance >= availableLength) {
    return end;
  }

  let low = start;
  let high = end;

  for (let iteration = 0; iteration < 20; iteration += 1) {
    const middle = (low + high) / 2;
    const length = curveArcLength(segments, start, middle, 32, closed);

    if (length < targetDistance) {
      low = middle;
    } else {
      high = middle;
    }
  }

  return clamp(high, start, end);
}

function closedSubpathData(segments: CubicSegment[], startRatio: number, endRatio: number): string {
  const travel = Math.min(1, Math.max(0, endRatio - startRatio));

  if (travel <= 0) {
    const point = pointAtRatio(segments, startRatio, true).point;
    return `M${format(point.x)} ${format(point.y)}`;
  }

  const sliced: CubicSegment[] = [];
  let remaining = travel;
  let current = normalizeRatio(startRatio);

  while (remaining > 0.000001) {
    const chunkEnd = Math.min(1, current + remaining);
    sliced.push(...sliceCubicSegments(segments, current, chunkEnd));
    remaining -= chunkEnd - current;
    current = 0;
  }

  return cubicSegmentsPathData(sliced);
}

function sliceCubicSegments(segments: CubicSegment[], startRatio: number, endRatio: number): CubicSegment[] {
  if (!segments.length) {
    return [];
  }

  const start = clamp(startRatio, 0, 1);
  const end = clamp(endRatio, 0, 1);

  if (end <= start) {
    return [];
  }

  const startLocation = getSegmentLocation(segments, start);
  const endLocation = getSegmentLocation(segments, end);
  const sliced: CubicSegment[] = [];

  for (let index = startLocation.index; index <= endLocation.index; index += 1) {
    const segment = segments[index];
    if (!segment) {
      continue;
    }

    const localStart = index === startLocation.index ? startLocation.t : 0;
    const localEnd = index === endLocation.index ? endLocation.t : 1;

    if (localEnd <= localStart) {
      continue;
    }

    sliced.push(trimCubicSegment(segment, localStart, localEnd));
  }

  return sliced;
}

function getSegmentLocation(segments: CubicSegment[], ratio: number): { index: number; t: number } {
  const clamped = clamp(ratio, 0, 1);

  if (clamped >= 1) {
    return { index: Math.max(0, segments.length - 1), t: 1 };
  }

  const scaled = clamped * segments.length;
  const index = Math.min(segments.length - 1, Math.floor(scaled));

  return { index, t: scaled - index };
}

function trimCubicSegment(segment: CubicSegment, startT: number, endT: number): CubicSegment {
  const start = clamp(startT, 0, 1);
  const end = clamp(endT, 0, 1);

  if (start <= 0 && end >= 1) {
    return segment;
  }

  if (start <= 0) {
    return splitCubicSegment(segment, end).left;
  }

  if (end >= 1) {
    return splitCubicSegment(segment, start).right;
  }

  const left = splitCubicSegment(segment, end).left;
  return splitCubicSegment(left, start / end).right;
}

function transformPoint(point: Point, transform: PathCandidate["transform"]): Point {
  const rotated = rotatePoint(point, transform.angle);
  return {
    x: rotated.x + transform.x,
    y: rotated.y + transform.y,
  };
}

function rotatePoint(point: Point, angleDegrees: number): Point {
  const angle = (angleDegrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);

  return {
    x: point.x * cos - point.y * sin,
    y: point.x * sin + point.y * cos,
  };
}

function normalizeAngle(angle: number): number {
  return ((((angle + 180) % 360) + 360) % 360) - 180;
}

function normalizeRatio(ratio: number): number {
  return ((ratio % 1) + 1) % 1;
}

function shortestAngleDelta(from: number, to: number): number {
  return ((((to - from + 180) % 360) + 360) % 360) - 180;
}

function decodeSvgAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function isPathCommand(token: string | undefined): boolean {
  return !!token && /^[AaCcHhLlMmQqSsTtVvZz]$/.test(token);
}

function pointsAreEqual(a: Point, b: Point): boolean {
  return Math.hypot(a.x - b.x, a.y - b.y) < 0.000001;
}

function lineToCubicSegment(from: Point, to: Point): CubicSegment {
  return {
    p0: from,
    c1: lerpPoint(from, to, 1 / 3),
    c2: lerpPoint(from, to, 2 / 3),
    p1: to,
  };
}

function quadraticToCubicSegment(from: Point, control: Point, to: Point): CubicSegment {
  return {
    p0: from,
    c1: {
      x: from.x + (control.x - from.x) * (2 / 3),
      y: from.y + (control.y - from.y) * (2 / 3),
    },
    c2: {
      x: to.x + (control.x - to.x) * (2 / 3),
      y: to.y + (control.y - to.y) * (2 / 3),
    },
    p1: to,
  };
}

function reflectPoint(point: Point, origin: Point): Point {
  return {
    x: origin.x * 2 - point.x,
    y: origin.y * 2 - point.y,
  };
}

function cubicPoint(segment: CubicSegment, t: number): Point {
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

function cubicSegmentsPathData(segments: CubicSegment[]): string {
  if (!segments.length) {
    return "";
  }

  const [first] = segments;
  return segments.reduce((path, segment) => {
    return `${path} C${format(segment.c1.x)} ${format(segment.c1.y)}, ${format(
      segment.c2.x,
    )} ${format(segment.c2.y)}, ${format(segment.p1.x)} ${format(segment.p1.y)}`;
  }, `M${format(first.p0.x)} ${format(first.p0.y)}`);
}

function splitCubicSegment(segment: CubicSegment, t: number): { left: CubicSegment; right: CubicSegment } {
  const p01 = lerpPoint(segment.p0, segment.c1, t);
  const p12 = lerpPoint(segment.c1, segment.c2, t);
  const p23 = lerpPoint(segment.c2, segment.p1, t);
  const p012 = lerpPoint(p01, p12, t);
  const p123 = lerpPoint(p12, p23, t);
  const p0123 = lerpPoint(p012, p123, t);

  return {
    left: {
      p0: segment.p0,
      c1: p01,
      c2: p012,
      p1: p0123,
    },
    right: {
      p0: p0123,
      c1: p123,
      c2: p23,
      p1: segment.p1,
    },
  };
}

function lerpPoint(from: Point, to: Point, t: number): Point {
  return {
    x: from.x + (to.x - from.x) * t,
    y: from.y + (to.y - from.y) * t,
  };
}

function cubicTangent(segment: CubicSegment, t: number): Point {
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

function mulberry32(seed: number): () => number {
  let value = seed;

  return function next() {
    value |= 0;
    value = (value + 0x6d2b79f5) | 0;
    let t = Math.imul(value ^ (value >>> 15), 1 | value);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function format(value: number): string {
  return Number(value.toFixed(3)).toString();
}
