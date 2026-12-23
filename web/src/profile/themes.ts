import { PUZZLE_THEMES } from "../puzzles/data";

/** Per-theme puzzle tally kept in the puzzle profile. */
export interface ThemeTally {
  played: number;
  solved: number;
  /** Sum of the puzzle ratings, to show the average difficulty. */
  ratingSum: number;
}

export type ThemeStats = Record<string, ThemeTally>;

export function addThemeResult(
  stats: ThemeStats,
  themes: ReadonlyArray<string>,
  solved: boolean,
  puzzleRating: number,
): ThemeStats {
  const next: ThemeStats = { ...stats };
  for (const id of new Set(themes)) {
    const cur = next[id] ?? { played: 0, solved: 0, ratingSum: 0 };
    next[id] = {
      played: cur.played + 1,
      solved: cur.solved + (solved ? 1 : 0),
      ratingSum: cur.ratingSum + (Number.isFinite(puzzleRating) ? puzzleRating : 0),
    };
  }
  return next;
}

export interface ThemeRow {
  id: string;
  played: number;
  solved: number;
  /** Percentage of solved puzzles (0-100). */
  rate: number;
  avgRating: number;
}

/** Rows ordered by most played; ties follow the canonical theme order. */
export function themeRows(stats: ThemeStats): ThemeRow[] {
  const order = new Map<string, number>(PUZZLE_THEMES.map((id, i) => [id, i]));
  return Object.entries(stats)
    .filter(([, s]) => s.played > 0)
    .map(([id, s]) => ({
      id,
      played: s.played,
      solved: s.solved,
      rate: Math.round((s.solved / s.played) * 100),
      avgRating: Math.round(s.ratingSum / s.played),
    }))
    .sort((a, b) => b.played - a.played || (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
}

/** The theme with the lowest solve rate among those played at least `minPlayed` times. */
export function weakestTheme(rows: ReadonlyArray<ThemeRow>, minPlayed = 3): ThemeRow | null {
  let worst: ThemeRow | null = null;
  for (const r of rows) {
    if (r.played < minPlayed) continue;
    if (worst === null || r.rate < worst.rate) worst = r;
  }
  return worst !== null && worst.rate < 100 ? worst : null;
}
