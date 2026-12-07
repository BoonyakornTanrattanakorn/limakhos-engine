import type { Color } from "../engine/types";

/**
 * Time-control model shared by the home lobby, the "Create a game" dialog and the clocks.
 * Control ids look like `5+3` (minutes + increment seconds), `0.25+0` or `unlimited`.
 */

export interface TimeControl {
  id: string;
  label: string;
  initialMs: number;
  incrementMs: number;
}

export type TimeCategory = "bullet" | "blitz" | "rapid" | "classical" | "unlimited";

/** Initial-time slider steps in minutes (0 = no clock, lichess-style 1/4, 1/2, 3/4 first). */
export const MINUTE_STEPS: ReadonlyArray<number> = [
  0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 30, 45, 60, 90, 120, 180,
];

/** Increment slider steps in seconds. */
export const INCREMENT_STEPS: ReadonlyArray<number> = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 20, 25, 30, 45, 60, 90, 120, 180,
];

export const UNLIMITED: TimeControl = { id: "unlimited", label: "∞", initialMs: 0, incrementMs: 0 };

const MINUTE_GLYPH: Record<number, string> = { 0.25: "¼", 0.5: "½", 0.75: "¾" };

/** `0.25` -> `¼`, `1.5` -> `1.5`, `5` -> `5`. */
export function formatMinutes(minutes: number): string {
  return MINUTE_GLYPH[minutes] ?? String(minutes);
}

export function timeControlLabel(minutes: number, incrementSec: number): string {
  if (minutes <= 0 && incrementSec <= 0) return "∞";
  return `${formatMinutes(minutes)}+${incrementSec}`;
}

/** Lichess' rule: estimated duration = initial + 40 × increment. */
export function timeCategory(initialMs: number, incrementMs: number): TimeCategory {
  if (initialMs <= 0) return "unlimited";
  const estimateSec = initialMs / 1000 + (incrementMs / 1000) * 40;
  if (estimateSec < 179) return "bullet";
  if (estimateSec < 479) return "blitz";
  if (estimateSec < 1499) return "rapid";
  return "classical";
}

/**
 * Build a control from slider values. Without an initial time but with an increment
 * the initial time falls back to the smallest step so that a clock exists.
 */
export function makeTimeControl(minutes: number, incrementSec: number): TimeControl {
  let m = Number.isFinite(minutes) ? Math.max(0, minutes) : 0;
  const inc = Number.isFinite(incrementSec) ? Math.max(0, Math.round(incrementSec)) : 0;
  if (m <= 0 && inc <= 0) return UNLIMITED;
  if (m <= 0) m = MINUTE_STEPS[1];
  return {
    id: `${m}+${inc}`,
    label: timeControlLabel(m, inc),
    initialMs: Math.round(m * 60_000),
    incrementMs: inc * 1000,
  };
}

/** Parse a control id; returns `null` for anything that is not a valid id. */
export function parseTimeControlId(id: string): TimeControl | null {
  if (id === "unlimited") return UNLIMITED;
  const match = /^(\d+(?:\.\d+)?)\+(\d+)$/.exec(id);
  if (!match) return null;
  const minutes = Number(match[1]);
  const inc = Number(match[2]);
  if (minutes <= 0 || minutes > 600 || inc > 600) return null;
  return makeTimeControl(minutes, inc);
}

/** Index of the closest slider step. */
export function nearestStepIndex(steps: ReadonlyArray<number>, value: number): number {
  let best = 0;
  for (let i = 1; i < steps.length; i++) {
    if (Math.abs(steps[i] - value) < Math.abs(steps[best] - value)) best = i;
  }
  return best;
}

/** Clocks only start once both players have made their first move (as on lichess). */
export const CLOCK_START_PLY = 2;

export function clockShouldRun(tc: TimeControl, pliesPlayed: number): boolean {
  return tc.initialMs > 0 && pliesPlayed >= CLOCK_START_PLY;
}

/**
 * Clock bookkeeping after `mover` has played a move: the increment is added, except for
 * the first move of each side (the clock is not running yet).
 */
export function clocksAfterMove(
  clocksMs: Record<Color, number>,
  mover: Color,
  pliesBeforeMove: number,
  tc: TimeControl,
): Record<Color, number> {
  if (tc.initialMs <= 0 || tc.incrementMs <= 0 || pliesBeforeMove < CLOCK_START_PLY) {
    return { ...clocksMs };
  }
  return { ...clocksMs, [mover]: clocksMs[mover] + tc.incrementMs };
}

/** Remaining time under which a clock is shown as "low" (lichess: clamp(initial / 8, 10s, 60s)). */
export function lowTimeThresholdMs(initialMs: number): number {
  return Math.min(60_000, Math.max(10_000, initialMs / 8));
}

export function isLowTime(remainingMs: number, initialMs: number): boolean {
  return initialMs > 0 && remainingMs < lowTimeThresholdMs(initialMs);
}
