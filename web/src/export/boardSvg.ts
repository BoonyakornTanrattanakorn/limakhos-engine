import type { Color, PieceDto } from "../engine/types";
import { displayCellToSquare, squareToDisplayCell } from "../board/coords";
import { renderPieceSvg } from "../board/pieces";
import { BOARD_THEMES, type BoardTheme, type PieceSet } from "../ui/prefs";

export interface BoardSvgOptions {
  pieces: ReadonlyArray<PieceDto>;
  orientation: Color;
  theme: BoardTheme;
  pieceSet: PieceSet;
  lastMove?: { from: number; to: number } | null;
  showNumbers?: boolean;
  /** Pixel size of the (square) image. */
  size?: number;
}

/** Standalone SVG document (no external references) of a position, ready to be rasterised to PNG. */
export function buildBoardSvg(o: BoardSvgOptions): string {
  const size = o.size ?? 800;
  const cell = 100;
  const theme = BOARD_THEMES.find((t) => t.id === o.theme) ?? BOARD_THEMES[0];
  const parts: string[] = [];

  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const sq = displayCellToSquare(row, col, o.orientation);
      const fill = sq === null ? theme.lightHex : theme.darkHex;
      parts.push(`<rect x="${col * cell}" y="${row * cell}" width="${cell}" height="${cell}" fill="${fill}"/>`);
      if (sq !== null && o.lastMove && (sq === o.lastMove.from || sq === o.lastMove.to)) {
        parts.push(
          `<rect x="${col * cell}" y="${row * cell}" width="${cell}" height="${cell}" fill="rgba(155,199,0,0.41)"/>`,
        );
      }
      if (sq !== null && o.showNumbers) {
        parts.push(
          `<text x="${col * cell + 6}" y="${row * cell + 20}" font-size="17" font-family="sans-serif" font-weight="700" fill="${theme.lightHex}" opacity="0.8">${sq}</text>`,
        );
      }
    }
  }

  const seen = new Set<string>();
  for (const p of o.pieces) {
    const { displayRow, displayCol } = squareToDisplayCell(p.square, o.orientation);
    let svg = renderPieceSvg(p.color, p.kind, o.pieceSet);
    // Nested <svg>: place it, and keep each gradient <defs> only once.
    svg = svg.replace(
      /<svg class="[^"]*" viewBox="0 0 100 100" aria-hidden="true">/,
      `<svg x="${displayCol * cell}" y="${displayRow * cell}" width="${cell}" height="${cell}" viewBox="0 0 100 100">`,
    );
    const key = `${p.color}-${p.kind}`;
    if (seen.has(key)) svg = svg.replace(/<defs>[\s\S]*?<\/defs>/, "");
    seen.add(key);
    parts.push(svg);
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 800 800">${parts.join("")}</svg>`;
}
