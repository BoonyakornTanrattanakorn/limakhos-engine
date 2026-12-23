import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, "..");

const SITE_URL = "https://boonyakorntanrattanakorn.github.io/limakhos-engine";
const OG_IMAGE_URL = `${SITE_URL}/og-image.png`;
const START_FEN = "W:W1,2,3,4,5,6,7,8:B25,26,27,28,29,30,31,32";

const { MAIN_DIAGONAL_SQUARES, rowColToSquare, squareToDisplayCell, squareToSvgCenter } =
  await import(pathToFileURL(resolve(webRoot, "src/board/coords.ts")).href);
const { BASICS_LESSONS } = await import(
  pathToFileURL(resolve(webRoot, "src/study/basics.ts")).href
);
const { PRACTICE_MODULES } = await import(
  pathToFileURL(resolve(webRoot, "src/study/practice.ts")).href
);
const { KON_MAKHOS_PUZZLES } = await import(
  pathToFileURL(resolve(webRoot, "src/study/puzzles.ts")).href
);
const { FORMATIONS, OPENING_BOOK } = await import(
  pathToFileURL(resolve(webRoot, "src/study/openings.ts")).href
);

function escapeHtml(raw) {
  return String(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseFen(fen) {
  const parts = fen.trim().split(":");
  const turn = parts[0] === "B" ? "dark" : "light";
  const pieces = new Map();
  for (const part of parts.slice(1)) {
    if (!part) continue;
    const prefix = part[0];
    if (prefix !== "W" && prefix !== "B") continue;
    const color = prefix === "W" ? "light" : "dark";
    const list = part.slice(1);
    if (!list) continue;
    for (const token of list.split(",")) {
      const trimmed = token.trim();
      if (!trimmed) continue;
      const isKing = trimmed.startsWith("K");
      const sq = Number(isKing ? trimmed.slice(1) : trimmed);
      if (sq >= 1 && sq <= 32) {
        pieces.set(sq, { color, kind: isKing ? "king" : "man" });
      }
    }
  }
  return { turn, pieces };
}

function applyQuietMoves(fen, moves) {
  const state = parseFen(fen);
  for (const mv of moves) {
    const [fromStr, toStr] = mv.split("-");
    const from = Number(fromStr);
    const to = Number(toStr);
    const piece = state.pieces.get(from);
    if (!piece) continue;
    state.pieces.delete(from);
    const promotes =
      piece.kind === "man" &&
      ((piece.color === "light" && to >= 29) || (piece.color === "dark" && to <= 4));
    state.pieces.set(to, {
      color: piece.color,
      kind: promotes ? "king" : piece.kind,
    });
    state.turn = state.turn === "light" ? "dark" : "light";
  }
  return state;
}

function renderPieceSvgElements(x, y, color, kind) {
  const cx = x + 50;
  const cy = y + 50;
  const isLight = color === "light";
  const fill = isLight ? "#f2e7d2" : "#24252a";
  const rim = isLight ? "#8f7b5d" : "#5d606b";
  const ring = isLight ? "#c9b898" : "#3f414a";
  const shadow = isLight ? "rgba(70,50,25,0.35)" : "rgba(0,0,0,0.5)";

  if (kind === "king") {
    const crownFill = isLight ? "#d59120" : "#f2cd6b";
    const crownStroke = isLight ? "#8a6116" : "#3d2b07";
    return `
      <circle cx="${cx}" cy="${cy + 4}" r="39" fill="${shadow}"/>
      <circle cx="${cx}" cy="${cy + 2}" r="39" fill="${isLight ? "#a89371" : "#111215"}" stroke="${rim}" stroke-width="2"/>
      <circle cx="${cx}" cy="${cy - 1}" r="39" fill="${fill}" stroke="${rim}" stroke-width="2.5"/>
      <circle cx="${cx}" cy="${cy - 1}" r="31" fill="none" stroke="#d59120" stroke-width="3"/>
      <path d="M ${cx - 16} ${cy + 9} L ${cx - 20} ${cy - 9} L ${cx - 9} ${cy - 1} L ${cx} ${cy - 15} L ${cx + 9} ${cy - 1} L ${cx + 20} ${cy - 9} L ${cx + 16} ${cy + 9} Z" fill="${crownFill}" stroke="${crownStroke}" stroke-width="2" stroke-linejoin="round"/>
      <rect x="${cx - 15}" y="${cy + 12}" width="30" height="4" rx="1.5" fill="${crownFill}" stroke="${crownStroke}" stroke-width="1.4"/>
    `;
  }

  return `
    <circle cx="${cx}" cy="${cy + 3}" r="38" fill="${shadow}"/>
    <circle cx="${cx}" cy="${cy}" r="38" fill="${fill}" stroke="${rim}" stroke-width="2.5"/>
    <circle cx="${cx}" cy="${cy}" r="29" fill="none" stroke="${ring}" stroke-width="2"/>
    <circle cx="${cx}" cy="${cy}" r="18" fill="none" stroke="${ring}" stroke-width="1.6"/>
  `;
}

function renderBoardSvg(fenOrState, opts = {}) {
  const {
    orientation = "light",
    showNumbers = true,
    highlightMainDiag = true,
    arrow = null,
    label = "Thai Draughts board",
  } = opts;

  const state = typeof fenOrState === "string" ? parseFen(fenOrState) : fenOrState;
  const cells = [];

  for (let displayRow = 0; displayRow < 8; displayRow++) {
    for (let displayCol = 0; displayCol < 8; displayCol++) {
      const row = orientation === "light" ? 7 - displayRow : displayRow;
      const col = orientation === "light" ? displayCol : 7 - displayCol;
      const sq = rowColToSquare(row, col);
      const isDark = sq !== null;
      const x = displayCol * 100;
      const y = displayRow * 100;
      const isMainDiag = isDark && highlightMainDiag && MAIN_DIAGONAL_SQUARES.has(sq);

      cells.push(
        `<rect x="${x}" y="${y}" width="100" height="100" fill="${isDark ? "#b9743f" : "#e2c497"}"/>`,
      );
      if (isMainDiag) {
        cells.push(
          `<rect x="${x}" y="${y}" width="100" height="100" fill="#d59120" fill-opacity="0.18"/>`,
        );
      }
      if (isDark && showNumbers) {
        cells.push(
          `<text x="${x + 8}" y="${y + 22}" font-family="Roboto Mono, monospace" font-size="18" font-weight="700" fill="rgba(255,238,214,0.92)">${sq}</text>`,
        );
      }
    }
  }

  const piecesSvg = [];
  for (const [sq, piece] of state.pieces.entries()) {
    const { displayRow, displayCol } = squareToDisplayCell(sq, orientation);
    piecesSvg.push(
      renderPieceSvgElements(displayCol * 100, displayRow * 100, piece.color, piece.kind),
    );
  }

  let arrowSvg = "";
  if (arrow) {
    const pts = arrow.path && arrow.path.length >= 2 ? arrow.path : [arrow.from, arrow.to];
    const coords = pts.map((sq) => squareToSvgCenter(sq, orientation));
    const last = coords[coords.length - 1];
    const prev = coords[coords.length - 2];
    const dx = last.x - prev.x;
    const dy = last.y - prev.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const headLen = 28;
    const endX = last.x - ux * 16;
    const endY = last.y - uy * 16;
    const polyPts = coords.map((p, i) =>
      i === coords.length - 1 ? `${endX.toFixed(1)},${endY.toFixed(1)}` : `${p.x},${p.y}`,
    );
    const tipX = last.x - ux * 4;
    const tipY = last.y - uy * 4;
    const base1X = tipX - ux * headLen + uy * 14;
    const base1Y = tipY - uy * headLen - ux * 14;
    const base2X = tipX - ux * headLen - uy * 14;
    const base2Y = tipY - uy * headLen + ux * 14;
    arrowSvg = `
      <polyline points="${polyPts.join(" ")}" fill="none" stroke="#629924" stroke-opacity="0.88" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/>
      <polygon points="${tipX.toFixed(1)},${tipY.toFixed(1)} ${base1X.toFixed(1)},${base1Y.toFixed(1)} ${base2X.toFixed(1)},${base2Y.toFixed(1)}" fill="#629924" fill-opacity="0.95"/>
    `;
  }

  return `<svg class="diagram-svg" viewBox="0 0 800 800" role="img" aria-label="${escapeHtml(label)}">${cells.join("")}${piecesSvg.join("")}${arrowSvg}</svg>`;
}

const LOGO_SVG = `<svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true"><circle cx="12" cy="12" r="10.25" fill="none" stroke="#d59120" stroke-width="1.8"/><circle cx="12" cy="12" r="7.2" fill="none" stroke="#b58863" stroke-width="1.1"/><path d="M7.2 15.2l1.2-5.6 3.6 2.5 3.6-2.5 1.2 5.6H7.2zm.6 1.8h8.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><circle cx="8.2" cy="8.2" r="0.9" fill="#d59120"/><circle cx="12" cy="6.8" r="1" fill="#d59120"/><circle cx="15.8" cy="8.2" r="0.9" fill="#d59120"/></svg>`;

function renderPageShell({
  slug,
  title,
  description,
  breadcrumbNameTh,
  breadcrumbNameEn,
  activeNav,
  playHref,
  playLabelTh,
  playLabelEn,
  bodyHtml,
}) {
  const canonical = `${SITE_URL}/${slug}/`;
  const breadcrumbJson = JSON.stringify(
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        {
          "@type": "ListItem",
          position: 1,
          name: "หน้าแรก — Limakhos",
          item: `${SITE_URL}/`,
        },
        {
          "@type": "ListItem",
          position: 2,
          name: `${breadcrumbNameTh} (${breadcrumbNameEn})`,
          item: canonical,
        },
      ],
    },
    null,
    2,
  );

  const navLink = (href, id, label) =>
    `<a href="${href}"${activeNav === id ? ' aria-current="page"' : ""}>${label}</a>`;

  return `<!doctype html>
<html lang="th" data-theme="light">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)}</title>
    <meta name="description" content="${escapeHtml(description)}" />
    <link rel="canonical" href="${canonical}" />
    <script>
      try {
        var p = JSON.parse(localStorage.getItem("limakhos_ui_prefs_v2"));
        if (p && p.uiTheme === "dark") document.documentElement.dataset.theme = "dark";
      } catch (e) {}
    </script>
    <meta name="theme-color" content="#edebe9" />
    <meta property="og:type" content="article" />
    <meta property="og:site_name" content="Limakhos" />
    <meta property="og:locale" content="th_TH" />
    <meta property="og:locale:alternate" content="en_US" />
    <meta property="og:url" content="${canonical}" />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    <meta property="og:image" content="${OG_IMAGE_URL}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="Limakhos — หมากฮอส 8 ตัว (Thai Draughts)" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeHtml(title)}" />
    <meta name="twitter:description" content="${escapeHtml(description)}" />
    <meta name="twitter:image" content="${OG_IMAGE_URL}" />
    <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
    <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png" />
    <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link
      rel="stylesheet"
      href="https://fonts.googleapis.com/css2?family=Noto+Sans+Thai:wght@300;400;600;700&family=Noto+Sans:wght@300;400;600;700&family=Roboto:wght@300;400&family=Roboto+Mono:wght@400;600;700&display=swap"
    />
    <link rel="stylesheet" href="/src/styles/pages.css" />
    <script type="application/ld+json">
${breadcrumbJson}
    </script>
  </head>
  <body>
    <header class="page-header">
      <div class="page-header-inner">
        <a class="brand-link" href="/">
          ${LOGO_SVG}
          <span>Limakhos</span>
        </a>
        <nav class="page-nav" aria-label="Primary navigation">
          ${navLink("/", "home", "เล่นเกม / Play")}
          ${navLink("/rules/", "rules", "กติกา / Rules")}
          ${navLink("/learn/", "learn", "วิธีเล่น / Learn")}
          ${navLink("/puzzles/", "puzzles", "กลหมากฮอส / Puzzles")}
          ${navLink("/openings/", "openings", "เปิดหมาก / Openings")}
        </nav>
        <a class="btn-cta" href="${playHref}">${escapeHtml(playLabelTh)} / ${escapeHtml(playLabelEn)}</a>
      </div>
    </header>

    <main class="page-container">
      <nav class="breadcrumb" aria-label="Breadcrumb">
        <a href="/">หน้าแรก / Home</a>
        <span aria-hidden="true">›</span>
        <span>${escapeHtml(breadcrumbNameTh)} (${escapeHtml(breadcrumbNameEn)})</span>
      </nav>
      ${bodyHtml}
    </main>

    <footer class="page-footer">
      <div class="page-footer-inner">
        <span>Limakhos — หมากฮอส 8 ตัว ตามกติกาสมาคมกีฬาหมากรุกสากลแห่งประเทศไทย พ.ศ. 2568 (TCA 2025)</span>
        <div class="footer-links">
          <a href="/?mode=ai">เล่นกับ AI</a>
          <a href="/rules/">กติกาหมากฮอส</a>
          <a href="/learn/">วิธีเล่น 6 บท</a>
          <a href="/puzzles/">กลหมากฮอส</a>
          <a href="/openings/">เปิดหมาก 6 ทรง</a>
        </div>
      </div>
    </footer>
  </body>
</html>
`;
}

