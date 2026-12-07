import type { Color } from "../engine/types";
import type { Messages } from "../i18n/messages";
import { ICONS } from "../ui/icons";
import type { GameRecord } from "../profile/history";
import { timeCategory, type TimeCategory, type TimeControl } from "../play/timeControl";

export { timeCategory };
export type { TimeCategory };

export type LobbyTimeControl = TimeControl;

/** Time controls offered on the home grid. */
export const LOBBY_TIME_CONTROLS: ReadonlyArray<LobbyTimeControl> = [
  { id: "1+0", label: "1+0", initialMs: 60_000, incrementMs: 0 },
  { id: "3+2", label: "3+2", initialMs: 3 * 60_000, incrementMs: 2_000 },
  { id: "5+3", label: "5+3", initialMs: 5 * 60_000, incrementMs: 3_000 },
  { id: "10+0", label: "10+0", initialMs: 10 * 60_000, incrementMs: 0 },
  { id: "12+5", label: "12+5", initialMs: 12 * 60_000, incrementMs: 5_000 },
  { id: "15+10", label: "15+10", initialMs: 15 * 60_000, incrementMs: 10_000 },
  { id: "30+0", label: "30+0", initialMs: 30 * 60_000, incrementMs: 0 },
  { id: "unlimited", label: "∞", initialMs: 0, incrementMs: 0 },
];

/** Time controls the game server accepts for matchmaking. */
export const ONLINE_TIME_CONTROL_IDS: ReadonlyArray<string> = ["3+2", "5+3", "12+5", "unlimited"];

export type HomeTab = "pairing" | "computer";
export type HomeSide = Color | "random";
export type OnlineStatus = "unknown" | "checking" | "online" | "offline";

export interface HomeViewData {
  t: Messages;
  tab: HomeTab;
  onlineStatus: OnlineStatus;
  level: number;
  side: HomeSide;
  puzzleRating: number;
  puzzlesPlayed: number;
  lessonsDone: number;
  lessonsTotal: number;
  localRating: number;
  recent: GameRecord[];
  escape: (raw: string) => string;
}

function categoryLabel(t: Messages, cat: TimeCategory): string {
  switch (cat) {
    case "bullet":
      return t.homeCatBullet;
    case "blitz":
      return t.homeCatBlitz;
    case "rapid":
      return t.homeCatRapid;
    case "classical":
      return t.homeCatClassical;
    case "unlimited":
      return t.homeCatUnlimited;
  }
}

export function resultLabel(t: Messages, g: GameRecord): string {
  if (g.mode === "local") {
    if (g.winner === null) return t.profileResultDraw;
    return g.winner === "light" ? t.profileLightWon : t.profileDarkWon;
  }
  return g.result === "win"
    ? t.profileResultWin
    : g.result === "loss"
      ? t.profileResultLoss
      : t.profileResultDraw;
}

export function opponentLabel(t: Messages, g: GameRecord): string {
  return g.mode === "ai" ? `${t.profileVsComputer} ${g.aiLevel ?? "?"}` : t.profileTwoPlayers;
}

