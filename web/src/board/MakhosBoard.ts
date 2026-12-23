import type { Color, MoveDto, PieceDto } from "../engine/types";
import {
  MAIN_DIAGONAL_SQUARES,
  displayCellToSquare,
  squareToDisplayCell,
  squareToRowCol,
} from "./coords";
import { renderPieceSvg } from "./pieces";
import { canQueuePremove, type Premove } from "./premove";
import type { PieceSet } from "../ui/prefs";

export interface BoardArrow {
  from: number;
  to: number;
  path?: number[];
  color: string;
  opacity?: number;
  width?: number;
}

/** Small round label drawn over the top-right corner of a square (e.g. a move-quality mark). */
export interface BoardBadge {
  square: number;
  label: string;
  color: string;
}

export interface BoardState {
  pieces: PieceDto[];
  legalMoves: MoveDto[];
  hasCapture: boolean;
  orientation: Color;
  showNumbers: boolean;
  /** Draw the numbers along the right and bottom edges instead of inside each square. */
  edgeNumbers?: boolean;
  showMainDiagonal: boolean;
  interactive: boolean;
  lastMove?: { from: number; to: number; path?: number[] } | null;
  arrows?: BoardArrow[];
  badge?: BoardBadge | null;
  /** Piece artwork; defaults to `classic`. */
  pieceSet?: PieceSet;
  /** Tint the last-move squares (default true). */
  highlightLastMove?: boolean;
  /** Draw dots on legal destination squares (default true). */
  showLegalMoves?: boolean;
  /** Slide animation duration in ms; 0 disables sliding (default 300). */
  animationMs?: number;
  /** While the board is not interactive, this side may queue a single premove. */
  premoveColor?: Color | null;
  /** The currently queued premove (drawn on the board). */
  premove?: Premove | null;
}

export type OnMoveSelected = (move: MoveDto) => void;
/** Called with a new premove, or `null` when the user cancels the queued one. */
export type OnPremove = (premove: Premove | null) => void;

interface LogicalCell {
  row: number;
  col: number;
}

interface UserCircle {
  cell: LogicalCell;
  color: string;
}

interface UserArrow {
  from: LogicalCell;
  to: LogicalCell;
  color: string;
}

/**
 * Purpose-built 8×8 Thai Draughts (Makhos 8) interactive board.
 * Supports TCA 2025 `1–32` numbering, step-by-step multi-jump disambiguation,
 * drag-and-drop + click play, Lichess right-click annotations, and SVG analysis arrows.
 */
export class MakhosBoard {
  private root: HTMLElement;
  private boardFrame: HTMLDivElement;
  private gridEl: HTMLDivElement;
  private piecesLayer: HTMLDivElement;
  private coordsEl: HTMLDivElement;
  private svgLayer: SVGSVGElement;
  private state: BoardState;
  private onMove: OnMoveSelected;
  private animateNext = false;
  /** The next move was dragged by the user, so the piece is already at its destination. */
  private suppressSlide = false;

  /** Current multi-step prefix selected by the user (e.g. `[5]` or `[5, 14]`). */
  private selectedPrefix: number[] = [];
  /** Origin of a premove the user is currently choosing a destination for. */
  private premoveFrom: number | null = null;
  private onPremove: OnPremove | null = null;
  private dragging: {
    sq: number;
    el: HTMLDivElement;
    pointerId: number;
  } | null = null;

  /** User-drawn Lichess-style right-click square circles & arrows. */
  private userCircles: UserCircle[] = [];
  private userArrows: UserArrow[] = [];
  private rightDrawing: {
    from: LogicalCell;
    pointerId: number;
    downColor: string;
  } | null = null;

