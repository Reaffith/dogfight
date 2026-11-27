import { CODECS, type Codec } from "@dogfight/shared/codec/index.ts";
import {
  asSeq,
  asSlot,
  asTick,
  isSeq,
  type PlayerId,
  type Seq,
  type Slot,
  type Tick,
} from "@dogfight/shared/ids.ts";
import type { PendingInput } from "@dogfight/shared/net/prediction.ts";
import { buildSnapshot, toProtocolEvent } from "@dogfight/shared/net/snapshot.ts";
import {
  type CodecName,
  type InputFrame,
  MAX_SLOTS,
  type ProtocolEvent,
  type ServerMessageOf,
  type SlotRef,
  TICK_RATE,
} from "@dogfight/shared/protocol/protocol.ts";
import { wrapPosition } from "@dogfight/shared/sim/arena.ts";
import type { ArenaDef } from "@dogfight/shared/sim/arenas.ts";
import { HOLD, type StepInput } from "@dogfight/shared/sim/controls.ts";
import { createArena, DEFAULT_ARENA } from "@dogfight/shared/sim/game.ts";
import { addPlayer, removePlayer, spawnShipFor } from "@dogfight/shared/sim/players.ts";
import type { World } from "@dogfight/shared/sim/world.ts";
import { Bot, type PlayerInput } from "./bots.ts";
import type { Room, RoomPlayer } from "./rooms.ts";

const EVENT_TICKS = 3; // each snapshot repeats the events of the last 3 ticks: a dropped one loses nothing
const CATCH_UP = 2; // more inputs than this waiting at a tick: apply the extras at once
const MAX_QUEUE = 16; // a client that floods inputs loses the oldest (one input = one step: no speed hack)
const MAX_CATCHUP = 3; // ticks run back to back after a stall before the backlog is abandoned
const KEEP_SAMPLES = 300; // 10 s of tick timings

export interface Summary {
  readonly p50: number;
  readonly p99: number;
  readonly max: number;
}

