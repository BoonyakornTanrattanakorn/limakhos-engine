import { describe, expect, it } from "vitest";
import type { MoveScoresResult, ScoredMove } from "../engine/types";
import { WHITE_FIRST_START_FEN } from "../board/coords";
import { callWasm } from "../study/wasmTestHelper";
import {
  REVIEW_PRESETS,
  ReviewCancelledError,
  assembleReview,
  formatPositionEval,
  isBookPrefix,
  runGameReview,
  type ReviewEngine,
  type ReviewPlyInput,
} from "./review";

function scored(
  notation: string,
  score: number,
  extra: Partial<ScoredMove> = {},
): ScoredMove {
  const [from, to] = notation.split(/[-x]/).map(Number);
  return {
    from,
    to,
    path: [from, to],
    captures: [],
    promotes: false,
    short_notation: notation,
    long_notation: notation,
    notation,
    score_cp: score,
    mate_in: null,
    pv_notations: [notation],
    material_trough: 0,
    material_end: 0,
    ...extra,
  };
}

function result(
  side: "light" | "dark",
  moves: ScoredMove[],
  outcome: MoveScoresResult["outcome"] = { type: "ongoing" },
): MoveScoresResult {
  return {
    depth: 8,
    nodes: 1000,
    legal_count: moves.length,
    side_to_move: side,
    outcome,
    moves,
  };
}

const wasmEngine: ReviewEngine = {
  async scoreMoves(fen, o) {
    const r = await callWasm({
      cmd: "score_moves",
      fen,
      max_depth: o.maxDepth,
      max_nodes: o.maxNodes,
      max_time_ms: o.maxTimeMs,
      history_hashes: o.historyHashes,
      moves: o.moves,
    });
    if (r.ok !== "move_scores") throw new Error(`unexpected ${r.ok}`);
    return r;
  },
};

describe("assembleReview", () => {
  const plies: ReviewPlyInput[] = [
    { fen: "a", hash: "0", notation: null },
    { fen: "b", hash: "1", notation: "6-10" },
    { fen: "c", hash: "2", notation: "27-23" },
    { fen: "d", hash: "3", notation: "10-15" },
  ];

  it("grades each move against the best move of its own position and flags the better alternative", () => {
    const review = assembleReview(
      plies,
      [
        result("light", [scored("6-10", 20), scored("7-11", 15), scored("5-9", -300)]),
        result("dark", [scored("26-22", 10), scored("27-23", -250), scored("28-24", -260)]),
        result("light", [scored("10-15", 5), scored("9-13", 0)]),
        result("dark", [scored("22-18", 0), scored("23-19", -5)]),
      ],
      "standard",
      false,
    );

    expect(review.positions).toHaveLength(4);
    expect(review.moves).toHaveLength(3);
    expect(review.moves[0].cls).toBe("best");
    expect(review.moves[0].betterMove).toBeNull();
    expect(review.moves[1].cls).toBe("blunder");
    expect(review.moves[1].betterMove?.notation).toBe("26-22");
    expect(review.moves[1].color).toBe("dark");
    expect(review.moves[2].ply).toBe(3);
    // Per-position evals are expressed from Light's perspective.
    expect(review.positions[0].scoreLightCp).toBe(20);
    expect(review.positions[1].scoreLightCp).toBe(-10);
    expect(review.summary.dark.counts.blunder).toBe(1);
    expect(review.summary.dark.accuracy).toBeLessThan(review.summary.light.accuracy);
  });

  it("uses terminal outcomes for the final position and handles forced moves", () => {
    const review = assembleReview(
      [
        { fen: "a", hash: "0", notation: null },
        { fen: "b", hash: "1", notation: "9x18" },
      ],
      [
        result("light", [scored("9x18", 29_990, { mate_in: 1 })]),
        result("dark", [], { type: "win", winner: "light", reason: "no_pieces" }),
      ],
      "quick",
      false,
    );
    expect(review.moves[0].cls).toBe("forced");
    expect(review.positions[1].scoreLightCp).toBe(30_000);
    expect(review.positions[1].best).toBeNull();
    expect(formatPositionEval(review.positions[1])).toBe("1-0");
    expect(formatPositionEval(review.positions[0])).toBe("#1");
  });

  it("matches played moves by long or short notation and skips ones it cannot resolve", () => {
    const build = (token: string) =>
      assembleReview(
        [
          { fen: "a", hash: "0", notation: null },
          { fen: "b", hash: "1", notation: token },
        ],
        [
          result("light", [
            scored("5x14x23", 40, { short_notation: "5x23", notation: "5x14x23" }),
            scored("5x14x21", 30, { short_notation: "5x21", notation: "5x14x21" }),
          ]),
          result("dark", [scored("1-5", 0)]),
        ],
        "quick",
        false,
      );
    expect(build("5x23").moves[0].notation).toBe("5x14x23");
    expect(build("5x14x21").moves[0].notation).toBe("5x14x21");
    expect(build("1-2").moves).toHaveLength(0);
  });
});

