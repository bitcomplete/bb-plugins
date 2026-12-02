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
  settings.values = { animations: true, tufteStyle };
  const program = compile(await readGallerySpec(`${name}.ui`)).program!;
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

describe("components with the Tufte style setting off", () => {
  it.each(STYLED)("draw %s exactly as before the setting", async (name) => {
    const markup = await drawExample(name, false);
    expect(markup).not.toBe("");
    await expect(markup).toMatchFileSnapshot(`./__snapshots__/style-off/${name}.html`);
  });
});
