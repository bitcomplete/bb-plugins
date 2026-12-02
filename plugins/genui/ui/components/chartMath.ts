// Pure chart arithmetic: stacking, pie slicing, rounding, scales and the
// geometry of the radial and grid charts. No DOM, so the numbers a chart
// draws are testable without rendering it.
import { formatNumber } from "../values";

/** One series' piece of a stacked column, in data units. */
export interface Segment {
  from: number;
  to: number;
  /** The outermost non-empty piece on its side of zero: the one with rounded corners. */
  outer: boolean;
}

/**
 * Diverging stack per label: positive values pile up from zero, negative ones
 * pile down from it, in series order. A missing value stays a gap (null) and
 * leaves the stack under the next series unchanged.
 */
export function stackSeries(series: readonly (readonly (number | null)[])[]): (Segment | null)[][] {
  const count = Math.max(0, ...series.map((values) => values.length));
  const stacked = series.map(() => Array.from<Segment | null>({ length: count }).fill(null));
  for (let index = 0; index < count; index++) {
    let up = 0;
    let down = 0;
    let lastUp: Segment | null = null;
    let lastDown: Segment | null = null;
    for (let seriesIndex = 0; seriesIndex < series.length; seriesIndex++) {
      const value = series[seriesIndex]![index] ?? null;
      if (value === null || !Number.isFinite(value)) continue;
      const segment: Segment =
        value >= 0 ? { from: up, to: (up += value), outer: false } : { from: down, to: (down += value), outer: false };
      stacked[seriesIndex]![index] = segment;
      if (value > 0) lastUp = segment;
      if (value < 0) lastDown = segment;
    }
    if (lastUp !== null) lastUp.outer = true;
    if (lastDown !== null) lastDown.outer = true;
  }
  return stacked;
}

export interface Slice {
  label: string;
  value: number;
  /** Position in the source data; -1 for the folded "Other" slice. */
  source: number;
}

/**
 * Pie slices in data order. Only positive finite values count; past `max`
 * slices the largest `max - 1` stay and the rest fold into a trailing "Other".
 */
export function pieSlices(labels: readonly string[], values: readonly (number | null)[], max = 8): Slice[] {
  const slices = values.flatMap((value, source) =>
    value !== null && Number.isFinite(value) && value > 0
      ? [{ label: labels[source] || `Item ${source + 1}`, value, source }]
      : [],
  );
  if (slices.length <= max) return slices;
  const kept = new Set(
    [...slices]
      .sort((a, b) => b.value - a.value || a.source - b.source)
      .slice(0, Math.max(0, max - 1))
      .map((slice) => slice.source),
  );
  const other = slices.reduce((sum, slice) => (kept.has(slice.source) ? sum : sum + slice.value), 0);
  return [...slices.filter((slice) => kept.has(slice.source)), { label: "Other", value: other, source: -1 }];
}

/**
 * Whole percentages of the total that always add up to 100 (largest
 * remainder): the shares that lost the most to rounding down get the spare points.
 */
export function percentages(values: readonly number[]): number[] {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (!(total > 0) || !Number.isFinite(total)) return values.map(() => 0);
  const exact = values.map((value) => (value / total) * 100);
  const whole = exact.map(Math.floor);
  const spare = 100 - whole.reduce((sum, value) => sum + value, 0);
  const order = exact
    .map((share, index) => ({ index, remainder: share - whole[index]! }))
    .sort((a, b) => b.remainder - a.remainder || values[b.index]! - values[a.index]! || a.index - b.index);
  for (let k = 0; k < spare; k++) whole[order[k % order.length]!.index]! += 1;
  return whole;
}

/** "Trend from 12 to 18, up 50%": what a sparkline shows, for screen readers. */
export function trendLabel(values: readonly number[]): string {
  if (values.length < 2) return "No trend";
  const first = values[0]!;
  const last = values[values.length - 1]!;
  const base = `Trend from ${formatNumber(first)} to ${formatNumber(last)}`;
  if (first === last) return `${base}, flat`;
  const direction = last > first ? "up" : "down";
  if (first === 0) return `${base}, ${direction}`;
  return `${base}, ${direction} ${formatNumber(Math.round(Math.abs((last - first) / first) * 100))}%`;
}

