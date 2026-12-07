import type { PuzzleRecord } from "./data";
import { bumpDay, pruneDays, type DayCounts } from "../profile/activity";
import { addThemeResult, type ThemeStats } from "../profile/themes";
import {
  INITIAL_PUZZLE_RATING,
  updatePuzzleRating,
  type PuzzleRating,
} from "./rating";

export const PUZZLE_PROFILE_KEY = "limakhos_puzzle_profile_v1";
export const MAX_HISTORY = 30;
export const MAX_ATTEMPTED = 4000;
/** Days of puzzle activity kept for the profile heatmap. */
export const MAX_ACTIVITY_DAYS = 400;

export interface PuzzleHistoryItem {
  id: string;
  ok: boolean;
  /** Rating change applied for this puzzle (0 for unrated replays). */
  delta: number;
  /** Rating of the puzzle itself. */
  puzzleRating: number;
  ts: number;
}

export interface PuzzleProfile extends PuzzleRating {
  /** Rated puzzles played. */
  played: number;
  /** Consecutive rated puzzles solved without a mistake. */
  streak: number;
  bestStreak: number;
  /** Best Puzzle Streak run (mode with increasing difficulty). */
  streakRunBest: number;
  stormBest: number;
  attempted: string[];
  history: PuzzleHistoryItem[];
  /** Solve tally per puzzle theme (every attempt, including streak and storm runs). */
  themes: ThemeStats;
  /** Puzzles attempted per local calendar day (`YYYY-MM-DD`). */
  activity: DayCounts;
}

export function defaultProfile(): PuzzleProfile {
  return {
    ...INITIAL_PUZZLE_RATING,
    played: 0,
    streak: 0,
    bestStreak: 0,
    streakRunBest: 0,
    stormBest: 0,
    attempted: [],
    history: [],
    themes: {},
    activity: {},
  };
}

const num = (v: unknown, fallback: number, min = -Infinity, max = Infinity): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function normalizeThemes(raw: unknown): ThemeStats {
  const out: ThemeStats = {};
  if (!isRec(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    if (!isRec(v)) continue;
    const played = Math.round(num(v.played, 0, 0));
    if (played <= 0) continue;
    out[id] = {
      played,
      solved: Math.min(played, Math.round(num(v.solved, 0, 0))),
      ratingSum: num(v.ratingSum, 0, 0),
    };
  }
  return out;
}

function normalizeActivity(raw: unknown): DayCounts {
  const out: DayCounts = {};
  if (!isRec(raw)) return out;
  for (const [day, v] of Object.entries(raw)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const n = Math.round(num(v, 0, 0));
    if (n > 0) out[day] = n;
  }
  return pruneDays(out, MAX_ACTIVITY_DAYS);
}

/** Defensive parse: anything unexpected falls back to the default value. */
export function normalizeProfile(raw: unknown): PuzzleProfile {
  const base = defaultProfile();
  if (typeof raw !== "object" || raw === null) return base;
  const r = raw as Record<string, unknown>;
  const history = Array.isArray(r.history)
    ? (r.history as unknown[])
        .filter(
          (h): h is PuzzleHistoryItem =>
            typeof h === "object" &&
            h !== null &&
            typeof (h as PuzzleHistoryItem).id === "string" &&
            typeof (h as PuzzleHistoryItem).ok === "boolean",
        )
        .map((h) => ({
          id: h.id,
          ok: h.ok,
          delta: num(h.delta, 0),
          puzzleRating: num(h.puzzleRating, 0),
          ts: num(h.ts, 0),
        }))
        .slice(-MAX_HISTORY)
    : [];
  return {
    rating: num(r.rating, base.rating, 100, 4000),
    rd: num(r.rd, base.rd, 30, 500),
    played: num(r.played, 0, 0),
    streak: num(r.streak, 0, 0),
    bestStreak: num(r.bestStreak, 0, 0),
    streakRunBest: num(r.streakRunBest, 0, 0),
    stormBest: num(r.stormBest, 0, 0),
    attempted: Array.isArray(r.attempted)
      ? (r.attempted as unknown[]).filter((x): x is string => typeof x === "string").slice(-MAX_ATTEMPTED)
      : [],
    history,
    themes: normalizeThemes(r.themes),
    activity: normalizeActivity(r.activity),
  };
}

export function loadProfile(storage: Pick<Storage, "getItem"> | null = safeStorage()): PuzzleProfile {
  try {
    const text = storage?.getItem(PUZZLE_PROFILE_KEY);
    return text ? normalizeProfile(JSON.parse(text)) : defaultProfile();
  } catch {
    return defaultProfile();
  }
}

export function saveProfile(
  profile: PuzzleProfile,
  storage: Pick<Storage, "setItem"> | null = safeStorage(),
): void {
  try {
    storage?.setItem(PUZZLE_PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // Storage may be full or blocked; the session keeps working in memory.
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export interface RecordOutcome {
  profile: PuzzleProfile;
  item: PuzzleHistoryItem;
}

/**
 * Store a finished attempt. `rated` attempts change the rating and streak; replays of puzzles
 * already attempted only appear in the history.
 */
export function recordResult(
  profile: PuzzleProfile,
  puzzle: Pick<PuzzleRecord, "id" | "rating"> & { themes?: ReadonlyArray<string> },
  solved: boolean,
  rated: boolean,
  now: number = Date.now(),
): RecordOutcome {
  let next: PuzzleProfile = { ...profile };
  let delta = 0;
  if (rated) {
    const upd = updatePuzzleRating(profile, puzzle.rating, solved);
    delta = upd.delta;
    const streak = solved ? profile.streak + 1 : 0;
    next = {
      ...next,
      rating: upd.next.rating,
      rd: upd.next.rd,
      played: profile.played + 1,
      streak,
      bestStreak: Math.max(profile.bestStreak, streak),
    };
  }
  const attempted = profile.attempted.includes(puzzle.id)
    ? profile.attempted
    : [...profile.attempted, puzzle.id].slice(-MAX_ATTEMPTED);
  const item: PuzzleHistoryItem = {
    id: puzzle.id,
    ok: solved,
    delta,
    puzzleRating: puzzle.rating,
    ts: now,
  };
  next = {
    ...next,
    attempted,
    history: [...profile.history, item].slice(-MAX_HISTORY),
    themes: addThemeResult(profile.themes, puzzle.themes ?? [], solved, puzzle.rating),
    activity: pruneDays(bumpDay(profile.activity, now), MAX_ACTIVITY_DAYS),
  };
  return { profile: next, item };
}

/**
 * Count an attempt made in a streak / storm run: it feeds the theme tally and the activity
 * calendar but never the rating, streak or recent-history list.
 */
export function recordPractice(
  profile: PuzzleProfile,
  puzzle: Pick<PuzzleRecord, "rating"> & { themes?: ReadonlyArray<string> },
  solved: boolean,
  now: number = Date.now(),
): PuzzleProfile {
  return {
    ...profile,
    themes: addThemeResult(profile.themes, puzzle.themes ?? [], solved, puzzle.rating),
    activity: pruneDays(bumpDay(profile.activity, now), MAX_ACTIVITY_DAYS),
  };
}
