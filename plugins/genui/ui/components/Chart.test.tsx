// @vitest-environment jsdom
// The Tufte style setting. Off, every chart must draw byte for byte what it
// drew before the setting existed: the files under __snapshots__/charts-off
// were written by the renderer as it was then, so any change that leaks past
// the setting fails here. On, the charts must actually shed the ink the
// setting promises.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type * as PluginSdkApp from "@get-bb/plugin-sdk/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectLoads, compile, dataKey, evaluate, initialState, type LoadedData } from "../../core";
import type { UiNode } from "../../core/types";
import { loadGalleryFile, readGallerySpec } from "../../data-source";
import { ACCENT } from "../values";
import { Chart, Sparkline } from "./Chart";
import { useTufteStyle } from "./tufte";

const settings = vi.hoisted(() => ({ values: undefined as Record<string, unknown> | undefined }));
vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginSdkApp>()),
  useSettings: () => ({ values: settings.values, isLoading: settings.values === undefined }),
}));

/** The width charts measure; jsdom lays nothing out. */
const WIDTH = 560;

/** The gallery's chart examples. */
const GALLERY = ["Chart", "Chart-area", "Chart-stacked", "Chart-pie", "Sparkline"];

/** Shapes the gallery lacks, so the untouched path is held for them too. */
const EXTRA: Record<string, string> = {
  "bar-single": `Chart("bar", ["Mon", "Tue", "Wed", "Thu", "Fri"], [12, -3, 18, 9, 22], unit: "ms")`,
  "bar-grouped": `Chart("bar", ["Q1", "Q2", "Q3"], {North: [40, 52, 61], South: [35, 30, 44]})`,
  "line-single": `Chart("line", ["2019", "2020", "2021", "2022", "2023", "2024"], [310, 290, 355, 402, 388, 451], unit: "$")`,
  "line-gaps": `Chart("line", ["a", "b", "c", "d", "e"], {One: [1, 2, null, 4, 5], Two: [2, 1, 3, null, 2], Three: [5, 4, 4, 3, 1]})`,
  "line-many": `Chart("line", ["1", "2", "3"], {A: [1, 2, 3], B: [2, 3, 4], C: [3, 4, 5], D: [4, 5, 6], E: [5, 6, 7], F: [6, 7, 8], G: [7, 8, 9]})`,
  "area-single": `Chart("area", ["Jan", "Feb", "Mar", "Apr"], [3, 7, 5, 9], unit: "GB")`,
  "area-overlaid": `Chart("area", ["Jan", "Feb", "Mar", "Apr"], {Reads: [3, 7, 5, 9], Writes: [1, 2, 4, 3]})`,
  "pie-other": `Chart("pie", ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"], [30, 22, 15, 9, 7, 6, 4, 3, 2, 2], unit: "%")`,
  "sparkline-neutral": `Sparkline([5, 3, 8, 2, 9, 4, 6])`,
  "sparkline-flat": `Sparkline([4, 4, 4], tone: "bad")`,
};

/** Every Chart and Sparkline node under `value`, in order. */
function chartNodes(value: unknown, found: UiNode[] = []): UiNode[] {
  if (Array.isArray(value)) value.forEach((item) => chartNodes(item, found));
  else if (typeof value === "object" && value !== null) {
    const node = value as Partial<UiNode>;
    if (node.kind === "node" && (node.type === "Chart" || node.type === "Sparkline")) found.push(node as UiNode);
    Object.values(node.props ?? {}).forEach((prop) => chartNodes(prop, found));
  }
  return found;
}

async function nodesOf(spec: string): Promise<UiNode[]> {
  const program = compile(spec).program!;
  const data = new Map<string, LoadedData>();
  for (const request of collectLoads(program)) data.set(dataKey(request), await loadGalleryFile(request.path, request));
  return chartNodes(evaluate(program, initialState(program, data), data).roots);
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  // jsdom has no Web Animations, which entrances play, and no layout.
  Object.defineProperty(Element.prototype, "animate", { configurable: true, value: () => ({ cancel() {} }) });
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => WIDTH });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  vi.unstubAllGlobals();
});

/** Each chart in `spec`, drawn alone with the setting `tufteStyle`, as markup. */
async function draw(spec: string, tufteStyle: boolean): Promise<string> {
  settings.values = { animations: true, tufteStyle };
  const drawn: string[] = [];
  for (const node of await nodesOf(spec)) {
    act(() => root.render(node.type === "Chart" ? <Chart props={node.props} /> : <Sparkline props={node.props} />));
    drawn.push(container.innerHTML);
    act(() => root.render(null));
  }
  return drawn.join("\n\n");
}

