import "./styles/app.css";
import "./styles/board.css";
import "./styles/review.css";
import "./styles/puzzles.css";
import "./styles/home.css";
import "./styles/play.css";
import {
  BLACK_FIRST_START_FEN,
  WHITE_FIRST_START_FEN,
  parseFenForDisplay,
} from "./board/coords";
import { MoveTree, renderMoveListHtml } from "./analysis/moveTree";
import {
  LOBBY_TIME_CONTROLS,
  renderHomeHtml,
  type HomeSide,
  type HomeTab,
  type OnlineStatus,
} from "./home/lobby";
import {
  defaultHistory,
  loadHistory,
  ratingSeries,
  recordGame,
  removeGame,
  saveHistory,
  type GameHistory,
} from "./profile/history";
import { renderProfileHtml } from "./profile/page";
import { buildBoardSvg } from "./export/boardSvg";
import { encodeGameGif } from "./export/boardRaster";
import { downloadBlob, svgToPngBlob } from "./export/download";
import { buildShareUrl, parseShareFen } from "./export/share";
import {
  loadCreateGame,
  minutesValueText,
  renderCreateGameHtml,
  saveCreateGame,
  summaryText,
  type CreateGameSettings,
} from "./play/createGame";
import {
  INCREMENT_STEPS,
  MINUTE_STEPS,
  clockShouldRun,
  clocksAfterMove,
  isLowTime,
  makeTimeControl,
  parseTimeControlId,
  type TimeControl,
} from "./play/timeControl";
import { resolvePremove, type Premove } from "./board/premove";
import { MakhosBoard, type BoardArrow, type BoardBadge, type BoardState } from "./board/MakhosBoard";
import {
  AnalysisCancelledError,
  MakhosEngineClient,
} from "./engine/client";
import type {
  AnalysisResult,
  Color,
  GameOutcome,
  MoveDto,
  PieceDto,
  PositionSnapshot,
} from "./engine/types";
import { MESSAGES, type Locale } from "./i18n/messages";
import { MOVE_CLASS_GLYPH } from "./review/classify";
import {
  MOVE_CLASS_COLORS,
  classIconHtml,
  plyFromGraphFraction,
  renderEvalGraphSvg,
  renderMoveCardHtml,
  renderSummaryHtml,
} from "./review/panel";
import {
  REVIEW_PRESETS,
  ReviewCancelledError,
  formatPositionEval,
  runGameReview,
  type GameReview,
  type ReviewPreset,
} from "./review/review";
import {
  OnlineApiError,
  OnlineClient,
  isValidUsername,
  needsUsername,
  type GameSummary,
  type ParticipantRole,
  type RoomConnection,
  type RoomStateSnapshot,
  type RoomSummary,
  type UserRecord,
} from "./online/client";
import { disableGoogleAutoSelect, googleClientId, renderGoogleButton } from "./online/google";
import { BASICS_LESSONS, type BasicsLesson, type BasicsLessonStep } from "./study/basics";
import { FORMATIONS, OPENING_BOOK, matchOpeningHistory } from "./study/openings";
import { PRACTICE_MODULES, type PracticeDrill, type PracticeModule } from "./study/practice";
import { KON_MAKHOS_PUZZLES, type KonMakhosPuzzle } from "./study/puzzles";
import {
  loadPuzzleDatabase,
  puzzlePlayerColor,
  type PuzzleDatabase,
  type PuzzleRecord,
} from "./puzzles/data";
import { PUZZLE_LABELS } from "./puzzles/labels";
import { renderTrainerPanelHtml, type TrainerStatus, type TrainerTab } from "./puzzles/panel";
import { pickPuzzle, STORM_PENALTY_SECONDS, STORM_SECONDS, stormTarget, streakTarget } from "./puzzles/picker";
import { PuzzleRun } from "./puzzles/session";
import {
  loadProfile as loadPuzzleProfile,
  recordPractice as recordPuzzlePractice,
  recordResult as recordPuzzleResult,
  saveProfile as savePuzzleProfile,
  type PuzzleProfile,
} from "./puzzles/storage";
import { evalToLightPercent, formatClockMs, formatEvalLight } from "./ui/eval";
import { ICONS } from "./ui/icons";
import {
  ANIMATION_MS,
  ANIMATION_SPEEDS,
  BOARD_THEMES,
  PIECE_SETS,
  applyThemeAttributes,
  loadUiPrefs,
  saveUiPrefs,
  type AnimationSpeed,
  type BoardTheme,
  type PieceSet,
  type UiPrefs,
  type UiTheme,
} from "./ui/prefs";
import { playSound, setSoundEnabled, unlockAudio } from "./ui/sound";
import { renderPieceSvg } from "./board/pieces";

type PlayMode = "home" | "profile" | "analysis" | "ai" | "local" | "online" | "basics" | "puzzles" | "practice" | "trainer";
type NavMenuGroup = "play" | "puzzles" | "learn" | "tools" | "community";
type ToolMenuItem = "analysis" | "opening" | "import" | "review";

type TimeControlOption = TimeControl;

const TIME_CONTROLS: TimeControlOption[] = [
  { id: "unlimited", label: "∞", initialMs: 0, incrementMs: 0 },
  { id: "12+5", label: "12+5", initialMs: 12 * 60_000, incrementMs: 5_000 },
  { id: "5+3", label: "5+3", initialMs: 5 * 60_000, incrementMs: 3_000 },
  { id: "3+2", label: "3+2", initialMs: 3 * 60_000, incrementMs: 2_000 },
];

const LS_TOKEN_KEY = "limakhos_auth_token";
const LS_GUEST_KEY = "limakhos_guest_name";
const LS_HOME_TAB_KEY = "limakhos_home_tab";
const LS_STUDY_PROGRESS_KEY = "limakhos_study_progress_v1";
const MAX_ANALYSIS_DEPTH = 48;
const MAX_MULTI_PV = 5;

/** Discrete time-limit steps for the analysis slider; 0 at the right end means unlimited (∞). */
const ANALYSIS_TIME_STEPS_MS = [
  250, 500, 1000, 1500, 2000, 3000, 5000, 8000, 12000, 20000, 30000, 60000, 0,
];

function formatAnalysisTime(ms: number): string {
  if (ms <= 0) return "∞";
  if (ms < 1000) return `${ms}ms`;
  const secs = ms / 1000;
  return Number.isInteger(secs) ? `${secs}s` : `${secs.toFixed(1)}s`;
}

function effectiveAnalysisTimeMs(ms: number): number {
  return ms <= 0 ? Number.POSITIVE_INFINITY : ms;
}

