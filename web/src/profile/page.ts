import { formatGameDate, opponentLabel, resultLabel } from "../home/lobby";
import type { Messages } from "../i18n/messages";
import { ICONS } from "../ui/icons";
import { renderRatingChartSvg, type ChartPoint } from "./chart";
import { historyStats, type GameHistory } from "./history";

export interface ProfileViewData {
  t: Messages;
  locale: "th" | "en";
  history: GameHistory;
  ratingSeries: ChartPoint[];
  puzzleRating: number;
  puzzlesPlayed: number;
  puzzleSeries: ChartPoint[];
  clearConfirming: boolean;
  escape: (raw: string) => string;
}

function statBox(value: string | number, label: string): string {
  return `<div class="profile-stat"><strong>${value}</strong><span>${label}</span></div>`;
}

/** Local profile page: ratings, win/draw/loss tally, rating charts and the game list. */
export function renderProfileHtml(d: ProfileViewData): string {
  const { t, escape } = d;
  const stats = historyStats(d.history);
  const games = [...d.history.games].reverse();

  const rows =
    games.length === 0
      ? `<div class="home-empty">${escape(t.profileNoGames)}</div>`
      : games
          .map((g) => {
            const delta =
              g.ratingBefore !== null && g.ratingAfter !== null ? g.ratingAfter - g.ratingBefore : null;
            const deltaHtml =
              delta === null
                ? `<span class="profile-delta is-none">${escape(t.profileUnrated)}</span>`
                : `<span class="profile-delta ${delta >= 0 ? "is-up" : "is-down"}">${delta >= 0 ? "+" : ""}${delta}</span>`;
            const cls = g.mode === "local" ? "draw" : g.result;
            return `
              <div class="profile-game">
                <span class="profile-game-result is-${cls}">${escape(resultLabel(t, g))}</span>
                <span class="profile-game-main">
                  <strong>${escape(opponentLabel(t, g))}</strong>
                  <span>${escape(g.timeControl === "unlimited" ? "∞" : g.timeControl)} • ${g.plies} ${escape(t.profileMoves)} • ${escape(formatGameDate(g.ts, d.locale))}</span>
                </span>
                ${deltaHtml}
                <span class="profile-game-actions">
                  <button type="button" class="li-btn is-sm" data-analyze-game="${escape(g.id)}">${ICONS.analysis}<span>${escape(t.profileAnalyze)}</span></button>
                  <button type="button" class="li-btn is-sm is-danger" data-delete-game="${escape(g.id)}" aria-label="${escape(t.profileDelete)}">${ICONS.close}</button>
                </span>
              </div>`;
          })
          .join("");

  return `
    <main class="profile-main">
      <header class="profile-head">
        <span class="profile-avatar">${ICONS.user}</span>
        <div>
          <h1>${escape(t.profileTitle)}</h1>
          <p>${escape(t.profileSubtitle)}</p>
        </div>
      </header>

      <div class="profile-grid">
        <section class="li-box">
          <div class="li-box-header"><h2 class="li-box-title">${ICONS.trophy} <span>${escape(t.profileRating)}</span></h2></div>
          <div class="li-box-body profile-ratings">
            <div class="profile-rating-big">${Math.round(d.history.rating)}</div>
            <div class="profile-stats">
              ${statBox(stats.total, escape(t.profileGames))}
              ${statBox(stats.wins, escape(t.profileWins))}
              ${statBox(stats.draws, escape(t.profileDraws))}
              ${statBox(stats.losses, escape(t.profileLosses))}
              ${statBox(`${stats.winRate}%`, escape(t.profileWinRate))}
            </div>
          </div>
        </section>

        <section class="li-box">
          <div class="li-box-header"><h2 class="li-box-title">${ICONS.trainer} <span>${escape(t.profilePuzzleRating)}</span></h2></div>
          <div class="li-box-body profile-ratings">
            <div class="profile-rating-big">${Math.round(d.puzzleRating)}</div>
            <div class="profile-stats">${statBox(d.puzzlesPlayed, escape(t.profilePuzzlesPlayed))}</div>
          </div>
        </section>

        <section class="li-box profile-chart-box">
          <div class="li-box-header"><h2 class="li-box-title">${ICONS.review} <span>${escape(t.profileRatingChart)}</span></h2></div>
          <div class="li-box-body">${renderRatingChartSvg(d.ratingSeries, { label: t.profileRatingChart, empty: escape(t.profileChartEmpty) })}</div>
        </section>

        <section class="li-box profile-chart-box">
          <div class="li-box-header"><h2 class="li-box-title">${ICONS.review} <span>${escape(t.profilePuzzleChart)}</span></h2></div>
          <div class="li-box-body">${renderRatingChartSvg(d.puzzleSeries, { label: t.profilePuzzleChart, empty: escape(t.profilePuzzleChartEmpty) })}</div>
        </section>

        <section class="li-box profile-games-box">
          <div class="li-box-header">
            <h2 class="li-box-title">${ICONS.history} <span>${escape(t.profileGameHistory)}</span></h2>
            ${
              games.length > 0
                ? `<button type="button" class="li-btn is-sm ${d.clearConfirming ? "is-danger" : ""}" id="btn-clear-history">${escape(d.clearConfirming ? t.profileClearConfirm : t.profileClear)}</button>`
                : ""
            }
          </div>
          <div class="li-box-body profile-games">${rows}</div>
        </section>
      </div>
    </main>
  `;
}