function buildRulesPage() {
  const startBoard = renderBoardSvg(START_FEN, {
    label: "ตำแหน่งเริ่มต้นหมากฮอส 8 ตัว หมายเลข 1–32 และเส้นทแยงหลัก 4–29",
  });
  const kingHaltBoard = renderBoardSvg("W:WK4:B18,26", {
    arrow: { from: 4, to: 31, path: [4, 22, 31] },
    label: "ฮอสหยุดหลังตัวกิน (King Halt) 4x22x31",
  });
  const promoStopBoard = renderBoardSvg("W:W22:B26,27", {
    arrow: { from: 22, to: 31 },
    label: "เบี้ยเข้าฮอสแล้วจบตาเดินทันที 22x31",
  });

  const bodyHtml = `
    <section class="hero-card">
      <span class="hero-kicker">TCA 2568 / 2025 Official Rules</span>
      <h1>กติกาหมากฮอส 8 ตัว (พ.ศ. 2568)</h1>
      <p class="hero-en">Official 8-Piece Thai Draughts (Makhos 8) Competition Rules — Thailand Chess Association B.E. 2568</p>
      <p class="hero-desc">
        สรุปกติกาการแข่งขันหมากฮอส 8 ตัวอย่างเป็นทางการของสมาคมกีฬาหมากรุกสากลแห่งประเทศไทย พ.ศ. 2568 (TCA 2025)
        ตั้งแต่การจัดกระดาน 1–32 การเดินเบี้ยและฮอส กฎบังคับกินแบบไม่บังคับกินมากที่สุด ไปจนถึงกฎเสมอ 16 ตาเดิน
        <span class="en-note">Summary of official TCA 2025 Makhos 8 rules: 1–32 board numbering, forward Man movement &amp; capture, no-majority mandatory capture, flying King halt, promotion stopping the turn, and the 16-move draw rule.</span>
      </p>
      <div class="hero-actions">
        <a class="btn-cta" href="/?mode=ai">เล่นเลย (สู้กับ AI) / Play vs AI</a>
        <a class="btn-secondary" href="/learn/">เรียนวิธีเล่น 6 บท / Learn Basics</a>
        <a class="btn-secondary" href="/?mode=analysis">เปิดกระดานวิเคราะห์ / Analysis Board</a>
      </div>
    </section>

    <div class="toc-bar">
      <a class="toc-pill" href="#setup">1. กระดานและการตั้งหมาก</a>
      <a class="toc-pill" href="#movement">2. การเดินและการเข้าฮอส</a>
      <a class="toc-pill" href="#capture">3. กฎบังคับกิน &amp; ฮอสหยุดหลังตัวกิน</a>
      <a class="toc-pill" href="#outcome">4. การแพ้ ชนะ เสมอ 16 ตา</a>
      <a class="toc-pill" href="#clock-notation">5. นาฬิกา &amp; การจดบันทึกหมาก</a>
    </div>

    <section class="section-card" id="setup">
      <h2>1. กระดานและการตั้งหมาก (มาตรา 1–4)</h2>
      <p class="section-sub">Board Setup &amp; 1–32 Numbering (Chapter 1, Articles 1–4)</p>
      <div class="grid-2">
        <div>
          <ul class="rule-list">
            <li><strong>กระดาน 8×8 (64 ช่อง):</strong> ใช้เฉพาะ<strong>ตาสีเข้ม 32 ช่อง</strong> หมายเลข <span class="mono">1–32</span> (มาตรา 2)</li>
            <li><strong>หมากฝั่งละ 8 ตัว (รวม 16 ตัว):</strong> วางบนตาสีเข้ม 2 แถวหลังของแต่ละฝั่ง แถวละ 4 ตัว (มาตรา 3–4)</li>
            <li><strong>ฝ่ายสีอ่อนเดินก่อน:</strong> ฝ่ายสีอ่อนวางที่หมายเลข <span class="mono">1–8</span> และเริ่มเดินก่อนเสมอ ฝ่ายสีเข้มวางที่ <span class="mono">25–32</span> (มาตรา 1, 4)</li>
            <li><strong>เส้นทแยงหลัก (Main Diagonal):</strong> แนว <span class="mono">4–8–11–15–18–22–25–29</span> ยาวที่สุด 8 ช่อง (ไฮไลต์สีทอง)</li>
          </ul>
          <p class="en-note">
            Played on the 32 dark squares (1–32) of an 8×8 board. Each player starts with 8 men on their first two ranks; Light (squares 1–8) moves first against Dark (25–32).
          </p>
        </div>
        <div class="diagram-wrap">
          ${startBoard}
          <span class="diagram-caption">ผังหมายเลข 1–32 และตำแหน่งเริ่มต้น (ฝั่งสีอ่อนด้านล่าง)</span>
        </div>
      </div>
    </section>

    <section class="section-card" id="movement">
      <h2>2. การเดินเบี้ยและการเข้าฮอส (มาตรา 5)</h2>
      <p class="section-sub">Man Movement, Promotion &amp; Flying King (Article 5)</p>
      <ul class="rule-list">
        <li><strong>เบี้ย (Man / เบี้ย):</strong> เดินเฉียงไปข้างหน้าได้ครั้งละ 1 ช่องเท่านั้น ห้ามเดินถอยหลัง (เช่น เบี้ยตา <span class="mono">2</span> เดินไป <span class="mono">6</span> หรือ <span class="mono">7</span>)</li>
        <li><strong>การเข้าฮอส (Promotion):</strong> เมื่อเบี้ยเดินหรือกินถึงแถวหลังสุดของคู่แข่ง (<span class="mono">29–32</span> สำหรับสีอ่อน, <span class="mono">1–4</span> สำหรับสีเข้ม) จะเลื่อนขั้นเป็น <strong>ฮอส (Flying King)</strong></li>
        <li><strong>ฮอส (King / ฮอส):</strong> เดินเฉียงได้ทั้ง 4 ทิศทาง (หน้าและหลัง) ไกลกี่ช่องก็ได้ตราบที่ไม่มีหมากขวางทาง</li>
      </ul>
      <p class="en-note">
        A Man moves 1 square diagonally forward and never backward. Reaching the opponent's back rank crowns it as a Flying King, which slides any number of vacant squares along all 4 diagonals.
      </p>
    </section>

    <section class="section-card" id="capture">
      <h2>3. กฎการกินและจังหวะพิเศษ (มาตรา 5–6)</h2>
      <p class="section-sub">Mandatory Capture, No-Majority Rule, King Halt &amp; Promotion Stop (Articles 5–6)</p>
      <ul class="rule-list">
        <li><strong>บังคับกิน (Mandatory Capture):</strong> หากมีหมากคู่แข่งอยู่ติดแนวทแยงและมีช่องว่างถัดไปทันที ผู้เล่นต้องกิน ห้ามเดินตาปกติแทน</li>
        <li><strong>เบี้ยธรรมดากินไปข้างหน้าเท่านั้น:</strong> กติกา TCA 2568 ไม่อนุญาตให้เบี้ยธรรมดากินถอยหลัง (ต่างจากฮอสที่กินได้ทั้งหน้าและหลัง)</li>
        <li><strong>ไม่บังคับกินมากที่สุด (No Majority Rule):</strong> หากมีหลายสายให้กิน (เช่น กิน 1 ตัว กับกิน 2–3 ตัว) เลือกกินสายใดก็ได้ตามต้องการ (มาตรา 5)</li>
        <li><strong>กินหลายจังหวะ (Multi-Jump):</strong> เมื่อลงจอดแล้วยังมีหมากให้กินต่อได้ ต้องกินต่อเนื่องจนสุดสายในตาเดียวกัน</li>
        <li><strong>หยิบหมากที่ถูกกินออกทันที (Immediate Removal):</strong> หมากที่ถูกข้ามจะถูกนำออกจากกระดานทันทีระหว่างจังหวะกิน ทำให้ฮอสสามารถหักศอกกลับ 180° ผ่านช่องที่เพิ่งว่างได้</li>
        <li><strong>ฮอสหยุดหลังตัวกิน (King Halt):</strong> เมื่อฮอสกระโดดข้ามหมากคู่แข่ง ต้องหยุดลงในช่องว่าง<em>ติดด้านหลัง</em>ตัวที่ถูกกินทันที (มาตรา 6)</li>
        <li><strong>เข้าฮอสแล้วจบตาเดินทันที (Promotion Ends Turn):</strong> หากเบี้ยกระโดดกินไปถึงตาเข้าฮอส ต้องหยุดตาเดินทันที แม้จะมีหมากคู่แข่งขวางต่อในแนวถัดไป (มาตรา 6)</li>
      </ul>
      <div class="grid-2" style="margin-top:16px;">
        <div class="diagram-wrap">
          ${kingHaltBoard}
          <span class="diagram-caption">ฮอสหยุดหลังตัวกิน: 4 กิน 18 จอดตา 22 แล้วหักกิน 26 ถึง 31 (4x22x31)</span>
        </div>
        <div class="diagram-wrap">
          ${promoStopBoard}
          <span class="diagram-caption">เข้าฮอสจบตาเดิน: 22x31 เข้าฮอสที่ตา 31 แล้วหยุดทันที แม้มี 27 อยู่ติดกัน</span>
        </div>
      </div>
    </section>

    <section class="section-card" id="outcome">
      <h2>4. การแพ้ ชนะ เสมอ และการนับ 16 ตา (มาตรา 11–19)</h2>
      <p class="section-sub">Win, Loss, Threefold Repetition &amp; 16-Move Draw Rule (Articles 11–19)</p>
      <div class="grid-2">
        <div class="sub-card">
          <h3>กรณีแพ้ (มาตรา 11)</h3>
          <ul class="rule-list">
            <li>หมดตัวหมากบนกระดาน</li>
            <li>หมดตาเดิน (อับตาเดิน / Stalemate ถือว่าแพ้)</li>
            <li>ผู้เล่นขอยอมแพ้ หรือถูกปรับแพ้</li>
            <li>หมดเวลาในนาฬิกา (มาตรา 21) — แพ้ทันทีไม่ว่าหมากจะเหลือกี่ตัว</li>
          </ul>
          <p class="en-note">Loss occurs with no pieces left, no legal moves left (stalemate), resignation, forfeit, or clock expiration.</p>
        </div>
        <div class="sub-card">
          <h3>กรณีเสมอ (มาตรา 13–16)</h3>
          <ul class="rule-list">
            <li><strong>ซ้ำรูปเดิม 3 ครั้ง (มาตรา 13):</strong> เกิดตำแหน่งกระดานเดิมซ้ำ 3 ครั้ง</li>
            <li><strong>นับ 16 ตาเดิน (มาตรา 14, 16):</strong> เดินฮอสโดยไม่มีการกินหรือเดินเบี้ยครบ <strong>16 ตาเต็ม (32 ply)</strong> ถือว่าเสมอ หากมีการเดินเบี้ยหรือกินให้เริ่มนับใหม่</li>
            <li><strong>ห้ามตกลงเสมอกันเอง (มาตรา 15):</strong> ต้องเล่นให้เข้าเงื่อนไขมาตรา 13 หรือ 14 เท่านั้น</li>
          </ul>
          <p class="en-note">Draws occur only by threefold repetition (Art. 13) or 16 full King-only moves without a Man move or capture (Art. 14). Mutual draw offers are not permitted (Art. 15).</p>
        </div>
      </div>
    </section>

    <section class="section-card" id="clock-notation">
      <h2>5. นาฬิกา จับเดิน และการจดบันทึกหมาก (มาตรา 7–10, 20–21, 43–47)</h2>
      <p class="section-sub">Touch-Move, Official Time Controls &amp; TCA Move Notation</p>
      <ul class="rule-list">
        <li><strong>กฎจับเดิน &amp; ปล่อยมือ (มาตรา 7–9):</strong> จับตัวใดที่มีตาเดินถูกกติกาต้องเดินตัวนั้น และเมื่อปล่อยมือแล้วถือว่าสิ้นสุดตาเดิน</li>
        <li><strong>กดนาฬิกามือเดียวกับที่เดิน (มาตรา 20):</strong> ใช้มือข้างเดียวกับที่จับหมากเดินในการกดนาฬิกา</li>
        <li><strong>ระดับเวลาทางการ (มาตรา 45–47):</strong> Standard <span class="mono">12+5</span> (12 นาที +5 วิ/ตา), Rapid <span class="mono">5+3</span>, Blitz <span class="mono">3+2</span></li>
        <li><strong>การจดบันทึกหมาก (มาตรา 43–44):</strong> เดินปกติใช้ <span class="mono">8-11</span>, กินใช้ <span class="mono">5x14</span>, กินหลายต่อแบบทางการเขียนต้นทางถึงปลายทาง เช่น <span class="mono">5x30</span> (แบบละเอียด <span class="mono">5x14x23x30</span>)</li>
      </ul>
      <div class="hero-actions" style="margin-top:16px;">
        <a class="btn-cta" href="/?mode=ai">ทดลองเล่นตามกติกา 2568 / Play Now</a>
        <a class="btn-secondary" href="/openings/">ดูทรงเปิดหมาก 6 รูปแบบ / Openings</a>
      </div>
    </section>
  `;

  return renderPageShell({
    slug: "rules",
    title: "กติกาหมากฮอส 8 ตัว (TCA 2568) — วิธีตั้งหมาก การเดิน การกิน การเสมอ | Limakhos",
    description:
      "สรุปกติกาหมากฮอส 8 ตัวอย่างเป็นทางการ สมาคมกีฬาหมากรุกสากลแห่งประเทศไทย พ.ศ. 2568 (TCA 2568) ครบทุกข้อ ตั้งแต่กระดาน 1–32 การเข้าฮอส จนถึงกฎเสมอ 16 ตา",
    breadcrumbNameTh: "กติกาหมากฮอส 8 ตัว",
    breadcrumbNameEn: "TCA 2025 Rules",
    activeNav: "rules",
    playHref: "/?mode=ai",
    playLabelTh: "เล่นเลย",
    playLabelEn: "Play Now",
    bodyHtml,
  });
}

