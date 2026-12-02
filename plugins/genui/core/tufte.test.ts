import { describe, expect, it } from "vitest";
import { checkSpec } from "../fallback";
import type { LoadedData } from "./index";
import { specToMarkdown } from "./index";
import { readChartNotes, readComparison, readNumber, readSlopegraph, readSmallMultiples, readTrend } from "./tufte";

const noFiles = async (): Promise<LoadedData> => ({ ok: false, error: "unused" });

/** check_ui's verdict on `spec`: ok, and the lines it asks to fix. */
async function check(spec: string): Promise<{ ok: boolean; fix: string }> {
  const { ok, report } = await checkSpec(spec, noFiles);
  return { ok, fix: report.split("\n\nText version")[0]! };
}

describe("readNumber", () => {
  // Agents write numbers as text with units; a comparison must read them as the reader does.
  it("reads numbers written as text, scaling k, M and B", () => {
    expect(["1,204", "18.2k", "−31%", "+50%", "$5", "210 ms", "1.5M", "~0 ms", 7].map(readNumber)).toEqual([
      1204, 18200, -31, 50, 5, 210, 1_500_000, 0, 7,
    ]);
  });

  it("reads nothing from words, mixed text or non-numbers", () => {
    expect(["Free", "$5/mo", "3 weeks", "", null, Number.NaN, "1.2.3"].map(readNumber)).toEqual([null, null, null, null, null, null, null]);
  });
});

describe("Chart notes", () => {
  const labels = ["W1", "W2", "W3"];

  it("anchor each note to a label, or a position when no label matches", () => {
    const read = readChartNotes([{ at: "W2", text: "launch" }, { at: 2, text: "outage", series: "iOS" }], "line", labels, ["Web", "iOS"], 3);
    expect(read).toEqual({
      ok: true,
      value: [
        { index: 1, series: null, text: "launch" },
        { index: 2, series: 1, text: "outage" },
      ],
    });
    // A label that is itself a number wins over the position.
    expect(readChartNotes([{ at: 2019, text: "x" }], "bar", ["2018", "2019"], [""], 2)).toMatchObject({ ok: true, value: [{ index: 1, series: 0 }] });
  });

  it("say what is wrong in words an agent can act on", () => {
    const error = (notes: unknown, type = "line") => {
      const read = readChartNotes(notes, type, labels, ["Web", "iOS"], 3);
      return read.ok ? null : read.error;
    };
    expect(error([{ at: "W9", text: "x" }])).toBe('Chart note at "W9": not one of the labels');
    expect(error([{ at: "W1", text: "x", series: "Android" }])).toBe('Chart note series "Android": not one of "Web", "iOS"');
    expect(error([{ at: "W1" }])).toBe("each Chart note needs text");
    expect(error([{ at: "W1", note: "x" }])).toBe("a Chart note takes {at, text, series?}, not note");
    expect(error([{ at: "W1", text: "x".repeat(49) }])).toMatch(/over 48 characters/);
    expect(error([{ at: "W1", text: "x" }], "pie")).toBe("Chart notes work on line, area and bar charts, not pie");
  });

  it("are listed under the chart in markdown", () => {
    const markdown = specToMarkdown(`Chart("line", ["W1", "W2"], {Web: [1, 2], iOS: [2, 3]}, notes: [{at: "W2", text: "launch", series: "Web"}, {at: "W1", text: "beta"}])`);
    expect(markdown).toContain("Notes: W2 · Web: launch; W1: beta");
  });

  it("that can't be drawn fail check_ui", async () => {
    const { ok, fix } = await check(`Chart("line", ["W1", "W2"], [1, 2], notes: [{at: "W3", text: "launch"}])`);
    expect(ok).toBe(false);
    expect(fix).toContain('error: Chart note at "W3": not one of the labels');
    expect((await check(`Chart("line", ["W1", "W2"], [1, 2], notes: [{at: "W2", text: "launch"}])`)).ok).toBe(true);
  });
});

describe("SmallMultiples", () => {
  // Comparison between panels is the point: one scale for all of them, never one each.
  it("puts every panel on the one scale of all their values", () => {
    const read = readSmallMultiples({ a: [0, 10], b: [50, 100], c: [null, -5] }, undefined);
    expect(read).toMatchObject({ ok: true, value: { low: -5, high: 100 } });
  });

  it("sorts panels largest first by total or by latest value, ties as given", () => {
    const names = (sort: string | undefined) => {
      const read = readSmallMultiples({ a: [5, 1], b: [1, 9], c: [3, null], d: [0, 6] }, sort);
      return read.ok ? read.value.panels.map((panel) => panel.name) : read.error;
    };
    expect(names(undefined)).toEqual(["a", "b", "c", "d"]);
    expect(names("total")).toEqual(["b", "a", "d", "c"]);
    // c's latest value is the 3 before its gap.
    expect(names("last")).toEqual(["b", "d", "c", "a"]);
  });

  it("say what is wrong in words an agent can act on", () => {
    const error = (series: unknown) => {
      const read = readSmallMultiples(series, undefined);
      return read.ok ? null : read.error;
    };
    expect(error([1, 2, 3])).toMatch(/^SmallMultiples needs series as an object of panel name → numbers/);
    expect(error({ only: [1, 2] })).toBe("SmallMultiples needs two or more panels; one series is a Chart");
    expect(error({ a: [1], b: "x" })).toBe('SmallMultiples panel "b" needs a list of numbers');
    expect(error(Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`p${i}`, [i]])))).toMatch(/up to 24 panels \(got 25\)/);
  });

  it("read in markdown as each panel's latest value and range, on the shared scale", () => {
    expect(specToMarkdown(`SmallMultiples("line", ["Q1", "Q2"], {North: [4, 7], South: [9, 3]}, unit: "k", sort: "last")`)).toBe(
      ["|  | Last (k) | Range (k) |", "| --- | --- | --- |", "| North | 7 | 4–7 |", "| South | 3 | 3–9 |", "", "_All panels on one scale: 3–9 k._"].join("\n"),
    );
  });

  it("with one panel fails check_ui", async () => {
    const { ok, fix } = await check(`SmallMultiples("line", ["a", "b"], {only: [1, 2]})`);
    expect(ok).toBe(false);
    expect(fix).toContain("error: SmallMultiples needs two or more panels; one series is a Chart");
  });
});