  constructor(container: HTMLElement, initialState: BoardState, onMove: OnMoveSelected) {
    this.root = container;
    this.state = initialState;
    this.onMove = onMove;

    this.root.classList.add("makhos-board-shell");
    this.root.innerHTML = "";

    this.boardFrame = document.createElement("div");
    this.boardFrame.className = "makhos-board";

    this.gridEl = document.createElement("div");
    this.gridEl.className = "makhos-grid";

    this.piecesLayer = document.createElement("div");
    this.piecesLayer.className = "makhos-pieces";

    this.svgLayer = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.svgLayer.setAttribute("class", "makhos-arrows");
    this.svgLayer.setAttribute("viewBox", "0 0 800 800");

    this.boardFrame.append(this.gridEl, this.piecesLayer, this.svgLayer);
    this.coordsEl = document.createElement("div");
    this.coordsEl.className = "makhos-coords";
    this.coordsEl.setAttribute("aria-hidden", "true");
    this.root.append(this.boardFrame, this.coordsEl);

    this.gridEl.addEventListener("pointerdown", this.handleGridPointerDown);
    this.boardFrame.addEventListener("contextmenu", this.handleContextMenu);
    window.addEventListener("pointermove", this.handlePointerMove);
    window.addEventListener("pointerup", this.handlePointerUp);

    this.render();
  }

  setPremoveHandler(handler: OnPremove | null): void {
    this.onPremove = handler;
  }

  /** Slide the piece of the last move from its origin on the next render (opponent / scripted moves). */
  animateNextMove(): void {
    this.animateNext = true;
  }

  setState(next: Partial<BoardState>): void {
    const positionChanged =
      (next.pieces !== undefined && next.pieces !== this.state.pieces) ||
      (next.legalMoves !== undefined && next.legalMoves !== this.state.legalMoves);
    this.state = { ...this.state, ...next };
    if (positionChanged || !this.state.premoveColor) {
      this.premoveFrom = null;
    }
    if (positionChanged) {
      this.selectedPrefix = [];
      if (this.dragging) {
        this.dragging.el.classList.remove("is-dragging");
        this.dragging = null;
      }
    }
    this.render();
  }

  /**
   * Update only the SVG arrows overlay without touching pieces, grid squares,
   * active selection, or an in-progress piece drag gesture.
   */
  setArrows(arrows: BoardArrow[]): void {
    this.state = { ...this.state, arrows };
    this.renderArrows();
  }

  destroy(): void {
    this.gridEl.removeEventListener("pointerdown", this.handleGridPointerDown);
    this.boardFrame.removeEventListener("contextmenu", this.handleContextMenu);
    window.removeEventListener("pointermove", this.handlePointerMove);
    window.removeEventListener("pointerup", this.handlePointerUp);
  }

  private handleContextMenu = (ev: MouseEvent): void => {
    ev.preventDefault();
  };

  /** Moves that start with the currently selected prefix. */
  private matchingMoves(): MoveDto[] {
    if (this.selectedPrefix.length === 0) return [];
    return this.state.legalMoves.filter((m) => {
      if (m.path.length < this.selectedPrefix.length) return false;
      for (let i = 0; i < this.selectedPrefix.length; i++) {
        if (m.path[i] !== this.selectedPrefix[i]) return false;
      }
      return true;
    });
  }

  private annotationColor(ev: PointerEvent | MouseEvent): string {
    if (ev.ctrlKey || (ev.shiftKey && ev.altKey)) return "#e68f00";
    if (ev.shiftKey) return "#882020";
    if (ev.altKey) return "#003088";
    return "#15781B";
  }

  private hasModifierKey(ev: PointerEvent | MouseEvent): boolean {
    return ev.ctrlKey || ev.shiftKey || ev.altKey;
  }

