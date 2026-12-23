import { describe, expect, it } from "vitest";
import {
  buildHeatmap,
  bumpDay,
  dayKey,
  gamesPerDay,
  intensityLevel,
  parseDayKey,
  pruneDays,
} from "./activity";
import { addThemeResult, themeRows, weakestTheme } from "./themes";

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();

describe("day bucketing", () => {
  it("keys by local calendar day and round-trips", () => {
    expect(dayKey(at(2026, 3, 9, 0))).toBe("2026-03-09");
    expect(dayKey(at(2026, 3, 9, 23))).toBe("2026-03-09");
    expect(parseDayKey("2026-03-09")?.getDate()).toBe(9);
    expect(parseDayKey("2026-02-31")).toBeNull();
    expect(parseDayKey("bad")).toBeNull();
  });

  it("counts games per day and bumps / prunes counters", () => {
    const games = gamesPerDay([{ ts: at(2026, 1, 1, 1) }, { ts: at(2026, 1, 1, 22) }, { ts: at(2026, 1, 2) }, { ts: 0 }]);
    expect(games).toEqual({ "2026-01-01": 2, "2026-01-02": 1 });
    const bumped = bumpDay(games, at(2026, 1, 2, 5), 2);
    expect(bumped["2026-01-02"]).toBe(3);
    expect(games["2026-01-02"]).toBe(1);
    expect(Object.keys(pruneDays({ "2026-01-03": 1, "2026-01-01": 1, "2026-01-02": 1 }, 2))).toEqual([
      "2026-01-02",
      "2026-01-03",
    ]);
  });
});

describe("intensityLevel", () => {
  it("scales relative to the busiest day", () => {
    expect(intensityLevel(0, 10)).toBe(0);
    expect(intensityLevel(1, 10)).toBe(1);
    expect(intensityLevel(5, 10)).toBe(2);
    expect(intensityLevel(8, 10)).toBe(4);
    expect(intensityLevel(7, 10)).toBe(3);
    expect(intensityLevel(10, 10)).toBe(4);
    expect(intensityLevel(3, 0)).toBe(0);
  });
});

describe("buildHeatmap", () => {
  // Wednesday 2026-12-09.
  const today = new Date(2026, 11, 9, 15);

  it("lays out week columns of seven days starting on Monday and ending with this week", () => {
    const h = buildHeatmap({}, {}, today, 4, 1);
    expect(h.weeks).toHaveLength(4);
    expect(h.weeks.every((w) => w.length === 7)).toBe(true);
    expect(h.weeks[3][0].key).toBe("2026-12-07");
    expect(h.weeks[0][0].key).toBe("2026-11-16");
    // Thursday onwards of the current week is in the future.
    expect(h.weeks[3][2].inRange).toBe(true);
    expect(h.weeks[3][3].inRange).toBe(false);
  });

  it("starts weeks on Sunday when asked", () => {
    const h = buildHeatmap({}, {}, today, 2, 0);
    expect(h.weeks[1][0].key).toBe("2026-12-06");
  });

  it("merges games and puzzles per day and computes levels and totals", () => {
    const h = buildHeatmap({ "2026-12-07": 1, "2026-12-08": 2 }, { "2026-12-08": 2, "2026-12-09": 1 }, today, 3, 1);
    const cur = h.weeks[2];
    expect(cur[0]).toMatchObject({ key: "2026-12-07", games: 1, puzzles: 0, count: 1, level: 1 });
    expect(cur[1]).toMatchObject({ key: "2026-12-08", games: 2, puzzles: 2, count: 4, level: 4 });
    expect(cur[2]).toMatchObject({ count: 1, level: 1 });
    expect(h.total).toBe(6);
    expect(h.activeDays).toBe(3);
    expect(h.maxCount).toBe(4);
  });

  it("ignores activity on future days and marks month starts", () => {
    const h = buildHeatmap({ "2026-12-20": 5 }, {}, today, 6, 1);
    expect(h.total).toBe(0);
    expect(h.monthStarts.filter((m) => m >= 0).length).toBeGreaterThanOrEqual(2);
  });
});

describe("theme performance", () => {
  it("accumulates per theme once per attempt and ranks by volume", () => {
    let s = addThemeResult({}, ["endgame", "endgame", "short"], true, 1500);
    s = addThemeResult(s, ["endgame"], false, 1700);
    s = addThemeResult(s, ["short"], false, 1300);
    s = addThemeResult(s, ["short"], false, 1300);
    const rows = themeRows(s);
    expect(rows.map((r) => r.id)).toEqual(["short", "endgame"]);
    expect(rows[1]).toMatchObject({ played: 2, solved: 1, rate: 50, avgRating: 1600 });
  });

  it("picks the weakest theme with enough attempts", () => {
    const rows = themeRows({
      a: { played: 10, solved: 9, ratingSum: 15000 },
      b: { played: 4, solved: 1, ratingSum: 6000 },
      c: { played: 2, solved: 0, ratingSum: 3000 },
    });
    expect(weakestTheme(rows)?.id).toBe("b");
    expect(weakestTheme(themeRows({ a: { played: 5, solved: 5, ratingSum: 1 } }))).toBeNull();
  });
});
