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
import { AXIS_TEXT } from "./chartKit";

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
export const FRAME_LABEL_GAP = 14;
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