/** 1, 2, 2.5 or 5 × 10^k nearest above `value` (> 0): a step people can read. */
export function niceStep(value: number): number {
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const factor of [1, 2, 2.5, 5]) {
    if (factor * magnitude >= value) return factor * magnitude;
  }
  return 10 * magnitude;
}

/** An axis: readable bounds and the ticks between them, both ends included. */
export interface Scale {
  readonly min: number;
  readonly max: number;
  readonly ticks: readonly number[];
}

/**
 * A scale covering `low`..`high` in about `count` readable steps. `zero`
 * keeps zero in range (bars, radii); a single value gets one step around it.
 */
export function niceScale(low: number, high: number, count = 4, zero = false): Scale {
  const from = zero ? Math.min(low, 0) : low;
  const to = zero ? Math.max(high, 0) : high;
  const step = niceStep((to - from || Math.abs(to) || 1) / count);
  const min = Math.floor(from / step) * step;
  let max = Math.ceil(to / step) * step;
  if (max === min) max = min + step;
  const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) =>
    // Rounded, so 0.1-steps read 0.3 rather than 0.30000000000000004.
    Number((min + i * step).toPrecision(12)),
  );
  return { min: ticks[0]!, max: ticks[ticks.length - 1]!, ticks };
}

/** A count axis from zero to at least `max` in about four whole-number steps (never 2.5). */
export function countTicks(max: number): number[] {
  const nice = niceStep(Math.max(1, max) / 4);
  const step = Math.max(1, Number.isInteger(nice) ? nice : Math.floor(nice));
  const top = Math.max(step, Math.ceil(max / step) * step);
  return Array.from({ length: top / step + 1 }, (_, i) => i * step);
}

/**
 * The ticks of a range frame (Tufte): an axis drawn only from the data's
 * `low` to its `high`, so its length is itself a reading. Both ends are
 * ticks, at the data's own values, with at most `inner` round values between
 * them, none nearer than `minGap` (data units) to another tick. A range
 * shorter than `minGap` keeps only its high end, so two labels never sit on
 * top of each other; a flat one is one tick.
 */
export function rangeTicks(low: number, high: number, minGap = 0, inner = 2): number[] {
  if (!(high > low)) return [low];
  if (high - low < minGap) return [high];
  let step = niceStep((high - low) / (inner + 1));
  for (;;) {
    const between: number[] = [];
    for (let k = Math.ceil(low / step); k * step < high; k++) {
      const tick = Number((k * step).toPrecision(12));
      if (tick > low && tick < high && tick - low >= minGap && high - tick >= minGap) between.push(tick);
    }
    if (between.length <= inner) return [low, ...between, high];
    // Too many round values at this step: the next readable step up.
    step = niceStep(step * 1.01);
  }
}

/**
 * Where labels that want to sit at `targets` (positions along one axis) go so
 * that each is at least `gap` from the next and all stay within `min`..`max`:
 * names at the ends of lines that end close together. Labels keep their
 * order and move as little as they can: each run of labels pushed together
 * sits where its members' wishes average out. Null when they cannot all fit.
 */
