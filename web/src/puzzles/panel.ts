import type { Color } from "../engine/types";
import { PUZZLE_THEMES } from "./data";
import { themeLabel, type PuzzleLabels } from "./labels";
import type { PuzzleHistoryItem } from "./storage";

export type TrainerTab = "rated" | "streak" | "storm";
export type TrainerStatus = "loading" | "setup" | "solving" | "wrong" | "solved" | "revealed" | "over";

export interface TrainerView {
  tab: TrainerTab;
  loading: boolean;
  error: string | null;
  puzzleId: string | null;
  puzzleRating: number | null;
  themes: string[];
  playerColor: Color;
  status: TrainerStatus;
  /** True when this puzzle result changes the rating. */
  rated: boolean;
  hintLevel: number;
  rating: number;
  /** Rating change of the current puzzle (null until it has been decided). */
  delta: number | null;
  streak: number;
  history: PuzzleHistoryItem[];
  theme: string | null;
  themeCounts: Record<string, number>;
  run: {
    started: boolean;
    over: boolean;
    score: number;
    best: number;
    newBest: boolean;
    skipAvailable: boolean;
    remainingMs: number;
    mistakes: number;
  };
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatStormTime(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatDelta(delta: number): string {
  return delta > 0 ? `+${delta}` : String(delta);
}

function tabsHtml(v: TrainerView, l: PuzzleLabels): string {
  const tab = (id: TrainerTab, label: string) =>
    `<button type="button" class="pz-tab ${v.tab === id ? "is-active" : ""}" data-pz-tab="${id}">${escapeHtml(label)}</button>`;
  return `<div class="pz-tabs" role="tablist">${tab("rated", l.tabRated)}${tab("streak", l.tabStreak)}${tab("storm", l.tabStorm)}</div>`;
}

export function historyHtml(history: PuzzleHistoryItem[], l: PuzzleLabels, currentId: string | null): string {
  if (history.length === 0) return `<div class="pz-empty">${escapeHtml(l.historyEmpty)}</div>`;
  const chips = [...history]
    .reverse()
    .map((h) => {
      const tip = `${l.puzzleLabel} ${h.id} (${h.puzzleRating}) - ${h.ok ? l.solvedOk : l.solvedFail}${
        h.delta !== 0 ? ` ${formatDelta(h.delta)}` : ""
      }`;
      return `<button type="button" class="pz-chip ${h.ok ? "is-ok" : "is-fail"} ${
        h.id === currentId ? "is-current" : ""
      }" data-pz-open="${escapeHtml(h.id)}" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}"><span>${
        h.delta !== 0 ? formatDelta(h.delta) : h.ok ? "✓" : "✗"
      }</span></button>`;
    })
    .join("");
  return `<div class="pz-history">${chips}</div>`;
}

function themeFilterHtml(v: TrainerView, l: PuzzleLabels): string {
  const options = PUZZLE_THEMES.filter((id) => (v.themeCounts[id] ?? 0) > 0)
    .map(
      (id) =>
        `<option value="${id}" ${v.theme === id ? "selected" : ""}>${escapeHtml(themeLabel(l, id))} (${v.themeCounts[id]})</option>`,
    )
    .join("");
  return `
    <label class="pz-filter">
      <span>${escapeHtml(l.themeFilter)}</span>
      <select id="pz-theme-filter">
        <option value="" ${v.theme ? "" : "selected"}>${escapeHtml(l.allThemes)}</option>
        ${options}
      </select>
    </label>`;
}

function promptHtml(v: TrainerView, l: PuzzleLabels): string {
  const colorDot = `<span class="color-dot is-${v.playerColor}"></span>`;
  const findText = v.playerColor === "light" ? l.findBestLight : l.findBestDark;
  switch (v.status) {
    case "loading":
    case "setup":
      return `<div class="pz-prompt"><div class="pz-prompt-title">${escapeHtml(
        v.status === "loading" ? l.loading : l.opponentMoving,
      )}</div></div>`;
    case "wrong":
      return `
        <div class="pz-prompt is-bad">
          <div class="pz-prompt-title">✗ ${escapeHtml(l.notTheMove)}</div>
          <div class="pz-prompt-sub">${escapeHtml(findText)}</div>
        </div>`;
    case "solved":
      return `
        <div class="pz-prompt is-good">
          <div class="pz-prompt-title">✓ ${escapeHtml(l.success)}${
            v.delta !== null && v.delta !== 0
              ? ` <span class="pz-delta ${v.delta > 0 ? "is-up" : "is-down"}">${formatDelta(v.delta)}</span>`
              : ""
          }</div>
        </div>`;
    case "revealed":
      return `
        <div class="pz-prompt is-hint">
          <div class="pz-prompt-title">${escapeHtml(l.solutionShown)}${
            v.delta !== null && v.delta !== 0
              ? ` <span class="pz-delta ${v.delta > 0 ? "is-up" : "is-down"}">${formatDelta(v.delta)}</span>`
              : ""
          }</div>
        </div>`;
    default:
      return `
        <div class="pz-prompt">
          <div class="pz-prompt-title">${colorDot}${escapeHtml(l.yourTurn)}</div>
          <div class="pz-prompt-sub">${escapeHtml(findText)}</div>
        </div>`;
  }
}

function infoHtml(v: TrainerView, l: PuzzleLabels): string {
  if (!v.puzzleId) return "";
  const finished = v.status === "solved" || v.status === "revealed";
  const showRating = finished || v.tab !== "rated" ? true : false;
  const rating =
    showRating && v.puzzleRating !== null
      ? `<span class="li-badge">${escapeHtml(l.puzzleRating)} ${v.puzzleRating}</span>`
      : `<span class="li-badge" title="${escapeHtml(l.ratingHidden)}">${escapeHtml(l.puzzleRating)} ?</span>`;
  const themes =
    finished && v.themes.length > 0
      ? `<div class="pz-themes"><span class="pz-themes-label">${escapeHtml(l.themesLabel)}</span>${v.themes
          .map((t) => `<span class="pz-theme">${escapeHtml(themeLabel(l, t))}</span>`)
          .join("")}</div>`
      : "";
  const replay =
    v.tab === "rated" && !v.rated && v.status !== "loading" && v.status !== "setup"
      ? `<div class="pz-note">${escapeHtml(l.unratedReplay)}</div>`
      : "";
  return `
    <div class="pz-info">
      <div class="pz-info-row">
        <span class="pz-id">${escapeHtml(l.puzzleLabel)} <button type="button" class="pz-link" data-pz-action="copy" title="${escapeHtml(
          l.copyLink,
        )}">#${escapeHtml(v.puzzleId)}</button></span>
        ${rating}
      </div>
      ${themes}
      ${replay}
    </div>`;
}

function controlsHtml(v: TrainerView, l: PuzzleLabels): string {
  const solving = v.status === "solving" || v.status === "wrong";
  const done = v.status === "solved" || v.status === "revealed";
  const hintBtn = `<button type="button" class="li-btn is-sm" data-pz-action="hint" ${solving ? "" : "disabled"}>${escapeHtml(
    l.hint,
  )}${v.hintLevel > 0 ? ` (${v.hintLevel}/2)` : ""}</button>`;
  const viewBtn = `<button type="button" class="li-btn is-sm" data-pz-action="solution" ${
    solving ? "" : "disabled"
  }>${escapeHtml(l.viewSolution)}</button>`;
  const tryBtn =
    v.status === "wrong"
      ? `<button type="button" class="li-btn is-sm is-primary" data-pz-action="retry">${escapeHtml(l.tryAgain)}</button>`
      : "";
  const nextBtn =
    v.tab === "rated"
      ? `<button type="button" class="li-btn is-sm ${done ? "is-primary" : ""}" data-pz-action="next" ${
          v.status === "loading" || v.status === "setup" ? "disabled" : ""
        }>${escapeHtml(l.nextPuzzle)}</button>`
      : "";
  return `<div class="inline-row pz-controls">${tryBtn}${hintBtn}${viewBtn}${nextBtn}</div>`;
}

function ratedBody(v: TrainerView, l: PuzzleLabels): string {
  return `
    <div class="pz-rating-row">
      <div class="pz-rating">
        <span class="pz-rating-label">${escapeHtml(l.ratingLabel)}</span>
        <strong class="pz-rating-value">${Math.round(v.rating)}</strong>
        ${
          v.delta !== null && v.delta !== 0 && (v.status === "solved" || v.status === "revealed" || v.status === "wrong")
            ? `<span class="pz-delta ${v.delta > 0 ? "is-up" : "is-down"}">${formatDelta(v.delta)}</span>`
            : ""
        }
      </div>
      <span class="li-badge ${v.streak > 0 ? "is-good" : ""}" title="${escapeHtml(l.streakLabel)}">${escapeHtml(
        l.streakLabel,
      )} ${v.streak}</span>
    </div>
    ${promptHtml(v, l)}
    ${infoHtml(v, l)}
    ${controlsHtml(v, l)}
    ${themeFilterHtml(v, l)}`;
}

function streakBody(v: TrainerView, l: PuzzleLabels): string {
  const r = v.run;
  const head = `<p class="pz-desc">${escapeHtml(l.streakDesc)}</p>`;
  if (!r.started || r.over) {
    return `
      ${head}
      <div class="pz-score-row">
        <span>${escapeHtml(l.streakScore)} <strong id="pz-run-score">${r.score}</strong></span>
        <span class="li-badge">${escapeHtml(l.streakBest)} ${r.best}</span>
      </div>
      ${r.over ? `<div class="pz-prompt is-bad"><div class="pz-prompt-title">${escapeHtml(l.streakOver)}${r.newBest ? ` - ${escapeHtml(l.streakNewBest)}` : ""}</div></div>` : ""}
      ${v.puzzleId && r.over ? infoHtml(v, l) : ""}
      <div class="inline-row"><button type="button" class="li-btn is-sm is-primary" data-pz-action="run-start">${escapeHtml(
        r.over ? l.newRun : l.streakStart,
      )}</button></div>`;
  }
  return `
    ${head}
    <div class="pz-score-row">
      <span>${escapeHtml(l.streakScore)} <strong id="pz-run-score">${r.score}</strong></span>
      <span class="li-badge">${escapeHtml(l.streakBest)} ${r.best}</span>
    </div>
    ${promptHtml(v, l)}
    <div class="inline-row pz-controls">
      <button type="button" class="li-btn is-sm" data-pz-action="hint" ${v.status === "solving" || v.status === "wrong" ? "" : "disabled"}>${escapeHtml(l.hint)}</button>
      <button type="button" class="li-btn is-sm" data-pz-action="skip" ${r.skipAvailable && v.status === "solving" ? "" : "disabled"}>${escapeHtml(l.streakSkip)}</button>
    </div>`;
}

function stormBody(v: TrainerView, l: PuzzleLabels): string {
  const r = v.run;
  const head = `<p class="pz-desc">${escapeHtml(l.stormDesc)}</p>`;
  const stats = `
    <div class="pz-score-row">
      <span>${escapeHtml(l.stormSolved)} <strong id="pz-run-score">${r.score}</strong></span>
      <span>${escapeHtml(l.stormMistakes)} <strong>${r.mistakes}</strong></span>
      <span class="li-badge">${escapeHtml(l.stormBest)} ${r.best}</span>
    </div>`;
  if (!r.started || r.over) {
    return `
      ${head}
      ${stats}
      ${r.over ? `<div class="pz-prompt is-hint"><div class="pz-prompt-title">${escapeHtml(l.stormOver)}${r.newBest ? ` - ${escapeHtml(l.stormNewBest)}` : ""}</div></div>` : ""}
      <div class="inline-row"><button type="button" class="li-btn is-sm is-primary" data-pz-action="run-start">${escapeHtml(
        r.over ? l.newRun : l.stormStart,
      )}</button></div>`;
  }
  return `
    <div class="pz-storm-clock ${r.remainingMs <= 15_000 ? "is-low" : ""}" id="pz-storm-clock">${formatStormTime(r.remainingMs)}</div>
    ${stats}
    ${promptHtml(v, l)}`;
}

export function renderTrainerPanelHtml(v: TrainerView, l: PuzzleLabels): string {
  let body: string;
  if (v.error) {
    body = `
      <div class="pz-prompt is-bad"><div class="pz-prompt-title">${escapeHtml(l.loadError)}</div><div class="pz-prompt-sub">${escapeHtml(v.error)}</div></div>
      <div class="inline-row"><button type="button" class="li-btn is-sm is-primary" data-pz-action="reload">${escapeHtml(l.retry)}</button></div>`;
  } else if (v.loading) {
    body = `<div class="pz-prompt"><div class="pz-prompt-title">${escapeHtml(l.loading)}</div></div>`;
  } else if (v.tab === "streak") {
    body = streakBody(v, l);
  } else if (v.tab === "storm") {
    body = stormBody(v, l);
  } else {
    body = ratedBody(v, l);
  }
  return `
    <div class="li-box pz-box">
      <div class="li-box-header">
        <h2 class="li-box-title">${escapeHtml(l.title)}</h2>
        <span class="li-badge is-accent">${Math.round(v.rating)}</span>
      </div>
      <div class="li-box-body pz-body">
        ${tabsHtml(v, l)}
        ${body}
      </div>
    </div>
    <div class="li-box pz-box">
      <div class="li-box-header"><h2 class="li-box-title">${escapeHtml(l.history)}</h2></div>
      <div class="li-box-body">${historyHtml(v.history, l, v.puzzleId)}</div>
    </div>`;
}
