import { describe, expect, it } from "vitest";
import {
  countTicks,
  dialPoint,
  formatShare,
  frameLabelIndices,
  funnelStages,
  heatLevel,
  intensity,
  nearestPoint,
  niceScale,
  numericValue,
  percentages,
  pieSlices,
  placeNotes,
  radarPoint,
  rangeTicks,
  scatterPoints,
  spreadLabels,
  stackSeries,
  stepGrid,
  trendLabel,
  valueRange,
} from "./chartMath";

describe("stackSeries", () => {
  it("piles each label's values in series order", () => {
    const [a, b] = stackSeries([
      [1, 2],
      [3, 4],
    ]);
    expect(a).toEqual([
      { from: 0, to: 1, outer: false },
      { from: 0, to: 2, outer: false },
    ]);
    expect(b).toEqual([
      { from: 1, to: 4, outer: true },
      { from: 2, to: 6, outer: true },
    ]);
  });

  it("stacks negatives down from zero, separately from positives", () => {
    const [a, b, c] = stackSeries([[5], [-2], [-3]]);
    expect(a![0]).toEqual({ from: 0, to: 5, outer: true });
    expect(b![0]).toEqual({ from: 0, to: -2, outer: false });
    expect(c![0]).toEqual({ from: -2, to: -5, outer: true });
  });

  it("leaves gaps for missing values and stacks the rest over what is there", () => {
    const [a, b, c] = stackSeries([[1, 1], [null, 2], [4]]);
    expect(b![0]).toBeNull();
    expect(c![0]).toEqual({ from: 1, to: 5, outer: true });
    // Shorter series are padded with gaps; a trailing zero never takes the rounded top.
    expect(c![1]).toBeNull();
    expect(stackSeries([[3], [0]])[0]![0]!.outer).toBe(true);
    expect(a).toHaveLength(2);
  });
});

describe("pieSlices", () => {
  it("drops zero, negative and missing values and names unlabeled slices", () => {
    expect(pieSlices(["a", "b", "c", "d"], [3, 0, -1, null, 2])).toEqual([
      { label: "a", value: 3, source: 0 },
      { label: "Item 5", value: 2, source: 4 },
    ]);
  });

  it("folds the smallest past eight slices into a trailing Other, keeping data order", () => {
    const values = [5, 1, 9, 2, 8, 3, 7, 4, 6, 0.5];
    const slices = pieSlices(values.map((_, index) => `s${index}`), values);
    expect(slices).toHaveLength(8);
    expect(slices.map((slice) => slice.label)).toEqual(["s0", "s2", "s4", "s5", "s6", "s7", "s8", "Other"]);
    expect(slices[7]).toEqual({ label: "Other", value: 3.5, source: -1 });
  });

  it("keeps exactly eight slices unfolded", () => {
    expect(pieSlices([], [1, 2, 3, 4, 5, 6, 7, 8]).some((slice) => slice.source === -1)).toBe(false);
  });
});

describe("percentages", () => {
  it("always sums to 100", () => {
    expect(percentages([1, 1, 1])).toEqual([34, 33, 33]);
    expect(percentages([1, 2, 3, 4, 5, 6, 7])).toEqual([4, 7, 11, 14, 18, 21, 25]);
    expect(percentages([1000, 1, 1]).reduce((sum, share) => sum + share, 0)).toBe(100);
  });

  it("gives the spare points to the largest remainders", () => {
    expect(percentages([0.5, 0.5, 99])).toEqual([1, 0, 99]);
  });

  it("is all zeros without a positive total", () => {
    expect(percentages([])).toEqual([]);
    expect(percentages([0, 0])).toEqual([0, 0]);
  });
});

describe("trendLabel", () => {
  it("summarizes first to last with direction and change", () => {
    expect(trendLabel([12, 30, 18])).toBe("Trend from 12 to 18, up 50%");
    expect(trendLabel([1200, 900])).toBe("Trend from 1,200 to 900, down 25%");
    expect(trendLabel([4, 9, 4])).toBe("Trend from 4 to 4, flat");
    expect(trendLabel([0, 3])).toBe("Trend from 0 to 3, up");
    expect(trendLabel([7])).toBe("No trend");
  });
});

