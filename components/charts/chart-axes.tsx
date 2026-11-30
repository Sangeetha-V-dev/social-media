import { formatAxisValue, type ChartValueFormat, type LinearScale } from "./chart-utils";

export type PlotArea = { left: number; top: number; width: number; height: number };

/** Inner drawing area of an SVG of `width` × `height`, leaving room for ticks and axis labels. */
export function plotArea(width: number, height: number): PlotArea {
  const left = 44;
  const right = 12;
  const top = 26;
  const bottom = 46;
  return {
    left,
    top,
    width: Math.max(10, width - left - right),
    height: Math.max(10, height - top - bottom),
  };
}

/** Vertical position of `value` on a zero-based scale. */
export function yPosition(value: number, area: PlotArea, scale: LinearScale): number {
  return area.top + area.height - (Math.max(0, value) / scale.max) * area.height;
}

type AxesProps = {
  area: PlotArea;
  scale: LinearScale;
  valueFormat: ChartValueFormat;
  xLabel: string;
  yLabel: string;
  /** Category labels that fit, with their horizontal centre. */
  xTicks: Array<{ x: number; text: string }>;
};

/** Gridlines, tick labels and the two visible axis labels. Purely presentational. */
export function ChartAxes({ area, scale, valueFormat, xLabel, yLabel, xTicks }: AxesProps) {
  const bottom = area.top + area.height;
  return (
    <g aria-hidden="true" className="text-xs tabular-nums">
      <text x={0} y={12} className="fill-muted">
        {yLabel}
      </text>
      {scale.ticks.map((tick) => {
        const y = yPosition(tick, area, scale);
        return (
          <g key={tick}>
            <line
              x1={area.left}
              x2={area.left + area.width}
              y1={y}
              y2={y}
              className={tick === 0 ? "stroke-border-strong" : "stroke-border"}
              strokeWidth={1}
            />
            <text x={area.left - 6} y={y} textAnchor="end" dominantBaseline="middle" className="fill-muted">
              {formatAxisValue(tick, valueFormat)}
            </text>
          </g>
        );
      })}
      {xTicks.map((tick) => (
        <text key={`${tick.x}-${tick.text}`} x={tick.x} y={bottom + 16} textAnchor="middle" className="fill-muted">
          {tick.text}
        </text>
      ))}
      <text x={area.left + area.width / 2} y={bottom + 38} textAnchor="middle" className="fill-muted">
        {xLabel}
      </text>
    </g>
  );
}
