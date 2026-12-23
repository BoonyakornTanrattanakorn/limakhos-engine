import { describe, expect, it } from "vitest";
import {
  INITIAL_PUZZLE_RATING,
  MIN_RD,
  expectedScore,
  updatePuzzleRating,
} from "./rating";

describe("puzzle rating (Glicko)", () => {
  it("expected score is 0.5 for equal ratings and monotonic", () => {
    expect(expectedScore(1500, 1500)).toBeCloseTo(0.5, 6);
    expect(expectedScore(1700, 1500)).toBeGreaterThan(0.5);
    expect(expectedScore(1300, 1500)).toBeLessThan(0.5);
  });

  it("solving raises the rating, failing lowers it", () => {
    const win = updatePuzzleRating(INITIAL_PUZZLE_RATING, 1500, true);
    const loss = updatePuzzleRating(INITIAL_PUZZLE_RATING, 1500, false);
    expect(win.next.rating).toBeGreaterThan(1500);
    expect(loss.next.rating).toBeLessThan(1500);
    expect(win.delta).toBeGreaterThan(0);
    expect(loss.delta).toBeLessThan(0);
  });

  it("solving a harder puzzle gains more than an easier one", () => {
    const base = { rating: 1500, rd: 120 };
    const hard = updatePuzzleRating(base, 1900, true).delta;
    const easy = updatePuzzleRating(base, 1100, true).delta;
    expect(hard).toBeGreaterThan(easy);
    const failHard = updatePuzzleRating(base, 1900, false).delta;
    const failEasy = updatePuzzleRating(base, 1100, false).delta;
    expect(failEasy).toBeLessThan(failHard);
  });

  it("rd shrinks with play, never below the floor, so changes get smaller", () => {
    let state = { ...INITIAL_PUZZLE_RATING };
    const firstDelta = Math.abs(updatePuzzleRating(state, state.rating, true).delta);
    for (let i = 0; i < 60; i++) {
      state = updatePuzzleRating(state, state.rating, i % 2 === 0).next;
    }
    expect(state.rd).toBeGreaterThanOrEqual(MIN_RD);
    expect(state.rd).toBeLessThan(INITIAL_PUZZLE_RATING.rd);
    const lateDelta = Math.abs(updatePuzzleRating(state, state.rating, true).delta);
    expect(lateDelta).toBeLessThan(firstDelta);
  });

  it("delta equals the difference of the rounded ratings and rating stays bounded", () => {
    const prev = { rating: 1234.4, rd: 90 };
    const upd = updatePuzzleRating(prev, 1500, true);
    expect(upd.delta).toBe(Math.round(upd.next.rating) - Math.round(prev.rating));
    const floor = updatePuzzleRating({ rating: 405, rd: 350 }, 3000, false);
    expect(floor.next.rating).toBeGreaterThanOrEqual(400);
  });
});
