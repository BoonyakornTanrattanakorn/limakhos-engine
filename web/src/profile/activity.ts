import type { GameRecord } from "./history";

/**
 * Activity calendar ("heatmap") bucketing: games and puzzles per local calendar day, laid out
 * as week columns like the GitHub / lichess contribution graph.
 */

export type DayCounts = Record<string, number>;

const pad = (n: number): string => String(n).padStart(2, "0");

/** Local calendar day key, `YYYY-MM-DD`. */
export function dayKey(ts: number | Date): string {
  const d = typeof ts === "number" ? new Date(ts) : ts;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Parse a day key back to a local date at noon (DST safe); `null` when malformed. */
export function parseDayKey(key: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12);
  return dayKey(d) === key ? d : null;
}

/** Number of finished games per day. */
export function gamesPerDay(games: ReadonlyArray<Pick<GameRecord, "ts">>): DayCounts {
  const out: DayCounts = {};
  for (const g of games) {
    if (!Number.isFinite(g.ts) || g.ts <= 0) continue;
    const k = dayKey(g.ts);
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

/** Add `delta` to the count of the day containing `ts`, returning a new object. */
export function bumpDay(counts: DayCounts, ts: number, delta = 1): DayCounts {
  const k = dayKey(ts);
  return { ...counts, [k]: (counts[k] ?? 0) + delta };
}

/** Keep only the most recent `maxDays` entries. */
export function pruneDays(counts: DayCounts, maxDays: number): DayCounts {
  const keys = Object.keys(counts).sort();
  if (keys.length <= maxDays) return counts;
  const out: DayCounts = {};
  for (const k of keys.slice(keys.length - maxDays)) out[k] = counts[k];
  return out;
}

export interface HeatCell {
  key: string;
  /** Total activity (games + puzzles). */
  count: number;
  games: number;
  puzzles: number;
  /** Intensity 0 (none) to 4. */
  level: 0 | 1 | 2 | 3 | 4;
  /** False for padding cells before the first / after the last day of the range. */
  inRange: boolean;
}

export interface Heatmap {
  /** Columns of seven cells, starting on `weekStart` (0 = Sunday, 1 = Monday). */
  weeks: HeatCell[][];
  /** Column index -> month (0-11) when a new month starts in that column, else -1. */
  monthStarts: number[];
  total: number;
  activeDays: number;
  maxCount: number;
}

export function intensityLevel(count: number, max: number): HeatCell["level"] {
  if (count <= 0 || max <= 0) return 0;
  return Math.max(1, Math.min(4, Math.ceil((count / max) * 4))) as HeatCell["level"];
}

/**
 * Build the calendar for the `weeksBack` weeks ending with the week containing `today`.
 * Days after `today` are padding (`inRange: false`).
 */
export function buildHeatmap(
  games: DayCounts,
  puzzles: DayCounts,
  today: Date,
  weeksBack = 26,
  weekStart: 0 | 1 = 1,
): Heatmap {
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12);
  const offsetInWeek = (end.getDay() - weekStart + 7) % 7;
  const first = new Date(end);
  first.setDate(end.getDate() - offsetInWeek - (weeksBack - 1) * 7);

  const cells: HeatCell[] = [];
  const todayKey = dayKey(end);
  let max = 0;
  let total = 0;
  let activeDays = 0;
  for (let i = 0; i < weeksBack * 7; i++) {
    const d = new Date(first);
    d.setDate(first.getDate() + i);
    const key = dayKey(d);
    const inRange = key <= todayKey;
    const g = inRange ? (games[key] ?? 0) : 0;
    const p = inRange ? (puzzles[key] ?? 0) : 0;
    const count = g + p;
    if (count > max) max = count;
    total += count;
    if (count > 0) activeDays += 1;
    cells.push({ key, count, games: g, puzzles: p, level: 0, inRange });
  }
  for (const c of cells) c.level = intensityLevel(c.count, max);

  const weeks: HeatCell[][] = [];
  const monthStarts: number[] = [];
  let lastMonth = -1;
  for (let w = 0; w < weeksBack; w++) {
    const col = cells.slice(w * 7, w * 7 + 7);
    weeks.push(col);
    const month = parseDayKey(col[0].key)?.getMonth() ?? -1;
    monthStarts.push(month !== lastMonth && w > 0 ? month : w === 0 ? month : -1);
    lastMonth = month;
  }
  return { weeks, monthStarts, total, activeDays, maxCount: max };
}
