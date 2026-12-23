/**
 * Glicko (v1) rating for the puzzle trainer. The puzzle is treated as an opponent with a fixed,
 * small deviation; the solver's deviation shrinks as they play, so the first puzzles move the
 * rating a lot and later ones less (like lichess).
 */
export interface PuzzleRating {
  rating: number;
  /** Rating deviation: uncertainty of `rating`. */
  rd: number;
}

export const INITIAL_PUZZLE_RATING: PuzzleRating = { rating: 1500, rd: 300 };
export const PUZZLE_OPPONENT_RD = 60;
export const MIN_RD = 55;
export const MIN_RATING = 400;
export const MAX_RATING = 3200;

const Q = Math.LN10 / 400;

function g(rd: number): number {
  return 1 / Math.sqrt(1 + (3 * Q * Q * rd * rd) / (Math.PI * Math.PI));
}

/** Expected score of a player rated `r` (deviation `rd`) against a puzzle rated `puzzleRating`. */
export function expectedScore(r: number, puzzleRating: number, opponentRd = PUZZLE_OPPONENT_RD): number {
  return 1 / (1 + Math.pow(10, (-g(opponentRd) * (r - puzzleRating)) / 400));
}

export interface RatingUpdate {
  next: PuzzleRating;
  /** Rounded change of the displayed rating (`Math.round(next) - Math.round(prev)`). */
  delta: number;
}

export function updatePuzzleRating(
  prev: PuzzleRating,
  puzzleRating: number,
  solved: boolean,
): RatingUpdate {
  const gj = g(PUZZLE_OPPONENT_RD);
  const e = expectedScore(prev.rating, puzzleRating);
  const dSquaredInv = Q * Q * gj * gj * e * (1 - e);
  const precision = 1 / (prev.rd * prev.rd) + dSquaredInv;
  const score = solved ? 1 : 0;
  const rating = Math.min(MAX_RATING, Math.max(MIN_RATING, prev.rating + (Q / precision) * gj * (score - e)));
  const rd = Math.max(MIN_RD, Math.sqrt(1 / precision));
  const next = { rating, rd };
  return { next, delta: Math.round(rating) - Math.round(prev.rating) };
}
