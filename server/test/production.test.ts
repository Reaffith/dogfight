/** Lab 8: the server as a production process — readiness, metrics, origin and per-IP limits, logs. */
import { describe, expect, test } from "vitest";
import { ConfigError, loadConfig } from "../src/config.ts";
import { createLogger } from "../src/logger.ts";
import { originAllowed } from "../src/ws.ts";
import { joined, rawRequest, sleep, startTestServer, wsClient } from "./helpers.ts";

/** The value of one series in a Prometheus text exposition ("name{labels} value"). */
function metric(text: string, series: string): number {
  const line = text.split("\n").find((l) => l.startsWith(`${series} `));
  if (!line) throw new Error(`no ${series} in /metrics`);
  return Number(line.slice(series.length + 1));
}

/** Opens a WebSocket and resolves with the HTTP status of a refused handshake, or 101. */
async function handshake(url: string, headers: Record<string, string> = {}): Promise<number> {
  const c = wsClient(url, { headers });
  try {
    await c.opened;
    c.socket.close();
    return 101;
  } catch (err) {
    return Number(String(err).match(/HTTP (\d+)/)?.[1] ?? 0);
  }
}

describe("config (Lab 8 variables)", () => {
  test("origins are parsed into a list; a path or a bad URL is refused", () => {
    const c = loadConfig({
      ALLOWED_ORIGINS: "https://game.example.com, http://localhost:5173",
      MAX_PLAYERS_PER_ROOM: "4",
      MAX_CONNECTIONS_PER_IP: "3",
      GIT_SHA: "abc1234",
      APP_VERSION: "v1.0.0",
    });
    expect(c.allowedOrigins).toEqual(["https://game.example.com", "http://localhost:5173"]);
    expect([c.maxPlayers, c.maxConnectionsPerIp, c.commit, c.version]).toEqual([
      4,
      3,
      "abc1234",
      "v1.0.0",
    ]);
    expect(() => loadConfig({ ALLOWED_ORIGINS: "https://game.example.com/play" })).toThrow(
      ConfigError,
    );
    expect(() => loadConfig({ ALLOWED_ORIGINS: "game.example.com" })).toThrow(/origins like/);
    expect(() => loadConfig({ GIT_SHA: 'a"b' })).toThrow(/GIT_SHA/);
    expect(() => loadConfig({ SHUTDOWN_GRACE_MS: "20000" })).toThrow(/SHUTDOWN_GRACE_MS/);
  });
});

describe("originAllowed", () => {
  const list = ["https://game.example.com"];
  test.each([
    [undefined, "x:1", [], true, "no Origin: not a browser"],
    ["http://127.0.0.1:8080", "127.0.0.1:8080", [], true, "the page's own origin"],
    ["https://evil.example", "game.example.com", list, false, "another site"],
    ["https://game.example.com", "dogfight.internal:8080", list, true, "listed (behind a proxy)"],
    ["null", "x:1", [], false, "a sandboxed iframe or a file:// page"],
    ["https://evil.example", "x:1", ["*"], true, "* allows anything"],
  ] as const)("%s at %s, list %j → %s (%s)", (origin, host, allowed, ok, _why) => {
    expect(originAllowed(origin, host, allowed)).toBe(ok);
  });
});

describe("health, readiness, version", () => {
  test("/health is liveness with the build; /ready is 200 only while players can come in", async () => {
    const app = await startTestServer({ GIT_SHA: "abc1234", APP_VERSION: "v1.0.0" });
    try {
      const health = await (
        await fetch(`${app.url.replace("localhost", "127.0.0.1")}/health`)
      ).json();
      expect(health).toMatchObject({
        status: "ok",
        version: "v1.0.0",
        commit: "abc1234",
        ready: true,
      });
      expect((await rawRequest(app.port, "/ready")).status).toBe(200);
      const closing = app.close();
      expect((await rawRequest(app.port, "/ready").catch(() => ({ status: 503 }))).status).toBe(
        503,
      );
      await closing;
    } finally {
      await app.close();
    }
  });

  test("no client build in STATIC_DIR: alive, but not ready", async () => {
    const app = await startTestServer({ STATIC_DIR: "/nonexistent-dogfight-dist" });
    try {
      expect((await rawRequest(app.port, "/health")).status).toBe(200);
      const ready = await rawRequest(app.port, "/ready");
      expect(ready.status).toBe(503);
      expect(JSON.parse(ready.body.toString())).toMatchObject({ ready: false });
    } finally {
      await app.close();
    }
  });
});

