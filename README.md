<img src="assets/icon.svg" width="64" height="64" alt="">

# Limakhos (หมากฮอส 8 ตัว)

A fast, rule-accurate **Thai Draughts (Makhos 8 — Thailand Chess Association B.E. 2568 / 2025)** web platform powered by a Rust bitboard core, in-browser WebAssembly analysis engine, and a free-tier multiplayer backend on Cloudflare Workers (a self-hostable Rust server is kept as a legacy option).

## Features

- **TCA 2025 Makhos 8 Rules**: 1–32 numbering, main diagonal (4–29), mandatory captures without majority rule, immediate removal, flying King halt-capture, promotion stops turn, automatic threefold repetition (Art. 13), automatic 16-move King-only draw (Art. 14/16), no mutual draw offers (Art. 15), and strict timeout loss (Art. 21).
- **100% Offline Browser Mode**: Local Analysis (Multi-PV + eval bar + SVG arrows), canonical Thai Opening Explorer (*เปิดหมาก* covering all 6 formations), *Kon Makhos* (`กลหมากฮอส`) tactical puzzles with local rating, 4 Interactive Practice Modules (*2 ฮอส ไล่ 1 ฮอส*, *3 ฮอส ไล่ 1 ฮอส*, *ต่อเข้าฮอส*, *ควบคุมเส้นทแยงหลัก 4–29*), Play vs AI (Levels 1–8), Local 2P pass-and-play, and FEN/PDN import & export via `makhos-wasm` Web Worker.
- **Game Review**: post-game analysis with per-move classification (Brilliant, Great, Best, Excellent, Good, Book, Inaccuracy, Mistake, Blunder, Forced), eval bar, clickable eval graph and per-player accuracy. Open it from the status panel after a game, *Tools > Game Review*, or *FEN & PDN > Review game*.
- **Puzzles**: 2,400+ tactics mined from engine self-play (*Learn > Puzzles*): rated endless training with a Glicko rating, theme filter, hints, permalinks (`?puzzle=<id>`), Puzzle Streak and Puzzle Storm. Regenerate the set with `cargo run --release -p makhos-puzzles --bin gen_puzzles -- --out web/public/puzzles/puzzles.json --minutes 6 --target 2500` (verify an existing file with `--verify <file>`).
- **Retrograde Endgame Tablebases (`makhos-tb`) & Puzzle Miner (`makhos-mine`)**: Offline WDL/DTZ tablebase generator (`makhos-tbgen`) calibrated to the exact 32-ply draw rule, integrated into `Engine::analyze_with_tb` and `GET /api/tablebase?fen=...`, plus an engine-based tactical puzzle miner CLI.
- **Multiplayer on Cloudflare Workers (`makhos-worker`)**: Real-time WebSocket rooms (one hibernating Durable Object per game), `12+5` / `5+3` / `3+2` / unlimited matchmaking and private invite links (`?room=<id>`), authoritative server clocks, live spectators, D1 game/PDN archiving, Google sign-in, and Glicko-2 ratings. Runs on the Workers Free plan. The earlier self-hosted Axum + SQLite server (`makhos-server`, Argon2id accounts) is still in the repo as a legacy option, see (c).

---

## (a) Local Development

### Prerequisites
- Rust toolchain with `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`)
- Node.js 20+ (22 recommended)

### Run Tests & Build
```bash
# Run all Rust unit + integration tests (core, engine, wasm, server)
cargo test --workspace

# Run frontend unit tests and build WASM + Vite bundle
cd web
npm ci
npm test
npm run build
```

### Run Dev Servers (Hot Reload)
In terminal 1 (Worker + Durable Objects + local D1 on `:8787`; the first start compiles the wasm for a minute or two):
```bash
cd crates/makhos-worker
npm ci
cp .dev.vars.example .dev.vars          # set GOOGLE_CLIENT_ID (optional: guests can play without it)
npx wrangler d1 migrations apply limakhos --local
npm run dev
```
In terminal 2 (Vite dev server on `:5173`, proxying `/api` and `/ws` to `:8787`):
```bash
cd web
npm run dev
```
Open `http://localhost:5173`. Worker tests: `cd crates/makhos-worker && cargo test` (pure logic) and `npm run test:integration` (starts `wrangler dev` on a free port with a fresh local D1 and drives the real API; add `-- --slow` for the 3-minute flag scenarios). Details in [`crates/makhos-worker/README.md`](crates/makhos-worker/README.md).

