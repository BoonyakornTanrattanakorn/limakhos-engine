import type { Color, MoveDto, PieceDto } from "../engine/types";
import { squareToRowCol } from "./coords";

/**
 * A single queued premove: the user picked a piece and a destination while it was the
 * opponent's turn. Only the end squares are stored; the real move (a capture path included)
 * is resolved against the legal moves once it is the user's turn.
 */
export interface Premove {
  from: number;
  to: number;
}

export function samePremove(a: Premove | null, b: Premove | null): boolean {
  if (a === null || b === null) return a === b;
  return a.from === b.from && a.to === b.to;
}

/**
 * Cheap plausibility check done while queueing (the position will change before the move
 * is played, so full legality cannot be known): the origin holds one of the user's pieces,
 * the destination is a different square not occupied by one of the user's own pieces, and
 * men never move backwards (Thai draughts men neither step nor capture backwards).
 */
export function canQueuePremove(
  pieces: ReadonlyArray<PieceDto>,
  color: Color,
  from: number,
  to: number,
): boolean {
  if (from === to) return false;
  if (from < 1 || from > 32 || to < 1 || to > 32) return false;
  const piece = pieces.find((p) => p.square === from);
  if (!piece || piece.color !== color) return false;
  const occupant = pieces.find((p) => p.square === to);
  if (occupant && occupant.color === color && occupant.square !== from) return false;
  if (piece.kind === "man") {
    const fromRow = squareToRowCol(from).row;
    const toRow = squareToRowCol(to).row;
    if (color === "light" ? toRow <= fromRow : toRow >= fromRow) return false;
  }
  return true;
}

/**
 * Resolve a premove against the legal moves of the position it now has to be played in.
 * Because `legalMoves` already enforces mandatory capture, a premoved quiet move is
 * rejected (returns `null`) whenever the opponent's move created a capture obligation.
 * When several capture paths end on the same square the longest one is chosen.
 */
export function resolvePremove(pm: Premove, legalMoves: ReadonlyArray<MoveDto>): MoveDto | null {
  const matches = legalMoves.filter((m) => m.from === pm.from && m.to === pm.to);
  if (matches.length === 0) return null;
  return matches.reduce((best, m) => (m.captures.length > best.captures.length ? m : best));
}
