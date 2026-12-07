import type { Color } from "../engine/types";

/**
 * Local game history and a local rating against the built-in computer opponents.
 * Everything lives in `localStorage`; there are no accounts involved.
 */

export const GAME_HISTORY_KEY = "limakhos_game_history_v1";
export const MAX_STORED_GAMES = 200;
export const INITIAL_GAME_RATING = 1500;

export type GameMode = "ai" | "local";
export type GameResult = "win" | "loss" | "draw";

export interface GameRecord {
  id: string;
  ts: number;
  mode: GameMode;
  /** Computer level (1-8) for `ai` games. */
  aiLevel: number | null;
  /** The side the user played (`ai` games); `null` for two-player games. */
  humanColor: Color | null;
  /** Time control id, e.g. `5+3` or `unlimited`. */
  timeControl: string;
  /** Result from the user's side (`ai`) or `draw` / `win` for the winner side in local games. */
  result: GameResult;
  /** Winning side, `null` for a draw. */
  winner: Color | null;
  reason: string;
  plies: number;
  pdn: string;
  /** Local rating before / after (only for rated games). */
  ratingBefore: number | null;
  ratingAfter: number | null;
}

export interface GameHistory {
  rating: number;
  /** Number of rated games, used for a bigger K-factor while the rating is still settling. */
  ratedGames: number;
  games: GameRecord[];
}

export function defaultHistory(): GameHistory {
  return { rating: INITIAL_GAME_RATING, ratedGames: 0, games: [] };
}

/** Nominal rating of each computer level. */
export function aiLevelRating(level: number): number {
  const clamped = Math.max(1, Math.min(8, Math.round(level)));
  return 600 + clamped * 150;
}

export function expectedScore(rating: number, opponent: number): number {
  return 1 / (1 + Math.pow(10, (opponent - rating) / 400));
}

export function kFactor(ratedGames: number): number {
  return ratedGames < 20 ? 40 : 24;
}

/** Elo update for one game; `score` is 1 (win), 0.5 (draw) or 0 (loss). */
export function updateRating(
  rating: number,
  opponent: number,
  score: number,
  ratedGames: number,
): number {
  const next = rating + kFactor(ratedGames) * (score - expectedScore(rating, opponent));
  return Math.max(100, Math.round(next));
}

export function resultScore(result: GameResult): number {
  return result === "win" ? 1 : result === "draw" ? 0.5 : 0;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const numOr = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

function normalizeGame(raw: unknown): GameRecord | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.id !== "string" || typeof raw.pdn !== "string") return null;
  if (raw.mode !== "ai" && raw.mode !== "local") return null;
  if (raw.result !== "win" && raw.result !== "loss" && raw.result !== "draw") return null;
  const color = (v: unknown): Color | null => (v === "light" || v === "dark" ? v : null);
  return {
    id: raw.id,
    ts: numOr(raw.ts, 0),
    mode: raw.mode,
    aiLevel: raw.aiLevel === null ? null : numOr(raw.aiLevel, 0) || null,
    humanColor: color(raw.humanColor),
    timeControl: typeof raw.timeControl === "string" ? raw.timeControl : "unlimited",
    result: raw.result,
    winner: color(raw.winner),
    reason: typeof raw.reason === "string" ? raw.reason : "",
    plies: Math.max(0, Math.round(numOr(raw.plies, 0))),
    pdn: raw.pdn,
    ratingBefore: raw.ratingBefore === null ? null : numOr(raw.ratingBefore, NaN),
    ratingAfter: raw.ratingAfter === null ? null : numOr(raw.ratingAfter, NaN),
  };
}

