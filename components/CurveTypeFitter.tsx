"use client";

import { type ChangeEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import {
  type CubicSegment,
  type FitMode,
  type PathMode,
  type PathCandidate,
  type Point,
  buildPathCandidates,
  closeCurveSegments,
  curvePathData,
  extractFirstSvgPathData,
  generateRandomCurve,
  getCurrentGlyph,
  nearestRatioToPoint,
  normalize,
  parseSvgPathData,
  pointAtRatio,
} from "@/lib/curve";
import { builtInGlyphLetters, getBuiltInGlyph } from "@/lib/generatedGlyphs";

type ViewMode = "target" | "fit" | "animation";
type AnimationInterpolation = "lerp" | "spline";
type CandidateSelectionMode = "best" | "vibrate";
type RotationPathMode = "shortest" | "clockwise" | "counterclockwise" | "alternate";
type CurvePointKey = "p0" | "c1" | "c2" | "p1";
type DragHandle = {
  segmentIndex: number;
  pointKey: CurvePointKey;
};
type MotionFrameCache = Partial<Record<string, MotionKeyframe[]>>;
type AnimationGlyphItem = {
  id: number;
  glyph: string;
  insertedAtMs: number;
};
type MotionComputeProgress = {
  completed: number;
  total: number;
  glyph: string;
};

type MotionKeyframe = {
  index: number;
  startRatio: number;
  endRatio: number;
  candidateGlyphId: string;
  candidateGlyphStartRatio: number;
  candidateGlyphEndRatio: number;
  anchorX: number;
  anchorY: number;
  x: number;
  y: number;
  angle: number;
  score: number;
  pathLength: number;
};

type MotionPose = {
  x: number;
  y: number;
  angle: number;
  ratio: number;
  segmentIndex: number;
  progress: number;
  phase: "idle" | "wait" | "lerp" | "spline" | "done";
};

const initialSeed = 4312;
const initialSegments = 3;
const initialStartRatio = 0;
const initialGlyphSize = 72;
const initialSplineStepRate = 6;
const initialCurveScale = 1;
const initialMotionFrameLimit = 1000;
const initialCandidateScoreGap = 0.01;
const initialCandidateSeparation = 0.3;
const stageCenter = { x: 480, y: 310 };

export function CurveTypeFitter() {
  const [seed, setSeed] = useState(initialSeed);
  const [segmentCount, setSegmentCount] = useState(initialSegments);
  const [glyphText, setGlyphText] = useState("S");
  const [glyphSize, setGlyphSize] = useState(initialGlyphSize);
  const [pathMode, setPathMode] = useState<PathMode>("glyph");
  const [fitMode, setFitMode] = useState<FitMode>("balanced");
  const [tangentWeight, setTangentWeight] = useState(0.58);
  const [curvatureWeight, setCurvatureWeight] = useState(0.34);
  const [startRatio, setStartRatio] = useState(initialStartRatio);
  const [segments, setSegments] = useState(() => generateRandomCurve(initialSeed, initialSegments));
  const [curveClosed, setCurveClosed] = useState(false);
  const [curveScale, setCurveScale] = useState(initialCurveScale);
  const [activeView, setActiveView] = useState<ViewMode>("fit");
  const [showGrid, setShowGrid] = useState(true);
  const [waitDuration, setWaitDuration] = useState(0.5);
  const [lerpDuration, setLerpDuration] = useState(0.35);
  const [splineStepRate, setSplineStepRate] = useState(initialSplineStepRate);
  const [motionFrameLimit, setMotionFrameLimit] = useState(initialMotionFrameLimit);
  const [candidateSelectionMode, setCandidateSelectionMode] = useState<CandidateSelectionMode>("best");
  const [candidateScoreGap, setCandidateScoreGap] = useState(initialCandidateScoreGap);
  const [candidateSeparation, setCandidateSeparation] = useState(initialCandidateSeparation);
  const [vibrateRotationMode, setVibrateRotationMode] = useState<RotationPathMode>("shortest");
  const [motionFrames, setMotionFrames] = useState<MotionKeyframe[]>([]);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [dragHandle, setDragHandle] = useState<DragHandle | null>(null);
  const [animationOutputPreview, setAnimationOutputPreview] = useState(false);
  const [animationInterpolation, setAnimationInterpolation] = useState<AnimationInterpolation>("lerp");
  const [isComputingMotion, setIsComputingMotion] = useState(false);
  const [motionFrameCache, setMotionFrameCache] = useState<MotionFrameCache>({});
  const [animationGlyphItems, setAnimationGlyphItems] = useState<AnimationGlyphItem[]>([]);
  const [motionComputeProgress, setMotionComputeProgress] = useState<MotionComputeProgress>({
    completed: 0,
    total: builtInGlyphLetters.length,
    glyph: "",
  });
  const motionCacheGenerationRef = useRef(0);

  const glyph = useMemo(() => getCurrentGlyph(glyphText), [glyphText]);
  const glyphAsset = useMemo(() => getBuiltInGlyph(glyph), [glyph]);
  const glyphScale = glyphSize / initialGlyphSize;
  const fileSummary = `内蔵 ${glyphAsset.url}`;
  const editableSegments = useMemo(() => scaleSegmentsAroundPoint(segments, curveScale, stageCenter), [curveScale, segments]);
  const targetSegments = useMemo(
    () => (curveClosed ? closeCurveSegments(editableSegments) : editableSegments),
    [curveClosed, editableSegments],
  );
  const pathData = useMemo(() => curvePathData(targetSegments), [targetSegments]);
  const candidates = useMemo(
    () =>
      buildPathCandidates({
        glyph,
        segments: targetSegments,
        startRatio,
        targetClosed: curveClosed,
        pathMode,
        glyphScale,
        tangentWeight,
        curvatureWeight,
        fitMode,
      }),
    [curvatureWeight, curveClosed, fitMode, glyph, glyphScale, pathMode, startRatio, tangentWeight, targetSegments],
  );

  const activeCandidate = candidates[0];
  const startSample = pointAtRatio(targetSegments, startRatio, curveClosed);
  const startNormal = normalize({ x: -startSample.tangent.y, y: startSample.tangent.x });
  const waitMs = waitDuration * 1000;
  const lerpMs = lerpDuration * 1000;
  const animationGlyphsToRender = animationGlyphItems.length
    ? animationGlyphItems
    : [{ id: 0, glyph, insertedAtMs: 0 }];
  const hasPlayableMotion = animationGlyphsToRender.some((item) => {
    const itemFrames = motionFrameCache[item.glyph] ?? (item.glyph === glyph ? motionFrames : []);

    return getMotionTotalMs(itemFrames, waitMs, lerpMs, animationInterpolation, splineStepRate) > 0;
  });
  const cachedGlyphCount = Object.keys(motionFrameCache).length;
  const computeProgressPercent = motionComputeProgress.total
    ? Math.round((motionComputeProgress.completed / motionComputeProgress.total) * 100)
    : 0;
  const rotationPathMode = candidateSelectionMode === "vibrate" ? vibrateRotationMode : "shortest";

  useEffect(() => {
    if (!isPlaying || !hasPlayableMotion) {
      return;
    }

    let animationId = 0;
    let previousTime = performance.now();

    const tick = (time: number) => {
      const delta = time - previousTime;
      previousTime = time;

      setPlayheadMs((current) => {
        return current + delta;
      });

      animationId = window.requestAnimationFrame(tick);
    };

    animationId = window.requestAnimationFrame(tick);

    return () => window.cancelAnimationFrame(animationId);
  }, [hasPlayableMotion, isPlaying]);

  useEffect(() => {
    if (activeView !== "animation") {
      return;
    }

    setMotionFrames(motionFrameCache[glyph] ?? []);
  }, [activeView, glyph, motionFrameCache]);

  useEffect(() => {
    if (activeView !== "animation") {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;

      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT"
      ) {
        return;
      }

      if (event.key === "Backspace") {
        event.preventDefault();
        setAnimationGlyphItems((items) => items.slice(0, -1));
        return;
      }

      if (event.key === "Escape") {
        event.preventDefault();
        setAnimationGlyphItems([]);
        return;
      }

      const nextGlyph = normalizeKeyboardGlyph(event.key);

      if (!nextGlyph) {
        return;
      }

      event.preventDefault();
      void appendAnimationGlyph(nextGlyph, playheadMs);
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeView, motionFrameCache, playheadMs]);

  function markDirty() {
    motionCacheGenerationRef.current += 1;
    setMotionFrames([]);
    setMotionFrameCache({});
    setMotionComputeProgress({
      completed: 0,
      total: builtInGlyphLetters.length,
      glyph: "",
    });
    setIsComputingMotion(false);
    setIsPlaying(false);
    resetProceduralClock();
  }

  function resetProceduralClock() {
    setPlayheadMs(0);
    setAnimationGlyphItems((items) => items.map((item) => ({ ...item, insertedAtMs: 0 })));
  }

  async function appendAnimationGlyph(targetGlyph: string, insertedAtMs: number) {
    const frames = await ensureMotionFramesForGlyph(targetGlyph);

    if (!frames) {
      return;
    }

    setAnimationGlyphItems((items) => [
      ...items,
      {
        id: Date.now() + items.length,
        glyph: targetGlyph,
        insertedAtMs,
      },
    ]);
    setMotionFrames(frames);
    setIsPlaying(true);
  }

  async function ensureMotionFramesForGlyph(targetGlyph: string): Promise<MotionKeyframe[] | null> {
    const cachedFrames = motionFrameCache[targetGlyph];

    if (cachedFrames) {
      setMotionFrames(cachedFrames);
      return cachedFrames;
    }

    const generation = motionCacheGenerationRef.current;
    setIsComputingMotion(true);
    setMotionComputeProgress({
      completed: 0,
      total: 1,
      glyph: targetGlyph,
    });
    await yieldToBrowser();

    const frames = buildMotionFramesForGlyph(targetGlyph);

    if (motionCacheGenerationRef.current !== generation) {
      return null;
    }

    setMotionFrameCache((cache) => ({
      ...cache,
      [targetGlyph]: frames,
    }));
    setMotionFrames(frames);
    setMotionComputeProgress({
      completed: 1,
      total: 1,
      glyph: targetGlyph,
    });
    setIsComputingMotion(false);

    return frames;
  }

  async function handleBatchGenerateFrames() {
    const generation = motionCacheGenerationRef.current;
    setIsPlaying(false);
    setIsComputingMotion(true);
    setMotionComputeProgress({
      completed: 0,
      total: builtInGlyphLetters.length,
      glyph: "",
    });

    const nextCache: MotionFrameCache = { ...motionFrameCache };

    for (const [index, letter] of builtInGlyphLetters.entries()) {
      if (motionCacheGenerationRef.current !== generation) {
        return;
      }

      setMotionComputeProgress({
        completed: index,
        total: builtInGlyphLetters.length,
        glyph: letter,
      });
      await yieldToBrowser();

      nextCache[letter] = nextCache[letter] ?? buildMotionFramesForGlyph(letter);

      if (motionCacheGenerationRef.current !== generation) {
        return;
      }

      setMotionFrameCache({ ...nextCache });
      setMotionComputeProgress({
        completed: index + 1,
        total: builtInGlyphLetters.length,
        glyph: letter,
      });
      await yieldToBrowser();
    }

    if (motionCacheGenerationRef.current !== generation) {
      return;
    }

    setMotionFrameCache(nextCache);
    setMotionFrames(nextCache[glyph] ?? []);
    setIsComputingMotion(false);
  }

  function updateCurve(nextSeed = seed, nextSegmentCount = segmentCount) {
    setSegments(generateRandomCurve(nextSeed, nextSegmentCount));
    markDirty();
  }

  function handleRandomGenerate() {
    const nextSeed = seed + 1;

    setSeed(nextSeed);
    updateCurve(nextSeed, segmentCount);
  }

  function updateStartRatio(nextRatio: number) {
    setStartRatio(nextRatio);
    markDirty();
  }

  function handleSegmentChange(event: ChangeEvent<HTMLSelectElement>) {
    const nextSegmentCount = Number(event.target.value) || initialSegments;
    setSegmentCount(nextSegmentCount);
    updateCurve(seed, nextSegmentCount);
  }

  async function handleTargetSvgImport(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const file = input.files?.[0];

    if (!file) {
      return;
    }

    try {
      const svgText = await file.text();
      const firstPathData = extractFirstSvgPathData(svgText);

      if (!firstPathData) {
        throw new Error("SVG内にpath要素が見つかりませんでした。");
      }

      const imported = parseSvgPathData(firstPathData);

      if (!imported.segments.length) {
        throw new Error("先頭pathから曲線を生成できませんでした。");
      }

      setSegments(fitSegmentsToStage(imported.segments));
      setCurveClosed(imported.closed);
      setCurveScale(initialCurveScale);
      setStartRatio(initialStartRatio);
      markDirty();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "SVGの読み込みに失敗しました。");
    } finally {
      input.value = "";
    }
  }

  function handleStagePointerDown(event: PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const point = {
      x: ((event.clientX - rect.left) / rect.width) * 960,
      y: ((event.clientY - rect.top) / rect.height) * 620,
    };
    updateStartRatio(nearestRatioToPoint(targetSegments, point, 240, curveClosed));
  }

  function handleCurvePointPointerDown(
    event: PointerEvent<SVGCircleElement>,
    segmentIndex: number,
    pointKey: CurvePointKey,
  ) {
    if (activeView !== "target") {
      return;
    }

    event.stopPropagation();
    event.currentTarget.ownerSVGElement?.setPointerCapture(event.pointerId);
    setDragHandle({ segmentIndex, pointKey });
    markDirty();
  }

  function handleStagePointerMove(event: PointerEvent<SVGSVGElement>) {
    if (activeView !== "target" || !dragHandle) {
      return;
    }

    const point = getStagePoint(event.currentTarget, event);
    setSegments((current) => moveCurvePoint(current, dragHandle, unscalePointAroundPoint(point, curveScale, stageCenter)));
  }

  function handleStagePointerUp(event: PointerEvent<SVGSVGElement>) {
    if (!dragHandle) {
      return;
    }

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    setDragHandle(null);
  }

  function buildMotionFramesForGlyph(targetGlyph: string) {
    return generateMotionFrames({
      glyph: targetGlyph,
      segments: targetSegments,
      startRatio,
      targetClosed: curveClosed,
      pathMode,
      glyphScale,
      tangentWeight,
      curvatureWeight,
      fitMode,
      frameLimit: motionFrameLimit,
      candidateSelectionMode,
      candidateScoreGap,
      candidateSeparation,
    });
  }

  return (
    <div className={`app-shell ${showGrid ? "" : "grid-off"}`}>
      <IconDefs />

      <main className="workspace">
        <aside className="panel controls-panel" aria-label="入力設定">
          {activeView === "target" ? (
            <>
              <section className="control-section">
                <SectionHead index={1} title="ターゲット曲線" />

                <label className="field">
                  <span>ベジェ数</span>
                  <select value={segmentCount} onChange={handleSegmentChange}>
                    <option value="2">2 segments</option>
                    <option value="3">3 segments</option>
                    <option value="4">4 segments</option>
                    <option value="5">5 segments</option>
                  </select>
                </label>

                <ToggleButton
                  label="曲線"
                  offLabel="開路"
                  onLabel="閉路"
                  checked={curveClosed}
                  onChange={(checked) => {
                    setCurveClosed(checked);
                    markDirty();
                  }}
                />

                <label className="range-field">
                  <span>経路スケール</span>
                  <output>{Math.round(curveScale * 100)}%</output>
                  <input
                    type="range"
                    min="0.35"
                    max="1.8"
                    step="0.05"
                    value={curveScale}
                    onChange={(event) => {
                      setCurveScale(Number(event.target.value));
                      markDirty();
                    }}
                  />
                </label>

                <button className="primary-button" type="button" onClick={handleRandomGenerate}>
                  <Icon name="random" />
                  ランダム生成
                </button>

                <label className="secondary-button file-button target-import-button">
                  <Icon name="upload" />
                  SVG読み込み
                  <input type="file" accept=".svg,image/svg+xml" onChange={handleTargetSvgImport} />
                </label>
              </section>
            </>
          ) : activeView === "fit" ? (
            <>
              <section className="control-section">
                <SectionHead index={1} title="文字パス" />

                <label className="field">
                  <span>対象文字</span>
                  <select
                    value={glyphText}
                    onChange={(event) => {
                      setGlyphText(event.target.value);
                      markDirty();
                    }}
                  >
                    {builtInGlyphLetters.map((letter) => (
                      <option key={letter} value={letter}>
                        {letter}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="field">
                  <span>パス単位</span>
                  <select
                    value={pathMode}
                    onChange={(event) => {
                      setPathMode(event.target.value as PathMode);
                      markDirty();
                    }}
                  >
                    <option value="glyph">Glyph outline</option>
                    <option value="contour">Contour group</option>
                    <option value="stroke">Stroke-like curve</option>
                  </select>
                </label>

                <label className="range-field">
                  <span>文字サイズ</span>
                  <output>{glyphSize}px</output>
                  <input
                    type="range"
                    min="4"
                    max="144"
                    step="1"
                    value={glyphSize}
                    onChange={(event) => {
                      setGlyphSize(Number(event.target.value));
                      markDirty();
                    }}
                  />
                </label>

                <div className="static-source">
                  <a className="secondary-button" href={glyphAsset.url} target="_blank" rel="noreferrer">
                    <Icon name="upload" />
                    {glyph}.svg
                  </a>
                  <span>{fileSummary}</span>
                </div>
              </section>

              <section className="control-section">
                <SectionHead index={2} title="照合設定" />

                <label className="range-field">
                  <span>開始点</span>
                  <output>{(startRatio * 100).toFixed(1)}%</output>
                  <input
                    type="range"
                    min="0"
                    max="1000"
                    value={Math.round(startRatio * 1000)}
                    onChange={(event) => updateStartRatio(Number(event.target.value) / 1000)}
                  />
                </label>

                <div className="segmented-control" role="tablist" aria-label="照合モード">
                  {[
                    ["balanced", "混合"],
                    ["tangent", "向き"],
                    ["curvature", "曲率"],
                  ].map(([mode, label]) => (
                    <button
                      key={mode}
                      className={`segment-option ${fitMode === mode ? "is-active" : ""}`}
                      type="button"
                      onClick={() => {
                        setFitMode(mode as FitMode);
                        markDirty();
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <label className="range-field">
                  <span>接線重み</span>
                  <output>{tangentWeight.toFixed(2)}</output>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    value={tangentWeight}
                    onChange={(event) => {
                      setTangentWeight(Number(event.target.value));
                      markDirty();
                    }}
                  />
                </label>

                <label className="range-field">
                  <span>曲率重み</span>
                  <output>{curvatureWeight.toFixed(2)}</output>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.01"
                    value={curvatureWeight}
                    onChange={(event) => {
                      setCurvatureWeight(Number(event.target.value));
                      markDirty();
                    }}
                  />
                </label>

              </section>
            </>
          ) : (
            <section className="control-section">
              <SectionHead index={1} title="アニメーション" />

              <label className="range-field">
                <span>待機時間</span>
                <output>{waitDuration.toFixed(2)}s</output>
                <input
                  type="range"
                  min="0"
                  max="2"
                  step="0.05"
                  value={waitDuration}
                  onChange={(event) => {
                    setWaitDuration(Number(event.target.value));
                    resetProceduralClock();
                    setIsPlaying(false);
                  }}
                />
              </label>

              <ToggleButton
                label="補完方式"
                offLabel="Lerp"
                onLabel="Spline"
                checked={animationInterpolation === "spline"}
                onChange={(checked) => {
                  setAnimationInterpolation(checked ? "spline" : "lerp");
                  resetProceduralClock();
                  setIsPlaying(false);
                }}
              />

              {animationInterpolation === "spline" ? (
                <label className="range-field">
                  <span>ステップ速度</span>
                  <output>{splineStepRate.toFixed(1)} step/s</output>
                  <input
                    type="range"
                    min="0.5"
                    max="16"
                    step="0.5"
                    value={splineStepRate}
                    onChange={(event) => {
                      setSplineStepRate(Number(event.target.value));
                      resetProceduralClock();
                      setIsPlaying(false);
                    }}
                  />
                </label>
              ) : (
                <label className="range-field">
                  <span>補間時間</span>
                  <output>{lerpDuration.toFixed(2)}s</output>
                  <input
                    type="range"
                    min="0.05"
                    max="2"
                    step="0.05"
                    value={lerpDuration}
                    onChange={(event) => {
                      setLerpDuration(Number(event.target.value));
                      resetProceduralClock();
                      setIsPlaying(false);
                    }}
                  />
                </label>
              )}

              <label className="range-field">
                <span>ステップ上限</span>
                <output>{motionFrameLimit}</output>
                <input
                  type="range"
                  min="100"
                  max="2000"
                  step="50"
                  value={motionFrameLimit}
                  onChange={(event) => {
                    setMotionFrameLimit(Number(event.target.value));
                    markDirty();
                  }}
                />
              </label>

              <ToggleButton
                label="候補選択"
                offLabel="Best"
                onLabel="Vibrate"
                checked={candidateSelectionMode === "vibrate"}
                onChange={(checked) => {
                  setCandidateSelectionMode(checked ? "vibrate" : "best");
                  markDirty();
                }}
              />

              {candidateSelectionMode === "vibrate" ? (
                <>
                  <label className="field">
                    <span>回転補完</span>
                    <select
                      value={vibrateRotationMode}
                      onChange={(event) => {
                        setVibrateRotationMode(event.target.value as RotationPathMode);
                        resetProceduralClock();
                        setIsPlaying(false);
                      }}
                    >
                      <option value="shortest">最短</option>
                      <option value="clockwise">右回り</option>
                      <option value="counterclockwise">左回り</option>
                      <option value="alternate">交互</option>
                    </select>
                  </label>

                  <label className="range-field">
                    <span>僅差判定</span>
                    <output>{candidateScoreGap.toFixed(2)}</output>
                    <input
                      type="range"
                      min="0.01"
                      max="0.15"
                      step="0.01"
                      value={candidateScoreGap}
                      onChange={(event) => {
                        setCandidateScoreGap(Number(event.target.value));
                        markDirty();
                      }}
                    />
                  </label>

                  <label className="range-field">
                    <span>分離判定</span>
                    <output>{Math.round(candidateSeparation * 100)}%</output>
                    <input
                      type="range"
                      min="0.1"
                      max="0.6"
                      step="0.05"
                      value={candidateSeparation}
                      onChange={(event) => {
                        setCandidateSeparation(Number(event.target.value));
                        markDirty();
                      }}
                    />
                  </label>
                </>
              ) : null}

              <ToggleButton
                label="表示"
                offLabel="編集"
                onLabel="プレビュー"
                checked={animationOutputPreview}
                onChange={setAnimationOutputPreview}
              />

              <button
                className="secondary-button"
                type="button"
                disabled={isComputingMotion || cachedGlyphCount === builtInGlyphLetters.length}
                onClick={() => {
                  void handleBatchGenerateFrames();
                }}
              >
                全glyph一括生成
              </button>

              <button
                className="primary-button"
                type="button"
                disabled={!hasPlayableMotion || isComputingMotion}
                onClick={() => setIsPlaying((value) => !value)}
              >
                {isPlaying ? "停止" : "再生"}
              </button>

              <div className="animation-log">
                <span>
                  {isComputingMotion
                    ? `glyphs: ${motionComputeProgress.completed}/${motionComputeProgress.total} ${motionComputeProgress.glyph}`
                    : `glyphs: ${cachedGlyphCount}/${builtInGlyphLetters.length}`}
                </span>
                <span>
                  {isComputingMotion
                    ? "frames: calculating..."
                    : motionFrames.length
                      ? `frames: ${motionFrames.length}`
                      : "frames: 0"}
                </span>
                <span>
                  input:{" "}
                  {animationGlyphItems.length ? animationGlyphItems.map((item) => item.glyph).join("") : "-"}
                </span>
              </div>
            </section>
          )}
        </aside>

        <section className="preview-panel" data-view={activeView} aria-label="プレビュー">
          <div className="preview-toolbar">
            <div className="view-tabs" role="tablist" aria-label="表示">
              {[
                ["target", "Target"],
                ["fit", "Fit"],
                ["animation", "Animation"],
              ].map(([view, label]) => (
                <button
                  key={view}
                  className={`view-tab ${activeView === view ? "is-active" : ""}`}
                  type="button"
                  onClick={() => setActiveView(view as ViewMode)}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              className="icon-button"
              type="button"
              title="グリッド"
              aria-label="グリッド"
              onClick={() => setShowGrid((value) => !value)}
            >
              <Icon name="grid" />
            </button>
          </div>

          {activeView === "animation" ? (
            <div
              className={`animation-view ${animationOutputPreview ? "is-output-preview" : ""}`}
              aria-label="アニメーションプレビュー"
            >
              {isComputingMotion ? (
                <div className="compute-modal" role="status" aria-live="polite">
                  <div>
                    <strong>Calculating frames</strong>
                    <span>
                      {motionComputeProgress.glyph
                        ? `${motionComputeProgress.glyph}: ${motionComputeProgress.completed}/${motionComputeProgress.total}`
                        : `0/${motionComputeProgress.total}`}
                    </span>
                    <div className="compute-progress" aria-hidden="true">
                      <i style={{ width: `${computeProgressPercent}%` }} />
                    </div>
                  </div>
                </div>
              ) : null}
              <div className="motion-stage">
                <svg viewBox="0 0 960 620" role="img" aria-label="アニメーションのプレビュー">
                  <path className="motion-target" d={pathData} />
                  {motionFrames.map((frame) => (
                    <circle
                      key={`motion-dot-${frame.index}`}
                      className="motion-key-dot"
                      cx={frame.anchorX}
                      cy={frame.anchorY}
                      r="4"
                    />
                  ))}
                  {animationGlyphsToRender.map((item) => {
                    const itemFrames = motionFrameCache[item.glyph] ?? (item.glyph === glyph ? motionFrames : []);
                    const itemTotalMs = getMotionTotalMs(
                      itemFrames,
                      waitMs,
                      lerpMs,
                      animationInterpolation,
                      splineStepRate,
                    );
                    const itemPlayheadMs = getItemPlayhead(playheadMs, item.insertedAtMs, itemTotalMs);
                    const itemPose = getMotionPose(
                      itemFrames,
                      itemPlayheadMs,
                      waitMs,
                      lerpMs,
                      animationInterpolation,
                      splineStepRate,
                      rotationPathMode,
                    );
                    const itemTransform = itemPose
                      ? { x: itemPose.x, y: itemPose.y, angle: itemPose.angle }
                      : (activeCandidate?.transform ?? { x: 0, y: 0, angle: 0 });
                    const itemGlyphAsset = getBuiltInGlyph(item.glyph);

                    return (
                      <g className="motion-glyph" key={`${item.id}-${item.glyph}`}>
                        <path d={itemGlyphAsset.pathData} transform={transformMatrix(itemTransform, glyphScale)} />
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>
          ) : (
            <div className="stage-frame">
              <svg
                id="preview-svg"
                viewBox="0 0 960 620"
                role="img"
                aria-label="曲線と文字パスのプレビュー"
                onPointerDown={activeView === "fit" ? handleStagePointerDown : undefined}
                onPointerMove={activeView === "target" ? handleStagePointerMove : undefined}
                onPointerUp={activeView === "target" ? handleStagePointerUp : undefined}
                onPointerCancel={activeView === "target" ? handleStagePointerUp : undefined}
              >
                <defs>
                  <pattern id="gridPattern" width="32" height="32" patternUnits="userSpaceOnUse">
                    <path d="M 32 0 L 0 0 0 32" />
                  </pattern>
                </defs>
                <rect className="grid-layer" width="960" height="620" fill="url(#gridPattern)" />
                <g className="control-net">
                  {editableSegments.map((segment, index) => (
                    <g key={`net-${index}`}>
                      <path
                        d={`M${segment.p0.x} ${segment.p0.y} L${segment.c1.x} ${segment.c1.y} M${segment.c2.x} ${segment.c2.y} L${segment.p1.x} ${segment.p1.y}`}
                      />
                      {index === 0 ? (
                        <circle
                          className="curve-anchor"
                          cx={segment.p0.x}
                          cy={segment.p0.y}
                          r="7"
                          onPointerDown={
                            activeView === "target"
                              ? (event) => handleCurvePointPointerDown(event, index, "p0")
                              : undefined
                          }
                        />
                      ) : null}
                      <circle
                        className="curve-anchor"
                        cx={segment.p1.x}
                        cy={segment.p1.y}
                        r="7"
                        onPointerDown={
                          activeView === "target"
                            ? (event) => handleCurvePointPointerDown(event, index, "p1")
                            : undefined
                        }
                      />
                      <circle
                        className="curve-control"
                        cx={segment.c1.x}
                        cy={segment.c1.y}
                        r="5"
                        onPointerDown={
                          activeView === "target"
                            ? (event) => handleCurvePointPointerDown(event, index, "c1")
                            : undefined
                        }
                      />
                      <circle
                        className="curve-control"
                        cx={segment.c2.x}
                        cy={segment.c2.y}
                        r="5"
                        onPointerDown={
                          activeView === "target"
                            ? (event) => handleCurvePointPointerDown(event, index, "c2")
                            : undefined
                        }
                      />
                    </g>
                  ))}
                </g>
                <path className="target-curve" d={pathData} />
                <g className="fit-guides">
                  {activeCandidate ? <path className="extension-path" d={activeCandidate.pathData} /> : null}
                  <line
                    className="start-normal"
                    x1={startSample.point.x - startNormal.x * 34}
                    y1={startSample.point.y - startNormal.y * 34}
                    x2={startSample.point.x + startNormal.x * 34}
                    y2={startSample.point.y + startNormal.y * 34}
                  />
                </g>
                <g className="start-marker">
                  <circle cx={startSample.point.x} cy={startSample.point.y} r="12" />
                  <circle cx={startSample.point.x} cy={startSample.point.y} r="4.2" />
                </g>
                <g className="glyph-output">
                  {activeCandidate ? (
                    <path d={glyphAsset.pathData} transform={transformMatrix(activeCandidate.transform, glyphScale)} />
                  ) : null}
                </g>
                <g className="axis-layer">
                  <path d="M80 560H880" />
                  <path d="M80 560V70" />
                </g>
              </svg>
            </div>
          )}
        </section>
      </main>

    </div>
  );
}

function SectionHead({ index, title }: { index: number; title: string }) {
  return (
    <div className="section-head">
      <span className="step-index">{index}</span>
      <h2>{title}</h2>
    </div>
  );
}

function ToggleButton({
  label,
  offLabel,
  onLabel,
  checked,
  onChange,
}: {
  label: string;
  offLabel: string;
  onLabel: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      className={`toggle-button ${checked ? "is-on" : ""}`}
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
    >
      <span>{label}</span>
      <strong>{checked ? onLabel : offLabel}</strong>
      <i aria-hidden="true" />
    </button>
  );
}

function Icon({ name }: { name: "random" | "upload" | "grid" }) {
  return (
    <svg aria-hidden="true">
      <use href={`#icon-${name}`} />
    </svg>
  );
}

function IconDefs() {
  return (
    <svg aria-hidden="true" className="icon-defs" focusable="false">
      <symbol id="icon-random" viewBox="0 0 24 24">
        <path d="M16 3h5v5" />
        <path d="M4 20 21 3" />
        <path d="M21 16v5h-5" />
        <path d="M15 15l6 6" />
        <path d="M4 4l5 5" />
      </symbol>
      <symbol id="icon-upload" viewBox="0 0 24 24">
        <path d="M12 16V4" />
        <path d="m7 9 5-5 5 5" />
        <path d="M5 20h14" />
      </symbol>
      <symbol id="icon-grid" viewBox="0 0 24 24">
        <path d="M4 4h16v16H4z" />
        <path d="M4 12h16" />
        <path d="M12 4v16" />
      </symbol>
    </svg>
  );
}

function generateMotionFrames({
  glyph,
  segments,
  startRatio,
  targetClosed,
  pathMode,
  glyphScale,
  tangentWeight,
  curvatureWeight,
  fitMode,
  frameLimit,
  candidateSelectionMode,
  candidateScoreGap,
  candidateSeparation,
}: {
  glyph: string;
  segments: CubicSegment[];
  startRatio: number;
  targetClosed: boolean;
  pathMode: PathMode;
  glyphScale: number;
  tangentWeight: number;
  curvatureWeight: number;
  fitMode: FitMode;
  frameLimit: number;
  candidateSelectionMode: CandidateSelectionMode;
  candidateScoreGap: number;
  candidateSeparation: number;
}): MotionKeyframe[] {
  const frames: MotionKeyframe[] = [];
  const initialRatio = targetClosed ? startRatio : clampValue(startRatio, 0, 1);
  const maxRatio = targetClosed ? initialRatio + 1 : 1;
  const safeFrameLimit = Math.max(1, Math.floor(frameLimit));
  let ratio = initialRatio;

  for (let index = 0; index < safeFrameLimit; index += 1) {
    const sample = pointAtRatio(segments, ratio, targetClosed);
    const candidates = buildPathCandidates({
      glyph,
      segments,
      startRatio: ratio,
      targetClosed,
      pathMode,
      glyphScale,
      tangentWeight,
      curvatureWeight,
      fitMode,
    });
    const candidate = selectMotionCandidate(
      candidates,
      index,
      candidateSelectionMode,
      candidateScoreGap,
      candidateSeparation,
    );

    if (!candidate) {
      break;
    }

    const nextRatio = candidate.endRatio;

    frames.push({
      index,
      startRatio: ratio,
      endRatio: nextRatio,
      candidateGlyphId: candidate.glyphId,
      candidateGlyphStartRatio: candidate.glyphStartRatio,
      candidateGlyphEndRatio: candidate.glyphEndRatio,
      anchorX: sample.point.x,
      anchorY: sample.point.y,
      x: candidate.transform.x,
      y: candidate.transform.y,
      angle: candidate.transform.angle,
      score: candidate.score,
      pathLength: candidate.length,
    });

    if (targetClosed) {
      if (nextRatio >= maxRatio - 0.0005 || nextRatio <= ratio + 0.0005) {
        break;
      }
    } else if (ratio >= 0.999 || nextRatio <= ratio + 0.0005) {
      break;
    }

    ratio = nextRatio;
  }

  if (targetClosed && frames.length > 1) {
    const first = frames[0];
    frames.push({
      ...first,
      index: frames.length,
      startRatio: maxRatio,
      endRatio: maxRatio,
    });
  }

  return frames;
}

function selectMotionCandidate(
  candidates: PathCandidate[],
  frameIndex: number,
  mode: CandidateSelectionMode,
  scoreGap: number,
  separation: number,
): PathCandidate | undefined {
  const best = candidates[0];
  const second = candidates[1];

  if (!best || mode === "best" || !second) {
    return best;
  }

  if (!isVibrationCandidatePair(best, second, scoreGap, separation)) {
    return best;
  }

  return frameIndex % 2 === 0 ? best : second;
}

function isVibrationCandidatePair(best: PathCandidate, second: PathCandidate, scoreGap: number, separation: number): boolean {
  const scoreDistance = Math.abs(best.score - second.score);

  return scoreDistance <= scoreGap && getCandidateGlyphSeparation(best, second) >= separation;
}

function getCandidateGlyphSeparation(a: PathCandidate, b: PathCandidate): number {
  if (a.glyphId !== b.glyphId) {
    return 1;
  }

  const aCenter = (a.glyphStartRatio + a.glyphEndRatio) / 2;
  const bCenter = (b.glyphStartRatio + b.glyphEndRatio) / 2;

  return Math.abs(aCenter - bCenter);
}

function getStagePoint<T extends SVGElement>(svg: SVGSVGElement, event: PointerEvent<T>): Point {
  const rect = svg.getBoundingClientRect();
  return {
    x: ((event.clientX - rect.left) / rect.width) * 960,
    y: ((event.clientY - rect.top) / rect.height) * 620,
  };
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

function moveCurvePoint(segments: CubicSegment[], handle: DragHandle, point: Point): CubicSegment[] {
  const segment = segments[handle.segmentIndex];

  if (!segment) {
    return segments;
  }

  const current = segment[handle.pointKey];
  const delta = {
    x: point.x - current.x,
    y: point.y - current.y,
  };
  const next = segments.map(cloneSegment);
  const target = next[handle.segmentIndex];

  if (!target) {
    return segments;
  }

  if (handle.pointKey === "c1" || handle.pointKey === "c2") {
    target[handle.pointKey] = point;
    return next;
  }

  if (handle.pointKey === "p0") {
    target.p0 = point;
    target.c1 = offsetPoint(target.c1, delta);

    const previous = next[handle.segmentIndex - 1];
    if (previous) {
      previous.p1 = point;
      previous.c2 = offsetPoint(previous.c2, delta);
    }

    return next;
  }

  target.p1 = point;
  target.c2 = offsetPoint(target.c2, delta);

  const following = next[handle.segmentIndex + 1];
  if (following) {
    following.p0 = point;
    following.c1 = offsetPoint(following.c1, delta);
  }

  return next;
}

function cloneSegment(segment: CubicSegment): CubicSegment {
  return {
    p0: { ...segment.p0 },
    c1: { ...segment.c1 },
    c2: { ...segment.c2 },
    p1: { ...segment.p1 },
  };
}

function scaleSegmentsAroundPoint(segments: CubicSegment[], scale: number, origin: Point): CubicSegment[] {
  return segments.map((segment) => ({
    p0: scalePointAroundPoint(segment.p0, scale, origin),
    c1: scalePointAroundPoint(segment.c1, scale, origin),
    c2: scalePointAroundPoint(segment.c2, scale, origin),
    p1: scalePointAroundPoint(segment.p1, scale, origin),
  }));
}

function scalePointAroundPoint(point: Point, scale: number, origin: Point): Point {
  return {
    x: origin.x + (point.x - origin.x) * scale,
    y: origin.y + (point.y - origin.y) * scale,
  };
}

function unscalePointAroundPoint(point: Point, scale: number, origin: Point): Point {
  const safeScale = scale || 1;

  return {
    x: origin.x + (point.x - origin.x) / safeScale,
    y: origin.y + (point.y - origin.y) / safeScale,
  };
}

function fitSegmentsToStage(segments: CubicSegment[]): CubicSegment[] {
  const bounds = getSegmentBounds(segments);
  const width = Math.max(1, bounds.maxX - bounds.minX);
  const height = Math.max(1, bounds.maxY - bounds.minY);
  const scale = Math.min((960 - 160) / width, (620 - 120) / height);
  const sourceCenter = {
    x: bounds.minX + width / 2,
    y: bounds.minY + height / 2,
  };

  return segments.map((segment) => ({
    p0: fitPointToStage(segment.p0, sourceCenter, scale),
    c1: fitPointToStage(segment.c1, sourceCenter, scale),
    c2: fitPointToStage(segment.c2, sourceCenter, scale),
    p1: fitPointToStage(segment.p1, sourceCenter, scale),
  }));
}

function fitPointToStage(point: Point, sourceCenter: Point, scale: number): Point {
  return {
    x: stageCenter.x + (point.x - sourceCenter.x) * scale,
    y: stageCenter.y + (point.y - sourceCenter.y) * scale,
  };
}

function getSegmentBounds(segments: CubicSegment[]): { minX: number; maxX: number; minY: number; maxY: number } {
  const points = segments.flatMap((segment) => [segment.p0, segment.c1, segment.c2, segment.p1]);

  if (!points.length) {
    return { minX: 0, maxX: 1, minY: 0, maxY: 1 };
  }

  return points.reduce(
    (bounds, point) => ({
      minX: Math.min(bounds.minX, point.x),
      maxX: Math.max(bounds.maxX, point.x),
      minY: Math.min(bounds.minY, point.y),
      maxY: Math.max(bounds.maxY, point.y),
    }),
    {
      minX: Number.POSITIVE_INFINITY,
      maxX: Number.NEGATIVE_INFINITY,
      minY: Number.POSITIVE_INFINITY,
      maxY: Number.NEGATIVE_INFINITY,
    },
  );
}

function offsetPoint(point: Point, delta: Point): Point {
  return {
    x: point.x + delta.x,
    y: point.y + delta.y,
  };
}

function getMotionTotalMs(
  frames: MotionKeyframe[],
  waitMs: number,
  lerpMs: number,
  interpolation: AnimationInterpolation,
  splineStepRate: number,
): number {
  if (frames.length < 2) {
    return 0;
  }

  const segmentMs = Math.max(1, lerpMs);

  if (interpolation === "spline") {
    return waitMs * (isClosedMotionLoop(frames) ? 1 : 2) + getSplineTravelDuration(frames, splineStepRate);
  }

  return (frames.length - 1) * (waitMs + segmentMs);
}

function getItemPlayhead(globalPlayheadMs: number, insertedAtMs: number, totalMs: number): number {
  const localTime = Math.max(0, globalPlayheadMs - insertedAtMs);

  if (totalMs <= 0) {
    return 0;
  }

  return localTime % totalMs;
}

function getMotionPose(
  frames: MotionKeyframe[],
  timeMs: number,
  waitMs: number,
  lerpMs: number,
  interpolation: AnimationInterpolation,
  splineStepRate: number,
  rotationPathMode: RotationPathMode,
): MotionPose | null {
  if (!frames.length) {
    return null;
  }

  if (frames.length === 1) {
    return frameToPose(frames[0], 0, "done");
  }

  if (interpolation === "spline") {
    return getSplineMotionPose(frames, timeMs, waitMs, splineStepRate, rotationPathMode);
  }

  const segmentDuration = waitMs + lerpMs;
  const totalMs = (frames.length - 1) * segmentDuration;
  const clampedTime = clampValue(timeMs, 0, totalMs);
  const segmentIndex = Math.min(frames.length - 2, Math.floor(clampedTime / segmentDuration));
  const segmentTime = clampedTime - segmentIndex * segmentDuration;
  const from = frames[segmentIndex];
  const to = frames[segmentIndex + 1];

  if (segmentTime <= waitMs) {
    return frameToPose(from, segmentIndex, "wait");
  }

  const progress = lerpMs <= 0 ? 1 : clampValue((segmentTime - waitMs) / lerpMs, 0, 1);
  const eased = smoothstep(progress);
  const angle = from.angle + getMotionAngleDelta(from, to, rotationPathMode, segmentIndex) * eased;

  return {
    x: lerp(from.x, to.x, eased),
    y: lerp(from.y, to.y, eased),
    angle,
    ratio: lerp(from.startRatio, to.startRatio, eased),
    segmentIndex,
    progress,
    phase: progress >= 1 && segmentIndex >= frames.length - 2 ? "done" : "lerp",
  };
}

function getSplineMotionPose(
  frames: MotionKeyframe[],
  timeMs: number,
  waitMs: number,
  splineStepRate: number,
  rotationPathMode: RotationPathMode,
): MotionPose {
  const durations = getSplineSegmentDurations(frames, splineStepRate);
  const travelDuration = durations.reduce((sum, duration) => sum + duration, 0);
  const closedLoop = isClosedMotionLoop(frames);
  const totalMs = waitMs * (closedLoop ? 1 : 2) + travelDuration;
  const clampedTime = clampValue(timeMs, 0, totalMs);

  if (clampedTime <= waitMs) {
    return frameToPose(frames[0], 0, "wait");
  }

  if (!closedLoop && clampedTime >= waitMs + travelDuration) {
    return frameToPose(frames[frames.length - 1], frames.length - 1, "done");
  }

  const travelTime = clampedTime - waitMs;
  let elapsed = 0;
  let segmentIndex = 0;

  for (let index = 0; index < durations.length; index += 1) {
    if (travelTime <= elapsed + durations[index]) {
      segmentIndex = index;
      break;
    }

    elapsed += durations[index];
  }

  const segmentDuration = durations[segmentIndex] || 1;
  const progress = clampValue((travelTime - elapsed) / segmentDuration, 0, 1);
  const previous = closedLoop && segmentIndex === 0 ? frames[frames.length - 2] : frames[Math.max(0, segmentIndex - 1)];
  const from = frames[segmentIndex];
  const to = frames[segmentIndex + 1];
  const next =
    closedLoop && segmentIndex >= frames.length - 2 ? frames[1] : frames[Math.min(frames.length - 1, segmentIndex + 2)];

  return {
    x: catmullRom(previous.x, from.x, to.x, next.x, progress),
    y: catmullRom(previous.y, from.y, to.y, next.y, progress),
    angle: splineMotionAngle(previous, from, to, next, progress, rotationPathMode, segmentIndex),
    ratio: clampValue(catmullRom(previous.startRatio, from.startRatio, to.startRatio, next.startRatio, progress), 0, 1),
    segmentIndex,
    progress,
    phase: "spline",
  };
}

function getSplineTravelDuration(frames: MotionKeyframe[], splineStepRate: number): number {
  return getSplineSegmentDurations(frames, splineStepRate).reduce((sum, duration) => sum + duration, 0);
}

function getSplineSegmentDurations(frames: MotionKeyframe[], splineStepRate: number): number[] {
  const stepRate = Math.max(0.1, splineStepRate);
  const stepDuration = 1000 / stepRate;

  return frames.slice(0, -1).map(() => stepDuration);
}

function isClosedMotionLoop(frames: MotionKeyframe[]): boolean {
  const first = frames[0];
  const last = frames[frames.length - 1];

  if (!first || !last || frames.length < 3) {
    return false;
  }

  return (
    Math.hypot(first.x - last.x, first.y - last.y) < 0.001 &&
    Math.abs(shortestAngleDelta(first.angle, last.angle)) < 0.001
  );
}

function frameToPose(frame: MotionKeyframe, segmentIndex: number, phase: MotionPose["phase"]): MotionPose {
  return {
    x: frame.x,
    y: frame.y,
    angle: frame.angle,
    ratio: frame.startRatio,
    segmentIndex,
    progress: 0,
    phase,
  };
}

function shortestAngleDelta(from: number, to: number): number {
  return ((((to - from + 180) % 360) + 360) % 360) - 180;
}

function getMotionAngleDelta(
  from: MotionKeyframe,
  to: MotionKeyframe,
  mode: RotationPathMode,
  segmentIndex: number,
): number {
  if (mode === "shortest" || isSameMotionCandidateWindow(from, to)) {
    return shortestAngleDelta(from.angle, to.angle);
  }

  return getAngleDelta(from.angle, to.angle, mode, segmentIndex);
}

function isSameMotionCandidateWindow(a: MotionKeyframe, b: MotionKeyframe): boolean {
  return (
    a.candidateGlyphId === b.candidateGlyphId &&
    Math.abs(a.candidateGlyphStartRatio - b.candidateGlyphStartRatio) < 0.0001 &&
    Math.abs(a.candidateGlyphEndRatio - b.candidateGlyphEndRatio) < 0.0001
  );
}

function getAngleDelta(from: number, to: number, mode: RotationPathMode, segmentIndex: number): number {
  const shortest = shortestAngleDelta(from, to);

  if (mode === "shortest") {
    return shortest;
  }

  if (mode === "clockwise") {
    return forceClockwiseDelta(shortest);
  }

  if (mode === "counterclockwise") {
    return forceCounterclockwiseDelta(shortest);
  }

  return segmentIndex % 2 === 0 ? forceClockwiseDelta(shortest) : forceCounterclockwiseDelta(shortest);
}

function forceClockwiseDelta(shortest: number): number {
  return shortest >= 0 ? shortest : shortest + 360;
}

function forceCounterclockwiseDelta(shortest: number): number {
  return shortest <= 0 ? shortest : shortest - 360;
}

function normalizeAngle(angle: number): number {
  return ((((angle + 180) % 360) + 360) % 360) - 180;
}

function angleNear(value: number, reference: number): number {
  return reference + shortestAngleDelta(reference, value);
}

function splineMotionAngle(
  previous: MotionKeyframe,
  from: MotionKeyframe,
  to: MotionKeyframe,
  next: MotionKeyframe,
  amount: number,
  mode: RotationPathMode,
  segmentIndex: number,
): number {
  if (mode !== "shortest" && !isSameMotionCandidateWindow(from, to)) {
    const previousDelta = getMotionAngleDelta(previous, from, mode, Math.max(0, segmentIndex - 1));
    const toDelta = getMotionAngleDelta(from, to, mode, segmentIndex);
    const nextDelta = getMotionAngleDelta(to, next, mode, segmentIndex + 1);
    const previousAngle = from.angle - previousDelta;
    const toAngle = from.angle + toDelta;
    const nextAngle = toAngle + nextDelta;

    return normalizeAngle(catmullRom(previousAngle, from.angle, toAngle, nextAngle, amount));
  }

  const previousAngle = angleNear(previous.angle, from.angle);
  const toAngle = angleNear(to.angle, from.angle);
  const nextAngle = angleNear(next.angle, toAngle);

  return normalizeAngle(catmullRom(previousAngle, from.angle, toAngle, nextAngle, amount));
}

function smoothstep(value: number): number {
  return value * value * (3 - 2 * value);
}

function lerp(from: number, to: number, amount: number): number {
  return from + (to - from) * amount;
}

function catmullRom(previous: number, from: number, to: number, next: number, amount: number): number {
  const t2 = amount * amount;
  const t3 = t2 * amount;

  return 0.5 * (2 * from + (to - previous) * amount + (2 * previous - 5 * from + 4 * to - next) * t2 + (-previous + 3 * from - 3 * to + next) * t3);
}

function clampValue(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function transformMatrix(transform: { x: number; y: number; angle: number }, scale = 1): string {
  const angle = (transform.angle * Math.PI) / 180;
  const cos = Math.cos(angle) * scale;
  const sin = Math.sin(angle) * scale;

  return `matrix(${formatMatrix(cos)} ${formatMatrix(sin)} ${formatMatrix(-sin)} ${formatMatrix(cos)} ${formatMatrix(transform.x)} ${formatMatrix(transform.y)})`;
}

function formatMatrix(value: number): string {
  return Number(value.toFixed(4)).toString();
}

function normalizeKeyboardGlyph(key: string): string | null {
  if (key.length !== 1) {
    return null;
  }

  const candidates = [key, key.toUpperCase(), key.toLowerCase()];
  return candidates.find((candidate) => builtInGlyphLetters.includes(candidate)) ?? null;
}
