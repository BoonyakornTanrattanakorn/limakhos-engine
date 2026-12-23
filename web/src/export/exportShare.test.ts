import { describe, expect, it } from "vitest";
import { parseFenForDisplay, WHITE_FIRST_START_FEN } from "../board/coords";
import { buildBoardSvg } from "./boardSvg";
import { buildShareUrl, looksLikeFen, parseShareFen } from "./share";

describe("share links", () => {
  const fen = "B:W1,2,K14:B25,26,K30";

  it("round-trips a FEN through the URL", () => {
    const url = buildShareUrl("https://example.org/limakhos/?puzzle=x#frag", fen);
    expect(url).toContain("mode=analysis");
    expect(url).not.toContain("puzzle");
    expect(url).not.toContain("#");
    expect(parseShareFen(new URL(url).search)).toBe(fen);
  });

  it("accepts the start positions and rejects junk", () => {
    expect(looksLikeFen(WHITE_FIRST_START_FEN)).toBe(true);
    expect(looksLikeFen("W:W:B")).toBe(true);
    expect(looksLikeFen("hello")).toBe(false);
    expect(looksLikeFen("W:W1,2<script>")).toBe(false);
    expect(parseShareFen("?fen=nope")).toBeNull();
    expect(parseShareFen("")).toBeNull();
  });
});

describe("buildBoardSvg", () => {
  const pieces = parseFenForDisplay(WHITE_FIRST_START_FEN).pieces;

  it("draws 64 squares and one nested svg per piece", () => {
    const svg = buildBoardSvg({ pieces, orientation: "light", theme: "brown", pieceSet: "classic" });
    expect(svg.startsWith("<svg")).toBe(true);
    expect((svg.match(/<rect /g) ?? []).length).toBe(64);
    expect((svg.match(/<svg x=/g) ?? []).length).toBe(pieces.length);
  });

  it("defines each gradient set only once and adds numbers on request", () => {
    const svg = buildBoardSvg({
      pieces,
      orientation: "dark",
      theme: "green",
      pieceSet: "classic",
      showNumbers: true,
      lastMove: { from: 1, to: 5 },
    });
    expect((svg.match(/<defs>/g) ?? []).length).toBe(2);
    expect((svg.match(/<text /g) ?? []).length).toBe(32);
    expect(svg).toContain("rgba(155,199,0,0.41)");
  });
});