  private handleGridPointerDown = (ev: PointerEvent): void => {
    // Right-click starts a square mark or arrow annotation
    if (ev.button === 2) {
      this.cancelPremove();
      const cell = this.logicalCellFromClientPoint(ev.clientX, ev.clientY);
      if (!cell) return;
      this.rightDrawing = {
        from: cell,
        pointerId: ev.pointerId,
        downColor: this.annotationColor(ev),
      };
      return;
    }

    // Only left-click interacts with pieces and clears user annotations
    if (ev.button !== 0) return;

    if (this.userCircles.length > 0 || this.userArrows.length > 0) {
      this.userCircles = [];
      this.userArrows = [];
      if (!this.state.interactive && !this.state.premoveColor) {
        this.renderArrows();
        return;
      }
      this.renderArrows();
    }

    if (!this.state.interactive) {
      this.handlePremovePointerDown(ev);
      return;
    }

    const sq = this.squareFromClientPoint(ev.clientX, ev.clientY);
    if (sq === null) {
      this.selectedPrefix = [];
      this.render();
      return;
    }

    // 1. If a piece is already selected, check if clicking `sq` advances or completes a legal move
    if (this.selectedPrefix.length > 0) {
      const candidates = this.matchingMoves();
      const stepIdx = this.selectedPrefix.length;

      // Exact final-destination match (only if unique among candidates)
      const exactFinal = candidates.filter((m) => m.to === sq);
      if (
        exactFinal.length === 1 &&
        !candidates.some((m) => m.path[stepIdx] === sq && m.path.length > stepIdx + 1)
      ) {
        this.commitMove(exactFinal[0]);
        return;
      }

      // Next intermediate jump step match
      const stepMatches = candidates.filter((m) => m.path[stepIdx] === sq);
      if (stepMatches.length === 1 && stepMatches[0].path.length === stepIdx + 1) {
        this.commitMove(stepMatches[0]);
        return;
      }
      if (stepMatches.length > 0) {
        this.selectedPrefix = [...this.selectedPrefix, sq];
        this.render();
        return;
      }
    }

    // 2. Otherwise, try selecting a movable piece on `sq`
    const movesFromSq = this.state.legalMoves.filter((m) => m.from === sq);
    if (movesFromSq.length > 0) {
      this.selectedPrefix = [sq];
      this.render();

      // Begin drag gesture if pointer started on the piece
      const pieceEl = this.piecesLayer.querySelector<HTMLDivElement>(`[data-square="${sq}"]`);
      if (pieceEl) {
        this.dragging = { sq, el: pieceEl, pointerId: ev.pointerId };
        pieceEl.classList.add("is-dragging");
        this.moveDraggedPiece(ev.clientX, ev.clientY);
      }
    } else {
      this.selectedPrefix = [];
      this.render();
    }
  };

  private cancelPremove(): void {
    const had = this.premoveFrom !== null || Boolean(this.state.premove);
    this.premoveFrom = null;
    if (this.state.premove) this.onPremove?.(null);
    if (had) this.render();
  }

  /** Premove selection while it is the opponent's turn: click or drag one of our pieces somewhere. */
  private handlePremovePointerDown(ev: PointerEvent): void {
    const color = this.state.premoveColor;
    if (!color) return;
    const sq = this.squareFromClientPoint(ev.clientX, ev.clientY);
    const own = sq !== null && this.state.pieces.some((p) => p.square === sq && p.color === color);

    if (sq !== null && !own && this.premoveFrom !== null) {
      this.tryQueuePremove(this.premoveFrom, sq);
      return;
    }
    if (this.state.premove) this.onPremove?.(null);
    if (sq !== null && own) {
      this.premoveFrom = sq;
      this.render();
      const pieceEl = this.piecesLayer.querySelector<HTMLDivElement>(`[data-square="${sq}"]`);
      if (pieceEl) {
        this.dragging = { sq, el: pieceEl, pointerId: ev.pointerId };
        pieceEl.classList.add("is-dragging");
        this.moveDraggedPiece(ev.clientX, ev.clientY);
      }
      return;
    }
    this.premoveFrom = null;
    this.render();
  }

  private tryQueuePremove(from: number, to: number): void {
    const color = this.state.premoveColor;
    this.premoveFrom = null;
    if (color && canQueuePremove(this.state.pieces, color, from, to)) {
      this.onPremove?.({ from, to });
    } else {
      this.render();
    }
  }

  private handlePointerMove = (ev: PointerEvent): void => {
    if (!this.dragging || ev.pointerId !== this.dragging.pointerId) return;
    this.moveDraggedPiece(ev.clientX, ev.clientY);
  };