describe("niceScale", () => {
  it("covers the data in readable steps, both ends on a tick", () => {
    expect(niceScale(3, 97)).toEqual({ min: 0, max: 100, ticks: [0, 25, 50, 75, 100] });
    expect(niceScale(-12, 30).ticks).toEqual([-20, 0, 20, 40]);
  });

  it("leaves zero out unless asked, and keeps decimal ticks free of float noise", () => {
    expect(niceScale(1.1, 1.9)).toEqual({ min: 1, max: 2, ticks: [1, 1.2, 1.4, 1.6, 1.8, 2] });
    expect(niceScale(1.1, 1.9, 4, true).min).toBe(0);
    expect(niceScale(0.1, 0.3, 2).ticks).toEqual([0.1, 0.2, 0.3]);
  });

  it("gives a single value a step of room instead of a zero-height axis", () => {
    const scale = niceScale(5, 5);
    expect(scale.max).toBeGreaterThan(scale.min);
    expect(scale.min).toBeLessThanOrEqual(5);
    expect(scale.max).toBeGreaterThanOrEqual(5);
    expect(niceScale(0, 0).ticks).toEqual([0, 0.25]);
  });
});

describe("countTicks", () => {
  it("counts in whole steps from zero, never 2.5 or fractions", () => {
    expect(countTicks(10)).toEqual([0, 2, 4, 6, 8, 10]);
    expect(countTicks(17)).toEqual([0, 5, 10, 15, 20]);
    expect(countTicks(1)).toEqual([0, 1]);
    expect(countTicks(0)).toEqual([0, 1]);
  });
});

describe("rangeTicks", () => {
  // A range frame's ends are the data's own extremes: the axis is as long as the data, no longer.
  it("labels the data's low and high, with round values between", () => {
    expect(rangeTicks(310, 1340)).toEqual([310, 500, 1000, 1340]);
    expect(rangeTicks(0, 37)).toEqual([0, 20, 37]);
    expect(rangeTicks(-3, 22)).toEqual([-3, 0, 20, 22]);
  });

  it("keeps at most `inner` values between the ends, and none crowding a neighbour", () => {
    expect(rangeTicks(0, 100, 0, 1)).toEqual([0, 50, 100]);
    expect(rangeTicks(0, 100, 0, 2).length).toBeLessThanOrEqual(4);
    // 1000 is only 40 below 1040: it goes.
    expect(rangeTicks(310, 1040, 125)).toEqual([310, 500, 750, 1040]);
    expect(rangeTicks(0.1, 0.35)).toEqual([0.1, 0.2, 0.3, 0.35]);
  });

  it("never draws two labels on one spot", () => {
    expect(rangeTicks(5, 5)).toEqual([5]);
    expect(rangeTicks(310, 320, 125)).toEqual([320]);
  });
});

describe("frameLabelIndices", () => {
  it("leaves categories alone: they keep every label", () => {
    expect(frameLabelIndices(["W1", "W2", "W3"])).toBeNull();
    expect(frameLabelIndices(["Mon", "Tue"])).toBeNull();
    // Numbers that don't rise are ids, not a scale.
    expect(frameLabelIndices(["3", "1", "2"])).toBeNull();
    expect(frameLabelIndices(["2024"])).toBeNull();
  });

  it("names the ends of a numeric axis and a round value between, away from the ends", () => {
    expect(frameLabelIndices(["2019", "2020", "2021", "2022", "2023", "2024"])).toEqual([0, 3, 5]);
    expect(frameLabelIndices(Array.from({ length: 12 }, (_, i) => String(i + 1)))).toEqual([0, 4, 11]);
    // Round values the labels don't hold are not invented.
    expect(frameLabelIndices(["1.5", "3.7", "9.1"])).toEqual([0, 2]);
  });

  it("names the ends of dates and times and evenly spaced labels between", () => {
    const days = Array.from({ length: 7 }, (_, i) => `2024-05-0${i + 1}`);
    expect(frameLabelIndices(days)).toEqual([0, 2, 4, 6]);
    expect(frameLabelIndices(["9:00", "10:00", "11:00", "12:00"])).toEqual([0, 1, 2, 3]);
    expect(frameLabelIndices(["2024-01", "2024-02", "2024-03"])).toEqual([0, 1, 2]);
  });

  it("drops labels between the ends that would crowd them", () => {
    const days = Array.from({ length: 7 }, (_, i) => `2024-05-0${i + 1}`);
    expect(frameLabelIndices(days, 3)).toEqual([0, 3, 6]);
    expect(frameLabelIndices(days, 4)).toEqual([0, 6]);
    expect(frameLabelIndices(days, 7)).toEqual([0]);
  });
});

