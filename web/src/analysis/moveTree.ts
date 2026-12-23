/**
 * Move tree for the analysis board: a main line plus any number of side variations.
 * The board itself still works on a linear "current line" (root → leaf); this tree
 * remembers every branch the user explored so none of it is lost when stepping back
 * and trying a different move.
 */

export interface TreeEntryBase {
  /** Move notation that led to this position (`null` for the root). */
  notation: string | null;
}

export interface TreeNode<E extends TreeEntryBase> {
  id: number;
  parent: number | null;
  entry: E;
  /** `children[0]` is the main continuation, the rest are variations. */
  children: number[];
}

export class MoveTree<E extends TreeEntryBase> {
  private nodes = new Map<number, TreeNode<E>>();
  private nextId = 1;
  readonly rootId: number;

  constructor(rootEntry: E) {
    this.rootId = this.insert(null, rootEntry);
  }

  /** Build a single-line tree; returns the tree and the node id of each entry in order. */
  static fromLine<T extends TreeEntryBase>(entries: T[]): { tree: MoveTree<T>; ids: number[] } {
    const tree = new MoveTree<T>(entries[0]);
    const ids = [tree.rootId];
    for (let i = 1; i < entries.length; i++) {
      ids.push(tree.addChild(ids[i - 1], entries[i]).id);
    }
    return { tree, ids };
  }

  private insert(parent: number | null, entry: E): number {
    const id = this.nextId++;
    this.nodes.set(id, { id, parent, entry, children: [] });
    if (parent !== null) this.nodes.get(parent)?.children.push(id);
    return id;
  }

  has(id: number): boolean {
    return this.nodes.has(id);
  }

  node(id: number): TreeNode<E> | undefined {
    return this.nodes.get(id);
  }

  size(): number {
    return this.nodes.size;
  }

  /** Add a move below `parentId`; an identical existing continuation is reused. */
  addChild(parentId: number, entry: E): { id: number; created: boolean } {
    const parent = this.nodes.get(parentId);
    if (!parent) throw new Error(`unknown tree node ${parentId}`);
    const existing = parent.children.find(
      (cid) => this.nodes.get(cid)?.entry.notation === entry.notation,
    );
    if (existing !== undefined) return { id: existing, created: false };
    return { id: this.insert(parentId, entry), created: true };
  }

  /** Node ids from the root down to `id` (inclusive). */
  pathTo(id: number): number[] {
    const path: number[] = [];
    let cur: number | null = id;
    while (cur !== null) {
      const node = this.nodes.get(cur);
      if (!node) return [];
      path.push(cur);
      cur = node.parent;
    }
    return path.reverse();
  }

  /** The line shown on the board when `id` is selected: root → id, then main continuations. */
  lineThrough(id: number): number[] {
    const line = this.pathTo(id);
    if (line.length === 0) return [];
    let cur = this.nodes.get(id);
    while (cur && cur.children.length > 0) {
      line.push(cur.children[0]);
      cur = this.nodes.get(cur.children[0]);
    }
    return line;
  }

  mainLine(): number[] {
    return this.lineThrough(this.rootId);
  }

  isOnMainLine(id: number): boolean {
    const path = this.pathTo(id);
    for (let i = 1; i < path.length; i++) {
      if (this.nodes.get(path[i - 1])?.children[0] !== path[i]) return false;
    }
    return path.length > 0;
  }

  hasVariations(): boolean {
    for (const node of this.nodes.values()) {
      if (node.children.length > 1) return true;
    }
    return false;
  }

  /** Remove `id` and everything below it; returns the parent id (or `null` for the root). */
  remove(id: number): number | null {
    const node = this.nodes.get(id);
    if (!node || node.parent === null) return null;
    const parent = this.nodes.get(node.parent);
    if (parent) parent.children = parent.children.filter((cid) => cid !== id);
    const stack = [id];
    while (stack.length > 0) {
      const cur = stack.pop()!;
      const n = this.nodes.get(cur);
      if (!n) continue;
      stack.push(...n.children);
      this.nodes.delete(cur);
    }
    return node.parent;
  }

