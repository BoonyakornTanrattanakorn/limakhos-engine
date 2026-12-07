import { formatGameDate, opponentLabel, resultLabel } from "../home/lobby";
import type { Messages } from "../i18n/messages";
import { ICONS } from "../ui/icons";
import { buildHeatmap, gamesPerDay, type DayCounts, type Heatmap } from "./activity";
import { renderRatingChartSvg, type ChartPoint } from "./chart";
import { themeRows, weakestTheme, type ThemeStats } from "./themes";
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
  /** Puzzle tally per theme id. */
  puzzleThemes: ThemeStats;
  /** Puzzles attempted per local day. */
  puzzleActivity: DayCounts;
  themeLabel: (id: string) => string;
  /** Reference day for the activity calendar (defaults to now). */
  today?: Date;
  escape: (raw: string) => string;
}

function statBox(value: string | number, label: string): string {
  return `<div class="profile-stat"><strong>${value}</strong><span>${label}</span></div>`;
}

function monthName(month: number, locale: "th" | "en"): string {
  try {
    return new Intl.DateTimeFormat(locale === "th" ? "th-TH" : "en-GB", { month: "short" }).format(
      new Date(2026, month, 1),
    );
  } catch {
    return String(month + 1);
  }
}

/** GitHub / lichess style activity calendar of games and puzzles per day. */
export function renderHeatmapHtml(
  map: Heatmap,
  t: Messages,
  locale: "th" | "en",
  escape: (raw: string) => string,
): string {
  const months = map.monthStarts
    .map((m, i) => `<span style="grid-column:${i + 1}">${m >= 0 ? escape(monthName(m, locale)) : ""}</span>`)
    .join("");
  const cols = map.weeks
    .map((week) =>
      week
        .map((c) => {
          if (!c.inRange) return `<span class="heat-cell is-pad"></span>`;
          const tip = `${c.key}: ${c.games} ${t.profileGamesLower}, ${c.puzzles} ${t.profilePuzzlesLower}`;
          return `<span class="heat-cell level-${c.level}" title="${escape(tip)}" data-day="${c.key}"></span>`;
        })
        .join(""),
    )
    .join("");
  return `
    <div class="heatmap" role="img" aria-label="${escape(t.profileActivity)}">
      <div class="heat-scroll">
        <div class="heat-months" style="--heat-weeks:${map.weeks.length}">${months}</div>
        <div class="heat-grid" style="--heat-weeks:${map.weeks.length}">${cols}</div>
      </div>
      <div class="heat-foot">
        <span>${map.total} ${escape(t.profileActivities)} • ${map.activeDays} ${escape(t.profileActiveDays)}</span>
        <span class="heat-legend">${escape(t.profileLess)}
          ${[0, 1, 2, 3, 4].map((l) => `<span class="heat-cell level-${l}"></span>`).join("")}
          ${escape(t.profileMore)}</span>
      </div>
    </div>`;
}

/** Bars of the solve rate per puzzle theme. */
export function renderThemeBarsHtml(d: Pick<ProfileViewData, "t" | "puzzleThemes" | "themeLabel" | "escape">): string {
  const { t, escape } = d;
  const rows = themeRows(d.puzzleThemes);
  if (rows.length === 0) return `<div class="home-empty">${escape(t.profileThemesEmpty)}</div>`;
  const weak = weakestTheme(rows);
  return `<div class="theme-bars">${rows
    .map(
      (r) => `
      <div class="theme-bar ${weak?.id === r.id ? "is-weak" : ""}" data-theme="${escape(r.id)}">
        <span class="theme-bar-name">${escape(d.themeLabel(r.id))}${weak?.id === r.id ? ` <em>${escape(t.profileWeakestTheme)}</em>` : ""}</span>
        <span class="theme-bar-track" title="${escape(`${t.profileThemeAvg}: ${r.avgRating}`)}"><span class="theme-bar-fill" style="width:${r.rate}%"></span></span>
        <span class="theme-bar-val">${r.rate}% <small>${r.solved}/${r.played}</small></span>
      </div>`,
    )
    .join("")}</div>`;
}

/** Local profile page: ratings, win/draw/loss tally, rating charts and the game list. */
export function renderProfileHtml(d: ProfileViewData): string {
  const { t, escape } = d;
  const stats = historyStats(d.history);
  const games = [...d.history.games].reverse();
  const heatmap = buildHeatmap(gamesPerDay(d.history.games), d.puzzleActivity, d.today ?? new Date());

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

        <section class="li-box profile-activity-box">
          <div class="li-box-header"><h2 class="li-box-title">${ICONS.history} <span>${escape(t.profileActivity)}</span></h2></div>
          <div class="li-box-body">${renderHeatmapHtml(heatmap, t, d.locale, escape)}</div>
        </section>

        <section class="li-box profile-themes-box">
          <div class="li-box-header"><h2 class="li-box-title">${ICONS.trainer} <span>${escape(t.profileThemes)}</span></h2></div>
          <div class="li-box-body">${renderThemeBarsHtml(d)}</div>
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