const CASES: [string, () => Promise<string>][] = [
  ...GALLERY.map((name): [string, () => Promise<string>] => [name, () => readGallerySpec(`${name}.ui`)]),
  ...Object.entries(EXTRA).map(([name, spec]): [string, () => Promise<string>] => [name, async () => spec]),
];

describe("charts with the Tufte style setting off", () => {
  it.each(CASES)("draw %s exactly as before the setting", async (name, spec) => {
    const markup = await draw(await spec(), false);
    expect(markup).not.toBe("");
    await expect(markup).toMatchFileSnapshot(`./__snapshots__/charts-off/${name}.html`);
  });
});

// Chart calls written before notes existed must draw as they did, in either style.
describe("charts with the Tufte style setting on, without notes", () => {
  it.each(CASES)("draw %s exactly as before notes", async (name, spec) => {
    await expect(await draw(await spec(), true)).toMatchFileSnapshot(`./__snapshots__/charts-on/${name}.html`);
  });
});

/** The text of every element `selector` matches in `markup`. */
function texts(markup: string, selector: string): string[] {
  const holder = document.createElement("div");
  holder.innerHTML = markup;
  return [...holder.querySelectorAll(selector)].map((element) => element.textContent ?? "");
}

describe("charts with the Tufte style setting on", () => {
  const spec = (name: string) => CASES.find(([found]) => found === name)![1]();

  // Gridlines are ink that never changes with the data; the frame's length is itself a reading.
  it("trade gridlines for a range frame from the data's low to its high", async () => {
    const off = await draw(await spec("Chart"), false);
    const on = await draw(await spec("Chart"), true);
    expect(off).toContain('stroke-dasharray="2 3"');
    expect(on).not.toContain("stroke-dasharray");
    // iOS starts at 310 and Web ends at 1,340: the frame names both, and round values between.
    expect(texts(on, 'text[text-anchor="end"]')).toEqual(["310", "1K", "1.34K"]);
  });

  it("keep zero in the frame of bars, which stand on it, and a faint line there", async () => {
    // North and South run 30 to 61, but every bar rises from zero: the frame does too.
    const grouped = texts(await draw(await spec("bar-grouped"), true), 'text[text-anchor="end"]');
    expect([grouped[0], grouped[grouped.length - 1]]).toEqual(["0", "61"]);
    // Bars on both sides of zero: the frame spans them, and zero keeps a faint line.
    const signed = await draw(await spec("bar-single"), true);
    const frame = texts(signed, 'text[text-anchor="end"]');
    expect([frame[0], frame[frame.length - 1]]).toEqual(["-3 ms", "22 ms"]);
    expect(signed).toContain('stroke="var(--border)"');
  });

  it("name only the ends and a round value of a numeric x axis; categories keep their labels", async () => {
    const years = texts(await draw(await spec("line-single"), true), 'text[text-anchor="middle"]');
    expect(years).toEqual(["2019", "2022", "2024"]);
    const days = texts(await draw(await spec("bar-single"), true), 'text[text-anchor="middle"]');
    expect(days).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri"]);
  });
});

describe("several lines with the Tufte style setting on", () => {
  const spec = (name: string) => CASES.find(([found]) => found === name)![1]();
  /** Names drawn inside the chart, beside the data. */
  const direct = (markup: string) => texts(markup, "svg text.font-medium");
  /** Names in a legend above the chart. */
  const legend = (markup: string) => texts(markup, "div.flex-wrap > span");

  // A legend makes the reader match swatches; a name at the line's end needs no lookup.
  it("are named at their ends instead of in a legend", async () => {
    expect(legend(await draw(await spec("Chart"), false))).toEqual(["Web", "iOS"]);
    const on = await draw(await spec("Chart"), true);
    expect(legend(on)).toEqual([]);
    expect(direct(on)).toEqual(["Web", "iOS"]);
    expect(direct(await draw(await spec("Chart-area"), true))).toEqual(["Images", "Logs"]);
  });

  it("keep the legend when names would crowd the right edge, and bars keep theirs", async () => {
    const many = await draw(await spec("line-many"), true);
    expect(direct(many)).toEqual([]);
    expect(legend(many)).toEqual(["A", "B", "C", "D", "E", "F", "G"]);
    expect(legend(await draw(await spec("bar-grouped"), true))).toEqual(["North", "South"]);
  });

  it("never set two names on top of each other", async () => {
    // All three end within a pixel of each other.
    const on = await draw(`Chart("line", ["a", "b", "c"], {Alpha: [10, 12, 14], Beta: [11, 13, 14.2], Gamma: [9, 11, 13.9]})`, true);
    const holder = document.createElement("div");
    holder.innerHTML = on;
    const heights = [...holder.querySelectorAll("svg text.font-medium")].map((name) => Number(name.getAttribute("y")));
    expect(heights).toHaveLength(3);
    const sorted = [...heights].sort((a, b) => a - b);
    sorted.slice(1).forEach((height, index) => expect(height - sorted[index]!).toBeGreaterThanOrEqual(13));
  });
});

