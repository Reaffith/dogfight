import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { describe, test } from "vitest";
import { NdjsonEncoder, openMatchLog } from "../src/log/matchlog.ts";
import { listReplays, readEvents, replayFile } from "../src/log/replay.ts";
import { Room, RoomError, RoomManager } from "../src/rooms.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "dogfight-logs-"));
const player = (id, name = id) => ({ id, name });

describe("Room", () => {
  test("is an EventEmitter; listeners run synchronously, in order", () => {
    const room = new Room({ id: "r", name: "R", maxPlayers: 2 });
    assert.ok(room instanceof EventEmitter);
    const seen = [];
    room.on("event", (e) => seen.push(`event:${e.type}`));
    room.on("join", (p) => seen.push(`join:${p.name}`));
    room.on("chat", (m) => seen.push(`chat:${m.from.name}:${m.text}`));
    room.on("leave", (p, reason) => seen.push(`leave:${p.name}:${reason}`));
    room.on("empty", () => seen.push("empty"));

    room.join(player("a", "Ann"));
    seen.push("after join()"); // proves emit() is synchronous
    room.join(player("b", "Bo"));
    room.chat("a", "hi");
    assert.equal(room.chat("ghost", "boo"), null, "only members can chat");
    room.leave("a", "left");
    room.leave("b", "disconnected");
    assert.deepEqual(seen, [
      "event:join",
      "join:Ann",
      "after join()",
      "event:join",
      "join:Bo",
      "event:chat",
      "chat:Ann:hi",
      "event:leave",
      "leave:Ann:left",
      "event:leave",
      "leave:Bo:disconnected",
      "empty",
    ]);
  });

  test("full room throws RoomError; double join is a no-op", () => {
    const room = new Room({ id: "d", name: "Duel", maxPlayers: 2 });
    room.join(player("a"));
    room.join(player("a"));
    room.join(player("b"));
    assert.equal(room.size, 2);
    assert.throws(
      () => room.join(player("c")),
      (e) => e instanceof RoomError && e.code === "full",
    );
    assert.deepEqual(room.roster(), [player("a"), player("b")]);
  });
});

describe("RoomManager", () => {
  test("seeds permanent rooms; deletes a created room when it empties", () => {
    const rooms = new RoomManager({ maxRooms: 6 }).seed();
    assert.deepEqual(
      rooms.list().map((r) => r.id),
      ["classic-1-1", "asteroid-belt-2", "open-space-3", "duel-4"],
    );
    const deleted = [];
    rooms.on("deleted", (r) => deleted.push(r.id));

    const room = rooms.create({ name: "Friday Night!", arena: "belt", maxPlayers: 99 });
    assert.equal(room.id, "friday-night-5");
    assert.equal(room.maxPlayers, 8, "capped at the server's MAX_PLAYERS_PER_ROOM");
    room.join(player("a"));
    room.leave("a");
    assert.equal(rooms.get(room.id), undefined);
    assert.deepEqual(deleted, ["friday-night-5"]);

    const classic = rooms.get("classic-1-1");
    classic.join(player("a"));
    classic.leave("a");
    assert.ok(rooms.get("classic-1-1"), "permanent rooms survive being empty");
  });

  test("limits and validation", () => {
    const rooms = new RoomManager({ maxRooms: 5 }).seed();
    rooms.create({ name: "fifth" });
    assert.throws(
      () => rooms.create({ name: "sixth" }),
      (e) => e.code === "limit",
    );
    rooms.delete("fifth-5");
    assert.throws(
      () => rooms.create({ name: "x", arena: "moon" }),
      (e) => e.code === "invalid",
    );
    assert.equal(
      rooms.create({ name: "Кімната" }).id,
      "room-6",
      "non-latin names get a generic slug",
    );
  });

  test("one NDJSON match log per match, flushed when the last player leaves", async () => {
    const dir = tmp();
    const rooms = new RoomManager({ logDir: dir }).seed();
    const room = rooms.get("duel-4");
    room.join(player("a", "Ann"));
    room.join(player("b", "Bo"));
    room.chat("b", "gl hf");
    room.leave("a");
    room.leave("b");
    await rooms.closeAll();
    await new Promise((r) => setTimeout(r, 20));
    const files = readdirSync(dir);
    assert.equal(files.length, 1);
    assert.match(files[0], /^duel-4-\d{4}-\d\d-\d\dT[\d-]+Z\.ndjson$/);
    const events = [];
    for await (const e of readEvents(join(dir, files[0]))) events.push(e.type);
    assert.deepEqual(events, ["join", "join", "chat", "leave", "leave"]);

    room.join(player("c")); // a new match, a new file
    await rooms.closeAll();
    assert.equal(readdirSync(dir).length, 2);
  });
});

describe("streams", () => {
  test("NdjsonEncoder: objects in, one line each out", async () => {
    const out = [];
    await pipeline(
      Readable.from([{ a: 1 }, { b: "two" }]),
      new NdjsonEncoder(),
      new Writable({
        write(chunk, _enc, cb) {
          out.push(chunk.toString());
          cb();
        },
      }),
    );
    assert.equal(out.join(""), '{"a":1}\n{"b":"two"}\n');
  });

  test("a circular object fails the pipeline instead of throwing out of nowhere", async () => {
    const loop = {};
    loop.self = loop;
    await assert.rejects(
      pipeline(
        Readable.from([loop]),
        new NdjsonEncoder(),
        new Writable({ write: (_c, _e, cb) => cb() }),
      ),
      TypeError,
    );
  });

  test("openMatchLog: close() flushes everything already written", async () => {
    const dir = tmp();
    const matchLog = openMatchLog("bench", dir);
    for (let i = 0; i < 5000; i++) matchLog.write({ t: i, type: "tick", i });
    await matchLog.close();
    const lines = readFileSync(matchLog.file, "utf8").trimEnd().split("\n");
    assert.equal(lines.length, 5000);
    assert.deepEqual(JSON.parse(lines.at(-1)), { t: 4999, type: "tick", i: 4999 });
    matchLog.write({ late: true }); // ignored after close, no "write after end" crash
    await matchLog.close();
  });

  test("readEvents: streams lines, tolerates CRLF and blank lines, stops on abort", async () => {
    const dir = tmp();
    const file = join(dir, "m.ndjson");
    writeFileSync(file, '{"n":1}\r\n\r\n{"n":2}\n{"n":3}');
    const ns = [];
    for await (const e of readEvents(file)) ns.push(e.n);
    assert.deepEqual(ns, [1, 2, 3]);

    const controller = new AbortController();
    controller.abort();
    await assert.rejects(async () => {
      for await (const _ of readEvents(file, { signal: controller.signal })) {
        // unreachable
      }
    }, /abort/i);
  });

  test("replay ids cannot leave the log directory", async () => {
    const id = "duel-4-2026-11-26T10-00-00-000Z";
    assert.equal(replayFile("/logs", id), join("/logs", `${id}.ndjson`));
    for (const id of ["../etc/passwd", "..", "a/b", ".hidden", "a..b", ""]) {
      assert.equal(replayFile("/logs", id), null, id);
    }
    assert.deepEqual(await listReplays(join(tmp(), "missing")), []);
  });
});
