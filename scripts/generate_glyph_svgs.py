#!/usr/bin/env python3
"""Generate static glyph SVGs and app data from a font file.

The app intentionally does not parse font files at runtime. This script is a
build-time helper: run it after choosing a font, commit the generated SVGs and
TypeScript data, and let the UI consume those static paths.
"""

from __future__ import annotations

import argparse
import json
import math
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, Sequence

try:
    from fontTools.pens.boundsPen import BoundsPen
    from fontTools.pens.recordingPen import RecordingPen
    from fontTools.ttLib import TTFont
except ModuleNotFoundError as error:
    raise SystemExit(
        "fontTools is required. Install it with:\n"
        "  python3 -m pip install fonttools\n"
        "Then rerun this script."
    ) from error


DEFAULT_FONT_CANDIDATES = [
    Path("/Users/kanata/Library/Fonts/NotoSansJP-Regular.otf"),
    Path("/Library/Fonts/NotoSans-Regular.ttf"),
    Path("/System/Library/Fonts/Supplemental/NotoSans-Regular.ttf"),
]
DEFAULT_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
DEFAULT_SIZE = 72.0


@dataclass(frozen=True)
class Point:
    x: float
    y: float


@dataclass(frozen=True)
class Segment:
    p0: Point
    c1: Point
    c2: Point
    p1: Point


@dataclass(frozen=True)
class Contour:
    segments: list[Segment]
    closed: bool


@dataclass(frozen=True)
class GlyphData:
    char: str
    svg_name: str
    path_data: str
    contours: list[Contour]
    bounds: tuple[float, float, float, float]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--font", type=Path, default=None, help="Path to a .ttf/.otf font file.")
    parser.add_argument("--chars", default=DEFAULT_CHARS, help="Characters to export.")
    parser.add_argument("--size", type=float, default=DEFAULT_SIZE, help="Cap-height target size in app units.")
    parser.add_argument("--svg-dir", type=Path, default=Path("public/glyphs/noto-sans"))
    parser.add_argument("--ts-out", type=Path, default=Path("lib/generatedGlyphs.ts"))
    args = parser.parse_args()

    font_path = args.font or find_default_font()
    if font_path is None:
        raise SystemExit("No Noto Sans font found. Pass one explicitly with --font /path/to/NotoSans-Regular.ttf")

    font = TTFont(font_path)
    glyph_set = font.getGlyphSet()
    cmap = font.getBestCmap() or {}
    scale = args.size / get_cap_height(font, args.chars)

    args.svg_dir.mkdir(parents=True, exist_ok=True)
    glyphs: list[GlyphData] = []
    missing: list[str] = []

    for char in unique_chars(args.chars):
        glyph_name = cmap.get(ord(char))
        if not glyph_name:
            missing.append(char)
            continue

        glyph = glyph_set[glyph_name]
        bounds_pen = BoundsPen(glyph_set)
        glyph.draw(bounds_pen)
        if bounds_pen.bounds is None:
            missing.append(char)
            continue

        glyph_data = convert_glyph(char, glyph, glyph_set, bounds_pen.bounds, scale)
        glyphs.append(glyph_data)
        write_svg(args.svg_dir / glyph_data.svg_name, glyph_data)

    if not glyphs:
        raise SystemExit("No glyphs were exported.")

    write_typescript(args.ts_out, font_path, glyphs)

    print(f"Font: {font_path}")
    print(f"SVGs: {args.svg_dir} ({len(glyphs)} files)")
    print(f"Data: {args.ts_out}")
    if missing:
        print(f"Missing: {''.join(missing)}")


def find_default_font() -> Path | None:
    return next((path for path in DEFAULT_FONT_CANDIDATES if path.exists()), None)


def unique_chars(chars: str) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for char in chars:
        if char not in seen:
            seen.add(char)
            result.append(char)
    return result


def get_cap_height(font: TTFont, chars: str) -> float:
    os2 = font.get("OS/2")
    cap_height = getattr(os2, "sCapHeight", 0) if os2 else 0
    if cap_height and cap_height > 0:
        return float(cap_height)

    glyph_set = font.getGlyphSet()
    cmap = font.getBestCmap() or {}
    heights: list[float] = []
    for char in chars:
        glyph_name = cmap.get(ord(char))
        if not glyph_name:
            continue
        pen = BoundsPen(glyph_set)
        glyph_set[glyph_name].draw(pen)
        if pen.bounds:
            _, y_min, _, y_max = pen.bounds
            heights.append(y_max - y_min)

    return max(heights or [1000.0])


