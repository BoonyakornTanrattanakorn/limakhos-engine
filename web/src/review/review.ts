import type { Color, GameOutcome, MoveScoresResult, ScoredMove } from "../engine/types";
import { matchOpeningHistory } from "../study/openings";
import {
  classifyMove,
  summarizeSide,
  winPercent,
  type MoveClass,
  type SideSummary,
} from "./classify";

/** One position of the game to review (index 0 is the start, index n is after the last move). */
export interface ReviewPlyInput {
  fen: string;
  hash: string;
  /** Notation of the move that led here (null for the starting position). */
  notation: string | null;
}

export interface ReviewPreset {
  id: "quick" | "standard" | "deep";
  maxDepth: number;
  maxNodes: number;
  /** Safety net per position so a slow device cannot stall the whole review. */
  maxTimeMs: number;
}

export const REVIEW_PRESETS: ReviewPreset[] = [
  { id: "quick", maxDepth: 8, maxNodes: 100_000, maxTimeMs: 1500 },
  { id: "standard", maxDepth: 11, maxNodes: 400_000, maxTimeMs: 3000 },
  { id: "deep", maxDepth: 14, maxNodes: 1_500_000, maxTimeMs: 8000 },
];

/** Minimal engine surface the reviewer needs (implemented by `MakhosEngineClient`). */
export interface ReviewEngine {
  scoreMoves(
    fen: string,
    opts: {
      maxDepth?: number;
      maxNodes?: number;
      maxTimeMs?: number;
      historyHashes?: string[];
      moves?: string[];
      lane?: number;
    },
  ): Promise<MoveScoresResult>;
}

export interface BestMoveRef {
  notation: string;
  longNotation: string;
  from: number;
  to: number;
  path: number[];
  scoreCp: number;
  pv: string[];
}

/** Engine verdict for one position (what is best *here*, for the side to move). */
export interface PositionReview {
  ply: number;
  sideToMove: Color;
  legalCount: number;
  /** Best-line score from Light's perspective (cp); terminal positions use +-WIN. */
  scoreLightCp: number;
  /** Forced win/loss distance in full moves for the side to move, when known. */
  mateIn: number | null;
  /** Light's win probability (0..100). */
  lightWinPercent: number;
  best: BestMoveRef | null;
  outcome: GameOutcome;
}

export interface MoveReview {
  /** Timeline index after this move (1-based ply). */
  ply: number;
  color: Color;
  notation: string;
  /** Squares of the played move (used to place the quality badge on the board). */
  from: number;
  to: number;
  cls: MoveClass;
  lossWinPercent: number;
  accuracy: number | null;
  /** Score of the played move (mover perspective, cp). */
  playedScoreCp: number;
  /** Score of the engine's best move (mover perspective, cp). */
  bestScoreCp: number;
  /** Engine best move at the position before the move; null when the played move was best/forced. */
  betterMove: BestMoveRef | null;
  isBook: boolean;
}

export interface GameReview {
  positions: PositionReview[];
  moves: MoveReview[];
  summary: Record<Color, SideSummary>;
  preset: ReviewPreset["id"];
}

export interface ReviewProgress {
  done: number;
  total: number;
}

const TERMINAL_SCORE_CP = 30_000;

export class ReviewCancelledError extends Error {
  constructor() {
    super("Review cancelled");
    this.name = "ReviewCancelledError";
  }
}

function sameMove(m: ScoredMove, token: string): boolean {
  return m.notation === token || m.long_notation === token || m.short_notation === token;
}

function toBestRef(m: ScoredMove): BestMoveRef {
  return {
    notation: m.notation,
    longNotation: m.long_notation,
    from: m.from,
    to: m.to,
    path: m.path,
    scoreCp: m.score_cp,
    pv: m.pv_notations,
  };
}

function terminalScoreLight(outcome: GameOutcome): number {
  if (outcome.type === "win") return outcome.winner === "light" ? TERMINAL_SCORE_CP : -TERMINAL_SCORE_CP;
  return 0;
}

/** True when the first `ply` notations of the game are a prefix of a known opening line. */
export function isBookPrefix(notations: string[], ply: number): boolean {
  if (ply < 1 || ply > notations.length) return false;
  return matchOpeningHistory(notations.slice(0, ply)).matchingLines.length > 0;
}

/**
 * Pure assembly of per-position engine results into a full game review.
 * `scores[i]` is the all-move search of position `i` (0..n); `notations[i]` is the move played from it.
 */
