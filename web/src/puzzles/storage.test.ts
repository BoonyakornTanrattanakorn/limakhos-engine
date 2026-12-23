import { describe, expect, it } from "vitest";
import {
  MAX_ACTIVITY_DAYS,
  MAX_HISTORY,
  PUZZLE_PROFILE_KEY,
  defaultProfile,
  loadProfile,
  normalizeProfile,
  recordPractice,
  recordResult,
  saveProfile,
} from "./storage";

const p = (id: string, rating = 1500) => ({ id, rating });

describe("puzzle profile storage", () => {
  it("rated wins and losses update rating, streak and history", () => {
    let prof = defaultProfile();
    const win = recordResult(prof, p("a"), true, true, 1);
    expect(win.item.ok).toBe(true);
    expect(win.item.delta).toBeGreaterThan(0);
    expect(win.profile.rating).toBeGreaterThan(prof.rating);
    expect(win.profile.streak).toBe(1);
    prof = win.profile;
    const win2 = recordResult(prof, p("b"), true, true, 2);
    expect(win2.profile.streak).toBe(2);
    expect(win2.profile.bestStreak).toBe(2);
    const loss = recordResult(win2.profile, p("c"), false, true, 3);
    expect(loss.item.delta).toBeLessThan(0);
    expect(loss.profile.streak).toBe(0);
    expect(loss.profile.bestStreak).toBe(2);
    expect(loss.profile.played).toBe(3);
    expect(loss.profile.attempted).toEqual(["a", "b", "c"]);
    expect(loss.profile.history.map((h) => h.id)).toEqual(["a", "b", "c"]);
  });

  it("unrated replays leave rating and streak untouched but are recorded", () => {
    const prof = recordResult(defaultProfile(), p("a"), true, true, 1).profile;
    const replay = recordResult(prof, p("a"), false, false, 2);
    expect(replay.profile.rating).toBe(prof.rating);
    expect(replay.profile.streak).toBe(prof.streak);
    expect(replay.profile.played).toBe(prof.played);
    expect(replay.item.delta).toBe(0);
    expect(replay.profile.attempted).toEqual(["a"]);
    expect(replay.profile.history).toHaveLength(2);
  });

  it("caps history length", () => {
    let prof = defaultProfile();
    for (let i = 0; i < MAX_HISTORY + 10; i++) {
      prof = recordResult(prof, p(`id${i}`), i % 2 === 0, true, i).profile;
    }
    expect(prof.history).toHaveLength(MAX_HISTORY);
    expect(prof.history[prof.history.length - 1].id).toBe(`id${MAX_HISTORY + 9}`);
  });

  it("round-trips through storage and survives corrupt data", () => {
    const mem = new Map<string, string>();
    const storage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => void mem.set(k, v),
    };
    const prof = recordResult(defaultProfile(), p("a"), true, true, 1).profile;
    saveProfile(prof, storage);
    expect(loadProfile(storage)).toEqual(prof);

    mem.set(PUZZLE_PROFILE_KEY, "{not json");
    expect(loadProfile(storage)).toEqual(defaultProfile());
    const odd = normalizeProfile({ rating: "x", history: [{ id: 1 }], attempted: [1, "ok"] });
    expect(odd.rating).toBe(defaultProfile().rating);
    expect(odd.history).toEqual([]);
    expect(odd.attempted).toEqual(["ok"]);
    expect(
      loadProfile({
        getItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toEqual(defaultProfile());
  });
});

describe("puzzle profile dashboard data", () => {
  const themed = { id: "a", rating: 1600, themes: ["multiCapture", "endgame"] };

  it("tallies themes and daily activity for rated attempts", () => {
    const ts = new Date(2026, 5, 3, 10).getTime();
    let prof = recordResult(defaultProfile(), themed, true, true, ts).profile;
    prof = recordResult(prof, { ...themed, id: "b" }, false, true, ts + 1000).profile;
    expect(prof.themes.multiCapture).toEqual({ played: 2, solved: 1, ratingSum: 3200 });
    expect(prof.themes.endgame.played).toBe(2);
    expect(prof.activity["2026-06-03"]).toBe(2);
  });

  it("practice attempts count for themes and activity but not for rating or history", () => {
    const base = defaultProfile();
    const prof = recordPractice(base, themed, true, new Date(2026, 5, 4, 9).getTime());
    expect(prof.themes.multiCapture.solved).toBe(1);
    expect(prof.activity["2026-06-04"]).toBe(1);
    expect(prof.rating).toBe(base.rating);
    expect(prof.history).toEqual([]);
    expect(prof.played).toBe(0);
  });

  it("round-trips through normalization and rejects garbage", () => {
    const prof = recordResult(defaultProfile(), themed, true, true, new Date(2026, 0, 2).getTime()).profile;
    expect(normalizeProfile(JSON.parse(JSON.stringify(prof)))).toEqual(prof);
    const bad = normalizeProfile({
      themes: { x: { played: 2, solved: 9, ratingSum: -4 }, y: "no", z: { played: 0 } },
      activity: { "2026-01-01": 3, nope: 5, "2026-01-02": -1 },
    });
    expect(bad.themes).toEqual({ x: { played: 2, solved: 2, ratingSum: 0 } });
    expect(bad.activity).toEqual({ "2026-01-01": 3 });
  });

  it("keeps only the most recent activity days", () => {
    const activity: Record<string, number> = {};
    for (let i = 0; i < MAX_ACTIVITY_DAYS + 20; i++) {
      activity[new Date(2024, 0, 1 + i).toISOString().slice(0, 10)] = 1;
    }
    expect(Object.keys(normalizeProfile({ activity }).activity)).toHaveLength(MAX_ACTIVITY_DAYS);
  });
});
