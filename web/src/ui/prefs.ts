import type { Locale } from "../i18n/messages";

export type UiTheme = "dark" | "light";
export type BoardTheme = "wood" | "brown" | "blue" | "green" | "walnut" | "purple" | "grey";
export type PieceSet = "disc" | "classic" | "flat" | "outline";
export type AnimationSpeed = "off" | "fast" | "normal" | "slow";

export interface UiPrefs {
  uiTheme: UiTheme;
  boardTheme: BoardTheme;
  pieceSet: PieceSet;
  showNumbers: boolean;
  /** Put the square numbers around the board instead of inside every square. */
  edgeNumbers: boolean;
  showMainDiagonal: boolean;
  blackFirst: boolean;
  locale: Locale;
  /** Play synthesized move / capture / game-end sounds. */
  sound: boolean;
  /** Piece slide animation speed. */
  animation: AnimationSpeed;
  /** Tint the squares of the last move. */
  highlightLastMove: boolean;
  /** Show dots on legal destination squares of the selected piece. */
  showLegalMoves: boolean;
  /** Allow queueing one premove while the opponent is to move. */
  premove: boolean;
}

export const LS_UI_PREFS_KEY = "limakhos_ui_prefs_v2";
/** Pre-redesign key: still read once so sound, language etc. survive the new default look. */
export const LS_UI_PREFS_KEY_V1 = "limakhos_ui_prefs_v1";

export const BOARD_THEMES: ReadonlyArray<{
  id: BoardTheme;
  lightHex: string;
  darkHex: string;
}> = [
  { id: "wood", lightHex: "#e2c497", darkHex: "#b9743f" },
  { id: "brown", lightHex: "#f0d9b5", darkHex: "#b58863" },
  { id: "blue", lightHex: "#dee3e6", darkHex: "#8ca2ad" },
  { id: "green", lightHex: "#ffffdd", darkHex: "#86a666" },
  { id: "walnut", lightHex: "#d7b892", darkHex: "#7d5434" },
  { id: "purple", lightHex: "#d9cfe3", darkHex: "#8a6fa6" },
  { id: "grey", lightHex: "#dcdcdc", darkHex: "#8d8d8d" },
];

export const PIECE_SETS: ReadonlyArray<PieceSet> = ["disc", "classic", "flat", "outline"];

/** Duration of the piece slide animation per speed setting (0 disables it). */
export const ANIMATION_MS: Readonly<Record<AnimationSpeed, number>> = {
  off: 0,
  fast: 150,
  normal: 280,
  slow: 520,
};

export const ANIMATION_SPEEDS: ReadonlyArray<AnimationSpeed> = ["off", "fast", "normal", "slow"];

export const DEFAULT_UI_PREFS: UiPrefs = {
  uiTheme: "light",
  boardTheme: "wood",
  pieceSet: "disc",
  showNumbers: true,
  edgeNumbers: true,
  showMainDiagonal: true,
  blackFirst: false,
  locale: "th",
  sound: true,
  animation: "normal",
  highlightLastMove: true,
  showLegalMoves: true,
  premove: true,
};

function isUiTheme(value: unknown): value is UiTheme {
  return value === "dark" || value === "light";
}

function isBoardTheme(value: unknown): value is BoardTheme {
  return BOARD_THEMES.some((theme) => theme.id === value);
}

function isPieceSet(value: unknown): value is PieceSet {
  return PIECE_SETS.includes(value as PieceSet);
}

function isAnimationSpeed(value: unknown): value is AnimationSpeed {
  return ANIMATION_SPEEDS.includes(value as AnimationSpeed);
}

function isLocale(value: unknown): value is Locale {
  return value === "th" || value === "en";
}

function getStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") {
      return null;
    }
    return localStorage;
  } catch {
    return null;
  }
}

function pickBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** Validate every field individually, replacing invalid ones with defaults. */
export function normalizePrefs(raw: Partial<Record<keyof UiPrefs, unknown>>): UiPrefs {
  const d = DEFAULT_UI_PREFS;
  return {
    uiTheme: isUiTheme(raw.uiTheme) ? raw.uiTheme : d.uiTheme,
    boardTheme: isBoardTheme(raw.boardTheme) ? raw.boardTheme : d.boardTheme,
    pieceSet: isPieceSet(raw.pieceSet) ? raw.pieceSet : d.pieceSet,
    showNumbers: pickBool(raw.showNumbers, d.showNumbers),
    edgeNumbers: pickBool(raw.edgeNumbers, d.edgeNumbers),
    showMainDiagonal: pickBool(raw.showMainDiagonal, d.showMainDiagonal),
    blackFirst: pickBool(raw.blackFirst, d.blackFirst),
    locale: isLocale(raw.locale) ? raw.locale : d.locale,
    sound: pickBool(raw.sound, d.sound),
    animation: isAnimationSpeed(raw.animation) ? raw.animation : d.animation,
    highlightLastMove: pickBool(raw.highlightLastMove, d.highlightLastMove),
    showLegalMoves: pickBool(raw.showLegalMoves, d.showLegalMoves),
    premove: pickBool(raw.premove, d.premove),
  };
}

/**
 * Saved v1 prefs always contained every field, so a value equal to the old default says nothing
 * about the player's taste: let those follow the new defaults and keep the rest.
 */
function migrateV1(raw: Record<string, unknown>): Record<string, unknown> {
  const next = { ...raw };
  if (next.uiTheme === "dark") delete next.uiTheme;
  if (next.boardTheme === "brown") delete next.boardTheme;
  if (next.pieceSet === "classic") delete next.pieceSet;
  return next;
}

export function loadUiPrefs(): UiPrefs {
  const storage = getStorage();
  if (!storage) {
    return { ...DEFAULT_UI_PREFS };
  }

  let raw: string | null = null;
  let isV1 = false;
  try {
    raw = storage.getItem(LS_UI_PREFS_KEY);
    if (!raw) {
      raw = storage.getItem(LS_UI_PREFS_KEY_V1);
      isV1 = true;
    }
  } catch {
    return { ...DEFAULT_UI_PREFS };
  }

  if (!raw) {
    return { ...DEFAULT_UI_PREFS };
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ...DEFAULT_UI_PREFS };
    }
    const fields = parsed as Record<string, unknown>;
    return normalizePrefs(isV1 ? migrateV1(fields) : fields);
  } catch {
    return { ...DEFAULT_UI_PREFS };
  }
}

export function saveUiPrefs(prefs: UiPrefs): void {
  const storage = getStorage();
  if (!storage) {
    return;
  }

  try {
    storage.setItem(LS_UI_PREFS_KEY, JSON.stringify(normalizePrefs(prefs)));
  } catch {
    // Ignore storage quota or security errors.
  }
}

export function applyThemeAttributes(
  prefs: Pick<UiPrefs, "uiTheme" | "boardTheme"> & Partial<Pick<UiPrefs, "pieceSet">>,
): void {
  if (typeof document === "undefined" || !document.documentElement) {
    return;
  }
  const root = document.documentElement;
  root.dataset.theme = isUiTheme(prefs.uiTheme) ? prefs.uiTheme : DEFAULT_UI_PREFS.uiTheme;
  root.dataset.boardTheme = isBoardTheme(prefs.boardTheme)
    ? prefs.boardTheme
    : DEFAULT_UI_PREFS.boardTheme;
  root.dataset.pieceSet = isPieceSet(prefs.pieceSet) ? prefs.pieceSet : DEFAULT_UI_PREFS.pieceSet;
}
