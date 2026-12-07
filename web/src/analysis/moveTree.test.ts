import { describe, expect, it } from "vitest";
import { MoveTree, renderMoveListHtml, type TreeEntryBase } from "./moveTree";

const e = (notation: string | null): TreeEntryBase => ({ notation });
const esc = (s: string) => s;

function sample() {
  // 1. a b  2. c d  main line, with variation 1... x y after "a"
  const { tree, ids } = MoveTree.fromLine([e(null), e("a"), e("b"), e("c"), e("d")]);
  return { tree, ids };
}

describe("MoveTree", () => {
  it("builds a line and reports its path", () => {
    const { tree, ids } = sample();
    expect(tree.mainLine()).toEqual(ids);
    expect(tree.pathTo(ids[3])).toEqual(ids.slice(0, 4));
    expect(tree.hasVariations()).toBe(false);
  });

  it("reuses an identical continuation instead of duplicating it", () => {
    const { tree, ids } = sample();
    const again = tree.addChild(ids[1], e("b"));
    expect(again).toEqual({ id: ids[2], created: false });
    expect(tree.size()).toBe(5);
  });

  it("adds variations after the main continuation and continues them on selection", () => {
    const { tree, ids } = sample();
    const x = tree.addChild(ids[1], e("x"));
    const y = tree.addChild(x.id, e("y"));
    expect(x.created).toBe(true);
    expect(tree.hasVariations()).toBe(true);
    expect(tree.node(ids[1])!.children).toEqual([ids[2], x.id]);
    expect(tree.lineThrough(x.id)).toEqual([ids[0], ids[1], x.id, y.id]);
    expect(tree.lineThrough(ids[1])).toEqual(ids);
    expect(tree.isOnMainLine(y.id)).toBe(false);
    expect(tree.isOnMainLine(ids[4])).toBe(true);
  });

  it("promotes a variation to the main line", () => {
    const { tree, ids } = sample();
    const x = tree.addChild(ids[1], e("x"));
    const y = tree.addChild(x.id, e("y"));
    tree.promote(y.id);
    expect(tree.mainLine()).toEqual([ids[0], ids[1], x.id, y.id]);
    expect(tree.isOnMainLine(ids[4])).toBe(false);
  });

  it("promotes one step at a time", () => {
    const { tree, ids } = sample();
    const x = tree.addChild(ids[1], e("x"));
    const z = tree.addChild(ids[1], e("z"));
    tree.promoteOneStep(z.id);
    expect(tree.node(ids[1])!.children).toEqual([ids[2], z.id, x.id]);
  });

  it("removes a subtree and returns its parent", () => {
    const { tree, ids } = sample();
    const x = tree.addChild(ids[1], e("x"));
    const y = tree.addChild(x.id, e("y"));
    expect(tree.remove(x.id)).toBe(ids[1]);
    expect(tree.has(x.id)).toBe(false);
    expect(tree.has(y.id)).toBe(false);
    expect(tree.hasVariations()).toBe(false);
    expect(tree.remove(tree.rootId)).toBeNull();
  });

  it("renders a plain line as numbered rows", () => {
    const { tree, ids } = sample();
    const html = renderMoveListHtml(tree, { currentId: ids[2], escape: esc });
    expect(html).toContain('<span class="move-num">1.</span>');
    expect(html).toContain('<span class="move-num">2.</span>');
    expect(html).toContain(`class="move-cell is-current" data-node="${ids[2]}"`);
    expect(html).not.toContain("move-variation");
  });

  it("renders variations as nested blocks with ellipsis numbering", () => {
    const { tree, ids } = sample();
    const x = tree.addChild(ids[1], e("x")); // alternative to "b" (ply 2)
    tree.addChild(x.id, e("y"));
    const html = renderMoveListHtml(tree, { currentId: x.id, escape: esc });
    expect(html).toContain('<div class="move-variation">');
    // variation starts with a black move, so it carries an ellipsis number
    expect(html).toContain('<span class="var-num">1…</span>');
    expect(html).toContain(`data-node="${x.id}"`);
    const mainAfter = html.split("</div>")[1];
    expect(mainAfter).toContain('<span class="move-num">2.</span>');
  });
});
