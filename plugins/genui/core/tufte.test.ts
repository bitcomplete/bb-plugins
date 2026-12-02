import { describe, expect, it } from "vitest";
import { checkSpec } from "../fallback";
import type { LoadedData } from "./index";
import { specToMarkdown } from "./index";
import { readChartNotes, readNumber, readSmallMultiples } from "./tufte";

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