def convert_glyph(
    char: str,
    glyph,
    glyph_set,
    bounds: tuple[float, float, float, float],
    scale: float,
) -> GlyphData:
    x_min, y_min, x_max, y_max = bounds
    center = Point((x_min + x_max) / 2.0, (y_min + y_max) / 2.0)
    recording = RecordingPen()
    glyph.draw(recording)

    contours: list[Contour] = []
    current_contour: list[Segment] = []
    current: Point | None = None
    contour_start: Point | None = None
    closed = False

    def transform(raw_point: Sequence[float]) -> Point:
        x, y = raw_point
        return Point((x - center.x) * scale, -(y - center.y) * scale)

    def finish_contour(force_close: bool = False) -> None:
        nonlocal current_contour, current, contour_start, closed
        if current_contour:
            contours.append(Contour(current_contour, force_close or closed))
        current_contour = []
        current = None
        contour_start = None
        closed = False

    for operator, operands in recording.value:
        if operator == "moveTo":
            finish_contour()
            point = transform(operands[0])
            current = point
            contour_start = point
        elif operator == "lineTo":
            if current is None:
                continue
            next_point = transform(operands[0])
            current_contour.append(line_to_cubic(current, next_point))
            current = next_point
        elif operator == "curveTo":
            if current is None:
                continue
            c1, c2, p1 = (transform(point) for point in operands)
            current_contour.append(Segment(current, c1, c2, p1))
            current = p1
        elif operator == "qCurveTo":
            if current is None:
                continue
            quadratic_segments, current = qcurve_to_cubics(current, [transform(point) for point in operands if point])
            current_contour.extend(quadratic_segments)
        elif operator == "closePath":
            if current is not None and contour_start is not None and distance(current, contour_start) > 0.001:
                current_contour.append(line_to_cubic(current, contour_start))
            closed = True
            finish_contour(force_close=True)
        elif operator == "endPath":
            finish_contour()

    finish_contour()

    path_data = contours_to_path_data(contours)
    bounds = transformed_bounds(contours)
    return GlyphData(char, svg_file_name(char), path_data, contours, bounds)


def qcurve_to_cubics(start: Point, points: list[Point]) -> tuple[list[Segment], Point]:
    if not points:
        return [], start
    if len(points) == 1:
        return [line_to_cubic(start, points[0])], points[0]

    segments: list[Segment] = []
    current = start
    off_curves = points[:-1]
    final_on_curve = points[-1]

    for index, off_curve in enumerate(off_curves):
        if index == len(off_curves) - 1:
            next_on_curve = final_on_curve
        else:
            next_on_curve = midpoint(off_curve, off_curves[index + 1])
        segments.append(quadratic_to_cubic(current, off_curve, next_on_curve))
        current = next_on_curve

    return segments, current


def quadratic_to_cubic(p0: Point, q: Point, p1: Point) -> Segment:
    return Segment(
        p0,
        Point(p0.x + (q.x - p0.x) * 2.0 / 3.0, p0.y + (q.y - p0.y) * 2.0 / 3.0),
        Point(p1.x + (q.x - p1.x) * 2.0 / 3.0, p1.y + (q.y - p1.y) * 2.0 / 3.0),
        p1,
    )


def line_to_cubic(p0: Point, p1: Point) -> Segment:
    return Segment(
        p0,
        Point(p0.x + (p1.x - p0.x) / 3.0, p0.y + (p1.y - p0.y) / 3.0),
        Point(p0.x + (p1.x - p0.x) * 2.0 / 3.0, p0.y + (p1.y - p0.y) * 2.0 / 3.0),
        p1,
    )


def midpoint(a: Point, b: Point) -> Point:
    return Point((a.x + b.x) / 2.0, (a.y + b.y) / 2.0)


def distance(a: Point, b: Point) -> float:
    return math.hypot(a.x - b.x, a.y - b.y)


def contours_to_path_data(contours: Iterable[Contour]) -> str:
    parts: list[str] = []
    for contour in contours:
        if not contour.segments:
            continue
        first = contour.segments[0]
        parts.append(f"M{fmt(first.p0.x)} {fmt(first.p0.y)}")
        for segment in contour.segments:
            parts.append(
                f"C{fmt(segment.c1.x)} {fmt(segment.c1.y)}, "
                f"{fmt(segment.c2.x)} {fmt(segment.c2.y)}, "
                f"{fmt(segment.p1.x)} {fmt(segment.p1.y)}"
            )
        if contour.closed:
            parts.append("Z")
    return " ".join(parts)


def transformed_bounds(contours: Iterable[Contour]) -> tuple[float, float, float, float]:
    points = [point for contour in contours for segment in contour.segments for point in (segment.p0, segment.c1, segment.c2, segment.p1)]
    if not points:
        return (-1, -1, 1, 1)
    return (
        min(point.x for point in points),
        min(point.y for point in points),
        max(point.x for point in points),
        max(point.y for point in points),
    )


