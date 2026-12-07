import { describe, expect, it } from "vitest";
import { parseFenForDisplay, WHITE_FIRST_START_FEN, squareToDisplayCell } from "../board/coords";
import { boardPalette, encodeGameGif, rasterizeBoard } from "./boardRaster";

const start = parseFenForDisplay(WHITE_FIRST_START_FEN).pieces;

describe("rasterizeBoard", () => {
  const size = 80; // 10px cells keep the maths easy
  const centreIndex = (px: Uint8Array, square: number, orientation: "light" | "dark") => {
    const { displayRow, displayCol } = squareToDisplayCell(square, orientation);
    return px[(displayRow * 10 + 5) * size + displayCol * 10 + 5];
  };

  it("produces size x size palette indices within the palette", () => {
    const px = rasterizeBoard({ pieces: start }, "light", size);
    expect(px.length).toBe(size * size);
    expect(Math.max(...px)).toBeLessThan(boardPalette("brown").length);
  });

  it("draws light and dark discs on their squares, honouring the orientation", () => {
    const light = rasterizeBoard({ pieces: start }, "light", size);
    const flipped = rasterizeBoard({ pieces: start }, "dark", size);
    const LP_FILL = 4;
    const DP_FILL = 7;
    expect(centreIndex(light, 1, "light")).toBe(LP_FILL);
    expect(centreIndex(light, 32, "light")).toBe(DP_FILL);
    expect(centreIndex(flipped, 1, "dark")).toBe(LP_FILL);
    expect(centreIndex(flipped, 32, "dark")).toBe(DP_FILL);
    // The pictures differ because the board is turned around.
    expect(Buffer.from(light).equals(Buffer.from(flipped))).toBe(false);
  });

  it("marks kings with a crown and tints the last move", () => {
    const px = rasterizeBoard(
      { pieces: [{ square: 14, color: "light", kind: "king" }], lastMove: { from: 10, to: 14 } },
      "light",
      size,
    );
    expect(centreIndex(px, 14, "light")).toBe(10); // crown colour at the centre
    const { displayRow, displayCol } = squareToDisplayCell(10, "light");
    // Corner pixel of the origin square carries the highlighted dark-square colour.
    expect(px[displayRow * 10 * size + displayCol * 10 + 1]).toBe(3);
    // Empty untinted dark square keeps the plain colour.
    const other = squareToDisplayCell(1, "light");
    expect(px[other.displayRow * 10 * size + other.displayCol * 10 + 1]).toBe(1);
  });
});

describe("encodeGameGif", () => {
  it("encodes one frame per position as a GIF", () => {
    const gif = encodeGameGif(
      [
        { pieces: start, delayMs: 800 },
        { pieces: start.slice(1), lastMove: { from: 1, to: 5 }, delayMs: 1500 },
      ],
      { orientation: "light", theme: "brown", size: 64 },
    );
    expect(String.fromCharCode(...gif.slice(0, 6))).toBe("GIF89a");
    expect(gif[gif.length - 1]).toBe(0x3b);
    expect(gif.length).toBeGreaterThan(200);
  });
});
