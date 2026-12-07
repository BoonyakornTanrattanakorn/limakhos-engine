import { describe, expect, it } from "vitest";
import { PUZZLE_LABELS, themeLabel } from "./labels";
import { formatDelta, formatStormTime, historyHtml, renderTrainerPanelHtml, type TrainerView } from "./panel";

const base: TrainerView = {
  tab: "rated",
  loading: false,
  error: null,
  puzzleId: "ab<c1",
  puzzleRating: 1432,
  themes: ["sacrifice", "unknownTheme"],
  playerColor: "light",
  status: "solving",
  rated: true,
  hintLevel: 0,
  rating: 1500.4,
  delta: null,
  streak: 3,
  history: [
    { id: "x1", ok: true, delta: 9, puzzleRating: 1400, ts: 1 },
    { id: "x2", ok: false, delta: -11, puzzleRating: 1600, ts: 2 },
  ],
  theme: null,
  themeCounts: { sacrifice: 4, short: 9 },
  run: { started: false, over: false, score: 0, best: 0, newBest: false, skipAvailable: true, remainingMs: 180000, mistakes: 0 },
};

const en = PUZZLE_LABELS.en;

describe("trainer panel", () => {
  it("shows the solver colour prompt and hides the puzzle rating until solved", () => {
    const html = renderTrainerPanelHtml(base, en);
    expect(html).toContain(en.yourTurn);
    expect(html).toContain(en.findBestLight);
    expect(html).toContain(`${en.puzzleRating} ?`);
    expect(html).not.toContain("1432");
    expect(html).toContain("1500"); // rounded rating
    expect(renderTrainerPanelHtml({ ...base, playerColor: "dark" }, en)).toContain(en.findBestDark);
  });

  it("escapes puzzle ids and reveals rating, themes and delta on success", () => {
    const html = renderTrainerPanelHtml({ ...base, status: "solved", delta: 12 }, en);
    expect(html).toContain("ab&lt;c1");
    expect(html).not.toContain("ab<c1");
    expect(html).toContain("1432");
    expect(html).toContain(en.success);
    expect(html).toContain("+12");
    expect(html).toContain(themeLabel(en, "sacrifice"));
    expect(html).toContain("unknownTheme"); // unknown ids fall back to the raw id
  });

  it("wrong move offers retry and view-solution", () => {
    const html = renderTrainerPanelHtml({ ...base, status: "wrong" }, en);
    expect(html).toContain(en.notTheMove);
    expect(html).toContain('data-pz-action="retry"');
    expect(html).toContain('data-pz-action="solution"');
  });

  it("history chips are green/red, newest first, and clickable", () => {
    const html = historyHtml(base.history, en, null);
    expect(html.indexOf("x2")).toBeLessThan(html.indexOf("x1"));
    expect(html).toContain("is-ok");
    expect(html).toContain("is-fail");
    expect(html).toContain('data-pz-open="x1"');
    expect(historyHtml([], en, null)).toContain(en.historyEmpty);
  });

  it("renders streak and storm run states", () => {
    const streak = renderTrainerPanelHtml({ ...base, tab: "streak" }, en);
    expect(streak).toContain('data-pz-action="run-start"');
    const running = renderTrainerPanelHtml(
      { ...base, tab: "storm", run: { ...base.run, started: true, remainingMs: 61_000, score: 4 } },
      en,
    );
    expect(running).toContain("1:01");
    expect(running).toContain('id="pz-storm-clock"');
    const over = renderTrainerPanelHtml(
      { ...base, tab: "storm", run: { ...base.run, started: true, over: true, newBest: true, score: 7, best: 7 } },
      PUZZLE_LABELS.th,
    );
    expect(over).toContain(PUZZLE_LABELS.th.stormOver);
    expect(over).toContain(PUZZLE_LABELS.th.newRun);
  });

  it("shows an error with a reload button", () => {
    const html = renderTrainerPanelHtml({ ...base, error: "boom <b>" }, en);
    expect(html).toContain("boom &lt;b&gt;");
    expect(html).toContain('data-pz-action="reload"');
  });

  it("formats times and deltas", () => {
    expect(formatStormTime(180_000)).toBe("3:00");
    expect(formatStormTime(59_100)).toBe("1:00");
    expect(formatStormTime(-5)).toBe("0:00");
    expect(formatDelta(5)).toBe("+5");
    expect(formatDelta(-5)).toBe("-5");
  });
});
