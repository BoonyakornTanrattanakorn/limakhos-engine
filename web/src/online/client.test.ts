import { afterEach, describe, expect, it, vi } from "vitest";
import { OnlineApiError, OnlineClient, isValidUsername, needsUsername, resolveApiBase, resolveWsUrl } from "./client";

describe("online client URL resolution", () => {
  it("resolves same-origin and cross-origin API bases", () => {
    expect(resolveApiBase("")).toBe("");
    expect(resolveApiBase("https://api.limakhos.org/")).toBe("https://api.limakhos.org");
  });

  it("maps HTTP/HTTPS API bases to WS/WSS URLs", () => {
    expect(resolveWsUrl("/ws/room/abc123", "https://api.limakhos.org")).toBe(
      "wss://api.limakhos.org/ws/room/abc123",
    );
    expect(resolveWsUrl("ws/room/abc123", "http://127.0.0.1:8080/")).toBe(
      "ws://127.0.0.1:8080/ws/room/abc123",
    );
  });

  it("derives WebSocket URL from browser location when VITE_API_BASE is unset", () => {
    expect(
      resolveWsUrl("/ws/room/xyz", "", { protocol: "https:", host: "play.limakhos.org" }),
    ).toBe("wss://play.limakhos.org/ws/room/xyz");
    expect(
      resolveWsUrl("/ws/room/xyz", "", { protocol: "http:", host: "localhost:5173" }),
    ).toBe("ws://localhost:5173/ws/room/xyz");
  });
});

describe("online client auth and lobby calls", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubFetch(status: number, body: unknown) {
    const fetchMock = vi.fn(async () => new Response(body === undefined ? null : JSON.stringify(body), { status }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  function lastCall(fetchMock: ReturnType<typeof stubFetch>) {
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    return { url, init, headers: new Headers(init.headers) };
  }

  it("no longer exposes password register/login", () => {
    const client = new OnlineClient("") as unknown as Record<string, unknown>;
    expect(client.register).toBeUndefined();
    expect(client.login).toBeUndefined();
  });

  it("posts the Google credential, with the username only when given", async () => {
    const fetchMock = stubFetch(200, { needs_username: true, suggested_username: "kon_1" });
    const res = await new OnlineClient("").googleSignIn("jwt-token");
    expect(needsUsername(res)).toBe(true);
    if (needsUsername(res)) expect(res.suggested_username).toBe("kon_1");
    const first = lastCall(fetchMock);
    expect(first.url).toBe("/api/auth/google");
    expect(first.init.method).toBe("POST");
    expect(JSON.parse(String(first.init.body))).toEqual({ credential: "jwt-token" });

    const second = stubFetch(201, { token: "tok", user: { id: 1, username: "kon_1" } });
    const created = await new OnlineClient("").googleSignIn("jwt-token", "kon_1");
    expect(needsUsername(created)).toBe(false);
    expect(JSON.parse(String(lastCall(second).init.body))).toEqual({ credential: "jwt-token", username: "kon_1" });
  });

  it("surfaces 409 and 401 as OnlineApiError with the server message", async () => {
    stubFetch(409, { error: "Username already taken" });
    await expect(new OnlineClient("").googleSignIn("c", "taken")).rejects.toMatchObject({
      status: 409,
      message: "Username already taken",
    });
    stubFetch(401, { error: "Invalid Google token" });
    const err = await new OnlineClient("").googleSignIn("bad").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OnlineApiError);
    expect((err as OnlineApiError).status).toBe(401);
  });

  it("logs out with the Bearer token", async () => {
    const fetchMock = stubFetch(200, { ok: true });
    await new OnlineClient("https://api.example").logout("tok123");
    const call = lastCall(fetchMock);
    expect(call.url).toBe("https://api.example/api/auth/logout");
    expect(call.init.method).toBe("POST");
    expect(call.headers.get("Authorization")).toBe("Bearer tok123");
  });

  it("tolerates an empty logout response body", async () => {
    stubFetch(204, undefined);
    await expect(new OnlineClient("").logout("tok")).resolves.toBeUndefined();
  });

  it("fetches the lobby in one call, with the token only when present", async () => {
    const payload = { rooms: [], leaderboard: [], recent_games: [], user: null };
    const anon = stubFetch(200, payload);
    expect(await new OnlineClient("").lobby()).toEqual(payload);
    expect(lastCall(anon).url).toBe("/api/lobby");
    expect(lastCall(anon).headers.has("Authorization")).toBe(false);

    const authed = stubFetch(200, payload);
    await new OnlineClient("").lobby("tok");
    expect(lastCall(authed).headers.get("Authorization")).toBe("Bearer tok");
  });

  it("rejects the lobby call on a network failure so the UI can show the offline error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    await expect(new OnlineClient("").lobby()).rejects.toBeInstanceOf(TypeError);
  });
});

describe("username validation", () => {
  it("accepts 3-24 characters of letters, digits, _ and -", () => {
    for (const ok of ["abc", "Kon_1", "a-b-c", "x".repeat(24), "  trimmed  "]) {
      expect(isValidUsername(ok)).toBe(true);
    }
  });

  it("rejects short, long and special-character names", () => {
    for (const bad of ["ab", "", "x".repeat(25), "has space", "dot.name", "ชื่อไทย", "a@b"]) {
      expect(isValidUsername(bad)).toBe(false);
    }
  });
});