  private handlePointerUp = (ev: PointerEvent): void => {
    if (this.rightDrawing && ev.pointerId === this.rightDrawing.pointerId) {
      const { from, downColor } = this.rightDrawing;
      this.rightDrawing = null;

      const to = this.logicalCellFromClientPoint(ev.clientX, ev.clientY);
      if (!to) return;

      const color = this.hasModifierKey(ev) ? this.annotationColor(ev) : downColor;
      if (from.row === to.row && from.col === to.col) {
        this.toggleUserCircle(from, color);
      } else {
        this.toggleUserArrow(from, to, color);
      }
      this.renderArrows();
      return;
    }

    if (!this.dragging || ev.pointerId !== this.dragging.pointerId) return;
    const { sq, el } = this.dragging;
    el.classList.remove("is-dragging");
    el.style.transform = "";
    this.dragging = null;

    const dropSq = this.squareFromClientPoint(ev.clientX, ev.clientY);
    if (!this.state.interactive && this.state.premoveColor) {
      if (dropSq !== null && dropSq !== sq) {
        this.tryQueuePremove(sq, dropSq);
      } else {
        this.render();
      }
      return;
    }
    if (dropSq === null || dropSq === sq) {
      this.render();
      return;
    }

    const candidates = this.matchingMoves();
    const stepIdx = this.selectedPrefix.length;
    const finalMatches = candidates.filter((m) => m.to === dropSq);
    if (finalMatches.length === 1) {
      this.suppressSlide = true;
      this.commitMove(finalMatches[0]);
      return;
    }

    const stepMatches = candidates.filter((m) => m.path[stepIdx] === dropSq);
    if (stepMatches.length === 1 && stepMatches[0].path.length === stepIdx + 1) {
      this.suppressSlide = true;
      this.commitMove(stepMatches[0]);
      return;
    }
    if (stepMatches.length > 0) {
      this.selectedPrefix = [...this.selectedPrefix, dropSq];
      this.render();
      return;
    }
    this.render();
  };

  private toggleUserCircle(cell: LogicalCell, color: string): void {
    const idx = this.userCircles.findIndex(
      (c) => c.cell.row === cell.row && c.cell.col === cell.col,
    );
    if (idx === -1) {
      this.userCircles.push({ cell, color });
    } else if (this.userCircles[idx].color === color) {
      this.userCircles.splice(idx, 1);
    } else {
      this.userCircles[idx].color = color;
    }
  }

  private toggleUserArrow(from: LogicalCell, to: LogicalCell, color: string): void {
    const idx = this.userArrows.findIndex(
      (a) =>
        a.from.row === from.row &&
        a.from.col === from.col &&
        a.to.row === to.row &&
        a.to.col === to.col,
    );
    if (idx === -1) {
      this.userArrows.push({ from, to, color });
    } else if (this.userArrows[idx].color === color) {
      this.userArrows.splice(idx, 1);
    } else {
      this.userArrows[idx].color = color;
    }
  }

  private moveDraggedPiece(clientX: number, clientY: number): void {
    if (!this.dragging) return;
    const rect = this.gridEl.getBoundingClientRect();
    const cellW = rect.width / 8;
    const cellH = rect.height / 8;
    const x = clientX - rect.left - cellW / 2;
    const y = clientY - rect.top - cellH / 2;
    this.dragging.el.style.left = `${(x / rect.width) * 100}%`;
    this.dragging.el.style.top = `${(y / rect.height) * 100}%`;
  }

  private logicalCellFromClientPoint(clientX: number, clientY: number): LogicalCell | null {
    const rect = this.gridEl.getBoundingClientRect();
    if (
      clientX < rect.left ||
      clientX >= rect.right ||
      clientY < rect.top ||
      clientY >= rect.bottom
    ) {
      return null;
    }
    const displayCol = Math.min(7, Math.max(0, Math.floor(((clientX - rect.left) / rect.width) * 8)));
    const displayRow = Math.min(7, Math.max(0, Math.floor(((clientY - rect.top) / rect.height) * 8)));
    const row = this.state.orientation === "light" ? 7 - displayRow : displayRow;
    const col = this.state.orientation === "light" ? displayCol : 7 - displayCol;
    return { row, col };
  }

  private squareFromClientPoint(clientX: number, clientY: number): number | null {
    const rect = this.gridEl.getBoundingClientRect();
    if (
      clientX < rect.left ||
      clientX >= rect.right ||
      clientY < rect.top ||
      clientY >= rect.bottom
    ) {
      return null;
    }
    const displayCol = Math.floor(((clientX - rect.left) / rect.width) * 8);
    const displayRow = Math.floor(((clientY - rect.top) / rect.height) * 8);
    return displayCellToSquare(displayRow, displayCol, this.state.orientation);
  }

