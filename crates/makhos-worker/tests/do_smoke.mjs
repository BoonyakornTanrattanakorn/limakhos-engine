// Smoke test for RoomDO + LobbyDO against `wrangler dev --local`.
//
//   node tests/do_smoke.mjs [--base http://127.0.0.1:8787] [--fast]
//
// It talks to the Worker through the HTTP/WS routes. The full api.rs (auth) is a separate piece of
// work, so this script relies on a *temporary local patch* of api.rs that forwards
//   POST /api/rooms, GET /api/rooms, GET /ws/room/:id?uid=, GET /api/games, GET /api/leaderboard
// to the Durable Objects and resolves the user from the header `X-Test-User` / query `uid`
// (users 1 and 2 are inserted into the local D1 beforehand: see the commands at the bottom).
// `--fast` skips the ~3 minute flag-time scenarios.
//
// Requires Node >= 22 (global WebSocket).

import http from "node:http";
import assert from "node:assert/strict";

const args = process.argv.slice(2);
const argVal = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
};
const BASE = argVal("--base", "http://127.0.0.1:8787");
const FAST = args.includes("--fast");
const WS_BASE = BASE.replace(/^http/, "ws");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
const results = [];

async function api(method, path, body, uid) {
  const headers = { "content-type": "application/json" };
  if (uid) headers["x-test-user"] = String(uid);
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {}
  return { status: res.status, json };
}

class Client {
  constructor(label, ws) {
    this.label = label;
    this.ws = ws;
    this.msgs = [];
    this.waiters = [];
    this.closed = false;
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      this.msgs.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
    });
    ws.addEventListener("close", () => (this.closed = true));
  }
  static open(label, roomId, { uid, name, role } = {}) {
    const q = new URLSearchParams();
    if (uid) q.set("uid", uid);
    if (name) q.set("name", name);
    if (role) q.set("role", role);
    const ws = new WebSocket(`${WS_BASE}/ws/room/${roomId}?${q}`);
    const c = new Client(label, ws);
    return new Promise((resolve, reject) => {
      ws.addEventListener("open", () => resolve(c));
      ws.addEventListener("error", () => reject(new Error(`${label}: ws error`)));
    });
  }
  send(obj) {
    this.ws.send(JSON.stringify(obj));
  }
  close() {
    this.ws.close(1000, "bye");
  }
  /** Wait for the next (or an already received, unconsumed) message matching `pred`. */
  waitFor(pred, timeoutMs = 5000, what = "message") {
    const idx = this.msgs.findIndex(pred);
    if (idx >= 0) return Promise.resolve(this.msgs.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${this.label}: timeout waiting for ${what}`)),
        timeoutMs,
      );
      this.waiters.push((m) => {
        if (!pred(m)) return false;
        clearTimeout(timer);
        const i = this.msgs.indexOf(m);
        if (i >= 0) this.msgs.splice(i, 1);
        resolve(m);
        return true;
      });
    });
  }
  type(t, timeoutMs) {
    return this.waitFor((m) => m.type === t, timeoutMs, `type=${t}`);
  }
  /** Next `state` message whose snapshot matches `pred`; resolves to the snapshot. */
  async state(pred = () => true, timeoutMs) {
    const m = await this.waitFor((m) => m.type === "state" && pred(m.state), timeoutMs, "state");
    return m.state;
  }
  drain() {
    this.msgs.length = 0;
  }
}

function rawUpgrade(path) {
  return new Promise((resolve, reject) => {
    const u = new URL(BASE + path);
    const req = http.request({
      host: u.hostname,
      port: u.port,
      path: u.pathname + u.search,
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
      },
    });
    req.on("response", (res) => {
      let body = "";
      res.on("data", (d) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve({ status: res.statusCode, body: "" });
    });
    req.on("error", reject);
    req.end();
  });
}

async function scenario(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    passed++;
    results.push(`PASS  ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push(`FAIL  ${name}: ${e.stack ?? e}`);
  }
}

