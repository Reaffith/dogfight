import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { afterAll as after, beforeAll as before, describe, test } from "vitest";
import { createLogger } from "../src/logger.ts";
import { joined, rawRequest, sleep, startTestServer } from "./helpers.ts";

describe("HTTP: static files", () => {
  let app;
  before(async () => {
    app = await startTestServer();
  });
  after(() => app.close());
  const get = (path, opts) => rawRequest(app.port, path, opts);

  test("MIME types and cache headers", async () => {
    const cases = [
      ["/", "text/html; charset=utf-8", "no-cache"],
      ["/app.js", "text/javascript; charset=utf-8", "public, max-age=300"],
      ["/style.css", "text/css; charset=utf-8", "public, max-age=300"],
      ["/ship.png", "image/png", "public, max-age=300"],
      ["/data.bin", "application/octet-stream", "public, max-age=300"],
      [
        "/assets/index-Ab12_c.js",
        "text/javascript; charset=utf-8",
        "public, max-age=31536000, immutable",
      ],
      ["/docs/", "text/html; charset=utf-8", "no-cache"],
    ];
    for (const [path, type, cache] of cases) {
      const res = await get(path);
      assert.equal(res.status, 200, path);
      assert.equal(res.headers["content-type"], type, path);
      assert.equal(res.headers["cache-control"], cache, path);
      assert.equal(res.headers["x-content-type-options"], "nosniff");
      assert.equal(Number(res.headers["content-length"]), res.body.length);
    }
  });

  test("a missing file is a real 404; an extensionless route gets index.html", async () => {
    assert.equal((await get("/missing.png")).status, 404);
    const route = await get("/lobby/duel-4");
    assert.equal(route.status, 200);
    assert.match(route.body.toString(), /<title>dogfight/);
  });

  test("path traversal never reaches files outside the root", async () => {
    const attempts = [
      "/../secret.txt",
      "/../../secret.txt",
      "/..%2fsecret.txt",
      "/%2e%2e/secret.txt",
      "/%2e%2e%2fsecret.txt",
      "/assets/..%2f..%2fsecret.txt",
      "/..\\secret.txt",
      "/secret.txt%00.png",
      "/%c0%ae%c0%ae/secret.txt",
    ];
    for (const path of attempts) {
      const res = await get(path);
      assert.ok(
        [400, 404].includes(res.status) || /dogfight/.test(res.body),
        `${path} → ${res.status}`,
      );
      assert.doesNotMatch(res.body.toString(), /TOP SECRET/, path);
    }
  });

  test("HEAD has headers and no body; other methods are 405", async () => {
    const head = await get("/app.js", { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    assert.equal(head.headers["content-length"], "19");
    const del = await get("/app.js", { method: "DELETE" });
    assert.equal(del.status, 405);
    assert.equal(del.headers.allow, "GET, HEAD");
  });
});

test("a client that hangs up mid-download is not an error", async () => {
  const lines = [];
  const log = createLogger({ level: "warn", stream: { write: (l) => lines.push(JSON.parse(l)) } });
  const app = await startTestServer({}, { log });
  try {
    writeFileSync(join(app.tree.pub, "big.bin"), Buffer.alloc(8 * 1024 * 1024));
    await new Promise((resolve) => {
      const req = request({ host: "127.0.0.1", port: app.port, path: "/big.bin" }, (res) => {
        res.once("data", () => {
          req.destroy(); // the tab was closed
          setTimeout(resolve, 100);
        });
      });
      req.on("error", () => {});
      req.end();
    });
    assert.deepEqual(lines, []);
    assert.equal((await rawRequest(app.port, "/app.js")).status, 200);
  } finally {
    await app.close();
  }
});

describe("HTTP: JSON API", () => {
  let app;
  before(async () => {
    app = await startTestServer({ MAX_ROOMS: "5" });
  });
  after(() => app.close());
  const api = (path, opts) => fetch(`${app.url}${path}`, opts);
  const post = (body, headers = { "content-type": "application/json" }) =>
    api("/api/rooms", {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  test("GET /api/rooms lists the seeded rooms", async () => {
    const res = await api("/api/rooms");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const { rooms, updatedAt } = await res.json();
    assert.equal(rooms.length, 4);
    assert.deepEqual(rooms[3], {
      id: "duel-4",
      name: "Duel",
      arena: "classic",
      players: 0,
      maxPlayers: 2,
    });
    assert.ok(!Number.isNaN(Date.parse(updatedAt)));
  });

  test("POST validates, caps the body, and answers with the right status", async () => {
    assert.equal((await post({ name: "x" }, { "content-type": "text/plain" })).status, 415);
    assert.equal((await post("{not json")).status, 400);
    assert.equal((await post([1, 2])).status, 400);
    assert.equal((await post({ name: "" })).status, 400);
    assert.equal((await post({ name: "x".repeat(33) })).status, 400);
    assert.equal((await post({ name: "ok", arena: "moon" })).status, 400);
    assert.equal((await post({ name: "ok", maxPlayers: 1 })).status, 400);
    const big = await post({ name: "big", pad: "x".repeat(2000) });
    assert.equal(big.status, 413);
    assert.match((await big.json()).error, /1024 bytes/);

    const created = await post({ name: "  Friday  ", arena: "open", maxPlayers: 4 });
    assert.equal(created.status, 201);
    const { room } = await created.json();
    assert.deepEqual(room, {
      id: "friday-5",
      name: "Friday",
      arena: "open",
      players: 0,
      maxPlayers: 4,
    });
    assert.equal(created.headers.get("location"), "/api/rooms/friday-5");

    const full = await post({ name: "one too many" });
    assert.equal(full.status, 409, "MAX_ROOMS=5 reached");
    assert.equal((await api("/api/rooms", { method: "PUT" })).status, 405);
    assert.equal((await api("/api/nope")).status, 404);
    assert.equal((await api("/api/slow")).status, 404, "demo endpoints are off by default");
  });

  test("/health reports rooms, players, memory and event-loop delay", async () => {
    const c = await joined(app.wsUrl, "classic-1-1", "Ann");
    const h = await (await api("/health")).json();
    assert.equal(h.status, "ok");
    assert.equal(h.players, 1);
    assert.equal(h.connections, 1);
    assert.ok(h.memory.rss > 10e6);
    for (const k of ["p50", "p99", "max"]) assert.equal(typeof h.eventLoopDelayMs[k], "number");
    c.socket.close();
    await c.closed;
  });

  test("replays: listed, streamed as NDJSON, ids validated", async () => {
    const a = await joined(app.wsUrl, "duel-4", "Ann");
    a.send({ type: "chat", text: "gg" });
    await a.next("chat");
    a.send({ type: "leave" });
    await sleep(100); // the match log is flushed and closed when the last player leaves
    const { replays } = await (await api("/api/replays")).json();
    const replay = replays.find((r) => r.id.startsWith("duel-4-"));
    assert.ok(replay, "the duel's log is listed");

    const res = await api(`/api/replays/${replay.id}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "application/x-ndjson");
    const lines = (await res.text())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.deepEqual(
      lines.map((e) => e.type),
      ["join", "chat", "leave"],
    );
    assert.equal(lines[1].text, "gg");

    assert.equal((await api("/api/replays/..%2f..%2fsecret")).status, 400);
    assert.equal((await api("/api/replays/nope-1")).status, 404);
    writeFileSync(join(app.config.logDir, "not-a-log.txt"), "x");
    const again = await (await api("/api/replays")).json();
    assert.ok(again.replays.every((r) => !r.id.includes("not-a-log")));
  });
});
