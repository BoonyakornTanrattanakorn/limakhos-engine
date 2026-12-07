import type { Messages } from "../i18n/messages";
import {
  MOVE_CLASS_GLYPH,
  MOVE_CLASS_ORDER,
  type MoveClass,
  type SideSummary,
} from "./classify";
import { formatPositionEval, type GameReview, type MoveReview } from "./review";

/** Badge / icon colours per classification (chosen to stay legible on both UI themes). */
export const MOVE_CLASS_COLORS: Record<MoveClass, string> = {
  brilliant: "#1baca6",
  great: "#5c8bb0",
  best: "#6fa832",
  excellent: "#8bb94a",
  good: "#86a37a",
  book: "#a88865",
  inaccuracy: "#e6a91f",
  mistake: "#e58f2a",
  blunder: "#ca3431",
  forced: "#8a8886",
};

export function escapeText(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Compact round icon used in the move list and the summary. */
export function classIconHtml(cls: MoveClass, title?: string): string {
  const label = escapeText(title ?? cls);
  return `<span class="rv-icon rv-${cls}" title="${label}" aria-label="${label}">${escapeText(MOVE_CLASS_GLYPH[cls])}</span>`;
}

export const GRAPH_WIDTH = 300;
export const GRAPH_HEIGHT = 72;

/** Map a ply index to the graph's x coordinate (first position at the left edge). */
export function graphX(ply: number, total: number): number {
  if (total <= 1) return 0;
  return (ply / (total - 1)) * GRAPH_WIDTH;
}

/** Inverse of {@link graphX}: nearest ply for a 0..1 horizontal fraction. */
export function plyFromGraphFraction(fraction: number, total: number): number {
  if (total <= 1) return 0;
  return Math.max(0, Math.min(total - 1, Math.round(fraction * (total - 1))));
}

/**
 * SVG evaluation graph: the light-coloured area is Light's win probability, so a curve near the
 * top means Light is winning. Dots mark standout moves; the cursor line follows the board.
 */
export function renderEvalGraphSvg(review: GameReview, cursor: number): string {
  const total = review.positions.length;
  const yOf = (winPct: number) => ((100 - winPct) / 100) * GRAPH_HEIGHT;
  const pts = review.positions.map((p, i) => `${graphX(i, total).toFixed(1)},${yOf(p.lightWinPercent).toFixed(1)}`);

  const line = pts.length > 1 ? pts.join(" ") : `0,${GRAPH_HEIGHT / 2} ${GRAPH_WIDTH},${GRAPH_HEIGHT / 2}`;
  const area = `0,${GRAPH_HEIGHT} ${line} ${GRAPH_WIDTH},${GRAPH_HEIGHT}`;

  const dots = review.moves
    .filter((m) => m.cls === "brilliant" || m.cls === "great" || m.cls === "mistake" || m.cls === "blunder")
    .map((m) => {
      const pos = review.positions[m.ply];
      if (!pos) return "";
      return `<circle class="rv-graph-dot" cx="${graphX(m.ply, total).toFixed(1)}" cy="${yOf(pos.lightWinPercent).toFixed(1)}" r="2.6" fill="${MOVE_CLASS_COLORS[m.cls]}"/>`;
    })
    .join("");

  const cx = graphX(Math.max(0, Math.min(total - 1, cursor)), total).toFixed(1);
  return `
    <svg class="rv-graph-svg" viewBox="0 0 ${GRAPH_WIDTH} ${GRAPH_HEIGHT}" preserveAspectRatio="none" role="img" aria-label="Evaluation graph">
      <rect class="rv-graph-bg" x="0" y="0" width="${GRAPH_WIDTH}" height="${GRAPH_HEIGHT}"/>
      <polygon class="rv-graph-area" points="${area}"/>
      <polyline class="rv-graph-line" points="${line}" fill="none"/>
      <line class="rv-graph-mid" x1="0" y1="${GRAPH_HEIGHT / 2}" x2="${GRAPH_WIDTH}" y2="${GRAPH_HEIGHT / 2}"/>
      ${dots}
      <line class="rv-graph-cursor" x1="${cx}" y1="0" x2="${cx}" y2="${GRAPH_HEIGHT}"/>
    </svg>`;
}

function sideSummaryHtml(side: "light" | "dark", sum: SideSummary, t: Messages): string {
  const chips = MOVE_CLASS_ORDER.filter((cls) => sum.counts[cls] > 0)
    .map(
      (cls) =>
        `<span class="rv-chip" title="${escapeText(t.reviewClass[cls])}">${classIconHtml(cls, t.reviewClass[cls])}<b>${sum.counts[cls]}</b></span>`,
    )
    .join("");
  return `
    <div class="rv-side">
      <div class="rv-side-head">
        <span class="color-dot is-${side}"></span>
        <span>${escapeText(side === "light" ? t.lightSide : t.darkSide)}</span>
      </div>
      <div class="rv-acc"><b>${sum.accuracy.toFixed(1)}</b><span>% ${escapeText(t.reviewAccuracy)}</span></div>
      <div class="rv-chips">${chips}</div>
    </div>`;
}

export function renderSummaryHtml(review: GameReview, t: Messages): string {
  return `<div class="rv-summary">${sideSummaryHtml("light", review.summary.light, t)}${sideSummaryHtml("dark", review.summary.dark, t)}</div>`;
}

export interface MoveCardContext {
  review: GameReview;
  cursor: number;
  t: Messages;
}

/** Description of the move that led to the selected position, plus a pointer to the better move. */
export function renderMoveCardHtml(ctx: MoveCardContext): string {
  const { review, cursor, t } = ctx;
  const position = review.positions[cursor];
  const evalText = position ? formatPositionEval(position) : "";
  const evalBadge = `<span class="rv-eval" title="${escapeText(t.reviewEvalLabel)}">${escapeText(evalText)}</span>`;

  if (cursor === 0) {
    return `<div class="rv-card is-plain"><span>${escapeText(t.reviewStartPosition)}</span>${evalBadge}</div>`;
  }
  const mv: MoveReview | undefined = review.moves.find((m) => m.ply === cursor);
  if (!mv) {
    return `<div class="rv-card is-plain"><span>${escapeText(t.reviewSelectMove)}</span>${evalBadge}</div>`;
  }

  const label = t.reviewClass[mv.cls];
  const better = mv.betterMove
    ? `<div class="rv-card-better">
        <span>${escapeText(t.reviewBestWas)} <b>${escapeText(mv.betterMove.notation)}</b></span>
        <button type="button" class="li-btn is-sm" data-review-show-best="${mv.ply - 1}">${escapeText(t.reviewShowBest)}</button>
      </div>`
    : "";
  return `
    <div class="rv-card" style="--rv-color:${MOVE_CLASS_COLORS[mv.cls]}">
      <div class="rv-card-head">
        ${classIconHtml(mv.cls, label)}
        <span class="rv-card-move">${escapeText(mv.notation)}</span>
        <span class="rv-card-label">${escapeText(label)}</span>
        ${evalBadge}
      </div>
      <div class="rv-card-hint">${escapeText(t.reviewClassHint[mv.cls])}</div>
      ${better}
    </div>`;
}