export function assembleReview(
  plies: ReviewPlyInput[],
  scores: MoveScoresResult[],
  preset: ReviewPreset["id"],
  useBook: boolean,
): GameReview {
  const notations = plies.slice(1).map((p) => p.notation ?? "");
  const positions: PositionReview[] = [];
  const moves: MoveReview[] = [];

  for (let i = 0; i < plies.length; i++) {
    const res = scores[i];
    const top = res.moves[0] ?? null;
    const side = res.side_to_move;
    let scoreLightCp: number;
    let mateIn: number | null = null;
    if (top) {
      scoreLightCp = side === "light" ? top.score_cp : -top.score_cp;
      mateIn = top.mate_in;
    } else {
      // Game over (or nothing searchable): the side to move has lost / drawn.
      scoreLightCp = terminalScoreLight(res.outcome);
    }
    positions.push({
      ply: i,
      sideToMove: side,
      legalCount: res.legal_count,
      scoreLightCp,
      mateIn,
      lightWinPercent: winPercent(scoreLightCp),
      best: top ? toBestRef(top) : null,
      outcome: res.outcome,
    });
  }

  for (let i = 0; i < notations.length; i++) {
    const res = scores[i];
    const token = notations[i];
    const top = res.moves[0];
    const playedIdx = res.moves.findIndex((m) => sameMove(m, token));
    if (!top || playedIdx < 0) {
      // Could not score this move (should not happen); keep the review consistent anyway.
      continue;
    }
    const played = res.moves[playedIdx];
    const playedIsBest = playedIdx === 0 || played.score_cp >= top.score_cp;
    // Moves are sorted best-first, so the runner-up is the first move other than the played one.
    const runnerUp = playedIsBest ? (res.moves.find((_, idx) => idx !== playedIdx) ?? null) : null;
    const isBook = useBook && isBookPrefix(notations, i + 1);
    const verdict = classifyMove({
      legalCount: res.legal_count,
      bestScoreCp: top.score_cp,
      playedScoreCp: played.score_cp,
      secondBestScoreCp: runnerUp ? runnerUp.score_cp : null,
      playedIsBest,
      materialTroughCp: played.material_trough,
      materialEndCp: played.material_end,
      isBook,
    });
    moves.push({
      ply: i + 1,
      color: res.side_to_move,
      notation: played.notation,
      from: played.from,
      to: played.to,
      cls: verdict.cls,
      lossWinPercent: verdict.lossWinPercent,
      accuracy: verdict.accuracy,
      playedScoreCp: played.score_cp,
      bestScoreCp: top.score_cp,
      betterMove: playedIsBest || res.legal_count <= 1 ? null : toBestRef(top),
      isBook,
    });
  }

  return {
    positions,
    moves,
    summary: {
      light: summarizeSide(moves.filter((m) => m.color === "light")),
      dark: summarizeSide(moves.filter((m) => m.color === "dark")),
    },
    preset,
  };
}

export interface RunReviewOptions {
  preset: ReviewPreset;
  /** Parallel worker lanes (each keeps its own transposition table). */
  lanes?: number;
  useBook?: boolean;
  onProgress?: (p: ReviewProgress) => void;
  isCancelled?: () => boolean;
}

/**
 * Search every position of the game and classify each move. Positions are distributed over
 * `lanes` independent workers so the UI thread never blocks; consecutive positions on the same
 * lane reuse that worker's transposition table.
 */
export async function runGameReview(
  engine: ReviewEngine,
  plies: ReviewPlyInput[],
  opts: RunReviewOptions,
): Promise<GameReview> {
  const total = plies.length;
  const lanes = Math.max(1, Math.min(opts.lanes ?? 1, total));
  const scores: MoveScoresResult[] = new Array(total);
  let next = 0;
  let done = 0;
  opts.onProgress?.({ done, total });

  const worker = async (lane: number) => {
    for (;;) {
      if (opts.isCancelled?.()) throw new ReviewCancelledError();
      const idx = next++;
      if (idx >= total) return;
      const res = await engine.scoreMoves(plies[idx].fen, {
        maxDepth: opts.preset.maxDepth,
        maxNodes: opts.preset.maxNodes,
        maxTimeMs: opts.preset.maxTimeMs,
        historyHashes: plies.slice(0, idx + 1).map((p) => p.hash),
        lane,
      });
      if (opts.isCancelled?.()) throw new ReviewCancelledError();
      scores[idx] = res;
      done += 1;
      opts.onProgress?.({ done, total });
    }
  };

  await Promise.all(Array.from({ length: lanes }, (_, lane) => worker(lane)));
  return assembleReview(plies, scores, opts.preset.id, opts.useBook ?? false);
}

/** Convert a side's Light-perspective eval into text such as `+1.20`, `-0.40` or `#3`. */
export function formatPositionEval(pos: PositionReview): string {
  if (pos.mateIn !== null) {
    const lightMate = pos.sideToMove === "light" ? pos.mateIn : -pos.mateIn;
    return lightMate > 0 ? `#${lightMate}` : `-#${Math.abs(lightMate)}`;
  }
  if (pos.outcome.type === "win") return pos.outcome.winner === "light" ? "1-0" : "0-1";
  if (pos.outcome.type === "draw") return "½-½";
  const pawns = pos.scoreLightCp / 100;
  return `${pawns > 0.005 ? "+" : ""}${pawns.toFixed(2)}`;
}
