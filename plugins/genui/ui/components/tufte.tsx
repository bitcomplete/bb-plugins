// The plugin's Tufte charts setting, and what charts draw with it on: less
// ink, after Edward Tufte. Line, area and bar charts get range frames instead
// of gridlines, several lines are named at their ends instead of in a legend,
// a pie becomes bars sorted by size, and one series is drawn in plain ink with
// one accent. The arithmetic (frame ticks, label spreading) lives in
// chartMath.ts; Chart.tsx asks useTufteCharts() and branches only where the
// two styles differ, so with the setting off it draws exactly what it drew
// before the setting existed.
import { useSettings } from "@get-bb/plugin-sdk/app";
import type { CHART_SETTINGS } from "../../server";

const TUFTE_CHARTS: keyof typeof CHART_SETTINGS = "tufteCharts";
/**
 * The Tufte charts setting turned off, as a chart last read it. Kept in
 * localStorage too, like the Animations setting (motion.ts): BB answers
 * useSettings after the first blocks of a fresh page have mounted, and they
 * would draw in the style the user turned off, then jump.
 */
const TUFTE_OFF_STORAGE = "bb.genui.tufteChartsOff";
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
    // Storage unavailable: a fresh page draws Tufte charts until BB answers.
  }
}

/** Whether charts draw in the Tufte style: the setting, on unless the user turned it off. */
export function useTufteCharts(): boolean {
  const { values } = useSettings();
  if (values !== undefined) rememberTufteOff(values[TUFTE_CHARTS] === false);
  return !tufteOff;
}
