import type { Color } from "../engine/types";

/** One mined puzzle (see `crates/makhos-puzzles`). Moves are long notation, e.g. `10-15`, `6x15x22x31`. */
export interface PuzzleRecord {
  id: string;
  /** Position BEFORE the opponent's blunder. */
  fen: string;
  /** The blunder, played automatically when the puzzle starts. */
  setup: string;
  /** Alternating `[player, opponent, player, ...]`. */
  solution: string[];
  rating: number;
  themes: string[];
}

export interface PuzzleDatabase {
  puzzles: PuzzleRecord[];
  byId: Map<string, PuzzleRecord>;
}

/** Theme ids in display order (the generator emits exactly these). */
export const PUZZLE_THEMES = [
  "oneMove",
  "short",
  "long",
  "veryLong",
  "multiCapture",
  "sacrifice",
  "quietMove",
  "promotion",
  "kingTactic",
  "crushing",
  "advantage",
  "wipeout",
  "blockade",
  "opening",
  "middlegame",
  "endgame",
] as const;

export type PuzzleThemeId = (typeof PUZZLE_THEMES)[number];

const NOTATION = /^\d{1,2}([-x]\d{1,2})+$/;

function isPuzzleRecord(v: unknown): v is PuzzleRecord {
  if (typeof v !== "object" || v === null) return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.id === "string" &&
    p.id.length > 0 &&
    typeof p.fen === "string" &&
    /^[WB]:/.test(p.fen) &&
    typeof p.setup === "string" &&
    NOTATION.test(p.setup) &&
    Array.isArray(p.solution) &&
    p.solution.length > 0 &&
    p.solution.every((m) => typeof m === "string" && NOTATION.test(m)) &&
    typeof p.rating === "number" &&
    Number.isFinite(p.rating) &&
    Array.isArray(p.themes) &&
    p.themes.every((t) => typeof t === "string")
  );
}

/** Validate the JSON payload, dropping malformed rows and duplicate ids. */
export function parsePuzzleFile(json: unknown): PuzzleRecord[] {
  const rows =
    typeof json === "object" && json !== null && Array.isArray((json as { puzzles?: unknown }).puzzles)
      ? ((json as { puzzles: unknown[] }).puzzles as unknown[])
      : [];
  const seen = new Set<string>();
  const out: PuzzleRecord[] = [];
  for (const row of rows) {
    if (!isPuzzleRecord(row) || seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row);
  }
  return out;
}

export function buildDatabase(puzzles: PuzzleRecord[]): PuzzleDatabase {
  return { puzzles, byId: new Map(puzzles.map((p) => [p.id, p])) };
}

let cached: Promise<PuzzleDatabase> | null = null;

/** Fetch (once) `puzzles/puzzles.json` relative to the site base. */
export function loadPuzzleDatabase(baseUrl: string = import.meta.env.BASE_URL ?? "/"): Promise<PuzzleDatabase> {
  if (!cached) {
    const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    cached = fetch(`${base}puzzles/puzzles.json`)
      .then((res) => {
        if (!res.ok) throw new Error(`Puzzle data request failed (${res.status})`);
        return res.json() as Promise<unknown>;
      })
      .then((json) => {
        const puzzles = parsePuzzleFile(json);
        if (puzzles.length === 0) throw new Error("Puzzle data is empty");
        return buildDatabase(puzzles);
      })
      .catch((err) => {
        cached = null;
        throw err;
      });
  }
  return cached;
}

/** The solver is the side that did NOT blunder, i.e. the opponent of the side to move in `fen`. */
export function puzzlePlayerColor(fen: string): Color {
  return fen.trim().toUpperCase().startsWith("W") ? "dark" : "light";
}

/** Number of moves the solver has to find. */
export function playerMoveCount(p: PuzzleRecord): number {
  return Math.ceil(p.solution.length / 2);
}
