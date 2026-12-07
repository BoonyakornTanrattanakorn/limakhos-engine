import type { Locale } from "../i18n/messages";
import type { PuzzleThemeId } from "./data";

export interface PuzzleLabels {
  title: string;
  tabRated: string;
  tabStreak: string;
  tabStorm: string;
  loading: string;
  loadError: string;
  retry: string;
  opponentMoving: string;
  yourTurn: string;
  findBestLight: string;
  findBestDark: string;
  notTheMove: string;
  tryAgain: string;
  viewSolution: string;
  hint: string;
  success: string;
  solutionShown: string;
  nextPuzzle: string;
  puzzleLabel: string;
  puzzleRating: string;
  ratingLabel: string;
  unratedReplay: string;
  ratingHidden: string;
  streakLabel: string;
  themesLabel: string;
  themeFilter: string;
  allThemes: string;
  history: string;
  historyEmpty: string;
  copyLink: string;
  linkCopied: string;
  solvedOk: string;
  solvedFail: string;
  // Streak
  streakTitle: string;
  streakDesc: string;
  streakStart: string;
  streakScore: string;
  streakBest: string;
  streakSkip: string;
  streakOver: string;
  streakNewBest: string;
  newRun: string;
  // Storm
  stormTitle: string;
  stormDesc: string;
  stormStart: string;
  stormSolved: string;
  stormMistakes: string;
  stormOver: string;
  stormBest: string;
  stormNewBest: string;
  stormPenalty: string;
  themes: Record<PuzzleThemeId, string>;
}

const en: PuzzleLabels = {
  title: "Puzzles",
  tabRated: "Train",
  tabStreak: "Streak",
  tabStorm: "Storm",
  loading: "Loading puzzles...",
  loadError: "Could not load the puzzle set",
  retry: "Retry",
  opponentMoving: "Watch the opponent's move...",
  yourTurn: "Your turn",
  findBestLight: "Find the best move for Light.",
  findBestDark: "Find the best move for Dark.",
  notTheMove: "That's not the move!",
  tryAgain: "Try something else",
  viewSolution: "View the solution",
  hint: "Hint",
  success: "Success!",
  solutionShown: "Solution shown",
  nextPuzzle: "Next puzzle",
  puzzleLabel: "Puzzle",
  puzzleRating: "Puzzle rating",
  ratingLabel: "Your rating",
  unratedReplay: "Replay: your rating does not change",
  ratingHidden: "Rating revealed after you solve it",
  streakLabel: "Streak",
  themesLabel: "Themes",
  themeFilter: "Theme",
  allThemes: "All themes",
  history: "Puzzle history",
  historyEmpty: "Your recent puzzles will appear here.",
  copyLink: "Copy link",
  linkCopied: "Link copied",
  solvedOk: "Solved",
  solvedFail: "Failed",
  streakTitle: "Puzzle Streak",
  streakDesc: "Solve puzzles of rising difficulty. One mistake ends the run.",
  streakStart: "Start run",
  streakScore: "Score",
  streakBest: "Best",
  streakSkip: "Skip puzzle",
  streakOver: "Run over",
  streakNewBest: "New best streak!",
  newRun: "New run",
  stormTitle: "Puzzle Storm",
  stormDesc: "Solve as many puzzles as you can in 3 minutes. A mistake costs 10 seconds.",
  stormStart: "Start storm",
  stormSolved: "Solved",
  stormMistakes: "Mistakes",
  stormOver: "Time's up!",
  stormBest: "Best",
  stormNewBest: "New high score!",
  stormPenalty: "-10s",
  themes: {
    oneMove: "One-move",
    short: "Short (2 moves)",
    long: "Long (3 moves)",
    veryLong: "Very long (4+)",
    multiCapture: "Multi-capture",
    sacrifice: "Sacrifice",
    quietMove: "Quiet move",
    promotion: "Promotion",
    kingTactic: "King tactic",
    crushing: "Crushing",
    advantage: "Advantage",
    wipeout: "Wipeout",
    blockade: "Blockade",
    opening: "Opening",
    middlegame: "Middlegame",
    endgame: "Endgame",
  },
};