function buildLearnPage() {
  const lessonsHtml = BASICS_LESSONS.map((lesson, lIdx) => {
    const stepsHtml = lesson.steps
      .map((step, sIdx) => {
        const boardSvg = renderBoardSvg(step.fen, {
          arrow: step.demoArrow ?? null,
          label: `${step.titleTh} (${step.titleEn})`,
        });
        return `
          <div class="step-row">
            <div>
              <div class="meta-row">
                <span class="badge badge-accent">ขั้นตอน ${lIdx + 1}.${sIdx + 1}</span>
                <span class="badge">ตาเดินที่ถูกต้อง: <span class="mono">${escapeHtml(step.acceptedMoves.join(" / "))}</span></span>
              </div>
              <h3>${escapeHtml(step.titleTh)}</h3>
              <p class="en-note" style="margin-bottom:8px;">${escapeHtml(step.titleEn)}</p>
              <p style="margin:0 0 6px;">${escapeHtml(step.explanationTh)}</p>
              <p class="en-note" style="margin:0 0 10px;">${escapeHtml(step.explanationEn)}</p>
              <p style="margin:0;"><strong>โจทย์ฝึก:</strong> ${escapeHtml(step.promptTh)}</p>
              <p class="en-note" style="margin:4px 0 0;"><strong>Prompt:</strong> ${escapeHtml(step.promptEn)}</p>
            </div>
            <div class="diagram-wrap">
              ${boardSvg}
              <span class="diagram-caption">${escapeHtml(step.hintTh)}</span>
            </div>
          </div>
        `;
      })
      .join("");

    return `
      <section class="section-card" id="${escapeHtml(lesson.id)}">
        <div class="meta-row">
          <span class="badge badge-amber">บทที่ ${lIdx + 1} / Lesson ${lIdx + 1}</span>
        </div>
        <h2>${escapeHtml(lesson.titleTh)} (${escapeHtml(lesson.titleEn)})</h2>
        <p class="section-sub">${escapeHtml(lesson.summaryTh)} — ${escapeHtml(lesson.summaryEn)}</p>
        ${stepsHtml}
      </section>
    `;
  }).join("");

  const practiceHtml = PRACTICE_MODULES.map(
    (mod) => `
      <div class="sub-card">
        <h3>${escapeHtml(mod.titleTh)}</h3>
        <p class="en-note">${escapeHtml(mod.titleEn)}</p>
        <p style="margin:8px 0;">${escapeHtml(mod.descriptionTh)}</p>
        <p class="en-note">${escapeHtml(mod.descriptionEn)}</p>
        <ul class="rule-list" style="margin-top:8px;">
          ${mod.drills
            .map(
              (d) =>
                `<li>${escapeHtml(d.titleTh)} <span class="badge">AI L${d.aiLevel}</span></li>`,
            )
            .join("")}
        </ul>
      </div>
    `,
  ).join("");

  const bodyHtml = `
    <section class="hero-card">
      <span class="hero-kicker">Step-by-Step Makhos Guide</span>
      <h1>วิธีเล่นหมากฮอส 8 ตัว — 6 บทเรียนพื้นฐาน &amp; 4 บทฝึกซ้อม</h1>
      <p class="hero-en">How to Play Thai Draughts (Makhos 8) — 6 Core Lessons &amp; 4 Interactive Practice Modules</p>
      <p class="hero-desc">
        เรียนรู้วิธีเล่นหมากฮอสไทยตั้งแต่ศูนย์ทีละบท ตั้งแต่การเดินเบี้ยบนกระดาน 1–32 กฎบังคับกิน กินหลายจังหวะ
        การเลือกสายกินอิสระ การเข้าฮอส ไปจนถึงเทคนิคฮอสบินหยุดหลังตัวกินและหักศอก 180°
        <span class="en-note">Master Makhos 8 fundamentals step by step with visual board diagrams, then practice directly on the interactive board against the WASM engine.</span>
      </p>
      <div class="hero-actions">
        <a class="btn-cta" href="/?mode=basics">เริ่มเรียนแบบโต้ตอบ / Interactive Basics</a>
        <a class="btn-secondary" href="/?mode=practice">เข้าโหมดฝึกซ้อม / Practice Drills</a>
        <a class="btn-secondary" href="/?mode=ai">เล่นกับบอท AI / Play vs AI</a>
      </div>
    </section>

    <div class="toc-bar">
      ${BASICS_LESSONS.map((l, i) => `<a class="toc-pill" href="#${escapeHtml(l.id)}">บทที่ ${i + 1}: ${escapeHtml(l.titleTh)}</a>`).join("")}
      <a class="toc-pill" href="#practice-modules">บทฝึกซ้อม 4 หมวด</a>
    </div>

    ${lessonsHtml}

    <section class="section-card" id="practice-modules">
      <h2>บทฝึกซ้อมปิดเกม 4 หมวด (Interactive Practice Modules)</h2>
      <p class="section-sub">ฝึกเดินจริงกับเอนจิน WASM ระดับสูงเพื่อเชี่ยวชาญการไล่ฮอสและคุมเส้นทแยงหลัก 4–29</p>
      <div class="grid-2">
        ${practiceHtml}
      </div>
      <div class="hero-actions" style="margin-top:16px;">
        <a class="btn-cta" href="/?mode=practice">ฝึกซ้อมในกระดานจริงเลย / Start Practice</a>
        <a class="btn-secondary" href="/puzzles/">ไปฝึกกลหมากฮอส 14 ด่าน / Solve Puzzles</a>
      </div>
    </section>
  `;

  return renderPageShell({
    slug: "learn",
    title: "วิธีเล่นหมากฮอส 8 ตัว (6 บทพื้นฐาน + ฝึกซ้อม) — สอนเล่นตั้งแต่เริ่มต้น | Limakhos",
    description:
      "สอนวิธีเล่นหมากฮอส 8 ตัวทีละขั้น 6 บทเรียนพื้นฐาน (เดินเบี้ย บังคับกิน กินหลายต่อ เข้าฮอส ฮอสบิน) พร้อม 4 บทฝึกซ้อมจริงบนกระดาน",
    breadcrumbNameTh: "วิธีเล่นหมากฮอส",
    breadcrumbNameEn: "Learn Makhos",
    activeNav: "learn",
    playHref: "/?mode=basics",
    playLabelTh: "เริ่มเรียนบนกระดาน",
    playLabelEn: "Learn Now",
    bodyHtml,
  });
}

