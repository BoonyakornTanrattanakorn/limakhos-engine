export interface ChartPoint {
  ts: number;
  rating: number;
}

export interface ChartOptions {
  width?: number;
  height?: number;
  /** Accessible label for the chart. */
  label: string;
  /** Message shown when there are no points. */
  empty: string;
}

/** Round the plotted range outwards to a "nice" step so axis labels are readable. */
export function niceRange(min: number, max: number): { lo: number; hi: number; step: number } {
  const span = Math.max(40, max - min);
  const rough = span / 4;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / pow;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * pow;
  const lo = Math.floor((min - step * 0.25) / step) * step;
  const hi = Math.ceil((max + step * 0.25) / step) * step;
  return { lo, hi, step };
}

/** Lichess-style rating graph: a line with dots, horizontal grid lines and rating labels. */
export function renderRatingChartSvg(points: ChartPoint[], opts: ChartOptions): string {
  const width = opts.width ?? 560;
  const height = opts.height ?? 200;
  if (points.length === 0) {
    return `<div class="chart-empty">${opts.empty}</div>`;
  }
  const padL = 44;
  const padR = 14;
  const padT = 14;
  const padB = 22;
  const ratings = points.map((p) => p.rating);
  const { lo, hi, step } = niceRange(Math.min(...ratings), Math.max(...ratings));
  const x = (i: number) =>
    points.length === 1
      ? padL + (width - padL - padR) / 2
      : padL + (i / (points.length - 1)) * (width - padL - padR);
  const y = (r: number) => padT + (1 - (r - lo) / (hi - lo)) * (height - padT - padB);

  const grid: string[] = [];
  for (let v = lo; v <= hi + 0.001; v += step) {
    const gy = y(v).toFixed(1);
    grid.push(
      `<line class="chart-grid" x1="${padL}" x2="${width - padR}" y1="${gy}" y2="${gy}"/>` +
        `<text class="chart-axis" x="${padL - 6}" y="${gy}" text-anchor="end" dominant-baseline="central">${Math.round(v)}</text>`,
    );
  }
  const coords = points.map((p, i) => `${x(i).toFixed(1)},${y(p.rating).toFixed(1)}`);
  const line = points.length > 1 ? `<polyline class="chart-line" points="${coords.join(" ")}"/>` : "";
  const dots = points
    .map(
      (p, i) =>
        `<circle class="chart-dot${i === points.length - 1 ? " is-last" : ""}" cx="${x(i).toFixed(1)}" cy="${y(p.rating).toFixed(1)}" r="${i === points.length - 1 ? 4.5 : 2.6}"><title>${Math.round(p.rating)}</title></circle>`,
    )
    .join("");
  const lastLabel = points[points.length - 1];
  return `<svg class="rating-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${opts.label}" preserveAspectRatio="xMidYMid meet">
    ${grid.join("")}${line}${dots}
    <text class="chart-last" x="${x(points.length - 1).toFixed(1)}" y="${(y(lastLabel.rating) - 10).toFixed(1)}" text-anchor="${points.length > 1 ? "end" : "middle"}">${Math.round(lastLabel.rating)}</text>
  </svg>`;
}