describe("spreadLabels", () => {
  it("leaves labels with room where they want to be", () => {
    expect(spreadLabels([20, 80, 140], 13, 0, 168)).toEqual([20, 80, 140]);
    expect(spreadLabels([], 13, 0, 168)).toEqual([]);
  });

  // Two lines ending at the same value must still be told apart by name.
  it("pushes touching labels apart evenly around where they want to be, keeping their order", () => {
    expect(spreadLabels([50, 50], 10, 0, 100)).toEqual([45, 55]);
    expect(spreadLabels([60, 52, 100], 10, 0, 168)).toEqual([61, 51, 100]);
    const spread = spreadLabels([40, 42, 44, 46], 12, 0, 168)!;
    expect(spread.map((position, index) => position - (spread[index - 1] ?? position - 12))).toEqual([12, 12, 12, 12]);
    expect((spread[0]! + spread[3]!) / 2).toBe(43);
  });

  it("joins a run it pushes into, and the joined run settles again", () => {
    // 10 and 18 push apart to 9 and 19, which reaches 24: all three settle around 17.
    expect(spreadLabels([10, 18, 24], 10, 0, 168)!.map(Math.round)).toEqual([7, 17, 27]);
  });

  it("keeps labels inside the plot, pushing a run off an edge", () => {
    expect(spreadLabels([2, 3], 10, 0, 100)).toEqual([0, 10]);
    expect(spreadLabels([99, 100], 10, 0, 100)).toEqual([90, 100]);
  });

  it("gives up when the labels cannot all fit, so the chart uses a legend", () => {
    expect(spreadLabels([0, 1, 2], 60, 0, 100)).toBeNull();
    expect(spreadLabels([0, 1, 2], 50, 0, 100)).toEqual([0, 50, 100]);
  });
});

