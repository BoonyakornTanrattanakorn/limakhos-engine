import { describe, expect, it } from "vitest";
import { MESSAGES } from "../i18n/messages";
import {
  GRAPH_WIDTH,
  graphX,
  plyFromGraphFraction,
  renderEvalGraphSvg,
  renderMoveCardHtml,
  renderSummaryHtml,
} from "./panel";
import { assembleReview } from "./review";
import type { MoveScoresResult, ScoredMove } from "../engine/types";

function mv(notation: string, score: number): ScoredMove {
  const [from, to] = notation.split("-").map(Number);
  return {
    from,
    to,
    path: [from, to],
    captures: [],
    promotes: false,
    short_notation: notation,
    long_notation: notation,
    notation,
    score_cp: score,
    mate_in: null,
    pv_notations: [notation],
    material_trough: 0,
    material_end: 0,
  };
}

function res(side: "light" | "dark", moves: ScoredMove[]): MoveScoresResult {
  return {
    depth: 8,
    nodes: 1,
    legal_count: moves.length,
    side_to_move: side,
    outcome: { type: "ongoing" },
    moves,
  };
}

const review = assembleReview(
  [
    { fen: "a", hash: "0", notation: null },
    { fen: "b", hash: "1", notation: "6-10" },
    { fen: "c", hash: "2", notation: "27-23" },
  ],
  [
    res("light", [mv("6-10", 30), mv("7-11", 25)]),
    res("dark", [mv("26-22", 20), mv("27-23", -400)]),
    res("light", [mv("10-15", 450)]),
  ],
  "standard",
  false,
);

describe("review panel helpers", () => {
  it("maps graph positions and click fractions symmetrically", () => {
    expect(graphX(0, 11)).toBe(0);
    expect(graphX(10, 11)).toBe(GRAPH_WIDTH);
    expect(plyFromGraphFraction(0, 11)).toBe(0);
    expect(plyFromGraphFraction(1, 11)).toBe(10);
    expect(plyFromGraphFraction(0.5, 11)).toBe(5);
    expect(plyFromGraphFraction(2, 11)).toBe(10);
    expect(plyFromGraphFraction(-1, 11)).toBe(0);
    expect(plyFromGraphFraction(0.5, 1)).toBe(0);
  });

  it("renders a graph with one point per position and a cursor", () => {
    const svg = renderEvalGraphSvg(review, 1);
    expect(svg).toContain("rv-graph-area");
    expect(svg).toContain("rv-graph-cursor");
    const points = /<polyline class="rv-graph-line" points="([^"]+)"/.exec(svg)?.[1] ?? "";
    expect(points.split(" ")).toHaveLength(review.positions.length);
    // The blunder (dark's 27-23) is marked on the graph.
    expect(svg).toContain("rv-graph-dot");
  });

  it("describes the selected move and points at the better alternative", () => {
    const t = MESSAGES.en;
    const html = renderMoveCardHtml({ review, cursor: 2, t });
    expect(html).toContain(t.reviewClass.blunder);
    expect(html).toContain(t.reviewBestWas);
    expect(html).toContain('data-review-show-best="1"');
    expect(html).toContain("26-22");

    expect(renderMoveCardHtml({ review, cursor: 0, t })).toContain(t.reviewStartPosition);
    const best = renderMoveCardHtml({ review, cursor: 1, t });
    expect(best).not.toContain("data-review-show-best");
  });

  it("renders both players' accuracy and category counts in both locales", () => {
    for (const locale of ["en", "th"] as const) {
      const html = renderSummaryHtml(review, MESSAGES[locale]);
      expect(html.match(/class="rv-side"/g)).toHaveLength(2);
      expect(html).toContain("rv-chip");
    }
  });
});
