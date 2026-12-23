import { describe, expect, it } from "vitest";
import {
  classifyMove,
  moveAccuracy,
  summarizeSide,
  winPercent,
  type ClassifyInput,
} from "./classify";

function input(overrides: Partial<ClassifyInput> = {}): ClassifyInput {
  return {
    legalCount: 6,
    bestScoreCp: 0,
    playedScoreCp: 0,
    secondBestScoreCp: -5,
    playedIsBest: true,
    materialTroughCp: 0,
    materialEndCp: 0,
    isBook: false,
    ...overrides,
  };
}

describe("winPercent / moveAccuracy", () => {
  it("is 50% at equality, monotonic, symmetric and saturating", () => {
    expect(winPercent(0)).toBeCloseTo(50, 5);
    expect(winPercent(100)).toBeGreaterThan(winPercent(50));
    expect(winPercent(120) + winPercent(-120)).toBeCloseTo(100, 5);
    expect(winPercent(29_990)).toBeCloseTo(winPercent(1000), 5);
    expect(winPercent(29_990)).toBeGreaterThan(99);
  });

  it("maps zero loss to ~100 accuracy and decays with loss", () => {
    expect(moveAccuracy(0)).toBeGreaterThan(99.9);
    expect(moveAccuracy(5)).toBeLessThan(moveAccuracy(2));
    expect(moveAccuracy(60)).toBeLessThan(10);
    expect(moveAccuracy(-5)).toBeLessThanOrEqual(100);
  });
});

describe("classifyMove", () => {
  it("marks single-legal-move positions as forced and excludes them from accuracy", () => {
    const res = classifyMove(input({ legalCount: 1, bestScoreCp: -900, playedScoreCp: -900 }));
    expect(res.cls).toBe("forced");
    expect(res.accuracy).toBeNull();
  });

  it("grades the engine's best move as best, or great when it is the only good move", () => {
    expect(classifyMove(input()).cls).toBe("best");
    expect(classifyMove(input({ secondBestScoreCp: -300 })).cls).toBe("great");
    // A tie with another equally good move is never "great".
    expect(classifyMove(input({ secondBestScoreCp: 0 })).cls).toBe("best");
  });

  it("does not award great when the position is hopeless either way", () => {
    expect(classifyMove(input({ bestScoreCp: -1500, playedScoreCp: -1500, secondBestScoreCp: -1800 })).cls).toBe(
      "best",
    );
  });

  it("grades losses by win-probability thresholds", () => {
    const at = (playedScoreCp: number) =>
      classifyMove(input({ playedScoreCp, playedIsBest: false })).cls;
    expect(at(-8)).toBe("excellent");
    expect(at(-25)).toBe("good");
    expect(at(-50)).toBe("inaccuracy");
    expect(at(-80)).toBe("mistake");
    expect(at(-150)).toBe("blunder");
    expect(at(-600)).toBe("blunder");
  });

  it("scales loss by win probability: throwing away a man when already winning is milder", () => {
    const equal = classifyMove(
      input({ bestScoreCp: 0, playedScoreCp: -100, playedIsBest: false }),
    );
    const winning = classifyMove(
      input({ bestScoreCp: 500, playedScoreCp: 400, playedIsBest: false }),
    );
    expect(equal.lossWinPercent).toBeGreaterThan(winning.lossWinPercent);
    expect(equal.cls).toBe("blunder");
    expect(["good", "excellent", "inaccuracy"]).toContain(winning.cls);
  });

  it("treats a missed forced win as a blunder", () => {
    const res = classifyMove(
      input({ bestScoreCp: 29_900, playedScoreCp: 0, playedIsBest: false }),
    );
    expect(res.cls).toBe("blunder");
  });

  it("classifies opening-line moves as book unless they are clearly bad", () => {
    expect(classifyMove(input({ isBook: true })).cls).toBe("book");
    expect(
      classifyMove(input({ isBook: true, playedScoreCp: -30, playedIsBest: false })).cls,
    ).toBe("book");
    expect(
      classifyMove(input({ isBook: true, playedScoreCp: -200, playedIsBest: false })).cls,
    ).toBe("blunder");
  });

  it("awards brilliant to a best-line sacrifice whose eval holds", () => {
    const sac = input({
      bestScoreCp: 40,
      playedScoreCp: 40,
      materialTroughCp: -100,
      materialEndCp: 100,
      secondBestScoreCp: -80,
    });
    expect(classifyMove(sac).cls).toBe("brilliant");
  });

  it("rejects brilliant when the sacrifice is not won back, loses the eval, or is a plain exchange", () => {
    const base = {
      bestScoreCp: 40,
      playedScoreCp: 40,
      materialTroughCp: -100,
      materialEndCp: 100,
    };
    expect(classifyMove(input({ ...base, materialEndCp: -100 })).cls).not.toBe("brilliant");
    // One-for-one exchange: the man is given up and exactly regained.
    expect(classifyMove(input({ ...base, materialEndCp: 0 })).cls).toBe("best");
    expect(
      classifyMove(input({ ...base, playedScoreCp: -200, playedIsBest: false })).cls,
    ).not.toBe("brilliant");
    expect(classifyMove(input({ ...base, materialTroughCp: 0, materialEndCp: 0 })).cls).toBe("best");
  });

  it("only awards brilliant in an already-won position when the sacrifice is the only winning move", () => {
    const won = {
      bestScoreCp: 900,
      playedScoreCp: 900,
      materialTroughCp: -100,
      materialEndCp: 200,
    };
    expect(classifyMove(input({ ...won, secondBestScoreCp: 880 })).cls).toBe("best");
    expect(classifyMove(input({ ...won, secondBestScoreCp: -300 })).cls).toBe("brilliant");
  });

  it("never gives brilliant to a forced capture", () => {
    expect(
      classifyMove(
        input({ legalCount: 1, materialTroughCp: -100, materialEndCp: 100 }),
      ).cls,
    ).toBe("forced");
  });
});

describe("summarizeSide", () => {
  it("averages accuracy over non-forced moves and counts every category", () => {
    const summary = summarizeSide([
      { cls: "best", accuracy: 100 },
      { cls: "blunder", accuracy: 20 },
      { cls: "forced", accuracy: null },
    ]);
    expect(summary.accuracy).toBeCloseTo(60, 5);
    expect(summary.counts.forced).toBe(1);
    expect(summary.counts.blunder).toBe(1);
    expect(summary.moves).toBe(3);
  });

  it("reports 100% accuracy for sides that only made forced moves", () => {
    expect(summarizeSide([{ cls: "forced", accuracy: null }]).accuracy).toBe(100);
    expect(summarizeSide([]).accuracy).toBe(100);
  });
});