function timeMsToSliderIndex(ms: number): number {
  const exact = ANALYSIS_TIME_STEPS_MS.indexOf(ms);
  if (exact !== -1) return exact;
  if (ms <= 0) return ANALYSIS_TIME_STEPS_MS.length - 1;
  let bestIdx = 0;
  let bestDiff = Number.POSITIVE_INFINITY;
  for (let i = 0; i < ANALYSIS_TIME_STEPS_MS.length; i++) {
    const step = ANALYSIS_TIME_STEPS_MS[i];
    if (step <= 0) continue;
    const diff = Math.abs(step - ms);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function formatElapsedMs(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function formatCompactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
  return n.toLocaleString();
}

interface StudyProgress {
  puzzleRating: number;
  solvedPuzzles: string[];
  completedDrills: string[];
  completedBasics: string[];
}

function loadStudyProgress(): StudyProgress {
  try {
    const raw = localStorage.getItem(LS_STUDY_PROGRESS_KEY);
    if (!raw) return { puzzleRating: 1200, solvedPuzzles: [], completedDrills: [], completedBasics: [] };
    const parsed = JSON.parse(raw) as Partial<StudyProgress>;
    return {
      puzzleRating: typeof parsed.puzzleRating === "number" ? parsed.puzzleRating : 1200,
      solvedPuzzles: Array.isArray(parsed.solvedPuzzles) ? parsed.solvedPuzzles : [],
      completedDrills: Array.isArray(parsed.completedDrills) ? parsed.completedDrills : [],
      completedBasics: Array.isArray(parsed.completedBasics) ? parsed.completedBasics : [],
    };
  } catch {
    return { puzzleRating: 1200, solvedPuzzles: [], completedDrills: [], completedBasics: [] };
  }
}

interface HistoryEntry {
  /** Node id in the analysis move tree (assigned lazily; see `syncTree`). */
  nodeId?: number;
  fen: string;
  hash: string;
  notation: string | null;
  lastMove: { from: number; to: number; path?: number[] } | null;
}

/** Piece artwork for the settings popover, with ids prefixed so it never shadows the board's gradients. */
function previewPieceSvg(color: Color, kind: "man" | "king", set: PieceSet): string {
  return renderPieceSvg(color, kind, set)
    .replace(/id="mk-/g, 'id="pv-mk-')
    .replace(/url\(#mk-/g, "url(#pv-mk-");
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

class LimakhosApp {
  private engine = new MakhosEngineClient();
  private online = new OnlineClient();
  private board!: MakhosBoard;

  private prefs: UiPrefs = loadUiPrefs();
  private locale: Locale = this.prefs.locale;
  private mode: PlayMode = "analysis";
  private humanColor: Color = "light";
  private aiLevel = 5;
  private timeControlId = "unlimited";
  private orientation: Color = "light";
  private showNumbers = this.prefs.showNumbers;
  private showMainDiagonal = this.prefs.showMainDiagonal;

  // Home lobby & local profile
  private gameHistory: GameHistory = loadHistory();
  private homeTab: HomeTab = "computer";
  private homeLevel = 5;
  private homeSide: HomeSide = "light";
  /** "unknown" until the user opens the quick-pairing tab: the home page itself makes no API request. */
  private homeOnline: OnlineStatus = "unknown";
  private createGame: CreateGameSettings = loadCreateGame();
  private createGameEl: HTMLElement | null = null;
  private createGameOrigin: "home" | "game" = "home";
  private profileClearConfirming = false;
  /** The current ai / local game was already written to the history. */
  private gameRecorded = false;
  /** The current game started from a custom position, so it is not rated. */
  private gameCustomStart = false;

  // UI-only view states
  private settingsOpen = false;
  private openNavMenu: NavMenuGroup | null = null;
  private navOpenedByHover = false;
  private activeToolItem: ToolMenuItem = "analysis";
  private underboardTab: "opening" | "fen" = "opening";
  private onlineSubTab: "lobby" | "leaderboard" | "recent" = "lobby";

  private analysisEnabled = true;
  private analysisThreads = 8;
  private analysisDepth = 10;
  private analysisTimeMs = 1500;
  private committedAnalysisThreads = this.analysisThreads;
  private committedAnalysisDepth = this.analysisDepth;
  private committedAnalysisTimeMs = this.analysisTimeMs;
  private activeWorkerMaxDepth = this.analysisDepth;
  private activeWorkerMaxTimeMs = this.analysisTimeMs;
  private analysisMultiPv = 3;
  private analysisSeq = 0;
  private analysisBusy = false;
  private analysisStartPerf = 0;
  private analysisDeadlineTimer: number | null = null;
  private lastAnalysisFen: string | null = null;
  private lastAnalysis: AnalysisResult | null = null;
  private lastAnalysisMs = 0;
  private lastAnalysisStopReason: "depth" | "timeout" | "solved" | null = null;
  private lastAnalysisRunTimeMs = this.analysisTimeMs;
  private lastAnalysisRunThreads = this.analysisThreads;
  private lastAnalysisCanResume = false;
  private aiThinking = false;
  /** Position from a `?fen=` share link, loaded on the first boot of the analysis board. */
  private sharedFen: string | null = null;
  /** One queued premove (made while the opponent is to move). */
  private premove: Premove | null = null;

  private timeline: HistoryEntry[] = [];
  private cursor = 0;
  /** Analysis-board move tree (main line + variations); `timeline` is its current line. */
  private tree: MoveTree<HistoryEntry> | null = null;
  private currentSnapshot: PositionSnapshot | null = null;
  private displayPosition: { sideToMove: Color; pieces: PieceDto[] } =
    parseFenForDisplay(WHITE_FIRST_START_FEN);
  private engineLoadError: string | null = null;
  private initialBootCancelled = false;
  private forcedOutcome: GameOutcome | null = null;

  /** Last position handed to the board; drives slide animations and move sounds. */
  private lastShown: { fen: string; kings: number; over: boolean } | null = null;

  private clocksMs: Record<Color, number> = { light: 0, dark: 0 };
  private clockTimer: number | null = null;
  private lastTick = 0;
  private resignConfirming = false;
  private resignConfirmTimer: number | null = null;
  private toastMessage = "";
  private helpEl: HTMLElement | null = null;

  // Game Review state
  private reviewActive = false;
  private reviewStatus: "idle" | "running" | "done" | "error" = "idle";
  private reviewPresetId: ReviewPreset["id"] = "standard";
  private reviewProgress = { done: 0, total: 0 };
  private reviewError: string | null = null;
  private review: GameReview | null = null;
  private reviewSeq = 0;
  private reviewPrevAnalysisEnabled = true;

  // Online multiplayer state
  private authToken: string | null = localStorage.getItem(LS_TOKEN_KEY);
  private authUser: UserRecord | null = null;
  /** Google ID token waiting for a username (first sign-in of an unknown account). */
  private authPendingCredential: string | null = null;
  private authUsernameDraft = "";
  private authUsernameError: LocalizedText | null = null;
  private authBusy = false;
  /** Ply for which the online clock already triggered a `sync` (at most one per ply). */
  private onlineFlagSyncPly = -1;
  private guestName: string = localStorage.getItem(LS_GUEST_KEY) || "Guest";
  private onlineTimeControl = "5+3";
  /** Built when shown, so the text follows a language change. */
  private onlineError: LocalizedText | null = null;
  private openRooms: RoomSummary[] = [];
  private leaderboardPlayers: UserRecord[] = [];
  private recentGames: GameSummary[] = [];
  private onlineRoomId: string | null = null;
  private onlineRole: ParticipantRole | null = null;
  private onlineState: RoomStateSnapshot | null = null;
  private onlineConn: RoomConnection | null = null;
  private onlineClockAnchorMs: Record<Color, number> = { light: 0, dark: 0 };
  private onlineClockAnchorPerf = 0;
  private onlineSyncSeq = 0;

  // Puzzles, Basics & Practice state
  private studyProgress: StudyProgress = loadStudyProgress();
  private activeBasicsLessonIdx = 0;
  private activeBasicsStepIdx = 0;
  private basicsStatus: "trying" | "wrong" | "completed" = "trying";
  private basicsShowHint = false;
  private basicsHintArrow: BoardArrow | null = null;
  private basicsRunSeq = 0;

  private activePuzzleIdx = 0;
  private puzzleStep = 0;
  private puzzleStatus: "solving" | "wrong" | "solved" | "revealed" = "solving";
  private puzzleShowHint = false;
  private puzzleHintArrow: BoardArrow | null = null;
  private puzzleFailedAttempt = false;
  private puzzleRunSeq = 0;

  // Puzzle trainer (mined puzzles): rated training, streak and storm
  private trainerDb: PuzzleDatabase | null = null;
  private trainerLoading = false;
  private trainerError: string | null = null;
  private trainerProfile: PuzzleProfile = loadPuzzleProfile();
  private trainerTab: TrainerTab = "rated";
  private trainerTheme: string | null = null;
  private trainerPuzzle: PuzzleRecord | null = null;
  private trainerRun: PuzzleRun | null = null;
  private trainerStatus: TrainerStatus = "loading";
  private trainerBusy = false;
  private trainerRated = false;
  private trainerDelta: number | null = null;
  private trainerResultRecorded = false;
  private trainerSeq = 0;
  private trainerHintArrow: BoardArrow | null = null;
  private trainerHintSquare: number | null = null;
  private trainerPendingId: string | null = null;
  private trainerAnimateNext = false;
  private trainerRunState = {
    started: false,
    over: false,
    score: 0,
    mistakes: 0,
    newBest: false,
    skipAvailable: true,
    remainingMs: STORM_SECONDS * 1000,
  };
  private trainerTimer: number | null = null;
  private trainerTimerEnd = 0;
  private trainerRunUsed = new Set<string>();
  private trainerThemeCounts: Record<string, number> = {};

  private activeModuleIdx = 0;
  private activeDrillIdx = 0;
  private practiceLiveEval = false;
  private practiceHintArrow: BoardArrow | null = null;

  // DOM refs
  private root: HTMLElement;
  private settingsWrapEl: HTMLElement | null = null;
  private settingsPopoverEl: HTMLElement | null = null;
  private settingsBtnEl: HTMLButtonElement | null = null;
  private userChipEl: HTMLButtonElement | null = null;
  private boardStageEl!: HTMLElement;
  private boardMount!: HTMLElement;
  private evalFill!: HTMLElement;
  private evalTopLabel!: HTMLElement;
  private evalBottomLabel!: HTMLElement;
  private topPlayerEl!: HTMLElement;
  private bottomPlayerEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private onlinePanelEl: HTMLElement | null = null;
  private studyPanelEl: HTMLElement | null = null;
  private analysisPanelEl!: HTMLElement;
  private reviewPanelEl!: HTMLElement;
  private openingPanelEl: HTMLElement | null = null;
  private fenPanelEl!: HTMLElement;
  private movesPanelEl!: HTMLElement;
  private ioTextarea!: HTMLTextAreaElement;
  private toastEl!: HTMLElement;

  constructor(root: HTMLElement) {
    this.root = root;
    applyThemeAttributes(this.prefs);
    setSoundEnabled(this.prefs.sound);
    window.addEventListener("pointerdown", () => unlockAudio(), { once: true, capture: true });
    window.addEventListener("keydown", () => unlockAudio(), { once: true, capture: true });

    const urlParams = new URLSearchParams(window.location.search);
    const urlRoom = urlParams.get("room")?.trim();
    const urlMode = urlParams.get("mode")?.trim().toLowerCase();
    const urlPuzzle = urlParams.get("puzzle")?.trim();
    const urlFen = parseShareFen(window.location.search);
    try {
      const storedTab = localStorage.getItem(LS_HOME_TAB_KEY);
      if (storedTab === "pairing" || storedTab === "computer") {
        this.homeTab = storedTab;
      }
    } catch {
      // Storage unavailable: keep the default lobby tab.
    }
    if (urlFen && !urlRoom && !urlPuzzle) {
      this.mode = "analysis";
      this.analysisEnabled = true;
      this.sharedFen = urlFen;
      if (this.prefs.blackFirst) this.orientation = "dark";
    } else if (urlMode === "profile") {
      this.mode = "profile";
      this.analysisEnabled = false;
    } else if (urlPuzzle || urlMode === "trainer") {
      this.mode = "trainer";
      this.analysisEnabled = false;
      this.trainerPendingId = urlPuzzle || null;
    } else if (urlRoom) {
      this.mode = "online";
      this.analysisEnabled = false;
    } else if (
      urlMode === "ai" ||
      urlMode === "local" ||
      urlMode === "online" ||
      urlMode === "basics" ||
      urlMode === "puzzles" ||
      urlMode === "practice" ||
      urlMode === "analysis"
    ) {
      this.mode = urlMode;
      this.analysisEnabled = urlMode === "analysis";
      if (urlMode === "ai") {
        this.orientation = this.humanColor;
      } else if ((urlMode === "analysis" || urlMode === "local") && this.prefs.blackFirst) {
        this.orientation = "dark";
      }
    } else if (urlMode === "opening" || urlMode === "openings") {
      this.mode = "analysis";
      this.activeToolItem = "opening";
      this.underboardTab = "opening";
      this.analysisEnabled = true;
      if (this.prefs.blackFirst) {
        this.orientation = "dark";
      }
    } else if (urlMode === "home") {
      this.mode = "home";
      this.analysisEnabled = false;
    } else {
      // Like Lichess, the landing page is the lobby.
      this.mode = "home";
      this.analysisEnabled = false;
      if (this.prefs.blackFirst) {
        this.orientation = "dark";
      }
    }

    this.seedInitialDisplayState();
    this.engine.onLoadStateChange((_state, err) => {
      this.engineLoadError = err ? err.message : null;
      this.renderStatusBanner();
      this.renderAnalysisPanel();
    });

    this.renderShell();

    document.addEventListener("click", (ev) => {
      const target = ev.target;
      if (this.resignConfirming) {
        if (!(target instanceof Element && target.closest("#btn-resign"))) {
          this.clearResignConfirm();
        }
      }
      if (this.openNavMenu !== null) {
        if (!(target instanceof Element && target.closest(".site-nav"))) {
          this.openNavMenu = null;
          this.navOpenedByHover = false;
          this.syncNavMenus();
        }
      }
      if (!this.settingsOpen) return;
      if (target instanceof Node && this.settingsWrapEl?.contains(target)) return;
      if (target instanceof Element && target.closest(".settings-wrap")) return;
      this.settingsOpen = false;
      this.syncSettingsPopover();
    });
    window.addEventListener("keydown", (ev) => this.handleKeydown(ev));

    if (urlRoom) {
      this.scheduleAfterFirstPaint(() => {
        void this.initOnlineFromUrl(urlRoom);
      });
    } else if (this.mode === "online") {
      this.scheduleAfterFirstPaint(() => {
        void this.refreshOnlineLobby();
      });
    } else {
      this.scheduleAfterFirstPaint(() => {
        if (!this.initialBootCancelled) {
          void this.bootstrapActiveMode();
        }
      });
    }
  }

  private computeInitialDisplayFen(): string {
    if (this.mode === "basics") return this.activeBasicsStep().fen;
    if (this.mode === "puzzles") return this.activePuzzle().fen;
    if (this.mode === "trainer") return this.trainerPuzzle?.fen ?? WHITE_FIRST_START_FEN;
    if (this.mode === "practice") return this.activePracticeDrill().fen;
    if (this.mode === "online") return WHITE_FIRST_START_FEN;
    return this.prefs.blackFirst ? BLACK_FIRST_START_FEN : WHITE_FIRST_START_FEN;
  }

  private seedInitialDisplayState(fen?: string): void {
    const targetFen = fen ?? this.computeInitialDisplayFen();
    this.displayPosition = parseFenForDisplay(targetFen);
    this.timeline = [{ fen: targetFen, hash: "0", notation: null, lastMove: null }];
    this.cursor = 0;
    this.currentSnapshot = null;
    if (this.mode === "basics" || this.mode === "puzzles") {
      this.orientation = this.displayPosition.sideToMove;
    } else if (this.mode === "practice") {
      this.orientation = this.activePracticeDrill().humanColor;
    } else if (this.mode === "trainer") {
      this.orientation = this.trainerPuzzle ? puzzlePlayerColor(this.trainerPuzzle.fen) : "light";
    }
  }

  private scheduleAfterFirstPaint(fn: () => void): void {
    const startAfterFontsAndPaint = () => {
      const fontsReady =
        typeof document !== "undefined" && document.fonts?.ready
          ? Promise.race([
              document.fonts.ready.then(() => undefined),
              new Promise<void>((resolve) => window.setTimeout(resolve, 400)),
            ])
          : Promise.resolve();

      void fontsReady.then(() => {
        const runIdle = () => {
          if (typeof window.requestIdleCallback === "function") {
            window.requestIdleCallback(() => fn(), { timeout: 400 });
          } else {
            window.setTimeout(fn, 0);
          }
        };
        if (typeof window.requestAnimationFrame === "function") {
          window.requestAnimationFrame(() => window.setTimeout(runIdle, 50));
        } else {
          window.setTimeout(runIdle, 50);
        }
      });
    };

    const scheduleOnPaint = () => {
      if (typeof window.requestAnimationFrame === "function") {
        window.requestAnimationFrame(() => window.setTimeout(startAfterFontsAndPaint, 0));
      } else {
        window.setTimeout(startAfterFontsAndPaint, 0);
      }
    };

    if (document.readyState === "complete") {
      scheduleOnPaint();
    } else {
      window.addEventListener("load", scheduleOnPaint, { once: true });
    }
  }

  private async bootstrapActiveMode(): Promise<void> {
    this.initialBootCancelled = true;
    if (this.mode === "online") return;
    if (this.mode === "home" || this.mode === "profile") return;
    if (this.mode === "basics") {
      await this.loadBasicsStep(this.activeBasicsLessonIdx, this.activeBasicsStepIdx);
    } else if (this.mode === "puzzles") {
      await this.loadPuzzle(this.activePuzzleIdx);
    } else if (this.mode === "trainer") {
      await this.enterTrainer();
    } else if (this.mode === "practice") {
      await this.loadPracticeDrill(this.activeModuleIdx, this.activeDrillIdx);
    } else if (this.sharedFen) {
      const fen = this.sharedFen;
      this.sharedFen = null;
      await this.loadCustomFen(fen);
      this.showToast(this.t().sharedPositionLoaded);
    } else {
      await this.startNewGame();
    }
  }

  private handleEngineError(err: unknown): void {
    const msg = err instanceof Error ? err.message : String(err);
    const loadState = this.engine.getLoadState();
    if (loadState.state === "error") {
      this.engineLoadError = loadState.error?.message ?? msg;
    } else if (!this.engineLoadError) {
      this.engineLoadError = msg;
    }
    this.showToast(msg);
    this.syncBoard();
    this.renderStatusBanner();
    this.renderAnalysisPanel();
  }

  private retryEngineLoad(): void {
    this.engineLoadError = null;
    this.renderStatusBanner();
    this.renderAnalysisPanel();
    if (this.currentSnapshot && this.timeline[this.cursor]) {
      void this.inspectCursor();
    } else {
      void this.bootstrapActiveMode();
    }
  }

  private t() {
    return MESSAGES[this.locale];
  }

  private updatePrefs(partial: Partial<UiPrefs>): void {
    this.prefs = { ...this.prefs, ...partial };
    this.locale = this.prefs.locale;
    this.showNumbers = this.prefs.showNumbers;
    this.showMainDiagonal = this.prefs.showMainDiagonal;
    saveUiPrefs(this.prefs);
    applyThemeAttributes(this.prefs);
    setSoundEnabled(this.prefs.sound);
  }

  private async initOnlineFromUrl(roomId: string): Promise<void> {
    await this.refreshOnlineLobby();
    this.joinOnlineRoom(roomId, "player");
  }

  private modeTitle(mode: PlayMode): string {
    const t = this.t();
    switch (mode) {
      case "home":
        return t.modeHome;
      case "profile":
        return t.modeProfile;
      case "analysis":
        return t.modeAnalysis;
      case "ai":
        return t.modeAi;
      case "local":
        return t.modeLocal;
      case "basics":
        return t.modeBasics;
      case "puzzles":
        return t.modePuzzles;
      case "trainer":
        return t.modeTrainer;
      case "practice":
        return t.modePractice;
      case "online":
        return t.modeOnline;
    }
  }

  private modeIcon(mode: PlayMode): string {
    return mode === "profile" ? ICONS.user : ICONS[mode];
  }

  private shouldShowEvalBar(): boolean {
    if (this.reviewActive) return true;
    if (!this.analysisEnabled) return false;
    if (this.mode === "puzzles" || this.mode === "basics" || this.mode === "trainer") return false;
    if (this.mode === "online" && this.onlineState?.status === "active") return false;
    if (this.mode === "practice" && !this.practiceLiveEval) return false;
    return true;
  }

  private syncNavMenus(): void {
    this.root.querySelectorAll<HTMLElement>("[data-nav-group]").forEach((groupEl) => {
      const groupId = groupEl.dataset.navGroup as NavMenuGroup;
      const isOpen = this.openNavMenu === groupId;
      groupEl.classList.toggle("is-open", isOpen);
      const trigger = groupEl.querySelector<HTMLButtonElement>("[data-nav-trigger]");
      if (trigger) {
        trigger.setAttribute("aria-expanded", String(isOpen));
      }
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-nav-tool]").forEach((btn) => {
      const tool = btn.dataset.navTool as ToolMenuItem;
      btn.classList.toggle(
        "is-active",
        tool === "review"
          ? this.reviewActive
          : this.mode === "analysis" && this.activeToolItem === tool && !this.reviewActive,
      );
    });
  }

  private async selectToolItem(tool: ToolMenuItem): Promise<void> {
    this.openNavMenu = null;
    this.navOpenedByHover = false;
    if (tool === "review") {
      this.syncNavMenus();
      if (this.reviewActive) return;
      if (this.mode === "analysis" || this.mode === "ai" || this.mode === "local") {
        const opened = await this.openReview();
        // Nothing to review yet on the analysis board: send the user to the import box.
        if (!opened && this.mode === "analysis" && this.timeline.length < 2) {
          void this.selectToolItem("import");
        }
      } else {
        await this.selectToolItem("import");
        this.showToast(this.t().reviewNeedMoves);
      }
      return;
    }
    if (this.reviewActive) {
      this.resetReviewState();
      if (this.mode === "analysis") {
        this.syncBoard();
        this.refreshPanels();
        void this.triggerAnalysisIfEnabled();
      }
    }
    this.activeToolItem = tool;
    const targetTab: "opening" | "fen" = tool === "import" ? "fen" : "opening";

    if (this.mode !== "analysis") {
      this.leaveOnlineRoom(false);
      this.clearResignConfirm(false);
      this.cancelAnalysis();
      this.initialBootCancelled = true;
      this.mode = "analysis";
      this.settingsOpen = false;
      this.analysisEnabled = true;
      this.orientation = this.prefs.blackFirst ? "dark" : "light";
      this.underboardTab = targetTab;
      this.seedInitialDisplayState();
      this.renderShell();
      await this.startNewGame();
    } else {
      this.syncNavMenus();
      this.underboardTab = targetTab;
      this.syncUnderboardTabs();
    }

    if (tool === "opening") {
      this.openingPanelEl?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } else if (tool === "import") {
      this.ioTextarea?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      this.ioTextarea?.focus();
    }
  }

  private switchMode(nextMode: PlayMode): void {
    this.openNavMenu = null;
    this.navOpenedByHover = false;
    if (nextMode === this.mode) {
      this.syncNavMenus();
      if (nextMode === "online") {
        void this.refreshOnlineLobby();
      }
      return;
    }
    this.leaveOnlineRoom(false);
    this.clearResignConfirm(false);
    this.resetReviewState();
    this.cancelAnalysis();
    if (this.mode === "trainer") this.leaveTrainer();
    this.initialBootCancelled = true;
    this.mode = nextMode;
    this.settingsOpen = false;
    this.analysisEnabled =
      nextMode === "analysis" || (nextMode === "practice" && this.practiceLiveEval);
    if (nextMode === "ai") {
      this.orientation = this.humanColor;
    } else if (nextMode === "analysis" || nextMode === "local") {
      this.orientation = this.prefs.blackFirst ? "dark" : "light";
    }
    if (nextMode === "analysis") {
      this.activeToolItem = "analysis";
      this.underboardTab = "opening";
    }
    this.seedInitialDisplayState();
    this.renderShell();
    if (nextMode === "online") {
      void this.refreshOnlineLobby();
    } else if (nextMode === "home" || nextMode === "profile") {
      // Static pages: nothing to boot (no API request until the user opens quick pairing).
    } else if (nextMode === "basics") {
      void this.loadBasicsStep(this.activeBasicsLessonIdx, this.activeBasicsStepIdx);
    } else if (nextMode === "puzzles") {
      void this.loadPuzzle(this.activePuzzleIdx);
    } else if (nextMode === "trainer") {
      void this.enterTrainer();
    } else if (nextMode === "practice") {
      void this.loadPracticeDrill(this.activeModuleIdx, this.activeDrillIdx);
    } else {
      void this.startNewGame();
    }
  }

  private renderShell(): void {
    const t = this.t();
    const preservedIoValue = this.ioTextarea?.value ?? "";
    const boardLabelMap: Record<BoardTheme, string> = {
      wood: t.boardWood,
      brown: t.boardBrown,
      blue: t.boardBlue,
      green: t.boardGreen,
      walnut: t.boardWalnut,
      purple: t.boardPurple,
      grey: t.boardGrey,
    };
    const pieceLabelMap: Record<PieceSet, string> = {
      disc: t.pieceDisc,
      classic: t.pieceClassic,
      flat: t.pieceFlat,
      outline: t.pieceOutline,
    };
    const animLabelMap: Record<AnimationSpeed, string> = {
      off: t.animOff,
      fast: t.animFast,
      normal: t.animNormal,
      slow: t.animSlow,
    };

    const isToolMode = this.mode === "analysis";
    const navItem = (attr: string, icon: string, label: string, active: boolean) => `
          <button type="button" role="menuitem" class="nav-dropdown-item ${active ? "is-active" : ""}" ${attr}>
            ${icon}
            <span>${escapeHtml(label)}</span>
          </button>`;
    const navGroup = (
      group: NavMenuGroup,
      label: string,
      active: boolean,
      items: string[],
    ) => `
      <div class="nav-group ${this.openNavMenu === group ? "is-open" : ""}" data-nav-group="${group}">
        <button
          type="button"
          class="site-nav-btn ${active ? "is-active" : ""}"
          data-nav-trigger="${group}"
          aria-expanded="${this.openNavMenu === group}"
          aria-haspopup="true"
        >
          <span>${escapeHtml(label)}</span>
        </button>
        <div class="nav-dropdown" role="menu">${items.join("")}</div>
      </div>`;

    const navHtml = [
      navGroup(
        "play",
        t.navPlay,
        this.mode === "home" || this.mode === "ai" || this.mode === "online" || this.mode === "local",
        [
          navItem('data-nav-mode="home"', ICONS.home, t.modeHome, this.mode === "home"),
          navItem('data-nav-mode="ai"', ICONS.ai, t.modeAi, this.mode === "ai"),
          navItem('data-nav-mode="online"', ICONS.online, t.modeOnline, this.mode === "online"),
          navItem('data-nav-mode="local"', ICONS.local, t.modeLocal, this.mode === "local"),
        ],
      ),
      navGroup("puzzles", t.navPuzzles, this.mode === "trainer" || this.mode === "puzzles", [
        navItem('data-nav-mode="trainer"', ICONS.trainer, t.modeTrainer, this.mode === "trainer"),
        navItem('data-nav-mode="puzzles"', ICONS.puzzles, t.modePuzzles, this.mode === "puzzles"),
      ]),
      navGroup("learn", t.navLearn, this.mode === "basics" || this.mode === "practice", [
        navItem('data-nav-mode="basics"', ICONS.basics, t.modeBasics, this.mode === "basics"),
        navItem('data-nav-mode="practice"', ICONS.practice, t.modePractice, this.mode === "practice"),
      ]),
      navGroup("community", t.navCommunity, this.mode === "profile", [
        navItem('data-nav-mode="profile"', ICONS.user, t.modeProfile, this.mode === "profile"),
        navItem('data-nav-action="leaderboard"', ICONS.trophy, t.modeLeaderboard, false),
      ]),
      navGroup("tools", t.navTools, isToolMode, [
        navItem('data-nav-tool="analysis"', ICONS.analysis, t.toolAnalysisBoard, isToolMode && this.activeToolItem === "analysis"),
        navItem('data-nav-tool="opening"', ICONS.book, t.toolOpeningExplorer, isToolMode && this.activeToolItem === "opening"),
        navItem('data-nav-tool="import"', ICONS.import, t.toolImportGame, isToolMode && this.activeToolItem === "import"),
        navItem('data-nav-tool="review"', ICONS.review, t.reviewToolItem, this.reviewActive),
      ]),
    ].join("");

    const leftModeHtml = this.renderLeftModeHtml();
    const showEval = this.shouldShowEvalBar();
    const showOpeningTab = this.mode === "analysis";
    const activeUnderboard = showOpeningTab ? this.underboardTab : "fen";

    const headerHtml = `
      <header class="site-header">
        <div class="site-header-inner">
          <button type="button" class="site-brand" aria-label="${t.appTitle}" data-nav-mode="home">
            ${ICONS.logo}
            <span class="site-brand-title">Limakhos</span>
          </button>

          <nav class="site-nav" aria-label="Modes">
            ${navHtml}
          </nav>

          <div class="site-utils">
            <button type="button" class="user-chip" id="btn-user-chip" title="${t.onlineAccount}">
              ${ICONS.user}
              <span class="user-chip-name">${escapeHtml(this.authUser?.username ?? this.guestName)}</span>
              ${
                this.authUser
                  ? `<span class="user-chip-rating">${Math.round(this.authUser.rating)}</span>`
                  : ""
              }
            </button>

            <button type="button" class="icon-btn" id="btn-help" title="${escapeHtml(t.keyboardShortcuts)} (?)" aria-label="${escapeHtml(t.keyboardShortcuts)}">
              ${ICONS.keyboard}
            </button>

            <button type="button" class="locale-btn" id="btn-locale" title="Language">
              ${this.locale === "th" ? "EN" : "ไทย"}
            </button>

            <div class="settings-wrap" id="settings-wrap">
              <button
                type="button"
                class="icon-btn ${this.settingsOpen ? "is-active" : ""}"
                id="btn-settings"
                aria-expanded="${this.settingsOpen}"
                aria-haspopup="true"
                aria-label="${t.settings}"
                title="${t.settings}"
              >
                ${ICONS.settings}
              </button>

              <div class="settings-popover" id="settings-popover" ${this.settingsOpen ? "" : "hidden"}>
                <div>
                  <div class="settings-section-title">${t.uiTheme}</div>
                  <div class="segmented-group">
                    <button
                      type="button"
                      class="seg-btn ${this.prefs.uiTheme === "dark" ? "is-active" : ""}"
                      data-ui-theme="dark"
                    >
                      ${ICONS.moon}
                      <span>${t.themeDark}</span>
                    </button>
                    <button
                      type="button"
                      class="seg-btn ${this.prefs.uiTheme === "light" ? "is-active" : ""}"
                      data-ui-theme="light"
                    >
                      ${ICONS.sun}
                      <span>${t.themeLight}</span>
                    </button>
                  </div>
                </div>

                <div>
                  <div class="settings-section-title">${t.boardTheme}</div>
                  <div class="swatch-grid">
                    ${BOARD_THEMES.map(
                      (bt) => `
                        <button
                          type="button"
                          class="swatch-btn ${this.prefs.boardTheme === bt.id ? "is-active" : ""}"
                          data-board-theme="${bt.id}"
                        >
                          <span class="swatch-preview">
                            <span style="background:${bt.lightHex}"></span>
                            <span style="background:${bt.darkHex}"></span>
                            <span style="background:${bt.darkHex}"></span>
                            <span style="background:${bt.lightHex}"></span>
                          </span>
                          <span>${escapeHtml(boardLabelMap[bt.id])}</span>
                        </button>
                      `,
                    ).join("")}
                  </div>
                </div>

                <div>
                  <div class="settings-section-title">${t.pieceSetTitle}</div>
                  <div class="swatch-grid is-pieces">
                    ${PIECE_SETS.map(
                      (ps) => `
                        <button
                          type="button"
                          class="swatch-btn ${this.prefs.pieceSet === ps ? "is-active" : ""}"
                          data-piece-set="${ps}"
                        >
                          <span class="piece-preview">
                            ${previewPieceSvg("light", "man", ps)}
                            ${previewPieceSvg("dark", "king", ps)}
                          </span>
                          <span>${escapeHtml(pieceLabelMap[ps])}</span>
                        </button>
                      `,
                    ).join("")}
                  </div>
                </div>

                <div>
                  <div class="settings-section-title">${t.animationLabel}</div>
                  <div class="segmented-group" id="anim-group">
                    ${ANIMATION_SPEEDS.map(
                      (sp) => `
                        <button type="button" class="seg-btn ${this.prefs.animation === sp ? "is-active" : ""}" data-anim="${sp}">
                          ${escapeHtml(animLabelMap[sp])}
                        </button>
                      `,
                    ).join("")}
                  </div>
                </div>

                <div>
                  <div class="settings-section-title">${t.boardOptions}</div>
                  <div class="theme-toggle-row">
                    <span>${t.soundToggle}</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked="${this.prefs.sound}"
                      class="li-switch ${this.prefs.sound ? "is-on" : ""}"
                      id="btn-sound"
                    ></button>
                  </div>
                  <div class="theme-toggle-row">
                    <span>${t.highlightLastToggle}</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked="${this.prefs.highlightLastMove}"
                      class="li-switch ${this.prefs.highlightLastMove ? "is-on" : ""}"
                      id="btn-highlight"
                    ></button>
                  </div>
                  <div class="theme-toggle-row">
                    <span>${t.legalMovesToggle}</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked="${this.prefs.showLegalMoves}"
                      class="li-switch ${this.prefs.showLegalMoves ? "is-on" : ""}"
                      id="btn-legal"
                    ></button>
                  </div>
                  <div class="theme-toggle-row">
                    <span>${t.premoveToggle}</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked="${this.prefs.premove}"
                      class="li-switch ${this.prefs.premove ? "is-on" : ""}"
                      id="btn-premove"
                    ></button>
                  </div>
                  <div class="theme-toggle-row">
                    <span>${t.numbersToggle}</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked="${this.showNumbers}"
                      class="li-switch ${this.showNumbers ? "is-on" : ""}"
                      id="btn-nums"
                    ></button>
                  </div>
                  <div class="theme-toggle-row">
                    <span>${t.edgeNumbersToggle}</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked="${this.prefs.edgeNumbers}"
                      class="li-switch ${this.prefs.edgeNumbers ? "is-on" : ""}"
                      id="btn-edge-nums"
                    ></button>
                  </div>
                  <div class="theme-toggle-row">
                    <span>${t.mainDiagToggle}</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked="${this.showMainDiagonal}"
                      class="li-switch ${this.showMainDiagonal ? "is-on" : ""}"
                      id="btn-diag"
                    ></button>
                  </div>
                  <div class="theme-toggle-row">
                    <span>${t.blackFirstToggle}</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked="${this.prefs.blackFirst}"
                      class="li-switch ${this.prefs.blackFirst ? "is-on" : ""}"
                      id="btn-black-first"
                    ></button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </header>`;

    const boardMainHtml = `
      <main class="lichess-main mode-${this.mode}">
        <aside class="col-left">
          <div class="li-box">
            <div class="li-box-header">
              <h2 class="li-box-title">${this.modeIcon(this.mode)} <span>${this.modeTitle(this.mode)}</span></h2>
              <span class="li-badge">TCA 2025</span>
            </div>
            <div class="li-box-body">
              <div id="status-box"></div>
            </div>
          </div>
          ${leftModeHtml}
        </aside>

        <section class="col-center">
          <div class="board-area">
            <div class="board-stage ${showEval ? "" : "no-eval"}" id="board-stage">
              <div class="eval-bar" title="${escapeHtml(t.evalBarLabel)}">
                <span class="eval-bar-label is-top" id="eval-top">0.0</span>
                <div class="eval-bar-fill" id="eval-fill" style="height: 50%"></div>
                <span class="eval-bar-label is-bottom" id="eval-bottom"></span>
              </div>
              <div id="board-mount"></div>
            </div>
          </div>

          <div class="underboard li-box">
            <div class="li-tabs" role="tablist">
              ${
                showOpeningTab
                  ? `<button
                      type="button"
                      role="tab"
                      aria-selected="${activeUnderboard === "opening"}"
                      class="li-tab ${activeUnderboard === "opening" ? "is-active" : ""}"
                      data-underboard-tab="opening"
                    >
                      ${ICONS.book}
                      <span>${t.tabOpening}</span>
                    </button>`
                  : ""
              }
              <button
                type="button"
                role="tab"
                aria-selected="${activeUnderboard === "fen"}"
                class="li-tab ${activeUnderboard === "fen" ? "is-active" : ""}"
                data-underboard-tab="fen"
              >
                ${ICONS.code}
                <span>${t.tabFenPdn}</span>
              </button>
              <span class="toast-msg" id="toast-msg">${escapeHtml(this.toastMessage)}</span>
            </div>
            <div class="li-box-body">
              ${
                showOpeningTab
                  ? `<div id="opening-card" ${activeUnderboard === "opening" ? "" : "hidden"}></div>`
                  : ""
              }
              <div id="fen-panel" ${activeUnderboard === "fen" ? "" : "hidden"}>
                <div class="io-box">
                  <textarea
                    id="io-text"
                    class="li-textarea"
                    placeholder="W:W1,2,3,4,5,6,7,8:B25,26,27,28,29,30,31,32  or  PDN..."
                  >${escapeHtml(preservedIoValue)}</textarea>
                  <div class="io-actions">
                    <button type="button" class="li-btn is-sm" id="btn-copy-fen">${ICONS.copy} <span>${t.copyFen}</span></button>
                    <button type="button" class="li-btn is-sm" id="btn-load-fen" ${this.mode === "online" ? "disabled" : ""}>${t.loadFen}</button>
                    <button type="button" class="li-btn is-sm" id="btn-copy-pdn">${ICONS.copy} <span>${t.exportPdn}</span></button>
                    <button type="button" class="li-btn is-sm" id="btn-copy-link">${ICONS.link} <span>${t.copyLink}</span></button>
                    <button type="button" class="li-btn is-sm" id="btn-export-png">${ICONS.image} <span>${t.exportPng}</span></button>
                    <button type="button" class="li-btn is-sm" id="btn-export-gif">${ICONS.film} <span>${t.exportGif}</span></button>
                    <button type="button" class="li-btn is-sm" id="btn-import-pdn" ${this.mode === "online" ? "disabled" : ""}>${t.importPdn}</button>
                    <button type="button" class="li-btn is-sm is-primary" id="btn-review-pdn" ${this.mode === "online" ? "disabled" : ""}>${ICONS.review} <span>${t.reviewPdnButton}</span></button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <aside class="col-right tools-panel">
          <div id="top-player" class="player-strip is-top"></div>

          <div class="li-box tools-box">
            <div id="review-card" class="review-box" hidden></div>
            <div id="analysis-card" class="engine-box"></div>
            <div id="moves-card"></div>

            <div class="replay-bar">
              <button type="button" id="nav-start" title="Home" aria-label="First move" ${this.cursor === 0 ? "disabled" : ""}>${ICONS.first}</button>
              <button type="button" id="nav-prev" title="←" aria-label="Previous move" ${this.cursor === 0 ? "disabled" : ""}>${ICONS.prev}</button>
              <button type="button" id="nav-next" title="→" aria-label="Next move" ${this.cursor >= this.timeline.length - 1 ? "disabled" : ""}>${ICONS.next}</button>
              <button type="button" id="nav-end" title="End" aria-label="Latest move" ${this.cursor >= this.timeline.length - 1 ? "disabled" : ""}>${ICONS.last}</button>
              <button type="button" id="btn-flip" title="${escapeHtml(t.flipBoard)} (F)" aria-label="${escapeHtml(t.flipBoard)}">${ICONS.flip}</button>
            </div>

            <div class="postgame-bar" id="postgame-bar" hidden></div>
            <div class="action-bar">
              ${
                this.mode === "online" && this.onlineRoomId
                  ? `<button type="button" class="li-action-btn is-leave" id="btn-leave-room">${ICONS.leave}<span>${escapeHtml(t.leaveRoom)}</span></button>`
                  : `<button type="button" class="li-action-btn is-new" id="btn-new">${ICONS.newGame}<span>${escapeHtml(t.newGame)}</span></button>`
              }
              <button type="button" class="li-action-btn is-undo" id="btn-undo" ${
                this.canUndoNow() ? "" : "disabled"
              }>${ICONS.undo}<span>${escapeHtml(t.undo)}</span></button>
              <button type="button" class="li-action-btn is-resign" id="btn-resign" ${
                this.canResignNow() ? "" : "disabled"
              }>${ICONS.resign}<span>${escapeHtml(t.resign)}</span></button>
            </div>
          </div>

          <div id="bottom-player" class="player-strip is-bottom"></div>
        </aside>
      </main>
    `;

    this.root.innerHTML = headerHtml + this.pageMainHtml(boardMainHtml);

    this.settingsWrapEl = this.root.querySelector("#settings-wrap");
    this.settingsPopoverEl = this.root.querySelector("#settings-popover");
    this.settingsBtnEl = this.root.querySelector("#btn-settings");
    this.userChipEl = this.root.querySelector("#btn-user-chip");
    this.boardStageEl = this.root.querySelector("#board-stage")!;
    this.boardMount = this.root.querySelector("#board-mount")!;
    this.evalFill = this.root.querySelector("#eval-fill")!;
    this.evalTopLabel = this.root.querySelector("#eval-top")!;
    this.evalBottomLabel = this.root.querySelector("#eval-bottom")!;
    this.topPlayerEl = this.root.querySelector("#top-player")!;
    this.bottomPlayerEl = this.root.querySelector("#bottom-player")!;
    this.statusEl = this.root.querySelector("#status-box")!;
    this.onlinePanelEl = this.root.querySelector("#online-panel");
    this.studyPanelEl = this.root.querySelector("#study-panel");
    this.analysisPanelEl = this.root.querySelector("#analysis-card")!;
    this.reviewPanelEl = this.root.querySelector("#review-card")!;
    this.openingPanelEl = this.root.querySelector("#opening-card");
    this.fenPanelEl = this.root.querySelector("#fen-panel")!;
    this.movesPanelEl = this.root.querySelector("#moves-card")!;
    this.ioTextarea = this.root.querySelector("#io-text")!;
    this.toastEl = this.root.querySelector("#toast-msg")!;

    if (this.mode === "home" || this.mode === "profile") {
      this.mountPageMode();
      this.bindControls();
      return;
    }

    if (this.board) this.board.destroy();
    this.board = new MakhosBoard(
      this.boardMount,
      {
        pieces: this.currentSnapshot?.pieces ?? this.displayPosition.pieces,
        legalMoves: this.currentSnapshot?.legal_moves ?? [],
        hasCapture: this.currentSnapshot?.has_capture ?? false,
        orientation: this.orientation,
        showNumbers: this.showNumbers,
        showMainDiagonal: this.showMainDiagonal,
        interactive: this.canHumanMoveNow(),
        lastMove: this.timeline[this.cursor]?.lastMove ?? null,
        arrows: this.computeBoardArrows(),
        badge: this.computeReviewBadge(),
        ...this.boardViewPrefs(),
      },
      (mv) => void this.handleUserMove(mv),
    );
    this.board.setPremoveHandler((pm) => this.setPremove(pm));
    this.boardMount.addEventListener(
      "pointerdown",
      () => {
        if (this.currentSnapshot === null && !this.initialBootCancelled && this.mode !== "online") {
          void this.bootstrapActiveMode();
        }
      },
      { once: true },
    );

    this.bindControls();
    this.refreshPanels();
  }

  /** Home lobby and profile are static pages: no board shell, no engine. */
  private isPageMode(): boolean {
    return this.mode === "home" || this.mode === "profile";
  }

  private pageMainHtml(boardMainHtml: string): string {
    if (this.mode === "home") {
      const progress = this.studyProgress;
      const lessonsTotal = BASICS_LESSONS.reduce((n, l) => n + l.steps.length, 0);
      const lessonsDone = BASICS_LESSONS.reduce(
        (n, l) => n + l.steps.filter((st) => progress.completedBasics.includes(st.id)).length,
        0,
      );
      return renderHomeHtml(
        {
          t: this.t(),
          tab: this.homeTab,
          onlineStatus: this.homeOnline,
          level: this.homeLevel,
          side: this.homeSide,
          puzzleRating: this.trainerProfile.rating,
          puzzlesPlayed: this.trainerProfile.played,
          lessonsDone,
          lessonsTotal,
          localRating: this.gameHistory.rating,
          recent: [...this.gameHistory.games].reverse().slice(0, 5),
          escape: escapeHtml,
        },
        this.locale,
      );
    }
    if (this.mode === "profile") {
      // Puzzle rating over time, rebuilt backwards from the current rating and the stored deltas.
      const puzzleSeries: Array<{ ts: number; rating: number }> = [];
      let rating = this.trainerProfile.rating;
      const rated = this.trainerProfile.history.filter((h) => h.delta !== 0);
      for (let i = rated.length - 1; i >= 0; i--) {
        puzzleSeries.unshift({ ts: rated[i].ts, rating });
        rating -= rated[i].delta;
      }
      if (rated.length > 0) puzzleSeries.unshift({ ts: rated[0].ts - 1, rating });
      return renderProfileHtml({
        t: this.t(),
        locale: this.locale,
        history: this.gameHistory,
        ratingSeries: ratingSeries(this.gameHistory),
        puzzleRating: this.trainerProfile.rating,
        puzzlesPlayed: this.trainerProfile.played,
        puzzleSeries,
        puzzleThemes: this.trainerProfile.themes,
        puzzleActivity: this.trainerProfile.activity,
        themeLabel: (id) => (PUZZLE_LABELS[this.locale].themes as Record<string, string>)[id] ?? id,
        clearConfirming: this.profileClearConfirming,
        escape: escapeHtml,
      });
    }
    return boardMainHtml;
  }

  /** Home and profile show no board, but the app expects one: keep a detached one. */
  private mountPageMode(): void {
    if (this.board) this.board.destroy();
    const mount = document.createElement("div");
    this.lastShown = null;
    this.board = new MakhosBoard(
      mount,
      {
        pieces: parseFenForDisplay(WHITE_FIRST_START_FEN).pieces,
        legalMoves: [],
        hasCapture: false,
        orientation: "light",
        showNumbers: false,
        showMainDiagonal: this.showMainDiagonal,
        interactive: false,
        lastMove: null,
        arrows: [],
        badge: null,
        ...this.boardViewPrefs(),
      },
      () => undefined,
    );
  }

  /**
   * Probe the game server so the quick-pairing tab can say whether it is available. Only runs when
   * the user opens that tab (one Worker request, remembered while it succeeds), never on plain
   * home page load: every API request counts against the Workers free-tier quota.
   */
  private async checkHomeOnline(): Promise<void> {
    if (this.homeOnline === "checking" || this.homeOnline === "online") return;
    this.homeOnline = "checking";
    if (this.mode === "home") this.renderShell();
    try {
      await this.online.health();
      this.homeOnline = "online";
    } catch {
      this.homeOnline = "offline";
    }
    if (this.mode === "home") this.renderShell();
  }

  private bindPageControls(): void {
    this.root.querySelectorAll<HTMLButtonElement>("[data-home-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.homeTab as HomeTab;
        this.setHomeTab(tab);
      });
    });
    this.root.querySelector("[data-home-tab-cta]")?.addEventListener("click", () => {
      this.setHomeTab("computer");
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-home-side]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.homeSide = btn.dataset.homeSide as HomeSide;
        this.renderShell();
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-home-level]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const level = Number(btn.dataset.homeLevel);
        if (Number.isFinite(level)) {
          this.homeLevel = level;
          this.renderShell();
        }
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-home-tc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tcId = btn.dataset.homeTc;
        if (!tcId) return;
        if (this.homeTab === "pairing") {
          void this.startQuickPairing(tcId);
        } else {
          this.startComputerGame(tcId);
        }
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-home-create]").forEach((btn) => {
      btn.addEventListener("click", () => this.openCreateGameDialog("home"));
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-analyze-game]").forEach((btn) => {
      btn.addEventListener("click", () => {
        void this.analyzeStoredGame(btn.dataset.analyzeGame ?? "");
      });
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-delete-game]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.gameHistory = removeGame(this.gameHistory, btn.dataset.deleteGame ?? "");
        saveHistory(this.gameHistory);
        this.renderShell();
      });
    });
    this.root.querySelector("#btn-clear-history")?.addEventListener("click", () => {
      if (!this.profileClearConfirming) {
        this.profileClearConfirming = true;
        this.renderShell();
        window.setTimeout(() => {
          if (this.profileClearConfirming) {
            this.profileClearConfirming = false;
            if (this.mode === "profile") this.renderShell();
          }
        }, 3500);
        return;
      }
      this.profileClearConfirming = false;
      this.gameHistory = defaultHistory();
      saveHistory(this.gameHistory);
      this.renderShell();
    });
  }

  private setHomeTab(tab: HomeTab): void {
    if (tab !== "pairing" && tab !== "computer") return;
    this.homeTab = tab;
    try {
      localStorage.setItem(LS_HOME_TAB_KEY, tab);
    } catch {
      // Remembering the tab is optional.
    }
    this.renderShell();
    if (tab === "pairing") void this.checkHomeOnline();
  }

  /** Open the lichess-style "Create a game" dialog. */
  private openCreateGameDialog(origin: "home" | "game"): void {
    this.closeCreateGameDialog();
    this.createGameOrigin = origin;
    if (origin === "game" && this.mode === "ai") {
      this.createGame.opponent = "ai";
    }
    // Start from what is currently being played.
    if (origin === "game") {
      const tc = this.activeTimeControl();
      this.createGame = {
        ...this.createGame,
        opponent: this.mode === "local" ? "local" : "ai",
        minutes: tc.initialMs / 60_000,
        increment: tc.incrementMs / 1000,
        level: this.aiLevel,
        side: this.humanColor,
      };
    } else {
      this.createGame = { ...this.createGame, level: this.homeLevel };
    }
    const t = this.t();
    const el = document.createElement("div");
    el.className = "kbd-overlay cg-overlay";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", t.cgTitle);
    el.innerHTML = `
      <div class="kbd-dialog cg-dialog li-box">
        <div class="li-box-header">
          <h2 class="li-box-title">${ICONS.clock} <span>${escapeHtml(t.cgTitle)}</span></h2>
          <button type="button" class="icon-btn" id="cg-close" aria-label="${escapeHtml(t.closeLabel)}">×</button>
        </div>
        <div class="li-box-body cg-body" id="cg-body"></div>
      </div>
    `;
    el.addEventListener("click", (ev) => {
      if (ev.target === el || (ev.target instanceof Element && ev.target.closest("#cg-close"))) {
        this.closeCreateGameDialog();
      }
    });
    document.body.appendChild(el);
    this.createGameEl = el;
    this.renderCreateGameBody();
  }

  private closeCreateGameDialog(): void {
    this.createGameEl?.remove();
    this.createGameEl = null;
  }

  private renderCreateGameBody(): void {
    const body = this.createGameEl?.querySelector<HTMLElement>("#cg-body");
    if (!body) return;
    const t = this.t();
    body.innerHTML = renderCreateGameHtml({
      t,
      settings: this.createGame,
      origin: this.createGameOrigin,
      escape: escapeHtml,
    });
    const refreshLabels = () => {
      const m = body.querySelector<HTMLElement>("#cg-minutes-val");
      const i = body.querySelector<HTMLElement>("#cg-increment-val");
      const sum = body.querySelector<HTMLElement>("#cg-summary");
      if (m) m.textContent = minutesValueText(this.createGame.minutes);
      if (i) i.textContent = String(this.createGame.increment);
      if (sum) sum.textContent = summaryText(t, this.createGame);
    };
    body.querySelector<HTMLInputElement>("#cg-minutes")?.addEventListener("input", (ev) => {
      const idx = Number((ev.target as HTMLInputElement).value);
      this.createGame.minutes = MINUTE_STEPS[idx] ?? 0;
      refreshLabels();
    });
    body.querySelector<HTMLInputElement>("#cg-increment")?.addEventListener("input", (ev) => {
      const idx = Number((ev.target as HTMLInputElement).value);
      this.createGame.increment = INCREMENT_STEPS[idx] ?? 0;
      refreshLabels();
    });
    body.querySelectorAll<HTMLButtonElement>("[data-cg-opponent]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.createGame.opponent = btn.dataset.cgOpponent === "local" ? "local" : "ai";
        this.renderCreateGameBody();
      });
    });
    body.querySelectorAll<HTMLButtonElement>("[data-cg-level]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.createGame.level = Number(btn.dataset.cgLevel) || this.createGame.level;
        this.renderCreateGameBody();
      });
    });
    body.querySelectorAll<HTMLButtonElement>("[data-cg-side]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const side = btn.dataset.cgSide;
        if (side === "light" || side === "dark" || side === "random") {
          this.createGame.side = side;
          this.renderCreateGameBody();
        }
      });
    });
    body.querySelector("#cg-create")?.addEventListener("click", () => this.confirmCreateGame());
  }

  private confirmCreateGame(): void {
    const settings = { ...this.createGame };
    saveCreateGame(settings);
    this.closeCreateGameDialog();
    const tc = makeTimeControl(settings.minutes, settings.increment);
    this.timeControlId = tc.id;
    if (settings.opponent === "local") {
      this.prepareNewGameMode("local");
      return;
    }
    const side: Color =
      settings.side === "random" ? (Math.random() < 0.5 ? "light" : "dark") : settings.side;
    this.aiLevel = settings.level;
    this.homeLevel = settings.level;
    this.humanColor = side;
    this.orientation = side;
    this.prepareNewGameMode("ai");
  }

  /** Enter `mode` (starting a fresh game) or restart the game when already in it. */
  private prepareNewGameMode(mode: "ai" | "local"): void {
    if (this.mode === mode) {
      if (this.mode === "ai") this.orientation = this.humanColor;
      this.renderShell();
      void this.startNewGame();
    } else {
      this.switchMode(mode);
    }
  }

  /** Rematch against the same opponent (colours swap against the computer). */
  private rematch(): void {
    if (this.mode === "ai") {
      this.humanColor = this.humanColor === "light" ? "dark" : "light";
      this.orientation = this.humanColor;
      this.renderShell();
    }
    void this.startNewGame();
  }

  private newOpponent(): void {
    if (this.mode === "online") {
      const tc = this.onlineTimeControl;
      this.leaveOnlineRoom(false);
      void this.startOnlineRoom("matchmake", tc);
      return;
    }
    this.openCreateGameDialog("game");
  }

  private startComputerGame(tcId: string): void {
    const side: Color =
      this.homeSide === "random" ? (Math.random() < 0.5 ? "light" : "dark") : this.homeSide;
    this.timeControlId = tcId;
    this.aiLevel = this.homeLevel;
    this.humanColor = side;
    this.switchMode("ai");
  }

  private async startQuickPairing(tcId: string): Promise<void> {
    this.onlineTimeControl = tcId;
    this.switchMode("online");
    await this.startOnlineRoom("matchmake", tcId);
  }

  /** Load a stored game into the analysis board. */
  private async analyzeStoredGame(id: string): Promise<void> {
    const game = this.gameHistory.games.find((g) => g.id === id);
    if (!game) return;
    this.openNavMenu = null;
    const ok = await this.importPdnText(game.pdn, true);
    if (!ok) this.showToast(this.t().profileNoGames);
  }

  /** Write a just-finished vs-computer / two-player game to the local history. */
  private async recordFinishedGame(): Promise<void> {
    if (this.gameRecorded) return;
    if (this.mode !== "ai" && this.mode !== "local") return;
    const outcome = this.effectiveOutcome();
    if (outcome.type === "ongoing" || this.timeline.length < 2) return;
    this.gameRecorded = true;
    const mode = this.mode;
    const t = this.t();
    try {
      const moves = this.timeline.slice(1).map((e) => e.notation ?? "").filter(Boolean);
      const pdn = await this.engine.exportPdn({
        initialFen: this.timeline[0]?.fen,
        moves,
        event: "Limakhos Local Session",
        lightPlayer: mode === "ai" && this.humanColor === "dark" ? `AI L${this.aiLevel}` : "Light",
        darkPlayer: mode === "ai" && this.humanColor === "light" ? `AI L${this.aiLevel}` : "Dark",
      });
      const { history, record } = recordGame(this.gameHistory, {
        mode,
        aiLevel: mode === "ai" ? this.aiLevel : null,
        humanColor: mode === "ai" ? this.humanColor : null,
        timeControl: this.timeControlId,
        winner: outcome.type === "win" ? outcome.winner : null,
        reason: outcome.type === "win" ? outcome.reason : outcome.reason,
        plies: moves.length,
        pdn,
        rated: !this.gameCustomStart,
      });
      this.gameHistory = history;
      saveHistory(history);
      if (record.ratingBefore !== null && record.ratingAfter !== null) {
        const delta = record.ratingAfter - record.ratingBefore;
        this.showToast(`${t.profileRating}: ${record.ratingAfter} (${delta >= 0 ? "+" : ""}${delta})`);
      }
    } catch {
      // The game simply is not stored; nothing else depends on it.
    }
  }

  private renderLeftModeHtml(): string {
    const t = this.t();

    if (this.mode === "ai" || this.mode === "local") {
      return `
        <div class="li-box">
          <div class="li-box-header">
            <h2 class="li-box-title">${t.settings}</h2>
          </div>
          <div class="li-box-body" style="display:flex;flex-direction:column;gap:10px;">
            ${
              this.mode === "ai"
                ? `
                  <div class="field">
                    <span class="field-label">${t.playAs}</span>
                    <div class="segmented-group" id="ai-side-group">
                      <button type="button" class="seg-btn ${this.humanColor === "light" ? "is-active" : ""}" data-side="light">
                        <span class="color-dot is-light"></span>
                        <span>${t.lightShort}</span>
                      </button>
                      <button type="button" class="seg-btn ${this.humanColor === "dark" ? "is-active" : ""}" data-side="dark">
                        <span class="color-dot is-dark"></span>
                        <span>${t.darkShort}</span>
                      </button>
                    </div>
                  </div>
                  <div class="field">
                    <span class="field-label">${t.aiLevel}</span>
                    <div class="level-grid" id="ai-level-grid">
                      ${[1, 2, 3, 4, 5, 6, 7, 8]
                        .map(
                          (lvl) => `
                            <button type="button" class="level-btn ${this.aiLevel === lvl ? "is-active" : ""}" data-level="${lvl}">
                              ${lvl}
                            </button>
                          `,
                        )
                        .join("")}
                    </div>
                  </div>
                `
                : ""
            }
            <div class="field">
              <span class="field-label">${t.firstMover}</span>
              <div class="segmented-group" id="first-mover-group">
                <button type="button" class="seg-btn ${!this.prefs.blackFirst ? "is-active" : ""}" data-first-mover="light">
                  <span class="color-dot is-light"></span>
                  <span>${t.lightShort}</span>
                </button>
                <button type="button" class="seg-btn ${this.prefs.blackFirst ? "is-active" : ""}" data-first-mover="dark">
                  <span class="color-dot is-dark"></span>
                  <span>${t.darkShort}</span>
                </button>
              </div>
            </div>
            <div class="field">
              <span class="field-label">${t.timeControl}</span>
              <div class="segmented-group" id="tc-group">
                ${(TIME_CONTROLS.some((c) => c.id === this.timeControlId)
                  ? TIME_CONTROLS
                  : [...TIME_CONTROLS, this.activeTimeControl()]
                ).map(
                  (tc) => `
                    <button type="button" class="seg-btn ${this.timeControlId === tc.id ? "is-active" : ""}" data-tc="${tc.id}">
                      ${escapeHtml(tc.label)}
                    </button>
                  `,
                ).join("")}
                <button type="button" class="seg-btn ${
                  TIME_CONTROLS.some((c) => c.id === this.timeControlId) ? "" : "is-custom"
                }" data-tc-custom title="${escapeHtml(t.customTimeControl)}">${escapeHtml(t.homeCustom)}</button>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    if (
      this.mode === "basics" ||
      this.mode === "puzzles" ||
      this.mode === "practice" ||
      this.mode === "trainer"
    ) {
      return `<div id="study-panel" class="online-stack"></div>`;
    }

    if (this.mode === "online") {
      return `<div id="online-panel" class="online-stack"></div>`;
    }

    // analysis mode: compact info/tips box
    return `
      <div class="li-box">
        <div class="li-box-header">
          <h2 class="li-box-title">${ICONS.spark} <span>${t.subtitle}</span></h2>
        </div>
        <div class="li-box-body" style="display:flex;flex-direction:column;gap:6px;font-size:0.78rem;color:var(--text-muted);">
          <div>${escapeHtml(t.rightClickHint)}</div>
          <div>${escapeHtml(t.shortcutsHint)}</div>
        </div>
      </div>
    `;
  }

  private syncSettingsPopover(): void {
    if (this.settingsPopoverEl) {
      this.settingsPopoverEl.hidden = !this.settingsOpen;
    }
    if (this.settingsBtnEl) {
      this.settingsBtnEl.classList.toggle("is-active", this.settingsOpen);
      this.settingsBtnEl.setAttribute("aria-expanded", String(this.settingsOpen));
    }
    this.root.querySelectorAll<HTMLButtonElement>("[data-ui-theme]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.uiTheme === this.prefs.uiTheme);
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-board-theme]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.boardTheme === this.prefs.boardTheme);
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-piece-set]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.pieceSet === this.prefs.pieceSet);
    });
    this.root.querySelectorAll<HTMLButtonElement>("[data-anim]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.anim === this.prefs.animation);
    });
    const switches: Array<[string, boolean]> = [
      ["#btn-sound", this.prefs.sound],
      ["#btn-highlight", this.prefs.highlightLastMove],
      ["#btn-legal", this.prefs.showLegalMoves],
      ["#btn-premove", this.prefs.premove],
      ["#btn-edge-nums", this.prefs.edgeNumbers],
    ];
    for (const [sel, on] of switches) {
      const el = this.root.querySelector<HTMLButtonElement>(sel);
      if (el) {
        el.classList.toggle("is-on", on);
        el.setAttribute("aria-checked", String(on));
      }
    }
    const numsBtn = this.root.querySelector<HTMLButtonElement>("#btn-nums");
    if (numsBtn) {
      numsBtn.classList.toggle("is-on", this.showNumbers);
      numsBtn.setAttribute("aria-checked", String(this.showNumbers));
    }
    const diagBtn = this.root.querySelector<HTMLButtonElement>("#btn-diag");
    if (diagBtn) {
      diagBtn.classList.toggle("is-on", this.showMainDiagonal);
      diagBtn.setAttribute("aria-checked", String(this.showMainDiagonal));
    }
    const blackFirstBtn = this.root.querySelector<HTMLButtonElement>("#btn-black-first");
    if (blackFirstBtn) {
      blackFirstBtn.classList.toggle("is-on", this.prefs.blackFirst);
      blackFirstBtn.setAttribute("aria-checked", String(this.prefs.blackFirst));
    }
    this.root.querySelectorAll<HTMLButtonElement>("[data-first-mover]").forEach((btn) => {
      const wantDark = btn.dataset.firstMover === "dark";
      btn.classList.toggle("is-active", wantDark === this.prefs.blackFirst);
    });
  }

  private setBlackFirst(enabled: boolean): void {
    this.updatePrefs({ blackFirst: enabled });
    this.syncSettingsPopover();
    if (this.mode === "analysis" || this.mode === "local") {
      this.orientation = enabled ? "dark" : "light";
    }
    if (this.mode === "analysis" || this.mode === "ai" || this.mode === "local") {
      void this.startNewGame();
    }
  }

  private renderUserChip(): void {
    if (!this.userChipEl) return;
    this.userChipEl.innerHTML = `
      ${ICONS.user}
      <span class="user-chip-name">${escapeHtml(this.authUser?.username ?? this.guestName)}</span>
      ${
        this.authUser
          ? `<span class="user-chip-rating">${Math.round(this.authUser.rating)}</span>`
          : ""
      }
    `;
  }

  private syncUnderboardTabs(): void {
    const showOpening = this.mode === "analysis";
    const activeTab = showOpening ? this.underboardTab : "fen";
    this.root.querySelectorAll<HTMLButtonElement>("[data-underboard-tab]").forEach((btn) => {
      const isActive = btn.dataset.underboardTab === activeTab;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-selected", String(isActive));
    });
    if (this.openingPanelEl) {
      this.openingPanelEl.hidden = !(showOpening && activeTab === "opening");
    }
    if (this.fenPanelEl) {
      this.fenPanelEl.hidden = showOpening && activeTab === "opening";
    }
  }

  private bindControls(): void {
    this.root.querySelectorAll<HTMLElement>("[data-nav-group]").forEach((groupEl) => {
      const groupId = groupEl.dataset.navGroup as NavMenuGroup;
      groupEl.addEventListener("pointerenter", (ev) => {
        if (ev.pointerType !== "mouse") return;
        if (this.settingsOpen) {
          this.settingsOpen = false;
          this.syncSettingsPopover();
        }
        this.openNavMenu = groupId;
        this.navOpenedByHover = true;
        this.syncNavMenus();
      });
      groupEl.addEventListener("pointerleave", (ev) => {
        if (ev.pointerType !== "mouse") return;
        if (this.openNavMenu === groupId) {
          this.openNavMenu = null;
          this.navOpenedByHover = false;
          this.syncNavMenus();
        }
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-nav-trigger]").forEach((btn) => {
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        const groupId = btn.dataset.navTrigger as NavMenuGroup;
        if (this.settingsOpen) {
          this.settingsOpen = false;
          this.syncSettingsPopover();
        }
        if (this.openNavMenu === groupId) {
          if (this.navOpenedByHover) {
            this.navOpenedByHover = false;
          } else {
            this.openNavMenu = null;
          }
        } else {
          this.openNavMenu = groupId;
          this.navOpenedByHover = false;
        }
        this.syncNavMenus();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-nav-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextMode = btn.dataset.navMode as PlayMode;
        this.switchMode(nextMode);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-nav-tool]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tool = btn.dataset.navTool as ToolMenuItem;
        void this.selectToolItem(tool);
      });
    });

    this.root.querySelector('[data-nav-action="leaderboard"]')?.addEventListener("click", () => {
      this.onlineSubTab = "leaderboard";
      this.switchMode("online");
      this.renderOnlinePanel();
    });

    this.bindPageControls();

    this.userChipEl?.addEventListener("click", () => {
      this.switchMode("online");
    });

    this.root.querySelector("#btn-help")?.addEventListener("click", () => this.toggleHelp());

    this.root.querySelector("#btn-locale")?.addEventListener("click", () => {
      const nextLocale: Locale = this.locale === "th" ? "en" : "th";
      this.updatePrefs({ locale: nextLocale });
      this.renderShell();
    });

    this.settingsBtnEl?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (this.openNavMenu !== null) {
        this.openNavMenu = null;
        this.navOpenedByHover = false;
        this.syncNavMenus();
      }
      this.settingsOpen = !this.settingsOpen;
      this.syncSettingsPopover();
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-ui-theme]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const uiTheme = btn.dataset.uiTheme as UiTheme;
        if (uiTheme !== "dark" && uiTheme !== "light") return;
        this.updatePrefs({ uiTheme });
        this.syncSettingsPopover();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-board-theme]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const boardTheme = btn.dataset.boardTheme as BoardTheme;
        this.updatePrefs({ boardTheme });
        this.syncSettingsPopover();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-piece-set]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pieceSet = btn.dataset.pieceSet as PieceSet;
        if (!PIECE_SETS.includes(pieceSet)) return;
        this.updatePrefs({ pieceSet });
        this.syncSettingsPopover();
        this.syncBoard();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-anim]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const animation = btn.dataset.anim as AnimationSpeed;
        if (!ANIMATION_SPEEDS.includes(animation)) return;
        this.updatePrefs({ animation });
        this.syncSettingsPopover();
      });
    });

    this.root.querySelector("#btn-sound")?.addEventListener("click", () => {
      this.updatePrefs({ sound: !this.prefs.sound });
      this.syncSettingsPopover();
      if (this.prefs.sound) {
        unlockAudio();
        playSound("move");
      }
    });

    this.root.querySelector("#btn-highlight")?.addEventListener("click", () => {
      this.updatePrefs({ highlightLastMove: !this.prefs.highlightLastMove });
      this.syncSettingsPopover();
      this.syncBoard();
    });

    this.root.querySelector("#btn-legal")?.addEventListener("click", () => {
      this.updatePrefs({ showLegalMoves: !this.prefs.showLegalMoves });
      this.syncSettingsPopover();
      this.syncBoard();
    });

    this.root.querySelector("#btn-premove")?.addEventListener("click", () => {
      this.updatePrefs({ premove: !this.prefs.premove });
      if (!this.prefs.premove) this.premove = null;
      this.syncSettingsPopover();
      this.syncBoard();
    });

    this.root.querySelector("#btn-nums")?.addEventListener("click", () => {
      this.updatePrefs({ showNumbers: !this.showNumbers });
      this.syncSettingsPopover();
      this.syncBoard();
    });

    this.root.querySelector("#btn-edge-nums")?.addEventListener("click", () => {
      this.updatePrefs({ edgeNumbers: !this.prefs.edgeNumbers });
      this.syncSettingsPopover();
      this.syncBoard();
    });

    this.root.querySelector("#btn-diag")?.addEventListener("click", () => {
      this.updatePrefs({ showMainDiagonal: !this.showMainDiagonal });
      this.syncSettingsPopover();
      this.syncBoard();
    });

    this.root.querySelector("#btn-black-first")?.addEventListener("click", () => {
      this.setBlackFirst(!this.prefs.blackFirst);
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-first-mover]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const enabled = btn.dataset.firstMover === "dark";
        if (enabled === this.prefs.blackFirst) return;
        this.setBlackFirst(enabled);
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-underboard-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tab = btn.dataset.underboardTab as "opening" | "fen";
        if (tab !== "opening" && tab !== "fen") return;
        this.underboardTab = tab;
        if (this.mode === "analysis") {
          this.activeToolItem = tab === "fen" ? "import" : this.activeToolItem === "import" ? "opening" : this.activeToolItem;
          this.syncNavMenus();
        }
        this.syncUnderboardTabs();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-side]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const side = btn.dataset.side as Color;
        if (side !== "light" && side !== "dark") return;
        this.humanColor = side;
        this.orientation = side;
        this.root.querySelectorAll<HTMLButtonElement>("[data-side]").forEach((b) => {
          b.classList.toggle("is-active", b.dataset.side === side);
        });
        void this.startNewGame();
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-level]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const lvl = Number(btn.dataset.level);
        if (!Number.isFinite(lvl)) return;
        this.aiLevel = lvl;
        this.root.querySelectorAll<HTMLButtonElement>("[data-level]").forEach((b) => {
          b.classList.toggle("is-active", Number(b.dataset.level) === lvl);
        });
      });
    });

    this.root.querySelectorAll<HTMLButtonElement>("[data-tc]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tcId = btn.dataset.tc;
        if (!tcId) return;
        this.timeControlId = tcId;
        this.root.querySelectorAll<HTMLButtonElement>("[data-tc]").forEach((b) => {
          b.classList.toggle("is-active", b.dataset.tc === tcId);
        });
        void this.startNewGame();
      });
    });

    this.root.querySelector("[data-tc-custom]")?.addEventListener("click", () => {
      this.openCreateGameDialog("game");
    });

    // Replay bar
    this.root.querySelector("#nav-start")?.addEventListener("click", () => {
      this.cursor = 0;
      void this.inspectCursor();
    });
    this.root.querySelector("#nav-prev")?.addEventListener("click", () => {
      if (this.cursor > 0) {
        this.cursor -= 1;
        void this.inspectCursor();
      }
    });
    this.root.querySelector("#nav-next")?.addEventListener("click", () => {
      if (this.cursor < this.timeline.length - 1) {
        this.cursor += 1;
        void this.inspectCursor();
      }
    });
    this.root.querySelector("#nav-end")?.addEventListener("click", () => {
      this.cursor = this.timeline.length - 1;
      void this.inspectCursor();
    });
    this.root.querySelector("#btn-flip")?.addEventListener("click", () => {
      this.orientation = this.orientation === "light" ? "dark" : "light";
      this.syncBoard();
      this.renderPlayerBars();
      this.renderEvalBar();
    });

    // Action bar
    this.root.querySelector("#btn-new")?.addEventListener("click", () => {
      if (this.mode === "basics") {
        void this.loadBasicsStep(this.activeBasicsLessonIdx, this.activeBasicsStepIdx);
      } else if (this.mode === "puzzles") {
        void this.loadPuzzle(this.activePuzzleIdx);
      } else if (this.mode === "trainer") {
        if (this.trainerPuzzle) void this.startTrainerPuzzle(this.trainerPuzzle);
      } else if (this.mode === "practice") {
        void this.loadPracticeDrill(this.activeModuleIdx, this.activeDrillIdx);
      } else {
        void this.startNewGame();
      }
    });
    this.root.querySelector("#btn-leave-room")?.addEventListener("click", () => {
      this.leaveOnlineRoom(true);
    });
    this.root.querySelector("#btn-undo")?.addEventListener("click", () => void this.handleUndo());
    this.root.querySelector("#btn-resign")?.addEventListener("click", () => this.handleResignClick());

    // FEN / PDN I/O
    this.root.querySelector("#btn-copy-fen")?.addEventListener("click", () => {
      const fen = this.currentSnapshot?.fen ?? "";
      this.ioTextarea.value = fen;
      void navigator.clipboard?.writeText(fen);
      this.showToast(this.t().copied);
    });

    this.root.querySelector("#btn-load-fen")?.addEventListener("click", () => {
      const fen = this.ioTextarea.value.trim();
      if (!fen || this.mode === "online") return;
      void this.loadCustomFen(fen);
    });

    this.root.querySelector("#btn-copy-pdn")?.addEventListener("click", async () => {
      if (this.mode === "online" && this.onlineState) {
        this.ioTextarea.value = this.onlineState.pdn;
        void navigator.clipboard?.writeText(this.onlineState.pdn);
        this.showToast(this.t().copied);
        return;
      }
      try {
        const moves = this.timeline.slice(1).map((e) => e.notation!).filter(Boolean);
        const pdn = await this.engine.exportPdn({
          initialFen: this.timeline[0]?.fen,
          moves,
          event: "Limakhos Local Session",
          lightPlayer: this.mode === "ai" && this.humanColor === "dark" ? `AI L${this.aiLevel}` : "Light",
          darkPlayer: this.mode === "ai" && this.humanColor === "light" ? `AI L${this.aiLevel}` : "Dark",
        });
        this.ioTextarea.value = pdn;
        void navigator.clipboard?.writeText(pdn);
        this.showToast(this.t().copied);
      } catch (err) {
        this.handleEngineError(err);
      }
    });

    this.root.querySelector("#btn-copy-link")?.addEventListener("click", () => {
      const fen = this.currentSnapshot?.fen ?? this.timeline[this.cursor]?.fen;
      if (!fen) return;
      const link = buildShareUrl(window.location.href, fen);
      this.ioTextarea.value = link;
      void navigator.clipboard?.writeText(link);
      this.showToast(this.t().linkCopied);
    });
    this.root.querySelector("#btn-export-png")?.addEventListener("click", () => void this.exportBoardPng());
    this.root.querySelector("#btn-export-gif")?.addEventListener("click", () => void this.exportGameGif());

    this.root.querySelector("#btn-import-pdn")?.addEventListener("click", async () => {
      const pdn = this.ioTextarea.value.trim();
      if (!pdn || this.mode === "online") return;
      await this.importPdnText(pdn);
    });

    this.root.querySelector("#btn-review-pdn")?.addEventListener("click", async () => {
      if (this.mode === "online") return;
      const pdn = this.ioTextarea.value.trim();
      if (pdn) {
        // Reviewing an imported game always happens on the analysis board.
        const imported = await this.importPdnText(pdn, this.mode !== "analysis");
        if (!imported) return;
      }
      await this.openReview();
    });
  }

  /** Save the shown position as a PNG image. */
  private async exportBoardPng(): Promise<void> {
    const t = this.t();
    const pieces = this.currentSnapshot?.pieces ?? this.displayPosition.pieces;
    try {
      const svg = buildBoardSvg({
        pieces,
        orientation: this.orientation,
        theme: this.prefs.boardTheme,
        pieceSet: this.prefs.pieceSet,
        lastMove: this.timeline[this.cursor]?.lastMove ?? null,
        showNumbers: this.showNumbers,
      });
      const blob = await svgToPngBlob(svg, 800);
      downloadBlob(blob, `limakhos-position-${this.cursor}.png`);
      this.showToast(t.exportImageSaved);
    } catch {
      this.showToast(t.exportFailed);
    }
  }

  /** Render the game on the board as an animated GIF, one frame per ply. */
  private async exportGameGif(): Promise<void> {
    const t = this.t();
    const entries = this.timeline.filter((e) => e.fen);
    if (entries.length === 0) return;
    this.showToast(t.exportGifBuilding);
    await new Promise((resolve) => window.setTimeout(resolve, 30));
    try {
      const frames = entries.map((e, i) => ({
        pieces: parseFenForDisplay(e.fen).pieces,
        lastMove: e.lastMove ? { from: e.lastMove.from, to: e.lastMove.to } : null,
        delayMs: i === 0 ? 1500 : i === entries.length - 1 ? 3500 : 900,
      }));
      const gif = encodeGameGif(frames, {
        orientation: this.orientation,
        theme: this.prefs.boardTheme,
        size: 400,
      });
      downloadBlob(new Blob([gif.buffer as ArrayBuffer], { type: "image/gif" }), "limakhos-game.gif");
      this.showToast(t.exportGifSaved);
    } catch {
      this.showToast(t.exportFailed);
    }
  }

  private async importPdnText(pdn: string, switchToAnalysis = false): Promise<boolean> {
    this.clearResignConfirm(false);
    this.gameRecorded = true;
    try {
      const res = await this.engine.importPdn(pdn);
      this.resetReviewState();
      if (switchToAnalysis) {
        this.leaveOnlineRoom(false);
        this.mode = "analysis";
        this.analysisEnabled = true;
        this.activeToolItem = "analysis";
        this.underboardTab = "opening";
        this.renderShell();
      }
      this.stopClock();
      this.forcedOutcome = null;
      this.timeline = res.fens.map((fen, idx) => ({
        fen,
        hash: res.hashes[idx] ?? "0",
        notation: idx === 0 ? null : res.notations[idx - 1],
        lastMove: null,
      }));
      this.cursor = this.timeline.length - 1;
      await this.inspectCursor();
      this.showToast("PDN loaded");
      return true;
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  private async startNewGame(customFen?: string, throwOnError = false): Promise<void> {
    this.initialBootCancelled = true;
    this.clearResignConfirm(false);
    this.resetReviewState();
    this.stopClock();
    this.cancelAnalysis();
    this.forcedOutcome = null;
    this.aiThinking = false;
    this.premove = null;
    this.lastAnalysis = null;
    this.lastAnalysisMs = 0;
    this.gameRecorded = false;
    this.gameCustomStart = Boolean(customFen);
    void this.engine.clearCache();

    const effectiveFen =
      customFen ??
      (this.prefs.blackFirst &&
      (this.mode === "analysis" || this.mode === "ai" || this.mode === "local")
        ? BLACK_FIRST_START_FEN
        : undefined);
    try {
      const snap = await this.engine.inspect(effectiveFen);
      this.timeline = [{ fen: snap.fen, hash: snap.hash, notation: null, lastMove: null }];
      this.cursor = 0;
      this.currentSnapshot = snap;

      const tc = this.activeTimeControl();
      this.clocksMs = { light: tc.initialMs, dark: tc.initialMs };
      if (tc.initialMs > 0 && (this.mode === "ai" || this.mode === "local")) {
        this.startClock();
      }

      this.syncBoard();
      this.refreshPanels();
      void this.triggerAnalysisIfEnabled();
      void this.maybeTriggerAiTurn();
    } catch (err) {
      if (throwOnError) throw err;
      this.handleEngineError(err);
    }
  }

  private async loadCustomFen(fen: string): Promise<void> {
    try {
      await this.startNewGame(fen, true);
      this.showToast("FEN loaded");
    } catch (err) {
      this.handleEngineError(err);
    }
  }

  private activeTimeControl(): TimeControlOption {
    return (
      TIME_CONTROLS.find((c) => c.id === this.timeControlId) ??
      LOBBY_TIME_CONTROLS.find((c) => c.id === this.timeControlId) ??
      parseTimeControlId(this.timeControlId) ??
      TIME_CONTROLS[0]
    );
  }

  private effectiveOutcome(): GameOutcome {
    if (this.mode === "online" && this.onlineState) {
      return this.onlineState.outcome;
    }
    if (this.forcedOutcome) return this.forcedOutcome;
    return this.currentSnapshot?.outcome ?? { type: "ongoing" };
  }

  private isAtLatestPly(): boolean {
    return this.cursor === this.timeline.length - 1;
  }

  private canHumanMoveNow(): boolean {
    if (!this.currentSnapshot || this.aiThinking || this.reviewActive) return false;
    if (this.effectiveOutcome().type !== "ongoing") return false;
    if (this.mode === "online") {
      if (!this.onlineState || this.onlineState.status !== "active") return false;
      if (!this.isAtLatestPly()) return false;
      return this.onlineRole === this.onlineState.side_to_move;
    }
    if (this.mode === "basics") {
      return (
        this.isAtLatestPly() &&
        (this.basicsStatus === "trying" || this.basicsStatus === "wrong")
      );
    }
    if (this.mode === "puzzles") {
      return (
        this.isAtLatestPly() &&
        (this.puzzleStatus === "solving" || this.puzzleStatus === "wrong")
      );
    }
    if (this.mode === "trainer") {
      return (
        this.isAtLatestPly() &&
        !this.trainerBusy &&
        (this.trainerStatus === "solving" || this.trainerStatus === "wrong")
      );
    }
    if (this.mode === "practice") {
      return (
        this.isAtLatestPly() &&
        this.currentSnapshot.side_to_move === this.activePracticeDrill().humanColor
      );
    }
    if (this.mode === "analysis") return true;
    if (!this.isAtLatestPly()) return false;
    if (this.mode === "ai") {
      return this.currentSnapshot.side_to_move === this.humanColor;
    }
    return true;
  }

  private historyHashesUpTo(ply: number): string[] {
    return this.timeline.slice(0, ply + 1).map((e) => e.hash);
  }

  private async handleUserMove(move: MoveDto): Promise<void> {
    if (!this.currentSnapshot || !this.canHumanMoveNow()) return;
    this.clearResignConfirm();
    if (this.mode === "online") {
      this.onlineConn?.sendMove(move.long_notation);
      return;
    }
    if (this.mode === "basics") {
      await this.handleBasicsUserMove(move);
      return;
    }
    if (this.mode === "puzzles") {
      await this.handlePuzzleUserMove(move);
      return;
    }
    if (this.mode === "trainer") {
      await this.handleTrainerUserMove(move);
      return;
    }
    this.practiceHintArrow = null;
    await this.commitNotation(move.long_notation);
  }

  private async commitNotation(moveNotation: string): Promise<void> {
    if (!this.currentSnapshot) return;
    this.clearResignConfirm(false);
    this.cancelAnalysis();
    const mover = this.currentSnapshot.side_to_move;
    const pliesBeforeMove = this.cursor;
    const hashes = this.historyHashesUpTo(this.cursor);
    let res: Awaited<ReturnType<MakhosEngineClient["applyMove"]>>;
    try {
      res = await this.engine.applyMove(this.currentSnapshot.fen, moveNotation, hashes);
    } catch (err) {
      this.handleEngineError(err);
      return;
    }

    const newEntry: HistoryEntry = {
      fen: res.snapshot.fen,
      hash: res.snapshot.hash,
      notation: res.notation,
      lastMove: { from: res.applied.from, to: res.applied.to, path: res.applied.path },
    };
    const tree = this.syncTree();
    const parentId = this.timeline[this.cursor]?.nodeId;
    if (tree && parentId !== undefined && tree.has(parentId)) {
      // Analysis board: keep the old continuation as a variation instead of discarding it.
      const { id, created } = tree.addChild(parentId, newEntry);
      if (created) newEntry.nodeId = id;
      this.timeline = tree.lineThrough(id).map((nid) => tree.node(nid)!.entry);
      this.cursor = tree.pathTo(id).length - 1;
    } else {
      if (this.cursor < this.timeline.length - 1) {
        this.timeline = this.timeline.slice(0, this.cursor + 1);
      }
      this.timeline.push(newEntry);
      this.cursor = this.timeline.length - 1;
    }
    this.currentSnapshot = res.snapshot;
    this.lastAnalysis = null;
    this.lastAnalysisMs = 0;

    if (this.mode === "ai" || this.mode === "local") {
      this.clocksMs = clocksAfterMove(this.clocksMs, mover, pliesBeforeMove, this.activeTimeControl());
    }
    const outcome = this.effectiveOutcome();
    if (outcome.type !== "ongoing") {
      this.stopClock();
      if (this.mode === "practice") {
        const drill = this.activePracticeDrill();
        if (outcome.type === "win" && outcome.winner === drill.humanColor) {
          this.markDrillCompleted(drill.id);
        }
      }
    }

    this.syncBoard();
    this.refreshPanels();
    void this.triggerAnalysisIfEnabled();
    void this.maybeTriggerAiTurn();
    this.schedulePremoveExecution();
  }

  private async maybeTriggerAiTurn(): Promise<void> {
    if ((this.mode !== "ai" && this.mode !== "practice") || !this.currentSnapshot) return;
    if (this.effectiveOutcome().type !== "ongoing") return;
    if (!this.isAtLatestPly()) return;
    const targetHuman =
      this.mode === "practice" ? this.activePracticeDrill().humanColor : this.humanColor;
    const level = this.mode === "practice" ? this.activePracticeDrill().aiLevel : this.aiLevel;
    if (this.currentSnapshot.side_to_move === targetHuman) return;

    this.aiThinking = true;
    this.syncBoard();
    this.refreshPanels();

    const fen = this.currentSnapshot.fen;
    const hashes = this.historyHashesUpTo(this.cursor);
    const modeAtStart = this.mode;
    try {
      const { chosen, analysis } = await this.engine.aiMove(fen, level, hashes);
      this.aiThinking = false;
      if (this.currentSnapshot?.fen !== fen || this.mode !== modeAtStart) return;
      // The game may have ended (flag fall, resignation) while the engine was thinking.
      if (this.effectiveOutcome().type !== "ongoing") return;
      if (this.analysisEnabled) {
        this.lastAnalysis = analysis;
      }
      if (chosen) {
        await this.commitNotation(chosen.long_notation);
      }
    } catch (err) {
      this.aiThinking = false;
      this.handleEngineError(err);
    }
  }

  private clearAnalysisDeadlineTimer(): void {
    if (this.analysisDeadlineTimer !== null) {
      clearTimeout(this.analysisDeadlineTimer);
      this.analysisDeadlineTimer = null;
    }
  }

  private scheduleAnalysisDeadline(delayMs: number): void {
    this.clearAnalysisDeadlineTimer();
    this.analysisDeadlineTimer = window.setTimeout(() => {
      this.analysisDeadlineTimer = null;
      if (!this.analysisBusy) return;
      if (this.lastAnalysis && this.lastAnalysis.lines.length > 0) {
        this.stopRunningAnalysisKeepResult("timeout");
      }
    }, Math.max(0, Math.round(delayMs)));
  }

  private stopRunningAnalysisKeepResult(reason: "depth" | "timeout"): void {
    this.lastAnalysisStopReason = reason;
    this.lastAnalysisRunTimeMs =
      reason === "timeout"
        ? Math.max(this.committedAnalysisTimeMs, this.lastAnalysisMs)
        : this.committedAnalysisTimeMs;
    this.lastAnalysisRunThreads = this.committedAnalysisThreads;
    this.clearAnalysisDeadlineTimer();
    this.analysisSeq += 1;
    this.analysisBusy = false;
    this.lastAnalysisCanResume = this.engine.stopAnalysisSoft();
    this.board.setArrows(this.computeBoardArrows());
    this.renderAnalysisPanel();
    this.renderEvalBar();
  }

  private shouldRecalculateWhenIdle(): boolean {
    if (!this.analysisEnabled || !this.currentSnapshot) return false;
    if (this.effectiveOutcome().type !== "ongoing") return false;
    const res = this.lastAnalysis;
    if (!res) return true;
    if (res.depth >= this.analysisDepth) return false;
    if (this.lastAnalysisStopReason === "solved") return false;
    if (this.lastAnalysisStopReason === "timeout") {
      return (
        effectiveAnalysisTimeMs(this.analysisTimeMs) >
        effectiveAnalysisTimeMs(this.lastAnalysisRunTimeMs)
      );
    }
    return true;
  }

  private cancelAnalysis(): void {
    this.clearAnalysisDeadlineTimer();
    this.analysisSeq += 1;
    const wasBusy = this.analysisBusy;
    this.analysisBusy = false;
    const preserved = this.engine.stopAnalysisSoft();
    if (wasBusy && !preserved) {
      this.lastAnalysisCanResume = false;
    }
  }

  private async triggerAnalysisIfEnabled(resume = false): Promise<void> {
    if (this.mode === "online" && this.onlineState?.status === "active") {
      this.cancelAnalysis();
      this.lastAnalysisFen = null;
      this.lastAnalysis = null;
      this.lastAnalysisMs = 0;
      this.lastAnalysisStopReason = null;
      this.lastAnalysisCanResume = false;
      this.renderAnalysisPanel();
      this.renderEvalBar();
      return;
    }
    if (!this.analysisEnabled || !this.currentSnapshot) {
      this.cancelAnalysis();
      return;
    }
    if (this.effectiveOutcome().type !== "ongoing") {
      this.cancelAnalysis();
      this.lastAnalysisFen = null;
      this.lastAnalysis = null;
      this.lastAnalysisMs = 0;
      this.lastAnalysisStopReason = null;
      this.lastAnalysisCanResume = false;
      this.board.setArrows(this.computeBoardArrows());
      this.renderAnalysisPanel();
      this.renderEvalBar();
      return;
    }

    const seq = ++this.analysisSeq;
    const fen = this.currentSnapshot.fen;
    const hashes = this.historyHashesUpTo(this.cursor);
    const samePositionRestart = this.lastAnalysisFen === fen && this.lastAnalysis !== null;
    const canResume =
      resume &&
      samePositionRestart &&
      this.lastAnalysisCanResume &&
      this.lastAnalysisRunThreads === this.analysisThreads;
    const baseElapsedMs = canResume ? this.lastAnalysisMs : 0;
    const requestedMaxTimeMs =
      this.analysisTimeMs > 0
        ? canResume
          ? Math.max(150, this.analysisTimeMs - baseElapsedMs)
          : this.analysisTimeMs
        : undefined;

    this.lastAnalysisFen = fen;
    this.committedAnalysisThreads = this.analysisThreads;
    this.committedAnalysisDepth = this.analysisDepth;
    this.committedAnalysisTimeMs = this.analysisTimeMs;
    this.activeWorkerMaxDepth = this.analysisDepth;
    this.activeWorkerMaxTimeMs = this.analysisTimeMs;
    this.lastAnalysisStopReason = null;
    this.lastAnalysisCanResume = false;
    this.clearAnalysisDeadlineTimer();
    this.analysisBusy = true;
    if (!samePositionRestart) {
      this.lastAnalysis = null;
      this.lastAnalysisMs = 0;
    }
    this.board.setArrows(this.computeBoardArrows());
    this.renderAnalysisPanel();
    this.renderEvalBar();

    const t0 = performance.now();
    this.analysisStartPerf = t0 - baseElapsedMs;
    try {
      const res = await this.engine.analyze(fen, {
        maxDepth: this.analysisDepth,
        maxNodes: this.analysisTimeMs === 0 ? 0 : undefined,
        maxTimeMs: requestedMaxTimeMs,
        threads: this.analysisThreads,
        multipv: this.analysisMultiPv,
        historyHashes: hashes,
        legalMoves: this.currentSnapshot.legal_moves.map((m) => m.long_notation),
        resume: canResume,
        onProgress: (update) => {
          if (seq !== this.analysisSeq) return;
          const elapsed = baseElapsedMs + Math.max(1, Math.round(performance.now() - t0));
          const hasLines = update.lines.length > 0;
          this.lastAnalysis = {
            depth: update.depth,
            nodes: update.nodes,
            lines: hasLines ? update.lines : (this.lastAnalysis?.lines ?? []),
          };
          this.lastAnalysisMs = elapsed;
          if (this.lastAnalysis.lines.length > 0) {
            const depthReducedBelowWorker =
              this.committedAnalysisDepth > 0 &&
              this.committedAnalysisDepth < this.activeWorkerMaxDepth &&
              update.depth >= this.committedAnalysisDepth;
            if (depthReducedBelowWorker) {
              this.stopRunningAnalysisKeepResult("depth");
              return;
            }
            const timeReducedBelowWorker =
              this.committedAnalysisTimeMs > 0 &&
              (this.activeWorkerMaxTimeMs === 0 ||
                this.committedAnalysisTimeMs < this.activeWorkerMaxTimeMs) &&
              elapsed >= this.committedAnalysisTimeMs;
            if (timeReducedBelowWorker) {
              this.stopRunningAnalysisKeepResult("timeout");
              return;
            }
          }
          this.board.setArrows(this.computeBoardArrows());
          this.renderAnalysisPanel();
          this.renderEvalBar();
        },
      });
      if (seq !== this.analysisSeq) return;
      this.clearAnalysisDeadlineTimer();
      this.lastAnalysis = res;
      this.lastAnalysisMs = baseElapsedMs + Math.max(1, Math.round(performance.now() - t0));
      this.lastAnalysisRunTimeMs = this.committedAnalysisTimeMs;
      this.lastAnalysisRunThreads = this.committedAnalysisThreads;
      this.lastAnalysisCanResume = true;
      if (res.depth >= this.committedAnalysisDepth) {
        this.lastAnalysisStopReason = "depth";
      } else if (
        this.committedAnalysisTimeMs === 0 ||
        ((this.currentSnapshot?.legal_moves.length ?? 0) <= 1 && res.depth >= 4)
      ) {
        this.lastAnalysisStopReason = "solved";
      } else {
        this.lastAnalysisStopReason = "timeout";
      }
      this.analysisBusy = false;
      this.board.setArrows(this.computeBoardArrows());
      this.renderAnalysisPanel();
      this.renderEvalBar();

      if (this.shouldRecalculateWhenIdle()) {
        void this.triggerAnalysisIfEnabled(true);
      }
    } catch (err) {
      if (seq !== this.analysisSeq || err instanceof AnalysisCancelledError) return;
      this.clearAnalysisDeadlineTimer();
      this.analysisBusy = false;
      this.handleEngineError(err);
    }
  }

  private async inspectCursor(): Promise<void> {
    const entry = this.timeline[this.cursor];
    if (!entry) return;
    this.cancelAnalysis();
    if (this.mode === "online" && this.onlineState && this.isAtLatestPly()) {
      this.currentSnapshot = this.snapshotFromOnline(this.onlineState);
      this.syncBoard();
      this.refreshPanels();
      return;
    }
    const hashes = this.historyHashesUpTo(this.cursor);
    try {
      this.currentSnapshot = await this.engine.inspect(entry.fen, hashes);
      this.lastAnalysis = null;
      this.lastAnalysisMs = 0;
      this.syncBoard();
      this.refreshPanels();
      void this.triggerAnalysisIfEnabled();
    } catch (err) {
      this.handleEngineError(err);
    }
  }

  private canUndoNow(): boolean {
    return !(
      this.reviewActive ||
      this.mode === "online" ||
      this.mode === "puzzles" ||
      this.mode === "trainer" ||
      this.mode === "basics" ||
      this.cursor === 0 ||
      this.aiThinking
    );
  }

  private canResignNow(): boolean {
    if (this.reviewActive) return false;
    if (this.mode === "puzzles" || this.mode === "basics" || this.mode === "trainer") return false;
    if (this.effectiveOutcome().type !== "ongoing") return false;
    if (this.mode === "online") {
      return Boolean(
        this.onlineRoomId &&
          this.onlineRole !== "spectator" &&
          this.onlineState?.status === "active",
      );
    }
    return Boolean(this.currentSnapshot);
  }

  private clearResignConfirm(syncUi = true): void {
    if (this.resignConfirmTimer !== null) {
      clearTimeout(this.resignConfirmTimer);
      this.resignConfirmTimer = null;
    }
    if (!this.resignConfirming) return;
    this.resignConfirming = false;
    if (syncUi) this.syncActionButtons();
  }

  private armResignConfirm(): void {
    if (!this.canResignNow()) return;
    if (this.resignConfirmTimer !== null) {
      clearTimeout(this.resignConfirmTimer);
    }
    this.resignConfirming = true;
    this.resignConfirmTimer = window.setTimeout(() => {
      this.resignConfirmTimer = null;
      if (this.resignConfirming) {
        this.resignConfirming = false;
        this.syncActionButtons();
      }
    }, 3500);
    this.syncActionButtons();
  }

  /** "Rematch" / "New opponent" buttons shown once a played game is over. */
  private renderPostGameBar(): void {
    const el = this.root.querySelector<HTMLElement>("#postgame-bar");
    if (!el) return;
    const t = this.t();
    const over = this.effectiveOutcome().type !== "ongoing";
    const playable = this.mode === "ai" || this.mode === "local";
    const onlinePlayer = this.mode === "online" && this.onlineRole !== null && this.onlineRole !== "spectator";
    const show = !this.reviewActive && over && this.timeline.length > 1 && (playable || onlinePlayer);
    el.hidden = !show;
    if (!show) {
      el.innerHTML = "";
      return;
    }
    const html = `${
      playable
        ? `<button type="button" class="li-btn is-primary" id="btn-rematch">${ICONS.rematch}<span>${escapeHtml(t.rematch)}</span></button>`
        : ""
    }<button type="button" class="li-btn" id="btn-new-opponent">${ICONS.newGame}<span>${escapeHtml(t.newOpponent)}</span></button>`;
    if (el.innerHTML === html) return;
    el.innerHTML = html;
    el.querySelector("#btn-rematch")?.addEventListener("click", () => this.rematch());
    el.querySelector("#btn-new-opponent")?.addEventListener("click", () => this.newOpponent());
  }

  private syncActionButtons(): void {
    const t = this.t();
    this.renderPostGameBar();
    const undoBtn = this.root.querySelector<HTMLButtonElement>("#btn-undo");
    if (undoBtn) {
      undoBtn.disabled = !this.canUndoNow();
    }
    const resignBtn = this.root.querySelector<HTMLButtonElement>("#btn-resign");
    if (resignBtn) {
      const canResign = this.canResignNow();
      if (!canResign && this.resignConfirming) {
        this.clearResignConfirm(false);
      }
      resignBtn.disabled = !canResign;
      resignBtn.classList.toggle("is-confirming", this.resignConfirming && canResign);
      const nextHtml =
        this.resignConfirming && canResign
          ? `${ICONS.check}<span>${escapeHtml(t.confirmResign)}</span>`
          : `${ICONS.resign}<span>${escapeHtml(t.resign)}</span>`;
      if (resignBtn.innerHTML !== nextHtml) {
        resignBtn.innerHTML = nextHtml;
      }
    }
  }

  /**
   * Keep the move tree in step with `timeline`: if the timeline was replaced wholesale
   * (new game, imported PDN, opening line...) the tree is rebuilt as a single line.
   * Only the analysis board uses variations; other modes get `null`.
   */
  private syncTree(): MoveTree<HistoryEntry> | null {
    if (this.mode !== "analysis") {
      this.tree = null;
      return null;
    }
    const tl = this.timeline;
    let tree = this.tree;
    let valid = tree !== null && tl.length > 0 && tl[0].nodeId === tree.rootId;
    if (valid && tree) {
      for (let i = 0; i < tl.length && valid; i++) {
        const id = tl[i].nodeId;
        const node = id === undefined ? undefined : tree.node(id);
        valid =
          node !== undefined &&
          node.entry === tl[i] &&
          (i === 0 || node.parent === tl[i - 1].nodeId);
      }
    }
    if (valid) return tree;
    if (tl.length === 0) return null;
    const built = MoveTree.fromLine(tl);
    tl.forEach((entry, i) => {
      entry.nodeId = built.ids[i];
    });
    tree = built.tree;
    this.tree = tree;
    return tree;
  }

  /** Show `nodeId` on the board; the line continues along its main continuation. */
  private async selectTreeNode(nodeId: number): Promise<void> {
    const tree = this.syncTree();
    if (!tree || !tree.has(nodeId)) return;
    this.timeline = tree.lineThrough(nodeId).map((nid) => tree.node(nid)!.entry);
    this.cursor = tree.pathTo(nodeId).length - 1;
    await this.inspectCursor();
  }

  /** Delete the shown move (and everything after it) from the analysis tree. */
  private async deleteCurrentNode(): Promise<void> {
    const tree = this.syncTree();
    const id = this.timeline[this.cursor]?.nodeId;
    if (!tree || id === undefined || this.cursor === 0) return;
    const parentId = tree.remove(id);
    if (parentId === null) return;
    await this.selectTreeNode(parentId);
  }

  private async promoteCurrentNode(): Promise<void> {
    const tree = this.syncTree();
    const id = this.timeline[this.cursor]?.nodeId;
    if (!tree || id === undefined) return;
    tree.promote(id);
    await this.selectTreeNode(id);
  }

  private async handleUndo(): Promise<void> {
    if (!this.canUndoNow()) {
      return;
    }
    this.clearResignConfirm(false);
    if (this.mode === "analysis") {
      await this.deleteCurrentNode();
      return;
    }
    const steps = (this.mode === "ai" || this.mode === "practice") && this.cursor >= 2 ? 2 : 1;
    this.timeline = this.timeline.slice(0, this.cursor - steps + 1);
    this.cursor = this.timeline.length - 1;
    this.forcedOutcome = null;
    await this.inspectCursor();
  }

  private handleResignClick(): void {
    if (!this.canResignNow()) {
      this.clearResignConfirm();
      return;
    }
    if (!this.resignConfirming) {
      this.armResignConfirm();
      return;
    }
    this.clearResignConfirm(false);
    this.performResign();
  }

  private performResign(): void {
    if (this.mode === "online") {
      if (this.onlineRoomId && this.onlineRole !== "spectator") {
        this.onlineConn?.resign();
      }
      this.syncActionButtons();
      return;
    }
    if (!this.currentSnapshot || this.effectiveOutcome().type !== "ongoing") {
      this.syncActionButtons();
      return;
    }
    const loser = this.mode === "ai" ? this.humanColor : this.currentSnapshot.side_to_move;
    this.forcedOutcome = {
      type: "win",
      winner: loser === "light" ? "dark" : "light",
      reason: "resignation",
    };
    this.stopClock();
    this.cancelAnalysis();
    this.syncBoard();
    this.refreshPanels();
  }

  private handleKeydown(ev: KeyboardEvent): void {
    if (ev.key === "Escape") {
      let handled = false;
      if (this.resignConfirming) {
        this.clearResignConfirm();
        handled = true;
      }
      if (this.helpEl) {
        this.toggleHelp(false);
        handled = true;
      }
      if (this.createGameEl) {
        this.closeCreateGameDialog();
        handled = true;
      }
      if (this.premove) {
        this.setPremove(null);
        handled = true;
      }
      if (this.openNavMenu !== null) {
        this.openNavMenu = null;
        this.navOpenedByHover = false;
        this.syncNavMenus();
        handled = true;
      }
      if (this.settingsOpen) {
        this.settingsOpen = false;
        this.syncSettingsPopover();
        handled = true;
      }
      if (handled) return;
    }
    if (
      ev.target instanceof HTMLTextAreaElement ||
      ev.target instanceof HTMLInputElement ||
      ev.target instanceof HTMLSelectElement
    ) {
      return;
    }
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (this.mode === "home") {
      if (ev.key === "?") this.toggleHelp();
      return;
    }
    const last = this.timeline.length - 1;
    if (ev.key === "?") {
      this.toggleHelp();
    } else if (ev.key === "ArrowLeft" && this.cursor > 0) {
      ev.preventDefault();
      this.cursor -= 1;
      void this.inspectCursor();
    } else if (ev.key === "ArrowRight" && this.cursor < last) {
      ev.preventDefault();
      this.cursor += 1;
      void this.inspectCursor();
    } else if ((ev.key === "Home" || ev.key === "ArrowUp") && this.cursor !== 0) {
      ev.preventDefault();
      this.cursor = 0;
      void this.inspectCursor();
    } else if ((ev.key === "End" || ev.key === "ArrowDown") && this.cursor !== last) {
      ev.preventDefault();
      this.cursor = last;
      void this.inspectCursor();
    } else if (ev.key.toLowerCase() === "f") {
      this.orientation = this.orientation === "light" ? "dark" : "light";
      this.syncBoard();
      this.renderPlayerBars();
      this.renderEvalBar();
    } else if (ev.key.toLowerCase() === "l" && this.mode === "analysis" && !this.reviewActive) {
      this.analysisPanelEl?.querySelector<HTMLButtonElement>("#btn-toggle-engine")?.click();
    } else if (
      ev.key === " " &&
      !(ev.target instanceof HTMLButtonElement) &&
      this.mode === "analysis" &&
      this.analysisEnabled &&
      this.canHumanMoveNow()
    ) {
      const best = this.lastAnalysis?.lines[0]?.pv_notations[0];
      if (best) {
        ev.preventDefault();
        void this.commitNotation(best);
      }
    }
  }

  private toggleHelp(force?: boolean): void {
    const open = force ?? !this.helpEl;
    if (!open) {
      this.helpEl?.remove();
      this.helpEl = null;
      return;
    }
    if (this.helpEl) return;
    const t = this.t();
    const rows: Array<[string, string]> = [
      ["← →", t.kbdStep],
      ["↑ ↓ / Home End", t.kbdJump],
      ["F", t.kbdFlip],
      ["Space", t.kbdBest],
      ["L", t.kbdEngine],
      ["?", t.kbdHelp],
    ];
    const el = document.createElement("div");
    el.className = "kbd-overlay";
    el.setAttribute("role", "dialog");
    el.setAttribute("aria-modal", "true");
    el.setAttribute("aria-label", t.kbdTitle);
    el.innerHTML = `
      <div class="kbd-dialog li-box">
        <div class="li-box-header">
          <h2 class="li-box-title">${ICONS.keyboard} <span>${escapeHtml(t.kbdTitle)}</span></h2>
          <button type="button" class="icon-btn" id="btn-kbd-close" aria-label="${escapeHtml(t.kbdClose)}">×</button>
        </div>
        <div class="li-box-body">
          <table class="kbd-table">
            ${rows
              .map(
                ([keys, desc]) =>
                  `<tr><td>${keys
                    .split(" ")
                    .map((k) => (k === "/" ? "/" : `<kbd>${escapeHtml(k)}</kbd>`))
                    .join(" ")}</td><td>${escapeHtml(desc)}</td></tr>`,
              )
              .join("")}
          </table>
          <p class="kbd-note">${escapeHtml(t.kbdDraw)}</p>
        </div>
      </div>
    `;
    el.addEventListener("click", (ev) => {
      if (ev.target === el || (ev.target instanceof Element && ev.target.closest("#btn-kbd-close"))) {
        this.toggleHelp(false);
      }
    });
    document.body.appendChild(el);
    this.helpEl = el;
  }

  private startClock(): void {
    this.stopClock();
    this.lastTick = performance.now();
    this.clockTimer = window.setInterval(() => {
      if (this.mode === "online") {
        if (!this.onlineState || this.onlineState.status !== "active" || this.onlineState.initial_ms === 0) {
          this.stopClock();
          return;
        }
        const elapsed = performance.now() - this.onlineClockAnchorPerf;
        const turn = this.onlineState.side_to_move;
        this.clocksMs = {
          light:
            turn === "light"
              ? Math.max(0, this.onlineClockAnchorMs.light - elapsed)
              : this.onlineClockAnchorMs.light,
          dark:
            turn === "dark"
              ? Math.max(0, this.onlineClockAnchorMs.dark - elapsed)
              : this.onlineClockAnchorMs.dark,
        };
        this.renderPlayerBars();
        // The server has no ticker: it only decides a flag on the next message, so ask once per ply.
        const plyNow = this.onlineState.notations.length;
        if (this.clocksMs[turn] <= 0 && this.onlineFlagSyncPly !== plyNow) {
          this.onlineFlagSyncPly = plyNow;
          this.onlineConn?.sync();
        }
        return;
      }

      if (!this.currentSnapshot || this.effectiveOutcome().type !== "ongoing") {
        this.stopClock();
        return;
      }
      const now = performance.now();
      const dt = now - this.lastTick;
      this.lastTick = now;
      if (!clockShouldRun(this.activeTimeControl(), this.timeline.length - 1)) {
        return;
      }
      // Browsing back through the moves swaps `currentSnapshot`; the clock follows the latest ply.
      const latestFen = this.timeline[this.timeline.length - 1]?.fen;
      const side: Color = latestFen
        ? latestFen.trim().toUpperCase().startsWith("B")
          ? "dark"
          : "light"
        : this.currentSnapshot.side_to_move;
      this.clocksMs[side] = Math.max(0, this.clocksMs[side] - dt);
      if (this.clocksMs[side] <= 0) {
        this.forcedOutcome = {
          type: "win",
          winner: side === "light" ? "dark" : "light",
          reason: "timeout",
        };
        this.stopClock();
        this.syncBoard();
        this.refreshPanels();
        return;
      }
      this.renderPlayerBars();
    }, 100);
  }

  private stopClock(): void {
    if (this.clockTimer !== null) {
      clearInterval(this.clockTimer);
      this.clockTimer = null;
    }
  }

  // --- Online Multiplayer Methods ---

  private async refreshOnlineLobby(): Promise<void> {
    this.onlineError = null;
    let lobby;
    try {
      lobby = await this.online.lobby(this.authToken);
    } catch (err) {
      this.onlineError =
        err instanceof OnlineApiError && err.status < 500 && !isMissingBackend(err)
          ? literalText(err.message)
          : (t) => t.onlineOfflineError;
      this.renderOnlinePanel();
      return;
    }

    if (lobby.user) {
      this.authUser = lobby.user;
    } else {
      // No token, or the server no longer accepts it.
      if (this.authToken) {
        this.authToken = null;
        localStorage.removeItem(LS_TOKEN_KEY);
      }
      this.authUser = null;
    }
    this.renderUserChip();

    this.openRooms = lobby.rooms ?? [];
    this.leaderboardPlayers = lobby.leaderboard ?? [];
    this.recentGames = lobby.recent_games ?? [];
    this.renderOnlinePanel();
  }

  /** Exchange the Google credential for a session; `username` is only sent after the prompt. */
  private async handleGoogleCredential(credential: string, username?: string): Promise<void> {
    if (this.authBusy) return;
    this.authBusy = true;
    this.onlineError = null;
    this.authUsernameError = null;
    try {
      const res = await this.online.googleSignIn(credential, username);
      if (needsUsername(res)) {
        this.authPendingCredential = credential;
        if (!this.authUsernameDraft) this.authUsernameDraft = res.suggested_username;
        this.authBusy = false;
        this.renderOnlinePanel();
        return;
      }
      this.authBusy = false;
      this.authToken = res.token;
      this.authUser = res.user;
      this.authPendingCredential = null;
      this.authUsernameDraft = "";
      localStorage.setItem(LS_TOKEN_KEY, res.token);
      this.renderUserChip();
      this.showToast(res.user.username);
      await this.refreshOnlineLobby();
    } catch (err) {
      this.authBusy = false;
      if (err instanceof OnlineApiError && err.status === 409) {
        this.authPendingCredential = credential;
        this.authUsernameError = (t) => t.usernameTaken;
      } else if (err instanceof OnlineApiError && username !== undefined && err.status === 400) {
        this.authPendingCredential = credential;
        this.authUsernameError = literalText(err.message);
      } else if (err instanceof OnlineApiError) {
        // 401 (expired or rejected token) and anything else: start over from the button.
        this.authPendingCredential = null;
        const detail = err.message;
        this.onlineError = (t) => `${t.signInFailed}: ${detail}`;
      } else {
        this.onlineError = (t) => t.signInNetworkError;
      }
      this.renderOnlinePanel();
    }
  }

  private submitUsername(raw: string): void {
    const credential = this.authPendingCredential;
    if (!credential || this.authBusy) return;
    const username = raw.trim();
    this.authUsernameDraft = username;
    if (!isValidUsername(username)) {
      this.authUsernameError = (t) => t.usernameInvalid;
      this.renderOnlinePanel();
      return;
    }
    void this.handleGoogleCredential(credential, username);
  }

  private cancelUsernamePrompt(): void {
    this.authPendingCredential = null;
    this.authUsernameDraft = "";
    this.authUsernameError = null;
    this.renderOnlinePanel();
  }

  /** Render the official Google button into the sign-in box; loads GSI on first use. */
  private mountGoogleButton(): void {
    const host = this.onlinePanelEl?.querySelector<HTMLElement>("#google-signin");
    const clientId = googleClientId();
    if (!host || !clientId) return;
    void renderGoogleButton(host, {
      clientId,
      locale: this.locale,
      onCredential: (credential) => {
        void this.handleGoogleCredential(credential);
      },
    }).catch(() => {
      if (host.isConnected) {
        host.innerHTML = `
          <div class="badge-muted">${escapeHtml(this.t().signInLoadError)}</div>
          <button type="button" class="li-btn is-sm" id="btn-google-retry">${escapeHtml(this.t().retry)}</button>
        `;
        host.querySelector("#btn-google-retry")?.addEventListener("click", () => this.mountGoogleButton());
      }
    });
  }

  private handleLogout(): void {
    const token = this.authToken;
    this.authToken = null;
    this.authUser = null;
    this.authPendingCredential = null;
    this.authUsernameDraft = "";
    this.authUsernameError = null;
    localStorage.removeItem(LS_TOKEN_KEY);
    disableGoogleAutoSelect();
    this.renderUserChip();
    this.renderOnlinePanel();
    // Best effort: the session is already gone locally, so a failure here is harmless.
    if (token) void this.online.logout(token).catch(() => undefined);
  }

  private async startOnlineRoom(mode: "private" | "matchmake", timeControl: string): Promise<void> {
    this.onlineError = null;
    try {
      const resp = await this.online.createRoom(
        {
          mode,
          time_control: timeControl,
          rated: Boolean(this.authToken),
          guest_name: this.authToken ? undefined : this.guestName,
        },
        this.authToken,
      );
      this.joinOnlineRoom(resp.room.id, "player");
    } catch (err) {
      this.onlineError =
        err instanceof TypeError || isMissingBackend(err)
          ? (t) => t.onlineOfflineError
          : literalText(err instanceof Error ? err.message : String(err));
      this.renderOnlinePanel();
    }
  }

  private joinOnlineRoom(roomId: string, role: "player" | "spectator"): void {
    const cleanId = roomId.trim();
    if (!cleanId) return;
    this.leaveOnlineRoom(false);
    this.onlineRoomId = cleanId;
    this.onlineFlagSyncPly = -1;
    this.onlineError = null;
    this.updateUrlRoomParam(cleanId);

    const usedToken = this.authToken;
    let welcomed = false;
    this.onlineConn = this.online.connectRoom(
      cleanId,
      {
        token: usedToken,
        guestName: usedToken ? undefined : this.guestName,
        role,
      },
      {
        onWelcome: (msg) => {
          welcomed = true;
          this.onlineRole = msg.your_role;
          this.orientation = msg.your_role === "dark" ? "dark" : "light";
          this.renderShell();
          this.applyOnlineSnapshot(msg.state);
        },
        onState: (state) => {
          this.applyOnlineSnapshot(state);
        },
        onError: (message) => {
          this.onlineError = literalText(message);
          this.showToast(message);
          this.renderOnlinePanel();
        },
        onClose: () => {
          this.stopClock();
          // The server answers an upgrade carrying a stale token with 401, which a browser
          // WebSocket cannot read: it just closes before the welcome. Find out why.
          if (usedToken && !welcomed && this.onlineRoomId === cleanId && this.authToken === usedToken) {
            void this.handleRejectedSocketToken(usedToken, cleanId);
          }
        },
      },
    );
    this.renderShell();
  }

  /**
   * A room connection that used `token` closed before it was accepted. If the server no longer
   * accepts the token (expired or logged out elsewhere), drop it exactly like the lobby path does,
   * leave the room and ask for a new sign-in instead of silently playing as a guest.
   */
  private async handleRejectedSocketToken(token: string, roomId: string): Promise<void> {
    try {
      await this.online.me(token);
      return; // the token is fine: some other connection problem
    } catch (err) {
      if (!(err instanceof OnlineApiError && err.status === 401)) return;
    }
    if (this.authToken !== token) return; // signed out / in again meanwhile
    this.authToken = null;
    this.authUser = null;
    localStorage.removeItem(LS_TOKEN_KEY);
    if (this.onlineRoomId === roomId) this.leaveOnlineRoom(true);
    this.onlineError = (t) => t.sessionExpired;
    this.showToast(this.t().sessionExpired);
    this.renderUserChip();
    this.renderOnlinePanel();
  }

  private leaveOnlineRoom(resetBoard: boolean): void {
    if (this.onlineConn) {
      this.onlineConn.close();
      this.onlineConn = null;
    }
    this.stopClock();
    this.clearResignConfirm(false);
    this.premove = null;
    this.onlineRoomId = null;
    this.onlineRole = null;
    this.onlineState = null;
    this.updateUrlRoomParam(null);
    if (resetBoard) {
      if (this.mode === "online") {
        this.seedInitialDisplayState();
        this.renderShell();
      } else {
        this.renderShell();
        void this.startNewGame();
      }
      void this.refreshOnlineLobby();
    }
  }

  private updateUrlRoomParam(roomId: string | null): void {
    const url = new URL(window.location.href);
    if (roomId) {
      url.searchParams.set("room", roomId);
    } else {
      url.searchParams.delete("room");
    }
    window.history.replaceState({}, "", url.toString());
  }

  private snapshotFromOnline(state: RoomStateSnapshot): PositionSnapshot {
    return {
      fen: state.fen,
      side_to_move: state.side_to_move,
      king_only_plies: state.king_only_plies,
      fullmove_number: state.fullmove_number,
      hash: state.hash,
      pieces: state.pieces,
      has_capture: state.has_capture,
      legal_moves: state.legal_moves,
      outcome: state.outcome,
    };
  }

  private applyOnlineSnapshot(state: RoomStateSnapshot): void {
    const prevStatus = this.onlineState?.status;
    this.onlineState = state;
    this.onlineClockAnchorMs = {
      light: state.clocks_ms.light,
      dark: state.clocks_ms.dark,
    };
    this.onlineClockAnchorPerf = performance.now();
    this.clocksMs = { ...this.onlineClockAnchorMs };

    const wasAtLatest = this.isAtLatestPly();
    const expectedLen = state.notations.length + 1;
    if (state.notations.length === 0) {
      this.timeline = [{ fen: state.fen, hash: state.hash, notation: null, lastMove: null }];
      this.cursor = 0;
    } else if (this.timeline.length === state.notations.length) {
      this.timeline.push({
        fen: state.fen,
        hash: state.hash,
        notation: state.notations[state.notations.length - 1],
        lastMove: state.last_move,
      });
      if (wasAtLatest) {
        this.cursor = this.timeline.length - 1;
      }
    } else if (this.timeline.length !== expectedLen) {
      const seq = ++this.onlineSyncSeq;
      this.timeline = state.notations.map((tok, i) => ({
        fen: state.fen,
        hash: state.hash,
        notation: tok,
        lastMove: i === state.notations.length - 1 ? state.last_move : null,
      }));
      this.timeline.unshift({ fen: "", hash: "", notation: null, lastMove: null });
      this.cursor = this.timeline.length - 1;
      void this.engine
        .importPdn(state.pdn)
        .then((res) => {
          if (seq !== this.onlineSyncSeq || this.onlineRoomId !== state.room_id) return;
          this.timeline = res.fens.map((fen, idx) => ({
            fen,
            hash: res.hashes[idx] ?? "0",
            notation: idx === 0 ? null : res.notations[idx - 1],
            lastMove: idx === res.fens.length - 1 ? state.last_move : null,
          }));
          if (this.isAtLatestPly()) {
            this.cursor = this.timeline.length - 1;
          }
          this.renderMovesPanel();
        })
        .catch((err) => {
          this.handleEngineError(err);
        });
    }

    if (this.isAtLatestPly()) {
      this.currentSnapshot = this.snapshotFromOnline(state);
    }

    if (state.status === "active" && state.initial_ms > 0) {
      this.startClock();
    } else {
      this.stopClock();
    }

    if (prevStatus !== "finished" && state.status === "finished") {
      void this.refreshOnlineLobby();
    }

    this.syncBoard();
    this.refreshPanels();
    this.schedulePremoveExecution();
  }

  // --- Rendering ---

  private computeBoardArrows(): BoardArrow[] {
    if (this.mode === "basics") {
      return this.basicsHintArrow ? [this.basicsHintArrow] : [];
    }
    if (this.mode === "puzzles") {
      return this.puzzleHintArrow ? [this.puzzleHintArrow] : [];
    }
    if (this.mode === "trainer") {
      return this.trainerHintArrow ? [this.trainerHintArrow] : [];
    }
    const arrows: BoardArrow[] = [];
    if (this.reviewActive) {
      const best = this.review?.positions[this.cursor]?.best;
      if (best) {
        arrows.push({
          from: best.from,
          to: best.to,
          path: best.path,
          color: "#15781B",
          opacity: 0.84,
          width: 14,
        });
      }
      return arrows;
    }
    if (this.mode === "practice" && this.practiceHintArrow) {
      arrows.push(this.practiceHintArrow);
    }
    if (this.analysisEnabled && this.lastAnalysis && this.lastAnalysis.lines.length > 0) {
      const palette = ["#15781B", "#003088", "#e68f00"];
      const opacities = [0.84, 0.56, 0.48];
      const widths = [14, 11, 9];
      this.lastAnalysis.lines.slice(0, 3).forEach((line, i) => {
        arrows.push({
          from: line.best_move.from,
          to: line.best_move.to,
          path: line.best_move.path,
          color: palette[i] ?? "#003088",
          opacity: opacities[i] ?? 0.48,
          width: widths[i] ?? 9,
        });
      });
    }
    return arrows;
  }

  private boardViewPrefs(): Pick<
    BoardState,
    "pieceSet" | "edgeNumbers" | "highlightLastMove" | "showLegalMoves" | "animationMs"
  > {
    return {
      pieceSet: this.prefs.pieceSet,
      edgeNumbers: this.prefs.edgeNumbers,
      highlightLastMove: this.prefs.highlightLastMove,
      showLegalMoves: this.prefs.showLegalMoves,
      animationMs: ANIMATION_MS[this.prefs.animation],
    };
  }

  /**
   * Compare the position about to be shown with the previous one: a position exactly one
   * move further along gets a slide animation and a move sound; a game that just finished
   * gets the end-of-game sound.
   */
  private detectBoardChange(): {
    forward: boolean;
    capture: boolean;
    king: boolean;
    ended: boolean;
  } | null {
    const entry = this.timeline[this.cursor];
    const pieces = this.currentSnapshot?.pieces ?? this.displayPosition.pieces;
    const kings = pieces.filter((p) => p.kind === "king").length;
    const over = this.effectiveOutcome().type !== "ongoing";
    const prev = this.lastShown;
    this.lastShown = { fen: entry?.fen ?? "", kings, over };
    if (!entry || !prev) return null;
    const ended = over && !prev.over;
    const forward =
      prev.fen !== entry.fen &&
      this.cursor > 0 &&
      Boolean(entry.lastMove) &&
      this.timeline[this.cursor - 1]?.fen === prev.fen;
    if (!forward && !ended) return null;
    return {
      forward,
      capture: (entry.notation ?? "").includes("x"),
      king: forward && kings > prev.kings,
      ended,
    };
  }

  /** The side that may queue a premove right now (game on, opponent to move), if any. */
  private premoveSide(): Color | null {
    if (!this.prefs.premove || this.reviewActive || !this.currentSnapshot) return null;
    if (this.effectiveOutcome().type !== "ongoing" || !this.isAtLatestPly()) return null;
    if (this.mode === "ai") {
      return this.currentSnapshot.side_to_move !== this.humanColor ? this.humanColor : null;
    }
    if (this.mode === "online") {
      const role = this.onlineRole;
      if (!this.onlineState || this.onlineState.status !== "active") return null;
      if (role !== "light" && role !== "dark") return null;
      return this.onlineState.side_to_move !== role ? role : null;
    }
    return null;
  }

  private setPremove(pm: Premove | null): void {
    this.premove = pm;
    this.board?.setState({ premove: pm, premoveColor: this.premoveSide() });
  }

  private schedulePremoveExecution(): void {
    if (!this.premove) return;
    window.setTimeout(() => void this.executePremove(), 90);
  }

  /** Play the queued premove once it is our turn; illegal premoves (e.g. a capture is now mandatory) are dropped. */
  private async executePremove(): Promise<void> {
    const pm = this.premove;
    if (!pm || !this.currentSnapshot || !this.canHumanMoveNow()) return;
    this.premove = null;
    const move = resolvePremove(pm, this.currentSnapshot.legal_moves);
    if (!move) {
      this.syncBoard();
      return;
    }
    await this.handleUserMove(move);
  }

  private syncBoard(): void {
    if (!this.board) return;
    const premoveSide = this.premoveSide();
    if (this.premove && !premoveSide && !this.canHumanMoveNow()) this.premove = null;
    const change = this.detectBoardChange();
    if (this.trainerAnimateNext || change?.forward) {
      this.trainerAnimateNext = false;
      this.board.animateNextMove();
    }
    this.board.setState({
      pieces: this.currentSnapshot?.pieces ?? this.displayPosition.pieces,
      legalMoves: this.currentSnapshot?.legal_moves ?? [],
      hasCapture: this.currentSnapshot?.has_capture ?? false,
      orientation: this.orientation,
      showNumbers: this.showNumbers,
      showMainDiagonal: this.showMainDiagonal,
      interactive: this.canHumanMoveNow(),
      lastMove: this.timeline[this.cursor]?.lastMove ?? null,
      arrows: this.computeBoardArrows(),
      badge: this.computeReviewBadge(),
      premoveColor: premoveSide,
      premove: premoveSide ? this.premove : null,
      ...this.boardViewPrefs(),
    });
    if (change && !this.reviewActive) {
      if (change.forward) {
        playSound(change.king ? "king" : change.capture ? "capture" : "move");
      }
      if (change.ended && this.mode !== "puzzles" && this.mode !== "trainer" && this.mode !== "basics") {
        window.setTimeout(() => playSound("end"), change.forward ? 180 : 0);
      }
    }
  }

  /** Move-quality mark drawn on the destination square of the move that led to the shown position. */
  private computeReviewBadge(): BoardBadge | null {
    if (this.mode === "trainer" && this.trainerHintSquare !== null) {
      return { square: this.trainerHintSquare, label: "?", color: "#e68f00" };
    }
    if (!this.reviewActive || !this.review) return null;
    const mv = this.review.moves.find((m) => m.ply === this.cursor);
    if (!mv || mv.cls === "forced") return null;
    return {
      square: mv.to,
      label: MOVE_CLASS_GLYPH[mv.cls],
      color: MOVE_CLASS_COLORS[mv.cls],
    };
  }

  private refreshPanels(): void {
    if (this.isPageMode()) return;
    this.renderPlayerBars();
    this.renderStatusBanner();
    if (this.mode === "online") {
      this.renderOnlinePanel();
    }
    if (
      this.mode === "basics" ||
      this.mode === "puzzles" ||
      this.mode === "practice" ||
      this.mode === "trainer"
    ) {
      this.renderStudyPanel();
    }
    this.renderEvalBar();
    this.renderAnalysisPanel();
    this.renderReviewPanel();
    this.renderOpeningPanel();
    this.renderMovesPanel();
    this.syncActionButtons();
    void this.recordFinishedGame();
  }

  /** Lichess-style clock: green while running, red + pulsing when low, with the increment shown. */
  private clockHtml(color: Color, running: boolean, initialMs: number, incrementMs: number): string {
    const ms = this.clocksMs[color];
    const low = isLowTime(ms, initialMs);
    const classes = ["player-clock"];
    if (running) classes.push("is-running");
    if (low && (running || ms <= 0)) classes.push("is-low");
    if (ms <= 0) classes.push("is-flagged");
    const inc =
      incrementMs > 0 ? `<span class="player-clock-inc">+${Math.round(incrementMs / 1000)}</span>` : "";
    return `<div class="${classes.join(" ")}">${formatClockMs(ms)}${inc}</div>`;
  }

  private renderPlayerBars(): void {
    if (this.isPageMode()) return;
    const t = this.t();
    const topColor: Color = this.orientation === "light" ? "dark" : "light";
    const bottomColor: Color = this.orientation;
    const tc = this.activeTimeControl();

    if (this.mode === "online" && this.onlineState) {
      const s = this.onlineState;
      const activeTurn = s.status === "active" && s.outcome.type === "ongoing" ? s.side_to_move : null;
      const timed = s.initial_ms > 0;
      const renderOnlineBar = (el: HTMLElement, c: Color) => {
        const seat = c === "light" ? s.light : s.dark;
        const name = seat
          ? escapeHtml(seat.name)
          : `${c === "light" ? t.lightShort : t.darkShort} (${t.waitingOpponent})`;
        const ratingBadge =
          seat && seat.rating !== null ? `<span class="li-badge">${Math.round(seat.rating)}</span>` : "";
        const offlineBadge =
          seat && !seat.connected ? `<span class="li-badge is-warn">${t.disconnected}</span>` : "";
        const running = timed && activeTurn === c;
        const clockHtml = timed
          ? this.clockHtml(c, running, s.initial_ms, s.increment_ms)
          : "";
        el.innerHTML = `
          <div class="player-info">
            <div class="player-name">
              <span class="color-dot is-${c}"></span>
              <span class="player-name-text">${name}</span>
              ${ratingBadge}
              ${offlineBadge}
            </div>
          </div>
          ${clockHtml}
        `;
      };
      renderOnlineBar(this.topPlayerEl, topColor);
      renderOnlineBar(this.bottomPlayerEl, bottomColor);
      return;
    }

    const activeTurn =
      this.effectiveOutcome().type === "ongoing"
        ? (this.currentSnapshot?.side_to_move ?? this.displayPosition.sideToMove)
        : null;

    const labelFor = (c: Color) => {
      if (this.mode === "ai" && c !== this.humanColor) {
        return `${c === "light" ? t.lightShort : t.darkShort} — AI L${this.aiLevel}`;
      }
      return c === "light" ? t.lightSide : t.darkSide;
    };

    const timed = tc.initialMs > 0 && (this.mode === "ai" || this.mode === "local");
    const renderBar = (el: HTMLElement, c: Color) => {
      const running = timed && activeTurn === c;
      const clockHtml = timed
        ? this.clockHtml(c, running, tc.initialMs, tc.incrementMs)
        : "";
      el.innerHTML = `
        <div class="player-info">
          <div class="player-name">
            <span class="color-dot is-${c}"></span>
            <span class="player-name-text">${escapeHtml(labelFor(c))}</span>
          </div>
        </div>
        ${clockHtml}
      `;
    };

    renderBar(this.topPlayerEl, topColor);
    renderBar(this.bottomPlayerEl, bottomColor);
  }

  private renderStatusBanner(): void {
    if (this.isPageMode()) return;
    const t = this.t();
    const snap = this.currentSnapshot;
    const outcome = this.effectiveOutcome();

    let text = "";
    if (outcome.type === "win") {
      const who = outcome.winner === "light" ? t.winnerLight : t.winnerDark;
      const reasonMap = {
        no_pieces: t.outcomeWinNoPieces,
        no_legal_moves: t.outcomeWinNoMoves,
        resignation: t.outcomeWinResign,
        timeout: t.outcomeWinTimeout,
      };
      text = `${who} (${reasonMap[outcome.reason]})`;
    } else if (outcome.type === "draw") {
      text =
        outcome.reason === "threefold_repetition"
          ? t.outcomeDrawRepetition
          : t.outcomeDraw16Moves;
    } else if (this.mode === "online" && this.onlineState && this.onlineState.status === "waiting") {
      text = t.waitingOpponent;
    } else if (snap) {
      text = snap.side_to_move === "light" ? t.turnLight : t.turnDark;
      if (this.aiThinking) text += " — AI...";
    } else {
      text = this.displayPosition.sideToMove === "light" ? t.turnLight : t.turnDark;
    }

    const kingFullMoves = snap ? Math.floor(snap.king_only_plies / 2) : 0;
    const captureBadge =
      snap && snap.has_capture && outcome.type === "ongoing"
        ? `<span class="li-badge is-warn">${t.mandatoryCapture}</span>`
        : "";
    const loadingBadge =
      !snap && this.mode !== "online" && !this.engineLoadError
        ? `<span class="li-badge is-accent">${escapeHtml(t.engineLoading)}</span>`
        : "";
    const specBadge =
      this.mode === "online" && this.onlineState
        ? `<span class="li-badge is-accent">${ICONS.eye} ${
            this.onlineRole === "spectator" ? t.spectating : `${t.spectators}: ${this.onlineState.spectators}`
          }</span>`
        : "";

    let ratingBadge = "";
    if (this.mode === "online" && this.onlineState?.rating_changes) {
      const rc = this.onlineState.rating_changes;
      const dl = Math.round(rc.light_after - rc.light_before);
      const dd = Math.round(rc.dark_after - rc.dark_before);
      ratingBadge = `<span class="li-badge">L ${dl >= 0 ? "+" : ""}${dl} / D ${dd >= 0 ? "+" : ""}${dd}</span>`;
    }

    const ruleMeterHtml =
      kingFullMoves > 0
        ? `
          <div style="display:flex;flex-direction:column;gap:4px;">
            <div class="status-strip-row" style="font-size:0.75rem;color:var(--text-muted);">
              <span>${t.sixteenMoveCounter}</span>
              <span class="li-badge ${kingFullMoves >= 12 ? "is-warn" : ""}">${kingFullMoves}/16</span>
            </div>
            <div class="rule-meter">
              <div class="rule-meter-fill" style="width:${Math.min(100, Math.round((kingFullMoves / 16) * 100))}%"></div>
            </div>
          </div>
        `
        : "";

    const pieces = snap?.pieces ?? this.displayPosition.pieces;
    let lightTotal = 0;
    let lightKings = 0;
    let darkTotal = 0;
    let darkKings = 0;
    for (const p of pieces) {
      if (p.color === "light") {
        lightTotal += 1;
        if (p.kind === "king") lightKings += 1;
      } else {
        darkTotal += 1;
        if (p.kind === "king") darkKings += 1;
      }
    }

    const pieceCountHtml = pieces.length
      ? `
        <div class="status-strip-row" style="font-size:0.76rem;color:var(--text-muted);padding-top:4px;border-top:1px solid var(--border-subtle);">
          <span>${t.piecesCount}</span>
          <span style="display:inline-flex;align-items:center;gap:10px;font-family:var(--font-mono);color:var(--text);">
            <span style="display:inline-flex;align-items:center;gap:4px;">
              <span class="color-dot is-light" style="width:9px;height:9px;"></span>
              ${lightTotal}${lightKings > 0 ? ` (${lightKings}K)` : ""}
            </span>
            <span style="display:inline-flex;align-items:center;gap:4px;">
              <span class="color-dot is-dark" style="width:9px;height:9px;"></span>
              ${darkTotal}${darkKings > 0 ? ` (${darkKings}K)` : ""}
            </span>
          </span>
        </div>
      `
      : "";

    const errorAlertHtml =
      this.engineLoadError && this.mode !== "online"
        ? `
          <div class="online-alert" role="alert" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <span>${escapeHtml(t.engineLoadError)}: ${escapeHtml(this.engineLoadError)}</span>
            <button type="button" class="li-btn is-sm" id="btn-retry-engine">${escapeHtml(t.retry)}</button>
          </div>
        `
        : "";

    this.statusEl.innerHTML = `
      <div class="status-strip ${outcome.type !== "ongoing" ? "is-over" : ""}">
        <div class="status-strip-row">
          <span>${escapeHtml(text)}</span>
          ${loadingBadge || captureBadge || specBadge || ratingBadge ? `<div style="display:flex;gap:6px;flex-wrap:wrap;">${loadingBadge}${captureBadge}${specBadge}${ratingBadge}</div>` : ""}
        </div>
        ${errorAlertHtml}
        ${ruleMeterHtml}
        ${pieceCountHtml}
        ${
          this.canReviewNow() && !this.reviewActive
            ? `<button type="button" class="li-btn is-primary status-review-btn" id="btn-open-review">${ICONS.review} <span>${escapeHtml(t.reviewOpen)}</span></button>`
            : ""
        }
      </div>
    `;
    this.statusEl.querySelector("#btn-retry-engine")?.addEventListener("click", () => {
      this.retryEngineLoad();
    });
    this.statusEl.querySelector("#btn-open-review")?.addEventListener("click", () => {
      void this.openReview();
    });
  }

  private renderOnlinePanel(): void {
    if (!this.onlinePanelEl) return;
    const t = this.t();

    const alertHtml = this.onlineError
      ? `<div class="online-alert">${escapeHtml(this.onlineError(this.t()))}</div>`
      : "";

    const inviteHtml = this.onlineRoomId
      ? (() => {
          const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(this.onlineRoomId)}`;
          return `
            <div class="li-box">
              <div class="li-box-header">
                <h2 class="li-box-title">Room ${escapeHtml(this.onlineRoomId)}</h2>
                <button type="button" class="li-btn is-sm is-danger" id="btn-inline-leave">${ICONS.leave} <span>${t.leaveRoom}</span></button>
              </div>
              <div class="li-box-body" style="display:flex;flex-direction:column;gap:8px;">
                <div class="invite-bar">
                  <code>${escapeHtml(url)}</code>
                  <button type="button" class="li-btn is-sm is-primary" id="btn-copy-invite">${ICONS.copy} <span>${t.copyInvite}</span></button>
                </div>
                ${
                  this.onlineState?.status === "finished"
                    ? `<div style="display:flex;gap:6px;flex-wrap:wrap;"><button type="button" class="li-btn is-sm is-primary" id="btn-analyze-finished">${t.analyzeGame}</button><button type="button" class="li-btn is-sm" id="btn-review-finished">${ICONS.review} <span>${t.reviewOpen}</span></button></div>`
                    : ""
                }
              </div>
            </div>
          `;
        })()
      : "";

    const clientId = googleClientId();
    const signInHtml = this.onlineRoomId
      ? ""
      : this.authPendingCredential
        ? `
          <div class="online-stack" id="username-prompt">
            <label class="field">
              <span class="field-label">${escapeHtml(t.chooseUsername)}</span>
              <input class="li-input" id="inp-new-username" value="${escapeHtml(this.authUsernameDraft)}" maxlength="24" autocomplete="username" autocapitalize="off" spellcheck="false" />
            </label>
            <div class="badge-muted">${escapeHtml(t.chooseUsernameHint)}</div>
            ${this.authUsernameError ? `<div class="online-alert" role="alert">${escapeHtml(this.authUsernameError(this.t()))}</div>` : ""}
            <div class="inline-row">
              <button type="button" class="li-btn is-sm is-primary" id="btn-username-submit" ${this.authBusy ? "disabled" : ""}>${escapeHtml(t.createAccount)}</button>
              <button type="button" class="li-btn is-sm" id="btn-username-cancel">${escapeHtml(t.cancel)}</button>
            </div>
          </div>
        `
        : clientId
          ? `
          <div class="badge-muted">${escapeHtml(t.signInHint)}</div>
          <div id="google-signin" class="google-signin" style="min-height:44px;"></div>
        `
          : `
          <div class="badge-muted">${escapeHtml(t.signInUnavailable)}</div>
          <button type="button" class="li-btn is-sm" disabled>${ICONS.user} <span>Google</span></button>
        `;

    const accountHtml = this.authUser
      ? `
        <div class="li-box">
          <div class="li-box-header">
            <h2 class="li-box-title">${ICONS.user} <span>${t.onlineAccount}</span></h2>
            <button type="button" class="li-btn is-sm" id="btn-logout">${t.logout}</button>
          </div>
          <div class="li-box-body">
            <div class="inline-row" style="justify-content:space-between;">
              <strong>${escapeHtml(this.authUser.username)}</strong>
              <span class="li-badge is-accent">${t.ratingLabel}: ${Math.round(this.authUser.rating)} (${this.authUser.wins}W-${this.authUser.losses}L-${this.authUser.draws}D)</span>
            </div>
          </div>
        </div>
      `
      : `
        <div class="li-box">
          <div class="li-box-header">
            <h2 class="li-box-title">${ICONS.user} <span>${t.onlineAccount}</span></h2>
          </div>
          <div class="li-box-body online-stack">
            <label class="field">
              <span class="field-label">${t.guestName}</span>
              <input class="li-input" id="inp-guest-name" value="${escapeHtml(this.guestName)}" maxlength="24" />
            </label>
            ${signInHtml}
          </div>
        </div>
      `;

    const roomsHtml =
      this.openRooms.length === 0
        ? `<div class="li-box-body badge-muted">${t.noOpenRooms}</div>`
        : this.openRooms
            .map((r) => {
              const lName = r.light ? escapeHtml(r.light.name) : "—";
              const dName = r.dark ? escapeHtml(r.dark.name) : "—";
              const joinable = !r.light || !r.dark;
              return `
                <div class="room-row">
                  <div class="room-meta">
                    <span class="room-players">${lName} vs ${dName}</span>
                    <span class="room-sub">${escapeHtml(r.id)} • ${escapeHtml(r.time_control)} • ${r.status} • ${r.spectators} spec</span>
                  </div>
                  <div class="inline-row">
                    ${
                      joinable
                        ? `<button type="button" class="li-btn is-sm is-primary" data-join-room="${escapeHtml(r.id)}">${t.joinRoom}</button>`
                        : ""
                    }
                    <button type="button" class="li-btn is-sm" data-watch-room="${escapeHtml(r.id)}">${t.watchRoom}</button>
                  </div>
                </div>
              `;
            })
            .join("");

    const lobbyContentHtml = `
      <div class="li-box-body online-stack">
        ${
          this.onlineRoomId
            ? ""
            : `
              <div>
                <div class="badge-muted" style="margin-bottom:5px;">${t.quickMatch}</div>
                <div class="inline-row">
                  <button type="button" class="li-btn is-sm is-green" data-matchmake="12+5">12+5</button>
                  <button type="button" class="li-btn is-sm is-green" data-matchmake="5+3">5+3</button>
                  <button type="button" class="li-btn is-sm is-green" data-matchmake="3+2">3+2</button>
                </div>
              </div>
              <div class="inline-row">
                <select class="li-select" id="sel-online-tc">
                  ${["12+5", "5+3", "3+2", "unlimited"]
                    .map(
                      (tc) =>
                        `<option value="${tc}" ${this.onlineTimeControl === tc ? "selected" : ""}>${
                          tc === "unlimited" ? t.unlimited : tc
                        }</option>`,
                    )
                    .join("")}
                </select>
                <button type="button" class="li-btn is-sm" id="btn-create-private">${t.createPrivate}</button>
              </div>
              <div class="inline-row">
                <input class="li-input" id="inp-room-id" placeholder="${t.roomIdPlaceholder}" />
                <button type="button" class="li-btn is-sm is-primary" id="btn-join-id">${t.joinRoom}</button>
                <button type="button" class="li-btn is-sm" id="btn-watch-id">${t.watchRoom}</button>
              </div>
            `
        }
        <div class="inline-row" style="justify-content:space-between;">
          <span class="badge-muted">${t.openRooms}</span>
          <button type="button" class="li-btn is-sm" id="btn-refresh-lobby">${ICONS.refresh} <span>${t.refresh}</span></button>
        </div>
      </div>
      <div class="room-list">${roomsHtml}</div>
    `;

    const lbHtml =
      this.leaderboardPlayers.length === 0
        ? `<div class="li-box-body badge-muted">${t.noGamesYet}</div>`
        : `<div class="compact-table">
            ${this.leaderboardPlayers
              .slice(0, 10)
              .map(
                (p, idx) => `
                  <div class="table-row">
                    <span>#${idx + 1} <strong>${escapeHtml(p.username)}</strong></span>
                    <span class="badge-muted">${Math.round(p.rating)} (${p.wins}-${p.losses}-${p.draws})</span>
                  </div>
                `,
              )
              .join("")}
          </div>`;

    const gamesHtml =
      this.recentGames.length === 0
        ? `<div class="li-box-body badge-muted">${t.noGamesYet}</div>`
        : `<div class="compact-table">
            ${this.recentGames
              .slice(0, 8)
              .map(
                (g) => `
                  <div class="table-row">
                    <div class="room-meta">
                      <span class="room-players">${escapeHtml(g.light_name)} vs ${escapeHtml(g.dark_name)} (${escapeHtml(g.result)})</span>
                      <span class="room-sub">${escapeHtml(g.time_control)} • ${g.moves_count} plies • ${escapeHtml(g.reason)}</span>
                    </div>
                    <button type="button" class="li-btn is-sm" data-analyze-game="${escapeHtml(g.id)}">${t.analyzeGame}</button>
                  </div>
                `,
              )
              .join("")}
          </div>`;

    const tabBody =
      this.onlineSubTab === "lobby"
        ? lobbyContentHtml
        : this.onlineSubTab === "leaderboard"
          ? lbHtml
          : gamesHtml;

    this.onlinePanelEl.innerHTML = `
      ${alertHtml}
      ${inviteHtml}
      ${accountHtml}
      <div class="li-box">
        <div class="li-tabs" role="tablist">
          <button type="button" role="tab" aria-selected="${this.onlineSubTab === "lobby"}" class="li-tab ${this.onlineSubTab === "lobby" ? "is-active" : ""}" data-online-tab="lobby">${t.tabLobby}</button>
          <button type="button" role="tab" aria-selected="${this.onlineSubTab === "leaderboard"}" class="li-tab ${this.onlineSubTab === "leaderboard" ? "is-active" : ""}" data-online-tab="leaderboard">${t.tabLeaderboard}</button>
          <button type="button" role="tab" aria-selected="${this.onlineSubTab === "recent"}" class="li-tab ${this.onlineSubTab === "recent" ? "is-active" : ""}" data-online-tab="recent">${t.tabRecentGames}</button>
        </div>
        ${tabBody}
      </div>
    `;

    this.bindOnlinePanelEvents();
    if (!this.authUser && !this.onlineRoomId && !this.authPendingCredential) this.mountGoogleButton();
  }

  private bindOnlinePanelEvents(): void {
    const panel = this.onlinePanelEl;
    if (!panel) return;

    panel.querySelectorAll<HTMLButtonElement>("[data-online-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.onlineTab as "lobby" | "leaderboard" | "recent";
        if (next !== "lobby" && next !== "leaderboard" && next !== "recent") return;
        this.onlineSubTab = next;
        this.renderOnlinePanel();
      });
    });

    panel.querySelector("#btn-copy-invite")?.addEventListener("click", () => {
      if (!this.onlineRoomId) return;
      const url = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(this.onlineRoomId)}`;
      void navigator.clipboard?.writeText(url);
      this.showToast(this.t().copied);
    });
    panel.querySelector("#btn-inline-leave")?.addEventListener("click", () => {
      this.leaveOnlineRoom(true);
    });
    panel.querySelector("#btn-analyze-finished")?.addEventListener("click", () => {
      if (this.onlineState?.pdn) {
        void this.importPdnText(this.onlineState.pdn, true);
      }
    });
    panel.querySelector("#btn-review-finished")?.addEventListener("click", async () => {
      if (!this.onlineState?.pdn) return;
      if (await this.importPdnText(this.onlineState.pdn, true)) {
        await this.openReview();
      }
    });

    panel.querySelector<HTMLInputElement>("#inp-guest-name")?.addEventListener("input", (ev) => {
      this.guestName = (ev.target as HTMLInputElement).value.trim() || "Guest";
      localStorage.setItem(LS_GUEST_KEY, this.guestName);
      this.renderUserChip();
    });

    const usernameInput = panel.querySelector<HTMLInputElement>("#inp-new-username");
    usernameInput?.addEventListener("input", () => {
      this.authUsernameDraft = usernameInput.value;
    });
    usernameInput?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") this.submitUsername(usernameInput.value);
    });
    panel.querySelector("#btn-username-submit")?.addEventListener("click", () => {
      this.submitUsername(usernameInput?.value ?? this.authUsernameDraft);
    });
    panel.querySelector("#btn-username-cancel")?.addEventListener("click", () => this.cancelUsernamePrompt());
    panel.querySelector("#btn-logout")?.addEventListener("click", () => this.handleLogout());

    panel.querySelector("#btn-refresh-lobby")?.addEventListener("click", () => {
      void this.refreshOnlineLobby();
    });
    panel.querySelector<HTMLSelectElement>("#sel-online-tc")?.addEventListener("change", (ev) => {
      this.onlineTimeControl = (ev.target as HTMLSelectElement).value;
    });
    panel.querySelector("#btn-create-private")?.addEventListener("click", () => {
      void this.startOnlineRoom("private", this.onlineTimeControl);
    });
    panel.querySelectorAll<HTMLButtonElement>("[data-matchmake]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tc = btn.dataset.matchmake ?? "5+3";
        void this.startOnlineRoom("matchmake", tc);
      });
    });

    const readRoomInput = () =>
      panel.querySelector<HTMLInputElement>("#inp-room-id")?.value.trim() ?? "";
    panel.querySelector("#btn-join-id")?.addEventListener("click", () => {
      this.joinOnlineRoom(readRoomInput(), "player");
    });
    panel.querySelector("#btn-watch-id")?.addEventListener("click", () => {
      this.joinOnlineRoom(readRoomInput(), "spectator");
    });

    panel.querySelectorAll<HTMLButtonElement>("[data-join-room]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.joinOnlineRoom(btn.dataset.joinRoom ?? "", "player");
      });
    });
    panel.querySelectorAll<HTMLButtonElement>("[data-watch-room]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.joinOnlineRoom(btn.dataset.watchRoom ?? "", "spectator");
      });
    });
    panel.querySelectorAll<HTMLButtonElement>("[data-analyze-game]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.analyzeGame;
        if (!id) return;
        try {
          const detail = await this.online.gamePdn(id);
          await this.importPdnText(detail.pdn, true);
        } catch (err) {
          this.showToast(err instanceof Error ? err.message : String(err));
        }
      });
    });
  }

  private renderEvalBar(): void {
    if (this.isPageMode()) return;
    const showEval = this.shouldShowEvalBar();
    this.boardStageEl.classList.toggle("no-eval", !showEval);

    if (this.reviewActive) {
      const pos = this.review?.positions[this.cursor];
      if (!showEval || !pos) {
        this.evalFill.style.height = "50%";
        this.evalTopLabel.textContent = "0.0";
        this.evalBottomLabel.textContent = "";
        return;
      }
      const lightPct = evalToLightPercent(pos.scoreLightCp);
      this.evalFill.style.height = `${this.orientation === "light" ? lightPct : 100 - lightPct}%`;
      const text = formatPositionEval(pos);
      const lightAhead = pos.scoreLightCp >= 0;
      const atBottom = lightAhead === (this.orientation === "light");
      this.evalBottomLabel.textContent = atBottom ? text : "";
      this.evalTopLabel.textContent = atBottom ? "" : text;
      return;
    }

    const topLine = this.lastAnalysis?.lines[0];
    const snap = this.currentSnapshot;
    if (!showEval || !topLine || !snap) {
      this.evalFill.style.height = "50%";
      this.evalTopLabel.textContent = "0.0";
      this.evalBottomLabel.textContent = "";
      return;
    }

    const lightPct = evalToLightPercent(topLine.score_light_cp);
    const fillPct = this.orientation === "light" ? lightPct : 100 - lightPct;
    this.evalFill.style.height = `${fillPct}%`;

    const formatted = formatEvalLight(topLine.score_light_cp, topLine.mate_in, snap.side_to_move);
    if (topLine.score_light_cp >= 0) {
      this.evalBottomLabel.textContent = this.orientation === "light" ? formatted : "";
      this.evalTopLabel.textContent = this.orientation === "light" ? "" : formatted;
    } else {
      this.evalTopLabel.textContent = this.orientation === "light" ? formatted : "";
      this.evalBottomLabel.textContent = this.orientation === "light" ? "" : formatted;
    }
  }

  private renderAnalysisPanel(): void {
    if (this.isPageMode()) return;
    if (
      this.reviewActive ||
      (this.mode === "online" && this.onlineState?.status === "active") ||
      this.mode === "puzzles" ||
      this.mode === "trainer" ||
      this.mode === "basics" ||
      (this.mode === "practice" && !this.practiceLiveEval)
    ) {
      this.analysisPanelEl.style.display = "none";
      return;
    }
    this.analysisPanelEl.style.display = "";

    const t = this.t();
    const maxHw =
      typeof navigator !== "undefined" && navigator.hardwareConcurrency
        ? Math.max(8, Math.min(16, navigator.hardwareConcurrency))
        : 8;
    if (this.analysisThreads > maxHw) {
      this.analysisThreads = maxHw;
    }
    const timeIdx = timeMsToSliderIndex(this.analysisTimeMs);

    if (!this.analysisPanelEl.querySelector("#engine-controls-slot")) {
      this.analysisPanelEl.innerHTML = `
        <div class="engine-head">
          <div class="engine-head-left" id="engine-head-left"></div>
          <div class="engine-head-right">
            <button
              type="button"
              role="switch"
              aria-checked="${this.analysisEnabled}"
              class="li-switch ${this.analysisEnabled ? "is-on" : ""}"
              id="btn-toggle-engine"
              title="${escapeHtml(this.analysisEnabled ? t.engineOn : t.engineOff)}"
            ></button>
          </div>
        </div>
        <div class="engine-stats" id="engine-stats-slot"></div>
        <div class="engine-controls" id="engine-controls-slot">
          <div class="engine-slider-row">
            <label for="inp-multipv">${escapeHtml(t.multiPvLabel)}</label>
            <input id="inp-multipv" type="range" class="li-slider" min="1" max="${MAX_MULTI_PV}" step="1" value="${this.analysisMultiPv}" />
            <span class="engine-slider-val" id="val-multipv">${this.analysisMultiPv}</span>
          </div>
          <div class="engine-slider-row">
            <label for="inp-threads">${escapeHtml(t.maxThreads)}</label>
            <input id="inp-threads" type="range" class="li-slider" min="1" max="${maxHw}" step="1" value="${this.analysisThreads}" />
            <span class="engine-slider-val" id="val-threads">${this.analysisThreads}</span>
          </div>
          <div class="engine-slider-row">
            <label for="inp-depth">${escapeHtml(t.maxDepthLabel)}</label>
            <input id="inp-depth" type="range" class="li-slider" min="1" max="${MAX_ANALYSIS_DEPTH}" step="1" value="${this.analysisDepth}" />
            <span class="engine-slider-val" id="val-depth">${this.analysisDepth}</span>
          </div>
          <div class="engine-slider-row">
            <label for="inp-time-ms">${escapeHtml(t.maxTimeMsLabel)}</label>
            <input id="inp-time-ms" type="range" class="li-slider" min="0" max="${ANALYSIS_TIME_STEPS_MS.length - 1}" step="1" value="${timeIdx}" />
            <span class="engine-slider-val" id="val-time-ms">${escapeHtml(formatAnalysisTime(this.analysisTimeMs))}</span>
          </div>
        </div>
        <div class="pv-list" id="pv-list-slot">
          <button type="button" class="pv-row" data-pv-slot="0" hidden>
            <span class="pv-score"></span>
            <span class="pv-line"></span>
          </button>
          <button type="button" class="pv-row" data-pv-slot="1" hidden>
            <span class="pv-score"></span>
            <span class="pv-line"></span>
          </button>
          <button type="button" class="pv-row" data-pv-slot="2" hidden>
            <span class="pv-score"></span>
            <span class="pv-line"></span>
          </button>
          <button type="button" class="pv-row" data-pv-slot="3" hidden>
            <span class="pv-score"></span>
            <span class="pv-line"></span>
          </button>
          <button type="button" class="pv-row" data-pv-slot="4" hidden>
            <span class="pv-score"></span>
            <span class="pv-line"></span>
          </button>
          <div class="pv-placeholder" id="pv-placeholder" hidden></div>
        </div>
      `;

      this.analysisPanelEl.querySelector("#btn-toggle-engine")?.addEventListener("click", () => {
        this.analysisEnabled = !this.analysisEnabled;
        if (!this.analysisEnabled) {
          this.cancelAnalysis();
        }
        this.board.setArrows(this.computeBoardArrows());
        this.renderEvalBar();
        this.renderAnalysisPanel();
        if (this.analysisEnabled && this.shouldRecalculateWhenIdle()) {
          void this.triggerAnalysisIfEnabled(true);
        }
      });

      const threadsInput = this.analysisPanelEl.querySelector<HTMLInputElement>("#inp-threads");
      const threadsVal = this.analysisPanelEl.querySelector<HTMLElement>("#val-threads");
      threadsInput?.addEventListener("input", () => {
        const val = Math.max(1, Math.min(maxHw, Math.round(Number(threadsInput.value) || 1)));
        this.analysisThreads = val;
        if (threadsVal) threadsVal.textContent = String(val);
      });
      threadsInput?.addEventListener("change", () => {
        const val = Math.max(1, Math.min(maxHw, Math.round(Number(threadsInput.value) || 1)));
        const prevThreads = this.committedAnalysisThreads;
        this.analysisThreads = val;
        this.committedAnalysisThreads = val;
        if (threadsVal) threadsVal.textContent = String(val);
        if (this.analysisEnabled && this.analysisBusy && val !== prevThreads) {
          void this.triggerAnalysisIfEnabled();
        }
      });

      const depthInput = this.analysisPanelEl.querySelector<HTMLInputElement>("#inp-depth");
      const depthVal = this.analysisPanelEl.querySelector<HTMLElement>("#val-depth");
      depthInput?.addEventListener("input", () => {
        const val = Math.max(
          1,
          Math.min(MAX_ANALYSIS_DEPTH, Math.round(Number(depthInput.value) || 1)),
        );
        this.analysisDepth = val;
        if (depthVal) depthVal.textContent = String(val);
      });
      depthInput?.addEventListener("change", () => {
        const val = Math.max(
          1,
          Math.min(MAX_ANALYSIS_DEPTH, Math.round(Number(depthInput.value) || 1)),
        );
        this.analysisDepth = val;
        this.committedAnalysisDepth = val;
        if (depthVal) depthVal.textContent = String(val);
        if (!this.analysisEnabled) return;

        if (this.analysisBusy) {
          if (val > this.activeWorkerMaxDepth) {
            // Let the running worker batch finish with TT intact, then resume deeper.
            this.renderAnalysisPanel();
          } else if (this.lastAnalysis && this.lastAnalysis.depth >= val) {
            this.stopRunningAnalysisKeepResult("depth");
          } else {
            this.renderAnalysisPanel();
          }
        } else if (this.shouldRecalculateWhenIdle()) {
          void this.triggerAnalysisIfEnabled(true);
        } else {
          this.renderAnalysisPanel();
        }
      });

      const multiPvInput = this.analysisPanelEl.querySelector<HTMLInputElement>("#inp-multipv");
      const multiPvVal = this.analysisPanelEl.querySelector<HTMLElement>("#val-multipv");
      const readMultiPv = () =>
        Math.max(1, Math.min(MAX_MULTI_PV, Math.round(Number(multiPvInput?.value) || 1)));
      multiPvInput?.addEventListener("input", () => {
        if (multiPvVal) multiPvVal.textContent = String(readMultiPv());
      });
      multiPvInput?.addEventListener("change", () => {
        const val = readMultiPv();
        if (multiPvVal) multiPvVal.textContent = String(val);
        if (val === this.analysisMultiPv) return;
        this.analysisMultiPv = val;
        this.lastAnalysis = null;
        this.lastAnalysisCanResume = false;
        this.renderAnalysisPanel();
        if (this.analysisEnabled) {
          void this.triggerAnalysisIfEnabled();
        }
      });

      const timeInput = this.analysisPanelEl.querySelector<HTMLInputElement>("#inp-time-ms");
      const timeVal = this.analysisPanelEl.querySelector<HTMLElement>("#val-time-ms");
      const readSliderTime = () => {
        const idx = Math.max(
          0,
          Math.min(ANALYSIS_TIME_STEPS_MS.length - 1, Math.round(Number(timeInput?.value) || 0)),
        );
        return ANALYSIS_TIME_STEPS_MS[idx] ?? 1500;
      };
      timeInput?.addEventListener("input", () => {
        this.analysisTimeMs = readSliderTime();
        if (timeVal) timeVal.textContent = formatAnalysisTime(this.analysisTimeMs);
      });
      timeInput?.addEventListener("change", () => {
        const nextTimeMs = readSliderTime();
        this.analysisTimeMs = nextTimeMs;
        this.committedAnalysisTimeMs = nextTimeMs;
        if (timeVal) timeVal.textContent = formatAnalysisTime(this.analysisTimeMs);
        if (!this.analysisEnabled) return;

        if (this.analysisBusy) {
          if (
            effectiveAnalysisTimeMs(nextTimeMs) >
            effectiveAnalysisTimeMs(this.activeWorkerMaxTimeMs)
          ) {
            // Let the running worker batch finish with TT intact, then resume with extra time.
            this.clearAnalysisDeadlineTimer();
          } else if (nextTimeMs === 0) {
            this.clearAnalysisDeadlineTimer();
          } else {
            const elapsed = performance.now() - this.analysisStartPerf;
            if (elapsed >= nextTimeMs) {
              if (this.lastAnalysis && this.lastAnalysis.lines.length > 0) {
                this.stopRunningAnalysisKeepResult("timeout");
              } else {
                this.scheduleAnalysisDeadline(10);
              }
            } else {
              this.scheduleAnalysisDeadline(nextTimeMs - elapsed);
            }
          }
        } else if (this.shouldRecalculateWhenIdle()) {
          void this.triggerAnalysisIfEnabled(true);
        }
      });

      this.analysisPanelEl.querySelectorAll<HTMLButtonElement>("[data-pv-slot]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          // Clicking move N of a line plays moves 1..N, like Lichess.
          const slot = Number(btn.dataset.pvSlot);
          const moveEl = ev.target instanceof Element ? ev.target.closest<HTMLElement>("[data-pv-i]") : null;
          const upTo = moveEl ? Number(moveEl.dataset.pvI) : 0;
          const line = this.lastAnalysis?.lines[slot];
          if (line && this.canHumanMoveNow()) {
            void this.playPrincipalVariation(line.pv_notations.slice(0, upTo + 1));
          }
        });
      });
    }

    const snap = this.currentSnapshot;
    const res = this.lastAnalysis;
    const topLine = res?.lines[0];
    const nps = res && this.lastAnalysisMs > 0 ? Math.round((res.nodes * 1000) / this.lastAnalysisMs) : 0;

    const evalText =
      this.analysisEnabled && topLine && snap
        ? formatEvalLight(topLine.score_light_cp, topLine.mate_in, snap.side_to_move)
        : this.analysisEnabled
          ? this.engineLoadError
            ? "!"
            : "…"
          : "—";

    const metaText = !this.analysisEnabled
      ? t.engineOff
      : this.engineLoadError
        ? t.engineLoadError
        : !snap && this.mode !== "online"
          ? t.engineLoading
          : this.analysisBusy
            ? res && res.depth > 0
              ? `d${res.depth}/${this.analysisDepth} • ${this.committedAnalysisThreads}T • ${t.engineThinking}`
              : t.engineThinking
            : res
              ? `d${res.depth}/${this.analysisDepth} • ${this.committedAnalysisThreads}T`
              : t.engineAnalysis;

    const headLeftEl = this.analysisPanelEl.querySelector<HTMLElement>("#engine-head-left");
    if (headLeftEl) {
      headLeftEl.innerHTML = `
        <span class="engine-eval-big">${escapeHtml(evalText)}</span>
        <span class="engine-meta">${escapeHtml(metaText)}</span>
      `;
    }

    const toggleBtn = this.analysisPanelEl.querySelector<HTMLButtonElement>("#btn-toggle-engine");
    if (toggleBtn) {
      toggleBtn.classList.toggle("is-on", this.analysisEnabled);
      toggleBtn.setAttribute("aria-checked", String(this.analysisEnabled));
      toggleBtn.title = this.analysisEnabled ? t.engineOn : t.engineOff;
    }

    const statsEl = this.analysisPanelEl.querySelector<HTMLElement>("#engine-stats-slot");
    const controlsEl = this.analysisPanelEl.querySelector<HTMLElement>("#engine-controls-slot");
    const pvListEl = this.analysisPanelEl.querySelector<HTMLElement>("#pv-list-slot");

    if (controlsEl) {
      controlsEl.hidden = !this.analysisEnabled;
    }

    if (statsEl) {
      statsEl.hidden = !this.analysisEnabled;
      if (this.analysisEnabled) {
        const nodesFull = res ? res.nodes.toLocaleString() : "0";
        const npsFull = res ? nps.toLocaleString() : "0";
        const nodesText = res ? formatCompactCount(res.nodes) : "0";
        const npsText = res ? formatCompactCount(nps) : "0";
        const depthText = res ? `${res.depth}/${this.analysisDepth}` : `0/${this.analysisDepth}`;
        const timeText = res && this.lastAnalysisMs > 0 ? formatElapsedMs(this.lastAnalysisMs) : "—";
        statsEl.innerHTML = `
          <span>${escapeHtml(t.depth)}: <strong>${depthText}</strong></span>
          <span title="${nodesFull} ${escapeHtml(t.nodesExplored)}"><strong>${nodesText}</strong> ${escapeHtml(t.nodesExplored)}</span>
          <span title="${npsFull} ${escapeHtml(t.nps)}"><strong>${npsText}</strong> ${escapeHtml(t.nps)}</span>
          <span><strong>${timeText}</strong></span>
        `;
      }
    }

    if (pvListEl) {
      pvListEl.hidden = !this.analysisEnabled;
      if (this.analysisEnabled) {
        const rows = pvListEl.querySelectorAll<HTMLButtonElement>("[data-pv-slot]");
        const placeholderEl = pvListEl.querySelector<HTMLElement>("#pv-placeholder");
        if (res && snap && res.lines.length > 0) {
          if (placeholderEl) placeholderEl.hidden = true;
          const lines = res.lines.slice(0, this.analysisMultiPv);
          rows.forEach((btn, idx) => {
            const line = lines[idx];
            const scoreEl = btn.querySelector<HTMLElement>(".pv-score");
            const lineEl = btn.querySelector<HTMLElement>(".pv-line");
            btn.hidden = idx >= this.analysisMultiPv;
            if (line) {
              const badge = formatEvalLight(line.score_light_cp, line.mate_in, snap.side_to_move);
              const scoreCls = line.score_light_cp >= 0 ? "is-light" : "is-dark";
              const bestToken = line.pv_notations[0] ?? "";
              btn.classList.remove("is-empty");
              btn.removeAttribute("aria-hidden");
              btn.disabled = false;
              btn.dataset.pvMove = bestToken;
              if (scoreEl) {
                scoreEl.className = `pv-score ${scoreCls}`;
                scoreEl.textContent = badge;
              }
              if (lineEl) {
                lineEl.innerHTML = line.pv_notations
                  .map((tok, i) => `<span class="pv-move" data-pv-i="${i}">${escapeHtml(tok)}</span>`)
                  .join(" ");
              }
            } else {
              btn.classList.add("is-empty");
              btn.setAttribute("aria-hidden", "true");
              btn.disabled = true;
              delete btn.dataset.pvMove;
              if (scoreEl) {
                scoreEl.className = "pv-score";
                scoreEl.textContent = "";
              }
              if (lineEl) {
                lineEl.textContent = "";
              }
            }
          });
        } else {
          rows.forEach((btn) => {
            btn.hidden = true;
            delete btn.dataset.pvMove;
          });
          if (placeholderEl) {
            placeholderEl.hidden = false;
            placeholderEl.style.height = `${this.analysisMultiPv * 32}px`;
            placeholderEl.textContent = this.engineLoadError
              ? `${t.engineLoadError}: ${this.engineLoadError}`
              : !snap && this.mode !== "online"
                ? t.engineLoading
                : this.analysisBusy
                  ? t.engineThinking
                  : "—";
          }
        }
      }
    }
  }

  /** Play a sequence of engine-suggested moves from the current position (a new variation on the tree). */
  private async playPrincipalVariation(notations: string[]): Promise<void> {
    for (const tok of notations) {
      if (!this.currentSnapshot) return;
      if (!this.currentSnapshot.legal_moves.some((m) => m.long_notation === tok)) return;
      await this.commitNotation(tok);
    }
  }

  private async loadOpeningLine(lineId: string): Promise<void> {
    const line = OPENING_BOOK.find((l) => l.id === lineId);
    if (!line) return;
    this.initialBootCancelled = true;
    this.clearResignConfirm(false);
    this.cancelAnalysis();
    void this.engine.clearCache();
    this.stopClock();
    this.forcedOutcome = null;
    this.lastAnalysis = null;
    this.lastAnalysisMs = 0;

    try {
      const startSnap = await this.engine.inspect();
      const timeline: HistoryEntry[] = [
        { fen: startSnap.fen, hash: startSnap.hash, notation: null, lastMove: null },
      ];
      let curFen = startSnap.fen;
      let curSnap = startSnap;
      const hashes = [startSnap.hash];

      for (const moveTok of line.moves) {
        const res = await this.engine.applyMove(curFen, moveTok, hashes);
        timeline.push({
          fen: res.snapshot.fen,
          hash: res.snapshot.hash,
          notation: res.notation,
          lastMove: { from: res.applied.from, to: res.applied.to, path: res.applied.path },
        });
        curFen = res.snapshot.fen;
        curSnap = res.snapshot;
        hashes.push(res.snapshot.hash);
      }

      this.timeline = timeline;
      this.cursor = timeline.length - 1;
      this.currentSnapshot = curSnap;
      this.syncBoard();
      this.refreshPanels();
      void this.triggerAnalysisIfEnabled();
    } catch (err) {
      this.handleEngineError(err);
    }
  }

  private renderOpeningPanel(): void {
    if (!this.openingPanelEl || this.mode !== "analysis") return;
    const t = this.t();
    const isTh = this.locale === "th";

    const startFen = this.timeline[0]?.fen ?? "";
    const startDefault =
      startFen.startsWith("W:W1,2,3,4,5,6,7,8:B25,26,27,28,29,30,31,32");
    const playedNotations = startDefault
      ? this.timeline.slice(1, this.cursor + 1).map((e) => e.notation ?? "").filter(Boolean)
      : [];
    const renderKey = `${this.locale}|${startDefault}|${playedNotations.join(",")}`;
    if (this.openingPanelEl.dataset.renderKey === renderKey && this.openingPanelEl.childElementCount > 0) {
      return;
    }
    this.openingPanelEl.dataset.renderKey = renderKey;

    const match = matchOpeningHistory(playedNotations);
    const formationTitle = match.matchedFormation
      ? `${isTh ? match.matchedFormation.nameTh : match.matchedFormation.nameEn}`
      : match.activeLine
        ? `${isTh ? match.activeLine.nameTh : match.activeLine.nameEn}`
        : null;

    const noteText = match.activeLine
      ? isTh
        ? match.activeLine.noteTh
        : match.activeLine.noteEn
      : match.matchedFormation
        ? isTh
          ? match.matchedFormation.summaryTh
          : match.matchedFormation.summaryEn
        : playedNotations.length === 0
          ? t.openingStartHint
          : t.outOfBook;

    const formationHtml = `
      <div class="opening-formation-box">
        <div class="status-strip-row" style="margin-bottom:3px;">
          <span class="opening-formation-title" style="margin:0;">${escapeHtml(formationTitle ?? t.openingExplorer)}</span>
          <span class="li-badge">${match.matchingLines.length} ${t.openingLinesCount}</span>
        </div>
        <div class="opening-note">${escapeHtml(noteText)}</div>
      </div>
    `;

    const movesHtml =
      match.nextMoves.length > 0
        ? `<div>
            ${match.nextMoves
              .map((bm) => {
                const topLine = bm.lines[0];
                const label = topLine
                  ? isTh
                    ? `${topLine.nameTh} • ${topLine.variationTh}`
                    : `${topLine.nameEn} • ${topLine.variationEn}`
                  : "";
                return `
                  <button type="button" class="book-row" data-book-move="${escapeHtml(bm.notation)}">
                    <span class="book-not">${escapeHtml(bm.notation)}</span>
                    <span class="book-name">${escapeHtml(label)}</span>
                    <span class="book-count">${bm.lineCount} ${t.openingLinesCount}</span>
                  </button>
                `;
              })
              .join("")}
          </div>`
        : "";

    const chipsHtml = `
      <div class="formation-chips">
        ${FORMATIONS.map((f) => {
          const firstLine = OPENING_BOOK.find((l) => l.formationId === f.id);
          const isActive = match.matchedFormation?.id === f.id;
          return `<button type="button" class="formation-chip ${isActive ? "is-active" : ""}" data-formation-line="${escapeHtml(
            firstLine?.id ?? "",
          )}">${escapeHtml(isTh ? f.nameTh : f.nameEn)}</button>`;
        }).join("")}
      </div>
    `;

    this.openingPanelEl.innerHTML = `
      ${formationHtml}
      ${movesHtml}
      ${chipsHtml}
    `;

    this.openingPanelEl.querySelectorAll<HTMLButtonElement>("[data-book-move]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tok = btn.dataset.bookMove;
        if (tok && this.canHumanMoveNow()) {
          void this.commitNotation(tok);
        }
      });
    });

    this.openingPanelEl.querySelectorAll<HTMLButtonElement>("[data-formation-line]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const lineId = btn.dataset.formationLine;
        if (lineId) void this.loadOpeningLine(lineId);
      });
    });
  }

  private renderMovesPanel(): void {
    const t = this.t();
    const moves = this.timeline.slice(1);
    let tableInnerHtml = "";
    const tree = this.reviewActive ? null : this.syncTree();
    const currentNodeId = this.timeline[this.cursor]?.nodeId;
    const showTree = Boolean(tree?.hasVariations()) && currentNodeId !== undefined;
    if (showTree && tree && currentNodeId !== undefined) {
      tableInnerHtml = renderMoveListHtml(tree, { currentId: currentNodeId, escape: escapeHtml });
    } else if (moves.length === 0) {
      const emptyMsg = this.timeline[0]?.fen.startsWith("B:") ? t.noMovesYetDark : t.noMovesYet;
      tableInnerHtml = `<div class="moves-empty">${escapeHtml(emptyMsg)}</div>`;
    } else {
      for (let i = 0; i < moves.length; i += 2) {
        const moveNum = Math.floor(i / 2) + 1;
        const lightPly = i + 1;
        const darkPly = i + 2;
        const lightTok = moves[i]?.notation ?? "";
        const darkTok = moves[i + 1]?.notation ?? "";
        const lightIcon = this.reviewIconHtml(lightPly);
        const darkIcon = this.reviewIconHtml(darkPly);
        tableInnerHtml += `
          <span class="move-num">${moveNum}.</span>
          <button type="button" class="move-cell ${this.cursor === lightPly ? "is-current" : ""}" data-ply="${lightPly}">${lightIcon}${escapeHtml(lightTok)}</button>
          ${
            darkTok
              ? `<button type="button" class="move-cell ${this.cursor === darkPly ? "is-current" : ""}" data-ply="${darkPly}">${darkIcon}${escapeHtml(darkTok)}</button>`
              : `<span class="move-cell"></span>`
          }
        `;
      }
    }

    const onSide = tree && currentNodeId !== undefined && this.cursor > 0;
    const toolsHtml = onSide
      ? `
        <div class="moves-tools">
          ${
            tree && !tree.isOnMainLine(currentNodeId)
              ? `<button type="button" class="li-btn is-sm" id="btn-var-promote">${escapeHtml(t.varPromote)}</button>`
              : ""
          }
          ${
            showTree
              ? `<button type="button" class="li-btn is-sm" id="btn-var-delete">${escapeHtml(t.varDelete)}</button>`
              : ""
          }
        </div>`
      : "";

    this.movesPanelEl.innerHTML = `
      <div class="moves-wrap">
        <div class="moves-table ${this.reviewActive && this.review ? "has-review" : ""}">${tableInnerHtml}</div>
      </div>
      ${toolsHtml}
    `;
    this.movesPanelEl.querySelector("#btn-var-promote")?.addEventListener("click", () => {
      void this.promoteCurrentNode();
    });
    this.movesPanelEl.querySelector("#btn-var-delete")?.addEventListener("click", () => {
      void this.deleteCurrentNode();
    });
    this.movesPanelEl.querySelectorAll<HTMLButtonElement>("[data-node]").forEach((btn) => {
      btn.addEventListener("click", () => {
        void this.selectTreeNode(Number(btn.dataset.node));
      });
    });

    this.movesPanelEl.querySelectorAll<HTMLButtonElement>("[data-ply]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.cursor = Number(btn.dataset.ply);
        void this.inspectCursor();
      });
    });

    // Update replay bar disabled states
    const atStart = this.cursor === 0;
    const atEnd = this.cursor >= this.timeline.length - 1;
    const navStart = this.root.querySelector<HTMLButtonElement>("#nav-start");
    const navPrev = this.root.querySelector<HTMLButtonElement>("#nav-prev");
    const navNext = this.root.querySelector<HTMLButtonElement>("#nav-next");
    const navEnd = this.root.querySelector<HTMLButtonElement>("#nav-end");
    if (navStart) navStart.disabled = atStart;
    if (navPrev) navPrev.disabled = atStart;
    if (navNext) navNext.disabled = atEnd;
    if (navEnd) navEnd.disabled = atEnd;
    this.syncActionButtons();

    // Auto-scroll current move inside .moves-wrap only (never jumps outer page)
    const wrap = this.movesPanelEl.querySelector<HTMLElement>(".moves-wrap");
    const currentCell = wrap?.querySelector<HTMLElement>(".move-cell.is-current");
    if (wrap && currentCell) {
      const wrapRect = wrap.getBoundingClientRect();
      const cellRect = currentCell.getBoundingClientRect();
      if (cellRect.top < wrapRect.top) {
        wrap.scrollTop -= wrapRect.top - cellRect.top + 4;
      } else if (cellRect.bottom > wrapRect.bottom) {
        wrap.scrollTop += cellRect.bottom - wrapRect.bottom + 4;
      }
    }
  }

  // --- Game Review (post-game analysis with move classification) ---

  /** Review needs a finished game (or the analysis board) with at least one move and a synced timeline. */
  private canReviewNow(): boolean {
    if (
      this.mode === "online" ||
      this.mode === "basics" ||
      this.mode === "puzzles" ||
      this.mode === "trainer" ||
      this.mode === "practice"
    ) {
      return false;
    }
    if (this.aiThinking || !this.currentSnapshot) return false;
    if (this.timeline.length < 2 || this.timeline.some((e) => !e.fen)) return false;
    return this.mode === "analysis" || this.effectiveOutcome().type !== "ongoing";
  }

  /** Open the review panel for the current timeline and start the engine pass. */
  private async openReview(): Promise<boolean> {
    if (this.reviewActive) return true;
    if (this.timeline.length < 2) {
      this.showToast(this.t().reviewNeedMoves);
      return false;
    }
    if (!this.canReviewNow()) {
      this.showToast(this.t().reviewGameOngoing);
      return false;
    }
    this.cancelAnalysis();
    this.clearResignConfirm(false);
    this.stopClock();
    this.reviewPrevAnalysisEnabled = this.analysisEnabled;
    this.analysisEnabled = false;
    this.reviewActive = true;
    this.lastAnalysis = null;
    this.syncNavMenus();
    this.syncBoard();
    this.refreshPanels();
    this.reviewPanelEl.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    void this.startReviewRun();
    return true;
  }

  /** Drop all review state without touching the UI (callers re-render themselves). */
  private resetReviewState(): void {
    this.reviewSeq += 1;
    this.engine.cancelReview();
    if (this.reviewActive) {
      this.analysisEnabled = this.reviewPrevAnalysisEnabled;
    }
    this.reviewActive = false;
    this.reviewStatus = "idle";
    this.reviewError = null;
    this.reviewProgress = { done: 0, total: 0 };
    this.review = null;
  }

  private closeReview(): void {
    if (!this.reviewActive) return;
    this.resetReviewState();
    this.syncNavMenus();
    this.syncBoard();
    this.refreshPanels();
    void this.triggerAnalysisIfEnabled();
  }

  private cancelReviewRun(): void {
    if (this.reviewStatus !== "running") return;
    this.reviewSeq += 1;
    this.engine.cancelReview();
    this.reviewStatus = "idle";
    this.renderReviewPanel();
  }

  private async startReviewRun(): Promise<void> {
    const seq = ++this.reviewSeq;
    this.engine.cancelReview();
    const plies = this.timeline.map((e) => ({ fen: e.fen, hash: e.hash, notation: e.notation }));
    const preset = REVIEW_PRESETS.find((p) => p.id === this.reviewPresetId) ?? REVIEW_PRESETS[1];
    const cores = typeof navigator !== "undefined" ? navigator.hardwareConcurrency || 4 : 4;

    this.review = null;
    this.reviewError = null;
    this.reviewStatus = "running";
    this.reviewProgress = { done: 0, total: plies.length };
    this.renderReviewPanel();
    this.syncBoard();
    this.renderEvalBar();
    this.renderMovesPanel();

    try {
      const result = await runGameReview(this.engine, plies, {
        preset,
        lanes: Math.max(1, Math.min(4, Math.floor(cores / 2))),
        useBook: plies[0]?.fen === WHITE_FIRST_START_FEN,
        isCancelled: () => seq !== this.reviewSeq,
        onProgress: (p) => {
          if (seq !== this.reviewSeq) return;
          this.reviewProgress = p;
          this.updateReviewProgressUi();
        },
      });
      if (seq !== this.reviewSeq) return;
      this.review = result;
      this.reviewStatus = "done";
    } catch (err) {
      if (
        seq !== this.reviewSeq ||
        err instanceof ReviewCancelledError ||
        err instanceof AnalysisCancelledError
      ) {
        return;
      }
      this.reviewStatus = "error";
      this.reviewError = err instanceof Error ? err.message : String(err);
      this.handleEngineError(err);
    }
    this.syncBoard();
    this.renderEvalBar();
    this.renderReviewPanel();
    this.renderMovesPanel();
  }

  private updateReviewProgressUi(): void {
    const { done, total } = this.reviewProgress;
    const fill = this.reviewPanelEl.querySelector<HTMLElement>(".rv-progress-fill");
    const label = this.reviewPanelEl.querySelector<HTMLElement>("[data-review-progress-label]");
    if (fill) fill.style.width = `${total > 0 ? Math.round((done / total) * 100) : 0}%`;
    if (label) label.textContent = `${done} / ${total}`;
  }

  private reviewIconHtml(ply: number): string {
    if (!this.reviewActive || !this.review) return "";
    const mv = this.review.moves.find((m) => m.ply === ply);
    if (!mv) return "";
    return classIconHtml(mv.cls, this.t().reviewClass[mv.cls]);
  }

  private renderReviewPanel(): void {
    const el = this.reviewPanelEl;
    if (!el) return;
    this.syncNavMenus();
    if (!this.reviewActive) {
      el.hidden = true;
      el.innerHTML = "";
      return;
    }
    el.hidden = false;
    const t = this.t();

    const presetLabels: Record<ReviewPreset["id"], string> = {
      quick: t.reviewPresetQuick,
      standard: t.reviewPresetStandard,
      deep: t.reviewPresetDeep,
    };
    const presetsHtml = `
      <div class="rv-presets">
        <span>${escapeHtml(t.reviewDepthLabel)}</span>
        <div class="segmented-group">
          ${REVIEW_PRESETS.map(
            (p) =>
              `<button type="button" class="seg-btn ${p.id === this.reviewPresetId ? "is-active" : ""}" data-review-preset="${p.id}" title="depth ${p.maxDepth}">${escapeHtml(presetLabels[p.id])}</button>`,
          ).join("")}
        </div>
      </div>`;

    let bodyHtml = "";
    if (this.reviewStatus === "running") {
      const { done, total } = this.reviewProgress;
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      bodyHtml = `
        <div class="rv-progress" role="status">
          <div class="rv-progress-row">
            <span>${escapeHtml(t.reviewRunning)}</span>
            <span data-review-progress-label>${done} / ${total}</span>
          </div>
          <div class="rv-progress-track"><div class="rv-progress-fill" style="width:${pct}%"></div></div>
          <div><button type="button" class="li-btn is-sm" id="btn-review-cancel">${escapeHtml(t.reviewCancel)}</button></div>
        </div>`;
    } else if (this.reviewStatus === "error") {
      bodyHtml = `
        <div class="rv-error" role="alert">${escapeHtml(t.reviewFailed)}${this.reviewError ? `: ${escapeHtml(this.reviewError)}` : ""}</div>
        ${presetsHtml}
        <div><button type="button" class="li-btn is-sm is-primary" id="btn-review-rerun">${escapeHtml(t.reviewRerun)}</button></div>`;
    } else if (this.reviewStatus === "done" && this.review) {
      bodyHtml = `
        ${renderSummaryHtml(this.review, t)}
        <button type="button" class="rv-graph" id="review-graph" title="${escapeHtml(t.reviewGraph)}" aria-label="${escapeHtml(t.reviewGraph)}">
          ${renderEvalGraphSvg(this.review, this.cursor)}
        </button>
        ${renderMoveCardHtml({ review: this.review, cursor: this.cursor, t })}
        ${presetsHtml}`;
    } else {
      bodyHtml = `
        ${presetsHtml}
        <div><button type="button" class="li-btn is-sm is-primary" id="btn-review-rerun">${escapeHtml(t.reviewRerun)}</button></div>`;
    }

    el.innerHTML = `
      <div class="rv-head">
        <h2 class="rv-title">${ICONS.review}<span>${escapeHtml(t.reviewTitle)}</span></h2>
        <button type="button" class="li-btn is-sm" id="btn-review-close">${escapeHtml(t.reviewClose)}</button>
      </div>
      <div class="rv-body">${bodyHtml}</div>`;

    el.querySelector("#btn-review-close")?.addEventListener("click", () => this.closeReview());
    el.querySelector("#btn-review-cancel")?.addEventListener("click", () => this.cancelReviewRun());
    el.querySelector("#btn-review-rerun")?.addEventListener("click", () => void this.startReviewRun());
    el.querySelectorAll<HTMLButtonElement>("[data-review-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.reviewPreset as ReviewPreset["id"];
        if (id === this.reviewPresetId && this.reviewStatus === "done") return;
        this.reviewPresetId = id;
        void this.startReviewRun();
      });
    });
    el.querySelectorAll<HTMLButtonElement>("[data-review-show-best]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ply = Number(btn.dataset.reviewShowBest);
        if (!Number.isFinite(ply)) return;
        this.cursor = Math.max(0, Math.min(this.timeline.length - 1, ply));
        void this.inspectCursor();
      });
    });
    el.querySelector<HTMLButtonElement>("#review-graph")?.addEventListener("click", (ev) => {
      if (!this.review) return;
      const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
      if (rect.width <= 0) return;
      const fraction = (ev.clientX - rect.left) / rect.width;
      this.cursor = plyFromGraphFraction(fraction, this.review.positions.length);
      void this.inspectCursor();
    });
  }

  // --- Puzzles & Practice (100% offline WASM) ---

  private saveStudyProgress(): void {
    try {
      localStorage.setItem(LS_STUDY_PROGRESS_KEY, JSON.stringify(this.studyProgress));
    } catch {
      // Ignore storage quota errors
    }
  }

  private activePuzzle(): KonMakhosPuzzle {
    return KON_MAKHOS_PUZZLES[this.activePuzzleIdx] ?? KON_MAKHOS_PUZZLES[0];
  }

  private activePracticeModule(): PracticeModule {
    return PRACTICE_MODULES[this.activeModuleIdx] ?? PRACTICE_MODULES[0];
  }

  private activePracticeDrill(): PracticeDrill {
    const mod = this.activePracticeModule();
    return mod.drills[this.activeDrillIdx] ?? mod.drills[0];
  }

  private async loadPuzzle(idx: number): Promise<void> {
    this.initialBootCancelled = true;
    const safeIdx = ((idx % KON_MAKHOS_PUZZLES.length) + KON_MAKHOS_PUZZLES.length) % KON_MAKHOS_PUZZLES.length;
    this.activePuzzleIdx = safeIdx;
    this.puzzleStep = 0;
    this.puzzleStatus = "solving";
    this.puzzleShowHint = false;
    this.puzzleHintArrow = null;
    this.puzzleFailedAttempt = false;
    const seq = ++this.puzzleRunSeq;

    this.stopClock();
    this.clearResignConfirm(false);
    this.cancelAnalysis();
    this.forcedOutcome = null;
    this.aiThinking = false;
    this.lastAnalysis = null;
    this.lastAnalysisMs = 0;

    const puzzle = this.activePuzzle();
    this.seedInitialDisplayState(puzzle.fen);
    try {
      const snap = await this.engine.inspect(puzzle.fen);
      if (seq !== this.puzzleRunSeq || this.mode !== "puzzles") return;

      this.orientation = snap.side_to_move;
      this.timeline = [{ fen: snap.fen, hash: snap.hash, notation: null, lastMove: null }];
      this.cursor = 0;
      this.currentSnapshot = snap;
      this.syncBoard();
      this.refreshPanels();
    } catch (err) {
      if (seq !== this.puzzleRunSeq || this.mode !== "puzzles") return;
      this.handleEngineError(err);
    }
  }

  private async handlePuzzleUserMove(move: MoveDto): Promise<void> {
    if (!this.currentSnapshot) return;
    const puzzle = this.activePuzzle();
    const expected = puzzle.solution[this.puzzleStep];
    if (!expected) return;

    const isCorrect =
      move.long_notation === expected ||
      move.notation === expected ||
      move.short_notation === expected;

    if (!isCorrect) {
      this.puzzleStatus = "wrong";
      if (!this.puzzleFailedAttempt) {
        this.puzzleFailedAttempt = true;
        this.studyProgress.puzzleRating = Math.max(800, this.studyProgress.puzzleRating - 12);
        this.saveStudyProgress();
      }
      this.syncBoard();
      this.renderStudyPanel();
      return;
    }

    this.puzzleHintArrow = null;
    this.puzzleShowHint = false;
    this.puzzleStatus = "solving";
    const seq = ++this.puzzleRunSeq;
    await this.commitNotation(move.long_notation);
    if (seq !== this.puzzleRunSeq || this.mode !== "puzzles") return;

    this.puzzleStep += 1;
    if (this.puzzleStep >= puzzle.solution.length) {
      this.finishPuzzleSolved(puzzle);
      return;
    }

    this.aiThinking = true;
    this.syncBoard();
    this.renderStudyPanel();

    window.setTimeout(async () => {
      if (seq !== this.puzzleRunSeq || this.mode !== "puzzles") return;
      const reply = puzzle.solution[this.puzzleStep];
      this.aiThinking = false;
      if (!reply) return;
      await this.commitNotation(reply);
      if (seq !== this.puzzleRunSeq || this.mode !== "puzzles") return;
      this.puzzleStep += 1;
      if (this.puzzleStep >= puzzle.solution.length) {
        this.finishPuzzleSolved(puzzle);
      } else {
        this.syncBoard();
        this.renderStudyPanel();
      }
    }, 240);
  }

  private finishPuzzleSolved(puzzle: KonMakhosPuzzle): void {
    this.puzzleStatus = "solved";
    if (!this.puzzleFailedAttempt && !this.studyProgress.solvedPuzzles.includes(puzzle.id)) {
      const expectedScore = 1 / (1 + Math.pow(10, (puzzle.rating - this.studyProgress.puzzleRating) / 400));
      const gain = Math.max(8, Math.round(28 * (1 - expectedScore)));
      this.studyProgress.puzzleRating += gain;
      this.studyProgress.solvedPuzzles.push(puzzle.id);
      this.saveStudyProgress();
    } else if (!this.studyProgress.solvedPuzzles.includes(puzzle.id)) {
      this.studyProgress.solvedPuzzles.push(puzzle.id);
      this.saveStudyProgress();
    }
    this.syncBoard();
    this.renderStudyPanel();
  }

  private showPuzzleHint(): void {
    if (!this.currentSnapshot) return;
    const puzzle = this.activePuzzle();
    const expected = puzzle.solution[this.puzzleStep];
    if (!expected) return;
    const match = this.currentSnapshot.legal_moves.find(
      (m) => m.long_notation === expected || m.notation === expected || m.short_notation === expected,
    );
    if (match) {
      this.puzzleHintArrow = {
        from: match.from,
        to: match.to,
        path: match.path,
        color: "#e68f00",
        opacity: 0.9,
        width: 14,
      };
    }
    this.puzzleShowHint = true;
    this.syncBoard();
    this.renderStudyPanel();
  }

  private async revealPuzzleSolution(): Promise<void> {
    const puzzle = this.activePuzzle();
    this.puzzleFailedAttempt = true;
    this.puzzleHintArrow = null;
    this.puzzleShowHint = true;
    this.aiThinking = false;
    const seq = ++this.puzzleRunSeq;

    try {
      const startSnap = await this.engine.inspect(puzzle.fen);
      if (seq !== this.puzzleRunSeq || this.mode !== "puzzles") return;
      const timeline: HistoryEntry[] = [
        { fen: startSnap.fen, hash: startSnap.hash, notation: null, lastMove: null },
      ];
      let curFen = startSnap.fen;
      let curSnap = startSnap;
      const hashes = [startSnap.hash];
      for (const tok of puzzle.solution) {
        const res = await this.engine.applyMove(curFen, tok, hashes);
        if (seq !== this.puzzleRunSeq || this.mode !== "puzzles") return;
        timeline.push({
          fen: res.snapshot.fen,
          hash: res.snapshot.hash,
          notation: res.notation,
          lastMove: { from: res.applied.from, to: res.applied.to, path: res.applied.path },
        });
        curFen = res.snapshot.fen;
        curSnap = res.snapshot;
        hashes.push(res.snapshot.hash);
      }
      this.timeline = timeline;
      this.cursor = timeline.length - 1;
      this.currentSnapshot = curSnap;
      this.puzzleStep = puzzle.solution.length;
      this.puzzleStatus = "revealed";
      this.syncBoard();
      this.refreshPanels();
    } catch (err) {
      if (seq !== this.puzzleRunSeq || this.mode !== "puzzles") return;
      this.handleEngineError(err);
    }
  }

  // --- Puzzle trainer (mined puzzles; offline WASM) ---

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => window.setTimeout(resolve, ms));
  }

  private trainerStale(seq: number): boolean {
    return seq !== this.trainerSeq || this.mode !== "trainer";
  }

  private saveTrainerProfile(): void {
    savePuzzleProfile(this.trainerProfile);
  }

  private setTrainerUrl(id: string | null): void {
    const url = new URL(window.location.href);
    if (id) {
      url.searchParams.set("puzzle", id);
      url.searchParams.delete("mode");
    } else {
      url.searchParams.delete("puzzle");
    }
    window.history.replaceState({}, "", url.toString());
  }

  private leaveTrainer(): void {
    this.trainerSeq += 1;
    this.stopTrainerTimer();
    this.trainerBusy = false;
    this.trainerHintArrow = null;
    this.trainerHintSquare = null;
    this.setTrainerUrl(null);
  }

  private async ensureTrainerDb(): Promise<PuzzleDatabase | null> {
    if (this.trainerDb) return this.trainerDb;
    this.trainerLoading = true;
    this.trainerError = null;
    this.renderStudyPanel();
    try {
      this.trainerDb = await loadPuzzleDatabase();
      this.trainerThemeCounts = {};
      for (const p of this.trainerDb.puzzles) {
        for (const th of p.themes) {
          this.trainerThemeCounts[th] = (this.trainerThemeCounts[th] ?? 0) + 1;
        }
      }
    } catch (err) {
      this.trainerError = err instanceof Error ? err.message : String(err);
    }
    this.trainerLoading = false;
    return this.trainerDb;
  }

  private async enterTrainer(): Promise<void> {
    this.initialBootCancelled = true;
    this.stopClock();
    this.cancelAnalysis();
    this.forcedOutcome = null;
    this.aiThinking = false;
    const seq = ++this.trainerSeq;
    this.trainerStatus = "loading";
    this.trainerBusy = true;
    const db = await this.ensureTrainerDb();
    if (this.trainerStale(seq)) return;
    this.renderStudyPanel();
    if (!db) return;
    const pending = this.trainerPendingId;
    this.trainerPendingId = null;
    const requested = pending ? (db.byId.get(pending) ?? null) : null;
    this.trainerTab = "rated";
    const puzzle = requested ?? this.nextTrainerPuzzle();
    if (puzzle) await this.startTrainerPuzzle(puzzle);
  }

  private nextTrainerPuzzle(): PuzzleRecord | null {
    const db = this.trainerDb;
    if (!db) return null;
    let target = this.trainerProfile.rating;
    let theme: string | null = null;
    let exclude: Set<string>;
    if (this.trainerTab === "rated") {
      theme = this.trainerTheme;
      exclude = new Set(this.trainerProfile.attempted);
      if (this.trainerPuzzle) exclude.add(this.trainerPuzzle.id);
    } else {
      target =
        this.trainerTab === "streak"
          ? streakTarget(this.trainerRunState.score)
          : stormTarget(this.trainerRunState.score);
      exclude = this.trainerRunUsed;
    }
    return pickPuzzle(db.puzzles, { target, theme, exclude });
  }

  private async startTrainerPuzzle(puzzle: PuzzleRecord): Promise<void> {
    const seq = ++this.trainerSeq;
    this.stopClock();
    this.cancelAnalysis();
    this.forcedOutcome = null;
    this.aiThinking = false;
    this.trainerPuzzle = puzzle;
    this.trainerRun = new PuzzleRun(puzzle);
    this.trainerRated =
      this.trainerTab === "rated" && !this.trainerProfile.attempted.includes(puzzle.id);
    this.trainerDelta = null;
    this.trainerResultRecorded = false;
    this.trainerHintArrow = null;
    this.trainerHintSquare = null;
    this.trainerBusy = true;
    this.trainerStatus = "setup";
    this.trainerRunUsed.add(puzzle.id);
    this.setTrainerUrl(this.trainerTab === "rated" ? puzzle.id : null);
    this.seedInitialDisplayState(puzzle.fen);
    this.syncBoard();
    this.refreshPanels();
    try {
      const snap = await this.engine.inspect(puzzle.fen);
      if (this.trainerStale(seq)) return;
      this.orientation = puzzlePlayerColor(puzzle.fen);
      this.timeline = [{ fen: snap.fen, hash: snap.hash, notation: null, lastMove: null }];
      this.cursor = 0;
      this.currentSnapshot = snap;
      this.syncBoard();
      this.refreshPanels();
      await this.sleep(this.trainerTab === "storm" ? 150 : 650);
      if (this.trainerStale(seq)) return;
      this.trainerAnimateNext = true;
      await this.commitNotation(puzzle.setup);
      if (this.trainerStale(seq)) return;
      this.trainerBusy = false;
      this.trainerStatus = "solving";
      this.syncBoard();
      this.refreshPanels();
    } catch (err) {
      if (!this.trainerStale(seq)) this.handleEngineError(err);
    }
  }

  /** Streak / storm attempts only feed the profile's theme tally and activity calendar. */
  private recordTrainerPractice(ok: boolean): void {
    const puzzle = this.trainerPuzzle;
    if (!puzzle) return;
    this.trainerProfile = recordPuzzlePractice(this.trainerProfile, puzzle, ok);
    this.saveTrainerProfile();
  }

  private recordTrainerResult(ok: boolean): void {
    const puzzle = this.trainerPuzzle;
    if (!puzzle || this.trainerResultRecorded || this.trainerTab !== "rated") return;
    const out = recordPuzzleResult(this.trainerProfile, puzzle, ok, this.trainerRated);
    this.trainerProfile = out.profile;
    this.trainerDelta = out.item.delta;
    this.trainerResultRecorded = true;
    this.saveTrainerProfile();
  }

  private async handleTrainerUserMove(move: MoveDto): Promise<void> {
    const run = this.trainerRun;
    if (!run || !run.active || !this.currentSnapshot) return;
    const seq = this.trainerSeq;
    const wasFailed = run.failed;
    const res = run.attempt(move);

    if (res.kind === "wrong") {
      this.trainerStatus = "wrong";
      this.trainerHintArrow = {
        from: move.from,
        to: move.to,
        path: move.path,
        color: "#cc3333",
        opacity: 0.85,
        width: 14,
      };
      this.trainerHintSquare = null;
      if (!wasFailed) this.onTrainerFailed();
      this.syncBoard();
      this.renderStudyPanel();
      return;
    }

    this.trainerHintArrow = null;
    this.trainerHintSquare = null;
    this.trainerStatus = "solving";
    this.trainerBusy = true;
    await this.commitNotation(move.long_notation);
    if (this.trainerStale(seq)) return;
    if (res.reply) {
      this.syncBoard();
      this.renderStudyPanel();
      await this.sleep(this.trainerTab === "storm" ? 120 : 420);
      if (this.trainerStale(seq)) return;
      this.trainerAnimateNext = true;
      await this.commitNotation(res.reply);
      if (this.trainerStale(seq)) return;
    }
    this.trainerBusy = false;
    if (res.finished) {
      this.onTrainerSolved();
    } else {
      this.syncBoard();
      this.renderStudyPanel();
    }
  }

  /** First mistake on a puzzle. */
  private onTrainerFailed(): void {
    if (this.trainerTab === "rated") {
      this.recordTrainerResult(false);
    } else if (this.trainerTab === "streak") {
      this.recordTrainerPractice(false);
      void this.revealTrainerSolution().then(() => this.finishTrainerRun());
    } else if (this.trainerTab === "storm") {
      this.recordTrainerPractice(false);
      this.trainerRunState.mistakes += 1;
      this.trainerTimerEnd -= STORM_PENALTY_SECONDS * 1000;
      const seq = this.trainerSeq;
      this.trainerBusy = true;
      window.setTimeout(() => {
        if (this.trainerStale(seq) || !this.trainerRunState.started || this.trainerRunState.over) return;
        void this.advanceTrainerRun();
      }, 600);
    }
  }

  private onTrainerSolved(): void {
    this.trainerStatus = "solved";
    const run = this.trainerRun;
    if (this.trainerTab === "rated") {
      if (run && !run.failed) this.recordTrainerResult(true);
    } else if (this.trainerRunState.started && !this.trainerRunState.over) {
      if (run && !run.failed) this.recordTrainerPractice(true);
      this.trainerRunState.score += 1;
      const seq = this.trainerSeq;
      this.trainerBusy = true;
      window.setTimeout(
        () => {
          if (this.trainerStale(seq) || this.trainerRunState.over) return;
          void this.advanceTrainerRun();
        },
        this.trainerTab === "storm" ? 200 : 700,
      );
    }
    this.syncBoard();
    this.renderStudyPanel();
  }

  private showTrainerHint(): void {
    const run = this.trainerRun;
    if (!run || !run.active || !this.currentSnapshot) return;
    const expected = run.expected();
    const match = this.currentSnapshot.legal_moves.find((m) => m.long_notation === expected);
    if (!match) return;
    const level = run.nextHint();
    if (level === 1) {
      this.trainerHintSquare = match.from;
      this.trainerHintArrow = null;
    } else {
      this.trainerHintSquare = null;
      this.trainerHintArrow = {
        from: match.from,
        to: match.to,
        path: match.path,
        color: "#e68f00",
        opacity: 0.9,
        width: 14,
      };
    }
    this.syncBoard();
    this.renderStudyPanel();
  }

  private async revealTrainerSolution(): Promise<void> {
    const run = this.trainerRun;
    if (!run || !run.active) return;
    const seq = this.trainerSeq;
    const rest = run.reveal();
    this.recordTrainerResult(false);
    this.trainerStatus = "revealed";
    this.trainerHintArrow = null;
    this.trainerHintSquare = null;
    this.trainerBusy = true;
    this.syncBoard();
    this.renderStudyPanel();
    for (const tok of rest) {
      await this.sleep(560);
      if (this.trainerStale(seq)) return;
      this.trainerAnimateNext = true;
      await this.commitNotation(tok);
      if (this.trainerStale(seq)) return;
    }
    this.trainerBusy = false;
    this.syncBoard();
    this.renderStudyPanel();
  }

  private async advanceTrainerRun(): Promise<void> {
    const puzzle = this.nextTrainerPuzzle();
    if (puzzle) await this.startTrainerPuzzle(puzzle);
  }

  private async goToNextTrainerPuzzle(): Promise<void> {
    const puzzle = this.nextTrainerPuzzle();
    if (puzzle) await this.startTrainerPuzzle(puzzle);
  }

  private stopTrainerTimer(): void {
    if (this.trainerTimer !== null) {
      window.clearInterval(this.trainerTimer);
      this.trainerTimer = null;
    }
  }

  private async startTrainerRun(): Promise<void> {
    this.stopTrainerTimer();
    this.trainerRunUsed.clear();
    this.trainerRunState = {
      started: true,
      over: false,
      score: 0,
      mistakes: 0,
      newBest: false,
      skipAvailable: true,
      remainingMs: STORM_SECONDS * 1000,
    };
    if (this.trainerTab === "storm") {
      this.trainerTimerEnd = performance.now() + STORM_SECONDS * 1000;
      this.trainerTimer = window.setInterval(() => this.tickTrainerTimer(), 200);
    }
    await this.advanceTrainerRun();
  }

  private tickTrainerTimer(): void {
    const remaining = this.trainerTimerEnd - performance.now();
    this.trainerRunState.remainingMs = Math.max(0, remaining);
    if (remaining <= 0) {
      this.finishTrainerRun();
      return;
    }
    const clock = this.root.querySelector<HTMLElement>("#pz-storm-clock");
    if (clock) {
      const total = Math.ceil(remaining / 1000);
      clock.textContent = `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
      clock.classList.toggle("is-low", remaining <= 15_000);
    }
  }

  private finishTrainerRun(): void {
    if (!this.trainerRunState.started || this.trainerRunState.over) return;
    this.stopTrainerTimer();
    this.trainerSeq += 1;
    this.trainerBusy = true;
    const state = this.trainerRunState;
    state.over = true;
    state.remainingMs = this.trainerTab === "storm" ? 0 : state.remainingMs;
    if (this.trainerTab === "streak") {
      state.newBest = state.score > this.trainerProfile.streakRunBest;
      if (state.newBest) this.trainerProfile = { ...this.trainerProfile, streakRunBest: state.score };
    } else {
      state.newBest = state.score > this.trainerProfile.stormBest;
      if (state.newBest) this.trainerProfile = { ...this.trainerProfile, stormBest: state.score };
    }
    this.saveTrainerProfile();
    this.syncBoard();
    this.renderStudyPanel();
  }

  private setTrainerTab(tab: TrainerTab): void {
    if (tab === this.trainerTab) return;
    this.stopTrainerTimer();
    this.trainerSeq += 1;
    this.trainerTab = tab;
    this.trainerRunState = {
      started: false,
      over: false,
      score: 0,
      mistakes: 0,
      newBest: false,
      skipAvailable: true,
      remainingMs: STORM_SECONDS * 1000,
    };
    this.trainerRunUsed.clear();
    this.trainerHintArrow = null;
    this.trainerHintSquare = null;
    if (tab === "rated") {
      void this.goToNextTrainerPuzzle();
    } else {
      // Idle until "start": keep the last position on the board but frozen.
      this.setTrainerUrl(null);
      this.trainerBusy = true;
      this.syncBoard();
      this.renderStudyPanel();
    }
  }

  private trainerBestForTab(): number {
    return this.trainerTab === "streak" ? this.trainerProfile.streakRunBest : this.trainerProfile.stormBest;
  }

  private renderTrainerPanel(): void {
    if (!this.studyPanelEl) return;
    const labels = PUZZLE_LABELS[this.locale];
    const puzzle = this.trainerPuzzle;
    const run = this.trainerRunState;
    const html = renderTrainerPanelHtml(
      {
        tab: this.trainerTab,
        loading: this.trainerLoading,
        error: this.trainerError,
        puzzleId: puzzle?.id ?? null,
        puzzleRating: puzzle?.rating ?? null,
        themes: puzzle?.themes ?? [],
        playerColor: puzzle ? puzzlePlayerColor(puzzle.fen) : "light",
        status: this.trainerStatus,
        rated: this.trainerRated,
        hintLevel: this.trainerRun?.hintLevel ?? 0,
        rating: this.trainerProfile.rating,
        delta: this.trainerDelta,
        streak: this.trainerProfile.streak,
        history: this.trainerProfile.history,
        theme: this.trainerTheme,
        themeCounts: this.trainerThemeCounts,
        run: {
          started: run.started,
          over: run.over,
          score: run.score,
          best: Math.max(this.trainerBestForTab(), run.over ? run.score : 0),
          newBest: run.newBest,
          skipAvailable: run.skipAvailable,
          remainingMs: run.remainingMs,
          mistakes: run.mistakes,
        },
      },
      labels,
    );
    this.studyPanelEl.innerHTML = html;
    const el = this.studyPanelEl;
    el.querySelectorAll<HTMLButtonElement>("[data-pz-tab]").forEach((btn) => {
      btn.addEventListener("click", () => this.setTrainerTab(btn.dataset.pzTab as TrainerTab));
    });
    el.querySelectorAll<HTMLButtonElement>("[data-pz-action]").forEach((btn) => {
      btn.addEventListener("click", () => this.handleTrainerAction(btn.dataset.pzAction ?? ""));
    });
    el.querySelectorAll<HTMLButtonElement>("[data-pz-open]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = this.trainerDb?.byId.get(btn.dataset.pzOpen ?? "");
        if (!target) return;
        if (this.trainerTab !== "rated") {
          this.stopTrainerTimer();
          this.trainerTab = "rated";
        }
        void this.startTrainerPuzzle(target);
      });
    });
    el.querySelector<HTMLSelectElement>("#pz-theme-filter")?.addEventListener("change", (ev) => {
      const value = (ev.target as HTMLSelectElement).value;
      this.trainerTheme = value || null;
      void this.goToNextTrainerPuzzle();
    });
  }

  private handleTrainerAction(action: string): void {
    switch (action) {
      case "hint":
        this.showTrainerHint();
        break;
      case "solution":
        void this.revealTrainerSolution();
        break;
      case "retry":
        if (this.trainerRun?.status === "wrong") {
          this.trainerRun.status = "solving";
          this.trainerStatus = "solving";
          this.trainerHintArrow = null;
          this.trainerHintSquare = null;
          this.syncBoard();
          this.renderStudyPanel();
        }
        break;
      case "next":
        void this.goToNextTrainerPuzzle();
        break;
      case "skip":
        if (this.trainerRunState.skipAvailable && this.trainerStatus === "solving") {
          this.trainerRunState.skipAvailable = false;
          void this.advanceTrainerRun();
        }
        break;
      case "run-start":
        void this.startTrainerRun();
        break;
      case "reload":
        this.trainerError = null;
        void this.enterTrainer();
        break;
      case "copy": {
        const id = this.trainerPuzzle?.id;
        if (!id) break;
        const url = new URL(window.location.href);
        url.search = "";
        url.searchParams.set("puzzle", id);
        const labels = PUZZLE_LABELS[this.locale];
        void navigator.clipboard
          ?.writeText(url.toString())
          .then(() => this.showToast(labels.linkCopied))
          .catch(() => this.showToast(url.toString()));
        break;
      }
    }
  }

  private async loadPracticeDrill(moduleIdx: number, drillIdx: number): Promise<void> {
    this.initialBootCancelled = true;
    this.clearResignConfirm(false);
    this.activeModuleIdx = Math.max(0, Math.min(PRACTICE_MODULES.length - 1, moduleIdx));
    const mod = this.activePracticeModule();
    this.activeDrillIdx = Math.max(0, Math.min(mod.drills.length - 1, drillIdx));
    const drill = this.activePracticeDrill();
    this.orientation = drill.humanColor;
    this.practiceHintArrow = null;
    this.analysisEnabled = this.practiceLiveEval;
    this.seedInitialDisplayState(drill.fen);
    await this.startNewGame(drill.fen);
  }

  private markDrillCompleted(drillId: string): void {
    if (!this.studyProgress.completedDrills.includes(drillId)) {
      this.studyProgress.completedDrills.push(drillId);
      this.saveStudyProgress();
    }
  }

  private activeBasicsLesson(): BasicsLesson {
    return BASICS_LESSONS[this.activeBasicsLessonIdx] ?? BASICS_LESSONS[0];
  }

  private activeBasicsStep(): BasicsLessonStep {
    const lesson = this.activeBasicsLesson();
    return lesson.steps[this.activeBasicsStepIdx] ?? lesson.steps[0];
  }

  private markBasicsStepCompleted(stepId: string): void {
    if (!this.studyProgress.completedBasics.includes(stepId)) {
      this.studyProgress.completedBasics.push(stepId);
      this.saveStudyProgress();
    }
  }

  private async loadBasicsStep(lessonIdx: number, stepIdx: number): Promise<void> {
    this.initialBootCancelled = true;
    const safeLessonIdx =
      ((lessonIdx % BASICS_LESSONS.length) + BASICS_LESSONS.length) % BASICS_LESSONS.length;
    const lesson = BASICS_LESSONS[safeLessonIdx];
    const safeStepIdx = Math.max(0, Math.min(lesson.steps.length - 1, stepIdx));

    this.activeBasicsLessonIdx = safeLessonIdx;
    this.activeBasicsStepIdx = safeStepIdx;
    this.basicsStatus = "trying";
    this.basicsShowHint = false;
    this.basicsHintArrow = null;
    const seq = ++this.basicsRunSeq;

    this.stopClock();
    this.clearResignConfirm(false);
    this.cancelAnalysis();
    this.forcedOutcome = null;
    this.aiThinking = false;
    this.lastAnalysis = null;
    this.lastAnalysisMs = 0;

    const step = lesson.steps[safeStepIdx];
    this.seedInitialDisplayState(step.fen);
    try {
      const snap = await this.engine.inspect(step.fen);
      if (seq !== this.basicsRunSeq || this.mode !== "basics") return;

      this.orientation = snap.side_to_move;
      this.timeline = [{ fen: snap.fen, hash: snap.hash, notation: null, lastMove: null }];
      this.cursor = 0;
      this.currentSnapshot = snap;
      this.syncBoard();
      this.refreshPanels();
    } catch (err) {
      if (seq !== this.basicsRunSeq || this.mode !== "basics") return;
      this.handleEngineError(err);
    }
  }

  private async handleBasicsUserMove(move: MoveDto): Promise<void> {
    if (!this.currentSnapshot) return;
    const step = this.activeBasicsStep();
    const isMatch = step.acceptedMoves.some(
      (tok) =>
        tok === move.long_notation ||
        tok === move.notation ||
        tok === move.short_notation,
    );

    if (!isMatch) {
      this.basicsStatus = "wrong";
      this.syncBoard();
      this.renderStudyPanel();
      return;
    }

    this.basicsHintArrow = null;
    this.basicsShowHint = false;
    const seq = ++this.basicsRunSeq;
    await this.commitNotation(move.long_notation);
    if (seq !== this.basicsRunSeq || this.mode !== "basics") return;

    this.markBasicsStepCompleted(step.id);
    this.basicsStatus = "completed";
    this.syncBoard();
    this.renderStudyPanel();
  }

  private showBasicsHint(): void {
    if (!this.currentSnapshot || this.mode !== "basics") return;
    const step = this.activeBasicsStep();
    if (step.demoArrow) {
      this.basicsHintArrow = {
        from: step.demoArrow.from,
        to: step.demoArrow.to,
        path: step.demoArrow.path,
        color: "#e68f00",
        opacity: 0.9,
        width: 14,
      };
    } else {
      const targetTok = step.acceptedMoves[0];
      const match = targetTok
        ? this.currentSnapshot.legal_moves.find(
            (m) =>
              m.long_notation === targetTok ||
              m.notation === targetTok ||
              m.short_notation === targetTok,
          )
        : undefined;
      if (match) {
        this.basicsHintArrow = {
          from: match.from,
          to: match.to,
          path: match.path,
          color: "#e68f00",
          opacity: 0.9,
          width: 14,
        };
      }
    }
    this.basicsShowHint = true;
    this.syncBoard();
    this.renderStudyPanel();
  }

  private advanceBasicsStep(): void {
    const lesson = this.activeBasicsLesson();
    if (this.activeBasicsStepIdx + 1 < lesson.steps.length) {
      void this.loadBasicsStep(this.activeBasicsLessonIdx, this.activeBasicsStepIdx + 1);
      return;
    }
    const nextLessonIdx = (this.activeBasicsLessonIdx + 1) % BASICS_LESSONS.length;
    void this.loadBasicsStep(nextLessonIdx, 0);
  }

  private async showPracticeHint(): Promise<void> {
    if (!this.currentSnapshot || this.mode !== "practice") return;
    const fen = this.currentSnapshot.fen;
    let top = this.lastAnalysis?.lines[0];
    if (!top) {
      try {
        const res = await this.engine.analyze(fen, {
          maxDepth: 6,
          maxNodes: 150_000,
          multipv: 1,
          historyHashes: this.historyHashesUpTo(this.cursor),
        });
        if (this.currentSnapshot?.fen !== fen || this.mode !== "practice") return;
        top = res.lines[0];
      } catch (err) {
        if (err instanceof AnalysisCancelledError) return;
        this.handleEngineError(err);
        return;
      }
    }
    if (top) {
      this.practiceHintArrow = {
        from: top.best_move.from,
        to: top.best_move.to,
        path: top.best_move.path,
        color: "#15781B",
        opacity: 0.9,
        width: 14,
      };
      this.board.setArrows(this.computeBoardArrows());
    }
  }

  private renderStudyPanel(): void {
    if (!this.studyPanelEl) return;
    const t = this.t();
    const isTh = this.locale === "th";

    if (this.mode === "trainer") {
      this.renderTrainerPanel();
      return;
    }

    if (this.mode === "basics") {
      const lesson = this.activeBasicsLesson();
      const step = this.activeBasicsStep();
      const totalSteps = BASICS_LESSONS.reduce((acc, l) => acc + l.steps.length, 0);
      const completedCount = BASICS_LESSONS.reduce(
        (acc, l) =>
          acc + l.steps.filter((s) => this.studyProgress.completedBasics.includes(s.id)).length,
        0,
      );
      const stepDone = this.studyProgress.completedBasics.includes(step.id);
      const allDone = completedCount >= totalSteps;

      let feedbackHtml = `<div class="study-feedback">${escapeHtml(
        isTh ? step.promptTh : step.promptEn,
      )}</div>`;
      if (this.basicsStatus === "wrong") {
        feedbackHtml = `<div class="study-feedback is-bad">${escapeHtml(t.basicsWrong)}</div>`;
      } else if (this.basicsStatus === "completed") {
        feedbackHtml = `<div class="study-feedback is-good">${escapeHtml(
          allDone ? t.basicsAllDone : t.basicsCorrect,
        )}</div>`;
      } else if (this.basicsShowHint) {
        feedbackHtml = `<div class="study-feedback is-hint">${escapeHtml(
          isTh ? step.hintTh : step.hintEn,
        )}</div>`;
      }

      const curriculumHtml = BASICS_LESSONS.map((l, lIdx) => {
        const lDoneCount = l.steps.filter((s) =>
          this.studyProgress.completedBasics.includes(s.id),
        ).length;
        const lAllDone = lDoneCount === l.steps.length;
        const lActive = lIdx === this.activeBasicsLessonIdx;

        const stepsHtml = l.steps
          .map((s, sIdx) => {
            const sDone = this.studyProgress.completedBasics.includes(s.id);
            const sActive = lActive && sIdx === this.activeBasicsStepIdx;
            return `
              <button
                type="button"
                class="basics-step-btn ${sActive ? "is-active" : ""} ${sDone ? "is-done" : ""}"
                data-basics-lesson="${lIdx}"
                data-basics-step="${sIdx}"
              >
                <span>${sDone ? "✓ " : ""}${escapeHtml(isTh ? s.titleTh : s.titleEn)}</span>
                <span class="badge-muted">${sIdx + 1}/${l.steps.length}</span>
              </button>
            `;
          })
          .join("");

        return `
          <div class="basics-lesson-group">
            <button
              type="button"
              class="basics-lesson-head ${lActive ? "is-active" : ""} ${lAllDone ? "is-done" : ""}"
              data-basics-lesson="${lIdx}"
              data-basics-step="0"
            >
              <span>${lAllDone ? "✓ " : ""}${lIdx + 1}. ${escapeHtml(isTh ? l.titleTh : l.titleEn)}</span>
              <span class="badge-muted">${lDoneCount}/${l.steps.length}</span>
            </button>
            <div class="basics-steps-row">${stepsHtml}</div>
          </div>
        `;
      }).join("");

      this.studyPanelEl.innerHTML = `
        <div class="li-box">
          <div class="li-box-header">
            <h2 class="li-box-title">${ICONS.basics} <span>${escapeHtml(t.basicsTitle)}</span></h2>
            <span class="li-badge is-good">${escapeHtml(t.basicsCompleted)}: ${completedCount}/${totalSteps}</span>
          </div>
          <div class="li-box-body">
            <div class="basics-meta-row">
              <span class="li-badge is-accent">${escapeHtml(t.basicsLessonLabel)} ${this.activeBasicsLessonIdx + 1}/${BASICS_LESSONS.length} • ${escapeHtml(t.basicsStepLabel)} ${this.activeBasicsStepIdx + 1}/${lesson.steps.length}</span>
              <span class="badge-muted">${escapeHtml(isTh ? lesson.titleTh : lesson.titleEn)}</span>
            </div>
            <h3 class="basics-step-title">${stepDone ? "✓ " : ""}${escapeHtml(isTh ? step.titleTh : step.titleEn)}</h3>
            <p class="basics-explanation">${escapeHtml(isTh ? step.explanationTh : step.explanationEn)}</p>
            ${feedbackHtml}
            <div class="inline-row">
              <button type="button" class="li-btn is-sm" id="btn-basics-hint" ${this.basicsStatus === "completed" ? "disabled" : ""}>${ICONS.hint} <span>${escapeHtml(t.basicsHint)}</span></button>
              <button type="button" class="li-btn is-sm" id="btn-basics-retry">${ICONS.refresh} <span>${escapeHtml(t.basicsRetry)}</span></button>
              <button type="button" class="li-btn is-sm ${this.basicsStatus === "completed" ? "is-primary" : ""}" id="btn-basics-next"><span>${escapeHtml(t.basicsNext)}</span> ${ICONS.next}</button>
            </div>
          </div>
        </div>
        <div class="li-box">
          <div class="li-box-header">
            <h2 class="li-box-title">${escapeHtml(t.basicsLessonLabel)} 1–${BASICS_LESSONS.length}</h2>
            <span class="badge-muted">${completedCount}/${totalSteps}</span>
          </div>
          <div class="basics-curriculum">${curriculumHtml}</div>
        </div>
      `;

      this.studyPanelEl.querySelector("#btn-basics-hint")?.addEventListener("click", () => {
        this.showBasicsHint();
      });
      this.studyPanelEl.querySelector("#btn-basics-retry")?.addEventListener("click", () => {
        void this.loadBasicsStep(this.activeBasicsLessonIdx, this.activeBasicsStepIdx);
      });
      this.studyPanelEl.querySelector("#btn-basics-next")?.addEventListener("click", () => {
        this.advanceBasicsStep();
      });
      this.studyPanelEl
        .querySelectorAll<HTMLButtonElement>("[data-basics-lesson]")
        .forEach((btn) => {
          btn.addEventListener("click", () => {
            const lIdx = Number(btn.dataset.basicsLesson);
            const sIdx = Number(btn.dataset.basicsStep ?? 0);
            void this.loadBasicsStep(lIdx, sIdx);
          });
        });
      return;
    }

    if (this.mode === "puzzles") {
      const puzzle = this.activePuzzle();
      const isSolved = this.studyProgress.solvedPuzzles.includes(puzzle.id);

      let feedbackHtml = `<div class="study-feedback">${escapeHtml(t.puzzlePrompt)}</div>`;
      if (this.puzzleStatus === "wrong") {
        feedbackHtml = `<div class="study-feedback is-bad">${escapeHtml(t.puzzleWrong)}</div>`;
      } else if (this.puzzleStatus === "solved") {
        feedbackHtml = `<div class="study-feedback is-good">${escapeHtml(t.puzzleSolved)}</div>`;
      } else if (this.puzzleStatus === "revealed") {
        feedbackHtml = `<div class="study-feedback is-hint">${escapeHtml(t.puzzleRevealed)}</div>`;
      } else if (this.puzzleShowHint) {
        feedbackHtml = `<div class="study-feedback is-hint">${escapeHtml(
          isTh ? puzzle.hintTh : puzzle.hintEn,
        )}</div>`;
      }

      const listHtml = KON_MAKHOS_PUZZLES.map((p, idx) => {
        const done = this.studyProgress.solvedPuzzles.includes(p.id);
        const active = idx === this.activePuzzleIdx;
        return `
          <button type="button" class="study-item ${active ? "is-active" : ""} ${done ? "is-done" : ""}" data-puzzle-idx="${idx}">
            <span>${done ? "✓ " : ""}#${idx + 1} ${escapeHtml(isTh ? p.titleTh : p.titleEn)}</span>
            <span class="badge-muted">${p.rating}</span>
          </button>
        `;
      }).join("");

      this.studyPanelEl.innerHTML = `
        <div class="li-box">
          <div class="li-box-header">
            <h2 class="li-box-title">${t.puzzleTitle}</h2>
            <span class="li-badge is-accent">${t.puzzleRating}: ${this.studyProgress.puzzleRating}</span>
          </div>
          <div class="li-box-body">
            <div class="inline-row" style="justify-content:space-between;margin-bottom:8px;">
              <strong>${isSolved ? "✓ " : ""}${escapeHtml(isTh ? puzzle.titleTh : puzzle.titleEn)}</strong>
              <span class="li-badge">${escapeHtml(isTh ? puzzle.themeTh : puzzle.themeEn)} • ${puzzle.rating}</span>
            </div>
            ${feedbackHtml}
            <div class="inline-row">
              <button type="button" class="li-btn is-sm" id="btn-puzzle-hint">${ICONS.hint} <span>${t.puzzleHint}</span></button>
              <button type="button" class="li-btn is-sm" id="btn-puzzle-reveal">${ICONS.eye} <span>${t.puzzleShowSolution}</span></button>
              <button type="button" class="li-btn is-sm" id="btn-puzzle-retry">${t.puzzleRetry}</button>
              <button type="button" class="li-btn is-sm is-primary" id="btn-puzzle-next">${t.puzzleNext}</button>
            </div>
          </div>
        </div>
        <div class="li-box">
          <div class="li-box-header">
            <h2 class="li-box-title">${t.puzzleSolvedCount}: ${this.studyProgress.solvedPuzzles.length}/${KON_MAKHOS_PUZZLES.length}</h2>
          </div>
          <div class="study-list">${listHtml}</div>
        </div>
      `;

      this.studyPanelEl.querySelector("#btn-puzzle-hint")?.addEventListener("click", () => this.showPuzzleHint());
      this.studyPanelEl
        .querySelector("#btn-puzzle-reveal")
        ?.addEventListener("click", () => void this.revealPuzzleSolution());
      this.studyPanelEl
        .querySelector("#btn-puzzle-retry")
        ?.addEventListener("click", () => void this.loadPuzzle(this.activePuzzleIdx));
      this.studyPanelEl
        .querySelector("#btn-puzzle-next")
        ?.addEventListener("click", () => void this.loadPuzzle(this.activePuzzleIdx + 1));
      this.studyPanelEl.querySelectorAll<HTMLButtonElement>("[data-puzzle-idx]").forEach((btn) => {
        btn.addEventListener("click", () => {
          void this.loadPuzzle(Number(btn.dataset.puzzleIdx));
        });
      });
      return;
    }

    if (this.mode === "practice") {
      const mod = this.activePracticeModule();
      const drill = this.activePracticeDrill();
      const outcome = this.effectiveOutcome();

      let bannerHtml = `<div class="study-feedback">${escapeHtml(isTh ? drill.goalTh : drill.goalEn)}</div>`;
      if (outcome.type === "win" && outcome.winner === drill.humanColor) {
        bannerHtml = `<div class="study-feedback is-good">${escapeHtml(t.practiceWinMsg)}</div>`;
      } else if (outcome.type !== "ongoing") {
        bannerHtml = `<div class="study-feedback is-bad">${escapeHtml(t.practiceFailMsg)}</div>`;
      }

      const modulesHtml = PRACTICE_MODULES.map((m, idx) => {
        const active = idx === this.activeModuleIdx;
        return `<button type="button" class="module-tab ${active ? "is-active" : ""}" data-mod-idx="${idx}">${escapeHtml(
          isTh ? m.titleTh : m.titleEn,
        )}</button>`;
      }).join("");

      const drillsHtml = mod.drills
        .map((d, idx) => {
          const active = idx === this.activeDrillIdx;
          const done = this.studyProgress.completedDrills.includes(d.id);
          return `
            <button type="button" class="study-item ${active ? "is-active" : ""} ${done ? "is-done" : ""}" data-drill-idx="${idx}">
              <span>${done ? "✓ " : ""}${escapeHtml(isTh ? d.titleTh : d.titleEn)}</span>
              <span class="badge-muted">AI L${d.aiLevel}</span>
            </button>
          `;
        })
        .join("");

      this.studyPanelEl.innerHTML = `
        <div class="li-box">
          <div class="li-box-header">
            <h2 class="li-box-title">${t.practiceTitle}</h2>
            <span class="li-badge is-good">${t.practiceCompleted}: ${this.studyProgress.completedDrills.length}/${PRACTICE_MODULES.reduce((s, m) => s + m.drills.length, 0)}</span>
          </div>
          <div class="li-box-body">
            <div class="module-tabs">${modulesHtml}</div>
            <div class="opening-note" style="margin-bottom:8px;">${escapeHtml(
              isTh ? mod.descriptionTh : mod.descriptionEn,
            )}</div>
            ${bannerHtml}
            <div class="inline-row">
              <button type="button" class="li-btn is-sm is-primary" id="btn-practice-retry">${t.practiceRetry}</button>
              <button type="button" class="li-btn is-sm" id="btn-practice-hint">${ICONS.hint} <span>${t.practiceHint}</span></button>
              <button type="button" class="li-btn is-sm ${this.practiceLiveEval ? "is-active" : ""}" id="btn-practice-eval">Eval</button>
            </div>
          </div>
          <div class="study-list">${drillsHtml}</div>
        </div>
      `;

      this.studyPanelEl.querySelector("#btn-practice-retry")?.addEventListener("click", () => {
        void this.loadPracticeDrill(this.activeModuleIdx, this.activeDrillIdx);
      });
      this.studyPanelEl.querySelector("#btn-practice-hint")?.addEventListener("click", () => {
        void this.showPracticeHint();
      });
      this.studyPanelEl.querySelector("#btn-practice-eval")?.addEventListener("click", () => {
        this.practiceLiveEval = !this.practiceLiveEval;
        this.analysisEnabled = this.practiceLiveEval;
        if (!this.analysisEnabled) {
          this.cancelAnalysis();
        }
        this.board.setArrows(this.computeBoardArrows());
        this.renderEvalBar();
        this.renderAnalysisPanel();
        this.renderStudyPanel();
        if (this.analysisEnabled) void this.triggerAnalysisIfEnabled();
      });
      this.studyPanelEl.querySelectorAll<HTMLButtonElement>("[data-mod-idx]").forEach((btn) => {
        btn.addEventListener("click", () => {
          void this.loadPracticeDrill(Number(btn.dataset.modIdx), 0);
        });
      });
      this.studyPanelEl.querySelectorAll<HTMLButtonElement>("[data-drill-idx]").forEach((btn) => {
        btn.addEventListener("click", () => {
          void this.loadPracticeDrill(this.activeModuleIdx, Number(btn.dataset.drillIdx));
        });
      });
    }
  }

  announceOfflineReady(): void {
    this.showToast(this.t().offlineReady);
  }

  private showToast(msg: string): void {
    this.toastMessage = msg;
    if (this.toastEl) this.toastEl.textContent = msg;
    window.setTimeout(() => {
      if (this.toastMessage === msg) {
        this.toastMessage = "";
        if (this.toastEl) this.toastEl.textContent = "";
      }
    }, 2500);
  }
}

/** Text that is looked up at render time instead of being fixed to the language it was raised in. */
type LocalizedText = (t: (typeof MESSAGES)[Locale]) => string;

/** Text from the server or browser, which has no translation. */
function literalText(text: string): LocalizedText {
  return () => text;
}

/** A static host with no backend (GitHub Pages) answers API calls with 404 or 405. */
function isMissingBackend(err: unknown): boolean {
  return err instanceof OnlineApiError && (err.status === 404 || err.status === 405);
}

/** Register the service worker (production builds only) so the site works offline. */
function registerServiceWorker(onFirstInstall: () => void): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", () => {
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL })
      .then((reg) => {
        reg.addEventListener("updatefound", () => {
          const worker = reg.installing;
          worker?.addEventListener("statechange", () => {
            if (worker.state === "activated" && !hadController) onFirstInstall();
          });
        });
      })
      .catch(() => {
        // Offline support is optional.
      });
  });
}

const mount = document.querySelector<HTMLDivElement>("#app");
if (mount) {
  const app = new LimakhosApp(mount);
  registerServiceWorker(() => app.announceOfflineReady());
}
