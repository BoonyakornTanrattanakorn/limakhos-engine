import type { PuzzleRecord } from "./data";

export interface PickOptions {
  /** Desired puzzle rating. */
  target: number;
  /** Only puzzles with this theme (null/undefined = any). */
  theme?: string | null;
  /** Ids to avoid (recently attempted). Ignored if it would leave nothing to pick. */
  exclude?: ReadonlySet<string>;
  /** Random source in [0, 1); injectable for tests. */
  rng?: () => number;
}

/** Pick a puzzle near `target`, with some randomness among the closest candidates. */
export function pickPuzzle(puzzles: readonly PuzzleRecord[], opts: PickOptions): PuzzleRecord | null {
  const rng = opts.rng ?? Math.random;
  const themed = opts.theme ? puzzles.filter((p) => p.themes.includes(opts.theme as string)) : [...puzzles];
  if (themed.length === 0) return null;
  const fresh = opts.exclude ? themed.filter((p) => !opts.exclude?.has(p.id)) : themed;
  const pool = fresh.length > 0 ? fresh : themed;
  const sorted = [...pool].sort(
    (a, b) => Math.abs(a.rating - opts.target) - Math.abs(b.rating - opts.target) || a.id.localeCompare(b.id),
  );
  const k = Math.min(sorted.length, Math.max(6, Math.round(sorted.length * 0.04)));
  return sorted[Math.min(k - 1, Math.floor(rng() * k))];
}

/** Target rating of the n-th (0-based) puzzle of a Puzzle Streak run. */
export function streakTarget(n: number): number {
  return Math.min(2300, 850 + 55 * n);
}

/** Target rating of the n-th (0-based) solved puzzle of a Puzzle Storm run. */
export function stormTarget(n: number): number {
  return Math.min(2300, 900 + 60 * n);
}

export const STORM_SECONDS = 180;
export const STORM_PENALTY_SECONDS = 10;
