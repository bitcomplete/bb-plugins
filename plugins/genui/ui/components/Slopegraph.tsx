// A slopegraph (Tufte): items at two moments, or under two conditions, as
// lines from a left column to a right one on one shared scale, each end
// named with its value, so both the ranking and each change read at once.
// Names that would collide are moved apart (spreadLabels), each column on
// its own, with a hairline back to the point when one had to move. Lines are ink; the accent goes on the items given a tone, or,
// when none is, on the largest change. Drawn in the Tufte style whatever the
// setting: it is a Tufte component.
import { ACCENT, optionalText, tone, type Props } from "../values";
import { readSlopegraph } from "../../core/tufte";
import { clip, ChartPath, DRAW, formatValue, Marker, TONE_STROKE, useWidth } from "./chartKit";
import { spreadLabels } from "./chartMath";
import { ErrorLine } from "./display";

/** Advance of one character of the 11px end labels. */
const CHAR = 6.3;
/** Least distance between two names in a column, about a line of their text. */
const ROW_GAP = 15;
const HEAD = 22;
const PAD_BOTTOM = 8;
const MIN_PLOT_HEIGHT = 140;
/** Names longer than this are cut, so the slopes keep room. */
const MAX_NAME_CHARS = 22;
/** Below this many pixels between the columns, the right end shows values only. */
const MIN_SLOPE_WIDTH = 90;
/**
 * The most the columns are ever apart. A slope is read by its angle, and
 * angles are judged best near 45° (Cleveland's banking): on the shortest
 * plot (128 px between the highest and lowest value), 240 px keeps a change
 * across the whole range at 28° and half of it at 15°, and taller plots only
 * steepen them. A wide card would otherwise stretch the same changes towards
 * flat lines (at 600 px, 12° and 6°).
 */
export const MAX_SLOPE_WIDTH = 240;
/** From a point to its label; wide enough for a leader when the label had to move. */
const LABEL_GAP = 14;
/** A label moved further than this from its point gets a hairline to it. */
const MOVED = 3;

const INK = "var(--muted-foreground)";

export function Slopegraph({ props }: { props: Props }) {
  const [frame, width] = useWidth<HTMLDivElement>();
  const read = readSlopegraph(props.items, props.labels);
  if (!read.ok) return <ErrorLine message={read.error} />;
  const { items, labels, largest } = read.value;
  const unit = optionalText(props.unit);

  const all = items.flatMap((item) => [item.before, item.after]);
  const low = Math.min(...all);
  const high = Math.max(...all);
  const plotHeight = Math.max(MIN_PLOT_HEIGHT, (items.length - 1) * ROW_GAP + 12);
  const top = HEAD + 6;
  const bottom = top + plotHeight - 12;
  const height = HEAD + plotHeight + PAD_BOTTOM;
  const y = (value: number) => (high === low ? (top + bottom) / 2 : top + ((high - value) / (high - low)) * (bottom - top));

  const names = items.map((item) => clip(item.name, MAX_NAME_CHARS));
  const before = items.map((item) => formatValue(item.before, unit));
  const after = items.map((item) => formatValue(item.after, unit));
  const leftWidth = Math.max(...items.map((_, index) => names[index]!.length + 1 + before[index]!.length)) * CHAR;
  const fullRight = Math.max(...items.map((_, index) => after[index]!.length + 1 + names[index]!.length)) * CHAR;
  // Narrow: names once, on the left; the right end keeps its values.
  const named = width - leftWidth - fullRight - LABEL_GAP * 2 >= MIN_SLOPE_WIDTH;
  const rightWidth = named ? fullRight : Math.max(...after.map((value) => value.length)) * CHAR;
  const left = leftWidth + LABEL_GAP;
  // Left-aligned with its labels; never wider than MAX_SLOPE_WIDTH between the columns.
  const right = Math.min(left + MAX_SLOPE_WIDTH, Math.max(left + 40, width - rightWidth - LABEL_GAP));

  const leftAt = spreadLabels(items.map((item) => y(item.before)), ROW_GAP, top, bottom) ?? items.map((item) => y(item.before));
  const rightAt = spreadLabels(items.map((item) => y(item.after)), ROW_GAP, top, bottom) ?? items.map((item) => y(item.after));
  const color = (index: number) => {
    const given = items[index]!.tone;
    return given !== null ? TONE_STROKE[tone(given)] : index === largest ? ACCENT : INK;
  };
  const marked = (index: number) => items[index]!.tone !== null || index === largest;
  // Ink first, marked items on top of it.
  const order = items.map((_, index) => index).sort((a, b) => Number(marked(a)) - Number(marked(b)));
  const summary = items.map((item, index) => `${item.name} ${before[index]} to ${after[index]}`).join("; ");

  return (
    <div ref={frame} className="relative w-full min-w-0" style={{ height }}>
      {width === 0 ? null : (
        <svg width={width} height={height} role="img" aria-label={`${labels[0]} to ${labels[1]}: ${summary}`} className="block overflow-visible">
          <text x={left} y={12} textAnchor="end" className="fill-muted-foreground text-[11px] font-medium">
            {labels[0]}
          </text>
          <text x={right} y={12} className="fill-muted-foreground text-[11px] font-medium">
            {labels[1]}
          </text>
          {order.map((index) => {
            const item = items[index]!;
            const ink = color(index);
            const strong = marked(index);
            return (
              <g key={index}>
                <ChartPath
                  d={`M${left},${y(item.before)} L${right},${y(item.after)}`}
                  pathLength={1}
                  fill="none"
                  stroke={ink}
                  strokeWidth={strong ? 2 : 1.25}
                  strokeLinecap="round"
                  entrance={DRAW}
                />
                <Marker cx={left} cy={y(item.before)} r={2.25} fill={ink} />
                <Marker cx={right} cy={y(item.after)} r={2.25} fill={ink} />
                {Math.abs(leftAt[index]! - y(item.before)) > MOVED ? (
                  <line x1={left - 3} y1={y(item.before)} x2={left - LABEL_GAP + 3} y2={leftAt[index]} stroke={INK} strokeWidth={0.75} />
                ) : null}
                {Math.abs(rightAt[index]! - y(item.after)) > MOVED ? (
                  <line x1={right + 3} y1={y(item.after)} x2={right + LABEL_GAP - 3} y2={rightAt[index]} stroke={INK} strokeWidth={0.75} />
                ) : null}
                <text x={left - LABEL_GAP} y={leftAt[index]} textAnchor="end" dominantBaseline="middle" className="text-[11px]">
                  <tspan className={strong ? "fill-foreground font-medium" : "fill-muted-foreground"}>{names[index]}</tspan>
                  <tspan className="fill-foreground tabular-nums"> {before[index]}</tspan>
                </text>
                <text x={right + LABEL_GAP} y={rightAt[index]} dominantBaseline="middle" className="text-[11px]">
                  <tspan className="fill-foreground tabular-nums">{after[index]}</tspan>
                  {named ? <tspan className={strong ? "fill-foreground font-medium" : "fill-muted-foreground"}> {names[index]}</tspan> : null}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
}
