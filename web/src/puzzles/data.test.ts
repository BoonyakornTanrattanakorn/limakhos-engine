import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { callWasm } from "../study/wasmTestHelper";
import {
  PUZZLE_THEMES,
  buildDatabase,
  parsePuzzleFile,
  playerMoveCount,
  puzzlePlayerColor,
  type PuzzleRecord,
} from "./data";

const raw = JSON.parse(
  readFileSync(resolve(__dirname, "..", "..", "public", "puzzles", "puzzles.json"), "utf8"),
) as unknown;
const puzzles = parsePuzzleFile(raw);

describe("parsePuzzleFile", () => {
  it("drops malformed rows and duplicate ids", () => {
    const good = {
      id: "a1",
      fen: "W:W1:B32",
      setup: "1-5",
      solution: ["32-28"],
      rating: 1000,
      themes: ["short"],
    };
    const parsed = parsePuzzleFile({
      puzzles: [
        good,
        { ...good },
        { ...good, id: "b2", solution: [] },
        { ...good, id: "c3", setup: "nonsense" },
        { ...good, id: "d4", fen: "x" },
        { ...good, id: "e5", rating: "high" },
        null,
        { ...good, id: "f6" },
      ],
    });
    expect(parsed.map((p) => p.id)).toEqual(["a1", "f6"]);
    expect(parsePuzzleFile(null)).toEqual([]);
    expect(parsePuzzleFile({ puzzles: "x" })).toEqual([]);
    expect(buildDatabase(parsed).byId.get("f6")?.id).toBe("f6");
  });

  it("derives the solver colour and move count", () => {
    expect(puzzlePlayerColor("W:W1:B32")).toBe("dark");
    expect(puzzlePlayerColor("B:W1:B32")).toBe("light");
    const p = { solution: ["a", "b", "c"] } as unknown as PuzzleRecord;
    expect(playerMoveCount(p)).toBe(2);
  });
});

describe("generated puzzle set (public/puzzles/puzzles.json)", () => {
  it("is large, has unique ids and only known themes", () => {
    expect(puzzles.length).toBeGreaterThanOrEqual(500);
    expect(puzzles.length).toBe((raw as { puzzles: unknown[] }).puzzles.length);
    const known = new Set<string>(PUZZLE_THEMES);
    for (const p of puzzles) {
      for (const t of p.themes) expect(known.has(t), `${p.id}: ${t}`).toBe(true);
    }
    const ratings = puzzles.map((p) => p.rating);
    expect(Math.min(...ratings)).toBeLessThan(1100);
    expect(Math.max(...ratings)).toBeGreaterThan(1800);
  });

  it("every puzzle replays legally in the WASM rules engine (setup, then alternating solution)", async () => {
    for (const puzzle of puzzles) {
      const start = await callWasm({ cmd: "inspect", fen: puzzle.fen });
      expect(start.ok, `${puzzle.id} fen`).toBe("snapshot");
      if (start.ok !== "snapshot") continue;
      expect(start.fen).toBe(puzzle.fen);

      let fen = start.fen;
      let side = start.side_to_move;
      const hashes = [start.hash];
      const moves = [puzzle.setup, ...puzzle.solution];
      for (let i = 0; i < moves.length; i++) {
        const res = await callWasm({ cmd: "apply_move", fen, move: moves[i], history_hashes: hashes });
        expect(res.ok, `${puzzle.id} move ${i} (${moves[i]})`).toBe("move_applied");
        if (res.ok !== "move_applied") break;
        // The notation stored in the file must be the canonical long notation.
        expect(res.applied.long_notation).toBe(moves[i]);
        // Moves alternate sides, setup first.
        expect(res.snapshot.side_to_move).not.toBe(side);
        side = res.snapshot.side_to_move;
        fen = res.snapshot.fen;
        hashes.push(res.snapshot.hash);
      }
      // The solver is the side that did not make the setup (blunder) move.
      expect(puzzlePlayerColor(puzzle.fen)).not.toBe(start.side_to_move);
    }
  }, 120_000);

  it("the first solution move is the engine's best move for (nearly) all sampled puzzles", async () => {
    const sample = puzzles.filter((_, i) => i % 40 === 0);
    expect(sample.length).toBeGreaterThanOrEqual(30);
    let agree = 0;
    const disagreements: string[] = [];
    for (const puzzle of sample) {
      const afterSetup = await callWasm({ cmd: "apply_move", fen: puzzle.fen, move: puzzle.setup });
      if (afterSetup.ok !== "move_applied") throw new Error(`${puzzle.id}: setup illegal`);
      await callWasm({ cmd: "clear_cache" });
      const scored = await callWasm({
        cmd: "score_moves",
        fen: afterSetup.snapshot.fen,
        max_depth: 12,
        max_nodes: 1_000_000,
      });
      expect(scored.ok).toBe("move_scores");
      if (scored.ok !== "move_scores") continue;
      expect(scored.legal_count, `${puzzle.id} must not be a forced move`).toBeGreaterThanOrEqual(2);
      if (scored.moves[0].long_notation === puzzle.solution[0]) agree += 1;
      else disagreements.push(puzzle.id);
    }
    // The generator verified every puzzle with a deeper native search; the in-browser search is
    // not bit-identical (different node budget / transposition table), so allow a small slack.
    expect(agree / sample.length, `disagreements: ${disagreements.join(",")}`).toBeGreaterThanOrEqual(0.9);
  }, 180_000);
});
