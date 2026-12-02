// The plugin's Tufte style setting, and what components draw with it on:
// less ink, after Edward Tufte. Line, area and bar charts get range frames
// instead of gridlines, several lines are named at their ends instead of in a
// legend, a pie becomes bars sorted by size, and one series is drawn in plain
// ink with one accent. Beyond charts, gauges and progress become bullet bars,
// and tables, badges, callouts, cards, lists, segmented bars and treemaps drop
// washes, tiles and hues that only decorated. The arithmetic (frame ticks,
// label spreading) lives in chartMath.ts; each component asks useTufteStyle()
// and branches only where the two styles differ, so with the setting off it
// draws exactly what it drew before the setting existed.
import type { HTMLAttributes } from "react";
import { useSettings } from "@get-bb/plugin-sdk/app";
import { ACCENT, type Tone } from "../values";
import type { STYLE_SETTINGS } from "../../server";
import { AXIS_TEXT, CHAR_WIDTH, formatValue, GROW_STAGGER_STEPS, Marker, NO_DATA, PALETTE, TONE_STROKE, type Series } from "./chartKit";
import { percentages, pieSlices, placeNotes, spreadLabels } from "./chartMath";
import type { ChartNote } from "../../core/tufte";
import { CHART_DRAW_MS, useEntrance, type Entrance } from "./motion";

const TUFTE_STYLE: keyof typeof STYLE_SETTINGS = "tufteStyle";
/**
 * The Tufte style setting turned off, as a component last read it. Kept in
 * localStorage too, like the Animations setting (motion.ts): BB answers
 * useSettings after the first blocks of a fresh page have mounted, and they
 * would draw in the style the user turned off, then jump.
 */
const TUFTE_OFF_STORAGE = "bb.genui.tufteStyleOff";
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
    // Storage unavailable: a fresh page draws in the Tufte style until BB answers.
  }
}

/** Whether to draw in the Tufte style: the setting, on unless the user turned it off. */
export function useTufteStyle(): boolean {
  const { values } = useSettings();
  if (values !== undefined) rememberTufteOff(values[TUFTE_STYLE] === false);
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

/** "Other" reads as the remainder: quieter than the bars it sums up (as in the donut). */
const OTHER_INK = "color-mix(in oklch, var(--muted-foreground) 28%, var(--background))";
/** Bars that a name and a number already tell apart need no color of their own. */
const BAR_INK = "color-mix(in oklch, var(--muted-foreground) 70%, var(--background))";

const GROW_RIGHT: Entrance = {
  keyframes: [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }],
  duration: CHART_DRAW_MS,
};

function ShareBar({ ratio, reserve, color, index }: { ratio: number; reserve: string; color: string; index: number }) {
  const ref = useEntrance<HTMLDivElement>({ ...GROW_RIGHT, delay: Math.min(index, GROW_STAGGER_STEPS) * 40 });
  return (
    <div
      ref={ref}
      aria-hidden
      className="h-2.5 shrink-0 rounded-[2px] transition-[width] duration-300 ease-out"
      // At least a sliver, so a share rounded to <1% still shows.
      style={{ width: `max(2px, calc((100% - ${reserve}) * ${ratio}))`, background: color, transformOrigin: "left" }}
    />
  );
}

/**
 * A pie as Tufte would have it: one bar per slice, largest first, each named
 * and given its share and value directly, since lengths along one baseline
 * compare far better than angles. The slices are the donut's (pieSlices:
 * past eight, the rest fold into "Other", which stays last).
 */
