// @vitest-environment jsdom
// The Tufte style setting beyond charts (Chart.test.tsx has those). Off,
// every component it touches must draw byte for byte what it drew before the
// setting reached it: the files under __snapshots__/style-off were written by
// the renderers as they were then, from each component's gallery examples.
// On, the components must actually shed the ink the setting promises.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import type * as PluginSdkApp from "@get-bb/plugin-sdk/app";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectLoads, compile, dataKey, evaluate, initialState, type LoadedData } from "../../core";
import { loadGalleryFile, readGallerySpec } from "../../data-source";
import { useBlockAnswerTarget, type AnswerTarget } from "../LiveUi";
import { RenderNodes } from "../render";
import { AnswersContext, UiRuntimeContext, type UiRuntime } from "../runtime";
import { ACCENT } from "../values";
import { MAX_SLOPE_WIDTH } from "./Slopegraph";
import { numberLike } from "./tufte";

const settings = vi.hoisted(() => ({ values: undefined as Record<string, unknown> | undefined }));
// BB draws icons and markdown; here each is an element naming what it would draw, in place.
vi.mock("@get-bb/plugin-sdk/app", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginSdkApp>()),
  experimental_Icon: ({ name }: { name: string }) => <i data-icon={name} />,
  Markdown: ({ content, className }: { content: string; className?: string }) => <p className={className}>{content}</p>,
  useSettings: () => ({ values: settings.values, isLoading: settings.values === undefined }),
  useComposers: () => [],
}));

/** The width measured components see; jsdom lays nothing out. */
const WIDTH = 560;

/** Gallery examples of the components the setting restyles, and of those it was checked against and left alone. */
const STYLED = [
  "Sparkline",
  "Table",
  "Metric",
  "Card",
  "Gauge",
  "Progress",
  "Badge",
  "Callout",
  "SegmentedBar",
  "SegmentedBar-status",
  "KeyValue",
  "List",
  "List-dots",
  "CalendarHeatmap",
  "CalendarHeatmap-short",
  "Chart-heatmap",
  "Treemap",
  "Treemap-du",
  "Treemap-esbuild",
  "Treemap-tree",
];

const runtime: UiRuntime = {
  setValue() {},
  run: async () => {},
  openFile: null,
  loadImage: null,
  holdHeight: () => () => {},
  readText: null,
  loadAudio: null,
  loadAsset: null,
  superseded: false,
  threadId: null,
  blockKey: null,
};
const GALLERY: AnswerTarget = { kind: "gallery" };
let blockKey = "";
function Block({ children }: { children: ReactNode }) {
  const answers = useBlockAnswerTarget(GALLERY, blockKey, false, () => 0);
  return <AnswersContext value={answers}>{children}</AnswersContext>;
}