  private commitMove(move: MoveDto): void {
    this.selectedPrefix = [];
    this.onMove(move);
  }

  private render(): void {
    this.boardFrame.classList.toggle("is-interactive", this.state.interactive);
    this.boardFrame.classList.toggle(
      "is-premovable",
      !this.state.interactive && Boolean(this.state.premoveColor),
    );
    this.renderGrid();
    this.renderEdgeNumbers();
    this.renderPieces();
    this.renderArrows();
  }

  private renderGrid(): void {
    const candidates = this.matchingMoves();
    const stepIdx = this.selectedPrefix.length;

    const movableFrom = new Set(this.state.legalMoves.map((m) => m.from));
    const nextStepTargets = new Set<number>();
    const finalTargets = new Set<number>();
    for (const m of candidates) {
      if (m.path[stepIdx] !== undefined) nextStepTargets.add(m.path[stepIdx]);
      finalTargets.add(m.to);
    }

    const lastSquares = new Set<number>();
    if (this.state.lastMove && this.state.highlightLastMove !== false) {
      lastSquares.add(this.state.lastMove.from);
      lastSquares.add(this.state.lastMove.to);
    }

    const selectedSq = this.selectedPrefix[this.selectedPrefix.length - 1] ?? null;

    this.gridEl.innerHTML = "";
    for (let displayRow = 0; displayRow < 8; displayRow++) {
      for (let displayCol = 0; displayCol < 8; displayCol++) {
        const sq = displayCellToSquare(displayRow, displayCol, this.state.orientation);
        const cell = document.createElement("div");
        const isDark = sq !== null;
        cell.className = `makhos-square ${isDark ? "is-dark" : "is-light"}`;

        if (sq !== null) {
          cell.dataset.square = String(sq);

          if (this.state.showMainDiagonal && MAIN_DIAGONAL_SQUARES.has(sq)) {
            cell.classList.add("is-main-diag");
          }
          if (lastSquares.has(sq)) {
            cell.classList.add("is-last-move");
          }
          if (sq === selectedSq || this.selectedPrefix.includes(sq)) {
            cell.classList.add("is-selected");
          }
          if (
            this.premoveFrom === sq ||
            this.state.premove?.from === sq ||
            this.state.premove?.to === sq
          ) {
            cell.classList.add("is-premove");
          }
          if (this.state.interactive && movableFrom.has(sq)) {
            cell.classList.add("is-movable-square");
            if (this.state.hasCapture) {
              cell.classList.add("has-mandatory-capture");
            }
          }

          if (this.state.showNumbers && !this.state.edgeNumbers) {
            const num = document.createElement("span");
            num.className = "sq-num";
            num.textContent = String(sq);
            cell.appendChild(num);
          }

          if (nextStepTargets.has(sq) || finalTargets.has(sq)) {
            cell.classList.add("is-legal-dest");
            cell.dataset.legalDest = "true";
            const isFinal = finalTargets.has(sq);
            // Intermediate jump landings are always shown: they disambiguate multi-jumps.
            if (!isFinal || this.state.showLegalMoves !== false) {
              const dot = document.createElement("span");
              dot.className = isFinal ? "move-dot is-final" : "move-dot is-step";
              cell.appendChild(dot);
            }
          }
        }

        this.gridEl.appendChild(cell);
      }
    }
  }

  private renderEdgeNumbers(): void {
    const visible = this.state.showNumbers && Boolean(this.state.edgeNumbers);
    this.root.classList.toggle("has-edge-numbers", visible);
    this.coordsEl.innerHTML = "";
    if (!visible) return;
    const add = (sq: number | null, edge: "right" | "bottom", index: number) => {
      if (sq === null) return;
      const el = document.createElement("span");
      el.className = `edge-num is-${edge}`;
      el.style.setProperty("--i", String(index));
      el.textContent = String(sq);
      this.coordsEl.appendChild(el);
    };
    for (let i = 0; i < 8; i++) {
      add(displayCellToSquare(i, 7, this.state.orientation), "right", i);
      add(displayCellToSquare(7, i, this.state.orientation), "bottom", i);
    }
  }