async function createRoom(body, uid) {
  const r = await api("POST", "/api/rooms", body, uid);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.ws_path, `/ws/room/${r.json.room.id}`);
  return r.json;
}

const roomsList = async () => (await api("GET", "/api/rooms")).json.rooms;

// ---------------------------------------------------------------------------------------------

await scenario("private room: two guests play, moves relayed with clocks, resign finishes", async () => {
  const created = await createRoom({ time_control: "5+3", private: true, rated: false });
  const id = created.room.id;
  assert.equal(created.matched, false);
  assert.equal(created.room.status, "waiting");
  assert.ok((await roomsList()).some((r) => r.id === id), "private room listed like makhos-server");

  const g1 = await Client.open("G1", id, { name: "G1" });
  const w1 = await g1.type("welcome");
  assert.equal(w1.your_role, "light");
  assert.equal(w1.room_id, id);
  assert.equal(w1.state.status, "waiting");

  const g2 = await Client.open("G2", id, { name: "G2" });
  const w2 = await g2.type("welcome");
  assert.equal(w2.your_role, "dark");
  assert.equal(w2.state.status, "active");
  const joined = await g1.state((s) => s.status === "active");
  assert.equal(joined.dark.connected, true);

  // spectator
  const sp = await Client.open("SP", id, { name: "Obs", role: "spectator" });
  assert.equal((await sp.type("welcome")).your_role, "spectator");
  await g1.state((s) => s.spectators === 1);
  await g2.state((s) => s.spectators === 1);

  // errors
  sp.send({ type: "move", move: "6-10" });
  assert.match((await sp.type("error")).message, /Spectators/);
  g1.send({ type: "move", move: "1-5" });
  assert.match((await g1.type("error")).message, /Illegal/);
  g2.send({ type: "move", move: "27-23" });
  assert.match((await g2.type("error")).message, /not your turn/);
  g1.send({ type: "offer_draw" });
  assert.match((await g1.type("error")).message, /Art\. 15/);

  g1.drain(); g2.drain(); sp.drain();
  await sleep(1200);
  g1.send({ type: "move", move: "6-10" });
  for (const c of [g1, g2, sp]) {
    const m = await c.state((s) => s.notations.length === 1);
    assert.deepEqual(m.notations, ["6-10"]);
    assert.equal(m.side_to_move, "dark");
    assert.equal(m.last_move.to, 10);
    // light: 300000 - ~1.2s + 3000 increment; dark untouched/running
    assert.ok(m.clocks_ms.light > 300_000 && m.clocks_ms.light < 302_500, `light clock ${m.clocks_ms.light}`);
    assert.ok(m.clocks_ms.dark <= 300_000 && m.clocks_ms.dark > 299_000, `dark clock ${m.clocks_ms.dark}`);
    assert.ok(Math.abs(m.server_time_ms - Date.now()) < 5000);
  }
  g2.send({ type: "move", move: "27-23" });
  for (const c of [g1, g2, sp]) {
    const m = await c.state((s) => s.notations.length === 2);
    assert.deepEqual(m.notations, ["6-10", "27-23"]);
    assert.equal(m.side_to_move, "light");
  }

  // ping/pong with server time
  g1.send({ type: "ping" });
  const pong = await g1.type("pong");
  assert.ok(Math.abs(pong.server_time_ms - Date.now()) < 5000);

  // resign
  g2.send({ type: "resign" });
  for (const c of [g1, g2, sp]) {
    const m = await c.state((s) => s.status === "finished");
    assert.equal(m.outcome.type, "win");
    assert.equal(m.outcome.winner, "light");
    assert.equal(m.outcome.reason, "resignation");
    assert.equal(m.rating_changes, null);
    assert.deepEqual(m.legal_moves, []);
    assert.ok(m.pdn.includes("1. 6-10 27-23 1-0"), m.pdn);
  }
  // further actions refused; sync still works and shows finished
  g1.send({ type: "move", move: "10-14" });
  assert.match((await g1.type("error")).message, /already over/);
  g1.send({ type: "sync" });
  assert.equal((await g1.state()).status, "finished");

  await sleep(300);
  assert.ok(!(await roomsList()).some((r) => r.id === id), "finished room no longer listed");
  const games = (await api("GET", "/api/games")).json.games;
  const row = games.find((g) => g.id === id);
  assert.ok(row, "game archived in D1");
  assert.equal(row.result, "1-0");
  assert.equal(row.reason, "resignation");
  assert.equal(row.moves_count, 2);
  assert.equal(row.rated, 0);
  assert.ok(row.pdn.includes("1. 6-10 27-23 1-0"));
  [g1, g2, sp].forEach((c) => c.close());
});

