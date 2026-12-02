// What the Tufte components read, shared by their renderers, their markdown
// and check_ui: SmallMultiples' panels and their one scale, Slopegraph's
// rows, Metric's `trend` and `vs`, and Chart's `notes`. Each reader returns
// the shape the renderer draws or the error a reader of check_ui can act on.
// Agents learn these from the Tufte style section and ui_examples only; the
// renderer draws them whatever the setting (docs/architecture.md).

export type Read<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

const ok = <T>(value: T): Read<T> => ({ ok: true, value });
const fail = <T>(error: string): Read<T> => ({ ok: false, error });

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Field names a record has beyond `allowed`, for an error that names the typo. */
function unknownFields(record: Readonly<Record<string, unknown>>, allowed: readonly string[]): string[] {
  return Object.keys(record).filter((key) => key !== "kind" && !allowed.includes(key));
}

const NUMBER_TEXT = /^([+\-−~≈]?)[$€£¥]?(\d[\d,]*(?:\.\d+)?)\s?(%|[a-zA-Z]{1,3})?$/;
/** Suffixes that scale a number written as text; other letters are a unit. */
const SCALE: Readonly<Record<string, number>> = { k: 1e3, K: 1e3, M: 1e6, B: 1e9 };

/**
 * The number a cell reads as, or null: `1204`, `"1,204"`, `"18.2k"` (18200),
 * `"−31%"` (−31), `"$5"`, `"210 ms"` (210).
 */
export function readNumber(cell: unknown): number | null {
  if (typeof cell === "number") return Number.isFinite(cell) ? cell : null;
  if (typeof cell !== "string") return null;
  const match = NUMBER_TEXT.exec(cell.trim());
  if (match === null) return null;
  const magnitude = Number(match[2]!.replace(/,/g, "")) * (SCALE[match[3] ?? ""] ?? 1);
  return match[1] === "-" || match[1] === "−" ? -magnitude : magnitude;
}

/**
 * A cell that reads as a number (readNumber). Tufte style right-aligns such
 * columns in tabular figures, so their digits line up, as it already does
 * for cells that are numbers.
 */
export function numberLike(cell: unknown): boolean {
  return readNumber(cell) !== null;
}

/** Finite numbers of a list, nulls kept as gaps; null when it isn't a list. */
function numbers(value: unknown): (number | null)[] | null {
  if (!Array.isArray(value)) return null;
  return value.map((item) => (typeof item === "number" && Number.isFinite(item) ? item : null));
}

// ── SmallMultiples ───────────────────────────────────────────────────────

export const MULTIPLES_SORTS = ["total", "last"] as const;
export type MultiplesSort = (typeof MULTIPLES_SORTS)[number];
/** Past this many panels each is too small to read; a Table with a Sparkline per row holds more. */
export const MAX_PANELS = 24;

export interface Panel {
  readonly name: string;
  readonly values: readonly (number | null)[];
  /** The panel's tone, when the series was given as {values, tone}. */
  readonly tone: string | null;
}

export interface Multiples {
  /** Panels in the order they are drawn. */
  readonly panels: readonly Panel[];
  /** The one scale every panel is drawn on: the lowest and highest value of all of them. */
  readonly low: number;
  readonly high: number;
}