  private renderPieces(): void {
    const movableFrom = new Set(this.state.legalMoves.map((m) => m.from));
    this.piecesLayer.innerHTML = "";

    for (const p of this.state.pieces) {
      const { displayRow, displayCol } = squareToDisplayCell(p.square, this.state.orientation);
      const el = document.createElement("div");
      el.className = `makhos-piece is-${p.color} is-${p.kind}`;
      if (this.state.interactive && movableFrom.has(p.square)) {
        el.classList.add("is-movable");
      }
      el.dataset.square = String(p.square);
      el.style.left = `${displayCol * 12.5}%`;
      el.style.top = `${displayRow * 12.5}%`;
      el.innerHTML = renderPieceSvg(p.color, p.kind, this.state.pieceSet ?? "classic");

      this.piecesLayer.appendChild(el);
    }
    this.playPendingSlide();
  }

  private playPendingSlide(): void {
    const suppressed = this.suppressSlide;
    this.suppressSlide = false;
    if (!this.animateNext) return;
    this.animateNext = false;
    const ms = this.state.animationMs ?? 300;
    const last = this.state.lastMove;
    if (suppressed || ms <= 0 || !last || last.from === last.to) return;
    const mover = this.piecesLayer.querySelector<HTMLElement>(`[data-square="${last.to}"]`);
    if (!mover) return;
    const start = squareToDisplayCell(last.from, this.state.orientation);
    const endLeft = mover.style.left;
    const endTop = mover.style.top;
    mover.style.transition = "none";
    mover.style.left = `${start.displayCol * 12.5}%`;
    mover.style.top = `${start.displayRow * 12.5}%`;
    mover.style.zIndex = "6";
    void mover.offsetWidth;
    mover.style.transition = `left ${ms}ms ease-in-out, top ${ms}ms ease-in-out`;
    mover.style.left = endLeft;
    mover.style.top = endTop;
  }

  private cellCenterSvg(cell: LogicalCell): { x: number; y: number } {
    const displayRow = this.state.orientation === "light" ? 7 - cell.row : cell.row;
    const displayCol = this.state.orientation === "light" ? cell.col : 7 - cell.col;
    return {
      x: displayCol * 100 + 50,
      y: displayRow * 100 + 50,
    };
  }

