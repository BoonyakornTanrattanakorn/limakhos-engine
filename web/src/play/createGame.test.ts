import { describe, expect, it } from "vitest";
import { MESSAGES } from "../i18n/messages";
import {
  DEFAULT_CREATE_GAME,
  normalizeCreateGame,
  renderCreateGameHtml,
  settingsTimeControl,
  summaryText,
} from "./createGame";

describe("normalizeCreateGame", () => {
  it("falls back to defaults for junk", () => {
    expect(normalizeCreateGame(null)).toEqual(DEFAULT_CREATE_GAME);
    expect(normalizeCreateGame("x")).toEqual(DEFAULT_CREATE_GAME);
    expect(normalizeCreateGame({ side: "purple", level: "9" })).toEqual(DEFAULT_CREATE_GAME);
  });

  it("snaps values to slider steps and clamps the level", () => {
    const s = normalizeCreateGame({ minutes: 9, increment: 13, level: 99, side: "dark", opponent: "local" });
    expect(s).toMatchObject({ minutes: 8, increment: 12, level: 8, side: "dark", opponent: "local" });
  });
});

describe("renderCreateGameHtml", () => {
  const view = (over = {}) => ({
    t: MESSAGES.en,
    settings: { ...DEFAULT_CREATE_GAME },
    origin: "home" as const,
    escape: (s: string) => s,
    ...over,
  });

  it("shows sliders, level grid and side buttons for computer games", () => {
    const html = renderCreateGameHtml(view());
    expect(html).toContain('id="cg-minutes"');
    expect(html).toContain('id="cg-increment"');
    expect(html).toContain('data-cg-level="8"');
    expect(html).toContain('data-cg-side="random"');
    expect(html).toContain("data-cg-opponent");
  });

  it("hides computer-only options for two-player games", () => {
    const html = renderCreateGameHtml(view({ settings: { ...DEFAULT_CREATE_GAME, opponent: "local" } }));
    expect(html).not.toContain("data-cg-level");
    expect(html).not.toContain("data-cg-side");
  });

  it("omits the opponent switch when restarting a running game", () => {
    expect(renderCreateGameHtml(view({ origin: "game" }))).not.toContain("data-cg-opponent");
  });

  it("describes the chosen control", () => {
    expect(settingsTimeControl({ minutes: 5, increment: 3 }).id).toBe("5+3");
    expect(summaryText(MESSAGES.en, { minutes: 5, increment: 3 })).toBe("5+3 • Blitz");
    expect(summaryText(MESSAGES.en, { minutes: 0, increment: 0 })).toContain("∞");
  });
});
