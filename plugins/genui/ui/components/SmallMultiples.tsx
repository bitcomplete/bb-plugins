// Small multiples (Tufte): one small chart per series, every panel the same
// size and on the same scale, so the eye compares shapes and levels across
// the grid instead of decoding one crowded chart. Each panel is an XYChart
// (Chart.tsx) given the scale all panels share; the y range frame is drawn on
// the left column only and the x labels on panels with none under them, and
// every panel keeps the same margins so their plots line up. Drawn in the
// Tufte style whatever the setting: it is a Tufte component.
import { finiteNumber, list, optionalText, text, tone, type Props } from "../values";
import { readSmallMultiples } from "../../core/tufte";
import { PALETTE, TONE_STROKE, useWidth, type Series } from "./chartKit";
import { XYChart } from "./Chart";
import { ErrorLine } from "./display";

const TYPES = ["line", "area", "bar"] as const;
/** A panel's plot: small enough for a grid, tall enough to read a shape. */
const PANEL_PLOT_HEIGHT = 72;
/** The narrowest panel; past this the grid drops a column. */
const MIN_PANEL_WIDTH = 150;
const COLUMN_GAP = 12;

/** Columns without `columns`: a row for up to three panels, two by two for four, then threes. */
function defaultColumns(panels: number): number {
  return panels <= 3 ? panels : panels === 4 ? 2 : 3;
}

export function SmallMultiples({ props }: { props: Props }) {
  const [frame, width] = useWidth<HTMLDivElement>();
  const read = readSmallMultiples(props.series, props.sort);
  if (!read.ok) return <ErrorLine message={read.error} />;
  const { panels, low, high } = read.value;
  const type = TYPES.find((name) => name === props.type) ?? "line";
  const labels = list(props.labels).map(text);
  const unit = optionalText(props.unit);
  const asked = finiteNumber(props.columns);
  const wanted = Math.min(panels.length, Math.max(1, Math.round(asked ?? defaultColumns(panels.length))));
  // As many columns as were asked for where they fit; fewer on narrow screens.
  const columns = width === 0 ? wanted : Math.max(1, Math.min(wanted, Math.floor((width + COLUMN_GAP) / (MIN_PANEL_WIDTH + COLUMN_GAP))));
  return (
    <div
      ref={frame}
      className="grid min-w-0 gap-y-3"
      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, columnGap: COLUMN_GAP }}
    >
      {panels.map((panel, index) => {
        // Untoned panels are one ink (PALETTE[0] is what XYChart inks); a tone stays, it means something.
        const series: Series[] = [
          { name: panel.name, values: [...panel.values], color: panel.tone === null ? PALETTE[0] : TONE_STROKE[tone(panel.tone)] },
        ];
        return (
          <div key={panel.name} className="flex min-w-0 flex-col">
            <span className="truncate text-xs leading-4 text-muted-foreground">{panel.name}</span>
            <XYChart
              type={type}
              labels={labels}
              series={series}
              unit={unit}
              stacked={false}
              panel={{
                low,
                high,
                plotHeight: PANEL_PLOT_HEIGHT,
                yAxis: index % columns === 0,
                xAxis: index + columns >= panels.length,
              }}
            />
          </div>
        );
      })}
    </div>
  );
}