describe("opening book detection", () => {
  it("uses the same standard start FEN as the engine so book matching is enabled for normal games", async () => {
    const start = await callWasm({ cmd: "inspect" });
    expect(start.ok === "snapshot" && start.fen).toBe(WHITE_FIRST_START_FEN);
  });

  it("recognises prefixes of known lines and rejects deviations", () => {
    expect(isBookPrefix(["6-10", "27-23", "1-6"], 1)).toBe(true);
    expect(isBookPrefix(["6-10", "27-23", "1-6"], 3)).toBe(true);
    expect(isBookPrefix(["6-10", "13-17"], 2)).toBe(false);
    expect(isBookPrefix([], 0)).toBe(false);
  });
});

describe("runGameReview with the real WASM engine", () => {
  async function playGame(plyCount: number): Promise<ReviewPlyInput[]> {
    const start = await callWasm({ cmd: "inspect" });
    if (start.ok !== "snapshot") throw new Error("inspect failed");
    const plies: ReviewPlyInput[] = [{ fen: start.fen, hash: start.hash, notation: null }];
    const hashes = [start.hash];
    let fen = start.fen;
    for (let i = 0; i < plyCount; i++) {
      const ai = await callWasm({
        cmd: "ai_move",
        fen,
        level: i % 2 === 0 ? 3 : 5,
        seed: 42 + i,
        history_hashes: hashes,
      });
      if (ai.ok !== "ai_move" || !ai.chosen) break;
      const applied = await callWasm({
        cmd: "apply_move",
        fen,
        move: ai.chosen.long_notation,
        history_hashes: hashes,
      });
      if (applied.ok !== "move_applied") break;
      fen = applied.snapshot.fen;
      hashes.push(applied.snapshot.hash);
      plies.push({ fen, hash: applied.snapshot.hash, notation: applied.notation });
      if (applied.snapshot.outcome.type !== "ongoing") break;
    }
    return plies;
  }

  it("reviews a short engine game end to end with progress reporting", async () => {
    const plies = await playGame(24);
    expect(plies.length).toBeGreaterThan(10);
    const progress: number[] = [];
    const review = await runGameReview(wasmEngine, plies, {
      preset: REVIEW_PRESETS[0],
      lanes: 2,
      useBook: true,
      onProgress: (p) => progress.push(p.done),
    });

    expect(review.positions).toHaveLength(plies.length);
    expect(review.moves).toHaveLength(plies.length - 1);
    expect(progress[0]).toBe(0);
    expect(progress[progress.length - 1]).toBe(plies.length);
    expect(review.moves[0].cls).toBe("book");
    for (const side of ["light", "dark"] as const) {
      const { accuracy, counts, moves } = review.summary[side];
      expect(accuracy).toBeGreaterThanOrEqual(0);
      expect(accuracy).toBeLessThanOrEqual(100);
      expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(moves);
    }
    // Every non-terminal position reports a playable best move.
    expect(review.positions.slice(0, -1).every((p) => p.best !== null)).toBe(true);
  }, 120_000);

  it("separates the winning sacrifice from a losing alternative in a tactical position", async () => {
    // Puzzle km-01: 10-15! forces 19x10 and then 6x15x22x31 sweeps three men into a king.
    const fen = "W:W1,6,10,11:B18,19,26";
    const start = await callWasm({ cmd: "inspect", fen });
    if (start.ok !== "snapshot") throw new Error("inspect failed");
    const reviewMove = async (token: string) => {
      const applied = await callWasm({ cmd: "apply_move", fen: start.fen, move: token });
      if (applied.ok !== "move_applied") throw new Error("apply failed");
      return runGameReview(
        wasmEngine,
        [
          { fen: start.fen, hash: start.hash, notation: null },
          { fen: applied.snapshot.fen, hash: applied.snapshot.hash, notation: applied.notation },
        ],
        { preset: REVIEW_PRESETS[1] },
      );
    };
    const good = await reviewMove("10-15");
    expect(["best", "great", "brilliant"]).toContain(good.moves[0].cls);
    const bad = await reviewMove("11-15");
    expect(["mistake", "blunder"]).toContain(bad.moves[0].cls);
    expect(bad.moves[0].betterMove?.longNotation).toBe("10-15");
  }, 60_000);

  it("stops promptly when cancelled", async () => {
    const plies = await playGame(8);
    let calls = 0;
    const cancelled = runGameReview(wasmEngine, plies, {
      preset: REVIEW_PRESETS[0],
      isCancelled: () => calls++ > 2,
    });
    await expect(cancelled).rejects.toBeInstanceOf(ReviewCancelledError);
  });
});
