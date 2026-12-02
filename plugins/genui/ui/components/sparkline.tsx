// A word-sized trend line (Sparkline), and the smooth line it shares with the
// line and area charts in Chart.tsx. Its own module so Metric (display.tsx)
// can draw one beside its value without importing every chart type.
import { ACCENT, finiteNumber, list, tone, type Props } from "../values";
import { ChartPath, DRAW, Marker, TONE_STROKE } from "./chartKit";
import { trendLabel } from "./chartMath";
import { SparkExtremes, useTufteStyle } from "./tufte";

type Point = readonly [number, number];

/**
 * Monotone cubic interpolation (Fritsch–Carlson): a smooth line that never
 * overshoots its data, so a peak drawn is a peak measured.
 */
export function smoothPath(points: readonly Point[]): string {
  if (points.length < 3) return points.map(([x, y], i) => `${i === 0 ? "M" : "L"}${x},${y}`).join(" ");
  const slopes = points.slice(1).map(([x, y], i) => (y - points[i]![1]) / (x - points[i]![0]));
  const tangents = points.map((_, i) => {
    if (i === 0) return slopes[0]!;
    if (i === points.length - 1) return slopes[i - 1]!;
    const before = slopes[i - 1]!;
    const after = slopes[i]!;
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  let d = `M${points[0]![0]},${points[0]![1]}`;
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1]!;
    const [x1, y1] = points[i]!;
    const third = (x1 - x0) / 3;
    d += ` C${x0 + third},${y0 + tangents[i - 1]! * third} ${x1 - third},${y1 - tangents[i]! * third} ${x1},${y1}`;
  }
  return d;
}

const SPARK_WIDTH = 80;
const SPARK_HEIGHT = 20;
/** Room for the stroke and the end dot inside the box. */
const SPARK_PAD = 2.5;

/** A word-sized trend line: the shape of `values`, the latest one dotted. */
export function Sparkline({ props }: { props: Props }) {
  const tufte = useTufteStyle();
  const values = list(props.values).flatMap((value) => {
    const number = finiteNumber(value);
    return number === null ? [] : [number];
  });
  if (values.length < 2) return null;
  // Tufte: a neutral sparkline is a word in ink; only its latest point takes the accent.
  const neutral = tufte && tone(props.tone) === "neutral";
  const color = neutral ? "var(--foreground)" : TONE_STROKE[tone(props.tone)];
  const high = Math.max(...values);
  const low = Math.min(...values);
  const x = (index: number) => SPARK_PAD + (index * (SPARK_WIDTH - SPARK_PAD * 2)) / (values.length - 1);
  const y = (value: number) =>
    high === low ? SPARK_HEIGHT / 2 : SPARK_PAD + ((high - value) / (high - low)) * (SPARK_HEIGHT - SPARK_PAD * 2);
  const points = values.map((value, index): Point => [x(index), y(value)]);
  const [lastX, lastY] = points[points.length - 1]!;
  return (
    <svg
      width={SPARK_WIDTH}
      height={SPARK_HEIGHT}
      viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`}
      role="img"
      aria-label={trendLabel(values)}
      className="inline-block shrink-0 overflow-visible align-middle"
    >
      <ChartPath
        d={smoothPath(points)}
        pathLength={1}
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        entrance={DRAW}
      />
      {tufte ? <SparkExtremes points={points} values={values} color={color} /> : null}
      <Marker cx={lastX} cy={lastY} r={2.25} fill={neutral ? ACCENT : color} />
    </svg>
  );
}
