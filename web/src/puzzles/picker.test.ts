import { describe, expect, it } from "vitest";
import type { PuzzleRecord } from "./data";
import { pickPuzzle, stormTarget, streakTarget } from "./picker";

const make = (n: number): PuzzleRecord[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `p${i}`,
    fen: "W:W1:B32",
    setup: "1-5",
    solution: ["32-28"],
    rating: 800 + i * 10,
    themes: i % 2 === 0 ? ["short"] : ["long", "sacrifice"],
  }));

describe("pickPuzzle", () => {
  const puzzles = make(100); // ratings 800..1790

  it("picks near the target rating", () => {
    for (let s = 0; s < 20; s++) {
      const rng = () => (s + 0.5) / 20;
      const p = pickPuzzle(puzzles, { target: 1300, rng })!;
      expect(Math.abs(p.rating - 1300)).toBeLessThanOrEqual(60);
    }
  });

  it("filters by theme and excludes recent ids when possible", () => {
    const sac = pickPuzzle(puzzles, { target: 1000, theme: "sacrifice", rng: () => 0 })!;
    expect(sac.themes).toContain("sacrifice");
    const exclude = new Set([sac.id]);
    const next = pickPuzzle(puzzles, { target: 1000, theme: "sacrifice", exclude, rng: () => 0 })!;
    expect(next.id).not.toBe(sac.id);
  });

  it("falls back to excluded puzzles when everything was attempted, and handles empty sets", () => {
    const all = new Set(puzzles.map((p) => p.id));
    expect(pickPuzzle(puzzles, { target: 1000, exclude: all })).not.toBeNull();
    expect(pickPuzzle(puzzles, { target: 1000, theme: "nope" })).toBeNull();
    expect(pickPuzzle([], { target: 1000 })).toBeNull();
  });
});

describe("difficulty ramps", () => {
  it("streak and storm targets increase and are capped", () => {
    expect(streakTarget(5)).toBeGreaterThan(streakTarget(0));
    expect(stormTarget(5)).toBeGreaterThan(stormTarget(0));
    expect(streakTarget(1000)).toBeLessThanOrEqual(2300);
    expect(stormTarget(1000)).toBeLessThanOrEqual(2300);
  });
});