await scenario("unknown room id: WS upgrade is a 404 JSON error", async () => {
  const r = await rawUpgrade("/ws/room/deadbeef?name=x");
  assert.equal(r.status, 404);
  assert.match(r.body, /not found/i);
  assert.ok(r.body.includes('"error"'));
});

await scenario("rejoin after disconnect reclaims the seat (guest by name, user by id)", async () => {
  const id = (await createRoom({ time_control: "unlimited", private: true })).room.id;
  const a = await Client.open("A", id, { name: "Anna" });
  assert.equal((await a.type("welcome")).your_role, "light");
  const b = await Client.open("B", id, { name: "Ben" });
  assert.equal((await b.type("welcome")).your_role, "dark");
  await a.state((s) => s.status === "active");

  a.close();
  const away = await b.state((s) => s.light.connected === false);
  assert.equal(away.status, "active");
  // a stranger cannot take the seat
  const x = await Client.open("X", id, { name: "Stranger" });
  assert.equal((await x.type("welcome")).your_role, "spectator");
  // Anna comes back and reclaims light with the full synced state
  const a2 = await Client.open("A2", id, { name: "Anna" });
  const w = await a2.type("welcome");
  assert.equal(w.your_role, "light");
  assert.equal(w.state.light.connected, true);
  await b.state((s) => s.light.connected === true);
  a2.send({ type: "move", move: "6-10" });
  assert.deepEqual((await b.state((s) => s.notations.length === 1)).notations, ["6-10"]);
  [a2, b, x].forEach((c) => c.close());
});

await scenario("matchmaking pairs two requests into one room (guests, then users)", async () => {
  // guests
  // Leftover waiting rooms from earlier runs would match first: drain them, then take the first
  // request that opens a fresh room as `r1`.
  let r1;
  for (let i = 0; i < 20; i++) {
    r1 = await createRoom({ time_control: "3+2", mode: "matchmake", private: false, rated: false, guest_name: "Mm1" });
    if (!r1.matched) break;
  }
  assert.equal(r1.matched, false);
  assert.equal(r1.assigned_color, "light");
  const listed = (await roomsList()).find((r) => r.id === r1.room.id);
  assert.ok(listed && listed.light.name === "Mm1" && !listed.dark);
  const r2 = await createRoom({ time_control: "3+2", mode: "matchmake", private: false, rated: false, guest_name: "Mm2" });
  assert.equal(r2.matched, true);
  assert.equal(r2.room.id, r1.room.id);
  assert.equal(r2.assigned_color, "dark");
  assert.equal(r2.room.dark.name, "Mm2");
  // a third request does not join the full room
  const r3 = await createRoom({ time_control: "3+2", mode: "matchmake", private: false, rated: false, guest_name: "Mm3" });
  assert.notEqual(r3.room.id, r1.room.id);
  // both sit down and the game starts
  const a = await Client.open("Mm1", r1.room.id, { name: "Mm1" });
  assert.equal((await a.type("welcome")).your_role, "light");
  const b = await Client.open("Mm2", r1.room.id, { name: "Mm2" });
  const wb = await b.type("welcome");
  assert.equal(wb.your_role, "dark");
  assert.equal(wb.state.status, "active");
  await sleep(300);
  assert.equal((await roomsList()).find((r) => r.id === r1.room.id).status, "active", "lobby saw Started");
  a.send({ type: "resign" });
  await b.state((s) => s.status === "finished");
  [a, b].forEach((c) => c.close());

  // signed in users: never matched with themselves, different time control / rated flag isolated
  const u1 = await createRoom({ time_control: "12+5", mode: "matchmake", private: false, rated: true }, 1);
  assert.equal(u1.matched, false);
  const again = await createRoom({ time_control: "12+5", mode: "matchmake", private: false, rated: true }, 1);
  assert.equal(again.room.id, u1.room.id);
  assert.equal(again.matched, false);
  const casual = await createRoom({ time_control: "12+5", mode: "matchmake", private: false, rated: false }, 2);
  assert.notEqual(casual.room.id, u1.room.id);
  const u2 = await createRoom({ time_control: "12+5", mode: "matchmake", private: false, rated: true }, 2);
  assert.equal(u2.room.id, u1.room.id);
  assert.equal(u2.matched, true);
  assert.equal(u2.assigned_color, "dark");
});

