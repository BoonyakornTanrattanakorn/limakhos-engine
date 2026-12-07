import { describe, expect, it } from "vitest";
import { MESSAGES } from "../i18n/messages";
import {
  LOBBY_TIME_CONTROLS,
  ONLINE_TIME_CONTROL_IDS,
  renderHomeHtml,
  renderRecentGamesHtml,
  timeCategory,
  type HomeViewData,
} from "./lobby";

const data = (over: Partial<HomeViewData> = {}): HomeViewData => ({
  t: MESSAGES.en,
  tab: "computer",
  onlineStatus: "offline",
  level: 5,
  side: "light",
  puzzleRating: 1523.4,
  puzzlesPlayed: 12,
  lessonsDone: 3,
  lessonsTotal: 10,
  localRating: 1500,
  recent: [],
  escape: (s) => s,
  ...over,
});

describe("home lobby", () => {
  it("classifies time controls like Lichess", () => {
    expect(timeCategory(60_000, 0)).toBe("bullet");
    expect(timeCategory(3 * 60_000, 2_000)).toBe("blitz");
    expect(timeCategory(5 * 60_000, 3_000)).toBe("blitz");
    expect(timeCategory(10 * 60_000, 0)).toBe("rapid");
    expect(timeCategory(15 * 60_000, 10_000)).toBe("rapid");
    expect(timeCategory(30 * 60_000, 0)).toBe("classical");
    expect(timeCategory(0, 0)).toBe("unlimited");
  });

  it("offers only server-supported controls for online pairing", () => {
    const ids = LOBBY_TIME_CONTROLS.map((c) => c.id);
    for (const id of ONLINE_TIME_CONTROL_IDS) expect(ids).toContain(id);
  });

  it("renders every time control on the computer tab and level / side pickers", () => {
    const html = renderHomeHtml(data(), "en");
    for (const tc of LOBBY_TIME_CONTROLS) expect(html).toContain(`data-home-tc="${tc.id}"`);
    expect(html).toContain('data-home-level="8"');
    expect(html).toContain('data-home-side="random"');
    expect(html).toContain("1523");
  });

  it("disables pairing tiles while the server is offline", () => {
    const offline = renderHomeHtml(data({ tab: "pairing" }), "en");
    expect(offline).toContain(MESSAGES.en.homeOnlineOffline);
    expect(offline.match(/data-home-tc="[^"]+" disabled/g)).toHaveLength(ONLINE_TIME_CONTROL_IDS.length);
    expect(offline).not.toContain('data-home-level');
    const online = renderHomeHtml(data({ tab: "pairing", onlineStatus: "online" }), "en");
    expect(online).not.toContain("disabled");
    // Not probed yet (no API request on plain home page load): tiles stay usable, no alert.
    const unknown = renderHomeHtml(data({ tab: "pairing", onlineStatus: "unknown" }), "en");
    expect(unknown).not.toContain("disabled");
    expect(unknown).not.toContain(MESSAGES.en.homeOnlineOffline);
    expect(unknown).not.toContain(MESSAGES.en.homeOnlineChecking);
  });

  it("shows an empty state or analyzable recent games", () => {
    expect(renderRecentGamesHtml(MESSAGES.en, [], "en", (s) => s)).toContain(MESSAGES.en.homeNoGames);
    const html = renderRecentGamesHtml(
      MESSAGES.en,
      [
        {
          id: "g1",
          ts: 1_700_000_000_000,
          mode: "ai",
          aiLevel: 3,
          humanColor: "light",
          timeControl: "5+3",
          result: "win",
          winner: "light",
          reason: "no_pieces",
          plies: 42,
          pdn: "",
          ratingBefore: 1500,
          ratingAfter: 1516,
        },
      ],
      "en",
      (s) => s,
    );
    expect(html).toContain('data-analyze-game="g1"');
    expect(html).toContain("42");
  });
});