/** Percentiles over a small array of samples (copies and sorts: called by /api/stats, not per tick). */
export function summary(samples: readonly number[]): Summary {
  if (!samples.length) return { p50: 0, p99: 0, max: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return { p50: round(at(0.5)), p99: round(at(0.99)), max: round(sorted.at(-1) ?? 0) };
}

/**
 * The last KEEP_SAMPLES values in a preallocated ring (Lab 7: the arrays with push + shift showed up
 * in the server's profile — four of them, every tick, for every match).
 */
export class Samples {
  readonly #values = new Float64Array(KEEP_SAMPLES);
  #next = 0;
  #count = 0;

  push(value: number): void {
    this.#values[this.#next] = value;
    this.#next = (this.#next + 1) % KEEP_SAMPLES;
    this.#count = Math.min(KEEP_SAMPLES, this.#count + 1);
  }

  /** A copy, for /api/stats (once a second at most, not per tick). */
  toArray(): number[] {
    return Array.from(this.#values.subarray(0, this.#count));
  }
}

function push(list: Samples, value: number): void {
  list.push(value);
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
/** Delivers one encoded snapshot to one client; `lossy`: the latency injector may drop it. */
export type SendSnapshot = (data: string | Uint8Array, options: { lossy: boolean }) => void;

interface MatchClient {
  readonly player: RoomPlayer;
  readonly slot: Slot;
  readonly codec: Codec;
  readonly send: SendSnapshot;
  readonly queue: PendingInput[];
  lastQueued: number;
  ack: Seq;
}

export type MatchWelcome = Omit<ServerMessageOf<"match">, "codec">;

export interface MatchOptions {
  room?: Room | null;
  arena?: ArenaDef;
  seed?: number;
  tickRate?: number;
  onEvent?: ((type: "kill" | "pickup", event: ProtocolEvent) => void) | null;
  /** Lab 8: every tick's duration in ms (the /metrics histogram). */
  onTick?: ((ms: number) => void) | null;
}

export class Match {
  #world: World;
  #clients = new Map<PlayerId, MatchClient>();
  #slots = new Map<PlayerId, Slot>();
  #recentEvents: ProtocolEvent[] = [];
  #bots: Array<{ input: PlayerInput; seq: number }> = [];
  #timer: ReturnType<typeof setTimeout> | undefined;
  #nextAt = 0;
  #samples: {
    tickMs: Samples;
    jitterMs: Samples;
    encodeUs: Record<CodecName, Samples>;
    bytes: Record<CodecName, Samples>;
  } = {
    tickMs: new Samples(),
    jitterMs: new Samples(),
    encodeUs: { bin: new Samples(), json: new Samples() },
    bytes: { bin: new Samples(), json: new Samples() },
  };
  readonly room: Room | null;
  readonly arena: ArenaDef;
  readonly seed: number;
  readonly tickRate: number;
  readonly interval: number;
  readonly dt: number;
  readonly onEvent: MatchOptions["onEvent"];
  readonly onTick: MatchOptions["onTick"];
  tick: Tick = asTick(0);
  running = false;
  readonly counters = {
    ticks: 0,
    overruns: 0,
    starved: 0,
    caughtUp: 0,
    inputsDropped: 0,
    bytesIn: 0,
    bytesOut: 0,
  };
  startedAt = 0;

  constructor({
    room = null,
    arena = DEFAULT_ARENA,
    seed,
    tickRate = TICK_RATE,
    onEvent = null,
    onTick = null,
  }: MatchOptions = {}) {
    this.room = room;
    this.arena = arena;
    this.seed = seed ?? (Math.random() * 2 ** 32) >>> 0;
    this.tickRate = tickRate;
    this.interval = 1000 / tickRate;
    this.dt = 1 / tickRate;
    this.onEvent = onEvent;
    this.onTick = onTick;
    this.#world = createArena({ seed: this.seed, arena });
  }

  get world(): World {
    return this.#world;
  }

  get size(): number {
    return this.#clients.size;
  }

  /** Who is who: slots, ids and names (sent as JSON whenever it changes). */
  roster(): SlotRef[] {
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
  addPlayer(
    player: RoomPlayer,
    { codec = "bin", send }: { codec?: CodecName; send: SendSnapshot },
  ): MatchWelcome {
    if (this.#clients.has(player.id)) return this.welcome(player.id);
    const used = new Set<number>(this.#slots.values());
    let free = 0;
    while (used.has(free)) free += 1;
    if (free >= MAX_SLOTS) throw new Error("match is full");
    const slot = asSlot(free);
    this.#slots.set(player.id, slot);
    this.#clients.set(player.id, {
      player,
      slot,
      codec: CODECS[codec],
      send,
      queue: [],
      lastQueued: 0,
      ack: asSeq(0),
    });
    addPlayer(this.#world, { id: player.id, name: player.name });
    spawnShipFor(this.#world, player.id);
    return this.welcome(player.id);
  }

  welcome(playerId: PlayerId): MatchWelcome {
    const you = this.#slots.get(playerId);
    // TypeScript: Map.get is `Slot | undefined`; the message used to go out with `you: undefined`
    if (you === undefined) throw new Error(`welcome: ${playerId} is not in this match`);
    return {
      type: "match",
      seed: this.seed,
      tick: this.tick,
      tickRate: this.tickRate,
      arena: this.arena.id,
      you,
      players: this.roster(),
    };
  }

  /** Free seats (bots and people share the 8 slots). */
  get freeSlots(): number {
    return MAX_SLOTS - this.#clients.size;
  }

  get bots(): number {
    return this.#bots.length;
  }

  /**
   * Adds a server-side player (Lab 7). It takes a slot like anyone else and its inputs go through
   * receiveInputs like anyone else's; its snapshots go nowhere. Returns the bot, or null if full.
   */
  addBot(input: PlayerInput = new Bot(this.#bots.length + 1, this.seed)): PlayerInput | null {
    if (this.freeSlots <= 0 || this.#clients.has(input.id)) return null;
    this.addPlayer(input, { codec: "bin", send: () => {} });
    this.#bots.push({ input, seq: 0 });
    return input;
  }

  removeBots(): number {
    const n = this.#bots.length;
    for (const { input } of this.#bots) this.removePlayer(input.id);
    this.#bots = [];
    return n;
  }

  removePlayer(playerId: PlayerId): boolean {
    if (!this.#clients.delete(playerId)) return false;
    this.#bots = this.#bots.filter((b) => b.input.id !== playerId);
    this.#slots.delete(playerId);
    removePlayer(this.#world, playerId);
    return true;
  }

  /**
   * Inputs from one client: { seq, inputs } where inputs[i] has seq + i. Already-queued seqs are
   * skipped (each message repeats the unacknowledged ones), new ones are queued in order. The
   * queue is short on purpose: a client cannot bank inputs and later play two per tick.
   */
  receiveInputs(
    playerId: PlayerId,
    { seq, inputs }: Pick<InputFrame, "seq" | "inputs">,
    bytes = 0,
  ): void {
    const c = this.#clients.get(playerId);
    if (!c) return;
    this.counters.bytesIn += bytes;
    inputs.forEach((input, i) => {
      const s = seq + i;
      // the decoders reject a frame whose last seq would pass 2^32 − 1; this is the second line
      if (!isSeq(s) || s <= c.lastQueued) return;
      c.queue.push({ seq: s, input });
      c.lastQueued = s;
    });
    for (let dropped = c.queue[0]; dropped && c.queue.length > MAX_QUEUE; dropped = c.queue[0]) {
      c.queue.shift();
      c.ack = dropped.seq; // dropped inputs count as processed: the client reconciles past them
      this.counters.inputsDropped += 1;
    }
  }

  start(now = performance.now()): void {
    if (this.running) return;
    this.running = true;
    this.startedAt = now;
    this.#nextAt = now + this.interval;
    this.#schedule();
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  #schedule(): void {
    if (!this.running) return;
    this.#timer = setTimeout(() => this.#run(), Math.max(0, this.#nextAt - performance.now()));
  }

  #run(): void {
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
  step(): void {
    const t0 = performance.now();
    // bots decide on the world as it is now and send their input through the same door as people
    for (const bot of this.#bots) {
      bot.seq += 1;
      const seq = asSeq(bot.seq);
      this.receiveInputs(bot.input.id, { seq, inputs: [bot.input.next(this.#world)] });
    }
    const inputs = new Map<PlayerId, StepInput>();
    for (const [id, c] of this.#clients) {
      // Jitter makes inputs arrive in clumps. More than CATCH_UP queued: the extra ones are applied
      // now, to this ship alone, so the backlog (= added latency) stays at one or two ticks.
      for (let extra = c.queue[0]; extra && c.queue.length > CATCH_UP; extra = c.queue[0]) {
        c.queue.shift();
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
    this.tick = asTick(this.tick + 1);
    this.counters.ticks += 1;

    const slotOf = (id: PlayerId | null) => (id == null ? null : (this.#slots.get(id) ?? null));
    for (const e of this.#world.events) {
      const event = toProtocolEvent(e, this.tick, slotOf);
      this.#recentEvents.push(event);
      if (this.room && (e.type === "kill" || e.type === "pickup")) this.onEvent?.(e.type, event);
    }
    const oldest = this.tick - EVENT_TICKS;
    while ((this.#recentEvents[0]?.tick ?? Number.POSITIVE_INFINITY) <= oldest)
      this.#recentEvents.shift();

    this.#broadcast();
    const ms = performance.now() - t0;
    push(this.#samples.tickMs, ms);
    this.onTick?.(ms);
  }

  /** One input for one ship outside world.step (catching up): motion, weapon, wrap — no collisions. */
  #stepShipAlone(playerId: PlayerId, { seq, input }: PendingInput): void {
    const ship = this.#world.get(this.#world.players.get(playerId)?.shipId);
    if (ship?.kind !== "ship" || !ship.alive) return;
    ship.held = false;
    ship.controls = { ...input, seq };
    ship.update(this.dt);
    ship.pos = wrapPosition(ship.pos, this.#world);
  }

  /**
   * The snapshot is built once; each client gets it with its own ack. Binary: encoded once, then the
   * 4-byte ack is patched into a copy (bytes 6–9). JSON: stringified per client — that cost is part of
   * what the comparison measures.
   */
  #broadcast(): void {
    if (!this.#clients.size) return;
    const snapshot = buildSnapshot(this.#world, {
      tick: this.tick,
      ack: asSeq(0),
      slots: this.#slots,
      events: this.#recentEvents,
    });
    let binary: Uint8Array<ArrayBuffer> | null = null;
    for (const c of this.#clients.values()) {
      const t0 = performance.now();
      let data: string | Uint8Array<ArrayBuffer>;
      if (c.codec.name === "bin") {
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
    const avg = (list: readonly number[]) =>
      list.length ? Math.round(list.reduce((a, b) => a + b, 0) / list.length) : 0;
    return {
      room: this.room?.id ?? null,
      arena: this.arena.id,
      bots: this.#bots.length,
      seed: this.seed,
      tick: this.tick,
      tickRate: this.tickRate,
      players: this.#clients.size,
      entities: this.#world.size,
      tickMs: summary(this.#samples.tickMs.toArray()),
      jitterMs: summary(this.#samples.jitterMs.toArray()),
      ...this.counters,
      bytesOutPerSec: Math.round(this.counters.bytesOut / seconds),
      bytesInPerSec: Math.round(this.counters.bytesIn / seconds),
      snapshotBytes: {
        bin: avg(this.#samples.bytes.bin.toArray()),
        json: avg(this.#samples.bytes.json.toArray()),
      },
      encodeUs: {
        bin: summary(this.#samples.encodeUs.bin.toArray()),
        json: summary(this.#samples.encodeUs.json.toArray()),
      },
    };
  }
}
