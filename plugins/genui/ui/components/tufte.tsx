// The plugin's Tufte charts setting, and what charts draw with it on: less
// ink, after Edward Tufte. Line, area and bar charts get range frames instead
// of gridlines, several lines are named at their ends instead of in a legend,
// a pie becomes bars sorted by size, and one series is drawn in plain ink with
// one accent. The arithmetic (frame ticks, label spreading) lives in
// chartMath.ts; Chart.tsx asks useTufteCharts() and branches only where the
// two styles differ, so with the setting off it draws exactly what it drew
// before the setting existed.
import { useSettings } from "@get-bb/plugin-sdk/app";
import type { CHART_SETTINGS } from "../../server";
import { AXIS_TEXT, CHAR_WIDTH, type Series } from "./chartKit";
import { spreadLabels } from "./chartMath";

const TUFTE_CHARTS: keyof typeof CHART_SETTINGS = "tufteCharts";
/**
 * The Tufte charts setting turned off, as a chart last read it. Kept in
 * localStorage too, like the Animations setting (motion.ts): BB answers
 * useSettings after the first blocks of a fresh page have mounted, and they
 * would draw in the style the user turned off, then jump.
 */
const TUFTE_OFF_STORAGE = "bb.genui.tufteChartsOff";
let tufteOff = readTufteOff();

function readTufteOff(): boolean {
  try {
    return localStorage.getItem(TUFTE_OFF_STORAGE) !== null;
  } catch {
    return false;
  }
}

function rememberTufteOff(off: boolean): void {
  if (off === tufteOff) return;
  tufteOff = off;
  try {
    if (off) localStorage.setItem(TUFTE_OFF_STORAGE, "1");
    else localStorage.removeItem(TUFTE_OFF_STORAGE);
  } catch {
    // Storage unavailable: a fresh page draws Tufte charts until BB answers.
  }
}

/** Whether charts draw in the Tufte style: the setting, on unless the user turned it off. */
export function useTufteCharts(): boolean {
  const { values } = useSettings();
  if (values !== undefined) rememberTufteOff(values[TUFTE_CHARTS] === false);
  return !tufteOff;
}

/**
 * Range-frame tick labels: compact, but to three figures, since the frame's
 * ends are the data's own values (1.34K, not 1.3K).
 */
export const FRAME_FORMAT = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 });

/** Room left of the plot for the y frame: its offset from the plot, its ticks and the gap to their labels. */
export const FRAME_PAD = 14;
/** Least room between two frame labels, in pixels. */
export const FRAME_LABEL_GAP = 22;
/** How far a frame stands off the plot, so it never touches the data. */
const FRAME_OFFSET = 5;
const TICK_LENGTH = 3;
const FRAME_STROKE = { stroke: "var(--muted-foreground)", strokeOpacity: 0.5 } as const;

/**
 * The y range frame left of a plot starting at `left`: a line from the
 * first tick to the last, each tick marked and labeled.
 */
export function YRangeFrame({
  left,
  ticks,
  labels,
  y,
}: {
  left: number;
  ticks: readonly number[];
  labels: readonly string[];
  y: (value: number) => number;
}) {
  const x = left - FRAME_OFFSET;
  return (
    <g>
      <line x1={x} x2={x} y1={y(ticks[0]!)} y2={y(ticks[ticks.length - 1]!)} {...FRAME_STROKE} />
      {ticks.map((tick, index) => (
        <g key={tick}>
          <line x1={x - TICK_LENGTH} x2={x} y1={y(tick)} y2={y(tick)} {...FRAME_STROKE} />
          <text x={x - TICK_LENGTH - 3} y={y(tick)} textAnchor="end" dominantBaseline="middle" className={AXIS_TEXT}>
            {labels[index]}
          </text>
        </g>
      ))}
    </g>
  );
}

/** The x range frame under a plot ending at `bottom`: a line through the named labels' positions `xs`, each ticked. */
export function XRangeFrame({ bottom, xs }: { bottom: number; xs: readonly number[] }) {
  const y = bottom + FRAME_OFFSET;
  return (
    <g>
      <line x1={xs[0]} x2={xs[xs.length - 1]} y1={y} y2={y} {...FRAME_STROKE} />
      {xs.map((x) => (
        <line key={x} x1={x} x2={x} y1={y} y2={y + TICK_LENGTH} {...FRAME_STROKE} />
      ))}
    </g>
  );
}

/** What is left of a gridded scale: a faint line at zero, for marks that stand on it or cross it. */
export function ZeroLine({ x1, x2, y }: { x1: number; x2: number; y: number }) {
  return <line x1={x1} x2={x2} y1={y} y2={y} stroke="var(--border)" />;
}

/** Past this many lines a legend tells them apart: their names would crowd the right edge. */
const MAX_DIRECT_LABELS = 6;
/** Least distance between two names, about a line of their text. */
const DIRECT_LABEL_GAP = 13;
/** From a line's last point to its name, clear of the point's marker. */
const DIRECT_LABEL_OFFSET = 8;

/** A series' end: the position of its last value, and how high its name sits there. */
export interface SeriesEnd {
  readonly index: number;
  readonly y: number;
}

export interface DirectLabelLayout {
  /** Each series' name where it is drawn, or null for a series with nothing drawn. */
  readonly places: readonly (SeriesEnd | null)[];
  /** The room the names need right of a plot `room` wide (to the frame's right edge) with `count` positions. */
  padRight(room: number, count: number): number;
}

/**
 * Names for several lines or areas at their ends instead of a legend (Tufte:
 * label the data, not a key beside it), moved apart where ends are close
 * (spreadLabels). Null, for the legend, with one series, more than six, names
 * wider than a third of the chart, or too little height to set them apart.
 */
export function directLabels(
  ends: readonly (SeriesEnd | null)[],
  series: readonly Series[],
  width: number,
  plotTop: number,
  plotBottom: number,
): DirectLabelLayout | null {
  if (series.length < 2 || series.length > MAX_DIRECT_LABELS) return null;
  const nameWidth = Math.max(...series.map((entry) => entry.name.length)) * CHAR_WIDTH + DIRECT_LABEL_OFFSET;
  // Unmeasured (0), the names are assumed to fit, so the legend never flashes in and out.
  if (width > 0 && nameWidth > width / 3) return null;
  const drawn = ends.flatMap((end) => (end === null ? [] : [end.y]));
  const spread = spreadLabels(drawn, DIRECT_LABEL_GAP, plotTop, plotBottom);
  if (spread === null) return null;
  let next = 0;
  return {
    places: ends.map((end) => (end === null ? null : { index: end.index, y: spread[next++]! })),
    // The last position's centre is half a band in from the plot's edge; the names may use that half band.
    padRight: (room, count) => (nameWidth + 2 - room / (2 * count)) / (1 - 1 / (2 * count)),
  };
}

/** Each series' name at its end, in its color; `x` is a position's centre. */
export function DirectLabels({
  places,
  series,
  x,
}: {
  places: readonly (SeriesEnd | null)[];
  series: readonly Series[];
  x: (index: number) => number;
}) {
  return (
    <g>
      {places.map((place, seriesIndex) => {
        const entry = series[seriesIndex];
        if (place === null || entry === undefined) return null;
        return (
          <text
            key={entry.name}
            x={x(place.index) + DIRECT_LABEL_OFFSET}
            y={place.y}
            dominantBaseline="middle"
            fill={entry.color}
            className="text-[10.5px] font-medium"
          >
            {entry.name}
          </text>
        );
      })}
    </g>
  );
}