describe("a pie with the Tufte style setting on", () => {
  const spec = (name: string) => CASES.find(([found]) => found === name)![1]();
  /** Each bar's row as read: name, share, value. */
  const rows = (markup: string) => texts(markup, "li");

  // Angles are hard to compare; lengths on one baseline are not.
  it("is drawn as bars sorted by size, each named with its share", async () => {
    const on = await draw(await spec("Chart-pie"), true);
    expect(on).not.toContain("<svg");
    expect(rows(on)).toEqual(["Coding48%20h", "Meetings29%12h", "Review14%6h", "Email9%4h"]);
  });

  it("keeps the donut's slices: past eight, the rest fold into Other, which stays last", async () => {
    const names = texts(await draw(await spec("pie-other"), true), "li > span:first-child");
    expect(names).toEqual(["a", "b", "c", "d", "e", "f", "g", "Other"]);
  });
});

describe("color with the Tufte style setting on", () => {
  const spec = (name: string) => CASES.find(([found]) => found === name)![1]();
  /** The colors the chart's lines are stroked with and its marks filled with. */
  const inks = (markup: string) => {
    const holder = document.createElement("div");
    holder.innerHTML = markup;
    return {
      strokes: [...holder.querySelectorAll('path[fill="none"]')].map((path) => path.getAttribute("stroke")),
      fills: [...holder.querySelectorAll("path:not([fill='none']), circle")].map((mark) => mark.getAttribute("fill")),
    };
  };

  // Color is for telling things apart; one series has nothing to tell apart, so it spends one accent at most.
  it("draws one series in ink, keeping the accent for its latest point", async () => {
    expect(inks(await draw(await spec("line-single"), false)).strokes).toEqual([ACCENT]);
    const line = inks(await draw(await spec("line-single"), true));
    expect(line.strokes).toEqual(["var(--foreground)"]);
    expect(line.fills).toEqual([ACCENT]);
    const bars = inks(await draw(await spec("bar-single"), true)).fills;
    expect(new Set(bars).size).toBe(1);
    expect(bars[0]).toContain("var(--muted-foreground)");
  });

  it("adds no color: several series and toned series keep theirs", async () => {
    expect(inks(await draw(await spec("Chart"), true)).strokes).toEqual(inks(await draw(await spec("Chart"), false)).strokes);
    const toned = `Chart("line", ["a", "b"], {Up: {values: [1, 2], tone: "good"}})`;
    expect(inks(await draw(toned, true)).strokes).toEqual(["var(--success)"]);
  });

  it("keeps sparklines word-sized: latest point dotted, lowest and highest ringed", async () => {
    const neutral = await draw(await spec("sparkline-neutral"), true);
    expect(neutral).toContain('width="80" height="20"');
    const { strokes, fills } = inks(neutral);
    expect(strokes).toEqual(["var(--foreground)"]);
    // The low (2) and the high (9) are open rings; the latest (6) is the one accent.
    expect(fills).toEqual(["var(--background)", "var(--background)", ACCENT]);
    // A toned sparkline keeps its tone; a flat one has no extremes to mark.
    expect(inks(await draw(await spec("Sparkline"), true)).strokes).toEqual(["var(--warning)", "var(--success)"]);
    expect(inks(await draw(await spec("sparkline-flat"), true)).fills).toEqual(["var(--destructive)"]);
  });
});

