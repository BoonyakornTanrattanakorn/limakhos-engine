import { describe, expect, it } from "vitest";
import {
  GAME_HISTORY_KEY,
  MAX_STORED_GAMES,
  aiLevelRating,
  defaultHistory,
  historyStats,
  loadHistory,
  normalizeHistory,
  ratingSeries,
  recordGame,
  removeGame,
  saveHistory,
  updateRating,
  type FinishedGame,
} from "./history";

const game = (over: Partial<FinishedGame> = {}): FinishedGame => ({
  mode: "ai",
  aiLevel: 4,
  humanColor: "light",
  timeControl: "5+3",
  winner: "light",
  reason: "no_pieces",
  plies: 40,
  pdn: "[Event \"x\"]\n\n1. 9-13",
  rated: true,
  ...over,
});

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  };
}

describe("game history", () => {
  it("maps computer levels to ratings", () => {
    expect(aiLevelRating(1)).toBe(750);
    expect(aiLevelRating(8)).toBe(1800);
    expect(aiLevelRating(99)).toBe(1800);
  });

  it("moves the rating up on a win and down on a loss", () => {
    expect(updateRating(1500, 1500, 1, 0)).toBe(1520);
    expect(updateRating(1500, 1500, 0, 0)).toBe(1480);
    expect(updateRating(1500, 1500, 0.5, 0)).toBe(1500);
    // established players move less
    expect(updateRating(1500, 1500, 1, 50)).toBe(1512);
  });

  it("records a win against the computer and updates the rating", () => {
    const { history, record } = recordGame(defaultHistory(), game(), 1000);
    expect(record.result).toBe("win");
    expect(record.ratingBefore).toBe(1500);
    expect(record.ratingAfter).toBeGreaterThan(1500);
    expect(history.rating).toBe(record.ratingAfter);
    expect(history.ratedGames).toBe(1);
  });

  it("records a loss, a draw and an unrated game", () => {
    let h = defaultHistory();
    const loss = recordGame(h, game({ winner: "dark" }), 1);
    expect(loss.record.result).toBe("loss");
    expect(loss.history.rating).toBeLessThan(1500);
    h = loss.history;
    const draw = recordGame(h, game({ winner: null }), 2);
    expect(draw.record.result).toBe("draw");
    const unrated = recordGame(h, game({ rated: false }), 3);
    expect(unrated.record.ratingAfter).toBeNull();
    expect(unrated.history.rating).toBe(h.rating);
    expect(unrated.history.ratedGames).toBe(h.ratedGames);
    const local = recordGame(h, game({ mode: "local", aiLevel: null, humanColor: null }), 4);
    expect(local.record.ratingAfter).toBeNull();
  });

  it("caps stored games and can remove one", () => {
    let h = defaultHistory();
    for (let i = 0; i < MAX_STORED_GAMES + 5; i++) {
      h = recordGame(h, game(), i).history;
    }
    expect(h.games).toHaveLength(MAX_STORED_GAMES);
    const id = h.games[0].id;
    expect(removeGame(h, id).games).toHaveLength(MAX_STORED_GAMES - 1);
  });

  it("computes stats and the rating series", () => {
    let h = defaultHistory();
    h = recordGame(h, game(), 1).history;
    h = recordGame(h, game({ winner: "dark" }), 2).history;
    h = recordGame(h, game({ winner: null }), 3).history;
    h = recordGame(h, game({ mode: "local", aiLevel: null, humanColor: null, winner: "dark" }), 4).history;
    const stats = historyStats(h);
    expect(stats).toMatchObject({ total: 4, rated: 3, wins: 1, losses: 1, draws: 1 });
    const series = ratingSeries(h);
    expect(series).toHaveLength(4);
    expect(series[0].rating).toBe(1500);
    expect(series[series.length - 1].rating).toBe(h.rating);
    expect(ratingSeries(defaultHistory())).toEqual([]);
  });

  it("round-trips through storage and tolerates garbage", () => {
    const storage = memoryStorage();
    const { history } = recordGame(defaultHistory(), game(), 5);
    saveHistory(history, storage);
    expect(loadHistory(storage)).toEqual(history);
    storage.setItem(GAME_HISTORY_KEY, "{nope");
    expect(loadHistory(storage)).toEqual(defaultHistory());
    expect(normalizeHistory({ rating: "x", games: [{ id: 1 }, null, 7] })).toEqual(defaultHistory());
    expect(loadHistory(null)).toEqual(defaultHistory());
  });
});