function buildPuzzlesPage() {
  const puzzleCardsHtml = KON_MAKHOS_PUZZLES.map((puzzle, idx) => {
    const state = parseFen(puzzle.fen);
    const sideTh = state.turn === "light" ? "ฝ่ายสีอ่อนเดินก่อน" : "ฝ่ายสีเข้มเดินก่อน";
    const sideEn = state.turn === "light" ? "Light to move" : "Dark to move";
    const boardSvg = renderBoardSvg(state, {
      orientation: state.turn,
      label: `กลหมากฮอส #${idx + 1}: ${puzzle.titleTh}`,
    });

    return `
      <article class="sub-card">
        <div class="meta-row">
          <span class="badge badge-amber">#${idx + 1} • Rating ${puzzle.rating}</span>
          <span class="badge badge-accent">${escapeHtml(puzzle.themeTh)} (${escapeHtml(puzzle.themeEn)})</span>
          <span class="badge">${sideTh}</span>
        </div>
        <h3>${escapeHtml(puzzle.titleTh)}</h3>
        <p class="en-note" style="margin-bottom:12px;">${escapeHtml(puzzle.titleEn)} • ${sideEn}</p>
        <div class="diagram-wrap">
          ${boardSvg}
          <span class="diagram-caption">FEN: <span class="mono">${escapeHtml(puzzle.fen)}</span></span>
        </div>
        <details class="reveal-box">
          <summary>ดูคำใบ้ (Hint)</summary>
          <p style="margin:0 0 4px;">${escapeHtml(puzzle.hintTh)}</p>
          <p class="en-note" style="margin:0;">${escapeHtml(puzzle.hintEn)}</p>
        </details>
        <details class="reveal-box">
          <summary>ดูเฉลย (Solution)</summary>
          <div class="moves-seq">${escapeHtml(puzzle.solution.join("  →  "))}</div>
        </details>
      </article>
    `;
  }).join("");

  const bodyHtml = `
    <section class="hero-card">
      <span class="hero-kicker">Kon Makhos Tactical Puzzles</span>
      <h1>กลหมากฮอส (${KON_MAKHOS_PUZZLES.length} ด่านฝึกสมอง)</h1>
      <p class="hero-en">Kon Makhos — ${KON_MAKHOS_PUZZLES.length} Verified Thai Draughts Tactical Puzzles (TCA 2025)</p>
      <p class="hero-desc">
        รวมปริศนากลหมากฮอส 8 ตัวครบทุกเทคนิคสำคัญ: ต่อเสียสละเข้าฮอส, กินหลายจังหวะ, ฮอสหักศอก 180°,
        ฮอสหยุดหลังตัวกิน (King Halt), การเลือกสายกินอิสระ, กับดักเข้าฮอส และบีบอับตาเดิน (Stalemate)
        ทุกด่านตรวจสอบความถูกต้องด้วยเอนจิน WASM แล้ว
        <span class="en-note">Practice ${KON_MAKHOS_PUZZLES.length} engine-verified Kon Makhos puzzles covering sacrifices, multi-jumps, 180° King reversals, King halts, no-majority choices, and stalemate traps.</span>
      </p>
      <div class="hero-actions">
        <a class="btn-cta" href="/?mode=puzzles">ฝึกแก้กลหมากบนกระดานเลย / Solve Puzzles Now</a>
        <a class="btn-secondary" href="/learn/">ทบทวนพื้นฐาน / Basics</a>
      </div>
    </section>

    <section class="section-card">
      <h2>รายการกลหมากฮอสทั้งหมด (${KON_MAKHOS_PUZZLES.length} ข้อ)</h2>
      <p class="section-sub">ลองคิดหาตาเดินที่ดีที่สุดจากกระดานด้านล่าง หรือเปิดโหมดฝึกแก้แบบโต้ตอบเพื่อเก็บคะแนนเรตติ้ง</p>
      <div class="grid-cards">
        ${puzzleCardsHtml}
      </div>
      <div class="hero-actions" style="margin-top:18px;">
        <a class="btn-cta" href="/?mode=puzzles">เล่นโหมดกลหมากฮอสตอนนี้ / Play Puzzles Mode</a>
      </div>
    </section>
  `;

  return renderPageShell({
    slug: "puzzles",
    title: `กลหมากฮอส (Kon Makhos) — ${KON_MAKHOS_PUZZLES.length} ปริศนาหมากฮอส 8 ตัว พร้อมเฉลย | Limakhos`,
    description: `รวมกลหมากฮอส 8 ตัว ${KON_MAKHOS_PUZZLES.length} ด่าน ครบทุกเทคนิค: ต่อเสียสละ กินหลายจังหวะ ฮอสหักศอก 180° ฮอสหยุดหลังตัวกิน บีบอับตาเดิน พร้อมฝึกแก้ในกระดานจริง`,
    breadcrumbNameTh: "กลหมากฮอส",
    breadcrumbNameEn: "Kon Makhos Puzzles",
    activeNav: "puzzles",
    playHref: "/?mode=puzzles",
    playLabelTh: "เล่นกลหมากฮอส",
    playLabelEn: "Play Puzzles",
    bodyHtml,
  });
}

