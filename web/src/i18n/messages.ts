export type Locale = "th" | "en";

/** Move-quality categories used by Game Review (kept in sync with `review/classify.ts`). */
export type ReviewClassKey =
  | "brilliant"
  | "great"
  | "best"
  | "excellent"
  | "good"
  | "book"
  | "inaccuracy"
  | "mistake"
  | "blunder"
  | "forced";

export interface Messages {
  appTitle: string;
  subtitle: string;
  modeAnalysis: string;
  modeAi: string;
  modeLocal: string;
  modeOnline: string;
  lightSide: string;
  darkSide: string;
  aiLevel: string;
  timeControl: string;
  unlimited: string;
  newGame: string;
  flipBoard: string;
  numbersToggle: string;
  edgeNumbersToggle: string;
  mainDiagToggle: string;
  undo: string;
  resign: string;
  confirmResign: string;
  engineAnalysis: string;
  engineOn: string;
  engineOff: string;
  engineThinking: string;
  depth: string;
  nodes: string;
  nps: string;
  bestLines: string;
  mandatoryCapture: string;
  sixteenMoveCounter: string;
  turnLight: string;
  turnDark: string;
  movesHistory: string;
  fenPdn: string;
  loadFen: string;
  copyFen: string;
  importPdn: string;
  exportPdn: string;
  copied: string;
  outcomeWinNoPieces: string;
  outcomeWinNoMoves: string;
  outcomeWinResign: string;
  outcomeWinTimeout: string;
  outcomeDrawRepetition: string;
  outcomeDraw16Moves: string;
  winnerLight: string;
  winnerDark: string;
  drawLabel: string;
  playAs: string;
  noMovesYet: string;
  onlineAccount: string;
  guestName: string;
  username: string;
  signInHint: string;
  signInUnavailable: string;
  signInLoadError: string;
  signInFailed: string;
  signInNetworkError: string;
  sessionExpired: string;
  chooseUsername: string;
  chooseUsernameHint: string;
  usernameInvalid: string;
  usernameTaken: string;
  createAccount: string;
  cancel: string;
  logout: string;
  onlineLobby: string;
  quickMatch: string;
  createPrivate: string;
  joinById: string;
  roomIdPlaceholder: string;
  joinRoom: string;
  watchRoom: string;
  leaveRoom: string;
  copyInvite: string;
  openRooms: string;
  noOpenRooms: string;
  refresh: string;
  leaderboard: string;
  recentGames: string;
  noGamesYet: string;
  analyzeGame: string;
  waitingOpponent: string;
  spectating: string;
  spectators: string;
  onlineOfflineError: string;
  disconnected: string;
  ratingLabel: string;
  openingExplorer: string;
  openingBookNext: string;
  outOfBook: string;
  openingLinesCount: string;
  openingStartHint: string;
  openingFirstMover: string;
  openingSecondMover: string;
  modePuzzles: string;
  modeTrainer: string;
  modePractice: string;
  puzzleTitle: string;
  puzzleRating: string;
  puzzleSolvedCount: string;
  puzzleHint: string;
  puzzleShowSolution: string;
  puzzleRetry: string;
  puzzleNext: string;
  puzzlePrompt: string;
  puzzleWrong: string;
  puzzleSolved: string;
  puzzleRevealed: string;
  practiceTitle: string;
  practiceCompleted: string;
  practiceRetry: string;
  practiceHint: string;
  practiceWinMsg: string;
  practiceFailMsg: string;
  settings: string;
  appearance: string;
  uiTheme: string;
  themeDark: string;
  themeLight: string;
  boardTheme: string;
  boardBrown: string;
  boardBlue: string;
  boardGreen: string;
  boardWood: string;
  boardWalnut: string;
  navHome: string;
  navPuzzles: string;
  navCommunity: string;
  modeHome: string;
  modeProfile: string;
  modeLeaderboard: string;
  homeQuickPairing: string;
  homePlayComputer: string;
  homeCreateGame: string;
  homePlayFriend: string;
  homePlayComputerBtn: string;
  homeCatBullet: string;
  homeCatBlitz: string;
  homeCatRapid: string;
  homeCatClassical: string;
  homeCatUnlimited: string;
  homeOnlineOffline: string;
  homeOnlineChecking: string;
  homePickTime: string;
  homeRandom: string;
  homePuzzleCard: string;
  homeStartTraining: string;
  homeLearnCard: string;
  homeLessonsDone: string;
  homeContinueLearning: string;
  homeRecentGames: string;
  homeNoGames: string;
  homeAllGames: string;
  homeToolsCard: string;
  homeRulesLink: string;
  homeOpeningsLink: string;
  homeTagline: string;
  profileTitle: string;
  profileSubtitle: string;
  profileRating: string;
  profileGames: string;
  profileWins: string;
  profileDraws: string;
  profileLosses: string;
  profileWinRate: string;
  profilePuzzleRating: string;
  profilePuzzlesPlayed: string;
  profileRatingChart: string;
  profilePuzzleChart: string;
  profileChartEmpty: string;
  profilePuzzleChartEmpty: string;
  profileGameHistory: string;
  profileNoGames: string;
  profileAnalyze: string;
  profileDelete: string;
  profileResultWin: string;
  profileResultLoss: string;
  profileResultDraw: string;
  profileTwoPlayers: string;
  profileVsComputer: string;
  profileUnrated: string;
  profileMoves: string;
  profileClear: string;
  profileClearConfirm: string;
  profileRatingToast: string;
  profileLightWon: string;
  profileDarkWon: string;
  varPromote: string;
  varDelete: string;
  kbdTitle: string;
  kbdStep: string;
  kbdJump: string;
  kbdFlip: string;
  kbdBest: string;
  kbdEngine: string;
  kbdHelp: string;
  kbdDraw: string;
  kbdClose: string;
  keyboardShortcuts: string;
  multiPvLabel: string;
  boardPurple: string;
  boardGrey: string;
  pieceSetTitle: string;
  pieceDisc: string;
  pieceClassic: string;
  pieceFlat: string;
  pieceOutline: string;
  soundToggle: string;
  animationLabel: string;
  animOff: string;
  animFast: string;
  animNormal: string;
  animSlow: string;
  highlightLastToggle: string;
  legalMovesToggle: string;
  tabOpening: string;
  tabFenPdn: string;
  tabLobby: string;
  tabLeaderboard: string;
  tabRecentGames: string;
  rightClickHint: string;
  evalBarLabel: string;
  guestLabel: string;
  engineLines: string;
  boardOptions: string;
  piecesCount: string;
  lightShort: string;
  darkShort: string;
  shortcutsHint: string;
  blackFirstToggle: string;
  firstMover: string;
  noMovesYetDark: string;
  maxThreads: string;
  maxDepthLabel: string;
  maxTimeMsLabel: string;
  nodesExplored: string;
  navPlay: string;
  navLearn: string;
  navTools: string;
  modeBasics: string;
  toolAnalysisBoard: string;
  toolOpeningExplorer: string;
  toolImportGame: string;
  basicsTitle: string;
  basicsCompleted: string;
  basicsLessonLabel: string;
  basicsStepLabel: string;
  basicsHint: string;
  basicsRetry: string;
  basicsNext: string;
  basicsWrong: string;
  basicsCorrect: string;
  basicsAllDone: string;
  engineLoading: string;
  engineLoadError: string;
  retry: string;
  reviewTitle: string;
  reviewOpen: string;
  reviewClose: string;
  reviewToolItem: string;
  reviewPdnButton: string;
  reviewRunning: string;
  reviewCancel: string;
  reviewRerun: string;
  reviewDepthLabel: string;
  reviewPresetQuick: string;
  reviewPresetStandard: string;
  reviewPresetDeep: string;
  reviewNeedMoves: string;
  reviewGameOngoing: string;
  reviewFailed: string;
  reviewAccuracy: string;
  reviewMoves: string;
  reviewGraph: string;
  reviewBestMove: string;
  reviewBestWas: string;
  reviewShowBest: string;
  reviewBackToMove: string;
  reviewStartPosition: string;
  reviewFinalPosition: string;
  reviewSelectMove: string;
  reviewEvalLabel: string;
  reviewClass: Record<ReviewClassKey, string>;
  reviewClassHint: Record<ReviewClassKey, string>;
  cgTitle: string;
  cgMinutes: string;
  cgIncrement: string;
  cgCreate: string;
  cgStartGame: string;
  homeCustom: string;
  rematch: string;
  newOpponent: string;
  customTimeControl: string;
  incrementShort: string;
  closeLabel: string;
  premoveToggle: string;
  exportPng: string;
  exportGif: string;
  copyLink: string;
  exportImageSaved: string;
  exportGifBuilding: string;
  exportGifSaved: string;
  exportFailed: string;
  linkCopied: string;
  sharedPositionLoaded: string;
  profileActivity: string;
  profileActivities: string;
  profileActiveDays: string;
  profileLess: string;
  profileMore: string;
  profileGamesLower: string;
  profilePuzzlesLower: string;
  profileThemes: string;
  profileThemesEmpty: string;
  profileThemeSolved: string;
  profileThemeAvg: string;
  profileWeakestTheme: string;
  offlineReady: string;
}