export function ShareBars({ labels, values, unit }: { labels: string[]; values: (number | null)[]; unit: string | null }) {
  const slices = pieSlices(labels, values);
  if (slices.length === 0) return NO_DATA;
  const shares = percentages(slices.map((slice) => slice.value));
  const rows = slices
    .map((slice, index) => ({ slice, share: shares[index] === 0 ? "<1%" : `${shares[index]}%`, value: formatValue(slice.value, unit) }))
    .sort(
      (a, b) =>
        Number(a.slice.source === -1) - Number(b.slice.source === -1) ||
        b.slice.value - a.slice.value ||
        a.slice.source - b.slice.source,
    );
  const largest = Math.max(...slices.map((slice) => slice.value));
  // A value in percent already is its share (unit "%" over 100): said once.
  const valued = rows.some((row) => row.value !== row.share);
  // Room after the longest bar for its share and value: their characters and the gaps around them.
  const reserve = `${Math.max(...rows.map((row) => row.share.length + (valued ? row.value.length : 0))) + 1}ch - 1rem`;
  return (
    <ul className="grid min-w-0 grid-cols-[minmax(0,max-content)_minmax(0,1fr)] items-center gap-x-3 text-xs">
      {rows.map(({ slice, share, value }, index) => (
        <li key={slice.source} className="col-span-2 grid grid-cols-subgrid items-center leading-6">
          <span className="max-w-[14rem] truncate text-muted-foreground">{slice.label}</span>
          <span className="flex min-w-0 items-center gap-2 whitespace-nowrap">
            <ShareBar
              ratio={slice.value / largest}
              reserve={reserve}
              color={slice.source === -1 ? OTHER_INK : BAR_INK}
              index={index}
            />
            <span className="font-medium tabular-nums text-foreground">{share}</span>
            {valued ? <span className="tabular-nums text-muted-foreground">{value}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * One series needs no color to tell it apart (Tufte: color only where it
 * encodes something), so an untoned single series is drawn in ink: the
 * foreground for a line or area, a muted ink for bars, which have more of it.
 * The same array when that does not apply, so the caller can tell.
 */
export function inkSingleSeries(series: Series[], type: "bar" | "line" | "area"): Series[] {
  if (series.length !== 1 || series[0]!.color !== PALETTE[0]) return series;
  return [{ ...series[0]!, color: type === "bar" ? BAR_INK : "var(--foreground)" }];
}

/**
 * A sparkline's lowest and highest points, as small open rings: the range
 * at a glance, without an axis. Left out where the latest point, which has
 * its own filled dot, is the extreme, and for a flat line. They fade in with
 * that dot, once the line has nearly reached them.
 */
export function SparkExtremes({
  points,
  values,
  color,
}: {
  points: readonly (readonly [number, number])[];
  values: readonly number[];
  color: string;
}) {
  const last = values.length - 1;
  const low = Math.min(...values);
  const high = Math.max(...values);
  if (low === high) return null;
  return [values.indexOf(low), values.indexOf(high)].map((index) =>
    index === last ? null : (
      <Marker
        key={index}
        cx={points[index]![0]}
        cy={points[index]![1]}
        r={1.75}
        fill="var(--background)"
        stroke={color}
        strokeWidth={1}
      />
    ),
  );
}

// ── Beyond charts ────────────────────────────────────────────────────────

/** Shared with core: the Tufte components read numbers written as text the same way. */
export { numberLike } from "../../core/tufte";

const BULLET_GROW: Entrance = {
  keyframes: [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }],
  duration: CHART_DRAW_MS,
};

/** Ink for one measured value: its tone's color where the tone means something, else the foreground. */
export function valueInk(toneName: Tone): string {
  return toneName === "neutral" ? "var(--foreground)" : TONE_STROKE[toneName];
}

/**
 * One value against its range, as a bullet bar (Stephen Few, after Tufte):
 * a thin bar of ink over a faint band that is the range, the value printed
 * beside the label, and the range's ends, when they say something, under the
 * band. Gauge and Progress draw this in the Tufte style, instead of a dial
 * and a track.
 */
export function BulletBar({
  ratio,
  color,
  label,
  readout,
  ends,
  meter,
}: {
  ratio: number;
  color: string;
  label: string | null;
  readout: string;
  ends: readonly [string, string] | null;
  /** The role and aria attributes of what is measured, on the outer element. */
  meter: HTMLAttributes<HTMLDivElement>;
}) {
  const fill = useEntrance<HTMLDivElement>(BULLET_GROW);
  return (
    <div {...meter} className="flex min-w-0 flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3 text-xs leading-4">
        <span className="truncate text-muted-foreground">{label}</span>
        <span className="shrink-0 font-medium tabular-nums text-foreground">{readout}</span>
      </div>
      <div aria-hidden className="relative h-2 w-full bg-muted">
        <div
          ref={fill}
          className="absolute inset-y-[2.5px] left-0 origin-left transition-[width] duration-500 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none"
          style={{ width: `${ratio * 100}%`, background: color }}
        />
      </div>
      {ends === null ? null : (
        <div aria-hidden className="flex justify-between text-[10.5px] leading-4 tabular-nums text-muted-foreground">
          <span>{ends[0]}</span>
          <span>{ends[1]}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Parts told apart only by position and their legend: shades of one hue,
 * darkest first, instead of a hue each (Tufte: no rainbow where nothing is
 * ranked or meant by the hue). `count` parts share the steps.
 */
export function oneHueShade(position: number, count: number): string {
  const step = count > 1 ? Math.min(22, 70 / (count - 1)) : 0;
  return `color-mix(in oklab, ${ACCENT} ${Math.round(100 - position * step)}%, var(--background))`;
}

// ── Notes on a chart ─────────────────────────────────────────────────────

/** How far above its point (or above the data it crosses) a note's text sits, and the least room between two notes. */
const NOTE_LIFT = 18;
const NOTE_GAP = 14;
/** Half a note's line of text. */
const NOTE_HALF = 7;

/** A note where it is drawn: its point, and its text's centre. */
export interface PlacedNote {
  readonly note: ChartNote;
  readonly point: { readonly x: number; readonly y: number };
  readonly place: { readonly x: number; readonly y: number };
}

/**
 * Where a chart's notes go, and how much room they need over the plot.
 * Each sits a line above its point, moved up past any data its text would
 * sit on (`dataSpans`: each mark's vertical extent between two x
 * positions), and placeNotes keeps notes inside left..right and apart. `headroom` is how far
 * the highest note reaches above the drawing's top: zero when every note
 * fits inside the plot, otherwise just the rows the stacked notes use.
 * `anchor` finds each note's point, or null where its series has no value.
 */
export function layoutNotes(
  notes: readonly ChartNote[],
  anchor: (note: ChartNote) => { x: number; y: number } | null,
  dataSpans: (from: number, to: number) => readonly (readonly [number, number])[],
  { left, right, bottom }: { left: number; right: number; bottom: number },
): { placed: PlacedNote[]; headroom: number } {
  const anchored = notes.flatMap((note) => {
    const point = anchor(note);
    return point === null ? [] : [{ note, point }];
  });
  const places = placeNotes(
    anchored.map(({ note, point }) => ({ x: point.x, y: point.y, width: note.text.length * CHAR_WIDTH + 4 })),
    // No top: a note goes above the data, and the chart makes the room.
    { left, right, top: Number.NEGATIVE_INFINITY, bottom: bottom - NOTE_HALF, lift: NOTE_LIFT, gap: NOTE_GAP, dataSpans },
  );
  const placed = anchored.flatMap(({ note, point }, index) => {
    const place = places[index];
    return place === null || place === undefined ? [] : [{ note, point, place }];
  });
  const highest = Math.min(...placed.map(({ place }) => place.y - NOTE_HALF));
  return { placed, headroom: placed.length === 0 ? 0 : Math.max(0, Math.ceil(1 - highest)) };
}

/**
 * Chart's notes, as layoutNotes placed them: each a few words near the point
 * it explains, joined to it by a hairline, with a dot on the point (Tufte:
 * annotate the data, not a caption beside it).
 */
export function ChartNotes({ placed }: { placed: readonly PlacedNote[] }) {
  return (
    <g>
      {placed.map(({ note, point, place }, index) => {
        const above = place.y < point.y;
        return (
          <g key={index}>
            <circle cx={point.x} cy={point.y} r={2} fill="var(--foreground)" />
            {Math.abs(place.y - point.y) > 9 ? (
              <line
                x1={point.x}
                y1={point.y + (above ? -3 : 3)}
                x2={place.x}
                y2={place.y + (above ? 6 : -6)}
                stroke="var(--muted-foreground)"
                strokeWidth={0.75}
              />
            ) : null}
            {/* A halo in the page's colour keeps a note legible where it crosses a bar or a line. */}
            <text
              x={place.x}
              y={place.y}
              textAnchor="middle"
              dominantBaseline="middle"
              stroke="var(--background)"
              strokeWidth={3}
              strokeLinejoin="round"
              paintOrder="stroke"
              className="fill-foreground text-[10.5px]"
            >
              {note.text}
            </text>
          </g>
        );
      })}
    </g>
  );
}