await scenario("rated game updates ratings from FRESH D1 values (two games in a row)", async () => {
  const lb0 = (await api("GET", "/api/leaderboard")).json.players;
  const alice0 = lb0.find((p) => p.id === 1);
  const bob0 = lb0.find((p) => p.id === 2);
  let prev = { alice: alice0.rating, bob: bob0.rating };

  for (let g = 1; g <= 2; g++) {
    const created = await createRoom({ time_control: "5+3", private: true, rated: true, color: "light" }, 1);
    const id = created.room.id;
    assert.equal(created.assigned_color, "light");
    assert.equal(created.room.light.name, "Alice");
    const a = await Client.open("Alice", id, { uid: 1 });
    const wa = await a.type("welcome");
    assert.equal(wa.your_role, "light");
    assert.equal(wa.your_name, "Alice");
    const b = await Client.open("Bob", id, { uid: 2 });
    assert.equal((await b.type("welcome")).your_role, "dark");
    await a.state((s) => s.status === "active");
    a.send({ type: "move", move: "6-10" });
    await b.state((s) => s.notations.length === 1);
    b.send({ type: "move", move: "27-23" });
    await a.state((s) => s.notations.length === 2);
    b.send({ type: "resign" });
    const end = await a.state((s) => s.status === "finished");
    assert.ok(end.rating_changes, "rating_changes present");
    assert.equal(end.rating_changes.light_before, prev.alice, `game ${g}: before == fresh D1 rating`);
    assert.ok(end.rating_changes.light_after > prev.alice);
    assert.ok(end.rating_changes.dark_after < prev.bob);
    assert.equal(end.light.rating, end.rating_changes.light_after);
    const lb = (await api("GET", "/api/leaderboard")).json.players;
    const alice = lb.find((p) => p.id === 1);
    const bob = lb.find((p) => p.id === 2);
    assert.equal(alice.rating, end.rating_changes.light_after);
    assert.equal(bob.rating, end.rating_changes.dark_after);
    assert.equal(alice.wins, alice0.wins + g);
    assert.equal(bob.losses, bob0.losses + g);
    assert.equal(alice.games_played, alice0.games_played + g);
    const row = (await api("GET", "/api/games")).json.games.find((x) => x.id === id);
    assert.equal(row.rated, 1);
    assert.equal(row.light_rating_before, prev.alice);
    assert.equal(row.light_rating_after, alice.rating);
    assert.equal(row.dark_rating_before, prev.bob);
    prev = { alice: alice.rating, bob: bob.rating };
    [a, b].forEach((c) => c.close());
  }
});

