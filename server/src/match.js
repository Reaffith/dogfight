import { CODECS } from "@dogfight/shared/codec/index.js";
import { buildSnapshot, toProtocolEvent } from "@dogfight/shared/net/snapshot.js";
import { MAX_SLOTS, TICK_RATE } from "@dogfight/shared/protocol/protocol.js";
import { wrapPosition } from "@dogfight/shared/sim/arena.js";
import { HOLD } from "@dogfight/shared/sim/controls.js";
import { createArena, DEFAULT_ARENA } from "@dogfight/shared/sim/game.js";
import { addPlayer, removePlayer, spawnShipFor } from "@dogfight/shared/sim/players.js";

const EVENT_TICKS = 3; // each snapshot repeats the events of the last 3 ticks: a dropped one loses nothing
const CATCH_UP = 2; // more inputs than this waiting at a tick: apply the extras at once
const MAX_QUEUE = 16; // a client that floods inputs loses the oldest (one input = one step: no speed hack)
const MAX_CATCHUP = 3; // ticks run back to back after a stall before the backlog is abandoned
const KEEP_SAMPLES = 300; // 10 s of tick timings

/** Percentiles over a small array of samples (copies and sorts: called by /api/stats, not per tick). */
function summary(samples) {
  if (!samples.length) return { p50: 0, p99: 0, max: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  const round = (v) => Math.round(v * 1000) / 1000;
  return { p50: round(at(0.5)), p99: round(at(0.99)), max: round(sorted.at(-1)) };
}

function push(list, value) {
  list.push(value);
  if (list.length > KEEP_SAMPLES) list.shift();
}

/**
 * One authoritative game per room (Lab 5). The server is the only place the world is simulated:
 * clients send inputs, never positions; every tick the match applies one input per player, steps
 * the world, and sends every client a snapshot with the last input seq it applied for them (ack).
 *
 * Timing: not setInterval (it drifts and bunches up); each tick is scheduled with setTimeout at an
 * absolute target time, start + n · 1000/30 ms, so an early or late callback does not shift the
 * ticks after it. A tick that runs late is caught up (up to 3 in a row); a longer stall is counted
 * as an overrun and the schedule restarts from now.
 */
export class Match {
  #world;
  #clients = new Map(); // playerId -> { player, slot, codec, send, queue, lastQueued, ack, last }
  #slots = new Map(); // playerId -> slot (0–7)
  #recentEvents = [];
  #timer = null;
  #nextAt = 0;
  #samples = {
    tickMs: [],
    jitterMs: [],
    encodeUs: { bin: [], json: [] },
    bytes: { bin: [], json: [] },
  };

  constructor({ room = null, arena = DEFAULT_ARENA, seed, tickRate = TICK_RATE, onEvent = null }) {
    this.room = room;
    this.arena = arena;
    this.seed = seed ?? (Math.random() * 2 ** 32) >>> 0;
    this.tickRate = tickRate;
    this.interval = 1000 / tickRate;
    this.dt = 1 / tickRate;
    this.onEvent = onEvent;
    this.#world = createArena({ seed: this.seed, arena });
    this.tick = 0;
    this.running = false;
    this.counters = {
      ticks: 0,
      overruns: 0,
      starved: 0,
      caughtUp: 0,
      inputsDropped: 0,
      bytesIn: 0,
      bytesOut: 0,
    };
    this.startedAt = 0;
  }

  get world() {
    return this.#world;
  }

  get size() {
    return this.#clients.size;
  }

  /** Who is who: slots, ids and names (sent as JSON whenever it changes). */
  roster() {
    return [...this.#clients.values()].map(({ slot, player }) => ({
      slot,
      id: player.id,
      name: player.name,
    }));
  }

  /**
   * Adds a connected player. `send(data, { lossy })` delivers one encoded snapshot to them; `codec`
   * is "bin" or "json". Returns the "match" message for the newcomer.
   */
  addPlayer(player, { codec = "bin", send }) {
    if (this.#clients.has(player.id)) return this.welcome(player.id);
    const used = new Set(this.#slots.values());
    let slot = 0;
    while (used.has(slot)) slot += 1;
    if (slot >= MAX_SLOTS) throw new Error("match is full");
    this.#slots.set(player.id, slot);
    this.#clients.set(player.id, {
      player,
      slot,
      codec: CODECS[codec] ?? CODECS.bin,
      send,
      queue: [],
      lastQueued: 0,
      ack: 0,
    });
    addPlayer(this.#world, { id: player.id, name: player.name });
    spawnShipFor(this.#world, player.id);
    return this.welcome(player.id);
  }

  welcome(playerId) {
    return {
      type: "match",
      seed: this.seed,
      tick: this.tick,
      tickRate: this.tickRate,
      arena: this.arena.id,
      you: this.#slots.get(playerId),
      players: this.roster(),
    };
  }

  removePlayer(playerId) {
    if (!this.#clients.delete(playerId)) return false;
    this.#slots.delete(playerId);
    removePlayer(this.#world, playerId);
    return true;
  }

  /**
   * Inputs from one client: { seq, inputs } where inputs[i] has seq + i. Already-queued seqs are
   * skipped (each message repeats the unacknowledged ones), new ones are queued in order. The
   * queue is short on purpose: a client cannot bank inputs and later play two per tick.
   */
  receiveInputs(playerId, { seq, inputs }, bytes = 0) {
    const c = this.#clients.get(playerId);
    if (!c) return;
    this.counters.bytesIn += bytes;
    for (let i = 0; i < inputs.length; i++) {
      const s = seq + i;
      if (s <= c.lastQueued) continue;
      c.queue.push({ seq: s, input: inputs[i] });
      c.lastQueued = s;
    }
    while (c.queue.length > MAX_QUEUE) {
      const dropped = c.queue.shift();
      c.ack = dropped.seq; // dropped inputs count as processed: the client reconciles past them
      this.counters.inputsDropped += 1;
    }
  }

  start(now = performance.now()) {
    if (this.running) return;
    this.running = true;
    this.startedAt = now;
    this.#nextAt = now + this.interval;
    this.#schedule();
  }

  stop() {
    this.running = false;
    clearTimeout(this.#timer);
    this.#timer = null;
  }

  #schedule() {
    if (!this.running) return;
    this.#timer = setTimeout(() => this.#run(), Math.max(0, this.#nextAt - performance.now()));
  }

  #run() {
    const started = performance.now();
    push(this.#samples.jitterMs, started - this.#nextAt);
    let ran = 0;
    while (this.running && performance.now() >= this.#nextAt && ran < MAX_CATCHUP) {
      this.step();
      this.#nextAt += this.interval;
      ran += 1;
    }
    if (performance.now() >= this.#nextAt) {
      this.counters.overruns += 1; // more than MAX_CATCHUP ticks behind: give up on the backlog
      this.#nextAt = performance.now() + this.interval;
    }
    this.#schedule();
  }

  /** One tick: inputs → world.step → events → one snapshot per client. Public for tests and benches. */
  step() {
    const t0 = performance.now();
    const inputs = new Map();
    for (const [id, c] of this.#clients) {
      // Jitter makes inputs arrive in clumps. More than CATCH_UP queued: the extra ones are applied
      // now, to this ship alone, so the backlog (= added latency) stays at one or two ticks.
      while (c.queue.length > CATCH_UP) {
        const extra = c.queue.shift();
        this.#stepShipAlone(id, extra);
        c.ack = extra.seq;
        this.counters.caughtUp += 1;
      }
      const next = c.queue.shift();
      if (next) {
        c.ack = next.seq;
        inputs.set(id, { ...next.input, seq: next.seq });
      } else {
        // no input for this tick (late or lost): the ship waits for it instead of guessing, so the
        // server applies every input exactly once, in order — exactly what the client predicted
        this.counters.starved += 1;
        inputs.set(id, HOLD);
      }
    }
    this.#world.step(this.dt, inputs);
    this.tick += 1;
    this.counters.ticks += 1;

    const slotOf = (id) => (id == null ? null : (this.#slots.get(id) ?? null));
    for (const e of this.#world.events) {
      const event = toProtocolEvent(e, this.tick, slotOf);
      if (event) this.#recentEvents.push(event);
      if (this.room && ["kill", "pickup"].includes(e.type)) this.onEvent?.(e.type, event);
    }
    const oldest = this.tick - EVENT_TICKS;
    while (this.#recentEvents.length && this.#recentEvents[0].tick <= oldest)
      this.#recentEvents.shift();

    this.#broadcast();
    push(this.#samples.tickMs, performance.now() - t0);
  }

  /** One input for one ship outside world.step (catching up): motion, weapon, wrap — no collisions. */
  #stepShipAlone(playerId, { seq, input }) {
    const ship = this.#world.get(this.#world.players.get(playerId)?.shipId);
    if (!ship?.alive) return;
    ship.held = false;
    ship.controls = { ...input, seq };
    ship.update(this.dt, this.#world);
    ship.pos = wrapPosition(ship.pos, this.#world);
  }

  /**
   * The snapshot is built once; each client gets it with its own ack. Binary: encoded once, then the
   * 4-byte ack is patched into a copy (bytes 6–9). JSON: stringified per client — that cost is part of
   * what the comparison measures.
   */
  #broadcast() {
    if (!this.#clients.size) return;
    const snapshot = buildSnapshot(this.#world, {
      tick: this.tick,
      ack: 0,
      slots: this.#slots,
      events: this.#recentEvents,
    });
    let binary = null;
    for (const c of this.#clients.values()) {
      const t0 = performance.now();
      let data;
      if (c.codec.binary) {
        binary ??= c.codec.encodeSnapshot(snapshot);
        data = binary.slice();
        new DataView(data.buffer).setUint32(6, c.ack, true);
      } else {
        data = c.codec.encodeSnapshot({ ...snapshot, ack: c.ack });
      }
      push(this.#samples.encodeUs[c.codec.name], (performance.now() - t0) * 1000);
      const bytes = typeof data === "string" ? data.length : data.byteLength;
      push(this.#samples.bytes[c.codec.name], bytes);
      this.counters.bytesOut += bytes;
      c.send(data, { lossy: true });
    }
  }

  /** For /api/stats. */
  stats() {
    const seconds = Math.max(1e-3, (performance.now() - this.startedAt) / 1000);
    const avg = (list) =>
      list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : 0;
    return {
      room: this.room?.id ?? null,
      arena: this.arena.id,
      seed: this.seed,
      tick: this.tick,
      tickRate: this.tickRate,
      players: this.#clients.size,
      entities: this.#world.size,
      tickMs: summary(this.#samples.tickMs),
      jitterMs: summary(this.#samples.jitterMs),
      ...this.counters,
      bytesOutPerSec: Math.round(this.counters.bytesOut / seconds),
      bytesInPerSec: Math.round(this.counters.bytesIn / seconds),
      snapshotBytes: { bin: avg(this.#samples.bytes.bin), json: avg(this.#samples.bytes.json) },
      encodeUs: {
        bin: summary(this.#samples.encodeUs.bin),
        json: summary(this.#samples.encodeUs.json),
      },
    };
  }
}