describe("placeNotes", () => {
  const bounds = { left: 40, right: 400, top: 10, bottom: 170, lift: 16, gap: 13 };
  /** Whether two placed notes' texts (12 px tall) touch. */
  const touch = (a: { x: number; y: number }, wa: number, b: { x: number; y: number }, wb: number) =>
    Math.abs(a.x - b.x) < (wa + wb) / 2 + 4 && Math.abs(a.y - b.y) < 13;

  it("puts a note above its point, or below it when the top is too near", () => {
    expect(placeNotes([{ x: 100, y: 120, width: 60 }], bounds)).toEqual([{ x: 100, y: 104 }]);
    expect(placeNotes([{ x: 100, y: 15, width: 60 }], bounds)).toEqual([{ x: 100, y: 31 }]);
  });

  // A note at the last point would run into the names there; it slides left instead.
  it("keeps notes inside left..right", () => {
    expect(placeNotes([{ x: 395, y: 100, width: 80 }], bounds)[0]!.x).toBe(360);
    expect(placeNotes([{ x: 42, y: 100, width: 80 }], bounds)[0]!.x).toBe(80);
  });

  it("stacks notes that would touch side by side, and leaves apart ones alone", () => {
    const anchors = [
      { x: 100, y: 100, width: 70 },
      { x: 120, y: 102, width: 70 },
      { x: 300, y: 100, width: 70 },
    ];
    const placed = placeNotes(anchors, bounds);
    expect(placed.every((place) => place !== null)).toBe(true);
    expect(touch(placed[0]!, 70, placed[1]!, 70)).toBe(false);
    expect(placed[2]).toEqual({ x: 300, y: 84 });
  });

  // A note must never sit on the data it explains or on the marks beside it.
  it("moves a note up past the data its text would sit on, and only that far", () => {
    // A line passes 100..112 under where the note would go, and a bar 30..170 lies to the right of it.
    const dataSpans = (from: number, to: number) => [...(from < 130 && to > 70 ? [[100, 112] as const] : []), ...(to > 280 ? [[30, 170] as const] : [])];
    expect(placeNotes([{ x: 100, y: 120, width: 60 }], { ...bounds, dataSpans })).toEqual([{ x: 100, y: 84 }]);
    // Clear above its point: stays a line over it.
    expect(placeNotes([{ x: 100, y: 160, width: 60 }], { ...bounds, dataSpans })).toEqual([{ x: 100, y: 144 }]);
  });

  it("drops the notes given last when a run can't fit, so none overlap", () => {
    const anchors = Array.from({ length: 20 }, (_, i) => ({ x: 200 + i, y: 90, width: 90 }));
    const placed = placeNotes(anchors, bounds);
    const shown = placed.flatMap((place) => (place === null ? [] : [place]));
    expect(shown.length).toBe(13);
    expect(placed[0]).not.toBeNull();
    expect(placed[19]).toBeNull();
    shown.forEach((a, i) => shown.slice(i + 1).forEach((b) => expect(touch(a, 90, b, 90)).toBe(false)));
  });
});

describe("numericValue", () => {
  it("reads numbers and strings that are exactly a number", () => {
    expect(numericValue(4)).toBe(4);
    expect(numericValue(" 2.5 ")).toBe(2.5);
    expect(numericValue("-3e2")).toBe(-300);
  });

  it("rejects everything else, including empty strings Number() would make 0", () => {
    expect(numericValue("")).toBeNull();
    expect(numericValue("  ")).toBeNull();
    expect(numericValue("12px")).toBeNull();
    expect(numericValue(Infinity)).toBeNull();
    expect(numericValue(null)).toBeNull();
    expect(numericValue(true)).toBeNull();
  });
});

describe("formatShare", () => {
  it("keeps a decimal under 10% and rounds above", () => {
    expect(formatShare(0.4213)).toBe("42%");
    expect(formatShare(0.042)).toBe("4.2%");
    expect(formatShare(0.05)).toBe("5%");
    expect(formatShare(1.5)).toBe("150%");
  });

  it("never shows a non-zero sliver as 0%", () => {
    expect(formatShare(0.0004)).toBe("<0.1%");
    expect(formatShare(0)).toBe("0%");
    expect(formatShare(Number.NaN)).toBe("—");
  });
});

describe("scatterPoints", () => {
  it("pairs x with each series' y, skipping gaps, ordered by x then series", () => {
    expect(scatterPoints([3, null, 1], [[30, 20, 10], [null, 5, 11]])).toEqual([
      { series: 0, index: 2, x: 1, y: 10 },
      { series: 1, index: 2, x: 1, y: 11 },
      { series: 0, index: 0, x: 3, y: 30 },
    ]);
  });
});

describe("nearestPoint", () => {
  it("finds the closest point within the radius", () => {
    const points: [number, number][] = [[0, 0], [10, 0], [10, 10]];
    expect(nearestPoint(points, 9, 2, 20)).toBe(1);
    expect(nearestPoint(points, 9, 9, 20)).toBe(2);
  });

  it("is null when nothing is within reach", () => {
    expect(nearestPoint([[0, 0]], 30, 0, 20)).toBeNull();
    expect(nearestPoint([], 0, 0, 20)).toBeNull();
  });
});