describe("the Tufte style setting", () => {
  function Probe() {
    return <p>{String(useTufteStyle())}</p>;
  }
  const read = (values: Record<string, unknown> | undefined) => {
    settings.values = values;
    act(() => root.render(<Probe />));
    return container.textContent;
  };

  // A fresh page draws before BB answers; it must draw in the style the user chose last time.
  it("is on by default and remembers being turned off until BB answers", () => {
    localStorage.clear();
    expect(read({ animations: true })).toBe("true");
    expect(read({ tufteStyle: false })).toBe("false");
    expect(localStorage.getItem("bb.genui.tufteStyleOff")).toBe("1");
    expect(read(undefined)).toBe("false");
    expect(read({ tufteStyle: true })).toBe("true");
    expect(localStorage.getItem("bb.genui.tufteStyleOff")).toBeNull();
  });
});

describe("notes on a chart", () => {
  /** Each note's and each direct label's text box, from where it is drawn. */
  const boxes = (markup: string, selector: string) => {
    const holder = document.createElement("div");
    holder.innerHTML = markup;
    return [...holder.querySelectorAll<SVGTextElement>(selector)].map((text) => {
      const width = (text.textContent ?? "").length * 6.2;
      const x = Number(text.getAttribute("x"));
      // Notes are centred on x; direct labels start at it.
      const left = text.getAttribute("text-anchor") === "middle" ? x - width / 2 : x;
      return { text: text.textContent, left, right: left + width, y: Number(text.getAttribute("y")) };
    });
  };
  const overlap = (a: { left: number; right: number; y: number }, b: { left: number; right: number; y: number }) =>
    a.left < b.right && b.left < a.right && Math.abs(a.y - b.y) < 12;

  // A note is for the reader at the point: on the chart, and never on top of another word.
  it("sit by their points, clear of each other and of the names at the lines' ends", async () => {
    for (const name of ["Chart-notes", "Chart-notes-crowded"]) {
      const markup = await draw(await readGallerySpec(`${name}.ui`), true);
      const notes = boxes(markup, 'text.fill-foreground[text-anchor="middle"]');
      const words = [...notes, ...boxes(markup, "svg text.font-medium")];
      expect(notes.length, name).toBeGreaterThanOrEqual(3);
      words.forEach((a, i) => words.slice(i + 1).forEach((b) => expect(overlap(a, b), `${name}: ${a.text} / ${b.text}`).toBe(false)));
    }
  });

  it("are drawn with the Tufte style off too", async () => {
    const markup = await draw(await readGallerySpec("Chart-notes.ui"), false);
    expect(boxes(markup, 'text.fill-foreground[text-anchor="middle"]').map((note) => note.text)).toEqual(["v2 launch", "3 h outage", "App Store feature"]);
  });

  it("that can't be placed leave the chart as it is and say why under it", async () => {
    const plain = await draw(`Chart("line", ["a", "b"], [1, 2])`, true);
    const wrong = await draw(`Chart("line", ["a", "b"], [1, 2], notes: [{at: "c", text: "x"}])`, true);
    expect(wrong).toContain(plain);
    expect(wrong).toContain('Chart note at "c": not one of the labels');
  });
});

describe("room for notes", () => {
  const svg = (markup: string) => {
    const holder = document.createElement("div");
    holder.innerHTML = markup;
    return holder.querySelector("svg")!;
  };

  // Empty room over the plot is ink-free but not free: it pushes the reply down for nothing.
  it("is none when every note fits inside the plot clear of the data", async () => {
    const plain = svg(await draw(`Chart("line", ["a", "b", "c", "d", "e"], [10, 2, 2, 2, 2])`, true));
    const noted = svg(await draw(`Chart("line", ["a", "b", "c", "d", "e"], [10, 2, 2, 2, 2], notes: [{at: "d", text: "flat"}])`, true));
    expect(noted.getAttribute("height")).toBe(plain.getAttribute("height"));
    expect(noted.getAttribute("viewBox")).toBeNull();
    expect(noted.textContent).toContain("flat");
  });

  it("is just the line a note on the highest mark needs", async () => {
    const plain = Number(svg(await draw(`Chart("bar", ["a", "b"], [5, 20])`, true)).getAttribute("height"));
    const noted = svg(await draw(`Chart("bar", ["a", "b"], [5, 20], notes: [{at: "b", text: "peak"}])`, true));
    const room = Number(noted.getAttribute("height")) - plain;
    expect(room).toBeGreaterThan(0);
    expect(room).toBeLessThanOrEqual(20);
    expect(noted.getAttribute("viewBox")).toBe(`0 ${-room} 560 ${plain + room}`);
  });
});
