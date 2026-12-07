import { describe, expect, it } from "vitest";
import { niceRange, renderRatingChartSvg } from "./chart";

const opts = { label: "Rating", empty: "No data" };

describe("rating chart", () => {
  it("renders the empty message without points", () => {
    expect(renderRatingChartSvg([], opts)).toContain("No data");
  });

  it("renders a line, one dot per point and the latest rating", () => {
    const svg = renderRatingChartSvg(
      [
        { ts: 1, rating: 1500 },
        { ts: 2, rating: 1520 },
        { ts: 3, rating: 1490 },
      ],
      opts,
    );
    expect(svg).toContain("<polyline");
    expect(svg.match(/<circle/g)).toHaveLength(3);
    expect(svg).toContain(">1490</text>");
  });

  it("renders a single point without a line", () => {
    const svg = renderRatingChartSvg([{ ts: 1, rating: 1500 }], opts);
    expect(svg).not.toContain("<polyline");
    expect(svg.match(/<circle/g)).toHaveLength(1);
  });

  it("expands the range to nice bounds", () => {
    const { lo, hi, step } = niceRange(1480, 1530);
    expect(lo).toBeLessThanOrEqual(1480);
    expect(hi).toBeGreaterThanOrEqual(1530);
    expect(step).toBeGreaterThan(0);
    expect(niceRange(1500, 1500).hi).toBeGreaterThan(niceRange(1500, 1500).lo);
  });
});
