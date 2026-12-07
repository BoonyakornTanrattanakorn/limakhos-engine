/**
 * Move classification for post-game review ("Game Review").
 *
 * Every position is searched once with all legal moves scored from the mover's perspective, so
 * "engine best" and "played move" are directly comparable. Scores are converted to a win
 * probability and a move is graded by how much win probability it gave up.
 */

export type MoveClass =
  | "brilliant"
  | "great"
  | "best"
  | "excellent"
  | "good"
  | "book"
  | "inaccuracy"
  | "mistake"
  | "blunder"
  | "forced";

/** Display / iteration order, best to worst (forced and book sit beside the neutral grades). */
export const MOVE_CLASS_ORDER: readonly MoveClass[] = [
  "brilliant",
  "great",
  "best",
  "excellent",
  "good",
  "book",
  "inaccuracy",
  "mistake",
  "blunder",
  "forced",
];

/** Conventional annotation glyphs shown next to a move. */
export const MOVE_CLASS_GLYPH: Record<MoveClass, string> = {
  brilliant: "!!",
  great: "!",
  best: "★",
  excellent: "✓",
  good: "•",
  book: "B",
  inaccuracy: "?!",
  mistake: "?",
  blunder: "??",
  forced: "→",
};

/** Centipawns at which the win-probability curve is considered saturated (also caps mate scores). */
export const SCORE_CLAMP_CP = 1000;
/** Logistic scale: +150 cp (1.5 men) is ~73% for the side ahead. */
export const WIN_PROB_SCALE_CP = 150;

/** Win-probability loss thresholds (percentage points) between the best move and the played move. */
export const LOSS_THRESHOLDS = {
  /** Within this loss the played move counts as the engine's best (search noise / ties). */
  best: 0.5,
  excellent: 2,
  good: 5,
  inaccuracy: 10,
  mistake: 15,
} as const;

/** A "Great" move is the best move while the runner-up is at least this much worse (win % points). */
export const GREAT_GAP = 14;
/** A sacrifice must drop at least this much material (cp; one man = 100) along the best line... */
export const SACRIFICE_MIN_CP = 90;
/** ...and win back at least this much net material (a plain 1-for-1 exchange is not a sacrifice). */
export const SACRIFICE_NET_GAIN_CP = 90;
/**
 * Brilliant moves are only awarded when the position is not already this good for the mover,
 * unless the sacrifice is the only move that keeps the win (see {@link GREAT_GAP}).
 */
export const BRILLIANT_MAX_EVAL_BEFORE_CP = 450;
/** ...and the eval after the sacrifice must hold at least this much. */
export const BRILLIANT_MIN_EVAL_AFTER_CP = -60;
/** ...and the played move may trail the engine's best by at most this many win % points. */
export const BRILLIANT_MAX_LOSS = 3;

/** Win probability (0..100) for the side whose perspective `scoreCp` is expressed in. */
export function winPercent(scoreCp: number): number {
  const clamped = Math.max(-SCORE_CLAMP_CP, Math.min(SCORE_CLAMP_CP, scoreCp));
  return 100 / (1 + Math.exp(-clamped / WIN_PROB_SCALE_CP));
}

/** Per-move accuracy (0..100) from win-percent loss, following the chess.com style curve. */
export function moveAccuracy(lossWinPercent: number): number {
  const acc = 103.1668 * Math.exp(-0.04354 * Math.max(0, lossWinPercent)) - 3.1669;
  return Math.max(0, Math.min(100, acc));
}

export interface ClassifyInput {
  /** Number of legal moves in the position before the move. */
  legalCount: number;
  /** Best available score (mover perspective, cp). */
  bestScoreCp: number;
  /** Score of the move actually played (mover perspective, cp). */
  playedScoreCp: number;
  /** Score of the best move other than the played/best one when scoring best; else null. */
  secondBestScoreCp: number | null;
  /** True when the played move is the engine's top choice (or ties it). */
  playedIsBest: boolean;
  /** Relative material trough along the played move's best continuation (cp, negative = sacrifice). */
  materialTroughCp: number;
  /** Relative material at the end of the inspected continuation (cp). */
  materialEndCp: number;
  /** True when the move continues a known opening line. */
  isBook: boolean;
}

export interface Classification {
  cls: MoveClass;
  /** Win-probability points given up compared with the engine's best move (>= 0). */
  lossWinPercent: number;
  /** Per-move accuracy (0..100); null for moves excluded from accuracy (forced). */
  accuracy: number | null;
}

export function classifyMove(input: ClassifyInput): Classification {
  const bestWp = winPercent(input.bestScoreCp);
  const playedWp = winPercent(input.playedScoreCp);
  const loss = input.playedIsBest ? 0 : Math.max(0, bestWp - playedWp);

  if (input.legalCount <= 1) {
    return { cls: "forced", lossWinPercent: 0, accuracy: null };
  }

  if (input.isBook && loss <= LOSS_THRESHOLDS.inaccuracy) {
    return { cls: "book", lossWinPercent: loss, accuracy: moveAccuracy(loss) };
  }

  const done = (cls: MoveClass): Classification => ({
    cls,
    lossWinPercent: loss,
    accuracy: moveAccuracy(loss),
  });

  const nearBest = loss <= LOSS_THRESHOLDS.best;
  // The best move is the only one that keeps the evaluation (runner-up is clearly worse).
  const onlyMove =
    input.secondBestScoreCp !== null && bestWp - winPercent(input.secondBestScoreCp) >= GREAT_GAP;

  if (
    loss <= BRILLIANT_MAX_LOSS &&
    input.materialTroughCp <= -SACRIFICE_MIN_CP &&
    input.materialEndCp >= SACRIFICE_NET_GAIN_CP &&
    input.playedScoreCp >= BRILLIANT_MIN_EVAL_AFTER_CP &&
    (input.bestScoreCp <= BRILLIANT_MAX_EVAL_BEFORE_CP || onlyMove)
  ) {
    return done("brilliant");
  }

  if (nearBest) {
    return done(onlyMove ? "great" : "best");
  }

  if (loss <= LOSS_THRESHOLDS.excellent) return done("excellent");
  if (loss <= LOSS_THRESHOLDS.good) return done("good");
  if (loss <= LOSS_THRESHOLDS.inaccuracy) return done("inaccuracy");
  if (loss <= LOSS_THRESHOLDS.mistake) return done("mistake");
  return done("blunder");
}

export interface SideSummary {
  /** Mean per-move accuracy over non-forced moves (0..100), 100 when there were none. */
  accuracy: number;
  counts: Record<MoveClass, number>;
  moves: number;
}

export function emptyCounts(): Record<MoveClass, number> {
  return {
    brilliant: 0,
    great: 0,
    best: 0,
    excellent: 0,
    good: 0,
    book: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
    forced: 0,
  };
}

export function summarizeSide(
  moves: ReadonlyArray<{ cls: MoveClass; accuracy: number | null }>,
): SideSummary {
  const counts = emptyCounts();
  let total = 0;
  let n = 0;
  for (const m of moves) {
    counts[m.cls] += 1;
    if (m.accuracy !== null) {
      total += m.accuracy;
      n += 1;
    }
  }
  return {
    accuracy: n === 0 ? 100 : total / n,
    counts,
    moves: moves.length,
  };
}