export function formatGameDate(ts: number, locale: "th" | "en"): string {
  try {
    return new Date(ts).toLocaleDateString(locale === "th" ? "th-TH" : "en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  } catch {
    return "";
  }
}

function tileHtml(t: Messages, tc: LobbyTimeControl, disabled: boolean): string {
  const cat = timeCategory(tc.initialMs, tc.incrementMs);
  return `
    <button type="button" class="lobby-tile" data-home-tc="${tc.id}" ${disabled ? "disabled" : ""}>
      <span class="lobby-tile-time">${tc.label}</span>
      <span class="lobby-tile-cat">${categoryLabel(t, cat)}</span>
    </button>`;
}

function customTileHtml(t: Messages): string {
  return `
    <button type="button" class="lobby-tile is-custom" data-home-create>
      <span class="lobby-tile-time">${ICONS.settings}</span>
      <span class="lobby-tile-cat">${t.homeCustom}</span>
    </button>`;
}

export function renderRecentGamesHtml(
  t: Messages,
  games: GameRecord[],
  locale: "th" | "en",
  escape: (raw: string) => string,
): string {
  if (games.length === 0) {
    return `<div class="home-empty">${escape(t.homeNoGames)}</div>`;
  }
  return games
    .map(
      (g) => `
      <button type="button" class="home-game is-${g.mode === "local" ? "draw" : g.result}" data-analyze-game="${escape(g.id)}" title="${escape(t.profileAnalyze)}">
        <span class="home-game-result">${escape(resultLabel(t, g))}</span>
        <span class="home-game-meta">${escape(opponentLabel(t, g))} • ${g.plies} ${escape(t.profileMoves)}</span>
        <span class="home-game-date">${escape(formatGameDate(g.ts, locale))}</span>
      </button>`,
    )
    .join("");
}

/** Markup of the lichess-style home lobby. The static board preview is mounted into `#home-board`. */
export function renderHomeHtml(d: HomeViewData, locale: "th" | "en"): string {
  const { t, escape } = d;
  // "unknown" (not probed yet, e.g. a remembered pairing tab) keeps the tiles usable; starting a game reports failures.
  const onlineOk = d.onlineStatus === "online" || d.onlineStatus === "unknown";
  const pairingTiles = LOBBY_TIME_CONTROLS.filter((tc) => ONLINE_TIME_CONTROL_IDS.includes(tc.id));
  const tiles =
    d.tab === "pairing"
      ? pairingTiles.map((tc) => tileHtml(t, tc, !onlineOk)).join("")
      : LOBBY_TIME_CONTROLS.map((tc) => tileHtml(t, tc, false)).join("") + customTileHtml(t);

  const pairingNote =
    d.tab === "pairing"
      ? d.onlineStatus === "offline"
        ? `<div class="online-alert">${escape(t.homeOnlineOffline)}</div>`
        : d.onlineStatus === "checking"
          ? `<div class="home-note">${escape(t.homeOnlineChecking)}</div>`
          : ""
      : "";

  const computerOptions =
    d.tab === "computer"
      ? `
        <div class="field">
          <span class="field-label">${escape(t.playAs)}</span>
          <div class="segmented-group" id="home-side-group">
            <button type="button" class="seg-btn ${d.side === "light" ? "is-active" : ""}" data-home-side="light"><span class="color-dot is-light"></span><span>${escape(t.lightShort)}</span></button>
            <button type="button" class="seg-btn ${d.side === "random" ? "is-active" : ""}" data-home-side="random"><span>${escape(t.homeRandom)}</span></button>
            <button type="button" class="seg-btn ${d.side === "dark" ? "is-active" : ""}" data-home-side="dark"><span class="color-dot is-dark"></span><span>${escape(t.darkShort)}</span></button>
          </div>
        </div>
        <div class="field">
          <span class="field-label">${escape(t.aiLevel)}</span>
          <div class="level-grid">
            ${[1, 2, 3, 4, 5, 6, 7, 8]
              .map(
                (lvl) =>
                  `<button type="button" class="level-btn ${d.level === lvl ? "is-active" : ""}" data-home-level="${lvl}">${lvl}</button>`,
              )
              .join("")}
          </div>
        </div>`
      : "";

  return `
    <main class="home-main">
      <section class="home-lobby li-box">
        <div class="li-tabs" role="tablist">
          <button type="button" role="tab" aria-selected="${d.tab === "pairing"}" class="li-tab ${d.tab === "pairing" ? "is-active" : ""}" data-home-tab="pairing">${ICONS.online}<span>${escape(t.homeQuickPairing)}</span></button>
          <button type="button" role="tab" aria-selected="${d.tab === "computer"}" class="li-tab ${d.tab === "computer" ? "is-active" : ""}" data-home-tab="computer">${ICONS.ai}<span>${escape(t.homePlayComputer)}</span></button>
        </div>
        <div class="li-box-body home-lobby-body">
          ${pairingNote}
          ${computerOptions}
          <div class="lobby-hint">${escape(t.homePickTime)}</div>
          <div class="lobby-grid">${tiles}</div>
        </div>
      </section>

      <section class="home-center">
        <div class="home-board-wrap"><div id="home-board"></div></div>
        <div class="home-tagline">${escape(t.homeTagline)}</div>
      </section>

      <aside class="home-side">
        <div class="home-cta">
          <button type="button" class="home-cta-btn" data-home-create>${ICONS.online}<span>${escape(t.homeCreateGame)}</span></button>
          <button type="button" class="home-cta-btn" data-nav-mode="local">${ICONS.local}<span>${escape(t.homePlayFriend)}</span></button>
          <button type="button" class="home-cta-btn" data-home-tab-cta="computer">${ICONS.ai}<span>${escape(t.homePlayComputerBtn)}</span></button>
        </div>

        <div class="li-box home-card">
          <div class="li-box-header"><h2 class="li-box-title">${ICONS.trainer} <span>${escape(t.homePuzzleCard)}</span></h2></div>
          <div class="li-box-body home-card-body">
            <div class="home-stat"><strong>${Math.round(d.puzzleRating)}</strong><span>${escape(t.profilePuzzleRating)}${d.puzzlesPlayed > 0 ? ` • ${d.puzzlesPlayed} ${escape(t.profilePuzzlesPlayed)}` : ""}</span></div>
            <button type="button" class="li-btn is-primary" data-nav-mode="trainer">${escape(t.homeStartTraining)}</button>
          </div>
        </div>

        <div class="li-box home-card">
          <div class="li-box-header"><h2 class="li-box-title">${ICONS.basics} <span>${escape(t.homeLearnCard)}</span></h2></div>
          <div class="li-box-body home-card-body">
            <div class="home-stat"><strong>${d.lessonsDone}/${d.lessonsTotal}</strong><span>${escape(t.homeLessonsDone)}</span></div>
            <button type="button" class="li-btn" data-nav-mode="basics">${escape(t.homeContinueLearning)}</button>
          </div>
        </div>

        <div class="li-box home-card">
          <div class="li-box-header">
            <h2 class="li-box-title">${ICONS.history} <span>${escape(t.homeRecentGames)}</span></h2>
            <button type="button" class="home-link" data-nav-mode="profile">${escape(t.homeAllGames)}</button>
          </div>
          <div class="li-box-body home-games">${renderRecentGamesHtml(t, d.recent, locale, escape)}</div>
        </div>

        <div class="li-box home-card">
          <div class="li-box-header"><h2 class="li-box-title">${ICONS.tools} <span>${escape(t.homeToolsCard)}</span></h2></div>
          <div class="li-box-body home-tools">
            <button type="button" class="li-btn is-sm" data-nav-tool="analysis">${ICONS.analysis}<span>${escape(t.toolAnalysisBoard)}</span></button>
            <button type="button" class="li-btn is-sm" data-nav-tool="opening">${ICONS.book}<span>${escape(t.toolOpeningExplorer)}</span></button>
            <button type="button" class="li-btn is-sm" data-nav-tool="import">${ICONS.import}<span>${escape(t.toolImportGame)}</span></button>
          </div>
        </div>
      </aside>
    </main>
  `;
}