function buildOpeningsPage() {
  const formationsHtml = FORMATIONS.map((formation, idx) => {
    const lines = OPENING_BOOK.filter((l) => l.formationId === formation.id);
    const primaryLight = lines.find((l) => l.side === "light") ?? lines[0];
    const finalState = applyQuietMoves(START_FEN, primaryLight.moves);
    const firstMoveParts = primaryLight.moves[0].split("-").map(Number);
    const boardSvg = renderBoardSvg(finalState, {
      arrow:
        firstMoveParts.length === 2
          ? { from: firstMoveParts[0], to: firstMoveParts[1] }
          : null,
      label: `ทรงเปิดหมาก ${formation.nameTh} (${formation.nameEn})`,
    });

    const linesHtml = lines
      .map(
        (line) => `
          <div class="sub-card">
            <div class="meta-row">
              <span class="badge ${line.side === "light" ? "badge-amber" : "badge-accent"}">${
                line.side === "light" ? "ฝ่ายเดินก่อน (Light 1–8)" : "ฝ่ายเดินหลัง (Dark 25–32)"
              }</span>
              <span class="badge">${escapeHtml(line.variationTh)}</span>
            </div>
            <h3>${escapeHtml(line.nameTh)}</h3>
            <p class="en-note" style="margin-bottom:6px;">${escapeHtml(line.nameEn)} — ${escapeHtml(line.variationEn)}</p>
            <div class="moves-seq">${escapeHtml(line.moves.join("  "))}</div>
            <p style="margin:6px 0 4px;">${escapeHtml(line.noteTh)}</p>
            <p class="en-note" style="margin:0;">${escapeHtml(line.noteEn)}</p>
          </div>
        `,
      )
      .join("");

    return `
      <section class="section-card" id="${escapeHtml(formation.id)}">
        <div class="meta-row">
          <span class="badge badge-amber">ทรงที่ ${idx + 1} / Formation ${idx + 1}</span>
          <span class="badge">${lines.length} สายในตำรา (${lines.length} book lines)</span>
        </div>
        <div class="grid-2" style="align-items:center;margin-bottom:14px;">
          <div>
            <h2>${escapeHtml(formation.nameTh)} (${escapeHtml(formation.nameEn)})</h2>
            <p style="margin:8px 0 4px;">${escapeHtml(formation.summaryTh)}</p>
            <p class="en-note">${escapeHtml(formation.summaryEn)}</p>
            <p class="en-note" style="margin-top:10px;">
              ภาพกระดานตัวอย่างจากสาย <strong>${escapeHtml(primaryLight.nameTh)}</strong>:
              <span class="mono">${escapeHtml(primaryLight.moves.join(" "))}</span>
            </p>
          </div>
          <div class="diagram-wrap">
            ${boardSvg}
            <span class="diagram-caption">${escapeHtml(formation.nameTh)} — ${escapeHtml(primaryLight.nameTh)}</span>
          </div>
        </div>
        <div class="grid-2">
          ${linesHtml}
        </div>
      </section>
    `;
  }).join("");

  const bodyHtml = `
    <section class="hero-card">
      <span class="hero-kicker">Canonical Thai Opening Book</span>
      <h1>เปิดหมากฮอส 8 ตัว — 6 ทรงมาตรฐานไทย (${OPENING_BOOK.length} สาย)</h1>
      <p class="hero-en">Canonical Thai Draughts Openings (เปิดหมาก) — All 6 Formations &amp; ${OPENING_BOOK.length} Verified Lines</p>
      <p class="hero-desc">
        คลังเปิดหมากฮอส 8 ตัวมาตรฐานไทย ครอบคลุมครบทั้ง 6 ทรงหลัก ได้แก่ สามตัวเรียง อีปุ้ม มาตรฐาน กองโจร ดาวกระจาย และหนีบข้าง
        พร้อมสายเดินทั้งฝ่ายสีอ่อน (เดินก่อน 1–8) และฝ่ายสีเข้ม (เดินหลัง 25–32)
        <span class="en-note">Explore all 6 traditional Thai opening formations (Three-in-a-Row, E-Poom, Standard, Guerrilla, Starburst, Flank Pinch) for both Light and Dark.</span>
      </p>
      <div class="hero-actions">
        <a class="btn-cta" href="/?mode=opening">เปิดคลังหมากในกระดานวิเคราะห์ / Open Explorer</a>
        <a class="btn-secondary" href="/?mode=ai">ฝึกเปิดหมากสู้กับ AI / Play vs AI</a>
      </div>
    </section>

    <div class="toc-bar">
      ${FORMATIONS.map((f, i) => `<a class="toc-pill" href="#${escapeHtml(f.id)}">${i + 1}. ${escapeHtml(f.nameTh)} (${escapeHtml(f.nameEn)})</a>`).join("")}
    </div>

    ${formationsHtml}
  `;

  return renderPageShell({
    slug: "openings",
    title: "เปิดหมากฮอส 8 ตัว — 6 ทรงหมากมาตรฐานไทย (สามตัวเรียง อีปุ้ม กองโจร) | Limakhos",
    description: `คลังเปิดหมากฮอส 8 ตัว ครบ 6 ทรงมาตรฐานไทย: สามตัวเรียง อีปุ้ม มาตรฐาน กองโจร ดาวกระจาย หนีบข้าง รวม ${OPENING_BOOK.length} สายทั้งฝ่ายเดินก่อนและเดินหลัง`,
    breadcrumbNameTh: "เปิดหมาก 6 ทรง",
    breadcrumbNameEn: "Openings",
    activeNav: "openings",
    playHref: "/?mode=opening",
    playLabelTh: "เปิดคลังหมาก",
    playLabelEn: "Open Explorer",
    bodyHtml,
  });
}

export function generateSeoPages() {
  const pages = [
    { dir: "rules", html: buildRulesPage() },
    { dir: "learn", html: buildLearnPage() },
    { dir: "puzzles", html: buildPuzzlesPage() },
    { dir: "openings", html: buildOpeningsPage() },
  ];
  for (const page of pages) {
    const outDir = resolve(webRoot, page.dir);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(resolve(outDir, "index.html"), page.html, "utf8");
    console.log(`[limakhos] Generated ${page.dir}/index.html`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  generateSeoPages();
}