export function spreadLabels(targets: readonly number[], gap: number, min: number, max: number): number[] | null {
  if ((targets.length - 1) * gap > max - min) return null;
  const order = targets.map((_, index) => index).sort((a, b) => targets[a]! - targets[b]! || a - b);
  /** `size` labels from `order[first]`, `gap` apart from `start`; `sum` adds up where each would put `start`. */
  interface Run {
    first: number;
    size: number;
    sum: number;
    start: number;
  }
  const place = (run: Run) => {
    run.start = Math.min(Math.max(run.sum / run.size, min), max - (run.size - 1) * gap);
  };
  const runs: Run[] = [];
  order.forEach((index, position) => {
    const run: Run = { first: position, size: 1, sum: targets[index]!, start: 0 };
    place(run);
    runs.push(run);
    // A run that reaches into the one before joins it, and the joined run settles again.
    for (let last = runs.length - 1; last > 0; last--) {
      const before = runs[last - 1]!;
      const after = runs[last]!;
      if (before.start + before.size * gap <= after.start) break;
      before.sum += after.sum - after.size * before.size * gap;
      before.size += after.size;
      runs.pop();
      place(before);
    }
  });
  const positions: number[] = Array.from({ length: targets.length }, () => 0);
  for (const run of runs) {
    for (let k = 0; k < run.size; k++) positions[order[run.first + k]!] = run.start + k * gap;
  }
  return positions;
}

/** A note's point, and how wide its text is. */
export interface NoteAnchor {
  readonly x: number;
  readonly y: number;
  readonly width: number;
}

/** Where a note's text is centred. */
export interface NotePlace {
  readonly x: number;
  readonly y: number;
}

/**
 * Where notes on a chart go: each `lift` above its point, moved up past any
 * data its text would sit on (`dataSpans`: the vertical extent, in pixels, of
 * each mark drawn between two x positions), and below its point when the top
 * is too near; centred on the point but kept within `left`..`right` (so
 * clear of names at the lines' ends). Notes whose texts would touch side by
 * side are moved apart up and down as one run (spreadLabels), `gap` apart,
 * within `top`..`bottom`. When a run can't fit, its last notes are left out
 * (null) until it does: notes never overlap.
 */
export function placeNotes(
  anchors: readonly NoteAnchor[],
  bounds: {
    left: number;
    right: number;
    top: number;
    bottom: number;
    lift: number;
    gap: number;
    dataSpans?: (from: number, to: number) => readonly (readonly [top: number, bottom: number])[];
  },
): (NotePlace | null)[] {
  const { left, right, top, bottom, lift, gap, dataSpans } = bounds;
  /** Half a note's text height, and the air it keeps from data. */
  const half = gap / 2 + 1;
  const xs = anchors.map(({ x, width }) =>
    width >= right - left ? (left + right) / 2 : Math.min(Math.max(x, left + width / 2), right - width / 2),
  );
  const wants = anchors.map(({ y, width }, index) => {
    let want = y - lift;
    const spans = dataSpans?.(xs[index]! - width / 2, xs[index]! + width / 2) ?? [];
    // Up past whatever the text would sit on, until it sits on nothing; each step only goes up, so it ends.
    for (let hit = spans.find(([from, to]) => from < want + half && to > want - half); hit !== undefined; ) {
      want = hit[0] - lift;
      hit = spans.find(([from, to]) => from < want + half && to > want - half);
    }
    return want < top ? y + lift : want;
  });
  // Runs of notes whose texts overlap side by side (with a little air), left to right.
  const order = anchors.map((_, index) => index).sort((a, b) => xs[a]! - xs[b]! || a - b);
  const runs: number[][] = [];
  let reach = Number.NEGATIVE_INFINITY;
  for (const index of order) {
    const half = anchors[index]!.width / 2;
    if (runs.length > 0 && xs[index]! - half < reach + 4) {
      runs[runs.length - 1]!.push(index);
      reach = Math.max(reach, xs[index]! + half);
    } else {
      runs.push([index]);
      reach = xs[index]! + half;
    }
  }
  const places: (NotePlace | null)[] = anchors.map(() => null);
  for (const run of runs) {
    // The notes given last give way first.
    const kept = [...run].sort((a, b) => a - b);
    for (;;) {
      const spread = spreadLabels(kept.map((index) => wants[index]!), gap, top, bottom);
      if (spread !== null) {
        kept.forEach((index, k) => (places[index] = { x: xs[index]!, y: spread[k]! }));
        break;
      }
      kept.pop();
    }
  }
  return places;
}