  private renderArrows(): void {
    type SvgArrowSpec = {
      points: { x: number; y: number }[];
      color: string;
      opacity: number;
      width: number;
    };

    const arrows: SvgArrowSpec[] = [];

    for (const arrow of this.state.arrows ?? []) {
      const sqPoints = arrow.path && arrow.path.length >= 2 ? arrow.path : [arrow.from, arrow.to];
      if (sqPoints.length < 2) continue;
      if (sqPoints.length === 2 && sqPoints[0] === sqPoints[1]) continue;
      arrows.push({
        points: sqPoints.map((sq) => this.cellCenterSvg(squareToRowCol(sq))),
        color: arrow.color,
        opacity: arrow.opacity ?? 0.78,
        width: arrow.width ?? 13,
      });
    }

    // Preview selected multi-jump path
    if (this.selectedPrefix.length >= 2) {
      arrows.push({
        points: this.selectedPrefix.map((sq) => this.cellCenterSvg(squareToRowCol(sq))),
        color: "#e68f00",
        opacity: 0.9,
        width: 11,
      });
    }

    // User right-click drawn arrows
    for (const ua of this.userArrows) {
      arrows.push({
        points: [this.cellCenterSvg(ua.from), this.cellCenterSvg(ua.to)],
        color: ua.color,
        opacity: 0.72,
        width: 13,
      });
    }

    this.svgLayer.innerHTML = "";
    if (arrows.length === 0 && this.userCircles.length === 0 && !this.state.badge) return;

    const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
    this.svgLayer.appendChild(defs);

    // Render user-drawn square circles beneath arrows
    for (const uc of this.userCircles) {
      const center = this.cellCenterSvg(uc.cell);
      const ring = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      ring.setAttribute("cx", String(center.x));
      ring.setAttribute("cy", String(center.y));
      ring.setAttribute("r", "44");
      ring.setAttribute("fill", "none");
      ring.setAttribute("stroke", uc.color);
      ring.setAttribute("stroke-width", "6.5");
      ring.setAttribute("opacity", "0.78");
      this.svgLayer.appendChild(ring);
    }

    // Render arrows with crisp userSpaceOnUse markers & group opacity
    arrows.forEach((arrow, idx) => {
      const pts = arrow.points;
      if (pts.length < 2) return;

      const w = arrow.width;
      const headLen = Math.round(w * 2.15);
      const headWidth = Math.round(w * 2.5);
      const refX = headLen * 0.2;

      const markerId = `mk-arrow-head-${idx}`;
      const marker = document.createElementNS("http://www.w3.org/2000/svg", "marker");
      marker.setAttribute("id", markerId);
      marker.setAttribute("markerUnits", "userSpaceOnUse");
      marker.setAttribute("markerWidth", String(headLen));
      marker.setAttribute("markerHeight", String(headWidth));
      marker.setAttribute("refX", String(refX));
      marker.setAttribute("refY", String(headWidth / 2));
      marker.setAttribute("orient", "auto");

      const head = document.createElementNS("http://www.w3.org/2000/svg", "polygon");
      head.setAttribute("points", `0 0, ${headLen} ${headWidth / 2}, 0 ${headWidth}`);
      head.setAttribute("fill", arrow.color);
      marker.appendChild(head);
      defs.appendChild(marker);

      const first = pts[0];
      const second = pts[1];
      const dStartX = second.x - first.x;
      const dStartY = second.y - first.y;
      const startLen = Math.hypot(dStartX, dStartY) || 1;
      const padStart = Math.min(14, startLen * 0.25);

      const last = pts[pts.length - 1];
      const prev = pts[pts.length - 2];
      const dEndX = last.x - prev.x;
      const dEndY = last.y - prev.y;
      const endLen = Math.hypot(dEndX, dEndY) || 1;
      const tipOffset = 14;
      const padEnd = Math.min(tipOffset + (headLen - refX), endLen * 0.45);

      const adjusted: { x: number; y: number }[] = pts.map((p, pIdx) => {
        if (pIdx === 0) {
          return {
            x: first.x + (dStartX / startLen) * padStart,
            y: first.y + (dStartY / startLen) * padStart,
          };
        }
        if (pIdx === pts.length - 1) {
          return {
            x: last.x - (dEndX / endLen) * padEnd,
            y: last.y - (dEndY / endLen) * padEnd,
          };
        }
        return p;
      });

      const d = adjusted
        .map((p, pIdx) => `${pIdx === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(" ");

      const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
      group.setAttribute("opacity", String(arrow.opacity));

      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", arrow.color);
      path.setAttribute("stroke-width", String(w));
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      path.setAttribute("marker-end", `url(#${markerId})`);

      group.appendChild(path);
      this.svgLayer.appendChild(group);
    });

    this.renderBadge();
  }

  private renderBadge(): void {
    const badge = this.state.badge;
    if (!badge) return;
    const center = this.cellCenterSvg(squareToRowCol(badge.square));
    const cx = center.x + 33;
    const cy = center.y - 33;
    const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
    group.setAttribute("class", "makhos-badge");
    const disc = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    disc.setAttribute("cx", String(cx));
    disc.setAttribute("cy", String(cy));
    disc.setAttribute("r", "20");
    disc.setAttribute("fill", badge.color);
    disc.setAttribute("stroke", "#fff");
    disc.setAttribute("stroke-width", "3");
    const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
    text.setAttribute("x", String(cx));
    text.setAttribute("y", String(cy + 1));
    text.setAttribute("text-anchor", "middle");
    text.setAttribute("dominant-baseline", "central");
    text.setAttribute("fill", "#fff");
    text.setAttribute("font-weight", "800");
    text.setAttribute("font-size", badge.label.length > 1 ? "22" : "26");
    text.setAttribute("font-family", "system-ui, sans-serif");
    text.textContent = badge.label;
    group.append(disc, text);
    this.svgLayer.appendChild(group);
  }
}