const th: PuzzleLabels = {
  title: "โจทย์หมากฮอส",
  tabRated: "ฝึกฝน",
  tabStreak: "ต่อเนื่อง",
  tabStorm: "พายุ",
  loading: "กำลังโหลดโจทย์...",
  loadError: "โหลดชุดโจทย์ไม่สำเร็จ",
  retry: "ลองใหม่",
  opponentMoving: "ดูตาเดินของคู่ต่อสู้...",
  yourTurn: "ตาของคุณ",
  findBestLight: "หาตาเดินที่ดีที่สุดของฝ่ายสีอ่อน",
  findBestDark: "หาตาเดินที่ดีที่สุดของฝ่ายสีเข้ม",
  notTheMove: "ยังไม่ใช่ตาที่ถูก!",
  tryAgain: "ลองตาอื่น",
  viewSolution: "ดูเฉลย",
  hint: "คำใบ้",
  success: "สำเร็จ!",
  solutionShown: "แสดงเฉลยแล้ว",
  nextPuzzle: "โจทย์ข้อถัดไป",
  puzzleLabel: "โจทย์",
  puzzleRating: "เรตติ้งโจทย์",
  ratingLabel: "เรตติ้งของคุณ",
  unratedReplay: "เล่นซ้ำ: เรตติ้งของคุณไม่เปลี่ยน",
  ratingHidden: "จะแสดงเรตติ้งหลังแก้โจทย์ได้",
  streakLabel: "ชนะติดต่อกัน",
  themesLabel: "ธีม",
  themeFilter: "ธีม",
  allThemes: "ทุกธีม",
  history: "ประวัติโจทย์",
  historyEmpty: "โจทย์ที่เพิ่งเล่นจะแสดงที่นี่",
  copyLink: "คัดลอกลิงก์",
  linkCopied: "คัดลอกลิงก์แล้ว",
  solvedOk: "แก้ได้",
  solvedFail: "พลาด",
  streakTitle: "โจทย์ต่อเนื่อง",
  streakDesc: "แก้โจทย์ที่ยากขึ้นเรื่อยๆ พลาดครั้งเดียวจบรอบ",
  streakStart: "เริ่มรอบ",
  streakScore: "คะแนน",
  streakBest: "สูงสุด",
  streakSkip: "ข้ามโจทย์",
  streakOver: "จบรอบ",
  streakNewBest: "สถิติใหม่!",
  newRun: "เริ่มรอบใหม่",
  stormTitle: "โจทย์พายุ",
  stormDesc: "แก้โจทย์ให้ได้มากที่สุดใน 3 นาที พลาดหนึ่งครั้งเสียเวลา 10 วินาที",
  stormStart: "เริ่มพายุ",
  stormSolved: "แก้ได้",
  stormMistakes: "พลาด",
  stormOver: "หมดเวลา!",
  stormBest: "สูงสุด",
  stormNewBest: "สถิติใหม่!",
  stormPenalty: "-10 วิ",
  themes: {
    oneMove: "ตาเดียว",
    short: "สั้น (2 ตา)",
    long: "ยาว (3 ตา)",
    veryLong: "ยาวมาก (4+)",
    multiCapture: "กินหลายตัว",
    sacrifice: "เสียสละ",
    quietMove: "ตาเดินเงียบ",
    promotion: "เข้าฮอส",
    kingTactic: "กลของฮอส",
    crushing: "ชนะขาด",
    advantage: "ได้เปรียบ",
    wipeout: "กินหมด",
    blockade: "บีบอับ",
    opening: "เปิดเกม",
    middlegame: "กลางเกม",
    endgame: "ท้ายเกม",
  },
};

export const PUZZLE_LABELS: Record<Locale, PuzzleLabels> = { en, th };

export function themeLabel(labels: PuzzleLabels, id: string): string {
  return (labels.themes as Record<string, string>)[id] ?? id;
}