export const MESSAGES: Record<Locale, Messages> = {
  en: {
    appTitle: "Limakhos",
    subtitle: "Makhos 8 (TCA 2025) • Local WASM & Self-Hosted Play",
    modeAnalysis: "Analysis",
    modeAi: "Play vs AI",
    modeLocal: "Local 2P",
    modeOnline: "Online",
    lightSide: "Light (1–8, First)",
    darkSide: "Dark (25–32)",
    aiLevel: "AI Level",
    timeControl: "Time Control",
    unlimited: "Unlimited",
    newGame: "New Game",
    flipBoard: "Flip",
    numbersToggle: "1–32",
    edgeNumbersToggle: "Numbers around the board",
    mainDiagToggle: "4–29",
    undo: "Undo",
    resign: "Resign",
    confirmResign: "Confirm?",
    engineAnalysis: "Local WASM Analysis",
    engineOn: "Engine ON",
    engineOff: "Engine OFF",
    engineThinking: "Analyzing...",
    depth: "Depth",
    nodes: "Nodes",
    nps: "NPS",
    bestLines: "Top Lines (Multi-PV)",
    mandatoryCapture: "Mandatory Capture!",
    sixteenMoveCounter: "16-Move Draw Rule",
    turnLight: "Light to move",
    turnDark: "Dark to move",
    movesHistory: "Moves (TCA Notation)",
    fenPdn: "FEN / PDN",
    loadFen: "Load FEN",
    copyFen: "Copy FEN",
    importPdn: "Import PDN",
    exportPdn: "Copy PDN",
    copied: "Copied!",
    outcomeWinNoPieces: "no pieces left",
    outcomeWinNoMoves: "no legal moves",
    outcomeWinResign: "resignation",
    outcomeWinTimeout: "time expired",
    outcomeDrawRepetition: "Draw by threefold repetition (Art. 13)",
    outcomeDraw16Moves: "Automatic draw by 16-move rule (Art. 14)",
    winnerLight: "Light wins",
    winnerDark: "Dark wins",
    drawLabel: "Draw",
    playAs: "Play as",
    noMovesYet: "No moves yet — Light moves first.",
    onlineAccount: "Account / Guest",
    guestName: "Guest Name",
    username: "Username",
    signInHint: "Sign in with Google to play rated games and keep your rating.",
    signInUnavailable: "Google sign-in is not set up on this site. You can still play as a guest.",
    signInLoadError: "Could not load Google sign-in. Check your connection and try again.",
    signInFailed: "Sign-in failed",
    signInNetworkError: "Could not reach the server to sign in.",
    sessionExpired: "Your session has expired. Please sign in again.",
    chooseUsername: "Choose a username",
    chooseUsernameHint: "This public name appears on the leaderboard: 3-24 letters, digits, _ or -.",
    usernameInvalid: "Use 3-24 characters: letters, digits, _ or -.",
    usernameTaken: "That username is taken. Please choose another.",
    createAccount: "Create account",
    cancel: "Cancel",
    logout: "Sign Out",
    onlineLobby: "Multiplayer Lobby",
    quickMatch: "Quick Matchmaking",
    createPrivate: "Create Private Room",
    joinById: "Join / Watch by Room ID",
    roomIdPlaceholder: "Room ID (e.g. a1b2c3d4)",
    joinRoom: "Join",
    watchRoom: "Watch",
    leaveRoom: "Leave Room",
    copyInvite: "Copy Invite Link",
    openRooms: "Open Rooms",
    noOpenRooms: "No open rooms yet — create one or queue a match!",
    refresh: "Refresh",
    leaderboard: "Glicko-2 Leaderboard",
    recentGames: "Recent Games",
    noGamesYet: "No archived games yet.",
    analyzeGame: "Analyze",
    waitingOpponent: "Waiting for opponent...",
    spectating: "Spectating",
    spectators: "Spectators",
    onlineOfflineError: "Online server unreachable. Local Analysis, AI, and 2P modes continue working 100% offline.",
    disconnected: "offline",
    ratingLabel: "Rating",
    openingExplorer: "Opening Explorer (เปิดหมาก)",
    openingBookNext: "Book Moves",
    outOfBook: "Out of opening book — continue with local WASM analysis.",
    openingLinesCount: "lines",
    openingStartHint: "Pick a formation or play a book move to explore canonical Thai openings:",
    openingFirstMover: "Light (1st)",
    openingSecondMover: "Dark (2nd)",
    modePuzzles: "Kon Makhos",
    modeTrainer: "Puzzles",
    modePractice: "Practice",
    puzzleTitle: "Kon Makhos Puzzles (กลหมากฮอส)",
    puzzleRating: "Puzzle Rating",
    puzzleSolvedCount: "Solved",
    puzzleHint: "Hint",
    puzzleShowSolution: "Show Solution",
    puzzleRetry: "Retry",
    puzzleNext: "Next Puzzle",
    puzzlePrompt: "Find the winning tactic on the board.",
    puzzleWrong: "Not the best move — try again!",
    puzzleSolved: "Solved! Excellent tactic.",
    puzzleRevealed: "Solution revealed. Try the next puzzle!",
    practiceTitle: "Interactive Practice",
    practiceCompleted: "Completed",
    practiceRetry: "Restart Drill",
    practiceHint: "Engine Hint",
    practiceWinMsg: "Drill mastered! You converted the winning position.",
    practiceFailMsg: "Drill missed (draw/loss) — restart and try again!",
    settings: "Settings",
    appearance: "Appearance",
    uiTheme: "Theme",
    themeDark: "Dark",
    themeLight: "Light",
    boardTheme: "Board Theme",
    boardBrown: "Classic Brown",
    boardBlue: "Lichess Blue",
    boardGreen: "Tournament Green",
    boardWood: "Wood",
    boardWalnut: "Thai Walnut",
    navHome: "Home",
    navPuzzles: "PUZZLES",
    navCommunity: "COMMUNITY",
    modeHome: "Home",
    modeProfile: "My profile",
    modeLeaderboard: "Leaderboard",
    homeQuickPairing: "Quick pairing",
    homePlayComputer: "Play the computer",
    homeCreateGame: "Create a game",
    homePlayFriend: "Play with a friend",
    homePlayComputerBtn: "Play with the computer",
    homeCatBullet: "Bullet",
    homeCatBlitz: "Blitz",
    homeCatRapid: "Rapid",
    homeCatClassical: "Classical",
    homeCatUnlimited: "Unlimited",
    homeOnlineOffline: "Online matchmaking needs the game server, which can't be reached right now. You can still play the computer or a friend on this device.",
    homeOnlineChecking: "Checking the game server…",
    homePickTime: "Pick a time control to start",
    homeRandom: "Random",
    homePuzzleCard: "Puzzles",
    homeStartTraining: "Train now",
    homeLearnCard: "Learn",
    homeLessonsDone: "lessons done",
    homeContinueLearning: "Continue learning",
    homeRecentGames: "Recent games",
    homeNoGames: "No games yet. Play the computer to start your history.",
    homeAllGames: "All games",
    homeToolsCard: "Tools",
    homeRulesLink: "Rules",
    homeOpeningsLink: "Openings",
    homeTagline: "Free Thai draughts (Makhos 8) — TCA 2025 rules, analysis and puzzles",
    profileTitle: "My profile",
    profileSubtitle: "Saved only in this browser",
    profileRating: "Rating vs computer",
    profileGames: "Games",
    profileWins: "Wins",
    profileDraws: "Draws",
    profileLosses: "Losses",
    profileWinRate: "Score",
    profilePuzzleRating: "Puzzle rating",
    profilePuzzlesPlayed: "rated puzzles",
    profileRatingChart: "Rating history",
    profilePuzzleChart: "Puzzle rating history",
    profileChartEmpty: "Play rated games against the computer to see your rating graph.",
    profilePuzzleChartEmpty: "Solve rated puzzles to see your puzzle rating graph.",
    profileGameHistory: "Game history",
    profileNoGames: "No games recorded yet.",
    profileAnalyze: "Analyze",
    profileDelete: "Delete",
    profileResultWin: "Win",
    profileResultLoss: "Loss",
    profileResultDraw: "Draw",
    profileTwoPlayers: "Two players",
    profileVsComputer: "Computer level",
    profileUnrated: "unrated",
    profileMoves: "moves",
    profileClear: "Clear history",
    profileClearConfirm: "Click again to confirm",
    profileRatingToast: "Rating",
    profileLightWon: "Light won",
    profileDarkWon: "Dark won",
    varPromote: "Make main line",
    varDelete: "Delete from here",
    kbdTitle: "Keyboard shortcuts",
    kbdStep: "Previous / next move",
    kbdJump: "First / last move",
    kbdFlip: "Flip board",
    kbdBest: "Play the engine's best move",
    kbdEngine: "Toggle the engine",
    kbdHelp: "Show / hide this help",
    kbdDraw: "Right-drag to draw arrows and circles",
    kbdClose: "Close",
    keyboardShortcuts: "Keyboard shortcuts",
    multiPvLabel: "Lines",
    boardPurple: "Purple",
    boardGrey: "Grey",
    pieceSetTitle: "Piece set",
    pieceDisc: "3D discs",
    pieceClassic: "Classic",
    pieceFlat: "Flat",
    pieceOutline: "Outline",
    soundToggle: "Sound effects",
    animationLabel: "Move animation",
    animOff: "Off",
    animFast: "Fast",
    animNormal: "Normal",
    animSlow: "Slow",
    highlightLastToggle: "Highlight last move",
    legalMovesToggle: "Show legal moves",
    tabOpening: "Opening",
    tabFenPdn: "FEN & PDN",
    tabLobby: "Lobby",
    tabLeaderboard: "Leaderboard",
    tabRecentGames: "Games",
    rightClickHint: "Right-click & drag to draw arrows",
    evalBarLabel: "Evaluation",
    guestLabel: "Guest",
    engineLines: "Lines",
    boardOptions: "Board",
    piecesCount: "Pieces",
    lightShort: "Light",
    darkShort: "Dark",
    shortcutsHint: "←/→ step • ↑/↓ jump • F flip • ? all shortcuts",
    blackFirstToggle: "Black moves first",
    firstMover: "First Move",
    noMovesYetDark: "No moves yet — Dark moves first.",
    maxThreads: "Threads",
    maxDepthLabel: "Max Depth",
    maxTimeMsLabel: "Time",
    nodesExplored: "nodes",
    navPlay: "PLAY",
    navLearn: "LEARN",
    navTools: "TOOLS",
    modeBasics: "Learn Makhos Basics",
    toolAnalysisBoard: "Analysis Board",
    toolOpeningExplorer: "Opening Explorer",
    toolImportGame: "Import Game (FEN / PDN)",
    basicsTitle: "Makhos Basics",
    basicsCompleted: "Completed",
    basicsLessonLabel: "Lesson",
    basicsStepLabel: "Step",
    basicsHint: "Hint",
    basicsRetry: "Retry",
    basicsNext: "Next",
    basicsWrong: "Not quite — check the explanation and try again!",
    basicsCorrect: "Well done! Rule mastered.",
    basicsAllDone: "All 6 Basics lessons completed! Ready for Practice & Puzzles.",
    engineLoading: "Loading engine...",
    engineLoadError: "Engine failed to load",
    retry: "Retry",
    reviewTitle: "Game Review",
    reviewOpen: "Game Review",
    reviewClose: "Close review",
    reviewToolItem: "Game Review",
    reviewPdnButton: "Review game",
    reviewRunning: "Analysing positions...",
    reviewCancel: "Cancel",
    reviewRerun: "Re-run",
    reviewDepthLabel: "Depth",
    reviewPresetQuick: "Quick",
    reviewPresetStandard: "Standard",
    reviewPresetDeep: "Deep",
    reviewNeedMoves: "Play or import a game with at least one move first.",
    reviewGameOngoing: "Finish the game first, or use Analysis Board to review a game in progress.",
    reviewFailed: "Game review failed",
    reviewAccuracy: "Accuracy",
    reviewMoves: "moves",
    reviewGraph: "Evaluation graph (click to jump to a move)",
    reviewBestMove: "Best move",
    reviewBestWas: "Best was",
    reviewShowBest: "Show best move",
    reviewBackToMove: "Back to the move",
    reviewStartPosition: "Starting position",
    reviewFinalPosition: "Final position",
    reviewSelectMove: "Select a move to see its rating.",
    reviewEvalLabel: "Eval",
    reviewClass: {
      brilliant: "Brilliant",
      great: "Great",
      best: "Best",
      excellent: "Excellent",
      good: "Good",
      book: "Book",
      inaccuracy: "Inaccuracy",
      mistake: "Mistake",
      blunder: "Blunder",
      forced: "Forced",
    },
    reviewClassHint: {
      brilliant: "A sacrifice that works out",
      great: "The only move that keeps the position",
      best: "The engine's top choice",
      excellent: "Almost as good as the best move",
      good: "A solid move",
      book: "Known opening theory",
      inaccuracy: "Gives up a little advantage",
      mistake: "Gives up a significant advantage",
      blunder: "A serious error that swings the game",
      forced: "The only legal move",
    },
    cgTitle: "Create a game",
    cgMinutes: "Minutes per side",
    cgIncrement: "Increment in seconds",
    cgCreate: "Create game",
    cgStartGame: "Start game",
    homeCustom: "Custom",
    rematch: "Rematch",
    newOpponent: "New opponent",
    customTimeControl: "Custom time control",
    incrementShort: "increment",
    closeLabel: "Close",
    premoveToggle: "Premove (queue a move on the opponent's turn)",
    exportPng: "Save image",
    exportGif: "Export GIF",
    copyLink: "Copy link",
    exportImageSaved: "Board image saved",
    exportGifBuilding: "Building GIF...",
    exportGifSaved: "GIF saved",
    exportFailed: "Export failed",
    linkCopied: "Link copied",
    sharedPositionLoaded: "Position from link loaded",
    profileActivity: "Activity",
    profileActivities: "activities",
    profileActiveDays: "active days",
    profileLess: "Less",
    profileMore: "More",
    profileGamesLower: "games",
    profilePuzzlesLower: "puzzles",
    profileThemes: "Puzzle performance by theme",
    profileThemesEmpty: "Solve a few puzzles to see how you do on each theme.",
    profileThemeSolved: "solved",
    profileThemeAvg: "avg. puzzle rating",
    profileWeakestTheme: "Needs practice",
    offlineReady: "Ready to play offline against the computer",
  },
  th: {
    appTitle: "Limakhos",
    subtitle: "หมากฮอส 8 ตัว (กติกา พ.ศ. 2568) • วิเคราะห์ในเบราว์เซอร์ & ออนไลน์",
    modeAnalysis: "กระดานวิเคราะห์",
    modeAi: "เล่นกับบอท AI",
    modeLocal: "เล่น 2 คน",
    modeOnline: "เล่นออนไลน์",
    lightSide: "ฝ่ายสีอ่อน (1–8, เดินก่อน)",
    darkSide: "ฝ่ายสีเข้ม (25–32)",
    aiLevel: "ระดับ AI",
    timeControl: "เวลาการแข่งขัน",
    unlimited: "ไม่จำกัดเวลา",
    newGame: "เริ่มเกมใหม่",
    flipBoard: "กลับกระดาน",
    numbersToggle: "เลข 1–32",
    edgeNumbersToggle: "เลขไว้รอบกระดาน",
    mainDiagToggle: "แกน 4–29",
    undo: "ย้อนกลับ",
    resign: "ยอมแพ้",
    confirmResign: "ยืนยัน?",
    engineAnalysis: "วิเคราะห์ด้วยเอนจิน WASM",
    engineOn: "เปิดเอนจิน",
    engineOff: "ปิดเอนจิน",
    engineThinking: "กำลังวิเคราะห์...",
    depth: "ความลึก",
    nodes: "โหนด",
    nps: "โหนด/วิ",
    bestLines: "แนวทางที่ดีที่สุด (Multi-PV)",
    mandatoryCapture: "บังคับกิน!",
    sixteenMoveCounter: "กฎนับ 16 ตาเดิน",
    turnLight: "ตาเดินฝ่ายสีอ่อน",
    turnDark: "ตาเดินฝ่ายสีเข้ม",
    movesHistory: "บันทึกตาเดิน (กติกา 2568)",
    fenPdn: "นำเข้า / ส่งออก FEN & PDN",
    loadFen: "โหลด FEN",
    copyFen: "คัดลอก FEN",
    importPdn: "นำเข้า PDN",
    exportPdn: "คัดลอก PDN",
    copied: "คัดลอกแล้ว!",
    outcomeWinNoPieces: "หมากหมดกระดาน",
    outcomeWinNoMoves: "ไม่มีตาเดิน",
    outcomeWinResign: "ฝ่ายตรงข้ามยอมแพ้",
    outcomeWinTimeout: "หมดเวลา",
    outcomeDrawRepetition: "เสมอ — เดินซ้ำรูปเดิม 3 ครั้ง (ข้อ 13)",
    outcomeDraw16Moves: "เสมออัตโนมัติ — ครบ 16 ตาเดิน (ข้อ 14)",
    winnerLight: "ฝ่ายสีอ่อนชนะ",
    winnerDark: "ฝ่ายสีเข้มชนะ",
    drawLabel: "เสมอ",
    playAs: "เลือกฝ่าย",
    noMovesYet: "ยังไม่มีตาเดิน — ฝ่ายสีอ่อนเดินก่อน",
    onlineAccount: "บัญชีผู้เล่น / ผู้เยี่ยมชม",
    guestName: "ชื่อผู้เล่น (Guest)",
    username: "ชื่อผู้ใช้",
    signInHint: "เข้าสู่ระบบด้วย Google เพื่อเล่นเกมจัดอันดับและเก็บคะแนนของคุณ",
    signInUnavailable: "เว็บไซต์นี้ยังไม่ได้ตั้งค่าการเข้าสู่ระบบด้วย Google คุณยังเล่นแบบผู้เล่นรับเชิญได้",
    signInLoadError: "โหลดการเข้าสู่ระบบด้วย Google ไม่สำเร็จ ตรวจสอบการเชื่อมต่อแล้วลองใหม่อีกครั้ง",
    signInFailed: "เข้าสู่ระบบไม่สำเร็จ",
    signInNetworkError: "ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่อเข้าสู่ระบบได้",
    sessionExpired: "เซสชันหมดอายุแล้ว กรุณาเข้าสู่ระบบอีกครั้ง",
    chooseUsername: "เลือกชื่อผู้ใช้",
    chooseUsernameHint: "ชื่อนี้จะแสดงต่อสาธารณะในอันดับผู้เล่น: 3-24 ตัวอักษร ใช้ตัวอักษรอังกฤษ ตัวเลข _ หรือ -",
    usernameInvalid: "ใช้ 3-24 ตัวอักษร: ตัวอักษรอังกฤษ ตัวเลข _ หรือ -",
    usernameTaken: "ชื่อผู้ใช้นี้ถูกใช้แล้ว กรุณาเลือกชื่ออื่น",
    createAccount: "สร้างบัญชี",
    cancel: "ยกเลิก",
    logout: "ออกจากระบบ",
    onlineLobby: "ห้องเล่นออนไลน์",
    quickMatch: "จับคู่ด่วน (Matchmaking)",
    createPrivate: "สร้างห้องส่วนตัว",
    joinById: "เข้าห้องด้วยรหัสห้อง",
    roomIdPlaceholder: "รหัสห้อง (เช่น a1b2c3d4)",
    joinRoom: "เข้าร่วม",
    watchRoom: "เข้าชม",
    leaveRoom: "ออกจากห้อง",
    copyInvite: "คัดลอกลิงก์ชวนเพื่อน",
    openRooms: "ห้องที่เปิดอยู่",
    noOpenRooms: "ยังไม่มีห้องเปิด — กดสร้างห้องหรือจับคู่ด่วนได้เลย",
    refresh: "รีเฟรช",
    leaderboard: "อันดับคะแนน Glicko-2",
    recentGames: "กระดานล่าสุด",
    noGamesYet: "ยังไม่มีประวัติการแข่งขัน",
    analyzeGame: "วิเคราะห์",
    waitingOpponent: "กำลังรอผู้เล่นอีกฝ่าย...",
    spectating: "กำลังรับชม",
    spectators: "ผู้ชม",
    onlineOfflineError: "ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ออนไลน์ได้ (โหมดวิเคราะห์, AI และเล่น 2 คนยังใช้งานแบบออฟไลน์ได้ตามปกติ)",
    disconnected: "หลุดการเชื่อมต่อ",
    ratingLabel: "เรตติ้ง",
    openingExplorer: "คลังเปิดหมาก (Opening Explorer)",
    openingBookNext: "ตาเดินในตำรา",
    outOfBook: "ออกนอกตำราเปิดหมากแล้ว — วิเคราะห์ต่อด้วยเอนจิน WASM ได้ทันที",
    openingLinesCount: "สาย",
    openingStartHint: "เลือกทรงหมากมาตรฐานหรือคลิกตาเดินในตำราเพื่อศึกษาแนวการเปิดหมาก:",
    openingFirstMover: "ฝ่ายเดินก่อน (1–8)",
    openingSecondMover: "ฝ่ายเดินหลัง (25–32)",
    modePuzzles: "กลหมากฮอส",
    modeTrainer: "โจทย์หมากฮอส",
    modePractice: "ฝึกซ้อม",
    puzzleTitle: "ปริศนากลหมากฮอส (Kon Makhos)",
    puzzleRating: "เรตติ้งกลหมาก",
    puzzleSolvedCount: "ผ่านแล้ว",
    puzzleHint: "คำใบ้",
    puzzleShowSolution: "ดูเฉลย",
    puzzleRetry: "ลองใหม่",
    puzzleNext: "ข้อถัดไป",
    puzzlePrompt: "เดินตาที่ดีที่สุดเพื่อชิงความได้เปรียบหรือปิดเกม",
    puzzleWrong: "ยังไม่ถูกต้อง — ลองหาตาที่ดีกว่านี้!",
    puzzleSolved: "ยอดเยี่ยม! แก้กลหมากฮอสสำเร็จ",
    puzzleRevealed: "แสดงเฉลยแล้ว — ลองฝึกข้อถัดไปได้เลย",
    practiceTitle: "บทฝึกซ้อมเชิงโต้ตอบ (Practice)",
    practiceCompleted: "ผ่านแล้ว",
    practiceRetry: "เริ่มด่านใหม่",
    practiceHint: "ขอคำแนะนำ AI",
    practiceWinMsg: "ผ่านด่านสำเร็จ! ปิดเกมได้อย่างแม่นยำ",
    practiceFailMsg: "ยังไม่ผ่านด่าน (เสมอ/แพ้) — กดเริ่มใหม่เพื่อลองอีกครั้ง",
    settings: "ตั้งค่า",
    appearance: "รูปลักษณ์",
    uiTheme: "ธีมหน้าจอ",
    themeDark: "โหมดมืด",
    themeLight: "โหมดสว่าง",
    boardTheme: "ธีมกระดาน",
    boardBrown: "น้ำตาลคลาสสิก",
    boardBlue: "ฟ้าคลาสสิก",
    boardGreen: "เขียวทัวร์นาเมนต์",
    boardWood: "ไม้",
    boardWalnut: "ไม้วอลนัตไทย",
    navHome: "หน้าแรก",
    navPuzzles: "กลหมากฮอส",
    navCommunity: "ชุมชน",
    modeHome: "หน้าแรก",
    modeProfile: "โปรไฟล์ของฉัน",
    modeLeaderboard: "อันดับผู้เล่น",
    homeQuickPairing: "จับคู่ด่วน",
    homePlayComputer: "เล่นกับคอมพิวเตอร์",
    homeCreateGame: "สร้างเกม",
    homePlayFriend: "เล่นกับเพื่อน",
    homePlayComputerBtn: "เล่นกับคอมพิวเตอร์",
    homeCatBullet: "บุลเล็ต",
    homeCatBlitz: "บลิตซ์",
    homeCatRapid: "แรพิด",
    homeCatClassical: "คลาสสิก",
    homeCatUnlimited: "ไม่จำกัดเวลา",
    homeOnlineOffline: "การจับคู่ออนไลน์ต้องใช้เซิร์ฟเวอร์เกม ซึ่งยังเชื่อมต่อไม่ได้ในขณะนี้ แต่ยังเล่นกับคอมพิวเตอร์หรือเพื่อนบนเครื่องนี้ได้",
    homeOnlineChecking: "กำลังตรวจสอบเซิร์ฟเวอร์เกม…",
    homePickTime: "เลือกเวลาเพื่อเริ่มเกม",
    homeRandom: "สุ่ม",
    homePuzzleCard: "กลหมากฮอส",
    homeStartTraining: "ฝึกเลย",
    homeLearnCard: "เรียนรู้",
    homeLessonsDone: "บทเรียนที่ผ่านแล้ว",
    homeContinueLearning: "เรียนต่อ",
    homeRecentGames: "เกมล่าสุด",
    homeNoGames: "ยังไม่มีเกม เริ่มเล่นกับคอมพิวเตอร์เพื่อบันทึกประวัติ",
    homeAllGames: "ดูทั้งหมด",
    homeToolsCard: "เครื่องมือ",
    homeRulesLink: "กติกา",
    homeOpeningsLink: "เปิดหมาก",
    homeTagline: "หมากฮอส 8 ตัว ฟรี — กติกา TCA 2568 วิเคราะห์หมาก และกลหมากฮอส",
    profileTitle: "โปรไฟล์ของฉัน",
    profileSubtitle: "บันทึกไว้ในเบราว์เซอร์นี้เท่านั้น",
    profileRating: "เรทติ้งเทียบกับคอมพิวเตอร์",
    profileGames: "เกม",
    profileWins: "ชนะ",
    profileDraws: "เสมอ",
    profileLosses: "แพ้",
    profileWinRate: "คะแนน",
    profilePuzzleRating: "เรทติ้งกลหมากฮอส",
    profilePuzzlesPlayed: "ข้อที่นับเรทติ้ง",
    profileRatingChart: "กราฟเรทติ้ง",
    profilePuzzleChart: "กราฟเรทติ้งกลหมากฮอส",
    profileChartEmpty: "เล่นกับคอมพิวเตอร์เพื่อดูกราฟเรทติ้งของคุณ",
    profilePuzzleChartEmpty: "แก้กลหมากฮอสเพื่อดูกราฟเรทติ้ง",
    profileGameHistory: "ประวัติเกม",
    profileNoGames: "ยังไม่มีเกมที่บันทึกไว้",
    profileAnalyze: "วิเคราะห์",
    profileDelete: "ลบ",
    profileResultWin: "ชนะ",
    profileResultLoss: "แพ้",
    profileResultDraw: "เสมอ",
    profileTwoPlayers: "เล่นสองคน",
    profileVsComputer: "คอมพิวเตอร์ระดับ",
    profileUnrated: "ไม่นับเรทติ้ง",
    profileMoves: "ตา",
    profileClear: "ล้างประวัติ",
    profileClearConfirm: "คลิกอีกครั้งเพื่อยืนยัน",
    profileRatingToast: "เรทติ้ง",
    profileLightWon: "ขาวชนะ",
    profileDarkWon: "ดำชนะ",
    varPromote: "ตั้งเป็นสายหลัก",
    varDelete: "ลบตั้งแต่ตานี้",
    kbdTitle: "ปุ่มลัด",
    kbdStep: "ตาก่อนหน้า / ถัดไป",
    kbdJump: "ตาแรก / ตาสุดท้าย",
    kbdFlip: "กลับกระดาน",
    kbdBest: "เดินตามที่เอนจินแนะนำ",
    kbdEngine: "เปิด/ปิดเอนจิน",
    kbdHelp: "แสดง/ซ่อนหน้านี้",
    kbdDraw: "คลิกขวาลากเพื่อวาดลูกศรและวงกลม",
    kbdClose: "ปิด",
    keyboardShortcuts: "ปุ่มลัด",
    multiPvLabel: "จำนวนสาย",
    boardPurple: "ม่วง",
    boardGrey: "เทา",
    pieceSetTitle: "ชุดตัวหมาก",
    pieceDisc: "สามมิติ",
    pieceClassic: "คลาสสิก",
    pieceFlat: "เรียบ",
    pieceOutline: "เส้นขอบ",
    soundToggle: "เสียงเอฟเฟกต์",
    animationLabel: "แอนิเมชันการเดิน",
    animOff: "ปิด",
    animFast: "เร็ว",
    animNormal: "ปกติ",
    animSlow: "ช้า",
    highlightLastToggle: "ไฮไลต์ตาที่เดินล่าสุด",
    legalMovesToggle: "แสดงช่องที่เดินได้",
    tabOpening: "เปิดหมาก",
    tabFenPdn: "FEN & PDN",
    tabLobby: "ห้องเล่น",
    tabLeaderboard: "อันดับ",
    tabRecentGames: "กระดานล่าสุด",
    rightClickHint: "คลิกขวาแล้วลากเพื่อวาดลูกศร",
    evalBarLabel: "ค่าประเมิน",
    guestLabel: "ผู้เยี่ยมชม",
    engineLines: "แนวทาง",
    boardOptions: "กระดาน",
    piecesCount: "จำนวนหมาก",
    lightShort: "อ่อน",
    darkShort: "เข้ม",
    shortcutsHint: "←/→ เดินทีละตา • ↑/↓ ต้น-ท้าย • F กลับกระดาน • ? ปุ่มลัดทั้งหมด",
    blackFirstToggle: "สีเข้มเดินก่อน (Black first)",
    firstMover: "ฝ่ายเดินก่อน",
    noMovesYetDark: "ยังไม่มีตาเดิน — ฝ่ายสีเข้มเดินก่อน",
    maxThreads: "เธรด",
    maxDepthLabel: "ความลึก",
    maxTimeMsLabel: "เวลา",
    nodesExplored: "โหนด",
    navPlay: "เล่น",
    navLearn: "เรียนรู้",
    navTools: "เครื่องมือ",
    modeBasics: "เรียนรู้พื้นฐานหมากฮอส",
    toolAnalysisBoard: "กระดานวิเคราะห์",
    toolOpeningExplorer: "คลังเปิดหมาก",
    toolImportGame: "นำเข้าเกม (FEN / PDN)",
    basicsTitle: "พื้นฐานหมากฮอส (TCA 2025)",
    basicsCompleted: "ผ่านแล้ว",
    basicsLessonLabel: "บทที่",
    basicsStepLabel: "ขั้นตอน",
    basicsHint: "คำใบ้",
    basicsRetry: "ลองใหม่",
    basicsNext: "ถัดไป",
    basicsWrong: "ยังไม่ตรงกติกา — ลองอ่านคำอธิบายแล้วเดินใหม่อีกครั้ง!",
    basicsCorrect: "ยอดเยี่ยม! เข้าใจกติกาข้อนี้แล้ว",
    basicsAllDone: "ยินดีด้วย! เรียนครบทั้ง 6 บทพื้นฐานแล้ว พร้อมลุยฝึกซ้อมและกลหมากฮอส",
    engineLoading: "กำลังโหลดเอนจิน...",
    engineLoadError: "โหลดเอนจินไม่สำเร็จ",
    retry: "ลองใหม่",
    reviewTitle: "วิเคราะห์เกม",
    reviewOpen: "วิเคราะห์เกม",
    reviewClose: "ปิดการวิเคราะห์",
    reviewToolItem: "วิเคราะห์เกม",
    reviewPdnButton: "วิเคราะห์เกมนี้",
    reviewRunning: "กำลังวิเคราะห์ตำแหน่ง...",
    reviewCancel: "ยกเลิก",
    reviewRerun: "วิเคราะห์ใหม่",
    reviewDepthLabel: "ความลึก",
    reviewPresetQuick: "เร็ว",
    reviewPresetStandard: "มาตรฐาน",
    reviewPresetDeep: "ลึก",
    reviewNeedMoves: "เล่นหรือนำเข้าเกมที่มีอย่างน้อยหนึ่งตาก่อน",
    reviewGameOngoing: "เล่นเกมให้จบก่อน หรือใช้กระดานวิเคราะห์เพื่อดูเกมที่กำลังเล่นอยู่",
    reviewFailed: "วิเคราะห์เกมไม่สำเร็จ",
    reviewAccuracy: "ความแม่นยำ",
    reviewMoves: "ตา",
    reviewGraph: "กราฟค่าประเมิน (คลิกเพื่อไปยังตาที่ต้องการ)",
    reviewBestMove: "ตาที่ดีที่สุด",
    reviewBestWas: "ตาที่ดีที่สุดคือ",
    reviewShowBest: "แสดงตาที่ดีที่สุด",
    reviewBackToMove: "กลับไปที่ตานี้",
    reviewStartPosition: "ตำแหน่งเริ่มต้น",
    reviewFinalPosition: "ตำแหน่งสุดท้าย",
    reviewSelectMove: "เลือกตาเดินเพื่อดูผลการประเมิน",
    reviewEvalLabel: "ค่าประเมิน",
    reviewClass: {
      brilliant: "ยอดเยี่ยม",
      great: "ดีมาก",
      best: "ดีที่สุด",
      excellent: "ยอดเยี่ยมรองลงมา",
      good: "ดี",
      book: "ตำราเปิดหมาก",
      inaccuracy: "ไม่แม่นยำ",
      mistake: "พลาด",
      blunder: "พลาดหนัก",
      forced: "จำเป็นต้องเดิน",
    },
    reviewClassHint: {
      brilliant: "เสียสละหมากแล้วได้ผลลัพธ์ที่ดีกว่า",
      great: "ตาเดียวที่รักษาสถานการณ์ไว้ได้",
      best: "ตัวเลือกอันดับหนึ่งของเอนจิน",
      excellent: "เกือบดีเท่าตาที่ดีที่สุด",
      good: "ตาเดินที่มั่นคง",
      book: "อยู่ในตำราเปิดหมาก",
      inaccuracy: "เสียเปรียบเล็กน้อย",
      mistake: "เสียเปรียบอย่างมีนัยสำคัญ",
      blunder: "พลาดร้ายแรงที่พลิกเกม",
      forced: "มีทางเดินที่ถูกกติกาเพียงทางเดียว",
    },
    cgTitle: "สร้างเกม",
    cgMinutes: "เวลาต่อฝ่าย (นาที)",
    cgIncrement: "เวลาที่เพิ่มต่อตา (วินาที)",
    cgCreate: "สร้างเกม",
    cgStartGame: "เริ่มเกม",
    homeCustom: "กำหนดเอง",
    rematch: "เล่นอีกครั้ง",
    newOpponent: "คู่ต่อสู้ใหม่",
    customTimeControl: "ตั้งเวลาเอง",
    incrementShort: "เวลาเพิ่ม",
    closeLabel: "ปิด",
    premoveToggle: "เดินล่วงหน้า (เดินระหว่างตาคู่ต่อสู้)",
    exportPng: "บันทึกภาพ",
    exportGif: "ส่งออก GIF",
    copyLink: "คัดลอกลิงก์",
    exportImageSaved: "บันทึกภาพกระดานแล้ว",
    exportGifBuilding: "กำลังสร้าง GIF...",
    exportGifSaved: "บันทึก GIF แล้ว",
    exportFailed: "ส่งออกไม่สำเร็จ",
    linkCopied: "คัดลอกลิงก์แล้ว",
    sharedPositionLoaded: "โหลดตำแหน่งจากลิงก์แล้ว",
    profileActivity: "กิจกรรม",
    profileActivities: "กิจกรรม",
    profileActiveDays: "วันที่เล่น",
    profileLess: "น้อย",
    profileMore: "มาก",
    profileGamesLower: "เกม",
    profilePuzzlesLower: "โจทย์",
    profileThemes: "ผลโจทย์แยกตามธีม",
    profileThemesEmpty: "แก้โจทย์สักสองสามข้อเพื่อดูผลแยกตามธีม",
    profileThemeSolved: "แก้ได้",
    profileThemeAvg: "เรตติ้งโจทย์เฉลี่ย",
    profileWeakestTheme: "ควรฝึกเพิ่ม",
    offlineReady: "พร้อมเล่นกับคอมพิวเตอร์แบบออฟไลน์แล้ว",
  },
};