/** Sum of a panel's values, for sort: "total". */
function panelTotal(panel: Panel): number {
  return panel.values.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

/** A panel's latest value, for sort: "last"; a panel with none sorts last. */
function panelLast(panel: Panel): number {
  for (let index = panel.values.length - 1; index >= 0; index--) {
    const value = panel.values[index];
    if (value !== null && value !== undefined) return value;
  }
  return Number.NEGATIVE_INFINITY;
}

/**
 * Panels in `sort` order, largest first (as given without one; ties keep
 * their order).
 */
export function sortPanels(panels: readonly Panel[], sort: MultiplesSort | null): Panel[] {
  if (sort === null) return [...panels];
  const key = sort === "total" ? panelTotal : panelLast;
  return panels
    .map((panel, index) => ({ panel, index, key: key(panel) }))
    .sort((a, b) => b.key - a.key || a.index - b.index)
    .map(({ panel }) => panel);
}

/**
 * SmallMultiples' panels from its series (an object of name → numbers or
 * {values, tone}), sorted, with the one scale they all share: comparison
 * between panels is the point, so no panel gets its own.
 */
export function readSmallMultiples(series: unknown, sort: unknown): Read<Multiples> {
  if (!isRecord(series)) {
    return fail("SmallMultiples needs series as an object of panel name → numbers, e.g. {Lisbon: [14, 15, 17], Oslo: [-2, 0, 4]}");
  }
  const panels: Panel[] = [];
  for (const [name, entry] of Object.entries(series)) {
    const toned = isRecord(entry) && Array.isArray(entry.values);
    const values = numbers(toned ? entry.values : entry);
    if (values === null) return fail(`SmallMultiples panel "${name}" needs a list of numbers`);
    panels.push({ name, values, tone: toned && typeof entry.tone === "string" ? entry.tone : null });
  }
  if (panels.length < 2) return fail("SmallMultiples needs two or more panels; one series is a Chart");
  if (panels.length > MAX_PANELS) {
    return fail(`SmallMultiples draws up to ${MAX_PANELS} panels (got ${panels.length}); use a Table with a Sparkline per row`);
  }
  const all = panels.flatMap((panel) => panel.values.filter((value): value is number => value !== null));
  if (all.length === 0) return fail("SmallMultiples has no numbers to draw");
  const order = sort === undefined || sort === null ? null : (sort as MultiplesSort);
  return ok({ panels: sortPanels(panels, order), low: Math.min(...all), high: Math.max(...all) });
}

// ── Metric trend and vs ──────────────────────────────────────────────────

export type Better = "higher" | "lower";

export interface Comparison {
  /** `+12%`, `−0.7 pts`, `±0%`. */
  readonly delta: string;
  /** `vs last week`, or the compared value when it has no label: `vs 162`. */
  readonly against: string;
  /** good when the change goes the `better` way, bad when it doesn't, neutral without `better` or no change. */
  readonly tone: "good" | "bad" | "neutral";
}

/** A signed amount with a true minus sign: `+12`, `−3.4`. */
function signed(amount: number, digits: number): string {
  const text = Math.abs(amount).toFixed(digits).replace(/\.0+$/, "");
  return amount > 0 ? `+${text}` : amount < 0 ? `−${text}` : `±${text}`;
}

/**
 * What Metric's `vs` says: the change from the compared value (a prior value
 * or a target) to the metric's own, as a percentage (in points when the
 * value is itself a percentage), and whether that is good. `vs` is
 * {value, label?, better?: higher|lower} or the bare value. Null without one.
 */
export function readComparison(value: unknown, vs: unknown): Read<Comparison | null> {
  if (vs === undefined || vs === null) return ok(null);
  const fields = isRecord(vs) ? vs : { value: vs };
  const extra = unknownFields(fields, ["value", "label", "better"]);
  if (extra.length > 0) return fail(`Metric vs takes {value, label?, better?: higher|lower}, not ${extra.join(", ")}`);
  const current = readNumber(value);
  if (current === null) return fail(`Metric vs needs the metric's value to be a number (got "${String(value)}")`);
  const against = readNumber(fields.value);
  if (against === null) return fail(`Metric vs needs a number value to compare with (got ${JSON.stringify(fields.value ?? null)})`);
  const better = fields.better ?? null;
  if (better !== null && better !== "higher" && better !== "lower") return fail(`Metric vs better is "higher" or "lower" (got ${JSON.stringify(better)})`);
  const points = typeof value === "string" && value.trim().endsWith("%");
  let delta: string;
  if (points) {
    const change = current - against;
    delta = `${signed(change, Math.abs(change) < 10 ? 1 : 0)} pts`;
  } else if (against === 0) {
    delta = signed(current, 2);
  } else {
    const change = ((current - against) / Math.abs(against)) * 100;
    delta = `${signed(change, Math.abs(change) < 10 ? 1 : 0)}%`;
  }
  const label = typeof fields.label === "string" && fields.label.trim() !== "" ? fields.label.trim() : String(fields.value);
  const tone = better === null || current === against ? "neutral" : (current > against) === (better === "higher") ? "good" : "bad";
  return ok({ delta, against: `vs ${label}`, tone });
}

/** Metric's `trend`: two or more numbers for its Sparkline; null without one. */
export function readTrend(trend: unknown): Read<number[] | null> {
  if (trend === undefined || trend === null) return ok(null);
  const values = numbers(trend)?.filter((value): value is number => value !== null) ?? [];
  if (values.length < 2) return fail("Metric trend needs a list of two or more numbers");
  return ok(values);
}

// ── Chart notes ──────────────────────────────────────────────────────────

/** Notes are short: a word or a few, at the point they explain. */
export const MAX_NOTE_CHARS = 48;
export const MAX_NOTES = 8;
const NOTE_TYPES = ["line", "area", "bar"];

export interface ChartNote {
  /** Position along the labels. */
  readonly index: number;
  /** The series it points at; null for the top of whatever is drawn there. */
  readonly series: number | null;
  readonly text: string;
}

/**
 * Chart's `notes`: [{at, text, series?}]. `at` is a label (or, for a number
 * no label matches, a position from 0); `series` names one series of
 * several, else the note points at the highest mark there.
 */
export function readChartNotes(
  notes: unknown,
  type: string,
  labels: readonly string[],
  seriesNames: readonly string[],
  count: number,
): Read<ChartNote[]> {
  if (notes === undefined || notes === null) return ok([]);
  if (!NOTE_TYPES.includes(type)) return fail(`Chart notes work on line, area and bar charts, not ${type}`);
  if (!Array.isArray(notes)) return fail("Chart notes are a list of {at, text, series?}");
  if (notes.length > MAX_NOTES) return fail(`Chart takes up to ${MAX_NOTES} notes (got ${notes.length}); say the rest in prose`);
  const read: ChartNote[] = [];
  for (const note of notes) {
    if (!isRecord(note)) return fail("Chart notes are a list of {at, text, series?}");
    const extra = unknownFields(note, ["at", "text", "series"]);
    if (extra.length > 0) return fail(`a Chart note takes {at, text, series?}, not ${extra.join(", ")}`);
    const text = typeof note.text === "string" || typeof note.text === "number" ? String(note.text).trim() : "";
    if (text === "") return fail("each Chart note needs text");
    if (text.length > MAX_NOTE_CHARS) return fail(`Chart note "${text.slice(0, 20)}…" is over ${MAX_NOTE_CHARS} characters; keep notes to a few words`);
    const at = note.at;
    let index = typeof at === "string" || typeof at === "number" ? labels.indexOf(String(at)) : -1;
    if (index === -1 && typeof at === "number" && Number.isInteger(at) && at >= 0 && at < count) index = at;
    if (index === -1) return fail(`Chart note at ${JSON.stringify(at ?? null)}: not one of the labels`);
    let series: number | null = null;
    if (note.series !== undefined && note.series !== null) {
      series = seriesNames.indexOf(String(note.series));
      if (series === -1) return fail(`Chart note series ${JSON.stringify(note.series)}: not one of ${seriesNames.map((name) => `"${name}"`).join(", ")}`);
    } else if (seriesNames.length === 1) {
      series = 0;
    }
    read.push({ index, series, text });
  }
  return ok(read);
}

// ── Slopegraph ───────────────────────────────────────────────────────────

/** Past this many rows the names crowd both ends. */
export const MAX_SLOPES = 30;

export interface Slope {
  readonly name: string;
  readonly before: number;
  readonly after: number;
  readonly tone: string | null;
}

export interface Slopes {
  readonly items: readonly Slope[];
  /** The two column labels. */
  readonly labels: readonly [string, string];
  /** The item drawn in the accent when none has a tone: the largest change. */
  readonly largest: number | null;
}

/**
 * Slopegraph's items [{name, before, after, tone?}] and its two column
 * labels. With no tones given, the largest change (in the values' own
 * units) takes the accent.
 */
export function readSlopegraph(items: unknown, labels: unknown): Read<Slopes> {
  if (!Array.isArray(labels) || labels.length !== 2) return fail('Slopegraph needs two column labels, e.g. ["2023", "2024"]');
  if (!Array.isArray(items) || items.length === 0) return fail("Slopegraph needs items [{name, before, after}]");
  if (items.length > MAX_SLOPES) return fail(`Slopegraph draws up to ${MAX_SLOPES} items (got ${items.length}); use a Table`);
  const read: Slope[] = [];
  for (const item of items) {
    if (!isRecord(item)) return fail("Slopegraph items are {name, before, after, tone?}");
    const extra = unknownFields(item, ["name", "before", "after", "tone"]);
    if (extra.length > 0) return fail(`a Slopegraph item takes {name, before, after, tone?}, not ${extra.join(", ")}`);
    const name = item.name === undefined || item.name === null ? "" : String(item.name).trim();
    if (name === "") return fail("each Slopegraph item needs a name");
    const before = readNumber(item.before);
    const after = readNumber(item.after);
    if (before === null || after === null) return fail(`Slopegraph item "${name}" needs number before and after values`);
    read.push({ name, before, after, tone: typeof item.tone === "string" ? item.tone : null });
  }
  let largest: number | null = null;
  if (read.every((item) => item.tone === null)) {
    read.forEach((item, index) => {
      if (largest === null || Math.abs(item.after - item.before) > Math.abs(read[largest]!.after - read[largest]!.before)) largest = index;
    });
  }
  return ok({ items: read, labels: [String(labels[0]), String(labels[1])], largest });
}