await scenario("DO eviction: state is rebuilt from storage (idle, then move + reconnect)", async () => {
  const id = (await createRoom({ time_control: "unlimited", private: true })).room.id;
  const a = await Client.open("E1", id, { name: "E1" });
  await a.type("welcome");
  const b = await Client.open("E2", id, { name: "E2" });
  await b.type("welcome");
  await a.state((s) => s.status === "active");
  a.send({ type: "move", move: "6-10" });
  await b.state((s) => s.notations.length === 1);
  b.send({ type: "move", move: "27-23" });
  await a.state((s) => s.notations.length === 2);
  const idle = Number(process.env.IDLE_MS ?? 12000);
  await sleep(idle); // hibernating sockets: the DO instance may be evicted meanwhile
  a.send({ type: "move", move: "10-14" });
  const m = await b.state((s) => s.notations.length === 3);
  assert.deepEqual(m.notations, ["6-10", "27-23", "10-14"]);
  assert.equal(m.light.connected && m.dark.connected, true);
  // full reconnect after everybody left (fresh DO instance, meta + moves from SQLite)
  a.close(); b.close();
  await sleep(500);
  const a2 = await Client.open("E1b", id, { name: "E1" });
  const w = await a2.type("welcome");
  assert.equal(w.your_role, "light");
  assert.deepEqual(w.state.notations, ["6-10", "27-23", "10-14"]);
  a2.close();
});

if (!FAST) {
  // ~3 minutes: three scenarios run concurrently against blitz 3+2 (180 s)
  const flagWait = 182_000;
  const setup = async (tag) => {
    const id = (await createRoom({ time_control: "3+2", private: true })).room.id;
    const l = await Client.open(`${tag}-L`, id, { name: `${tag}L` });
    await l.type("welcome");
    const d = await Client.open(`${tag}-D`, id, { name: `${tag}D` });
    await d.type("welcome");
    await l.state((s) => s.status === "active");
    return { id, l, d };
  };
  await Promise.all([
    scenario("flag: a move after flag time is rejected and the game ends on time", async () => {
      const { id, l, d } = await setup("F1");
      await sleep(flagWait);
      l.send({ type: "move", move: "6-10" });
      assert.match((await l.type("error")).message, /ended on time/);
      const m = await d.state((s) => s.status === "finished");
      assert.equal(m.outcome.winner, "dark");
      assert.equal(m.outcome.reason, "timeout");
      assert.equal(m.clocks_ms.light, 0);
      assert.deepEqual(m.notations, []);
      const row = (await api("GET", "/api/games")).json.games.find((g) => g.id === id);
      assert.equal(row.reason, "timeout");
      assert.equal(row.result, "0-1");
      [l, d].forEach((c) => c.close());
    }),
    scenario("flag: sync after flag time ends the game on time (broadcast to both)", async () => {
      const { l, d } = await setup("F2");
      await sleep(flagWait);
      d.send({ type: "sync" });
      for (const c of [l, d]) {
        const m = await c.state((s) => s.status === "finished");
        assert.equal(m.outcome.reason, "timeout");
        assert.equal(m.outcome.winner, "dark");
      }
      [l, d].forEach((c) => c.close());
    }),
    scenario("flag: alarm flags the side to move when a player seat has no connection", async () => {
      const { id, l, d } = await setup("F3");
      l.send({ type: "move", move: "6-10" });
      await d.state((s) => s.notations.length === 1);
      d.close(); // dark (side to move) leaves: alarm at dark's flag time
      await l.state((s) => s.dark.connected === false);
      const t0 = Date.now();
      const m = await l.state((s) => s.status === "finished", flagWait + 15_000);
      assert.equal(m.outcome.winner, "light");
      assert.equal(m.outcome.reason, "timeout");
      const waited = Date.now() - t0;
      assert.ok(waited > 120_000, `alarm fired after ${waited} ms`);
      l.close();
    }),
  ]);
}

console.log("\n" + results.join("\n"));
console.log(`\n${passed}/${results.length} scenarios passed`);
process.exit(passed === results.length ? 0 : 1);

// Setup used for the local run:
//   npx wrangler d1 migrations apply limakhos --local
//   npx wrangler d1 execute limakhos --local --command \
//     "INSERT INTO users (google_sub, username, created_at) VALUES ('s1','Alice',0),('s2','Bob',0)"
//   npx wrangler dev --local --port 8787