describe("Metric vs", () => {
  const compare = (value: unknown, vs: unknown) => {
    const read = readComparison(value, vs);
    return read.ok ? read.value : read.error;
  };

  // A number alone says little; against last period or a target it says whether to worry.
  it("says the change from the compared value, and whether it went the better way", () => {
    expect(compare("18.2k", { value: "14.1k", label: "8 weeks ago", better: "higher" })).toEqual({ delta: "+29%", against: "vs 8 weeks ago", tone: "good" });
    expect(compare("420 ms", { value: 380, better: "lower" })).toEqual({ delta: "+11%", against: "vs 380", tone: "bad" });
    expect(compare(14, { value: 14, better: "lower" })).toEqual({ delta: "±0%", against: "vs 14", tone: "neutral" });
    // Without `better` the change is told, not judged.
    expect(compare(212, 180)).toEqual({ delta: "+18%", against: "vs 180", tone: "neutral" });
  });

  it("compares percentages in points, not as a percentage of a percentage", () => {
    expect(compare("99.82%", { value: "99.9%", label: "target", better: "higher" })).toEqual({ delta: "−0.1 pts", against: "vs target", tone: "bad" });
  });

  it("is nothing without vs, and says what is wrong otherwise", () => {
    expect(compare("5", undefined)).toBeNull();
    expect(compare("about five", 4)).toBe('Metric vs needs the metric\'s value to be a number (got "about five")');
    expect(compare("5", { value: "n/a" })).toBe('Metric vs needs a number value to compare with (got "n/a")');
    expect(compare("5", { value: 4, better: "up" })).toBe('Metric vs better is "higher" or "lower" (got "up")');
    expect(compare("5", { target: 4 })).toBe("Metric vs takes {value, label?, better?: higher|lower}, not target");
  });

  it("and trend read in markdown after the note", () => {
    expect(specToMarkdown(`Metric("Orders", "18.2k", note: "all regions", trend: [14100, 18200], vs: {value: "14.1k", label: "May"})`)).toBe(
      "Orders **18.2k** (all regions; +29% vs May; trend 14100 → 18200)",
    );
  });

  it("that can't be read fail check_ui, as does a trend of one number", async () => {
    const { ok, fix } = await check(`Row([Metric("a", "5", vs: {value: "x"}), Metric("b", "6", trend: [6])])`);
    expect(ok).toBe(false);
    expect(fix).toContain('error: Metric vs needs a number value to compare with (got "x")');
    expect(fix).toContain("error: Metric trend needs a list of two or more numbers");
    expect(readTrend([1, null, 2])).toEqual({ ok: true, value: [1, 2] });
  });
});

describe("Slopegraph", () => {
  const items = [
    { name: "web", before: 182, after: 64 },
    { name: "api", before: "96 s", after: "71 s" },
    { name: "docs", before: 18, after: 21 },
  ];

  // With nothing flagged, the eye should land on the biggest move.
  it("puts the accent on the largest change unless items carry tones", () => {
    expect(readSlopegraph(items, ["Before", "After"])).toMatchObject({ ok: true, value: { largest: 0, labels: ["Before", "After"] } });
    expect(readSlopegraph([...items, { name: "cli", before: 1, after: 2, tone: "good" }], ["a", "b"])).toMatchObject({ ok: true, value: { largest: null } });
  });

  it("say what is wrong in words an agent can act on", () => {
    const error = (given: unknown, labels: unknown = ["a", "b"]) => {
      const read = readSlopegraph(given, labels);
      return read.ok ? null : read.error;
    };
    expect(error(items, ["2024"])).toBe('Slopegraph needs two column labels, e.g. ["2023", "2024"]');
    expect(error([])).toBe("Slopegraph needs items [{name, before, after}]");
    expect(error([{ name: "x", before: 1 }])).toBe('Slopegraph item "x" needs number before and after values');
    expect(error([{ name: "x", before: 1, after: 2, delta: 1 }])).toBe("a Slopegraph item takes {name, before, after, tone?}, not delta");
    expect(error([{ before: 1, after: 2 }])).toBe("each Slopegraph item needs a name");
  });

  it("reads in markdown as each item's two values and its change", () => {
    expect(specToMarkdown(`Slopegraph([{name: "web", before: 182, after: 64}, {name: "docs", before: 18, after: 21}], ["Before", "After"], unit: "s")`)).toBe(
      ["|  | Before (s) | After (s) | Change |", "| --- | --- | --- | --- |", "| web | 182 | 64 | −118 |", "| docs | 18 | 21 | +3 |"].join("\n"),
    );
  });

  it("that can't be drawn fails check_ui", async () => {
    const { ok, fix } = await check(`Slopegraph([{name: "web", before: 1, after: 2}], ["only one"])`);
    expect(ok).toBe(false);
    expect(fix).toContain('error: Slopegraph needs two column labels, e.g. ["2023", "2024"]');
  });
});