### Offline CLIs (Tablebases & Puzzle Miner)
```bash
# Generate 2..=4 piece retrograde WDL/DTZ tablebases (calibrated to the 32-ply TCA draw rule)
cargo run --release -p makhos-tb --bin makhos-tbgen -- --max-pieces 4 --out data/tablebases

# Mine tactical Kon Makhos puzzles (eval swing >= 400 cp) from self-play or a PDN file
cargo run --release -p makhos-engine --bin makhos-mine -- --games 12 --depth 6 --min-swing 400
```

---

## (b) Deployment: Cloudflare Workers (primary)

The site and the multiplayer backend ship as one Worker: `web/dist` is served as free static assets and `/api/*` + `/ws/*` run `crates/makhos-worker` (Rust, D1 for accounts and games, Durable Objects for rooms and the lobby). Design and free-plan limits: [`docs/cloudflare-migration.md`](docs/cloudflare-migration.md).

One-time setup (needs a Cloudflare account and a Google Cloud project):

1. **Google sign-in**: in Google Cloud create an OAuth consent screen (External, scopes `openid`, `profile`) and a *Web application* client ID. Authorized JavaScript origins: your production domain, `https://<name>.<account>.workers.dev`, `http://localhost:5173`, `http://localhost:8787`.
2. **D1**: `cd crates/makhos-worker && npx wrangler d1 create limakhos`, paste the returned `database_id` into `wrangler.toml`, then `npx wrangler d1 migrations apply limakhos --remote`.
3. **Client ID**: set `GOOGLE_CLIENT_ID` under `[vars]` in `wrangler.toml` and `VITE_GOOGLE_CLIENT_ID` when building the web app (never set `GOOGLE_JWKS_OVERRIDE` in production).
4. In the Cloudflare dashboard, add an alert at about 70 % of the daily Durable Object rows-written limit.

Deploy (repeat for every release):

```bash
cd web && npm ci && VITE_GOOGLE_CLIENT_ID=<client-id> npm run build   # -> web/dist
cd ../crates/makhos-worker && npm ci && npx wrangler deploy             # builds the wasm via worker-build
```

The build needs Rust with the `wasm32-unknown-unknown` target and `cargo install worker-build --locked --version 0.9.0`. Everything fits the Workers Free plan (about 1,800 games per day); guests can always play without signing in.

---

## (c) Legacy: Self-Hosted Server (`makhos-server`, Docker Compose)

The original Axum + SQLite WAL server (Argon2id username/password accounts, in-memory rooms) is kept for self-hosting and as the reference implementation of the wire protocol. The web app's Google sign-in targets the Worker API, so password accounts only work with an older web build. Run it on a mini-PC, NAS, or VPS with persistent data in `./data`:

```bash
docker compose up -d --build
```
The app is immediately available at `http://localhost:8080`. Without Docker: `cargo run -p makhos-server` (env: `LIMAKHOS_BIND` default `0.0.0.0:8080`, `LIMAKHOS_DB` default `data/limakhos.db`, `LIMAKHOS_STATIC_DIR` default `web/dist`, `LIMAKHOS_TB_DIR` default `data/tablebases`).

To expose it on a custom domain with HTTPS/WSS using a free **Cloudflare Tunnel** (no open router ports required):

1. Create a tunnel in Cloudflare Zero Trust Dashboard and point a public hostname (e.g. `makhos.yourdomain.com`) to `http://limakhos:8080`.
2. Export your tunnel token (or put it in `.env`) and start both services:
```bash
CLOUDFLARE_TUNNEL_TOKEN=<your-tunnel-token> docker compose --profile tunnel up -d --build
```

You can also host only the static frontend on Cloudflare Pages and point it at a backend on another host: build with `cd web && npm ci && npm run build` (output `web/dist`) and set `VITE_API_BASE=https://api.makhos.yourdomain.com`; the frontend maps `https://` to `wss://` for `/ws/room/:id` and sends CORS-enabled requests to `/api/*`.

> **Google Search Console**: Place the Search Console verification file in `web/public/` so Vite copies it to `web/dist/` on build/deploy.