/** `9:30` or `09:30:15` as minutes since midnight; else null. */
function clockMinutes(label: string): number | null {
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(label.trim());
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]) + Number(match[3] ?? 0) / 60;
}

/** `2024`, `2024-05`, `2024-05-17` or an ISO date-time as a timestamp; else null. */
function dateValue(label: string): number | null {
  if (!/^\d{4}-\d{2}(-\d{2}([T ]\d{2}:\d{2}.*)?)?$/.test(label.trim())) return null;
  const time = Date.parse(label.trim());
  return Number.isFinite(time) ? time : null;
}

/**
 * Which x labels a range frame names, or null when the labels are categories
 * (they keep every label that fits). Labels are ordered values when every one
 * is a number, a date or a clock time and they rise from first to last; then
 * the first and the last are named, and at most `inner` between them: the
 * labels that are round numbers, or for dates and times evenly spaced ones,
 * fewer when that many would come nearer than `minSpacing` positions to a
 * neighbour. Ends nearer than that keep only the first.
 */
export function frameLabelIndices(labels: readonly string[], minSpacing = 1, inner = 2): number[] | null {
  if (labels.length < 2) return null;
  const parse = [numericValue, dateValue, clockMinutes].find((read) => labels.every((label) => read(label) !== null));
  if (parse === undefined) return null;
  const values = labels.map((label) => parse(label)!);
  if (values.some((value, index) => index > 0 && value <= values[index - 1]!)) return null;
  const last = labels.length - 1;
  if (last < minSpacing) return [0];
  const between = (count: number): number[] => {
    if (parse !== numericValue) return Array.from({ length: count }, (_, k) => Math.round((last * (k + 1)) / (count + 1)));
    // Round values only, and not hard against an end: 2019 … 2024 names 2022, not 2020.
    const round = rangeTicks(values[0]!, values[last]!, (values[last]! - values[0]!) / (count + 2), count).slice(1, -1);
    return round.map((tick) => values.indexOf(tick)).filter((index) => index > 0);
  };
  for (let count = inner; count > 0; count--) {
    const named = [0, ...between(count), last];
    if (named.every((index, k) => k === 0 || index - named[k - 1]! >= minSpacing)) return named;
  }
  return [0, last];
}

/** A number, or a string that is exactly one (`"2.5"`, `" 10 "`); else null. Scatter x values. */
export function numericValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  const number = Number(value.trim());
  return Number.isFinite(number) ? number : null;
}

/** A ratio as a readable percentage: whole from 10%, one decimal below, `<0.1%` for slivers. */
export function formatShare(ratio: number): string {
  if (!Number.isFinite(ratio)) return "—";
  const percent = ratio * 100;
  if (percent === 0) return "0%";
  if (Math.abs(percent) < 0.1) return "<0.1%";
  return `${formatNumber(Number(percent.toFixed(Math.abs(percent) < 10 ? 1 : 0)))}%`;
}

export interface ScatterPoint {
  /** Position of its series. */
  readonly series: number;
  /** Position in `labels` (and in its series' values). */
  readonly index: number;
  readonly x: number;
  readonly y: number;
}

/** Every pair with both an x and a y, ordered by x, then series: the order keys step through. */
export function scatterPoints(
  xs: readonly (number | null)[],
  series: readonly (readonly (number | null)[])[],
): ScatterPoint[] {
  const points: ScatterPoint[] = [];
  series.forEach((values, seriesIndex) => {
    xs.forEach((x, index) => {
      const y = values[index] ?? null;
      if (x !== null && y !== null && Number.isFinite(x) && Number.isFinite(y)) {
        points.push({ series: seriesIndex, index, x, y });
      }
    });
  });
  return points.sort((a, b) => a.x - b.x || a.series - b.series || a.index - b.index);
}