export function normalizeHistory(raw: unknown): GameHistory {
  const base = defaultHistory();
  if (!isRecord(raw)) return base;
  const games = Array.isArray(raw.games)
    ? (raw.games as unknown[])
        .map(normalizeGame)
        .filter((g): g is GameRecord => g !== null)
        .map((g) => ({
          ...g,
          ratingBefore: Number.isFinite(g.ratingBefore) ? g.ratingBefore : null,
          ratingAfter: Number.isFinite(g.ratingAfter) ? g.ratingAfter : null,
        }))
        .slice(-MAX_STORED_GAMES)
    : [];
  return {
    rating: Math.max(100, Math.round(numOr(raw.rating, base.rating))),
    ratedGames: Math.max(0, Math.round(numOr(raw.ratedGames, 0))),
    games,
  };
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadHistory(storage: Pick<Storage, "getItem"> | null = safeStorage()): GameHistory {
  try {
    const text = storage?.getItem(GAME_HISTORY_KEY);
    return text ? normalizeHistory(JSON.parse(text)) : defaultHistory();
  } catch {
    return defaultHistory();
  }
}

export function saveHistory(
  history: GameHistory,
  storage: Pick<Storage, "setItem"> | null = safeStorage(),
): void {
  try {
    storage?.setItem(GAME_HISTORY_KEY, JSON.stringify(history));
  } catch {
    // Storage may be full or blocked; the session keeps working in memory.
  }
}

export interface FinishedGame {
  mode: GameMode;
  aiLevel: number | null;
  humanColor: Color | null;
  timeControl: string;
  winner: Color | null;
  reason: string;
  plies: number;
  pdn: string;
  /** Unrated when the game started from a custom position. */
  rated: boolean;
}

/** Append a finished game and update the local rating (rated games against the computer only). */
export function recordGame(
  history: GameHistory,
  game: FinishedGame,
  now: number = Date.now(),
): { history: GameHistory; record: GameRecord } {
  const result: GameResult =
    game.winner === null
      ? "draw"
      : game.mode === "ai"
        ? game.winner === game.humanColor
          ? "win"
          : "loss"
        : "win";
  const rated = game.rated && game.mode === "ai" && game.aiLevel !== null;
  const ratingBefore = rated ? history.rating : null;
  const ratingAfter = rated
    ? updateRating(history.rating, aiLevelRating(game.aiLevel ?? 1), resultScore(result), history.ratedGames)
    : null;
  const record: GameRecord = {
    id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    ts: now,
    mode: game.mode,
    aiLevel: game.aiLevel,
    humanColor: game.humanColor,
    timeControl: game.timeControl,
    result,
    winner: game.winner,
    reason: game.reason,
    plies: game.plies,
    pdn: game.pdn,
    ratingBefore,
    ratingAfter,
  };
  return {
    record,
    history: {
      rating: ratingAfter ?? history.rating,
      ratedGames: history.ratedGames + (rated ? 1 : 0),
      games: [...history.games, record].slice(-MAX_STORED_GAMES),
    },
  };
}

export function removeGame(history: GameHistory, id: string): GameHistory {
  return { ...history, games: history.games.filter((g) => g.id !== id) };
}

export interface HistoryStats {
  total: number;
  rated: number;
  wins: number;
  draws: number;
  losses: number;
  /** Only games against the computer count toward the win rate. */
  winRate: number;
}

export function historyStats(history: GameHistory): HistoryStats {
  const vsAi = history.games.filter((g) => g.mode === "ai");
  const wins = vsAi.filter((g) => g.result === "win").length;
  const draws = vsAi.filter((g) => g.result === "draw").length;
  const losses = vsAi.filter((g) => g.result === "loss").length;
  return {
    total: history.games.length,
    rated: history.games.filter((g) => g.ratingAfter !== null).length,
    wins,
    draws,
    losses,
    winRate: vsAi.length > 0 ? Math.round(((wins + draws * 0.5) / vsAi.length) * 100) : 0,
  };
}

export interface RatingPoint {
  ts: number;
  rating: number;
}

/** Rating after each rated game, starting from the initial rating. */
export function ratingSeries(history: GameHistory): RatingPoint[] {
  const rated = history.games.filter((g) => g.ratingAfter !== null);
  if (rated.length === 0) return [];
  const first = rated[0];
  return [
    { ts: first.ts - 1, rating: first.ratingBefore ?? INITIAL_GAME_RATING },
    ...rated.map((g) => ({ ts: g.ts, rating: g.ratingAfter as number })),
  ];
}
