import type { Messages } from "../i18n/messages";
import { ICONS } from "../ui/icons";
import {
  INCREMENT_STEPS,
  MINUTE_STEPS,
  formatMinutes,
  makeTimeControl,
  nearestStepIndex,
  timeCategory,
  type TimeCategory,
  type TimeControl,
} from "./timeControl";

/** Settings edited in the lichess-style "Create a game" dialog. */
export type CreateGameSide = "light" | "dark" | "random";
export type CreateGameOpponent = "ai" | "local";

export interface CreateGameSettings {
  opponent: CreateGameOpponent;
  side: CreateGameSide;
  /** Initial time in minutes (`0` with no increment = unlimited). */
  minutes: number;
  /** Increment in seconds. */
  increment: number;
  /** Computer level 1-8. */
  level: number;
}

export const CREATE_GAME_KEY = "limakhos_create_game_v1";

export const DEFAULT_CREATE_GAME: CreateGameSettings = {
  opponent: "ai",
  side: "random",
  minutes: 5,
  increment: 3,
  level: 3,
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function snap(steps: ReadonlyArray<number>, value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return steps[nearestStepIndex(steps, value)];
}

/** Validate a stored / partial settings object field by field. */
export function normalizeCreateGame(raw: unknown): CreateGameSettings {
  const d = DEFAULT_CREATE_GAME;
  if (!isRecord(raw)) return { ...d };
  const level =
    typeof raw.level === "number" && Number.isFinite(raw.level)
      ? Math.max(1, Math.min(8, Math.round(raw.level)))
      : d.level;
  return {
    opponent: raw.opponent === "local" ? "local" : "ai",
    side: raw.side === "light" || raw.side === "dark" || raw.side === "random" ? raw.side : d.side,
    minutes: snap(MINUTE_STEPS, raw.minutes, d.minutes),
    increment: snap(INCREMENT_STEPS, raw.increment, d.increment),
    level,
  };
}

export function loadCreateGame(): CreateGameSettings {
  try {
    const raw = localStorage.getItem(CREATE_GAME_KEY);
    return normalizeCreateGame(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_CREATE_GAME };
  }
}

export function saveCreateGame(settings: CreateGameSettings): void {
  try {
    localStorage.setItem(CREATE_GAME_KEY, JSON.stringify(normalizeCreateGame(settings)));
  } catch {
    // Remembering the last choice is optional.
  }
}

/** The time control the settings describe. */
export function settingsTimeControl(s: Pick<CreateGameSettings, "minutes" | "increment">): TimeControl {
  return makeTimeControl(s.minutes, s.increment);
}

export function categoryText(t: Messages, cat: TimeCategory): string {
  switch (cat) {
    case "bullet":
      return t.homeCatBullet;
    case "blitz":
      return t.homeCatBlitz;
    case "rapid":
      return t.homeCatRapid;
    case "classical":
      return t.homeCatClassical;
    case "unlimited":
      return t.homeCatUnlimited;
  }
}

/** `5+3 • Blitz` style summary of the chosen control. */
export function summaryText(t: Messages, s: Pick<CreateGameSettings, "minutes" | "increment">): string {
  const tc = settingsTimeControl(s);
  return `${tc.label} • ${categoryText(t, timeCategory(tc.initialMs, tc.incrementMs))}`;
}

export function minutesValueText(minutes: number): string {
  return minutes <= 0 ? "∞" : formatMinutes(minutes);
}

export interface CreateGameView {
  t: Messages;
  settings: CreateGameSettings;
  /** `home` lets the user pick the opponent type; `game` restarts the running game. */
  origin: "home" | "game";
  escape: (raw: string) => string;
}

/** Markup of the dialog body (the overlay and close button are added by the caller). */
export function renderCreateGameHtml(v: CreateGameView): string {
  const { t, settings: s, escape } = v;
  const minuteIdx = nearestStepIndex(MINUTE_STEPS, s.minutes);
  const incIdx = nearestStepIndex(INCREMENT_STEPS, s.increment);
  const ai = s.opponent === "ai";

  const opponentTabs =
    v.origin === "home"
      ? `
        <div class="segmented-group cg-opponent" role="tablist">
          <button type="button" class="seg-btn ${ai ? "is-active" : ""}" data-cg-opponent="ai">${ICONS.ai}<span>${escape(t.homePlayComputer)}</span></button>
          <button type="button" class="seg-btn ${!ai ? "is-active" : ""}" data-cg-opponent="local">${ICONS.local}<span>${escape(t.homePlayFriend)}</span></button>
        </div>`
      : "";

  const levelGrid = ai
    ? `
      <div class="cg-field">
        <span class="field-label">${escape(t.aiLevel)}</span>
        <div class="level-grid">
          ${[1, 2, 3, 4, 5, 6, 7, 8]
            .map(
              (lvl) =>
                `<button type="button" class="level-btn ${s.level === lvl ? "is-active" : ""}" data-cg-level="${lvl}">${lvl}</button>`,
            )
            .join("")}
        </div>
      </div>`
    : "";

  const sideButtons = ai
    ? `
      <div class="cg-sides" role="group" aria-label="${escape(t.playAs)}">
        <button type="button" class="cg-side ${s.side === "dark" ? "is-active" : ""}" data-cg-side="dark" title="${escape(t.darkShort)}"><span class="color-dot is-dark"></span><span>${escape(t.darkShort)}</span></button>
        <button type="button" class="cg-side ${s.side === "random" ? "is-active" : ""}" data-cg-side="random" title="${escape(t.homeRandom)}"><span class="cg-dice">${ICONS.shuffle}</span><span>${escape(t.homeRandom)}</span></button>
        <button type="button" class="cg-side ${s.side === "light" ? "is-active" : ""}" data-cg-side="light" title="${escape(t.lightShort)}"><span class="color-dot is-light"></span><span>${escape(t.lightShort)}</span></button>
      </div>`
    : "";

  return `
    ${opponentTabs}
    <div class="cg-field">
      <label class="field-label" for="cg-minutes">${escape(t.cgMinutes)}: <strong id="cg-minutes-val">${escape(minutesValueText(s.minutes))}</strong></label>
      <input type="range" class="cg-slider" id="cg-minutes" min="0" max="${MINUTE_STEPS.length - 1}" step="1" value="${minuteIdx}" />
    </div>
    <div class="cg-field">
      <label class="field-label" for="cg-increment">${escape(t.cgIncrement)}: <strong id="cg-increment-val">${s.increment}</strong></label>
      <input type="range" class="cg-slider" id="cg-increment" min="0" max="${INCREMENT_STEPS.length - 1}" step="1" value="${incIdx}" />
    </div>
    <div class="cg-summary" id="cg-summary">${escape(summaryText(t, s))}</div>
    ${levelGrid}
    ${sideButtons}
    <button type="button" class="li-btn is-primary cg-create" id="cg-create">${escape(v.origin === "home" ? t.cgCreate : t.cgStartGame)}</button>
  `;
}
