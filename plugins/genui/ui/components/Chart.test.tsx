// @vitest-environment jsdom
// The Tufte charts setting. Off, every chart must draw byte for byte what it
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
import { Chart, Sparkline } from "./Chart";
import { useTufteCharts } from "./tufte";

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

/** Each chart in `spec`, drawn alone with the setting `tufteCharts`, as markup. */
async function draw(spec: string, tufteCharts: boolean): Promise<string> {
  settings.values = { animations: true, tufteCharts };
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

describe("charts with the Tufte charts setting off", () => {
  it.each(CASES)("draw %s exactly as before the setting", async (name, spec) => {
    const markup = await draw(await spec(), false);
    expect(markup).not.toBe("");
    await expect(markup).toMatchFileSnapshot(`./__snapshots__/charts-off/${name}.html`);
  });
});

describe("the Tufte charts setting", () => {
  function Probe() {
    return <p>{String(useTufteCharts())}</p>;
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
    expect(read({ tufteCharts: false })).toBe("false");
    expect(localStorage.getItem("bb.genui.tufteChartsOff")).toBe("1");
    expect(read(undefined)).toBe("false");
    expect(read({ tufteCharts: true })).toBe("true");
    expect(localStorage.getItem("bb.genui.tufteChartsOff")).toBeNull();
  });
});
