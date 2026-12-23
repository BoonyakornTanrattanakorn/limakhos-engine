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

/** Outline of a stacked draughts piece, drawn faintly behind the time-control grid. */
const LOBBY_WATERMARK = `<svg class="lobby-watermark" viewBox="0 0 200 180" fill="none" stroke="currentColor" stroke-width="6" aria-hidden="true"><ellipse cx="100" cy="62" rx="90" ry="44"/><path d="M10 62v29c0 24 40 44 90 44s90-20 90-44V62M10 91v29c0 24 40 44 90 44s90-20 90-44V91"/></svg>`;

/** Markup of the lidraughts-style home lobby. */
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

  const tab = (id: HomeTab, label: string) =>
    `<button type="button" role="tab" aria-selected="${d.tab === id}" class="home-tab ${d.tab === id ? "is-active" : ""}" data-home-tab="${id}">${escape(label)}</button>`;

  return `
    <main class="home-main">
      <aside class="home-about">
        <p>${escape(t.homeTagline)}</p>
        <nav class="home-links">
          <a href="./rules/">${escape(t.homeRulesLink)}</a>
          <a href="./learn/">${escape(t.homeLearnCard)}</a>
          <a href="./puzzles/">${escape(t.homePuzzleCard)}</a>
          <a href="./openings/">${escape(t.homeOpeningsLink)}</a>
        </nav>
      </aside>

      <section class="home-lobby">
        <div class="home-tabs" role="tablist">
          ${tab("computer", t.homePlayComputer)}
          ${tab("pairing", t.homeQuickPairing)}
        </div>
        <div class="home-lobby-body">
          ${pairingNote}
          ${computerOptions ? `<div class="home-options">${computerOptions}</div>` : ""}
          <div class="lobby-grid is-${d.tab}">${LOBBY_WATERMARK}${tiles}</div>
        </div>
      </section>

      <aside class="home-cta">
        <button type="button" class="home-cta-btn" data-home-create>${escape(t.homeCreateGame)}</button>
        <button type="button" class="home-cta-btn" data-nav-mode="local">${escape(t.homePlayFriend)}</button>
        <button type="button" class="home-cta-btn" data-home-tab-cta="computer">${escape(t.homePlayComputerBtn)}</button>
      </aside>

      <section class="home-under">
        <div class="home-section">
          <div class="home-section-bar">
            <h2>${ICONS.history}<span>${escape(t.homeRecentGames)}</span></h2>
            <button type="button" class="home-more" data-nav-mode="profile">${escape(t.homeAllGames)} »</button>
          </div>
          <div class="home-games">${renderRecentGamesHtml(t, d.recent, locale, escape)}</div>
        </div>
        <div class="home-section">
          <div class="home-section-bar">
            <h2>${ICONS.trainer}<span>${escape(t.homePuzzleCard)}</span></h2>
            <button type="button" class="home-more" data-nav-mode="trainer">${escape(t.homeStartTraining)} »</button>
          </div>
          <p class="home-section-text"><strong>${Math.round(d.puzzleRating)}</strong> ${escape(t.profilePuzzleRating)}${d.puzzlesPlayed > 0 ? ` • ${d.puzzlesPlayed} ${escape(t.profilePuzzlesPlayed)}` : ""}</p>
        </div>
        <div class="home-section">
          <div class="home-section-bar">
            <h2>${ICONS.basics}<span>${escape(t.homeLearnCard)}</span></h2>
            <button type="button" class="home-more" data-nav-mode="basics">${escape(t.homeContinueLearning)} »</button>
          </div>
          <p class="home-section-text"><strong>${d.lessonsDone}/${d.lessonsTotal}</strong> ${escape(t.homeLessonsDone)}</p>
        </div>
        <div class="home-section">
          <div class="home-section-bar"><h2>${ICONS.tools}<span>${escape(t.homeToolsCard)}</span></h2></div>
          <p class="home-section-text home-tools">
            <button type="button" class="home-link" data-nav-tool="analysis">${escape(t.toolAnalysisBoard)}</button>
            <button type="button" class="home-link" data-nav-tool="opening">${escape(t.toolOpeningExplorer)}</button>
            <button type="button" class="home-link" data-nav-tool="import">${escape(t.toolImportGame)}</button>
          </p>
        </div>
      </section>
    </main>
  `;
}
