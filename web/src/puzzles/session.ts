import type { PuzzleRecord } from "./data";

export interface MoveLike {
  long_notation: string;
  short_notation?: string;
  notation?: string;
  from?: number;
  to?: number;
  path?: number[];
}

/** True when `move` is the expected solution move (long notation is canonical). */
export function movesMatch(expected: string, move: MoveLike): boolean {
  return (
    move.long_notation === expected || move.notation === expected || move.short_notation === expected
  );
}

export type RunStatus = "solving" | "wrong" | "solved" | "revealed";

export type AttemptResult =
  | { kind: "wrong" }
  | { kind: "correct"; reply: string | null; finished: boolean };

/**
 * Pure state machine for one puzzle attempt. The UI owns the board; this class only decides
 * whether a move is part of the solution and what the opponent answers.
 */
export class PuzzleRun {
  readonly puzzle: PuzzleRecord;
  /** Index into `puzzle.solution` of the next expected move (always a player move while solving). */
  step = 0;
  status: RunStatus = "solving";
  /** True once the solver played a wrong move, asked for the solution, or ran out of time. */
  failed = false;
  mistakes = 0;
  hintLevel = 0;

  constructor(puzzle: PuzzleRecord) {
    this.puzzle = puzzle;
  }

  expected(): string | undefined {
    return this.puzzle.solution[this.step];
  }

  get playerMovesDone(): number {
    return Math.ceil(this.step / 2);
  }

  get playerMovesTotal(): number {
    return Math.ceil(this.puzzle.solution.length / 2);
  }

  get active(): boolean {
    return this.status === "solving" || this.status === "wrong";
  }

  /** Try a player move. A correct move also advances past the scripted opponent reply. */
  attempt(move: MoveLike): AttemptResult {
    const expected = this.expected();
    if (!this.active || expected === undefined || !movesMatch(expected, move)) {
      if (this.active) {
        this.status = "wrong";
        this.failed = true;
        this.mistakes += 1;
      }
      return { kind: "wrong" };
    }
    this.status = "solving";
    this.hintLevel = 0;
    this.step += 1;
    let reply: string | null = null;
    if (this.step < this.puzzle.solution.length) {
      reply = this.puzzle.solution[this.step];
      this.step += 1;
    }
    const finished = this.step >= this.puzzle.solution.length;
    if (finished) this.status = "solved";
    return { kind: "correct", reply, finished };
  }

  /** Highlight escalation: 1 = piece to move, 2 = full move. */
  nextHint(): 1 | 2 {
    this.hintLevel = Math.min(2, this.hintLevel + 1);
    return this.hintLevel as 1 | 2;
  }

  /** Give up: the remaining moves are returned so the UI can play them. */
  reveal(): string[] {
    const rest = this.puzzle.solution.slice(this.step);
    if (this.active) {
      this.failed = true;
      this.status = "revealed";
      this.step = this.puzzle.solution.length;
    }
    return rest;
  }
}
