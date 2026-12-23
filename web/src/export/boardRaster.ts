import type { Color, PieceDto } from "../engine/types";
import { displayCellToSquare, squareToDisplayCell } from "../board/coords";
import type { BoardTheme } from "../ui/prefs";
import { BOARD_THEMES } from "../ui/prefs";
import { encodeGif, type Rgb } from "./gif";

/**
 * Software rasteriser for board positions: draws plain indexed-colour frames (squares, last-move
 * tint, discs and king marks) that feed the GIF encoder. No canvas or DOM required.
 */

export interface RasterFrame {
  /** Pieces on the board. */
  pieces: ReadonlyArray<PieceDto>;
  /** Squares tinted as the last move (origin and destination). */
  lastMove?: { from: number; to: number } | null;
}

// Palette slots.
const LIGHT_SQ = 0;
const DARK_SQ = 1;
const LIGHT_SQ_HI = 2;
const DARK_SQ_HI = 3;
const LP_FILL = 4;
const LP_EDGE = 5;
const LP_RING = 6;
const DP_FILL = 7;
const DP_EDGE = 8;
const DP_RING = 9;
const CROWN = 10;
const CROWN_EDGE = 11;
const PALETTE_SIZE = 12;

function hexToRgb(hex: string): Rgb {
  const n = parseInt(hex.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function blend(base: Rgb, over: Rgb, alpha: number): Rgb {
  return [
    Math.round(base[0] * (1 - alpha) + over[0] * alpha),
    Math.round(base[1] * (1 - alpha) + over[1] * alpha),
    Math.round(base[2] * (1 - alpha) + over[2] * alpha),
  ];
}

export function boardPalette(theme: BoardTheme): Rgb[] {
  const def = BOARD_THEMES.find((t) => t.id === theme) ?? BOARD_THEMES[0];
  const light = hexToRgb(def.lightHex);
  const dark = hexToRgb(def.darkHex);
  const tint: Rgb = [155, 199, 0];
  const palette: Rgb[] = new Array(PALETTE_SIZE);
  palette[LIGHT_SQ] = light;
  palette[DARK_SQ] = dark;
  palette[LIGHT_SQ_HI] = blend(light, tint, 0.41);
  palette[DARK_SQ_HI] = blend(dark, tint, 0.41);
  palette[LP_FILL] = [242, 235, 219];
  palette[LP_EDGE] = [110, 95, 69];
  palette[LP_RING] = [201, 184, 152];
  palette[DP_FILL] = [51, 52, 58];
  palette[DP_EDGE] = [20, 20, 22];
  palette[DP_RING] = [93, 96, 107];
  palette[CROWN] = [229, 178, 70];
  palette[CROWN_EDGE] = [138, 97, 22];
  return palette;
}

/** Paint one position into palette indices (`size * size`, row-major). */
export function rasterizeBoard(
  frame: RasterFrame,
  orientation: Color,
  size: number,
): Uint8Array {
  const px = new Uint8Array(size * size);
  const cell = size / 8;
  const hi = new Set<number>();
  if (frame.lastMove) {
    hi.add(frame.lastMove.from);
    hi.add(frame.lastMove.to);
  }

  const displayPiece = new Map<number, PieceDto>(); // key = displayRow * 8 + displayCol
  const tinted = new Set<number>();
  for (const p of frame.pieces) {
    const { displayRow, displayCol } = squareToDisplayCell(p.square, orientation);
    displayPiece.set(displayRow * 8 + displayCol, p);
  }
  for (const sq of hi) {
    const { displayRow, displayCol } = squareToDisplayCell(sq, orientation);
    tinted.add(displayRow * 8 + displayCol);
  }

  for (let y = 0; y < size; y++) {
    const row = Math.min(7, Math.floor(y / cell));
    const dy = (y + 0.5) / cell - row - 0.5;
    for (let x = 0; x < size; x++) {
      const col = Math.min(7, Math.floor(x / cell));
      const key = row * 8 + col;
      const isDarkSquare = displayCellToSquare(row, col, orientation) !== null;
      const tint = tinted.has(key);
      let idx = isDarkSquare
        ? tint
          ? DARK_SQ_HI
          : DARK_SQ
        : LIGHT_SQ;
      const piece = displayPiece.get(key);
      if (piece) {
        const dx = (x + 0.5) / cell - col - 0.5;
        const r = Math.hypot(dx, dy);
        if (r <= 0.43) {
          const isLight = piece.color === "light";
          if (r > 0.395) idx = isLight ? LP_EDGE : DP_EDGE;
          else if (r > 0.255 && r < 0.29) idx = isLight ? LP_RING : DP_RING;
          else idx = isLight ? LP_FILL : DP_FILL;
          if (piece.kind === "king") {
            if (r <= 0.2) idx = r > 0.165 ? CROWN_EDGE : CROWN;
          }
        }
      }
      px[y * size + x] = idx;
    }
  }
  return px;
}

export interface GifFrameSpec extends RasterFrame {
  /** Display time in ms. */
  delayMs: number;
}

/** Encode a sequence of positions as an animated GIF. */
export function encodeGameGif(
  frames: ReadonlyArray<GifFrameSpec>,
  opts: { orientation: Color; theme: BoardTheme; size?: number },
): Uint8Array {
  const size = opts.size ?? 400;
  return encodeGif({
    width: size,
    height: size,
    palette: boardPalette(opts.theme),
    frames: frames.map((f) => rasterizeBoard(f, opts.orientation, size)),
    delaysCs: frames.map((f) => f.delayMs / 10),
    loop: 0,
  });
}