/** The point closest to (`x`, `y`) within `radius`, or null when none is that close. */
export function nearestPoint(
  points: readonly (readonly [number, number])[],
  x: number,
  y: number,
  radius: number,
): number | null {
  let best: number | null = null;
  let bestDistance = radius * radius;
  points.forEach(([px, py], index) => {
    const distance = (px - x) ** 2 + (py - y) ** 2;
    if (distance <= bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

/** Where `ratio` (0 centre, 1 rim) lies on spoke `axis` of `count`: the first straight up, then clockwise. */
export function radarPoint(
  cx: number,
  cy: number,
  radius: number,
  axis: number,
  count: number,
  ratio: number,
): readonly [number, number] {
  const angle = (axis / count) * Math.PI * 2;
  return [cx + radius * ratio * Math.sin(angle), cy - radius * ratio * Math.cos(angle)];
}

export interface FunnelStage {
  readonly label: string;
  readonly value: number;
  /** Bar width as a share of the widest stage, 0 to 1. */
  readonly width: number;
  /** value / first stage's value; null when the first is not positive. */
  readonly ofFirst: number | null;
  /** value / previous stage's value; null for the first stage or after a non-positive one. */
  readonly ofPrevious: number | null;
}

/** Stages with a number, in order; a stage whose value has not arrived yet is left out. */
export function funnelStages(labels: readonly string[], values: readonly (number | null)[]): FunnelStage[] {
  const present = values.flatMap((value, index) =>
    value !== null && Number.isFinite(value) ? [{ label: labels[index] || `Stage ${index + 1}`, value }] : [],
  );
  const widest = Math.max(0, ...present.map((stage) => stage.value));
  const first = present[0]?.value ?? 0;
  return present.map((stage, index) => {
    const previous = index === 0 ? 0 : present[index - 1]!.value;
    return {
      ...stage,
      width: widest > 0 ? Math.max(0, stage.value) / widest : 0,
      ofFirst: first > 0 ? stage.value / first : null,
      ofPrevious: index > 0 && previous > 0 ? stage.value / previous : null,
    };
  });
}

/** Lowest and highest finite value, or null when there is none. */
export function valueRange(values: readonly (number | null)[]): { min: number; max: number } | null {
  const numbers = values.filter((value): value is number => value !== null && Number.isFinite(value));
  return numbers.length === 0 ? null : { min: Math.min(...numbers), max: Math.max(...numbers) };
}

/** Where `value` sits between `min` and `max`, 0 to 1; a flat range reads as full. */
export function intensity(value: number, min: number, max: number): number {
  if (!(max > min)) return 1;
  return Math.min(1, Math.max(0, (value - min) / (max - min)));
}

/** A count's shade, GitHub-style: 0 for nothing (zero or below), else 1..`levels` by its share of `max`. */
export function heatLevel(value: number, max: number, levels = 4): number {
  if (!(value > 0) || !(max > 0)) return 0;
  return Math.min(levels, Math.max(1, Math.ceil((value / max) * levels)));
}

/** A point on the upper half circle: ratio 0 at the left end, 1 at the right, through the top. */
export function dialPoint(cx: number, cy: number, radius: number, ratio: number): readonly [number, number] {
  const angle = Math.PI * (1 - ratio);
  return [cx + radius * Math.cos(angle), cy - radius * Math.sin(angle)];
}

/**
 * The cell an arrow key moves to in a `rows` × `cols` grid (Home/End: the
 * row's ends), clamped at the edges; null for any other key.
 */
export function stepGrid(
  key: string,
  row: number,
  col: number,
  rows: number,
  cols: number,
): readonly [number, number] | null {
  const clamp = (value: number, size: number) => Math.min(size - 1, Math.max(0, value));
  switch (key) {
    case "ArrowLeft":
      return [row, clamp(col - 1, cols)];
    case "ArrowRight":
      return [row, clamp(col + 1, cols)];
    case "ArrowUp":
      return [clamp(row - 1, rows), col];
    case "ArrowDown":
      return [clamp(row + 1, rows), col];
    case "Home":
      return [row, 0];
    case "End":
      return [row, cols - 1];
    default:
      return null;
  }
}
