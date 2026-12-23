import { describe, expect, it } from "vitest";
import type { PuzzleRecord } from "./data";
import { PuzzleRun, movesMatch } from "./session";

const puzzle: PuzzleRecord = {
  id: "abc12",
  fen: "B:W1,6,10,11:B18,19,26",
  setup: "26-22",
  solution: ["10-15", "19x10", "6x15x22x31"],
  rating: 1500,
  themes: ["sacrifice"],
};

const mv = (long: string, extra: Record<string, string> = {}) => ({ long_notation: long, ...extra });

describe("movesMatch", () => {
  it("accepts long, short and disambiguated notation", () => {
    expect(movesMatch("6x15x22x31", mv("6x15x22x31"))).toBe(true);
    expect(movesMatch("6x31", { long_notation: "x", short_notation: "6x31" })).toBe(true);
    expect(movesMatch("6x31", { long_notation: "x", notation: "6x31" })).toBe(true);
    expect(movesMatch("10-15", mv("10-14"))).toBe(false);
  });
});

describe("PuzzleRun", () => {
  it("plays through the solution and answers with scripted replies", () => {
    const run = new PuzzleRun(puzzle);
    expect(run.playerMovesTotal).toBe(2);
    const first = run.attempt(mv("10-15"));
    expect(first).toEqual({ kind: "correct", reply: "19x10", finished: false });
    expect(run.step).toBe(2);
    expect(run.playerMovesDone).toBe(1);
    const second = run.attempt(mv("6x15x22x31"));
    expect(second).toEqual({ kind: "correct", reply: null, finished: true });
    expect(run.status).toBe("solved");
    expect(run.failed).toBe(false);
  });

  it("a wrong move marks the run failed but allows retrying the same step", () => {
    const run = new PuzzleRun(puzzle);
    expect(run.attempt(mv("1-5"))).toEqual({ kind: "wrong" });
    expect(run.status).toBe("wrong");
    expect(run.failed).toBe(true);
    expect(run.mistakes).toBe(1);
    expect(run.step).toBe(0);
    const ok = run.attempt(mv("10-15"));
    expect(ok.kind).toBe("correct");
    expect(run.status).toBe("solving");
    expect(run.failed).toBe(true); // stays failed: no rating gain for this puzzle
  });

  it("solutions ending with an opponent reply finish after the reply", () => {
    const run = new PuzzleRun({ ...puzzle, solution: ["10-15", "19x10"] });
    expect(run.attempt(mv("10-15"))).toEqual({ kind: "correct", reply: "19x10", finished: true });
    expect(run.status).toBe("solved");
  });

  it("hints escalate to level 2 and reset after a correct move", () => {
    const run = new PuzzleRun(puzzle);
    expect(run.nextHint()).toBe(1);
    expect(run.nextHint()).toBe(2);
    expect(run.nextHint()).toBe(2);
    run.attempt(mv("10-15"));
    expect(run.hintLevel).toBe(0);
  });

  it("reveal returns the remaining moves and counts as a failure", () => {
    const run = new PuzzleRun(puzzle);
    run.attempt(mv("10-15"));
    const rest = run.reveal();
    expect(rest).toEqual(["6x15x22x31"]);
    expect(run.status).toBe("revealed");
    expect(run.failed).toBe(true);
    expect(run.attempt(mv("6x15x22x31")).kind).toBe("wrong");
    expect(run.mistakes).toBe(0);
  });
});