def write_svg(path: Path, glyph: GlyphData) -> None:
    x_min, y_min, x_max, y_max = glyph.bounds
    margin = 8.0
    view_box = (
        fmt(x_min - margin),
        fmt(y_min - margin),
        fmt((x_max - x_min) + margin * 2),
        fmt((y_max - y_min) + margin * 2),
    )
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" '
        f'viewBox="{" ".join(view_box)}">\n'
        f"  <title>Noto Sans glyph {escape_xml(glyph.char)}</title>\n"
        f'  <path d="{glyph.path_data}" fill="black" fill-rule="nonzero" />\n'
        "</svg>\n"
    )
    path.write_text(svg, encoding="utf-8")


def write_typescript(path: Path, font_path: Path, glyphs: list[GlyphData]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = []
    for glyph in glyphs:
        contour_paths = [
            {
                "id": f"{glyph_id(glyph.char)}-contour-{index + 1}",
                "label": f"{glyph.char} contour {index + 1}",
                "mode": "contour",
                "segments": [segment_to_dict(segment) for segment in contour.segments],
            }
            for index, contour in enumerate(glyph.contours)
            if contour.segments
        ]
        glyph_paths = [{**entry, "mode": "glyph"} for entry in contour_paths]
        stroke_paths = [
            {
                "id": f"{glyph_id(glyph.char)}-stroke-{index + 1}",
                "label": f"{glyph.char} stroke {index + 1}",
                "mode": "stroke",
                "segments": [segment_to_dict(segment)],
            }
            for index, segment in enumerate(segment for contour in glyph.contours for segment in contour.segments)
        ]
        data.append(
            {
                "char": glyph.char,
                "label": glyph.char,
                "url": f"/glyphs/noto-sans/{glyph.svg_name}",
                "pathData": glyph.path_data,
                "paths": glyph_paths + contour_paths + stroke_paths,
            }
        )

    source = (
        'import type { CubicSegment, PathMode } from "@/lib/curve";\n\n'
        "export type BuiltInGlyphPath = {\n"
        "  id: string;\n"
        "  label: string;\n"
        "  mode: PathMode;\n"
        "  segments: CubicSegment[];\n"
        "};\n\n"
        "export type BuiltInGlyph = {\n"
        "  char: string;\n"
        "  label: string;\n"
        "  url: string;\n"
        "  pathData: string;\n"
        "  paths: BuiltInGlyphPath[];\n"
        "};\n\n"
        f"export const builtInGlyphSource = {json.dumps(str(font_path), ensure_ascii=False)};\n\n"
        f"export const builtInGlyphs: BuiltInGlyph[] = {json.dumps(data, ensure_ascii=False, separators=(',', ':'))};\n\n"
        "export const builtInGlyphLetters = builtInGlyphs.map((glyph) => glyph.char);\n\n"
        "const builtInGlyphMap = new Map(builtInGlyphs.map((glyph) => [glyph.char, glyph]));\n\n"
        "export function hasBuiltInGlyph(char: string): boolean {\n"
        "  return builtInGlyphMap.has(char);\n"
        "}\n\n"
        "export function getBuiltInGlyph(char: string): BuiltInGlyph {\n"
        '  return builtInGlyphMap.get(char) ?? builtInGlyphMap.get("S") ?? builtInGlyphs[0];\n'
        "}\n\n"
        "export function getBuiltInGlyphPathData(char: string): string {\n"
        "  return getBuiltInGlyph(char).pathData;\n"
        "}\n\n"
        "export function getBuiltInGlyphPaths(char: string, mode: PathMode): BuiltInGlyphPath[] {\n"
        "  return getBuiltInGlyph(char).paths.filter((path) => path.mode === mode);\n"
        "}\n"
    )
    path.write_text(source, encoding="utf-8")


def segment_to_dict(segment: Segment) -> dict[str, dict[str, float]]:
    return {
        "p0": point_to_dict(segment.p0),
        "c1": point_to_dict(segment.c1),
        "c2": point_to_dict(segment.c2),
        "p1": point_to_dict(segment.p1),
    }


def point_to_dict(point: Point) -> dict[str, float]:
    return {"x": round(point.x, 3), "y": round(point.y, 3)}


def svg_file_name(char: str) -> str:
    if char.isupper():
        return f"upper-{char}.svg"
    if char.islower():
        return f"lower-{char}.svg"
    return f"u-{ord(char):04x}.svg"


def glyph_id(char: str) -> str:
    return re.sub(r"[^a-zA-Z0-9_-]", "-", svg_file_name(char).removesuffix(".svg"))


def fmt(value: float) -> str:
    return f"{value:.3f}".rstrip("0").rstrip(".") or "0"


def escape_xml(value: str) -> str:
    return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


if __name__ == "__main__":
    main()