  /** Make the branch containing `id` the main line at every fork above it. */
  promote(id: number): void {
    const path = this.pathTo(id);
    for (let i = 1; i < path.length; i++) {
      const parent = this.nodes.get(path[i - 1]);
      if (!parent) continue;
      const idx = parent.children.indexOf(path[i]);
      if (idx > 0) {
        parent.children.splice(idx, 1);
        parent.children.unshift(path[i]);
      }
    }
  }

  /** Move `id` one step earlier in its sibling order (variation becomes "more main"). */
  promoteOneStep(id: number): void {
    const node = this.nodes.get(id);
    const parent = node && node.parent !== null ? this.nodes.get(node.parent) : undefined;
    if (!parent) return;
    const idx = parent.children.indexOf(id);
    if (idx > 0) {
      parent.children.splice(idx, 1);
      parent.children.splice(idx - 1, 0, id);
    }
  }
}

export interface MoveListOptions {
  /** Id of the node currently shown on the board. */
  currentId: number;
  escape: (raw: string) => string;
}

function moveButton<E extends TreeEntryBase>(
  node: TreeNode<E>,
  opts: MoveListOptions,
  extraClass = "",
): string {
  const cls = ["move-cell", extraClass, node.id === opts.currentId ? "is-current" : ""]
    .filter(Boolean)
    .join(" ");
  return `<button type="button" class="${cls}" data-node="${node.id}">${opts.escape(node.entry.notation ?? "")}</button>`;
}

/** Inline rendering of one variation line, including variations nested inside it. */
function inlineLine<E extends TreeEntryBase>(
  tree: MoveTree<E>,
  startId: number,
  startPly: number,
  opts: MoveListOptions,
): string {
  const parts: string[] = [];
  let cur: TreeNode<E> | undefined = tree.node(startId);
  let ply = startPly;
  let needNumber = true;
  while (cur) {
    if (ply % 2 === 1) {
      parts.push(`<span class="var-num">${(ply + 1) / 2}.</span>`);
    } else if (needNumber) {
      parts.push(`<span class="var-num">${ply / 2}…</span>`);
    }
    parts.push(moveButton(cur, opts, "is-var"));
    needNumber = false;
    const parent: TreeNode<E> | undefined =
      cur.parent !== null ? tree.node(cur.parent) : undefined;
    if (parent) {
      for (const altId of parent.children.slice(1)) {
        if (altId === cur.id) continue;
        parts.push(`<span class="var-paren">(</span>${inlineLine(tree, altId, ply, opts)}<span class="var-paren">)</span>`);
        needNumber = true;
      }
    }
    const nextId: number | undefined = cur.children[0];
    cur = nextId !== undefined ? tree.node(nextId) : undefined;
    ply += 1;
  }
  return parts.join(" ");
}

/**
 * Lichess-style move list: the main line as `N. move move` rows, with every variation
 * rendered as an indented block below the move it is an alternative to.
 * Only the variation siblings *after* the main move are shown as blocks.
 */
export function renderMoveListHtml<E extends TreeEntryBase>(
  tree: MoveTree<E>,
  opts: MoveListOptions,
): string {
  const out: string[] = [];
  let cur = tree.node(tree.rootId)?.children[0];
  let ply = 1;
  let interrupted = false;
  let node = cur !== undefined ? tree.node(cur) : undefined;
  while (node) {
    if (ply % 2 === 1) {
      out.push(`<span class="move-num">${(ply + 1) / 2}.</span>`);
    } else if (interrupted) {
      out.push(`<span class="move-num">${ply / 2}…</span><span class="move-cell is-gap"></span>`);
    }
    out.push(moveButton(node, opts));
    interrupted = false;
    const parent = node.parent !== null ? tree.node(node.parent) : undefined;
    const alts = parent ? parent.children.slice(1) : [];
    if (alts.length > 0) {
      // Finish the row before the variation blocks when a white move is followed by one.
      for (const altId of alts) {
        out.push(`<div class="move-variation">${inlineLine(tree, altId, ply, opts)}</div>`);
      }
      interrupted = true;
    }
    cur = node.children[0];
    node = cur !== undefined ? tree.node(cur) : undefined;
    ply += 1;
  }
  return out.join("\n");
}
