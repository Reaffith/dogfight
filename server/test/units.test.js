import assert from "node:assert/strict";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import {
  CLOSE,
  encodeMessage,
  LIMITS,
  parseClientMessage,
} from "@dogfight/shared/protocol/protocol.ts";
import { ConfigError, loadConfig } from "../src/config.ts";
import { TokenBucket } from "../src/ratelimit.ts";
import { safeJoin } from "../src/static.ts";

describe("config", () => {
  test("defaults, resolved paths, frozen", () => {
    const c = loadConfig({}, { root: "/srv/dogfight/server" });
    assert.equal(c.port, 8080);
    assert.equal(c.maxPayload, 4096);
    assert.equal(c.logDir, resolve("/srv/dogfight/server/logs"));
    assert.equal(c.staticDir, resolve("/srv/dogfight/client/dist"));
    assert.equal(c.demoEndpoints, false);
    assert.ok(Object.isFrozen(c));
  });

  test("environment overrides; empty string means default", () => {
    const c = loadConfig({ PORT: "9000", LOG_DIR: "/var/log/df", DEV_FAULTS: "true", HOST: "" });
    assert.equal(c.port, 9000);
    assert.equal(c.logDir, "/var/log/df");
    assert.equal(c.devFaults, true);
    assert.equal(c.host, "0.0.0.0");
  });

  test("every bad value is reported at once", () => {
    assert.throws(
      () => loadConfig({ PORT: "80a", MAX_ROOMS: "0", LOG_LEVEL: "loud", DEMO_ENDPOINTS: "yes" }),
      (err) => {
        assert.ok(err instanceof ConfigError);
        assert.equal(err.problems.length, 4);
        assert.match(err.message, /PORT must be an integer/);
        return true;
      },
    );
    assert.throws(() => loadConfig({ MSG_RATE: "50", MSG_BURST: "10" }), /MSG_BURST must be ≥/);
  });
});

describe("protocol (the zod schemas in shared/protocol)", () => {
  const parse = (obj) => parseClientMessage(typeof obj === "string" ? obj : JSON.stringify(obj));

  test("valid messages are returned trimmed, without v", () => {
    assert.deepEqual(parse({ v: 1, type: "join", room: " duel-4 ", name: " Taras " }), {
      ok: true,
      msg: { type: "join", room: "duel-4", name: "Taras" },
    });
    assert.deepEqual(parse({ v: 1, type: "leave" }).msg, { type: "leave" });
    // text frames arrive as strings (ws.ts decodes them); bytes are a binary INPUT frame
    assert.equal(parseClientMessage('{"v":1,"type":"chat","text":"hi"}').ok, true);
    assert.equal(parseClientMessage(Buffer.from('{"v":1,"type":"chat","text":"hi"}')).ok, false);
  });

  const cases = [
    ["binary frame", [Buffer.from("{}")], CLOSE.BAD_SHAPE],
    ["not JSON", ["{oops"], CLOSE.BAD_JSON],
    ["array", ["[1,2]"], CLOSE.BAD_SHAPE],
    ["null", ["null"], CLOSE.BAD_SHAPE],
    ["no version", [{ type: "chat", text: "x" }], CLOSE.BAD_VERSION],
    ["future version", [{ v: 2, type: "chat", text: "x" }], CLOSE.BAD_VERSION],
    ["unknown type", [{ v: 1, type: "teleport" }], CLOSE.UNKNOWN_TYPE],
    ["prototype key as type", [{ v: 1, type: "toString" }], CLOSE.UNKNOWN_TYPE],
    ["extra field", [{ v: 1, type: "chat", text: "x", admin: true }], CLOSE.BAD_SHAPE],
    ["missing field", [{ v: 1, type: "join", room: "a" }], CLOSE.BAD_SHAPE],
    ["number for string", [{ v: 1, type: "chat", text: 42 }], CLOSE.BAD_SHAPE],
    ["blank", [{ v: 1, type: "chat", text: "   " }], CLOSE.BAD_SHAPE],
    ["too long", [{ v: 1, type: "chat", text: "x".repeat(LIMITS.text + 1) }], CLOSE.BAD_SHAPE],
    ["control char", [{ v: 1, type: "join", room: "a", name: "a\u0007b" }], CLOSE.BAD_SHAPE],
  ];
  for (const [name, [data], code] of cases) {
    test(`rejects: ${name} → ${code}`, () => {
      const r = parseClientMessage(
        typeof data === "object" && !Buffer.isBuffer(data) ? JSON.stringify(data) : data,
      );
      assert.equal(r.ok, false);
      assert.equal(r.code, code);
      assert.ok(r.reason.length > 0 && r.reason.length < 120);
    });
  }

  test("encodeMessage adds the version", () => {
    assert.deepEqual(JSON.parse(encodeMessage({ type: "chat", text: "hi" })), {
      v: 1,
      type: "chat",
      text: "hi",
    });
  });
});

describe("token bucket", () => {
  test("burst, then the sustained rate", () => {
    let t = 0;
    const bucket = new TokenBucket(10, 20, () => t);
    let ok = 0;
    for (let i = 0; i < 30; i++) if (bucket.take()) ok += 1;
    assert.equal(ok, 20, "a full bucket allows a burst of 20");
    t += 100; // 100 ms at 10/s = 1 token
    assert.equal(bucket.take(), true);
    assert.equal(bucket.take(), false);
    t += 10_000; // never more than `burst`
    assert.equal(bucket.tokens, 0);
    bucket.take();
    assert.equal(bucket.tokens, 19);
  });
});

describe("safeJoin", () => {
  const root = resolve("/srv/public");
  test("stays inside the root", () => {
    assert.equal(safeJoin(root, "/a/b.png"), resolve(root, "a/b.png"));
    assert.equal(safeJoin(root, "/"), root);
  });
  for (const path of [
    "/..%2fsecret.txt",
    "/a/..%2F..%2Fetc%2Fpasswd",
    "/%2e%2e%2fx",
    "/x%00.png",
    "/%E0%A4%A",
  ]) {
    test(`refuses ${path}`, () => assert.equal(safeJoin(root, path), null));
  }
});
