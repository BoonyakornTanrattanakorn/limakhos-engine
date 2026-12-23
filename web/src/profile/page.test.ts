import { describe, expect, it } from "vitest";
import { MESSAGES } from "../i18n/messages";
import { defaultHistory, ratingSeries, recordGame } from "./history";
import { renderProfileHtml } from "./page";

const base = () => ({
  t: MESSAGES.en,
  locale: "en" as const,
  puzzleRating: 1612.2,
  puzzlesPlayed: 4,
  puzzleSeries: [],
  puzzleThemes: {},
  puzzleActivity: {},
  themeLabel: (id: string) => id,
  today: new Date(2026, 5, 10, 12),
  clearConfirming: false,
  escape: (s: string) => s,
});

describe("profile page", () => {
  it("shows empty states without games", () => {
    const history = defaultHistory();
    const html = renderProfileHtml({ ...base(), history, ratingSeries: ratingSeries(history) });
    expect(html).toContain(MESSAGES.en.profileNoGames);
    expect(html).toContain(MESSAGES.en.profileChartEmpty);
    expect(html).not.toContain("btn-clear-history");
    expect(html).toContain("1612");
  });

  it("lists games newest first with rating deltas and an analyze button", () => {
    let history = defaultHistory();
    const mk = (winner: "light" | "dark" | null, rated = true) => ({
      mode: "ai" as const,
      aiLevel: 3,
      humanColor: "light" as const,
      timeControl: "5+3",
      winner,
      reason: "no_pieces",
      plies: 30,
      pdn: "p",
      rated,
    });
    const first = recordGame(history, mk("light"), 1);
    history = first.history;
    const second = recordGame(history, mk("dark", false), 2);
    history = second.history;
    const html = renderProfileHtml({ ...base(), history, ratingSeries: ratingSeries(history) });
    expect(html.indexOf(second.record.id)).toBeLessThan(html.indexOf(first.record.id));
    expect(html).toContain(`data-analyze-game="${first.record.id}"`);
    expect(html).toContain(`data-delete-game="${second.record.id}"`);
    expect(html).toContain("+");
    expect(html).toContain(MESSAGES.en.profileUnrated);
    expect(html).toContain("<svg");
    expect(html).toContain("btn-clear-history");
  });
});

describe("profile dashboard", () => {
  it("renders the activity heatmap from games and puzzles", () => {
    let history = defaultHistory();
    history = recordGame(
      history,
      { mode: "ai", aiLevel: 2, humanColor: "light", timeControl: "5+3", winner: "light", reason: "x", plies: 10, pdn: "p", rated: true },
      new Date(2026, 5, 9, 10).getTime(),
    ).history;
    const html = renderProfileHtml({
      ...base(),
      history,
      ratingSeries: ratingSeries(history),
      puzzleActivity: { "2026-06-09": 2, "2026-06-10": 1 },
    });
    expect(html).toContain('data-day="2026-06-09"');
    expect(html).toContain("2026-06-09: 1 games, 2 puzzles");
    expect(html).toContain("4 activities");
    expect(html).toContain("2 active days");
  });

  it("renders theme bars with the weakest theme flagged and an empty state", () => {
    const history = defaultHistory();
    const empty = renderProfileHtml({ ...base(), history, ratingSeries: [] });
    expect(empty).toContain(MESSAGES.en.profileThemesEmpty);
    const html = renderProfileHtml({
      ...base(),
      history,
      ratingSeries: [],
      puzzleThemes: {
        endgame: { played: 10, solved: 9, ratingSum: 15000 },
        sacrifice: { played: 4, solved: 1, ratingSum: 6400 },
      },
    });
    expect(html).toContain('data-theme="endgame"');
    expect(html).toContain("width:90%");
    expect(html).toContain("width:25%");
    expect(html).toContain(MESSAGES.en.profileWeakestTheme);
  });
});