describe("radarPoint", () => {
  it("puts the first axis straight up and turns clockwise", () => {
    const [x0, y0] = radarPoint(100, 100, 50, 0, 4, 1);
    const [x1, y1] = radarPoint(100, 100, 50, 1, 4, 1);
    expect([x0, y0]).toEqual([100, 50]);
    expect(x1).toBeCloseTo(150);
    expect(y1).toBeCloseTo(100);
  });

  it("scales by the ratio toward the centre", () => {
    const [x, y] = radarPoint(0, 0, 80, 2, 4, 0.5);
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(40);
  });
});

describe("funnelStages", () => {
  it("sizes bars by the widest stage and reports conversion from the first and the previous", () => {
    const stages = funnelStages(["Visits", "Sign-ups", "Paid"], [1000, 400, 100]);
    expect(stages.map((stage) => stage.width)).toEqual([1, 0.4, 0.1]);
    expect(stages.map((stage) => stage.ofFirst)).toEqual([1, 0.4, 0.1]);
    expect(stages.map((stage) => stage.ofPrevious)).toEqual([null, 0.4, 0.25]);
  });

  it("leaves out stages whose value has not arrived and names unlabeled ones", () => {
    const stages = funnelStages(["A", "B", "C"], [10, null]);
    expect(stages.map((stage) => stage.label)).toEqual(["A"]);
    expect(funnelStages([], [5])[0]!.label).toBe("Stage 1");
  });

  it("has no ratio against a zero stage", () => {
    const stages = funnelStages(["A", "B", "C"], [0, 0, 0]);
    expect(stages.map((stage) => [stage.width, stage.ofFirst, stage.ofPrevious])).toEqual([
      [0, null, null],
      [0, null, null],
      [0, null, null],
    ]);
  });
});

describe("intensity and heatLevel", () => {
  it("places a value between min and max, clamped", () => {
    expect(intensity(5, 0, 10)).toBe(0.5);
    expect(intensity(-5, 0, 10)).toBe(0);
    expect(intensity(15, 0, 10)).toBe(1);
    expect(intensity(3, 3, 3)).toBe(1);
  });

  it("shades counts in levels, with nothing at level 0", () => {
    expect([0, -2, 1, 25, 26, 100].map((value) => heatLevel(value, 100))).toEqual([0, 0, 1, 1, 2, 4]);
    expect(heatLevel(5, 0)).toBe(0);
  });

  it("finds the finite range", () => {
    expect(valueRange([3, null, -1, 8])).toEqual({ min: -1, max: 8 });
    expect(valueRange([null])).toBeNull();
  });
});

describe("dialPoint", () => {
  it("runs from the left end through the top to the right", () => {
    const [lx, ly] = dialPoint(50, 50, 40, 0);
    const [tx, ty] = dialPoint(50, 50, 40, 0.5);
    const [rx, ry] = dialPoint(50, 50, 40, 1);
    expect(lx).toBeCloseTo(10);
    expect(ly).toBeCloseTo(50);
    expect(tx).toBeCloseTo(50);
    expect(ty).toBeCloseTo(10);
    expect(rx).toBeCloseTo(90);
    expect(ry).toBeCloseTo(50);
  });
});

describe("stepGrid", () => {
  it("moves by arrow keys and stops at the edges", () => {
    expect(stepGrid("ArrowRight", 0, 0, 2, 3)).toEqual([0, 1]);
    expect(stepGrid("ArrowLeft", 0, 0, 2, 3)).toEqual([0, 0]);
    expect(stepGrid("ArrowDown", 1, 2, 2, 3)).toEqual([1, 2]);
    expect(stepGrid("ArrowUp", 1, 2, 2, 3)).toEqual([0, 2]);
    expect(stepGrid("End", 1, 0, 2, 3)).toEqual([1, 2]);
    expect(stepGrid("Home", 1, 2, 2, 3)).toEqual([1, 0]);
    expect(stepGrid("Enter", 0, 0, 2, 3)).toBeNull();
  });
});
