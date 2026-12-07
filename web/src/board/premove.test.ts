import { describe, expect, it } from "vitest";
import type { MoveDto, PieceDto } from "../engine/types";
import { canQueuePremove, resolvePremove, samePremove } from "./premove";

const piece = (square: number, color: "light" | "dark", kind: "man" | "king" = "man"): PieceDto => ({
  square,
  color,
  kind,
});

const move = (from: number, to: number, captures: number[] = []): MoveDto => ({
  from,
  to,
  path: [from, to],
  captures,
  promotes: false,
  short_notation: `${from}-${to}`,
  long_notation: `${from}-${to}`,
  notation: `${from}-${to}`,
});

describe("canQueuePremove", () => {
  // Square 9 is on row 2, 13 on row 3, 5 on row 1 (light moves toward higher rows).
  const pieces = [piece(9, "light"), piece(10, "light"), piece(21, "dark"), piece(14, "light", "king")];

  it("accepts a forward move of an own man", () => {
    expect(canQueuePremove(pieces, "light", 9, 13)).toBe(true);
  });

  it("rejects moving the opponent's piece or an empty square", () => {
    expect(canQueuePremove(pieces, "light", 21, 17)).toBe(false);
    expect(canQueuePremove(pieces, "light", 30, 26)).toBe(false);
  });

  it("rejects landing on an own piece, staying put and out-of-range squares", () => {
    expect(canQueuePremove(pieces, "light", 9, 10)).toBe(false);
    expect(canQueuePremove(pieces, "light", 9, 9)).toBe(false);
    expect(canQueuePremove(pieces, "light", 9, 40)).toBe(false);
  });

  it("allows landing on an enemy-occupied square (it may move away)", () => {
    expect(canQueuePremove(pieces, "light", 14, 21)).toBe(true);
  });

  it("rejects backward men moves but allows kings to go anywhere", () => {
    expect(canQueuePremove(pieces, "light", 9, 5)).toBe(false);
    expect(canQueuePremove(pieces, "light", 14, 1)).toBe(true);
    const dark = [piece(21, "dark")];
    expect(canQueuePremove(dark, "dark", 21, 17)).toBe(true);
    expect(canQueuePremove(dark, "dark", 21, 25)).toBe(false);
  });
});

describe("resolvePremove", () => {
  it("returns the matching legal move", () => {
    const legal = [move(9, 13), move(10, 14)];
    expect(resolvePremove({ from: 10, to: 14 }, legal)).toBe(legal[1]);
  });

  it("drops the premove when the move is no longer legal", () => {
    expect(resolvePremove({ from: 9, to: 13 }, [move(10, 14)])).toBeNull();
    expect(resolvePremove({ from: 9, to: 13 }, [])).toBeNull();
  });

  it("respects mandatory capture: a premoved quiet move is rejected when a capture is forced", () => {
    // The opponent's reply created a capture, so legalMoves only contains captures.
    const forced = [move(10, 19, [14])];
    expect(resolvePremove({ from: 9, to: 13 }, forced)).toBeNull();
    expect(resolvePremove({ from: 10, to: 19 }, forced)).toBe(forced[0]);
  });

  it("prefers the longest capture path when several end on the same square", () => {
    const short = move(1, 18, [6]);
    const long = move(1, 18, [6, 10, 14]);
    expect(resolvePremove({ from: 1, to: 18 }, [short, long])).toBe(long);
  });
});

describe("samePremove", () => {
  it("compares both squares and handles null", () => {
    expect(samePremove({ from: 1, to: 2 }, { from: 1, to: 2 })).toBe(true);
    expect(samePremove({ from: 1, to: 2 }, { from: 1, to: 3 })).toBe(false);
    expect(samePremove(null, null)).toBe(true);
    expect(samePremove(null, { from: 1, to: 2 })).toBe(false);
  });
});