describe("/metrics", () => {
  test("players, rooms, messages, bytes, ticks, rejections — in Prometheus text format", async () => {
    const app = await startTestServer();
    const scrape = async () => (await rawRequest(app.port, "/metrics")).body.toString();
    try {
      const before = await scrape();
      expect(metric(before, "dogfight_players")).toBe(0);
      expect(metric(before, "dogfight_rooms")).toBe(4);
      expect(metric(before, 'dogfight_rejected_total{reason="origin"}')).toBe(0);

      const a = await joined(app.wsUrl, "classic-1-1", "Ann");
      a.send({ type: "chat", text: "hi" });
      await a.next("chat");
      await a.next("snapshot");
      await sleep(150); // a few ticks
      const during = await scrape();
      expect(metric(during, "dogfight_players")).toBe(1);
      expect(metric(during, "dogfight_matches")).toBe(1);
      expect(metric(during, "dogfight_connections")).toBe(1);
      expect(metric(during, 'dogfight_messages_received_total{type="join"}')).toBe(1);
      expect(metric(during, 'dogfight_messages_received_total{type="chat"}')).toBe(1);
      expect(metric(during, 'dogfight_messages_sent_total{format="binary"}')).toBeGreaterThan(1);
      expect(metric(during, "dogfight_sent_bytes_total")).toBeGreaterThan(100);
      expect(metric(during, "dogfight_tick_seconds_count")).toBeGreaterThan(1);
      expect(metric(during, "dogfight_event_loop_utilization")).toBeGreaterThanOrEqual(0);
      expect(metric(during, 'dogfight_memory_bytes{kind="rss"}')).toBeGreaterThan(1e6);
      expect(during).toMatch(/dogfight_build_info\{version="dev",commit="dev"\} 1/);

      // one garbage frame: closed with a protocol code, counted as bad_message
      a.send("{not json");
      expect((await a.closed).code).toBe(4000);
      const after = await scrape();
      expect(metric(after, 'dogfight_rejected_total{reason="bad_message"}')).toBe(1);
      expect(metric(after, 'dogfight_messages_received_total{type="invalid"}')).toBe(1);
    } finally {
      await app.close();
    }
  });
});