let container: HTMLDivElement;
let root: Root;
let blocks = 0;
beforeEach(() => {
  blockKey = `tufteStyle.test:${++blocks}`;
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

/** Gallery example `name`, drawn whole with the setting `tufteStyle`, as markup. */
async function drawExample(name: string, tufteStyle: boolean): Promise<string> {
  return drawSpec(await readGallerySpec(`${name}.ui`), tufteStyle);
}

/** `spec`, drawn whole with the setting `tufteStyle`, as markup. */
async function drawSpec(spec: string, tufteStyle: boolean): Promise<string> {
  settings.values = { animations: true, tufteStyle };
  const program = compile(spec).program!;
  const data = new Map<string, LoadedData>();
  for (const request of collectLoads(program)) data.set(dataKey(request), await loadGalleryFile(request.path, request));
  const { roots } = evaluate(program, initialState(program, data), data);
  act(() =>
    root.render(
      <UiRuntimeContext value={runtime}>
        <Block>
          <RenderNodes nodes={roots} isolate />
        </Block>
      </UiRuntimeContext>,
    ),
  );
  const markup = container.innerHTML;
  act(() => root.render(null));
  return markup;
}

/** Metric calls as agents write them without trend or vs; they must draw as they did, in either style. */
const METRICS: Record<string, string> = {
  "metric-plain": `Metric("Requests", "18.2k")`,
  "metric-note-tone": `Metric("Errors", "0.02%", note: "vs 0.05% last week", tone: "good")`,
  "metric-strip": `Row([Metric("p50", "120 ms"), Metric("p95", "310 ms", tone: "warn"), Metric("p99", "1.2 s", note: "3 slow calls", tone: "bad")])`,
  "metric-sourced": `Metric("Revenue", "$1.2M", note: "Q3", source: "finance.csv")`,
};

describe("metrics written before trend and vs", () => {
  it.each(Object.entries(METRICS))("draw %s exactly as before, in either style", async (name, spec) => {
    await expect(await drawSpec(spec, false)).toMatchFileSnapshot(`./__snapshots__/metric/${name}-off.html`);
    await expect(await drawSpec(spec, true)).toMatchFileSnapshot(`./__snapshots__/metric/${name}-on.html`);
  });
});

describe("components with the Tufte style setting off", () => {
  it.each(STYLED)("draw %s exactly as before the setting", async (name) => {
    const markup = await drawExample(name, false);
    expect(markup).not.toBe("");
    await expect(markup).toMatchFileSnapshot(`./__snapshots__/style-off/${name}.html`);
  });
});

/** `markup` as a detached element, to query. */
function parse(markup: string): HTMLElement {
  const holder = document.createElement("div");
  holder.innerHTML = markup;
  return holder;
}

describe("numberLike", () => {
  // A column of numbers written as text must line its digits up like one of numbers.
  it("reads numbers written as text, with a sign, currency, thousands or a short unit", () => {
    for (const cell of [1204, "1,204", "18.2k", "−31%", "+50%", "$5", "210 ms", "6.8 GB", "~0 ms"]) {
      expect(numberLike(cell), String(cell)).toBe(true);
    }
  });

  it("leaves words and mixed text alone", () => {
    for (const cell of ["Free", "n/a", "$5/mo", "3 weeks", "v1.2.3", "", null, Number.NaN]) {
      expect(numberLike(cell), String(cell)).toBe(false);
    }
  });
});

describe("components with the Tufte style setting on", () => {
  it("right-align numbers written as text in tables, in tabular figures", async () => {
    // Sparkline.ui's p95 column holds "210 ms" and "43 ms".
    const cells = (markup: string) => [...parse(markup).querySelectorAll("td:last-child")].map((cell) => cell.className);
    expect(cells(await drawExample("Sparkline", false)).every((name) => !name.includes("text-right"))).toBe(true);
    expect(cells(await drawExample("Sparkline", true)).every((name) => name.includes("text-right tabular-nums"))).toBe(true);
  });

  // A pill's wash is ink that says nothing the word and its dot don't.
  it("draw badges without a pill, dotted only where the tone means something", async () => {
    const off = parse(await drawExample("Table", false));
    const on = parse(await drawExample("Table", true));
    expect(off.querySelectorAll("td .rounded-full").length).toBe(3);
    // Two good badges keep their dot; the neutral "n/a" loses it.
    expect(on.querySelectorAll("td .rounded-full").length).toBe(2);
    expect(on.querySelector('[class*="bg-success/12"]')).toBeNull();
  });

  it("draw a gauge as a bullet bar: no dial, the value and the range's ends as text", async () => {
    const off = parse(await drawExample("Gauge", false));
    const on = parse(await drawExample("Gauge", true));
    expect(off.querySelectorAll("svg").length).toBe(3);
    expect(on.querySelectorAll("svg").length).toBe(0);
    const meters = [...on.querySelectorAll('[role="meter"]')];
    expect(meters.map((meter) => meter.getAttribute("aria-valuenow"))).toEqual(["72", "6.8", "99.4"]);
    expect(meters[2]!.textContent).toBe("Uptime %99.490100");
  });

  it("draw progress as the same thin bar on a faint range", async () => {
    const on = parse(await drawExample("Progress", true));
    expect([...on.querySelectorAll('[role="progressbar"]')].map((bar) => bar.textContent)).toEqual([
      "Rows copied68%",
      "Tables verified3/12",
    ]);
    expect(on.querySelector(".rounded-full")).toBeNull();
  });

  // The icon and the wash only repeated the tone; a rule in its color says it once.
  it("draw callouts without a wash or an icon, the tone as a rule", async () => {
    const on = parse(await drawExample("Callout", true));
    expect(on.querySelector("[data-icon]")).toBeNull();
    expect(on.querySelector('[class*="bg-warning"]')).toBeNull();
    expect([...on.querySelectorAll('[role="note"]')].map((note) => note.className.match(/border-(warning|\[var)/)?.[1])).toEqual([
      "warning",
      "[var",
    ]);
  });

  it("shade untoned parts of one whole in one hue, and keep tones that mean something", async () => {
    const swatches = (markup: string) => [...parse(markup).querySelectorAll("li > span[aria-hidden]")].map((swatch) => (swatch as HTMLElement).style.background);
    const plain = swatches(await drawExample("SegmentedBar", true));
    expect(plain.slice(0, 3).every((color) => color.includes("--color-timeline-accent"))).toBe(true);
    expect(new Set(plain.slice(0, 3)).size).toBe(3);
    expect(swatches(await drawExample("SegmentedBar-status", true))).toEqual(swatches(await drawExample("SegmentedBar-status", false)));
  });

  it("draw list icons without a tile", async () => {
    expect(await drawExample("List", false)).toContain("bg-surface-recessed");
    const on = await drawExample("List", true);
    expect(on).not.toContain("bg-surface-recessed");
    expect(parse(on).querySelectorAll("[data-icon]").length).toBeGreaterThan(0);
  });

  it("title cards in plain type", async () => {
    expect(parse(await drawExample("Card", false)).querySelector("h3")!.className).toContain("text-[15px] font-semibold");
    expect(parse(await drawExample("Card", true)).querySelector("h3")!.className).toContain("text-sm font-medium");
  });

  // Success and warning hues mean good and bad everywhere else in a reply; in a treemap they only meant "another folder".
  it("draw every treemap group in one hue", async () => {
    expect(await drawExample("Treemap", false)).toContain("var(--success)");
    expect(await drawExample("Treemap", true)).not.toContain("var(--success)");
  });
});

describe("SmallMultiples", () => {
  /** Per panel: its name, its svg's height, the latest point's marker height, and what its axes say. */
  const panels = (markup: string) =>
    [...parse(markup).querySelectorAll(":scope > div > div > div.grid > div, :scope div.grid > div.flex")].map((panel) => ({
      name: panel.querySelector("span")?.textContent,
      height: panel.querySelector("svg")?.getAttribute("height"),
      last: Number([...panel.querySelectorAll("circle")].pop()?.getAttribute("cy")),
      yLabels: [...panel.querySelectorAll('text[text-anchor="end"]')].map((label) => label.textContent),
      xLabels: [...panel.querySelectorAll('text[text-anchor="middle"]')].map((label) => label.textContent),
    }));

  // The component's reason to exist: a 10 in one panel sits as low as a 10 in any other.
  it("draws every panel on one scale, so equal values sit at equal heights", async () => {
    const drawn = panels(await drawSpec(`SmallMultiples("line", ["a", "b", "c"], {small: [0, 5, 10], large: [0, 50, 100]})`, true));
    expect(drawn.map((panel) => panel.name)).toEqual(["small", "large"]);
    // 0..100 over a 72 px plot that starts 8 px down: 100 at 8, 10 at 72.8. Its own scale would put small's 10 at 8 too.
    expect(drawn[1]!.last).toBeCloseTo(8);
    expect(drawn[0]!.last).toBeCloseTo(72.8);
  });

  it("draws panels the same size, the y frame on the left column and x labels on the bottom row", async () => {
    const drawn = panels(await drawExample("SmallMultiples-bars", true));
    // sort: "total": Search 43, Payments 24, Platform 14, Mobile 11; two columns.
    expect(drawn.map((panel) => panel.name)).toEqual(["Search", "Payments", "Platform", "Mobile"]);
    expect(new Set(drawn.map((panel) => panel.height)).size).toBe(1);
    expect(drawn.map((panel) => panel.yLabels.length > 0)).toEqual([true, false, true, false]);
    expect(drawn.map((panel) => panel.xLabels.length > 0)).toEqual([false, false, true, true]);
  });

  it("is drawn in the Tufte style whatever the setting", async () => {
    // The Card around it follows the setting; the panels don't.
    const grid = async (tufteStyle: boolean) => parse(await drawExample("SmallMultiples", tufteStyle)).querySelector("div.grid")!.outerHTML;
    expect(await grid(false)).toBe(await grid(true));
  });
});

describe("Metric trend and vs", () => {
  it("draw a word-sized sparkline beside the value and the change in the tone it deserves", async () => {
    const metric = parse(await drawSpec(`Metric("p95", "420 ms", trend: [380, 400, 420], vs: {value: 380, label: "last week", better: "lower"})`, true));
    const spark = metric.querySelector("svg")!;
    expect([spark.getAttribute("width"), spark.getAttribute("height")]).toEqual(["80", "20"]);
    // The sparkline shares a line with the value, not a row of its own.
    expect(spark.parentElement!.textContent).toBe("420 ms");
    const delta = [...metric.querySelectorAll("span")].find((span) => span.textContent === "+11%")!;
    expect(delta.className).toContain("text-destructive");
    expect(delta.parentElement!.textContent).toBe("+11% vs last week");
  });

  it("are drawn with the Tufte style off too", async () => {
    expect(await drawSpec(`Metric("Orders", "18.2k", vs: {value: "14.1k", better: "higher"})`, false)).toContain("+29%");
  });

  it("that can't be read keep the metric and say why under it", async () => {
    const markup = await drawSpec(`Metric("Orders", "18.2k", vs: {value: "lots"})`, true);
    expect(markup).toContain("18.2k");
    expect(markup).toContain('Metric vs needs a number value to compare with (got "lots")');
  });
});

describe("Slopegraph", () => {
  /** Each end label's column (start-anchored on the right), height and text, and each line's stroke. */
  const read = (markup: string) => {
    const svg = parse(markup).querySelector("svg")!;
    const ends = [...svg.querySelectorAll("text[dominant-baseline=middle]")].map((text) => ({
      side: text.getAttribute("text-anchor") === "end" ? "left" : "right",
      y: Number(text.getAttribute("y")),
      text: text.textContent,
    }));
    const lines = [...svg.querySelectorAll("path")].map((path) => ({ stroke: path.getAttribute("stroke"), width: path.getAttribute("stroke-width") }));
    return { ends, lines };
  };

  // Close values must never put two names on top of each other, at either end.
  it("keeps the names at each end apart", async () => {
    const { ends } = read(await drawExample("Slopegraph-tones", true));
    for (const side of ["left", "right"]) {
      const heights = ends.filter((end) => end.side === side).map((end) => end.y).sort((a, b) => a - b);
      expect(heights).toHaveLength(6);
      heights.slice(1).forEach((height, index) => expect(height - heights[index]!).toBeGreaterThanOrEqual(15));
    }
  });

  it("names both ends with their values", async () => {
    const { ends } = read(await drawExample("Slopegraph", true));
    expect(ends.find((end) => end.side === "left" && end.text?.startsWith("web"))?.text).toBe("web 182s");
    expect(ends.find((end) => end.side === "right" && end.text?.startsWith("64"))?.text).toBe("64s web");
  });

  it("draws lines in ink with one accent: the largest change, or the toned items", async () => {
    const plain = read(await drawExample("Slopegraph", true)).lines;
    // Drawn ink first, accent last: web's 182 → 64.
    expect(plain.slice(0, -1).every((line) => line.stroke === "var(--muted-foreground)")).toBe(true);
    expect(plain[plain.length - 1]).toEqual({ stroke: ACCENT, width: "2" });
    const toned = read(await drawExample("Slopegraph-tones", true)).lines.map((line) => line.stroke);
    expect(toned.slice(-2).sort()).toEqual(["var(--destructive)", "var(--success)"]);
    expect(toned).not.toContain(ACCENT);
  });

  it("keeps values at the right end and names once when it is narrow", async () => {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 220 });
    const { ends } = read(await drawExample("Slopegraph", true));
    expect(ends.filter((end) => end.side === "right").map((end) => end.text)).toContain("64s");
  });
});

describe("Slopegraph width", () => {
  /** Where the two columns of points are. */
  const columns = (markup: string) => {
    const xs = [...parse(markup).querySelectorAll("svg circle")].map((circle) => Number(circle.getAttribute("cx")));
    return { left: Math.min(...xs), right: Math.max(...xs) };
  };

  // On a wide card the slopes would flatten until the changes no longer read.
  it("keeps its columns at most MAX_SLOPE_WIDTH apart however wide the card", async () => {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1400 });
    const { left, right } = columns(await drawExample("Slopegraph", true));
    expect(right - left).toBe(MAX_SLOPE_WIDTH);
    // Left-aligned with its labels, not stretched or floated to the far edge.
    expect(left).toBeLessThan(200);
  });
});
