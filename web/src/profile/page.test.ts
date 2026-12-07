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