describe("the handshake (Lab 8 hardening)", () => {
  test("Origin: another site's page is refused with 403; the page's own origin is fine", async () => {
    const app = await startTestServer();
    try {
      const host = `127.0.0.1:${app.port}`;
      expect(await handshake(app.wsUrl, { origin: "https://evil.example" })).toBe(403);
      expect(await handshake(app.wsUrl, { origin: `http://${host}` })).toBe(101);
      expect(await handshake(app.wsUrl)).toBe(101); // a script without Origin
      const text = (await rawRequest(app.port, "/metrics")).body.toString();
      expect(metric(text, 'dogfight_rejected_total{reason="origin"}')).toBe(1);
    } finally {
      await app.close();
    }
  });

  test("ALLOWED_ORIGINS lets a listed site in", async () => {
    const app = await startTestServer({ ALLOWED_ORIGINS: "https://friends.example" });
    try {
      expect(await handshake(app.wsUrl, { origin: "https://friends.example" })).toBe(101);
      expect(await handshake(app.wsUrl, { origin: "https://evil.example" })).toBe(403);
    } finally {
      await app.close();
    }
  });

  test("MAX_CONNECTIONS_PER_IP: the third socket from one address gets 429 until one closes", async () => {
    const app = await startTestServer({ MAX_CONNECTIONS_PER_IP: "2" });
    try {
      const a = wsClient(app.wsUrl);
      const b = wsClient(app.wsUrl);
      await Promise.all([a.opened, b.opened]);
      expect(app.ws.connectionsFrom("127.0.0.1")).toBe(2);
      expect(await handshake(app.wsUrl)).toBe(429);
      a.socket.close();
      await a.closed;
      await sleep(20);
      expect(await handshake(app.wsUrl)).toBe(101);
      b.socket.close();
    } finally {
      await app.close();
    }
  });

  test("handshakes per IP are rate limited (a reconnect loop can't burn the CPU)", async () => {
    const app = await startTestServer({ HANDSHAKES_PER_IP_PER_S: "1", HANDSHAKE_BURST: "3" });
    try {
      const codes = [];
      for (let i = 0; i < 5; i++) codes.push(await handshake(app.wsUrl));
      expect(codes).toEqual([101, 101, 101, 429, 429]);
    } finally {
      await app.close();
    }
  });

  test("TRUST_PROXY: the client is the last X-Forwarded-For hop, not the proxy", async () => {
    const app = await startTestServer({ TRUST_PROXY: "1", MAX_CONNECTIONS_PER_IP: "1" });
    try {
      const one = wsClient(app.wsUrl, { headers: { "x-forwarded-for": "6.6.6.6, 10.0.0.1" } });
      await one.opened;
      expect(app.ws.connectionsFrom("10.0.0.1")).toBe(1);
      // a different client behind the same proxy is someone else
      expect(await handshake(app.wsUrl, { "x-forwarded-for": "10.0.0.2" })).toBe(101);
      // the same client again is over its cap, whatever it claims in front
      expect(await handshake(app.wsUrl, { "x-forwarded-for": "1.2.3.4, 10.0.0.1" })).toBe(429);
      expect(await handshake(app.wsUrl, { "fly-client-ip": "10.0.0.1" })).toBe(429);
      one.socket.close();
    } finally {
      await app.close();
    }
  });

  test("a client that vanishes mid-match: the others see it leave, the match goes on", async () => {
    const app = await startTestServer();
    try {
      const a = await joined(app.wsUrl, "classic-1-1", "Ann");
      const b = await joined(app.wsUrl, "classic-1-1", "Bo");
      await b.next("snapshot");
      a.socket.terminate(); // no close frame: the cable was pulled
      const roster = await b.next("roster");
      expect(roster).toMatchObject({ change: { kind: "leave", reason: "disconnected" } });
      const s1 = await b.next("snapshot");
      await sleep(100);
      b.inbox.length = 0;
      const s2 = await b.next("snapshot");
      expect(Number(s2.tick)).toBeGreaterThan(Number(s1.tick));
      b.socket.close();
    } finally {
      await app.close();
    }
  });
});

describe("logs", () => {
  test("JSON lines with level and ISO time; secrets redacted; errors with their stack", () => {
    const lines: Record<string, unknown>[] = [];
    const log = createLogger({
      level: "info",
      stream: { write: (l: string) => lines.push(JSON.parse(l)) },
    });
    log.debug("hidden");
    log.info("player.joined", { roomId: "r1", playerId: "p1", token: "s3cret" });
    log.child({ roomId: "r2" }).warn("ws.rejected", { headers: { cookie: "id=1" } });
    log.error("http.error", { err: new Error("boom") });
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({
      level: "info",
      msg: "player.joined",
      roomId: "r1",
      token: "[redacted]",
    });
    expect(String(lines[0]?.time)).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
    expect(lines[1]).toMatchObject({ roomId: "r2", headers: { cookie: "[redacted]" } });
    const err = lines[2]?.err;
    expect(err).toMatchObject({ type: "Error", message: "boom" });
    expect(JSON.stringify(err)).toContain("production.test.ts"); // the stack
  });
});
