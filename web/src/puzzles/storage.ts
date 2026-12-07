import type { PuzzleRecord } from "./data";
import {
  INITIAL_PUZZLE_RATING,
  updatePuzzleRating,
  type PuzzleRating,
} from "./rating";

export const PUZZLE_PROFILE_KEY = "limakhos_puzzle_profile_v1";
export const MAX_HISTORY = 30;
export const MAX_ATTEMPTED = 4000;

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
  };
}

const num = (v: unknown, fallback: number, min = -Infinity, max = Infinity): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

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
  puzzle: Pick<PuzzleRecord, "id" | "rating">,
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
  next = { ...next, attempted, history: [...profile.history, item].slice(-MAX_HISTORY) };
  return { profile: next, item };
}
